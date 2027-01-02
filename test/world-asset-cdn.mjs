import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fetchWorldAssetFromCDN, isValidWorldAssetCDNURL, normalizeWorldAssetCDNBase, worldAssetCDNURL } from '../src/network/WorldAssetCDN.js';
import { WorldConnector, validateWorldAssets } from '../src/network/WorldConnector.js';

const bytes = new TextEncoder().encode( 'shared immutable world mesh bytes' );
const id = `sha256:${createHash( 'sha256' ).update( bytes ).digest( 'hex' )}`;
const baseURL = normalizeWorldAssetCDNBase( 'https://assets.example.net/world-content/' );
const cdnURL = worldAssetCDNURL( baseURL, id );
const asset = { id, bytes: bytes.byteLength, kind: 'glb', priority: 'visible', cdnURL };

assert.equal( cdnURL, `https://assets.example.net/world-content/sha256/${id.slice( 7 )}` );
assert.equal( worldAssetCDNURL( baseURL, id ), cdnURL, 'different worlds using the shared CDN base get the same cache URL for identical content' );
assert.equal( isValidWorldAssetCDNURL( cdnURL, id ), true );
assert.equal( isValidWorldAssetCDNURL( cdnURL, `sha256:${'f'.repeat( 64 )}` ), false );
assert.throws( () => normalizeWorldAssetCDNBase( 'http://assets.example.net' ), /HTTPS/ );
assert.throws( () => normalizeWorldAssetCDNBase( 'https://assets.example.net?token=private' ), /query/ );
assert.doesNotThrow( () => validateWorldAssets( [ asset ], 'hybrid' ) );
assert.throws( () => validateWorldAssets( [ { ...asset, cdnURL: 'https://assets.example.net/worlds/elsemesh:test/asset' } ], 'hybrid' ), /invalid asset/ );

const previousFetch = globalThis.fetch;
const previousWebSocket = globalThis.WebSocket;
const previousCaches = globalThis.caches;
const fetchCalls = [];
let assetRequests = 0;
let providerPayload = bytes;
class MemoryCache {
	constructor() { this.entries = new Map(); }
	async match( request ) { return this.entries.get( typeof request === 'string' ? request : request.url )?.clone(); }
	async put( request, response ) { this.entries.set( typeof request === 'string' ? request : request.url, response.clone() ); }
	async delete( request ) { return this.entries.delete( typeof request === 'string' ? request : request.url ); }
	async keys() { return [ ...this.entries.keys() ]; }
}
class MemoryCacheStorage {
	constructor() { this.cache = new MemoryCache(); }
	async open() { return this.cache; }
}
class FakeWebSocket {
	static OPEN = 1;
	constructor() { this.readyState = 0; this.listeners = new Map(); queueMicrotask( () => { this.readyState = 1; this.dispatch( 'open', {} ); } ); }
	addEventListener( type, callback, options = {} ) {
		const callbacks = this.listeners.get( type ) || [];
		callbacks.push( { callback, once: options.once === true } );
		this.listeners.set( type, callbacks );
	}
	dispatch( type, event ) {
		const callbacks = this.listeners.get( type ) || [];
		for ( const entry of [ ...callbacks ] ) {
			entry.callback( event );
			if ( entry.once ) callbacks.splice( callbacks.indexOf( entry ), 1 );
		}
	}
	send( text ) {
		const request = JSON.parse( text );
		if ( request.type === 'connect' ) {
			queueMicrotask( () => this.dispatch( 'message', { data: JSON.stringify( { type: 'connected', worldId: 'elsemesh:cdn-fallback', iceServers: [] } ) } ) );
		} else if ( request.type === 'asset.get' ) {
			assetRequests ++;
			queueMicrotask( () => this.dispatch( 'message', { data: JSON.stringify( {
				type: 'asset.chunk', requestId: request.requestId, assetId: request.assetId, offset: request.offset,
				total: providerPayload.byteLength, chunk: Buffer.from( providerPayload ).toString( 'base64' ).replace( /=+$/, '' ),
			} ) } ) );
		}
	}
	close() { this.readyState = 3; this.dispatch( 'close', {} ); }
}

