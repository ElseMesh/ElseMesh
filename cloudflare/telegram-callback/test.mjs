import assert from 'node:assert/strict';
import worker from './src/index.js';

const callback = 'https://elsemesh.org/api/auth/telegram/callback';

let response = await worker.fetch( new Request( `${callback}?code=one-time-code&state=${'a'.repeat(43)}` ) );
assert.equal( response.status, 200 );
assert.match( response.headers.get( 'cache-control' ), /no-store/ );
assert.equal( response.headers.get( 'referrer-policy' ), 'no-referrer' );
assert.match( response.headers.get( 'content-security-policy' ), /default-src 'none'/ );
let html = await response.text();
assert.match( html, /window\.opener\.postMessage/ );
assert.match( html, /"https:\/\/elsemesh\.org"/ );
assert.match( html, /one-time-code/ );
assert.equal( response.headers.get( 'set-cookie' ), null );

response = await worker.fetch( new Request( `${callback}?code=%3C%2Fscript%3E%3Cscript%3Ebad()%3C%2Fscript%3E&state=${'c'.repeat(43)}` ) );
html = await response.text();
assert.equal( response.status, 200 );
assert.doesNotMatch( html, /<\/script><script>bad/ );
assert.ok( html.includes( '\\u003c/script' ) );

response = await worker.fetch( new Request( `${callback}?error=access_denied&state=${'b'.repeat(43)}` ) );
assert.equal( response.status, 200 );
assert.match( await response.text(), /access_denied/ );

for ( const url of [
	`${callback}?code=secret&state=bad`,
	`${callback}?code=secret&state=${'a'.repeat(43)}&state=${'b'.repeat(43)}`,
	`${callback}?code=secret&error=access_denied&state=${'a'.repeat(43)}`,
	`${callback}?state=${'a'.repeat(43)}`,
	`https://elsemesh.org/api/auth/telegram/callback/extra?code=x&state=${'a'.repeat(43)}`,
	`https://attacker.example/api/auth/telegram/callback?code=x&state=${'a'.repeat(43)}`,
] ) {
	response = await worker.fetch( new Request( url ) );
	assert.notEqual( response.status, 200, url );
}

response = await worker.fetch( new Request( `${callback}?code=x&state=${'a'.repeat(43)}`, { method: 'POST' } ) );
assert.equal( response.status, 405 );
console.log( 'Telegram callback relay accepts only bounded, single-use OIDC parameters and emits no-store, same-origin popup messages' );
