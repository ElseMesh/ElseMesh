import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createWorldInviteURL, validZeroTierGateway, WorldConnector, worldLinkFromLocation } from '../src/network/WorldConnector.js';
import { encodeWorldInviteTicket } from '../src/network/WorldInvite.js';

globalThis.crypto ||= webcrypto;
assert.equal( validZeroTierGateway( 'http://172.22.20.4:43127' ), true, 'ElseMesh ZeroTier IPv4 gateways are accepted' );
for ( const address of [ 'http://10.147.20.4:43127', 'http://172.23.20.4:43127', 'http://192.168.1.2:43127', 'http://[fd00::1]:43127' ] ) {
	assert.equal( validZeroTierGateway( address ), false, `${address} is outside the configured ElseMesh ZeroTier range` );
}
let localNetworkPermission = 'granted';
let localNetworkPermissionWaitMs = 0;
let localNetworkPermissionQueryFails = false;
let localNetworkFetchFails = false;
const localNetworkPermissionStatus = new EventTarget();
Object.defineProperty( localNetworkPermissionStatus, 'state', { get: () => localNetworkPermission } );
Object.defineProperty( globalThis, 'navigator', {
	configurable: true,
	value: { permissions: { query: async ( descriptor ) => {
		assert.equal( descriptor.name, 'local-network', 'the browser asks only for the granular local-network permission' );
		if ( localNetworkPermissionQueryFails ) throw new TypeError( 'local-network is not a recognized permission name' );
		return localNetworkPermissionStatus;
	} } },
} );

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

async function signedDocument( protocol, payload, id ) {
	const unsigned = { protocol, signer: id.peerId, publicKey: Buffer.from( id.protobuf ).toString( 'base64' ), payload };
	const signature = new Uint8Array( await crypto.subtle.sign( 'Ed25519', id.pair.privateKey, new TextEncoder().encode( canonical( unsigned ) ) ) );
	return { ...unsigned, signature: Buffer.from( signature ).toString( 'base64' ) };
}

function emit( socket, type, data ) {
	const event = new Event( type );
	Object.defineProperty( event, 'data', { value: data } );
	socket.dispatchEvent( event );
}

const first = await identity();
const second = await identity();
const third = await identity();
const now = Math.floor( Date.now() / 1000 );
const grantEpoch = 4;
const failoverAfter = now - 30;
const failoverSeconds = 120;
const expiresAt = now + 3600;
const providers = [];
for ( const [ id, gateway ] of [ [ first, 'https://offline.example' ], [ second, 'https://online.example' ], [ third, 'https://cache.example' ] ] ) {
	providers.push( await signedDocument( 'elsemesh.node/1', {
		protocol: 'elsemesh.node/1', nodeId: id.peerId, gateway, gatewayDataPolicy: 'world-data',
		worldIds: [ 'elsemesh:directory-test' ], issuedAt: now, expiresAt: now + 3600,
	}, id ) );
}
const zeroTierProvider = await signedDocument( 'elsemesh.node/1', {
	protocol: 'elsemesh.node/1', nodeId: second.peerId, gateway: 'https://online.example', gatewayDataPolicy: 'world-data',
	worldIds: [ 'elsemesh:directory-test' ], zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056',
	zeroTierGateway: 'http://172.22.20.4:43127', issuedAt: now, expiresAt: now + 600,
}, second );
const assetBytes = new Map( [ [ 'mesh', new Uint8Array( [ 17, 29, 43, 61 ] ) ], [ 'texture', new Uint8Array( [ 5, 11, 23, 47, 89 ] ) ] ] );
const assetIDs = new Map();
for ( const [ name, bytes ] of assetBytes ) assetIDs.set( name, `sha256:${Buffer.from( await crypto.subtle.digest( 'SHA-256', bytes ) ).toString( 'hex' )}` );
let manifest = await signedDocument( 'elsemesh.world/1', {
	protocol: 'elsemesh.world/1', worldId: 'elsemesh:directory-test', ownerPeerId: second.peerId,
	authorityPeerId: second.peerId, authorityEpoch: 1, version: 1, discoverable: true,
	title: 'Directory test', rules: { gravity: 1, maxVisitors: 12, spawnRadius: 8, avatarComplexity: 1000, physicsProfile: 'elsemesh-default' },
	assets: [ ...assetBytes ].map( ( [ name, bytes ] ) => ( { id: assetIDs.get( name ), bytes: bytes.length, kind: 'application/octet-stream', priority: 'visible' } ) ), objects: [], portals: [], hosts: [
		{ peerId: first.peerId, scopes: [ 'failover-authority' ], expiresAt, epoch: grantEpoch, failoverAfter, failoverSeconds },
		{ peerId: third.peerId, scopes: [ 'content-cache' ], expiresAt, epoch: 1 },
	], updatedAt: now,
}, second );
const validManifest = manifest;
let authorityLease = await signedDocument( 'elsemesh.authority/2', {
	worldId: 'elsemesh:directory-test', authorityPeerId: first.peerId, epoch: 2, grantEpoch,
	notBefore: failoverAfter, expiresAt: Math.min( expiresAt, failoverAfter + failoverSeconds ),
}, first );
const validAuthorityLease = authorityLease;

