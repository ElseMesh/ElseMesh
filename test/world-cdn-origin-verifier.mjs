import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyWorldCDNOrigin } from '../tools/verify-world-cdn-assets.mjs';

const origin = 'https://elsemesh.org';
const body = Buffer.from( 'public immutable asset fixture' );
const digest = createHash( 'sha256' ).update( body ).digest( 'hex' );
const asset = { id: `sha256:${digest}`, bytes: body.length, url: `https://assets.example.net/sha256/${digest}` };
const headers = {
	'access-control-allow-origin': '*',
	'cache-control': 'public, max-age=31536000, immutable',
};

let request;
const verified = await verifyWorldCDNOrigin( [ asset ], {
	origin,
	fetchImpl: async ( url, options ) => {
		request = { url, options };
		return new Response( body, { status: 200, headers } );
	},
} );
assert.deepEqual( verified, { assetCount: 1, totalBytes: body.length, origin } );
assert.equal( request.url, asset.url );
assert.equal( request.options.method, 'GET' );
assert.equal( request.options.mode, 'cors' );
assert.equal( request.options.credentials, 'omit' );
assert.equal( request.options.redirect, 'error' );
assert.equal( request.options.headers.Origin, origin );

await assert.rejects( verifyWorldCDNOrigin( [ asset ], {
	origin,
	fetchImpl: async () => new Response( body, { status: 200, headers: { ...headers, 'access-control-allow-origin': 'https://other.example' } } ),
} ), /does not allow browser origin/ );
await assert.rejects( verifyWorldCDNOrigin( [ asset ], {
	origin,
	fetchImpl: async () => new Response( body, { status: 200, headers: { ...headers, 'cache-control': 'public, max-age=14400' } } ),
} ), /public, immutable caching for at least one year/ );
await assert.rejects( verifyWorldCDNOrigin( [ asset ], {
	origin,
	fetchImpl: async () => new Response( Buffer.alloc( body.length, 0x78 ), { status: 200, headers } ),
} ), /SHA-256 check/ );
await assert.rejects( verifyWorldCDNOrigin( [ asset ], {
	origin,
	fetchImpl: async () => new Response( body, { status: 503, headers } ),
} ), /returned HTTP 503/ );
await assert.rejects( verifyWorldCDNOrigin( [ asset ], { origin: 'http://elsemesh.org', fetchImpl: async () => new Response( body ) } ), /HTTPS origin/ );
await assert.rejects( verifyWorldCDNOrigin( [], { origin, fetchImpl: async () => new Response( body ) } ), /No opted-in CDN assets/ );

console.log( 'World CDN origin verification checks passed' );
