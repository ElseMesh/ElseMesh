import assert from 'node:assert/strict';
import { LocalRegionConnector } from '../src/network/LocalRegionConnector.js';
import { localMeshLODAssetID } from '../src/network/LocalRegionStaticModels.js';
import { parseGLB } from '../src/engine/loaders/GLTF.js';
import { WorldConnector, worldLinkFromLocation } from '../src/network/WorldConnector.js';
import { defaultHomeWorldURL } from '../src/network/WorldLauncher.js';
import { chooseWorldAdmission } from '../src/ui/WorldEntryPointPicker.js';

const localPreviewCapabilities = new LocalRegionConnector( { localProvider: 'http://127.0.0.1:41001', localMap: 'Region One' } );
assert.equal( localPreviewCapabilities.localOnly, true );
assert.equal( localPreviewCapabilities.dynamicRegions, true );
assert.doesNotThrow( () => localPreviewCapabilities.close(), 'closing before manifest setup must be safe' );
const hostedStaticCapabilities = new WorldConnector( { worldId: 'elsemesh:connector-capabilities', gateway: 'https://gateway.example' } );
assert.equal( hostedStaticCapabilities.localOnly, false );
assert.equal( hostedStaticCapabilities.presenceEnabled, true );
assert.equal( hostedStaticCapabilities.dynamicRegions, false );
hostedStaticCapabilities.close();

function makeGlb() {
	const document = {
		asset: { version: '2.0' },
		nodes: [ { translation: [ 10, 0, 20 ], extras: { elsemeshCollision: {
			coordinateSystem: 'elsemesh-y-up-meters/1',
			boxes: [ { center: [ 0, 0, 0 ], halfExtents: [ 10, 0, 10 ], rotation: [ 0, 0, 0, 1 ] } ],
		} } } ],
	};
	const json = new TextEncoder().encode( JSON.stringify( document ) );
	const jsonLength = ( json.byteLength + 3 ) & ~3;
	const bytes = new Uint8Array( 28 + jsonLength );
	const view = new DataView( bytes.buffer );
	view.setUint32( 0, 0x46546c67, true );
	view.setUint32( 4, 2, true );
	view.setUint32( 8, bytes.byteLength, true );
	view.setUint32( 12, jsonLength, true );
	view.setUint32( 16, 0x4e4f534a, true );
	bytes.fill( 0x20, 20, 20 + jsonLength );
	bytes.set( json, 20 );
	view.setUint32( 20 + jsonLength, 0, true );
	view.setUint32( 24 + jsonLength, 0x004e4942, true );
	return bytes;
}

function makeEmptyGlb() {
	const json = new TextEncoder().encode( JSON.stringify( { asset: { version: '2.0' }, scene: 0, scenes: [ { nodes: [] } ], nodes: [] } ) );
	const jsonLength = ( json.byteLength + 3 ) & ~3;
	const bytes = new Uint8Array( 20 + jsonLength );
	const view = new DataView( bytes.buffer );
	view.setUint32( 0, 0x46546c67, true );
	view.setUint32( 4, 2, true );
	view.setUint32( 8, bytes.byteLength, true );
	view.setUint32( 12, jsonLength, true );
	view.setUint32( 16, 0x4e4f534a, true );
	bytes.fill( 0x20, 20 );
	bytes.set( json, 20 );
	return bytes;
}

function makeExternalTextureGlb( assetId ) {
	const json = new TextEncoder().encode( JSON.stringify( { asset: { version: '2.0' }, images: [ {
		mimeType: 'image/ktx2', extensions: { EXT_elsemesh_asset_reference: { assetId } },
	} ] } ) );
	const jsonLength = ( json.byteLength + 3 ) & ~3;
	const bytes = new Uint8Array( 20 + jsonLength );
	const view = new DataView( bytes.buffer );
	view.setUint32( 0, 0x46546c67, true );
	view.setUint32( 4, 2, true );
	view.setUint32( 8, bytes.byteLength, true );
	view.setUint32( 12, jsonLength, true );
	view.setUint32( 16, 0x4e4f534a, true );
	bytes.fill( 0x20, 20 );
	bytes.set( json, 20 );
	return bytes;
}

const opfsFiles = new Map();
class TestOPFSFileHandle {
	constructor( name ) { this.name = name; }
	async getFile() {
		if ( ! opfsFiles.has( this.name ) ) throw new DOMException( 'Not found', 'NotFoundError' );
		return new Blob( [ opfsFiles.get( this.name ) ] );
	}
	async createWritable() {
		let pending;
		return {
			write: async contents => { pending = typeof contents === 'string' ? new TextEncoder().encode( contents ) : new Uint8Array( contents ); },
			close: async () => opfsFiles.set( this.name, pending ),
			abort: async () => {},
		};
	}
}
class TestOPFSDirectoryHandle {
	async getDirectoryHandle() { return this; }
	async getFileHandle( name ) { return new TestOPFSFileHandle( name ); }
	async removeEntry( name ) { opfsFiles.delete( name ); }
	async * entries() { for ( const name of opfsFiles.keys() ) yield [ name, new TestOPFSFileHandle( name ) ]; }
}

const bytes = makeGlb();
const hash = Buffer.from( await crypto.subtle.digest( 'SHA-256', bytes ) ).toString( 'hex' );
let dynamicPayloadID = `sha256:${hash}`;
const emptyBytes = makeEmptyGlb();
const emptyHash = Buffer.from( await crypto.subtle.digest( 'SHA-256', emptyBytes ) ).toString( 'hex' );
const externalTextureBytes = Uint8Array.from( { length: 96 }, ( _, index ) => ( index * 7 ) & 0xff );
const externalTextureHash = Buffer.from( await crypto.subtle.digest( 'SHA-256', externalTextureBytes ) ).toString( 'hex' );
const externalTextureAssetID = `sha256:${externalTextureHash}`;
const sharedCDNFetches = [];
let sharedCDNUnavailable = false;
const externalMeshBytes = makeExternalTextureGlb( externalTextureAssetID );
const externalMeshHash = Buffer.from( await crypto.subtle.digest( 'SHA-256', externalMeshBytes ) ).toString( 'hex' );
let serveExternalMesh = false;
const externalTextureRangeRequests = [];
const externalTextureRangeHeaders = [];
const originalFetch = globalThis.fetch;
const originalNavigator = Object.getOwnPropertyDescriptor( globalThis, 'navigator' );
let cellFetches = 0;
let rangeFetches = 0;
let leaseReleases = 0;
const regionCatalogRequests = [];
let descriptorWorldId = 'elsemesh:bridge-fixture';
let descriptorRegionIDs = [ 'region-one' ];
let descriptorSelectedRegionIDs = [ 'region-one' ];
let descriptorPreviewLayers = [];
let omitCacheRevision = false;
const descriptorAvatarOptions = [ { id: 'short-hair', profileId: 'elsemesh.avatar.stock-male/1', label: 'Short hair' } ];
let descriptorChoices = [ { id: 'entry-a', label: 'Entry A', avatarOptionId: 'short-hair' }, { id: 'entry-b', label: 'Entry B' } ];
let previewVisualComponentPathExclusions = {};
const payloadFetchOrder = [];
const cellIndexRequests = [];
const authenticatedCellRequestOrigins = [];
const cellIndexRequestQueryLengths = [];
const cellCoverageRequests = [];
let secondCellCollisionMissing = true;
let knownEmptyCellCollisionMissing = true;
let includeDynamicPayloadAssets = false;
let selectedMeshCDNReferences = [];
let includeUnknownPrimitiveCell = false;
let includeSupportedPrimitiveCell = false;
let unresolvedInstancedMeshComponents = 0;
let unindexedSpatialBoundsComponents = 0;
let abortNextCellFetch = false;
let abortableFetchStarted;
let createdRegionLeaseQuery = null;
let requestedRegionMeshLodQuery = null;
let gatedRegionCatalogID = '';
let gatedRegionCatalogStarted;
let gatedRegionCatalogAborts = 0;

async function waitForDiskWriteQueue( connector ) {
	const deadline = Date.now() + 5000;
	while ( connector.pendingDiskWriteBytes > 0 || connector.pendingDiskWriteEntries.length > 0 || connector.diskWriteFlushTimer !== null ) {
		if ( Date.now() >= deadline ) throw new Error( 'Browser disk-cache writes did not drain before the test deadline' );
		await new Promise( resolve => setTimeout( resolve, 1 ) );
	}
}

