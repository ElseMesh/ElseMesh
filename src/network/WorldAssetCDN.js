import { worldAssetImportanceRank, worldAssetMemoryCacheBudgetBytes } from './PriorityAssetCache.js';

const ASSET_ID = /^sha256:([0-9a-f]{64})$/;
const WORLD_ASSET_CACHE = 'elsemesh-world-assets-v1';
const CACHE_PRIORITY_HEADER = 'X-ElseMesh-Cache-Priority';
const CACHE_LAST_USED_HEADER = 'X-ElseMesh-Cache-Last-Used';
const CACHE_TOUCH_INTERVAL_MS = 60 * 1000;
const DEFAULT_CDN_FETCH_IDLE_TIMEOUT_MS = 30_000;
const pendingDownloads = new Map();
let cacheQueue = Promise.resolve();

export function normalizeWorldAssetCDNBase( value ) {
	if ( typeof value !== 'string' || value.length > 2048 ) throw new TypeError( 'World asset CDN base URL must be an HTTPS origin and optional path prefix' );
	let base;
	try { base = new URL( value ); } catch { throw new TypeError( 'World asset CDN base URL is invalid' ); }
	if ( base.protocol !== 'https:' || ! base.hostname || base.username || base.password || base.search || base.hash ) throw new TypeError( 'World asset CDN base URL must be HTTPS without credentials, query, or fragment' );
	base.pathname = base.pathname.replace( /\/+$/, '' );
	return base.href.replace( /\/+$/, '' );
}

export function worldAssetCDNURL( baseURL, assetID ) {
	const match = ASSET_ID.exec( assetID || '' );
	if ( ! match ) throw new TypeError( 'World asset CDN URL requires a SHA-256 asset ID' );
	return `${normalizeWorldAssetCDNBase( baseURL )}/sha256/${match[ 1 ]}`;
}

export function isValidWorldAssetCDNURL( value, assetID ) {
	const match = ASSET_ID.exec( assetID || '' );
	if ( ! match || typeof value !== 'string' || value.length > 4096 ) return false;
	try {
		const url = new URL( value );
		return url.protocol === 'https:' && !! url.hostname && ! url.username && ! url.password && ! url.search && ! url.hash
			&& url.pathname.endsWith( `/sha256/${match[ 1 ]}` );
	} catch {
		return false;
	}
}

export async function fetchWorldAssetFromCDN( asset, { fetchImpl = globalThis.fetch, signal, priorityRank = worldAssetImportanceRank( asset?.priority, 4 ), cacheBudgetBytes = worldAssetMemoryCacheBudgetBytes(), idleTimeoutMs = DEFAULT_CDN_FETCH_IDLE_TIMEOUT_MS } = {} ) {
	if ( ! asset?.cdnURL || typeof fetchImpl !== 'function' || ! isValidWorldAssetCDNURL( asset.cdnURL, asset.id ) ) throw new Error( 'World asset CDN reference is invalid or unavailable' );
	if ( ! Number.isSafeInteger( priorityRank ) || priorityRank < 0 || priorityRank > 4 ) throw new RangeError( 'World asset CDN cache priority is invalid' );
	if ( ! Number.isSafeInteger( cacheBudgetBytes ) || cacheBudgetBytes < 0 ) throw new RangeError( 'World asset CDN cache budget is invalid' );
	if ( ! Number.isSafeInteger( idleTimeoutMs ) || idleTimeoutMs < 100 || idleTimeoutMs > 600_000 ) throw new RangeError( 'World asset CDN idle timeout must be between 100 and 600000 ms' );
	if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
	let pending = pendingDownloads.get( asset.cdnURL );
	if ( ! pending || pending.controller.signal.aborted ) {
		pending = { controller: new AbortController(), waiters: 0, settled: false };
		pending.promise = loadVerifiedAsset( asset, fetchImpl, pending.controller.signal, idleTimeoutMs ).then( bytes => {
			pending.settled = true;
			return bytes;
		}, error => { pending.settled = true; throw error; } ).finally( () => {
			if ( pendingDownloads.get( asset.cdnURL ) === pending ) pendingDownloads.delete( asset.cdnURL );
		} );
		pendingDownloads.set( asset.cdnURL, pending );
	}
	const bytes = await waitForSharedDownload( pending, signal );
	const cacheAPI = globalThis.caches;
	if ( cacheAPI && globalThis.Response && cacheBudgetBytes > 0 ) try {
		const cache = await cacheAPI.open( WORLD_ASSET_CACHE );
		const cached = await withCacheLock( () => cache.match( asset.cdnURL ) );
		if ( cached ) await promoteCachedAsset( cache, asset.cdnURL, bytes, cached, priorityRank );
		else await storeCachedAsset( cache, asset, bytes, new Response( bytes ), priorityRank, cacheBudgetBytes );
	} catch { /* The verified bytes remain usable if persistent storage is unavailable or full. */ }
	return bytes;
}

