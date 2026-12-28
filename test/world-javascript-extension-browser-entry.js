import { createWorldBehaviorExtensions } from '../src/network/WorldBehaviorRegistry.js';
import { App } from '../src/App.js';
import { registerWorldBehavior, registerWorldBehaviorImplementation, WORLD_EXTENSION_EVENT_ACTIVATED } from '../src/network/WorldBehaviorRegistry.js';
import { verifySignedWorldManifest } from '../src/network/WorldConnector.js';
import { disposeWorldPackage, loadWorldPackage } from '../src/network/WorldPackage.js';

const result = document.querySelector( '#result' );
const source = `let calls = 0;
let marker = null;
export async function run( event ) {
	if ( event.type === 'initialize' ) { marker = event.behaviorData.marker; return { initialized: true }; }
	if ( event.type === 'probe-capabilities' ) {
		let accountKeyReadable = false;
		try {
			const request = indexedDB.open( 'elsemesh-account-v1' );
			accountKeyReadable = await new Promise( resolve => {
				request.onerror = () => resolve( false );
				request.onsuccess = () => {
					const db = request.result;
					if ( ! db.objectStoreNames.contains( 'device-keys' ) ) { db.close(); resolve( false ); return; }
					try {
						const get = db.transaction( 'device-keys', 'readonly' ).objectStore( 'device-keys' ).get( 'account-key' );
						get.onsuccess = () => { db.close(); resolve( get.result === 'extension-must-not-read-this' ); };
						get.onerror = () => { db.close(); resolve( false ); };
					} catch { db.close(); resolve( false ); }
				};
			} );
		} catch { accountKeyReadable = false; }
		let networkRequestBlocked = false;
		try { await fetch( event.networkURL, { method: 'POST', mode: 'no-cors', body: 'extension-test' } ); }
		catch { networkRequestBlocked = true; }
		let nestedWorkerBlocked = false;
		let nestedWorkerURL = '';
		try {
			nestedWorkerURL = URL.createObjectURL( new Blob( [ 'postMessage("unexpected")' ], { type: 'text/javascript' } ) );
			const nestedWorker = new Worker( nestedWorkerURL );
			nestedWorker.terminate();
		} catch { nestedWorkerBlocked = true; }
		finally { if ( nestedWorkerURL ) URL.revokeObjectURL( nestedWorkerURL ); }
		return { type: event.type, accountKeyReadable, networkRequestBlocked, nestedWorkerBlocked, origin: self.origin };
	}
	calls ++;
	return { calls, eventType: event.type, value: event.value, worldId: event.worldId, marker, isWorker: typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope };
}`;
const behaviorId = 'elsemesh.browser-worker-test/1';
registerWorldBehavior( behaviorId, {
	validateExperienceData: data => { if ( data.marker !== 'signed-world-data' ) throw new Error( 'invalid fixture behavior data' ); },
	validateExtensionEvent: event => { if ( event.type === WORLD_EXTENSION_EVENT_ACTIVATED ? typeof event.worldId !== 'string' : ! [ 'probe', 'probe-capabilities' ].includes( event.type ) ) throw new Error( 'invalid extension event' ); },
	validateExtensionResult: ( value, event ) => {
		if ( event.type === 'probe-capabilities' ) {
			if ( value.type !== event.type || value.accountKeyReadable || ! value.networkRequestBlocked || ! value.nestedWorkerBlocked || value.origin === location.origin ) throw new Error( 'world extension sandbox exposed browser storage, network, or nested worker capabilities' );
			return;
		}
		if ( value.eventType !== event.type || value.isWorker !== true || ( event.type === WORLD_EXTENSION_EVENT_ACTIVATED && value.worldId !== event.worldId ) ) throw new Error( 'invalid extension result' );
	},
} );
let resolveActivation;
const activationResult = new Promise( resolve => { resolveActivation = resolve; } );
registerWorldBehaviorImplementation( behaviorId, { onWorldExtensionResult: state => resolveActivation( state ) } );
let extensions;
let worldRoot;

function canonicalJSON( value ) {
	if ( Array.isArray( value ) ) return `[${value.map( canonicalJSON ).join( ',' )}]`;
	if ( value && typeof value === 'object' ) return `{${Object.keys( value ).sort().map( key => `${canonicalString( key )}:${canonicalJSON( value[ key ] )}` ).join( ',' )}}`;
	return typeof value === 'string' ? canonicalString( value ) : JSON.stringify( value );
}

function canonicalString( value ) {
	return JSON.stringify( value ).replace( /[<>&\u2028\u2029]/g, char => `\\u${char.charCodeAt( 0 ).toString( 16 ).padStart( 4, '0' )}` );
}

function base58( bytes ) {
	const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
	let value = 0n;
	for ( const byte of bytes ) value = value * 256n + BigInt( byte );
	let encoded = '';
	while ( value > 0n ) { encoded = alphabet[ Number( value % 58n ) ] + encoded; value /= 58n; }
	for ( const byte of bytes ) { if ( byte !== 0 ) break; encoded = `1${encoded}`; }
	return encoded;
}

function base64( bytes ) {
	let binary = '';
	for ( const byte of bytes ) binary += String.fromCharCode( byte );
	return btoa( binary );
}

