import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assetConcurrencyForConnection, WorldConnector, worldResponseError } from '../src/network/WorldConnector.js';
import { isVegetationWorldComponent, selectWorldComponentsForView, selectWorldObjectsForView } from '../src/network/WorldStreaming.js';
import { PerspectiveCamera } from '../src/engine/scene/Camera.js';
import { projectedBoundsScreenFraction } from '../src/network/WorldPackage.js';
import { mapPortalCamera } from '../src/network/PortalHandoff.js';
import { PriorityAssetCache } from '../src/network/PriorityAssetCache.js';
await import( '../worlds/tidewater/register-components.js' );

const priorityCache = new PriorityAssetCache( 6 );
priorityCache.set( 'current-visible', new Uint8Array( 3 ), 1 );
priorityCache.set( 'nearby-current', new Uint8Array( 2 ), 2 );
priorityCache.set( 'background-next', new Uint8Array( 2 ), 3 );
assert.equal( priorityCache.has( 'background-next' ), false, 'a background prefetch cannot evict equal- or higher-importance entries to fit' );
assert.equal( priorityCache.has( 'current-visible' ), true, 'a lower-priority cache miss cannot evict current visible data' );
assert.equal( priorityCache.has( 'nearby-current' ), true, 'a rejected low-priority insertion leaves nearby data intact' );
priorityCache.set( 'new-visible', new Uint8Array( 3 ), 1 );
assert.equal( priorityCache.has( 'nearby-current' ), false, 'a visible asset may evict lower-priority nearby data when the byte budget requires it' );
assert.equal( priorityCache.has( 'current-visible' ), true, 'a visible asset does not evict equally important current content' );
priorityCache.set( 'another-visible', new Uint8Array( 2 ), 1 );
assert.equal( priorityCache.has( 'another-visible' ), false, 'equal-priority content is declined instead of evicting current visible data' );
assert.equal( priorityCache.cachedBytes, 6, 'priority admission keeps retained bytes within the shared budget' );

const peerBytes = new TextEncoder().encode( 'peer-delivered selected asset' );
const peerDigest = createHash( 'sha256' ).update( peerBytes ).digest( 'hex' );
const peerAssetID = `sha256:${peerDigest}`;
const peerCacheConnector = new WorldConnector( { worldId: 'elsemesh:peer-cache-priority-test', nodeId: 'A'.repeat( 20 ), gateway: 'https://world.example.net' } );
peerCacheConnector.manifest = { assets: [ { id: peerAssetID, bytes: peerBytes.byteLength, priority: 'background' } ] };
peerCacheConnector.assetSelection = { assets: [ { assetId: peerAssetID, importance: 'visible' } ] };
peerCacheConnector.fetchPeerAsset = async () => peerBytes;
assert.deepEqual( await peerCacheConnector.getAsset( peerAssetID ), peerBytes, 'the selected peer path supplies verified bytes to the normal asset cache' );
assert.equal( peerCacheConnector.assets.priorityRanks.get( peerAssetID ), 1, 'peer-delivered bytes enter the browser cache at their current worldd-selected importance' );
peerCacheConnector.close();

const partialPriorityCache = new PriorityAssetCache( 10 );
partialPriorityCache.set( 'important-content', new Uint8Array( 8 ), 1 );
partialPriorityCache.set( 'small-background', new Uint8Array( 1 ), 3 );
partialPriorityCache.set( 'new-visible', new Uint8Array( 4 ), 1 );
assert.equal( partialPriorityCache.has( 'new-visible' ), false, 'a visible asset that cannot fit without evicting equal-priority data is declined' );
assert.equal( partialPriorityCache.has( 'small-background' ), true, 'failed cache admission does not evict lower-priority data when reclaiming it still cannot fit' );