async function loadVerifiedAsset( asset, fetchImpl, signal, idleTimeoutMs ) {
	if ( signal.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
	const cacheAPI = globalThis.caches;
	let cache = null;
	if ( cacheAPI && globalThis.Response ) {
		try {
			cache = await cacheAPI.open( WORLD_ASSET_CACHE );
			if ( signal.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
			const cached = await withCacheLock( () => cache.match( asset.cdnURL ) );
			if ( cached ) {
				let bytes;
				try {
					bytes = await verifyAssetBytes( asset, new Uint8Array( await cached.arrayBuffer() ) );
				} catch {
					await withCacheLock( () => cache.delete( asset.cdnURL ) );
				}
				if ( bytes ) {
					return bytes;
				}
			}
		} catch ( error ) {
			if ( signal.aborted ) throw signal.reason || error;
			cache = null;
		}
	}
	if ( signal.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
	const timedFetch = createTimedFetchSignal( signal, idleTimeoutMs );
	try {
		const response = await fetchImpl( asset.cdnURL, {
			method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'force-cache', signal: timedFetch.signal,
		} );
		timedFetch.noteProgress();
		if ( ! response.ok || response.status !== 200 ) throw new Error( `World asset CDN returned HTTP ${response.status}` );
		const bytes = await readAssetResponseBody( response, asset.bytes, timedFetch );
		timedFetch.dispose();
		return await verifyAssetBytes( asset, bytes );
	} catch ( error ) {
		if ( timedFetch.didTimeout() ) {
			const timeoutError = new Error( `World asset CDN made no progress for ${idleTimeoutMs} ms` );
			timeoutError.code = 'CDN_TIMEOUT';
			throw timeoutError;
		}
		throw error;
	} finally {
		timedFetch.dispose();
	}
}

function createTimedFetchSignal( parentSignal, timeoutMs ) {
	const controller = new AbortController();
	let didTimeout = false;
	const abortFromParent = () => controller.abort( parentSignal.reason || new DOMException( 'Aborted', 'AbortError' ) );
	if ( parentSignal?.aborted ) abortFromParent();
	else parentSignal?.addEventListener( 'abort', abortFromParent, { once: true } );
	let timer;
	const noteProgress = () => {
		clearTimeout( timer );
		timer = setTimeout( () => {
			didTimeout = true;
			controller.abort();
		}, timeoutMs );
	};
	noteProgress();
	return {
		signal: controller.signal,
		didTimeout: () => didTimeout,
		noteProgress,
		dispose: () => {
			clearTimeout( timer );
			parentSignal?.removeEventListener( 'abort', abortFromParent );
		},
	};
}

async function readAssetResponseBody( response, expectedBytes, timedFetch ) {
	const reader = response.body?.getReader?.();
	if ( ! reader ) return new Uint8Array( await response.arrayBuffer() );
	const bytes = new Uint8Array( expectedBytes );
	let offset = 0;
	try {
		while ( true ) {
			const { done, value } = await reader.read();
			if ( done ) break;
			if ( ! value?.byteLength ) continue;
			if ( value.byteLength > bytes.byteLength - offset ) {
				await reader.cancel();
				throw new Error( 'World asset CDN response has an unexpected size' );
			}
			bytes.set( value, offset );
			offset += value.byteLength;
			timedFetch.noteProgress();
		}
	} finally {
		reader.releaseLock();
	}
	if ( offset !== expectedBytes ) throw new Error( 'World asset CDN response has an unexpected size' );
	return bytes;
}

function withCacheLock( operation ) {
	const run = () => {
		const locks = globalThis.navigator?.locks;
		return typeof locks?.request === 'function' ? locks.request( WORLD_ASSET_CACHE, { mode: 'exclusive' }, operation ) : operation();
	};
	const result = cacheQueue.then( run, run );
	cacheQueue = result.catch( () => {} );
	return result;
}

function validStoredPriority( response ) {
	const header = response.headers?.get?.( CACHE_PRIORITY_HEADER );
	if ( header === null || header === undefined || header === '' ) return 4;
	const rank = Number( header );
	return Number.isSafeInteger( rank ) && rank >= 0 && rank <= 4 ? rank : 4;
}

function storedLastUsed( response ) {
	const value = Number( response.headers?.get?.( CACHE_LAST_USED_HEADER ) );
	return Number.isFinite( value ) && value >= 0 ? value : 0;
}

function storedByteLength( response ) {
	const header = response.headers?.get?.( 'Content-Length' );
	if ( header === null || header === undefined || header === '' ) return null;
	const value = Number( header );
	return Number.isSafeInteger( value ) && value >= 0 ? value : null;
}

function cacheResponse( bytes, sourceResponse, priorityRank, lastUsed = Date.now() ) {
	return new Response( bytes, { status: 200, headers: {
		'Content-Type': sourceResponse?.headers?.get?.( 'Content-Type' ) || 'application/octet-stream',
		'Content-Length': String( bytes.byteLength ),
		'Cache-Control': 'public, max-age=31536000, immutable',
		[CACHE_PRIORITY_HEADER]: String( priorityRank ),
		[CACHE_LAST_USED_HEADER]: String( lastUsed ),
	} } );
}

async function promoteCachedAsset( cache, url, bytes, response, priorityRank ) {
	const nextRank = Math.min( validStoredPriority( response ), priorityRank );
	const lastUsed = storedLastUsed( response );
	if ( nextRank === validStoredPriority( response ) && Date.now() - lastUsed < CACHE_TOUCH_INTERVAL_MS ) return;
	await withCacheLock( async () => {
		const current = await cache.match( url );
		if ( ! current ) return;
		const currentRank = validStoredPriority( current );
		const currentBytes = storedByteLength( current ) ?? bytes.byteLength;
		const currentLastUsed = storedLastUsed( current );
		if ( currentBytes !== bytes.byteLength || currentRank <= nextRank && Date.now() - currentLastUsed < CACHE_TOUCH_INTERVAL_MS ) return;
		await cache.put( url, cacheResponse( bytes, current, Math.min( currentRank, nextRank ), Date.now() ) );
	} );
}

async function storeCachedAsset( cache, asset, bytes, response, priorityRank, budgetBytes ) {
	await withCacheLock( async () => {
		const requests = await cache.keys();
		const entries = [];
		let totalBytes = 0;
		for ( const request of requests ) {
			const url = typeof request === 'string' ? request : request.url;
			const cached = await cache.match( request );
			if ( ! cached ) continue;
			const entryBytes = storedByteLength( cached ) ?? ( await cached.clone().arrayBuffer() ).byteLength;
			const entry = { request, url, bytes: entryBytes, rank: validStoredPriority( cached ), lastUsed: storedLastUsed( cached ) };
			entries.push( entry );
			totalBytes += entryBytes;
		}

		const existing = entries.find( entry => entry.url === asset.cdnURL );
		const incomingRank = Math.min( priorityRank, existing?.rank ?? 4 );
		const requiredBytes = totalBytes - ( existing?.bytes ?? 0 ) + bytes.byteLength - budgetBytes;
		const victims = [];
		let reclaimableBytes = 0;
		if ( requiredBytes > 0 ) {
			const candidates = entries.filter( entry => entry.url !== asset.cdnURL && entry.rank > incomingRank )
				.sort( ( a, b ) => b.rank - a.rank || a.lastUsed - b.lastUsed );
			for ( const candidate of candidates ) {
				victims.push( candidate );
				reclaimableBytes += candidate.bytes;
				if ( reclaimableBytes >= requiredBytes ) break;
			}
			if ( reclaimableBytes < requiredBytes ) return;
		}

		for ( const victim of victims ) await cache.delete( victim.request );
		await cache.put( asset.cdnURL, cacheResponse( bytes, response, incomingRank ) );
	} );
}

async function verifyAssetBytes( asset, bytes ) {
	if ( bytes.byteLength !== asset.bytes ) throw new Error( 'World asset CDN response has an unexpected size' );
	const digest = [ ...new Uint8Array( await globalThis.crypto.subtle.digest( 'SHA-256', bytes ) ) ].map( byte => byte.toString( 16 ).padStart( 2, '0' ) ).join( '' );
	if ( `sha256:${digest}` !== asset.id ) throw new Error( 'World asset CDN response failed its content hash check' );
	return bytes;
}

function waitForSharedDownload( pending, signal ) {
	if ( signal?.aborted ) return Promise.reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
	pending.waiters ++;
	return new Promise( ( resolve, reject ) => {
		let finished = false;
		const finish = ( callback, value ) => {
			if ( finished ) return;
			finished = true;
			signal?.removeEventListener( 'abort', abort );
			pending.waiters --;
			if ( pending.waiters === 0 && ! pending.settled ) pending.controller.abort( new DOMException( 'No world asset consumers remain', 'AbortError' ) );
			callback( value );
		};
		const abort = () => finish( reject, signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
		signal?.addEventListener( 'abort', abort, { once: true } );
		pending.promise.then( bytes => finish( resolve, bytes ), error => finish( reject, error ) );
	} );
}