try {
	globalThis.fetch = async ( url, options ) => {
		fetchCalls.push( { url: String( url ), options } );
		return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice( bytes.byteOffset, bytes.byteOffset + bytes.byteLength ) };
	};
	const direct = await fetchWorldAssetFromCDN( asset );
	assert.deepEqual( direct, bytes, 'the CDN bytes pass size and SHA-256 verification' );
	assert.equal( fetchCalls[ 0 ].url, cdnURL );
	assert.equal( fetchCalls[ 0 ].options.cache, 'force-cache', 'immutable digest URLs use the browser HTTP cache' );
	assert.equal( fetchCalls[ 0 ].options.credentials, 'omit', 'public shared assets are fetched without world-specific credentials' );
	let stalledFetchAborted = false;
	const stalledFetch = ( url, options ) => new Promise( ( resolve, reject ) => {
		options.signal.addEventListener( 'abort', () => {
			stalledFetchAborted = true;
			reject( options.signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
		}, { once: true } );
	} );
	await assert.rejects( fetchWorldAssetFromCDN( asset, { fetchImpl: stalledFetch, idleTimeoutMs: 20 } ), error => error?.code === 'CDN_TIMEOUT', 'a CDN request with no response is bounded by the idle timeout' );
	assert.equal( stalledFetchAborted, true, 'the timed-out CDN fetch is aborted before provider fallback' );
	const slowFetch = async () => ( {
		ok: true, status: 200,
		body: new ReadableStream( {
			start( controller ) {
				let offset = 0;
				const enqueue = () => {
					const next = Math.min( offset + 5, bytes.byteLength );
					controller.enqueue( bytes.slice( offset, next ) );
					offset = next;
					if ( offset === bytes.byteLength ) controller.close();
					else setTimeout( enqueue, 10 );
				};
				enqueue();
			},
		} ),
	} );
	assert.deepEqual( await fetchWorldAssetFromCDN( asset, { fetchImpl: slowFetch, idleTimeoutMs: 20 } ), bytes, 'a slow but progressing CDN response is allowed to complete' );
	const cdnConnector = new WorldConnector( { worldId: 'elsemesh:cdn-direct', nodeId: 'A'.repeat( 20 ), gateway: 'https://world.example.net' } );
	cdnConnector.manifest = { contentDelivery: 'hybrid', assets: [ asset ] };
	const connectorBytes = await cdnConnector.getAsset( id );
	assert.deepEqual( connectorBytes, bytes, 'WorldConnector downloads opted-in assets directly from the shared CDN' );
	assert.equal( cdnConnector.getConnectionDiagnostics().transfers.payloadBytes.cdn, bytes.byteLength, 'CDN object bytes appear in the redacted payload total' );
	assert.equal( fetchCalls.length, 2, 'WorldConnector uses the CDN without opening a world provider connection' );
	cdnConnector.close();

	globalThis.WebSocket = FakeWebSocket;
	globalThis.fetch = async () => { throw new Error( 'CDN unavailable' ); };
	providerPayload = new TextEncoder().encode( 'unique authorized provider fallback bytes' );
	const fallbackDigest = createHash( 'sha256' ).update( providerPayload ).digest( 'hex' );
	const fallbackAsset = { ...asset, id: `sha256:${fallbackDigest}`, bytes: providerPayload.byteLength, cdnURL: worldAssetCDNURL( baseURL, `sha256:${fallbackDigest}` ) };
	const connector = new WorldConnector( { worldId: 'elsemesh:cdn-fallback', nodeId: 'A'.repeat( 20 ), gateway: 'https://world.example.net', gatewayDataPolicy: 'world-data' } );
	connector.manifest = { assets: [ fallbackAsset ] };
	const fallback = await connector.getAsset( fallbackAsset.id );
	assert.deepEqual( fallback, providerPayload, 'a CDN failure falls back to the signed world provider and verifies its bytes' );
	assert.equal( connector.assets.has( fallbackAsset.id ), true );
	assert.deepEqual( connector.getConnectionDiagnostics().transfers.payloadBytes, { cdn: 0, worldd: providerPayload.byteLength }, 'fallback report distinguishes a CDN failure from successful provider bytes' );
	assert.equal( connector.getConnectionDiagnostics().transfers.failures.cdn, 1 );
	connector.close();
	assetRequests = 0;
	const privatePayload = new TextEncoder().encode( 'unshared private gateway asset' );
	const privateDigest = createHash( 'sha256' ).update( privatePayload ).digest( 'hex' );
	const privateAsset = { ...asset, id: `sha256:${privateDigest}`, bytes: privatePayload.byteLength, cdnURL: worldAssetCDNURL( baseURL, `sha256:${privateDigest}` ) };
	const controlOnly = new WorldConnector( { worldId: 'elsemesh:cdn-fallback', nodeId: 'A'.repeat( 20 ), gateway: 'https://world.example.net' } );
	controlOnly.manifest = { contentDelivery: 'private', assets: [ privateAsset ] };
	await assert.rejects( controlOnly.getAsset( privateAsset.id ), error => error?.reason === 'DIRECT_DATA_CHANNEL_REQUIRED', 'a control-only gateway rejects asset fallback when CDN bytes are unavailable and WebRTC is not connected' );
	assert.equal( assetRequests, 0, 'control-only policy prevents asset bytes from being sent over the WebSocket gateway' );
	controlOnly.close();

	const cacheStorage = new MemoryCacheStorage();
	globalThis.caches = cacheStorage;
	const cacheAssets = new Map();
	const cacheFetch = async url => {
		const payload = cacheAssets.get( String( url ) );
		return new Response( payload, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } } );
	};
	const cacheAsset = ( text, priority ) => {
		const payload = new TextEncoder().encode( text );
		const digest = createHash( 'sha256' ).update( payload ).digest( 'hex' );
		const cacheID = `sha256:${digest}`;
		const reference = { id: cacheID, bytes: payload.byteLength, kind: 'bin', priority, cdnURL: worldAssetCDNURL( baseURL, cacheID ) };
		cacheAssets.set( reference.cdnURL, payload );
		return reference;
	};
	const background = cacheAsset( 'background!', 'background' );
	const visible = cacheAsset( 'visible-data', 'visible' );
	await fetchWorldAssetFromCDN( background, { fetchImpl: cacheFetch, cacheBudgetBytes: 16 } );
	await fetchWorldAssetFromCDN( visible, { fetchImpl: cacheFetch, cacheBudgetBytes: 16 } );
	assert.equal( cacheStorage.cache.entries.has( background.cdnURL ), false, 'a visible CDN asset evicts lower-priority persistent content when the byte budget requires it' );
	assert.equal( cacheStorage.cache.entries.has( visible.cdnURL ), true );
	const equallyImportant = cacheAsset( 'other-visible', 'visible' );
	await fetchWorldAssetFromCDN( equallyImportant, { fetchImpl: cacheFetch, cacheBudgetBytes: 16 } );
	assert.equal( cacheStorage.cache.entries.has( visible.cdnURL ), true, 'an equal-priority CDN asset cannot evict already cached visible content' );
	assert.equal( cacheStorage.cache.entries.has( equallyImportant.cdnURL ), false, 'equal-priority insertion is declined when it cannot fit' );

	const legacyCache = new MemoryCacheStorage();
	globalThis.caches = legacyCache;
	const legacy = cacheAsset( 'legacy-cache', 'background' );
	await legacyCache.cache.put( legacy.cdnURL, new Response( cacheAssets.get( legacy.cdnURL ), { status: 200, headers: { 'Content-Length': String( legacy.bytes ) } } ) );
	const firstVisible = cacheAsset( 'first-visible', 'visible' );
	await fetchWorldAssetFromCDN( firstVisible, { fetchImpl: cacheFetch, cacheBudgetBytes: firstVisible.bytes } );
	assert.equal( legacyCache.cache.entries.has( legacy.cdnURL ), false, 'pre-priority shared CDN entries are treated as lowest priority and may be evicted' );

	const promotedCache = new MemoryCacheStorage();
	globalThis.caches = promotedCache;
	const promotable = cacheAsset( 'promoted', 'background' );
	await fetchWorldAssetFromCDN( promotable, { fetchImpl: cacheFetch, cacheBudgetBytes: 12, priorityRank: 3 } );
	await fetchWorldAssetFromCDN( promotable, { fetchImpl: cacheFetch, cacheBudgetBytes: 12, priorityRank: 1 } );
	assert.equal( Number( ( await promotedCache.cache.match( promotable.cdnURL ) ).headers.get( 'X-ElseMesh-Cache-Priority' ) ), 1, 'a later visible use promotes the shared persistent CDN entry' );
	const lowerAfterPromotion = cacheAsset( 'background2', 'background' );
	await fetchWorldAssetFromCDN( lowerAfterPromotion, { fetchImpl: cacheFetch, cacheBudgetBytes: 12, priorityRank: 3 } );
	assert.equal( promotedCache.cache.entries.has( promotable.cdnURL ), true, 'a promoted visible CDN asset is protected from later background insertion' );
	assert.equal( promotedCache.cache.entries.has( lowerAfterPromotion.cdnURL ), false );
	globalThis.caches = previousCaches;

	globalThis.fetch = async () => ( { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode( 'wrong bytes' ).buffer } );
	await assert.rejects( fetchWorldAssetFromCDN( asset ), /unexpected size/, 'a cache object with a different byte length is rejected before decode' );
	const wrongLengthAsset = { ...asset, bytes: new TextEncoder().encode( 'wrong bytes' ).byteLength };
	await assert.rejects( fetchWorldAssetFromCDN( wrongLengthAsset ), /hash check/, 'a same-size cache object with a different digest is rejected' );
	console.log( 'world asset CDN URLs are shared by digest, cached, hash-checked, and obey signed gateway data policy' );
} finally {
	globalThis.fetch = previousFetch;
	globalThis.WebSocket = previousWebSocket;
	globalThis.caches = previousCaches;
}
