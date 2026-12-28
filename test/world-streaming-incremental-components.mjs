import assert from 'node:assert/strict';
import { App } from '../src/App.js';
import { PerspectiveCamera } from '../src/engine/index.js';
import { LocalRegionConnector } from '../src/network/LocalRegionConnector.js';

const staticComponent = { id: 'walls', type: 'elsemesh.static-model-instance-set/1', assets: [ { assetId: 'wall-descriptor', kind: 'static-model-instance-set/1' } ] };
const dependentComponent = { id: 'dependent', type: 'elsemesh.ground-detail-field/1', assets: [ { assetId: 'dependent-asset', kind: 'other' } ] };
const root = { userData: { worldPackage: { loadedObjects: new Set() }, installedWorldComponentIDs: new Set() } };
let stopPreload;
const pending = new Promise( resolve => { stopPreload = resolve; } );
const calls = [];
const connector = {
	localOnly: true, dynamicRegions: true, worldId: 'test', maxViewDistanceMeters: 100, collisionAssetIDs: new Set(), assets: new Map(),
	manifest: { objects: [], components: [ staticComponent, dependentComponent ], assets: [ { id: 'wall-descriptor' }, { id: 'dependent-asset' } ] },
	async preload( options ) {
		const bytes = new Uint8Array( [ 1 ] );
		this.assets.set( 'wall-descriptor', bytes );
		await options.onAsset( 'wall-descriptor', bytes );
		await pending;
		return new Map();
	},
};
const state = { root, controller: new AbortController(), lastUpdate: - 1000, loading: false, coveragePose: [ 0, 0, 0, 0, 0, 0, 1 ] };
const app = Object.assign( Object.create( App.prototype ), {
	worldConnector: connector, linkedWorldRoot: root, worldStreamState: new Map( [ [ 'test', state ] ] ),
	remoteWorldActive: true, camera: new PerspectiveCamera(), vegetationEnabled: true,
	async installWorldComponents( _root, _connector, ids ) { calls.push( [ ...ids ] ); },
} );
app.updateWorldStreaming();
await new Promise( resolve => setImmediate( resolve ) );
assert.equal( state.loading, true, 'preload remains pending' );
assert.deepEqual( calls, [ [ 'walls' ] ], 'standalone static component installs before the rest of the preload' );
state.controller.abort();
stopPreload();
await new Promise( resolve => setImmediate( resolve ) );
assert.equal( state.loading, false );

const selectedAssetID = `sha256:${'a'.repeat( 64 )}`;
let selectionLoadSignal;
const selectionRoot = { userData: { worldPackage: { loadedObjects: new Set() }, installedWorldComponentIDs: new Set() } };
const selectionState = {
	root: selectionRoot, controller: new AbortController(), lastUpdate: - 1000, loading: false,
	coveragePose: [ 0, 0, 0, 0, 0, 0, 1 ],
};
const selectionConnector = {
	localOnly: false, dynamicRegions: false, worldId: 'selection-abort',
	manifest: {
		assets: [ { id: selectedAssetID, priority: 'nearby' } ], components: [],
		objects: [ { id: 'elsemesh-object:predicted', assetId: selectedAssetID, priority: 'nearby' } ],
	},
	assetSelection: {
		version: 1, manifestVersion: 1, objectIds: [ 'elsemesh-object:predicted' ], componentIds: [],
		assets: [ { assetId: selectedAssetID, importance: 'nearby' } ],
	},
	preload( options ) {
		selectionLoadSignal = options.signal;
		return new Promise( ( _resolve, reject ) => options.signal.addEventListener( 'abort', () => reject( options.signal.reason ), { once: true } ) );
	},
};
const selectionApp = Object.assign( Object.create( App.prototype ), {
	worldConnector: selectionConnector, linkedWorldRoot: selectionRoot,
	worldStreamState: new Map( [ [ selectionConnector.worldId, selectionState ] ] ),
	remoteWorldActive: true, camera: new PerspectiveCamera(), vegetationEnabled: true,
	updateWorldCoarseCoverage() {},
} );
selectionApp.updateWorldStreaming();
await new Promise( resolve => setImmediate( resolve ) );
assert.equal( selectionState.loading, true, 'server-selected predicted asset starts a view batch' );
selectionConnector.assetSelection = { version: 2, manifestVersion: 1, objectIds: [], componentIds: [], assets: [] };
selectionState.lastUpdate = - 1000;
selectionApp.updateWorldStreaming();
assert.equal( selectionLoadSignal.aborted, true, 'a worldd selection change aborts an in-flight batch for content no longer selected' );
await new Promise( resolve => setImmediate( resolve ) );
assert.equal( selectionState.loading, false, 'selection-driven cancellation releases the view loader for newly selected content' );

const local = new LocalRegionConnector( { localProvider: 'http://127.0.0.1:1234', localMap: 'test' } );
local.manifest = {
	assets: [ { id: 'far', kind: 'descriptor' }, { id: 'near', kind: 'descriptor' }, { id: 'collision', kind: 'collision' } ],
	objects: [ { id: 'collision-object', assetId: 'collision', regionCell: '0', streamingBounds: { center: [ 90, 0, 0 ], radius: 0 } } ],
	components: [
		{ id: 'far-component', type: 'other', streamingBounds: { center: [ 50, 0, 0 ], radius: 0 }, assets: [ { assetId: 'far' } ] },
		{ id: 'near-component', type: 'other', streamingBounds: { center: [ 2, 0, 0 ], radius: 0 }, assets: [ { assetId: 'near' } ] },
	],
};
local.collisionAssetIDs.add( 'collision' );
local.getAsset = async () => new Uint8Array( [ 1 ] );
const order = [];
await local.preload( { assetIDs: [ 'far', 'near', 'collision' ], position: [ 0, 0, 0 ], onAsset: async id => { order.push( id ); } } );
assert.deepEqual( order, [ 'collision', 'near', 'far' ], 'collision remains first and component descriptors sort by distance' );
console.log( 'PASS: static components install incrementally and prioritize nearby descriptors after collision' );
