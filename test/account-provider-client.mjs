import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { AccountClient } from '../src/network/AccountClient.js';

const origin = 'https://elsemesh.org';
const worldOrigin = 'https://world.example';
const previous = Object.fromEntries( [ 'fetch', 'isSecureContext', 'indexedDB', 'location', 'document', 'window', 'open', 'google', 'FB', 'ELSEMESH_CONFIG' ].map( key => [ key, globalThis[ key ] ] ) );
const records = new Map();
const calls = [];
const listeners = new Set();
let client;

function request( operation ) {
	const result = {};
	queueMicrotask( () => {
		try { result.result = operation(); result.onsuccess?.(); }
		catch ( error ) { result.error = error; result.onerror?.(); }
	} );
	return result;
}

const database = {
	createObjectStore() {},
	transaction() {
		return { objectStore: () => ({
			get: key => request( () => records.get( key ) ),
			put: ( value, key ) => request( () => records.set( key, value ) ),
			delete: key => request( () => records.delete( key ) ),
		}) };
	},
	close() {},
};

function decodeBase64URL( value ) {
	return Uint8Array.from( Buffer.from( value.replace( /-/g, '+' ).replace( /_/g, '/' ), 'base64' ) );
}

function encodeBase64URL( value ) {
	return Buffer.from( value ).toString( 'base64url' );
}

function element() {
	return {
		style: {},
		setAttribute() {},
		addEventListener() {},
		append() {},
		showModal() {},
		close() {},
		remove() {},
	};
}

globalThis.isSecureContext = true;
globalThis.location = { origin };
globalThis.indexedDB = {
	open() {
		const result = { result: database };
		queueMicrotask( () => { result.onupgradeneeded?.(); result.onsuccess?.(); } );
		return result;
	},
};
globalThis.document = { createElement: element, body: { append() {} }, head: { append() {} } };

let googleCredentialCallback;
globalThis.google = { accounts: { id: {
	initialize( options ) { googleCredentialCallback = options.callback; },
	renderButton() { googleCredentialCallback( { credential: 'mock-google-id-token' } ); },
} } };

let facebookLoginOptions;
globalThis.FB = {
	init( options ) { assert.equal( options.appId, 'mock-facebook-app' ); },
	login( callback, options ) {
		facebookLoginOptions = options;
		callback( { authResponse: { accessToken: 'mock-facebook-access-token' } } );
	},
};

const popup = {
	closed: false,
	location: {
		replace( value ) {
			const auth = new URL( value );
			queueMicrotask( () => {
				for ( const listener of listeners ) listener( {
					origin,
					source: popup,
					data: { type: 'elsemesh.telegram.oidc', state: auth.searchParams.get( 'state' ), code: 'mock-telegram-code' },
				} );
			} );
		},
	},
	close() { this.closed = true; },
};
globalThis.open = () => popup;
globalThis.window = {
	addEventListener( type, listener ) { if ( type === 'message' ) listeners.add( listener ); },
	removeEventListener( type, listener ) { if ( type === 'message' ) listeners.delete( listener ); },
};

const issuedChallenges = new Map();
let challengeNumber = 0;
let telegramState = '';

async function validateProof( body ) {
	const challenge = issuedChallenges.get( body.challengeId );
	assert.ok( challenge, 'provider request references a live account challenge' );
	const publicKey = await webcrypto.subtle.importKey( 'raw', decodeBase64URL( body.publicKey ), { name: 'Ed25519' }, false, [ 'verify' ] );
	const message = new TextEncoder().encode( `elsemesh.account-proof/1\n${ body.challengeId }\n${ challenge.nonce }\n${ origin }` );
	assert.equal( await webcrypto.subtle.verify( { name: 'Ed25519' }, publicKey, decodeBase64URL( body.proof ), message ), true, 'provider request proves the stored browser key' );
	const digest = new Uint8Array( await webcrypto.subtle.digest( 'SHA-256', decodeBase64URL( body.publicKey ) ) );
	return `sha256:${ Array.from( digest, byte => byte.toString( 16 ).padStart( 2, '0' ) ).join( '' ) }`;
}