const oldFetch = globalThis.fetch;
const OldWebSocket = globalThis.WebSocket;
let staleSecondAssets = new Set();
let failoverProviderReachable = false;
let privateGatewayReachable = true;
let privateGatewayHangs = false;
let directoryProviders = providers;
let directPrivateNodeRecord = zeroTierProvider;
let inviteGatewayNodeRecord = zeroTierProvider;
let zeroTierLookups = 0;
let directNodeRecordRequests = 0;
const directGatewayAttempts = [];
const gatewayAdmissionRequests = [];
const inviteRouteOrder = [];
globalThis.fetch = async ( input, init = {} ) => {
	const url = new URL( input );
	if ( url.pathname === '/.well-known/elsemesh/node' ) {
		directNodeRecordRequests ++;
		if ( init.targetAddressSpace === 'local' ) {
			inviteRouteOrder.push( 'private-metadata' );
			assert.equal( init.targetAddressSpace, 'local', 'private route probes declare their local address space for browser permission checks' );
			if ( localNetworkFetchFails ) throw new TypeError( 'local network request was blocked' );
			if ( localNetworkPermissionWaitMs > 0 ) {
				await new Promise( resolve => setTimeout( resolve, localNetworkPermissionWaitMs ) );
				localNetworkPermissionWaitMs = 0;
				localNetworkPermission = 'granted';
				localNetworkPermissionStatus.dispatchEvent( new Event( 'change' ) );
			}
		}
		const nodeRecord = init.targetAddressSpace === 'local' ? directPrivateNodeRecord : inviteGatewayNodeRecord;
		return { ok: true, json: async () => nodeRecord };
	}
	if ( url.pathname.startsWith( '/v1/worlds/' ) ) inviteRouteOrder.push( 'directory' );
	if ( url.pathname === '/v1/zerotier/e3918db4832a3056/3af4fd5d50' ) {
		zeroTierLookups ++;
		return { ok: true, json: async () => ( { networkId: 'e3918db4832a3056', nodeId: '3af4fd5d50', worldIds: [ 'elsemesh:directory-test' ], providers: [ zeroTierProvider ] } ) };
	}
	return { ok: true, json: async () => ( { worldId: 'elsemesh:directory-test', providers: directoryProviders } ) };
};
globalThis.WebSocket = class extends EventTarget {
	static OPEN = 1;
	static CONNECTING = 0;
	static CLOSING = 2;
	static CLOSED = 3;
	constructor( url ) {
		super();
		this.url = String( url );
		if ( this.url.includes( '172.22.20.' ) ) {
			directGatewayAttempts.push( this.url );
			inviteRouteOrder.push( 'private-gateway' );
		} else if ( this.url.includes( 'online.example' ) || this.url.includes( 'offline.example' ) ) inviteRouteOrder.push( 'public-gateway' );
		this.targetPeerId = '';
		this.readyState = WebSocket.CONNECTING;
		queueMicrotask( () => {
			if ( this.url.includes( '172.22.20.4' ) && privateGatewayHangs ) return;
			if ( this.url.includes( 'offline.example' ) && ! failoverProviderReachable || this.url.includes( '172.22.20.4' ) && ! privateGatewayReachable ) emit( this, 'error' );
			else { this.readyState = WebSocket.OPEN; emit( this, 'open' ); }
		} );
	}
	send( value ) {
		const request = JSON.parse( value );
		if ( request.type === 'connect' ) {
			this.targetPeerId = request.targetPeerId;
			this.connectedWorldId = request.worldId;
			if ( this.url.includes( 'offline.example' ) && ! failoverProviderReachable || this.url.includes( '172.22.20.4' ) && ! privateGatewayReachable || request.targetPeerId === first.peerId && ! failoverProviderReachable ) emit( this, 'message', JSON.stringify( { type: 'error', error: 'world_unreachable' } ) );
			else emit( this, 'message', JSON.stringify( { type: 'connected', worldId: request.worldId } ) );
		}
		else if ( request.type === 'invite.admit' ) {
			gatewayAdmissionRequests.push( { gateway: this.url, ticket: request.inviteTicket } );
			emit( this, 'message', JSON.stringify( { type: 'invite.admitted', worldId: this.connectedWorldId, requestId: request.requestId, contentCapability: 'a'.repeat( 64 ), contentCapabilityExpiresAt: now + 3600, identityAuthenticated: false } ) );
		}
		else if ( request.type === 'manifest.get' ) emit( this, 'message', JSON.stringify( { type: 'manifest', worldId: request.worldId, requestId: request.requestId, document: manifest, authorityLease } ) );
		else if ( request.type === 'asset.get' && this.targetPeerId === first.peerId ) emit( this, 'message', JSON.stringify( { type: 'error', requestId: request.requestId, code: 'asset_not_found', error: 'failover delegate has no content-cache grant' } ) );
		else if ( request.type === 'asset.get' && this.targetPeerId === second.peerId && staleSecondAssets.has( request.assetId ) ) {
			staleSecondAssets.delete( request.assetId );
			emit( this, 'message', JSON.stringify( { type: 'error', requestId: request.requestId, code: 'asset_not_found', error: 'cached asset is stale' } ) );
		}
		else if ( request.type === 'asset.get' ) {
			const [ name, bytes ] = [ ...assetBytes ].find( ( [ key ] ) => assetIDs.get( key ) === request.assetId );
			const chunk = bytes.slice( request.offset, request.offset + request.length );
			emit( this, 'message', JSON.stringify( { type: 'asset.chunk', requestId: request.requestId, assetId: assetIDs.get( name ), offset: request.offset, total: bytes.length, chunk: Buffer.from( chunk ).toString( 'base64' ) } ) );
		}
	}
	close() { this.readyState = WebSocket.CLOSED; emit( this, 'close' ); }
};

