// Build the static, GLB-backed portion of a verified world manifest as a replaceable scene root.
// Dynamic world systems (terrain simulation, water, wildlife, gameplay) are deliberately not
// inferred from a mesh export; they need explicit, versioned runtime components.

import { LODLoadQueue, WorldObjectLOD } from './WorldObjectLOD.js';
import { GPU } from '../engine/gpu/GPU.js';
import { Group } from '../engine/scene/Group.js';
import { Mesh } from '../engine/scene/Mesh.js';
import { BoxGeometry } from '../engine/geometry/PrimitiveGeometries.js';
import { BufferAttribute } from '../engine/geometry/BufferAttribute.js';
import { BufferGeometry } from '../engine/geometry/BufferGeometry.js';
import { parseGLB, decodeImage } from '../engine/loaders/GLTF.js';
import { canUploadBCTexture } from '../engine/loaders/KTX2.js';
import { Texture, generateMipmaps } from '../engine/webgpu.js';
import { Color } from '../engine/math/Color.js';
import { LinearSRGBColorSpace } from '../engine/constants.js';
import { standard } from '../materials/Materials.js';
import { compileWorldMaterialGraph } from '../materials/WorldMaterialGraphCompiler.js';
import { Vector3 } from '../engine/math/Vector3.js';
import { Matrix4 } from '../engine/math/Matrix4.js';
import { Quaternion } from '../engine/math/Quaternion.js';
import { UniformBlock } from '../engine/gpu/Uniforms.js';
import { Vector2 } from '../engine/math/Vector2.js';
import { lodFadeModule } from '../materials/LODFade.js';
import { worldMaterialRole } from './WorldMaterialProfileRegistry.js';
import { worldMaterialGraph } from './WorldMaterialGraph.js';
import { compileWorldMaterialProfile, hasWorldMaterialProfileCompiler } from '../materials/WorldMaterialProfileCompilerRegistry.js';
import { registeredWorldPackageMaterialAdapters } from './WorldPackageMaterialAdapterRegistry.js';
import { fetchGLBTextureLevel } from '../engine/loaders/GLBRange.js';
import { STREAMING_DETAIL_HEADROOM } from '../engine/render/InstanceDrawPlannerMath.js';
import { transformBoundsCenter } from './WorldStreaming.js';
import { isValidWorldCollisionCompound } from './WorldSource.js';

const COMPONENTS = Object.freeze( {
	POSITION: [ 'position', 3 ],
	NORMAL: [ 'normal', 3 ],
	TEXCOORD_0: [ 'uv', 2 ],
	COLOR_0: [ 'color', 3 ],
} );

const PORTAL_FRAME = Object.freeze( { width: 2.42, height: 4.9, bar: 0.18, depth: 0.28 } );
const PORTAL_FRAME_STYLES = Object.freeze( {
	timber: { color: 0x68452d, roughness: 0.88, metalness: 0 },
	stone: { color: 0x77766f, roughness: 0.96, metalness: 0 },
	metal: { color: 0x56636a, roughness: 0.42, metalness: 0.72 },
} );
const TEXTURE_LOD_RETRY_MS = 5000;

function reportDiagnosticPhase( callback, phase ) {
	if ( typeof callback !== 'function' ) return;
	try { callback( phase ); } catch { /* Diagnostics must not interrupt world loading. */ }
}

export function createWorldPackageRoot( connector, { materialContext = null, progressiveAssets = null } = {} ) {
	if ( ! connector?.manifest ) throw new Error( 'A world package root requires a verified world manifest' );
	const root = new Group();
	root.name = `world:${connector.worldId || connector.manifest.worldId || 'local'}`;
	root.userData.worldPackage = { parsed: new Map(), loadedObjects: new Set(), replacedByComponents: new Set(), lightNodes: new Set(), connector, materialContext, materialAdapterContexts: new Map(), textureAssets: new Map(), textureEntryByTexture: new Map(), progressiveAssets: new Map( progressiveAssets || [] ), progressiveTextureTargets: new Map(), progressiveTextureTargetsByAsset: new Map(), progressiveTextureJobs: new Map(), objectsByAsset: new Map(), progressiveController: new AbortController() };
	return root;

}

export async function loadWorldPackage( connector, { signal, assets: preloadedAssets, objectIDs, materialContext, progressiveAssets, onDiagnosticPhase = null } = {} ) {

	if ( ! connector.manifest ) throw new Error( 'Load and verify a world manifest first' );
	const assets = preloadedAssets || await connector.preload();
	const root = createWorldPackageRoot( connector, { materialContext, progressiveAssets } );
	try {
		await appendWorldPackageAssets( connector, root, assets, { signal, objectIDs, onDiagnosticPhase } );
		return root;
	} catch ( error ) {
		disposeWorldPackage( root );
		throw error;
	}

}

export async function appendWorldPackageAssets( connector, root, assets, { signal, objectIDs, progressiveAsset = null, onDiagnosticPhase = null } = {} ) {

	const state = root.userData.worldPackage || ( root.userData.worldPackage = { parsed: new Map(), loadedObjects: new Set(), textureAssets: new Map() } );
	state.textureAssets ||= new Map();
	state.textureEntryByTexture ||= new Map();
	state.lightNodes ||= new Set();
	state.progressiveAssets ||= new Map();
	state.progressiveTextureTargets ||= new Map();
	state.progressiveTextureTargetsByAsset ||= new Map();
	state.progressiveTextureJobs ||= new Map();
	state.objectsByAsset ||= new Map();
	state.progressiveController ||= new AbortController();
	reportDiagnosticPhase( onDiagnosticPhase, 'package-material-adapters' );
	await prepareWorldPackageMaterialAdapters( connector, root, signal, objectIDs, onDiagnosticPhase );
	reportDiagnosticPhase( onDiagnosticPhase, 'package-portal-frames' );
	if ( ! state.portalFramesBuilt ) {
		addPortalFrames( root, connector.manifest.portals || [] );
		state.portalFramesBuilt = true;
	}
	const objectRecords = connector.manifest.objects || [];
	const selectedObjects = objectIDs ? new Set( objectIDs ) : null;
	for ( const object of objectRecords ) {

		if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
		if ( state.loadedObjects.has( object.id ) ) continue;
		if ( selectedObjects && ! selectedObjects.has( object.id ) ) continue;
		if ( object.kind !== 'asset-instance' ) throw new Error( `Unsupported world object kind: ${object.kind}` );
		if ( object.assetId === null && object.collision?.enabled ) {
			const collider = new Group();
			collider.name = object.label || object.id;
			collider.userData.worldObjectId = object.id;
			const t = object.transform || {};
			collider.position.set( ...( t.position || [ 0, 0, 0 ] ) );
			if ( t.rotation ) collider.quaternion.set( ...t.rotation );
			else collider.rotation.y = t.yaw || 0;
			collider.scale.set( ...( object.scale || [ 1, 1, 1 ] ) );
			collider.visible = false;
			root.add( collider );
			state.loadedObjects.add( object.id );
			continue;
		}
		const bytes = assets.get( object.assetId );
		if ( ! bytes ) continue;
		if ( progressiveAsset ) setWorldPackageProgressiveAsset( root, object.assetId, progressiveAsset );
		let gltf = state.parsed.get( object.assetId );
		if ( ! gltf ) {
			reportDiagnosticPhase( onDiagnosticPhase, 'package-glb-parse' );
			const parsedGLB = parseGLB( bytes );
			reportDiagnosticPhase( onDiagnosticPhase, 'package-gltf-build' );
			gltf = await buildGLTF( parsedGLB, state, signal, object.assetId, null, {}, object.assetId, onDiagnosticPhase );
			state.parsed.set( object.assetId, gltf );
		}
		reportDiagnosticPhase( onDiagnosticPhase, 'package-gltf-clone' );
		const instance = cloneScene( gltf );
		prepareWorldPackageShadowFlags( instance );
		reportDiagnosticPhase( onDiagnosticPhase, 'package-instance-traverse' );
		instance.traverse( object => { if ( object.userData.elsemeshPunctualLight ) state.lightNodes.add( object ); } );
		instance.name = object.label || object.id;
		instance.userData.worldObjectId = object.id;
		instance.userData.worldAssetId = object.assetId;
		if ( state.replacedByComponents?.has( object.id ) ) instance.visible = false;
		const t = object.transform || {};
		instance.position.set( ...( t.position || [ 0, 0, 0 ] ) );
		if ( t.rotation ) instance.quaternion.set( ...t.rotation );
		else instance.rotation.y = t.yaw || 0;
		instance.scale.set( ...( object.scale || [ 1, 1, 1 ] ) );
		reportDiagnosticPhase( onDiagnosticPhase, 'package-instance-add' );
		root.add( instance );
		if ( object.lods?.length ) installObjectLOD( connector, root, instance, object );
		state.loadedObjects.add( object.id );
		indexPackageObjectByAsset( state, object );
	}
	return root;

}

// Decode one content-addressed GLB through the same cache and material adapter
// path used by ordinary world objects. Callers may clone its primitives, but
// this cached source remains owned by disposeWorldPackage().
export async function loadWorldPackageModelAsset( connector, root, assetId, { signal, parsedGLTF = null, bytes = null, terrainHeightModule = null, graphTextureOverrides = {}, cacheKey = assetId } = {} ) {
	const state = root?.userData?.worldPackage;
	if ( ! state || state.disposed ) throw new Error( 'Cannot load a model into a disposed world package' );
	const cached = state.parsed.get( cacheKey );
	if ( cached ) return cached;
	const modelBytes = parsedGLTF ? null : bytes || await connector.getAsset( assetId, { signal } );
	if ( signal?.aborted || state.disposed ) throw signal?.reason || new DOMException( 'World unloaded', 'AbortError' );
	const decoded = await buildGLTF( parsedGLTF || parseGLB( modelBytes ), state, signal, assetId, terrainHeightModule, graphTextureOverrides, cacheKey );
	if ( signal?.aborted || state.disposed ) {
		disposeWorldPackage( decoded );
		throw signal?.reason || new DOMException( 'World unloaded', 'AbortError' );
	}
	const raced = state.parsed.get( cacheKey );
	if ( raced ) {
		disposeWorldPackage( decoded );
		return raced;
	}
	state.parsed.set( cacheKey, decoded );
	return decoded;
}

export function releaseWorldPackageModelAsset( root, assetId, cacheKey = assetId ) {
	const state = root?.userData?.worldPackage;
	if ( ! state?.parsed?.has( cacheKey ) ) return false;
	disposeParsedWorldAsset( state, assetId, cacheKey, cacheKey === assetId );
	return true;
}