function jsonResponse( value, status = 200 ) {
	return new Response( JSON.stringify( value ), { status, headers: { 'Content-Type': 'application/json' } } );
}

globalThis.fetch = async ( input, options = {} ) => {
	const url = new URL( String( input ) );
	assert.equal( url.origin, worldOrigin, 'provider credentials travel only to the connected world gateway' );
	assert.equal( options.credentials, 'omit', 'provider requests do not use ambient cookies' );
	assert.equal( options.cache, 'no-store', 'provider requests are not cached' );
	const body = options.body ? JSON.parse( options.body ) : null;
	calls.push( { path: url.pathname, body, authorization: options.headers?.get?.( 'Authorization' ) || '' } );

	if ( url.pathname === '/api/provider-config' ) return jsonResponse( {
		protocol: 'elsemesh.account-provider-config/1',
		googleClientId: 'mock-google-client', facebookAppId: 'mock-facebook-app', telegramClientId: 'mock-telegram-client',
	} );
	if ( url.pathname === '/api/challenge' ) {
		const challenge = { challengeId: `challenge-${ ++challengeNumber }`, nonce: `nonce-${ challengeNumber }` };
		issuedChallenges.set( challenge.challengeId, challenge );
		return jsonResponse( challenge );
	}
	if ( url.pathname === '/api/session' ) {
		assert.equal( body.credential, 'mock-google-id-token' );
		const accountKeyFingerprint = await validateProof( body );
		return jsonResponse( session( 'google', accountKeyFingerprint ) );
	}
	if ( url.pathname === '/api/session/facebook' ) {
		assert.equal( body.accessToken, 'mock-facebook-access-token' );
		const accountKeyFingerprint = await validateProof( body );
		return jsonResponse( session( 'facebook', accountKeyFingerprint ) );
	}
	if ( url.pathname === '/api/auth/telegram/start' ) {
		const accountKeyFingerprint = await validateProof( body );
		telegramState = 'mock-telegram-state';
		const authorizationURL = new URL( 'https://oauth.telegram.org/auth' );
		for ( const [ key, value ] of Object.entries( {
			client_id: 'mock-telegram-client', redirect_uri: `${ origin }/api/auth/telegram/callback`,
			response_type: 'code', state: telegramState, code_challenge_method: 'S256',
			code_challenge: 'A'.repeat( 43 ), scope: 'openid profile phone',
		} ) ) authorizationURL.searchParams.set( key, value );
		return jsonResponse( { authorizationURL: authorizationURL.href, state: telegramState, accountKeyFingerprint } );
	}
	if ( url.pathname === '/api/auth/telegram/callback' ) {
		assert.deepEqual( body, { state: telegramState, code: 'mock-telegram-code' } );
		return jsonResponse( session( 'telegram', records.get( 'account-key-fingerprint' ) ) );
	}
	if ( url.pathname === '/api/world-identity' ) {
		assert.equal( options.headers.get( 'Authorization' ), 'Bearer current-session-token' );
		return jsonResponse( { worldId: url.searchParams.get( 'worldId' ), subject: `sha256:${ 'a'.repeat( 64 ) }` } );
	}
	if ( url.pathname === '/api/world/player-identities' ) {
		const publicKey = await webcrypto.subtle.importKey( 'raw', decodeBase64URL( body.accountPublicKey ), { name: 'Ed25519' }, false, [ 'verify' ] );
		const unsigned = { protocol: body.protocol, accountPublicKey: body.accountPublicKey, grant: body.grant, action: body.action };
		const message = new TextEncoder().encode( `elsemesh.world-player-identity-submission/1\n${ canonicalJSONStringify( unsigned ) }` );
		assert.equal( await webcrypto.subtle.verify( { name: 'Ed25519' }, publicKey, decodeBase64URL( body.signature ), message ), true, 'registered-player management proves possession of the account key' );
		return jsonResponse( { protocol: body.protocol, action: body.action.action, subject: body.action.subject } );
	}
	if ( url.pathname === '/api/logout' ) return new Response( null, { status: 204 } );
	throw new Error( `Unexpected account API request: ${ options.method || 'GET' } ${ url.pathname }` );
};

