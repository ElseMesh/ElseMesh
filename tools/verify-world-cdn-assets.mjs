import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectWorldCDNAssets } from './publish-world-cdn-assets.mjs';

function parseOptions( argv ) {
	const options = {};
	for ( let index = 0; index < argv.length; index ++ ) {
		const argument = argv[ index ];
		if ( ! [ '--manifest', '--assets', '--cdn-base-url', '--origin', '--generated-inventory' ].includes( argument ) || ! argv[ index + 1 ] || argv[ index + 1 ].startsWith( '--' ) ) throw new Error( `Invalid or incomplete option: ${argument}` );
		options[ argument.slice( 2 ) ] = argv[ ++ index ];
	}
	for ( const required of [ 'manifest', 'assets', 'cdn-base-url', 'origin' ] ) if ( ! options[ required ] ) throw new Error( `Missing --${required}` );
	return options;
}

function normalizeOrigin( value ) {
	let parsed;
	try { parsed = new URL( value ); } catch { throw new Error( '--origin must be an HTTPS origin' ); }
	if ( parsed.protocol !== 'https:' || ! parsed.hostname || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash ) throw new Error( '--origin must be an HTTPS origin without a path, credentials, query, or fragment' );
	return parsed.origin;
}

function hasPublicImmutableCache( value ) {
	if ( typeof value !== 'string' ) return false;
	const directives = value.split( ',' ).map( directive => directive.trim().toLowerCase() );
	const maxAge = directives.map( directive => /^max-age=(\d+)$/.exec( directive ) ).find( Boolean );
	return directives.includes( 'public' ) && directives.includes( 'immutable' ) && ! directives.includes( 'private' ) && ! directives.includes( 'no-store' ) && ! directives.includes( 'no-cache' )
		&& maxAge !== undefined && Number( maxAge[ 1 ] ) >= 31536000;
}

async function hashResponseBody( response, asset ) {
	if ( ! response.body || typeof response.body.getReader !== 'function' ) throw new Error( `CDN object ${asset.id} has no readable response body` );
	const reader = response.body.getReader();
	const hash = createHash( 'sha256' );
	let bytes = 0;
	try {
		while ( true ) {
			const { done, value } = await reader.read();
			if ( done ) break;
			bytes += value.byteLength;
			if ( bytes > asset.bytes ) {
				await reader.cancel();
				throw new Error( `CDN object ${asset.id} exceeds its signed byte count` );
			}
			hash.update( value );
		}
	} finally {
		reader.releaseLock();
	}
	if ( bytes !== asset.bytes ) throw new Error( `CDN object ${asset.id} has ${bytes} bytes; expected ${asset.bytes}` );
	if ( hash.digest( 'hex' ) !== asset.id.slice( 'sha256:'.length ) ) throw new Error( `CDN object ${asset.id} failed its SHA-256 check` );
	return bytes;
}

export async function verifyWorldCDNOrigin( assets, { origin, fetchImpl = globalThis.fetch } = {} ) {
	const allowedOrigin = normalizeOrigin( origin );
	if ( ! Array.isArray( assets ) || assets.length === 0 ) throw new Error( 'No opted-in CDN assets were found to verify' );
	if ( typeof fetchImpl !== 'function' ) throw new Error( 'HTTP fetch is unavailable' );
	let totalBytes = 0;
	for ( const asset of assets ) {
		let response;
		try {
			response = await fetchImpl( asset.url, {
				method: 'GET',
				mode: 'cors',
				credentials: 'omit',
				redirect: 'error',
				cache: 'no-store',
				headers: { Origin: allowedOrigin },
			} );
		} catch ( error ) {
			throw new Error( `Could not fetch CDN object ${asset.id}: ${error.message}` );
		}
		if ( response.status !== 200 ) {
			await response.body?.cancel();
			throw new Error( `CDN object ${asset.id} returned HTTP ${response.status}` );
		}
		const allowOrigin = response.headers.get( 'access-control-allow-origin' );
		if ( allowOrigin !== '*' && allowOrigin !== allowedOrigin ) {
			await response.body?.cancel();
			throw new Error( `CDN object ${asset.id} does not allow browser origin ${allowedOrigin}` );
		}
		if ( ! hasPublicImmutableCache( response.headers.get( 'cache-control' ) ) ) {
			await response.body?.cancel();
			throw new Error( `CDN object ${asset.id} must use public, immutable caching for at least one year` );
		}
		totalBytes += await hashResponseBody( response, asset );
	}
	return { assetCount: assets.length, totalBytes, origin: allowedOrigin };
}

async function main() {
	const options = parseOptions( process.argv.slice( 2 ) );
	const manifest = JSON.parse( await readFile( options.manifest, 'utf8' ) );
	const generatedInventory = options[ 'generated-inventory' ] ? JSON.parse( await readFile( options[ 'generated-inventory' ], 'utf8' ) ) : null;
	const assets = await collectWorldCDNAssets( manifest, {
		assetsDirectory: options.assets,
		cdnBaseURL: options[ 'cdn-base-url' ],
		generatedInventory,
	} );
	const result = await verifyWorldCDNOrigin( assets, { origin: options.origin } );
	console.log( `Verified ${result.assetCount} public CDN assets (${result.totalBytes} bytes) for ${manifest.payload.worldId} from ${result.origin}.` );
}

if ( process.argv[ 1 ] && path.resolve( process.argv[ 1 ] ) === fileURLToPath( import.meta.url ) ) {
	main().catch( error => { console.error( error.message ); process.exitCode = 1; } );
}