const connector = new WorldConnector( { worldId: 'elsemesh:stream-test', nodeId: '12D3KooW9fPds2JtYVx5aY6kWqRg9m9M1P2Q3R4S5T6U7V8W9XYZ', gateway: 'https://example.test' } );
const selectionGuardConnector = new WorldConnector( { worldId: 'elsemesh:selection-guard', gateway: 'https://example.test' } );
const guardedAssetID = `sha256:${'a'.repeat( 64 )}`;
selectionGuardConnector.manifest = { assets: [ { id: guardedAssetID, bytes: 1 } ] };
selectionGuardConnector.assetSelection = { assets: [] };
await assert.rejects( selectionGuardConnector.getAsset( guardedAssetID ), /outside the current worldd selection/, 'the browser does not download assets excluded by worldd selection' );
selectionGuardConnector.close();
const invalidInviteError = worldResponseError( { code: 'invite_invalid', error: 'invite_invalid' } );
assert.equal( invalidInviteError.message, 'This invite is invalid or expired.', 'unknown and expired invite codes get a clear player-facing message' );
assert.equal( invalidInviteError.code, 'INVITE_INVALID', 'invite errors retain a stable machine-readable code' );
const alreadyAborted = new AbortController();
alreadyAborted.abort( new DOMException( 'Portal is no longer in view', 'AbortError' ) );
await assert.rejects( connector.preparePortal( { enabled: true, destinationWorldId: 'elsemesh:destination' }, { signal: alreadyAborted.signal } ), { name: 'AbortError' }, 'a world-ID portal honors cancellation before provider discovery starts' );
const priorities = [ 'visible', 'nearby', 'background' ];
assert.equal( assetConcurrencyForConnection( null ), 3, 'unknown connection capability keeps the default bounded concurrency' );
assert.equal( assetConcurrencyForConnection( { effectiveType: '4g', downlink: 12 } ), 3, 'fast links keep three parallel asset downloads' );
assert.equal( assetConcurrencyForConnection( { effectiveType: '3g', downlink: 2 } ), 2, 'moderate links limit parallel downloads' );
assert.equal( assetConcurrencyForConnection( { effectiveType: '2g', downlink: 0.4 } ), 1, 'slow links serialize asset downloads' );
assert.equal( assetConcurrencyForConnection( { effectiveType: '4g', downlink: 20, saveData: true } ), 1, 'the browser data-saver preference takes precedence over link speed' );
assert.equal( assetConcurrencyForConnection( null, 200 * 1024 ), 1, 'measured slow transfer rate reduces concurrency without browser hints' );
assert.equal( assetConcurrencyForConnection( null, 2 * 1024 * 1024 ), 2, 'measured moderate transfer rate selects two concurrent downloads' );
assert.equal( assetConcurrencyForConnection( null, 8 * 1024 * 1024 ), 3, 'measured fast transfer rate restores the three-request cap' );
connector.manifest = { assets: priorities.flatMap( ( priority, index ) => [ { id: `sha256:${String( index * 2 + 1 ).padStart( 64, '0' )}`, priority }, { id: `sha256:${String( index * 2 + 2 ).padStart( 64, '0' )}`, priority } ] ) };
connector.manifest.objects = [ { id: 'collision-object', assetId: connector.manifest.assets[ 3 ].id, collisionPayload: true } ];
const requested = [];
let active = 0, maxActive = 0;
connector.getAsset = async ( id ) => {
	active ++;
	maxActive = Math.max( maxActive, active );
	requested.push( id );
	await new Promise( ( resolve ) => setTimeout( resolve, 1 ) );
	active --;
	return new Uint8Array( [ 1 ] );
};

const visible = await connector.preload( { through: 'visible', concurrency: 3 } );
assert.equal( visible.size, 2, 'initial load fetches ordinary visible assets only' );
assert.deepEqual( requested.map( ( id ) => connector.manifest.assets.find( ( asset ) => asset.id === id ).priority ), [ 'visible', 'visible' ], 'nearby and background tiers wait for in-view work' );
assert.ok( maxActive <= 3 && maxActive > 1, 'same-tier requests run concurrently with the configured bound' );

requested.length = 0;
await connector.preload( { through: 'background', assetIDs: new Set( [ connector.manifest.assets[ 5 ].id ] ) } );
assert.deepEqual( requested, [ connector.manifest.assets[ 5 ].id ], 'view-driven asset selection can request one asset without fetching unrelated tiers' );

requested.length = 0;
const projectedWall = connector.manifest.assets[ 5 ].id;
const nearbyProp = connector.manifest.assets[ 0 ].id;
const collisionAsset = connector.manifest.assets[ 3 ].id;
await connector.preload( { assetIDs: [ nearbyProp, projectedWall, collisionAsset ], viewPriorityByAsset: new Map( [ [ nearbyProp, 0.05 ], [ projectedWall, 0.8 ] ] ), concurrency: 1 } );
assert.deepEqual( requested, [ collisionAsset, projectedWall, nearbyProp ], 'collision remains first, then projected coverage orders coarse visuals ahead of authored priority and distance' );

const getAssetMock = connector.getAsset;
connector.getAsset = ( id, { signal } ) => new Promise( ( resolve, reject ) => signal.addEventListener( 'abort', () => reject( signal.reason ), { once: true } ) );
const abortController = new AbortController();
const abortedPreload = connector.preload( { assetIDs: [ connector.manifest.assets[ 0 ].id ], signal: abortController.signal } );
abortController.abort( new DOMException( 'View changed', 'AbortError' ) );
await assert.rejects( abortedPreload, { name: 'AbortError' }, 'view changes can cancel pending asset requests' );
connector.getAsset = getAssetMock;

requested.length = 0;
const remainder = await connector.preload( { after: 'visible', concurrency: 2 } );
assert.equal( remainder.size, 4, 'background load contains nearby and background tiers only' );
assert.deepEqual( requested.map( ( id ) => connector.manifest.assets.find( ( asset ) => asset.id === id ).priority ), [ 'nearby', 'nearby', 'background', 'background' ], 'remainder tiers preserve priority order' );