async function prepareWorldPackageMaterialAdapters( connector, root, signal, objectIDs, onDiagnosticPhase = null ) {
	const state = root.userData.worldPackage;
	if ( state.disposed ) return;
	const selected = objectIDs ? new Set( objectIDs ) : null;
	for ( const adapter of registeredWorldPackageMaterialAdapters() ) {
		if ( state.materialAdapterContexts?.has( adapter.componentType ) ) continue;
		const component = connector.manifest.components?.find( candidate => candidate.type === adapter.componentType );
		if ( ! component || selected && ! selected.has( component.objectId ) ) continue;
		reportDiagnosticPhase( onDiagnosticPhase, 'package-material-adapter-prepare' );
		const prepared = await adapter.prepare( { connector, root, signal, component } );
		if ( signal?.aborted || state.disposed ) {
			prepared?.dispose?.();
			throw signal?.reason || new DOMException( 'World unloaded', 'AbortError' );
		}
		if ( ! prepared?.context ) throw new Error( `World package material adapter ${adapter.componentType} did not provide a context` );
		state.materialAdapterContexts ||= new Map();
		state.materialAdapterContexts.set( adapter.componentType, { adapter, component, context: prepared.context, dispose: prepared.dispose || null } );
	}
}

export function updateWorldPackageLOD( root, camera, loadBias = 0, now = performance.now() ) {
	if ( root?.userData?.worldPackage?.coarseCoverageReady === false ) return;
	for ( const controller of root?.userData?.worldPackage?.lodControllers?.values() || [] ) controller.update( camera, now, loadBias );
	updateWorldPackageTextureLOD( root, camera, loadBias, now );
}

export function worldPackageMeshLODQueue( root ) {
	const state = root?.userData?.worldPackage;
	if ( ! state || state.disposed ) throw new Error( 'Static model refinement requires an active world package' );
	return state.meshLODQueue ||= new LODLoadQueue( 1, { deferStart: true } );
}

export function setWorldPackageProgressiveAsset( root, assetId, progressiveAsset ) {
	const state = root?.userData?.worldPackage;
	if ( ! state || state.disposed ) return;
	( state.progressiveAssets ||= new Map() ).set( assetId, progressiveAsset );
	invalidateTextureAssetFractions( state, [ assetId ] );
}

function updateWorldPackageTextureLOD( root, camera, loadBias = 0, now = performance.now() ) {
	const state = root?.userData?.worldPackage;
	if ( ! state || state.disposed || ! state.progressiveAssets?.size ) return;
	const bias = Number.isFinite( loadBias ) ? Math.max( 0, Math.min( 2, loadBias ) ) : 0;
	const viewHeight = GPU.canvas?.height || globalThis.innerHeight || 1;
	const textureProjectionRevision = textureCameraProjectionRevision( state, camera, bias, viewHeight );
	if ( state.textureLODScheduleDirty !== true && state.textureLODScheduleRevision === textureProjectionRevision && now < ( state.textureLODNextRetryAt ?? Infinity ) ) return;
	state.textureLODScheduleDirty = false;
	state.textureLODScheduleRevision = textureProjectionRevision;
	state.textureLODNextRetryAt = Infinity;
	const requests = [];
	for ( const [ targetID, target ] of state.progressiveTextureTargets ) {
		if ( state.progressiveTextureJobs.has( targetID ) ) continue;
		let screenFraction = 0, distanceMeters = Infinity, centerDistanceMeters = Infinity;
		for ( const assetId of target.sourceAssets.keys() ) {
			const view = textureAssetViewDemand( state, assetId, camera, textureProjectionRevision );
			screenFraction = Math.max( screenFraction, view.fraction );
			if ( view.distanceMeters < distanceMeters || view.distanceMeters === distanceMeters && view.centerDistanceMeters < centerDistanceMeters ) {
				distanceMeters = view.distanceMeters;
				centerDistanceMeters = view.centerDistanceMeters;
			}
		}
		if ( ! screenFraction ) continue;
		if ( now < ( target.retryAfter || 0 ) ) {
			state.textureLODNextRetryAt = Math.min( state.textureLODNextRetryAt, target.retryAfter );
			continue;
		}
		// Retain one finer mip than the screen-size target for near-first refinement;
		// sustained workload bias cancels this headroom before requesting more detail.
		const effectiveBias = bias - STREAMING_DETAIL_HEADROOM;
		const pixelDiameter = Math.max( 1, screenFraction * viewHeight * 2 / ( 2 ** effectiveBias ) );
		const textureDiameter = Math.max( target.baseWidth, target.baseHeight );
		const texelRatio = textureDiameter / pixelDiameter;
		let desiredLevel = Math.min( target.levelCount - 1, Math.max( 0, Math.floor( Math.log2( texelRatio ) ) ) );
		// Reuse model-LOD hysteresis thresholds so tiny camera changes do not thrash mip residency.
		if ( target.desiredLevel !== undefined ) {
			if ( desiredLevel > target.desiredLevel && texelRatio < 2 ** ( target.desiredLevel + 1 ) * 1.12 ) desiredLevel = target.desiredLevel;
			else if ( desiredLevel < target.desiredLevel && texelRatio > 2 ** target.desiredLevel * 0.88 ) desiredLevel = target.desiredLevel;
		}
		target.desiredLevel = desiredLevel;
		const finestResidentLevel = Math.min( ...target.levels.keys() );
		if ( desiredLevel > finestResidentLevel ) {
			for ( const levelIndex of target.levels.keys() ) if ( levelIndex < desiredLevel ) target.levels.delete( levelIndex );
			rebuildProgressiveTexture( target );
		}
		const nextLevelIndex = Math.min( ...target.levels.keys() ) - 1;
		if ( nextLevelIndex < 0 || nextLevelIndex < desiredLevel ) continue;
		const source = [ ...target.sourceAssets ].map( ( [ assetId, imageIndices ] ) => ( { assetId, progressive: state.progressiveAssets.get( assetId ), imageIndices } ) )
			.find( candidate => candidate.progressive?.textures?.some( image => image.levelCount > nextLevelIndex && image.imageIndices.some( index => candidate.imageIndices.includes( index ) ) ) );
		if ( ! source ) continue;
		const offset = 80 + nextLevelIndex * 24;
		const bytes = Number( new DataView( target.headerAndIndex.buffer, target.headerAndIndex.byteOffset, target.headerAndIndex.byteLength ).getBigUint64( offset + 8, true ) );
		requests.push( { targetID, target, ...source, levelIndex: nextLevelIndex, priority: { distanceMeters, centerDistanceMeters, screenBenefit: screenFraction * screenFraction / Math.max( 1, bytes ) } } );
	}
	requests.sort( ( a, b ) => a.priority.distanceMeters - b.priority.distanceMeters || a.priority.centerDistanceMeters - b.priority.centerDistanceMeters || b.priority.screenBenefit - a.priority.screenBenefit );
	if ( ! requests.length ) return;
	state.textureLODQueue ||= new LODLoadQueue( 1 );
	// Re-evaluate visibility and priority before admitting the next job. Enqueuing
	// every candidate into the FIFO would leave later visible surfaces behind a
	// stale backlog, and each finer mip would return to the end of that backlog.
	const available = Math.max( 0, state.textureLODQueue.limit - state.textureLODQueue.active - state.textureLODQueue.waiting.length );
	for ( const request of requests.slice( 0, available ) ) {
		state.progressiveTextureJobs.set( request.targetID, true );
		state.textureLODQueue.run( state.progressiveController.signal, async () => {
			const levels = await fetchGLBTextureLevel( state.connector, request.assetId, request.progressive, { imageIndices: request.imageIndices, levelIndex: request.levelIndex, signal: state.progressiveController.signal } );
			for ( const level of levels ) {
				if ( state.disposed || state.progressiveTextureTargets.get( request.targetID ) !== request.target ) throw new DOMException( 'World texture target unloaded', 'AbortError' );
				await installProgressiveTextureLevel( request.target, level );
			}
			request.target.retryAfter = 0;
		} ).catch( error => {
			if ( error?.name !== 'AbortError' && ! state.disposed && state.progressiveTextureTargets.get( request.targetID ) === request.target ) {
				request.target.retryAfter = performance.now() + TEXTURE_LOD_RETRY_MS;
				console.warn( 'World texture mip upgrade failed', request.assetId, error );
			}
		} ).finally( () => {
			state.progressiveTextureJobs.delete( request.targetID );
			state.textureLODScheduleDirty = true;
		} );
	}
}

// Reuse the runtime's selected groups: these already exclude duplicate cell
// placements and contain the active fallback LOD while a finer LOD loads.
export function registerStaticModelTextureDemand( root, runtime ) {
	const state = root.userData.worldPackage;
	const demands = state.staticModelTextureDemand ||= new Map();
	const registered = [];
	for ( let modelIndex = 0; modelIndex < runtime.document.models.length; modelIndex ++ ) {
		const model = runtime.document.models[ modelIndex ];
		for ( let lodIndex = 0; lodIndex < model.lods.length; lodIndex ++ ) {
			const assetId = model.lods[ lodIndex ].assetId;
			let entries = demands.get( assetId );
			if ( ! entries ) demands.set( assetId, entries = new Set() );
			const entry = { runtime, modelIndex, lodIndex };
			entries.add( entry );
			invalidateWorldPackageTextureProjection( root, [ assetId ] );
			registered.push( [ assetId, entry ] );
		}
	}
	const runtimeAssetIDs = [ ...new Set( registered.map( ( [ assetId ] ) => assetId ) ) ];
	const unsubscribePlannerRevision = runtime.addPlannerRevisionListener?.( () => invalidateWorldPackageTextureProjection( root, runtimeAssetIDs ) );
	return () => {
		unsubscribePlannerRevision?.();
		for ( const [ assetId, entry ] of registered ) {
			const entries = demands.get( assetId );
			entries?.delete( entry );
			if ( entries?.size === 0 ) demands.delete( assetId );
			invalidateWorldPackageTextureProjection( root, [ assetId ] );
		}
	};
}

const _staticTextureObject = { transform: { position: null, rotation: null }, scale: null, streamingBounds: null };

function textureCameraProjectionRevision( state, camera, loadBias, viewHeight ) {
	const view = state.textureCameraProjection || ( state.textureCameraProjection = new Float64Array( 32 ) );
	const viewMatrix = camera.matrixWorldInverse.elements;
	const projection = camera.projectionMatrix.elements;
	const effectiveFov = camera.getEffectiveFOV?.() ?? null;
	const coordinateSystem = camera.coordinateSystem ?? null;
	const reversedDepth = Boolean( camera.reversedDepth );
	let changed = state.textureCameraProjectionValid !== true || state.textureCameraLoadBias !== loadBias || state.textureCameraViewHeight !== viewHeight
		|| state.textureCameraEffectiveFov !== effectiveFov || state.textureCameraCoordinateSystem !== coordinateSystem || state.textureCameraReversedDepth !== reversedDepth;
	state.textureCameraLoadBias = loadBias;
	state.textureCameraViewHeight = viewHeight;
	state.textureCameraEffectiveFov = effectiveFov;
	state.textureCameraCoordinateSystem = coordinateSystem;
	state.textureCameraReversedDepth = reversedDepth;
	for ( let index = 0; index < 16; index ++ ) {
		if ( view[ index ] !== viewMatrix[ index ] || view[ index + 16 ] !== projection[ index ] ) changed = true;
		view[ index ] = viewMatrix[ index ];
		view[ index + 16 ] = projection[ index ];
	}
	if ( changed ) {
		state.textureCameraProjectionValid = true;
		state.textureProjectionRevision = ( state.textureProjectionRevision || 0 ) + 1;
	}
	return state.textureProjectionRevision;
}

