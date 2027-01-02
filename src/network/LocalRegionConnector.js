import { validateWorldExperience } from './WorldExperience.js';
import { collisionLookaheadDistance, collisionPathStatus, sweptCollisionCellKeys } from './CollisionFrontier.js';
import { PLAYER_EYE_HEIGHT } from '../player/PlayerDimensions.js';
import { parseGLB } from '../engine/loaders/GLTF.js';
import { fetchGLBWithCoarseKTX2 } from '../engine/loaders/GLBRange.js';
import { isWorldID } from './WorldIdentity.js';
import { movementProfileParameters, playerCapsuleParameters } from './WorldRules.js';
import { validateWorldAvatarOptions } from './WorldSource.js';
import { LocalRegionDiskCache } from './LocalRegionDiskCache.js';
import { localRegionStaticModelSets, localRegionVisualStreamingBounds } from './LocalRegionStaticModels.js';
import { decodeStaticModelInstanceSet, MAX_STATIC_MODEL_INSTANCE_SET_BYTES, STATIC_MODEL_INSTANCE_SET_ASSET_KIND } from './StaticModelInstanceSet.js';
import { worldComponentAssetIDs } from './WorldComponentRegistry.js';
import { PriorityRequestQueue } from './PriorityRequestQueue.js';
import { worldViewCellCoordinates } from './WorldViewCells.js';
import { WorldConnector } from './WorldConnector.js';
import { fetchWorldAssetFromCDN, isValidWorldAssetCDNURL, worldAssetCDNURL } from './WorldAssetCDN.js';
import { PriorityAssetCache, worldAssetMemoryCacheBudgetBytes } from './PriorityAssetCache.js';

const MAX_LOCAL_REGION_BYTES = 768 * 1024 * 1024;
// Reuse a full verified CDN object only for small range-backed region assets.
// Larger assets retain the provider's demand-driven range path.
const MAX_LOCAL_REGION_CDN_FULL_FETCH_BYTES = 16 * 1024 * 1024;
const LOCAL_REGION_PAYLOAD_NAMES = new Set( [ 'collision', 'visual' ] );
const MAX_LOCAL_REGION_DISK_WRITE_QUEUE_BYTES = 768 * 1024 * 1024;
const MAX_LOCAL_REGION_DISK_WRITE_BATCH_ENTRIES = 64;
// Warm cache reads are asynchronous OPFS operations. Keep a few known-small
// assets in flight, while bounding their combined resident bytes; misses and
// large assets continue through the single-asset path.
const LOCAL_REGION_CACHE_READ_CONCURRENCY = 3;
const LOCAL_REGION_CACHE_READ_BATCH_BYTES = 16 * 1024 * 1024;
const REGION_ASSET_FORBIDDEN_RETRY_INITIAL_MS = 1000;
const REGION_ASSET_FORBIDDEN_RETRY_MAX_MS = 30000;
const MAX_REGION_ASSET_FORBIDDEN_RETRIES = 4096;
const REGION_LEASE_RENEW_MS = 10000;
// Provisional shared request budget: browsers do not expose their per-origin
// connection limit. Two data requests leave control headroom in Chromium.
const REGION_DATA_REQUEST_LIMIT = 2;
// worldd's dynamic-provider gateway limits raw query strings to 4096 characters.
const LOCAL_REGION_CELL_QUERY_LIMIT = 4096;
// Keep cell-index responses comfortably below worldd's 1 MiB WebRTC response cap.
const LOCAL_REGION_CELL_BATCH_LIMIT = 32;
const LOCAL_REGION_CATALOG_BATCH_LIMIT = 128;
const MAX_LOCAL_REGION_PREVIEW_LAYERS = 16;
const LOCAL_REGION_CACHE_PRIORITY_RANK = Object.freeze( { visible: 1, nearby: 2, background: 3 } );
const EMPTY_GLB = createEmptyGlb();
const EXTERNAL_TEXTURE_ID = /^(?:sha256:[0-9a-f]{64}|source:[A-Za-z0-9_-]{1,2040})$/;
const LOCAL_REGION_ETAG = /^\"(?:sha256-[0-9a-f]{64}|source:[A-Za-z0-9_-]{1,2040})\"$/;
const LOCAL_MESH_LOD_SOURCE_ID = /^local-mesh-lod:(?:[A-Za-z0-9.!~*'()_-]|%[0-9A-F]{2})+:(?:[A-Za-z0-9.!~*'()_-]|%[0-9A-F]{2})*:(?:0|[1-9][0-9]{0,8})$/;

function isSourceTextureID( assetId ) {
	return typeof assetId === 'string' && assetId.startsWith( 'source:' );
}

function textureAssetETag( assetId ) {
	return isSourceTextureID( assetId ) ? `"${assetId}"` : null;
}