try {
	const connector = new WorldConnector( { worldId: 'elsemesh:directory-test', directory: 'https://thruhold.org' } );
	const loaded = await connector.getManifest();
	assert.equal( loaded.worldId, 'elsemesh:directory-test' );
	assert.equal( connector.nodeId, second.peerId, 'unreachable directory providers should fall through to the next signed gateway' );
	assert.equal( connector.gateway, 'https://online.example' );
	assert.equal( connector.gatewayDataPolicy, 'world-data', 'the selected data-path policy comes from the signed provider record' );
	const connectionReport = connector.getConnectionDiagnostics();
	assert.equal( connectionReport.selected.route, 'directory-provider', 'diagnostics report the selected route category without provider identifiers' );
	assert.equal( connectionReport.selected.transport, 'websocket', 'diagnostics report the selected data transport' );
	assert.ok( connectionReport.transfers.serializedMessageBytes.websocket.sent > 0 && connectionReport.transfers.serializedMessageBytes.websocket.received > 0, 'WebSocket diagnostics count exact serialized messages in both directions' );
	assert.equal( JSON.stringify( connectionReport ).includes( 'online.example' ), false, 'diagnostic export omits gateway hostnames' );
	assert.equal( JSON.stringify( connectionReport ).includes( second.peerId ), false, 'diagnostic export omits provider identities' );
	assert.equal( JSON.stringify( connectionReport ).includes( 'elsemesh:directory-test' ), false, 'diagnostic export omits the world identity' );
	assert.deepEqual( await connector.getAsset( assetIDs.get( 'mesh' ) ), assetBytes.get( 'mesh' ) );
	assert.equal( connector.getConnectionDiagnostics().transfers.payloadBytes.worldd, assetBytes.get( 'mesh' ).byteLength, 'provider asset bytes are included in the redacted payload total' );
	assert.equal( connector.authorityLease.grantEpoch, grantEpoch, 'signed temporary authority lease binds to its owner grant revision' );
	connector.close();
	for ( const assetID of assetIDs.values() ) connector.assets.delete( assetID );
	failoverProviderReachable = true;
	directoryProviders = [ providers[ 1 ], providers[ 0 ], providers[ 2 ] ];
	const recoveredOwner = new WorldConnector( { worldId: 'elsemesh:directory-test', directory: 'https://thruhold.org' } );
	await recoveredOwner.getManifest();
	assert.equal( recoveredOwner.nodeId, second.peerId, 'directory ordering lets a recovered owner reclaim preferred authority over an active delegate' );
	recoveredOwner.close();
	const failoverConnector = new WorldConnector( { worldId: 'elsemesh:directory-test', nodeId: first.peerId, gateway: 'https://offline.example', directory: 'https://thruhold.org' } );
	await failoverConnector.getManifest();
	assert.equal( failoverConnector.nodeId, first.peerId, 'an active failover-only delegate may serve the signed world manifest' );
	assert.equal( failoverConnector.authorityLease.authorityPeerId, first.peerId, 'the browser records the delegate as current authority' );
	assert.deepEqual( await failoverConnector.getAsset( assetIDs.get( 'mesh' ) ), assetBytes.get( 'mesh' ), 'a failover-only gateway falls back to a separate authorized asset provider' );
	assert.equal( failoverConnector.nodeId, second.peerId, 'asset fallback selects the owner after the failover node denies content access' );
	failoverConnector.close();
	for ( const assetID of assetIDs.values() ) failoverConnector.assets.delete( assetID );
	failoverProviderReachable = false;
	const invitedReplicas = new WorldConnector( { worldId: 'elsemesh:directory-test', providers: [ { nodeId: first.peerId, gateway: 'https://offline.example' }, { nodeId: second.peerId, gateway: 'https://online.example' } ] } );
	await invitedReplicas.getManifest();
	assert.equal( invitedReplicas.nodeId, second.peerId, 'a shareable invite falls through from an offline desktop node to its independent replica gateway' );
	assert.equal( invitedReplicas.gateway, 'https://online.example' );
	invitedReplicas.close();
	const zeroTierConnector = new WorldConnector( { zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056', directory: 'https://thruhold.org' } );
	const zeroTierManifest = await zeroTierConnector.getManifest();
	assert.equal( zeroTierManifest.worldId, 'elsemesh:directory-test', 'a ZeroTier node locator resolves through its signed provider record to the canonical ThruHold ID' );
	assert.equal( zeroTierConnector.nodeId, second.peerId, 'ZeroTier lookup selects the signed provider gateway and verifies the world manifest' );
	assert.equal( zeroTierConnector.gateway, 'http://172.22.20.4:43127', 'after Worker lookup, the browser tries the signed private gateway before the public gateway' );
	zeroTierConnector.close();
	localNetworkPermission = 'denied';
	const deniedPrivate = new WorldConnector( {
		worldId: 'elsemesh:directory-test', zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056',
		zeroTierGateway: 'http://172.22.20.4:43127', zeroTierNodeRecord: zeroTierProvider, directory: 'https://thruhold.org',
	} );
	const privateProbesBeforeDenied = directNodeRecordRequests;
	await deniedPrivate.getManifest();
	assert.equal( deniedPrivate.localNetworkAccessState, 'denied', 'denied browser permission is recorded for actionable connection help' );
	assert.equal( deniedPrivate.getConnectionDiagnostics().privateRouteProbeStatus, 'blocked', 'a denied local-network permission is distinguished from a failed private endpoint probe' );
	assert.equal( directNodeRecordRequests, privateProbesBeforeDenied, 'a denied local-network permission prevents even the private identity probe' );
	assert.equal( deniedPrivate.gateway, 'https://online.example', 'permission denial falls back to the signed public provider' );
	deniedPrivate.close();
	localNetworkPermission = 'prompt';
	const skippedPrivate = new WorldConnector( {
		worldId: 'elsemesh:directory-test', zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056',
		zeroTierGateway: 'http://172.22.20.4:43127', zeroTierNodeRecord: zeroTierProvider, directory: 'https://thruhold.org',
	} );
	await skippedPrivate.getManifest();
	assert.equal( skippedPrivate.getConnectionDiagnostics().privateRouteProbeStatus, 'skipped', 'a probe requiring a user gesture is explicitly reported as skipped when no gesture handler is available' );
	skippedPrivate.close();
	localNetworkPermission = 'granted';
	localNetworkPermissionQueryFails = true;
	let permissionQueryFallbackUsed = false;
	const privateProbesBeforeQueryFallback = directNodeRecordRequests;
	const queryFallbackPrivate = new WorldConnector( {
		worldId: 'elsemesh:directory-test', zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056',
		zeroTierGateway: 'http://172.22.20.4:43127', zeroTierNodeRecord: zeroTierProvider, directory: 'https://thruhold.org',
		requestLocalNetworkAccess: attempt => { permissionQueryFallbackUsed = true; return attempt(); },
	} );
	await queryFallbackPrivate.getManifest();
	assert.equal( permissionQueryFallbackUsed, true, 'an unrecognized permission name falls back to the explicit local-network action' );
	assert.equal( directNodeRecordRequests, privateProbesBeforeQueryFallback + 1, 'the private identity probe runs only after that explicit action' );
	assert.equal( queryFallbackPrivate.gateway, 'http://172.22.20.4:43127', 'the signed private route remains usable when permission state cannot be queried' );
	assert.equal( queryFallbackPrivate.gatewayDataPolicy, 'world-data', 'the signed private ZeroTier route is an approved asset data path' );
	assert.equal( queryFallbackPrivate.getConnectionDiagnostics().privateRouteProbeStatus, 'verified', 'a signed private endpoint reached through the explicit action is reported as verified' );
	queryFallbackPrivate.close();
	localNetworkFetchFails = true;
	const unavailablePrivate = new WorldConnector( {
		worldId: 'elsemesh:directory-test', zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056',
		zeroTierGateway: 'http://172.22.20.4:43127', zeroTierNodeRecord: zeroTierProvider, directory: 'https://thruhold.org',
		requestLocalNetworkAccess: attempt => attempt(),
	} );
	await unavailablePrivate.getManifest();
	assert.equal( unavailablePrivate.localNetworkAccessState, 'unavailable', 'a blocked request after the gesture is reported as unavailable' );
	assert.equal( unavailablePrivate.getConnectionDiagnostics().privateRouteProbeStatus, 'failed', 'a private endpoint request failure is distinct from permission denial' );
	assert.equal( unavailablePrivate.gateway, 'https://online.example', 'an unavailable private request falls back to the signed public provider' );
	unavailablePrivate.close();
	localNetworkFetchFails = false;
	localNetworkPermissionQueryFails = false;
	localNetworkPermission = 'prompt';
	localNetworkPermissionWaitMs = 3000;
	let permissionGestureUsed = false;
	const promptedPrivate = new WorldConnector( {
		worldId: 'elsemesh:directory-test', zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056',
		zeroTierGateway: 'http://172.22.20.4:43127', zeroTierNodeRecord: zeroTierProvider, directory: 'https://thruhold.org',
		requestLocalNetworkAccess: attempt => { permissionGestureUsed = true; return attempt(); },
	} );
	await promptedPrivate.getManifest();
	assert.equal( permissionGestureUsed, true, 'the private identity probe is deferred to the explicit local-network permission action' );
	assert.equal( promptedPrivate.gateway, 'http://172.22.20.4:43127', 'granting local-network permission allows the signed private gateway to be used first' );
	assert.equal( promptedPrivate.getConnectionDiagnostics().privateRouteProbeStatus, 'verified', 'the signed private endpoint probe status is preserved in the exported diagnostic' );
	promptedPrivate.close();
	localNetworkPermission = 'granted';
	const zeroTierLookupsBeforeInvite = zeroTierLookups;
	const directNodeRecordRequestsBeforeInvite = directNodeRecordRequests;
	const resolverInviteURL = createWorldInviteURL( {
		pageURL: 'https://elsemesh.org/', worldId: 'elsemesh:directory-test',
		privateGateway: 'http://172.22.20.4:43127',
		directory: 'https://thruhold.org',
	} );
	const resolverInviteText = new URL( resolverInviteURL ).searchParams.get( 'invite' );
	assert.ok( resolverInviteText && ! resolverInviteText.includes( 'e3918db4832a3056' ), 'generated invite route never embeds a ZeroTier network ID' );
	const resolverInvite = worldLinkFromLocation( { search: new URL( resolverInviteURL ).search, origin: 'https://elsemesh.org' } );
	assert.equal( resolverInvite.zeroTierGateway, 'http://172.22.20.4:43127', 'the invite embeds the direct ZeroTier IP and port without a resolver lookup' );
	const resolverInviteConnector = new WorldConnector( resolverInvite );
	inviteRouteOrder.splice( 0 );
	await resolverInviteConnector.getManifest();
	assert.equal( resolverInviteConnector.nodeId, second.peerId, 'the direct locator selects the matching signed world provider' );
	assert.equal( resolverInviteConnector.gateway, 'http://172.22.20.4:43127', "the invite's private ZeroTier route is attempted before any public provider" );
	assert.equal( resolverInviteConnector.gatewayDataPolicy, 'world-data', 'the direct ZeroTier route carries world data' );
	assert.equal( zeroTierLookups, zeroTierLookupsBeforeInvite, 'WorldID invite resolution does not require the ZeroTier HostID endpoint' );
	assert.equal( directNodeRecordRequests, directNodeRecordRequestsBeforeInvite + 1, 'the client verifies the direct private address before sending the invite credential' );
	assert.deepEqual( inviteRouteOrder.splice( 0 ), [ 'private-metadata', 'private-gateway' ], 'the invite connects through ZeroTier before any public gateway or resolver lookup' );
	resolverInviteConnector.close();
	privateGatewayReachable = false;
	const fallbackInviteConnector = new WorldConnector( worldLinkFromLocation( { search: new URL( resolverInviteURL ).search, origin: 'https://elsemesh.org' } ) );
	await fallbackInviteConnector.getManifest();
	assert.equal( fallbackInviteConnector.gateway, 'https://online.example', 'an unreachable invite locator falls back to the signed public provider' );
	assert.deepEqual( inviteRouteOrder.splice( 0 ), [ 'private-metadata', 'private-gateway', 'directory', 'public-gateway' ], 'fallback begins only after the direct ZeroTier route fails' );
	fallbackInviteConnector.close();
	privateGatewayReachable = true;
	const directGatewayInviteConnector = new WorldConnector( {
		worldId: 'elsemesh:directory-test', inviteGateway: 'https://invite-gateway.example',
	} );
	await directGatewayInviteConnector.getManifest();
	assert.equal( directGatewayInviteConnector.gatewayDataPolicy, 'world-data', 'a link-supplied gateway policy is accepted only from its verified signed node record' );
	directGatewayInviteConnector.close();
	const ownerHash = async ( id ) => {
		const digest = new Uint8Array( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( `elsemesh.world-invite-owner.v1\n${id.peerId}` ) ) );
		return Buffer.from( digest.slice( 0, 16 ) ).toString( 'base64url' );
	};
	const ticketWorldId = 'elsemesh:0123456789abcdef';
	const bearerTicket = async ( id ) => {
		const secret = Buffer.alloc( 16, 7 ).toString( 'base64url' );
		const ownerPeerIdHash = await ownerHash( id );
		return { worldId: ticketWorldId, privateIPv4: '172.22.20.4', port: 43127, ownerPeerIdHash, secret, ticketCode: encodeWorldInviteTicket( { worldId: ticketWorldId, privateIPv4: '172.22.20.4', port: 43127, playerNumber: 6, ownerPeerIdHash, secret } ) };
	};
	const ticketGatewayNodeRecord = await signedDocument( 'elsemesh.node/1', {
		...zeroTierProvider.payload, worldIds: [ ticketWorldId ],
	}, second );
	const ticketWorldManifest = await signedDocument( 'elsemesh.world/1', {
		...validManifest.payload, worldId: ticketWorldId,
	}, second );
	const ticketAuthorityLease = await signedDocument( 'elsemesh.authority/2', {
		...validAuthorityLease.payload, worldId: ticketWorldId,
	}, first );
	const previousGatewayNodeRecord = inviteGatewayNodeRecord;
	const previousManifest = manifest;
	const previousAuthorityLease = authorityLease;
	inviteGatewayNodeRecord = ticketGatewayNodeRecord;
	manifest = ticketWorldManifest;
	authorityLease = ticketAuthorityLease;
	const ownerPinnedTicket = await bearerTicket( second );
	const verifiedTicketGateway = new WorldConnector( {
		worldId: ticketWorldId, inviteGateway: 'https://invite-gateway.example', inviteTicket: ownerPinnedTicket,
	} );
	const admissionsBeforeVerifiedGateway = gatewayAdmissionRequests.length;
	await verifiedTicketGateway.getManifest();
	assert.deepEqual( gatewayAdmissionRequests.slice( admissionsBeforeVerifiedGateway ), [ {
		gateway: 'wss://invite-gateway.example/gateway', ticket: ownerPinnedTicket.ticketCode,
	} ], 'the bearer ticket is sent only after the invite gateway proves the pinned owner identity' );
	verifiedTicketGateway.close();
	const mismatchedOwnerTicket = await bearerTicket( first );
	const mismatchedTicketGateway = new WorldConnector( {
		worldId: ticketWorldId, inviteGateway: 'https://invite-gateway.example', inviteTicket: mismatchedOwnerTicket,
	} );
	const admissionsBeforeMismatchedGateway = gatewayAdmissionRequests.length;
	await assert.rejects( mismatchedTicketGateway.getManifest(), /Invite gateway does not match the invited world and owner identity/ );
	assert.equal( gatewayAdmissionRequests.length, admissionsBeforeMismatchedGateway, 'a validly signed gateway with the wrong pinned owner receives no bearer ticket' );
	mismatchedTicketGateway.close();
	const wrongWorldNodeRecord = await signedDocument( 'elsemesh.node/1', {
		...ticketGatewayNodeRecord.payload, worldIds: [ 'elsemesh:fedcba9876543210' ],
	}, second );
	inviteGatewayNodeRecord = wrongWorldNodeRecord;
	const mismatchedWorldGateway = new WorldConnector( {
		worldId: ticketWorldId, inviteGateway: 'https://invite-gateway.example', inviteTicket: ownerPinnedTicket,
	} );
	const admissionsBeforeMismatchedWorld = gatewayAdmissionRequests.length;
	await assert.rejects( mismatchedWorldGateway.getManifest(), /Invite gateway does not match the invited world and owner identity/ );
	assert.equal( gatewayAdmissionRequests.length, admissionsBeforeMismatchedWorld, 'a correctly signed owner gateway for another world receives no bearer ticket' );
	mismatchedWorldGateway.close();
	const wrongOwnerPrivateNodeRecord = await signedDocument( 'elsemesh.node/1', {
		...ticketGatewayNodeRecord.payload, nodeId: first.peerId,
	}, first );
	inviteGatewayNodeRecord = ticketGatewayNodeRecord;
	const previousDirectPrivateNodeRecord = directPrivateNodeRecord;
	directPrivateNodeRecord = wrongOwnerPrivateNodeRecord;
	const admissionsBeforeWrongPrivateOwner = gatewayAdmissionRequests.length;
	const directAttemptsBeforeWrongPrivateOwner = directGatewayAttempts.length;
	const wrongPrivateOwnerFallback = new WorldConnector( {
		worldId: ticketWorldId, zeroTierGateway: 'http://172.22.20.4:43127',
		zeroTierNetworkId: 'e3918db4832a3056', inviteGateway: 'https://invite-gateway.example',
		inviteTicket: ownerPinnedTicket,
	} );
	await wrongPrivateOwnerFallback.getManifest();
	assert.equal( directGatewayAttempts.length, directAttemptsBeforeWrongPrivateOwner, 'a correctly signed direct endpoint with the wrong owner receives no WebSocket connection' );
	assert.equal( gatewayAdmissionRequests.length, admissionsBeforeWrongPrivateOwner + 1, 'only the independently owner-verified public fallback receives the bearer ticket' );
	assert.deepEqual( gatewayAdmissionRequests.at( -1 ), {
		gateway: 'wss://invite-gateway.example/gateway', ticket: ownerPinnedTicket.ticketCode,
	}, 'the ticket is sent to the pinned owner after rejecting the wrong private endpoint' );
	wrongPrivateOwnerFallback.close();
	directPrivateNodeRecord = previousDirectPrivateNodeRecord;
	inviteGatewayNodeRecord = previousGatewayNodeRecord;
	manifest = previousManifest;
	authorityLease = previousAuthorityLease;
	const privateRouteWithoutCachedRecord = new WorldConnector( {
		worldId: 'elsemesh:directory-test', zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056',
		zeroTierGateway: 'http://172.22.20.4:43127', directory: 'https://thruhold.org',
	} );
	const nodeRecordRequestsBeforeDirectRoute = directNodeRecordRequests;
	await privateRouteWithoutCachedRecord.getManifest();
	assert.equal( directNodeRecordRequests, nodeRecordRequestsBeforeDirectRoute + 1, 'an embedded private locator fetches and verifies the signed node record before use' );
	assert.equal( privateRouteWithoutCachedRecord.gateway, 'http://172.22.20.4:43127', 'a valid signed node record authorizes the direct private locator' );
	privateRouteWithoutCachedRecord.close();
	const unsignedPrivateIPRecord = { ...zeroTierProvider, payload: { ...zeroTierProvider.payload, zeroTierGateway: 'http://172.22.20.99:43127' } };
	const attemptsBeforeTamperedRecord = directGatewayAttempts.length;
	const tamperedPrivateRoute = new WorldConnector( {
		worldId: 'elsemesh:directory-test', zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056',
		zeroTierGateway: 'http://172.22.20.99:43127', zeroTierNodeRecord: unsignedPrivateIPRecord, directory: 'https://thruhold.org',
	} );
	await tamperedPrivateRoute.getManifest();
	assert.equal( tamperedPrivateRoute.gateway, 'http://172.22.20.4:43127', 'a tampered direct IP is discarded in favor of the signed Worker route' );
	assert.equal( directGatewayAttempts.slice( attemptsBeforeTamperedRecord ).some( url => url.includes( '172.22.20.99' ) ), false, 'changing the private IP without updating its provider signature receives no WebSocket request' );
	tamperedPrivateRoute.close();
	const lookupsBeforeWorkerFallback = zeroTierLookups;
	const httpsGatewayFallback = new WorldConnector( {
		worldId: 'elsemesh:directory-test', zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056',
		nodeId: second.peerId, gateway: 'https://world-host.example', directory: 'https://thruhold.org',
	} );
	await httpsGatewayFallback.getManifest();
	assert.equal( httpsGatewayFallback.gateway, 'http://172.22.20.4:43127', 'the Worker HostID lookup and its signed private gateway take priority over a static invite gateway when the invite has no private gateway' );
	assert.equal( zeroTierLookups, lookupsBeforeWorkerFallback + 1, 'the resolver is queried before trying a static invite gateway when the private route was not included in the invite' );
	httpsGatewayFallback.close();
	const directThenResolver = new WorldConnector( {
		worldId: 'elsemesh:directory-test', zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056',
		nodeId: first.peerId, gateway: 'https://offline.example', directory: 'https://thruhold.org',
	} );
	await directThenResolver.getManifest();
	assert.equal( directThenResolver.nodeId, second.peerId, 'an unreachable invite gateway falls back to the signed ZeroTier HostID resolver result' );
	assert.equal( directThenResolver.gateway, 'http://172.22.20.4:43127', 'a signed private gateway is attempted before the provider HTTPS gateway after lookup' );
	assert.equal( zeroTierLookups, lookupsBeforeWorkerFallback + 2, 'the resolver is queried after the direct route fails' );
	directThenResolver.close();
	privateGatewayReachable = false;
	const directThenFallback = new WorldConnector( {
		worldId: 'elsemesh:directory-test', zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056',
		nodeId: first.peerId, gateway: 'https://offline.example', directory: 'https://thruhold.org',
	} );
	await directThenFallback.getManifest();
	assert.equal( directThenFallback.nodeId, second.peerId, 'if the private ZeroTier gateway fails, the verified public provider remains available' );
	assert.equal( directThenFallback.gateway, 'https://online.example' );
	assert.equal( zeroTierLookups, lookupsBeforeWorkerFallback + 3 );
	directThenFallback.close();
	privateGatewayHangs = true;
	const boundedPrivateRoute = new WorldConnector( {
		worldId: 'elsemesh:directory-test', zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056', directory: 'https://thruhold.org',
	} );
	const privateRouteStartedAt = Date.now();
	await boundedPrivateRoute.getManifest();
	assert.ok( Date.now() - privateRouteStartedAt < 7000, 'a non-ZeroTier browser falls through from the bounded private-route probe to its ordinary public gateway' );
	assert.equal( boundedPrivateRoute.gateway, 'https://online.example' );
	boundedPrivateRoute.close();
	privateGatewayHangs = false;
	privateGatewayReachable = true;
	failoverProviderReachable = false;
	authorityLease = await signedDocument( 'elsemesh.authority/2', {
		worldId: 'elsemesh:directory-test', authorityPeerId: first.peerId, epoch: 2, grantEpoch: grantEpoch - 1,
		notBefore: failoverAfter, expiresAt: Math.min( expiresAt, failoverAfter + failoverSeconds ),
	}, first );
	const stale = new WorldConnector( { worldId: 'elsemesh:directory-test', nodeId: second.peerId, gateway: 'https://online.example' } );
	await assert.rejects( stale.getManifest(), /no matching owner grant/, 'browser rejects a validly signed but stale grant epoch' );
	stale.close();
	authorityLease = await signedDocument( 'elsemesh.authority/2', {
		worldId: 'elsemesh:directory-test', authorityPeerId: first.peerId, epoch: 3, grantEpoch,
		notBefore: failoverAfter, expiresAt: Math.min( expiresAt, failoverAfter + failoverSeconds ),
	}, first );
	const skippedEpoch = new WorldConnector( { worldId: 'elsemesh:directory-test', nodeId: second.peerId, gateway: 'https://online.example' } );
	await assert.rejects( skippedEpoch.getManifest(), /Authority lease is not valid/, 'browser requires failover authority to advance exactly one epoch' );
	skippedEpoch.close();
	authorityLease = await signedDocument( 'elsemesh.authority/2', {
		worldId: 'elsemesh:directory-test', authorityPeerId: first.peerId, epoch: Number.MAX_SAFE_INTEGER + 1, grantEpoch,
		notBefore: failoverAfter, expiresAt: Math.min( expiresAt, failoverAfter + failoverSeconds ),
	}, first );
	const unsafeEpoch = new WorldConnector( { worldId: 'elsemesh:directory-test', nodeId: second.peerId, gateway: 'https://online.example' } );
	await assert.rejects( unsafeEpoch.getManifest(), /Authority lease is not valid/, 'browser rejects authority epochs outside JavaScript safe integer range' );
	unsafeEpoch.close();
	authorityLease = validAuthorityLease;
	manifest = await signedDocument( 'elsemesh.world/1', {
		protocol: 'elsemesh.world/1', worldId: 'elsemesh:directory-test', ownerPeerId: second.peerId,
		authorityPeerId: second.peerId, authorityEpoch: Number.MAX_SAFE_INTEGER + 1, version: 1, discoverable: true,
		title: 'Directory test', rules: { gravity: 1, maxVisitors: 12, spawnRadius: 8, avatarComplexity: 1000, physicsProfile: 'elsemesh-default' },
		assets: [], objects: [], portals: [], hosts: [], updatedAt: now,
	}, second );
	const unsafeManifestEpoch = new WorldConnector( { worldId: 'elsemesh:directory-test', nodeId: second.peerId, gateway: 'https://online.example' } );
	await assert.rejects( unsafeManifestEpoch.getManifest(), /Manifest authority epoch/, 'browser rejects a manifest epoch outside safe integer range' );
	unsafeManifestEpoch.close();
	manifest = validManifest;
	globalThis.fetch = async ( input ) => {
		const pathname = new URL( input ).pathname;
		if ( pathname === '/api/lookup' ) return { ok: true, json: async () => ( { worldId: 'elsemesh:directory-test', providers: [ first.peerId, second.peerId, third.peerId ] } ) };
		assert.equal( pathname, '/v1/worlds/elsemesh%3Adirectory-test' );
		return { ok: true, json: async () => ( { providers } ) };
	};
	const dhtFallback = new WorldConnector( { worldId: 'elsemesh:directory-test', gateway: 'https://bootstrap.example' } );
	assert.equal( ( await dhtFallback.getManifest() ).worldId, 'elsemesh:directory-test' );
	assert.equal( dhtFallback.nodeId, second.peerId, 'DHT lookup should fall through from an unreachable cache to another provider without a directory' );
	dhtFallback.close();
	staleSecondAssets = new Set( assetIDs.values() );
	const staleCache = new WorldConnector( { worldId: 'elsemesh:directory-test', directory: 'https://thruhold.org' } );
	await staleCache.getManifest();
	assert.equal( staleCache.nodeId, second.peerId, 'asset recovery starts from the current owner provider' );
	const recovered = await Promise.all( [ ...assetIDs ].map( async ( [ name, assetId ] ) => [ name, await staleCache.getAsset( assetId ) ] ) );
	for ( const [ name, bytes ] of recovered ) assert.deepEqual( bytes, assetBytes.get( name ), `missing ${name} retries from another signed provider and verifies the asset hash` );
	assert.equal( staleCache.nodeId, third.peerId, 'asset recovery moves to a different owner-authorized cache provider' );
	assert.ok( staleCache.unavailableProviders.has( `${second.peerId}\nhttps://online.example` ), 'failed cache providers are excluded for the connector session' );
	staleCache.close();
	console.log( 'ok directory signatures, concurrent stale-cache recovery, and owner-signed manifest verification' );
} finally {
	globalThis.fetch = oldFetch;
	if ( OldWebSocket === undefined ) delete globalThis.WebSocket;
	else globalThis.WebSocket = OldWebSocket;
}
