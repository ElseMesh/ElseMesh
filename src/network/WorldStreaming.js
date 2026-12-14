import { Frustum, Matrix4, Sphere, Vector3 } from '../engine/index.js';
import { worldComponentDescriptor } from './WorldComponentRegistry.js';

const VIEW_RANK = Object.freeze( { 'portal-preview': 0, visible: 1, nearby: 2, background: 3 } );
export const MAX_ENTRY_STATIC_MODEL_COMPONENTS = 32;
const _frustum = new Frustum();
const _viewProjection = new Matrix4();
const _center = new Vector3();
const _sphere = new Sphere();

// Select object records whose authored bounds are in view, plus nearby objects that
// should be ready before the player turns toward them. Missing bounds retain legacy
// behavior unless the caller supplies an entry priority ceiling.
export function selectWorldObjectsForView( manifest, camera, { nearbyDistance = 24, maxDistance = 500, maxPriority = 'background' } = {} ) {
	if ( ! manifest || ! camera ) return [];
	camera.updateMatrixWorld( true );
	_viewProjection.multiplyMatrices( camera.projectionMatrix, camera.matrixWorldInverse );
	_frustum.setFromProjectionMatrix( _viewProjection, camera.coordinateSystem, camera.reversedDepth );
	const cameraPosition = camera.position;
	const priorities = new Map( manifest.assets.map( ( asset ) => [ asset.id, asset.priority ] ) );
	const maxRank = VIEW_RANK[ maxPriority ] ?? VIEW_RANK.background;
	const replacedPreviewIDs = new Set( ( manifest.objects || [] ).map( ( object ) => object.replacesObjectId ).filter( Boolean ) );
	const selected = [];
	for ( const object of manifest.objects || [] ) {
		const priority = object.priority || priorities.get( object.assetId ) || 'visible';
		// A portal-preview object with a higher-detail replacement is only a portal
		// placeholder. Without a replacement, it is the world's actual representation
		// (for example a compact cave mesh), so it must also load after crossing.
		if ( priority === 'portal-preview' && replacedPreviewIDs.has( object.id ) ) continue;
		if ( ( VIEW_RANK[ priority ] ?? VIEW_RANK.visible ) > maxRank ) continue;
		const bounds = object.streamingBounds;
		if ( ! bounds ) {
			selected.push( object );
			continue;
		}
		transformBoundsCenter( object, bounds.center, _center );
		const scale = object.scale || [ 1, 1, 1 ];
		_sphere.center.copy( _center );
		_sphere.radius = bounds.radius * Math.max( Math.abs( scale[ 0 ] ), Math.abs( scale[ 1 ] ), Math.abs( scale[ 2 ] ) );
		const distance = cameraPosition.distanceTo( _center );
		const objectMaxDistance = Number.isFinite( bounds.maxDistanceMeters ) ? Math.min( maxDistance, bounds.maxDistanceMeters ) : maxDistance;
		if ( distance > objectMaxDistance ) continue;
		if ( distance <= nearbyDistance || _frustum.intersectsSphere( _sphere ) ) selected.push( object );
	}
	return selected.sort( ( a, b ) => ( VIEW_RANK[ a.priority || priorities.get( a.assetId ) ] ?? 1 ) - ( VIEW_RANK[ b.priority || priorities.get( b.assetId ) ] ?? 1 ) );
}

// Component bounds are already world-space, unlike object-local bounds. Legacy
// unbounded components remain selected immediately unless entry priority is capped.
export function selectWorldComponentsForView( manifest, camera, { nearbyDistance = 24, maxDistance = 500, maxPriority = 'background' } = {} ) {
	if ( ! manifest || ! camera ) return [];
	camera.updateMatrixWorld( true );
	_viewProjection.multiplyMatrices( camera.projectionMatrix, camera.matrixWorldInverse );
	_frustum.setFromProjectionMatrix( _viewProjection, camera.coordinateSystem, camera.reversedDepth );
	const assets = new Map( ( manifest.assets || [] ).map( ( asset ) => [ asset.id, asset.priority ] ) );
	const maxRank = VIEW_RANK[ maxPriority ] ?? VIEW_RANK.background;
	const selected = [];
	for ( const component of manifest.components || [] ) {
		const priority = worldComponentPriority( component, assets );
		const rank = VIEW_RANK[ priority ] ?? VIEW_RANK.visible;
		if ( rank > maxRank ) continue;
		const bounds = component.streamingBounds;
		if ( ! bounds ) { selected.push( component ); continue; }
		_center.fromArray( bounds.center );
		_sphere.center.copy( _center );
		_sphere.radius = bounds.radius;
		const distance = camera.position.distanceTo( _center );
		const componentMaxDistance = Number.isFinite( bounds.maxDistanceMeters ) ? Math.min( maxDistance, bounds.maxDistanceMeters ) : maxDistance;
		if ( distance <= componentMaxDistance && ( distance <= nearbyDistance || _frustum.intersectsSphere( _sphere ) ) ) selected.push( component );
	}
	return selected.sort( ( a, b ) => ( VIEW_RANK[ worldComponentPriority( a, assets ) ] ?? 1 ) - ( VIEW_RANK[ worldComponentPriority( b, assets ) ] ?? 1 ) );
}

