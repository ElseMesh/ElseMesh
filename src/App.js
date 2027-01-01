import { Vector3, Euler, Color, MathUtils, Mesh } from './engine/index.js';
import { GPU } from './engine/gpu/GPU.js';
import { SunShadows } from './engine/render/Shadows.js';
import { SUN_SHADOW_PROFILE } from './engine/render/SunShadowProfile.js';
import { FrameUniforms } from './engine/render/Frame.js';
import { updateWorldComponentRuntimes } from './engine/scene/WorldComponentUpdate.js';
import { advanceWorldWindField, setWorldWindFrame } from './engine/world/WorldWindField.js';

import { Engine } from './core/Engine.js';
import { Input } from './core/Input.js';
import { autoExposureEnabled } from './core/GraphicsOptions.js';
import { CDLOD } from './core/CDLOD.js';
import { G } from './core/Globals.js';
import { Profiler } from './core/Profiler.js';
import { SceneRenderer, LAYERS } from './core/SceneRenderer.js';
import { DEPTH_FORMAT } from './engine/render/SceneRenderer.js';
import { installDebugViews, simulationTimeFromSearch } from './core/DebugViews.js';

import { Atmosphere, SUN_ILLUMINANCE } from './sky/Atmosphere.js';
import { Sky, sunDirectionFromTime } from './sky/Sky.js';
import { Clouds } from './sky/Clouds.js';
import { SkyProClouds } from './sky/SkyProClouds.js';
import { Environment } from './sky/Environment.js';

import { TerrainGPU } from './world/TerrainGPU.js';
import { Terrain, normalizeTerrainSurfaceProfile } from './world/Terrain.js';
import { computeShoreField } from './world/ShoreField.js';

import { OceanFFT } from './ocean/OceanFFT.js';
import { WaterSurface } from './ocean/WaterSurface.js';
import { WaterMaterial } from './ocean/WaterMaterial.js';
import { applyWaterBodyProfile } from './ocean/WaterProfiles.js';
import { createFoamTexture } from './ocean/FoamTexture.js';
import { ShoreWaves } from './ocean/ShoreWaves.js';
import { ShoreSim } from './ocean/ShoreSim.js';
import { Caustics } from './ocean/Caustics.js';
import { installUnderwaterLighting } from './ocean/UnderwaterLighting.js';
import { RefractionPass } from './ocean/RefractionPass.js';
import { installGroundBounce } from './materials/GroundBounce.js';
import { LocalLights } from './materials/LocalLights.js';
import { WaterQuery } from './ocean/WaterQuery.js';
import { Breakers } from './ocean/Breakers.js';
import { SurfFoam } from './ocean/SurfFoam.js';
import { updateWorldOceanFrame } from './ocean/WorldOceanFrame.js';
import { Spray } from './fx/Spray.js';
import { SeaDetail } from './ocean/SeaDetail.js';
import { MarineSnow } from './fx/MarineSnow.js';
import { AirMotes } from './fx/AirMotes.js';

import { Underwater, LENS_REACH } from './post/Underwater.js';
import { PostFX } from './post/PostFX.js';
import { AirHaze } from './post/AirHaze.js';
import { FlyCamera } from './player/FlyCamera.js';
import { Player } from './player/Player.js';
import { PLAYER_EYE_HEIGHT } from './player/PlayerDimensions.js';
import { Colliders, setMovementSupportKernel } from './world/Colliders.js';
import { loadMovementSupportKernel } from './world/MovementSupportKernel.js';
import { BoatController } from './player/BoatController.js';
import { BoatSpray } from './player/BoatSpray.js';
import { WakeSim } from './ocean/WakeSim.js';
import { worldComponentAssetIDs, worldComponentDescriptor, worldVehicleObjectId } from './network/WorldComponentRegistry.js';
import { worldComponentBackendAdapter } from './network/WorldComponentBackendRegistry.js';
import { worldWaterSurfaceFor } from './network/WorldWaterSurface.js';
import { SoundScape } from './audio/SoundScape.js';
import { updateCameraVelocity, useStaticVelocity } from './post/CameraVelocity.js';
import { Group } from './engine/scene/Group.js';
import { WorldConnector, worldLinkFromLocation } from './network/WorldConnector.js';
import { loadWorldPackageProviders } from './network/WorldProviderLoader.js';
import { LocalRegionConnector } from './network/LocalRegionConnector.js';
import { localRegionStartupDistanceMeters, selectLocalRegionEntryObjects, selectLocalRegionStartupObjects, selectLocalRegionStreamingObjects } from './network/LocalRegionStartup.js';
import { collisionLookaheadDistance } from './network/CollisionFrontier.js';
import { rememberWorldVisit } from './network/WorldLauncher.js';
import { avatarPolicy, movementProfileSelection, worldHasWater, worldSeaLevel } from './network/WorldRules.js';
import { appearanceForAllowedProfiles, avatarProfileId, AVATAR_STYLES, loadAppearance } from './player/AvatarAppearance.js';
import { worldComponentRuntimeRecord, worldEntryPointPose, worldSpawnPose } from './network/WorldSource.js';
import { chooseWorldAdmission, selectedWorldAppearance } from './ui/WorldEntryPointPicker.js';
import { worldSpawnCandidates, worldSpawnCollisionObjectIDs } from './network/WorldSpawn.js';
import { updateWorldPackageLOD, appendWorldPackageAssets, createWorldPackageRoot, disposeWorldPackage, loadWorldPackage, projectedBoundsScreenFraction, registerWorldPackageCollisions, replaceWorldSourceCollisions, setWorldPackageProgressiveAsset, unloadWorldPackageComponents, unloadWorldPackageObjects, unregisterWorldPackageCollisions } from './network/WorldPackage.js';
import { createBundledWorldAssetConnector, loadWorldComponentAssets } from './network/WorldComponentAssets.js';
import { createWorldBehaviorExtensions, dispatchLatestWorldBehaviorExtensionEvent, dispatchWorldBehaviorExtensionEvent, dispatchWorldInputExtensionEvent, dispatchWorldBehaviorHooks, resolveWorldAmbientAudioGains, WORLD_EXTENSION_EVENT_ACTIVATED, WORLD_EXTENSION_EVENT_FRAME } from './network/WorldBehaviorRegistry.js';
import { hasWorldEntryCoarseCoverage as hasEntryWorldCoarseCoverage, isVegetationWorldComponent, selectWorldComponentsForConnectorView, selectWorldEntryComponentsForConnectorView, selectWorldObjectsForConnectorView, selectWorldObjectsForView, transformBoundsCenter } from './network/WorldStreaming.js';
import { portalRouteFromPosition, crossedPortalPlane, mapPortalCamera, mapPortalPlayerState, mapPortalVehicleState, mapPortalPosition } from './network/PortalHandoff.js';
import { portalAudioProximityGain } from './network/PortalAudio.js';
import { matchingPortalAgreement } from './network/PortalAgreement.js';
import { vehiclePolicy } from './network/WorldRules.js';
import { WorldPresenceSession } from './network/WorldPresenceSession.js';
import { createWorldDoorAudioObserver } from './network/WorldDoorAudio.js';
import './network/WebGPUWorldComponentAdapters.js';
import './network/WebGPUTerrainSurfaceAdapter.js';
import './network/WebGPUFishPropsComponentAdapter.js';
import { ensureWebGPUHostedOceanEffects, updateHostedShoreWetness } from './ocean/WebGPUHostedOceanEffects.js';
import { WorldPortalView } from './network/WorldPortalView.js';
import { RenderLoadLOD } from './network/RenderLoadLOD.js';
import { FrameWorkMeter } from './core/FrameWorkMeter.js';
import { staticModelCoarseViewProgress } from './engine/render/StaticModelInstanceSetRuntime.js';
import { GENERIC_WORLD_EXPERIENCE, worldEnvironmentSettings, worldTimeOfDay } from './network/WorldExperience.js';
import { isWorldID } from './network/WorldIdentity.js';

const _up = new Vector3( 0, 1, 0 );
const _navigationForward = new Vector3();
const GRAPHICS_PRIORITY_KEY = 'elsemesh.graphics-priority';
const VISITOR_CACHE_SHARING_KEY = 'elsemesh.share-world-assets';
const _componentPriorityBounds = { transform: { position: [ 0, 0, 0 ] }, streamingBounds: null };

function worldViewPriorityByAsset( objects, components, camera ) {
	const priorities = new Map();
	const add = ( assetIDs, fraction ) => {
		if ( fraction === null || fraction === undefined ) return;
		for ( const assetID of assetIDs ) priorities.set( assetID, Math.max( priorities.get( assetID ) ?? 0, fraction ) );
	};
	for ( const object of objects ) {
		if ( object.assetId && ! object.collisionPayload && object.streamingBounds ) add( [ object.assetId ], projectedBoundsScreenFraction( object, camera ) );
	}
	for ( const component of components ) {
		if ( ! component.streamingBounds ) continue;
		_componentPriorityBounds.streamingBounds = component.streamingBounds;
		add( componentAssetIDs( component ), projectedBoundsScreenFraction( _componentPriorityBounds, camera ) );
	}
	return priorities;
}

function terrainWetnessFor( shoreSim ) {

	return {
		modules: [ shoreSim.module ],
		code: /* wgsl */`
fn terrainWetness( xz: vec2f, h: f32 ) -> vec2f {
	let s = shoreSimSample( xz );
	let inside = shoreSimInside( shoreSimUvOf( xz ) );
	let band = smoothstep( 0.45, 0.0, h );
	return vec2f( max( s.y, band * ( 1.0 - inside ) ), shoreSimSandFoam( xz, s, h ) );
}`,
	};

}

function readGraphicsPriority() {
	try {
		return globalThis.localStorage?.getItem( GRAPHICS_PRIORITY_KEY );
	} catch {
		return null;
	}
}

function renderScaleOverride( search ) {
	if ( ! search.has( 'scale' ) ) return null;
	const requested = Number( search.get( 'scale' ) ) || 1;
	return MathUtils.clamp( Math.round( requested * 20 ) / 20, 0.35, 1 );
}

function saveGraphicsPriority( value ) {
	try {
		globalThis.localStorage?.setItem( GRAPHICS_PRIORITY_KEY, value );
	} catch {
		// Private browsing and storage policies may disable persistence; the choice still applies now.
	}
}

function readVisitorCacheSharingPreference() {
	try { return globalThis.localStorage?.getItem( VISITOR_CACHE_SHARING_KEY ) === 'enabled'; }
	catch { return false; }
}

export function resolveGraphicsPriority( { isLinuxDesktop, backend = null, queryQuality = false, savedPriority = null } = {} ) {
	if ( ! isLinuxDesktop ) return 'fps';
	if ( queryQuality || savedPriority === 'quality' ) return 'quality';
	if ( savedPriority === 'fps' ) return 'fps';
	return backend === 'webgpu' ? 'quality' : 'fps';
}

export class App {

	constructor( { worldPackage = null, loadDefaultWorldPackage = null, loadWorldProviders = null, accountClient = null, initialWorldLink = null } = {} ) {

		this.qs = new URLSearchParams( location.search );
		this.renderScaleOverride = renderScaleOverride( this.qs );
		this.fixedSimulationTime = simulationTimeFromSearch( location.search );
		this.worldPackage = worldPackage;
		this.worldExtensionGeneration = 0;
		this.loadDefaultWorldPackage = loadDefaultWorldPackage;
		this.loadWorldProviders = loadWorldProviders;
		this.accountClient = accountClient;
		this.initialWorldLink = initialWorldLink;
		this.hostedQueries = new WeakMap();
		this.localWorldExperience = worldPackage?.source?.experience || null;
		const platform = navigator.userAgentData?.platform || navigator.platform || '';
		this.isLinuxDesktop = /linux/i.test( platform ) && ! /android/i.test( navigator.userAgent );
		const savedGraphicsPriority = readGraphicsPriority();
		this.savedGraphicsPriority = savedGraphicsPriority;
		this.graphicsPriority = resolveGraphicsPriority( { isLinuxDesktop: this.isLinuxDesktop, queryQuality: this.qs.has( 'quality' ), savedPriority: savedGraphicsPriority } );
		this.desktopAdaptiveScale = this.isLinuxDesktop && this.graphicsPriority === 'fps';
		// Keep the Linux canvas slightly below the display resolution so full-screen post passes
		// (temporal upscale, haze, bloom and grading) do not remain full cost when the scene scale drops.
		this.desktopCanvasScale = this.desktopAdaptiveScale ? 0.7 : 1;
		// Leave some GPU time for the desktop compositor once the game can sustain the accepted rate.
		this.desktopFrameRateLimit = this.desktopAdaptiveScale ? 24 : 0;
		// The temporal resolve is a measured GPU cost on Linux; keep the full temporal path on Android.
		this.desktopAntiAliasingMode = this.desktopAdaptiveScale ? 'none' : null;
		// Water refraction redraws the submerged scene every frame; it can use fewer pixels on Linux.
		this.desktopRefractionScale = this.desktopAdaptiveScale ? 0.35 : 0.5;
		// ?scale is a deliberate override, useful for profiling and manual quality selection.
		this.autoScale = this.desktopAdaptiveScale && ! this.qs.has( 'scale' );
		this._scaleBelowTarget = 0;
		this._scaleAboveTarget = 0;
		this.remoteWorlds = new Map();
		this.portalPreparations = new Map();
		this.portalViewId = null;
		this.activeHostedWorldId = null;
		this.worldExtensionFrameSequence = 0;
		this.worldBackgroundLoads = new Map();
		this.worldStreamState = new Map();
		this.worldTimeOfDayValues = new Map();
		this.localAmbientAudioPromise = null;
		this.localAmbientAudio = null;
		this.localAmbientAudioFailed = false;
		this.portalPreviousPosition = null;
		this.settings = {
			timeOfDay: 16.2,
			sunAzimuth: 0, // degrees: turns the sun's daily path about the vertical
			timeSpeed: 0, // hours per real second
			exposure: 0.55,
			renderScale: this.renderScaleOverride ?? 1, // Start at full resolution; adaptive detail is the first response to sustained load.
			shareWorldAssets: readVisitorCacheSharingPreference(),
		};
		this.renderLoadLOD = new RenderLoadLOD();
		this.renderLoadWarmup = 0;
		this.configureGraphicsPriority();
	}

	dispatchWorldActivated( experience, extensions, worldId, context ) {

		if ( ! extensions ) return;
		const generation = ++ this.worldExtensionGeneration;
		this.worldExtensionFrameSequence = 0;
		const isCurrent = () => this.worldExtensionGeneration === generation && this.isCurrentWorldExtensions( extensions );
		void dispatchWorldBehaviorExtensionEvent( experience, extensions, { type: WORLD_EXTENSION_EVENT_ACTIVATED, worldId }, { ...context, app: this, worldId, isCurrent } ).catch( error => console.error( 'World JavaScript extension event failed:', error ) );

	}

	isCurrentWorldExtensions( extensions ) {

		return this.localWorldExtensions === extensions || this.activeHostedExtensions === extensions || this.webglFallback?.activeWorldExtensions === extensions;

	}

	dispatchWorldFrameEvent( experience, extensions, worldId, dt, simulationTime, player, context = {} ) {

		if ( ! extensions?.subscribes?.( WORLD_EXTENSION_EVENT_FRAME ) ) return;
		const generation = this.worldExtensionGeneration;
		const vector = value => value && [ value.x, value.y, value.z ].every( Number.isFinite ) ? [ value.x, value.y, value.z ] : null;
		const event = {
			type: WORLD_EXTENSION_EVENT_FRAME,
			worldId,
			sequence: ++ this.worldExtensionFrameSequence,
			simulationTime: Number.isFinite( simulationTime ) ? simulationTime : 0,
			dt: Number.isFinite( dt ) ? Math.max( 0, Math.min( dt, 0.1 ) ) : 0,
			avatar: player ? {
				position: vector( player.position ),
				velocity: vector( player.velocity ),
				yaw: Number.isFinite( player.yaw ) ? player.yaw : 0,
				pitch: Number.isFinite( player.pitch ) ? player.pitch : 0,
				mode: typeof player.mode === 'string' ? player.mode : 'walk',
				grounded: player.grounded === true,
				avatarProfileId: typeof player.avatarProfileId === 'string' ? player.avatarProfileId : null,
				vehicleType: typeof player.vehicleType === 'string' ? player.vehicleType : null,
			} : null,
		};
		const isCurrent = () => this.worldExtensionGeneration === generation && this.isCurrentWorldExtensions( extensions );
		dispatchLatestWorldBehaviorExtensionEvent( experience, extensions, event, { ...context, app: this, worldId, isCurrent } );

	}

	configureGraphicsPriority( persist = false ) {

		const fpsMode = this.isLinuxDesktop && this.graphicsPriority === 'fps';
		this.desktopAdaptiveScale = fpsMode;
		this.desktopCanvasScale = fpsMode ? 0.7 : 1;
		this.desktopFrameRateLimit = fpsMode ? 24 : 0;
		this.desktopAntiAliasingMode = fpsMode ? 'none' : null;
		this.desktopRefractionScale = fpsMode ? 0.35 : 0.5;
		this.autoScale = fpsMode && ! this.qs.has( 'scale' );
		if ( this.settings ) this.settings.renderScale = this.renderScaleOverride ?? 1;
		if ( persist && this.isLinuxDesktop ) saveGraphicsPriority( this.graphicsPriority );

		if ( this.engine ) this.engine.setFrameRateLimit( this.desktopFrameRateLimit );
		if ( this.settings && this.engine && this.post ) this.setRenderScale( this.settings.renderScale );
		if ( this.post ) this.post.aaMode = fpsMode ? 'none' : 'taa';
		if ( this.refraction ) this.refraction.scale = this.desktopRefractionScale;
		if ( this.scene ) this.scene.traverse( ( object ) => {

			for ( const material of Array.isArray( object.material ) ? object.material : [ object.material ] ) {
				if ( material?.isWaterMaterial && material.params?.ssr ) material.params.ssr.value = fpsMode ? 0 : 1;
			}

		} );
		if ( this.renderLoadLOD ) {
			this.renderLoadLOD.bias = 0;
			this.renderLoadLOD.cpuOverload = this.renderLoadLOD.gpuOverload = 0;
			this.renderLoadLOD.cpuHeadroom = this.renderLoadLOD.gpuHeadroom = 0;
		}
		this.renderLoadBias = 0;

	}

	configureGraphicsPriorityForBackend( backend ) {

		const priority = resolveGraphicsPriority( {
			isLinuxDesktop: this.isLinuxDesktop,
			backend,
			queryQuality: this.qs.has( 'quality' ),
			savedPriority: this.savedGraphicsPriority,
		} );
		if ( priority !== this.graphicsPriority ) {
			this.graphicsPriority = priority;
			this.configureGraphicsPriority();
		}

	}

	setGraphicsPriority( priority ) {

		if ( ! this.isLinuxDesktop || ! [ 'fps', 'quality' ].includes( priority ) || priority === this.graphicsPriority ) return;
		this.graphicsPriority = priority;
		this.configureGraphicsPriority( true );

	}

	updateConnectionDiagnosticsProvider() {
		const connector = this.worldConnector;
		const report = connector?.getConnectionDiagnostics?.();
		globalThis.__ui?.setConnectionDiagnosticsProvider?.( report
			? () => this.worldConnector?.getConnectionDiagnostics?.() || null
			: null );
	}