function textureAssetViewDemand( state, assetId, camera, viewRevision ) {
	const cache = state.textureAssetScreenFractions || ( state.textureAssetScreenFractions = new Map() );
	const cached = cache.get( assetId );
	const demands = state.staticModelTextureDemand?.get( assetId ) || [];
	const cachedDemands = cached?.demandViews;
	let demandsMatch = cachedDemands?.length === demands.size;
	let demandIndex = 0;
	for ( const demand of demands ) {
		const cachedDemand = cachedDemands?.[ demandIndex ++ ];
		if ( cachedDemand?.runtime !== demand.runtime || cachedDemand.viewRevision !== ( demand.runtime.viewRevision ?? 0 ) ) demandsMatch = false;
	}
	if ( cached?.viewRevision === viewRevision && demandsMatch ) return cached;
	let fraction = 0, distanceMeters = Infinity, centerDistanceMeters = Infinity;
	for ( const object of state.objectsByAsset.get( assetId ) || [] ) {
		const projected = cachedProjectedBoundsScreenFraction( state, object, camera, viewRevision );
		if ( projected !== null ) {
			fraction = Math.max( fraction, projected );
			const distance = textureBoundsViewDistance( object, camera );
			if ( distance.distanceMeters < distanceMeters || distance.distanceMeters === distanceMeters && distance.centerDistanceMeters < centerDistanceMeters ) {
				distanceMeters = distance.distanceMeters;
				centerDistanceMeters = distance.centerDistanceMeters;
			}
		}
	}
	const demandViews = [];
	for ( const demand of demands ) {
		const projected = staticModelTextureViewDemand( demand, camera );
		if ( projected.fraction !== null ) {
			fraction = Math.max( fraction, projected.fraction );
			if ( projected.distanceMeters < distanceMeters || projected.distanceMeters === distanceMeters && projected.centerDistanceMeters < centerDistanceMeters ) {
				distanceMeters = projected.distanceMeters;
				centerDistanceMeters = projected.centerDistanceMeters;
			}
		}
		demandViews.push( { runtime: demand.runtime, viewRevision: demand.runtime.viewRevision ?? 0 } );
	}
	const result = { viewRevision, fraction, distanceMeters, centerDistanceMeters, demandViews };
	cache.set( assetId, result );
	return result;
}

export function invalidateWorldPackageTextureProjection( root, assetIDs = null ) {
	invalidateTextureAssetFractions( root?.userData?.worldPackage, assetIDs );
}

function invalidateTextureAssetFractions( state, assetIDs = null ) {
	if ( ! state ) return;
	state.textureLODScheduleDirty = true;
	const cache = state?.textureAssetScreenFractions;
	if ( ! cache ) return;
	if ( assetIDs === null ) cache.clear();
	else for ( const assetID of assetIDs ) cache.delete( assetID );
}

function cachedProjectedBoundsScreenFraction( state, object, camera, viewRevision ) {
	if ( ! object.transform?.position ) return null;
	const cache = state.textureObjectProjectionCache || ( state.textureObjectProjectionCache = new WeakMap() );
	const cached = cache.get( object );
	const position = object.transform.position;
	const rotation = object.transform.rotation;
	const scale = object.scale || [ 1, 1, 1 ];
	const center = object.streamingBounds.center;
	const radius = object.streamingBounds.radius;
	const values = cached?.values;
	if ( cached?.viewRevision === viewRevision && values
		&& values[ 0 ] === position[ 0 ] && values[ 1 ] === position[ 1 ] && values[ 2 ] === position[ 2 ]
		&& values[ 3 ] === ( rotation ? 1 : 0 )
		&& values[ 4 ] === ( rotation ? rotation[ 0 ] : object.transform.yaw || 0 )
		&& values[ 5 ] === ( rotation ? rotation[ 1 ] : 0 )
		&& values[ 6 ] === ( rotation ? rotation[ 2 ] : 0 )
		&& values[ 7 ] === ( rotation ? rotation[ 3 ] : 0 )
		&& values[ 8 ] === scale[ 0 ] && values[ 9 ] === scale[ 1 ] && values[ 10 ] === scale[ 2 ]
		&& values[ 11 ] === center[ 0 ] && values[ 12 ] === center[ 1 ] && values[ 13 ] === center[ 2 ]
		&& values[ 14 ] === radius ) return cached.fraction;

	const fraction = projectedBoundsScreenFraction( object, camera );
	const nextValues = new Float64Array( 15 );
	nextValues[ 0 ] = position[ 0 ]; nextValues[ 1 ] = position[ 1 ]; nextValues[ 2 ] = position[ 2 ];
	nextValues[ 3 ] = rotation ? 1 : 0;
	nextValues[ 4 ] = rotation ? rotation[ 0 ] : object.transform.yaw || 0;
	nextValues[ 5 ] = rotation?.[ 1 ] || 0; nextValues[ 6 ] = rotation?.[ 2 ] || 0; nextValues[ 7 ] = rotation?.[ 3 ] || 0;
	nextValues[ 8 ] = scale[ 0 ]; nextValues[ 9 ] = scale[ 1 ]; nextValues[ 10 ] = scale[ 2 ];
	nextValues[ 11 ] = center[ 0 ]; nextValues[ 12 ] = center[ 1 ]; nextValues[ 13 ] = center[ 2 ]; nextValues[ 14 ] = radius;
	cache.set( object, { viewRevision, values: nextValues, fraction } );
	return fraction;
}

export function staticModelTextureViewDemand( { runtime, modelIndex, lodIndex }, camera ) {
	if ( runtime.disposed ) return { fraction: null, distanceMeters: Infinity, centerDistanceMeters: Infinity };
	const viewRevision = runtime.viewRevision ?? 0;
	const key = `${ modelIndex }:${ lodIndex }`;
	const cached = runtime.textureScreenFractionCache?.get( key );
	if ( cached?.viewRevision === viewRevision ) return cached;
	const model = runtime.document.models[ modelIndex ];
	const group = runtime.planner._groupsByModel[ modelIndex ][ lodIndex ];
	let maximum = null, distanceMeters = Infinity, centerDistanceMeters = Infinity;
	_staticTextureObject.streamingBounds = model.bounds;
	for ( let i = 0; i < group.count; i ++ ) {
		const instance = runtime.document.instances[ group.indices[ i ] ];
		_staticTextureObject.transform.position = instance.position;
		_staticTextureObject.transform.rotation = instance.rotation;
		_staticTextureObject.scale = instance.scale;
		const fraction = projectedBoundsScreenFraction( _staticTextureObject, camera );
		if ( fraction !== null ) {
			maximum = Math.max( maximum ?? 0, fraction );
			const instanceIndex = group.indices[ i ];
			const plannedDistance = runtime.planner._viewDistanceByInstance?.[ instanceIndex ];
			const plannedCenterDistance = runtime.planner._viewCenterDistanceByInstance?.[ instanceIndex ];
			const boundsDistance = textureBoundsViewDistance( _staticTextureObject, camera );
			const surfaceDistance = Number.isFinite( plannedDistance ) ? plannedDistance : boundsDistance.distanceMeters;
			const centerDistance = Number.isFinite( plannedCenterDistance ) ? plannedCenterDistance : boundsDistance.centerDistanceMeters;
			if ( surfaceDistance < distanceMeters || surfaceDistance === distanceMeters && centerDistance < centerDistanceMeters ) {
				distanceMeters = surfaceDistance;
				centerDistanceMeters = centerDistance;
			}
		}
	}
	const result = { viewRevision, fraction: maximum, distanceMeters, centerDistanceMeters };
	( runtime.textureScreenFractionCache ||= new Map() ).set( key, result );
	return result;
}

function textureBoundsViewDistance( object, camera ) {
	transformBoundsCenter( object, object.streamingBounds.center, _textureBoundsCenter );
	const radius = object.streamingBounds.radius * Math.max( ...( object.scale || [ 1, 1, 1 ] ).map( Math.abs ) );
	const centerDistanceMeters = camera.position.distanceTo( _textureBoundsCenter );
	return { distanceMeters: Math.max( 0, centerDistanceMeters - radius ), centerDistanceMeters };
}

function indexPackageObjectByAsset( state, object ) {
	if ( ! object.streamingBounds?.center ) return;
	for ( const assetID of worldObjectAssetIDs( object ) ) {
		let byAsset = state.objectsByAsset.get( assetID );
		if ( ! byAsset ) state.objectsByAsset.set( assetID, byAsset = new Set() );
		byAsset.add( object );
		invalidateTextureAssetFractions( state, [ assetID ] );
	}
}

const _textureBoundsCenter = new Vector3();
const _textureViewCenter = new Vector3();

export function projectedBoundsScreenFraction( object, camera ) {
	if ( ! object.transform?.position ) return null;
	transformBoundsCenter( object, object.streamingBounds.center, _textureBoundsCenter );
	const radius = object.streamingBounds.radius * Math.max( ...( object.scale || [ 1, 1, 1 ] ).map( Math.abs ) );
	_textureViewCenter.copy( _textureBoundsCenter ).applyMatrix4( camera.matrixWorldInverse );
	const depth = - _textureViewCenter.z;
	if ( depth + radius <= 0 ) return null;
	const projection = camera.projectionMatrix.elements;
	const denominator = Math.sqrt( Math.max( 1e-6, depth * depth - radius * radius ) );
	const fraction = radius * Math.abs( projection[ 5 ] ) / denominator;
	const ndcX = _textureViewCenter.x * projection[ 0 ] / Math.max( depth, 1e-6 );
	const ndcY = _textureViewCenter.y * projection[ 5 ] / Math.max( depth, 1e-6 );
	const radiusX = fraction * Math.abs( projection[ 0 ] / projection[ 5 ] );
	if ( Math.abs( ndcX ) > 1 + radiusX || Math.abs( ndcY ) > 1 + fraction ) return null;
	return depth <= radius ? Infinity : fraction;
}