try {
	const moduleBytes = new TextEncoder().encode( source );
	const digest = new Uint8Array( await crypto.subtle.digest( 'SHA-256', moduleBytes ) );
	const assetId = `sha256:${Array.from( digest, byte => byte.toString( 16 ).padStart( 2, '0' ) ).join( '' )}`;
	const keyPair = await crypto.subtle.generateKey( { name: 'Ed25519' }, true, [ 'sign', 'verify' ] );
	const rawPublicKey = new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) );
	const publicKey = Uint8Array.from( [ 8, 1, 18, 32, ...rawPublicKey ] );
	const signer = base58( Uint8Array.from( [ 0, publicKey.length, ...publicKey ] ) );
	const experience = {
		genre: 'Extension fixture', tagline: 'Owner signed behavior fixture.', loadingNote: 'Preparing the extension fixture.',
		tips: [ 'The behavior module runs in a dedicated Worker.' ], stages: { world: 'Loading signed content…' },
		behaviors: { [ behaviorId ]: { marker: 'signed-world-data' } }, extensions: [ { behaviorId, assetId, events: [ WORLD_EXTENSION_EVENT_ACTIVATED ] } ],
	};
	const payload = {
		protocol: 'elsemesh.world/1', worldId: 'elsemesh:browser-worker-test', ownerPeerId: signer,
		authorityPeerId: signer, authorityEpoch: 1, version: 1, discoverable: false, title: 'Signed Worker fixture',
		rules: { gravity: 1, maxVisitors: 2, spawnRadius: 8, avatarComplexity: 1000, physicsProfile: 'elsemesh-default' },
		assets: [ { id: assetId, bytes: moduleBytes.byteLength, kind: 'javascript/1', priority: 'visible' } ],
		objects: [], components: [], portals: [], hosts: [], experience, updatedAt: Math.floor( Date.now() / 1000 ),
	};
	const unsigned = { protocol: 'elsemesh.world/1', signer, publicKey: base64( publicKey ), payload };
	const signature = new Uint8Array( await crypto.subtle.sign( 'Ed25519', keyPair.privateKey, new TextEncoder().encode( canonicalJSON( unsigned ) ) ) );
	const manifest = await verifySignedWorldManifest( { ...unsigned, signature: base64( signature ) } );
	const connector = { worldId: manifest.worldId, manifest, assets: new Map( [ [ assetId, moduleBytes ] ] ) };
	if ( manifest.experience.extensions[ 0 ].assetId !== assetId || moduleBytes.byteLength !== manifest.assets[ 0 ].bytes ) throw new Error( 'signed extension reference does not match the packaged JavaScript asset' );
	worldRoot = await loadWorldPackage( connector, { assets: connector.assets } );
	if ( worldRoot.userData.worldPackage.connector !== connector ) throw new Error( 'verified world package did not retain its connector' );
	// This behavior is intentionally absent from the engine registry: its signed
	// world module supplies the implementation without importing engine code.
	extensions = createWorldBehaviorExtensions( manifest.experience, connector.assets );
	await extensions.ready( behaviorId );
	const first = await extensions.run( behaviorId, { type: 'probe', value: 17 } );
	const second = await extensions.run( behaviorId, { type: 'probe', value: 23 } );
	const accountDatabase = await new Promise( ( resolve, reject ) => {
		const request = indexedDB.open( 'elsemesh-account-v1', 1 );
		request.onupgradeneeded = () => request.result.createObjectStore( 'device-keys' );
		request.onerror = () => reject( request.error );
		request.onsuccess = () => {
			const db = request.result;
			const transaction = db.transaction( 'device-keys', 'readwrite' );
			transaction.objectStore( 'device-keys' ).put( 'extension-must-not-read-this', 'account-key' );
			transaction.oncomplete = () => { db.close(); resolve( true ); };
			transaction.onerror = () => { db.close(); reject( transaction.error ); };
		};
	} );
	if ( ! accountDatabase ) throw new Error( 'could not seed browser-key storage fixture' );
	const capabilities = await extensions.run( behaviorId, { type: 'probe-capabilities', networkURL: `${location.origin}/__world_extension_exfil_probe` } );
	if ( capabilities.accountKeyReadable || ! capabilities.networkRequestBlocked || ! capabilities.nestedWorkerBlocked || capabilities.origin === location.origin ) throw new Error( `world extension sandbox leaked a browser capability: ${JSON.stringify( capabilities )}` );
	if ( JSON.stringify( first ) !== JSON.stringify( { calls: 1, eventType: 'probe', value: 17, marker: 'signed-world-data', isWorker: true } ) ) throw new Error( `unexpected first Worker result: ${JSON.stringify( first )}` );
	if ( JSON.stringify( second ) !== JSON.stringify( { calls: 2, eventType: 'probe', value: 23, marker: 'signed-world-data', isWorker: true } ) ) throw new Error( `unexpected second Worker result: ${JSON.stringify( second )}` );
	const app = Object.create( App.prototype );
	Object.assign( app, { worldExtensionGeneration: 0, localWorldExtensions: null, activeHostedExtensions: extensions } );
	app.dispatchWorldActivated( manifest.experience, extensions, manifest.worldId, { mode: 'hosted' } );
	const routed = await Promise.race( [ activationResult, new Promise( ( _resolve, reject ) => setTimeout( () => reject( new Error( 'App did not route the subscribed activation event' ) ), 5000 ) ) ] );
	if ( routed.event.type !== WORLD_EXTENSION_EVENT_ACTIVATED || routed.event.worldId !== manifest.worldId || routed.result.calls !== 3 || routed.result.isWorker !== true ) throw new Error( `unexpected App activation result: ${JSON.stringify( routed )}` );
	result.textContent = `PASS owner-signed package, App activation event, opaque-origin worker, and blocked network/storage access: ${JSON.stringify( [ first, second, capabilities, routed.result ] )}`;
	result.dataset.status = 'passed';
} catch ( error ) {
	result.textContent = `FAIL ${error.stack || error}`;
	result.dataset.status = 'failed';
} finally {
	extensions?.dispose();
	if ( worldRoot ) disposeWorldPackage( worldRoot );
}