	async init( onProgress = () => {} ) {

		const qs = this.qs;
		const worldLink = this.initialWorldLink || worldLinkFromLocation();
		if ( ! worldLink && ! this.worldPackage ) {
			if ( ! this.loadDefaultWorldPackage ) throw new Error( 'The application entry point must provide a default world package loader for local play' );
			this.worldPackage = await this.loadDefaultWorldPackage();
		}
		if ( ! worldLink && ! this.worldPackage ) {
			this.loadingExperience = null;
			this.loadingTitle = 'Admission required';
			globalThis.__ui?.setLoadingPresentation( this.loadingTitle, this.loadingExperience );
			const error = new Error( 'Open an invite link or enter through an accepted portal to access this world.' );
			error.code = 'WORLD_INVITE_REQUIRED';
			throw error;
		}
		if ( ! worldLink ) await loadWorldPackageProviders( this.worldPackage, this.loadWorldProviders );
		this.localWorldExperience = this.worldPackage?.source?.experience || null;
		this.loadingExperience = worldLink?.localProvider ? null : GENERIC_WORLD_EXPERIENCE;
		this.loadingTitle = worldLink?.localProvider ? 'Connecting to ThruHold' : worldLink ? 'ThruHold' : 'Example Island';
		globalThis.__ui?.setLoadingPresentation( this.loadingTitle, this.loadingExperience );
		if ( worldLink ) {
			this.worldConnector = worldLink.localProvider ? new LocalRegionConnector( { ...worldLink, visitorIdentity: this.accountClient } ) : new WorldConnector( {
				...worldLink, visitorIdentity: this.accountClient, loadWorldProviders: this.loadWorldProviders,
				visitorCacheUploadEnabled: this.settings.shareWorldAssets,
				requestLocalNetworkAccess: globalThis.__ui?.requestLocalNetworkAccess?.bind( globalThis.__ui ),
			} );
			this.updateConnectionDiagnosticsProvider();
			if ( this.worldConnector.inviteTicket && this.accountClient?.signedIn ) {
				this.worldConnector.accountSessionToken = this.accountClient.sessionToken;
				this.worldConnector.inviteIdentityBindingPending = true;
			}
			const routeConnector = this.worldConnector;
			this.worldManifestPromise = routeConnector.getManifest().then( async manifest => {
				if ( ! worldLink.localProvider && manifest.dynamicRegionProvider ) {
					const connector = new LocalRegionConnector( {
						localProvider: 'https://worldd.invalid', localMap: manifest.dynamicRegionProvider.mapPath,
						regionDiagnostics: this.qs.has( 'regionDiagnostics' ), worldId: routeConnector.worldId,
						nodeId: routeConnector.nodeId, gateway: routeConnector.gateway, directory: routeConnector.directory,
						providers: routeConnector.providers, inviteTicket: worldLink.inviteTicket || null,
						identityRequired: routeConnector.identityRequired,
						accountSessionToken: routeConnector.accountSessionToken,
						inviteIdentityBindingPending: routeConnector.inviteIdentityBindingPending,
						contentCapability: routeConnector.contentCapability,
						contentCapabilityExpiresAt: routeConnector.contentCapabilityExpiresAt,
						inviteIdentityAuthenticated: routeConnector.inviteIdentityAuthenticated,
						visitorIdentity: this.accountClient,
						zeroTierNodeId: routeConnector.zeroTierNodeId, zeroTierNetworkId: routeConnector.zeroTierNetworkId,
						zeroTierGateway: routeConnector.zeroTierGateway, zeroTierNodeRecord: routeConnector.zeroTierNodeRecord,
						ownerManifest: manifest, remoteRequest: ( input, options ) => routeConnector.requestRegionProvider( input, options ),
						ownerConnector: routeConnector,
						onConnectionTransfer: ( source, bytes ) => routeConnector.recordConnectionTransfer( source, bytes ),
						onConnectionTransferFailure: ( source, error ) => routeConnector.recordConnectionTransferFailure( source, error ),
						getConnectionDiagnostics: () => routeConnector.getConnectionDiagnostics(),
					} );
					try {
						const dynamicManifest = await connector.getManifest();
						this.worldConnector = connector;
						this.updateConnectionDiagnosticsProvider();
						return { manifest: dynamicManifest };
					} catch ( error ) {
						connector.close();
						routeConnector.close();
						return { error };
					}
				}
				return { manifest };
			}, error => ( { error } ) );
			this.worldManifestPromise.then( ( result ) => {
				if ( result.manifest ) {
					if ( result.manifest.experience ) this.loadingExperience = result.manifest.experience;
					this.loadingTitle = result.manifest.title;
					globalThis.__ui?.setLoadingPresentation( this.loadingTitle, this.loadingExperience );
				}
			} );
		}
		// report a stage, then let the page paint it before the (synchronous) stage work starts
		const progress = async ( p, text, until, stage ) => {

			const status = worldLink?.localProvider && ! this.loadingExperience ? 'Connecting to ThruHold…' : stage ? this.loadingExperience?.stages?.[ stage ] || text : text;
			onProgress( p, status, until );
			if ( typeof requestAnimationFrame === 'function' ) await new Promise( ( r ) => requestAnimationFrame( () => setTimeout( r, 0 ) ) );

		};
		await progress( 0.01, 'Starting shared movement support…' );
		const movementSupportKernel = await loadMovementSupportKernel();
		setMovementSupportKernel( movementSupportKernel );
		if ( movementSupportKernel ) console.info( 'Shared movement support module loaded' );
		else console.warn( 'Shared movement WebAssembly is unavailable; using the JavaScript movement path' );
		if ( worldLink?.localProvider ) {

			await progress( 0.03, 'Starting the graphics backend…', undefined, 'gpu' );
			const engine = this.engine = new Engine( document.getElementById( 'app' ) );
			await engine.init();
			this.backend = engine.backend;
			this.configureGraphicsPriorityForBackend( engine.backend );
			console.info( 'ElseMesh renderer selected:', engine.backend === 'webgpu' ? 'WebGPU' : 'WebGL fallback', engine.fallbackReason || '' );
			if ( engine.backend === 'webgpu' ) return this.initHostedPackageWorld( progress );
			this.hostedColliders = new Colliders();
			this.audio = qs.has( 'noAudio' ) ? null : new SoundScape();
			const { WebGLFallback } = await import( './fallback/WebGLFallback.js' );
			this.webglFallback = new WebGLFallback( this, engine );
			await this.webglFallback.init( onProgress );
			if ( this.audio ) engine.domElement.addEventListener( 'click', () => this.audio.resume(), { passive: true } );
			window.__app = this;
			return this;

		}
		await progress( 0.02, 'Preparing the world runtime…', undefined, 'terrain' );
		// Hosted package collision state belongs to the active world package, not
		// the built-in island's backend-neutral state.
		this.hostedColliders = new Colliders();
		await progress( 0.03, 'Starting the graphics backend…', undefined, 'gpu' );
		const engine = this.engine = new Engine( document.getElementById( 'app' ) );
		await engine.init();
		this.backend = engine.backend;
		console.info( 'ElseMesh renderer selected:', engine.backend === 'webgpu' ? 'WebGPU' : 'WebGL fallback', engine.fallbackReason || '' );
		this.configureGraphicsPriorityForBackend( engine.backend );
		// Hosted WebGPU launches must build only the active package. The built-in
		// island is a world package too; it is not a hidden renderer bootstrap.
		if ( engine.backend === 'webgpu' && worldLink ) return this.initHostedPackageWorld( progress );
		// The WebGL hosted path builds its player and collision state from the
		// active package. Do not instantiate the built-in island for that launch.
		if ( ! worldLink ) {
			this.worldLayout = this.worldPackage.presentation?.layout || null;
			if ( ! this.worldLayout ) throw new Error( 'The default world package must provide its layout' );
		}
		if ( engine.backend !== 'webgl' || ! worldLink ) await this.initializeWorldState();
		if ( engine.backend === 'webgl' ) {

			// WebGL uses the fallback game loop, so it must own the same audio
			// lifecycle as the WebGPU loop. AudioContext creation still waits for
			// the first canvas gesture because of browser autoplay policy.
			this.audio = qs.has( 'noAudio' ) ? null : new SoundScape( { worldLayout: this.worldLayout } );
			const { WebGLFallback } = await import( './fallback/WebGLFallback.js' );
			this.webglFallback = new WebGLFallback( this, engine );
			await this.webglFallback.init( onProgress );
			if ( this.audio ) engine.domElement.addEventListener( 'click', () => this.audio.resume(), { passive: true } );
			window.__app = this;
			return this;

		}
		this.backend = 'webgpu';
		// systems take `renderer` first as in the three.js version: it is the Engine now (GPU access is global)
		const renderer = engine;
		const { scene, camera } = engine;
		// the near clip plane is the lens: it slices the water surface at the waterline (see Underwater)
		camera.near = 0.1;
		camera.updateProjectionMatrix();
		this.renderer = renderer;
		this.scene = scene;
		this.camera = camera;

		this.input = new Input( engine.domElement, { onKeyDown: event => this.handleWorldKeyDown( event ), onKeyUp: event => this.handleWorldKeyUp( event ) } );
		this.fly = new FlyCamera( camera, engine.domElement, this.input );
		this.fly.setPose( new Vector3( 20, 6, - 20 ), Math.PI * 0.9, - 0.12 );

		// ---------------------------------------------------------------- sky
		await progress( 0.04, 'Building the atmosphere…', undefined, 'atmosphere' );
		this.atmosphere = new Atmosphere( renderer );
		this.sky = new Sky( this.atmosphere );
		this.worldEnvironment = worldEnvironmentSettings( this.localWorldExperience );
		if ( this.worldEnvironment.clouds && ! qs.has( 'noClouds' ) ) {

			// sky-pro-webgpu's clouds ("Partly cloudy"); ?oldClouds: the previous ones
			this.clouds = qs.has( 'oldClouds' ) ? new Clouds( renderer, this.atmosphere ) : new SkyProClouds( renderer, this.atmosphere );
			if ( this.clouds.ready ) await this.clouds.ready;
			this.sky.clouds = this.clouds;

		}

		// 3 cascades: 0-10 m (~1 cm texels, fine contact detail), 10-60 m, 60-400 m (rough far shadows);
		// contact-hardening filter sized by the sun's disc on the near cascade. Each cascade's depth range
		// is its light margin (200 m) + its extent, which keeps the depth bias small in metres.
		// Shadows come from the opaque and the late (transparent-pass) layers.
		this.csm = this.shadows = this.createSunShadows();

		this.environment = new Environment( renderer, scene, this.sky );
		// Keep renderer-owned atmosphere/environment roots separate from replaceable world content.
		this._sharedSceneRoots = new Set( scene.children );

		// ---------------------------------------------------------------- island
		await progress( 0.06, 'Shaping the island…', undefined, 'terrain' );
		// the village flattens building pads into the heightmap: build it before any terrain
		// data is derived (shore field, GPU textures, meshes)
		await progress( 0.12, 'Building the village…', undefined, 'village' );
		const createVillage = this.worldPackage?.presentation?.createVillage;
		if ( typeof createVillage !== 'function' ) throw new Error( 'The default world package must provide its village presentation' );
		this.village = await createVillage( { scene, terrain: this.terrainData, colliders: this.colliders, worldLayout: this.worldLayout } );
		this.worldVillageMaterialContext = { materials: this.village.materials, textures: this.village.textures };
		this.vegetationEnabled = ! qs.has( 'noVeg' );
		if ( this.vegetationEnabled ) {

			await progress( 0.14, 'Planting the island…', undefined, 'vegetation' );
			const createVegetation = this.worldPackage?.presentation?.createVegetation;
			if ( typeof createVegetation !== 'function' ) throw new Error( 'The default world package must provide its vegetation renderer' );
			this.vegetation = await createVegetation( { scene, terrain: this.terrainData, village: this.village, worldLayout: this.worldLayout } );
			useStaticVelocity( this.vegetation.group );

		}

		await progress( 0.19, 'Rolling in the swell…', undefined, 'ocean' );
		const terrainComponent = this.worldPackage?.source?.components?.find( component => component.type === 'elsemesh.terrain-surface/1' );
		const terrainSurfaceProfile = normalizeTerrainSurfaceProfile( terrainComponent?.data?.surfaceProfile ?? { swellDirection: [ this.worldLayout.swellDir.x, this.worldLayout.swellDir.y ] } );
		this.shoreField = computeShoreField( this.terrainData, { res: 512, swellDir: terrainSurfaceProfile.swellDirection } );
		this.terrainGPU = new TerrainGPU( this.terrainData, this.shoreField );
		// terrain and rocks apply the heightfield sun shadow (long hill shadows) in their own lighting
		this.terrain = new Terrain( { scene, terrainData: this.terrainData, terrainGPU: this.terrainGPU, surfaceProfile: terrainSurfaceProfile, renderer } );
		if ( this.vegetationEnabled ) await this.installLocalGroundCoverComponent( scene );
		const createRocks = this.worldPackage?.presentation?.createRocks;
		if ( typeof createRocks !== 'function' ) throw new Error( 'The default world package must provide its rock presentation' );
		this.rocks = await createRocks( { scene, terrain: this.terrain, worldLayout: this.worldLayout, village: this.village, colliders: this.colliders } );
		// driftwood (CC0 photoscans), wrack, pebbles and village clutter
		const createDebris = this.worldPackage?.presentation?.createDebris;
		if ( typeof createDebris !== 'function' ) throw new Error( 'The default world package must provide its debris placement provider' );
		this.debris = await createDebris( { scene, terrain: this.terrain, village: this.village, vegetation: this.vegetation, rocks: this.rocks, colliders: this.colliders, worldLayout: this.worldLayout } );
		// these apply the heightfield sun shadow in their own lighting model (see UnderwaterLighting)
		this.terrain.mesh.material.appliesHillShadow = true;

		await progress( 0.23, 'Growing the reef…', undefined, 'reef' );
		const createReef = this.worldPackage?.presentation?.createReef;
		if ( typeof createReef !== 'function' ) throw new Error( 'The default world package must provide its reef presentation' );
		this.reef = await createReef( { scene, terrain: this.terrainData, shoreField: this.shoreField, worldLayout: this.worldLayout } );

		const createBoatModel = this.worldPackage?.presentation?.createBoatModel;
		if ( typeof createBoatModel !== 'function' ) throw new Error( 'The default world package must provide its boat model' );
		this.boat = await createBoatModel();
		scene.add( this.boat.group );
		this.boat.group.position.copy( this.worldLayout.boatDock.position );
		this.boat.group.rotation.y = this.worldLayout.boatDock.heading;

		// ---------------------------------------------------------------- ocean
		await progress( 0.3, 'Simulating the ocean…', undefined, 'simulation' );
		this.fft = new OceanFFT( renderer );
		this.foamTexture = createFoamTexture( renderer );
		this.oceanLOD = new CDLOD( { gridSize: Number( qs.get( 'G' ) || 32 ), leafSize: 8, levels: 12, minY: - 25, maxY: 25 } );
		this.surface = new WaterSurface( { fft: this.fft, cdlod: this.oceanLOD, foamTexture: this.foamTexture } );
		this.surface.terrain = this.terrainGPU;
		this.seaDetail = new SeaDetail();
		this.surface.detail = this.seaDetail;
		this.shore = new ShoreWaves( this.terrainGPU );
		this.surface.shore = this.shore;
		this.caustics = qs.has( 'noCaustics' ) ? null : new Caustics( renderer, this.fft );
		if ( this.caustics ) this.caustics.detail = this.seaDetail;

		if ( ! qs.has( 'noSim' ) ) {

			this.shoreSim = new ShoreSim( renderer, { terrainGPU: this.terrainGPU, shore: this.shore } );
			this.surface.shoreSim = this.shoreSim;
			this.terrain.wetness = terrainWetnessFor( this.shoreSim );
			this.terrain.finalizeMaterial();
			// surf-zone foam look (whitewater, lace) used by the water shader
			this.surfFoam = new SurfFoam( { shoreSim: this.shoreSim } );
			this.surface.foamShading = ( args ) => this.surfFoam.shading( args );

		}

		// how much of the underwater lighting each group needs (sampler budget, see UnderwaterLighting)
		const underwaterMode = ( root, m ) => root && root.traverse( ( o ) => {

			if ( o.material ) for ( const mat of Array.isArray( o.material ) ? o.material : [ o.material ] ) mat.underwaterLighting = m;

		} );
		underwaterMode( this.village.group, 'lite' );
		underwaterMode( this.boat.group, 'lite' );
		if ( this.vegetation ) underwaterMode( this.vegetation.group, 'none' );

		this.underwaterLighting = installUnderwaterLighting( {
			fft: this.fft, caustics: this.caustics, clouds: this.clouds, terrain: this.terrainGPU,
			shore: this.shore, surface: this.surface, shoreSim: this.shoreSim,
		} );
		this.baseUnderwaterLighting = this.underwaterLighting;

		// sunlight bounced off the ground (one diffuse bounce, re-baked with the terrain sun shadow)
		this.baseGroundBounce = installGroundBounce( { terrain: this.terrainGPU, clouds: this.clouds } );
		this.sceneRenderer = new SceneRenderer( engine.meshRenderer, scene, camera );
		// the water's refraction source: the scene below the water only, half resolution
		this.refraction = new RefractionPass( { meshRenderer: engine.meshRenderer, scene, camera, sceneRenderer: this.sceneRenderer, scale: this.desktopRefractionScale } );
		this.sceneRenderer.onBeforeWater = () => this.refraction.render( G.seaLevel.value );
		if ( this.worldEnvironment.sky && this.sky.background ) this.sceneRenderer.background = this.sky.background;
		this.portalView = new WorldPortalView( { scene, meshRenderer: engine.meshRenderer, sceneRenderer: this.sceneRenderer, camera } );
		// lanterns, lamp posts, path lights, lit windows, the boat's cabin / navigation lights and the
		// flashlight (L): nearest few packed into one small uniform array each frame
		this.localLights = new LocalLights();
		const worldComponents = this.worldPackage?.source?.components || [];
		this.localLights.setWorldComponents( worldComponents );
		const vehicleObjectId = worldVehicleObjectId( worldComponents );
		if ( vehicleObjectId ) this.localLights.setWorldObjectRoot( vehicleObjectId, this.boat.group );
		// rough, large or heavily overdrawn surfaces (ground, rocks, debris, foliage) take the local
		// lights as Lambert only; the village, pier and boat get the full BRDF (glints on wet wood, metal)
		for ( const root of [ this.terrain.mesh, this.rocks.group, this.debris && this.debris.group, this.vegetation && this.vegetation.group ] ) if ( root ) root.traverse( ( o ) => {

			if ( o.material ) for ( const m of Array.isArray( o.material ) ? o.material : [ o.material ] ) m.localLightsCheap = true;

		} );
		// the sea is not drawn inside the boat (its hull volume masks the surface)
		this.sceneRenderer.addHullMask( this.boat.createHullVolumeGeometry(), this.boat.group );
		this.waterMaterial = new WaterMaterial( {
			surface: this.surface, sky: this.sky, sceneCopy: this.sceneRenderer.opaqueCopy, sceneDepthHalf: this.sceneRenderer.opaqueDepthHalf.texture, refraction: this.refraction,
			hullMask: this.sceneRenderer.hullMaskRT.texture, hullMaskActive: this.sceneRenderer.hullMaskActive,
		} );
		if ( this.desktopAdaptiveScale ) this.waterMaterial.params.ssr.value = 0;
		this.waterMaterial.clouds = this.clouds;
		this.ocean = new Mesh( this.oceanLOD.geometry, this.waterMaterial );
		this.ocean.frustumCulled = false;
		this.ocean.receiveShadow = true;
		this.ocean.layers.set( LAYERS.WATER );
		// Thin alpha-tested meshes (nets, cloth, wire traps) are drawn in the late pass: the screen-space
		// AO and the refraction copy only see the opaque pass, so they neither smear dark AO halos over
		// what is behind them nor receive the noisy AO of their own strands. The boat's window glass is
		// blended: in the late pass it goes over the water seen through it (drawn earlier it would be
		// painted over by the water).
		this.scene.traverse( ( o ) => {

			if ( o.isMesh && ( o.name === 'village_fabric' || o.name === 'village_nets' || o.name === 'boat-trap' || o.name === 'boat-glass' ) ) o.layers.set( LAYERS.TRANSPARENT );

		} );
		// Terrain and water place their vertices in the vertex shader (CDLOD), so three's default motion
		// vectors (previous frame = raw grid position) are garbage there. Both are still in the world or
		// nearly so: camera-only reprojection of the real world position is what the temporal resolve needs.
		// ( the water material writes its own velocity + waterline mask outputs )
		useStaticVelocity( this.terrain.mesh );
		useStaticVelocity( this.rocks.group );
		scene.add( this.ocean );

		this.query = new WaterQuery( renderer, this.surface );
		// Hosted boats use the same FFT swell but a terrain-free query surface. This keeps boat
		// hydrostatics independent of the hidden procedural island's shore and wake fields.
		this.hostedWaterSurface = new WaterSurface( { fft: this.fft, cdlod: this.oceanLOD, foamTexture: this.foamTexture } );
		this.hostedQuery = new WaterQuery( renderer, this.hostedWaterSurface );
		this.hostedPlayerSlot = this.hostedQuery.allocate( 'player', 1 );

		this.marineSnow = new MarineSnow( { fft: this.fft, query: this.query } );
		scene.add( this.marineSnow.mesh );

		// ---- surf: plunging lips along the beach + spray particles (the breakers emit on the GPU;
		// spray.emit() / emitAlongPoints() for boat bow spray and splashes)
		this.spray = new Spray( renderer, { query: this.query, terrain: this.terrainGPU, sceneCopy: this.sceneRenderer.opaqueCopy, clouds: this.clouds } );
		scene.add( this.spray.mesh );
		const oceanComponent = this.worldPackage.source.components.find( component => worldComponentDescriptor( component.type )?.worldOcean );
		let oceanRuntime = null;
		if ( oceanComponent ) {
			const connector = createBundledWorldAssetConnector( this.worldPackage.source, this.worldPackage.assets?.assetURLs );
			const assets = await loadWorldComponentAssets( [ oceanComponent ], this.worldPackage.assets?.assetURLs );
			for ( const [ assetID, bytes ] of assets ) connector.assets.set( assetID, bytes );
			const adapter = worldComponentBackendAdapter( this.backend, oceanComponent.type );
			if ( ! adapter ) throw new Error( `No ${this.backend} presenter is registered for world-ocean component ${oceanComponent.type}` );
			const result = await adapter( { app: this, root: scene, connector, installed: [], builtin: true }, oceanComponent );
			oceanRuntime = result?.runtime || null;
		}
		this.builtinOceanRuntime = oceanRuntime;
		this.breakers = oceanRuntime?.breakerStations ? new Breakers( renderer, {
			surface: this.surface, shore: this.shore, stations: oceanRuntime.breakerStations, sky: this.sky,
			spray: this.spray, clouds: this.clouds,
		} ) : null;
		if ( this.breakers ) scene.add( this.breakers.mesh );
		// dust, pollen, salt aerosol, seed fluff and gnats drifting around the camera
		this.airMotes = new AirMotes( { terrain: this.terrainGPU, clouds: this.clouds, csm: this.csm, reversedDepth: true } );
		scene.add( this.airMotes.mesh );
		this.boatCtl = new BoatController( { design: this.boat.design, query: this.query, terrain: this.terrainData, colliders: this.colliders, initialPosition: this.worldLayout.boatDock.position, initialHeading: this.worldLayout.boatDock.heading } );
		// Player interaction uses the controller for physics and this presentation model for
		// boarding, helm, and exit anchors.
		this.boatCtl.model = this.boat;
		this.boatSpray = new BoatSpray( { boat: this.boatCtl, spray: this.spray } );
		// humpback cruising the deep water around the island (model fetched from public/models/whale)
		const createWhale = this.worldPackage.presentation?.createWhale;
		if ( typeof createWhale !== 'function' ) throw new Error( 'The default world package must provide its whale presentation' );
		this.whale = await createWhale( {
			scene, terrain: this.terrainData, query: this.query, spray: this.spray,
			profile: this.worldPackage.presentation.whaleProfile,
			createBrain: worldComponentDescriptor( 'elsemesh.humpback-whale/1' )?.createSimulation,
		} );
		try {

			await this.whale.load();
		} catch ( e ) {

			console.warn( 'whale model failed to load', e );
			this.whale = null;

		}
		this.worldPackage?.presentation?.connectRuntimeComponents?.( {
			reef: this.reef,
			ocean: this.fft,
			spray: this.spray,
			marineCreature: this.whale,
		} );

		// interactive wake around the boat (Kelvin pattern, bow/stern waves, prop wash foam)
		this.wake = new WakeSim( renderer, { terrainGPU: this.terrainGPU, boat: this.boatCtl, colliders: this.colliders } );
		this.surface.wake = this.wake;
		replaceWorldSourceCollisions( this.worldPackage.source, this.colliders );
		this.player = new Player( { camera, input: this.input, terrain: this.terrainData, colliders: this.colliders, query: this.query, boat: this.boatCtl, reef: this.reef, worldLayout: this.worldLayout } );
		this.player.setWorldRules( this.worldPackage.source.rules, movementProfileSelection( this.worldPackage.source, avatarProfileId( loadAppearance() ) ) );
		this.localPlayerEnvironment = { terrain: this.player.terrain, colliders: this.player.colliders, query: this.player.query, slot: this.player.slot, reef: this.player.reef, boat: this.player.boat, hostedSeaLevel: null };
		// birds, beach crabs, sanderlings (after spray / query / boat, which they use)
		this.wildlife = await this.worldPackage.presentation?.createWildlife?.( {
			scene, renderer, terrain: this.terrainData, terrainGPU: this.terrainGPU, shore: this.shore,
			village: this.village, colliders: this.colliders, vegetation: this.vegetation, boat: this.boatCtl, boatModel: this.boat,
			query: this.query, spray: this.spray, csm: this.csm,
		} ) || null;
		this.freeCam = qs.has( 'fly' );

		// ---------------------------------------------------------------- post
		await progress( 0.34, 'Preparing the shaders…', undefined, 'shaders' );
		this.underwater = new Underwater( {
			depthTexture: this.sceneRenderer.sceneRT.depthTexture, maskTexture: this.sceneRenderer.waterMaskTexture,
			query: this.query, caustics: this.caustics, fft: this.fft,
		} );
		// the camera's height above the water in the same frame (GPU query): decides the side the surface
		// is seen from where the triangle facing can't be trusted
		this.waterMaterial.cameraWaterHeightNode = this.query.cameraState().x;
		// aerial perspective, marine haze and volumetric sun shafts (post)
		this.haze = qs.has( 'noHaze' ) ? null : new AirHaze( {
			depthTexture: this.sceneRenderer.sceneRT.depthTexture, underwater: this.underwater, atmosphere: this.atmosphere,
			sky: this.sky, clouds: this.clouds, terrain: this.terrainGPU, csm: this.csm,
		} );
		this.post = new PostFX( renderer, { sceneRenderer: this.sceneRenderer, camera, underwater: this.underwater, clouds: this.clouds, sunDir: this.atmosphere.sunDir, haze: this.haze, autoExposure: autoExposureEnabled( qs ) } );
		if ( this.desktopAntiAliasingMode ) this.post.aaMode = this.desktopAntiAliasingMode;
		G.exposure.value = this.settings.exposure;
		this.setRenderScale( this.settings.renderScale );

		// ---------------------------------------------------------------- audio
		// recorded field recordings (public/audio, credits in public/audio/CREDITS.md); ?noAudio turns it off
		this.audio = qs.has( 'noAudio' ) ? null : new SoundScape( { worldLayout: this.worldLayout } );
		this.player.audio = this.audio;
		// World gameplay is installed from the active world's declared behaviors.
		this.worldGames = new Map();
		this.game = null;
		this.localWorldExtensions = ! worldLink ? createWorldBehaviorExtensions( this.localWorldExperience, this.worldPackage.assets.extensionModules ) : null;
		if ( ! worldLink ) {
			dispatchWorldBehaviorHooks( this.localWorldExperience, 'onBuiltinWorldActivated', { app: this, mode: 'builtin', worldId: 'elsemesh:local', extensions: this.localWorldExtensions } );
			this.dispatchWorldActivated( this.localWorldExperience, this.localWorldExtensions, 'elsemesh:local', { mode: 'builtin' } );
		}
		this.boatCtl.onSlam = ( s ) => this.audio && this.audio.hullSlap( s );
		engine.domElement.addEventListener( 'click', () => {

			if ( window.__ui && window.__ui.isPointerOverUI ) return;
			this.input.requestLock();
			if ( this.audio ) this.audio.resume();

		} );

		this.profiler = new Profiler( renderer );
		this.frameWorkMeter = new FrameWorkMeter();
		this.profiler.track( 'fft rows', this.fft.rowKernel );
		this.profiler.track( 'fft columns', this.fft.columnKernel );
		this.profiler.track( 'sky view', this.atmosphere.skyViewKernel );

		this.updateSun();
		if ( worldLink ) {

			await progress( 0.33, 'Connecting to ThruHold…', undefined, 'world' );
			this.proceduralWorldRoot = new Group();
			this.proceduralWorldRoot.name = 'procedural-example-world';
			for ( const child of scene.children.slice() ) if ( ! this._sharedSceneRoots.has( child ) ) this.proceduralWorldRoot.add( child );
			scene.add( this.proceduralWorldRoot );
			const connector = this.worldConnector;
			if ( connector.localOnly ) this.proceduralWorldRoot.visible = false;
			const manifestResult = await this.worldManifestPromise;
			if ( manifestResult.error ) throw manifestResult.error;
			connector.setStartupPhase?.( 'entry-selection' );
			const entrySelection = await chooseWorldAdmission( connector.manifest );
			const entryAppearance = selectedWorldAppearance( entrySelection, connector.manifest );
			this.player.setWorldRules( connector.manifest.rules, movementProfileSelection( connector.manifest, avatarProfileId( entryAppearance ) ) );
			G.seaLevel.value = worldSeaLevel( connector.manifest.rules ) ?? 0;
			const spawn = worldEntryPointPose( entrySelection ) || worldSpawnPose( connector.manifest );
			this.camera.position.set( ...spawn.position );
			this.player.yaw = spawn.yaw;
			this.player.pitch = spawn.pitch;
			this.camera.quaternion.setFromEuler( new Euler( spawn.pitch, spawn.yaw, 0, 'YXZ' ) );
			let admissionSession;
			if ( connector.presenceEnabled ) {
				connector.setStartupPhase?.( 'presence-admission' );
				admissionSession = new WorldPresenceSession( { connector, parent: scene, appearance: entryAppearance, avatarOptionId: entrySelection?.avatarOptionId || '', entryPointId: entrySelection?.id || '', onDoorStates: createWorldDoorAudioObserver( this.audio, connector ) } );
				this.pendingWorldPresenceSession = admissionSession;
				try {
					const admitted = await admissionSession.admitAtSpawn( spawn );
					admissionSession.startBootstrapHeartbeat();
					this.player.setHostedWorldPose( new Vector3( admitted.position[ 0 ], admitted.position[ 1 ] + 1.62, admitted.position[ 2 ] ), spawn.yaw, spawn.pitch );
					this.camera.position.copy( this.player.camera.position );
					window.addEventListener( 'pagehide', () => admissionSession.dispose(), { once: true } );
				} catch ( error ) {
					admissionSession.dispose();
					this.pendingWorldPresenceSession = null;
					throw new Error( `Unable to enter this ThruHold: ${error.message}` );
				}
			}
			const selectedObjects = connector.dynamicRegions
				? selectLocalRegionStartupObjects( connector, connector.manifest, this.camera, spawn )
				: selectWorldObjectsForView( connector.manifest, this.camera, { nearbyDistance: 0, maxPriority: 'background', maxDistance: 500 } );
			const candidateInitialObjects = connector.dynamicRegions
				? selectLocalRegionEntryObjects( connector, connector.manifest, selectedObjects, this.camera )
				: selectedObjects;
			const packageSelection = connector.assetSelection;
			const selectedObjectIDs = packageSelection ? new Set( packageSelection.objectIds ) : null;
			const selectedComponentIDs = packageSelection ? new Set( packageSelection.componentIds ) : null;
			const selectedAssetIDs = packageSelection ? new Set( packageSelection.assets.map( item => item.assetId ) ) : null;
			const initialObjects = selectedObjectIDs ? candidateInitialObjects.filter( object => selectedObjectIDs.has( object.id ) ) : candidateInitialObjects;
			const initialComponents = selectWorldEntryComponentsForConnectorView( connector, connector.manifest, this.camera, {
				nearbyDistance: 0,
				maxDistance: connector.dynamicRegions ? localRegionStartupDistanceMeters( connector ) : 500,
				maxPriority: 'background',
			} ).filter( ( component ) => ( this.vegetationEnabled || ! isVegetationWorldComponent( component ) ) && ( ! selectedComponentIDs || selectedComponentIDs.has( component.id ) ) );
			const initialObjectIDs = new Set( initialObjects.map( ( object ) => object.id ) );
			if ( ! connector.dynamicRegions ) for ( const objectID of connector.initialRegionCellObjectIDs || [] ) initialObjectIDs.add( objectID );
			if ( ! connector.dynamicRegions ) {
				for ( const objectID of worldSpawnCollisionObjectIDs( connector.manifest, spawn, connector.manifest.rules.spawnRadius, connector.manifest.rules.playerCapsule ) ) initialObjectIDs.add( objectID );
			}
			if ( selectedObjectIDs ) for ( const objectID of initialObjectIDs ) if ( ! selectedObjectIDs.has( objectID ) ) initialObjectIDs.delete( objectID );
			const initialComponentIDs = new Set( initialComponents.map( ( component ) => component.id ) );
			const initialAssetIDs = new Set( connector.manifest.objects.filter( ( object ) => initialObjectIDs.has( object.id ) && object.assetId ).map( ( object ) => object.assetId ) );
			for ( const component of initialComponents ) for ( const id of componentAssetIDs( component ) ) initialAssetIDs.add( id );
			for ( const extension of connector.manifest.experience?.extensions || [] ) initialAssetIDs.add( extension.assetId );
			if ( selectedAssetIDs ) for ( const assetID of initialAssetIDs ) if ( ! selectedAssetIDs.has( assetID ) ) initialAssetIDs.delete( assetID );
			const progressiveAssets = new Map();
			const initialViewPriorityByAsset = worldViewPriorityByAsset( initialObjects, initialComponents, this.camera );
			const visibleAssets = await connector.preload( {
				through: 'background', assetIDs: initialAssetIDs, position: connector.dynamicRegions ? this.camera.position.toArray() : undefined,
				viewPriorityByAsset: initialViewPriorityByAsset,
				onProgress: ( done, total ) => globalThis.__ui?.setLoadingDetail( done, total, 'Loading visible world assets…' ),
				onAsset: connector.dynamicRegions ? ( assetId, _bytes, progressive ) => { if ( progressive ) progressiveAssets.set( assetId, progressive ); } : undefined,
			} );
			this.linkedWorldRoot = await loadWorldPackage( connector, { assets: visibleAssets, objectIDs: initialObjectIDs, materialContext: this.worldVillageMaterialContext, progressiveAssets } );
			this.linkedWorldRoot.userData.worldPackage.coarseCoverageReady = false;
			registerWorldPackageCollisions( this.linkedWorldRoot, this.hostedColliders );
			await this.installWorldComponents( this.linkedWorldRoot, connector, initialComponentIDs );
			await this.waitForWorldCoarseCoverage( connector, this.linkedWorldRoot );
			registerWorldPackageCollisions( this.linkedWorldRoot, this.hostedColliders );
			this.prepareHostedWorld( connector );
			this.player.setHostedWorldPose( this.camera.position, this.player.yaw, this.player.pitch );
			try {
				if ( connector.presenceEnabled ) {
					const admittedPosition = admissionSession?.lastAcceptedPose?.position;
					if ( ! admittedPosition ) throw new Error( 'Owner admission did not establish a hosted player pose' );
					const admittedSpawn = { ...spawn, position: [ admittedPosition[ 0 ], admittedPosition[ 1 ] + PLAYER_EYE_HEIGHT, admittedPosition[ 2 ] ] };
					if ( ! worldSpawnCandidates( admittedSpawn, 0, this.hostedColliders, { playerCapsule: connector.manifest.rules.playerCapsule } ).length ) throw new Error( 'The server-selected player spawn is obstructed by loaded collision; entry is blocked' );
					admissionSession.stopBootstrapHeartbeat();
					this.player.setHostedWorldPose( new Vector3( admittedPosition[ 0 ], admittedPosition[ 1 ] + 1.62, admittedPosition[ 2 ] ), this.player.yaw, this.player.pitch );
					this.camera.position.copy( this.player.camera.position );
				}
			} catch ( error ) {
				admissionSession?.dispose();
				unregisterWorldPackageCollisions( this.linkedWorldRoot, this.hostedColliders );
				this.disposeUncommittedWorldComponents( this.linkedWorldRoot );
				connector.close();
				throw new Error( `Unable to enter this ThruHold: ${error.message}` );
			}
			this.linkedWorldRoot.name = `hosted-world:${connector.worldId}`;
			scene.add( this.linkedWorldRoot );
			this.remoteWorlds.set( connector.worldId, { connector, root: this.linkedWorldRoot } );
			this.player.setHostedWorldPose( this.camera.position, this.player.yaw, this.player.pitch );
			this.streamWorldRemainder( connector, this.linkedWorldRoot );
			this.proceduralWorldRoot.visible = false;
			this.remoteWorldActive = true;
			this.activateHostedWorld( this.linkedWorldRoot, connector, admissionSession );
			this.refraction.enabled = false;
			this.portalPreviousPosition = this.camera.position.clone();
			if ( connector.presenceEnabled ) rememberWorldVisit( {
				pageURL: location.href,
				worldId: connector.worldId,
				nodeId: connector.nodeId,
				gateway: connector.gateway,
				providers: connector.providers,
				directory: connector.directory,
				title: connector.manifest.title,
			} );

		}
		installDebugViews( this );
		window.__app = this;
		this.gpu = GPU; // console / test access

		// Remote worlds become playable once their entry set is installed. Full pipeline
		// compilation and warmup continue after start(), so background shader variants do
		// not keep the player behind the loading screen.
		if ( worldLink ) this.deferWorldWarmup = true;
		else {
			await progress( 0.36, 'Compiling shaders…', 0.95, 'compile' );
			await this.precompile();
			await progress( 0.96, 'Warming up…', undefined, 'warmup' );
			for ( let i = 0; i < 2; i ++ ) {
				this.frame( 1 / 60 );
				await GPU.queue.onSubmittedWorkDone();
			}
		}

	}

