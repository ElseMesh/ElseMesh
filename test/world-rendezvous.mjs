import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { verifySignedWorldManifest, WorldConnector } from '../src/network/WorldConnector.js';

globalThis.crypto ||= webcrypto;

function canonical( value ) {
	if ( Array.isArray( value ) ) return `[${value.map( canonical ).join( ',' )}]`;
	if ( value && typeof value === 'object' ) return `{${Object.keys( value ).sort().map( ( key ) => `${JSON.stringify( key )}:${canonical( value[ key ] )}` ).join( ',' )}}`;
	return JSON.stringify( value );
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

async function identity() {
	const pair = await crypto.subtle.generateKey( { name: 'Ed25519' }, true, [ 'sign', 'verify' ] );
	const raw = new Uint8Array( await crypto.subtle.exportKey( 'raw', pair.publicKey ) );
	const protobuf = Uint8Array.from( [ 8, 1, 18, 32, ...raw ] );
	const peerHash = Uint8Array.from( [ 0, protobuf.length, ...protobuf ] );
	return { pair, protobuf, peerId: base58( peerHash ) };
}

async function signedDocument( protocol, payload, signer ) {
	const unsigned = { protocol, signer: signer.peerId, publicKey: Buffer.from( signer.protobuf ).toString( 'base64' ), payload };
	const signature = new Uint8Array( await crypto.subtle.sign( 'Ed25519', signer.pair.privateKey, new TextEncoder().encode( canonical( unsigned ) ) ) );
	return { ...unsigned, signature: Buffer.from( signature ).toString( 'base64' ) };
}

function emit( socket, type, data ) {
	const event = new Event( type );
	Object.defineProperty( event, 'data', { value: data } );
	socket.dispatchEvent( event );
}

const owner = await identity();
const legacyDestinationPayload = {
	protocol: 'elsemesh.world/1', worldId: 'elsemesh:legacy-destination', ownerPeerId: owner.peerId, authorityPeerId: owner.peerId,
	authorityEpoch: 1, version: 3, discoverable: false, title: 'Legacy destination', updatedAt: Math.floor( Date.now() / 1000 ),
	rules: { gravity: 1, maxVisitors: 8, spawnRadius: 8, avatarComplexity: 1000, physicsProfile: 'elsemesh-default', requiredFeatures: [ 'elsemesh.static-glb/1', 'elsemesh.portal-handoff/1', 'elsemesh.portal-preview-static/1' ] },
	assets: [
		{ id: `sha256:${'a'.repeat( 64 )}`, bytes: 8, kind: 'glb', priority: 'portal-preview' },
		{ id: `sha256:${'b'.repeat( 64 )}`, bytes: 8, kind: 'glb', priority: 'visible' },
	],
	objects: [
		{ id: 'elsemesh-object:legacy-placeholder', kind: 'asset-instance', label: 'Old placeholder', assetId: `sha256:${'a'.repeat( 64 )}`, priority: 'portal-preview', transform: { position: [ 0, 0, 0 ], yaw: 0 }, scale: [ 1, 1, 1 ], collision: { enabled: false, shape: 'none' } },
		{ id: 'elsemesh-object:legacy-main', kind: 'asset-instance', label: 'Destination object', assetId: `sha256:${'b'.repeat( 64 )}`, priority: 'visible', replacesObjectId: 'elsemesh-object:legacy-placeholder', transform: { position: [ 0, 0, -4 ], yaw: 0 }, scale: [ 1, 1, 1 ], collision: { enabled: false, shape: 'none' } },
	], components: [], portals: [], hosts: [],
};
const legacySigned = await signedDocument( 'elsemesh.world/1', legacyDestinationPayload, owner );
await assert.rejects( verifySignedWorldManifest( legacySigned ), /retired portal-preview|required feature|invalid streaming priority/i, 'new clients reject legacy signed manifests and never rewrite destination-owned signed content' );
const oldPriorityOnly = structuredClone( legacyDestinationPayload );
oldPriorityOnly.rules.requiredFeatures = [ 'elsemesh.static-glb/1', 'elsemesh.portal-handoff/1' ];
await assert.rejects( verifySignedWorldManifest( await signedDocument( 'elsemesh.world/1', oldPriorityOnly, owner ) ), /invalid asset reference/i, 'old priority tokens are not accepted as runtime aliases' );
const oldReplacementOnly = structuredClone( legacyDestinationPayload );
oldReplacementOnly.assets.forEach( asset => { asset.priority = 'visible'; } );
oldReplacementOnly.objects.forEach( object => { object.priority = 'visible'; } );
oldReplacementOnly.rules.requiredFeatures = [ 'elsemesh.static-glb/1', 'elsemesh.portal-handoff/1' ];
await assert.rejects( verifySignedWorldManifest( await signedDocument( 'elsemesh.world/1', oldReplacementOnly, owner ) ), /unsupported object field/i, 'old replacesObjectId records are rejected instead of being silently dropped' );
const worldId = 'elsemesh:rendezvous-test';
const now = Math.floor( Date.now() / 1000 );
let node = await signedDocument( 'elsemesh.node/1', {
	protocol: 'elsemesh.node/1', nodeId: owner.peerId, gateway: '', rendezvous: true,
	worldIds: [ worldId ], zeroTierNodeId: '0123456789', zeroTierNetworkId: 'e3918db4832a3056',
	issuedAt: now, expiresAt: now + 600,
}, owner );
const manifest = await signedDocument( 'elsemesh.world/1', {
	protocol: 'elsemesh.world/1', worldId, ownerPeerId: owner.peerId, authorityPeerId: owner.peerId,
	authorityEpoch: 1, version: 1, discoverable: true, title: 'Rendezvous test',
	rules: { gravity: 1, maxVisitors: 8, spawnRadius: 8, avatarComplexity: 1000, physicsProfile: 'elsemesh-default' },
	assets: [], objects: [], components: [], portals: [], hosts: [], updatedAt: now,
}, owner );

const oldFetch = globalThis.fetch;
const OldSubtleImportKey = globalThis.crypto.subtle.importKey;
const OldWebSocket = globalThis.WebSocket;
const OldRTCPeerConnection = globalThis.RTCPeerConnection;
const socketURLs = [];
const socketFrames = [];
const candidateFrames = [];
const offerSDPs = [];
let connector;
let rejectPublicGateway = false;
let rejectAllConnections = false;
let gatheringStaysOpenAfterPublicCandidate = false;
let emitLateCandidate = false;
let omitRegionHeaders = false;
let omitSuccessRegionHeaders = false;
let regionResponseOverride = null;
let allowGatewayRegionData = false;
const largeRegionBytes = Uint8Array.from( { length: 278_063 }, ( _, index ) => index % 251 );
const largeRegionBody = Buffer.from( largeRegionBytes ).toString( 'base64' );

globalThis.fetch = async ( input ) => {
	const url = new URL( input );
	if ( url.pathname === '/.well-known/elsemesh/node' ) return { ok: true, json: async () => node };
	if ( url.pathname === '/v1/zerotier/e3918db4832a3056/0123456789' ) return { ok: true, json: async () => ( { networkId: 'e3918db4832a3056', nodeId: '0123456789', worldIds: [ worldId ], providers: [ node ] } ) };
	if ( url.pathname === `/v1/worlds/${encodeURIComponent( worldId )}` ) return { ok: true, json: async () => ( { providers: [ node ] } ) };
	throw new Error( `Unexpected resolver request ${url.pathname}` );
};

globalThis.WebSocket = class extends EventTarget {
	static OPEN = 1;
	static CONNECTING = 0;
	static CLOSING = 2;
	static CLOSED = 3;
	constructor( url ) {
		super();
		socketURLs.push( String( url ) );
		this.url = String( url );
		this.readyState = WebSocket.CONNECTING;
		queueMicrotask( () => {
			if ( rejectAllConnections || rejectPublicGateway && this.url.includes( 'owner.example' ) ) { emit( this, 'error' ); return; }
			this.readyState = WebSocket.OPEN;
			emit( this, 'open' );
		} );
	}
	send( raw ) {
		const request = JSON.parse( raw );
		socketFrames.push( request.type );
		if ( request.type === 'connect' ) emit( this, 'message', JSON.stringify( { type: 'connected', worldId, nodeId: owner.peerId, targetPeerId: owner.peerId, manifestProtocol: 'elsemesh.world/1', signalSessionId: 'a'.repeat( 32 ), iceServers: [ { urls: [ 'stun:stun.example:3478' ] } ] } ) );
		else if ( request.type === 'webrtc.offer' ) {
			if ( this.url.includes( '/v1/signal/' ) ) assert.equal( request.signalSessionId, 'a'.repeat( 32 ) );
			else assert.equal( request.signalSessionId, undefined, 'public gateway WebRTC setup does not carry a rendezvous session ID' );
			offerSDPs.push( request.sdp );
			emit( this, 'message', JSON.stringify( { type: 'webrtc.answer', worldId, requestId: request.requestId, sdp: 'answer' } ) );
		} else if ( request.type === 'webrtc.candidate' ) candidateFrames.push( request.candidate );
		else if ( request.type === 'manifest.get' && this.url.startsWith( 'ws://172.22.0.1:4333/' ) ) {
			emit( this, 'message', JSON.stringify( { type: 'manifest', worldId, requestId: request.requestId, document: manifest } ) );
		}
		else if ( request.type === 'region.get' && allowGatewayRegionData && this.url === 'wss://owner.example/gateway' ) {
			assert.equal( request.contentCapability, 'c'.repeat( 64 ), 'public world-data region requests carry the admitted content capability' );
			const bytes = Buffer.from( 'selected dynamic region bytes' );
			emit( this, 'message', JSON.stringify( {
				type: 'region.response', worldId, requestId: request.requestId, regionStatus: 200,
				regionHeaders: { 'Content-Type': 'application/octet-stream' }, regionBody: bytes.toString( 'base64' ),
			} ) );
		}
		else throw new Error( `world data must not be sent over signaling (${request.type})` );
	}
	close() { this.readyState = WebSocket.CLOSED; emit( this, 'close' ); }
};

class FakeChannel extends EventTarget {
	constructor() { super(); this.readyState = 'connecting'; this.label = 'elsemesh.world/1'; this.ordered = true; }
	send( raw ) {
		const request = JSON.parse( raw );
		if ( request.type === 'manifest.get' ) {
			queueMicrotask( () => emit( this, 'message', JSON.stringify( { type: 'manifest', worldId, requestId: request.requestId, document: manifest } ) ) );
			return;
		}
		assert.equal( request.type, 'region.get' );
		if ( regionResponseOverride ) {
			queueMicrotask( () => emit( this, 'message', JSON.stringify( { ...regionResponseOverride, requestId: request.requestId } ) ) );
			return;
		}
		if ( omitRegionHeaders ) {
			queueMicrotask( () => emit( this, 'message', JSON.stringify( {
				type: 'region.response', worldId, requestId: request.requestId, regionStatus: 304, regionBody: '',
			} ) ) );
			return;
		}
		const chunkSize = 32 << 10;
		const chunkCount = Math.ceil( largeRegionBody.length / chunkSize );
		queueMicrotask( () => {
			emit( this, 'message', JSON.stringify( {
				type: 'region.response', worldId, requestId: request.requestId, regionStatus: 200,
				...( omitSuccessRegionHeaders ? {} : { regionHeaders: { 'Content-Type': 'application/octet-stream' } } ), regionBody: '',
				regionBodyLength: largeRegionBody.length, regionBodyChunks: chunkCount, regionBodyChunkSize: chunkSize,
			} ) );
			for ( let regionChunkIndex = 0; regionChunkIndex < chunkCount; regionChunkIndex ++ ) {
				const offset = regionChunkIndex * chunkSize;
				emit( this, 'message', JSON.stringify( {
					type: 'region.response.chunk', worldId, requestId: request.requestId, regionChunkIndex,
					regionBodyChunk: largeRegionBody.slice( offset, offset + chunkSize ),
				} ) );
			}
		} );
	}
}

globalThis.RTCPeerConnection = class extends EventTarget {
	constructor( config ) { super(); this.iceServers = config.iceServers; this.iceGatheringState = gatheringStaysOpenAfterPublicCandidate ? 'gathering' : 'complete'; this.iceConnectionState = 'new'; this.connectionState = 'new'; }
	createDataChannel() { return this.channel = new FakeChannel(); }
	async createOffer() { return { type: 'offer', sdp: 'offer' }; }
	async setLocalDescription( offer ) {
		this.localDescription = { ...offer };
		if ( gatheringStaysOpenAfterPublicCandidate ) setTimeout( () => {
			const candidate = { candidate: 'candidate:1 1 udp 100 203.0.113.7 50000 typ srflx raddr 192.0.2.4 rport 50000', type: 'srflx' };
			this.localDescription.sdp += `\r\na=${candidate.candidate}`;
			const event = new Event( 'icecandidate' );
			Object.defineProperty( event, 'candidate', { value: candidate } );
			this.dispatchEvent( event );
		}, 0 );
	}
	async setRemoteDescription() {
		this.iceConnectionState = 'completed';
		this.connectionState = 'connected';
		this.dispatchEvent( new Event( 'iceconnectionstatechange' ) );
		this.dispatchEvent( new Event( 'connectionstatechange' ) );
		if ( emitLateCandidate ) {
			const event = new Event( 'icecandidate' );
			Object.defineProperty( event, 'candidate', { value: { candidate: 'candidate:2 1 udp 90 198.51.100.8 50001 typ host', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'test' } } );
			this.dispatchEvent( event );
		}
		this.channel.readyState = 'open'; queueMicrotask( () => emit( this.channel, 'open' ) );
	}
	async getStats() {
		return new Map( [
			[ 'pair-1', { id: 'pair-1', type: 'candidate-pair', state: 'succeeded', selected: true, localCandidateId: 'local-1', remoteCandidateId: 'remote-1', currentRoundTripTime: 0.0426 } ],
			[ 'local-1', { id: 'local-1', type: 'local-candidate', candidateType: 'host', protocol: 'udp', address: '192.0.2.10' } ],
			[ 'remote-1', { id: 'remote-1', type: 'remote-candidate', candidateType: 'srflx', protocol: 'udp', address: '203.0.113.20' } ],
		] );
	}
	close() { this.connectionState = 'closed'; }
};

try {
	connector = new WorldConnector( { zeroTierNodeId: '0123456789', zeroTierNetworkId: 'e3918db4832a3056', directory: 'https://resolver.example' } );
	const loaded = await connector.getManifest();
	assert.equal( loaded.worldId, worldId );
	assert.equal( connector.getConnectionDiagnostics().selected.route, 'rendezvous', 'diagnostics report the selected signaling route category' );
	assert.equal( connector.getConnectionDiagnostics().selected.transport, 'webrtc', 'diagnostics report that world data moved over direct WebRTC' );
	assert.ok( connector.getConnectionDiagnostics().webRTC.states.some( state => state.iceConnectionState === 'completed' && state.connectionState === 'connected' ), 'diagnostics preserve the successful WebRTC and ICE states' );
	assert.deepEqual( connector.getConnectionDiagnostics().webRTC.selectedCandidatePair, {
		atMs: connector.getConnectionDiagnostics().webRTC.selectedCandidatePair.atMs,
		state: 'succeeded', localCandidateType: 'host', remoteCandidateType: 'srflx',
		localProtocol: 'udp', remoteProtocol: 'udp', relayProtocol: null, currentRoundTripTimeMs: 43,
	} );
	assert.ok( connector.getConnectionDiagnostics().transfers.serializedMessageBytes.websocket.sent > 0, 'rendezvous signaling messages are counted on WebSocket' );
	assert.ok( connector.getConnectionDiagnostics().transfers.serializedMessageBytes.webrtc.sent > 0 && connector.getConnectionDiagnostics().transfers.serializedMessageBytes.webrtc.received > 0, 'WebRTC data messages are counted in both directions' );
	assert.equal( connector.nodeId, owner.peerId );
	assert.equal( connector.gateway, '', 'a gateway-less record uses the signaling rendezvous' );
	assert.deepEqual( socketURLs, [ `wss://resolver.example/v1/signal/e3918db4832a3056/0123456789/${encodeURIComponent( worldId )}` ] );
	assert.deepEqual( socketFrames, [ 'connect', 'webrtc.offer' ], 'the Worker receives signaling only; manifest data travels over the WebRTC channel' );
	const regionResponse = await connector.requestRegionProvider( 'https://worldd.invalid/v1/regions/candidate/cells' );
	assert.equal( regionResponse.status, 200 );
	assert.deepEqual( new Uint8Array( await regionResponse.arrayBuffer() ), largeRegionBytes, 'large region responses are reassembled from ordered WebRTC chunks' );
	assert.equal( connector.getConnectionDiagnostics().transfers.payloadBytes.worldd, largeRegionBytes.byteLength, 'dynamic-region payload bytes are included in the worldd total' );
	assert.equal( JSON.stringify( connector.getConnectionDiagnostics() ).includes( '203.0.113.20' ), false, 'candidate IP addresses are omitted from browser diagnostics' );
	omitSuccessRegionHeaders = true;
	const headerlessSuccessRegionResponse = await connector.requestRegionProvider( 'https://worldd.invalid/v1/regions/candidate/cells' );
	assert.equal( headerlessSuccessRegionResponse.status, 200, 'a successful region response may omit optional headers on the wire' );
	assert.deepEqual( new Uint8Array( await headerlessSuccessRegionResponse.arrayBuffer() ), largeRegionBytes, 'a successful headerless region response still reassembles its body' );
	omitSuccessRegionHeaders = false;
	omitRegionHeaders = true;
	const notModifiedRegionResponse = await connector.requestRegionProvider( 'https://worldd.invalid/v1/regions/candidate/cells', { headers: { 'If-None-Match': '"cached-region"' } } );
	assert.equal( notModifiedRegionResponse.status, 304, 'valid cache revalidation may omit empty region headers on the wire' );
	assert.equal( notModifiedRegionResponse.headers.get( 'ETag' ), null );
	omitRegionHeaders = false;
	regionResponseOverride = { type: 'region.response', worldId, regionStatus: 'invalid', regionBody: '' };
	await assert.rejects( connector.requestRegionProvider( 'https://worldd.invalid/v1/regions/candidate/cells' ), /HTTP status is invalid/, 'a malformed dynamic-region response identifies the rejected protocol field' );
	regionResponseOverride = null;
	connector.close();
	gatheringStaysOpenAfterPublicCandidate = true;
	socketFrames.length = 0;
	offerSDPs.length = 0;
	const partialGathering = new WorldConnector( { zeroTierNodeId: '0123456789', zeroTierNetworkId: 'e3918db4832a3056', directory: 'https://resolver.example' } );
	assert.equal( ( await partialGathering.getManifest() ).worldId, worldId, 'the rendezvous proceeds once a public candidate exists even if ICE gathering stays open' );
	assert.match( offerSDPs[ 0 ], /typ srflx/, 'the one-shot offer includes the gathered server-reflexive candidate' );
	assert.deepEqual( socketFrames, [ 'connect', 'webrtc.offer' ], 'partial gathering still uses signaling for setup only' );
	partialGathering.close();
	emitLateCandidate = true;
	socketFrames.length = 0;
	candidateFrames.length = 0;
	const trickle = new WorldConnector( { zeroTierNodeId: '0123456789', zeroTierNetworkId: 'e3918db4832a3056', directory: 'https://resolver.example' } );
	assert.equal( ( await trickle.getManifest() ).worldId, worldId );
	assert.deepEqual( socketFrames, [ 'connect', 'webrtc.offer', 'webrtc.candidate' ], 'late ICE candidates use a signaling-only frame after the offer/answer exchange' );
	assert.deepEqual( candidateFrames, [ { candidate: 'candidate:2 1 udp 90 198.51.100.8 50001 typ host', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'test' } ] );
	trickle.close();
	emitLateCandidate = false;
	gatheringStaysOpenAfterPublicCandidate = false;
	node = await signedDocument( 'elsemesh.node/1', { ...node.payload, gateway: 'https://owner.example' }, owner );
	rejectPublicGateway = true;
	socketURLs.length = 0;
	socketFrames.length = 0;
	const rendezvousFallback = new WorldConnector( { zeroTierNodeId: '0123456789', zeroTierNetworkId: 'e3918db4832a3056', directory: 'https://resolver.example' } );
	await rendezvousFallback.getManifest();
	assert.equal( rendezvousFallback.nodeId, owner.peerId );
	assert.deepEqual( socketURLs, [ 'wss://owner.example/gateway', `wss://resolver.example/v1/signal/e3918db4832a3056/0123456789/${encodeURIComponent( worldId )}` ], 'a failed public gateway falls through to the HostID signaling room' );
	assert.deepEqual( socketFrames, [ 'connect', 'webrtc.offer' ], 'fallback still keeps manifest traffic off the Worker' );
	rendezvousFallback.close();
	rejectPublicGateway = false;
	node = await signedDocument( 'elsemesh.node/1', { ...node.payload, zeroTierGateway: 'http://172.22.0.1:4333' }, owner );
	socketURLs.length = 0;
	socketFrames.length = 0;
	offerSDPs.length = 0;
	const zeroTierPrimary = new WorldConnector( {
		worldId, zeroTierGateway: 'http://172.22.0.1:4333', ownerNodeId: owner.peerId,
		requestLocalNetworkAccess: attempt => attempt(),
	} );
	assert.equal( ( await zeroTierPrimary.getManifest() ).worldId, worldId, 'the direct ZeroTier route serves the world when reachable' );
	assert.deepEqual( socketURLs, [ 'ws://172.22.0.1:4333/gateway' ], 'the invite locator is attempted before any public provider route' );
	assert.deepEqual( socketFrames, [ 'connect', 'manifest.get' ], 'a working ZeroTier route carries world requests directly over its WebSocket' );
	assert.equal( offerSDPs.length, 0, 'a working ZeroTier route is not opportunistically upgraded to WebRTC' );
	assert.equal( zeroTierPrimary.getConnectionDiagnostics().selected.transport, 'websocket', 'diagnostics report ZeroTier WebSocket as the selected primary transport' );
	zeroTierPrimary.close();

	rejectAllConnections = true;
	socketURLs.length = 0;
	const unreachableWithPrivateRoute = new WorldConnector( {
		zeroTierNodeId: '0123456789', zeroTierNetworkId: 'e3918db4832a3056', directory: 'https://resolver.example',
		requestLocalNetworkAccess: attempt => attempt(),
	} );
	await assert.rejects( unreachableWithPrivateRoute.getManifest(), error => error.code === 'WORLD_PUBLIC_PATH_UNAVAILABLE' && error.reason === 'PUBLIC_PATH_UNAVAILABLE', 'a failed public route is identified after the signed private route and normal public attempt both fail' );
	assert.ok( unreachableWithPrivateRoute.zeroTierGateway, 'the failed connection retains the signed private gateway needed by the onboarding prompt' );
	assert.deepEqual( socketURLs, [ 'ws://172.22.0.1:4333/gateway', 'wss://owner.example/gateway', `wss://resolver.example/v1/signal/e3918db4832a3056/0123456789/${encodeURIComponent( worldId )}` ], 'the signed private path is tried before the public gateway and rendezvous fallback' );
	unreachableWithPrivateRoute.close();
	rejectAllConnections = false;
	globalThis.crypto.subtle.importKey = async () => { throw new DOMException( 'Ed25519 is not available', 'NotSupportedError' ); };
	const unsupportedSigning = new WorldConnector( { zeroTierNodeId: '0123456789', zeroTierNetworkId: 'e3918db4832a3056', directory: 'https://resolver.example' } );
	assert.equal( ( await unsupportedSigning.getManifest() ).worldId, worldId, 'the bundled Ed25519 fallback verifies providers when native WebCrypto Ed25519 is unavailable' );
	unsupportedSigning.close();
	globalThis.crypto.subtle.importKey = OldSubtleImportKey;
	globalThis.RTCPeerConnection = undefined;
	allowGatewayRegionData = true;
	socketURLs.length = 0;
	socketFrames.length = 0;
	const worldDataGateway = new WorldConnector( {
		worldId, nodeId: owner.peerId, gateway: 'https://owner.example', gatewayDataPolicy: 'world-data', contentCapability: 'c'.repeat( 64 ),
	} );
	const gatewayRegionResponse = await worldDataGateway.requestRegionProvider( 'https://owner.example/v1/regions/cells' );
	assert.equal( gatewayRegionResponse.status, 200, 'world-data policy allows an admitted dynamic-region response over the public gateway' );
	assert.equal( await gatewayRegionResponse.text(), 'selected dynamic region bytes' );
	assert.deepEqual( socketFrames, [ 'connect', 'region.get' ], 'the signed world-data policy permits only the requested region RPC over WSS' );
	worldDataGateway.close();
	allowGatewayRegionData = false;
	socketURLs.length = 0;
	socketFrames.length = 0;
	const controlOnlyGateway = new WorldConnector( {
		worldId, nodeId: owner.peerId, gateway: 'https://owner.example', gatewayDataPolicy: 'control-only',
	} );
	await assert.rejects( controlOnlyGateway.requestRegionProvider( 'https://owner.example/v1/regions/cells' ), error => error.reason === 'DIRECT_DATA_CHANNEL_REQUIRED', 'control-only gateways still refuse dynamic-region data over WSS' );
	assert.deepEqual( socketFrames, [ 'connect' ], 'control-only mode does not send the region request to the public gateway' );
	controlOnlyGateway.close();

	const unsupported = new WorldConnector( { zeroTierNodeId: '0123456789', zeroTierNetworkId: 'e3918db4832a3056', directory: 'https://resolver.example' } );
	await assert.rejects( unsupported.getManifest(), /does not support WebRTC required by the signaling rendezvous/ );
	unsupported.close();
	console.log( 'ok signaling-only discovery, authenticated WebRTC setup, and direct data-channel manifest transfer' );
} finally {
	connector?.close();
	globalThis.fetch = oldFetch;
	globalThis.crypto.subtle.importKey = OldSubtleImportKey;
	if ( OldWebSocket === undefined ) delete globalThis.WebSocket;
	else globalThis.WebSocket = OldWebSocket;
	if ( OldRTCPeerConnection === undefined ) delete globalThis.RTCPeerConnection;
	else globalThis.RTCPeerConnection = OldRTCPeerConnection;
}