requested.length = 0;
maxActive = 0;
connector.transferRateBytesPerSecond = 200 * 1024;
await connector.preload( { after: 'visible' } );
assert.equal( maxActive, 1, 'measured throughput controls the next preload batch concurrency' );
requested.length = 0;
maxActive = 0;
connector.transferRateBytesPerSecond = 2 * 1024 * 1024;
await connector.preload( { assetIDs: [ connector.manifest.assets[ 4 ].id, connector.manifest.assets[ 5 ].id ] } );
assert.equal( maxActive, 2, 'moderate measured throughput permits two parallel downloads in a same-priority batch' );

const camera = new PerspectiveCamera( 60, 1, 0.1, 100 );
camera.position.set( 0, 0, 0 ); camera.lookAt( 0, 0, -1 ); camera.updateMatrixWorld( true );
const nearPropScreenFraction = projectedBoundsScreenFraction( {
	transform: { position: [ 0, 0, - 3 ] }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 0.2 },
}, camera );
const farWallScreenFraction = projectedBoundsScreenFraction( {
	transform: { position: [ 0, 0, - 30 ] }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 8 },
}, camera );
assert.ok( farWallScreenFraction > nearPropScreenFraction, 'a large visible facade outranks a small nearby prop by projected screen size' );
assert.equal( projectedBoundsScreenFraction( {
	transform: { position: [ 0, 0, 10 ] }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 1 },
}, camera ), null, 'bounds behind the camera receive no visual preload priority' );
const sourcePortalCamera = new PerspectiveCamera( 60, 1, 0.1, 100 );
sourcePortalCamera.position.set( 0, 0, 2 ); sourcePortalCamera.lookAt( 0, 0, 1 ); sourcePortalCamera.updateMatrixWorld( true );
const mappedDestinationCamera = new PerspectiveCamera( 60, 0.5, 0.1, 100 );
mapPortalCamera( sourcePortalCamera, mappedDestinationCamera, { position: [ 0, 0, 0 ], yaw: 0 }, { position: [ 10, 0, 20 ], yaw: 0 } );
const destinationPortalObject = { id: 'elsemesh-object:portal-background', assetId: 'portal-background', priority: 'background', transform: { position: [ 10, 0, 10 ], yaw: 0 }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 2 } };
const portalVisible = selectWorldObjectsForView( { assets: [], objects: [ destinationPortalObject ] }, mappedDestinationCamera, { nearbyDistance: 0 } );
assert.deepEqual( portalVisible.map( object => object.id ), [ destinationPortalObject.id ], 'destination-world objects are tested against the mapped through-portal camera' );
const destinationConnector = new WorldConnector( { worldId: 'elsemesh:destination-view-stream-test', nodeId: '12D3KooW9fPds2JtYVx5aY6kWqRg9m9M1P2Q3R4S5T6U7V8W9XYZ', gateway: 'https://example.test' } );
destinationConnector.manifest = { assets: [ { id: 'portal-background', priority: 'background' } ], objects: [ destinationPortalObject ], components: [] };
const portalPromoted = [];
destinationConnector.getAsset = async id => { portalPromoted.push( id ); return new Uint8Array( [ 7 ] ); };
const portalViewPriority = new Map( [ [ destinationPortalObject.assetId, projectedBoundsScreenFraction( destinationPortalObject, mappedDestinationCamera ) ] ] );
const portalViewBytes = await destinationConnector.preload( { assetIDs: portalVisible.map( object => object.assetId ), viewPriorityByAsset: portalViewPriority } );
assert.deepEqual( portalPromoted, [ 'portal-background' ], 'a background destination asset becomes an immediate view request when visible through the portal' );
assert.deepEqual( [ ...portalViewBytes.get( 'portal-background' ) ], [ 7 ], 'the promoted destination asset is ready to append and render when its request completes' );
const objects = [
	{ id: 'front', assetId: 'front', priority: 'visible', transform: { position: [ 0, 0, -10 ], yaw: 0 }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 1 } },
	{ id: 'behind', assetId: 'behind', priority: 'visible', transform: { position: [ 0, 0, 10 ], yaw: 0 }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 1 } },
	{ id: 'side', assetId: 'side', priority: 'visible', transform: { position: [ 20, 0, -10 ], yaw: 0 }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 1 } },
	{ id: 'distance-capped', assetId: 'distance-capped', priority: 'visible', transform: { position: [ 0, 0, -40 ], yaw: 0 }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 1, maxDistanceMeters: 20 } },
	{ id: 'near', assetId: 'near', priority: 'nearby', transform: { position: [ 0, 0, 3 ], yaw: 0 }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 0.5 } },
	{ id: 'legacy', assetId: 'legacy', priority: 'background', transform: { position: [ 0, 0, 10 ], yaw: 0 }, scale: [ 1, 1, 1 ] },
	{ id: 'destination-visible-a', assetId: 'destination-visible-a', priority: 'visible', transform: { position: [ 0, 0, -8 ], yaw: 0 }, scale: [ 1, 1, 1 ] },
	{ id: 'destination-visible-b', assetId: 'destination-visible-b', priority: 'visible', transform: { position: [ 0, 0, -8 ], yaw: 0 }, scale: [ 1, 1, 1 ] },
];
const viewIDs = selectWorldObjectsForView( { assets: [], objects }, camera, { nearbyDistance: 5 } ).map( ( object ) => object.id );
assert.deepEqual( viewIDs, [ 'front', 'destination-visible-a', 'destination-visible-b', 'near', 'legacy' ], 'the same ordinary visible records are selected from this camera view without replacement objects' );
const startupViewIDs = selectWorldObjectsForView( { assets: [], objects }, camera, { nearbyDistance: 5, maxPriority: 'nearby' } ).map( ( object ) => object.id );
assert.deepEqual( startupViewIDs, [ 'front', 'destination-visible-a', 'destination-visible-b', 'near' ], 'startup selection excludes unbounded background objects while retaining visible and nearby content' );
const components = [
	{ id: 'elsemesh-component:front', type: 'elsemesh.static-vegetation/1', assets: [ { assetId: 'front', kind: 'vegetation-placement/1' } ], priority: 'visible', streamingBounds: { center: [ 0, 0, -10 ], radius: 1 } },
	{ id: 'elsemesh-component:behind', type: 'elsemesh.static-vegetation/1', assets: [ { assetId: 'behind', kind: 'vegetation-placement/1' } ], priority: 'nearby', streamingBounds: { center: [ 0, 0, 10 ], radius: 1 } },
	{ id: 'elsemesh-component:near', type: 'elsemesh.static-vegetation/1', assets: [ { assetId: 'near', kind: 'vegetation-placement/1' } ], priority: 'nearby', streamingBounds: { center: [ 0, 0, 3 ], radius: 0.5 } },
	{ id: 'elsemesh-component:distance-capped', type: 'elsemesh.static-vegetation/1', assets: [ { assetId: 'distance-capped', kind: 'vegetation-placement/1' } ], priority: 'visible', streamingBounds: { center: [ 0, 0, -40 ], radius: 1, maxDistanceMeters: 20 } },
	{ id: 'elsemesh-component:legacy', type: 'elsemesh.island-ocean/1', priority: 'visible' },
	{ id: 'elsemesh-component:ambience', type: 'elsemesh.ambient-audio/1', assets: [ { assetId: 'ambient-loop', kind: 'audio/ogg' } ] },
	{ id: 'elsemesh-component:whale', type: 'elsemesh.humpback-whale/1', assets: [ { assetId: 'whale-model', kind: 'model/gltf-binary' } ], streamingBounds: { center: [ 0, 0, -10 ], radius: 1 } },
];
const componentIDs = selectWorldComponentsForView( { assets: [ { id: 'ambient-loop', priority: 'visible' }, { id: 'whale-model', priority: 'nearby' } ], components }, camera, { nearbyDistance: 5 } ).map( ( component ) => component.id );
assert.deepEqual( componentIDs, [ 'elsemesh-component:front', 'elsemesh-component:legacy', 'elsemesh-component:ambience', 'elsemesh-component:near', 'elsemesh-component:whale' ], 'component selection uses world-space bounds and uses the whale manifest asset priority when the component has none' );
assert.equal( isVegetationWorldComponent( components[ 0 ] ), true, 'vegetation filtering reads the package registered capability instead of component type names' );
const genericVegetationComponent = { id: 'elsemesh-component:generic-vegetation', type: 'elsemesh.static-model-instance-set/1', data: { contentRole: 'vegetation' } };
assert.equal( isVegetationWorldComponent( genericVegetationComponent ), true, 'a generic static-model component can opt into the engine vegetation visibility policy through authored content role' );
const startupComponentIDs = selectWorldComponentsForView( { assets: [ { id: 'ambient-loop', priority: 'visible' }, { id: 'whale-model', priority: 'nearby' } ], components }, camera, { nearbyDistance: 5, maxPriority: 'nearby' } ).map( ( component ) => component.id );
assert.deepEqual( startupComponentIDs, [ 'elsemesh-component:front', 'elsemesh-component:legacy', 'elsemesh-component:ambience', 'elsemesh-component:near', 'elsemesh-component:whale' ], 'startup component selection excludes records above the entry priority while retaining required visible and nearby systems' );