async function installProgressiveTextureLevel( target, level ) {
	const pixels = await decodeImage( level.bytes, 'image/ktx2', { forceRGBA: target.forceRGBA } );
	const mip = pixels.mipmaps?.[ 0 ];
	const data = mip?.data || pixels.data;
	const width = mip?.width || pixels.width, height = mip?.height || pixels.height;
	if ( ! data || width !== level.width || height !== level.height || ( pixels.format || target.texture.format ) !== target.texture.format ) throw new Error( 'Decoded KTX2 mip is incompatible with its resident texture' );
	target.levels.set( level.levelIndex, { data, width, height } );
	rebuildProgressiveTexture( target );
}

function rebuildProgressiveTexture( target ) {
	const residentIndices = [ ...target.levels.keys() ];
	const firstLevel = Math.min( ...residentIndices ), lastLevel = Math.max( ...residentIndices );
	const texture = target.texture;
	texture.mipsOption = lastLevel - firstLevel + 1;
	texture.resize( Math.max( 1, target.baseWidth >> firstLevel ), Math.max( 1, target.baseHeight >> firstLevel ) );
	for ( const [ levelIndex, resident ] of target.levels ) texture.upload( resident.data, {
		mip: levelIndex - firstLevel, width: resident.width, height: resident.height,
	} );
}

function installObjectLOD( connector, root, instance, object ) {
	const state = root.userData.worldPackage;
	const levels = new Map();
	const base = new Group();
	for ( const child of [ ...instance.children ] ) base.add( child );
	prepareObjectLODVisual( base );
	instance.add( base ); levels.set( 0, base );
	instance.userData.collisionRoot = base;
	state.lodControllers ||= new Map();
	state.lodQueue ||= new LODLoadQueue( 2, { deferStart: true } );
	state.lodControllers.set( object.id, new WorldObjectLOD( {
		object,
		loadLevel: ( level, signal, priority ) => state.lodQueue.run( signal, async () => {
			const assetId = object.lods[ level - 1 ].assetId;
			const bytes = await connector.getAsset( assetId, { signal } );
			if ( signal.aborted || state.disposed ) throw signal.reason || new DOMException( 'World unloaded', 'AbortError' );
			let source = state.parsed.get( assetId );
			if ( ! source ) {
				source = await buildGLTF( parseGLB( bytes ), state, signal );
				if ( signal.aborted || state.disposed ) { disposeWorldPackage( source ); throw signal.reason || new DOMException( 'World unloaded', 'AbortError' ); }
				const shared = state.parsed.get( assetId );
				if ( shared ) { disposeWorldPackage( source ); source = shared; }
				else state.parsed.set( assetId, source );
			}
			const visual = cloneScene( source ); prepareWorldPackageShadowFlags( visual ); prepareObjectLODVisual( visual ); visual.visible = false;
			instance.add( visual ); levels.set( level, visual );
		}, priority ),
		showLevel: level => {
			for ( const [ index, visual ] of levels ) {
				visual.visible = index === level;
				setObjectLODFade( visual, 1, false );
			}
		},
		showTransition: ( from, to, fade ) => {
			for ( const [ index, visual ] of levels ) {
				visual.visible = index === from || index === to;
				if ( index === from ) setObjectLODFade( visual, fade, true );
				else if ( index === to ) setObjectLODFade( visual, fade, false );
			}
		},
	} ) );
}

function prepareWorldPackageShadowFlags( root ) {
	root.traverse( object => {
		if ( ! object.isMesh ) return;
		object.castShadow = true;
		object.receiveShadow = true;
	} );
}

function prepareObjectLODVisual( root ) {
	const materials = new Map();
	root.traverse( object => {
		if ( ! object.material ) return;
		const prepare = source => {
			let material = materials.get( source );
			if ( material ) return material;
			material = source.clone();
			const fields = Object.fromEntries( material.uniformBlock.order.map( name => {
				const value = material.uniforms[ name ].value;
				return [ name, [ material.uniformBlock.layout[ name ].typeStr, value?.clone ? value.clone() : value ] ];
			} ) );
			fields.lodFade = [ 'vec2f', new Vector2( 1, 0 ) ];
			material.uniformBlock = new UniformBlock( `MaterialParams${ material.id }`, fields, { label: material.name } );
			material.uniforms = material.uniformBlock.fields;
			material.modules = [ ...material.modules, lodFadeModule ];
			material.surface = `if ( ! lodFadeVisible( in.pixel, mat.lodFade.x, mat.lodFade.y > 0.5 ) ) { discard; }\n${ material.surface }`;
			const fadeGuard = 'if ( ! lodFadeVisible( in.pixel, mat.lodFade.x, mat.lodFade.y > 0.5 ) ) { return false; }';
			material.shadow = material.shadow
				? `${ fadeGuard }\n${ material.shadow }`
				: `${ fadeGuard }\nif ( mat.alphaTest > 0.0 ) { let s = surfaceOf( in ); if ( s.alpha < mat.alphaTest ) { return false; } }\nreturn true;`;
			materials.set( source, material );
			return material;
		};
		object.material = Array.isArray( object.material ) ? object.material.map( prepare ) : prepare( object.material );
	} );
}

function setObjectLODFade( root, fade, outgoing ) {
	root.traverse( object => {
		for ( const material of Array.isArray( object.material ) ? object.material : [ object.material ] ) {
			const uniform = material?.uniforms?.lodFade?.value;
			if ( uniform ) uniform.set( fade, outgoing ? 1 : 0 );
		}
	} );
}

function addPortalFrames( root, portals ) {
	for ( const portal of portals ) {
		const style = PORTAL_FRAME_STYLES[ portal.visual ];
		if ( ( ! portal.enabled && ! portal.back?.enabled ) || ! style ) continue;
		const frame = new Group();
		frame.name = `portal frame:${portal.id}`;
		frame.userData.worldPortalFrame = portal.id;
		frame.position.fromArray( portal.entry.position );
		frame.rotation.y = portal.entry.yaw;
		const material = standard( { name: `portal frame ${portal.visual}`, ...style } );
		const { width, height, bar, depth } = PORTAL_FRAME;
		const outerWidth = width + bar * 2;
		const outerHeight = height + bar;
		const postGeometry = new BoxGeometry( bar, outerHeight, depth );
		const lintelGeometry = new BoxGeometry( outerWidth, bar, depth );
		for ( const x of [ - ( width + bar ) / 2, ( width + bar ) / 2 ] ) {
			const post = new Mesh( postGeometry, material );
			post.name = 'portal frame post';
			post.position.set( x, 0, 0 );
			post.castShadow = true;
			frame.add( post );
		}
		const lintel = new Mesh( lintelGeometry, material );
		lintel.name = 'portal frame lintel';
		lintel.position.y = ( height + bar ) / 2;
		lintel.castShadow = true;
		frame.add( lintel );
		root.add( frame );
	}
}

export function cloneWorldPackageAssets( root, connector, assetIDs ) {
	const viewRoot = new Group();
	viewRoot.name = `${root.name}:portal-view-assets`;
	if ( ! assetIDs?.size ) return viewRoot;
	const objectAssets = new Map( connector.manifest.objects.map( ( object ) => [ object.id, object.assetId ] ) );
	for ( const child of root.children ) {
		const objectId = child.userData.worldObjectId;
		if ( assetIDs.has( objectAssets.get( objectId ) ) ) viewRoot.add( child.clone( true ) );
	}
	return viewRoot;
}

function addWorldObjectCompoundCollision( object, colliders ) {
	const collision = object.collision, scale = object.scale || [ 1, 1, 1 ], yaw = object.transform?.yaw || 0;
	if ( ! isValidWorldCollisionCompound( collision, scale ) ) throw new Error( `World object ${object.id} has invalid compound collision data` );
	const cos = Math.cos( yaw ), sin = Math.sin( yaw ), boxes = [], cylinders = [];
	const position = object.transform?.position;
	if ( ! Array.isArray( position ) || position.length !== 3 || ! position.every( Number.isFinite ) ) throw new Error( `World object ${object.id} has invalid collision transform` );
	const transformCenter = ( center ) => {
		const x = center[ 0 ] * scale[ 0 ], y = center[ 1 ] * scale[ 1 ], z = center[ 2 ] * scale[ 2 ];
		return new Vector3( position[ 0 ] + x * cos + z * sin, position[ 1 ] + y, position[ 2 ] - x * sin + z * cos );
	};
	for ( const item of collision.boxes || [] ) {
		const center = transformCenter( item.center );
		const half = new Vector3( item.halfExtents[ 0 ] * scale[ 0 ], item.halfExtents[ 1 ] * scale[ 1 ], item.halfExtents[ 2 ] * scale[ 2 ] );
		boxes.push( colliders.addBox( center, half, yaw + item.yaw, { walkable: item.walkable, solid: item.solid, tag: item.tag || `world:${object.id}` } ) );
	}
	for ( const item of collision.cylinders || [] ) {
		const center = transformCenter( item.center );
		const halfHeight = item.halfHeight * scale[ 1 ];
		cylinders.push( colliders.addCylinder( center.x, center.z, item.radius * scale[ 0 ], center.y - halfHeight, center.y + halfHeight, { tag: item.tag || `world:${object.id}` } ) );
	}
	return { boxes, cylinders };
}

function addWorldObjectBoxCollision( object, colliders ) {
	const collision = object.collision, scale = object.scale || [ 1, 1, 1 ], yaw = object.transform?.yaw || 0;
	if ( ! collision || ! Array.isArray( collision.center ) || collision.center.length !== 3 || ! collision.center.every( Number.isFinite ) || ! Array.isArray( collision.halfExtents ) || collision.halfExtents.length !== 3 || ! collision.halfExtents.every( value => Number.isFinite( value ) && value > 0 && value <= 1000 ) ) throw new Error( `World object ${object.id} has invalid collision bounds` );
	const [ x, y, z ] = collision.center.map( ( value, axis ) => value * scale[ axis ] ), cos = Math.cos( yaw ), sin = Math.sin( yaw );
	const center = new Vector3( object.transform.position[ 0 ] + x * cos + z * sin, object.transform.position[ 1 ] + y, object.transform.position[ 2 ] - x * sin + z * cos );
	const half = new Vector3( collision.halfExtents[ 0 ] * scale[ 0 ], collision.halfExtents[ 1 ] * scale[ 1 ], collision.halfExtents[ 2 ] * scale[ 2 ] );
	return colliders.addBox( center, half, yaw, { walkable: collision.walkable, solid: collision.solid, tag: `world:${object.id}` } );
}

