import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createWorldCDNAssetServer, parseWorldCDNAssetServerOptions } from '../tools/serve-world-cdn-assets.mjs';
import { verifyWorldCDNOrigin } from '../tools/verify-world-cdn-assets.mjs';

assert.equal( parseWorldCDNAssetServerOptions( [ '--root', '/var/tmp/assets', '--origin', 'https://elsemesh.org' ] ).port, 45467 );
assert.equal( parseWorldCDNAssetServerOptions( [ '--root', '/var/tmp/assets', '--origin', 'https://elsemesh.org', '--port', '45468' ] ).port, 45468 );
assert.throws( () => parseWorldCDNAssetServerOptions( [ '--root', '/var/tmp/assets', '--origin', 'https://elsemesh.org', '--port', '45468', '--port', '45469' ] ), /Duplicate option: --port/ );

const temporaryDirectory = process.env.PREFIX ? path.join( process.env.PREFIX, 'tmp' ) : '/var/tmp';
const root = await mkdtemp( path.join( temporaryDirectory, 'elsemesh-world-cdn-origin-' ) );
const outside = path.join( root, 'outside' );
const bytes = Buffer.from( 'public immutable static asset fixture' );
const digest = createHash( 'sha256' ).update( bytes ).digest( 'hex' );
const concurrentBytes = Buffer.alloc( 512 * 1024 );
for ( let index = 0; index < concurrentBytes.length; index ++ ) concurrentBytes[ index ] = index % 251;
const concurrentDigest = createHash( 'sha256' ).update( concurrentBytes ).digest( 'hex' );
const digestDirectory = path.join( root, 'public', 'sha256' );
await mkdir( digestDirectory, { recursive: true } );
await writeFile( path.join( digestDirectory, digest ), bytes );
await writeFile( path.join( digestDirectory, concurrentDigest ), concurrentBytes );
await writeFile( outside, bytes );
await symlink( outside, path.join( digestDirectory, 'f'.repeat( 64 ) ) );

const server = await createWorldCDNAssetServer( { root: path.join( root, 'public' ), origin: 'https://elsemesh.org' } );
try {
	await new Promise( ( resolve, reject ) => {
		server.once( 'error', reject );
		server.listen( 0, '127.0.0.1', resolve );
	} );
	const address = server.address();
	const baseURL = `http://127.0.0.1:${address.port}`;
	const assetURL = `${baseURL}/sha256/${digest}`;

	const response = await fetch( assetURL, { headers: { Origin: 'https://elsemesh.org' } } );
	assert.equal( response.status, 200 );
	assert.deepEqual( Buffer.from( await response.arrayBuffer() ), bytes );
	assert.equal( response.headers.get( 'access-control-allow-origin' ), 'https://elsemesh.org' );
	assert.equal( response.headers.get( 'cache-control' ), 'public, max-age=31536000, immutable' );
	assert.equal( response.headers.get( 'cross-origin-resource-policy' ), 'cross-origin' );
	assert.equal( response.headers.get( 'content-length' ), String( bytes.byteLength ) );

	const head = await fetch( assetURL, { method: 'HEAD', headers: { Origin: 'https://elsemesh.org' } } );
	assert.equal( head.status, 200 );
	assert.equal( head.headers.get( 'content-length' ), String( bytes.byteLength ) );
	assert.equal( await head.text(), '' );

	const preflight = await fetch( assetURL, { method: 'OPTIONS', headers: { Origin: 'https://elsemesh.org' } } );
	assert.equal( preflight.status, 204 );
	assert.equal( preflight.headers.get( 'access-control-allow-methods' ), 'GET, HEAD, OPTIONS' );

	const untrustedPreflight = await fetch( assetURL, { method: 'OPTIONS', headers: { Origin: 'https://untrusted.example' } } );
	assert.equal( untrustedPreflight.status, 403 );

	const untrustedGet = await fetch( assetURL, { headers: { Origin: 'https://untrusted.example' } } );
	assert.equal( untrustedGet.status, 200, 'the asset is public, while browser CORS remains origin-scoped' );
	assert.equal( untrustedGet.headers.get( 'access-control-allow-origin' ), 'https://elsemesh.org' );
	const publicGet = await fetch( assetURL );
	assert.equal( publicGet.status, 200, 'public assets can be fetched without a browser Origin header' );
	assert.equal( publicGet.headers.get( 'access-control-allow-origin' ), 'https://elsemesh.org' );
	assert.deepEqual( await verifyWorldCDNOrigin( [ { id: `sha256:${digest}`, bytes: bytes.byteLength, url: assetURL } ], { origin: 'https://elsemesh.org' } ), {
		assetCount: 1,
		totalBytes: bytes.byteLength,
		origin: 'https://elsemesh.org',
	} );

	const concurrentResponses = await Promise.all( Array.from( { length: 6 }, () => fetch( `${baseURL}/sha256/${concurrentDigest}` ) ) );
	const concurrentBodies = await Promise.all( concurrentResponses.map( async response => {
		assert.equal( response.status, 200, 'the static origin serves each concurrent request' );
		return Buffer.from( await response.arrayBuffer() );
	} ) );
	for ( const body of concurrentBodies ) {
		assert.equal( body.byteLength, concurrentBytes.byteLength, 'concurrent responses retain the complete asset length' );
		assert.equal( createHash( 'sha256' ).update( body ).digest( 'hex' ), concurrentDigest, 'concurrent responses retain asset integrity' );
	}

	assert.equal( ( await fetch( `${baseURL}/` ) ).status, 404, 'the server does not expose a directory listing' );
	assert.equal( ( await fetch( `${baseURL}/sha256/${'f'.repeat( 64 )}` ) ).status, 404, 'symlinked digest files are not followed' );
	assert.equal( ( await fetch( `${baseURL}/sha256/${digest}?download=1` ) ).status, 404, 'queries are rejected on immutable asset URLs' );
	assert.equal( ( await fetch( assetURL, { method: 'POST' } ) ).status, 405 );
} finally {
	await new Promise( resolve => server.close( resolve ) );
	await rm( root, { recursive: true, force: true } );
}

console.log( 'World CDN static origin serves only digest files with scoped CORS and immutable cache headers' );
