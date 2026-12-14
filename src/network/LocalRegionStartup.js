import { PLAYER_EYE_HEIGHT } from '../player/PlayerDimensions.js';
import { worldSpawnCollisionObjectIDs } from './WorldSpawn.js';
import { selectWorldObjectsForConnectorView } from './WorldStreaming.js';

const LOCAL_REGION_ENTRY_DISTANCE_MIN_METERS = 24;
const LOCAL_REGION_ENTRY_DISTANCE_MAX_METERS = 64;

export function localRegionStartupDistanceMeters( connector ) {
	const cellSize = Number.isFinite( connector?.cellSizeMeters ) && connector.cellSizeMeters > 0 ? connector.cellSizeMeters : 32;
	const authoredMaximum = connector?.maxViewDistanceMeters;
	const boundedEntryDistance = Math.max( LOCAL_REGION_ENTRY_DISTANCE_MIN_METERS, Math.min( LOCAL_REGION_ENTRY_DISTANCE_MAX_METERS, cellSize * 2 ) );
	return Number.isFinite( authoredMaximum ) && authoredMaximum > 0 ? Math.min( authoredMaximum, boundedEntryDistance ) : boundedEntryDistance;
}

export function selectLocalRegionStartupObjects( connector, manifest, camera, spawn ) {
	const visibleObjects = selectWorldObjectsForConnectorView( connector, manifest, camera, {
		nearbyDistance: 0,
		maxDistance: localRegionStartupDistanceMeters( connector ),
		maxPriority: 'background',
	} );
	const selectedIDs = new Set( visibleObjects.filter( object => ! object.collisionPayload ).map( object => object.id ) );
	const spawnFoot = {
		x: spawn.position[ 0 ],
		y: spawn.position[ 1 ] - PLAYER_EYE_HEIGHT,
		z: spawn.position[ 2 ],
	};
	for ( const objectID of connector.collisionObjectIDsAlongPath( spawnFoot, spawnFoot ) ) selectedIDs.add( objectID );
	for ( const objectID of worldSpawnCollisionObjectIDs( manifest, spawn, manifest.rules.spawnRadius ) ) selectedIDs.add( objectID );
	return ( manifest.objects || [] ).filter( object => selectedIDs.has( object.id ) );
}

export function selectLocalRegionEntryObjects( connector, manifest, startupObjects, camera ) {
	const visibleObjects = selectWorldObjectsForConnectorView( connector, manifest, camera, {
		nearbyDistance: 0,
		maxDistance: localRegionStartupDistanceMeters( connector ),
		maxPriority: 'background',
	} );
	const visibleVisualIDs = new Set( visibleObjects.filter( object => ! object.collisionPayload ).map( object => object.id ) );

	return startupObjects.filter( object => ! object.regionCell || object.collisionPayload || visibleVisualIDs.has( object.id ) );
}

export function selectLocalRegionStreamingObjects( connector, manifest, camera ) {
	const visibleObjects = selectWorldObjectsForConnectorView( connector, manifest, camera, {
		maxDistance: connector.maxViewDistanceMeters,
	} );
	return visibleObjects.filter( object => ! object.collisionPayload );
}