const originalWebTransport = globalThis.WebTransport;
const originalWebSocket = globalThis.WebSocket;
const bytes = new Uint8Array( [ 11, 22, 33, 44, 55, 66 ] );
const assetId = `sha256:${createHash( 'sha256' ).update( bytes ).digest( 'hex' )}`;
const webTransportRequests = [];
const webSocketRequests = [];
let transportMode = 'interrupted-chunk';
let releaseSharedChunk;
const jsonReadable = ( value ) => new ReadableStream( { start( controller ) { controller.enqueue( new TextEncoder().encode( JSON.stringify( value ) ) ); controller.close(); } } );
let transportStream = 0;
let presenceSelectionReply = null;
let regionResponseFactory = null;
class FakeWebTransport {
	static instances = [];
	constructor() { this.state = 'connected'; this.worldId = ''; this.ready = transportMode === 'blocked-ready' ? new Promise( () => {} ) : Promise.resolve(); this.closed = new Promise( () => {} ); FakeWebTransport.instances.push( this ); }
	close() { this.state = 'closed'; }
	async createBidirectionalStream() {
		const session = this;
		const index = transportStream ++;
		let written = '';
		let readableController;
		const readable = new ReadableStream( { start( controller ) { readableController = controller; } } );
		const writable = new WritableStream( { write( chunk ) { written += new TextDecoder().decode( chunk ); }, async close() {
			const request = JSON.parse( written );
			if ( index > 0 ) webTransportRequests.push( request );
			if ( request.type === 'manifest.get' && transportMode === 'blocked-manifest' ) return;
			if ( request.type === 'asset.get' && index === 1 && transportMode === 'shared-download' ) await new Promise( ( resolve ) => { releaseSharedChunk = resolve; } );
			if ( request.type === 'asset.get' && index === 2 && transportMode === 'interrupted-chunk' ) readableController.error( new Error( 'stream reset' ) );
			else if ( request.type === 'connect' ) { session.worldId = request.worldId; readableController.enqueue( new TextEncoder().encode( JSON.stringify( { type: 'connected', worldId: session.worldId } ) ) ); }
			else if ( request.type === 'visitor.challenge' ) readableController.enqueue( new TextEncoder().encode( JSON.stringify( { type: 'visitor.challenge', requestId: request.requestId, worldId: session.worldId, visitorChallengeId: 'b'.repeat( 32 ), visitorNonce: 'A'.repeat( 43 ) } ) ) );
			else if ( request.type === 'portal.admit' ) readableController.enqueue( new TextEncoder().encode( JSON.stringify( { type: 'portal.admitted', requestId: request.requestId, worldId: session.worldId, contentCapability: 'a'.repeat( 64 ), contentCapabilityExpiresAt: Math.floor( Date.now() / 1000 ) + 3600 } ) ) );
			else if ( request.type === 'asset.get' && index === 1 && transportMode === 'gateway-error' ) readableController.enqueue( new TextEncoder().encode( JSON.stringify( { type: 'error', requestId: request.requestId, error: 'asset is not available' } ) ) );
			else {
				const chunk = bytes.slice( request.offset, request.offset + request.length );
				const response = { type: 'asset.chunk', requestId: request.requestId, assetId, offset: request.offset, total: bytes.length, chunk: btoa( String.fromCharCode( ...chunk ) ) };
				readableController.enqueue( new TextEncoder().encode( JSON.stringify( response ) ) );
			}
			if ( !( request.type === 'manifest.get' && transportMode === 'blocked-manifest' ) && !( request.type === 'asset.get' && index === 2 && transportMode === 'interrupted-chunk' ) ) readableController.close();
		} } );
		return { writable, readable };
	}
}
class FakeWebSocket {
	static OPEN = 1;
	static instances = [];
	constructor() { this.readyState = FakeWebSocket.OPEN; this.listeners = new Map(); FakeWebSocket.instances.push( this ); if ( transportMode !== 'blocked-socket-connect' ) queueMicrotask( () => this.#dispatch( 'open' ) ); }
	addEventListener( type, callback ) { const listeners = this.listeners.get( type ) || []; listeners.push( callback ); this.listeners.set( type, listeners ); }
	send( message ) {
		const request = JSON.parse( message );
		if ( request.type === 'connect' ) { queueMicrotask( () => this.#dispatch( 'message', { data: JSON.stringify( { type: 'connected', worldId: request.worldId } ) } ) ); return; }
		if ( request.type === 'presence.update' && presenceSelectionReply ) {
			queueMicrotask( () => this.#dispatch( 'message', { data: JSON.stringify( {
				type: 'presence', requestId: request.requestId, worldId: presenceSelectionReply.worldId,
				playerId: `player:${'a'.repeat( 64 )}`, players: [], assetSelection: presenceSelectionReply.assetSelection,
			} ) } ) );
			return;
		}
		webSocketRequests.push( request );
		if ( request.type === 'region.get' ) {
			const response = regionResponseFactory( request );
			queueMicrotask( () => this.#dispatch( 'message', { data: JSON.stringify( response ) } ) );
			return;
		}
		const chunk = bytes.slice( request.offset, request.offset + request.length );
		queueMicrotask( () => this.#dispatch( 'message', { data: JSON.stringify( { type: 'asset.chunk', requestId: request.requestId, assetId, offset: request.offset, total: bytes.length, chunk: btoa( String.fromCharCode( ...chunk ) ) } ) } ) );
	}
	close() { this.readyState = 3; this.#dispatch( 'close' ); }
	#dispatch( type, event = {} ) { for ( const callback of this.listeners.get( type ) || [] ) callback( event ); }
}
try {
	globalThis.WebTransport = FakeWebTransport;
	globalThis.WebSocket = FakeWebSocket;
	const selectionWorldID = 'elsemesh:selection-cancel';
	const staleAssetID = `sha256:${'a'.repeat( 64 )}`;
	const retainedAssetID = `sha256:${'b'.repeat( 64 )}`;
	const selectionGateway = 'http://172.22.80.1:8080';
	const selectionConnector = new WorldConnector( { worldId: selectionWorldID, gateway: selectionGateway, zeroTierGateway: selectionGateway, gatewayDataPolicy: 'world-data' } );
	selectionConnector.manifest = { version: 1, assets: [ { id: staleAssetID, bytes: 1 }, { id: retainedAssetID, bytes: 1 } ], objects: [], components: [] };
	selectionConnector.webTransportFailed = true;
	const staleDownload = new AbortController();
	const retainedDownload = new AbortController();
	selectionConnector.assetDownloads.set( staleAssetID, { controller: staleDownload, waiters: 1 } );
	selectionConnector.assetDownloads.set( retainedAssetID, { controller: retainedDownload, waiters: 1 } );
	presenceSelectionReply = {
		worldId: selectionWorldID,
		assetSelection: {
			version: 1, manifestVersion: 1,
			assets: [ { assetId: retainedAssetID, importance: 'visible' } ],
			objectIds: [], componentIds: [],
		},
	};
	await selectionConnector.updatePresence( {
		protocol: 'elsemesh.player-presence/4', sequence: 1, position: [ 0, 1.38, 8 ], yaw: 0, pitch: 0,
		moving: false, mode: 'walk', avatarProfileId: 'elsemesh.avatar.stock-male/1',
		appearance: { style: 'male', shirt: '#7194aa', trousers: '#27313d', skin: '#c68c67', hair: '#33251c' },
	} );
	presenceSelectionReply = null;
	assert.equal( staleDownload.signal.aborted, true, 'a newer worldd selection cancels an in-flight download that is no longer selected' );
	assert.equal( staleDownload.signal.reason?.name, 'AbortError', 'superseded asset downloads use cancellation semantics' );
	assert.equal( retainedDownload.signal.aborted, false, 'a download that remains selected continues across a selection update' );
	selectionConnector.close();
	const retryConnector = new WorldConnector( { worldId: 'elsemesh:retry-test', nodeId: '12D3KooW9fPds2JtYVx5aY6kWqRg9m9M1P2Q3R4S5T6U7V8W9XYZ', gateway: 'https://example.test', gatewayDataPolicy: 'world-data', chunkBytes: 3 } );
	retryConnector.manifest = { assets: [ { id: assetId, bytes: bytes.length } ] };
	const downloaded = await retryConnector.getAsset( assetId );
	assert.deepEqual( downloaded, bytes, 'interrupted WebTransport asset chunks recover over WebSocket' );
	const retryDiagnostics = retryConnector.getConnectionDiagnostics();
	assert.ok( retryDiagnostics.transfers.serializedMessageBytes.webtransport.sent > 0 && retryDiagnostics.transfers.serializedMessageBytes.webtransport.received > 0, 'WebTransport diagnostics count serialized messages in both directions' );
	assert.ok( retryDiagnostics.transfers.serializedMessageBytes.websocket.sent > 0 && retryDiagnostics.transfers.serializedMessageBytes.websocket.received > 0, 'WebSocket fallback diagnostics count serialized messages in both directions' );
	assert.deepEqual( webTransportRequests.filter( ( request ) => request.type === 'asset.get' ).map( ( request ) => request.offset ), [ 0, 3 ], 'WebTransport delivered the first chunk before failing on the second' );
	assert.deepEqual( webSocketRequests.map( ( request ) => request.offset ), [ 3 ], 'WebSocket retries only the interrupted chunk' );
	assert.equal( webSocketRequests[ 0 ].requestId, webTransportRequests[ 1 ].requestId, 'transport fallback preserves the original idempotent request id' );
	retryConnector.assets.delete( assetId );
	retryConnector.close();
	transportStream = 0;
	webTransportRequests.length = 0;
	transportMode = 'shared-download';
	const sharedConnector = new WorldConnector( { worldId: 'elsemesh:retry-test', nodeId: '12D3KooW9fPds2JtYVx5aY6kWqRg9m9M1P2Q3R4S5T6U7V8W9XYZ', gateway: 'https://example.test', gatewayDataPolicy: 'world-data', chunkBytes: 3 } );
	sharedConnector.manifest = { assets: [ { id: assetId, bytes: bytes.length } ] };
	const firstCallerAbort = new AbortController();
	const firstCaller = sharedConnector.getAsset( assetId, { signal: firstCallerAbort.signal } );
	const secondCaller = sharedConnector.getAsset( assetId );
	await new Promise( ( resolve ) => setTimeout( resolve, 0 ) );
	assert.equal( webTransportRequests.filter( ( request ) => request.type === 'asset.get' ).length, 1, 'overlapping consumers share one in-flight asset request' );
	firstCallerAbort.abort( new DOMException( 'View changed', 'AbortError' ) );
	await assert.rejects( firstCaller, { name: 'AbortError' }, 'a canceled consumer stops waiting for the shared asset' );
	releaseSharedChunk();
	assert.deepEqual( await secondCaller, bytes, 'remaining consumers keep the shared transfer alive to completion' );
	assert.equal( webTransportRequests.filter( ( request ) => request.type === 'asset.get' ).length, 2, 'the shared transfer requests each asset chunk once' );
	assert.equal( webSocketRequests.length, 1, 'a remaining consumer completes over the shared WebTransport session' );
	sharedConnector.assets.delete( assetId );
	sharedConnector.close();
	transportStream = 0;
	transportMode = 'gateway-error';
	const requestCount = webSocketRequests.length;
	const errorConnector = new WorldConnector( { worldId: 'elsemesh:retry-test', nodeId: '12D3KooW9fPds2JtYVx5aY6kWqRg9m9M1P2Q3R4S5T6U7V8W9XYZ', gateway: 'https://example.test', gatewayDataPolicy: 'world-data', chunkBytes: 3 } );
	errorConnector.manifest = { assets: [ { id: assetId, bytes: bytes.length } ] };
	await assert.rejects( errorConnector.getAsset( assetId ), /asset is not available/, 'a gateway error response remains an application error' );
	assert.equal( webSocketRequests.length, requestCount, 'gateway errors do not trigger transport fallback' );
	errorConnector.close();
	transportStream = 0;
	transportMode = 'blocked-manifest';
	const portalConnector = new WorldConnector( { worldId: 'elsemesh:retry-test', nodeId: '12D3KooW9fPds2JtYVx5aY6kWqRg9m9M1P2Q3R4S5T6U7V8W9XYZ', gateway: 'https://example.test' } );
	const portalAbort = new AbortController();
	const sourcePresenceConnector = {
		worldId: portalConnector.worldId,
		async requestPortalAdmissionGrant( portal ) {
			assert.equal( portal.id, 'test-portal', 'portal handoff requests a grant for the selected source portal' );
			return { protocol: 'elsemesh.portal-admission/1', grant: 'test-grant' };
		},
	};
	const portalVisitorIdentity = { async createWorldVisitorProof( worldId, challenge ) {
		assert.equal( worldId, 'elsemesh:pending', 'destination visitor proof is bound to the destination world' );
		assert.match( challenge.visitorChallengeId, /^[a-f0-9]{32}$/, 'destination visitor proof uses its fresh challenge id' );
		assert.match( challenge.visitorNonce, /^[A-Za-z0-9_-]{40,64}$/, 'destination visitor proof uses its fresh nonce' );
		return { visitorProof: 'test-proof' };
	} };
	portalConnector.visitorIdentity = portalVisitorIdentity;
	const portalPreparation = portalConnector.preparePortal( { id: 'test-portal', enabled: true, destinationWorldId: 'elsemesh:pending', destinationPeerId: '12D3KooW12345678901234567890' }, { signal: portalAbort.signal, sourcePresenceConnector } );
	await new Promise( ( resolve ) => setTimeout( resolve, 10 ) );
	assert.ok( webTransportRequests.some( ( request ) => request.type === 'manifest.get' ), 'portal begins the destination manifest request before cancellation' );
	const destinationTransport = FakeWebTransport.instances.at( -1 );
	portalAbort.abort( new DOMException( 'Portal left view', 'AbortError' ) );
	await assert.rejects( portalPreparation, { name: 'AbortError' }, 'portal preparation rejects when its manifest request is canceled' );
	assert.equal( destinationTransport.state, 'closed', 'canceling portal preparation closes its destination transport' );
	portalConnector.close();
	transportStream = 0;
	transportMode = 'blocked-ready';
	const readyConnector = new WorldConnector( { worldId: 'elsemesh:retry-test', nodeId: '12D3KooW9fPds2JtYVx5aY6kWqRg9m9M1P2Q3R4S5T6U7V8W9XYZ', gateway: 'https://example.test' } );
	const readyAbort = new AbortController();
	readyConnector.visitorIdentity = portalVisitorIdentity;
	const readySourcePresenceConnector = { worldId: readyConnector.worldId, async requestPortalAdmissionGrant() { return { protocol: 'elsemesh.portal-admission/1', grant: 'test-grant' }; } };
	const readyPreparation = readyConnector.preparePortal( { id: 'test-portal', enabled: true, destinationWorldId: 'elsemesh:waiting', destinationPeerId: '12D3KooW12345678901234567890' }, { signal: readyAbort.signal, sourcePresenceConnector: readySourcePresenceConnector } );
	await new Promise( ( resolve ) => setTimeout( resolve, 0 ) );
	const waitingTransport = FakeWebTransport.instances.at( -1 );
	readyAbort.abort( new DOMException( 'Portal left view', 'AbortError' ) );
	await assert.rejects( readyPreparation, { name: 'AbortError' }, 'portal preparation aborts during WebTransport setup' );
	assert.equal( waitingTransport.state, 'closed', 'canceling WebTransport setup closes the pending session' );
	readyConnector.close();
	delete globalThis.WebTransport;
	transportMode = 'default';
	const regionConnector = new WorldConnector( { worldId: 'elsemesh:retry-test', nodeId: '12D3KooW9fPds2JtYVx5aY6kWqRg9m9M1P2Q3R4S5T6U7V8W9XYZ', gateway: 'https://example.test', gatewayDataPolicy: 'world-data' } );
	const validRegionResponse = request => ( { type: 'region.response', requestId: request.requestId, worldId: regionConnector.worldId, regionStatus: 200, regionHeaders: {}, regionBody: '' } );
	const invalidRegionReplies = [
		{ reason: 'dynamic_region_response_type_invalid', describe: 'unexpected response type', mutate: reply => ( { ...reply, type: 'asset.chunk' } ) },
		{ reason: 'dynamic_region_world_id_mismatch', describe: 'response WorldID does not match', mutate: reply => ( { ...reply, worldId: 'elsemesh:wrong-world' } ) },
		{ reason: 'dynamic_region_http_status_invalid', describe: 'HTTP status is invalid', mutate: reply => ( { ...reply, regionStatus: 700 } ) },
		{ reason: 'dynamic_region_headers_invalid', describe: 'response headers are invalid', mutate: reply => ( { ...reply, regionHeaders: [] } ) },
		{ reason: 'dynamic_region_body_invalid', describe: 'response body is missing or invalid', mutate: reply => { const { regionBody, ...rest } = reply; return rest; } },
		{ reason: 'dynamic_region_body_encoding_invalid', describe: 'response body encoding is invalid', mutate: reply => ( { ...reply, regionBody: '%' } ) },
	];
	regionResponseFactory = validRegionResponse;
	const validRegion = await regionConnector.requestRegionProvider( 'https://example.test/v1/regions/selected' );
	assert.equal( validRegion.status, 200, 'a valid dynamic-region response passes validation' );
	assert.equal( await validRegion.text(), '', 'a valid empty dynamic-region body is preserved' );
	for ( const invalid of invalidRegionReplies ) {
		regionResponseFactory = request => invalid.mutate( validRegionResponse( request ) );
		await assert.rejects(
			() => regionConnector.requestRegionProvider( 'https://example.test/v1/regions/selected' ),
			error => error.code === invalid.reason && error.message.includes( invalid.describe ),
			`region validation rejects ${invalid.describe} with a stable diagnostic reason`,
		);
		assert.equal( regionConnector.getConnectionDiagnostics().requests.history.at( -1 )?.reason, invalid.reason, `diagnostics retain the safe reason for ${invalid.describe}` );
	}
	regionConnector.close();
	regionResponseFactory = null;
	transportMode = 'blocked-socket-connect';
	const socketConnector = new WorldConnector( { worldId: 'elsemesh:retry-test', nodeId: '12D3KooW9fPds2JtYVx5aY6kWqRg9m9M1P2Q3R4S5T6U7V8W9XYZ', gateway: 'https://example.test' } );
	const socketAbort = new AbortController();
	socketConnector.visitorIdentity = portalVisitorIdentity;
	const socketSourcePresenceConnector = { worldId: socketConnector.worldId, async requestPortalAdmissionGrant() { return { protocol: 'elsemesh.portal-admission/1', grant: 'test-grant' }; } };
	const socketPreparation = socketConnector.preparePortal( { id: 'test-portal', enabled: true, destinationWorldId: 'elsemesh:socket-wait', destinationPeerId: '12D3KooW1234567890123456' }, { signal: socketAbort.signal, sourcePresenceConnector: socketSourcePresenceConnector } );
	await new Promise( ( resolve ) => setTimeout( resolve, 0 ) );
	const pendingSocket = FakeWebSocket.instances.at( -1 );
	socketAbort.abort( new DOMException( 'Portal left view', 'AbortError' ) );
	await assert.rejects( socketPreparation, { name: 'AbortError' }, 'portal preparation aborts during WebSocket setup' );
	assert.equal( pendingSocket.readyState, 3, 'canceling WebSocket setup closes the pending socket' );
	socketConnector.close();
} finally {
	if ( originalWebTransport === undefined ) delete globalThis.WebTransport; else globalThis.WebTransport = originalWebTransport;
	if ( originalWebSocket === undefined ) delete globalThis.WebSocket; else globalThis.WebSocket = originalWebSocket;
}
console.log( 'ok   view-driven streaming priorities and interrupted WebTransport recovery' );