export function selectWorldObjectsForConnectorView( connector, manifest, camera, options ) {
	const selected = selectWorldObjectsForView( manifest, camera, options );
	return connector?.filterRegionCellContentForCamera?.( selected, camera ) ?? selected;
}

export function selectWorldComponentsForConnectorView( connector, manifest, camera, options ) {
	const selected = selectWorldComponentsForView( manifest, camera, options );
	return connector?.filterRegionCellContentForCamera?.( selected, camera ) ?? selected;
}

export function selectWorldEntryComponentsForConnectorView( connector, manifest, camera, { maxStaticModelComponents = MAX_ENTRY_STATIC_MODEL_COMPONENTS, ...viewOptions } = {} ) {
	if ( ! Number.isInteger( maxStaticModelComponents ) || maxStaticModelComponents < 0 ) return [];
	const selected = selectWorldComponentsForConnectorView( connector, manifest, camera, viewOptions );
	const staticComponents = selected.filter( component => component.type === 'elsemesh.static-model-instance-set/1' );
	if ( staticComponents.length <= maxStaticModelComponents ) return selected;
	const assets = new Map( ( manifest.assets || [] ).map( asset => [ asset.id, asset.priority ] ) );
	const unbounded = staticComponents.filter( component => ! component.streamingBounds );
	const bounded = staticComponents.filter( component => component.streamingBounds ).map( component => {
		const bounds = component.streamingBounds;
		const dx = bounds.center[ 0 ] - camera.position.x, dy = bounds.center[ 1 ] - camera.position.y, dz = bounds.center[ 2 ] - camera.position.z;
		const distance = Math.hypot( dx, dy, dz );
		const radius = bounds.radius;
		const screenBenefit = distance <= radius ? Infinity : radius * Math.abs( camera.projectionMatrix.elements[ 5 ] ) / Math.sqrt( distance * distance - radius * radius );
		return { component, rank: VIEW_RANK[ worldComponentPriority( component, assets ) ] ?? VIEW_RANK.visible, distance, screenBenefit };
	} );
	bounded.sort( ( a, b ) => a.rank - b.rank
		|| ( a.screenBenefit === b.screenBenefit ? 0 : a.screenBenefit > b.screenBenefit ? -1 : 1 )
		|| a.distance - b.distance || a.component.id.localeCompare( b.component.id ) );
	const selectedIDs = new Set( [ ...unbounded, ...bounded.slice( 0, Math.max( 0, maxStaticModelComponents - unbounded.length ) ).map( entry => entry.component ) ].map( component => component.id ) );
	return selected.filter( component => component.type !== 'elsemesh.static-model-instance-set/1' || selectedIDs.has( component.id ) );
}

// Let a player enter once the entry view has at least one coarse static model.
// The remaining visible models continue loading by view priority after entry;
// collision coverage and the full coarse-coverage gate remain separate.
export function hasWorldEntryCoarseCoverage( components, installedIDs, runtimes, minimumModels = 1 ) {
	if ( ! Array.isArray( components ) || ! ( installedIDs instanceof Set ) || ! ( runtimes instanceof Map ) || ! Number.isInteger( minimumModels ) || minimumModels < 1 ) return false;
	let done = 0, total = 0;
	for ( const component of components ) {
		const runtime = runtimes.get( component.id );
		if ( component.type === 'elsemesh.static-model-instance-set/1' ) {
			if ( ! installedIDs.has( component.id ) ) return false;
			const progress = runtime?.coarseViewProgress?.();
			if ( ! progress || ! Number.isInteger( progress.done ) || ! Number.isInteger( progress.total ) || progress.done < 0 || progress.total < progress.done || progress.done > progress.total ) return false;
			done += progress.done;
			total += progress.total;
			continue;
		}
		if ( ! installedIDs.has( component.id ) || runtime?.isCoarseReadyForView?.() === false ) return false;
	}
	return total === 0 || done >= Math.min( minimumModels, total );
}

function worldComponentPriority( component, assets ) {
	if ( component.priority ) return component.priority;
	for ( const reference of component.assets || [] ) {
		const priority = assets.get( reference.assetId );
		if ( priority ) return priority;
	}
	return component.assets?.length ? 'portal-preview' : 'visible';
}

export function isVegetationWorldComponent( component ) {
	return worldComponentDescriptor( component?.type )?.vegetation === true || component?.data?.contentRole === 'vegetation';
}

export function transformBoundsCenter( object, center, target ) {
	const p = object.transform.position, scale = object.scale || [ 1, 1, 1 ];
	let x = center[ 0 ] * scale[ 0 ], y = center[ 1 ] * scale[ 1 ], z = center[ 2 ] * scale[ 2 ];
	const rotation = object.transform.rotation;
	if ( rotation ) {
		const [ qx, qy, qz, qw ] = rotation;
		const ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = - qx * x - qy * y - qz * z;
		x = ix * qw + iw * - qx + iy * - qz - iz * - qy;
		y = iy * qw + iw * - qy + iz * - qx - ix * - qz;
		z = iz * qw + iw * - qz + ix * - qy - iy * - qx;
	} else {
		const yaw = object.transform.yaw || 0, cos = Math.cos( yaw ), sin = Math.sin( yaw );
		[ x, z ] = [ x * cos + z * sin, - x * sin + z * cos ];
	}
	return target.set( p[ 0 ] + x, p[ 1 ] + y, p[ 2 ] + z );
}