function validateWorldSourceCollisionData( source ) {
	if ( ! Array.isArray( source?.objects ) ) throw new Error( 'World source collision installation requires source objects' );
	for ( const object of source.objects ) {
		const collision = object.collision;
		if ( collision?.enabled !== true || collision.shape === 'heightfield' ) continue;
		const position = object.transform?.position, scale = object.scale || [ 1, 1, 1 ];
		if ( ! Array.isArray( position ) || position.length !== 3 || ! position.every( Number.isFinite ) || ! Array.isArray( scale ) || scale.length !== 3 || ! scale.every( value => Number.isFinite( value ) && value > 0 && value <= 1000 ) ) throw new Error( `World object ${object.id} has an invalid collision transform` );
		if ( collision.shape === 'compound' ) {
			if ( ! isValidWorldCollisionCompound( collision, scale ) ) throw new Error( `World object ${object.id} has invalid compound collision data` );
		} else if ( collision.shape === 'box' ) {
			if ( ! Array.isArray( collision.center ) || collision.center.length !== 3 || ! collision.center.every( Number.isFinite ) || ! Array.isArray( collision.halfExtents ) || collision.halfExtents.length !== 3 || ! collision.halfExtents.every( value => Number.isFinite( value ) && value > 0 && value <= 1000 ) || typeof collision.walkable !== 'boolean' || typeof collision.solid !== 'boolean' ) throw new Error( `World object ${object.id} has invalid box collision data` );
		} else throw new Error( `World object ${object.id} has unsupported collision shape ${collision.shape}` );
	}
}

export function installWorldSourceCollisions( source, colliders ) {
	if ( ! colliders?.addBox || ! colliders?.addCylinder ) throw new Error( 'World source collision installation requires a collision world' );
	validateWorldSourceCollisionData( source );
	const installed = { boxes: [], cylinders: [] };
	for ( const object of source.objects ) {
		const collision = object.collision;
		if ( collision?.enabled !== true || collision.shape === 'heightfield' ) continue;
		if ( collision.shape === 'compound' ) {
			const result = addWorldObjectCompoundCollision( object, colliders );
			installed.boxes.push( ...result.boxes );
			installed.cylinders.push( ...result.cylinders );
		} else if ( collision.shape === 'box' ) installed.boxes.push( addWorldObjectBoxCollision( object, colliders ) );
		else throw new Error( `World object ${object.id} has unsupported collision shape ${collision.shape}` );
	}
	return installed;
}

export function replaceWorldSourceCollisions( source, colliders ) {
	if ( ! colliders?.boxes || ! colliders?.cylinders || ! colliders?.convexes || ! colliders?.heightfields ) throw new Error( 'World source collision replacement requires a complete collision world' );
	validateWorldSourceCollisionData( source );
	colliders.boxes.length = 0;
	colliders.cylinders.length = 0;
	colliders.convexes.length = 0;
	colliders.heightfields.length = 0;
	return installWorldSourceCollisions( source, colliders );
}

export function registerWorldPackageCollisions( root, colliders, objectIDs = null ) {
	if ( ! colliders ) return;
	const state = root.userData.worldPackage;
	if ( ! state ) return;
	state.activeColliders ||= new Map();
	state.embeddedColliders ||= new Map();
	for ( const object of state.connector?.manifest?.objects || [] ) {
		if ( objectIDs && ! objectIDs.has( object.id ) ) continue;
		if ( ! state.loadedObjects.has( object.id ) ) continue;
		const instance = root.children.find( ( child ) => child.userData.worldObjectId === object.id );
		if ( ! instance ) continue;
		const collision = object.collision;
		if ( ! collision?.enabled && ! state.embeddedColliders.has( object.id ) && instance.traverse ) {
			const shapes = registerEmbeddedBodySetup( root, instance, object.id, colliders );
			if ( shapes.length ) state.embeddedColliders.set( object.id, shapes );
		}
		if ( ! collision?.enabled || state.activeColliders.has( object.id ) ) continue;
		if ( collision.shape === 'heightfield' ) {
			const meshes = [];
			( instance.userData.collisionRoot || instance ).traverse( ( child ) => { if ( child.isMesh ) meshes.push( child ); } );
			if ( meshes.length !== 1 ) throw new Error( `World object ${object.id} heightfield must have exactly one mesh` );
			const attribute = meshes[ 0 ].geometry.getAttribute( 'position' );
			if ( ! attribute || attribute.count !== collision.columns * collision.rows ) throw new Error( `World object ${object.id} heightfield vertex count does not match its dimensions` );
			root.updateMatrixWorld( true );
			const relative = new Matrix4().copy( instance.matrixWorld ).invert().multiply( meshes[ 0 ].matrixWorld );
			const positions = new Float32Array( attribute.count * 3 );
			const point = new Vector3();
			for ( let index = 0; index < attribute.count; index ++ ) {
				point.fromBufferAttribute( attribute, index ).applyMatrix4( relative );
				positions[ index * 3 ] = point.x;
				positions[ index * 3 + 1 ] = point.y;
				positions[ index * 3 + 2 ] = point.z;
			}
			const field = colliders.addHeightfield( positions, collision.columns, collision.rows, {
				position: new Vector3( ...object.transform.position ), scale: new Vector3( ...( object.scale || [ 1, 1, 1 ] ) ),
				yaw: object.transform.yaw || 0, tag: `world:${object.id}`,
			} );
			state.activeColliders.set( object.id, { shape: 'heightfield', collider: field } );
			continue;
		}
		if ( collision.shape === 'compound' ) {
			state.activeColliders.set( object.id, { shape: 'compound', collider: addWorldObjectCompoundCollision( object, colliders ) } );
			continue;
		}
		if ( collision.shape !== 'box' ) throw new Error( `World object ${object.id} has unsupported collision shape ${collision.shape}` );
		const box = addWorldObjectBoxCollision( object, colliders );
		state.activeColliders.set( object.id, { shape: 'box', collider: box } );
	}
}

export function unregisterWorldPackageCollisions( root, colliders ) {
	const active = root?.userData?.worldPackage?.activeColliders;
	const embedded = root?.userData?.worldPackage?.embeddedColliders;
	if ( ! colliders ) return;
	for ( const { shape, collider } of active?.values() || [] ) {
		if ( shape === 'heightfield' ) colliders.removeHeightfield( collider );
		else if ( shape === 'compound' ) {
			for ( const box of collider?.boxes || [] ) colliders.removeBox( box );
			for ( const cylinder of collider?.cylinders || [] ) colliders.removeCylinder( cylinder );
		}
		else colliders.removeBox( collider );
	}
	active?.clear();
	for ( const shapes of embedded?.values() || [] ) for ( const { kind, collider } of shapes ) {
		if ( kind === 'box' ) colliders.removeBox( collider );
		else if ( kind === 'cylinder' ) colliders.removeCylinder( collider );
		else if ( kind === 'convex' ) colliders.removeConvex( collider );
	}
	embedded?.clear();
}

export function unloadWorldPackageObjects( root, connector, colliders, objectIDs ) {
	const state = root?.userData?.worldPackage;
	if ( ! state || ! objectIDs?.size ) return;
	const objectsByID = new Map( connector.manifest.objects.map( object => [ object.id, object ] ) );
	const releaseAssetIDs = new Set();
	for ( const objectID of objectIDs ) {
		const object = objectsByID.get( objectID );
		for ( const assetID of worldObjectAssetIDs( object ) ) releaseAssetIDs.add( assetID );
		const active = state.activeColliders?.get( objectID );
		if ( active && colliders ) {
			if ( active.shape === 'heightfield' ) colliders.removeHeightfield( active.collider );
			else if ( active.shape === 'compound' ) for ( const box of active.collider || [] ) colliders.removeBox( box );
			else colliders.removeBox( active.collider );
			state.activeColliders.delete( objectID );
		}
		for ( const { kind, collider } of state.embeddedColliders?.get( objectID ) || [] ) {
			if ( ! colliders ) continue;
			if ( kind === 'box' ) colliders.removeBox( collider );
			else if ( kind === 'cylinder' ) colliders.removeCylinder( collider );
			else if ( kind === 'convex' ) colliders.removeConvex( collider );
		}
		state.embeddedColliders?.delete( objectID );
		const instance = root.children.find( child => child.userData.worldObjectId === objectID );
		if ( instance ) { unregisterPackageLightNodes( state, instance ); root.remove( instance ); }
		state.loadedObjects.delete( objectID );
		for ( const assetID of worldObjectAssetIDs( object ) ) {
			const byAsset = state.objectsByAsset?.get( assetID );
			byAsset?.delete( object );
			if ( byAsset?.size === 0 ) state.objectsByAsset.delete( assetID );
			invalidateTextureAssetFractions( state, [ assetID ] );
		}
		state.lodControllers?.get( objectID )?.dispose();
		state.lodControllers?.delete( objectID );
	}
	const retainedAssetIDs = new Set();
	for ( const object of connector.manifest.objects ) {
		if ( state.loadedObjects.has( object.id ) ) for ( const assetID of worldObjectAssetIDs( object ) ) retainedAssetIDs.add( assetID );
	}
	for ( const component of connector.manifest.components || [] ) {
		if ( root.userData.installedWorldComponentIDs?.has( component.id ) ) for ( const reference of component.assets || [] ) if ( reference.assetId ) retainedAssetIDs.add( reference.assetId );
	}
	for ( const assetID of releaseAssetIDs ) {
		if ( retainedAssetIDs.has( assetID ) ) continue;
		disposeParsedWorldAsset( state, assetID );
		connector.releaseAsset?.( assetID );
	}
}

export function unloadWorldPackageComponents( root, connector, componentIDs ) {
	const installedIDs = root?.userData?.installedWorldComponentIDs;
	const runtimes = root?.userData?.worldComponentRuntimes;
	const components = new Map( ( connector.manifest.components || [] ).map( component => [ component.id, component ] ) );
	const releaseAssetIDs = new Set();
	for ( const componentID of componentIDs || [] ) {
		const component = components.get( componentID );
		if ( ! component || ! installedIDs?.has( componentID ) ) continue;
		for ( const reference of component.assets || [] ) if ( reference.assetId ) releaseAssetIDs.add( reference.assetId );
		const runtime = runtimes?.get( componentID );
		try { runtime?.dispose?.(); }
		finally {
			runtimes?.delete( componentID );
			installedIDs.delete( componentID );
			const worldComponents = root.userData.worldComponents || [];
			if ( runtime ) root.userData.worldComponents = worldComponents.filter( entry => entry !== runtime );
		}
	}
	if ( releaseAssetIDs.size === 0 ) return;
	const retainedAssetIDs = new Set();
	const state = root.userData.worldPackage;
	for ( const object of connector.manifest.objects || [] ) {
		if ( state?.loadedObjects?.has( object.id ) ) for ( const assetID of worldObjectAssetIDs( object ) ) retainedAssetIDs.add( assetID );
	}
	for ( const component of connector.manifest.components || [] ) {
		if ( installedIDs?.has( component.id ) ) for ( const reference of component.assets || [] ) if ( reference.assetId ) retainedAssetIDs.add( reference.assetId );
	}
	for ( const assetID of releaseAssetIDs ) {
		if ( retainedAssetIDs.has( assetID ) ) continue;
		disposeParsedWorldAsset( state, assetID );
		connector.releaseAsset?.( assetID );
	}
}