function session( provider, accountKeyFingerprint ) {
	records.set( 'account-key-fingerprint', accountKeyFingerprint );
	return { sessionToken: 'current-session-token', expiresAt: Math.floor( Date.now() / 1000 ) + 3600, accountKeyFingerprint, provider };
}

function canonicalJSONStringify( value ) {
	if ( Array.isArray( value ) ) return `[${ value.map( canonicalJSONStringify ).join( ',' ) }]`;
	if ( value && typeof value === 'object' ) return `{${ Object.keys( value ).sort().map( key => `${ JSON.stringify( key ) }:${ canonicalJSONStringify( value[ key ] ) }` ).join( ',' ) }}`;
	if ( typeof value === 'string' ) return JSON.stringify( value ).replace( /[<>&\u2028\u2029]/g, character => `\\u${ character.charCodeAt( 0 ).toString( 16 ).padStart( 4, '0' )}` );
	return JSON.stringify( value );
}

try {
	client = new AccountClient( {} );
	assert.equal( await client.configureForConnector( { gateway: worldOrigin } ), true );
	assert.equal( client.config.facebookAppId, 'mock-facebook-app' );
	assert.equal( client.config.telegramClientId, 'mock-telegram-client' );

	await client.signIn();
	assert.equal( client.signedIn, true, 'Google GIS credential becomes a world-gateway account session' );
	await client.getWorldIdentity( 'elsemesh:provider-client-test' );
	const managementGrant = { protocol: 'elsemesh.world-role/1', payload: { worldId: 'elsemesh:provider-client-test', scopes: [ 'world.players.manage' ] }, signer: 'owner', signature: 'owner-signature', publicKey: 'owner-key' };
	const managedIdentity = await client.manageWorldPlayerIdentity( worldOrigin, {
		protocol: 'elsemesh.world-player-identity-submission/1', worldId: 'elsemesh:provider-client-test',
		action: 'register', subject: `sha256:${ 'b'.repeat( 64 ) }`, playerNumber: 1,
		expiresAt: Math.floor( Date.now() / 1000 ) + 3600,
	}, managementGrant );
	assert.equal( managedIdentity.action, 'register', 'account client can submit an owner-granted player registration' );
	await client.logout();

	await client.signInWithFacebook();
	assert.deepEqual( facebookLoginOptions, { scope: 'public_profile', return_scopes: true } );
	assert.equal( client.signedIn, true, 'Facebook access token becomes a world-gateway account session' );
	await client.getWorldIdentity( 'elsemesh:provider-client-test' );
	await client.logout();

	await client.signInWithTelegram();
	assert.equal( client.signedIn, true, 'Telegram OIDC callback becomes a world-gateway account session' );
	await client.getWorldIdentity( 'elsemesh:provider-client-test' );
	await client.logout();
	assert.ok( popup.closed, 'Telegram login popup closes after the callback' );
	assert.equal( listeners.size, 0, 'Telegram callback listener is removed after completion' );
	assert.equal( records.get( 'account-key' ).privateKey.extractable, false, 'provider sessions share a non-extractable browser key' );
	assert.deepEqual( calls.filter( call => call.path === '/api/world-identity' ).map( call => call.authorization ), [
		'Bearer current-session-token', 'Bearer current-session-token', 'Bearer current-session-token',
	], 'only explicit bearer sessions authorize world identity lookups' );
	console.log( 'Browser Google, Facebook, and Telegram account-client flows passed against a mock world account gateway.' );
} finally {
	if ( client?.sessionTimer ) clearTimeout( client.sessionTimer );
	for ( const [ key, value ] of Object.entries( previous ) ) {
		if ( value === undefined ) delete globalThis[ key ];
		else globalThis[ key ] = value;
	}
}
