import assert from 'node:assert/strict';
import { PerspectiveCamera } from '../src/engine/scene/Camera.js';
import { selectWorldEntryComponentsForConnectorView } from '../src/network/WorldStreaming.js';

const camera = new PerspectiveCamera( 60, 1, 0.1, 200 );
camera.lookAt( 0, 0, -1 );
camera.updateMatrixWorld( true );
const staticComponent = ( id, assetId, priority, center, radius ) => ( {
	id,
	type: 'elsemesh.static-model-instance-set/1',
	assets: [ { assetId } ],
	streamingBounds: { center, radius },
	...( priority ? { priority } : {} ),
} );
const components = [
	staticComponent( 'large-visible', 'large', 'visible', [ 0, 0, -25 ], 20 ),
	staticComponent( 'near-visible', 'near', 'visible', [ 0, 0, -3 ], 1 ),
	staticComponent( 'portal-preview', 'portal', 'portal-preview', [ 0, 0, -20 ], 2 ),
	staticComponent( 'background-model', 'background', 'background', [ 0, 0, -8 ], 7 ),
	{ id: 'world-surface', type: 'elsemesh.fixture-surface/1', streamingBounds: { center: [ 0, 0, -10 ], radius: 4 } },
];
const manifest = { assets: [], components };

const entry = selectWorldEntryComponentsForConnectorView( null, manifest, camera, {
	nearbyDistance: 0, maxDistance: 100, maxPriority: 'background', maxStaticModelComponents: 2,
} );
assert.deepEqual( entry.map( component => component.id ), [ 'portal-preview', 'large-visible', 'world-surface' ],
	'entry keeps the highest-impact visible models and portal previews while retaining required non-static components' );

const smallWorld = selectWorldEntryComponentsForConnectorView( null, { assets: [], components: components.slice( 0, 2 ) }, camera, {
	nearbyDistance: 0, maxDistance: 100, maxPriority: 'background', maxStaticModelComponents: 2,
} );
assert.deepEqual( smallWorld.map( component => component.id ), [ 'large-visible', 'near-visible' ],
	'small entry views keep all visible static-model components when they fit the budget' );

console.log( 'ok world entry selects scene-defining models before progressive remainder' );