function worldObjectAssetIDs( object ) {
	if ( ! object ) return [];
	return [ object.assetId, ...( object.lods || [] ).map( lod => lod.assetId ) ].filter( Boolean );
}

function disposeParsedWorldAsset( state, assetID, cacheKey = assetID, releaseProgressive = true ) {
	const parsed = state?.parsed?.get( cacheKey );
	const geometries = new Set(), materials = new Set(), textures = new Set();
	parsed?.traverse( object => {
		if ( object.geometry?.dispose ) geometries.add( object.geometry );
		for ( const material of Array.isArray( object.material ) ? object.material : [ object.material ] ) {
			if ( ! material || material.userData?.borrowedWorldMaterial ) continue;
			materials.add( material );
			for ( const binding of Object.values( material.bindings || {} ) ) {
				const texture = binding?.texture || binding;
				if ( texture?.isTexture && texture.destroy ) textures.add( texture );
			}
		}
	} );
	for ( const texture of textures ) {
		const entry = state?.textureEntryByTexture?.get( texture );
		if ( ! entry ) continue;
		entry.sourceAssetIDs?.delete( cacheKey );
		if ( entry.sourceAssetIDs?.size ) {
			textures.delete( texture );
			continue;
		}
		state.textureAssets?.delete( entry.key );
		state.textureEntryByTexture?.delete( texture );
	}
	const release = () => {
		for ( const geometry of geometries ) geometry.dispose();
		for ( const material of materials ) material.dispose?.();
		for ( const texture of textures ) texture.destroy();
	};
	if ( GPU.encoder ) GPU.onSubmit( null, release );
	else release();
	state?.parsed?.delete( cacheKey );
	if ( releaseProgressive ) {
		state?.progressiveAssets?.delete( assetID );
		const targets = state?.progressiveTextureTargetsByAsset?.get( assetID );
		for ( const targetID of targets?.keys() || [] ) {
			const target = state?.progressiveTextureTargets?.get( targetID );
			target?.sourceAssets?.delete( assetID );
			if ( ! target?.sourceAssets?.size ) state?.progressiveTextureTargets?.delete( targetID );
		}
		if ( targets?.size ) state.textureLODScheduleDirty = true;
		state?.progressiveTextureTargetsByAsset?.delete( assetID );
	}
}

const MAX_EMBEDDED_SHAPES_PER_OBJECT = 4096;
const COLLISION_COORDINATE_SYSTEM = 'elsemesh-y-up-meters/1';

function registerEmbeddedBodySetup( root, instance, objectId, colliders ) {
	// Static GLTF nodes cache their local matrices for rendering. Embedded collider
	// registration must still honor transforms adjusted by world setup before the
	// package is handed to the renderer.
	instance.traverse( node => {
		if ( node.matrixAutoUpdate === false ) node.updateMatrix();
	} );
	root.updateMatrixWorld( true );
	const registered = [];
	let count = 0;
	let vertices = 0, indices = 0;
	try { instance.traverse( node => {
		const source = node.userData?.elsemeshCollision;
		if ( ! source ) return;
		if ( source.coordinateSystem !== COLLISION_COORDINATE_SYSTEM || typeof source.source !== 'string' ) throw new Error( `World object ${objectId} has unsupported embedded collision data` );
		const checkCount = value => {
			if ( ! Array.isArray( value ) || count + value.length > MAX_EMBEDDED_SHAPES_PER_OBJECT ) throw new Error( `World object ${objectId} exceeds the embedded collision shape limit` );
			count += value.length;
			return value;
		};
		const vector = ( value, label, positive = false ) => {
			if ( ! Array.isArray( value ) || value.length !== 3 || ! value.every( item => Number.isFinite( item ) && Math.abs( item ) <= 1e6 ) || ( positive && ( value.some( item => item < 0 || item > 1000 ) || value.every( item => item === 0 ) ) ) ) throw new Error( `World object ${objectId} has invalid embedded collision ${label}` );
			return new Vector3( ...value );
		};
		const shapeRotation = value => {
			if ( ! Array.isArray( value ) || value.length !== 4 || ! value.every( Number.isFinite ) ) throw new Error( `World object ${objectId} has invalid embedded collision rotation` );
			if ( Math.hypot( ...value ) < 1e-6 ) throw new Error( `World object ${objectId} has invalid embedded collision rotation` );
			return new Quaternion( ...value ).normalize();
		};
		const bounds = ( center, half, rotation = new Quaternion() ) => {
			const min = new Vector3( Infinity, Infinity, Infinity ), max = new Vector3( - Infinity, - Infinity, - Infinity );
			const local = new Vector3();
			for ( const x of [ - 1, 1 ] ) for ( const y of [ - 1, 1 ] ) for ( const z of [ - 1, 1 ] ) {
				local.set( half.x * x, half.y * y, half.z * z ).applyQuaternion( rotation ).add( center );
				node.localToWorld( local );
				min.min( local ); max.max( local );
			}
			return { center: min.clone().add( max ).multiplyScalar( 0.5 ), half: max.clone().sub( min ).multiplyScalar( 0.5 ) };
		};
		const addBounds = ( center, half, rotation, walkable = false ) => {
			const box = bounds( center, half, rotation );
			const collider = colliders.addBox( box.center, box.half, 0, { walkable, solid: true, tag: `world:${objectId}:body-setup` } );
			registered.push( { kind: 'box', collider } );
		};
		for ( const box of checkCount( source.boxes || [] ) ) {
			const center = vector( box.center, 'box center' ), half = vector( box.halfExtents, 'box half extents', true );
			const rotation = shapeRotation( box.rotation );
			const worldRotation = node.getWorldQuaternion( new Quaternion() ).multiply( rotation );
			let thinAxis = 0, thinExtent = half.x;
			if ( half.y < thinExtent ) { thinAxis = 1; thinExtent = half.y; }
			if ( half.z < thinExtent ) { thinAxis = 2; thinExtent = half.z; }
			const thinAxisDirection = new Vector3( thinAxis === 0 ? 1 : 0, thinAxis === 1 ? 1 : 0, thinAxis === 2 ? 1 : 0 ).applyQuaternion( worldRotation );
			const otherMinimum = thinAxis === 0 ? Math.min( half.y, half.z ) : thinAxis === 1 ? Math.min( half.x, half.z ) : Math.min( half.x, half.y );
			// Preserve the existing geometric walkable-box heuristic across rotated
			// shapes; these thresholds describe shape orientation, not game movement data.
			const walkable = Math.abs( thinAxisDirection.y ) > 0.95 && thinExtent <= otherMinimum * 0.2;
			addBounds( center, half, rotation, walkable );
		}
		for ( const sphere of checkCount( source.spheres || [] ) ) {
			const center = vector( sphere.center, 'sphere center' );
			if ( ! Number.isFinite( sphere.radius ) || sphere.radius <= 0 || sphere.radius > 1000 ) throw new Error( `World object ${objectId} has invalid embedded collision sphere` );
			const worldCenter = node.localToWorld( center );
			const scale = node.getWorldScale( new Vector3() );
			const radius = sphere.radius * Math.max( Math.abs( scale.x ), Math.abs( scale.y ), Math.abs( scale.z ) );
			registered.push( { kind: 'cylinder', collider: colliders.addCylinder( worldCenter.x, worldCenter.z, radius, worldCenter.y - radius, worldCenter.y + radius, { tag: `world:${objectId}:body-setup` } ) } );
		}
		for ( const [ field, tapered ] of [ [ 'capsules', false ], [ 'taperedCapsules', true ] ] ) for ( const capsule of checkCount( source[ field ] || [] ) ) {
			const center = vector( capsule.center, 'capsule center' );
			const radii = tapered ? [ capsule.radius0, capsule.radius1 ] : [ capsule.radius ];
			if ( ! radii.every( value => Number.isFinite( value ) && value > 0 && value <= 1000 ) || ! Number.isFinite( capsule.length ) || capsule.length < 0 || capsule.length > 10000 ) throw new Error( `World object ${objectId} has invalid embedded collision capsule` );
			const rotation = shapeRotation( capsule.rotation );
			const worldRotation = node.getWorldQuaternion( new Quaternion() ).multiply( rotation );
			const axis = new Vector3( 0, 1, 0 ).applyQuaternion( worldRotation );
			const worldCenter = node.localToWorld( center );
			const scale = node.getWorldScale( new Vector3() );
			const radiusScale = Math.max( Math.abs( scale.x ), Math.abs( scale.z ) );
			const radius = Math.max( ...radii ) * radiusScale;
			const halfLength = capsule.length * Math.abs( scale.y ) * 0.5 + radius;
			if ( Math.abs( axis.y ) > 0.95 ) {
				registered.push( { kind: 'cylinder', collider: colliders.addCylinder( worldCenter.x, worldCenter.z, radius, worldCenter.y - halfLength, worldCenter.y + halfLength, { tag: `world:${objectId}:body-setup` } ) } );
			} else {
				// Radius and halfLength are already in world units; applying node's
				// transform again would scale the tilted collider a second time.
				const min = new Vector3( Infinity, Infinity, Infinity );
				const max = new Vector3( -Infinity, -Infinity, -Infinity );
				for ( const x of [ -1, 1 ] ) for ( const y of [ -1, 1 ] ) for ( const z of [ -1, 1 ] ) {
					const corner = new Vector3( radius * x, halfLength * y, radius * z ).applyQuaternion( worldRotation ).add( worldCenter );
					min.min( corner ); max.max( corner );
				}
				const collider = colliders.addBox( min.clone().add( max ).multiplyScalar( 0.5 ), max.clone().sub( min ).multiplyScalar( 0.5 ), 0, { walkable: false, solid: true, tag: `world:${objectId}:body-setup` } );
				registered.push( { kind: 'box', collider } );
			}
		}
		for ( const convex of checkCount( source.convexes || [] ) ) {
			if ( ! Array.isArray( convex.vertices ) || convex.vertices.length < 4 || convex.vertices.length > 65536 ) throw new Error( `World object ${objectId} has invalid embedded convex collision vertices` );
			vertices += convex.vertices.length;
			if ( vertices > 262144 ) throw new Error( `World object ${objectId} exceeds the embedded convex vertex limit` );
			const points = convex.vertices.map( point => vector( point, 'convex vertex' ) );
			if ( ! Array.isArray( convex.indices ) || convex.indices.length < 12 || convex.indices.length % 3 !== 0 || convex.indices.length > 196608 || convex.indices.some( index => ! Number.isInteger( index ) || index < 0 || index >= points.length ) ) throw new Error( `World object ${objectId} has invalid embedded convex collision indices` );
			indices += convex.indices.length;
			if ( indices > 786432 ) throw new Error( `World object ${objectId} exceeds the embedded convex index limit` );
			for ( const point of points ) node.localToWorld( point );
			const collider = colliders.addConvex( points, convex.indices, { tag: `world:${objectId}:body-setup-convex` } );
			registered.push( { kind: 'convex', collider } );
		}
	} ); } catch ( error ) {
		for ( const { kind, collider } of registered ) {
			if ( kind === 'box' ) colliders.removeBox( collider );
			else if ( kind === 'cylinder' ) colliders.removeCylinder( collider );
			else if ( kind === 'convex' ) colliders.removeConvex( collider );
		}
		throw error;
	}
	return registered;
}