function createEmptyGlb() {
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

function requireValue( value, message ) {
	if ( ! value ) throw new Error( message );
}

function canonicalJSON( value ) {
	if ( Array.isArray( value ) ) return `[${value.map( canonicalJSON ).join( ',' )}]`;
	if ( value && typeof value === 'object' ) return `{${Object.keys( value ).sort().map( key => `${JSON.stringify( key )}:${canonicalJSON( value[ key ] )}` ).join( ',' )}}`;
	return JSON.stringify( value );
}

function cloneWorldExperience( experience ) {
	// This validated value is JSON data; avoid requiring structuredClone in older Chromium.
	return JSON.parse( JSON.stringify( validateWorldExperience( experience ) ) );
}

function isSpatialBoundsArray( bounds ) {
	return Array.isArray( bounds ) && bounds.length === 6 && bounds.every( Number.isFinite )
		&& bounds[ 0 ] <= bounds[ 3 ] && bounds[ 1 ] <= bounds[ 4 ] && bounds[ 2 ] <= bounds[ 5 ];
}

function isUnknownCollisionSource( source ) {
	if ( typeof source?.objectPath !== 'string' || source.objectPath.length === 0
		|| typeof source.status !== 'string'
		|| ! ( source.instanceIndex === null || Number.isSafeInteger( source.instanceIndex ) && source.instanceIndex >= 0 )
		|| ! ( source.boundsSource == null || typeof source.boundsSource === 'string' )
		|| ! isSpatialBoundsArray( source.bounds ) ) return false;
	return source.candidateBounds == null || Array.isArray( source.candidateBounds )
		&& source.candidateBounds.every( isSpatialBoundsArray );
}

function externalTextureAssetIDs( bytes ) {
	if ( ! ( bytes instanceof Uint8Array ) || bytes.byteLength < 20 ) return [];
	const header = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
	if ( header.getUint32( 0, true ) !== 0x46546c67 || header.getUint32( 4, true ) !== 2 || header.getUint32( 16, true ) !== 0x4e4f534a ) return [];
	const jsonLength = header.getUint32( 12, true );
	if ( jsonLength < 2 || jsonLength > bytes.byteLength - 20 ) return [];
	let document;
	try { document = JSON.parse( new TextDecoder().decode( bytes.subarray( 20, 20 + jsonLength ) ) ); } catch { return []; }
	return [ ...new Set( ( document.images || [] ).map( image => image.extensions?.EXT_elsemesh_asset_reference?.assetId )
		.filter( assetId => typeof assetId === 'string' && EXTERNAL_TEXTURE_ID.test( assetId ) ) ) ];
}

function localRegionCacheBudgetBytes() {
	return worldAssetMemoryCacheBudgetBytes();
}

function cellCoordinate( position, sizeMeters ) {
	const coordinate = Math.floor( position / sizeMeters );
	requireValue( Number.isSafeInteger( coordinate ), 'Local provider has a preview spawn outside the supported cell range' );
	return coordinate;
}

function deriveStartupCells( position, previewRegion, playerCapsule ) {
	const { cellSizeMeters } = previewRegion;
	const spawnFoot = [ position[ 0 ], position[ 1 ] - PLAYER_EYE_HEIGHT, position[ 2 ] ];
	return [ ...sweptCollisionCellKeys( spawnFoot, spawnFoot, {
		cellSizeMeters, radius: playerCapsule.radiusMeters, height: playerCapsule.heightMeters,
	} ) ]
		.map( key => key.split( ',' ).map( Number ) );
}

function abortIfNeeded( signal ) {
	if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
}

function hasEmbeddedCollisionShape( bytes ) {
	const parsed = parseGLB( bytes );
	return parsed.nodes.some( node => {
		const collision = node.extras?.elsemeshCollision;
		if ( collision?.coordinateSystem !== 'elsemesh-y-up-meters/1' ) return false;
		return [ 'boxes', 'spheres', 'capsules', 'taperedCapsules', 'convexes' ].some( key => Array.isArray( collision[ key ] ) && collision[ key ].length > 0 );
	} );
}

async function fetchJSON( url, signal, headers = {}, fetcher = fetch ) {
	const response = await fetcher( url, { credentials: 'omit', cache: 'no-store', signal, headers } );
	if ( ! response.ok ) throw new Error( `Local region provider returned HTTP ${response.status}` );
	return response.json();
}

async function fetchJSONBytes( url, signal, headers = {}, fetcher = fetch ) {
	const response = await fetcher( url, { credentials: 'omit', cache: 'no-store', signal, headers } );
	if ( ! response.ok ) throw new Error( `Local region provider returned HTTP ${response.status}` );
	const bytes = new Uint8Array( await response.arrayBuffer() );
	return { bytes, value: JSON.parse( new TextDecoder().decode( bytes ) ) };
}

function findBytes( haystack, needle, start = 0 ) {
	for ( let index = start; index <= haystack.byteLength - needle.byteLength; index ++ ) {
		let match = true;
		for ( let offset = 0; offset < needle.byteLength; offset ++ ) if ( haystack[ index + offset ] !== needle[ offset ] ) { match = false; break; }
		if ( match ) return index;
	}
	return - 1;
}

async function parseByteRangeResponse( response ) {
	const contentType = response.headers.get( 'Content-Type' ) || '';
	const multipart = contentType.match( /^multipart\/byteranges\s*;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i );
	if ( ! multipart ) {
		const contentRange = response.headers.get( 'Content-Range' )?.match( /^bytes (\d+)-(\d+)\/(\d+)$/ );
		requireValue( contentRange, 'Local region byte-range response has no valid Content-Range' );
		return [ { start: Number( contentRange[ 1 ] ), end: Number( contentRange[ 2 ] ), totalLength: Number( contentRange[ 3 ] ), bytes: new Uint8Array( await response.arrayBuffer() ) } ];
	}
	const boundary = multipart[ 1 ] || multipart[ 2 ];
	const body = new Uint8Array( await response.arrayBuffer() );
	const marker = new TextEncoder().encode( `--${boundary}` );
	const separator = new TextEncoder().encode( '\r\n--' );
	const headerSeparator = new TextEncoder().encode( '\r\n\r\n' );
	const decoder = new TextDecoder( 'ascii' );
	const parts = [];
	let cursor = 0;
	while ( cursor < body.byteLength ) {
		requireValue( findBytes( body, marker, cursor ) === cursor, 'Local region multipart byte-range boundary is invalid' );
		cursor += marker.byteLength;
		if ( body[ cursor ] === 0x2d && body[ cursor + 1 ] === 0x2d ) break;
		requireValue( body[ cursor ] === 0x0d && body[ cursor + 1 ] === 0x0a, 'Local region multipart byte-range part has no header separator' );
		cursor += 2;
		const headerEnd = findBytes( body, headerSeparator, cursor );
		requireValue( headerEnd >= 0, 'Local region multipart byte-range headers are truncated' );
		const headers = decoder.decode( body.subarray( cursor, headerEnd ) );
		const contentRange = headers.match( /(?:^|\r\n)Content-Range:\s*bytes (\d+)-(\d+)\/(\d+)(?:\r\n|$)/i );
		requireValue( contentRange, 'Local region multipart part has no valid Content-Range' );
		const start = Number( contentRange[ 1 ] ), end = Number( contentRange[ 2 ] ), totalLength = Number( contentRange[ 3 ] );
		cursor = headerEnd + headerSeparator.byteLength;
		const delimiter = findBytes( body, separator, cursor );
		requireValue( delimiter >= 0 && delimiter - cursor === end - start + 1, 'Local region multipart byte-range body length is invalid' );
		parts.push( { start, end, totalLength, bytes: body.slice( cursor, delimiter ) } );
		cursor = delimiter + 2;
	}
	return parts;
}

export class LocalRegionConnector {
	constructor( { localProvider, localMap, regionDiagnostics = false, worldId = '', nodeId = '', gateway = '', directory = '', providers = [], inviteTicket = null, identityRequired = false, accountSessionToken = '', inviteIdentityBindingPending = false, contentCapability = '', contentCapabilityExpiresAt = 0, inviteIdentityAuthenticated = !inviteTicket, visitorIdentity = null, zeroTierNodeId = '', zeroTierNetworkId = '', zeroTierGateway = '', zeroTierNodeRecord = null, remoteRequest = null, ownerConnector = null, ownerManifest = null, onConnectionTransfer = null, onConnectionTransferFailure = null, getConnectionDiagnostics = null, createWorldConnector = options => new WorldConnector( options ) } ) {
		this.localOnly = ! remoteRequest;
		this.presenceEnabled = Boolean( worldId );
		this.dynamicRegions = true;
		this.localProvider = new URL( localProvider ).origin;
		this.localMap = localMap;
		this.regionDiagnostics = regionDiagnostics;
		this.presenceWorldId = worldId;
		this.presenceNodeId = nodeId;
		this.gateway = gateway || ( remoteRequest ? '' : this.localProvider );
		this.inviteTicket = inviteTicket;
		this.identityRequired = identityRequired;
		this.accountSessionToken = accountSessionToken;
		this.inviteIdentityBindingPending = inviteIdentityBindingPending;
		this.contentCapability = contentCapability;
		this.contentCapabilityExpiresAt = contentCapabilityExpiresAt;
		this.inviteIdentityAuthenticated = inviteIdentityAuthenticated;
		this.visitorIdentity = visitorIdentity;
		this.zeroTierNodeId = zeroTierNodeId;
		this.zeroTierNetworkId = zeroTierNetworkId;
		this.zeroTierGateway = zeroTierGateway;
		this.zeroTierNodeRecord = zeroTierNodeRecord;
		this.remoteRequest = remoteRequest;
		this.ownerConnector = ownerConnector;
		this.onConnectionTransfer = typeof onConnectionTransfer === 'function' ? onConnectionTransfer : null;
		this.onConnectionTransferFailure = typeof onConnectionTransferFailure === 'function' ? onConnectionTransferFailure : null;
		this.connectionDiagnosticsProvider = typeof getConnectionDiagnostics === 'function' ? getConnectionDiagnostics : null;
		this.regionTransport = null;
		this.regionTransportConnector = null;
		this.ownerManifest = ownerManifest;
		this.directory = directory;
		this.createWorldConnector = createWorldConnector;
		this.worldId = '';
		this.nodeId = nodeId;
		this.providers = providers.map( provider => ( { ...provider } ) );
		const memoryCacheBudgetBytes = localRegionCacheBudgetBytes();
		this.assetCacheBudgetBytes = Math.floor( memoryCacheBudgetBytes * 0.8 );
		this.assets = new PriorityAssetCache( this.assetCacheBudgetBytes );
		this.assetBytes = 0;
		this.assetRanges = new Map();
		this.assetRangeBytes = 0;
		this.assetRangeCacheBudgetBytes = memoryCacheBudgetBytes - this.assetCacheBudgetBytes;
		this.assetRangePriorityRanks = new Map();
		this.regionAssets = new Map();
		this.regionPayloadAssets = new Map();
		this.regionAssetCDNReferences = new Map();
		this.regionCatalogByID = new Map();
		this.regionSelectionByID = new Map();
		this.regionSelectionVersion = 0;
		this.regionSelectionUpdateQueue = Promise.resolve();
		this.regionSelectionUpdateController = null;
		this.latestRegionSelectionVersion = 0;
		this.regionCatalogURL = null;
		this.assetPriorityRanks = new Map();
		this.regionAssetsByCell = new Map();
		this.forbiddenAssetRetry = new Map();
		this.initialRegionCellObjectIDs = new Set();
		this.regionRequestQueue = new PriorityRequestQueue( REGION_DATA_REQUEST_LIMIT );
		this.syntheticAssetLoaders = new Map();
		this.collisionAssetIDs = new Set();
		this.collisionObjectIDByAsset = new Map();
		this.unknownCollisionObjectIDs = new Set();
		this.missingCollisionPayloadObjectIDs = new Set();
		this.unverifiedCollisionSourceObjectIDs = new Set();
		this.verifiedEmptyCollisionObjectIDs = new Set();
		this.collisionObjectIDsExpectShape = new Set();
		this.collisionObjectIDsMissingKnownShape = new Set();
		this.collisionObjectIDsByCell = new Map();
		this.unknownSourcesByCell = new Map();
		this.unknownSourcesCompleteByCell = new Map();
		this.emptyCollisionCellsAreVerified = false;
		this.lastCollisionPathStatus = null;
		this.lastCollisionPathDiagnostic = null;
		this.collisionLoadLatencyMs = 2000;
		this.cellSizeMeters = 0;
		this.maxViewDistanceMeters = 0;
		this.manifest = null;
		this.closed = false;
		this.diskCache = null;
		this.pendingDiskWriteBytes = 0;
		this.pendingDiskWriteEntries = [];
		this.diskWriteFlushTimer = null;
	}

	getConnectionDiagnostics() {
		return this.connectionDiagnosticsProvider?.() || null;
	}

	setStartupPhase( phase ) {
		this.ownerConnector?.setStartupPhase?.( phase );
	}

	setContentCapability( capability, expiresAtSeconds = 0 ) {
		requireValue( this.presenceEnabled && typeof capability === 'string' && /^[a-f0-9]{64}$/.test( capability ), 'World content capability is invalid' );
		this.contentCapability = capability;
		this.contentCapabilityExpiresAt = Number.isFinite( expiresAtSeconds ) ? expiresAtSeconds * 1000 : 0;
	}

	setRegionTransport( connector ) {
		requireValue( this.remoteRequest && connector && typeof connector.requestRegionProvider === 'function', 'Dynamic region WebRTC transport is unavailable' );
		this.regionTransportConnector = connector;
		this.regionTransport = ( input, options ) => connector.requestRegionProvider( input, options );
	}

	#providerFetch( input, options = {}, diagnosticAssetId = null, diagnosticWork = null ) {
		const transport = this.regionTransport || this.remoteRequest;
		const requestOptions = {
			...options,
			...( typeof diagnosticAssetId === 'string' && /^sha256:[0-9a-f]{64}$/.test( diagnosticAssetId ) ? { diagnosticAssetId } : {} ),
			...( Number.isSafeInteger( diagnosticWork ) && diagnosticWork > 0 ? { diagnosticWork } : {} ),
		};
		if ( transport ) return transport( input, requestOptions );
		return fetch( input, options );
	}

	#providerOrigin() {
		requireValue( ! this.presenceEnabled || this.contentCapability, 'Local region content requires an active worldd admission capability' );
		return this.contentCapability && ! this.remoteRequest ? new URL( this.gateway ).origin : this.localProvider;
	}

	#contentHeaders( headers = {} ) {
		return this.contentCapability ? { ...headers, Authorization: `Bearer ${this.contentCapability}` } : headers;
	}

	#assetRetryKey( assetId ) {
		return `${assetId}\n${this.regionAssets.get( assetId ) || ''}`;
	}

	async getManifest( { signal } = {} ) {
		abortIfNeeded( signal );
		const base = `${this.localProvider}/v1`;
		const descriptor = await fetchJSON( `${base}/descriptor`, signal, this.#contentHeaders(), this.#providerFetch.bind( this ) );
		requireValue( descriptor.schema === 'elsemesh.dynamic-region-provider/1' && descriptor.readOnly === true && typeof descriptor.sourceRevision === 'string' && isWorldID( descriptor.worldId ) && ( descriptor.title === undefined || typeof descriptor.title === 'string' && descriptor.title.trim() && descriptor.title.length <= 160 ), 'Local provider returned an unsupported descriptor' );
		requireValue( ! this.presenceEnabled || this.presenceWorldId === descriptor.worldId, 'Local region provider and worldd route identify different worlds' );
		const regionIDs = descriptor.entrySelection?.previewRegion?.regionIds;
		requireValue( Array.isArray( regionIDs ) && regionIDs.length > 0 && regionIDs.length <= 10000
			&& regionIDs.every( id => typeof id === 'string' && id.length > 0 && id.length <= 256 && /^[A-Za-z0-9_.-]+$/.test( id ) )
			&& new Set( regionIDs ).size === regionIDs.length, 'Local provider returned an invalid entry-region selection' );
		const authorizedRegionIDs = new Set( regionIDs );
		const cacheRevision = descriptor.cacheRevision;
		requireValue( typeof cacheRevision === 'string' && cacheRevision.trim() && cacheRevision.length <= 512, 'Local provider returned an invalid cache revision' );
		const selection = descriptor.entrySelection;
		let avatarOptions;
		try { avatarOptions = validateWorldAvatarOptions( selection?.avatarOptions ); } catch { throw new Error( 'Local provider has invalid world-authored avatar options' ); }
		const avatarOptionIDs = new Set( avatarOptions.map( option => option.id ) );
		requireValue( selection && ( selection.schema === undefined || selection.schema === 'elsemesh.world-entry-selection/1' ) && typeof selection.entryPointActionLabel === 'string' && selection.entryPointActionLabel.trim() && selection.entryPointActionLabel.length <= 80 && typeof selection.entryPointPrompt === 'string' && selection.entryPointPrompt.trim() && Array.isArray( selection.choices ) && selection.choices.length <= 16 && new Set( selection.choices.map( choice => choice?.id ) ).size === selection.choices.length && selection.choices.every( choice => choice && typeof choice === 'object' && ! Array.isArray( choice ) && Object.keys( choice ).every( key => [ 'id', 'label', 'uniform', 'avatarOptionId' ].includes( key ) ) && /^[a-z0-9][a-z0-9.-]{0,63}$/.test( choice.id || '' ) && typeof choice.label === 'string' && choice.label.trim() && choice.label.length <= 80 && ( choice.avatarOptionId === undefined || avatarOptionIDs.has( choice.avatarOptionId ) ) && ( choice.uniform === undefined || choice.uniform && typeof choice.uniform === 'object' && ! Array.isArray( choice.uniform ) && Object.keys( choice.uniform ).length === 2 && Object.keys( choice.uniform ).every( key => [ 'shirt', 'trousers' ].includes( key ) ) && [ choice.uniform.shirt, choice.uniform.trousers ].every( color => typeof color === 'string' && /^#[0-9a-f]{6}$/.test( color ) ) ) ) && selection.previewSpawn && Array.isArray( selection.previewSpawn.position ) && selection.previewSpawn.position.length === 3 && selection.previewSpawn.position.every( value => Number.isFinite( value ) && Math.abs( value ) <= 1e6 ) && Number.isFinite( selection.previewSpawn.yaw ) && Math.abs( selection.previewSpawn.yaw ) <= 360 && ( selection.previewSpawn.pitch === undefined || Number.isFinite( selection.previewSpawn.pitch ) && Math.abs( selection.previewSpawn.pitch ) <= 1.5 ), 'Local provider has no valid world-authored entry selection or preview pose' );
		const previewRegion = selection.previewRegion;
		requireValue( previewRegion && Number.isInteger( previewRegion.cellSizeMeters ) && previewRegion.cellSizeMeters >= 8 && previewRegion.cellSizeMeters <= 256, 'Local provider has no valid preview cell size' );
		requireValue( Number.isFinite( previewRegion.maxViewDistanceMeters ) && previewRegion.maxViewDistanceMeters > 0 && previewRegion.maxViewDistanceMeters <= 10000, 'Local provider has no valid world-authored cell view distance' );
		const playerCapsule = playerCapsuleParameters( { playerCapsule: selection.playerCapsule } );
		const movementProfiles = movementProfileParameters( { movementProfiles: selection.movementProfiles } );
		const startupCells = deriveStartupCells( selection.previewSpawn.position, previewRegion, playerCapsule );
		if ( selection.previewSupport !== undefined ) {
			const support = selection.previewSupport;
			requireValue( support?.status === 'provisional' && typeof support.basis === 'string' && support.basis.length <= 500 && Array.isArray( support.position ) && support.position.length === 3 && support.position.every( value => Number.isFinite( value ) && Math.abs( value ) <= 1e6 ) && Array.isArray( support.halfExtents ) && support.halfExtents.length === 3 && support.halfExtents.every( value => Number.isFinite( value ) && value > 0 && value <= 1000 ) && ( support.yaw === undefined || Number.isFinite( support.yaw ) && Math.abs( support.yaw ) <= 360 ), 'Local provider has invalid provisional preview support' );
		}
		const providerExperience = selection.experience ? cloneWorldExperience( selection.experience ) : null;
		let ownerManifest = this.ownerManifest;
		if ( this.presenceEnabled && ! ownerManifest ) {
			const ownerConnector = this.createWorldConnector( {
				worldId: this.presenceWorldId,
				...( this.presenceNodeId ? { nodeId: this.presenceNodeId } : {} ),
				gateway: this.gateway,
				directory: this.directory,
			} );
			try {
				ownerManifest = await ownerConnector.getManifest( { signal } );
			} finally {
				ownerConnector.close();
			}
			const expectedSpawn = Object.fromEntries( [ 'position', 'yaw', 'pitch' ].filter( key => selection.previewSpawn[ key ] !== undefined ).map( key => [ key, selection.previewSpawn[ key ] ] ) );
			const expectedEntryPoints = selection.choices.map( choice => ( { id: choice.id, label: choice.label, ...( choice.uniform ? { uniform: choice.uniform } : {} ), ...( choice.avatarOptionId ? { avatarOptionId: choice.avatarOptionId } : {} ) } ) );
			requireValue( ownerManifest.worldId === descriptor.worldId
				&& canonicalJSON( ownerManifest.spawn ) === canonicalJSON( expectedSpawn )
				&& canonicalJSON( ownerManifest.rules.playerCapsule ) === canonicalJSON( selection.playerCapsule )
				&& canonicalJSON( ownerManifest.rules.movementProfiles ) === canonicalJSON( selection.movementProfiles )
				&& canonicalJSON( ownerManifest.avatarOptions || [] ) === canonicalJSON( avatarOptions )
				&& canonicalJSON( ownerManifest.entryPoints || [] ) === canonicalJSON( expectedEntryPoints )
				&& canonicalJSON( ownerManifest.experience || null ) === canonicalJSON( providerExperience )
				&& ownerManifest.entryPointPrompt === selection.entryPointPrompt
				&& ownerManifest.entryPointActionLabel === selection.entryPointActionLabel
				&& ownerManifest.ownerPeerId, 'Signed worldd entry contract does not match the dynamic region provider' );
		}
		const experience = ownerManifest?.experience ? cloneWorldExperience( ownerManifest.experience ) : providerExperience;
		const experienceBase = ownerManifest && this.gateway ? `${this.gateway}/v1` : base;
		if ( experience?.theme?.logo?.src.startsWith( '/' ) ) experience.theme.logo.src = new URL( experience.theme.logo.src, `${experienceBase}/` ).href;
		const map = experience?.navigation?.map;
		const resolveMapAsset = layer => { if ( layer.src.startsWith( '/' ) ) layer.src = new URL( layer.src, `${experienceBase}/` ).href; };
		if ( map ) map.layers.forEach( resolveMapAsset );
		if ( this.remoteRequest ) {
			if ( experience?.theme?.logo?.src && new URL( experience.theme.logo.src, experienceBase ).pathname.startsWith( '/v1/' ) ) delete experience.theme.logo;
			if ( map?.layers ) map.layers = map.layers.filter( layer => !new URL( layer.src, experienceBase ).pathname.startsWith( '/v1/' ) );
		}
		const regionCatalogURL = new URL( descriptor.regions, `${base}/descriptor` );
		const catalogRegions = [];
		const regionCatalogBatches = [];
		let catalogBatch = [];
		for ( const id of regionIDs ) {
			const candidate = [ ...catalogBatch, id ];
			const query = new URLSearchParams( candidate.map( value => [ 'id', value ] ) ).toString();
			if ( catalogBatch.length && ( candidate.length > LOCAL_REGION_CATALOG_BATCH_LIMIT || query.length > LOCAL_REGION_CELL_QUERY_LIMIT ) ) {
				regionCatalogBatches.push( catalogBatch );
				catalogBatch = [ id ];
			} else catalogBatch = candidate;
			requireValue( new URLSearchParams( [ [ 'id', id ] ] ).toString().length <= LOCAL_REGION_CELL_QUERY_LIMIT, 'Authorized region ID exceeds the provider query limit' );
		}
		if ( catalogBatch.length ) regionCatalogBatches.push( catalogBatch );
		for ( const batch of regionCatalogBatches ) {
			const catalogURL = new URL( regionCatalogURL );
			catalogURL.search = new URLSearchParams( batch.map( id => [ 'id', id ] ) ).toString();
			const catalog = await fetchJSON( catalogURL, signal, this.#contentHeaders(), this.#providerFetch.bind( this ) );
			const requestedIDs = new Set( batch );
			requireValue( Array.isArray( catalog.regions ) && catalog.regions.length === batch.length
				&& catalog.regions.every( item => item && requestedIDs.delete( item.id ) && typeof item.label === 'string' && typeof item.asset === 'string' )
				&& requestedIDs.size === 0, 'Local provider returned an invalid authorized region catalog' );
			catalogRegions.push( ...catalog.regions );
		}
		const catalog = { regions: catalogRegions };
		let region = catalog.regions.find( item => item.id === this.localMap || item.label === this.localMap );
		if ( ! region && selection.previewRegion.mapPath === this.localMap ) {
			const mapID = await this.#digestSHA256( new TextEncoder().encode( this.localMap.replaceAll( '\\', '/' ).toLowerCase() ) );
			region = catalog.regions.find( item => item.id === mapID );
		}
		requireValue( region && typeof region.id === 'string' && typeof region.asset === 'string', `No local map matches “${this.localMap}”` );
		const layerLabels = previewRegion.layers || [];
		requireValue( Array.isArray( layerLabels ) && layerLabels.length <= MAX_LOCAL_REGION_PREVIEW_LAYERS && layerLabels.every( label => typeof label === 'string' && label.trim() && label.length <= 160 ) && new Set( layerLabels ).size === layerLabels.length, 'Local provider has invalid preview layers' );
		const regions = [ region, ...layerLabels.map( label => catalog.regions.find( item => item.id === label || item.label === label ) ) ];
		requireValue( regions.every( item => item && typeof item.id === 'string' && typeof item.asset === 'string' ) && new Set( regions.map( item => item.id ) ).size === regions.length, 'Local provider is missing or duplicates a preview layer' );
		requireValue( regions.every( item => authorizedRegionIDs.has( item.id ) ), 'Local provider selected a region outside its authorized region scope' );
		const includedRegionIDs = new Set( regions.map( item => item.id ) );
		for ( const item of catalog.regions ) if ( ! includedRegionIDs.has( item.id ) ) regions.push( item );
		this.cellSizeMeters = previewRegion.cellSizeMeters;
		this.maxViewDistanceMeters = previewRegion.maxViewDistanceMeters;
		const assetURL = new URL( region.asset, `${base}/` );
		requireValue( assetURL.origin === this.localProvider && assetURL.pathname.startsWith( '/v1/regions/' ), 'Local provider returned an unsafe region URL' );
		this.region = region;
		this.worldId = descriptor.worldId;
		this.sourceRevision = descriptor.sourceRevision;
		this.cacheRevision = cacheRevision;
		this.diskCache = await LocalRegionDiskCache.open( {
			worldId: this.worldId,
			cacheRevision: this.cacheRevision,
			onError: error => { if ( this.regionDiagnostics ) console.warn( 'ElseMesh local-region disk cache unavailable:', error ); },
			onMetric: metric => { if ( this.regionDiagnostics ) console.info( 'ElseMesh local-region disk cache index:', JSON.stringify( metric ) ); },
		} );
		const startupCellKeys = new Set( startupCells.map( cell => cell.join( ',' ) ) );
		this.allCollisionSourcesIndexed = true;
		this.emptyCollisionCellsAreVerified = true;
		this.initialRegionCellObjectIDs.clear();
		this.initialStartupCellKeys = startupCellKeys;
		const spawn = selection.previewSpawn;
		this.manifest = {
			...( ownerManifest || {} ),
			protocol: ownerManifest?.protocol || 'elsemesh.world/1', worldId: this.worldId, title: ownerManifest?.title || ( descriptor.title ? `${descriptor.title} · ${region.label}` : region.label ),
			experience, ownerPeerId: ownerManifest?.ownerPeerId || '', authorityEpoch: ownerManifest?.authorityEpoch || 1,
			assets: [], objects: [], components: [], portals: ownerManifest?.portals || [],
			// Shared ElseMesh movement defaults are provisional and are not game-derived or parity evidence.
			rules: ownerManifest?.rules || { gravity: 1, avatarComplexity: 20000, physicsProfile: 'default', maxVisitors: 128, spawnRadius: 0, playerCapsule, movementProfiles },
			spawn: ownerManifest?.spawn || spawn,
			entryPointActionLabel: selection.entryPointActionLabel,
			avatarOptions: ownerManifest?.avatarOptions || avatarOptions,
			entryPoints: ownerManifest?.entryPoints || selection.choices.map( choice => ( { id: choice.id, label: choice.label, ...( choice.uniform ? { uniform: choice.uniform } : {} ), ...( choice.avatarOptionId ? { avatarOptionId: choice.avatarOptionId } : {} ) } ) ),
			entryPointPrompt: selection.entryPointPrompt, sourceRevision: this.sourceRevision,
		};
		for ( const asset of this.manifest.assets ) this.#setAssetPriorityRank( asset.id, LOCAL_REGION_CACHE_PRIORITY_RANK[ asset.priority ] ?? 4 );
		this.baseURL = base;
		this.regionCatalogURL = regionCatalogURL;
		this.regionCatalogByID = new Map( catalogRegions.map( item => [ item.id, item ] ) );
		this.regionSelectionByID = new Map( regionIDs.map( id => [ id, 'visible' ] ) );
		this.initialRegionIDs = new Set( regionIDs );
		this.previewRegion = previewRegion;
		this.playerCapsule = playerCapsule;
		this.sourceRegions = regions.map( item => ( { ...item, importance: 'visible' } ) );
		this.queriedCellsByRegion = new Map( regions.map( item => [ item.id, new Set() ] ) );
		this.collisionCoverageByRegion = new Map();
		this.knownCells = new Set();
		this.cellQueryQueue = Promise.resolve();
		// Hosted sessions must be admitted by worldd before any spatial index or
		// collision data is requested. Local-only inspection has no owner gateway,
		// so it can keep loading its initial cells during descriptor setup.
		if ( ! this.presenceEnabled ) {
			await this.ensureCells( startupCells, { signal } );
			if ( ! this.allCollisionSourcesIndexed ) this.unknownSourcesCompleteByCell.clear();
		}
		const support = selection.previewSupport;
		if ( support ) {
			this.manifest.objects.push( {
				id: 'elsemesh-object:region-preview-floor-support', label: 'Provisional preview floor support', kind: 'asset-instance', assetId: null,
				transform: { position: support.position, yaw: support.yaw || 0 }, scale: [ 1, 1, 1 ], priority: 'visible',
				collision: { enabled: true, shape: 'box', center: [ 0, 0, 0 ], halfExtents: support.halfExtents, walkable: true, solid: true },
			} );
		}
		if ( ! this.presenceEnabled ) await this.ensureCellsForView( spawn.position, spawn.position );
		return this.manifest;
	}

	updateRegionSelection( selection, { position, signal } = {} ) {
		if ( ! Number.isSafeInteger( selection?.version ) || selection.version <= 0 ) return Promise.reject( new Error( 'World sent an invalid region selection version' ) );
		if ( selection.version <= this.latestRegionSelectionVersion ) return Promise.resolve();
		const controller = new AbortController();
		const abortForSession = () => controller.abort( signal.reason || new DOMException( 'World region selection session ended', 'AbortError' ) );
		if ( signal?.aborted ) abortForSession();
		else signal?.addEventListener( 'abort', abortForSession, { once: true } );
		this.regionSelectionUpdateController?.abort( new DOMException( 'World region selection was superseded', 'AbortError' ) );
		this.regionSelectionUpdateController = controller;
		this.latestRegionSelectionVersion = selection.version;
		const previous = this.regionSelectionUpdateQueue;
		const update = previous.then( () => this.#applyRegionSelection( selection, { position, signal: controller.signal } ) ).catch( error => {
			if ( controller.signal.aborted && error?.name === 'AbortError' ) return;
			throw error;
		} ).finally( () => {
			signal?.removeEventListener( 'abort', abortForSession );
			if ( this.regionSelectionUpdateController === controller ) this.regionSelectionUpdateController = null;
		} );
		this.regionSelectionUpdateQueue = update.catch( () => {} );
		return update;
	}

	async #applyRegionSelection( selection, { position, signal } = {} ) {
		if ( ! this.presenceEnabled || ! this.manifest ) return;
		requireValue( selection && Number.isSafeInteger( selection.version ) && selection.version > 0 && selection.version <= Number.MAX_SAFE_INTEGER && Array.isArray( selection.regions ) && selection.regions.length > 0 && selection.regions.length <= 10000, 'World sent an invalid region selection' );
		if ( selection.version <= this.regionSelectionVersion ) return;
		const nextImportance = new Map();
		for ( const region of selection.regions ) {
			requireValue( region && typeof region.id === 'string' && region.id.length > 0 && region.id.length <= 256 && /^[A-Za-z0-9_.-]+$/.test( region.id ) && [ 'visible', 'nearby', 'background' ].includes( region.importance ) && ! nextImportance.has( region.id ), 'World sent an invalid or duplicate selected region' );
			nextImportance.set( region.id, region.importance );
		}
		for ( const id of this.initialRegionIDs ) requireValue( nextImportance.has( id ), 'World region selection omitted an entry region' );
		const missing = [ ...nextImportance.keys() ].filter( id => ! this.regionCatalogByID.has( id ) );
		const batches = [];
		let batch = [];
		for ( const id of missing ) {
			const candidate = [ ...batch, id ];
			const query = new URLSearchParams( candidate.map( value => [ 'id', value ] ) ).toString();
			if ( batch.length && ( candidate.length > LOCAL_REGION_CATALOG_BATCH_LIMIT || query.length > LOCAL_REGION_CELL_QUERY_LIMIT ) ) {
				batches.push( batch );
				batch = [ id ];
			} else batch = candidate;
			requireValue( new URLSearchParams( [ [ 'id', id ] ] ).toString().length <= LOCAL_REGION_CELL_QUERY_LIMIT, 'Selected region ID exceeds the provider query limit' );
		}
		if ( batch.length ) batches.push( batch );
		const additions = new Map();
		for ( const ids of batches ) {
			abortIfNeeded( signal );
			const catalogURL = new URL( this.regionCatalogURL );
			catalogURL.search = new URLSearchParams( ids.map( id => [ 'id', id ] ) ).toString();
			const catalog = await fetchJSON( catalogURL, signal, this.#contentHeaders(), this.#providerFetch.bind( this ) );
			abortIfNeeded( signal );
			const requested = new Set( ids );
			requireValue( Array.isArray( catalog.regions ) && catalog.regions.length === ids.length && catalog.regions.every( item => item && requested.delete( item.id ) && typeof item.label === 'string' && typeof item.asset === 'string' ), 'World returned an invalid selected-region catalog' );
			requireValue( requested.size === 0, 'World omitted a selected region from its catalog' );
			for ( const item of catalog.regions ) {
				const assetURL = new URL( item.asset, `${this.baseURL}/` );
				requireValue( assetURL.origin === this.localProvider && assetURL.pathname.startsWith( '/v1/regions/' ), 'World returned an unsafe selected-region asset URL' );
				additions.set( item.id, item );
			}
		}
		abortIfNeeded( signal );
		for ( const [ id, item ] of additions ) this.regionCatalogByID.set( id, item );
		const nextRegions = [ ...nextImportance ].map( ( [ id, importance ] ) => {
			const region = this.regionCatalogByID.get( id );
			requireValue( region && typeof region.asset === 'string', 'World selected a region without authorized metadata' );
			return { ...region, importance };
		} );
		this.regionSelectionByID = nextImportance;
		this.sourceRegions = nextRegions;
		for ( const region of nextRegions ) if ( ! this.queriedCellsByRegion.has( region.id ) ) this.queriedCellsByRegion.set( region.id, new Set() );
		if ( Array.isArray( position ) && position.length === 3 && position.every( Number.isFinite ) ) await this.ensureCellsForView( position, position, { signal } );
		this.regionSelectionVersion = selection.version;
	}

	async ensureCells( coordinates, { signal, purpose = 'view' } = {} ) {
		requireValue( purpose === 'view' || purpose === 'collision', 'Local provider request purpose is invalid' );
		const previousQuery = this.cellQueryQueue;
		const query = previousQuery.then( () => this.#ensureCells( coordinates, { signal, purpose } ) );
		this.cellQueryQueue = query.catch( () => {} );
		return query;
	}

	async #ensureCells( coordinates, { signal, purpose = 'view' } = {} ) {
		abortIfNeeded( signal );
		requireValue( this.manifest && Array.isArray( coordinates ) && coordinates.length > 0, 'Local provider cell request is empty or the manifest is unavailable' );
		const requested = [ ...new Set( coordinates.map( coordinate => {
			const values = Array.isArray( coordinate ) ? coordinate : String( coordinate ).split( ',' ).map( Number );
			requireValue( values.length === 3 && values.every( Number.isSafeInteger ), 'Local provider cell coordinate is invalid' );
			return values.join( ',' );
		} ) ) ];
		requireValue( requested.length > 0, 'Local provider cell request is empty' );
		const cellSize = this.previewRegion.cellSizeMeters;
		for ( const sourceRegion of this.sourceRegions ) {
			const queried = this.queriedCellsByRegion.get( sourceRegion.id );
			const pending = requested.filter( key => ! queried.has( key ) );
			if ( pending.length === 0 ) continue;
			const sourceURL = new URL( sourceRegion.asset, `${this.baseURL}/` );
			requireValue( sourceURL.origin === this.localProvider && sourceURL.pathname.startsWith( '/v1/regions/' ), 'Local provider returned an unsafe region URL' );
			for ( let offset = 0; offset < pending.length; ) {
				const params = new URLSearchParams();
				params.set( 'size', String( cellSize ) );
				if ( this.contentCapability ) params.set( 'scope', purpose );
				params.set( 'coverage', this.collisionCoverageByRegion.has( sourceRegion.id ) ? '0' : '1' );
				const batch = [];
				let queryLength = params.toString().length;
				while ( offset + batch.length < pending.length && batch.length < LOCAL_REGION_CELL_BATCH_LIMIT ) {
					const cell = pending[ offset + batch.length ];
					const cellParameterLength = new URLSearchParams( [ [ 'cell', cell ] ] ).toString().length;
					const nextQueryLength = queryLength + ( batch.length ? 1 : 0 ) + cellParameterLength;
					if ( nextQueryLength > LOCAL_REGION_CELL_QUERY_LIMIT ) break;
					params.append( 'cell', cell );
					batch.push( cell );
					queryLength = nextQueryLength;
				}
				requireValue( batch.length > 0, 'Local provider cell coordinate exceeds the request URL limit' );
				const cellIndexURL = new URL( `${sourceURL.pathname}/cells`, this.#providerOrigin() );
				cellIndexURL.search = params.toString();
				const includesCollisionCoverage = ! this.collisionCoverageByRegion.has( sourceRegion.id );
				const cacheKey = `cell-index\0${sourceRegion.id}\0${cellSize}\0${JSON.stringify( this.previewRegion )}\0${includesCollisionCoverage ? 1 : 0}\0${batch.join( ';' )}`;
				let cellIndex = null;
				let responseBytes = null;
				try {
					responseBytes = await this.diskCache?.get( cacheKey ) || null;
					if ( responseBytes ) cellIndex = JSON.parse( new TextDecoder().decode( responseBytes ) );
				} catch ( error ) {
					if ( this.regionDiagnostics ) console.warn( 'ElseMesh local-region cell-index disk cache read failed:', error );
					cellIndex = null;
					responseBytes = null;
				}
				const requestedSet = new Set( batch );
				const validateCellIndex = value => {
					requireValue( value?.sourceRevision === this.sourceRevision && value.cellSizeMeters === cellSize && Array.isArray( value.cells ) && value.cells.length <= batch.length && ( includesCollisionCoverage ? typeof value.collisionCoverage === 'boolean' : value.collisionCoverage == null ) && value.collisionSourceInventory == null, 'Local provider returned an invalid cell response' );
					for ( const cell of value.cells ) {
						requireValue( requestedSet.has( `${cell?.x},${cell?.y},${cell?.z}` ), 'Local provider returned an unrequested cell' );
						const payloadAssets = cell.payloadAssets ?? [];
						requireValue( Array.isArray( payloadAssets ) && payloadAssets.length <= 2, 'Local provider returned an invalid cell payload asset list' );
						const payloadNames = new Set();
						for ( const asset of payloadAssets ) {
							requireValue( asset && typeof asset === 'object' && ! Array.isArray( asset )
								&& Object.keys( asset ).every( key => [ 'payload', 'id', 'bytes', 'kind' ].includes( key ) )
								&& LOCAL_REGION_PAYLOAD_NAMES.has( asset.payload ) && ! payloadNames.has( asset.payload )
								&& /^sha256:[0-9a-f]{64}$/.test( asset.id || '' )
								&& Number.isSafeInteger( asset.bytes ) && asset.bytes > 0 && asset.bytes <= MAX_LOCAL_REGION_BYTES
								&& typeof asset.kind === 'string' && /^[a-z0-9][a-z0-9./-]{0,63}$/.test( asset.kind ), 'Local provider returned an invalid cell payload asset reference' );
							payloadNames.add( asset.payload );
						}
						const cdnAssets = cell.cdnAssets ?? [];
						requireValue( Array.isArray( cdnAssets ) && cdnAssets.length <= 16384, 'Local provider returned an invalid selected CDN asset list' );
						const cdnSourceIDs = new Set();
						for ( const asset of cdnAssets ) {
							requireValue( asset && typeof asset === 'object' && ! Array.isArray( asset )
								&& Object.keys( asset ).every( key => [ 'sourceId', 'id', 'bytes', 'kind' ].includes( key ) ), 'Local provider returned a malformed selected CDN asset reference' );
							requireValue( typeof asset.sourceId === 'string' && asset.sourceId.length <= 8192
								&& LOCAL_MESH_LOD_SOURCE_ID.test( asset.sourceId ) && ! cdnSourceIDs.has( asset.sourceId ), 'Local provider returned an invalid selected CDN source ID' );
							requireValue( /^sha256:[0-9a-f]{64}$/.test( asset.id || '' )
								&& Number.isSafeInteger( asset.bytes ) && asset.bytes > 0 && asset.bytes <= MAX_LOCAL_REGION_BYTES
								&& asset.kind === 'glb', 'Local provider returned invalid selected CDN content metadata' );
							cdnSourceIDs.add( asset.sourceId );
						}
					}
				};
				if ( cellIndex ) {
					try { validateCellIndex( cellIndex ); } catch ( error ) {
						if ( this.regionDiagnostics ) console.warn( 'ElseMesh local-region cached cell index is stale:', error );
						cellIndex = null;
						responseBytes = null;
					}
				}
				if ( ! cellIndex ) {
					const fetched = await fetchJSONBytes( cellIndexURL, signal, this.#contentHeaders(), this.#providerFetch.bind( this ) );
					cellIndex = fetched.value;
					responseBytes = fetched.bytes;
					validateCellIndex( cellIndex );
					// Cell-index responses are immutable for the provider cache revision. Skip
					// hashing these potentially large JSON bodies; scope and key identify them.
					this.#persistDiskEntries( [ { assetId: cacheKey, bytes: responseBytes, digest: null } ], 'cell index' );
				}
				this.#installCellIndex( sourceRegion, cellIndex, { purpose } );
				for ( const cell of batch ) queried.add( cell );
				offset += batch.length;
			}
		}
		for ( const key of requested ) this.knownCells.add( key );
		if ( ! this.allCollisionSourcesIndexed ) this.unknownSourcesCompleteByCell.clear();
		return this.manifest;
	}

	ensureCellsForView( from, to, { signal } = {} ) {
		const cellSize = this.cellSizeMeters;
		if ( ! cellSize || ! this.manifest ) return Promise.resolve( this.manifest );
		const center = Array.isArray( from ) ? from : [ from.x, from.y, from.z ];
		const centerCell = center.map( value => cellCoordinate( value, cellSize ) );
		const frontier = sweptCollisionCellKeys( from, to, {
			cellSizeMeters: cellSize, radius: this.playerCapsule.radiusMeters, height: this.playerCapsule.heightMeters,
		} );
		const maxSpeedMetersPerSecond = this.manifest.rules.movement?.sprintSpeed || 6.2;
		const lookaheadMeters = collisionLookaheadDistance( maxSpeedMetersPerSecond, this.collisionLoadLatencyMs || 2000, cellSize );
		const cellRadiusMeters = cellSize * Math.sqrt( 3 ) / 2;
		const prefetchRadiusMeters = lookaheadMeters + cellRadiusMeters + this.playerCapsule.heightMeters / 2;
		const prefetchRadiusCells = Math.ceil( prefetchRadiusMeters / cellSize );
		const candidates = [];
		for ( let x = - prefetchRadiusCells; x <= prefetchRadiusCells; x ++ ) for ( let y = - prefetchRadiusCells; y <= prefetchRadiusCells; y ++ ) for ( let z = - prefetchRadiusCells; z <= prefetchRadiusCells; z ++ ) {
			const cell = [ centerCell[ 0 ] + x, centerCell[ 1 ] + y, centerCell[ 2 ] + z ];
			const cellCenter = cell.map( value => ( value + 0.5 ) * cellSize );
			if ( Math.hypot( cellCenter[ 0 ] - center[ 0 ], cellCenter[ 1 ] - center[ 1 ], cellCenter[ 2 ] - center[ 2 ] ) > prefetchRadiusMeters ) continue;
			candidates.push( cell );
		}
		const distanceSquared = cell => ( cell[ 0 ] - centerCell[ 0 ] ) ** 2 + ( cell[ 1 ] - centerCell[ 1 ] ) ** 2 + ( cell[ 2 ] - centerCell[ 2 ] ) ** 2;
		candidates.sort( ( a, b ) => distanceSquared( a ) - distanceSquared( b ) );
		const requested = new Set( frontier );
		for ( const cell of candidates ) requested.add( cell.join( ',' ) );
		return this.ensureCells( [ ...requested ].map( cell => cell.split( ',' ).map( Number ) ), { purpose: 'collision', signal } );
	}

	ensureCellsForCamera( camera, { signal, maxViewDistanceMeters = this.maxViewDistanceMeters } = {} ) {
		if ( ! this.cellSizeMeters || ! this.manifest ) return Promise.resolve( this.manifest );
		requireValue( Number.isFinite( maxViewDistanceMeters ) && maxViewDistanceMeters > 0 && maxViewDistanceMeters <= this.maxViewDistanceMeters, 'Local region camera distance is invalid' );
		const cells = worldViewCellCoordinates( camera, this.cellSizeMeters, maxViewDistanceMeters );
		if ( cells.length === 0 ) return Promise.resolve( this.manifest );
		const previousKnownCells = this.knownCells.size;
		return this.ensureCells( cells, { signal, purpose: 'view' } ).then( manifest => {
			const indexedCells = this.knownCells.size - previousKnownCells;
			if ( indexedCells > 0 && this.regionDiagnostics ) console.info( 'ElseMesh local-region camera cells indexed:', JSON.stringify( {
				frustumCells: cells.length, newlyIndexedCells: indexedCells,
				cellSizeMeters: this.cellSizeMeters, maxViewDistanceMeters,
			} ) );
			return manifest;
		} );
	}

	filterRegionCellContentForCamera( content, camera ) {
		if ( ! Array.isArray( content ) || ! this.cellSizeMeters || ! camera || ! content.some( item => item?.sourceRegionCell ) ) return content;
		const visibleCells = new Set( worldViewCellCoordinates( camera, this.cellSizeMeters, this.maxViewDistanceMeters ).map( cell => cell.join( ',' ) ) );
		const sourceRegionIDs = new Set( this.sourceRegions.map( region => region.id ) );
		return content.filter( item => {
			if ( item?.collisionPayload ) return true;
			const sourceCell = item?.sourceRegionCell;
			if ( ! sourceCell ) return true;
			if ( ! sourceRegionIDs.has( sourceCell.regionID ) || ! Array.isArray( sourceCell.coordinates ) || sourceCell.coordinates.length !== 3 || ! sourceCell.coordinates.every( Number.isSafeInteger ) ) return false;
			const cellKey = sourceCell.coordinates.join( ',' );
			if ( ! visibleCells.has( cellKey ) ) return false;
			const cellAssets = this.regionAssetsByCell.get( `${sourceCell.regionID}\0${cellKey}` );
			for ( const reference of item.assets || [] ) {
				const assetURL = cellAssets?.get( reference.assetId );
				if ( assetURL ) this.regionAssets.set( reference.assetId, assetURL );
			}
			return true;
		} );
	}

	#installCellIndex( sourceRegion, cellIndex, { purpose = 'view' } = {} ) {
		const { baseURL: base, previewRegion } = this;
		const sourceURL = new URL( sourceRegion.asset, `${base}/` );
		const startupCellKeys = new Set( this.initialStartupCellKeys );
		let collisionCoverage = cellIndex.collisionCoverage;
		if ( typeof collisionCoverage === 'boolean' ) this.collisionCoverageByRegion.set( sourceRegion.id, collisionCoverage );
		else collisionCoverage = this.collisionCoverageByRegion.get( sourceRegion.id );
		requireValue( typeof collisionCoverage === 'boolean', 'Local provider omitted its initial collision coverage summary' );
		const allCollisionSourcesIndexed = collisionCoverage;
		this.allCollisionSourcesIndexed = this.allCollisionSourcesIndexed && allCollisionSourcesIndexed;
		this.emptyCollisionCellsAreVerified = this.emptyCollisionCellsAreVerified && allCollisionSourcesIndexed;
		const cells = new Map();
		for ( const cell of cellIndex.cells ) {
			requireValue( Number.isSafeInteger( cell?.x ) && Number.isSafeInteger( cell?.y ) && Number.isSafeInteger( cell?.z ), 'Local provider returned invalid cell coordinates' );
			const evidence = cell.collisionEvidence;
			requireValue( [ 'all-collision-sources', 'incomplete-collision-source-index' ].includes( evidence?.scope ) && Number.isSafeInteger( evidence.staticMeshComponentCount ) && evidence.staticMeshComponentCount >= 0 && Number.isSafeInteger( evidence.unknownComponents ) && evidence.unknownComponents >= 0 && Number.isSafeInteger( evidence.supportedSimpleShapeComponents ) && evidence.supportedSimpleShapeComponents >= 0 && Number.isSafeInteger( evidence.explicitlyNonQueryCollidableComponents ) && evidence.explicitlyNonQueryCollidableComponents >= 0 && Number.isSafeInteger( evidence.explicitlyNonBlockingForPawnComponents ) && evidence.explicitlyNonBlockingForPawnComponents >= 0 && evidence.supportedSimpleShapeComponents + evidence.explicitlyNonQueryCollidableComponents + evidence.explicitlyNonBlockingForPawnComponents + evidence.unknownComponents === evidence.staticMeshComponentCount && evidence.staticMeshComponentsClassified === ( evidence.unknownComponents === 0 ), 'Local provider returned invalid collision coverage evidence' );
			requireValue( Number.isSafeInteger( evidence.otherPrimitiveComponentCount ) && evidence.otherPrimitiveComponentCount >= 0 && Number.isSafeInteger( evidence.supportedOtherPrimitiveComponents ) && evidence.supportedOtherPrimitiveComponents >= 0 && Number.isSafeInteger( evidence.unknownOtherPrimitiveComponents ) && evidence.unknownOtherPrimitiveComponents >= 0 && evidence.supportedOtherPrimitiveComponents + evidence.unknownOtherPrimitiveComponents === evidence.otherPrimitiveComponentCount, 'Local provider returned invalid per-cell primitive collision evidence' );
			requireValue( Array.isArray( cell.unknownCollisionSources ) && cell.unknownCollisionSources.every( isUnknownCollisionSource ), 'Local provider returned invalid collision source bounds' );
			const expectedUnknownSources = evidence.unknownComponents + evidence.unknownOtherPrimitiveComponents;
			const cellKey = `${cell.x},${cell.y},${cell.z}`;
			const previousUnknownSources = this.unknownSourcesByCell.get( cellKey ) || [];
			this.unknownSourcesByCell.set( cellKey, [ ...previousUnknownSources, ...cell.unknownCollisionSources ] );
			const completeForLayer = allCollisionSourcesIndexed && evidence.scope === 'all-collision-sources' && cell.unknownCollisionSources.length === expectedUnknownSources;
			this.unknownSourcesCompleteByCell.set( cellKey, ( this.unknownSourcesCompleteByCell.get( cellKey ) ?? true ) && completeForLayer );
			cells.set( cellKey, { x: cell.x, y: cell.y, z: cell.z, evidence, source: cell } );
		}
		for ( const cell of cells.values() ) {
			const cellKey = `${cell.x},${cell.y},${cell.z}`;
			const assetId = `local-region:${sourceRegion.id}:${previewRegion.cellSizeMeters}:${cellKey}`;
			const center = [
				( cell.x + 0.5 ) * previewRegion.cellSizeMeters,
				( cell.y + 0.5 ) * previewRegion.cellSizeMeters,
				( cell.z + 0.5 ) * previewRegion.cellSizeMeters,
			];
			const cellObjectIDs = this.collisionObjectIDsByCell.get( cellKey ) || new Set();
			const collisionAssetId = `${assetId}:collision`;
			const collisionObjectId = `elsemesh-object:region-cell:${sourceRegion.id}:${previewRegion.cellSizeMeters}:${cellKey}:collision`;
			const visualAssetId = `${assetId}:visual`;
			for ( const reference of cell.source.payloadAssets || [] ) {
				const localAssetID = reference.payload === 'collision' ? collisionAssetId : visualAssetId;
				const cdnURL = this.#regionPayloadCDNURL( reference );
				this.regionPayloadAssets.set( localAssetID, { ...reference, ...( cdnURL ? { cdnURL } : {} ) } );
			}
			const visualObjectId = `elsemesh-object:region-cell:${sourceRegion.id}:${previewRegion.cellSizeMeters}:${cellKey}:visual`;
			const cellCoordinates = [ cell.x, cell.y, cell.z ];
			const isStartupCell = startupCellKeys.has( cellKey );
			const selectedImportance = sourceRegion.importance || this.regionSelectionByID.get( sourceRegion.id ) || 'nearby';
			const priority = isStartupCell || purpose === 'view' ? 'visible' : selectedImportance;
			const staticModelSets = localRegionStaticModelSets( cell.source, {
				regionID: sourceRegion.id,
				cellSizeMeters: previewRegion.cellSizeMeters,
				coordinates: cellCoordinates,
				priority,
				maxDistanceMeters: previewRegion.maxViewDistanceMeters,
			} );
			const collisionURL = new URL( sourceRegion.asset, `${base}/` );
			collisionURL.searchParams.set( 'cell', `${cellKey},${previewRegion.cellSizeMeters}` );
			collisionURL.searchParams.set( 'payload', 'collision' );
			const visualURL = new URL( collisionURL );
			visualURL.searchParams.set( 'payload', 'visual' );
			this.regionAssets.set( collisionAssetId, collisionURL.href );
			if ( ! staticModelSets ) this.regionAssets.set( visualAssetId, visualURL.href );
			this.collisionAssetIDs.add( collisionAssetId );
			this.collisionObjectIDByAsset.set( collisionAssetId, collisionObjectId );
			if ( cell.evidence.supportedSimpleShapeComponents > 0 || cell.evidence.supportedOtherPrimitiveComponents > 0 ) this.collisionObjectIDsExpectShape.add( collisionObjectId );
			const collisionCoverageVerified = allCollisionSourcesIndexed && cell.evidence?.scope === 'all-collision-sources' && cell.evidence.staticMeshComponentsClassified && cell.evidence.unknownOtherPrimitiveComponents === 0;
			if ( ! collisionCoverageVerified ) this.unverifiedCollisionSourceObjectIDs.add( collisionObjectId );
			else if ( cell.evidence.supportedSimpleShapeComponents === 0 && cell.evidence.unknownComponents === 0 && cell.evidence.supportedOtherPrimitiveComponents === 0 ) this.verifiedEmptyCollisionObjectIDs.add( collisionObjectId );
			cellObjectIDs.add( collisionObjectId );
			this.collisionObjectIDsByCell.set( cellKey, cellObjectIDs );
			if ( isStartupCell ) this.initialRegionCellObjectIDs.add( collisionObjectId );
			this.manifest.assets.push(
				{ id: collisionAssetId, bytes: 0, kind: 'model/gltf-binary', priority },
			);
			this.#setAssetPriorityRank( collisionAssetId, 0 );
			this.manifest.objects.push( {
				id: collisionObjectId, label: `${sourceRegion.label} collision cell ${cellKey}`, kind: 'asset-instance', assetId: collisionAssetId,
				transform: { position: [ 0, 0, 0 ], yaw: 0 }, scale: [ 1, 1, 1 ], priority,
				streamingBounds: { center, radius: previewRegion.cellSizeMeters * Math.sqrt( 3 ) / 2, maxDistanceMeters: previewRegion.maxViewDistanceMeters }, regionCell: true, collisionPayload: true,
			} );
			if ( staticModelSets ) {
				const selectedModelAssetIDs = new Set( staticModelSets.flatMap( set => set.modelAssets.map( modelAsset => modelAsset.assetId ) ) );
				for ( const asset of cell.source.cdnAssets || [] ) {
					if ( ! selectedModelAssetIDs.has( asset.sourceId ) ) continue;
					const previous = this.regionAssetCDNReferences.get( asset.sourceId );
					requireValue( ! previous || previous.id === asset.id && previous.bytes === asset.bytes && previous.kind === asset.kind, 'Local provider changed a published mesh LOD content ID within one cache revision' );
					this.regionAssetCDNReferences.set( asset.sourceId, { id: asset.id, bytes: asset.bytes, kind: asset.kind } );
				}
				this.manifest.rules.requiredFeatures ||= [];
				if ( ! this.manifest.rules.requiredFeatures.includes( 'elsemesh.static-model-instance-set/1' ) ) this.manifest.rules.requiredFeatures.push( 'elsemesh.static-model-instance-set/1' );
				for ( const set of staticModelSets ) {
					const component = set.component;
					component.sourceRegionCell = { regionID: sourceRegion.id, coordinates: cellCoordinates };
					this.manifest.components.push( component );
					this.manifest.assets.push( { id: set.descriptorAssetID, bytes: 0, kind: STATIC_MODEL_INSTANCE_SET_ASSET_KIND, priority } );
					this.#setAssetPriorityRank( set.descriptorAssetID, LOCAL_REGION_CACHE_PRIORITY_RANK[ priority ] ?? 4 );
					for ( const assetID of worldComponentAssetIDs( component ) ) this.#setAssetPriorityRank( assetID, LOCAL_REGION_CACHE_PRIORITY_RANK[ priority ] ?? 4 );
					this.syntheticAssetLoaders.set( set.descriptorAssetID, async signal => {
						const descriptorURL = new URL( `${sourceURL.pathname}/cells`, this.#providerOrigin() );
						descriptorURL.searchParams.set( 'size', String( previewRegion.cellSizeMeters ) );
						descriptorURL.searchParams.set( 'cell', cellKey );
						descriptorURL.searchParams.set( 'coverage', this.collisionCoverageByRegion.has( sourceRegion.id ) ? '0' : '1' );
						if ( this.contentCapability ) descriptorURL.searchParams.set( 'scope', 'view' );
						const latest = await fetchJSON( descriptorURL, signal, this.#contentHeaders(), this.#providerFetch.bind( this ) );
						requireValue( latest.sourceRevision === this.sourceRevision && latest.cellSizeMeters === previewRegion.cellSizeMeters && Array.isArray( latest.cells ), 'Local provider returned stale static-mesh instance metadata' );
						const sourceCell = latest.cells.find( item => item.x === cell.x && item.y === cell.y && item.z === cell.z );
						const refreshedSets = localRegionStaticModelSets( sourceCell, {
							regionID: sourceRegion.id,
							cellSizeMeters: previewRegion.cellSizeMeters,
							coordinates: cellCoordinates,
							priority,
							maxDistanceMeters: previewRegion.maxViewDistanceMeters,
						} );
						const refreshed = refreshedSets?.find( item => item.descriptorAssetID === set.descriptorAssetID );
						requireValue( refreshed, 'Local provider no longer exposes the declared static-mesh instance set' );
						return new TextEncoder().encode( JSON.stringify( refreshed.document ) );
					} );
					for ( const modelAsset of set.modelAssets ) {
						const modelURL = new URL( sourceRegion.asset, `${base}/` );
						modelURL.searchParams.set( 'cell', `${cellKey},${previewRegion.cellSizeMeters}` );
						modelURL.searchParams.set( 'payload', 'visual' );
						modelURL.searchParams.set( 'mesh', modelAsset.componentPath );
						modelURL.searchParams.set( 'lod', String( modelAsset.lodIndex ) );
						const regionCellKey = `${sourceRegion.id}\0${cellKey}`;
						let cellAssets = this.regionAssetsByCell.get( regionCellKey );
						if ( ! cellAssets ) this.regionAssetsByCell.set( regionCellKey, cellAssets = new Map() );
						cellAssets.set( modelAsset.assetId, modelURL.href );
						if ( ! this.regionAssets.has( modelAsset.assetId ) ) this.regionAssets.set( modelAsset.assetId, modelURL.href );
						if ( ! this.manifest.assets.some( asset => asset.id === modelAsset.assetId ) ) this.manifest.assets.push( { id: modelAsset.assetId, bytes: 0, kind: 'glb', priority } );
					}
				}
			} else {
				this.regionAssets.set( visualAssetId, visualURL.href );
				this.manifest.assets.push( { id: visualAssetId, bytes: 0, kind: 'model/gltf-binary', priority } );
				this.#setAssetPriorityRank( visualAssetId, LOCAL_REGION_CACHE_PRIORITY_RANK[ priority ] ?? 4 );
				this.manifest.objects.push( {
					id: visualObjectId, label: `${sourceRegion.label} visual cell ${cellKey}`, kind: 'asset-instance', assetId: visualAssetId,
					transform: { position: [ 0, 0, 0 ], yaw: 0 }, scale: [ 1, 1, 1 ], priority,
					streamingBounds: localRegionVisualStreamingBounds( cell.source.visualInstances, { center, radius: previewRegion.cellSizeMeters * Math.sqrt( 3 ) / 2, maxDistanceMeters: previewRegion.maxViewDistanceMeters } ), regionCell: true,
					sourceRegionCell: { regionID: sourceRegion.id, coordinates: cellCoordinates },
				} );
			}
		}
	}

	isCollisionPathReady( from, to, { loadedObjects } = {} ) {
		this.lastCollisionPathStatus = collisionPathStatus( {
			from, to, cellSizeMeters: this.cellSizeMeters,
			radius: this.playerCapsule.radiusMeters, height: this.playerCapsule.heightMeters,
			objectIDsByCell: this.collisionObjectIDsByCell, loadedObjectIDs: loadedObjects,
			unknownObjectIDs: this.unknownCollisionObjectIDs, unknownSourcesByCell: this.unknownSourcesByCell,
			unknownSourcesCompleteByCell: this.unknownSourcesCompleteByCell, knownCells: this.knownCells, emptyCellsAreVerified: this.emptyCollisionCellsAreVerified,
			missingCollisionPayloadObjectIDs: this.missingCollisionPayloadObjectIDs,
			missingKnownShapeObjectIDs: this.collisionObjectIDsMissingKnownShape,
		} );
		if ( this.regionDiagnostics ) {
			const signature = this.lastCollisionPathStatus.ready ? 'ready' : JSON.stringify( this.lastCollisionPathStatus );
			if ( signature !== this.lastCollisionPathDiagnostic ) {
				console.info( 'ElseMesh local-region movement gate:', JSON.stringify( {
					from: from?.toArray?.() || from, to: to?.toArray?.() || to, ...this.lastCollisionPathStatus,
				} ) );
				this.lastCollisionPathDiagnostic = signature;
			}
		}
		return this.lastCollisionPathStatus.ready;
	}

	collisionObjectIDsAlongPath( from, to ) {
		const objectIDs = new Set();
		for ( const cellKey of sweptCollisionCellKeys( from, to, { cellSizeMeters: this.cellSizeMeters, radius: this.playerCapsule.radiusMeters, height: this.playerCapsule.heightMeters } ) ) {
			for ( const objectID of this.collisionObjectIDsByCell.get( cellKey ) || [] ) objectIDs.add( objectID );
		}
		return objectIDs;
	}

	#setAssetPriorityRank( assetId, rank ) {
		const previous = this.assetPriorityRanks.get( assetId );
		const next = Math.min( previous ?? 4, rank );
		this.assetPriorityRanks.set( assetId, next );
		if ( next < ( previous ?? 4 ) ) {
			this.assets.get( assetId, next );
			for ( const [ key, entry ] of this.assetRanges ) {
				if ( entry.assetId === assetId ) this.assetRangePriorityRanks.set( key, Math.min( this.assetRangePriorityRanks.get( key ) ?? 4, next ) );
			}
			const diskPriorityUpdate = this.diskCache?.touch( assetId, next );
			if ( diskPriorityUpdate ) void diskPriorityUpdate.catch( error => {
				if ( this.regionDiagnostics ) console.warn( 'ElseMesh local-region disk-cache priority update failed:', error );
			} );
		}
	}

	#assetCachePriorityRank( assetId ) {
		return this.collisionAssetIDs.has( assetId ) ? 0 : this.assetPriorityRanks.get( assetId ) ?? 4;
	}

	#persistDiskEntries( entries, label ) {
		if ( ! this.diskCache || entries.length === 0 ) return;
		const queuedBytes = entries.reduce( ( total, entry ) => total + entry.bytes.byteLength, 0 );
		if ( ! Number.isSafeInteger( queuedBytes ) || queuedBytes > MAX_LOCAL_REGION_DISK_WRITE_QUEUE_BYTES || this.pendingDiskWriteBytes + queuedBytes > MAX_LOCAL_REGION_DISK_WRITE_QUEUE_BYTES ) {
			if ( this.regionDiagnostics ) console.info( 'ElseMesh local-region disk cache batch skipped:', JSON.stringify( { label, queuedBytes, pendingBytes: this.pendingDiskWriteBytes, limitBytes: MAX_LOCAL_REGION_DISK_WRITE_QUEUE_BYTES } ) );
			return;
		}
		this.pendingDiskWriteBytes += queuedBytes;
		const queuedAt = performance.now();
		for ( const entry of entries ) this.pendingDiskWriteEntries.push( {
			...entry,
			priorityRank: entry.priorityRank ?? this.assetPriorityRanks.get( entry.assetId ) ?? 4,
			publicImmutable: entry.publicImmutable ?? Boolean( this.#publicCDNAsset( entry.assetId ) ),
			label, queuedAt,
		} );
		if ( this.diskWriteFlushTimer === null ) {
			// A short provisional batching window collects sibling range writes without delaying delivery to the renderer.
			this.diskWriteFlushTimer = setTimeout( () => {
				this.diskWriteFlushTimer = null;
				void this.#flushDiskEntries();
			}, 16 );
		}
	}

	async #flushDiskEntries() {
		while ( this.pendingDiskWriteEntries.length ) {
			const entries = this.pendingDiskWriteEntries.splice( 0, MAX_LOCAL_REGION_DISK_WRITE_BATCH_ENTRIES );
			const batchBytes = entries.reduce( ( total, entry ) => total + entry.bytes.byteLength, 0 );
			try {
				const prepared = await Promise.all( entries.map( async entry => ( {
					assetId: entry.assetId,
					bytes: entry.bytes,
					digest: typeof entry.digest === 'function' ? await entry.digest() : await entry.digest,
					priorityRank: entry.priorityRank,
					publicImmutable: entry.publicImmutable,
				} ) ) );
				const stored = await this.diskCache.putMany( prepared );
				if ( this.regionDiagnostics ) console.info( 'ElseMesh local-region disk cache batch:', JSON.stringify( {
					labels: [ ...new Set( entries.map( entry => entry.label ) ) ], entries: prepared.length, bytes: batchBytes, stored,
					elapsedMs: performance.now() - Math.min( ...entries.map( entry => entry.queuedAt ) ),
				} ) );
			} catch ( error ) {
				if ( this.regionDiagnostics ) console.warn( 'ElseMesh local-region disk-cache batch write failed:', error );
			} finally {
				this.pendingDiskWriteBytes = Math.max( 0, this.pendingDiskWriteBytes - batchBytes );
			}
		}
	}

	async getAsset( assetId, { signal, diagnosticWork = null } = {} ) {
		abortIfNeeded( signal );
		const cachePriorityRank = this.#assetCachePriorityRank( assetId );
		const cached = this.assets.get( assetId, cachePriorityRank );
		if ( cached ) {
			this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase: 'browser-memory-cache' } );
			await this.diskCache?.touch( assetId, cachePriorityRank );
			return cached;
		}
		const assetURL = this.regionAssets.get( assetId );
		const syntheticAssetLoader = this.syntheticAssetLoaders.get( assetId );
		requireValue( this.manifest && ( assetURL || syntheticAssetLoader ), 'Local region asset was not declared by the provider' );
		const startedAt = performance.now();
		const phaseMs = {};
		let phaseStartedAt = performance.now();
		let diskBytes = null;
		this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase: 'browser-disk-cache-read' } );
		try { diskBytes = await this.diskCache?.get( assetId, cachePriorityRank ) || null; } catch ( error ) {
			if ( this.regionDiagnostics ) console.warn( 'ElseMesh local-region disk cache read failed:', error );
		}
		phaseMs.browserDiskCacheRead = performance.now() - phaseStartedAt;
		if ( diskBytes && syntheticAssetLoader ) {
			try {
				const cached = JSON.parse( new TextDecoder().decode( diskBytes ) );
				const declared = new Set( ( cached.models || [] ).flatMap( model => ( model.lods || [] ).map( lod => lod.assetId ) ).filter( id => this.regionAssets.has( id ) ) );
				const document = decodeStaticModelInstanceSet( diskBytes, { availableAssetIDs: declared } );
				if ( document.instances.some( instance => ! instance.placementId ) ) diskBytes = null;
			} catch {
				diskBytes = null;
			}
		}
		if ( diskBytes ) {
			this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase: 'browser-disk-cache-verify' } );
			if ( this.regionPayloadAssets.has( assetId ) && ! await this.#verifyRegionPayload( assetId, diskBytes ) ) diskBytes = null;
		}
		if ( diskBytes ) {
			phaseStartedAt = performance.now();
			this.#registerExternalTextureAssets( assetId, diskBytes );
			this.#updateCollisionCoverage( assetId, diskBytes );
			phaseMs.collisionCoverage = performance.now() - phaseStartedAt;
			if ( this.regionDiagnostics ) console.info( 'ElseMesh local-region disk cache hit:', JSON.stringify( { assetId, bytes: diskBytes.byteLength, elapsedMs: performance.now() - startedAt, phaseMs } ) );
			return this.#cacheAsset( assetId, diskBytes );
		}
		const publicAsset = this.#publicCDNAsset( assetId );
		if ( publicAsset && publicAsset.bytes <= MAX_LOCAL_REGION_CDN_FULL_FETCH_BYTES ) {
			try {
				this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'fetching', { phase: 'shared-cdn' } );
				const bytes = await this.#loadPublicCDNAsset( publicAsset, signal, cachePriorityRank, assetId );
				return this.#cacheAsset( assetId, bytes );
			} catch ( error ) {
				abortIfNeeded( signal );
				if ( this.regionDiagnostics ) console.warn( 'ElseMesh local-region CDN fetch failed; using the authorized provider:', JSON.stringify( { assetId, error: error?.message || String( error ) } ) );
			}
		}
		if ( this.regionTransportConnector?.fetchPeerAsset && /^sha256:[0-9a-f]{64}$/.test( assetId ) ) {
			try {
				this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'fetching', { phase: 'peer-cache' } );
				const bytes = await this.regionTransportConnector.fetchPeerAsset( assetId, { signal } );
				if ( bytes && bytes.byteLength > 0 && bytes.byteLength <= MAX_LOCAL_REGION_BYTES && await this.#verifyRegionPayload( assetId, bytes ) ) {
					this.#registerExternalTextureAssets( assetId, bytes );
					this.#updateCollisionCoverage( assetId, bytes );
					this.#persistDiskEntries( [ { assetId, bytes, digest: assetId.slice( 'sha256:'.length ), priorityRank: cachePriorityRank } ], 'peer asset' );
					this.onConnectionTransfer?.( 'peer', bytes.byteLength );
					return this.#cacheAsset( assetId, bytes );
				}
			} catch ( error ) {
				abortIfNeeded( signal );
				if ( this.regionDiagnostics ) console.warn( 'ElseMesh local-region peer asset fetch failed; using the authorized provider:', JSON.stringify( { assetId, error: error?.message || String( error ) } ) );
			}
		}
		if ( syntheticAssetLoader ) {
			this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase: 'generated-asset' } );
			const bytes = await syntheticAssetLoader( signal );
			requireValue( bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= MAX_STATIC_MODEL_INSTANCE_SET_BYTES, 'Generated local static-model descriptor exceeds its size limit' );
			this.#persistDiskEntries( [ { assetId, bytes, digest: null, priorityRank: cachePriorityRank } ], 'local static-model descriptor' );
			if ( this.regionDiagnostics ) console.info( 'ElseMesh local static-model descriptor generated:', JSON.stringify( { assetId, bytes: bytes.byteLength, elapsedMs: performance.now() - startedAt } ) );
			return this.#cacheAsset( assetId, bytes );
		}
		this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'fetching', { phase: 'world-provider' } );
		const bytes = await this.#withRegionLease( assetURL, signal, async ( response, leaseSignal ) => {
			if ( response.status === 404 ) {
				if ( this.regionPayloadAssets.has( assetId ) ) throw new Error( 'Local provider omitted a declared cell payload asset' );
				const collisionObjectID = this.collisionObjectIDByAsset.get( assetId );
				if ( collisionObjectID ) {
					this.unknownCollisionObjectIDs.add( collisionObjectID );
					this.missingCollisionPayloadObjectIDs.add( collisionObjectID );
					if ( this.collisionObjectIDsExpectShape.has( collisionObjectID ) ) this.collisionObjectIDsMissingKnownShape.add( collisionObjectID );
					return EMPTY_GLB;
				}
				return this.#cacheAsset( assetId, EMPTY_GLB );
			}
			if ( ! response.ok ) throw new Error( `Local region request failed (${response.status})` );
			const declaredLength = Number( response.headers.get( 'Content-Length' ) );
			requireValue( Number.isSafeInteger( declaredLength ) && declaredLength > 0 && declaredLength <= MAX_LOCAL_REGION_BYTES, 'Local region exceeds the browser memory limit' );
			const bodyStartedAt = performance.now();
			const bytes = new Uint8Array( await response.arrayBuffer() );
			phaseMs.responseBodyRead = performance.now() - bodyStartedAt;
			abortIfNeeded( leaseSignal );
			requireValue( bytes.byteLength === declaredLength && bytes.byteLength <= MAX_LOCAL_REGION_BYTES, 'Local region length is invalid' );
			let digestHex = null;
			const sourceETag = textureAssetETag( assetId );
			if ( sourceETag ) {
				requireValue( response.headers.get( 'ETag' ) === sourceETag, 'Local texture ETag does not match its source-derived asset id' );
			} else {
				const digestStartedAt = performance.now();
				const digest = await crypto.subtle.digest( 'SHA-256', bytes );
				phaseMs.responseDigest = performance.now() - digestStartedAt;
				digestHex = [ ...new Uint8Array( digest ) ].map( value => value.toString( 16 ).padStart( 2, '0' ) ).join( '' );
				requireValue( response.headers.get( 'ETag' ) === `"sha256-${digestHex}"`, 'Local region ETag does not match its content digest' );
			}
			if ( this.regionPayloadAssets.has( assetId ) ) requireValue( await this.#verifyRegionPayload( assetId, bytes, digestHex ), 'Local region payload does not match its declared content identity' );
			this.#registerExternalTextureAssets( assetId, bytes );
			phaseStartedAt = performance.now();
			this.#updateCollisionCoverage( assetId, bytes );
			phaseMs.collisionCoverage = performance.now() - phaseStartedAt;
			this.#persistDiskEntries( [ { assetId, bytes, digest: digestHex, priorityRank: cachePriorityRank } ], 'local-region asset' );
			return this.#cacheAsset( assetId, bytes );
		}, phaseMs, {}, diagnosticWork ? assetId : null, diagnosticWork ).catch( error => {
			if ( this.regionDiagnostics ) {
				const log = error?.name === 'AbortError' ? console.debug : console.error;
				log( error?.name === 'AbortError' ? 'ElseMesh local-region fetch cancelled:' : 'ElseMesh local-region fetch failed:', JSON.stringify( { assetId, elapsedMs: Math.round( performance.now() - startedAt ), error: error?.stack || String( error ) } ) );
			}
			throw error;
		} );
		if ( this.regionDiagnostics ) console.info( 'ElseMesh local-region fetched:', JSON.stringify( { assetId, bytes: bytes.byteLength, elapsedMs: performance.now() - startedAt, phaseMs } ) );
		if ( this.collisionAssetIDs.has( assetId ) ) {
			const elapsedMs = Math.min( 30000, Math.max( 100, performance.now() - startedAt ) );
			this.collisionLoadLatencyMs = Math.round( this.collisionLoadLatencyMs * 0.75 + elapsedMs * 0.25 );
		}
		return bytes;
	}

	#publicCDNAsset( assetId ) {
		if ( ! this.presenceEnabled || ! this.ownerManifest ) return null;
		const meshAsset = this.regionAssetCDNReferences.get( assetId );
		if ( meshAsset ) {
			if ( this.ownerManifest.contentDelivery === 'public' && typeof this.ownerManifest.cdnBaseURL === 'string' ) {
				try {
					const cdnURL = worldAssetCDNURL( this.ownerManifest.cdnBaseURL, meshAsset.id );
					return { ...meshAsset, cdnURL };
				} catch {}
			}
			if ( this.ownerManifest.contentDelivery === 'hybrid' ) {
				const declared = this.ownerManifest.assets?.find( candidate => candidate?.id === meshAsset.id && candidate.bytes === meshAsset.bytes && candidate.kind === meshAsset.kind && candidate.cdnURL );
				if ( declared && isValidWorldAssetCDNURL( declared.cdnURL, meshAsset.id ) ) return { ...meshAsset, cdnURL: declared.cdnURL };
			}
		}
		const regionPayload = this.regionPayloadAssets.get( assetId );
		if ( regionPayload?.cdnURL && regionPayload.bytes <= MAX_LOCAL_REGION_CDN_FULL_FETCH_BYTES && isValidWorldAssetCDNURL( regionPayload.cdnURL, regionPayload.id ) ) {
			return { id: regionPayload.id, bytes: regionPayload.bytes, kind: regionPayload.kind, cdnURL: regionPayload.cdnURL };
		}
		if ( ! /^sha256:[0-9a-f]{64}$/.test( assetId || '' ) ) return null;
		if ( this.ownerManifest.contentDelivery !== 'hybrid' && this.ownerManifest.contentDelivery !== 'public' ) return null;
		const asset = this.ownerManifest.assets?.find( candidate => candidate?.id === assetId && candidate.cdnURL );
		if ( ! asset || ! Number.isSafeInteger( asset.bytes ) || asset.bytes <= 0 || asset.bytes > MAX_LOCAL_REGION_CDN_FULL_FETCH_BYTES || ! isValidWorldAssetCDNURL( asset.cdnURL, assetId ) ) return null;
		return asset;
	}

	#regionPayloadCDNURL( reference ) {
		if ( this.ownerManifest?.contentDelivery === 'public' && typeof this.ownerManifest.cdnBaseURL === 'string' ) {
			try { return worldAssetCDNURL( this.ownerManifest.cdnBaseURL, reference.id ); } catch { return ''; }
		}
		if ( this.ownerManifest?.contentDelivery !== 'hybrid' ) return '';
		const declared = this.ownerManifest.assets?.find( asset => asset?.id === reference.id && asset.bytes === reference.bytes && asset.cdnURL );
		return declared && isValidWorldAssetCDNURL( declared.cdnURL, reference.id ) ? declared.cdnURL : '';
	}

	async #verifyRegionPayload( assetId, bytes, knownDigestHex = null ) {
		const reference = this.regionPayloadAssets.get( assetId );
		if ( ! reference ) return true;
		if ( bytes.byteLength !== reference.bytes ) return false;
		const digestHex = knownDigestHex || [ ...new Uint8Array( await crypto.subtle.digest( 'SHA-256', bytes ) ) ].map( value => value.toString( 16 ).padStart( 2, '0' ) ).join( '' );
		return `sha256:${digestHex}` === reference.id;
	}

	async #loadPublicCDNAsset( asset, signal, cachePriorityRank, cacheAssetId = asset.id ) {
		let bytes;
		try { bytes = await fetchWorldAssetFromCDN( asset, { signal, priorityRank: cachePriorityRank } ); }
		catch ( error ) {
			this.onConnectionTransferFailure?.( 'cdn', error );
			throw error;
		}
		this.onConnectionTransfer?.( 'cdn', bytes.byteLength );
		this.#persistDiskEntries( [ { assetId: cacheAssetId, bytes, digest: asset.id.slice( 'sha256:'.length ), priorityRank: cachePriorityRank } ], 'local-region shared CDN asset' );
		if ( asset.kind === 'glb' || asset.kind === 'model/gltf-binary' ) this.#registerExternalTextureAssets( cacheAssetId, bytes );
		return bytes;
	}

	registerExternalTextureAsset( parentAssetId, textureAssetId ) {
		requireValue( EXTERNAL_TEXTURE_ID.test( textureAssetId || '' ), 'External texture asset id is invalid' );
		const parentAssetURL = this.regionAssets.get( parentAssetId );
		requireValue( parentAssetURL, 'External texture source asset was not declared by the provider' );
		const sourceURL = new URL( parentAssetURL, this.localProvider );
		const textureURL = new URL( `${sourceURL.pathname}${sourceURL.search}`, this.#providerOrigin() );
		textureURL.searchParams.set( 'texture', textureAssetId );
		this.regionAssets.set( textureAssetId, textureURL.href );
		this.#setAssetPriorityRank( textureAssetId, this.#assetCachePriorityRank( parentAssetId ) );
	}

	#registerExternalTextureAssets( parentAssetId, bytes ) {
		if ( ! this.regionAssets.has( parentAssetId ) ) return;
		for ( const textureAssetId of externalTextureAssetIDs( bytes ) ) this.registerExternalTextureAsset( parentAssetId, textureAssetId );
	}

	async getAssetRange( assetId, { start, end, etag, sha256, totalLength, signal, diagnosticWork = null } = {} ) {
		abortIfNeeded( signal );
		const cachePriorityRank = this.#assetCachePriorityRank( assetId );
		requireValue( this.manifest && this.regionAssets.has( assetId ), 'Local region asset was not declared by the provider' );
		requireValue( Number.isSafeInteger( start ) && start >= 0 && Number.isSafeInteger( end ) && end >= start && end - start + 1 <= MAX_LOCAL_REGION_BYTES, 'Local region byte range is invalid' );
		if ( etag !== undefined ) requireValue( LOCAL_REGION_ETAG.test( etag ), 'Local region range ETag is invalid' );
		if ( sha256 !== undefined ) requireValue( /^[0-9a-f]{64}$/.test( sha256 ), 'Local region range digest is invalid' );
		if ( totalLength !== undefined ) requireValue( Number.isSafeInteger( totalLength ) && totalLength > end, 'Local region range total length is invalid' );
		const rangeKey = `${assetId}\n${etag || ''}\n${start}-${end}`;
		const cached = this.#getAssetRange( rangeKey, cachePriorityRank );
		if ( cached ) {
			this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase: 'browser-memory-range-cache' } );
			if ( etag && totalLength !== undefined ) await this.diskCache?.touch( `${assetId}\0range\0${etag}\0${start}-${end}`, cachePriorityRank );
			if ( sha256 ) requireValue( await this.#matchesSHA256( cached.bytes, sha256 ), 'Cached local region range does not match its digest' );
			return cached;
		}
		const diskKey = etag ? `${assetId}\0range\0${etag}\0${start}-${end}` : null;
		if ( diskKey && totalLength !== undefined && this.diskCache ) {
			try {
				this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase: 'range-disk-cache-read' } );
				const diskReadStartedAt = performance.now();
				const bytes = await this.diskCache.get( diskKey, cachePriorityRank );
				if ( bytes && bytes.byteLength === end - start + 1 && ( ! sha256 || await this.#matchesSHA256( bytes, sha256 ) ) ) {
					const result = { bytes, etag, start, end, totalLength };
					this.#cacheAssetRange( rangeKey, result, assetId );
					if ( this.regionDiagnostics ) console.info( 'ElseMesh local-region range disk cache hit:', JSON.stringify( { assetId, start, end, bytes: bytes.byteLength, elapsedMs: performance.now() - diskReadStartedAt } ) );
					return result;
				}
			} catch ( error ) {
				if ( this.regionDiagnostics ) console.warn( 'ElseMesh local-region range disk cache read failed:', error );
			}
		}
		const fullAsset = this.assets.get( assetId, cachePriorityRank );
		if ( fullAsset ) {
			this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase: 'browser-memory-asset-cache' } );
			await this.diskCache?.touch( assetId, cachePriorityRank );
			let fullETag = textureAssetETag( assetId );
			if ( ! fullETag ) {
				const digest = new Uint8Array( await crypto.subtle.digest( 'SHA-256', fullAsset ) );
				fullETag = `"sha256-${[ ...digest ].map( value => value.toString( 16 ).padStart( 2, '0' ) ).join( '' )}"`;
			}
			requireValue( etag === undefined || etag === fullETag, 'Cached local region asset changed since its range metadata was read' );
			requireValue( start < fullAsset.byteLength, 'Local region byte range starts beyond the cached asset' );
			const rangeEnd = Math.min( end, fullAsset.byteLength - 1 );
			const result = { bytes: fullAsset.slice( start, rangeEnd + 1 ), etag: fullETag, start, end: rangeEnd, totalLength: fullAsset.byteLength };
			if ( sha256 ) requireValue( await this.#matchesSHA256( result.bytes, sha256 ), 'Cached local region range does not match its digest' );
			this.#cacheAssetRange( rangeKey, result, assetId );
			if ( diskKey && totalLength !== undefined && rangeEnd === end ) {
				this.#persistDiskEntries( [ { assetId: diskKey, bytes: result.bytes, digest: () => this.#rangeCacheDigest( assetId, result.bytes ), priorityRank: cachePriorityRank, publicImmutable: Boolean( this.#publicCDNAsset( assetId ) ) } ], 'local-region range' );
			}
			return result;
		}
		const publicAsset = this.#publicCDNAsset( assetId );
		const publicETag = publicAsset ? `"sha256-${assetId.slice( 'sha256:'.length )}"` : '';
		if ( publicAsset && ( totalLength === undefined || totalLength === publicAsset.bytes ) && ( etag === undefined || etag === publicETag ) ) {
			try {
				this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'fetching', { phase: 'shared-cdn-range-source' } );
				const fullBytes = await this.#loadPublicCDNAsset( publicAsset, signal, cachePriorityRank );
				this.#cacheAsset( assetId, fullBytes );
				const rangeEnd = Math.min( end, fullBytes.byteLength - 1 );
				requireValue( start < fullBytes.byteLength, 'Publicly delivered asset byte range starts beyond the asset' );
				const result = { bytes: fullBytes.slice( start, rangeEnd + 1 ), etag: publicETag, start, end: rangeEnd, totalLength: fullBytes.byteLength };
				if ( sha256 ) requireValue( await this.#matchesSHA256( result.bytes, sha256 ), 'Publicly delivered asset range does not match its digest' );
				this.#cacheAssetRange( rangeKey, result, assetId );
				return result;
			} catch ( error ) {
				abortIfNeeded( signal );
				if ( this.regionDiagnostics ) console.warn( 'ElseMesh local-region CDN range fetch failed; using the authorized provider:', JSON.stringify( { assetId, error: error?.message || String( error ) } ) );
			}
		}
		const assetURL = this.regionAssets.get( assetId );
		this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'fetching', { phase: 'world-provider-range-source' } );
		return this.#withRegionLease( assetURL, signal, async ( response, leaseSignal ) => {
			if ( response.status !== 206 ) throw new Error( `Local region byte-range request returned HTTP ${response.status}; restart from fresh range metadata` );
			const returnedETag = response.headers.get( 'ETag' );
			requireValue( LOCAL_REGION_ETAG.test( returnedETag || '' ) && ( etag === undefined || returnedETag === etag ), 'Local region byte-range ETag is missing or changed' );
			const contentRange = response.headers.get( 'Content-Range' )?.match( /^bytes (\d+)-(\d+)\/(\d+)$/ );
			requireValue( contentRange, 'Local region byte-range response has no valid Content-Range' );
			const rangeStart = Number( contentRange[ 1 ] ), rangeEnd = Number( contentRange[ 2 ] ), returnedTotalLength = Number( contentRange[ 3 ] );
			requireValue( rangeStart === start && rangeEnd >= start && rangeEnd <= end && Number.isSafeInteger( returnedTotalLength ) && returnedTotalLength > rangeEnd && ( totalLength === undefined || totalLength === returnedTotalLength ), 'Local region byte-range response does not match the request' );
			const declaredLength = Number( response.headers.get( 'Content-Length' ) );
			requireValue( Number.isSafeInteger( declaredLength ) && declaredLength === rangeEnd - rangeStart + 1 && declaredLength <= MAX_LOCAL_REGION_BYTES, 'Local region byte-range length is invalid' );
			const bytes = new Uint8Array( await response.arrayBuffer() );
			abortIfNeeded( leaseSignal );
			requireValue( bytes.byteLength === declaredLength, 'Local region byte-range body length is invalid' );
			if ( sha256 ) requireValue( await this.#matchesSHA256( bytes, sha256 ), 'Local region byte-range digest does not match' );
			const result = { bytes, etag: returnedETag, start: rangeStart, end: rangeEnd, totalLength: returnedTotalLength };
			this.#cacheAssetRange( rangeKey, result, assetId );
			if ( diskKey && rangeStart === start && rangeEnd === end ) {
				this.#persistDiskEntries( [ { assetId: diskKey, bytes, digest: () => this.#rangeCacheDigest( assetId, bytes ), priorityRank: cachePriorityRank, publicImmutable: Boolean( this.#publicCDNAsset( assetId ) ) } ], 'local-region range' );
			}
			return result;
		}, {}, { Range: `bytes=${start}-${end}` }, diagnosticWork ? assetId : null, diagnosticWork );
	}

	async getAssetRanges( assetId, ranges, { etag, totalLength, signal, diagnosticWork = null } = {} ) {
		abortIfNeeded( signal );
		this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase: 'range-cache-check' } );
		const cachePriorityRank = this.#assetCachePriorityRank( assetId );
		requireValue( this.manifest && this.regionAssets.has( assetId ), 'Local region asset was not declared by the provider' );
		requireValue( Array.isArray( ranges ) && ranges.length >= 1 && ranges.length <= 64 && ranges.every( range => Number.isSafeInteger( range?.start ) && range.start >= 0 && Number.isSafeInteger( range?.end ) && range.end >= range.start && range.end - range.start + 1 <= MAX_LOCAL_REGION_BYTES ), 'Local region byte-range set is invalid' );
		if ( etag !== undefined ) requireValue( LOCAL_REGION_ETAG.test( etag ), 'Local region range ETag is invalid' );
		if ( totalLength !== undefined ) requireValue( Number.isSafeInteger( totalLength ) && ranges.every( range => range.end < totalLength ), 'Local region range total length is invalid' );
		const requested = ranges.map( ( range, index ) => ( { ...range, index } ) ).sort( ( a, b ) => a.start - b.start || a.end - b.end );
		for ( let index = 1; index < requested.length; index ++ ) requireValue( requested[ index ].start > requested[ index - 1 ].end, 'Local region byte ranges overlap' );
		const results = new Array( ranges.length );
		const missing = [];
		const diskCandidates = [];
		for ( const range of requested ) {
			const key = `${assetId}\n${etag || ''}\n${range.start}-${range.end}`;
			const cached = this.#getAssetRange( key, cachePriorityRank );
			if ( cached ) {
				if ( etag && totalLength !== undefined ) await this.diskCache?.touch( `${assetId}\0range\0${etag}\0${range.start}-${range.end}`, cachePriorityRank );
				results[ range.index ] = cached;
				continue;
			}
			const diskKey = etag && totalLength !== undefined ? `${assetId}\0range\0${etag}\0${range.start}-${range.end}` : null;
			if ( diskKey && this.diskCache ) {
				diskCandidates.push( { ...range, key, diskKey } );
			} else missing.push( { ...range, key, diskKey } );
		}
		for ( let offset = 0; offset < diskCandidates.length; ) {
			let batchLength = 0;
			let batchBytes = 0;
			for ( const range of diskCandidates.slice( offset, offset + LOCAL_REGION_CACHE_READ_CONCURRENCY ) ) {
				const bytes = range.end - range.start + 1;
				if ( batchLength && batchBytes + bytes > LOCAL_REGION_CACHE_READ_BATCH_BYTES ) break;
				batchLength ++;
				batchBytes += bytes;
				if ( bytes > LOCAL_REGION_CACHE_READ_BATCH_BYTES ) break;
			}
			const batch = diskCandidates.slice( offset, offset + batchLength );
			const reads = await Promise.all( batch.map( async range => {
				const startedAt = performance.now();
				try { return { range, bytes: await this.diskCache.get( range.diskKey, cachePriorityRank ), elapsedMs: performance.now() - startedAt }; }
				catch ( error ) { return { range, error }; }
			} ) );
			for ( const { range, bytes, elapsedMs, error } of reads ) {
				if ( error ) {
					if ( this.regionDiagnostics ) console.warn( 'ElseMesh local-region range disk cache read failed:', error );
					missing.push( range );
					continue;
				}
				if ( bytes?.byteLength !== range.end - range.start + 1 ) {
					missing.push( range );
					continue;
				}
				const value = { bytes, etag, start: range.start, end: range.end, totalLength };
				this.#cacheAssetRange( range.key, value, assetId );
				results[ range.index ] = value;
				if ( this.regionDiagnostics ) console.info( 'ElseMesh local-region range disk cache hit:', JSON.stringify( { assetId, start: range.start, end: range.end, bytes: bytes.byteLength, elapsedMs } ) );
			}
			offset += batch.length;
		}
		missing.sort( ( a, b ) => a.index - b.index );
		if ( missing.length === 0 ) {
			this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase: 'browser-range-cache' } );
			return results;
		}
		if ( missing.length === 1 ) {
			const range = missing[ 0 ];
			results[ range.index ] = await this.getAssetRange( assetId, { ...range, etag, totalLength, signal, diagnosticWork } );
			return results;
		}
		if ( this.regionTransport ) {
			this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'fetching', { phase: 'world-provider-range-batch' } );
			await Promise.all( missing.map( async range => {
				results[ range.index ] = await this.getAssetRange( assetId, { ...range, etag, totalLength, signal, diagnosticWork } );
			} ) );
			return results;
		}
		const assetURL = this.regionAssets.get( assetId );
		this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'fetching', { phase: 'world-provider-range-batch' } );
		return this.#withRegionLease( assetURL, signal, async response => {
			if ( response.status !== 206 ) throw new Error( `Local region multi-range request returned HTTP ${response.status}; restart from fresh range metadata` );
			const returnedETag = response.headers.get( 'ETag' );
			requireValue( LOCAL_REGION_ETAG.test( returnedETag || '' ) && ( etag === undefined || returnedETag === etag ), 'Local region multi-range ETag is missing or changed' );
			const parts = await parseByteRangeResponse( response );
			for ( const part of parts ) requireValue( Number.isSafeInteger( part.totalLength ) && part.totalLength > part.end && part.bytes.byteLength === part.end - part.start + 1 && ( totalLength === undefined || totalLength === part.totalLength ), 'Local region multi-range part is invalid' );
			const diskEntries = [];
			for ( const range of missing ) {
				const part = parts.find( candidate => candidate.start <= range.start && candidate.end >= range.end );
				requireValue( part, 'Local region multi-range response omitted a requested interval' );
				const bytes = part.bytes.slice( range.start - part.start, range.end - part.start + 1 );
				const value = { bytes, etag: returnedETag, start: range.start, end: range.end, totalLength: part.totalLength };
				this.#cacheAssetRange( range.key, value, assetId );
				results[ range.index ] = value;
				if ( range.diskKey ) {
					diskEntries.push( { assetId: range.diskKey, bytes, digest: () => this.#rangeCacheDigest( assetId, bytes ), priorityRank: cachePriorityRank, publicImmutable: Boolean( this.#publicCDNAsset( assetId ) ) } );
				}
			}
			this.#persistDiskEntries( diskEntries, 'local-region range batch' );
			return results;
		}, {}, { Range: `bytes=${missing.map( range => `${range.start}-${range.end}` ).join( ',' )}` }, diagnosticWork ? assetId : null, diagnosticWork );
	}

	async #matchesSHA256( bytes, expected ) {
		return await this.#digestSHA256( bytes ) === expected;
	}

	async #digestSHA256( bytes ) {
		const digest = new Uint8Array( await crypto.subtle.digest( 'SHA-256', bytes ) );
		return [ ...digest ].map( value => value.toString( 16 ).padStart( 2, '0' ) ).join( '' );
	}

	async #rangeCacheDigest( assetId, bytes ) {
		return isSourceTextureID( assetId ) ? null : this.#digestSHA256( bytes );
	}

	#cacheAssetRange( key, value, assetId ) {
		if ( value.bytes.byteLength > this.assetRangeCacheBudgetBytes ) return;
		const existing = this.assetRanges.get( key );
		const priorityRank = Math.min( this.assetRangePriorityRanks.get( key ) ?? 4, this.#assetCachePriorityRank( assetId ) );
		const requiredBytes = this.assetRangeBytes - ( existing?.bytes.byteLength || 0 ) + value.bytes.byteLength - this.assetRangeCacheBudgetBytes;
		if ( requiredBytes > 0 ) {
			const candidates = [ ...this.assetRanges.keys() ].map( ( candidateKey, index ) => ( {
				candidateKey,
				index,
				rank: this.assetRangePriorityRanks.get( candidateKey ) ?? 4,
				bytes: this.assetRanges.get( candidateKey ).bytes.byteLength,
			} ) ).filter( candidate => candidate.candidateKey !== key && candidate.rank > priorityRank )
				.sort( ( a, b ) => b.rank - a.rank || a.index - b.index );
			const victims = [];
			let reclaimableBytes = 0;
			for ( const candidate of candidates ) {
				victims.push( candidate.candidateKey );
				reclaimableBytes += candidate.bytes;
				if ( reclaimableBytes >= requiredBytes ) break;
			}
			if ( reclaimableBytes < requiredBytes ) return;
			for ( const victimKey of victims ) this.#deleteAssetRange( victimKey );
		}
		if ( existing ) {
			this.assetRanges.delete( key );
			this.assetRangeBytes -= existing.bytes.byteLength;
		}
		this.assetRanges.set( key, { ...value, assetId } );
		this.assetRangePriorityRanks.set( key, priorityRank );
		this.assetRangeBytes += value.bytes.byteLength;
	}

	#getAssetRange( key, priorityRank ) {
		const cached = this.assetRanges.get( key );
		if ( ! cached ) return undefined;
		this.assetRangePriorityRanks.set( key, Math.min( this.assetRangePriorityRanks.get( key ) ?? 4, priorityRank ) );
		this.assetRanges.delete( key );
		this.assetRanges.set( key, cached );
		return cached;
	}

	#deleteAssetRange( key ) {
		const existing = this.assetRanges.get( key );
		if ( ! existing ) return false;
		this.assetRanges.delete( key );
		this.assetRangePriorityRanks.delete( key );
		this.assetRangeBytes -= existing.bytes.byteLength;
		return true;
	}

	#updateCollisionCoverage( assetId, bytes ) {
		const collisionObjectID = this.collisionObjectIDByAsset.get( assetId );
		if ( ! collisionObjectID ) return;
		// A parsed empty GLB is coverage only when provider evidence proves every source is classified and non-blocking.
		const hasCollisionShape = hasEmbeddedCollisionShape( bytes );
		this.missingCollisionPayloadObjectIDs.delete( collisionObjectID );
		if ( this.collisionObjectIDsExpectShape.has( collisionObjectID ) && ! hasCollisionShape ) this.collisionObjectIDsMissingKnownShape.add( collisionObjectID );
		else this.collisionObjectIDsMissingKnownShape.delete( collisionObjectID );
		const verifiedEmpty = this.verifiedEmptyCollisionObjectIDs.has( collisionObjectID ) && ! hasCollisionShape;
		if ( ( hasCollisionShape || verifiedEmpty ) && ! this.unverifiedCollisionSourceObjectIDs.has( collisionObjectID ) ) this.unknownCollisionObjectIDs.delete( collisionObjectID );
		else this.unknownCollisionObjectIDs.add( collisionObjectID );
	}

	async #withRegionLease( assetURL, signal, consumeResponse, phaseMs = {}, requestHeaders = {}, diagnosticAssetId = null, diagnosticWork = null ) {
		const sourceURL = new URL( assetURL, this.localProvider );
		const url = new URL( `${sourceURL.pathname}${sourceURL.search}`, this.#providerOrigin() );
		const priority = url.searchParams.get( 'payload' ) === 'collision' ? 0 : url.searchParams.has( 'texture' ) ? 2 : 1;
		return this.regionRequestQueue.run( signal, priority, () => this.#fetchWithRegionLease( assetURL, signal, consumeResponse, phaseMs, requestHeaders, diagnosticAssetId, diagnosticWork ) );
	}

	async #fetchWithRegionLease( assetURL, signal, consumeResponse, phaseMs, requestHeaders, diagnosticAssetId, diagnosticWork ) {
		abortIfNeeded( signal );
		const sourceURL = new URL( assetURL, this.localProvider );
		const regionURL = new URL( `${sourceURL.pathname}${sourceURL.search}`, this.#providerOrigin() );
		const leaseURL = new URL( `${regionURL.pathname}/leases`, this.#providerOrigin() );
		leaseURL.searchParams.set( 'cell', regionURL.searchParams.get( 'cell' ) || '' );
		leaseURL.searchParams.set( 'payload', regionURL.searchParams.get( 'payload' ) || 'visual' );
		for ( const parameter of [ 'mesh', 'lod' ] ) {
			if ( regionURL.searchParams.has( parameter ) ) leaseURL.searchParams.set( parameter, regionURL.searchParams.get( parameter ) );
		}
		let phaseStartedAt = performance.now();
		const authHeaders = this.#contentHeaders();
		const leaseResponse = await this.#providerFetch( leaseURL, { method: 'POST', credentials: 'omit', cache: 'no-store', signal, headers: authHeaders }, diagnosticAssetId, diagnosticWork );
		phaseMs.providerLeaseRequest = performance.now() - phaseStartedAt;
		if ( ! leaseResponse.ok ) {
			const error = new Error( `Local region lease request failed (${leaseResponse.status})` );
			error.status = leaseResponse.status;
			throw error;
		}
		phaseStartedAt = performance.now();
		const lease = await leaseResponse.json();
		phaseMs.providerLeaseResponseParse = performance.now() - phaseStartedAt;
		requireValue( /^[a-f0-9]{32}$/.test( lease?.leaseId || '' ) && lease.expiresInSeconds === 30, 'Local region provider returned an invalid lease' );
		const controller = new AbortController();
		const abort = () => controller.abort( signal?.reason || new DOMException( 'Aborted', 'AbortError' ) );
		if ( signal?.aborted ) abort();
		else signal?.addEventListener( 'abort', abort, { once: true } );
		const controlURL = new URL( `/v1/leases/${lease.leaseId}`, this.#providerOrigin() );
		let renewalTimer;
		let released = false;
		const renew = async () => {
			if ( released || controller.signal.aborted ) return;
			try {
				const response = await this.#providerFetch( controlURL, { method: 'POST', credentials: 'omit', cache: 'no-store', signal: controller.signal, headers: authHeaders }, diagnosticAssetId, diagnosticWork );
				if ( ! response.ok ) throw new Error( `Local region lease renewal failed (${response.status})` );
				if ( ! released && ! controller.signal.aborted ) renewalTimer = setTimeout( () => { renew(); }, REGION_LEASE_RENEW_MS );
			} catch ( error ) {
				if ( ! released && ! controller.signal.aborted ) controller.abort( error );
			}
		};
		renewalTimer = setTimeout( () => { renew(); }, REGION_LEASE_RENEW_MS );
		const leasedURL = new URL( regionURL );
		leasedURL.searchParams.set( 'lease', lease.leaseId );
		try {
			phaseStartedAt = performance.now();
			const response = await this.#providerFetch( leasedURL, { credentials: 'omit', cache: 'no-store', signal: controller.signal, headers: this.#contentHeaders( requestHeaders ) }, diagnosticAssetId, diagnosticWork );
			phaseMs.providerRegionResponse = performance.now() - phaseStartedAt;
			if ( response.status === 403 ) {
				const error = new Error( 'Local region content request is forbidden for the current admitted view' );
				error.status = response.status;
				throw error;
			}
			return await consumeResponse( response, controller.signal );
		} finally {
			released = true;
			clearTimeout( renewalTimer );
			signal?.removeEventListener( 'abort', abort );
			phaseStartedAt = performance.now();
			try {
				const releaseURL = new URL( `${controlURL.pathname}/release`, this.#providerOrigin() );
				await this.#providerFetch( releaseURL, { method: 'POST', credentials: 'omit', cache: 'no-store', keepalive: true, headers: authHeaders }, diagnosticAssetId, diagnosticWork );
			} catch { /* Lease expiry reclaims interest if the browser has gone away. */ }
			phaseMs.providerLeaseRelease = performance.now() - phaseStartedAt;
		}
	}

	#cacheAsset( assetId, bytes ) {
		this.assets.set( assetId, bytes, this.#assetCachePriorityRank( assetId ) );
		this.assetBytes = this.assets.cachedBytes;
		return bytes;
	}

	releaseAsset( assetId ) {
		const bytes = this.assets.get( assetId );
		if ( bytes ) {
			this.assets.delete( assetId );
			this.assetBytes = this.assets.cachedBytes;
		}
		let releasedRange = false;
		for ( const [ key, entry ] of this.assetRanges ) {
			if ( entry.assetId !== assetId ) continue;
			releasedRange = this.#deleteAssetRange( key ) || releasedRange;
		}
		return Boolean( bytes ) || releasedRange;
	}

	async preload( { assetIDs, position, viewPriorityByAsset = new Map(), signal, onProgress = () => {}, onAsset, retainAssets = true, retainAssetIDs = new Set(), concurrency = LOCAL_REGION_CACHE_READ_CONCURRENCY } = {} ) {
		requireValue( this.manifest, 'Load the local world descriptor first' );
		requireValue( typeof onProgress === 'function', 'Local region preload progress callback must be a function' );
		requireValue( onAsset === undefined || typeof onAsset === 'function', 'Local region asset callback must be a function' );
		requireValue( typeof retainAssets === 'boolean', 'Local region retention option must be a boolean' );
		requireValue( retainAssetIDs instanceof Set, 'Local region retained asset IDs must be a Set' );
		requireValue( Number.isInteger( concurrency ) && concurrency >= 1 && concurrency <= 8, 'Local region preload concurrency is invalid' );
		requireValue( viewPriorityByAsset instanceof Map && [ ...viewPriorityByAsset.values() ].every( value => typeof value === 'number' && ! Number.isNaN( value ) && value >= 0 ), 'Local region visual priority map is invalid' );
		const requested = assetIDs ? [ ...new Set( assetIDs ) ] : [ ...new Set( [
			...( this.manifest.objects || [] ).map( object => object.assetId ).filter( Boolean ),
			...( this.manifest.components || [] ).flatMap( worldComponentAssetIDs ),
		] ) ];
		const now = performance.now();
		const selected = requested.filter( assetId => ( this.forbiddenAssetRetry.get( this.#assetRetryKey( assetId ) )?.retryAt ?? -Infinity ) <= now );
		if ( this.regionDiagnostics && selected.length !== requested.length ) console.info( 'ElseMesh local-region forbidden assets deferred:', JSON.stringify( { count: requested.length - selected.length } ) );
		const selectedSet = new Set( selected );
		const assetKinds = new Map( this.manifest.assets.map( asset => [ asset.id, asset.kind ] ) );
		for ( const assetId of selected ) {
			const authoredRank = this.assetPriorityRanks.get( assetId ) ?? 4;
			this.#setAssetPriorityRank( assetId, this.collisionAssetIDs.has( assetId ) ? 0 : viewPriorityByAsset.has( assetId ) ? 2 : authoredRank );
		}
		const originalOrder = new Map( selected.map( ( assetId, index ) => [ assetId, index ] ) );
		const distanceByAsset = new Map();
		if ( position !== undefined ) {
			requireValue( Array.isArray( position ) && position.length === 3 && position.every( Number.isFinite ), 'Local region preload position is invalid' );
			for ( const object of this.manifest.objects ) {
				if ( ! object.regionCell || ! object.assetId || ! selectedSet.has( object.assetId ) || ! object.streamingBounds?.center ) continue;
				const center = object.streamingBounds.center;
				const dx = center[ 0 ] - position[ 0 ], dy = center[ 1 ] - position[ 1 ], dz = center[ 2 ] - position[ 2 ];
				const distance = Math.max( 0, Math.hypot( dx, dy, dz ) - ( object.streamingBounds.radius || 0 ) );
				distanceByAsset.set( object.assetId, Math.min( distanceByAsset.get( object.assetId ) ?? Infinity, distance ) );
			}
			for ( const component of this.manifest.components || [] ) {
				const bounds = component.streamingBounds;
				if ( ! bounds?.center ) continue;
				const dx = bounds.center[ 0 ] - position[ 0 ], dy = bounds.center[ 1 ] - position[ 1 ], dz = bounds.center[ 2 ] - position[ 2 ];
				const distance = Math.max( 0, Math.hypot( dx, dy, dz ) - ( bounds.radius || 0 ) );
				for ( const assetId of worldComponentAssetIDs( component ) ) {
					if ( selectedSet.has( assetId ) ) distanceByAsset.set( assetId, Math.min( distanceByAsset.get( assetId ) ?? Infinity, distance ) );
				}
			}
		}
		selected.sort( ( a, b ) => {
			const collisionOrder = Number( ! this.collisionAssetIDs.has( a ) ) - Number( ! this.collisionAssetIDs.has( b ) );
			if ( collisionOrder ) return collisionOrder;
			const priorityA = viewPriorityByAsset.get( a ) ?? 0, priorityB = viewPriorityByAsset.get( b ) ?? 0;
			if ( priorityA !== priorityB ) return priorityA > priorityB ? -1 : 1;
			const distanceA = distanceByAsset.get( a ) ?? Infinity, distanceB = distanceByAsset.get( b ) ?? Infinity;
			if ( distanceA !== distanceB ) return distanceA - distanceB;
			return originalOrder.get( a ) - originalOrder.get( b );
		} );
		const loaded = new Map();
		const startupWorkByAsset = new Map();
		const workForAsset = assetId => {
			if ( startupWorkByAsset.has( assetId ) ) return startupWorkByAsset.get( assetId );
			const expectedBytes = this.manifest.assets.find( asset => asset.id === assetId )?.bytes ?? null;
			const work = this.ownerConnector?.startStartupAsset?.( assetId, expectedBytes ) ?? null;
			startupWorkByAsset.set( assetId, work );
			return work;
		};
		const prepareAsset = async assetId => {
			const kind = assetKinds.get( assetId );
			const isGLB = kind === 'glb' || kind === 'model/gltf-binary';
			const retryKey = this.#assetRetryKey( assetId );
			const diagnosticWork = workForAsset( assetId );
			try {
				const progressive = this.collisionAssetIDs.has( assetId ) || ! isGLB ? null : await fetchGLBWithCoarseKTX2( this, assetId, {
					signal,
					diagnosticWork,
					onStage: phase => this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase } ),
				} );
				if ( ! progressive ) this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'fetching', { phase: 'full-asset' } );
				const bytes = progressive?.bytes || await this.getAsset( assetId, { signal, diagnosticWork } );
				this.forbiddenAssetRetry.delete( retryKey );
				return { assetId, bytes, progressive, diagnosticWork };
			} catch ( error ) {
				this.ownerConnector?.finishStartupAsset?.( diagnosticWork, { success: false, error } );
				startupWorkByAsset.delete( assetId );
				if ( error?.status === 403 ) {
					const previous = this.forbiddenAssetRetry.get( retryKey );
					const delayMs = Math.min( REGION_ASSET_FORBIDDEN_RETRY_MAX_MS,
						previous ? Math.max( REGION_ASSET_FORBIDDEN_RETRY_INITIAL_MS, ( previous.delayMs || REGION_ASSET_FORBIDDEN_RETRY_INITIAL_MS ) * 2 ) : REGION_ASSET_FORBIDDEN_RETRY_INITIAL_MS );
					this.forbiddenAssetRetry.delete( retryKey );
					if ( this.forbiddenAssetRetry.size >= MAX_REGION_ASSET_FORBIDDEN_RETRIES ) this.forbiddenAssetRetry.delete( this.forbiddenAssetRetry.keys().next().value );
					this.forbiddenAssetRetry.set( retryKey, { retryAt: performance.now() + delayMs, delayMs } );
				}
				throw error;
			}
		};
		const installAsset = async ( prepared, index ) => {
			const { assetId, bytes, progressive, diagnosticWork } = prepared;
			const retain = retainAssets || retainAssetIDs.has( assetId );
			const installStartedAt = performance.now();
			try {
				this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'installing', { phase: 'scene-install', bytes: bytes.byteLength } );
				if ( onAsset ) await onAsset( assetId, bytes, progressive, diagnosticWork );
				if ( retain ) loaded.set( assetId, bytes );
				if ( this.regionDiagnostics && onAsset ) console.info( 'ElseMesh local-region installed:', JSON.stringify( { assetId, bytes: bytes.byteLength, elapsedMs: Math.round( performance.now() - installStartedAt ) } ) );
				this.ownerConnector?.finishStartupAsset?.( diagnosticWork, { success: true, bytes: bytes.byteLength } );
				startupWorkByAsset.delete( assetId );
			} catch ( error ) {
				this.ownerConnector?.finishStartupAsset?.( diagnosticWork, { success: false, error, bytes: bytes.byteLength } );
				startupWorkByAsset.delete( assetId );
				if ( this.regionDiagnostics ) {
					const log = error?.name === 'AbortError' ? console.debug : console.error;
					log( error?.name === 'AbortError' ? 'ElseMesh local-region install cancelled:' : 'ElseMesh local-region install failed:', JSON.stringify( { assetId, bytes: bytes.byteLength, elapsedMs: Math.round( performance.now() - installStartedAt ), error: error?.stack || String( error ) } ) );
				}
				throw error;
			} finally {
				if ( ! retain ) this.releaseAsset( assetId );
			}
			onProgress( index + 1, selected.length );
		};
		for ( let offset = 0; offset < selected.length; ) {
			abortIfNeeded( signal );
			const candidates = selected.slice( offset, offset + concurrency );
			const sizes = await Promise.all( candidates.map( async assetId => {
				const diagnosticWork = workForAsset( assetId );
				this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase: 'asset-cache-sizing' } );
				try {
					const resident = this.assets.get( assetId );
					const size = resident?.byteLength ?? await this.diskCache?.cachedByteLength( assetId ) ?? null;
					this.ownerConnector?.updateStartupAsset?.( diagnosticWork, 'preparing', { phase: resident ? 'memory-cache-sized' : size === null ? 'asset-cache-miss' : 'disk-cache-sized' } );
					return size;
				} catch ( error ) {
					this.ownerConnector?.finishStartupAsset?.( diagnosticWork, { success: false, error } );
					startupWorkByAsset.delete( assetId );
					throw error;
				}
			} ) );
			let batchBytes = 0;
			let batchLength = 0;
			for ( const size of sizes ) {
				if ( size === null || size > LOCAL_REGION_CACHE_READ_BATCH_BYTES || batchBytes + size > LOCAL_REGION_CACHE_READ_BATCH_BYTES ) {
					if ( batchLength === 0 ) batchLength = 1;
					break;
				}
				batchBytes += size;
				batchLength ++;
			}
			const assetIDsToPrepare = selected.slice( offset, offset + batchLength );
			const prepared = await Promise.all( assetIDsToPrepare.map( prepareAsset ) );
			for ( let index = 0; index < prepared.length; index ++ ) await installAsset( prepared[ index ], offset + index );
			offset += prepared.length;
		}
		return loaded;
	}

	close() {
		this.closed = true;
		this.ownerConnector?.close?.();
		this.ownerConnector = null;
		this.regionTransportConnector = null;
		this.regionTransport = null;
		this.regionSelectionUpdateController?.abort( new DOMException( 'Local region connector closed', 'AbortError' ) );
		this.regionSelectionUpdateController = null;
		this.contentCapability = '';
		this.contentCapabilityExpiresAt = 0;
		this.assets.clear();
		this.assetBytes = 0;
		this.assetRanges.clear();
		this.assetRangePriorityRanks.clear();
		this.assetRangeBytes = 0;
		this.regionAssets.clear();
		this.forbiddenAssetRetry.clear();
		this.initialRegionCellObjectIDs.clear();
		this.collisionAssetIDs.clear();
		this.collisionObjectIDByAsset.clear();
		this.unknownCollisionObjectIDs.clear();
		this.missingCollisionPayloadObjectIDs.clear();
		this.unverifiedCollisionSourceObjectIDs.clear();
		this.verifiedEmptyCollisionObjectIDs.clear();
		this.collisionObjectIDsExpectShape.clear();
		this.collisionObjectIDsMissingKnownShape.clear();
		this.collisionObjectIDsByCell.clear();
		this.unknownSourcesByCell.clear();
		this.unknownSourcesCompleteByCell.clear();
		this.allCollisionSourcesIndexed = false;
		this.emptyCollisionCellsAreVerified = false;
		this.collisionLoadLatencyMs = 2000;
		this.cellSizeMeters = 0;
	}
}