const staticVisualInstance = {
	componentPath: '/Game/EntryArea/SM_Table.Component0',
	staticMeshPath: '/Game/EntryArea/SM_Table',
	materialOverrideKey: '',
	isSplineMesh: false,
	instanceIndex: null,
	instanceTransformCount: 1,
	transform: { position: [ 8, 1, 8 ], rotation: [ 0, 0, 0, 1 ], scale: [ 1, 1, 1 ] },
	boundsMeters: { min: [ 7, 0, 7 ], max: [ 9, 2, 9 ] },
};
const staticMeshLODs = [
	{ index: 0, usable: true, screenSize: 0.1794, vertices: 2440, triangles: 2440 },
	{ index: 1, usable: true, screenSize: 0.05985, vertices: 976, triangles: 610 },
	{ index: 2, usable: true, screenSize: 0.02498, vertices: 120, triangles: 76 },
];
globalThis.fetch = async ( input, options = {} ) => {
	const url = new URL( input );
	if ( url.origin === 'https://assets.example.net' ) {
		sharedCDNFetches.push( url.href );
		if ( sharedCDNUnavailable ) return new Response( 'unavailable', { status: 503 } );
		if ( url.pathname.endsWith( `/sha256/${hash}` ) ) return new Response( bytes, { headers: { 'Content-Type': 'model/gltf-binary' } } );
		if ( url.pathname.endsWith( `/sha256/${externalMeshHash}` ) ) return new Response( externalMeshBytes, { headers: { 'Content-Type': 'model/gltf-binary' } } );
		return new Response( externalTextureBytes, { headers: { 'Content-Type': 'application/octet-stream' } } );
	}
	if ( url.pathname.startsWith( '/v1/regions/' ) && url.pathname.endsWith( '/leases' ) && options.method === 'POST' ) {
		createdRegionLeaseQuery = new URLSearchParams( url.searchParams );
		return Response.json( { leaseId: 'a'.repeat( 32 ), expiresInSeconds: 30 } );
	}
	if ( url.pathname === `/v1/leases/${ 'a'.repeat( 32 ) }/release` && options.method === 'POST' ) {
		leaseReleases++;
		return new Response( null, { status: 204 } );
	}
	if ( url.pathname === '/v1/regions/region-one' && ( options.method === undefined || options.method === 'GET' ) && url.searchParams.has( 'lease' ) ) {
		if ( url.searchParams.has( 'mesh' ) ) {
			requestedRegionMeshLodQuery = new URLSearchParams( url.searchParams );
		}
		else payloadFetchOrder.push( url.searchParams.get( 'payload' ) );
	}
	if ( url.pathname === '/v1/descriptor' ) return Response.json( {
		schema: 'elsemesh.dynamic-region-provider/1', worldId: descriptorWorldId, title: 'Bridge Fixture',
		sourceRevision: 'test-revision', ...( omitCacheRevision ? {} : { cacheRevision: 'test-revision:converter-1' } ), readOnly: true, regions: '/v1/regions',
		regionScope: { regionIds: descriptorRegionIDs },
		entrySelection: {
			schema: 'elsemesh.world-entry-selection/1', entryPointActionLabel: 'Choose an entry point',
			avatarOptions: descriptorAvatarOptions,
			playerCapsule: { radiusMeters: 0.42, heightMeters: 1.76 },
			movementProfiles: { avatars: { 'elsemesh.avatar.stock-male/1': { stepHeightMeters: 0.6 } } },
			entryPointPrompt: 'Choose an entry point',
			previewSpawn: { position: [ 1, 8.62, 9 ], yaw: 0, pitch: - 0.1, basis: 'world-authored camera reference' },
			previewRegion: { regionIds: descriptorSelectedRegionIDs, cellSizeMeters: 16, maxViewDistanceMeters: 32, layers: descriptorPreviewLayers, visualComponentPathExclusionsByMap: previewVisualComponentPathExclusions },
			previewSupport: { status: 'provisional', position: [ 0, 6.75, 8 ], halfExtents: [ 2, 0.25, 3 ], basis: 'synthetic rendered floor bounds' },
			choices: descriptorChoices,
		},
	} );
	if ( url.pathname === '/v1/regions' ) {
		const requestedIDs = url.searchParams.getAll( 'id' );
		regionCatalogRequests.push( requestedIDs );
		if ( gatedRegionCatalogID && requestedIDs.includes( gatedRegionCatalogID ) ) {
			gatedRegionCatalogStarted?.();
			return new Promise( ( _resolve, reject ) => options.signal.addEventListener( 'abort', () => {
				gatedRegionCatalogAborts ++;
				reject( options.signal.reason || new DOMException( 'Region catalog request aborted', 'AbortError' ) );
			}, { once: true } ) );
		}
		const regions = [ { id: 'region-one', label: 'Region One', asset: '/v1/regions/region-one' }, ...descriptorPreviewLayers.map( label => ( { id: label, label, asset: `/v1/regions/${label}` } ) ) ];
		return Response.json( { regions: requestedIDs.map( id => regions.find( item => item.id === id ) || { id, label: id, asset: `/v1/regions/${id}` } ) } );
	}
	if ( url.pathname.startsWith( '/v1/regions/' ) && url.pathname.endsWith( '/cells' ) ) {
		if ( url.pathname !== '/v1/regions/region-one/cells' ) return Response.json( { sourceRevision: 'test-revision', cellSizeMeters: Number( url.searchParams.get( 'size' ) ), ...( url.searchParams.get( 'coverage' ) === '1' ? { collisionCoverage: true } : {} ), cells: [] } );
		authenticatedCellRequestOrigins.push( { origin: url.origin, authorization: new Headers( options.headers ).get( 'Authorization' ), scope: url.searchParams.get( 'scope' ) } );
		cellIndexRequests.push( url.searchParams.getAll( 'cell' ) );
		cellIndexRequestQueryLengths.push( url.search.slice( 1 ).length );
		cellCoverageRequests.push( url.searchParams.get( 'coverage' ) );
		const includesCoverage = url.searchParams.get( 'coverage' ) === '1';
		return Response.json( {
			sourceRevision: 'test-revision', cellSizeMeters: Number( url.searchParams.get( 'size' ) ), ...( includesCoverage ? { collisionCoverage: unindexedSpatialBoundsComponents === 0 && unresolvedInstancedMeshComponents === 0 } : {} ), cells: [
			{ x: 0, y: 0, z: 0, ...( includeDynamicPayloadAssets ? { payloadAssets: [ { payload: 'collision', id: dynamicPayloadID, bytes: bytes.byteLength, kind: 'model/gltf-binary' } ] } : {}), ...( selectedMeshCDNReferences.length ? { cdnAssets: selectedMeshCDNReferences } : {}), collisionEvidence: { scope: 'all-collision-sources', staticMeshComponentCount: 1, supportedSimpleShapeComponents: 1, explicitlyNonQueryCollidableComponents: 0, explicitlyNonBlockingForPawnComponents: 0, unknownComponents: 0, staticMeshComponentsClassified: true, otherPrimitiveComponentCount: 0, supportedOtherPrimitiveComponents: 0, unknownOtherPrimitiveComponents: 0 }, unknownCollisionSources: [], visualInstances: [ staticVisualInstance ], meshLods: [ { staticMeshPath: '/Game/EntryArea/SM_Table', lods: staticMeshLODs } ] },
			{ x: 1, y: 0, z: 0, collisionEvidence: { scope: 'incomplete-collision-source-index', staticMeshComponentCount: 1, supportedSimpleShapeComponents: 0, explicitlyNonQueryCollidableComponents: 0, explicitlyNonBlockingForPawnComponents: 0, unknownComponents: 1, staticMeshComponentsClassified: false, otherPrimitiveComponentCount: 0, supportedOtherPrimitiveComponents: 0, unknownOtherPrimitiveComponents: 0 }, unknownCollisionSources: [ { objectPath: '/test/unknown', instanceIndex: null, status: 'unknown', bounds: [ 8, 0, 0, 9, 1, 1 ] } ] },
			{ x: 2, y: 0, z: 0, collisionEvidence: { scope: 'all-collision-sources', staticMeshComponentCount: 1, supportedSimpleShapeComponents: 0, explicitlyNonQueryCollidableComponents: 1, explicitlyNonBlockingForPawnComponents: 0, unknownComponents: 0, staticMeshComponentsClassified: true, otherPrimitiveComponentCount: 0, supportedOtherPrimitiveComponents: 0, unknownOtherPrimitiveComponents: 0 }, unknownCollisionSources: [] },
			...( includeUnknownPrimitiveCell ? [ { x: 3, y: 0, z: 0, collisionEvidence: { scope: 'all-collision-sources', staticMeshComponentCount: 0, supportedSimpleShapeComponents: 0, explicitlyNonQueryCollidableComponents: 0, explicitlyNonBlockingForPawnComponents: 0, unknownComponents: 0, staticMeshComponentsClassified: true, otherPrimitiveComponentCount: 1, supportedOtherPrimitiveComponents: 0, unknownOtherPrimitiveComponents: 1 }, unknownCollisionSources: [ { objectPath: '/test/unknown-primitive', instanceIndex: null, status: 'unknown', bounds: [ 49, 0, 0, 50, 1, 1 ] } ] } ] : [] ),
			...( includeSupportedPrimitiveCell ? [ { x: 4, y: 0, z: 0, collisionEvidence: { scope: 'all-collision-sources', staticMeshComponentCount: 0, supportedSimpleShapeComponents: 0, explicitlyNonQueryCollidableComponents: 0, explicitlyNonBlockingForPawnComponents: 0, unknownComponents: 0, staticMeshComponentsClassified: true, otherPrimitiveComponentCount: 1, supportedOtherPrimitiveComponents: 1, unknownOtherPrimitiveComponents: 0 }, unknownCollisionSources: [] } ] : [] ),
		].filter( cell => url.searchParams.getAll( 'cell' ).includes( `${cell.x},${cell.y},${cell.z}` ) ),
		} );
	}
	if ( url.pathname === '/v1/regions/region-one' && url.searchParams.has( 'lease' ) && options.headers?.Range ) {
		const rangeHeader = new Headers( options.headers ).get( 'Range' );
		const ranges = rangeHeader.match( /^bytes=(\d+-\d+(?:,\d+-\d+)*)$/ )?.[ 1 ].split( ',' ).map( value => value.split( '-' ).map( Number ) );
		assert.ok( ranges?.length, 'range requests use closed byte ranges' );
		if ( url.searchParams.has( 'texture' ) ) {
			assert.equal( url.searchParams.get( 'texture' ), externalTextureAssetID, 'external KTX2 range requests use the content hash declared by the mesh GLB' );
			externalTextureRangeRequests.push( new URLSearchParams( url.searchParams ) );
			externalTextureRangeHeaders.push( new Headers( options.headers ) );
			const [ start, requestedEnd ] = ranges[ 0 ], end = Math.min( requestedEnd, externalTextureBytes.byteLength - 1 );
			const body = externalTextureBytes.slice( start, end + 1 );
			return new Response( body, { status: 206, headers: {
				'Content-Length': String( body.byteLength ), 'Content-Range': `bytes ${start}-${end}/${externalTextureBytes.byteLength}`,
				'Accept-Ranges': 'bytes', ETag: `"sha256-${externalTextureHash}"`,
			} } );
		}
		rangeFetches++;
		if ( ranges.length === 1 ) {
			const [ start, requestedEnd ] = ranges[ 0 ], end = Math.min( requestedEnd, bytes.byteLength - 1 );
			const body = bytes.slice( start, end + 1 );
			return new Response( body, { status: 206, headers: {
				'Content-Length': String( body.byteLength ), 'Content-Range': `bytes ${start}-${end}/${bytes.byteLength}`,
				'Accept-Ranges': 'bytes', ETag: `"sha256-${hash}"`,
			} } );
		}
		const boundary = 'elsemesh-test-range';
		const parts = [];
		for ( const [ start, requestedEnd ] of ranges ) {
			const end = Math.min( requestedEnd, bytes.byteLength - 1 );
			parts.push( `--${boundary}\r\nContent-Type: application/octet-stream\r\nContent-Range: bytes ${start}-${end}/${bytes.byteLength}\r\n\r\n` );
			parts.push( bytes.slice( start, end + 1 ) );
			parts.push( '\r\n' );
		}
		parts.push( `--${boundary}--\r\n` );
		return new Response( new Blob( parts ), { status: 206, headers: {
			'Content-Type': `multipart/byteranges; boundary=${boundary}`, 'Accept-Ranges': 'bytes', ETag: `"sha256-${hash}"`,
		} } );
	}
	if ( url.pathname === '/v1/regions/region-one' && url.searchParams.get( 'cell' ) === '0,0,0,16' && url.searchParams.get( 'lease' ) === 'a'.repeat( 32 ) ) {
		if ( ! url.searchParams.has( 'mesh' ) ) cellFetches++;
		if ( abortNextCellFetch ) {
			abortNextCellFetch = false;
			abortableFetchStarted();
			return new Promise( ( resolve, reject ) => options.signal.addEventListener( 'abort', () => reject( options.signal.reason ), { once: true } ) );
		}
		const body = serveExternalMesh && url.searchParams.has( 'mesh' ) ? externalMeshBytes : bytes;
		const bodyHash = serveExternalMesh && url.searchParams.has( 'mesh' ) ? externalMeshHash : hash;
		return new Response( body, { headers: {
			'Content-Length': String( body.byteLength ), ETag: `"sha256-${bodyHash}"`,
		} } );
	}
	if ( url.pathname === '/v1/regions/region-one' && url.searchParams.get( 'cell' ) === '1,0,0,16' && url.searchParams.get( 'payload' ) === 'collision' && url.searchParams.get( 'lease' ) === 'a'.repeat( 32 ) ) {
		if ( secondCellCollisionMissing ) return new Response( 'not found', { status: 404 } );
		return new Response( bytes, { headers: {
			'Content-Length': String( bytes.byteLength ), ETag: `"sha256-${hash}"`,
		} } );
	}
	if ( url.pathname === '/v1/regions/region-one' && url.searchParams.get( 'cell' ) === '2,0,0,16' && url.searchParams.get( 'payload' ) === 'collision' && url.searchParams.get( 'lease' ) === 'a'.repeat( 32 ) ) {
		if ( knownEmptyCellCollisionMissing ) return new Response( 'not found', { status: 404 } );
		return new Response( emptyBytes, { headers: {
			'Content-Length': String( emptyBytes.byteLength ), ETag: `"sha256-${emptyHash}"`,
		} } );
	}
	if ( url.pathname === '/v1/regions/region-one' && url.searchParams.has( 'cell' ) && url.searchParams.has( 'lease' ) ) return new Response( bytes, { headers: { 'Content-Length': String( bytes.byteLength ), ETag: `"sha256-${hash}"` } } );
	return new Response( 'not found', { status: 404 } );
};

