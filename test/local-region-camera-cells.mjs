import assert from 'node:assert/strict';
import { Euler, PerspectiveCamera } from '../src/engine/index.js';
import { LocalRegionConnector } from '../src/network/LocalRegionConnector.js';
import { localRegionStartupDistanceMeters, selectLocalRegionStreamingObjects } from '../src/network/LocalRegionStartup.js';
import { selectWorldComponentsForConnectorView } from '../src/network/WorldStreaming.js';

const requestedCells = [];
const descriptor = {
	schema: 'elsemesh.dynamic-region-provider/1', worldId: 'elsemesh:test-camera-view', sourceRevision: 'source-1',
	cacheRevision: 'source-1:converter-1', readOnly: true, regions: '/v1/regions', regionScope: { regionIds: [ 'hall' ] },
	entrySelection: {
		entryPointActionLabel: 'Enter', entryPointPrompt: 'Enter the room?', choices: [ { id: 'start', label: 'Start' } ],
		previewSpawn: { position: [ 0, 8.62, 90 ], yaw: 180, pitch: - 0.1 },
		previewRegion: { regionIds: [ 'hall' ], cellSizeMeters: 8, maxViewDistanceMeters: 64 },
	},
};
const collisionSourceInventory = {
	staticMeshComponents: 0, otherPrimitiveComponents: 0, unclassifiedOtherPrimitiveComponents: 0,
	explicitlyNonQueryOtherPrimitiveComponents: 0, explicitlyNonBlockingForPawnOtherPrimitiveComponents: 0,
	userVerifiedNonBlockingForPawnOtherPrimitiveComponents: 0, audioOnlyPolicyExcludedOtherPrimitiveComponents: 0,
	worldPolicyNonBlockingVolumeComponents: 0,
	noSkeletalCollisionGeometryComponents: 0, landscapeHeightfieldCollisionComponents: 0,
	unresolvedInstancedMeshComponents: 0, otherPrimitiveStatuses: {},
	unindexedOtherPrimitiveComponents: 0, unindexedOtherPrimitiveObjectPaths: [],
	unindexedOtherPrimitiveObjectPathsTruncated: false, unindexedSpatialBoundsComponents: 0,
	unindexedSpatialBoundsFailures: [], unindexedSpatialBoundsFailuresTruncated: false,
};

const previousFetch = globalThis.fetch;
globalThis.fetch = async input => {
	const url = new URL( input );
	if ( url.pathname.endsWith( '/descriptor' ) ) return Response.json( descriptor );
	if ( url.pathname === '/v1/regions' ) return Response.json( { regions: [ { id: 'hall', label: 'Hall', asset: '/v1/regions/hall' } ] } );
	if ( url.pathname === '/v1/regions/hall/cells' ) {
		requestedCells.push( ...url.searchParams.getAll( 'cell' ) );
		return Response.json( { sourceRevision: 'source-1', cellSizeMeters: 8, ...( url.searchParams.get( 'coverage' ) === '1' ? { collisionCoverage: collisionSourceInventory.unindexedOtherPrimitiveComponents === 0 && collisionSourceInventory.unindexedSpatialBoundsComponents === 0 && collisionSourceInventory.landscapeHeightfieldCollisionComponents === 0 && collisionSourceInventory.unresolvedInstancedMeshComponents === 0 } : {} ), cells: [] } );
	}
	throw new Error( `Unexpected provider request: ${url}` );
};

try {
	const connector = new LocalRegionConnector( { localProvider: 'http://127.0.0.1:4179', localMap: 'Hall' } );
	await connector.getManifest();
	assert.ok( requestedCells.includes( '0,0,15' ), 'startup collision lookahead covers cells reachable within the authored movement horizon' );
	const collisionLookaheadCellCount = requestedCells.length;
	const camera = new PerspectiveCamera( 60, 1.8, 0.1, 1000 );
	camera.position.set( 0, 8.62, 90 );
	camera.quaternion.setFromEuler( new Euler( - 0.1, Math.PI, 0, 'YXZ' ) );
	const entryDistance = localRegionStartupDistanceMeters( connector );
	await connector.ensureCellsForCamera( camera, { maxViewDistanceMeters: entryDistance } );
	const entryCellCount = requestedCells.length;
	assert.ok( entryCellCount >= collisionLookaheadCellCount, 'near-entry camera discovery preserves spawn and movement-frontier cells' );
	await connector.ensureCellsForCamera( camera );
	assert.ok( requestedCells.length > entryCellCount, 'full camera-frustum discovery can add farther cells after entry' );

	const visibleManifest = {
		assets: [],
		objects: [
			{ id: 'visible-wall', priority: 'visible', transform: { position: [ 0, 0, 0 ], yaw: 0 }, streamingBounds: { center: [ 0, 8, 120 ], radius: 12, maxDistanceMeters: 64 } },
			{ id: 'visible-wall-collision', priority: 'visible', transform: { position: [ 0, 0, 0 ], yaw: 0 }, collisionPayload: true, streamingBounds: { center: [ 0, 8, 120 ], radius: 12, maxDistanceMeters: 64 } },
			{ id: 'rear-cell-wide-object', priority: 'visible', sourceRegionCell: { regionID: 'hall', coordinates: [ 1, 0, 10 ] }, transform: { position: [ 0, 0, 0 ], yaw: 0 }, streamingBounds: { center: [ 0, 11.9, 88 ], radius: 33, maxDistanceMeters: 64 } },
		],
	};
	assert.deepEqual( selectLocalRegionStreamingObjects( connector, visibleManifest, camera ).map( object => object.id ), [ 'visible-wall' ], 'background visual streaming does not load view-frustum collision cells ahead of permitted movement' );
	const sharedMeshLOD = 'shared-mesh-lod';
	const rejectedCellURL = 'http://127.0.0.1:4179/v1/regions/hall?cell=1%2C0%2C10%2C8&payload=visual';
	const visibleCellURL = 'http://127.0.0.1:4179/v1/regions/hall?cell=0%2C0%2C11%2C8&payload=visual';
	connector.regionAssets.set( sharedMeshLOD, rejectedCellURL );
	connector.regionAssetsByCell.set( `hall\0${[ 0, 0, 11 ].join( ',' )}`, new Map( [ [ sharedMeshLOD, visibleCellURL ] ] ) );
	const visibleComponents = selectWorldComponentsForConnectorView( connector, {
		assets: [],
		components: [
			{ id: 'rear-cell-floor-bounds', sourceRegionCell: { regionID: 'hall', coordinates: [ 1, 0, 10 ] }, streamingBounds: { center: [ 0, 11.9, 88 ], radius: 33, maxDistanceMeters: 64 } },
			{ id: 'forward-cell-floor-bounds', sourceRegionCell: { regionID: 'hall', coordinates: [ 0, 0, 11 ] }, assets: [ { assetId: sharedMeshLOD } ], streamingBounds: { center: [ 0, 11.9, 88 ], radius: 33, maxDistanceMeters: 64 } },
		],
	}, camera, { nearbyDistance: 0, maxDistance: 64 } );
	assert.deepEqual( visibleComponents.map( component => component.id ), [ 'forward-cell-floor-bounds' ], 'wide component bounds cannot stream a source cell outside the actual camera frustum' );
	assert.equal( connector.regionAssets.get( sharedMeshLOD ), visibleCellURL, 'a shared model LOD uses the visible cell as its authorization route instead of the first indexed cell' );
	connector.close();
} finally {
	globalThis.fetch = previousFetch;
}

console.log( 'ok local region startup discovers far cells from the camera frustum' );
