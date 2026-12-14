import assert from 'node:assert/strict';
import { WorldConnector } from '../src/network/WorldConnector.js';

const connector = new WorldConnector( {
	worldId: 'elsemesh:0123456789abcdef',
	gateway: 'https://world.example',
} );

try {
	connector.acknowledgeRegionSelection( 2 );
	connector.acknowledgeRegionSelection( 1 );
	assert.equal( connector.regionSelectionVersion, 2, 'a delayed snapshot acknowledgement cannot roll back the applied selection version' );
	assert.throws( () => connector.acknowledgeRegionSelection( -1 ), /Invalid acknowledged region selection version/ );
} finally {
	connector.close();
}

console.log( 'world connector selection tests passed' );