try {
	const link = worldLinkFromLocation( {
		search: '?localProvider=http%3A%2F%2F127.0.0.1%3A4179&localMap=Region%20One',
		href: 'http://127.0.0.1:5189/?localProvider=http%3A%2F%2F127.0.0.1%3A4179&localMap=Region%20One',
	} );
	assert.deepEqual( link, { localProvider: 'http://127.0.0.1:4179', localMap: 'Region One', worldId: '', nodeId: '', gateway: '', directory: '', regionDiagnostics: false } );
	assert.equal( defaultHomeWorldURL( { pageURL: 'http://127.0.0.1:5189/?localProvider=http%3A%2F%2F127.0.0.1%3A4179&localMap=Region%20One', storage: { getItem: () => '{"worldId":"elsemesh:example-island"}' } } ), null );
	assert.throws( () => worldLinkFromLocation( {
		search: '?localProvider=http%3A%2F%2Fexample.com&localMap=Entry%20Lobby',
		href: 'http://127.0.0.1:5189/',
	} ), /loopback/ );
	assert.throws( () => worldLinkFromLocation( {
		search: '?localProvider=http%3A%2F%2F127.0.0.1%3A4179&localMap=Entry%20Lobby&worldId=elsemesh%3Atidewater',
		href: 'http://127.0.0.1:5189/',
	} ), /world ID and gateway/ );
	const hostedLocalLink = worldLinkFromLocation( {
		search: '?localProvider=http%3A%2F%2F127.0.0.1%3A4179&localMap=region-one&worldId=elsemesh%3Abridge-fixture&nodeId=12345678901234567890&gateway=http%3A%2F%2F127.0.0.1%3A4190',
		href: 'http://127.0.0.1:5189/',
	} );
	assert.deepEqual( [ hostedLocalLink.worldId, hostedLocalLink.nodeId, hostedLocalLink.gateway ], [ 'elsemesh:bridge-fixture', '12345678901234567890', 'http://127.0.0.1:4190' ], 'local dynamic regions can be paired with the owner-authenticated worldd presence route' );
	const invalidIDConnector = new LocalRegionConnector( link );
	assert.equal( invalidIDConnector.assetCacheBudgetBytes + invalidIDConnector.assetRangeCacheBudgetBytes, 128 * 1024 * 1024, 'browsers without a reported RAM hint use the conservative default cache budget' );
	let connectionDiagnostics = { selected: { route: 'rendezvous', transport: 'webrtc' } };
	const diagnosticsConnector = new LocalRegionConnector( { ...link, getConnectionDiagnostics: () => connectionDiagnostics } );
	assert.deepEqual( diagnosticsConnector.getConnectionDiagnostics(), connectionDiagnostics, 'hosted dynamic-region connectors preserve the owner WorldConnector diagnostics after App swaps connectors' );
	connectionDiagnostics = { selected: { route: 'invite-gateway', transport: 'websocket' } };
	assert.deepEqual( diagnosticsConnector.getConnectionDiagnostics(), connectionDiagnostics, 'dynamic-region transfer diagnostics remain live after route selection changes' );
	diagnosticsConnector.close();
	const diagnosticAssetID = `sha256:${'d'.repeat( 64 )}`;
	const diagnosticWorkID = 7;
	const correlatedRegionRequests = [];
	const correlatedRegionConnector = new LocalRegionConnector( {
		...link,
		worldId: 'elsemesh:diagnostic-fixture',
		gateway: 'http://127.0.0.1:4190',
		ownerConnector: {
			updateStartupAsset() {},
		},
		remoteRequest: async ( input, options ) => {
			correlatedRegionRequests.push( { diagnosticAssetId: options.diagnosticAssetId, diagnosticWork: options.diagnosticWork } );
			const url = new URL( input );
			if ( url.pathname.endsWith( '/leases' ) ) return Response.json( { leaseId: '1'.repeat( 32 ), expiresInSeconds: 30 } );
			if ( url.pathname.endsWith( '/release' ) ) return new Response( null, { status: 204 } );
			return new Response( new Uint8Array( [ 1, 2, 3 ] ), { status: 206, headers: {
				ETag: `"sha256-${'d'.repeat( 64 )}"`,
				'Content-Range': 'bytes 0-2/3',
				'Content-Length': '3',
			} } );
		},
	} );
	correlatedRegionConnector.setContentCapability( 'c'.repeat( 64 ) );
	correlatedRegionConnector.manifest = { assets: [ { id: diagnosticAssetID, kind: 'application/octet-stream' } ] };
	correlatedRegionConnector.regionAssets.set( diagnosticAssetID, 'http://127.0.0.1:4179/v1/regions/test/assets' );
	await correlatedRegionConnector.getAssetRange( diagnosticAssetID, { start: 0, end: 2, diagnosticWork: diagnosticWorkID } );
	assert.ok( correlatedRegionRequests.length >= 3, 'a provider asset range uses lease, content, and release requests' );
	assert.ok( correlatedRegionRequests.every( request => request.diagnosticAssetId === diagnosticAssetID && request.diagnosticWork === diagnosticWorkID ), 'all dynamic-region provider requests retain their startup asset and work correlation' );
	correlatedRegionConnector.close();
	const visualPriorityConnector = new LocalRegionConnector( link );
	visualPriorityConnector.manifest = {
		assets: [ 'near-prop', 'far-wall', 'near-large', 'near-small', 'collision' ].map( id => ( { id, kind: 'application/json' } ) ),
		objects: [
			{ id: 'near-prop-object', assetId: 'near-prop', regionCell: true, streamingBounds: { center: [ 2, 0, 0 ], radius: 0 } },
			{ id: 'far-wall-object', assetId: 'far-wall', regionCell: true, streamingBounds: { center: [ 0, 0, 20 ], radius: 0 } },
			{ id: 'near-large-object', assetId: 'near-large', regionCell: true, streamingBounds: { center: [ 2, 0, 0 ], radius: 0 } },
			{ id: 'near-small-object', assetId: 'near-small', regionCell: true, streamingBounds: { center: [ 2, 0, 0 ], radius: 0 } },
			{ id: 'collision-object', assetId: 'collision', regionCell: true, streamingBounds: { center: [ 1, 0, 0 ], radius: 0 } },
		],
		components: [],
	};
	visualPriorityConnector.collisionAssetIDs.add( 'collision' );
	const visualPriorityFetches = [];
	visualPriorityConnector.getAsset = async id => { visualPriorityFetches.push( id ); return new Uint8Array( [ 1 ] ); };
	await visualPriorityConnector.preload( {
		assetIDs: [ 'near-prop', 'far-wall', 'near-large', 'near-small', 'collision' ], position: [ 0, 0, 0 ],
		viewPriorityByAsset: new Map( [ [ 'near-prop', 0.05 ], [ 'far-wall', 0.8 ], [ 'near-large', 0.4 ], [ 'near-small', 0.05 ] ] ),
	} );
	assert.deepEqual( visualPriorityFetches, [ 'collision', 'far-wall', 'near-large', 'near-prop', 'near-small' ], 'collision is first; projected screen coverage outranks distance for visual assets' );
	await assert.rejects( visualPriorityConnector.preload( { assetIDs: [], viewPriorityByAsset: new Map( [ [ 'invalid', Number.NaN ] ] ) } ), /priority map is invalid/ );
	for ( const worldId of [ 'world:legacy', 'elsemesh-world:legacy', 'em-world:legacy' ] ) {
		descriptorWorldId = worldId;
		await assert.rejects( invalidIDConnector.getManifest(), /unsupported descriptor/, `dynamic world providers must reject ${worldId}` );
	}
	descriptorWorldId = 'elsemesh:bridge-fixture';
	descriptorSelectedRegionIDs = [];
	await assert.rejects( new LocalRegionConnector( link ).getManifest(), /invalid entry-region selection/, 'providers must declare at least one entry region ID' );
	descriptorRegionIDs = [ 'another-map' ];
	descriptorSelectedRegionIDs = [ 'another-map' ];
	await assert.rejects( new LocalRegionConnector( link ).getManifest(), /No local map matches/, 'unscoped selected maps are absent from the returned region metadata' );
	descriptorRegionIDs = [ 'region-one' ];
	descriptorSelectedRegionIDs = [ 'region-one' ];
	omitCacheRevision = true;
	await assert.rejects( new LocalRegionConnector( link ).getManifest(), /invalid cache revision/, 'region providers must identify the converter-aware disk-cache revision' );
	omitCacheRevision = false;
	descriptorPreviewLayers = Array.from( { length: 10 }, ( _, index ) => `preview-layer-${index}` );
	const longScopedRegionIDs = Array.from( { length: 40 }, ( _, index ) => `unused-${String( index ).padStart( 2, '0' )}-${'x'.repeat( 240 )}` );
	descriptorRegionIDs = [ 'region-one', ...descriptorPreviewLayers, ...longScopedRegionIDs ];
	descriptorSelectedRegionIDs = [ 'region-one', ...descriptorPreviewLayers ];
	regionCatalogRequests.length = 0;
	const multiLayerConnector = new LocalRegionConnector( link );
	await multiLayerConnector.getManifest();
	assert.equal( multiLayerConnector.sourceRegions.length, 11, 'the connector accepts all maps of an configured stream group' );
	assert.equal( regionCatalogRequests.length, 1, 'the browser requests metadata only for the selected entry maps' );
	assert.ok( regionCatalogRequests.every( ids => ids.length > 0 && ids.length <= 128 && new URLSearchParams( ids.map( id => [ 'id', id ] ) ).toString().length <= 4096 ), 'region catalog requests respect worldd query and ID-count limits' );
	assert.deepEqual( regionCatalogRequests.flat(), descriptorSelectedRegionIDs, 'the browser asks only for region metadata in the selected entry scope' );
	assert.ok( !regionCatalogRequests.flat().some( id => longScopedRegionIDs.includes( id ) ), 'non-entry authorized regions stay out of browser metadata requests' );
	multiLayerConnector.close();
	descriptorPreviewLayers = [];
	descriptorRegionIDs = [ 'region-one' ];
	descriptorSelectedRegionIDs = [ 'region-one' ];
	cellIndexRequests.length = 0;
	cellIndexRequestQueryLengths.length = 0;
	cellCoverageRequests.length = 0;
	authenticatedCellRequestOrigins.length = 0;

	const connector = new LocalRegionConnector( link );
	const manifest = await connector.getManifest();
	assert.equal( connector.sourceRevision, 'test-revision', 'source-derived texture IDs retain the game content revision' );
	assert.equal( connector.cacheRevision, 'test-revision:converter-1', 'browser disk cache uses the provider conversion revision separately' );
	assert.equal( cellCoverageRequests[ 0 ], '1', 'the first bounded cell-index batch requests only a collision-completeness summary' );
	assert.ok( cellCoverageRequests.slice( 1 ).every( value => value === '0' ), 'later cell-index batches omit the already received completeness summary' );
	assert.equal( manifest.components.length, 1, 'complete provider placements and LOD profiles publish a static-model instance-set component' );
	const staticSet = manifest.components[ 0 ];
	assert.equal( staticSet.type, 'elsemesh.static-model-instance-set/1' );
	assert.equal( staticSet.assets.length, 4, 'the component declares one descriptor and three independently addressable mesh LODs' );
	assert.equal( manifest.rules.requiredFeatures.includes( 'elsemesh.static-model-instance-set/1' ), true );
	const setDescriptorID = staticSet.assets[ 0 ].assetId;
	const descriptorBytes = await connector.getAsset( setDescriptorID );
	const descriptor = JSON.parse( new TextDecoder().decode( descriptorBytes ) );
	assert.deepEqual( descriptor.models[ 0 ].lodThresholds, [ 0.05985, 0.02498 ], 'the provider descriptor retains descending screen-size thresholds after LOD0' );
	const priorDiskCache = connector.diskCache;
	let storedDescriptor = new TextEncoder().encode( JSON.stringify( { ...descriptor, instances: descriptor.instances.map( ( { placementId, ...instance } ) => instance ) } ) );
	let generatedDescriptors = 0;
	const originalDescriptorLoader = connector.syntheticAssetLoaders.get( setDescriptorID );
	connector.syntheticAssetLoaders.set( setDescriptorID, async signal => { generatedDescriptors ++; return originalDescriptorLoader( signal ); } );
	connector.diskCache = {
		get: async id => id === setDescriptorID ? storedDescriptor : null,
		touch: async () => {},
		putMany: async entries => { for ( const entry of entries ) if ( entry.assetId === setDescriptorID ) storedDescriptor = entry.bytes; return true; },
	};
	connector.releaseAsset( setDescriptorID );
	const refreshedDescriptor = await connector.getAsset( setDescriptorID );
	assert.equal( generatedDescriptors, 1, 'a cached descriptor without placement IDs is regenerated' );
	assert.ok( JSON.parse( new TextDecoder().decode( refreshedDescriptor ) ).instances.every( instance => instance.placementId ) );
	await waitForDiskWriteQueue( connector );
	connector.releaseAsset( setDescriptorID );
	assert.deepEqual( await connector.getAsset( setDescriptorID ), refreshedDescriptor );
	assert.equal( generatedDescriptors, 1, 'a valid regenerated descriptor is reused from disk' );
	connector.diskCache = priorDiskCache;
	const meshLodAssetID = staticSet.assets[ 1 ].assetId;
	const meshLodURL = new URL( connector.regionAssets.get( meshLodAssetID ) );
	assert.equal( meshLodURL.searchParams.get( 'mesh' ), staticVisualInstance.componentPath );
	assert.equal( meshLodURL.searchParams.get( 'lod' ), '2', 'the initial requested asset is the coarsest usable source LOD' );
	createdRegionLeaseQuery = null;
	assert.deepEqual( await connector.getAsset( meshLodAssetID ), bytes, 'a standalone mesh LOD is fetched as a provider asset' );
	assert.equal( createdRegionLeaseQuery?.get( 'mesh' ), staticVisualInstance.componentPath, 'the region lease is scoped to the requested static-mesh component' );
	assert.equal( createdRegionLeaseQuery?.get( 'lod' ), '2', 'the region lease is scoped to the requested authored LOD' );
	assert.equal( requestedRegionMeshLodQuery?.get( 'mesh' ), createdRegionLeaseQuery?.get( 'mesh' ), 'the leased region request keeps the component path from its lease key' );
	assert.equal( requestedRegionMeshLodQuery?.get( 'lod' ), createdRegionLeaseQuery?.get( 'lod' ), 'the leased region request keeps the authored LOD from its lease key' );
	assert.equal( leaseReleases, 1, 'a fetched standalone mesh LOD releases its temporary visitor lease' );
	connector.releaseAsset( meshLodAssetID );
	const externalTextureConnector = new LocalRegionConnector( link );
	const externalTextureManifest = await externalTextureConnector.getManifest();
	const externalMeshAssetID = externalTextureManifest.components[ 0 ].assets.find( reference => reference.kind === 'glb' ).assetId;
	serveExternalMesh = true;
	assert.deepEqual( await externalTextureConnector.getAsset( externalMeshAssetID ), externalMeshBytes, 'the mesh GLB is loaded before registering its external KTX2 asset' );
	const externalTextureRange = await externalTextureConnector.getAssetRange( externalTextureAssetID, {
		start: 0, end: 31, etag: `"sha256-${externalTextureHash}"`, totalLength: externalTextureBytes.byteLength,
	} );
	assert.deepEqual( externalTextureRange.bytes, externalTextureBytes.slice( 0, 32 ), 'an independently addressed texture range is fetched after the GLB declares it' );
	assert.equal( externalTextureRangeHeaders[ 0 ].get( 'Range' ), 'bytes=0-31', 'a single range is sent as a CORS-safelisted header' );
	assert.equal( externalTextureRangeHeaders[ 0 ].has( 'If-Range' ), false, 'the response ETag is validated without an If-Range preflight header' );
	assert.equal( externalTextureRangeRequests.length, 1, 'the connector sends the texture hash on a parent mesh and LOD lease URL' );
	assert.equal( externalTextureRangeRequests[ 0 ].get( 'mesh' ), createdRegionLeaseQuery?.get( 'mesh' ), 'the texture byte-range request remains bounded by the declared mesh LOD lease' );
	assert.equal( externalTextureRangeRequests[ 0 ].get( 'lod' ), createdRegionLeaseQuery?.get( 'lod' ), 'the texture byte-range request remains bounded by the declared LOD lease' );
	const externalTextureProviderURL = externalTextureConnector.regionAssets.get( externalTextureAssetID );
	serveExternalMesh = false;
	externalTextureConnector.close();
	const sharedOwnerManifest = { contentDelivery: 'hybrid', assets: [ { id: externalTextureAssetID, bytes: externalTextureBytes.byteLength, kind: 'image/ktx2', cdnURL: `https://assets.example.net/sha256/${externalTextureHash}` } ] };
	const sharedCDNConnector = new LocalRegionConnector( {
		localProvider: link.localProvider, localMap: link.localMap, worldId: 'elsemesh:shared-cdn-fixture',
		contentCapability: 'a'.repeat( 64 ), contentCapabilityExpiresAt: Date.now() + 60000,
		ownerManifest: sharedOwnerManifest,
	} );
	sharedCDNConnector.manifest = { assets: [ { id: externalTextureAssetID, bytes: 0, kind: 'image/ktx2' } ], objects: [], components: [], rules: {} };
	sharedCDNConnector.regionAssets.set( externalTextureAssetID, externalTextureProviderURL );
	const sharedCDNDiskWrites = [];
	sharedCDNConnector.diskCache = {
		get: async () => null,
		touch: async () => true,
		putMany: async entries => { sharedCDNDiskWrites.push( ...entries ); return true; },
	};
	const rangeRequestsBeforeCDN = externalTextureRangeRequests.length;
	const sharedCDNRange = await sharedCDNConnector.getAssetRange( externalTextureAssetID, {
		start: 8, end: 23, etag: `"sha256-${externalTextureHash}"`, totalLength: externalTextureBytes.byteLength,
	} );
	assert.deepEqual( sharedCDNRange.bytes, externalTextureBytes.slice( 8, 24 ), 'a signed public asset referenced by a selected dynamic region can be fetched from the shared CDN' );
	assert.deepEqual( sharedCDNFetches, [ `https://assets.example.net/sha256/${externalTextureHash}` ], 'the CDN fetch uses the owner-manifest content-addressed URL' );
	assert.equal( externalTextureRangeRequests.length, rangeRequestsBeforeCDN, 'a successful verified CDN fetch avoids sending the public asset range through the provider' );
	await waitForDiskWriteQueue( sharedCDNConnector );
	assert.equal( sharedCDNDiskWrites[ 0 ]?.publicImmutable, true, 'an allow-listed immutable hybrid CDN asset is marked for no age expiry in OPFS' );
	sharedCDNConnector.close();
	const fallbackCDNConnector = new LocalRegionConnector( {
		localProvider: link.localProvider, localMap: link.localMap, worldId: 'elsemesh:shared-cdn-fallback-fixture',
		contentCapability: 'b'.repeat( 64 ), contentCapabilityExpiresAt: Date.now() + 60000, ownerManifest: sharedOwnerManifest,
	} );
	fallbackCDNConnector.manifest = { assets: [ { id: externalTextureAssetID, bytes: 0, kind: 'image/ktx2' } ], objects: [], components: [], rules: {} };
	fallbackCDNConnector.regionAssets.set( externalTextureAssetID, externalTextureProviderURL );
	sharedCDNUnavailable = true;
	const rangeRequestsBeforeFallback = externalTextureRangeRequests.length;
	const fallbackRange = await fallbackCDNConnector.getAssetRange( externalTextureAssetID, {
		start: 24, end: 39, etag: `"sha256-${externalTextureHash}"`, totalLength: externalTextureBytes.byteLength,
	} );
	assert.deepEqual( fallbackRange.bytes, externalTextureBytes.slice( 24, 40 ), 'a failed CDN request falls back to the authorized provider range' );
	assert.equal( externalTextureRangeRequests.length, rangeRequestsBeforeFallback + 1, 'CDN failure triggers the existing provider request path' );
	sharedCDNUnavailable = false;
	fallbackCDNConnector.close();
	includeDynamicPayloadAssets = true;
	const publicPayloadOwnerManifest = { contentDelivery: 'public', cdnBaseURL: 'https://assets.example.net/generated' };
	const priorDescriptorWorldID = descriptorWorldId;
	descriptorWorldId = 'elsemesh:cdn-public-fixture';
	const publicPayloadConnector = new LocalRegionConnector( { ...link, ownerManifest: publicPayloadOwnerManifest } );
	const publicPayloadManifest = await publicPayloadConnector.getManifest();
	publicPayloadConnector.presenceEnabled = true;
	publicPayloadConnector.contentCapability = 'c'.repeat( 64 );
	const dynamicCollisionAsset = publicPayloadManifest.assets.find( asset => asset.id === 'local-region:region-one:16:0,0,0:collision' );
	assert.equal( publicPayloadConnector.regionPayloadAssets.get( dynamicCollisionAsset.id )?.cdnURL, `https://assets.example.net/generated/sha256/${hash}`, 'public mode derives a CDN URL only for a selected content-addressed cell payload' );
	const providerPayloadsBeforeCDN = payloadFetchOrder.length;
	assert.deepEqual( await publicPayloadConnector.getAsset( dynamicCollisionAsset.id ), bytes, 'a generated collision payload can be loaded directly from the shared CDN' );
	assert.equal( payloadFetchOrder.length, providerPayloadsBeforeCDN, 'a successful generated-payload CDN fetch avoids routing payload bytes through the provider' );
	assert.equal( sharedCDNFetches.at( -1 ), `https://assets.example.net/generated/sha256/${hash}`, 'generated payload CDN URL is derived from the signed manifest base and verified digest' );
	publicPayloadConnector.close();
	descriptorWorldId = 'elsemesh:cdn-hybrid-fixture';
	const hybridPayloadConnector = new LocalRegionConnector( { ...link, ownerManifest: { contentDelivery: 'hybrid', assets: [] } } );
	const hybridPayloadManifest = await hybridPayloadConnector.getManifest();
	hybridPayloadConnector.presenceEnabled = true;
	hybridPayloadConnector.contentCapability = 'e'.repeat( 64 );
	const cdnFetchesBeforeHybridPayload = sharedCDNFetches.length;
	const providerPayloadsBeforeHybrid = payloadFetchOrder.length;
	assert.deepEqual( await hybridPayloadConnector.getAsset( hybridPayloadManifest.assets.find( asset => asset.id === 'local-region:region-one:16:0,0,0:collision' ).id ), bytes, 'hybrid delivery falls back to the admitted provider for a generated payload outside the owner manifest allowlist' );
	assert.equal( sharedCDNFetches.length, cdnFetchesBeforeHybridPayload, 'hybrid mode does not publish an unlisted generated cell payload' );
	assert.equal( payloadFetchOrder.length, providerPayloadsBeforeHybrid + 1, 'hybrid provider-only payload uses the authorized provider path' );
	hybridPayloadConnector.close();
	const meshSourceID = localMeshLODAssetID( staticVisualInstance.staticMeshPath, staticVisualInstance.materialOverrideKey, 0 );
	selectedMeshCDNReferences = [ { sourceId: meshSourceID, id: externalMeshAssetID, bytes: externalMeshBytes.byteLength, kind: 'glb' } ];
	descriptorWorldId = 'elsemesh:cdn-static-mesh-fixture';
	const staticMeshOwnerManifest = { contentDelivery: 'public', cdnBaseURL: 'https://assets.example.net/generated' };
	const staticMeshCDNConnector = new LocalRegionConnector( { ...link, ownerManifest: staticMeshOwnerManifest } );
	const staticMeshCDNManifest = await staticMeshCDNConnector.getManifest();
	staticMeshCDNConnector.presenceEnabled = true;
	staticMeshCDNConnector.contentCapability = '7'.repeat( 64 );
	const staticMeshAssetID = staticMeshCDNManifest.components.flatMap( component => component.assets ).find( asset => asset.assetId === meshSourceID )?.assetId;
	assert.equal( staticMeshAssetID, meshSourceID, 'selected cell mesh LOD references are retained for CDN lookup' );
	const staticMeshCDNRequestsBefore = sharedCDNFetches.length;
	const staticMeshProviderRequestsBefore = requestedRegionMeshLodQuery;
	assert.deepEqual( await staticMeshCDNConnector.getAsset( staticMeshAssetID ), externalMeshBytes, 'a selected public mesh LOD is downloaded from its immutable CDN object' );
	assert.deepEqual( sharedCDNFetches.slice( staticMeshCDNRequestsBefore ), [ `https://assets.example.net/generated/sha256/${externalMeshHash}` ], 'the mesh alias resolves only to the published content hash URL' );
	assert.equal( requestedRegionMeshLodQuery, staticMeshProviderRequestsBefore, 'a successful selected-mesh CDN fetch avoids provider mesh bytes' );
	staticMeshCDNConnector.close();
	descriptorWorldId = 'elsemesh:cdn-hybrid-static-mesh-fixture';
	const hybridStaticMeshOwnerManifest = { contentDelivery: 'hybrid', assets: [ { id: externalMeshAssetID, bytes: externalMeshBytes.byteLength, kind: 'glb', cdnURL: `https://assets.example.net/sha256/${externalMeshHash}` } ] };
	const hybridStaticMeshConnector = new LocalRegionConnector( { ...link, ownerManifest: hybridStaticMeshOwnerManifest } );
	const hybridStaticMeshManifest = await hybridStaticMeshConnector.getManifest();
	hybridStaticMeshConnector.presenceEnabled = true;
	hybridStaticMeshConnector.contentCapability = '8'.repeat( 64 );
	const hybridStaticMeshID = hybridStaticMeshManifest.components.flatMap( component => component.assets ).find( asset => asset.assetId === meshSourceID )?.assetId;
	assert.deepEqual( await hybridStaticMeshConnector.getAsset( hybridStaticMeshID ), externalMeshBytes, 'a signed hybrid mesh LOD uses its explicitly allow-listed CDN object' );
	hybridStaticMeshConnector.close();
	selectedMeshCDNReferences = [ { sourceId: 'local-mesh-lod:invalid', id: externalMeshAssetID, bytes: externalMeshBytes.byteLength, kind: 'glb' } ];
	const invalidMeshCDNConnector = new LocalRegionConnector( { ...link, ownerManifest: staticMeshOwnerManifest } );
	await assert.rejects( invalidMeshCDNConnector.getManifest(), /invalid selected CDN asset reference/, 'selected mesh CDN aliases must use the canonical local-mesh key shape' );
	invalidMeshCDNConnector.close();
	selectedMeshCDNReferences = [];
	descriptorWorldId = 'elsemesh:cdn-fallback-fixture';
	const fallbackPayloadConnector = new LocalRegionConnector( { ...link, ownerManifest: publicPayloadOwnerManifest } );
	const fallbackPayloadManifest = await fallbackPayloadConnector.getManifest();
	fallbackPayloadConnector.presenceEnabled = true;
	fallbackPayloadConnector.contentCapability = 'd'.repeat( 64 );
	sharedCDNUnavailable = true;
	const providerPayloadsBeforeFallback = payloadFetchOrder.length;
	assert.deepEqual( await fallbackPayloadConnector.getAsset( fallbackPayloadManifest.assets.find( asset => asset.id === 'local-region:region-one:16:0,0,0:collision' ).id ), bytes, 'a missing generated-payload CDN object falls back to the admitted provider and is hash-verified' );
	assert.equal( payloadFetchOrder.length, providerPayloadsBeforeFallback + 1, 'generated-payload CDN failure invokes the provider path' );
	sharedCDNUnavailable = false;
	fallbackPayloadConnector.close();
	descriptorWorldId = 'elsemesh:cdn-invalid-payload-fixture';
	dynamicPayloadID = `sha256:${'0'.repeat( 64 )}`;
	const invalidPayloadConnector = new LocalRegionConnector( { ...link, ownerManifest: publicPayloadOwnerManifest } );
	const invalidPayloadManifest = await invalidPayloadConnector.getManifest();
	invalidPayloadConnector.presenceEnabled = true;
	invalidPayloadConnector.contentCapability = 'f'.repeat( 64 );
	await assert.rejects( invalidPayloadConnector.getAsset( invalidPayloadManifest.assets.find( asset => asset.id === 'local-region:region-one:16:0,0,0:collision' ).id ), /does not match its declared content identity/, 'provider fallback rejects bytes whose hash disagrees with the selected-cell identity' );
	invalidPayloadConnector.close();
	dynamicPayloadID = `sha256:${hash}`;
	descriptorWorldId = priorDescriptorWorldID;
	includeDynamicPayloadAssets = false;
	payloadFetchOrder.length = 0;
	leaseReleases = 0;
	assert.ok( cellIndexRequests.length > 0 && cellIndexRequests.every( cells => cells.length > 0 && cells.length <= 512 ), 'startup and view cells use bounded coordinate requests' );
	assert.ok( cellIndexRequestQueryLengths.every( length => length <= 4096 ), 'cell index URLs fit worldd dynamic-provider query limit' );
	await connector.ensureCellsForView( [ 1, 0, 1 ], [ 100, 0, 1 ] );
	assert.ok( connector.knownCells.has( '6,0,0' ), 'the projected movement frontier is queried before its cell can be entered' );
	assert.ok( cellIndexRequests.every( cells => cells.length <= 512 ) && cellIndexRequestQueryLengths.every( length => length <= 4096 ), 'movement-frontier batches remain within provider count and URL limits' );
	cellIndexRequests.length = 0;
	cellIndexRequestQueryLengths.length = 0;
	const largeCellQuery = Array.from( { length: 513 }, ( _, index ) => [ index + 1000, 0, 0 ] );
	await connector.ensureCells( largeCellQuery );
	assert.ok( cellIndexRequests.length >= 2 && cellIndexRequests.reduce( ( total, cells ) => total + cells.length, 0 ) === 513 && cellIndexRequests.every( cells => cells.length <= 512 ) && cellIndexRequestQueryLengths.every( length => length <= 4096 ), 'large cell queries split by encoded URL size without dropping cells' );
	assert.equal( connector.knownCells.has( '1512,0,0' ), true, 'the last cell in a multi-batch query is recorded' );
	assert.equal( manifest.title, 'Bridge Fixture · Region One' );
	assert.deepEqual( manifest.spawn.position, [ 1, 8.62, 9 ] );
	assert.equal( manifest.entryPointActionLabel, 'Choose an entry point' );
	assert.equal( manifest.entryPointPrompt, 'Choose an entry point' );
	assert.deepEqual( manifest.entryPoints.map( entry => entry.id ), [ 'entry-a', 'entry-b' ] );
	assert.deepEqual( manifest.avatarOptions, descriptorAvatarOptions, 'world-authored avatar options reach the generic local world manifest' );
	assert.equal( manifest.entryPoints[ 0 ].avatarOptionId, 'short-hair', 'local entry choices preserve their generic avatar option reference' );
	assert.equal( manifest.rules.physicsProfile, 'default' );
	assert.deepEqual( manifest.rules.playerCapsule, { radiusMeters: 0.42, heightMeters: 1.76 }, 'local region world-authored capsule dimensions reach the runtime rules' );
	assert.equal( manifest.rules.movementProfiles.avatars[ 'elsemesh.avatar.stock-male/1' ].stepHeightMeters, 0.6, 'local region avatar step capability comes from world-authored entry metadata' );
	assert.equal( 'seaLevel' in manifest.rules, false, 'local local bridge provider preview does not activate a default waterline' );
	const signedEntryContract = {
		worldId: descriptorWorldId, ownerPeerId: '12345678901234567890', authorityEpoch: 1,
		title: 'Bridge Fixture', spawn: { position: [ 1, 8.62, 9 ], yaw: 0, pitch: -0.1 },
		rules: { playerCapsule: { radiusMeters: 0.42, heightMeters: 1.76 }, movementProfiles: { avatars: { 'elsemesh.avatar.stock-male/1': { stepHeightMeters: 0.6 } } }, maxVisitors: 8, spawnRadius: 8, avatarPolicy: { allowedProfiles: [ 'elsemesh.avatar.stock-male/1' ] } },
		avatarOptions: descriptorAvatarOptions,
		entryPoints: [ { id: 'entry-a', label: 'Entry A', avatarOptionId: 'short-hair' }, { id: 'entry-b', label: 'Entry B' } ],
		entryPointPrompt: 'Choose an entry point', entryPointActionLabel: 'Choose an entry point', experience: null,
	};
	const hostedRegionConnector = new LocalRegionConnector( { ...link, worldId: descriptorWorldId, nodeId: '12345678901234567890', gateway: 'http://127.0.0.1:4190', createWorldConnector: options => ( {
		getManifest: async () => { assert.deepEqual( options, { worldId: descriptorWorldId, nodeId: '12345678901234567890', gateway: 'http://127.0.0.1:4190', directory: '' } ); return signedEntryContract; },
		close() {},
	} ) } );
	const hostedRegionManifest = await hostedRegionConnector.getManifest();
	assert.equal( hostedRegionConnector.localOnly, true, 'hosted dynamic regions retain the local renderer and asset path' );
	assert.equal( hostedRegionConnector.presenceEnabled, true, 'the owner-signed worldd route enables multi-user presence' );
	assert.equal( hostedRegionManifest.ownerPeerId, signedEntryContract.ownerPeerId );
	assert.equal( hostedRegionManifest.rules.spawnRadius, 8, 'hosted admission uses the owner-signed spawn policy' );
	assert.equal( hostedRegionManifest.rules.maxVisitors, 8, 'hosted admission uses the owner-signed visitor limit' );
	assert.equal( hostedRegionManifest.entryPointActionLabel, 'Choose an entry point' );
	hostedRegionConnector.setContentCapability( 'c'.repeat( 64 ) );
	await hostedRegionConnector.ensureCells( [ [ 999, 0, 999 ] ] );
	assert.ok( authenticatedCellRequestOrigins.some( request => request.origin === 'http://127.0.0.1:4190' && request.authorization === `Bearer ${'c'.repeat( 64)}` && request.scope === 'view' ), 'post-admission visible-cell metadata is routed through worldd with its presence capability and view scope' );
	await hostedRegionConnector.ensureCells( [ [ 998, 0, 998 ] ], { purpose: 'collision' } );
	assert.ok( authenticatedCellRequestOrigins.some( request => request.scope === 'collision' ), 'collision-frontier cell metadata uses its separate request scope' );
	const catalogRequestsBeforeExpansion = regionCatalogRequests.length;
	await hostedRegionConnector.updateRegionSelection( { version: 1, regions: [
		{ id: 'region-one', importance: 'visible' }, { id: 'region-next', importance: 'nearby' },
	] } );
	assert.deepEqual( hostedRegionConnector.sourceRegions.map( region => [ region.id, region.importance ] ), [ [ 'region-one', 'visible' ], [ 'region-next', 'nearby' ] ], 'server selection adds only the newly selected region and carries its importance' );
	assert.deepEqual( regionCatalogRequests.slice( catalogRequestsBeforeExpansion ), [ [ 'region-next' ] ], 'browser fetches metadata only for the newly selected region' );
	let slowSelectionStarted;
	const slowSelectionRequest = new Promise( resolve => { slowSelectionStarted = resolve; } );
	gatedRegionCatalogID = 'region-slow';
	gatedRegionCatalogStarted = slowSelectionStarted;
	const staleRegionSelection = hostedRegionConnector.updateRegionSelection( { version: 2, regions: [
		{ id: 'region-one', importance: 'visible' }, { id: 'region-slow', importance: 'background' },
	] } );
	await slowSelectionRequest;
	gatedRegionCatalogID = '';
	await hostedRegionConnector.updateRegionSelection( { version: 3, regions: [
		{ id: 'region-one', importance: 'visible' }, { id: 'region-fast', importance: 'visible' },
	] } );
	await staleRegionSelection;
	assert.equal( gatedRegionCatalogAborts, 1, 'a newer server selection aborts the older pending region-catalog fetch' );
	assert.deepEqual( hostedRegionConnector.sourceRegions.map( region => region.id ), [ 'region-one', 'region-fast' ], 'a superseded region selection cannot replace the newer selected region set' );
	gatedRegionCatalogStarted = null;
	hostedRegionConnector.close();
	const mismatchedSignedContract = { ...signedEntryContract, spawn: { ...signedEntryContract.spawn, position: [ 2, 8.62, 9 ] } };
	const mismatchedRegionConnector = new LocalRegionConnector( { ...link, worldId: descriptorWorldId, gateway: 'http://127.0.0.1:4190', createWorldConnector: () => ( { getManifest: async () => mismatchedSignedContract, close() {} } ) } );
	await assert.rejects( mismatchedRegionConnector.getManifest(), /does not match the dynamic region provider/, 'presence refuses an owner manifest whose signed spawn differs from the live provider' );
	assert.equal( manifest.assets.length, 9, 'the complete Region One cell replaces its visual GLB with independently addressable mesh LOD assets' );
	assert.equal( manifest.objects.length, 6, 'the instance-set cell has no duplicate whole-cell visual GLB object' );
	assert.equal( manifest.assets[ 0 ].id, 'local-region:region-one:16:0,0,0:collision' );
	assert.equal( manifest.objects[ 0 ].assetId, manifest.assets[ 0 ].id );
	assert.equal( manifest.objects[ 0 ].regionCell, true );
	assert.equal( manifest.objects[ 0 ].collisionPayload, true );
	assert.equal( connector.initialRegionCellObjectIDs.has( manifest.objects[ 0 ].id ), true, 'startup preloads collision objects before visuals' );
	assert.equal( connector.initialRegionCellObjectIDs.size, 1, 'only indexed cells in the authored startup footprint are preloaded' );
	assert.equal( manifest.objects.some( object => object.id.endsWith( '-1,0,0:collision' ) ), false, 'empty startup cells do not create synthetic collision assets' );
	assert.equal( connector.emptyCollisionCellsAreVerified, true, 'complete source inventory verifies absent spatial cells as empty' );
	assert.deepEqual( manifest.objects[ 0 ].streamingBounds.center, [ 8, 8, 8 ] );
	const previewSupport = manifest.objects.find( object => object.id === 'elsemesh-object:region-preview-floor-support' );
	assert.equal( previewSupport.assetId, null );
	assert.equal( previewSupport.collision.enabled, true );
	const loaded = await connector.preload();
	assert.equal( loaded.get( manifest.assets[ 0 ].id ).byteLength, bytes.byteLength );
	assert.equal( parseGLB( loaded.get( manifest.assets[ 0 ].id ) ).nodes[ 0 ].extras.elsemeshCollision.coordinateSystem, 'elsemesh-y-up-meters/1', 'collision-only GLB metadata is readable by the ElseMesh loader' );
	const emptyCollisionAssetID = manifest.objects.find( object => object.id.endsWith( '2,0,0:collision' ) ).assetId;
	assert.deepEqual( parseGLB( loaded.get( emptyCollisionAssetID ) ).nodes, [], 'missing collision bytes remain representable to the package loader' );
	assert.equal( loaded.has( meshLodAssetID ), false, 'component startup loads only its descriptor and leaves all geometry variants lazy' );
	assert.deepEqual( payloadFetchOrder.slice( 0, 3 ), [ 'collision', 'collision', 'collision' ], 'collision requests must be fetched before visual requests' );
	assert( payloadFetchOrder.slice( 3 ).every( payload => payload === 'visual' ), 'range-based visual requests follow collision priority' );
	assert.equal( connector.assetBytes, [ ...connector.assets.values() ].reduce( ( sum, value ) => sum + value.byteLength, 0 ), 'unknown collision placeholders are not cached as provider data' );
	assert.equal( leaseReleases, payloadFetchOrder.length, 'each full or ranged fetch should release its temporary visitor lease' );
	const collisionIDs = [ ...connector.collisionObjectIDsByCell.get( '0,0,0' ), ...connector.collisionObjectIDsByCell.get( '1,0,0' ) ];
	const emptyCollisionID = [ ...connector.collisionObjectIDsByCell.get( '2,0,0' ) ][ 0 ];
	assert.ok( connector.collisionObjectIDsAlongPath( [ 15.65, 0, 1 ], [ 15.65, 0, 1 ] ).has( collisionIDs[ 1 ] ), 'collision preload uses the world-authored 0.42 m capsule radius across a cell edge' );
	assert.equal( connector.isCollisionPathReady( [ 1, 0, 1 ], [ 2, 0, 1 ], { loadedObjects: new Set( [ collisionIDs[ 0 ] ] ) } ), true, 'loaded collision with complete source coverage permits a local path' );
	const originalConsoleInfo = console.info;
	let movementDiagnostic;
	connector.regionDiagnostics = true;
	console.info = ( ...args ) => { if ( args[ 0 ] === 'ElseMesh local-region movement gate:' ) movementDiagnostic = args; };
	try {
		assert.equal( connector.isCollisionPathReady( [ 1, 0, 1 ], [ 2, 0, 1 ], { loadedObjects: new Set( [ collisionIDs[ 0 ] ] ) } ), true, 'collision diagnostics preserve a ready path' );
	} finally {
		console.info = originalConsoleInfo;
		connector.regionDiagnostics = false;
	}
	assert.deepEqual( JSON.parse( movementDiagnostic[ 1 ] ).from, [ 1, 0, 1 ], 'movement diagnostics serialize array positions without requiring private helpers' );
	assert.equal( connector.isCollisionPathReady( [ 49, 0, 1 ], [ 50, 0, 1 ], { loadedObjects: new Set() } ), true, 'a path through a cell absent from every complete layer remains open' );
	assert.equal( connector.isCollisionPathReady( [ 15, 0, 1 ], [ 17, 0, 1 ], { loadedObjects: new Set( [ collisionIDs[ 0 ] ] ) } ), false, 'movement stops until collision data for every crossed cell has loaded' );
	assert.equal( connector.isCollisionPathReady( [ 15, 0, 1 ], [ 17, 0, 1 ], { loadedObjects: new Set( collisionIDs ) } ), false, 'a missing collision response remains unknown and blocks the swept path even if the loader has an empty placeholder' );
	secondCellCollisionMissing = false;
	const secondCellCollisionAssetID = manifest.assets.find( asset => asset.id === 'local-region:region-one:16:1,0,0:collision' ).id;
	await connector.getAsset( secondCellCollisionAssetID );
	assert.equal( connector.isCollisionPathReady( [ 15, 0, 1 ], [ 17, 0, 1 ], { loadedObjects: new Set( collisionIDs ) } ), false, 'a shape-bearing response cannot clear source coverage that the provider marked unknown' );
	const emptyCellCollisionAsset = manifest.assets.find( asset => asset.id === 'local-region:region-one:16:2,0,0:collision' );
	assert.ok( emptyCellCollisionAsset );
	assert.equal( connector.isCollisionPathReady( [ 33, 0, 1 ], [ 34, 0, 1 ], { loadedObjects: new Set( [ emptyCollisionID ] ) } ), false, 'an absent payload remains unknown even when index evidence predicts a collision-empty cell' );
	knownEmptyCellCollisionMissing = false;
	const emptyCollisionPayload = await connector.getAsset( emptyCellCollisionAsset.id );
	assert.deepEqual( parseGLB( emptyCollisionPayload ).nodes, [] );
	assert.equal( connector.isCollisionPathReady( [ 33, 0, 1 ], [ 34, 0, 1 ], { loadedObjects: new Set( [ emptyCollisionID ] ) } ), true, 'a valid empty payload plus complete all-source evidence proves the cell has no blocking collision' );
	assert.equal( connector.releaseAsset( manifest.assets[ 0 ].id ), true );
	assert.equal( connector.assetBytes, [ ...connector.assets.values() ].reduce( ( sum, value ) => sum + value.byteLength, 0 ), 'unloaded cells should release cached browser bytes' );
	const cellFetchesBeforeReleasedCellRefetch = cellFetches;
	assert.equal( await connector.getAsset( manifest.assets[ 0 ].id ).then( value => value.byteLength ), bytes.byteLength );
	assert.equal( cellFetches, cellFetchesBeforeReleasedCellRefetch + 1, 'a released cell should be fetched again on demand' );
	assert.equal( leaseReleases, payloadFetchOrder.length, 'collision retries and a refetched cell should release their leases' );
	connector.releaseAsset( manifest.assets[ 0 ].id );
	abortNextCellFetch = true;
	const requestStarted = new Promise( resolve => { abortableFetchStarted = resolve; } );
	const abortController = new AbortController();
	const abortedRequest = connector.getAsset( manifest.assets[ 0 ].id, { signal: abortController.signal } );
	await requestStarted;
	abortController.abort();
	await assert.rejects( abortedRequest, { name: 'AbortError' } );
	assert.equal( leaseReleases, payloadFetchOrder.length, 'aborting a visitor fetch should release its server lease' );
	const retainedAssetId = manifest.assets[ 0 ].id;
	const streamedAssetId = manifest.assets[ 1 ].id;
	connector.releaseAsset( retainedAssetId );
	connector.releaseAsset( streamedAssetId );
	const streamedAssetIDs = [];
	const retainedAssets = await connector.preload( {
		assetIDs: new Set( [ retainedAssetId, streamedAssetId ] ), retainAssets: false,
		retainAssetIDs: new Set( [ retainedAssetId ] ),
		onAsset: async assetId => streamedAssetIDs.push( assetId ),
	} );
	assert.deepEqual( streamedAssetIDs, [ retainedAssetId, streamedAssetId ], 'streamed asset callback receives collision then visual payloads' );
	assert.deepEqual( [ ...retainedAssets.keys() ], [ retainedAssetId ], 'only explicitly retained asset IDs stay in the returned preload map' );
	assert.equal( connector.assets.has( retainedAssetId ), true, 'retained component data remains cached for installation' );
	assert.equal( connector.assets.has( streamedAssetId ), false, 'streamed visuals release their browser byte cache after processing' );
	connector.close();
	assert.equal( connector.assets.size, 0 );
	includeUnknownPrimitiveCell = true;
	const primitiveCoverageConnector = new LocalRegionConnector( link );
	const primitiveCoverageManifest = await primitiveCoverageConnector.getManifest();
	const unknownPrimitiveCollisionID = [ ...primitiveCoverageConnector.collisionObjectIDsByCell.get( '3,0,0' ) ][ 0 ];
	assert.equal( primitiveCoverageConnector.emptyCollisionCellsAreVerified, true, 'bounded unclassified primitives preserve coverage for absent cells elsewhere' );
	const unknownPrimitiveCollisionAsset = primitiveCoverageManifest.assets.find( asset => asset.id === 'local-region:region-one:16:3,0,0:collision' );
	await primitiveCoverageConnector.getAsset( unknownPrimitiveCollisionAsset.id );
	assert.equal( primitiveCoverageConnector.isCollisionPathReady( [ 49, 0, 1 ], [ 50, 0, 1 ], { loadedObjects: new Set( [ unknownPrimitiveCollisionID ] ) } ), false, 'a bounded but unconverted primitive blocks only its indexed cell' );
	assert.equal( primitiveCoverageConnector.isCollisionPathReady( [ 65, 0, 1 ], [ 66, 0, 1 ], { loadedObjects: new Set() } ), false, 'unrequested collision cells remain fail-closed outside the speed-bounded prefetch horizon' );
	await primitiveCoverageConnector.ensureCells( [ [ 4, 0, 0 ] ] );
	assert.equal( primitiveCoverageConnector.isCollisionPathReady( [ 65, 0, 1 ], [ 66, 0, 1 ], { loadedObjects: new Set() } ), true, 'a bounded unknown primitive does not block unrelated verified empty cells' );
	primitiveCoverageConnector.close();
	includeUnknownPrimitiveCell = false;
	includeSupportedPrimitiveCell = true;
	const supportedPrimitiveConnector = new LocalRegionConnector( link );
	await supportedPrimitiveConnector.getManifest();
	await supportedPrimitiveConnector.ensureCells( [ [ 4, 0, 0 ] ] );
	const supportedPrimitiveCollisionID = [ ...supportedPrimitiveConnector.collisionObjectIDsByCell.get( '4,0,0' ) ][ 0 ];
	const supportedPrimitiveCollisionAsset = supportedPrimitiveConnector.manifest.assets.find( asset => asset.id === 'local-region:region-one:16:4,0,0:collision' );
	await supportedPrimitiveConnector.getAsset( supportedPrimitiveCollisionAsset.id );
	assert.equal( supportedPrimitiveConnector.isCollisionPathReady( [ 65, 0, 1 ], [ 66, 0, 1 ], { loadedObjects: new Set( [ supportedPrimitiveCollisionID ] ) } ), true, 'a query-enabled Pawn-blocking primitive with converted geometry permits movement after its collision cell loads' );
	supportedPrimitiveConnector.close();
	includeSupportedPrimitiveCell = false;
	unresolvedInstancedMeshComponents = 1;
	const incompleteCoverageConnector = new LocalRegionConnector( link );
	await incompleteCoverageConnector.getManifest();
	assert.equal( incompleteCoverageConnector.emptyCollisionCellsAreVerified, false, 'unresolved instance bounds prevent treating absent cells as empty' );
	assert.equal( incompleteCoverageConnector.isCollisionPathReady( [ 49, 0, 1 ], [ 50, 0, 1 ], { loadedObjects: new Set() } ), false, 'absent cells remain blocked when the source inventory is incomplete' );
	incompleteCoverageConnector.close();
	unresolvedInstancedMeshComponents = 0;
	unindexedSpatialBoundsComponents = 1;
	const unindexedBoundsConnector = new LocalRegionConnector( link );
	await unindexedBoundsConnector.getManifest();
	assert.equal( unindexedBoundsConnector.emptyCollisionCellsAreVerified, false, 'unindexable broad bounds keep absent cells unverified' );
	assert.equal( unindexedBoundsConnector.isCollisionPathReady( [ 65, 0, 1 ], [ 66, 0, 1 ], { loadedObjects: new Set() } ), false, 'unindexable source bounds keep movement fail-closed across the layer' );
	unindexedBoundsConnector.close();
	unindexedSpatialBoundsComponents = 0;
	descriptorChoices = [];
	const singleSpawnConnector = new LocalRegionConnector( link );
	const singleSpawnManifest = await singleSpawnConnector.getManifest();
	assert.deepEqual( singleSpawnManifest.entryPoints, [], 'a world may temporarily disable optional entry-point choices' );
	const avatarChoiceStorage = { getItem: key => key === `elsemesh.world-avatar-option.v1:${singleSpawnManifest.worldId}` ? 'short-hair' : null };
	assert.deepEqual( await chooseWorldAdmission( singleSpawnManifest, { storage: avatarChoiceStorage, documentRef: null } ), { avatarOptionId: 'short-hair' }, 'a remembered world avatar option survives while the house entry prompt is disabled' );
	singleSpawnConnector.close();
	Object.defineProperty( globalThis, 'navigator', { configurable: true, value: { deviceMemory: 2, storage: {
		getDirectory: async () => new TestOPFSDirectoryHandle(),
		estimate: async () => ( { quota: 4 * 1024 ** 3, usage: [ ...opfsFiles.values() ].reduce( ( total, value ) => total + value.byteLength, 0 ) } ),
	} } } );
	const diskCacheConnector = new LocalRegionConnector( link );
	assert.equal( diskCacheConnector.assetCacheBudgetBytes + diskCacheConnector.assetRangeCacheBudgetBytes, 128 * 1024 * 1024, 'the encoded RAM cache scales down on a low-memory device hint' );
	const cellIndexFetchesBeforeDiskCache = cellIndexRequests.length;
	const diskCacheManifest = await diskCacheConnector.getManifest();
	assert.ok( cellIndexRequests.length > cellIndexFetchesBeforeDiskCache, 'the first provider session downloads its cell-index batches' );
	const visualAssetID = diskCacheManifest.assets.find( asset => asset.id === 'local-region:region-one:16:0,0,0:collision' ).id;
	const visibleAssetID = diskCacheManifest.assets.find( asset => asset.priority === 'visible' && ! diskCacheConnector.collisionAssetIDs.has( asset.id ) )?.id;
	assert.ok( visibleAssetID, 'the provider fixture has a non-collision visible asset for cache-priority integration coverage' );
	const providerFetchesBeforeDiskCache = cellFetches;
	assert.deepEqual( await diskCacheConnector.getAsset( visualAssetID ), bytes );
	const visibleAssetBytes = await diskCacheConnector.getAsset( visibleAssetID );
	assert.ok( visibleAssetBytes instanceof Uint8Array && visibleAssetBytes.byteLength > 0, 'visible assets use the provider cache path' );
	assert.ok( cellFetches > providerFetchesBeforeDiskCache, 'first requests get bytes from the local provider' );
	const providerFetchesAfterDiskCache = cellFetches;
	await waitForDiskWriteQueue( diskCacheConnector );
	const cacheMetadata = [ ...opfsFiles.entries() ].filter( ( [ name ] ) => name.endsWith( '.meta' ) ).map( ( [ , data ] ) => JSON.parse( new TextDecoder().decode( data ) ) );
	assert.ok( cacheMetadata.some( metadata => metadata.priorityRank === 0 ), 'collision content is stored with the highest cache priority' );
	assert.ok( cacheMetadata.some( metadata => metadata.priorityRank === 1 ), 'visible content keeps its highest authored cache priority in the persistent cache' );
	const cellIndexFetchesAfterDiskCache = cellIndexRequests.length;
	assert.equal( diskCacheConnector.releaseAsset( visualAssetID ), true, 'unloading evicts the response from browser RAM' );
	assert.equal( diskCacheConnector.assets.has( visualAssetID ), false, 'unloaded response is no longer held in the connector memory cache' );
	assert.deepEqual( await diskCacheConnector.getAsset( visualAssetID ), bytes, 'the unloaded response is promoted back from the persistent browser disk cache' );
	assert.equal( cellFetches, providerFetchesAfterDiskCache, 'demotion to disk avoids another provider request' );
	let memoryHitDiskTouches = 0;
	const touchDiskCache = diskCacheConnector.diskCache.touch.bind( diskCacheConnector.diskCache );
	diskCacheConnector.diskCache.touch = async ( assetID, priorityRank ) => { memoryHitDiskTouches ++; return touchDiskCache( assetID, priorityRank ); };
	await diskCacheConnector.getAsset( visualAssetID );
	assert.equal( memoryHitDiskTouches, 1, 'a browser RAM hit refreshes the matching disk LRU recency' );
	diskCacheConnector.close();
	const diskCacheReloadedConnector = new LocalRegionConnector( link );
	const diskCacheReloadedManifest = await diskCacheReloadedConnector.getManifest();
	assert.equal( cellIndexRequests.length, cellIndexFetchesAfterDiskCache, 'a new connector reuses cell-index batches from the persistent browser disk cache' );
	assert.equal( diskCacheReloadedConnector.collisionCoverageByRegion.has( 'region-one' ), true, 'the cached first cell-index batch restores the per-region collision completeness summary' );
	const reloadedVisualAssetID = diskCacheReloadedManifest.assets.find( asset => asset.id === visualAssetID ).id;
	assert.deepEqual( await diskCacheReloadedConnector.getAsset( reloadedVisualAssetID ), bytes );
	assert.equal( cellFetches, providerFetchesAfterDiskCache, 'a new connector reuses the persistent cache without a provider request' );
	diskCacheReloadedConnector.close();
	const cachedCellIndexRequestCount = cellIndexRequests.length;
	previewVisualComponentPathExclusions = { 'test-map': [ 'new-visual-exclusion' ] };
	const changedCellIndexIdentityConnector = new LocalRegionConnector( link );
	await changedCellIndexIdentityConnector.getManifest();
	assert.ok( cellIndexRequests.length > cachedCellIndexRequestCount, 'changed world visual exclusions do not reuse stale cached cell-index responses' );
	changedCellIndexIdentityConnector.close();
	previewVisualComponentPathExclusions = {};
	const rangeCacheConnector = new LocalRegionConnector( link );
	const rangeCacheManifest = await rangeCacheConnector.getManifest();
	const rangeAssetID = rangeCacheManifest.components[ 0 ].assets.find( reference => reference.kind === 'glb' ).assetId;
	const rangePriorityConnector = new LocalRegionConnector( link );
	const rangePriorityManifest = await rangePriorityConnector.getManifest();
	const rangePrioritySourceID = rangePriorityManifest.components[ 0 ].assets.find( reference => reference.kind === 'glb' ).assetId;
	const rangePrioritySourceURL = rangePriorityConnector.regionAssets.get( rangePrioritySourceID );
	rangePriorityConnector.assetRangeCacheBudgetBytes = 32;
	const priorityRanges = [
		{ id: 'range-visible-a', rank: 1, start: 0 },
		{ id: 'range-nearby', rank: 2, start: 16 },
		{ id: 'range-visible-b', rank: 1, start: 32 },
		{ id: 'range-background', rank: 3, start: 48 },
	];
	for ( const item of priorityRanges ) {
		rangePriorityConnector.regionAssets.set( item.id, rangePrioritySourceURL );
		rangePriorityConnector.assetPriorityRanks.set( item.id, item.rank );
	}
	const priorityRangeRequest = item => ( { start: item.start, end: item.start + 15, etag: `"sha256-${hash}"`, totalLength: bytes.byteLength } );
	const rangePriorityFetchesBefore = rangeFetches;
	for ( const item of priorityRanges.slice( 0, 2 ) ) await rangePriorityConnector.getAssetRange( item.id, priorityRangeRequest( item ) );
	await rangePriorityConnector.getAssetRange( priorityRanges[ 2 ].id, priorityRangeRequest( priorityRanges[ 2 ] ) );
	assert.equal( rangePriorityConnector.assetRangeBytes, 32, 'the bounded range cache keeps its exact byte limit after priority admission' );
	assert.equal( rangePriorityConnector.assetRanges.has( `${priorityRanges[ 0 ].id}\n${priorityRangeRequest( priorityRanges[ 0 ] ).etag}\n0-15` ), true, 'visible range data remains resident while an equal-priority visible range arrives' );
	assert.equal( rangePriorityConnector.assetRanges.has( `${priorityRanges[ 1 ].id}\n${priorityRangeRequest( priorityRanges[ 1 ] ).etag}\n16-31` ), false, 'a visible range may evict lower-priority nearby data' );
	await rangePriorityConnector.getAssetRange( priorityRanges[ 3 ].id, priorityRangeRequest( priorityRanges[ 3 ] ) );
	assert.equal( rangePriorityConnector.assetRanges.has( `${priorityRanges[ 2 ].id}\n${priorityRangeRequest( priorityRanges[ 2 ] ).etag}\n32-47` ), true, 'background range admission cannot evict visible data' );
	assert.equal( rangePriorityConnector.assetRangeBytes, 32, 'rejected lower-priority data does not exceed the range-cache budget' );
	const priorityRangeHitsBefore = rangeFetches;
	await rangePriorityConnector.getAssetRange( priorityRanges[ 0 ].id, priorityRangeRequest( priorityRanges[ 0 ] ) );
	await rangePriorityConnector.getAssetRange( priorityRanges[ 2 ].id, priorityRangeRequest( priorityRanges[ 2 ] ) );
	assert.equal( rangeFetches, priorityRangeHitsBefore, 'resident visible ranges are reused from the priority cache' );
	await rangePriorityConnector.getAssetRange( priorityRanges[ 1 ].id, priorityRangeRequest( priorityRanges[ 1 ] ) );
	await rangePriorityConnector.getAssetRange( priorityRanges[ 3 ].id, priorityRangeRequest( priorityRanges[ 3 ] ) );
	assert.equal( rangeFetches, rangePriorityFetchesBefore + 6, 'evicted nearby and rejected background ranges are fetched again on demand' );
	rangePriorityConnector.close();
	const rangePromotionConnector = new LocalRegionConnector( link );
	const rangePromotionManifest = await rangePromotionConnector.getManifest();
	const rangePromotionParentID = rangePromotionManifest.components[ 0 ].assets.find( reference => reference.kind === 'glb' ).assetId;
	const rangePromotionParentURL = rangePromotionConnector.regionAssets.get( rangePromotionParentID );
	const rangePromotionChildID = `sha256:${hash}`;
	rangePromotionConnector.assetRangeCacheBudgetBytes = 16;
	rangePromotionConnector.regionAssets.set( rangePromotionChildID, rangePromotionParentURL );
	rangePromotionConnector.assetPriorityRanks.set( rangePromotionParentID, 1 );
	rangePromotionConnector.assetPriorityRanks.set( rangePromotionChildID, 3 );
	const promotedRange = { start: 0, end: 15, etag: `"sha256-${hash}"`, totalLength: bytes.byteLength };
	await rangePromotionConnector.getAssetRange( rangePromotionChildID, promotedRange );
	const promotedRangeKey = `${rangePromotionChildID}\n${promotedRange.etag}\n0-15`;
	const promotedDiskPriorities = [];
	rangePromotionConnector.diskCache = { touch: async ( assetID, priorityRank ) => { promotedDiskPriorities.push( [ assetID, priorityRank ] ); return true; } };
	rangePromotionConnector.registerExternalTextureAsset( rangePromotionParentID, rangePromotionChildID );
	assert.equal( rangePromotionConnector.assetRangePriorityRanks.get( promotedRangeKey ), 1, 'a cached range is promoted when its parent asset becomes higher priority' );
	assert.deepEqual( promotedDiskPriorities, [ [ rangePromotionChildID, 1 ] ], 'persistent dynamic asset data is promoted when its parent selection becomes higher priority' );
	rangePromotionConnector.close();
	const rangeRequest = { start: 0, end: 31, etag: `"sha256-${hash}"`, totalLength: bytes.byteLength };
	const rangeFetchesBefore = rangeFetches;
	const firstRange = await rangeCacheConnector.getAssetRange( rangeAssetID, rangeRequest );
	assert.deepEqual( firstRange.bytes, bytes.slice( 0, 32 ) );
	assert.equal( firstRange.totalLength, bytes.byteLength );
	assert.equal( rangeFetches, rangeFetchesBefore + 1, 'an uncached level range is fetched on demand' );
	assert.deepEqual( ( await rangeCacheConnector.getAssetRange( rangeAssetID, rangeRequest ) ).bytes, firstRange.bytes );
	assert.equal( rangeFetches, rangeFetchesBefore + 1, 'a requested level range is reused from the browser RAM LRU' );
	const multiRanges = [ { start: 0, end: 11 }, { start: 20, end: 27 } ];
	const multiRangeFetchesBefore = rangeFetches;
	const multiRangeResult = await rangeCacheConnector.getAssetRanges( rangeAssetID, multiRanges, { etag: rangeRequest.etag, totalLength: bytes.byteLength } );
	assert.deepEqual( multiRangeResult.map( range => range.bytes ), multiRanges.map( range => bytes.slice( range.start, range.end + 1 ) ) );
	assert.equal( rangeFetches, multiRangeFetchesBefore + 1, 'disjoint ranges share one leased multipart request' );
	await rangeCacheConnector.getAssetRanges( rangeAssetID, multiRanges, { etag: rangeRequest.etag, totalLength: bytes.byteLength } );
	assert.equal( rangeFetches, multiRangeFetchesBefore + 1, 'multipart ranges are independently reused from browser RAM' );
	await waitForDiskWriteQueue( rangeCacheConnector );
	rangeCacheConnector.close();
	const rangeDiskReloadedConnector = new LocalRegionConnector( link );
	const rangeDiskReloadedManifest = await rangeDiskReloadedConnector.getManifest();
	const rangeDiskAssetID = rangeDiskReloadedManifest.components[ 0 ].assets.find( reference => reference.kind === 'glb' ).assetId;
	assert.deepEqual( ( await rangeDiskReloadedConnector.getAssetRange( rangeDiskAssetID, rangeRequest ) ).bytes, firstRange.bytes );
	assert.equal( rangeFetches, multiRangeFetchesBefore + 1, 'a requested level range is reused from OPFS after connector restart' );
	assert.deepEqual( ( await rangeDiskReloadedConnector.getAssetRanges( rangeDiskAssetID, multiRanges, { etag: rangeRequest.etag, totalLength: bytes.byteLength } ) ).map( range => range.bytes ), multiRangeResult.map( range => range.bytes ) );
	assert.equal( rangeFetches, multiRangeFetchesBefore + 1, 'multipart level ranges are independently reused from OPFS after connector restart' );
	rangeDiskReloadedConnector.close();
	const cacheSizingEvents = [];
	const cacheSizingConnector = new LocalRegionConnector( {
		localProvider: 'http://127.0.0.1:41001', localMap: 'Region One',
		ownerConnector: {
			startStartupAsset: ( assetId, expectedBytes ) => { cacheSizingEvents.push( { type: 'start', assetId, expectedBytes } ); return 1; },
			updateStartupAsset: ( id, stage, details ) => cacheSizingEvents.push( { type: 'update', id, stage, ...details } ),
			finishStartupAsset: ( id, result ) => cacheSizingEvents.push( { type: 'finish', id, ...result } ),
		},
	} );
	cacheSizingConnector.manifest = { assets: [ { id: rangeAssetID, kind: 'binary', priority: 'visible', bytes: bytes.byteLength } ], objects: [], components: [] };
	cacheSizingConnector.diskCache = { cachedByteLength: () => new Promise( () => {} ) };
	void cacheSizingConnector.preload( { assetIDs: new Set( [ rangeAssetID ] ), concurrency: 1 } );
	await Promise.resolve();
	assert.deepEqual( cacheSizingEvents.at( -1 ), { type: 'update', id: 1, stage: 'preparing', phase: 'asset-cache-sizing' }, 'a stalled disk-cache size lookup remains visible as active asset work' );
	cacheSizingConnector.close();
	console.log( 'local region connector tests passed' );
} finally {
	globalThis.fetch = originalFetch;
	if ( originalNavigator ) Object.defineProperty( globalThis, 'navigator', originalNavigator );
	else delete globalThis.navigator;
}
