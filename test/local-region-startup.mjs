import assert from 'node:assert/strict';
import { localRegionStartupDistanceMeters, selectLocalRegionEntryObjects, selectLocalRegionStartupObjects, selectLocalRegionStreamingObjects } from '../src/network/LocalRegionStartup.js';
import { PerspectiveCamera } from '../src/engine/scene/Camera.js';

const camera = new PerspectiveCamera( 60, 1, 0.1, 200 );
camera.position.set( 0, 1.62, 0 );
camera.lookAt( 0, 1.62, -1 );
camera.updateMatrixWorld( true );
let collisionPath;
const connector = {
	localOnly: true,
	cellSizeMeters: 8,
	collisionObjectIDsAlongPath: ( from, to ) => {
		collisionPath = { from, to };
		return [ 'spawn-collision' ];
	},
};
const manifest = {
	assets: [],
	rules: { spawnRadius: 0 },
	objects: [
		{ id: 'visible-floor', assetId: 'visual-floor', priority: 'visible', transform: { position: [ 0, 0, -6 ], yaw: 0 }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 2 } },
		{ id: 'visible-far-cell', assetId: 'visual-far', priority: 'visible', regionCell: true, transform: { position: [ 0, 0, 0 ] }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, -50 ], radius: 2 } },
		{ id: 'startup-roof', assetId: 'visual-roof', priority: 'background', regionCell: true, transform: { position: [ 0, 0, 0 ] }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 30, 20, -30 ], radius: 2 } },
		{ id: 'off-view-visual', assetId: 'visual-off-view', priority: 'visible', transform: { position: [ 80, 0, 0 ], yaw: 0 }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 2 } },
		{ id: 'nearby-collision', assetId: 'collision-nearby', priority: 'visible', collisionPayload: true, transform: { position: [ 0, 0, -6 ], yaw: 0 }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 2 } },
		{ id: 'spawn-collision', assetId: 'collision-spawn', priority: 'background', collisionPayload: true, transform: { position: [ 80, 0, 0 ], yaw: 0 }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 2 } },
		{ id: 'background-visual', assetId: 'visual-background', priority: 'background', regionCell: true, transform: { position: [ 0, 0, -6 ], yaw: 0 }, scale: [ 1, 1, 1 ], streamingBounds: { center: [ 0, 0, 0 ], radius: 2 } },
	],
};
const selected = selectLocalRegionStartupObjects( connector, manifest, camera, { position: [ 0, 1.62, 0 ] } );
const selectedIDs = selected.map( object => object.id );
const entry = selectLocalRegionEntryObjects( connector, manifest, selected, camera );
const entryIDs = entry.map( object => object.id );
const streamingIDs = selectLocalRegionStreamingObjects( connector, manifest, camera ).map( object => object.id );

assert.equal( localRegionStartupDistanceMeters( connector ), 24, 'a small cell size starts with a bounded near-entry radius' );
assert.equal( localRegionStartupDistanceMeters( { cellSizeMeters: 32, maxViewDistanceMeters: 500 } ), 64, 'normal cells start with two cells of nearby coverage' );
assert.equal( localRegionStartupDistanceMeters( { cellSizeMeters: 256, maxViewDistanceMeters: 500 } ), 64, 'large authored cells remain within the startup distance cap' );
assert.equal( localRegionStartupDistanceMeters( { cellSizeMeters: 32, maxViewDistanceMeters: 40 } ), 40, 'small authored worlds can use their full view distance at entry' );

assert.ok( selectedIDs.includes( 'visible-floor' ), 'visible startup geometry loads before the rest of the world' );
assert.ok( selectedIDs.includes( 'spawn-collision' ), 'collision intersecting the spawn capsule is selected even when outside the camera view' );
assert.ok( ! selectedIDs.includes( 'nearby-collision' ), 'unneeded nearby collision does not delay initial rendering' );
assert.ok( ! selectedIDs.includes( 'off-view-visual' ), 'off-view visuals do not delay startup' );
assert.ok( selectedIDs.includes( 'background-visual' ), 'in-view background-priority visuals load at coarse quality before refinement' );
assert.equal( collisionPath.from.y, 0, 'initial collision frontier starts at the player feet, not the camera eye' );
assert.deepEqual( collisionPath.from, collisionPath.to, 'initial collision request covers the spawn capsule position' );

assert.ok( entryIDs.includes( 'visible-floor' ), 'entry retains a visual cell intersecting the spawn neighborhood' );
assert.ok( ! selectedIDs.includes( 'startup-roof' ) && ! entryIDs.includes( 'startup-roof' ), 'off-view visuals are not forced into startup by a world-specific cell list' );
assert.ok( entryIDs.includes( 'background-visual' ), 'entry retains in-view background-priority geometry for the coarse coverage barrier' );
assert.ok( entryIDs.includes( 'spawn-collision' ), 'spawn collision remains in the entry barrier' );
assert.ok( ! selectedIDs.includes( 'visible-far-cell' ) && ! entryIDs.includes( 'visible-far-cell' ), 'distant visible assets do not delay the entry scene' );
assert.ok( streamingIDs.includes( 'visible-far-cell' ), 'distant visible assets remain eligible for progressive streaming after entry' );
console.log( 'ok local startup prioritizes nearby geometry and spawn collision, then streams distant visuals' );