export function registerWorldPackageCollisionPayload( bytes, object, colliders ) {
	const parsed = parseGLB( bytes );
	const root = new Group();
	const instance = new Group();
	const transform = object.transform || {};
	instance.position.set( ...( transform.position || [ 0, 0, 0 ] ) );
	if ( transform.rotation ) instance.quaternion.set( ...transform.rotation );
	else instance.rotation.y = transform.yaw || 0;
	instance.scale.set( ...( object.scale || [ 1, 1, 1 ] ) );
	root.add( instance );

	const nodes = parsed.nodes.map( source => {
		const node = new Group();
		node.name = source.name;
		node.position.set( ...source.t );
		node.quaternion.set( ...source.r );
		node.scale.set( ...source.s );
		if ( source.extras?.elsemeshCollision ) node.userData.elsemeshCollision = source.extras.elsemeshCollision;
		return node;
	} );
	for ( let index = 0; index < parsed.nodes.length; index ++ ) {
		for ( const childIndex of parsed.nodes[ index ].children ) nodes[ index ].add( nodes[ childIndex ] );
	}
	for ( const rootIndex of parsed.roots ) instance.add( nodes[ rootIndex ] );
	root.updateMatrixWorld( true );
	return registerEmbeddedBodySetup( root, instance, object.id, colliders );
}

export function disposeWorldPackage( root ) {
	const state = root?.userData?.worldPackage;
	if ( ! root || state?.disposed ) return;
	if ( state ) state.disposed = true;
	state?.progressiveController?.abort( new DOMException( 'World unloaded', 'AbortError' ) );
	for ( const controller of state?.lodControllers?.values() || [] ) controller.dispose();
	const geometries = new Set(), materials = new Set(), textures = new Set();
	const roots = [ root, ...( state?.parsed?.values?.() || [] ) ];
	for ( const packageRoot of roots ) packageRoot.traverse( ( object ) => {
		if ( object.geometry?.dispose ) geometries.add( object.geometry );
		for ( const material of Array.isArray( object.material ) ? object.material : [ object.material ] ) {
			if ( ! material ) continue;
			if ( material.userData?.borrowedWorldMaterial ) continue;
			materials.add( material );
			for ( const binding of Object.values( material.bindings || {} ) ) {
				const texture = binding?.texture || binding;
				if ( texture?.isTexture && texture.destroy ) textures.add( texture );
			}
		}
	} );
	for ( const entry of state?.textureAssets?.values?.() || [] ) {
		if ( entry.texture?.isTexture && entry.texture.destroy ) textures.add( entry.texture );
	}
	const release = () => {
		for ( const geometry of geometries ) geometry.dispose();
		for ( const material of materials ) material.dispose?.();
		for ( const texture of textures ) texture.destroy();
		for ( const entry of state?.materialAdapterContexts?.values() || [] ) entry.dispose?.();
		state?.materialAdapterContexts?.clear();
	};
	if ( GPU.encoder ) GPU.onSubmit( null, release );
	else release();
	state?.parsed?.clear();
	state?.loadedObjects?.clear();
	state?.lightNodes?.clear();
	state?.textureAssets?.clear();
	state?.textureEntryByTexture?.clear();
	state?.progressiveAssets?.clear();
	state?.progressiveTextureTargets?.clear();
	state?.progressiveTextureTargetsByAsset?.clear();
	state?.progressiveTextureJobs?.clear();
	state?.textureAssetScreenFractions?.clear();
	state?.objectsByAsset?.clear();
	state?.staticModelTextureDemand?.clear();
}

function unregisterPackageLightNodes( state, root ) {
	if ( ! state?.lightNodes ) return;
	root.traverse( object => state.lightNodes.delete( object ) );
}