	async initializeWorldState() {

		const createWorldState = this.worldPackage?.presentation?.createWorldState;
		if ( typeof createWorldState !== 'function' ) throw new Error( 'The default world package must provide its runtime state' );
		this.worldState = await createWorldState( { worldLayout: this.worldLayout } );
		this.terrainData = this.worldState.terrain;
		this.colliders = this.worldState.colliders;

	}

	async initHostedPackageWorld( progress ) {

		const engine = this.engine;
		const diagnosticsConnector = this.worldConnector;
		diagnosticsConnector?.setStartupPhase?.( 'manifest' );
		this.frameWorkMeter = new FrameWorkMeter();
		const { scene, camera } = engine;
		const manifestResult = await this.worldManifestPromise;
		if ( manifestResult.error ) throw manifestResult.error;
		this.worldEnvironment = worldEnvironmentSettings( manifestResult.manifest.experience );
		this.backend = 'webgpu';
		this.hostedPackageWorld = true;
		this.renderer = engine;
		this.scene = scene;
		this.camera = camera;
		this.input = new Input( engine.domElement, { onKeyDown: event => this.handleWorldKeyDown( event ), onKeyUp: event => this.handleWorldKeyUp( event ) } );
		this.fly = new FlyCamera( camera, engine.domElement, this.input );
		this.hostedColliders = new Colliders();
		this.vegetationEnabled = ! this.qs.has( 'noVeg' );
		this.player = new Player( {
			camera, input: this.input, terrain: { heightAt: () => - 1000000 },
			colliders: this.hostedColliders, query: { allocate: () => 0 }, boat: null,
		} );
		await progress( 0.08, 'Preparing the ThruHold lighting…', undefined, 'atmosphere' );
		this.atmosphere = new Atmosphere( engine );
		this.sky = new Sky( this.atmosphere );
		if ( this.worldEnvironment.clouds && ! this.qs.has( 'noClouds' ) ) {
			this.clouds = this.qs.has( 'oldClouds' ) ? new Clouds( engine, this.atmosphere ) : new SkyProClouds( engine, this.atmosphere );
			if ( this.clouds.ready ) await this.clouds.ready;
			this.sky.clouds = this.clouds;
		}
		this.environment = new Environment( engine, scene, this.sky );
		this.updateSun();
		this.csm = this.shadows = this.createSunShadows();
		this.sceneRenderer = new SceneRenderer( engine.meshRenderer, scene, camera );
		// Keep hosted water on the same below-water refraction path as the built-in renderer.
		this.refraction = new RefractionPass( { meshRenderer: engine.meshRenderer, scene, camera, sceneRenderer: this.sceneRenderer, scale: this.desktopRefractionScale } );
		this.sceneRenderer.onBeforeWater = () => this.refraction.render( G.seaLevel.value );
		if ( this.worldEnvironment.sky && this.sky.background ) this.sceneRenderer.background = this.sky.background;
		this.sceneRenderer.clearColor = [ 0.018, 0.022, 0.03, 1 ];
		this.sceneRenderer.setSize( engine.width, engine.height );
		engine.onResize.push( () => this.sceneRenderer.setSize( engine.width, engine.height ) );
		this.portalView = new WorldPortalView( { scene, meshRenderer: engine.meshRenderer, sceneRenderer: this.sceneRenderer, camera } );
		this.localLights = new LocalLights();
		this.fft = new OceanFFT( engine );
		this.caustics = this.qs.has( 'noCaustics' ) ? null : new Caustics( engine, this.fft );
		this.seaDetail = new SeaDetail();
		this.foamTexture = createFoamTexture( engine );
		this.oceanLOD = new CDLOD( { gridSize: Number( this.qs.get( 'G' ) || 32 ), leafSize: 8, levels: 12, minY: -25, maxY: 25 } );
		this.surface = new WaterSurface( { fft: this.fft, cdlod: this.oceanLOD, foamTexture: this.foamTexture } );
		this.surface.detail = this.seaDetail;
		if ( this.caustics ) this.caustics.detail = this.seaDetail;
		this.waterMaterial = new WaterMaterial( {
			surface: this.surface, sky: this.sky, sceneCopy: this.sceneRenderer.opaqueCopy,
			sceneDepthHalf: this.sceneRenderer.opaqueDepthHalf.texture, refraction: this.refraction,
		} );
		this.waterMaterial.clouds = this.clouds;
		this.hostedWaterSurface = this.surface;
		this.hostedQuery = new WaterQuery( engine, this.hostedWaterSurface );
		this.waterMaterial.cameraWaterHeightNode = this.hostedQuery.cameraState().x;
		this.hostedPlayerSlot = this.hostedQuery.allocate( 'player', 1 );
		this.player.query = this.hostedQuery;
		this.player.slot = this.hostedPlayerSlot;
		this.underwater = new Underwater( {
			depthTexture: this.sceneRenderer.sceneRT.depthTexture,
			maskTexture: this.sceneRenderer.waterMaskTexture,
			query: this.hostedQuery, caustics: this.caustics, fft: this.fft,
		} );
		this.haze = this.qs.has( 'noHaze' ) ? null : new AirHaze( {
			depthTexture: this.sceneRenderer.sceneRT.depthTexture, underwater: this.underwater,
			atmosphere: this.atmosphere, sky: this.sky, clouds: this.clouds, csm: this.shadows,
		} );
		this.post = new PostFX( engine, {
			sceneRenderer: this.sceneRenderer, camera, underwater: this.underwater,
			clouds: this.clouds, sunDir: this.atmosphere.sunDir, haze: this.haze,
			autoExposure: autoExposureEnabled( this.qs ),
		} );
		if ( this.desktopAntiAliasingMode ) this.post.aaMode = this.desktopAntiAliasingMode;
		G.exposure.value = this.settings.exposure;
		this.audio = this.qs.has( 'noAudio' ) ? null : new SoundScape();
		this.player.audio = this.audio;
		this.worldGames = new Map();
		this.game = null;
		engine.setRenderScale( this.settings.renderScale );

		await progress( 0.18, 'Connecting to ThruHold…', undefined, 'world' );
		const connector = this.worldConnector;
		G.seaLevel.value = worldSeaLevel( connector.manifest.rules ) ?? 0;
		connector.setStartupPhase?.( 'entry-selection' );
		const entrySelection = await chooseWorldAdmission( connector.manifest );
		const entryAppearance = selectedWorldAppearance( entrySelection, connector.manifest );
		const spawn = worldEntryPointPose( entrySelection ) || worldSpawnPose( connector.manifest );
		this.player.setWorldRules( connector.manifest.rules, movementProfileSelection( connector.manifest, avatarProfileId( entryAppearance ) ) );
		this.camera.position.set( ...spawn.position );
		this.player.yaw = spawn.yaw;
		this.player.pitch = spawn.pitch;
		this.camera.quaternion.setFromEuler( new Euler( spawn.pitch, spawn.yaw, 0, 'YXZ' ) );
		let admissionSession;
		if ( connector.presenceEnabled ) {
			connector.setStartupPhase?.( 'presence-admission' );
			admissionSession = new WorldPresenceSession( { connector, parent: scene, appearance: entryAppearance, avatarOptionId: entrySelection?.avatarOptionId || '', entryPointId: entrySelection?.id || '', onDoorStates: createWorldDoorAudioObserver( this.audio, connector ) } );
			this.pendingWorldPresenceSession = admissionSession;
			try {
				const admitted = await admissionSession.admitAtSpawn( spawn );
				admissionSession.startBootstrapHeartbeat();
				this.player.setHostedWorldPose( new Vector3( admitted.position[ 0 ], admitted.position[ 1 ] + PLAYER_EYE_HEIGHT, admitted.position[ 2 ] ), spawn.yaw, spawn.pitch );
				this.camera.position.copy( this.player.camera.position );
				window.addEventListener( 'pagehide', () => admissionSession.dispose(), { once: true } );
			} catch ( error ) {
				admissionSession.dispose();
				this.pendingWorldPresenceSession = null;
				throw new Error( `Unable to enter this ThruHold: ${error.message}` );
			}
		}
		if ( connector.dynamicRegions ) {
			connector.setStartupPhase?.( 'region-selection' );
			await connector.ensureCellsForView?.( this.player.position, this.player.position );
			await connector.ensureCellsForCamera?.( this.camera, { maxViewDistanceMeters: localRegionStartupDistanceMeters( connector ) } );
		}

		await progress( 0.34, 'Loading visible world assets…', 0.58, 'world' );
		connector.setStartupPhase?.( 'asset-selection' );
		const selectedObjects = connector.dynamicRegions
			? selectLocalRegionStartupObjects( connector, connector.manifest, this.camera, spawn )
			: selectWorldObjectsForView( connector.manifest, this.camera, { nearbyDistance: 0, maxPriority: 'background', maxDistance: 500 } );
		const candidateInitialObjects = connector.dynamicRegions
			? selectLocalRegionEntryObjects( connector, connector.manifest, selectedObjects, this.camera )
			: selectedObjects;
		const packageSelection = connector.assetSelection;
		const selectedObjectIDs = packageSelection ? new Set( packageSelection.objectIds ) : null;
		const selectedComponentIDs = packageSelection ? new Set( packageSelection.componentIds ) : null;
		const selectedAssetIDs = packageSelection ? new Set( packageSelection.assets.map( item => item.assetId ) ) : null;
		const initialObjects = selectedObjectIDs ? candidateInitialObjects.filter( object => selectedObjectIDs.has( object.id ) ) : candidateInitialObjects;
		const initialObjectIDs = new Set( initialObjects.map( object => object.id ) );
		if ( ! connector.dynamicRegions ) for ( const objectID of connector.initialRegionCellObjectIDs || [] ) initialObjectIDs.add( objectID );
		if ( ! connector.dynamicRegions ) {
			for ( const objectID of worldSpawnCollisionObjectIDs( connector.manifest, spawn, connector.manifest.rules.spawnRadius, connector.manifest.rules.playerCapsule ) ) initialObjectIDs.add( objectID );
		}
		if ( selectedObjectIDs ) for ( const objectID of initialObjectIDs ) if ( ! selectedObjectIDs.has( objectID ) ) initialObjectIDs.delete( objectID );
		const assetIDs = new Set( connector.manifest.objects.filter( object => initialObjectIDs.has( object.id ) && object.assetId ).map( object => object.assetId ) );
		const initialComponents = selectWorldEntryComponentsForConnectorView( connector, connector.manifest, this.camera, {
			nearbyDistance: 0,
			maxDistance: connector.dynamicRegions ? localRegionStartupDistanceMeters( connector ) : 500,
			maxPriority: 'background',
		} ).filter( component => ! selectedComponentIDs || selectedComponentIDs.has( component.id ) );
		const initialComponentIDs = new Set( initialComponents.map( component => component.id ) );
		const retainAssetIDs = new Set();
		for ( const component of initialComponents ) {
			for ( const id of componentAssetIDs( component ) ) {
				assetIDs.add( id );
				retainAssetIDs.add( id );
			}
		}
		for ( const extension of connector.manifest.experience?.extensions || [] ) {
			assetIDs.add( extension.assetId );
			retainAssetIDs.add( extension.assetId );
		}
		if ( selectedAssetIDs ) {
			for ( const assetID of assetIDs ) if ( ! selectedAssetIDs.has( assetID ) ) assetIDs.delete( assetID );
			for ( const assetID of retainAssetIDs ) if ( ! selectedAssetIDs.has( assetID ) ) retainAssetIDs.delete( assetID );
		}
		const initialViewPriorityByAsset = worldViewPriorityByAsset( initialObjects, initialComponents, this.camera );
		if ( connector.dynamicRegions ) {
			if ( connector.regionDiagnostics ) console.info( 'ElseMesh local-region startup selection:', JSON.stringify( {
				objects: initialObjectIDs.size,
				assets: assetIDs.size,
				collisionAssets: [ ...assetIDs ].filter( assetId => connector.collisionAssetIDs.has( assetId ) ).length,
				visualAssets: [ ...assetIDs ].filter( assetId => ! connector.collisionAssetIDs.has( assetId ) && connector.regionAssets.has( assetId ) ).length,
				components: initialComponentIDs.size,
			} ) );
			this.linkedWorldRoot = await loadWorldPackage( connector, { assets: new Map(), objectIDs: initialObjectIDs } );
			this.linkedWorldRoot.userData.worldPackage.coarseCoverageReady = false;
			const objectIDsByAsset = new Map();
			for ( const object of initialObjects ) {
				if ( ! object.assetId ) continue;
				const objectIDs = objectIDsByAsset.get( object.assetId ) || new Set();
				objectIDs.add( object.id );
				objectIDsByAsset.set( object.assetId, objectIDs );
			}
			connector.setStartupPhase?.( 'asset-preload' );
			await connector.preload( {
				through: 'background', assetIDs, position: spawn.position, concurrency: 1, retainAssets: false, retainAssetIDs,
				viewPriorityByAsset: initialViewPriorityByAsset,
				onProgress: ( done, total ) => globalThis.__ui?.setLoadingDetail( done, total ),
				onAsset: async ( assetId, bytes, progressive, diagnosticWork ) => {
					const onDiagnosticPhase = phase => connector.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'installing', { phase } );
					onDiagnosticPhase( 'world-package-install' );
					const progressiveTextures = progressive?.textures ? { textures: progressive.textures } : null;
					if ( progressiveTextures ) {
						onDiagnosticPhase( 'progressive-texture-register' );
						setWorldPackageProgressiveAsset( this.linkedWorldRoot, assetId, progressiveTextures );
					}
					const objectIDs = objectIDsByAsset.get( assetId );
					if ( objectIDs ) await appendWorldPackageAssets( connector, this.linkedWorldRoot, new Map( [ [ assetId, bytes ] ] ), { objectIDs, progressiveAsset: progressiveTextures, onDiagnosticPhase } );
				},
			} );
		} else {
			connector.setStartupPhase?.( 'asset-preload' );
			const assets = await connector.preload( { through: 'background', assetIDs, concurrency: 2, viewPriorityByAsset: initialViewPriorityByAsset } );
			connector.setStartupPhase?.( 'package-install' );
			this.linkedWorldRoot = await loadWorldPackage( connector, { assets, objectIDs: initialObjectIDs } );
			this.linkedWorldRoot.userData.worldPackage.coarseCoverageReady = false;
		}
		registerWorldPackageCollisions( this.linkedWorldRoot, this.hostedColliders );
		connector.setStartupPhase?.( 'world-component-install' );
		await this.installWorldComponents( this.linkedWorldRoot, connector, initialComponentIDs );
		await progress( 0.58, 'Loading visible base models…', 0.82, 'world' );
		connector.setStartupPhase?.( 'coarse-coverage' );
		await this.waitForWorldCoarseCoverage( connector, this.linkedWorldRoot, true );
		registerWorldPackageCollisions( this.linkedWorldRoot, this.hostedColliders );
		this.player.hostedCollisionGuard = typeof connector.isCollisionPathReady === 'function'
			? ( from, to ) => connector.isCollisionPathReady( from, to, this.linkedWorldRoot?.userData?.worldPackage )
			: null;
		this.linkedWorldRoot.name = `hosted-world:${connector.worldId}`;
		scene.add( this.linkedWorldRoot );
		this.player.setHostedWorldPose( camera.position, spawn.yaw, spawn.pitch );
		this.worldStreamState = new Map();
		this.worldBackgroundLoads = new Map();
		this.worldConnector = connector;
		this.updateConnectionDiagnosticsProvider();
		this.remoteWorldActive = true;
		this.remoteWorlds.set( connector.worldId, { connector, root: this.linkedWorldRoot } );
		if ( connector.presenceEnabled ) {
			const admittedPosition = admissionSession?.lastAcceptedPose?.position;
			if ( ! admittedPosition ) throw new Error( 'Owner admission did not establish a hosted player pose' );
			const admittedSpawn = { ...spawn, position: [ admittedPosition[ 0 ], admittedPosition[ 1 ] + PLAYER_EYE_HEIGHT, admittedPosition[ 2 ] ] };
			if ( ! worldSpawnCandidates( admittedSpawn, 0, this.hostedColliders, { playerCapsule: connector.manifest.rules.playerCapsule } ).length ) throw new Error( 'The server-selected player spawn is obstructed by loaded collision; entry is blocked' );
			admissionSession.stopBootstrapHeartbeat();
			this.player.setHostedWorldPose( new Vector3( admittedPosition[ 0 ], admittedPosition[ 1 ] + PLAYER_EYE_HEIGHT, admittedPosition[ 2 ] ), this.player.yaw, this.player.pitch );
			this.camera.position.copy( this.player.camera.position );
			if ( connector.localOnly && ! this.player.hostedCollisionGuard?.( this.player.position, this.player.position ) ) throw new Error( 'Collision coverage for the world-authored spawn is incomplete; entry is blocked' );
		}
		this.activateHostedWorld( this.linkedWorldRoot, connector, admissionSession );
		connector.setStartupPhase?.( 'world-activation' );
		this.streamWorldRemainder( connector, this.linkedWorldRoot );
		this.portalPreviousPosition = camera.position.clone();
		this.freeCam = this.qs.has( 'fly' );
		engine.domElement.addEventListener( 'click', () => {
			if ( window.__ui?.isPointerOverUI ) return;
			this.input.requestLock();
			this.audio?.resume();
		}, { passive: true } );
		this.gpu = GPU;
		window.__app = this;
		installDebugViews( this );

