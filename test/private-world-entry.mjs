import assert from 'node:assert/strict';
import { App } from '../src/App.js';

globalThis.location = {
	href: 'https://elsemesh.org/',
	search: '',
	hash: '',
	origin: 'https://elsemesh.org',
	protocol: 'https:',
};
Object.defineProperty( globalThis, 'navigator', { configurable: true, value: { platform: 'test', userAgent: 'test' } } );
globalThis.localStorage = { getItem: () => null, setItem() {} };

const presentations = [];
globalThis.__ui = { setLoadingPresentation: ( title, experience ) => presentations.push( { title, experience } ) };
let providersLoaded = false;
const app = new App( {
	loadDefaultWorldPackage: async () => null,
	loadWorldProviders: async () => { providersLoaded = true; },
} );

await assert.rejects( app.init(), error => {
	assert.equal( error.code, 'WORLD_INVITE_REQUIRED' );
	assert.equal( error.message, 'Open an invite link to enter this private world.' );
	return true;
} );
assert.deepEqual( presentations, [ { title: 'Private world', experience: null } ] );
assert.equal( providersLoaded, false, 'a page without an invite or configured default world does not load world content' );
assert.equal( app.engine, undefined, 'a private landing page does not initialize the renderer' );

console.log( 'unconfigured public entry requires an invite without initializing a world' );