async function buildGLTF( gltf, packageState = null, signal = undefined, sourceAssetId = null, terrainHeightModule = null, graphTextureOverrides = {}, resourceOwnerId = sourceAssetId, onDiagnosticPhase = null ) {

	if ( packageState ) packageState.textureAssets ||= new Map();
	const root = new Group();
	const textures = new Map();
	const loadTexture = async ( textureInfo, label, format = 'rgba8unorm-srgb' ) => {

		if ( ! textureInfo ) return null;
		const texture = gltf.textures[ textureInfo.index ];
		const textureSource = texture?.extensions?.KHR_texture_basisu?.source ?? texture?.source;
		const image = gltf.images[ textureSource ];
		const progressiveImage = packageState?.progressiveAssets?.get( sourceAssetId )?.textures?.find( image => image.imageIndices.includes( textureSource ) );
		const preserveBC = progressiveImage && GPU.features.has( 'texture-compression-bc' ) && Array.from( { length: progressiveImage.levelIndex + 2 }, ( _, level ) =>
			canUploadBCTexture( Math.max( 1, progressiveImage.baseWidth >> level ), Math.max( 1, progressiveImage.baseHeight >> level ) )
		).every( Boolean );
		const sharedTextureAssetId = image.assetId || progressiveImage?.textureAssetId || null;
		const textureKey = `${ sharedTextureAssetId || textureSource }:${ format }`;
		if ( textures.has( textureKey ) ) return textures.get( textureKey );

		const shareAssetTexture = Boolean( sharedTextureAssetId && packageState?.textureAssets );
		let entry = shareAssetTexture ? packageState.textureAssets.get( textureKey ) : null;
		let createdEntry = false;
		if ( ! entry ) {
			createdEntry = true;
			entry = { key: textureKey, texture: null, promise: null, sourceAssetIDs: shareAssetTexture ? new Set() : null };
			entry.promise = ( async () => {
				let bytes = progressiveImage?.initialLevelBytes || image?.bytes || null;
				if ( ! bytes && sharedTextureAssetId ) {
					reportDiagnosticPhase( onDiagnosticPhase, 'gltf-texture-asset-fetch' );
					bytes = await packageState?.connector?.getAsset( sharedTextureAssetId, { signal } );
				}
				if ( ! bytes ) throw new Error( `GLB ${label} texture requires embedded image bytes or a declared ElseMesh image asset` );
				reportDiagnosticPhase( onDiagnosticPhase, 'gltf-texture-decode' );
				const pixels = await decodeImage( bytes, image.mimeType, { forceRGBA: Boolean( progressiveImage && ! preserveBC ), onDiagnosticPhase } );
				reportDiagnosticPhase( onDiagnosticPhase, 'gltf-texture-gpu-upload' );
				const textureFormat = pixels.format || format;
				const decodedTexture = new Texture( {
					label: `world-${label}-${textureSource}`,
					width: pixels.width,
					height: pixels.height,
					format: textureFormat,
					data: pixels.mipmaps?.[ 0 ]?.data || pixels.data,
					mips: pixels.mipmaps ? pixels.mipmaps.length : true,
					usage: [ 'sample', 'copyDst' ],
					sampler: 'anisoRepeat',
				} );
				decodedTexture.getGPU();
				if ( pixels.mipmaps ) {
					reportDiagnosticPhase( onDiagnosticPhase, 'gltf-texture-mipmap-upload' );
					for ( let mip = 1; mip < pixels.mipmaps.length; mip ++ ) decodedTexture.upload( pixels.mipmaps[ mip ].data, { mip, width: pixels.mipmaps[ mip ].width, height: pixels.mipmaps[ mip ].height } );
				} else {
					reportDiagnosticPhase( onDiagnosticPhase, 'gltf-texture-mipmap-build' );
					generateMipmaps( decodedTexture );
				}
				if ( progressiveImage ) entry.progressiveLevel = {
					data: pixels.mipmaps?.[ 0 ]?.data || pixels.data,
					width: pixels.mipmaps?.[ 0 ]?.width || pixels.width,
					height: pixels.mipmaps?.[ 0 ]?.height || pixels.height,
				};
				if ( packageState?.disposed ) {
					decodedTexture.destroy();
					throw signal?.reason || new DOMException( 'World unloaded', 'AbortError' );
				}
				entry.texture = decodedTexture;
				return decodedTexture;
			} )();
			if ( shareAssetTexture ) packageState.textureAssets.set( textureKey, entry );
			entry.promise.catch( () => {
				if ( packageState?.textureAssets?.get( textureKey ) === entry ) packageState.textureAssets.delete( textureKey );
			} );
		}
		if ( shareAssetTexture && sourceAssetId ) {
			entry.sourceAssetIDs ||= new Set();
			entry.sourceAssetIDs.add( resourceOwnerId );
		}

		if ( ! createdEntry && ! entry.texture ) reportDiagnosticPhase( onDiagnosticPhase, 'gltf-texture-entry-wait' );
		const decodedTexture = entry.texture || await entry.promise;
		reportDiagnosticPhase( onDiagnosticPhase, 'gltf-texture-ready' );
		if ( shareAssetTexture ) packageState.textureEntryByTexture?.set( decodedTexture, entry );
		const progressiveTargetID = progressiveImage?.textureAssetId
			? `asset:${ progressiveImage.textureAssetId }:${ format }`
			: `${ sourceAssetId }:${ textureSource }:${ format }`;
		if ( progressiveImage ) {
			let target = packageState.progressiveTextureTargets.get( progressiveTargetID );
			if ( ! target ) {
				target = {
					texture: decodedTexture,
					baseWidth: progressiveImage.baseWidth, baseHeight: progressiveImage.baseHeight,
					levelCount: progressiveImage.levelCount,
					headerAndIndex: progressiveImage.headerAndIndex,
					forceRGBA: ! preserveBC,
					levels: new Map( [ [ progressiveImage.levelIndex + 1, entry.progressiveLevel ] ] ),
					sourceAssets: new Map(),
				};
				packageState.progressiveTextureTargets.set( progressiveTargetID, target );
				packageState.textureLODScheduleDirty = true;
			}
			target.sourceAssets.set( sourceAssetId, progressiveImage.imageIndices );
			packageState.textureLODScheduleDirty = true;
			let targets = packageState.progressiveTextureTargetsByAsset.get( sourceAssetId );
			if ( ! targets ) packageState.progressiveTextureTargetsByAsset.set( sourceAssetId, targets = new Map() );
			targets.set( progressiveTargetID, target );
		}
		textures.set( textureKey, decodedTexture );
		return decodedTexture;

	};
	reportDiagnosticPhase( onDiagnosticPhase, 'gltf-material-build' );
	const resolvedMaterials = [];
	const materialHooks = [];
	for ( let index = 0; index < gltf.materials.length; index ++ ) {

		const source = gltf.materials[ index ];

		const pbr = source.pbrMetallicRoughness || {};
		const profileRole = worldMaterialRole( source );
		if ( profileRole ) {
			if ( hasWorldMaterialProfileCompiler( source.extras.elsemeshMaterial.profile, 'webgpu' ) ) {
				const albedo = await loadTexture( pbr.baseColorTexture, 'albedo' );
				const normalMap = await loadTexture( source.normalTexture, 'normal', 'rgba8unorm' );
				const emissiveMap = await loadTexture( source.emissiveTexture, 'emissive' );
				const graph = worldMaterialGraph( source );
				const graphSlots = compileWorldMaterialGraph( graph, 'webgpu' ).textureSlots;
				const graphTextureInfo = {
					baseColor: pbr.baseColorTexture,
					metallicRoughness: pbr.metallicRoughnessTexture,
					normal: source.normalTexture,
					occlusion: source.occlusionTexture,
					emissive: source.emissiveTexture,
				};
				const graphTextureFormats = { baseColor: 'rgba8unorm-srgb', metallicRoughness: 'rgba8unorm', normal: 'rgba8unorm', occlusion: 'rgba8unorm', emissive: 'rgba8unorm-srgb' };
				const graphTextures = {};
				for ( const slot of graphSlots ) {
					if ( graphTextureOverrides[ slot ] ) graphTextures[ slot ] = graphTextureOverrides[ slot ];
					else {
						if ( ! graphTextureInfo[ slot ] ) throw new Error( `World material graph requires a ${slot} texture` );
						graphTextures[ slot ] = slot === 'baseColor' ? albedo : slot === 'normal' ? normalMap : slot === 'emissive' ? emissiveMap : await loadTexture( graphTextureInfo[ slot ], `graph-${slot}`, graphTextureFormats[ slot ] );
					}
				}
				resolvedMaterials.push( compileWorldMaterialProfile( source.extras.elsemeshMaterial.profile, 'webgpu', {
					source, graph, textures: { albedo, normalMap, emissiveMap, graphTextures },
					terrainHeightModule: terrainHeightModule || packageState?.terrainHeightModule || null,
				} ) );
				materialHooks.push( null );
				continue;
			}
			let resolution = null;
			for ( const adapter of registeredWorldPackageMaterialAdapters() ) {
				const context = packageState?.materialAdapterContexts?.get( adapter.componentType )?.context || packageState?.materialContext || null;
				resolution = adapter.resolve( { source, index, gltf, profileRole, context, connector: packageState?.connector } );
				if ( resolution ) break;
			}
			if ( ! resolution?.material ) throw new Error( `World material profile has no registered package renderer for role ${profileRole}` );
			resolvedMaterials.push( resolution.material );
			materialHooks.push( resolution );
			continue;
		}
		const textureInfo = pbr.baseColorTexture;
		const albedo = await loadTexture( textureInfo, 'albedo' );
		const normalMap = await loadTexture( source.normalTexture, 'normal', 'rgba8unorm' );
		const emissiveMap = await loadTexture( source.emissiveTexture, 'emissive' );
		const base = pbr.baseColorFactor || [ 1, 1, 1, 1 ];
		const emissive = source.emissiveFactor || [ 0, 0, 0 ];
		const emissiveStrength = source.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
		const alphaMode = source.alphaMode || 'OPAQUE';
		const vertexColors = gltf.meshes.some( ( primitives ) => primitives.some( ( primitive ) => primitive.material === index && primitive.attributes.COLOR_0 !== undefined ) );
		resolvedMaterials.push( standard( {
			name: source.name || `world-material-${index}`,
			color: new Color().setRGB( base[ 0 ], base[ 1 ], base[ 2 ], LinearSRGBColorSpace ), opacity: base[ 3 ], roughness: pbr.roughnessFactor ?? 1,
			metalness: pbr.metallicFactor ?? 1, side: source.doubleSided ? 'double' : 'front',
			emissive: new Color().setRGB( emissive[ 0 ], emissive[ 1 ], emissive[ 2 ], LinearSRGBColorSpace ), emissiveIntensity: emissiveStrength,
			transparent: alphaMode === 'BLEND', alphaTest: alphaMode === 'MASK' ? ( source.alphaCutoff ?? 0.5 ) : 0, vertexColors,
			textures: { ...( albedo ? { worldAlbedo: albedo } : {} ), ...( normalMap ? { worldNormal: normalMap } : {} ), ...( emissiveMap ? { worldEmissive: emissiveMap } : {} ) },
			defines: { WORLD_HAS_ALBEDO: albedo ? 1 : 0, WORLD_HAS_NORMAL: normalMap ? 1 : 0, WORLD_HAS_EMISSIVE: emissiveMap ? 1 : 0 },
			surface: `#if WORLD_HAS_ALBEDO\n\tlet baseColor = textureSample( worldAlbedo, smpAnisoRepeat, in.uv );\n\ts.albedo *= baseColor.rgb;\n\ts.alpha *= baseColor.a;\n#endif\n#if WORLD_HAS_NORMAL\n\tlet normalSample = textureSample( worldNormal, smpAnisoRepeat, in.uv ).rgb * 2.0 - vec3f( 1.0 );\n\ts.normal = perturbNormalByMap( in.P, in.N, in.uv, normalize( vec3f( normalSample.xy * ${ source.normalTexture?.scale ?? 1 }, normalSample.z ) ) );\n#endif\n#if WORLD_HAS_EMISSIVE\n\ts.emissive *= textureSample( worldEmissive, smpAnisoRepeat, in.uv ).rgb;\n#endif\n`,
		} ) );
		materialHooks.push( null );

	}
	reportDiagnosticPhase( onDiagnosticPhase, 'gltf-geometry-build' );
	const builtMeshes = gltf.meshes.map( ( primitives ) => primitives.map( ( primitive ) => {

		if ( primitive.mode !== 4 ) throw new Error( `GLB primitive mode ${primitive.mode} is not supported (triangle list required)` );
		const geometry = new BufferGeometry();
		for ( const [ gltfName, [ name, size ] ] of Object.entries( { ...COMPONENTS, _ELSEMESH_VDATA: [ 'vdata', 4 ], _ELSEMESH_VDATA1: [ 'vdata1', 4 ], _ELSEMESH_VDATA2: [ 'vdata2', 4 ] } ) ) {
			const attribute = primitive.attributes[ gltfName ];
			if ( ! attribute ) continue;
			const values = floatAttribute( attribute );
			geometry.setAttribute( name, new BufferAttribute( values, gltfName === 'COLOR_0' ? attribute.itemSize : size ) );
		}
		materialHooks[ primitive.material ]?.prepareGeometry?.( geometry, primitive );
		if ( primitive.indices ) geometry.setIndex( new BufferAttribute( asIndexArray( primitive.indices ), 1 ) );
		if ( ! geometry.getAttribute( 'position' ) ) throw new Error( 'GLB primitive has no POSITION attribute' );
		if ( ! geometry.getAttribute( 'normal' ) ) geometry.computeVertexNormals();
		geometry.computeBoundingSphere();
		const material = resolvedMaterials[ primitive.material ] || standard( { name: 'world-default', color: 0xffffff, roughness: 1, metalness: 0 } );
		const mesh = new Mesh( geometry, material );
		if ( materialHooks[ primitive.material ]?.beforeRender ) mesh.onBeforeRender = materialHooks[ primitive.material ].beforeRender;
		return mesh;

	} ) );
	const animatedNodes = new Set();
	for ( const animation of gltf.animations || [] ) for ( const channel of animation.channels ) if ( channel.node !== undefined ) animatedNodes.add( channel.node );
	const nodes = gltf.nodes.map( ( node, index ) => {

		const object = new Group();
		object.name = node.name;
		object.position.set( ...node.t );
		object.quaternion.set( ...node.r );
		object.scale.set( ...node.s );
		if ( ! animatedNodes.has( index ) ) {
			// GLB node transforms are authored asset data. Cache their local matrices once;
			// placed world-object roots remain movable, and animation targets stay automatic.
			object.updateMatrix();
			object.matrixAutoUpdate = false;
		}
		if ( node.extras ) Object.assign( object.userData, node.extras );
		if ( node.light !== undefined ) {
			const light = gltf.punctualLights[ node.light ];
			if ( ! light || ! [ 'point', 'spot' ].includes( light.type ) || ! Number.isFinite( light.intensity ) || light.intensity < 0
				|| ! Array.isArray( light.color ) || light.color.length !== 3 || light.color.some( value => ! Number.isFinite( value ) || value < 0 || value > 1 )
				|| ! Number.isFinite( light.range ) || light.range <= 0
				|| light.type === 'spot' && ( ! Number.isFinite( light.spot?.innerConeAngle ) || ! Number.isFinite( light.spot?.outerConeAngle )
					|| light.spot.innerConeAngle < 0 || light.spot.innerConeAngle > light.spot.outerConeAngle || light.spot.outerConeAngle > Math.PI / 2 ) ) {
				throw new Error( `GLB node ${node.name} has an invalid KHR_lights_punctual record` );
			}
			object.userData.elsemeshPunctualLight = {
				type: light.type, color: light.color.slice(), intensity: light.intensity, range: light.range,
				innerConeAngle: light.spot?.innerConeAngle ?? null, outerConeAngle: light.spot?.outerConeAngle ?? null,
			};
		}
		if ( node.mesh !== undefined ) for ( const mesh of builtMeshes[ node.mesh ] || [] ) object.add( mesh );
		return object;

	} );
	for ( let i = 0; i < gltf.nodes.length; i ++ ) for ( const child of gltf.nodes[ i ].children ) nodes[ i ].add( nodes[ child ] );
	for ( const index of gltf.roots ) root.add( nodes[ index ] );
	return root;

}

function cloneScene( source ) {

	const copy = new Group();
	copy.name = source.name;
	for ( const child of source.children ) copy.add( child.clone( true ) );
	return copy;

}

function floatAttribute( attribute ) {

	const { array, componentType, normalized, itemSize } = attribute;
	if ( array instanceof Float32Array ) return array;
	const scale = normalized ? ( componentType === 5121 ? 1 / 255 : componentType === 5123 ? 1 / 65535 : componentType === 5120 ? 1 / 127 : componentType === 5122 ? 1 / 32767 : 1 ) : 1;
	const out = new Float32Array( array.length );
	for ( let i = 0; i < array.length; i ++ ) out[ i ] = normalized && componentType <= 5122 ? Math.max( -1, array[ i ] * scale ) : array[ i ] * scale;
	return out;

}

function asIndexArray( array ) {
	if ( array instanceof Uint16Array || array instanceof Uint32Array ) return array;
	let max = 0;
	for ( const value of array ) if ( value > max ) max = value;
	return max < 65536 ? Uint16Array.from( array ) : Uint32Array.from( array );
}