		// Build only the pipeline variants touched by the starting view before handing
		// control to the player. Later streamed cells compile asynchronously in the
		// background and become visible when ready.
		await progress( 0.82, 'Preparing the rendered scene…', undefined, 'gpu' );
		GPU.beginFrame();
		this.underwater.updateCamera( camera );
		this.post.beginFrame();
		this.atmosphere.update( 1 / 60, camera.position.y );
		this.environment.update( 1 / 60 );
		this.sceneRenderer.render();
		if ( this.post.flare ) this.post.flare.kernel.dispatch( 1 );
		this.post.render();
		this.post.endFrame();
		GPU.submit();
		await GPU.pipelinesReady();
		await GPU.queue.onSubmittedWorkDone();
		connector.setStartupPhase?.( 'ready' );
		await progress( 0.96, 'Ready to explore…', undefined, 'warmup' );
		return this;

	}

	hostedPackageFrame( dt ) {

		// G.time aliases FrameUniforms.fields.time, so update the simulation clock only once.
		if ( this.fixedSimulationTime === null ) G.time.value += dt;
		else { G.time.value = this.fixedSimulationTime; dt = 0; }
		const t0 = performance.now();
		GPU.beginFrame();
		this.frameWorkMeter?.begin();
		this.updateFPS();
		this.hud?.setStats( { fps: this.fps, frameMs: this.frameMs, cpuMs: this.cpuMs, gpuMs: this.frameWorkMeter?.gpuMilliseconds() } );
		FrameUniforms.fields.frameIndex.value = GPU.frame;
		FrameUniforms.fields.dt.value = dt;
		G.dt.value = dt;
		G.exposure.value = this.settings.exposure;
		this.updateSun();
		this.atmosphere.update( dt, this.camera.position.y );
		this.applyAtmosphereReadback();
		if ( this.clouds ) this.clouds.update( dt, this.camera );
		this.environment.update( dt );
		if ( this.player.hostedSeaLevel !== null ) {
			this.fft.update( dt, this.fixedSimulationTime );
			this.seaDetail.update( dt );
			updateHostedShoreWetness( this.linkedWorldRoot );
			this.hostedQuery.setCamera( this.camera.position.x, this.camera.position.z );
			this.hostedQuery.setPoint( this.player.slot, this.player.position.x, this.player.position.z );
			const hostedBoat = this.activeHostedBoat?.boat?.controller;
			if ( this.player.hostedSeaLevel !== null ) hostedBoat?.queueQueries?.();
			if ( ! this.activeHostedOcean ) this.hostedQuery.update();
			if ( this.player.hostedSeaLevel !== null ) {
				hostedBoat?.update( dt );
				this.player.waterH = this.player.waterHeight();
				this.player.waterMean = this.player.waterMean === null ? this.player.waterH : this.player.waterMean + ( this.player.waterH - this.player.waterMean ) * ( 1 - Math.exp( - dt / 4 ) );
			}
		}
		this.cameraWaterHeight = this.player.hostedSeaLevel === null ? null : this.hostedQuery?.cpuValid && Number.isFinite( this.hostedQuery.cpu[ 0 ] ) ? this.hostedQuery.cpu[ 0 ] : this.player.hostedSeaLevel;
		G.cameraUnderwater.value = this.cameraWaterHeight !== null && this.camera.position.y < this.cameraWaterHeight - LENS_REACH ? 1 : 0;
		G.cameraWaterHeight.value = this.cameraWaterHeight ?? G.seaLevel.value;
		if ( this.activeHostedOcean ) updateWorldOceanFrame( {
			dt, camera: this.camera, waterHeight: this.cameraWaterHeight ?? 0,
			marineSnowUnderwater: this.cameraWaterHeight !== null && this.camera.position.y < this.cameraWaterHeight + LENS_REACH,
			query: this.hostedQuery, caustics: this.caustics, marineSnow: this.marineSnow, airMotes: this.airMotes,
			shoreSim: this.hostedSurfaceState?.surface.shoreSim || null,
			underwaterLighting: this.underwaterLighting, breakers: this.hostedBreakers, spray: this.spray,
		} );
		if ( this.freeCam ) this.updateFreeCamera( dt );
		else this.player.updateHostedWorld( dt );
		dispatchWorldBehaviorHooks( this.activeHostedExperience, 'onWorldFrame', { app: this, mode: 'hosted', dt, extensions: this.activeHostedExtensions } );
		this.dispatchWorldFrameEvent( this.activeHostedExperience, this.activeHostedExtensions, this.activeHostedWorldId, dt, G.time.value, this.player, { mode: 'hosted' } );
		this.updateWorldPortals();
		this.updateWorldStreaming();
		this.worldPresence?.update( dt, this.player, undefined, this.renderLoadBias );
		this.updateWorldComponents( this.linkedWorldRoot, dt, this.camera, this.renderLoadBias );
		updateWorldPackageLOD( this.linkedWorldRoot, this.camera, this.renderLoadBias );
		this.localLights.update( this.camera, dt, { includeDefaultSources: ! this.remoteWorldActive } );
		updateCameraVelocity( this.camera );
		this.underwater.updateCamera( this.camera );
		this.post.lens.update( dt, this.camera.position.y < ( this.cameraWaterHeight ?? 0 ) );
		if ( this.post.flare ) {

			this.post.flare.setDepthHeight( this.sceneRenderer.sceneRT.height );
			this.post.flare.update( this.camera, dt, { aboveWater: this.camera.position.y > ( this.cameraWaterHeight ?? 0 ) - 0.02 } );

		}
		this.post.beginFrame();
		const windRoot = this.linkedWorldRoot || this.scene;
		advanceWorldWindField( windRoot, dt, G.windDir.value, G.windSpeed.value );
		setWorldWindFrame( windRoot, FrameUniforms.fields );
		this.renderSunShadows();
		const portalViewRoot = this.portalView.render( performance.now(), this.camera, this.renderLoadBias, this.linkedWorldRoot );
		if ( portalViewRoot === this.linkedWorldRoot ) this.updateWorldComponents( this.linkedWorldRoot, 0, this.camera, this.renderLoadBias );
		this.sceneRenderer.render();
		if ( this.post.flare ) this.post.flare.kernel.dispatch( 1 );
		this.post.render();
		this.post.endFrame();
		this.frameWorkMeter?.end();
		GPU.submit();
		this.input.endFrame();
		this.audio && this.updateAudio( dt );
		this.updateNavigationHUD( this.camera, this.player, this.activeHostedExperience || this.worldConnector?.manifest?.experience || this.localWorldExperience );
		this.updateRenderLoadBias( dt, t0 );

	}

	// Build every pipeline up front, then wait for the GPU (keeps first-use compiles behind the loading
	// screen). The precompile frame visits every mesh of every pass, hidden or out of view, and the
	// pipelines compile in parallel in the background (GPU.renderPipeline); the refraction pass and
	// the hull mask are forced on so their variants are built too.
	async precompile() {

		const mr = this.engine.meshRenderer;
		const refr = this.refraction.enabled;
		// compute / post pipelines were requested while the systems were built: let them finish first
		// (the frame below would otherwise compile each one again, synchronously); the post chain
		// builds its passes on first use, so build it now
		if ( ! this.post._built ) {

			this.post._build();
			this.post._outW = 0; // as PostFX.beginFrame: size the new targets

		}

		await GPU.pipelinesReady();
		mr.precompiling = true;
		this.refraction.enabled = true;
		const sr = this.sceneRenderer, hm = sr.hullMaskRT;
		if ( sr.hullMasks.length ) mr.render( sr.hullMaskScene, {
			label: 'hull mask', kind: 'color', camera: this.camera, colorViews: [ hm.texture.view() ], colorFormats: hm.formats,
			clearColors: [ [ 0, 0, 0, 0 ] ], depthView: hm.depthTexture.view(), depthFormat: DEPTH_FORMAT, clearDepth: 0, cull: false,
		} );
		try {

			// both water variants: with the hull-mask discard (a hull on screen) and without
			for ( const hull of [ 0, 1 ] ) {

				this.waterMaterial.hullOverride = hull;
				this.frame( 1 / 60 );

			}

		} catch ( e ) {

			console.warn( 'precompile failed', e );

		}

		this.waterMaterial.hullOverride = null;
		mr.precompiling = false;
		this.refraction.enabled = refr;
		await GPU.pipelinesReady();
		await GPU.queue.onSubmittedWorkDone();

	}

	// ---------------------------------------------------------------- sun / sky

	updateSun() {

		const s = this.settings;
		const activeExperience = this.remoteWorldActive ? this.activeHostedExperience : this.localWorldExperience;
		const activeWorldId = this.remoteWorldActive ? this.activeHostedWorldId : 'elsemesh:local';
		const hour = this.getWorldTimeOfDay( activeWorldId, activeExperience ) ?? 12;
		const dir = sunDirectionFromTime( hour ).applyAxisAngle( _up, MathUtils.degToRad( s.sunAzimuth || 0 ) );
		// the sky is always scattered sunlight, even with the sun below the horizon (twilight)
		this.atmosphere.sunDir.value.copy( dir );
		// below the horizon the moon takes over as the key light
		const night = MathUtils.smoothstep( - dir.y, 0.02, 0.18 );
		G.night.value = night;
		this.sky.starIntensity.value = night;
		const moon = new Vector3( - dir.x, Math.abs( dir.y ) * 0.8 + 0.25, - dir.z ).normalize();
		this.sky.moonDir.value.copy( moon );

		// key light: the sun until it is well below the horizon (it gives no direct light in
		// twilight anyway), then the moon
		const light = dir.y > - 0.07 ? dir : moon;
		G.sunDir.value.copy( light );

	}

	setWorldTimeOfDay( worldId, hour ) {

		if ( ! isWorldID( worldId ) || ! Number.isFinite( hour ) || hour < 0 || hour >= 24 ) throw new Error( 'Invalid world time-of-day update' );
		this.worldTimeOfDayValues.delete( worldId );
		this.worldTimeOfDayValues.set( worldId, hour );
		while ( this.worldTimeOfDayValues.size > 128 ) this.worldTimeOfDayValues.delete( this.worldTimeOfDayValues.keys().next().value );

	}

	getWorldTimeOfDay( worldId, experience ) {

		return worldTimeOfDay( experience, this.settings.timeOfDay, this.worldTimeOfDayValues.get( worldId ) );

	}

	createSunShadows() {

		const shadows = new SunShadows( {
			size: SUN_SHADOW_PROFILE.mapSize,
			splits: SUN_SHADOW_PROFILE.cascadeDistances,
			updatePeriods: SUN_SHADOW_PROFILE.updatePeriods,
			lightMargin: SUN_SHADOW_PROFILE.lightMargin,
			normalBias: SUN_SHADOW_PROFILE.normalBias,
			bias: SUN_SHADOW_PROFILE.bias,
		} );
		shadows.layerMask = ( 1 << LAYERS.OPAQUE ) | ( 1 << LAYERS.TRANSPARENT );
		return shadows;

	}

	renderSunShadows() {

		this.shadows.render( this.scene, this.engine.meshRenderer, this.shadows.update( this.camera, G.sunDir.value ) );

	}

	applyAtmosphereReadback() {

		const a = this.atmosphere;
		if ( ! a.sunTransmittance ) return;
		const sunTrue = a.sunDir.value;
		const sunUp = sunTrue.y > - 0.07; // same switch as updateSun()
		const T = a.sunTransmittance;
		const horizonFade = MathUtils.smoothstep( sunTrue.y, - 0.03, 0.02 );
		let c;
		if ( sunUp ) c = new Color( T[ 0 ], T[ 1 ], T[ 2 ] ).multiplyScalar( SUN_ILLUMINANCE * horizonFade );
		else c = new Color( 0.6, 0.7, 1.0 ).multiplyScalar( 0.12 * G.night.value );
		G.sunColor.value.copy( c );
		const irr = a.skyIrradiance;
		const nightAmb = 0.012 * G.night.value;
		G.skyIrradiance.value.setRGB( irr[ 0 ] + nightAmb * 0.6, irr[ 1 ] + nightAmb * 0.7, irr[ 2 ] + nightAmb );
		G.horizonColor.value.setRGB( a.horizon[ 0 ], a.horizon[ 1 ], a.horizon[ 2 ] );

	}

	// T: let the day run (about 8 minutes per day) or stop it
	toggleTime() {

		const s = this.settings;
		const experience = this.remoteWorldActive ? this.activeHostedExperience : this.localWorldExperience;
		if ( experience?.environment?.timeOfDay?.engineOverride !== true ) return;
		if ( s.timeSpeed !== 0 ) {

			this._timeSpeed = s.timeSpeed;
			s.timeSpeed = 0;

		} else {

			s.timeSpeed = this._timeSpeed || 0.05;

		}

		if ( this.ui ) {

			this.ui.s.advance = s.timeSpeed !== 0;
			this.ui.ui.refresh();
			this.ui.ui.toast( s.timeSpeed !== 0 ? 'Time running' : 'Time paused' );

		}

	}

	// Free (debug) camera on F; the walker / boat resumes where it was left.
	setFreeCam( on ) {

		if ( on === this.freeCam ) return;
		this.freeCam = on;
		if ( on ) {

			const e = new Euler().setFromQuaternion( this.camera.quaternion, 'YXZ' );
			this.fly.setPose( this.camera.position.clone(), e.y, e.x );
			this.fly.velocity.set( 0, 0, 0 );

		} else if ( this.player.mode !== 'boat' && this.player.mode !== 'deck' ) {

			this.dropPlayerAtCamera();

		}

	}

	// Leaving the free camera: the player continues from where the camera is, facing the same way,
	// and falls from there (swimming at once if the camera is under water).
	dropPlayerAtCamera() {

		const p = this.player, c = this.camera.position;
		const e = new Euler().setFromQuaternion( this.camera.quaternion, 'YXZ' );
		p.yaw = e.y;
		p.pitch = MathUtils.clamp( e.x, - 1.5, 1.5 );
		p.velocity.set( 0, 0, 0 );
		const ground = this.remoteWorldActive ? this.hostedColliders.groundHeightAt( c.x, c.z, c.y ) : Math.max( this.terrainData.heightAt( c.x, c.z ), this.colliders.groundHeightAt( c.x, c.z, c.y ) );
		const water = this.remoteWorldActive ? this.player.hostedSeaLevel : this.cameraWaterHeight ?? 0;
		if ( water !== null && c.y < water ) {

			p.mode = 'swim';
			p.position.set( c.x, Math.max( c.y - 0.16, ground + 0.3 ), c.z );

		} else {

			// drop from where the camera is: gravity brings you down onto the ground or a deck, or into
			// the sea (the walker starts swimming once it is out of its depth)
			p.mode = 'walk';
			p.position.set( c.x, Math.max( c.y - 1.62, ground ), c.z );
			p.grounded = false;

		}

		p.waterH = water ?? 0;
		p.waterMean = water ?? 0;

	}

	// ---------------------------------------------------------------- loop

	start() {

		if ( this.webglFallback ) return this.webglFallback.start();
		if ( this.hostedPackageWorld ) return this.engine.start( ( dt ) => this.hostedPackageFrame( dt ), this.desktopFrameRateLimit );

		this.engine.start( ( dt, t ) => this.frame( dt, t ), this.desktopFrameRateLimit );
	}

	updateNavigationHUD( camera, player, experience ) {

		if ( ! this.hud || ! camera ) return;
		camera.getWorldDirection( _navigationForward );
		this.hud.setNavigationHUD( {
			navigation: experience?.navigation,
			theme: experience?.theme,
			position: player?.position,
			heading: MathUtils.radToDeg( Math.atan2( _navigationForward.x, - _navigationForward.z ) ),
			avatarHeading: MathUtils.radToDeg( player?.yaw ?? 0 ),
		} );

	}

	updateFPS() {

		const now = performance.now();
		const f = this._fps || ( this._fps = { el: document.getElementById( 'fps' ), acc: 0, n: 0, worst: 0, last: null, lastRafCallbacks: null, lastGapWarningAt: -Infinity } );
		if ( f.last === null ) {

			f.last = now;
			f.lastRafCallbacks = Number.isFinite( this.engine?.rafCallbacks ) ? this.engine.rafCallbacks : null;
			this.frameMs = 0;
			return;

		}
		const elapsed = Math.max( 0, ( now - f.last ) / 1000 );
		f.last = now;
		this.frameMs = elapsed * 1000;
		f.acc += elapsed;
		f.n ++;
		f.worst = Math.max( f.worst, elapsed );
		const rafCallbacks = Number.isFinite( this.engine?.rafCallbacks ) ? this.engine.rafCallbacks : null;
		const rafCallbacksSincePreviousFrame = rafCallbacks !== null && f.lastRafCallbacks !== null
			? rafCallbacks - f.lastRafCallbacks
			: null;
		f.lastRafCallbacks = rafCallbacks;
		if ( this.frameMs >= 1000 && now - f.lastGapWarningAt >= 5000 ) {

			const gpuMs = this.frameWorkMeter?.gpuMilliseconds();
			console.warn( '[ElseMesh] Long app-frame interval', {
				intervalMs: this.frameMs,
				animationFrameCallbacksSincePreviousFrame: rafCallbacksSincePreviousFrame,
				backend: this.engine?.backend ?? null,
				documentVisibility: document.visibilityState,
				hasFocus: document.hasFocus(),
				previousFrameCpuMs: Number.isFinite( this.cpuMs ) ? this.cpuMs : null,
				previousGpuMs: Number.isFinite( gpuMs ) ? gpuMs : null,
			} );
			f.lastGapWarningAt = now;

		}
		if ( f.acc >= 0.5 ) {

			const fps = f.n / f.acc;
			let text = `${ fps.toFixed( 0 ) } fps · ${ ( 1000 * f.acc / f.n ).toFixed( 1 ) } ms · max ${ ( f.worst * 1000 ).toFixed( 1 ) } ms`;
			if ( this.profiler && this.profiler.enabled ) {

				const p = this.profiler.result;
				text += ` · GPU c ${ p.compute.toFixed( 2 ) } r ${ p.render.toFixed( 2 ) }`;

			}

			if ( f.el ) f.el.textContent = text;
			this.fps = fps;
			this.adaptRenderScale( fps );
			f.acc = 0;
			f.n = 0;
			f.worst = 0;

		}

	}

	// In Linux FPS mode, apply workload-driven LOD before changing resolution. Resolution
	// affects GPU work, so only reduce it after sustained measured GPU overload and restore
	// it from GPU headroom. Android keeps the existing full-quality path.
	adaptRenderScale( fps ) {

		if ( ! this.autoScale ) return;
		const lod = this.renderLoadLOD;
		const gpuHasHeadroom = lod && lod.gpuFiltered !== null && lod.gpuFiltered < 0.75 && lod.gpuHeadroom >= lod.recoverySeconds;
		const cappedHeadroom = this.desktopFrameRateLimit > 0 && gpuHasHeadroom;
		if ( cappedHeadroom ) {

			if ( this.settings.renderScale >= 1 ) {
				this._scaleAboveTarget = 0;
				return;
			}
			// Resolution only changes GPU work. Recover it from measured GPU headroom,
			// even when CPU load keeps FPS below the cap or prevents LOD bias recovery.
			this._scaleBelowTarget = 0;
			this._scaleAboveTarget += 0.5;
			if ( this._scaleAboveTarget >= 8 ) {
				this._scaleAboveTarget = 0;
				this.setRenderScale( this.settings.renderScale + 0.05 );
			}
			return;

		}
		if ( fps < 24 ) {

			this._scaleAboveTarget = 0;
			// Let the workload-driven object/avatar LOD reach its supported bias before
			// reducing the whole image. The 24 fps cap makes FPS itself a poor recovery
			// signal, so resolution is the last resort when detail reduction is exhausted.
			if ( this.renderLoadBias < 2 || ! lod || lod.gpuFiltered === null || lod.gpuFiltered <= 1.1 ) {
				this._scaleBelowTarget = 0;
				return;
			}
			this._scaleBelowTarget += 0.5;
			if ( this._scaleBelowTarget >= 1 ) {
				this._scaleBelowTarget = 0;
				const nextScale = Math.max( 0.35, Math.round( ( this.settings.renderScale - 0.05 ) * 100 ) / 100 );
				if ( nextScale < this.settings.renderScale ) this.setRenderScale( nextScale );
			}
			return;

		}
		this._scaleBelowTarget = 0;
		if ( fps > 36 && this.settings.renderScale < 1 ) {

			this._scaleAboveTarget += 0.5;
			if ( this._scaleAboveTarget >= 8 ) {
				this._scaleAboveTarget = 0;
				this.setRenderScale( this.settings.renderScale + 0.05 );
			}
			return;

		}
		this._scaleAboveTarget = 0;

	}

	frame( dt ) {

		if ( this.fixedSimulationTime === null ) G.time.value += dt;
		else { G.time.value = this.fixedSimulationTime; dt = 0; }
		const t0 = performance.now();
		this.frameWorkMeter?.begin();
		this._frame( dt );
		if ( this.deferWorldWarmup && ! this.worldWarmupScheduled ) {
			this.worldWarmupScheduled = true;
			setTimeout( async () => {
				try {
					await this.precompile();
					for ( let i = 0; i < 2; i ++ ) {
						this.frame( 1 / 60 );
						await GPU.queue.onSubmittedWorkDone();
					}
				} catch ( error ) {
					console.warn( 'Deferred world shader warmup failed', error );
				}
			}, 0 );
			this.deferWorldWarmup = false;
		}
		this.updateRenderLoadBias( dt, t0 );

	}

	updateRenderLoadBias( dt, startedAt, frameWorkMeter = this.frameWorkMeter ) {

		const ms = performance.now() - startedAt;
		this.cpuMs = ms;
		this.renderLoadWarmup += Math.min( dt, 0.1 );
		const gpuSample = frameWorkMeter?.takeGPUSample();
		this.renderLoadBias = ! this.isLinuxDesktop || this.graphicsPriority === 'fps' ? ( this.renderLoadWarmup < 8 ? 0 : this.renderLoadLOD.sample( { cpuMs: ms, gpuMs: gpuSample?.gpuMs ?? null, gpuElapsedSeconds: gpuSample?.elapsedSeconds, budgetMs: 1000 / ( this.desktopFrameRateLimit || 60 ), elapsedSeconds: dt } ) ) : 0;

	}

	streamWorldRemainder( connector, root ) {

		this.worldBackgroundLoads.get( connector.worldId )?.abort();
		const controller = new AbortController();
		this.worldBackgroundLoads.set( connector.worldId, controller );
		root.userData.worldPackage.coarseCoverageReady = true;
		this.worldStreamState.set( connector.worldId, {
			connector, root, controller, lastUpdate: 0, loading: false, loadingController: null,
			loadingObjectIDs: new Set(), loadingComponentIDs: new Set(), loadingRank: Infinity, viewCellsPending: false,
			coveragePose: this.coverageCameraPose(),
		} );

	}

	coverageCameraPose() {
		const { position, quaternion } = this.camera;
		return [ position.x, position.y, position.z, quaternion.x, quaternion.y, quaternion.z, quaternion.w ];
	}

	updateWorldCoarseCoverage( connector, root, state ) {
		const worldPackage = root.userData.worldPackage;
		if ( ! worldPackage ) return;
		worldPackage.coarseCoverageReady = ! state.viewCellsPending && this.hasWorldCoarseCoverage( connector, root );
		state.coveragePose = this.coverageCameraPose();
	}

	hasWorldCoarseCoverage( connector, root ) {
		const worldPackage = root.userData.worldPackage;
		if ( ! worldPackage ) return false;
		const maxDistance = connector.dynamicRegions ? connector.maxViewDistanceMeters : 500;
		const loaded = worldPackage.loadedObjects || new Set();
		const visibleObjects = selectWorldObjectsForConnectorView( connector, connector.manifest, this.camera, { nearbyDistance: 0, maxDistance, maxPriority: 'background' } );
		if ( visibleObjects.some( object => ! object.collisionPayload && object.assetId && ! loaded.has( object.id ) ) ) return false;
		const visibleComponents = selectWorldEntryComponentsForConnectorView( connector, connector.manifest, this.camera, { nearbyDistance: 0, maxDistance, maxPriority: 'background' } );
		const installed = root.userData.installedWorldComponentIDs || new Set();
		const runtimes = root.userData.worldComponentRuntimes || new Map();
		return ! visibleComponents.some( component => {
			if ( ! component.streamingBounds || ! componentAssetIDs( component ).length || ! ( this.vegetationEnabled || ! isVegetationWorldComponent( component ) ) ) return false;
			if ( ! installed.has( component.id ) ) return true;
			return runtimes.get( component.id )?.isCoarseReadyForView?.() === false;
		} );
	}

	hasEntryWorldCoarseCoverage( connector, root ) {
		const worldPackage = root.userData.worldPackage;
		if ( ! worldPackage ) return false;
		const maxDistance = connector.dynamicRegions ? localRegionStartupDistanceMeters( connector ) : 500;
		const loaded = worldPackage.loadedObjects || new Set();
		const visibleObjects = selectWorldObjectsForConnectorView( connector, connector.manifest, this.camera, { nearbyDistance: 0, maxDistance, maxPriority: 'background' } );
		if ( visibleObjects.some( object => ! object.collisionPayload && object.assetId && ! loaded.has( object.id ) ) ) return false;
		const visibleComponents = selectWorldComponentsForConnectorView( connector, connector.manifest, this.camera, { nearbyDistance: 0, maxDistance, maxPriority: 'background' } );
		const relevantComponents = visibleComponents.filter( component => component.streamingBounds && componentAssetIDs( component ).length && ( this.vegetationEnabled || ! isVegetationWorldComponent( component ) ) );
		return hasEntryWorldCoarseCoverage(
			relevantComponents,
			root.userData.installedWorldComponentIDs || new Set(),
			root.userData.worldComponentRuntimes || new Map(),
		);
	}

	async waitForWorldCoarseCoverage( connector, root, reportProgress = false ) {
		const worldPackage = root.userData.worldPackage;
		while ( this.linkedWorldRoot === root && ! worldPackage?.disposed ) {
			this.updateWorldComponents( root, 0, this.camera );
			if ( reportProgress ) {
				const installed = root.userData.installedWorldComponentIDs || new Set();
				const visibleStaticComponents = selectWorldEntryComponentsForConnectorView( connector, connector.manifest, this.camera, {
					nearbyDistance: 0,
					maxDistance: connector.dynamicRegions ? localRegionStartupDistanceMeters( connector ) : 500,
					maxPriority: 'background',
				} ).filter( component => component.type === 'elsemesh.static-model-instance-set/1'
					&& component.streamingBounds && componentAssetIDs( component ).length && installed.has( component.id ) );
				const progress = staticModelCoarseViewProgress( visibleStaticComponents.map( component => root.userData.worldComponentRuntimes?.get( component.id ) ) );
				globalThis.__ui?.setLoadingDetail( progress.done, progress.total, 'Loading visible base models…' );
			}
			if ( this.hasWorldCoarseCoverage( connector, root ) ) {
				worldPackage.coarseCoverageReady = true;
				return;
			}
			if ( this.hasEntryWorldCoarseCoverage( connector, root ) ) return;
			await new Promise( resolve => requestAnimationFrame( resolve ) );
		}
		throw new DOMException( 'World changed before visible coarse coverage was ready', 'AbortError' );
	}

	async installLocalGroundCoverComponent( scene ) {
		const source = this.worldPackage?.source;
		const component = source?.components?.find( entry => entry.type === 'elsemesh.ground-cover-field/1' );
		if ( ! component ) return;
		const assetURLs = this.worldPackage.assets?.assetURLs;
		const connector = createBundledWorldAssetConnector( source, assetURLs );
		const assets = await loadWorldComponentAssets( [ component ], assetURLs );
		for ( const [ assetID, bytes ] of assets ) connector.assets.set( assetID, bytes );
		const root = createWorldPackageRoot( connector );
		root.userData.terrainData = this.terrainData;
		root.userData.worldComponents = [ { terrainSurface: true, terrainGPU: this.terrainGPU } ];
		scene.add( root );
		this.localWorldComponentRoot = root;
		await this.installWorldComponents( root, connector, new Set( [ component.id ] ) );
	}

	async installWorldComponents( root, connector, componentIDs = null ) {
		const installed = [];
		const installedIDs = root.userData.installedWorldComponentIDs ||= new Set();
		const runtimesByID = root.userData.worldComponentRuntimes ||= new Map();
		const components = [ ...( connector.manifest.components || [] ) ].sort( ( a, b ) => ( worldComponentDescriptor( a.type )?.installRank ?? 1 ) - ( worldComponentDescriptor( b.type )?.installRank ?? 1 ) );
		for ( const component of components ) {
			if ( installedIDs.has( component.id ) || componentIDs && ! componentIDs.has( component.id ) || componentAssetIDs( component ).some( id => ! connector.assets.has( id ) ) ) continue;
			const descriptor = worldComponentDescriptor( component.type );
			if ( descriptor?.vegetation && ! this.vegetationEnabled ) continue;
			const count = installed.length;
			const backendAdapter = worldComponentBackendAdapter( this.backend, component.type );
			if ( backendAdapter ) {
				const result = await backendAdapter( { app: this, root, connector, installed }, component );
				if ( result?.runtime ) { installed.push( result.runtime ); runtimesByID.set( component.id, result.runtime ); }
				if ( result === true || result?.installed || installed.length > count ) installedIDs.add( component.id );
				continue;
			}
			if ( descriptor?.install ) {
				const result = await descriptor.install( { app: this, root, connector, installed }, component );
				if ( result?.runtime ) { installed.push( result.runtime ); runtimesByID.set( component.id, result.runtime ); }
				if ( result === true || result?.installed || installed.length > count ) installedIDs.add( component.id );
				continue;
			}
			if ( component.type === 'elsemesh.ambient-audio/1' ) {
				// SoundScape consumes the signed component from the connector directly.
				installedIDs.add( component.id );
			}
			if ( installed.length > count ) installedIDs.add( component.id );
		}
		root.userData.worldComponents ||= [];
		root.userData.worldComponents.push( ...installed );
	}

	activateHostedWorld( root, connector, presenceSession = null ) {

		this.prepareHostedWorld( connector );
		this.localLights.setWorldPackage( root.userData.worldPackage );
		const experience = connector.manifest.experience;
		// The built-in ocean belongs to the default world. Hosted worlds
		// render water only through their own declared world components.
		if ( this.ocean ) this.ocean.visible = false;
		const components = root.userData.worldComponents || [];
		const terrain = components.find( ( component ) => component.terrainSurface && component.terrainGPU );
		const runtime = components.find( ( component ) => component.hostedBoat );
		const worldOcean = components.find( component => component.isWorldOcean );
		this.activeHostedOcean = Boolean( worldOcean );
		this.activeHostedBoat = runtime || null;
		const hostedVehicleObjectId = worldVehicleObjectId( connector.manifest.components );
		if ( hostedVehicleObjectId && runtime?.boat?.model?.group ) this.localLights.setWorldObjectRoot( hostedVehicleObjectId, runtime.boat.model.group );
		if ( this.activeHostedOcean && ! this.spray ) {
			this.spray = new Spray( this.renderer, {
				query: this.hostedQuery, terrain: terrain?.terrainGPU,
				sceneCopy: this.sceneRenderer.opaqueCopy, clouds: this.clouds,
			} );
			this.scene.add( this.spray.mesh );
		}
		const berthComponent = connector.manifest.components?.find( component => worldComponentDescriptor( component.type )?.vehicle === true );
		this.activeHostedVehicleType = runtime ? berthComponent?.type || null : null;
		const berthObject = connector.manifest.objects?.find( object => object.id === berthComponent?.objectId );
		const waterSurface = worldWaterSurfaceFor( components, berthObject?.transform?.position, this.hostedWaterSurface );
		this.hostedSurfaceState = {
			surface: waterSurface, terrain: waterSurface.terrain, shore: waterSurface.shore, wake: waterSurface.wake,
			shoreSim: waterSurface.shoreSim, foamShading: waterSurface.foamShading,
		};
		if ( terrain?.terrainGPU ) {
			terrain.shore ||= new ShoreWaves( terrain.terrainGPU );
			waterSurface.terrain = terrain.terrainGPU;
			waterSurface.shore = terrain.shore;
			const effects = ensureWebGPUHostedOceanEffects( {
				enabled: ! this.qs.has( 'noSim' ) && components.some( component => component.surface ),
				renderer: this.renderer, root, terrainGPU: terrain.terrainGPU,
				surface: waterSurface, sky: this.sky, spray: this.spray, clouds: this.clouds,
				breakerStations: worldOcean?.breakerStations, includeBreakers: Boolean( worldOcean?.breakerStations ),
			} );
			if ( effects ) {
				waterSurface.shoreSim = effects.shoreSim;
				waterSurface.foamShading = ( args ) => effects.surfFoam.shading( args );
			}
			this.hostedBreakers = effects?.breakers || null;
			if ( this.breakers?.mesh ) this.breakers.mesh.visible = ! this.hostedBreakers;
			waterSurface._module = null;
			const waterMaterial = waterSurface === this.surface ? this.waterMaterial : components.find( component => component.surface === waterSurface )?.material;
			if ( waterMaterial ) {
				waterMaterial._built = false;
				waterMaterial.needsUpdate = true;
			}
			if ( terrain.terrain && effects ) {
				terrain.terrain.wetness = terrainWetnessFor( effects.shoreSim );
				terrain.terrain.finalizeMaterial();
			}
			terrain.underwaterLighting ||= installUnderwaterLighting( {
				fft: this.fft, caustics: this.caustics, clouds: this.clouds, terrain: terrain.terrainGPU,
				shore: terrain.shore, surface: waterSurface, shoreSim: effects?.shoreSim || null,
			} );
			terrain.groundBounce ||= installGroundBounce( { terrain: terrain.terrainGPU, clouds: this.clouds } );
			this.underwaterLighting = terrain.underwaterLighting;
			this.underwaterLighting.activate();
			terrain.groundBounce.activate();
		}
		const hostedQuery = this.hostedQueries.get( waterSurface ) || new WaterQuery( this.renderer, waterSurface );
		this.hostedQueries.set( waterSurface, hostedQuery );
		this.hostedQuery = hostedQuery;
		this.hostedPlayerSlot = hostedQuery.allocate( 'player', 1 );
		if ( this.activeHostedOcean && terrain?.terrainGPU ) this.spray?.setWorldEffects?.( {
			shoreSim: waterSurface.shoreSim, waveShadow: this.hostedBreakers?.sprayShadowModule || this.breakers?.sprayShadowModule,
			query: hostedQuery, terrain: terrain.terrainGPU,
		} );
		this.player.query = hostedQuery;
		this.player.slot = this.hostedPlayerSlot;
		this.player.boat = runtime ? runtime.activate( { query: hostedQuery, colliders: this.hostedColliders } ) : null;
		if ( runtime && this.wake ) {
			waterSurface.wake = this.wake;
			this.wake.boat = this.player.boat;
		}
		const wildlife = ( root.userData.worldComponents || [] ).find( ( component ) => component.wildlife )?.wildlifeRuntime;
		this.activeHostedWildlife = wildlife || null;
		if ( wildlife ) {
			wildlife.birds.setBoat( this.player.boat, runtime?.boat.model || null );
		}
		this.activeHostedWhale = ( root.userData.worldComponents || [] ).find( ( component ) => component.whale )?.whaleInstance || null;
		if ( runtime ) {
			const policy = vehiclePolicy( connector.manifest.rules );
			if ( policy.enabled ) this.player.boat.setMaxSpeed( policy.maxSpeed );
		}
		this.activeHostedExtensions = createWorldBehaviorExtensions( experience, connector.assets );
		this.activeHostedExperience = experience;
		this.activeHostedWorldId = connector.worldId;
		try {
			dispatchWorldBehaviorHooks( experience, 'onHostedWorldActivated', { app: this, connector, root, terrain, runtime, extensions: this.activeHostedExtensions } );
		} catch ( error ) {
			this.activeHostedExtensions.dispose();
			this.activeHostedExtensions = null;
			this.activeHostedExperience = null;
			this.activeHostedWorldId = null;
			throw error;
		}
		if ( presenceSession ) this.worldPresence = presenceSession;
		else this.startWorldPresence( root, connector );
		if ( presenceSession === this.pendingWorldPresenceSession ) this.pendingWorldPresenceSession = null;
		if ( this.worldPresence?.appearanceSubstituted ) this.ui?.ui?.toast( 'Using an avatar profile allowed by this world; your outfit colors were preserved.', 3200 );
		this.dispatchWorldActivated( experience, this.activeHostedExtensions, connector.worldId, { mode: 'hosted', connector, root, terrain, runtime } );

	}

	startWorldPresence( root, connector ) {
		if ( ! connector.presenceEnabled ) return;
		this.worldPresence = new WorldPresenceSession( { connector, parent: root, onDoorStates: createWorldDoorAudioObserver( this.audio, connector ) } );
	}

	disposePendingWorldPresence() {
		const session = this.pendingWorldPresenceSession || this.webglFallback?.earlyPresenceSession;
		session?.dispose();
		this.pendingWorldPresenceSession = null;
		if ( session && this.webglFallback?.earlyPresenceSession === session ) this.webglFallback.earlyPresenceSession = null;
	}

	prepareHostedWorld( connector ) {

		this.deactivateHostedWorld();
		this.player.terrain = null;
		this.player.colliders = this.hostedColliders;
		this.player.query = this.hostedQuery;
		this.player.slot = this.hostedPlayerSlot;
		this.player.reef = null;
		const hasWater = worldHasWater( connector.manifest );
		this.player.hostedSeaLevel = hasWater && Number.isFinite( connector.manifest.rules.seaLevel ) ? connector.manifest.rules.seaLevel : null;

	}

	deactivateHostedWorld() {

		this.worldExtensionGeneration ++;
		this.localLights?.setWorldPackage( null );
		if ( this.localLights && this.worldPackage?.source?.components ) {
			const components = this.worldPackage.source.components;
			this.localLights.setWorldComponents( components );
			const objectId = worldVehicleObjectId( components );
			if ( objectId && this.boat?.group ) this.localLights.setWorldObjectRoot( objectId, this.boat.group );
		}
		if ( this.ocean ) this.ocean.visible = true;
		this.worldPresence?.dispose();
		this.worldPresence = null;
		this.underwaterLighting = this.baseUnderwaterLighting || null;
		this.baseUnderwaterLighting?.activate();
		this.baseGroundBounce?.activate();
		if ( this.activeHostedExperience ) dispatchWorldBehaviorHooks( this.activeHostedExperience, 'onWorldDeactivated', { app: this, mode: 'hosted', extensions: this.activeHostedExtensions } );
		this.activeHostedExtensions?.dispose();
		this.activeHostedExtensions = null;
		this.activeHostedExperience = null;
		this.activeHostedWorldId = null;

		this.activeHostedWildlife = null;
		this.activeHostedWhale = null;
		this.activeHostedOcean = false;
		if ( this.hostedBreakers ) {
			this.hostedBreakers.mesh.visible = false;
			this.hostedBreakers = null;
		}
		if ( this.breakers?.mesh ) this.breakers.mesh.visible = true;
		this.spray?.setWorldEffects?.( { shoreSim: this.shoreSim, waveShadow: this.breakers?.sprayShadowModule, query: this.query, terrain: this.terrainGPU } );
		const runtime = this.activeHostedBoat;
		if ( this.wake ) this.wake.boat = this.boatCtl;
		if ( this.hostedSurfaceState ) {
			const { surface, terrain, shore, wake, shoreSim, foamShading } = this.hostedSurfaceState;
			surface.terrain = terrain;
			surface.shore = shore;
			surface.wake = wake;
			surface.shoreSim = shoreSim;
			surface.foamShading = foamShading;
			surface._module = null;
			if ( surface === this.surface && this.waterMaterial ) {
				this.waterMaterial._built = false;
				this.waterMaterial.needsUpdate = true;
			}
			this.hostedSurfaceState = null;
		}
		if ( ! runtime ) return;
		const controller = runtime.boat.controller;
		const wasDriving = controller?.driven;
		runtime.deactivate();
		if ( this.player.boat === controller ) this.player.boat = null;
		if ( this.player.mode === 'boat' || this.player.mode === 'deck' ) {
			this.player.mode = 'walk';
			this.player.velocity.set( 0, 0, 0 );
			this.player._camY = null;
		}
		if ( wasDriving && this.player.audio ) this.player.audio.engineStop();
		this.activeHostedBoat = null;
		this.activeHostedVehicleType = null;

	}

	updateWorldComponents( root, dt, camera ) {
		const components = root?.userData?.worldComponents || [];
		updateWorldComponentRuntimes( components, dt, camera, this.player, this.renderLoadBias );
	}

	updateFreeCamera( dt ) {
		this.fly.update( dt );
		// FreeCam is an explicit inspection camera; do not apply avatar collision gates to it.
		// Player movement still uses the hosted collision guard and stays closed on unknown cells.
	}

	streamPortalViewObjects( preparation, mappedCamera ) {
		if ( ! preparation?.root || ! preparation.connector || preparation.portalStreamPending || performance.now() - ( preparation.lastPortalStreamAt || 0 ) < 400 ) return;
		const { root, connector } = preparation;
		const loaded = root.userData.worldPackage?.loadedObjects || new Set();
		const visible = selectWorldObjectsForView( connector.manifest, mappedCamera, { maxDistance: 500 } );
		const missing = visible.filter( object => object.assetId && ! loaded.has( object.id ) );
		if ( ! missing.length ) return;
		const assetIDs = [ ...new Set( missing.map( object => object.assetId ) ) ];
		const viewPriorityByAsset = worldViewPriorityByAsset( visible, [], mappedCamera );
		const signal = preparation.controller?.signal;
		preparation.portalStreamPending = true;
		preparation.lastPortalStreamAt = performance.now();
		connector.preload( { assetIDs, viewPriorityByAsset, signal } ).then( assets =>
			appendWorldPackageAssets( connector, root, assets, { signal, objectIDs: missing.map( object => object.id ) } )
		).catch( error => {
			if ( error?.name !== 'AbortError' ) console.warn( 'Could not stream destination assets visible through portal', error );
		} ).finally( () => { preparation.portalStreamPending = false; } );
	}

	updateWorldStreaming() {

		const connector = this.worldConnector, root = this.linkedWorldRoot;
		const state = connector && this.worldStreamState.get( connector.worldId );
		if ( ! this.remoteWorldActive || ! state || state.root !== root || state.controller.signal.aborted ) return;
		const currentPose = this.coverageCameraPose();
		if ( currentPose.some( ( value, index ) => index < 3 ? Math.abs( value - state.coveragePose[ index ] ) > 0.25 : Math.abs( value - state.coveragePose[ index ] ) > 0.015 ) ) root.userData.worldPackage.coarseCoverageReady = false;
		if ( performance.now() - state.lastUpdate < 400 ) return;
		state.lastUpdate = performance.now();
		const loaded = root.userData.worldPackage?.loadedObjects || new Set();
		if ( connector.dynamicRegions && connector.ensureCellsForCamera && ! state.viewCellsPending ) {
			state.viewCellsPending = true;
			root.userData.worldPackage.coarseCoverageReady = false;
			connector.ensureCellsForCamera( this.camera ).catch( error => {
				if ( connector.regionDiagnostics && error?.name !== 'AbortError' ) console.warn( 'ElseMesh local-region view-cell query failed:', error );
			} ).finally( () => { state.viewCellsPending = false; this.updateWorldCoarseCoverage( connector, root, state ); } );
		}
		if ( connector.dynamicRegions ) {
			const releaseObjectIDs = new Set();
			const center = new Vector3();
			for ( const object of connector.manifest.objects ) {
				if ( ! object.regionCell || ! loaded.has( object.id ) ) continue;
				transformBoundsCenter( object, object.streamingBounds.center, center );
				if ( this.camera.position.distanceTo( center ) > connector.maxViewDistanceMeters ) releaseObjectIDs.add( object.id );
			}
			if ( releaseObjectIDs.size ) unloadWorldPackageObjects( root, connector, this.hostedColliders, releaseObjectIDs );
		}
		const installedComponentIDs = root.userData.installedWorldComponentIDs || new Set();
		const serverSelection = connector.assetSelection;
		const selectedObjectIDs = serverSelection ? new Set( serverSelection.objectIds ) : null;
		const selectedComponentIDs = serverSelection ? new Set( serverSelection.componentIds ) : null;
		const releaseComponentIDs = new Set();
		for ( const component of connector.manifest.components || [] ) {
			if ( ! installedComponentIDs.has( component.id ) || ! component.streamingBounds ) continue;
			const bounds = component.streamingBounds;
			const maxDistance = Math.min( connector.dynamicRegions ? connector.maxViewDistanceMeters : 500, bounds.maxDistanceMeters ?? Infinity );
			const dx = this.camera.position.x - bounds.center[ 0 ], dy = this.camera.position.y - bounds.center[ 1 ], dz = this.camera.position.z - bounds.center[ 2 ];
			if ( dx * dx + dy * dy + dz * dz > ( maxDistance * 1.1 ) ** 2 ) releaseComponentIDs.add( component.id );
		}
		if ( releaseComponentIDs.size ) unloadWorldPackageComponents( root, connector, releaseComponentIDs );
		const objects = ( connector.dynamicRegions
			? selectLocalRegionStreamingObjects( connector, connector.manifest, this.camera )
			: selectWorldObjectsForView( connector.manifest, this.camera, { maxDistance: 500 } )
		).filter( ( object ) => ! loaded.has( object.id ) && ( ! selectedObjectIDs || selectedObjectIDs.has( object.id ) ) );
		if ( connector.dynamicRegions && connector.collisionObjectIDsAlongPath ) {
			const flying = this.freeCam;
			const position = flying ? this.camera.position.clone().setY( this.camera.position.y - 1.62 ) : this.player.position.clone();
			const direction = new Vector3();
			let speed;
			if ( flying ) {
				if ( this.fly.velocity.lengthSq() > 0.01 ) direction.copy( this.fly.velocity );
				else this.camera.getWorldDirection( direction );
				speed = this.fly.speed * ( this.input.down( 'ShiftLeft' ) || this.input.down( 'ShiftRight' ) ? 6 : 1 );
				speed = Math.max( speed, this.fly.velocity.length() );
			} else {
				const axes = this.input.moveAxes();
				const forward = new Vector3( - Math.sin( this.player.yaw ), 0, - Math.cos( this.player.yaw ) );
				const right = new Vector3( - forward.z, 0, forward.x );
				direction.addScaledVector( forward, axes.y ).addScaledVector( right, axes.x );
				if ( direction.lengthSq() < 0.01 ) direction.set( - Math.sin( this.player.yaw ), 0, - Math.cos( this.player.yaw ) );
				const sprinting = this.input.down( 'ShiftLeft' ) || this.input.down( 'ShiftRight' );
				speed = Math.max( sprinting ? this.player.worldMovement.sprintSpeed : this.player.worldMovement.walkSpeed, this.player.velocity.length() );
			}
			if ( direction.lengthSq() > 0 ) direction.normalize();
			const cellSize = connector.cellSizeMeters || 8;
			const lookahead = collisionLookaheadDistance( speed, connector.collisionLoadLatencyMs || 2000, cellSize );
			const destination = position.clone().addScaledVector( direction, lookahead );
			connector.ensureCellsForView?.( position, destination ).catch( error => {
				if ( connector.regionDiagnostics && error?.name !== 'AbortError' ) console.warn( 'ElseMesh local-region cell query failed:', error );
			} );
			const objectByID = new Map( connector.manifest.objects.map( object => [ object.id, object ] ) );
			for ( const objectID of connector.collisionObjectIDsAlongPath( position, destination ) ) {
				const object = objectByID.get( objectID );
				if ( object && ! loaded.has( objectID ) && ( ! selectedObjectIDs || selectedObjectIDs.has( objectID ) ) && ! objects.some( selected => selected.id === objectID ) ) objects.push( object );
			}
		}
		const wantedObjectIDs = new Set( objects.map( ( object ) => object.id ) );
		const installedComponents = root.userData.installedWorldComponentIDs || new Set();
		const components = selectWorldComponentsForConnectorView( connector, connector.manifest, this.camera ).filter( ( component ) => ( this.vegetationEnabled || ! isVegetationWorldComponent( component ) ) && ! installedComponents.has( component.id ) && ( ! selectedComponentIDs || selectedComponentIDs.has( component.id ) ) );
		const wantedComponentIDs = new Set( components.map( ( component ) => component.id ) );
		this.updateWorldCoarseCoverage( connector, root, state );
		const assetPriorities = new Map( connector.manifest.assets.map( ( asset ) => [ asset.id, asset.priority ] ) );
		const rank = { visible: 0, nearby: 1, background: 2 };
		const wantedRank = objects.reduce( ( best, object ) => Math.min( best, rank[ object.priority || assetPriorities.get( object.assetId ) ] ?? 1 ), Infinity );
		const componentRank = components.reduce( ( best, component ) => Math.min( best, rank[ component.priority || assetPriorities.get( component.placementAssetId ) || assetPriorities.get( component.modelAssetId ) || assetPriorities.get( component.beds?.[ 0 ]?.assetId ) ] ?? 1 ), Infinity );
		const loadRank = Math.min( wantedRank, componentRank );
		if ( state.loading ) {
			const allStillNeeded = [ ...state.loadingObjectIDs ].every( ( objectID ) => wantedObjectIDs.has( objectID ) || loaded.has( objectID ) ) && [ ...state.loadingComponentIDs ].every( ( componentID ) => wantedComponentIDs.has( componentID ) || installedComponents.has( componentID ) );
			if ( ! allStillNeeded || loadRank < state.loadingRank ) state.loadingController?.abort( new DOMException( 'View priority changed', 'AbortError' ) );
			return;
		}
		if ( objects.length === 0 && components.length === 0 ) return;
		const objectIDs = new Set( objects.map( ( object ) => object.id ) );
		const componentIDs = new Set( components.map( ( component ) => component.id ) );
		const assetIDs = new Set( [ ...objects.map( ( object ) => object.assetId ), ...components.flatMap( componentAssetIDs ) ] );
		const viewPriorityByAsset = worldViewPriorityByAsset( objects, components, this.camera );
		const objectIDsByAsset = new Map();
		const standaloneComponentIDsByAsset = new Map();
		if ( connector.dynamicRegions ) {
			for ( const object of objects ) {
				if ( ! object.assetId ) continue;
				const assetObjectIDs = objectIDsByAsset.get( object.assetId ) || new Set();
				assetObjectIDs.add( object.id );
				objectIDsByAsset.set( object.assetId, assetObjectIDs );
			}
			// Static model sets have no installation dependency on other components.
			// Other component types retain the ordered installation pass below.
			for ( const component of components ) {
				if ( component.type !== 'elsemesh.static-model-instance-set/1' ) continue;
				for ( const assetId of componentAssetIDs( component ) ) {
					const ids = standaloneComponentIDsByAsset.get( assetId ) || new Set();
					ids.add( component.id );
					standaloneComponentIDsByAsset.set( assetId, ids );
				}
			}
		}
		const loadController = new AbortController();
		const abortForWorldChange = () => loadController.abort( state.controller.signal.reason );
		if ( state.controller.signal.aborted ) abortForWorldChange();
		else state.controller.signal.addEventListener( 'abort', abortForWorldChange, { once: true } );
		state.loading = true;
		state.loadingController = loadController;
		state.loadingObjectIDs = objectIDs;
		state.loadingComponentIDs = componentIDs;
		state.loadingRank = loadRank;
		const preloadOptions = { assetIDs, position: connector.dynamicRegions ? this.camera.position.toArray() : undefined, viewPriorityByAsset, signal: loadController.signal, concurrency: 2 };
		if ( connector.dynamicRegions ) {
			preloadOptions.retainAssets = false;
			preloadOptions.retainAssetIDs = new Set( components.flatMap( componentAssetIDs ) );
			preloadOptions.onAsset = async ( assetId, bytes, progressive ) => {
				const assetObjectIDs = objectIDsByAsset.get( assetId );
				if ( assetObjectIDs ) {
					await appendWorldPackageAssets( connector, root, new Map( [ [ assetId, bytes ] ] ), { signal: loadController.signal, objectIDs: assetObjectIDs, progressiveAsset: progressive } );
					if ( connector.collisionAssetIDs.has( assetId ) ) registerWorldPackageCollisions( root, this.hostedColliders, assetObjectIDs );
				}
				const ids = standaloneComponentIDsByAsset.get( assetId );
				if ( ids && ! loadController.signal.aborted ) {
					await this.installWorldComponents( root, connector, ids );
					if ( loadController.signal.aborted ) unloadWorldPackageComponents( root, connector, ids );
				}
			};
		}
		connector.preload( preloadOptions ).then( async ( assets ) => {
			if ( loadController.signal.aborted || state.controller.signal.aborted || this.linkedWorldRoot !== root ) return;
			if ( ! connector.dynamicRegions ) await appendWorldPackageAssets( connector, root, assets, { signal: loadController.signal, objectIDs } );
			await this.installWorldComponents( root, connector, componentIDs );
			return registerWorldPackageCollisions( root, this.hostedColliders );
		} ).catch( ( error ) => {
			if ( ! loadController.signal.aborted && ! state.controller.signal.aborted ) console.warn( `View-driven world asset load failed for ${connector.worldId}`, error );
		} ).finally( () => {
			state.controller.signal.removeEventListener( 'abort', abortForWorldChange );
			if ( state.loadingController === loadController ) {
				state.loading = false;
				state.loadingController = null;
				state.loadingObjectIDs = new Set();
				state.loadingComponentIDs = new Set();
				state.loadingRank = Infinity;
				this.updateWorldCoarseCoverage( connector, root, state );
			}
		} );

	}

	updateWorldPortals() {

		if ( this.portalAdmissionPending ) {
			this.camera.position.copy( this.portalAdmissionPending.position );
			this.portalPreviousPosition.copy( this.portalAdmissionPending.position );
			this.holdPlayerAtPortal( this.portalAdmissionPending.position );
			return;
		}
		const connector = this.worldConnector;
		if ( ! this.remoteWorldActive || ! connector?.manifest?.portals ) {
			this.clearPortalView();
			return;
		}
		const current = this.camera.position;
		if ( ! this.portalPreviousPosition ) this.portalPreviousPosition = current.clone();
		const previous = this.portalPreviousPosition.clone();
		this.portalPreviousPosition.copy( current );
		const candidates = connector.manifest.portals.flatMap( ( physicalPortal ) => {
			const previousRoute = portalRouteFromPosition( physicalPortal, previous );
			const crossed = previousRoute && crossedPortalPlane( previous, current, previousRoute );
			const portal = crossed ? previousRoute : portalRouteFromPosition( physicalPortal, current );
			if ( ! portal ) return [];
			const entry = portal.entry.position;
			const dx = current.x - entry[ 0 ], dy = current.y - entry[ 1 ], dz = current.z - entry[ 2 ];
			return [ { portal, distanceSq: dx * dx + dy * dy + dz * dz, crossed } ];
		} );
		const crossed = candidates.filter( ( candidate ) => candidate.crossed ).sort( ( a, b ) => a.distanceSq - b.distanceSq )[ 0 ];
		const inRange = candidates.filter( ( candidate ) => candidate.distanceSq <= 32 * 32 );
		const target = crossed || inRange.filter( ( candidate ) => candidate.portal.openView ).sort( ( a, b ) => a.distanceSq - b.distanceSq )[ 0 ] || inRange.sort( ( a, b ) => a.distanceSq - b.distanceSq )[ 0 ];
		if ( ! target ) {
			this.cancelUnneededPortalPreparations( null );
			this.clearPortalView();
			return;
		}

		const { portal } = target;
		const portalKey = portal.connectionKey || portal.id;
		this.cancelUnneededPortalPreparations( portalKey );
		if ( ! portal.openView ) this.clearPortalView();
		let preparation = this.portalPreparations.get( portalKey );
		const attempt = preparation?.attempt || 0;
		if ( preparation?.status === 'failed' && Date.now() >= preparation.retryAt ) {
			this.portalPreparations.delete( portalKey );
			preparation = null;
		}
		if ( ! preparation && this.remoteWorlds.has( portal.destinationWorldId ) ) {
			const cached = this.remoteWorlds.get( portal.destinationWorldId );
			preparation = { status: 'ready', connector: cached.connector, root: cached.root, portalAssets: cached.connector.assets };
			this.portalPreparations.set( portalKey, preparation );
		}
		if ( ! preparation ) {
			preparation = { status: 'loading', noticeShown: false, attempt, controller: new AbortController() };
			this.portalPreparations.set( portalKey, preparation );
			const signal = preparation.controller.signal;
			connector.preparePortal( portal, { signal, sourcePresenceConnector: this.worldPresence?.connector, onPortalView: async ( { connector: destination, assets } ) => {
				if ( signal.aborted ) return null;
				if ( ! portal.openView ) return null;
				preparation.connector = destination;
				preparation.portalAssets = assets;
				const root = await loadWorldPackage( destination, { assets, signal, materialContext: this.worldVillageMaterialContext } );
				if ( signal.aborted ) { disposeWorldPackage( root ); return null; }
				await this.installWorldComponents( root, destination, componentsThroughPriority( destination, 'visible', this.vegetationEnabled ) );
				root.name = `hosted-world:${portal.destinationWorldId}`;
				Object.assign( preparation, { connector: destination, root } );
				return { root };
			} } ).then( async ( prepared ) => {
			if ( signal.aborted ) { prepared.connector.close(); return; }
			const root = prepared.portalView?.root || await loadWorldPackage( prepared.connector, { assets: prepared.assets, signal, materialContext: this.worldVillageMaterialContext } );
			preparation.root = root;
			preparation.portalAssets = prepared.assets;
			if ( signal.aborted ) { this.disposeUncommittedWorldComponents( root ); prepared.connector.close(); return; }
			await this.installWorldComponents( root, prepared.connector, componentsThroughPriority( prepared.connector, 'visible', this.vegetationEnabled ) );
			await appendWorldPackageAssets( prepared.connector, root, prepared.assets, { signal } );
			if ( signal.aborted ) { this.disposeUncommittedWorldComponents( root ); prepared.connector.close(); return; }
				root.name = `hosted-world:${portal.destinationWorldId}`;
				Object.assign( preparation, { status: 'ready', connector: prepared.connector, root } );
				preparation.portalTransfer = this.portalTransferStatus( prepared.connector );
				this.remoteWorlds.set( portal.destinationWorldId, { connector: prepared.connector, root } );
			} ).catch( ( error ) => {
				if ( signal.aborted ) {
					this.disposeUncommittedWorldComponents( preparation.root );
					preparation.connector?.close();
					if ( this.portalPreparations.get( portalKey ) === preparation ) this.portalPreparations.delete( portalKey );
					return;
				}
				preparation.retryAt = Date.now() + Math.min( 60000, 2500 * 2 ** preparation.attempt );
				Object.assign( preparation, { status: 'failed', error, attempt: preparation.attempt + 1 } );
				console.warn( `Could not prepare portal ${portalKey}`, error );
			} );
		}
		const portalAgreed = preparation.connector && matchingPortalAgreement( connector.worldId, portal, preparation.connector.manifest );
		const portalTransfer = preparation.connector ? portalAgreed ? this.portalTransferStatus( preparation.connector, selectedWorldAppearance( preparation.entrySelection, preparation.connector.manifest, { persist: false } ) ) : { allowed: false, reason: 'The destination world has not agreed to this portal route and scale' } : preparation.portalTransfer;
		if ( preparation.status === 'ready' && ( preparation.connector?.manifest?.entryPoints?.length || preparation.connector?.manifest?.avatarOptions?.length ) && ! preparation.entrySelectionPromise ) {
			preparation.entrySelectionReady = false;
			preparation.entrySelectionPromise = chooseWorldAdmission( preparation.connector.manifest ).then( entry => { preparation.entrySelection = entry; } ).catch( error => { preparation.entrySelectionError = error; } ).finally( () => { preparation.entrySelectionReady = true; } );
		}
		if ( portal.openView && preparation.root && portalTransfer?.allowed ) {
			if ( this.portalViewId !== portalKey ) this.clearPortalView();
			this.portalViewId = portalKey;
			this.portalView.setTarget( preparation.root, portal );
			mapPortalCamera( this.camera, this.portalView.camera, portal.entry, portal.exit, portal.scaleRatio );
			this.streamPortalViewObjects( preparation, this.portalView.camera );
		} else {
			this.clearPortalView();
		}
		if ( portal.openView && portalTransfer?.allowed && preparation.connector && preparation.portalAssets ) {
			const destination = preparation.connector;
			const ambience = ( destination.manifest.components || [] ).filter( component => component.type === 'elsemesh.ambient-audio/1' );
			const mappedListener = mapPortalPosition( current, portal.entry, portal.exit, portal.scaleRatio );
			const seaLevel = destination.manifest.rules?.seaLevel;
			const destinationHour = this.getWorldTimeOfDay( destination.worldId, destination.manifest.experience );
			const destinationDaylight = Number.isFinite( destinationHour ) ? 1 - MathUtils.smoothstep( - sunDirectionFromTime( destinationHour ).y, 0.02, 0.18 ) : null;
			const destinationUnderwater = Number.isFinite( seaLevel ) && mappedListener.y < seaLevel;
			const gains = resolveWorldAmbientAudioGains( destination.manifest.experience, {
				components: ambience, timeOfDay: destinationHour, daylight: destinationDaylight,
				underwater: destinationUnderwater, listenerPosition: mappedListener, seaLevel,
			} );
			this.audio?.setPortalAmbience?.( destination.worldId, ambience, preparation.portalAssets, {
				portal,
				gain: portalAudioProximityGain( Math.sqrt( target.distanceSq ) ),
				gains,
			} );
		} else this.audio?.setPortalAmbience?.( null );

		if ( ! crossed ) return;
		if ( preparation.status === 'ready' ) {
			if ( preparation.entrySelectionPromise && ! preparation.entrySelectionReady ) {
				this.camera.position.copy( previous );
				this.portalPreviousPosition.copy( previous );
				this.holdPlayerAtPortal( previous );
				return;
			}
			if ( preparation.entrySelectionError ) {
				this.camera.position.copy( previous );
				this.portalPreviousPosition.copy( previous );
				this.holdPlayerAtPortal( previous );
				if ( ! preparation.entrySelectionNoticeShown ) {
					preparation.entrySelectionNoticeShown = true;
					this.ui?.ui?.toast( 'Could not choose an arrival point for this ThruHold', 3500 );
				}
				return;
			}
			if ( ! portalTransfer?.allowed ) {
				this.holdPlayerAtPortal( previous );
				if ( ! preparation.admissionBlockedNoticeShown ) {
					preparation.admissionBlockedNoticeShown = true;
					this.ui?.ui?.toast( portalTransfer?.reason || 'This ThruHold does not accept this avatar or vehicle', 3500 );
				}
				return;
			}
			this.enterWorldPortal( portal, preparation, previous, preparation.entrySelection, portalTransfer.appearance ).catch( ( error ) => {
				this.portalAdmissionPending = null;
				this.camera.position.copy( previous );
				this.portalPreviousPosition.copy( previous );
				this.holdPlayerAtPortal( previous );
				console.error( 'Could not enter portal destination', error );
				this.ui?.ui?.toast( 'Could not enter this ThruHold', 3500 );
			} );
			return;
		}

		// Never expose an empty destination: hold the camera on the entry side until its
		// signed manifest and prioritized destination assets are ready.
		this.camera.position.copy( previous );
		this.portalPreviousPosition.copy( previous );
		this.holdPlayerAtPortal( previous );
		if ( ! preparation.noticeShown ) {
			preparation.noticeShown = true;
			this.ui?.ui?.toast( preparation.status === 'failed' ? 'This portal could not load its destination' : 'Preparing the next ThruHold…', 3500 );
		}

	}

	holdPlayerAtPortal( previous ) {
		const mode = this.player.mode;
		if ( mode === 'boat' || mode === 'deck' ) {
			const snapshot = this.portalVehiclePreviousState;
			if ( snapshot?.controller === this.activeHostedBoat?.boat.controller ) {
				snapshot.controller.acceptTransfer( snapshot.state, snapshot.controller.maxSpeed );
				this.player.mode = snapshot.mode;
				this.player.deckPos.copy( snapshot.deckPos );
				this.player.deckYaw = snapshot.deckYaw;
			}
			this.camera.position.copy( previous );
			return;
		}
		const velocity = this.player.velocity.clone();
		this.camera.position.copy( previous );
		this.player.setHostedWorldPose( previous, this.player.yaw, this.player.pitch );
		this.player.velocity.copy( velocity );
		this.player.mode = mode;
	}

	portalTransferStatus( destinationConnector, appearance = this.worldPresence?.appearance || loadAppearance() ) {
		const policy = avatarPolicy( destinationConnector.manifest.rules );
		const profileId = avatarProfileId( appearance );
		if ( ! [ 'boat', 'deck' ].includes( this.player.mode ) ) {
			const admittedAppearance = appearanceForAllowedProfiles( appearance, policy.allowedProfiles );
			if ( ! admittedAppearance ) return { allowed: false, reason: 'This ThruHold does not accept any avatar profile available here' };
			return avatarProfileId( admittedAppearance ) === profileId ? { allowed: true } : { allowed: true, appearance: admittedAppearance, substituted: true };
		}
		const sourceController = this.activeHostedBoat?.boat.controller;
		if ( ! sourceController ) return { allowed: false, reason: 'The current vehicle cannot be transferred' };
		if ( ! this.activeHostedVehicleType ) return { allowed: false, reason: 'The current vehicle has no registered transfer type' };
		const acceptedVehicles = vehiclePolicy( destinationConnector.manifest.rules );
		if ( ! acceptedVehicles.enabled ) return { allowed: false, reason: 'This ThruHold does not accept vehicles' };
		const vehicleComponent = destinationConnector.manifest.components.find( component => worldComponentDescriptor( component.type )?.vehicle === true );
		if ( ! vehicleComponent ) return { allowed: false, reason: 'This ThruHold has no compatible vehicle berth' };
		if ( vehicleComponent.type !== this.activeHostedVehicleType ) return { allowed: false, reason: 'This ThruHold does not support the current vehicle type' };
		let allowedProfiles = policy.allowedProfiles;
		if ( acceptedVehicles.allowedCombinations ) {
			const pairedProfiles = acceptedVehicles.allowedCombinations.filter( pair => pair.vehicleType === vehicleComponent.type ).map( pair => pair.avatarProfileId );
			allowedProfiles = allowedProfiles === null ? pairedProfiles : pairedProfiles.filter( id => allowedProfiles.includes( id ) );
		}
		const admittedAppearance = appearanceForAllowedProfiles( appearance, allowedProfiles );
		if ( ! admittedAppearance ) return { allowed: false, reason: 'This ThruHold does not accept an available avatar and vehicle combination' };
		const admittedProfileId = avatarProfileId( admittedAppearance );
		const combinedComplexity = destinationConnector.manifest.rules.avatarComplexity + worldComponentDescriptor( vehicleComponent.type ).complexityTriangles;
		if ( combinedComplexity > acceptedVehicles.maxCombinedComplexity ) return { allowed: false, reason: 'This vehicle exceeds the ThruHold complexity limit' };
		return admittedProfileId === profileId ? { allowed: true, maxSpeed: acceptedVehicles.maxSpeed } : { allowed: true, maxSpeed: acceptedVehicles.maxSpeed, appearance: admittedAppearance, substituted: true };
	}

	clearPortalView() {

		this.audio?.setPortalAmbience?.( null );
		this.portalView?.setTarget( null, null );
		this.portalViewId = null;

	}

	cancelUnneededPortalPreparations( targetPortalId ) {
		for ( const [ portalId, preparation ] of this.portalPreparations ) {
			if ( portalId === targetPortalId || preparation.status !== 'loading' ) continue;
			preparation.controller?.abort( new DOMException( 'Portal is no longer in view', 'AbortError' ) );
			this.disposeUncommittedWorldComponents( preparation.root );
			preparation.connector?.close();
			this.portalPreparations.delete( portalId );
		}

	}

	disposeUncommittedWorldComponents( root ) {
		for ( const component of root?.userData?.worldComponents || [] ) {
			if ( component !== this.vegetation ) component.dispose?.();
		}
		if ( root?.userData ) root.userData.worldComponents = [];
		disposeWorldPackage( root );

	}

	async enterWorldPortal( portal, preparation, previous, entrySelection = null, admittedAppearance = null ) {

		const sourceConnector = this.worldConnector;
		const destinationConnector = preparation.connector;
		const destinationRoot = preparation.root;
		this.clearPortalView();
		const sourceVehicleMode = this.player.mode;
		const sourceVehicle = [ 'boat', 'deck' ].includes( sourceVehicleMode ) ? this.activeHostedBoat?.boat.controller?.transferState() : null;
		const deckPosition = this.player.deckPos.clone();
		const deckYaw = this.player.deckYaw;
		const arrival = entrySelection ? {
			position: new Vector3( ...entrySelection.position ), velocity: new Vector3(), yaw: entrySelection.yaw, pitch: entrySelection.pitch ?? - 0.1,
		} : mapPortalPlayerState( {
			position: this.camera.position, velocity: this.player.velocity,
			yaw: this.player.yaw, pitch: this.player.pitch,
		}, portal.entry, portal.exit, portal.scaleRatio );
		this.portalAdmissionPending = { position: previous.clone() };
		this.camera.position.copy( previous );
		this.portalPreviousPosition.copy( previous );
		this.holdPlayerAtPortal( previous );
		const arrivalPlayer = { ...this.player, position: new Vector3( arrival.position.x, arrival.position.y - 1.62, arrival.position.z ), yaw: arrival.yaw, pitch: arrival.pitch };
		const arrivalAppearance = admittedAppearance || selectedWorldAppearance( entrySelection, destinationConnector.manifest );
		const admissionSession = new WorldPresenceSession( { connector: destinationConnector, parent: destinationRoot, appearance: arrivalAppearance, avatarOptionId: entrySelection?.avatarOptionId || '', entryPointId: entrySelection?.id || '', onDoorStates: createWorldDoorAudioObserver( this.audio, destinationConnector ) } );
		try {
			await admissionSession.admit( arrivalPlayer, undefined, { yaw: arrival.yaw } );
		} catch ( error ) {
			admissionSession.dispose();
			this.portalAdmissionPending = null;
			this.camera.position.copy( previous );
			this.portalPreviousPosition.copy( previous );
			this.holdPlayerAtPortal( previous );
			this.ui?.ui?.toast( error.message === 'presence_full' ? 'This ThruHold has reached its visitor limit' : 'Could not enter this ThruHold', 3500 );
			return;
		}
		this.portalAdmissionPending = null;
		this.deactivateHostedWorld();
		this.worldBackgroundLoads.get( sourceConnector.worldId )?.abort();
		this.worldBackgroundLoads.delete( sourceConnector.worldId );
		this.scene.remove( this.linkedWorldRoot );
		unregisterWorldPackageCollisions( this.linkedWorldRoot, this.hostedColliders );
		this.linkedWorldRoot = destinationRoot;
		registerWorldPackageCollisions( destinationRoot, this.hostedColliders );
		this.scene.add( destinationRoot );
		this.worldConnector = destinationConnector;
		this.updateConnectionDiagnosticsProvider();
		this.player.setWorldRules( destinationConnector.manifest.rules, movementProfileSelection( destinationConnector.manifest, avatarProfileId( arrivalAppearance ) ) );
		G.seaLevel.value = worldSeaLevel( destinationConnector.manifest.rules ) ?? 0;
		this.player.setHostedWorldPose( arrival.position, arrival.yaw, arrival.pitch );
		this.activateHostedWorld( destinationRoot, destinationConnector, admissionSession );
		if ( sourceVehicle ) {
			const destinationBoat = this.activeHostedBoat?.boat.controller;
			const policy = vehiclePolicy( destinationConnector.manifest.rules );
			const mappedVehicle = mapPortalVehicleState( sourceVehicle, portal.entry, portal.exit, portal.scaleRatio );
			destinationBoat.acceptTransfer( { ...sourceVehicle, ...mappedVehicle }, policy.maxSpeed );
			this.player.mode = sourceVehicleMode;
			this.player.deckPos.copy( deckPosition );
			this.player.deckYaw = deckYaw;
		}
		this.remoteWorlds.set( destinationConnector.worldId, { connector: destinationConnector, root: destinationRoot } );
		this.streamWorldRemainder( destinationConnector, destinationRoot );

		this.player.velocity.set( arrival.velocity.x, arrival.velocity.y, arrival.velocity.z );
		this.portalPreviousPosition.copy( this.camera.position );
		this.cancelUnneededPortalPreparations( null );
		this.portalPreparations.clear();
		sourceConnector.close();

		const url = new URL( location.href );
		url.searchParams.set( 'worldId', destinationConnector.worldId );
		url.searchParams.delete( 'nodeId' );
		url.searchParams.delete( 'gateway' );
		const providers = destinationConnector.providers?.length ? destinationConnector.providers : [ { nodeId: destinationConnector.nodeId, gateway: destinationConnector.gateway } ];
		for ( const provider of providers ) {
			url.searchParams.append( 'nodeId', provider.nodeId );
			url.searchParams.append( 'gateway', provider.gateway );
		}
		history.replaceState( null, '', url );
		rememberWorldVisit( {
			pageURL: location.href,
			worldId: destinationConnector.worldId,
			nodeId: destinationConnector.nodeId,
			gateway: destinationConnector.gateway,
			providers: destinationConnector.providers,
			directory: destinationConnector.directory,
			title: destinationConnector.manifest.title,
		} );
		document.title = `${destinationConnector.manifest.title} · ElseMesh`;
		const arrivalProfile = Object.values( AVATAR_STYLES ).find( profile => profile.profileId === avatarProfileId( arrivalAppearance ) );
		this.ui?.ui?.toast( `Entered ${destinationConnector.manifest.title}${arrivalProfile && arrivalAppearance.style !== selectedWorldAppearance( entrySelection, destinationConnector.manifest, { persist: false } ).style ? ` · using ${arrivalProfile.label}` : ''}`, 3200 );

	}

	_frame( dt ) {

		this.input.beginFrame();
		GPU.beginFrame();
		FrameUniforms.fields.frameIndex.value = GPU.frame;
		const s = this.settings;
		this.updateFPS();
		this.hud?.setStats( { fps: this.fps, frameMs: this.frameMs, cpuMs: this.cpuMs, gpuMs: this.frameWorkMeter?.gpuMilliseconds() } );
		G.dt.value = dt;
		const activeExperience = this.remoteWorldActive ? this.activeHostedExperience : this.localWorldExperience;
		if ( activeExperience?.environment?.timeOfDay?.engineOverride === true && s.timeSpeed !== 0 ) s.timeOfDay = ( s.timeOfDay + dt * s.timeSpeed + 24 ) % 24;

		// ---- player / boat (boat physics first so the cameras follow this frame's pose)
		if ( this.input.hit( 'KeyF' ) ) this.setFreeCam( ! this.freeCam );
		if ( this.input.hit( 'KeyT' ) ) this.toggleTime();
		if ( this.input.hit( 'KeyL' ) ) {

			const on = this.localLights.toggleFlashlight();
			if ( this.ui ) this.ui.ui.toast( on ? 'Flashlight on' : 'Flashlight off' );

		}

		if ( this.input.hit( 'KeyM' ) && this.audio ) {

			this.audio.setMuted( ! this.audio.muted );
			if ( this.ui ) this.ui.ui.toast( this.audio.muted ? 'Sound off' : 'Sound on' );

		}
		if ( this.remoteWorldActive ) {
			if ( ! this.activeHostedOcean ) updateHostedShoreWetness( this.linkedWorldRoot );
			const hostedBoat = this.activeHostedBoat?.boat.controller;
			this.portalVehiclePreviousState = [ 'boat', 'deck' ].includes( this.player.mode ) && hostedBoat ? {
				controller: hostedBoat, state: hostedBoat.transferState(), mode: this.player.mode,
				deckPos: this.player.deckPos.clone(), deckYaw: this.player.deckYaw,
			} : null;
			if ( this.player.hostedSeaLevel !== null ) {
				this.fft.update( dt, this.fixedSimulationTime );
				this.seaDetail.update( dt );
				this.hostedQuery.setCamera( this.camera.position.x, this.camera.position.z );
				this.hostedQuery.setPoint( this.player.slot, this.player.position.x, this.player.position.z );
				hostedBoat?.queueQueries();
				if ( ! this.activeHostedOcean ) {
					if ( hostedBoat ) this.wake?.update( dt );
					this.hostedQuery.update();
				}
				hostedBoat?.update( dt );
				this.player.waterH = this.player.waterHeight();
				this.player.waterMean = this.player.waterMean === null ? this.player.waterH : this.player.waterMean + ( this.player.waterH - this.player.waterMean ) * ( 1 - Math.exp( - dt / 4 ) );
			}
			if ( this.activeHostedOcean ) {
				// The packaged ocean mesh uses the shared water surface, so keep its
				// shore simulation, breakers, spray, and camera query advancing while hosted.
				updateWorldOceanFrame( {
					dt, camera: this.camera, waterHeight: this.cameraWaterHeight ?? 0,
					marineSnowUnderwater: this.camera.position.y < ( this.cameraWaterHeight ?? 0 ) + LENS_REACH,
					query: this.hostedQuery, wake: this.wake, caustics: this.caustics, marineSnow: this.marineSnow, airMotes: this.airMotes,
					shoreSim: this.hostedSurfaceState?.surface.shoreSim || null,
					underwaterLighting: this.underwaterLighting, breakers: this.hostedBreakers || this.breakers, spray: this.spray,
				} );
			}
			this.updatePlayerInput( dt, 'hosted', this.activeHostedExperience, this.activeHostedExtensions );
			dispatchWorldBehaviorHooks( this.activeHostedExperience, 'onWorldFrame', { app: this, mode: 'hosted', dt, extensions: this.activeHostedExtensions } );
			this.dispatchWorldFrameEvent( this.activeHostedExperience, this.activeHostedExtensions, this.activeHostedWorldId, dt, G.time.value, this.player, { mode: 'hosted' } );
			this.updateWorldPortals();
			this.updateWorldStreaming();
			this.worldPresence?.update( dt, this.player, undefined, this.renderLoadBias );
			updateWorldPackageLOD( this.linkedWorldRoot, this.camera, this.renderLoadBias );
		}
		else {

			this.boatCtl.update( dt );
			this.boatSpray.update( dt );
			this.updatePlayerInput( dt, 'builtin', this.localWorldExperience, this.localWorldExtensions );
			dispatchWorldBehaviorHooks( this.localWorldExperience, 'onWorldFrame', { app: this, mode: 'builtin', dt, extensions: this.localWorldExtensions } );
			this.dispatchWorldFrameEvent( this.localWorldExperience, this.localWorldExtensions, 'elsemesh:local', dt, G.time.value, this.player, { mode: 'builtin' } );

		}
		this.updateSun();

		this.atmosphere.update( dt, this.camera.position.y );
		this.applyAtmosphereReadback();

		if ( this.remoteWorldActive ) {

			const waterSample = this.player.hostedSeaLevel !== null && this.hostedQuery.cpuValid ? this.hostedQuery.cpu[ 0 ] : this.player.hostedSeaLevel;
			this.cameraWaterHeight = Number.isFinite( waterSample ) ? waterSample : null;
			G.cameraUnderwater.value = this.player.hostedSeaLevel !== null && this.camera.position.y < this.cameraWaterHeight - LENS_REACH ? 1 : 0;
			G.cameraWaterHeight.value = this.cameraWaterHeight ?? G.seaLevel.value;
			if ( this.clouds ) this.clouds.update( dt, this.camera );
			this.environment.update( dt );
			this.updateWorldComponents( this.linkedWorldRoot, dt, this.camera );

		} else {

			// ---- water simulation
			this.fft.update( dt, this.fixedSimulationTime );
			this.seaDetail.update( dt );
			this.boatCtl.queueQueries();
			updateWorldOceanFrame( {
				dt, camera: this.camera, waterHeight: this.cameraWaterHeight ?? 0,
				marineSnowUnderwater: this.camera.position.y < ( this.cameraWaterHeight ?? 0 ) + LENS_REACH,
				query: this.query, wake: this.wake, caustics: this.caustics, marineSnow: this.marineSnow, airMotes: this.airMotes,
				shoreSim: this.shoreSim, underwaterLighting: this.underwaterLighting, breakers: this.breakers, spray: this.spray,
			} );
			if ( this.query.cpuValid ) {

			const h0 = this.query.cpu[ 0 ];
			const h = Number.isFinite( h0 ) ? h0 : ( this.cameraWaterHeight ?? 0 );
			G.cameraUnderwater.value = this.camera.position.y < h - LENS_REACH ? 1 : 0;
			G.cameraWaterHeight.value = h;
			this.cameraWaterHeight = h;

			}

		if ( this.clouds ) this.clouds.update( dt, this.camera );
		this.environment.update( dt );

		// ---- world
		this.oceanLOD.update( this.camera );
		this.terrain.update( this.camera );
		this.rocks.update( this.camera );
		this.debris.update( this.camera );
		this.reef.update( dt, this.camera.position );
		this.village.update( dt );
		if ( this.vegetation && ! this.remoteWorldActive ) this.vegetation.update( dt, this.camera );
		if ( this.localWorldComponentRoot && ! this.remoteWorldActive ) this.updateWorldComponents( this.localWorldComponentRoot, dt, this.camera );
		if ( this.whale ) {
			this.whale.group.visible = ! this.remoteWorldActive;
			if ( ! this.remoteWorldActive ) this.whale.update( dt, this.camera );
		}
		this.boat.sync( this.boatCtl );
		this.boat.update( dt );
		if ( this.wildlife ) this.wildlife.update( dt, this.camera, this.freeCam ? null : this.player );

		}

		this.localLights.update( this.camera, dt, { includeDefaultSources: ! this.remoteWorldActive } );

		// ---- render
		G.exposure.value = s.exposure;
		updateCameraVelocity( this.camera );
		this.post.lens.update( dt, this.camera.position.y < ( this.cameraWaterHeight ?? 0 ) );
		if ( this.post.flare ) {

			this.post.flare.setDepthHeight( this.sceneRenderer.sceneRT.height );
			this.post.flare.update( this.camera, dt, { aboveWater: this.camera.position.y > ( this.cameraWaterHeight ?? 0 ) - 0.02 } );

		}

		// the post chain sets the TAAU jitter + internal size and writes the camera into the frame
		// uniforms (setFrameCamera); shadows then render with this frame's sun and camera
		this.post.beginFrame();
		this.underwater.updateCamera( this.camera );
		const windRoot = this.linkedWorldRoot || this.scene;
		advanceWorldWindField( windRoot, dt, G.windDir.value, G.windSpeed.value );
		setWorldWindFrame( windRoot, FrameUniforms.fields );
		this.renderSunShadows();
		const portalViewRoot = this.portalView.render( performance.now(), this.camera, this.renderLoadBias, this.linkedWorldRoot );
		if ( this.remoteWorldActive && portalViewRoot === this.linkedWorldRoot ) this.updateWorldComponents( this.linkedWorldRoot, 0, this.camera );
		this.sceneRenderer.render();
		if ( this.post.flare ) this.post.flare.kernel.dispatch( 1 );
		this.post.render();
		this.post.endFrame();
		this.frameWorkMeter?.end();
		GPU.submit();
		this.profiler.update( dt );

		this.updateAudio( dt );
		this.updateNavigationHUD( this.camera, this.player, this.activeHostedExperience || this.worldConnector?.manifest?.experience || this.localWorldExperience );
		if ( this.ui ) this.ui.update( dt );
		this.input.endFrame();

	}

	updatePlayerInput( dt, mode, experience, extensions ) {

		if ( dispatchWorldBehaviorHooks( experience, 'onWorldBlocksPlayerInput', { app: this, mode, extensions } ) ) return false;
		if ( this.freeCam ) this.updateFreeCamera( dt );
		else if ( mode === 'hosted' ) this.player.updateHostedWorld( dt );
		else this.player.update( dt );
		return true;

	}

	handleWorldKeyDown( event ) {

		const hosted = this.remoteWorldActive;
		const experience = hosted ? this.activeHostedExperience : this.localWorldExperience;
		const extensions = hosted ? this.activeHostedExtensions : this.localWorldExtensions;
		const worldId = hosted ? this.activeHostedWorldId : 'elsemesh:local';
		void dispatchWorldInputExtensionEvent( experience, extensions, 'down', event, { app: this, worldId, isCurrent: () => this.isCurrentWorldExtensions( extensions ) } ).catch( error => console.error( 'World input extension event failed:', error ) );
		const claimedByBehavior = dispatchWorldBehaviorHooks( experience, 'onWorldKeyDown', { app: this, event, extensions } );
		return claimedByBehavior || extensions?.subscribes?.( 'elsemesh.world.input/1' ) === true;

	}

	handleWorldKeyUp( event ) {

		const hosted = this.remoteWorldActive;
		const experience = hosted ? this.activeHostedExperience : this.localWorldExperience;
		const extensions = hosted ? this.activeHostedExtensions : this.localWorldExtensions;
		const worldId = hosted ? this.activeHostedWorldId : 'elsemesh:local';
		void dispatchWorldInputExtensionEvent( experience, extensions, 'up', event, { app: this, worldId, isCurrent: () => this.isCurrentWorldExtensions( extensions ) } ).catch( error => console.error( 'World input extension event failed:', error ) );

	}

	// Internal render resolution relative to output. PostFX can keep the canvas at a larger scale
	// and upscale its targets; the hosted-package path scales its canvas and scene directly.
	setRenderScale( v ) {

		const scale = MathUtils.clamp( Math.round( v * 20 ) / 20, 0.35, 1 );
		if ( this.backend === 'webgl' ) {
			this.settings.renderScale = scale;
			this.webglFallback?.setRenderScale( scale );
			return;
		}
		const hasPost = Boolean( this.post );
		const canvasScale = hasPost ? Math.max( this.desktopCanvasScale, scale ) : scale;
		const postScale = hasPost ? scale / canvasScale : 1;
		if ( scale === this.settings.renderScale && this.engine.renderScale === canvasScale && ( ! hasPost || this.post.scale === postScale ) ) return;
		this.settings.renderScale = scale;
		if ( this.engine.renderScale !== canvasScale ) this.engine.setRenderScale( canvasScale );
		if ( hasPost && this.post.scale !== postScale ) this.post.setScale( postScale );
		if ( this.clouds ) this.clouds.resolutionScale = postScale;

	}

	async ensureLocalAmbientAudio() {

		if ( this.localAmbientAudio || this.localAmbientAudioFailed || this.localAmbientAudioPromise ) return this.localAmbientAudioPromise;
		const worldPackage = this.worldPackage;
		const source = worldPackage?.source;
		const rawComponents = ( source?.components || [] ).filter( component => component.type === 'elsemesh.ambient-audio/1' );
		if ( ! rawComponents.length ) { this.localAmbientAudioFailed = true; return null; }
		const connector = createBundledWorldAssetConnector( source, worldPackage.assets?.assetURLs );
		this.localAmbientAudioPromise = loadWorldComponentAssets( rawComponents, worldPackage.assets?.assetURLs ).then( assets => {
			if ( this.worldPackage !== worldPackage ) return null;
			for ( const [ assetID, bytes ] of assets ) connector.assets.set( assetID, bytes );
			this.localAmbientAudio = { connector, components: rawComponents.map( worldComponentRuntimeRecord ) };
			return this.localAmbientAudio;
		} ).catch( error => {
			this.localAmbientAudioFailed = true;
			console.warn( 'Built-in world ambience could not be loaded:', error );
			return null;
		} );
		return this.localAmbientAudioPromise;

	}

	updateAudio( dt ) {

		if ( ! this.audio ) return;
		if ( ! this.remoteWorldActive && ! this.audio.enabled ) {
			this.audio.setWorldAmbience( null, [] );
			return;
		}
		const cam = this.camera;
		const p = cam.position;
		const f = this._af || ( this._af = { fwd: new Vector3(), up: new Vector3() } );
		cam.getWorldDirection( f.fwd );
		f.up.set( 0, 1, 0 ).applyQuaternion( cam.quaternion );
		const listener = { position: p, forward: f.fwd, up: f.up };
		if ( this.remoteWorldActive && this.worldConnector ) {
			const connector = this.worldConnector;
			const components = ( connector.manifest.components || [] ).filter( ( component ) => component.type === 'elsemesh.ambient-audio/1' );
			const timeOfDay = this.getWorldTimeOfDay( connector.worldId, connector.manifest.experience );
			const h = this.cameraWaterHeight ?? G.seaLevel.value;
			const gains = resolveWorldAmbientAudioGains( connector.manifest.experience, {
				components, timeOfDay, daylight: 1 - G.night.value,
				underwater: p.y < h, listenerPosition: p, seaLevel: h,
			} );
			this.audio.setWorldAmbience( connector.worldId, components, connector.assets, { gains } );
			if ( this.audio.enabled ) {
				const boat = this.activeHostedBoat?.boat.controller;
				this.audio.updateWorldAudio( dt, {
					listener,
					underwater: p.y < h ? 1 : 0,
					depthBelowSurface: Math.max( 0, h - p.y ),
					daylight: 1 - G.night.value,
					timeOfDay,
					boat: boat ? {
						active: boat.driven, rpm: boat.rpm, speed: boat.velocity.length(), position: boat.model.group.position,
						listenerInside: this.player.mode === 'boat' && this.player.camMode === 'first',
					} : undefined,
				} );
			}
			return;
		}
		const localAudio = this.localAmbientAudio;
		if ( ! localAudio ) this.ensureLocalAmbientAudio();
		if ( ! this.audio.enabled ) return;
		const h = this.cameraWaterHeight ?? 0;
		const coast = this.terrainData.coastDistance( p.x, p.z ).d;
		const timeOfDay = this.getWorldTimeOfDay( 'elsemesh:local', this.localWorldExperience );
		let worldAudioBeds = false;
		if ( localAudio ) {
			const components = localAudio.components;
			const gains = resolveWorldAmbientAudioGains( this.localWorldExperience, {
				components, timeOfDay, daylight: 1 - G.night.value,
				underwater: p.y < h, listenerPosition: p, seaLevel: h,
			} );
			this.audio.setWorldAmbience( 'elsemesh:local', components, localAudio.connector.assets, { gains } );
			worldAudioBeds = true;
		} else this.audio.setWorldAmbience( null, [] );
		this.audio.update( dt, {
			listener,
			underwater: p.y < h ? 1 : 0,
			depthBelowSurface: Math.max( 0, h - p.y ),
			surfIntensity: Math.min( 1, this.shore.amplitude.value / 0.6 ),
			distanceToShore: Math.abs( coast ),
			coastDistance: coast,
			waveHeight: this.shore.amplitude.value * 2,
			windSpeed: G.windSpeed.value,
			windDir: G.windDir.value,
			daylight: 1 - G.night.value,
			nearPier: !! this.worldLayout && Math.abs( p.x - this.worldLayout.pier.x ) < 12 && p.z > this.worldLayout.pier.zStart - 5 && p.z < this.worldLayout.pier.zEnd + 8,
			boat: {
				active: this.boatCtl.driven, rpm: this.boatCtl.rpm, throttle: this.boatCtl.throttle, speed: this.boatCtl.velocity.length(),
				position: this.boat.group.position, listenerInside: this.player.mode === 'boat' && this.player.camMode === 'first',
			},
		}, { worldAudioBeds } );

	}

}

function componentAssetIDs( component ) {
	return worldComponentAssetIDs( component );
}

function componentsThroughPriority( connector, through, vegetationEnabled ) {
	const ranks = { visible: 0, nearby: 1, background: 2 };
	const end = ranks[ through ];
	return new Set( ( connector.manifest.components || [] )
		.filter( ( component ) => ( vegetationEnabled || ! isVegetationWorldComponent( component ) ) && ( ranks[ component.priority || 'visible' ] ?? 0 ) <= end )
		.map( ( component ) => component.id ) );
}
