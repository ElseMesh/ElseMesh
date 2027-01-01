import { validatePortalBack } from './PortalSideContract.js';
import { isValidWorldCollisionCompound, isValidWorldCollisionTag, validateObjectLODs, validateWorldEntryPoints, validateWorldSpawn, worldComponentRuntimeRecord } from './WorldSource.js';
import { validatePresencePose } from './PlayerPresence.js';
import { validateWorldRequirements } from './WorldRules.js';
import { matchingPortalAgreement, validatePortalRouteContract } from './PortalAgreement.js';
import { validateWorldExperience } from './WorldExperience.js';
import { verifySignedDocument } from './SignedDocument.js';
import { isWorldID, WORLD_PROTOCOL_NAMESPACE } from './WorldIdentity.js';
import { worldComponentAssetIDs } from './WorldComponentRegistry.js';
import { loadWorldManifestProviders } from './WorldProviderLoader.js';
import { decodeWorldInviteRoute, decodeWorldInviteTicket, encodeWorldInviteRoute, encodeWorldInviteTicket, isCompactWorldID, isWorldInviteTicketCode, worldInviteCodesFromLocation, worldInviteOwnerMatches, WORLD_INVITE_ROUTE_KEYS } from './WorldInvite.js';
import { fetchWorldAssetFromCDN, isValidWorldAssetCDNURL, normalizeWorldAssetCDNBase } from './WorldAssetCDN.js';
import { ConnectionDiagnostics } from './ConnectionDiagnostics.js';
import { PriorityAssetCache, worldAssetImportanceRank, worldAssetMemoryCacheBudgetBytes } from './PriorityAssetCache.js';

export { verifySignedDocument } from './SignedDocument.js';

const ASSET_CHUNK_BYTES = 128 * 1024;
const MAX_REGION_PROVIDER_ASSET_BYTES = 768 * 1024 * 1024;
const MAX_WEBRTC_REGION_RESPONSE_BYTES = 1 << 20;
const MAX_WEBRTC_REGION_RESPONSE_CHUNK_CHARS = 32 << 10;
const MAX_WEBRTC_REGION_RESPONSE_BASE64_CHARS = Math.ceil( MAX_WEBRTC_REGION_RESPONSE_BYTES / 3 ) * 4;
const MAX_ASSET_BYTES = 2 * 1024 * 1024 * 1024;
const PEER_ASSET_TRANSFER_TIMEOUT_MS = 20_000;
const PRIORITY_ORDER = Object.freeze( [ 'visible', 'nearby', 'background' ] );
const DIRECT_WORLD_PATH_ERROR_CODE = 'DIRECT_WORLD_PATH_UNAVAILABLE';
export const DEFAULT_ZEROTIER_NETWORK_ID = 'e3918db4832a3056';
export const WORLD_INVITE_HISTORY_STATE_KEY = '__elsemeshInviteTicketCode';
// Provisional budget: an unavailable optional overlay route must not make
// ordinary browser visitors wait for the general 20-second gateway timeout.
// Tune this from observed Local Network Access and private-route timings.
const ZERO_TIER_PRIVATE_ROUTE_TIMEOUT_MS = 2500;
// Let visitors answer the browser's Local Network Access prompt before the
// shorter connection timeout begins.
const LOCAL_NETWORK_PERMISSION_TIMEOUT_MS = 60_000;
const sharedWorldAssetCache = new PriorityAssetCache( worldAssetMemoryCacheBudgetBytes() );

function invariant( value, message ) { if ( ! value ) throw new Error( message ); }

function normalizedGatewayDataPolicy( value ) {
	return value === 'world-data' ? 'world-data' : 'control-only';
}

function directWorldPathError( message, reason, cause = undefined ) {
	const error = new Error( message, cause === undefined ? undefined : { cause } );
	error.code = DIRECT_WORLD_PATH_ERROR_CODE;
	error.reason = reason;
	return error;
}

function worldPublicPathUnavailable( error ) {
	const unavailable = new Error( `Could not connect using the world's public gateway route: ${error.message}`, { cause: error } );
	unavailable.code = 'WORLD_PUBLIC_PATH_UNAVAILABLE';
	unavailable.reason = 'PUBLIC_PATH_UNAVAILABLE';
	return unavailable;
}

function invalidDynamicRegionResponse( reason, description ) {
	const error = new Error( `Worldd returned an invalid dynamic region response: ${description}` );
	error.code = reason;
	return error;
}

function validateDynamicRegionReply( reply, worldId ) {
	if ( ! reply || typeof reply !== 'object' || Array.isArray( reply ) ) throw invalidDynamicRegionResponse( 'dynamic_region_response_not_object', 'response is not an object' );
	if ( reply.type !== 'region.response' ) throw invalidDynamicRegionResponse( 'dynamic_region_response_type_invalid', 'unexpected response type' );
	if ( reply.worldId !== worldId ) throw invalidDynamicRegionResponse( 'dynamic_region_world_id_mismatch', 'response WorldID does not match the connected world' );
	if ( ! Number.isInteger( reply.regionStatus ) || reply.regionStatus < 200 || reply.regionStatus > 599 ) throw invalidDynamicRegionResponse( 'dynamic_region_http_status_invalid', 'HTTP status is invalid' );
	const responseHeaders = reply.regionHeaders === undefined ? {} : reply.regionHeaders;
	if ( ! responseHeaders || typeof responseHeaders !== 'object' || Array.isArray( responseHeaders ) ) throw invalidDynamicRegionResponse( 'dynamic_region_headers_invalid', 'response headers are invalid' );
	try { new Headers( responseHeaders ); }
	catch { throw invalidDynamicRegionResponse( 'dynamic_region_headers_invalid', 'response headers are invalid' ); }
	if ( typeof reply.regionBody !== 'string' ) throw invalidDynamicRegionResponse( 'dynamic_region_body_invalid', 'response body is missing or invalid' );
	try { decodeBase64( reply.regionBody ); }
	catch { throw invalidDynamicRegionResponse( 'dynamic_region_body_encoding_invalid', 'response body encoding is invalid' ); }
}

function throwIfAborted( signal ) {
	if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
}

function createTimeoutSignal( parentSignal, timeoutMs, message ) {
	const controller = new AbortController();
	const abort = () => controller.abort( parentSignal.reason || new DOMException( 'Aborted', 'AbortError' ) );
	if ( parentSignal?.aborted ) abort();
	else parentSignal?.addEventListener( 'abort', abort, { once: true } );
	const timeout = setTimeout( () => controller.abort( new Error( message ) ), timeoutMs );
	return {
		signal: controller.signal,
		dispose() {
			clearTimeout( timeout );
			parentSignal?.removeEventListener( 'abort', abort );
		},
	};
}

function combineAbortSignals( ...signals ) {
	const controller = new AbortController();
	const listeners = [];
	for ( const signal of signals.filter( Boolean ) ) {
		const abort = () => controller.abort( signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
		if ( signal.aborted ) {
			abort();
			break;
		}
		signal.addEventListener( 'abort', abort, { once: true } );
		listeners.push( [ signal, abort ] );
	}
	return {
		signal: controller.signal,
		dispose() { for ( const [ signal, abort ] of listeners ) signal.removeEventListener( 'abort', abort ); },
	};
}

export function assetConcurrencyForConnection( connection = globalThis.navigator?.connection, measuredBytesPerSecond = null ) {
	if ( connection?.saveData ) return 1;
	const type = connection?.effectiveType;
	const downlink = Number.isFinite( connection?.downlink ) && connection.downlink > 0 ? connection.downlink : null;
	if ( type === 'slow-2g' || type === '2g' || ( downlink !== null && downlink < 1 ) ) return 1;
	if ( Number.isFinite( measuredBytesPerSecond ) && measuredBytesPerSecond > 0 ) {
		if ( measuredBytesPerSecond < 768 * 1024 ) return 1;
		if ( measuredBytesPerSecond < 4 * 1024 * 1024 ) return 2;
		return 3;
	}
	if ( ! connection ) return 3;
	if ( type === '3g' || ( downlink !== null && downlink < 4 ) ) return 2;
	return 3;
}

export function worldLinkFromLocation( location = globalThis.location, historyState = globalThis.history?.state ) {
	const outerParams = new URLSearchParams( location.search );
	const inviteCodes = worldInviteCodesFromLocation( location );
	if ( ! inviteCodes.length && historyState && typeof historyState === 'object' && ! Array.isArray( historyState ) ) {
		const restoredTicketCode = historyState[ WORLD_INVITE_HISTORY_STATE_KEY ];
		if ( typeof restoredTicketCode === 'string' && isWorldInviteTicketCode( restoredTicketCode ) ) {
			try {
				decodeWorldInviteTicket( restoredTicketCode );
				inviteCodes.push( restoredTicketCode );
			} catch { /* Corrupted history state is not an invite credential. */ }
		}
	}
	let params = outerParams;
	let inviteTicket = null;
	let inviteGateway = '';
	if ( inviteCodes.length ) {
		invariant( inviteCodes.length === 1, 'Browser location contains duplicate invite route codes' );
		if ( isWorldInviteTicketCode( inviteCodes[ 0 ] ) ) {
			invariant( ! WORLD_INVITE_ROUTE_KEYS.some( key => key !== 'gateway' && outerParams.has( key ) ) && ! [ 'ztNodeId', 'ztNetworkId', 'ztGateway', 'ztNodeRecord' ].some( key => outerParams.has( key ) ) && ! outerParams.has( 'localProvider' ) && ! outerParams.has( 'localMap' ), 'Compact invites cannot be combined with separate world or local-provider route parameters' );
			invariant( outerParams.getAll( 'gateway' ).length <= 1, 'Compact invite contains duplicate gateways' );
			inviteGateway = outerParams.get( 'gateway' ) || '';
			invariant( ! inviteGateway || validSecureGateway( inviteGateway ), 'Compact invite gateway must be a secure HTTPS/WSS origin' );
			inviteTicket = decodeWorldInviteTicket( inviteCodes[ 0 ] );
			params = new URLSearchParams( [ [ 'worldId', inviteTicket.worldId ] ] );
		} else {
			invariant( ! WORLD_INVITE_ROUTE_KEYS.some( key => outerParams.has( key ) ) && ! [ 'ztNodeId', 'ztNetworkId', 'ztGateway', 'ztNodeRecord' ].some( key => outerParams.has( key ) ) && ! outerParams.has( 'localProvider' ) && ! outerParams.has( 'localMap' ), 'Compact invites cannot be combined with separate world or local-provider route parameters' );
			params = decodeWorldInviteRoute( inviteCodes[ 0 ] );
		}
	}
	invariant( ! [ 'ztNodeId', 'ztNetworkId', 'ztGateway', 'ztNodeRecord' ].some( key => params.has( key ) ), 'Invite routes must not contain ZeroTier IDs or private node records' );
	const configuredLocalWorld = inviteCodes.length ? null : globalThis.ELSEMESH_CONFIG?.localWorld;
	const localProvider = params.get( 'localProvider' ) || configuredLocalWorld?.provider;
	const localMap = params.get( 'localMap' ) || configuredLocalWorld?.map;
	if ( localProvider || localMap ) {
		invariant( localProvider && localMap, 'A local provider URL and map name must be supplied together' );
		invariant( ! params.has( 'ztNodeId' ) && params.getAll( 'worldId' ).length <= 1 && params.getAll( 'nodeId' ).length <= 1 && params.getAll( 'gateway' ).length <= 1, 'Local region links accept only one worldd owner route' );
		const provider = new URL( localProvider );
		const loopback = ( hostname ) => [ 'localhost', '127.0.0.1', '[::1]' ].includes( hostname );
		invariant( [ 'http:', 'https:' ].includes( provider.protocol ) && loopback( provider.hostname ) && ! provider.username && ! provider.password && ( provider.pathname === '' || provider.pathname === '/' ) && ! provider.search && ! provider.hash, 'Local region provider must be a loopback HTTP(S) origin' );
		const page = new URL( location.href );
		invariant( [ 'http:', 'https:' ].includes( page.protocol ) && loopback( page.hostname ), 'Local region preview is available only from a loopback browser page' );
		invariant( localMap.length <= 256 && /^[\w .()/-]+$/.test( localMap ), 'Invalid local map selector' );
		const worldId = params.get( 'worldId' ) || '';
		const nodeId = params.get( 'nodeId' ) || '';
		const gateway = params.get( 'gateway' ) || '';
		invariant( ! worldId && ! nodeId && ! gateway || isWorldID( worldId ) && ( ! nodeId || /^[A-Za-z0-9]{20,256}$/.test( nodeId ) ) && gateway, 'A hosted local-region session requires a valid world ID and gateway, with an optional owner PeerID' );
		if ( gateway ) {
			const ownerGateway = new URL( gateway );
			invariant( [ 'http:', 'https:' ].includes( ownerGateway.protocol ) && loopback( ownerGateway.hostname ) && ! ownerGateway.username && ! ownerGateway.password && ( ownerGateway.pathname === '' || ownerGateway.pathname === '/' ) && ! ownerGateway.search && ! ownerGateway.hash, 'Local region owner gateway must be a loopback HTTP(S) origin' );
		}
		return {
			localProvider: provider.origin,
			localMap,
			worldId,
			nodeId,
			gateway: gateway ? new URL( gateway ).origin : '',
			directory: params.get( 'directory' ) || globalThis.ELSEMESH_CONFIG?.worldResolver || '',
			regionDiagnostics: params.get( 'regionDiagnostics' ) === '1',
		};
	}
	const worldId = params.get( 'worldId' );
	for ( const key of [ 'worldId', 'directory', 'identityRequired', 'privateGateway', 'ownerNodeId' ] ) invariant( params.getAll( key ).length <= 1, `Invite contains duplicate ${key}` );
	const identityRequired = params.get( 'identityRequired' ) === '1';
	invariant( ! params.has( 'identityRequired' ) || identityRequired, 'Invite identity requirement is invalid' );
	const privateGateway = params.get( 'privateGateway' ) || '';
	invariant( ! privateGateway || validZeroTierGateway( privateGateway ), 'Invite contains an invalid private ZeroTier gateway' );
	if ( ! worldId ) return null;
	const nodeIds = params.getAll( 'nodeId' );
	const gateways = params.getAll( 'gateway' );
	invariant( nodeIds.length === gateways.length || ( nodeIds.length === 0 && gateways.length === 1 ), 'Invite provider IDs and gateways must be paired' );
	invariant( ! identityRequired || privateGateway || gateways.length || params.get( 'directory' ) || globalThis.ELSEMESH_CONFIG?.worldResolver, 'Identity-bound invites need a private locator, public gateway, or configured resolver' );
	return {
		worldId: worldId || '',
		zeroTierNodeId: '',
		zeroTierNetworkId: DEFAULT_ZEROTIER_NETWORK_ID,
		zeroTierGateway: inviteTicket?.privateIPv4 ? `http://${inviteTicket.privateIPv4}:${inviteTicket.port}` : privateGateway,
		zeroTierNodeRecord: null,
		inviteTicket,
		inviteGateway,
		identityRequired,
		ownerNodeId: params.get( 'ownerNodeId' ) || '',
		nodeId: nodeIds[ 0 ] || '',
		gateway: gateways[ 0 ] || location.origin,
		providers: nodeIds.map( ( nodeId, index ) => ( { nodeId, gateway: gateways[ index ] } ) ),
		gatewayProvided: gateways.length > 0,
		directory: params.get( 'directory' ) || globalThis.ELSEMESH_CONFIG?.worldResolver || '',
	};
}

export function createWorldInviteURL( { pageURL = globalThis.location?.href, worldId, nodeId, gateway, providers = [], directory = '', inviteTicket = null, inviteGateway = '', privateGateway = '', identityRequired = false, ownerNodeId = '' } = {} ) {
	invariant( ! inviteTicket || ! identityRequired, 'Bearer tickets and account-only invite routes are separate invite methods' );
	const url = new URL( pageURL );
	invariant( url.protocol === 'https:' || url.protocol === 'http:', 'Invite page URL must use HTTP(S)' );
	url.hash = '';
	for ( const key of [ ...WORLD_INVITE_ROUTE_KEYS, 'invite', 'ztNetworkId', 'ztGateway', 'ztNodeRecord' ] ) url.searchParams.delete( key );
	url.searchParams.delete( 'ztNodeId' );
	if ( inviteTicket ) {
		const ticket = decodeWorldInviteTicket( encodeWorldInviteTicket( inviteTicket ) );
		invariant( ! worldId || worldId === ticket.worldId, 'Invite ticket WorldID does not match the requested route' );
		const configuredDirectory = globalThis.ELSEMESH_CONFIG?.worldResolver || '';
		invariant( ! inviteGateway || validSecureGateway( inviteGateway ), 'Compact invite gateway must be a secure HTTPS/WSS origin' );
		invariant( ticket.privateIPv4 || inviteGateway || configuredDirectory, 'An invite without a ZeroTier locator requires a public gateway or configured resolver' );
		invariant( inviteGateway || configuredDirectory && validSecureOrigin( configuredDirectory ) && ( ! directory || directory === configuredDirectory ), 'Compact invite tickets need a public gateway or the configured HTTPS Worker resolver' );
		url.hash = new URLSearchParams( [ [ 'invite', encodeWorldInviteTicket( ticket ) ] ] ).toString();
		if ( inviteGateway ) url.searchParams.set( 'gateway', new URL( inviteGateway ).origin );
		invariant( url.href.length <= 4096, 'Invite URL is too long' );
		return url.href;
	}
	invariant( isWorldID( worldId ), 'A valid worldId is required for an invite' );
	invariant( ! privateGateway || validZeroTierGateway( privateGateway ), 'Invite contains an invalid direct ZeroTier gateway locator' );
	const pinnedOwnerNodeId = ownerNodeId || nodeId || '';
	if ( pinnedOwnerNodeId ) invariant( /^[A-Za-z0-9]{20,256}$/.test( pinnedOwnerNodeId ), 'Invite owner PeerID is invalid' );
	url.searchParams.set( 'worldId', worldId );
	const candidates = providers.length ? providers : nodeId && gateway ? [ { nodeId, gateway } ] : [];
	const configuredDirectory = directory || globalThis.ELSEMESH_CONFIG?.worldResolver || '';
	invariant( privateGateway || candidates.length || gateway || configuredDirectory, 'An invite needs a private locator, public gateway, or configured resolver' );
	invariant( candidates.length <= 8, 'Invite contains too many gateway candidates' );
	url.searchParams.delete( 'nodeId' );
	url.searchParams.delete( 'gateway' );
	for ( const provider of candidates ) {
		invariant( /^[A-Za-z0-9]{20,256}$/.test( provider.nodeId || '' ), 'Invalid invite node PeerID' );
		invariant( validSecureGateway( provider.gateway ), 'Invite gateway must be a secure HTTPS/WSS origin' );
		url.searchParams.append( 'nodeId', provider.nodeId );
		url.searchParams.append( 'gateway', provider.gateway );
	}
	invariant( candidates.length || ! nodeId, 'Invite provider ID and gateway must be supplied together' );
	if ( ! candidates.length && gateway ) {
		invariant( validSecureGateway( gateway ), 'Invite gateway must be a secure HTTPS/WSS origin' );
		url.searchParams.set( 'gateway', gateway );
	}
	if ( privateGateway ) url.searchParams.set( 'privateGateway', new URL( privateGateway ).origin );
	else url.searchParams.delete( 'privateGateway' );
	const configuredResolver = globalThis.ELSEMESH_CONFIG?.worldResolver || '';
	if ( directory && directory !== configuredResolver ) {
		invariant( validSecureOrigin( directory ), 'Invite directory must be an HTTPS origin' );
		url.searchParams.set( 'directory', directory );
	} else url.searchParams.delete( 'directory' );
	const route = new URLSearchParams();
	for ( const key of WORLD_INVITE_ROUTE_KEYS ) for ( const value of url.searchParams.getAll( key ) ) route.append( key, value );
	if ( identityRequired ) route.set( 'identityRequired', '1' );
	if ( pinnedOwnerNodeId ) route.set( 'ownerNodeId', pinnedOwnerNodeId );
	invariant( ! identityRequired || pinnedOwnerNodeId, 'Identity-bound invites must pin the intended owner PeerID' );
	const code = encodeWorldInviteRoute( route );
	for ( const key of WORLD_INVITE_ROUTE_KEYS ) url.searchParams.delete( key );
	url.searchParams.set( 'invite', code );
	invariant( url.href.length <= 4096, 'Invite URL is too long' );
	return url.href;
}

export function createWorldInviteRetryURL( { pageURL = globalThis.location?.href, ticketCode } = {} ) {
	invariant( typeof ticketCode === 'string' && isWorldInviteTicketCode( ticketCode ), 'Retry requires the original bearer invite ticket' );
	const url = new URL( pageURL );
	url.searchParams.delete( 'invite' );
	url.hash = new URLSearchParams( [ [ 'invite', ticketCode ] ] ).toString();
	invariant( url.href.length <= 4096, 'Invite retry URL is too long' );
	return url.href;
}

export class WorldConnector {
	constructor( { worldId, zeroTierNodeId = '', zeroTierNetworkId = DEFAULT_ZEROTIER_NETWORK_ID, zeroTierGateway = '', zeroTierNodeRecord = null, inviteTicket = null, inviteGateway = '', identityRequired = false, ownerNodeId = '', accountSessionToken = '', inviteIdentityBindingPending = false, contentCapability = '', contentCapabilityExpiresAt = 0, inviteIdentityAuthenticated = !inviteTicket, visitorIdentity = null, requestLocalNetworkAccess = null, nodeId, gateway = globalThis.location?.origin, gatewayDataPolicy = 'control-only', providers = [], directory = '', chunkBytes = ASSET_CHUNK_BYTES, loadWorldProviders = null, peerAssetTransfer = false, visitorCacheUploadEnabled = false, connectionDiagnostics = null } = {} ) {
		invariant( isWorldID( worldId ) || ! worldId && /^[0-9a-f]{10}$/.test( zeroTierNodeId ), 'A valid worldId or ZeroTier node locator is required' );
		invariant( Number.isInteger( chunkBytes ) && chunkBytes > 0 && chunkBytes <= 192 * 1024, 'Invalid asset chunk size' );
		invariant( ! directory || validSecureOrigin( directory ), 'Directory must be an HTTPS origin' );
		invariant( ! inviteGateway || validSecureGateway( inviteGateway ), 'Compact invite gateway must be a secure HTTPS/WSS origin' );
		invariant( ! ownerNodeId || /^[A-Za-z0-9]{20,256}$/.test( ownerNodeId ), 'Invalid invited owner PeerID' );
		invariant( ! zeroTierNodeId || /^[0-9a-f]{10}$/.test( zeroTierNodeId ) && zeroTierNetworkId === DEFAULT_ZEROTIER_NETWORK_ID && ( directory || zeroTierGateway || providers.length > 0 || nodeId && gateway ), 'ZeroTier lookup requires a valid HostID, the configured network, and a direct gateway or HTTPS resolver' );
		invariant( ! zeroTierGateway || validZeroTierGateway( zeroTierGateway ), 'ZeroTier private gateway must be a valid private-network origin' );
		this.worldId = worldId;
		this.localOnly = false;
		this.presenceEnabled = true;
		this.dynamicRegions = false;
		this.zeroTierNodeId = zeroTierNodeId;
		this.zeroTierNetworkId = zeroTierNetworkId;
		this.gatewayDataPolicy = normalizedGatewayDataPolicy( gatewayDataPolicy );
		if ( inviteTicket ) {
			invariant( inviteTicket.worldId === worldId && isCompactWorldID( worldId ) && typeof inviteTicket.ownerPeerIdHash === 'string' && typeof inviteTicket.secret === 'string' && typeof inviteTicket.ticketCode === 'string', 'Invite ticket does not match the configured world identity' );
		}
		this.inviteTicket = inviteTicket ? inviteTicket.ticketCode : '';
		this.inviteTicketDetails = inviteTicket;
		this.identityRequired = identityRequired;
		this.ownerNodeId = ownerNodeId;
		this.pendingInviteTicket = this.inviteTicket;
		this.accountSessionToken = accountSessionToken;
		this.inviteIdentityBindingPending = inviteIdentityBindingPending;
		this.visitorIdentity = visitorIdentity;
		this.zeroTierGateway = zeroTierGateway ? new URL( zeroTierGateway ).origin : '';
		this.requestLocalNetworkAccess = typeof requestLocalNetworkAccess === 'function' ? requestLocalNetworkAccess : null;
		this.localNetworkAccessState = '';
		this.inviteGateway = inviteGateway ? new URL( inviteGateway ).origin : '';
		this.zeroTierNodeRecord = zeroTierNodeRecord;
		this.nodeId = nodeId || '';
		this.gateway = gateway;
		this.providers = providers.length ? providers.map( ( provider ) => ( { ...provider } ) ) : this.nodeId ? [ { nodeId: this.nodeId, gateway } ] : [];
		invariant( this.providers.length <= 8 && this.providers.every( ( provider ) => /^[A-Za-z0-9]{20,256}$/.test( provider.nodeId || '' ) && ( provider.rendezvous === true ? provider.gateway === '' : validGatewayForCurrentPage( provider.gateway ) ) ), 'Invalid world gateway candidates' );
		this.directory = directory;
		this.chunkBytes = chunkBytes;
		this.loadWorldProviders = loadWorldProviders;
		this.peerAssetTransfer = peerAssetTransfer === true;
		this.visitorCacheUploadEnabled = visitorCacheUploadEnabled === true;
		this.connectionDiagnostics = connectionDiagnostics || new ConnectionDiagnostics();
		this.manifest = null;
		this.assetSelectionVersion = 0;
		this.assetSelection = null;
		this.contentCapability = contentCapability;
		this.contentCapabilityExpiresAt = contentCapabilityExpiresAt;
		this.regionSelectionVersion = 0;
		this.inviteIdentityAuthenticated = inviteIdentityAuthenticated;
		this.assets = sharedWorldAssetCache;
		this.assetDownloads = new Map();
		this.assetUploads = new Map();
		this.pendingVisitorCacheUploads = new Map();
		this.completedVisitorCacheUploads = new Set();
		this.visitorCacheUploadRunning = false;
		this.visitorCacheUploadBytes = 0;
		this.visitorCacheUploadLastError = '';
		this.visitorCacheVisibilityHandler = null;
		this.unavailableProviders = new Set();
		this.providerRecovery = null;
		this.transferRateBytesPerSecond = null;
		this.socket = null;
		this.rendezvous = false;
		this.signalSessionId = '';
		this.webTransport = null;
		this.webTransportFailed = false;
		this.socketPromise = null;
		this.pending = new Map();
		this.rtcPending = new Map();
		this.rtcPeerConnection = null;
		this.rtcChannel = null;
		this.rtcAttempted = false;
		this.iceServers = [];
		if ( this.visitorCacheUploadEnabled ) this.setVisitorCacheUploadEnabled( true );
	}

	getConnectionDiagnostics() {
		return this.connectionDiagnostics.snapshot();
	}

	recordConnectionTransfer( source, bytes ) {
		this.connectionDiagnostics.recordTransfer( source, bytes );
	}

	#recordSerializedMessage( transport, direction, bytes ) {
		this.connectionDiagnostics.recordSerializedMessage( transport, direction, bytes );
	}

	recordConnectionTransferFailure( source, error ) {
		this.connectionDiagnostics.recordTransferFailure( source, error );
	}

	startStartupAsset( assetId, expectedBytes = null ) {
		return this.connectionDiagnostics.startWork( { kind: 'startup-asset', assetId, stage: 'fetching', expectedBytes } );
	}

	updateStartupAsset( operation, stage, details ) {
		this.connectionDiagnostics.updateWork( operation, stage, details );
	}

	finishStartupAsset( operation, result ) {
		this.connectionDiagnostics.finishWork( operation, result );
	}

	setStartupPhase( phase ) {
		this.connectionDiagnostics.setStartupPhase( phase );
	}

	recordLocalNetworkAccess( state ) {
		this.connectionDiagnostics.recordLocalNetworkAccess( state );
	}

	async getManifest( { signal, excludeProviders = this.unavailableProviders } = {} ) {
		throwIfAborted( signal );
		this.setStartupPhase( 'connecting' );
		let lastError = null;
		const attempted = new Set( excludeProviders );
		const inviteProviders = this.providers.slice();
		const attemptProvider = async ( nodeId, gateway, providerSignal = signal, rendezvous = false, locator = null ) => {
			const key = `${nodeId}\n${gateway}`;
			if ( attempted.has( key ) ) return null;
			attempted.add( key );
			this.nodeId = nodeId;
			this.gateway = gateway;
			this.rendezvous = rendezvous;
			if ( locator?.zeroTierGateway && validZeroTierGateway( locator.zeroTierGateway ) ) this.zeroTierGateway = new URL( locator.zeroTierGateway ).origin;
			this.gatewayDataPolicy = validZeroTierGateway( gateway ) && gateway === this.zeroTierGateway
				? 'world-data'
				: normalizedGatewayDataPolicy( locator?.gatewayDataPolicy );
			if ( rendezvous && locator?.zeroTierNodeId && locator?.zeroTierNetworkId ) {
				this.zeroTierNodeId = locator.zeroTierNodeId;
				this.zeroTierNetworkId = locator.zeroTierNetworkId;
			}
			const route = rendezvous ? 'rendezvous' : validZeroTierGateway( gateway ) ? 'private-zerotier' : this.inviteGateway && gateway === this.inviteGateway ? 'invite-gateway' : this.directory ? 'directory-provider' : 'signed-provider';
			const diagnosticAttempt = this.connectionDiagnostics.startAttempt( route );
			try {
				this.setStartupPhase( 'invite-admission' );
				await this.#ensureInviteAuthorization( providerSignal );
				this.setStartupPhase( 'manifest' );
				const manifest = await this.#fetchManifest( providerSignal );
				this.connectionDiagnostics.finishAttempt( diagnosticAttempt, { success: true, gatewayDataPolicy: this.gatewayDataPolicy } );
				return manifest;
			}
			catch ( error ) {
				this.connectionDiagnostics.finishAttempt( diagnosticAttempt, { success: false, error } );
				if ( signal?.aborted ) throw signal.reason || error;
				lastError = error;
				this.close();
				this.nodeId = '';
				return null;
			}
		};
		const attemptPrivateProvider = async ( nodeId, gateway, identityAlreadyChecked = false ) => {
			if ( attempted.has( `${nodeId}\n${gateway}` ) ) return null;
			const deadline = createTimeoutSignal( signal, ZERO_TIER_PRIVATE_ROUTE_TIMEOUT_MS, 'Primary ZeroTier route timed out' );
			try {
				if ( ! identityAlreadyChecked ) {
					const direct = await this.#discoverDirectZeroTierProvider( deadline.signal, gateway );
					if ( ! direct || direct.nodeId !== nodeId ) return null;
				}
				const manifest = await attemptProvider( nodeId, gateway, deadline.signal );
				if ( ! manifest && ! signal?.aborted ) console.info( 'ZeroTier private route unavailable; continuing with signed HTTPS/WSS provider routes.' );
				return manifest;
			} finally {
				deadline.dispose();
			}
		};
		if ( this.zeroTierGateway ) {
			try {
				const direct = await this.#discoverDirectZeroTierProvider( signal );
				if ( direct ) {
					const manifest = await attemptPrivateProvider( direct.nodeId, this.zeroTierGateway, true );
					if ( manifest ) return manifest;
				}
			} catch ( error ) {
				if ( signal?.aborted ) throw signal.reason || error;
				lastError = error;
				this.close();
				this.nodeId = '';
			}
		}
		if ( this.inviteGateway ) {
			try {
				const direct = await this.#discoverInviteGatewayProvider( signal );
				const manifest = await attemptProvider( direct.nodeId, this.inviteGateway, signal, false, direct );
				if ( manifest ) return manifest;
			} catch ( error ) {
				if ( signal?.aborted ) throw signal.reason || error;
				lastError = error;
				this.close();
				this.nodeId = '';
			}
		}
		if ( this.zeroTierNodeId ) {
			let discovered = [];
			try { discovered = await this.#discoverZeroTierProviders( signal ); }
			catch ( error ) {
				if ( signal?.aborted ) throw signal.reason || error;
				lastError = error;
			}
			if ( discovered.length && ! this.worldId ) {
				const worldIDs = [ ...new Set( discovered.flatMap( ( provider ) => provider.worldIds ) ) ];
				if ( worldIDs.length !== 1 ) throw new Error( worldIDs.length ? 'ZeroTier node advertises multiple ThruHolds; choose one by ThruHold ID' : 'ZeroTier node does not currently advertise a ThruHold' );
				this.worldId = worldIDs[ 0 ];
			}
			const candidates = discovered.filter( ( provider ) => provider.worldIds.includes( this.worldId ) );
			if ( discovered.length && candidates.length === 0 ) lastError = new Error( 'ZeroTier node does not advertise the requested ThruHold' );
			for ( const provider of candidates ) {
				if ( ! provider.zeroTierGateway ) continue;
				this.zeroTierGateway = provider.zeroTierGateway;
				const manifest = await attemptPrivateProvider( provider.nodeId, provider.zeroTierGateway );
				if ( manifest ) return manifest;
			}
			this.providers = candidates.map( ( provider ) => ( { ...provider } ) );
			for ( const provider of this.providers ) {
				const manifest = await attemptProvider( provider.nodeId, provider.gateway, signal, provider.rendezvous, provider );
				if ( manifest ) return manifest;
			}
		}
		if ( this.zeroTierNodeId && ! this.worldId ) {
			if ( lastError ) throw lastError;
			throw new Error( 'ZeroTier node does not currently advertise a ThruHold' );
		}
		for ( const provider of inviteProviders ) {
			const manifest = await attemptProvider( provider.nodeId, provider.gateway, signal, provider.rendezvous, provider );
			if ( manifest ) return manifest;
		}
		invariant( isWorldID( this.worldId ), lastError?.message || 'A valid worldId is required' );
		this.nodeId = '';
		let providers;
		try {
			providers = this.directory ? await this.#discoverDirectoryProviders( signal ) : await this.#discoverGatewayProviders( signal );
		} catch ( error ) {
			if ( signal?.aborted ) throw signal.reason || error;
			throw lastError || error;
		}
		for ( const provider of providers ) {
			throwIfAborted( signal );
			const nodeId = typeof provider === 'string' ? provider : provider.nodeId;
			const gateway = typeof provider === 'string' ? this.gateway : provider.gateway;
			const manifest = await attemptProvider( nodeId, gateway, signal, provider?.rendezvous === true, provider );
			if ( manifest ) return manifest;
		}
		throw lastError || new Error( 'No available provider could serve this world' );
	}

	async updatePresence( pose, { signal, spawnCandidates } = {} ) {
		validatePresencePose( pose );
		if ( spawnCandidates !== undefined && ( ! Array.isArray( spawnCandidates ) || spawnCandidates.length < 1 || spawnCandidates.length > 1024 || spawnCandidates.some( ( position ) => ! Array.isArray( position ) || position.length !== 3 || ! position.every( ( value ) => Number.isFinite( value ) && Math.abs( value ) <= 100000 ) ) ) ) throw new Error( 'Invalid world spawn candidates' );
		await this.#ensureInviteAuthorization( signal );
		const reply = await this.#request( { type: 'presence.update', pose, ...( spawnCandidates ? { spawnCandidates } : {} ), ...( this.regionSelectionVersion ? { regionSelectionVersion: this.regionSelectionVersion } : {} ), ...( this.assetSelectionVersion ? { assetSelectionVersion: this.assetSelectionVersion } : {} ) }, { signal } );
		invariant( reply.type === 'presence' && reply.worldId === this.worldId && typeof reply.playerId === 'string' && Array.isArray( reply.players ), 'Invalid player presence response' );
		if ( reply.regionSelection !== undefined ) {
			invariant( reply.regionSelection && Number.isSafeInteger( reply.regionSelection.version ) && reply.regionSelection.version > 0 && Array.isArray( reply.regionSelection.regions ), 'Invalid world region selection snapshot' );
		}
		if ( reply.assetSelection !== undefined ) {
			this.assetSelection = validateWorldAssetSelectionSnapshot( reply.assetSelection, this.manifest, this.assetSelectionVersion );
			this.assetSelectionVersion = this.assetSelection.version;
			const selectedAssetIDs = new Set();
			for ( const item of this.assetSelection.assets ) {
				selectedAssetIDs.add( item.assetId );
				this.assets.get( item.assetId, worldAssetImportanceRank( item.importance ) );
			}
			for ( const [ assetID, pending ] of this.assetDownloads ) {
				if ( ! selectedAssetIDs.has( assetID ) && ! pending.controller.signal.aborted ) {
					pending.controller.abort( new DOMException( 'Worldd no longer selects this asset', 'AbortError' ) );
				}
			}
			for ( const [ assetID, controller ] of this.assetUploads ) {
				if ( ! selectedAssetIDs.has( assetID ) && ! controller.signal.aborted ) controller.abort( new DOMException( 'Worldd no longer selects this asset for sharing', 'AbortError' ) );
			}
			for ( const assetID of this.pendingVisitorCacheUploads.keys() ) if ( ! selectedAssetIDs.has( assetID ) ) this.pendingVisitorCacheUploads.delete( assetID );
		}
		this.pendingInviteTicket = '';
		this.inviteIdentityBindingPending = false;
		if ( reply.contentCapability !== undefined ) {
			invariant( typeof reply.contentCapability === 'string' && /^[a-f0-9]{64}$/.test( reply.contentCapability ), 'Invalid world content capability' );
			this.contentCapability = reply.contentCapability;
		}
		if ( Number.isFinite( reply.contentCapabilityExpiresAt ) ) this.contentCapabilityExpiresAt = reply.contentCapabilityExpiresAt * 1000;
		return reply;
	}

	async requestPeerAssetGrant( servingPeerId, assetIDs, { signal } = {} ) {
		await this.#ensureInviteAuthorization( signal );
		invariant( this.manifest && this.manifest.ownerPeerId === this.nodeId && this.contentCapability && this.contentCapabilityExpiresAt > Date.now(), 'Peer asset grants require current owner-world admission' );
		invariant( typeof servingPeerId === 'string' && /^[A-Za-z0-9]{20,256}$/.test( servingPeerId ), 'Peer asset grant requires a valid serving peer' );
		invariant( Array.isArray( assetIDs ) && assetIDs.length > 0 && assetIDs.length <= 256 && assetIDs.every( assetID => typeof assetID === 'string' && /^sha256:[0-9a-f]{64}$/.test( assetID ) ), 'Peer asset grant requires a bounded asset list' );
		const servingPeer = servingPeerId === this.manifest.ownerPeerId
			? null
			: this.manifest.hosts?.find( host => host.peerId === servingPeerId && host.scopes?.includes( 'content-cache' ) );
		invariant( servingPeerId === this.manifest.ownerPeerId || servingPeer && servingPeer.expiresAt > Date.now() / 1000, 'Peer is not currently authorized to serve this world cache' );
		invariant( this.assetSelection?.assets && assetIDs.every( assetID => this.assetSelection.assets.some( item => item.assetId === assetID ) ), 'Peer asset grant may request only the current worldd selection' );
		const requesterKeyFingerprint = await this.visitorIdentity?.getWorldVisitorKeyFingerprint?.();
		invariant( typeof requesterKeyFingerprint === 'string' && /^sha256:[0-9a-f]{64}$/.test( requesterKeyFingerprint ), 'Peer asset grant requires the admitted browser key' );
		const requestedAssetIDs = [ ...new Set( assetIDs ) ].sort();
		invariant( requestedAssetIDs.length === assetIDs.length, 'Peer asset grant asset list contains duplicates' );
		const reply = await this.#request( { type: 'peer-assets.grant.get', servingPeerId, assetIds: requestedAssetIDs }, { signal } );
		invariant( reply.type === 'peer-assets.granted' && reply.worldId === this.worldId && reply.peerAssetGrant, 'World gateway returned no peer asset grant' );
		const document = reply.peerAssetGrant;
		await verifySignedDocument( document, 'elsemesh.peer-asset-grant/1' );
		const grant = document.payload;
		const now = Date.now() / 1000;
		const admittedUntil = Math.floor( this.contentCapabilityExpiresAt / 1000 );
		const servingPeerUntil = servingPeer ? servingPeer.expiresAt : Number.MAX_SAFE_INTEGER;
		const expectedAssets = this.manifest.assets.filter( asset => requestedAssetIDs.includes( asset.id ) );
		const expectedBytes = expectedAssets.reduce( ( total, asset ) => total + asset.bytes, 0 );
		const expectedRequests = expectedAssets.reduce( ( total, asset ) => total + Math.ceil( asset.bytes / ( 192 * 1024 ) ), 0 );
		invariant( document.signer === this.manifest.ownerPeerId && grant?.protocol === 'elsemesh.peer-asset-grant/1' && grant.worldId === this.worldId && grant.direction === 'download' && /^sha256:[0-9a-f]{64}$/.test( grant.manifestDigest || '' ) && grant.requesterKeyFingerprint === requesterKeyFingerprint && grant.servingPeerId === servingPeerId, 'Peer asset grant owner, world, manifest, requester, direction, or serving peer does not match' );
		invariant( Array.isArray( grant.assetIds ) && grant.assetIds.length === requestedAssetIDs.length && grant.assetIds.every( ( assetID, index ) => assetID === requestedAssetIDs[ index ] ), 'Peer asset grant does not match the requested asset scope' );
		invariant( Number.isSafeInteger( grant.issuedAt ) && Number.isSafeInteger( grant.expiresAt ) && grant.issuedAt > 0 && grant.issuedAt <= now + 30 && grant.expiresAt > now && grant.expiresAt <= grant.issuedAt + 120 && grant.expiresAt <= admittedUntil && grant.expiresAt <= servingPeerUntil, 'Peer asset grant is expired or outlives its admission or serving-peer authorization' );
		invariant( Number.isSafeInteger( grant.maxBytes ) && grant.maxBytes === expectedBytes && Number.isSafeInteger( grant.maxRequests ) && grant.maxRequests === expectedRequests && grant.maxBytes > 0 && grant.maxBytes <= MAX_ASSET_BYTES, 'Peer asset grant transfer limits do not match its asset scope' );
		return document;
	}

	async requestPeerAssetUploadGrant( cachePeerId, assetIDs, { signal } = {} ) {
		await this.#ensureInviteAuthorization( signal );
		invariant( this.visitorCacheUploadEnabled, 'Visitor cache uploads are not enabled in this browser' );
		invariant( this.manifest && this.manifest.ownerPeerId === this.nodeId && this.contentCapability && this.contentCapabilityExpiresAt > Date.now(), 'Peer asset uploads require current owner-world admission' );
		invariant( typeof cachePeerId === 'string' && /^[A-Za-z0-9]{20,256}$/.test( cachePeerId ) && cachePeerId !== this.manifest.ownerPeerId, 'Visitor cache uploads require an authorized non-owner cache peer' );
		invariant( Array.isArray( assetIDs ) && assetIDs.length > 0 && assetIDs.length <= 8 && assetIDs.every( assetID => typeof assetID === 'string' && /^sha256:[0-9a-f]{64}$/.test( assetID ) ), 'Visitor cache upload requires at most eight manifest assets' );
		invariant( this.assetSelection?.assets && assetIDs.every( assetID => this.assetSelection.assets.some( item => item.assetId === assetID ) ), 'Visitor cache upload may include only the current worldd selection' );
		const requestedAssetIDs = [ ...new Set( assetIDs ) ].sort();
		invariant( requestedAssetIDs.length === assetIDs.length, 'Visitor cache upload asset list contains duplicates' );
		const expectedAssets = this.manifest.assets.filter( asset => requestedAssetIDs.includes( asset.id ) );
		const expectedBytes = expectedAssets.reduce( ( total, asset ) => total + asset.bytes, 0 );
		invariant( expectedAssets.length === requestedAssetIDs.length && expectedBytes > 0 && expectedBytes <= 64 * 1024 * 1024, 'Visitor cache upload exceeds the 64 MiB total limit' );
		const host = this.manifest.hosts?.find( value => value.peerId === cachePeerId && value.scopes?.includes( 'content-cache' ) );
		invariant( host && host.expiresAt > Date.now() / 1000, 'Cache peer is not currently authorized to store this world' );
		const requesterKeyFingerprint = await this.visitorIdentity?.getWorldVisitorKeyFingerprint?.();
		invariant( typeof requesterKeyFingerprint === 'string' && /^sha256:[0-9a-f]{64}$/.test( requesterKeyFingerprint ), 'Visitor cache upload requires the admitted browser key' );
		const expectedRequests = expectedAssets.reduce( ( total, asset ) => total + Math.ceil( asset.bytes / ( 192 * 1024 ) ), 0 );
		const reply = await this.#request( { type: 'peer-assets.upload.grant.get', servingPeerId: cachePeerId, assetIds: requestedAssetIDs }, { signal } );
		invariant( reply.type === 'peer-assets.granted' && reply.worldId === this.worldId && reply.peerAssetGrant, 'World gateway returned no visitor cache upload grant' );
		const document = reply.peerAssetGrant;
		await verifySignedDocument( document, 'elsemesh.peer-asset-grant/1' );
		const grant = document.payload;
		const now = Date.now() / 1000;
		const admittedUntil = Math.floor( this.contentCapabilityExpiresAt / 1000 );
		invariant( document.signer === this.manifest.ownerPeerId && grant?.protocol === 'elsemesh.peer-asset-grant/1' && grant.worldId === this.worldId && grant.direction === 'upload' && /^sha256:[0-9a-f]{64}$/.test( grant.manifestDigest || '' ) && grant.requesterKeyFingerprint === requesterKeyFingerprint && grant.servingPeerId === cachePeerId, 'Visitor cache upload grant owner, world, manifest, requester, direction, or cache peer does not match' );
		invariant( Array.isArray( grant.assetIds ) && grant.assetIds.length === requestedAssetIDs.length && grant.assetIds.every( ( assetID, index ) => assetID === requestedAssetIDs[ index ] ), 'Visitor cache upload grant does not match the selected asset scope' );
		const timingFailures = [];
		if ( ! Number.isSafeInteger( grant.issuedAt ) || grant.issuedAt <= 0 ) timingFailures.push( 'issued-at-invalid' );
		else if ( grant.issuedAt > now + 30 ) timingFailures.push( 'issued-at-future' );
		if ( ! Number.isSafeInteger( grant.expiresAt ) ) timingFailures.push( 'expiry-invalid' );
		else {
			if ( grant.expiresAt <= now ) timingFailures.push( 'expired' );
			if ( Number.isSafeInteger( grant.issuedAt ) && grant.expiresAt > grant.issuedAt + 120 ) timingFailures.push( 'lifetime-too-long' );
			if ( grant.expiresAt > admittedUntil ) timingFailures.push( 'outlives-admission' );
			if ( grant.expiresAt > host.expiresAt ) timingFailures.push( 'outlives-cache-authorization' );
		}
		invariant( timingFailures.length === 0, `Visitor cache upload grant timing is invalid (${timingFailures.join( ',' )})` );
		invariant( grant.maxBytes === expectedBytes && grant.maxRequests === expectedRequests && grant.maxBytes <= 64 * 1024 * 1024, 'Visitor cache upload grant exceeds its selected byte/request budget' );
		return document;
	}

	setVisitorCacheUploadEnabled( enabled ) {
		this.visitorCacheUploadEnabled = enabled === true && ! this.peerAssetTransfer;
		if ( this.visitorCacheUploadEnabled && ! this.visitorCacheVisibilityHandler && globalThis.document?.addEventListener ) {
			this.visitorCacheVisibilityHandler = () => {
				if ( globalThis.document.visibilityState === 'hidden' ) {
					for ( const controller of this.assetUploads.values() ) controller.abort( new DOMException( 'Visitor cache upload paused while the browser is in the background', 'AbortError' ) );
				} else void this.#drainVisitorCacheUploads();
			};
			globalThis.document.addEventListener( 'visibilitychange', this.visitorCacheVisibilityHandler );
		} else if ( ! this.visitorCacheUploadEnabled && this.visitorCacheVisibilityHandler ) {
			globalThis.document.removeEventListener( 'visibilitychange', this.visitorCacheVisibilityHandler );
			this.visitorCacheVisibilityHandler = null;
		}
		if ( ! this.visitorCacheUploadEnabled ) {
			this.pendingVisitorCacheUploads.clear();
			for ( const controller of this.assetUploads.values() ) controller.abort( new DOMException( 'Visitor cache sharing was disabled', 'AbortError' ) );
			return false;
		}
		for ( const item of this.assetSelection?.assets || [] ) {
			const bytes = this.assets.get( item.assetId, worldAssetImportanceRank( item.importance ) );
			if ( bytes ) this.#queueVisitorCacheUpload( item.assetId, bytes );
		}
		return true;
	}

	#queueVisitorCacheUpload( assetID, bytes ) {
		if ( ! this.visitorCacheUploadEnabled || this.peerAssetTransfer || globalThis.document?.visibilityState === 'hidden' || ! this.visitorIdentity?.createPeerAssetProof || ! this.contentCapability || ! this.manifest?.hosts?.some( host => host.scopes?.includes( 'content-cache' ) && host.peerId !== this.manifest.ownerPeerId && host.expiresAt > Date.now() / 1000 ) ) return;
		if ( ! this.assetSelection?.assets.some( item => item.assetId === assetID ) || !( bytes instanceof Uint8Array ) || bytes.byteLength < 1 || bytes.byteLength > 64 * 1024 * 1024 ) return;
		const connection = globalThis.navigator?.connection;
		if ( connection?.saveData || connection?.type === 'cellular' || [ 'slow-2g', '2g' ].includes( connection?.effectiveType ) ) return;
		if ( this.completedVisitorCacheUploads.has( assetID ) || this.pendingVisitorCacheUploads.has( assetID ) || this.assetUploads.has( assetID ) ) return;
		if ( this.visitorCacheUploadBytes + bytes.byteLength > 64 * 1024 * 1024 ) return;
		this.visitorCacheUploadBytes += bytes.byteLength;
		this.pendingVisitorCacheUploads.set( assetID, bytes );
		void this.#drainVisitorCacheUploads();
	}

	async #drainVisitorCacheUploads() {
		if ( this.visitorCacheUploadRunning || ! this.visitorCacheUploadEnabled || globalThis.document?.visibilityState === 'hidden' ) return;
		this.visitorCacheUploadRunning = true;
		try {
			while ( this.visitorCacheUploadEnabled && globalThis.document?.visibilityState !== 'hidden' && this.assetDownloads.size === 0 && this.pendingVisitorCacheUploads.size ) {
				const [ assetID, bytes ] = this.pendingVisitorCacheUploads.entries().next().value;
				this.pendingVisitorCacheUploads.delete( assetID );
				if ( ! this.assetSelection?.assets.some( item => item.assetId === assetID ) ) continue;
				const controller = new AbortController();
				this.assetUploads.set( assetID, controller );
				try {
					if ( await this.#uploadVisitorAssetToCache( assetID, bytes, controller.signal ) ) this.completedVisitorCacheUploads.add( assetID );
				}
				catch ( error ) { if ( error?.name !== 'AbortError' ) this.connectionDiagnostics.recordTransferFailure( 'peer', error ); }
				finally { if ( this.assetUploads.get( assetID ) === controller ) this.assetUploads.delete( assetID ); }
			}
		} finally {
			this.visitorCacheUploadRunning = false;
			if ( this.visitorCacheUploadEnabled && globalThis.document?.visibilityState !== 'hidden' && this.assetDownloads.size === 0 && this.pendingVisitorCacheUploads.size ) queueMicrotask( () => void this.#drainVisitorCacheUploads() );
		}
	}

	async #uploadVisitorAssetToCache( assetID, bytes, signal ) {
		const asset = this.manifest?.assets?.find( entry => entry.id === assetID );
		if ( ! asset || asset.bytes !== bytes.byteLength || ! this.assetSelection?.assets.some( item => item.assetId === assetID ) ) return;
		const digest = hex( await crypto.subtle.digest( 'SHA-256', bytes ) );
		if ( `sha256:${digest}` !== assetID ) return;
		const peerIDs = ( this.manifest.hosts || [] ).filter( host => host.scopes?.includes( 'content-cache' ) && host.peerId !== this.manifest.ownerPeerId && host.expiresAt > Date.now() / 1000 ).map( host => host.peerId ).sort().slice( 0, 4 );
		for ( const cachePeerId of peerIDs ) {
			throwIfAborted( signal );
			let peer;
			try {
				const grantDocument = await this.requestPeerAssetUploadGrant( cachePeerId, [ assetID ], { signal } );
				peer = new WorldConnector( {
					worldId: this.worldId, nodeId: cachePeerId, gateway: this.gateway,
					zeroTierNetworkId: this.zeroTierNetworkId, zeroTierGateway: this.zeroTierGateway,
					gatewayDataPolicy: 'control-only', chunkBytes: 192 * 1024,
					visitorIdentity: this.visitorIdentity, peerAssetTransfer: true,
					connectionDiagnostics: this.connectionDiagnostics,
				} );
				peer.manifest = this.manifest;
				const challenge = await peer.#request( { type: 'peer-assets.challenge.get' }, { signal, directOnly: true } );
				invariant( challenge.type === 'peer-assets.challenge' && challenge.worldId === this.worldId && /^[0-9a-f]{32}$/.test( challenge.peerAssetChallengeId || '' ) && typeof challenge.peerAssetNonce === 'string', 'Cache peer returned an invalid browser-key challenge' );
				const proof = await this.visitorIdentity.createPeerAssetProof( this.worldId, grantDocument.payload, challenge );
				const authorization = await peer.#request( { type: 'peer-assets.authorize', peerAssetGrant: grantDocument, ...proof }, { signal, directOnly: true } );
				invariant( authorization.type === 'peer-assets.authorized' && authorization.worldId === this.worldId, 'Cache peer rejected the visitor upload grant or browser-key proof' );
				for ( let offset = 0; offset < bytes.byteLength; offset += 192 * 1024 ) {
					throwIfAborted( signal );
					const chunk = bytes.subarray( offset, Math.min( bytes.byteLength, offset + 192 * 1024 ) );
					const reply = await peer.#request( { type: 'peer-assets.asset.put', assetId: assetID, offset, length: chunk.byteLength, total: bytes.byteLength, chunk: encodeBase64( chunk ) }, { signal, directOnly: true } );
					if ( reply.type === 'peer-assets.asset.stored' ) {
						invariant( reply.worldId === this.worldId && reply.assetId === assetID && reply.total === bytes.byteLength, 'Cache peer acknowledged a different visitor asset' );
						return true;
					}
					invariant( reply.type === 'peer-assets.asset.received' && reply.worldId === this.worldId && reply.assetId === assetID && reply.total === bytes.byteLength && reply.offset === offset + chunk.byteLength, 'Cache peer returned an invalid visitor upload acknowledgement' );
				}
				return true;
			} catch ( error ) {
				if ( signal?.aborted ) throw signal.reason || error;
				this.visitorCacheUploadLastError = error?.message || String( error );
				this.connectionDiagnostics.recordTransferFailure( 'peer', error );
				if ( error?.code === 'visitor_cache_uploads_disabled' ) return false;
			} finally {
				peer?.close();
			}
		}
		return false;
	}

	async getPeerAssetCandidates( assetIDs, { signal } = {} ) {
		await this.#ensureInviteAuthorization( signal );
		invariant( this.manifest && this.manifest.ownerPeerId === this.nodeId && this.contentCapability && this.contentCapabilityExpiresAt > Date.now(), 'Peer asset candidates require current owner-world admission' );
		invariant( Array.isArray( assetIDs ) && assetIDs.length > 0 && assetIDs.length <= 256 && assetIDs.every( assetID => typeof assetID === 'string' && /^sha256:[0-9a-f]{64}$/.test( assetID ) ), 'Peer asset candidate request requires a bounded asset list' );
		invariant( this.assetSelection?.assets && assetIDs.every( assetID => this.assetSelection.assets.some( item => item.assetId === assetID ) ), 'Peer asset candidates may be requested only for the current worldd selection' );
		const requestedAssetIDs = [ ...new Set( assetIDs ) ].sort();
		invariant( requestedAssetIDs.length === assetIDs.length, 'Peer asset candidate request contains duplicate assets' );
		const reply = await this.#request( { type: 'peer-assets.candidates.get', assetIds: requestedAssetIDs }, { signal } );
		const candidates = reply.peerAssetCandidates ?? [];
		invariant( reply.type === 'peer-assets.candidates' && reply.worldId === this.worldId && Array.isArray( candidates ) && candidates.length <= 4, 'World gateway returned an invalid peer asset candidate list' );
		const seen = new Set();
		for ( const peerId of candidates ) {
			const host = this.manifest.hosts?.find( value => value.peerId === peerId && value.scopes?.includes( 'content-cache' ) );
			invariant( typeof peerId === 'string' && /^[A-Za-z0-9]{20,256}$/.test( peerId ) && peerId !== this.manifest.ownerPeerId && ! seen.has( peerId ) && host && host.expiresAt > Date.now() / 1000, 'World gateway returned an unauthorized, duplicate, or expired cache peer' );
			seen.add( peerId );
		}
		invariant( candidates.every( ( peerId, index ) => index === 0 || candidates[ index - 1 ] < peerId ), 'World gateway returned candidates in a non-canonical order' );
		return candidates.slice();
	}

	async fetchPeerAsset( assetId, { signal } = {} ) {
		const asset = this.manifest?.assets?.find( entry => entry.id === assetId );
		if ( ! asset || asset.bytes <= 0 || this.nodeId !== this.manifest.ownerPeerId || ! this.visitorIdentity?.createPeerAssetProof || ! this.assetSelection?.assets.some( item => item.assetId === assetId ) ) return null;
		const peerDeadline = createTimeoutSignal( signal, PEER_ASSET_TRANSFER_TIMEOUT_MS, 'Peer asset transfer timed out' );
		try {
			const candidates = await this.getPeerAssetCandidates( [ assetId ], { signal: peerDeadline.signal } );
			for ( const servingPeerId of candidates ) {
				if ( peerDeadline.signal.aborted ) break;
				try {
					const grant = await this.requestPeerAssetGrant( servingPeerId, [ assetId ], { signal: peerDeadline.signal } );
					const bytes = await this.#downloadAssetFromPeer( servingPeerId, asset, grant, peerDeadline.signal );
					this.connectionDiagnostics.recordTransfer( 'peer', bytes.byteLength );
					return bytes;
				} catch ( error ) {
					if ( signal?.aborted ) throw signal.reason || error;
					this.connectionDiagnostics.recordTransferFailure( 'peer', error );
				}
			}
			return null;
		} catch ( error ) {
			if ( signal?.aborted ) throw signal.reason || error;
			this.connectionDiagnostics.recordTransferFailure( 'peer', error );
			return null;
		} finally {
			peerDeadline.dispose();
		}
	}

	acknowledgeRegionSelection( version ) {
		invariant( Number.isSafeInteger( version ) && version >= 0, 'Invalid acknowledged region selection version' );
		if ( version <= this.regionSelectionVersion ) return;
		this.regionSelectionVersion = version;
	}

	async #ensureInviteAuthorization( signal ) {
		if ( ! this.inviteTicket && ! this.identityRequired || this.contentCapability && this.contentCapabilityExpiresAt > Date.now() + 15000 && ! this.inviteIdentityBindingPending ) return;
		invariant( isWorldID( this.worldId ), 'Invite authentication requires a resolved world ID' );
		if ( this.identityRequired || this.accountSessionToken || this.inviteIdentityBindingPending ) {
			await this.visitorIdentity?.configureForConnector?.( this );
		}
		let proof = {};
		if ( this.visitorIdentity?.createWorldVisitorProof ) {
			try {
				const challenge = await this.#request( { type: 'visitor.challenge' }, { signal } );
				invariant( challenge.type === 'visitor.challenge' && challenge.worldId === this.worldId, 'Invalid world visitor challenge response' );
				proof = await this.visitorIdentity.createWorldVisitorProof( this.worldId, challenge );
			} catch ( error ) {
				if ( signal?.aborted ) throw signal.reason || error;
				if ( this.inviteIdentityBindingPending && this.accountSessionToken ) throw error;
			}
		}
		if ( this.identityRequired && !proof.visitorChallengeId ) throw new Error( 'This invite requires a recognized account and browser key' );
		let reply;
		try {
			reply = await this.#request( { type: 'invite.admit', ...( this.inviteTicket ? { inviteTicket: this.inviteTicket } : {} ), ...proof, ...( ( this.identityRequired || this.inviteIdentityBindingPending ) && this.accountSessionToken ? { accountSessionToken: this.accountSessionToken } : {} ) }, { signal } );
		} catch ( error ) {
			if ( signal?.aborted ) throw signal.reason || error;
			if ( error.code === 'INVITE_INVALID' && this.identityRequired ) {
				if ( this.visitorIdentity?.signedIn ) throw new Error( 'This invite is invalid or expired, or this account is not registered as a player in this world.' );
				if ( typeof this.visitorIdentity?.promptSignIn !== 'function' ) throw new Error( 'This invite requires an account registered by the world owner, but sign-in is unavailable.' );
				if ( ! await this.visitorIdentity.promptSignIn() ) throw error;
				this.accountSessionToken = this.visitorIdentity.sessionToken;
				return this.#ensureInviteAuthorization( signal );
			}
			if ( error.code === 'INVITE_INVALID' && ! this.visitorIdentity?.signedIn ) {
				await this.visitorIdentity?.configureForConnector?.( this );
			}
			if ( error.code !== 'INVITE_INVALID' || this.visitorIdentity?.signedIn || ! this.visitorIdentity?.hasProviders || typeof globalThis.confirm !== 'function' || ! globalThis.confirm( 'This invite is invalid or expired. Sign in with an identity previously linked to it to recover access?' ) ) throw error;
			if ( typeof this.visitorIdentity.promptSignIn === 'function' ) {
				if ( ! await this.visitorIdentity.promptSignIn() ) throw error;
			} else {
				await this.visitorIdentity.signIn();
			}
			this.accountSessionToken = this.visitorIdentity.sessionToken;
			this.inviteIdentityBindingPending = true;
			return this.#ensureInviteAuthorization( signal );
		}
		invariant( reply.type === 'invite.admitted' && reply.worldId === this.worldId && typeof reply.contentCapability === 'string' && /^[a-f0-9]{64}$/.test( reply.contentCapability ) && Number.isSafeInteger( reply.contentCapabilityExpiresAt ) && typeof reply.identityAuthenticated === 'boolean', 'World rejected invite authentication' );
		if ( this.identityRequired ) invariant( reply.identityAuthenticated, 'This invite requires an identity registered to a world player' );
		this.contentCapability = reply.contentCapability;
		this.contentCapabilityExpiresAt = reply.contentCapabilityExpiresAt * 1000;
		this.inviteIdentityAuthenticated = reply.identityAuthenticated;
		this.pendingInviteTicket = '';
		this.inviteIdentityBindingPending = false;
	}

	async leavePresence( { signal } = {} ) {
		const reply = await this.#request( { type: 'presence.leave' }, { signal } );
		invariant( reply.type === 'presence' && reply.worldId === this.worldId, 'Invalid presence departure response' );
		this.contentCapability = '';
		this.contentCapabilityExpiresAt = 0;
		return reply;
	}

	async setDoorState( doorId, open, { signal } = {} ) {
		if ( typeof doorId !== 'string' || ! /^elsemesh-component:[\w.-]{1,128}$/.test( doorId ) || typeof open !== 'boolean' ) throw new Error( 'Invalid world door state request' );
		const reply = await this.#request( { type: 'world.door.set', doorId, open }, { signal } );
		invariant( reply.type === 'world.door.state' && reply.worldId === this.worldId && typeof reply.playerId === 'string' && Array.isArray( reply.doorStates ), 'Invalid world door state response' );
		return reply;
	}

	async #fetchManifest( signal ) {
		const reply = await this.#request( { type: 'manifest.get' }, { signal } );
		invariant( reply.type === 'manifest' && reply.document, 'World gateway returned no manifest' );
		this.manifest = await verifySignedWorldManifest( reply.document, { loadWorldProviders: this.loadWorldProviders } );
		invariant( this.manifest.worldId === this.worldId, 'Manifest belongs to another world' );
		this.authorityLease = null;
		if ( reply.authorityLease ) {
			await verifySignedDocument( reply.authorityLease, 'elsemesh.authority/2' );
			const lease = reply.authorityLease.payload;
			invariant( lease.worldId === this.worldId && lease.authorityPeerId === reply.authorityLease.signer && Number.isSafeInteger( lease.grantEpoch ) && lease.grantEpoch > 0 && Number.isSafeInteger( lease.epoch ) && lease.epoch === this.manifest.authorityEpoch + 1 && Number.isSafeInteger( lease.notBefore ) && lease.notBefore > 0 && Number.isSafeInteger( lease.expiresAt ) && lease.expiresAt > lease.notBefore && Date.now() / 1000 >= lease.notBefore && Date.now() / 1000 < lease.expiresAt, 'Authority lease is not valid for this world at the current time' );
			const grant = this.manifest.hosts?.find( ( entry ) => entry.peerId === lease.authorityPeerId && entry.scopes.includes( 'failover-authority' ) && entry.epoch === lease.grantEpoch && entry.failoverAfter === lease.notBefore && entry.expiresAt >= lease.expiresAt && lease.expiresAt <= entry.failoverAfter + entry.failoverSeconds );
			invariant( grant, 'Authority lease has no matching owner grant' );
			this.authorityLease = lease;
		}
		const hostGrant = this.manifest.hosts?.find( ( entry ) => entry.peerId === this.nodeId && entry.scopes?.includes( 'content-cache' ) && entry.expiresAt > Date.now() / 1000 );
		const failoverAuthority = this.authorityLease?.authorityPeerId === this.nodeId;
		invariant( this.manifest.ownerPeerId === this.nodeId || hostGrant || failoverAuthority, 'Selected node is not authorized to serve this world manifest' );
		return this.manifest;
	}

	async #discoverGatewayProviders( signal ) {
		const url = new URL( '/api/lookup', this.#httpBaseURL() );
		url.searchParams.set( 'worldId', this.worldId );
		const response = await fetch( url, { credentials: 'omit', cache: 'no-store', signal } );
		if ( ! response.ok ) throw new Error( `World lookup failed (${response.status})` );
		const result = await response.json();
		throwIfAborted( signal );
		invariant( result.worldId === this.worldId && Array.isArray( result.providers ) && result.providers.length > 0, 'No node currently advertises this world' );
		const peerIDs = [ ...new Set( result.providers.filter( ( peerId ) => typeof peerId === 'string' && /^[A-Za-z0-9]{20,256}$/.test( peerId ) ) ) ];
		const filteredPeerIDs = this.ownerNodeId ? peerIDs.filter( peerId => peerId === this.ownerNodeId ) : peerIDs;
		invariant( filteredPeerIDs.length > 0, 'World lookup returned no provider matching the invited owner' );
		return filteredPeerIDs;
	}

	async #discoverDirectoryProviders( signal ) {
		const url = new URL( `/v1/worlds/${encodeURIComponent( this.worldId )}`, this.directory );
		const response = await fetch( url, { credentials: 'omit', cache: 'no-store', signal } );
		if ( ! response.ok ) throw new Error( `World directory lookup failed (${response.status})` );
		const result = await response.json();
		throwIfAborted( signal );
		invariant( Array.isArray( result.providers ) && result.providers.length > 0, 'Directory has no provider for this world' );
		const providers = [];
		for ( const document of result.providers ) {
			throwIfAborted( signal );
			try { await verifySignedDocument( document, 'elsemesh.node/1' ); }
			catch ( error ) {
				if ( error?.code === 'ELSEMESH_ED25519_UNSUPPORTED' ) throw error;
				continue;
			}
			const node = document.payload;
			if ( this.ownerNodeId && node.nodeId !== this.ownerNodeId ) continue;
			if ( this.inviteTicketDetails && ! await worldInviteOwnerMatches( this.inviteTicketDetails, node.nodeId ) ) continue;
			if ( node.protocol !== 'elsemesh.node/1' || node.nodeId !== document.signer || ! node.worldIds?.includes( this.worldId ) || !( validSecureGateway( node.gateway ) || node.rendezvous === true && node.gateway === '' && /^[0-9a-f]{10}$/.test( node.zeroTierNodeId || '' ) && node.zeroTierNetworkId === this.zeroTierNetworkId ) ) continue;
			if ( validSecureGateway( node.gateway ) ) providers.push( { nodeId: node.nodeId, gateway: node.gateway, gatewayDataPolicy: normalizedGatewayDataPolicy( node.gatewayDataPolicy ), rendezvous: false } );
			if ( node.rendezvous === true && /^[0-9a-f]{10}$/.test( node.zeroTierNodeId || '' ) && node.zeroTierNetworkId === this.zeroTierNetworkId ) providers.push( { nodeId: node.nodeId, gateway: '', rendezvous: true, zeroTierNodeId: node.zeroTierNodeId, zeroTierNetworkId: node.zeroTierNetworkId } );
		}
		if ( providers.length === 0 ) throw new Error( 'Directory returned no valid signed provider for this world' );
		return providers;
	}

	async #discoverZeroTierProviders( signal ) {
		const url = new URL( `/v1/zerotier/${this.zeroTierNetworkId}/${this.zeroTierNodeId}`, this.directory );
		const response = await fetch( url, { credentials: 'omit', cache: 'no-store', signal } );
		if ( ! response.ok ) throw new Error( `ZeroTier resolver lookup failed (${response.status})` );
		const result = await response.json();
		throwIfAborted( signal );
		invariant( result.networkId === this.zeroTierNetworkId && result.nodeId === this.zeroTierNodeId && Array.isArray( result.providers ), 'ZeroTier resolver returned an invalid node lookup' );
		const providers = [];
		for ( const document of result.providers ) {
			throwIfAborted( signal );
			try { await verifySignedDocument( document, 'elsemesh.node/1' ); }
			catch ( error ) {
				if ( error?.code === 'ELSEMESH_ED25519_UNSUPPORTED' ) throw error;
				continue;
			}
			const node = document.payload;
			if ( this.ownerNodeId && node.nodeId !== this.ownerNodeId ) continue;
			if ( this.inviteTicketDetails && ! await worldInviteOwnerMatches( this.inviteTicketDetails, node.nodeId ) ) continue;
			if ( node.protocol !== 'elsemesh.node/1' || node.nodeId !== document.signer || node.zeroTierNodeId !== this.zeroTierNodeId || node.zeroTierNetworkId !== this.zeroTierNetworkId || ! Array.isArray( node.worldIds ) || node.worldIds.length !== 1 || ! isWorldID( node.worldIds[ 0 ] ) || !( validSecureGateway( node.gateway ) || node.rendezvous === true && node.gateway === '' ) || node.zeroTierGateway && ! validZeroTierGateway( node.zeroTierGateway ) ) continue;
			const common = { nodeId: node.nodeId, zeroTierGateway: node.zeroTierGateway || '', zeroTierNodeId: node.zeroTierNodeId, zeroTierNetworkId: node.zeroTierNetworkId, gatewayDataPolicy: normalizedGatewayDataPolicy( node.gatewayDataPolicy ), worldIds: node.worldIds };
			if ( validSecureGateway( node.gateway ) ) providers.push( { ...common, gateway: node.gateway, rendezvous: false } );
			if ( node.rendezvous === true ) providers.push( { ...common, gateway: '', rendezvous: true } );
		}
		return providers;
	}

	async #discoverDirectZeroTierProvider( signal, gateway = this.zeroTierGateway ) {
		throwIfAborted( signal );
		this.connectionDiagnostics.recordPrivateRouteProbe( 'started' );
		// Fetch only signed route metadata before admission. This lets the client
		// verify the private endpoint and owner pin before sending the bearer
		// ticket; manifest and asset requests remain capability-gated.
		// A browser may implement the permission-triggering request but not expose
		// this permission name through Permissions.query(). In that case, keep the
		// private probe behind the explicit user gesture below and let fetch report
		// whether the browser can complete it.
		let permissionState = 'prompt';
		let permissionStatus = null;
		if ( globalThis.navigator?.permissions?.query ) {
			try {
				permissionStatus = await globalThis.navigator.permissions.query( { name: 'local-network' } );
				if ( [ 'granted', 'denied', 'prompt' ].includes( permissionStatus.state ) ) permissionState = permissionStatus.state;
			} catch {
				permissionStatus = null;
			}
		}
		this.localNetworkAccessState = permissionState;
		this.connectionDiagnostics.recordLocalNetworkAccess( permissionState );
		if ( permissionState === 'denied' ) {
			this.connectionDiagnostics.recordPrivateRouteProbe( 'blocked' );
			return null;
		}
		const fetchNodeRecord = async ( permissionSignal = null ) => {
			const requestController = new AbortController();
			const combined = combineAbortSignals( signal, permissionSignal, requestController.signal );
			let permissionTimeout = null, lookupTimeout = null;
			const startLookupTimeout = () => {
				if ( permissionTimeout !== null ) clearTimeout( permissionTimeout );
				lookupTimeout = setTimeout( () => requestController.abort( new Error( 'Optional ZeroTier private identity lookup timed out' ) ), ZERO_TIER_PRIVATE_ROUTE_TIMEOUT_MS );
			};
			const permissionChanged = () => {
				if ( permissionStatus?.state === 'granted' ) startLookupTimeout();
				else if ( permissionStatus?.state === 'denied' ) requestController.abort( new DOMException( 'Local network permission denied', 'NotAllowedError' ) );
			};
			if ( permissionState === 'prompt' ) {
				permissionTimeout = setTimeout( () => requestController.abort( new Error( 'Local network permission prompt timed out' ) ), LOCAL_NETWORK_PERMISSION_TIMEOUT_MS );
				permissionStatus?.addEventListener?.( 'change', permissionChanged );
				if ( permissionStatus?.state === 'granted' ) startLookupTimeout();
			} else startLookupTimeout();
			try {
				return await fetch( new URL( '/.well-known/elsemesh/node', gateway ), {
					credentials: 'omit', cache: 'no-store', signal: combined.signal, targetAddressSpace: 'local',
				} );
			} finally {
				clearTimeout( permissionTimeout );
				clearTimeout( lookupTimeout );
				permissionStatus?.removeEventListener?.( 'change', permissionChanged );
				combined.dispose();
			}
		};
		let response;
		try {
			if ( permissionState === 'prompt' ) {
				if ( ! this.requestLocalNetworkAccess ) {
					this.connectionDiagnostics.recordPrivateRouteProbe( 'skipped' );
					return null;
				}
				response = await this.requestLocalNetworkAccess( fetchNodeRecord );
				if ( ! response ) {
					this.localNetworkAccessState = 'declined';
					this.connectionDiagnostics.recordLocalNetworkAccess( 'declined' );
					this.connectionDiagnostics.recordPrivateRouteProbe( 'skipped' );
					return null;
				}
			} else response = await fetchNodeRecord();
		} catch ( error ) {
			try {
				const status = await globalThis.navigator?.permissions?.query?.( { name: 'local-network' } );
				this.localNetworkAccessState = status?.state === 'denied' ? 'denied' : 'unavailable';
				this.connectionDiagnostics.recordLocalNetworkAccess( this.localNetworkAccessState );
			} catch {
				this.localNetworkAccessState = 'unavailable';
				this.connectionDiagnostics.recordLocalNetworkAccess( 'unavailable' );
			}
			if ( signal?.aborted ) {
				this.connectionDiagnostics.recordPrivateRouteProbe( 'skipped' );
				throw signal.reason || error;
			}
			this.connectionDiagnostics.recordPrivateRouteProbe( this.localNetworkAccessState === 'denied' ? 'blocked' : 'failed' );
			return null;
		}
		if ( ! response ) {
			this.connectionDiagnostics.recordPrivateRouteProbe( 'skipped' );
			return null;
		}
		try {
			if ( ! response.ok ) throw new Error( `Direct ZeroTier node record lookup failed (${response.status})` );
			const document = await response.json();
			await verifySignedDocument( document, 'elsemesh.node/1' );
			throwIfAborted( signal );
			const node = document.payload;
			invariant( node.protocol === 'elsemesh.node/1' && node.nodeId === document.signer && ( ! this.ownerNodeId || node.nodeId === this.ownerNodeId ) && ( ! this.inviteTicketDetails || await worldInviteOwnerMatches( this.inviteTicketDetails, node.nodeId ) ) && node.zeroTierNetworkId === this.zeroTierNetworkId && node.zeroTierGateway && validZeroTierGateway( node.zeroTierGateway ) && new URL( node.zeroTierGateway ).origin === gateway && Array.isArray( node.worldIds ) && node.worldIds.includes( this.worldId ), 'Direct ZeroTier node record does not match the invited world and owner identity' );
			this.connectionDiagnostics.recordPrivateRouteProbe( 'verified' );
			return { nodeId: node.nodeId, gatewayDataPolicy: normalizedGatewayDataPolicy( node.gatewayDataPolicy ), zeroTierGateway: validZeroTierGateway( node.zeroTierGateway ) ? new URL( node.zeroTierGateway ).origin : '' };
		} catch ( error ) {
			this.connectionDiagnostics.recordPrivateRouteProbe( signal?.aborted ? 'skipped' : 'failed' );
			throw error;
		}
	}

	async #discoverInviteGatewayProvider( signal ) {
		throwIfAborted( signal );
		// A link-supplied public gateway is untrusted until its signed node
		// document matches both the invite's WorldID and owner pin. This request
		// carries no invite secret; admission begins only after this check.
		const metadataGateway = new URL( this.inviteGateway );
		if ( metadataGateway.protocol === 'wss:' ) metadataGateway.protocol = 'https:';
		const response = await fetch( new URL( '/.well-known/elsemesh/node', metadataGateway ), { credentials: 'omit', cache: 'no-store', signal } );
		if ( ! response.ok ) throw new Error( `Invite gateway identity lookup failed (${response.status})` );
		const document = await response.json();
		await verifySignedDocument( document, 'elsemesh.node/1' );
		throwIfAborted( signal );
		const node = document.payload;
		invariant( node.protocol === 'elsemesh.node/1' && node.nodeId === document.signer && ( ! this.ownerNodeId || node.nodeId === this.ownerNodeId ) && ( ! this.inviteTicketDetails || await worldInviteOwnerMatches( this.inviteTicketDetails, node.nodeId ) ) && Array.isArray( node.worldIds ) && node.worldIds.includes( this.worldId ), 'Invite gateway does not match the invited world and owner identity' );
		return { nodeId: node.nodeId, gatewayDataPolicy: normalizedGatewayDataPolicy( node.gatewayDataPolicy ), zeroTierGateway: validZeroTierGateway( node.zeroTierGateway ) ? new URL( node.zeroTierGateway ).origin : '' };
	}

	async getAsset( assetId, { signal } = {} ) {
		invariant( this.manifest, 'Load and verify the world manifest first' );
		if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
		const asset = this.manifest.assets.find( ( entry ) => entry.id === assetId );
		invariant( asset && /^sha256:[0-9a-f]{64}$/.test( asset.id ), 'Asset is not declared by this world' );
		invariant( Number.isSafeInteger( asset.bytes ) && asset.bytes >= 0 && asset.bytes <= MAX_ASSET_BYTES, 'Asset size is outside the supported range' );
		const cachePriorityRank = this.#assetCachePriorityRank( assetId );
		const cached = this.assets.get( assetId, cachePriorityRank );
		if ( cached ) {
			this.#queueVisitorCacheUpload( assetId, cached );
			return cached;
		}
		if ( this.assetSelection && ! this.assetSelection.assets.some( item => item.assetId === assetId ) ) throw new Error( 'World asset is outside the current worldd selection' );
		let pending = this.assetDownloads.get( assetId );
		if ( ! pending || pending.controller.signal.aborted ) {
			for ( const controller of this.assetUploads.values() ) controller.abort( new DOMException( 'Selected world data takes priority over background cache upload', 'AbortError' ) );
			pending = { controller: new AbortController(), waiters: 0, settled: false };
			pending.promise = this.#downloadAsset( assetId, asset, pending.controller.signal ).then( ( bytes ) => {
				this.assets.set( assetId, bytes, this.#assetCachePriorityRank( assetId ) );
				this.#queueVisitorCacheUpload( assetId, bytes );
				pending.settled = true;
				return bytes;
			}, ( error ) => { pending.settled = true; throw error; } ).finally( () => {
				if ( this.assetDownloads.get( assetId ) === pending ) this.assetDownloads.delete( assetId );
				if ( this.visitorCacheUploadEnabled ) queueMicrotask( () => void this.#drainVisitorCacheUploads() );
			} );
			this.assetDownloads.set( assetId, pending );
		}
		return waitForAssetDownload( pending, signal );
	}

	#assetCachePriorityRank( assetId ) {
		if ( this.manifest?.experience?.extensions?.some( extension => extension.assetId === assetId ) ) return 0;
		if ( this.manifest?.objects?.some( object => object.assetId === assetId && object.collisionPayload ) ) return 0;
		const selected = this.assetSelection?.assets.find( item => item.assetId === assetId );
		if ( selected ) return worldAssetImportanceRank( selected.importance );
		const asset = this.manifest?.assets?.find( item => item.id === assetId );
		return worldAssetImportanceRank( asset?.priority, 4 );
	}

	async #downloadAsset( assetId, asset, signal ) {
		let lastError;
		if ( asset.cdnURL ) {
			try {
				const bytes = await fetchWorldAssetFromCDN( asset, { signal, priorityRank: this.#assetCachePriorityRank( assetId ) } );
				this.connectionDiagnostics.recordTransfer( 'cdn', bytes.byteLength );
				return bytes;
			} catch ( error ) {
				if ( signal?.aborted ) throw signal.reason || error;
				this.connectionDiagnostics.recordTransferFailure( 'cdn', error );
				lastError = error;
			}
		}
		const peerBytes = await this.fetchPeerAsset( assetId, { signal } );
		if ( peerBytes ) return peerBytes;
		for ( ;; ) {
			throwIfAborted( signal );
			const providerKey = `${this.nodeId}\n${this.gateway}`;
			if ( this.unavailableProviders.has( providerKey ) ) {
				await this.#recoverProvider( signal );
				continue;
			}
			try {
				return await this.#downloadAssetFromCurrentProvider( assetId, asset, signal );
			} catch ( error ) {
				if ( signal?.aborted ) throw signal.reason || error;
				this.connectionDiagnostics.recordTransferFailure( 'worldd', error );
				lastError = error;
				this.unavailableProviders.add( providerKey );
				try {
					await this.#recoverProvider( signal );
					const replacement = this.manifest?.assets.find( ( entry ) => entry.id === assetId );
					invariant( replacement && replacement.bytes === asset.bytes, 'Replacement provider does not advertise the same asset' );
				} catch ( recoveryError ) {
					if ( signal?.aborted ) throw signal.reason || recoveryError;
					throw lastError;
				}
			}
		}
	}

	async #downloadAssetFromPeer( servingPeerId, asset, grantDocument, signal ) {
		invariant( this.visitorIdentity?.createPeerAssetProof && grantDocument?.payload, 'Peer asset transfer requires the saved browser key and owner grant' );
		const privateGateway = validZeroTierGateway( this.gateway ) ? this.gateway : '';
		const peer = new WorldConnector( {
			worldId: this.worldId, nodeId: servingPeerId, gateway: this.gateway,
			zeroTierNetworkId: this.zeroTierNetworkId, zeroTierGateway: privateGateway,
			gatewayDataPolicy: 'control-only', chunkBytes: 192 * 1024,
			visitorIdentity: this.visitorIdentity, peerAssetTransfer: true,
			connectionDiagnostics: this.connectionDiagnostics,
		} );
		peer.manifest = this.manifest;
		try {
			const challenge = await peer.#request( { type: 'peer-assets.challenge.get' }, { signal, directOnly: true } );
			invariant( challenge.type === 'peer-assets.challenge' && challenge.worldId === this.worldId && /^[0-9a-f]{32}$/.test( challenge.peerAssetChallengeId || '' ) && typeof challenge.peerAssetNonce === 'string', 'Cache peer returned an invalid browser-key challenge' );
			const proof = await this.visitorIdentity.createPeerAssetProof( this.worldId, grantDocument.payload, challenge );
			const authorization = await peer.#request( { type: 'peer-assets.authorize', peerAssetGrant: grantDocument, ...proof }, { signal, directOnly: true } );
			invariant( authorization.type === 'peer-assets.authorized' && authorization.worldId === this.worldId, 'Cache peer rejected the browser-key proof or owner grant' );
			const parts = [];
			for ( let offset = 0; offset < asset.bytes; offset += 192 * 1024 ) {
				throwIfAborted( signal );
				const length = Math.min( 192 * 1024, asset.bytes - offset );
				const reply = await peer.#request( { type: 'peer-assets.asset.get', assetId: asset.id, offset, length }, { signal, directOnly: true } );
				invariant( reply.type === 'asset.chunk' && reply.worldId === this.worldId && reply.assetId === asset.id && reply.offset === offset && reply.total === asset.bytes, 'Cache peer returned an invalid asset chunk' );
				const bytes = decodeBase64( reply.chunk );
				invariant( bytes.byteLength === length, 'Cache peer returned an incomplete asset chunk' );
				parts.push( bytes );
			}
			const bytes = concatenate( parts, asset.bytes );
			const digest = hex( await crypto.subtle.digest( 'SHA-256', bytes ) );
			invariant( `sha256:${digest}` === asset.id, 'Peer-downloaded asset failed its content hash check' );
			return bytes;
		} finally {
			peer.close();
		}
	}

	async #recoverProvider( signal ) {
		if ( ! this.providerRecovery ) {
			const recovery = ( async () => {
				this.close();
				this.nodeId = '';
				return this.getManifest( { signal, excludeProviders: this.unavailableProviders } );
			} )();
			const wrapped = recovery.finally( () => {
				if ( this.providerRecovery === wrapped ) this.providerRecovery = null;
			} );
			this.providerRecovery = wrapped;
		}
		return this.providerRecovery;
	}

	async #downloadAssetFromCurrentProvider( assetId, asset, signal ) {
		const startedAt = performance.now();
		const parts = [];
		for ( let offset = 0; offset < asset.bytes; offset += this.chunkBytes ) {
			if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
			const length = Math.min( this.chunkBytes, asset.bytes - offset );
			const reply = await this.#request( { type: 'asset.get', assetId, offset, length }, { signal, directOnly: this.gatewayDataPolicy === 'control-only' } );
			invariant( reply.type === 'asset.chunk' && reply.assetId === assetId && reply.offset === offset && reply.total === asset.bytes, `Invalid asset chunk response: ${JSON.stringify( { type: reply.type, assetId: reply.assetId, offset: reply.offset, total: reply.total, expectedAssetId: assetId, expectedOffset: offset, expectedTotal: asset.bytes } )}` );
			const bytes = decodeBase64( reply.chunk );
			invariant( bytes.byteLength === length, 'Asset chunk has an unexpected length' );
			parts.push( bytes );
		}
		const bytes = concatenate( parts, asset.bytes );
		const digest = hex( await crypto.subtle.digest( 'SHA-256', bytes ) );
		invariant( `sha256:${digest}` === assetId, 'Downloaded asset failed its content hash check' );
		this.connectionDiagnostics.recordTransfer( 'worldd', bytes.byteLength );
		const rate = bytes.byteLength * 1000 / Math.max( 1, performance.now() - startedAt );
		this.transferRateBytesPerSecond = this.transferRateBytesPerSecond === null ? rate : this.transferRateBytesPerSecond * 0.65 + rate * 0.35;
		return bytes;
	}

	async preload( { priorities = PRIORITY_ORDER, through = 'background', after = null, assetIDs, viewPriorityByAsset = null, signal, concurrency } = {} ) {
		invariant( this.manifest, 'Load and verify the world manifest first' );
		const ranks = new Map( priorities.map( ( priority, index ) => [ priority, index ] ) );
		invariant( concurrency === undefined || Number.isInteger( concurrency ) && concurrency > 0 && concurrency <= 8, 'Invalid asset concurrency' );
		const endRank = ranks.get( through );
		const startRank = after === null ? 0 : ranks.get( after ) + 1;
		invariant( endRank !== undefined && startRank !== undefined && startRank <= endRank + 1, 'Invalid asset priority range' );
		const selected = assetIDs ? new Set( assetIDs ) : null;
		invariant( viewPriorityByAsset === null || viewPriorityByAsset instanceof Map && [ ...viewPriorityByAsset.values() ].every( value => typeof value === 'number' && ! Number.isNaN( value ) && value >= 0 ), 'World visual priority map is invalid' );
		const collisionAssetIDs = new Set( ( this.manifest.objects || [] ).filter( object => object.collisionPayload && object.assetId ).map( object => object.assetId ) );
		const lazyModelAssets = new Set( ( this.manifest.components || [] )
			.filter( component => component.type === 'elsemesh.static-model-instance-set/1' )
			.flatMap( component => ( component.assets || [] ).filter( reference => reference.kind === 'glb' ).map( reference => reference.assetId ) ) );
		const eagerlyReferencedAssets = new Set( [
			...( this.manifest.objects || [] ).map( object => object.assetId ).filter( Boolean ),
			...( this.manifest.components || [] ).flatMap( worldComponentAssetIDs ),
		] );
		const queue = this.manifest.assets.map( ( asset, index ) => ( { asset, index, rank: ranks.get( asset.priority ) ?? 999 } ) )
			.filter( ( entry ) => entry.rank >= startRank && entry.rank <= endRank
				&& ( selected === null || selected.has( entry.asset.id ) )
				&& ( ! lazyModelAssets.has( entry.asset.id ) || eagerlyReferencedAssets.has( entry.asset.id ) || selected?.has( entry.asset.id ) ) )
			.sort( ( a, b ) => viewPriorityByAsset?.size
				? ( Number( collisionAssetIDs.has( b.asset.id ) ) - Number( collisionAssetIDs.has( a.asset.id ) ) || ( viewPriorityByAsset.get( b.asset.id ) ?? 0 ) - ( viewPriorityByAsset.get( a.asset.id ) ?? 0 ) || a.rank - b.rank || a.index - b.index )
				: a.rank - b.rank || a.index - b.index );
		const loaded = new Map();
		const requestedConcurrency = concurrency;
		for ( let start = 0; start < queue.length; ) {
			const rank = queue[ start ].rank;
			let end = start;
			while ( end < queue.length && queue[ end ].rank === rank ) end ++;
			const group = queue.slice( start, end );
			for ( let offset = 0; offset < group.length; ) {
				if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
				const limit = requestedConcurrency ?? assetConcurrencyForConnection( globalThis.navigator?.connection, this.transferRateBytesPerSecond );
				const batch = group.slice( offset, offset + limit );
				const results = await Promise.all( batch.map( ( { asset } ) => this.getAsset( asset.id, { signal } ) ) );
				for ( let i = 0; i < batch.length; i ++ ) loaded.set( batch[ i ].asset.id, results[ i ] );
				offset += batch.length;
			}
			start = end;
		}
		return loaded;
	}

	// Load the portal view's initial content first while the rest of the destination
	// world continues loading through its own connector.
	async preparePortal( portal, { onPortalView, signal, sourcePresenceConnector } = {} ) {
		throwIfAborted( signal );
		invariant( portal && portal.enabled && portal.destinationWorldId, 'Portal has no active destination' );
		invariant( sourcePresenceConnector && sourcePresenceConnector.worldId === this.worldId, 'Portal handoff requires an active source presence session' );
		const portalGrant = await sourcePresenceConnector.requestPortalAdmissionGrant( portal, { signal } );
		throwIfAborted( signal );
		const destination = new WorldConnector( {
			worldId: portal.destinationWorldId,
			nodeId: portal.destinationPeerId || '',
			gateway: portal.destinationGateway || this.gateway,
			directory: this.directory,
			chunkBytes: this.chunkBytes,
			visitorIdentity: this.visitorIdentity,
			loadWorldProviders: this.loadWorldProviders,
			visitorCacheUploadEnabled: this.visitorCacheUploadEnabled,
		} );
		try {
			await destination.authorizePortalAdmission( portalGrant, { signal } );
			await destination.getManifest( { signal } );
			throwIfAborted( signal );
			invariant( matchingPortalAgreement( this.worldId, portal, destination.manifest ), 'Destination world has not agreed to this portal route and scale' );
			const assets = await destination.preload( { through: 'visible', signal } );
			throwIfAborted( signal );
			const portalView = onPortalView ? await onPortalView( { connector: destination, assets, signal } ) : null;
			throwIfAborted( signal );
			return { connector: destination, manifest: destination.manifest, assets, portalViewAssetIDs: new Set( assets.keys() ), portalView };
		} catch ( error ) {
			destination.close();
			throw error;
		}
	}

	async requestPortalAdmissionGrant( portal, { signal } = {} ) {
		if ( ! portal?.enabled || ! portal.id || ! [ 'front', 'back' ].includes( portal.side || 'front' ) ) throw new Error( 'Portal route is invalid' );
		const reply = await this.#request( { type: 'portal.issue', portalId: portal.id, portalSide: portal.side || 'front' }, { signal } );
		invariant( reply.type === 'portal.grant' && reply.worldId === this.worldId && reply.portalGrant?.protocol === 'elsemesh.portal-admission/1', 'Source world did not issue a portal admission grant' );
		return reply.portalGrant;
	}

	async authorizePortalAdmission( portalGrant, { signal } = {} ) {
		if ( ! this.visitorIdentity?.createWorldVisitorProof ) throw new Error( 'Portal admission requires this browser’s saved visitor key' );
		const challenge = await this.#request( { type: 'visitor.challenge' }, { signal } );
		invariant( challenge.type === 'visitor.challenge' && challenge.worldId === this.worldId, 'Destination world returned an invalid visitor challenge' );
		const proof = await this.visitorIdentity.createWorldVisitorProof( this.worldId, challenge );
		const reply = await this.#request( { type: 'portal.admit', portalGrant, ...proof }, { signal } );
		invariant( reply.type === 'portal.admitted' && reply.worldId === this.worldId && typeof reply.contentCapability === 'string' && /^[a-f0-9]{64}$/.test( reply.contentCapability ) && Number.isSafeInteger( reply.contentCapabilityExpiresAt ), 'Destination world rejected the portal admission grant' );
		this.contentCapability = reply.contentCapability;
		this.contentCapabilityExpiresAt = reply.contentCapabilityExpiresAt * 1000;
		this.inviteIdentityAuthenticated = true;
	}

	#recordConnection( connection ) {
		this.connectionDiagnostics.recordTransport( connection.kind );
		return connection;
	}

	async #connection( signal ) {
		throwIfAborted( signal );
		if ( this.peerAssetTransfer ) {
			if ( this.rtcChannel?.readyState === 'open' ) return this.#recordConnection( { kind: 'webrtc', channel: this.rtcChannel } );
			if ( typeof globalThis.RTCPeerConnection !== 'function' ) throw directWorldPathError( 'Cache peer asset delivery requires browser WebRTC', 'WEBRTC_UNSUPPORTED' );
			if ( this.socketPromise ) return waitWithAbort( this.socketPromise, signal );
			const promise = ( async () => {
				const socket = this.socket?.readyState === WebSocket.OPEN ? this.socket : await this.#openWebSocket( this.#httpBaseURL(), signal );
				try {
					await this.#openRTC( socket, signal );
					invariant( this.rtcChannel?.readyState === 'open', 'Cache peer did not open a direct WebRTC data channel' );
					return this.#recordConnection( { kind: 'webrtc', channel: this.rtcChannel } );
				} catch ( error ) {
					if ( signal?.aborted ) throw signal.reason || error;
					this.connectionDiagnostics.recordTransportFailure( 'webrtc', error );
					throw directWorldPathError( `Direct WebRTC to the cache peer failed: ${error.message}`, 'ICE_FAILED', error );
				}
			} )();
			this.socketPromise = promise;
			try { return await promise; }
			finally { if ( this.socketPromise === promise ) this.socketPromise = null; }
		}
		// Keep the embedded ElseMesh ZeroTier route as the primary transport.
		// WebRTC and public gateways are fallbacks when this overlay route fails,
		// not opportunistic upgrades that silently move a working session away.
		const zeroTierPrimary = !! this.zeroTierGateway && this.gateway === this.zeroTierGateway && validZeroTierGateway( this.gateway );
		if ( this.rtcChannel?.readyState === 'open' ) return this.#recordConnection( { kind: 'webrtc', channel: this.rtcChannel } );
		if ( this.webTransport?.state === 'connected' ) return this.#recordConnection( { kind: 'webtransport', session: this.webTransport } );
		if ( this.socketPromise ) return waitWithAbort( this.socketPromise, signal );
		if ( this.socket?.readyState === WebSocket.OPEN ) {
			if ( ! zeroTierPrimary && ! this.rtcAttempted && typeof globalThis.RTCPeerConnection === 'function' ) {
				try { await this.#openRTC( this.socket, signal ); }
				catch ( error ) {
					if ( signal?.aborted ) throw signal.reason || error;
					this.connectionDiagnostics.recordTransportFailure( 'webrtc', error );
					if ( this.rendezvous ) throw directWorldPathError( `Direct WebRTC through the signaling rendezvous failed: ${error.message}`, 'ICE_FAILED', error );
				}
			}
			if ( this.rtcChannel?.readyState === 'open' ) return this.#recordConnection( { kind: 'webrtc', channel: this.rtcChannel } );
			if ( this.rendezvous ) throw directWorldPathError(
				typeof globalThis.RTCPeerConnection === 'function'
					? 'Signaling rendezvous has no world-data fallback; direct WebRTC is required'
					: 'This browser does not support WebRTC required by the signaling rendezvous',
				typeof globalThis.RTCPeerConnection === 'function' ? 'ICE_FAILED' : 'WEBRTC_UNSUPPORTED',
			);
			return this.#recordConnection( { kind: 'websocket', socket: this.socket } );
		}
		const promise = ( async () => {
			const base = this.rendezvous ? new URL( this.directory ) : this.#httpBaseURL();
			let socket = null;
			if ( ! zeroTierPrimary && typeof globalThis.RTCPeerConnection === 'function' ) {
				socket = await this.#openWebSocket( base, signal );
				try {
					await this.#openRTC( socket, signal );
					return this.#recordConnection( { kind: 'webrtc', channel: this.rtcChannel } );
				} catch ( error ) {
					if ( signal?.aborted ) throw signal.reason || error;
					this.connectionDiagnostics.recordTransportFailure( 'webrtc', error );
					if ( this.rendezvous ) throw directWorldPathError( `Direct WebRTC through the signaling rendezvous failed: ${error.message}`, 'ICE_FAILED', error );
					console.info( 'Direct WebRTC unavailable; trying the world gateway.', error );
				}
			}
			if ( this.rendezvous ) throw directWorldPathError( 'This browser does not support WebRTC required by the signaling rendezvous', 'WEBRTC_UNSUPPORTED' );
			if ( ! zeroTierPrimary && ! this.webTransportFailed && base.protocol === 'https:' && typeof globalThis.WebTransport === 'function' ) {
				try { return this.#recordConnection( await this.#openWebTransport( base, signal ) ); }
				catch ( error ) {
					this.webTransport?.close();
					this.webTransport = null;
					if ( signal?.aborted ) throw signal.reason || error;
					this.connectionDiagnostics.recordTransportFailure( 'webtransport', error );
					this.webTransportFailed = true;
					console.info( 'WebTransport unavailable; using the WebSocket gateway.', error );
				}
			}
			return this.#recordConnection( { kind: 'websocket', socket: socket || await this.#openWebSocket( base, signal ) } );
		} )();
		this.socketPromise = promise;
		try { return await promise; }
		catch ( error ) {
			if ( ! signal?.aborted ) this.connectionDiagnostics.recordTransportFailure( this.rendezvous ? 'webrtc' : 'websocket', error );
			throw error;
		}
		finally { if ( this.socketPromise === promise ) this.socketPromise = null; }
	}

	async #openWebTransport( base, signal ) {
		const url = new URL( base );
		url.pathname = '/gateway-webtransport';
		const session = this.webTransport = new globalThis.WebTransport( url.href );
		session.closed.then( () => { if ( this.webTransport === session ) this.webTransport = null; } ).catch( () => { if ( this.webTransport === session ) this.webTransport = null; } );
		try {
			await withTimeout( session.ready, 8000, 'WebTransport connection timed out', signal );
			const stream = await waitWithAbort( session.createBidirectionalStream(), signal );
			await writeJSONStream( stream.writable, { type: 'connect', worldId: this.worldId, targetPeerId: this.nodeId }, signal, ( direction, bytes ) => this.#recordSerializedMessage( 'webtransport', direction, bytes ) );
			const response = await readJSONStream( stream.readable, signal, ( direction, bytes ) => this.#recordSerializedMessage( 'webtransport', direction, bytes ) );
			throwIfAborted( signal );
			invariant( response.type === 'connected' && response.worldId === this.worldId, response.error || 'WebTransport world connection failed' );
			return { kind: 'webtransport', session };
		} catch ( error ) {
			session.close();
			if ( this.webTransport === session ) this.webTransport = null;
			throw error;
		}
	}

	#openWebSocket( base, signal ) {
		return new Promise( ( resolve, reject ) => {
			if ( signal?.aborted ) { reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) ); return; }
			const url = new URL( base );
			url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
			url.pathname = this.rendezvous
				? `/v1/signal/${this.zeroTierNetworkId}/${this.zeroTierNodeId}/${encodeURIComponent( this.worldId )}`
				: '/gateway';
			let socket;
			try { socket = this.socket = new WebSocket( url ); }
			catch ( error ) { reject( worldPublicPathUnavailable( error ) ); return; }
			let connected = false;
			let settled = false;
			const cleanup = () => { clearTimeout( timeout ); signal?.removeEventListener( 'abort', abort ); };
			const failConnect = ( error ) => {
				if ( settled ) return;
				settled = true;
				cleanup();
				if ( this.socket === socket ) this.socket = null;
				socket.close();
				reject( error );
			};
			const abort = () => failConnect( signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
			const timeout = setTimeout( () => failConnect( worldPublicPathUnavailable( new Error( 'World gateway connection timed out' ) ) ), 20000 );
			const failPending = ( error ) => {
				for ( const pending of this.pending.values() ) { clearTimeout( pending.timeout ); pending.reject( error ); }
				this.pending.clear();
			};
			signal?.addEventListener( 'abort', abort, { once: true } );
			socket.addEventListener( 'open', () => {
				try {
					const message = JSON.stringify( { type: 'connect', worldId: this.worldId, targetPeerId: this.nodeId } );
					socket.send( message );
					this.#recordSerializedMessage( 'websocket', 'sent', new TextEncoder().encode( message ).byteLength );
				}
				catch ( error ) { failConnect( error ); }
			}, { once: true } );
			socket.addEventListener( 'message', ( event ) => {
				let response;
				try {
					if ( typeof event.data === 'string' ) this.#recordSerializedMessage( 'websocket', 'received', new TextEncoder().encode( event.data ).byteLength );
					response = JSON.parse( event.data );
				} catch { failConnect( new Error( 'Invalid response from world gateway' ) ); return; }
				if ( ! connected ) {
					if ( response.type !== 'connected' || response.worldId !== this.worldId ) { failConnect( new Error( response.error || 'World connection failed' ) ); return; }
					this.iceServers = validateICEServers( response.iceServers );
					this.signalSessionId = response.signalSessionId || '';
					if ( this.rendezvous && ! /^[0-9a-f]{32}$/.test( this.signalSessionId ) ) { failConnect( new Error( 'Rendezvous did not assign a valid signaling session' ) ); return; }
					connected = true;
					settled = true;
					cleanup();
					resolve( socket );
					return;
				}
				const pending = this.pending.get( response.requestId );
				if ( ! pending ) return;
				this.pending.delete( response.requestId );
				clearTimeout( pending.timeout );
				if ( response.type === 'error' ) pending.reject( worldResponseError( response ) );
				else pending.resolve( response );
			} );
			socket.addEventListener( 'error', () => {
			const error = worldPublicPathUnavailable( new Error( 'World gateway connection failed' ) );
				failConnect( error );
				failPending( error );
			}, { once: true } );
			socket.addEventListener( 'close', () => {
				cleanup();
				this.socket = null;
				const error = connected ? new Error( 'World gateway connection closed' ) : worldPublicPathUnavailable( new Error( 'World gateway closed before connecting' ) );
				if ( ! connected ) failConnect( error );
				failPending( error );
			}, { once: true } );
		} );
	}

	#httpBaseURL() {
		const url = new URL( this.gateway, globalThis.location?.href );
		if ( url.protocol === 'wss:' ) url.protocol = 'https:';
		else if ( url.protocol === 'ws:' ) url.protocol = 'http:';
		invariant( url.protocol === 'https:' || url.protocol === 'http:', 'Gateway must use HTTP(S) or WebSocket(S)' );
		if ( globalThis.location?.protocol === 'https:' && url.protocol !== 'https:' && !( this.gateway === this.zeroTierGateway && validZeroTierGateway( this.zeroTierGateway ) ) ) throw new Error( 'Secure pages require an HTTPS/WSS world gateway or an explicitly advertised ZeroTier private gateway' );
		url.pathname = '/';
		url.search = '';
		url.hash = '';
		return url;
	}

	async #request( message, { signal, directOnly = false, workId = null, validateResponse = null } = {} ) {
		if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
		if ( this.contentCapability && ! message.contentCapability && [ 'manifest.get', 'role-revocations.get', 'asset.get', 'region.get', 'presence.update', 'portal.issue', 'peer-assets.grant.get', 'peer-assets.upload.grant.get', 'peer-assets.candidates.get' ].includes( message.type ) ) message = { ...message, contentCapability: this.contentCapability };
		const requestId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
		// Initial spawn allocation is the only presence update useful in the
		// bounded request history. Regular pose heartbeats remain unrecorded.
		const diagnosticType = message.type === 'presence.update' && Array.isArray( message.spawnCandidates ) ? 'presence.admit' : message.type;
		const diagnosticRequestId = this.connectionDiagnostics.startRequest( { requestId, type: diagnosticType, assetId: message.assetId || message.diagnosticAssetId, offset: message.offset, length: message.length, workId } );
		try {
			const response = await this.#performRequest( message, { signal, directOnly, requestId } );
			if ( typeof validateResponse === 'function' ) validateResponse( response );
			this.connectionDiagnostics.finishRequest( diagnosticRequestId, { response } );
			return response;
		} catch ( error ) {
			this.connectionDiagnostics.finishRequest( diagnosticRequestId, { error } );
			throw error;
		}
	}

	async #performRequest( message, { signal, directOnly, requestId } ) {
		let connection = await this.#connection( signal );
		throwIfAborted( signal );
		if ( directOnly && connection.kind !== 'webrtc' ) throw directWorldPathError( 'This world gateway is control-only; asset bytes require a direct WebRTC data channel or an available CDN', 'DIRECT_DATA_CHANNEL_REQUIRED' );
		if ( connection.kind === 'webtransport' ) {
			try { return await requestWebTransport( connection.session, { ...message, requestId }, signal, ( direction, bytes ) => this.#recordSerializedMessage( 'webtransport', direction, bytes ) ); }
			catch ( error ) {
				if ( signal?.aborted ) throw signal.reason || error;
				if ( error.gatewayResponse ) throw error;
				this.webTransportFailed = true;
				connection.session.close();
				if ( this.webTransport === connection.session ) this.webTransport = null;
				console.info( 'WebTransport request failed; retrying through the WebSocket gateway.', error );
				connection = await this.#connection( signal );
				throwIfAborted( signal );
			}
		}
		if ( connection.kind === 'webrtc' ) {
			try { return await this.#requestRTC( connection.channel, { ...message, worldId: this.worldId, requestId }, signal ); }
			catch ( error ) {
				if ( directOnly || signal?.aborted || ! [ 'manifest.get', 'role-revocations.get', 'asset.get' ].includes( message.type ) || this.rtcChannel?.readyState === 'open' ) throw error;
				if ( this.rendezvous ) throw new Error( `Direct WebRTC world request failed without a data-path fallback: ${error.message}` );
				connection = await this.#connection( signal );
				if ( connection.kind === 'webrtc' ) throw error;
				if ( connection.kind === 'webtransport' ) return requestWebTransport( connection.session, { ...message, requestId }, signal, ( direction, bytes ) => this.#recordSerializedMessage( 'webtransport', direction, bytes ) );
				return this.#requestSocket( connection.socket, { ...message, requestId }, signal );
			}
		}
		const socket = connection.socket;
		return this.#requestSocket( socket, { ...message, requestId }, signal );
	}

	async requestRegionProvider( input, { method = 'GET', headers = {}, signal, diagnosticAssetId = null, diagnosticWork = null } = {} ) {
		const url = new URL( input, globalThis.location?.href );
		invariant( url.pathname.startsWith( '/v1/' ) && ! url.username && ! url.password && ! url.hash, 'Dynamic region request has an invalid provider route' );
		invariant( [ 'GET', 'HEAD', 'POST', 'DELETE' ].includes( method ), 'Dynamic region request method is invalid' );
		const suppliedHeaders = new Headers( headers );
		const regionHeaders = {};
		for ( const name of [ 'Range', 'If-None-Match', 'If-Range' ] ) {
			const value = suppliedHeaders.get( name );
			if ( value !== null ) regionHeaders[ name ] = value;
		}
		const send = async range => {
			const requestHeaders = { ...regionHeaders };
			if ( range !== undefined ) requestHeaders.Range = range;
			try {
				const request = {
					type: 'region.get', regionMethod: method, regionPath: url.pathname,
					regionQuery: url.search.slice( 1 ), regionHeaders: requestHeaders,
				};
				if ( typeof diagnosticAssetId === 'string' && /^sha256:[0-9a-f]{64}$/.test( diagnosticAssetId ) ) request.diagnosticAssetId = diagnosticAssetId;
				const reply = await this.#request( request, {
					signal, directOnly: this.gatewayDataPolicy === 'control-only', workId: diagnosticWork,
					validateResponse: response => validateDynamicRegionReply( response, this.worldId ),
				} );
				const responseHeaders = reply?.regionHeaders === undefined ? {} : reply.regionHeaders;
				const body = decodeBase64( reply.regionBody );
				this.connectionDiagnostics.recordTransfer( 'worldd', body.byteLength );
				return new Response( [ 204, 304 ].includes( reply.regionStatus ) ? null : body, { status: reply.regionStatus, headers: responseHeaders } );
			} catch ( error ) {
				if ( ! signal?.aborted ) this.connectionDiagnostics.recordTransferFailure( 'worldd', error );
				throw error;
			}
		};
		const rangeValue = regionHeaders.Range;
		if ( method !== 'GET' || rangeValue && ! /^bytes=\d+-\d+$/.test( rangeValue ) ) return send();
		if ( rangeValue ) {
			const [ requestedStart, requestedEnd ] = rangeValue.slice( 6 ).split( '-' ).map( Number );
			invariant( Number.isSafeInteger( requestedStart ) && requestedStart >= 0 && Number.isSafeInteger( requestedEnd ) && requestedEnd >= requestedStart && requestedEnd - requestedStart + 1 <= MAX_REGION_PROVIDER_ASSET_BYTES, 'Dynamic region byte range exceeds the supported size' );
			if ( requestedEnd - requestedStart + 1 <= 512 * 1024 ) return send();
			let totalLength = null, etag = null, contentType = '';
			const body = new Uint8Array( requestedEnd - requestedStart + 1 );
			for ( let offset = requestedStart; offset <= requestedEnd; ) {
				const end = Math.min( requestedEnd, offset + 512 * 1024 - 1 );
				const response = await send( `bytes=${offset}-${end}` );
				const contentRange = response.headers.get( 'Content-Range' )?.match( /^bytes (\d+)-(\d+)\/(\d+)$/ );
				const responseETag = response.headers.get( 'ETag' ) || '';
				const bytes = new Uint8Array( await response.arrayBuffer() );
				const responseTotalLength = Number( contentRange?.[ 3 ] );
				if ( response.status !== 206 || ! contentRange || Number( contentRange[ 1 ] ) !== offset || Number( contentRange[ 2 ] ) !== end || bytes.byteLength !== end - offset + 1 || ! Number.isSafeInteger( responseTotalLength ) || responseTotalLength > MAX_REGION_PROVIDER_ASSET_BYTES || totalLength !== null && responseTotalLength !== totalLength || etag !== null && responseETag !== etag ) throw new Error( 'Dynamic region range response changed during transfer' );
				totalLength = responseTotalLength;
				etag = responseETag;
				contentType = response.headers.get( 'Content-Type' ) || contentType;
				body.set( bytes, offset - requestedStart );
				offset = end + 1;
			}
			return new Response( body, { status: 206, headers: { 'Accept-Ranges': 'bytes', 'Content-Length': String( body.byteLength ), 'Content-Range': `bytes ${requestedStart}-${requestedEnd}/${totalLength}`, 'Content-Type': contentType, ETag: etag } } );
		}
		const probe = await send( 'bytes=0-0' );
		if ( probe.status !== 206 ) return probe;
		const initialRange = probe.headers.get( 'Content-Range' )?.match( /^bytes 0-0\/(\d+)$/ );
		const totalLength = initialRange ? Number( initialRange[ 1 ] ) : NaN;
		if ( ! Number.isSafeInteger( totalLength ) || totalLength < 1 || totalLength > MAX_REGION_PROVIDER_ASSET_BYTES ) throw new Error( 'Dynamic region asset size is outside the supported range' );
		const etag = probe.headers.get( 'ETag' ) || '';
		const contentType = probe.headers.get( 'Content-Type' ) || '';
		const body = new Uint8Array( totalLength );
		const probeBytes = new Uint8Array( await probe.arrayBuffer() );
		if ( probeBytes.byteLength !== 1 ) throw new Error( 'Dynamic region asset probe returned an invalid byte count' );
		body[ 0 ] = probeBytes[ 0 ];
		for ( let offset = 1; offset < totalLength; offset += 512 * 1024 ) {
			const end = Math.min( totalLength - 1, offset + 512 * 1024 - 1 );
			const response = await send( `bytes=${offset}-${end}` );
			const contentRange = response.headers.get( 'Content-Range' )?.match( /^bytes (\d+)-(\d+)\/(\d+)$/ );
			const bytes = new Uint8Array( await response.arrayBuffer() );
			if ( response.status !== 206 || ! contentRange || Number( contentRange[ 1 ] ) !== offset || Number( contentRange[ 2 ] ) !== end || Number( contentRange[ 3 ] ) !== totalLength || bytes.byteLength !== end - offset + 1 || response.headers.get( 'ETag' ) !== etag ) throw new Error( 'Dynamic region asset changed or returned an invalid byte range' );
			body.set( bytes, offset );
		}
		return new Response( body, { status: 200, headers: { 'Accept-Ranges': 'bytes', 'Content-Length': String( totalLength ), 'Content-Type': contentType, ETag: etag } } );
	}

	#requestSocket( socket, message, signal ) {
		const requestId = message.requestId;
		return new Promise( ( resolve, reject ) => {
			const cleanup = () => { clearTimeout( timeout ); signal?.removeEventListener( 'abort', abort ); };
			const timeout = setTimeout( () => { this.pending.delete( requestId ); cleanup(); reject( new Error( 'World request timed out' ) ); }, 30000 );
			const abort = () => { clearTimeout( timeout ); this.pending.delete( requestId ); cleanup(); reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) ); };
			this.pending.set( requestId, { resolve: ( value ) => { cleanup(); resolve( value ); }, reject: ( error ) => { cleanup(); reject( error ); }, timeout } );
			signal?.addEventListener( 'abort', abort, { once: true } );
			try {
				const serialized = JSON.stringify( message );
				socket.send( serialized );
				this.#recordSerializedMessage( 'websocket', 'sent', new TextEncoder().encode( serialized ).byteLength );
			}
			catch ( error ) { clearTimeout( timeout ); this.pending.delete( requestId ); reject( error ); }
		} );
	}

	async #openRTC( socket, signal ) {
		if ( this.rtcAttempted ) throw new Error( 'Direct WebRTC was already attempted for this connection' );
		this.rtcAttempted = true;
		throwIfAborted( signal );
		const peer = new globalThis.RTCPeerConnection( { iceServers: this.iceServers } );
		this.#recordRTCState( peer );
		const channel = peer.createDataChannel( WORLD_PROTOCOL_NAMESPACE, { ordered: true } );
		this.rtcPeerConnection = peer;
		this.rtcChannel = channel;
		const trickledCandidates = [];
		const sentCandidates = new Set();
		let initialOfferCandidates = new Set();
		let remoteDescriptionReady = false;
		const sendCandidate = ( candidate ) => {
			if ( ! this.rendezvous || ! candidate?.candidate || sentCandidates.has( candidate.candidate ) ) return;
			if ( initialOfferCandidates.has( candidate.candidate ) ) return;
			if ( candidate.candidate.length > 8 * 1024 || sentCandidates.size >= 64 || socket.readyState !== WebSocket.OPEN ) return;
			sentCandidates.add( candidate.candidate );
			try {
				const message = JSON.stringify( { type: 'webrtc.candidate', signalSessionId: this.signalSessionId, candidate: candidate.toJSON?.() || candidate } );
				socket.send( message );
				this.#recordSerializedMessage( 'websocket', 'sent', new TextEncoder().encode( message ).byteLength );
			} catch ( error ) { console.warn( 'Could not trickle a WebRTC ICE candidate', error ); }
		};
		peer.addEventListener( 'icecandidate', ( event ) => {
			if ( ! event.candidate ) return;
			const candidate = event.candidate.toJSON?.() || event.candidate;
			if ( candidate.candidate?.length > 8 * 1024 ) return;
			if ( ! remoteDescriptionReady ) {
				if ( trickledCandidates.length < 64 ) trickledCandidates.push( candidate );
			}
			else sendCandidate( candidate );
		} );
		channel.addEventListener( 'message', async ( event ) => {
			let response;
			try {
				const data = typeof event.data === 'string' ? event.data : event.data instanceof ArrayBuffer ? new TextDecoder().decode( event.data ) : event.data instanceof Blob ? await event.data.text() : null;
				if ( data === null ) throw new Error( 'Unsupported world data channel message' );
				this.#recordSerializedMessage( 'webrtc', 'received', new TextEncoder().encode( data ).byteLength );
				response = JSON.parse( data );
			} catch { this.#failRTCPending( new Error( 'Invalid response from world data channel' ) ); return; }
			const pending = this.rtcPending.get( response.requestId );
			if ( ! pending ) return;
			const rejectPending = error => {
				this.rtcPending.delete( response.requestId );
				clearTimeout( pending.timeout );
				pending.reject( error );
			};
			const resolvePending = value => {
				this.rtcPending.delete( response.requestId );
				clearTimeout( pending.timeout );
				pending.resolve( value );
			};
			if ( response.worldId !== this.worldId ) { rejectPending( new Error( 'World data channel response mismatch' ) ); return; }
			if ( response.type === 'region.response.chunk' ) {
				const assembly = pending.regionResponse;
				const expectedLength = assembly && Math.min( assembly.chunkSize, assembly.bodyLength - assembly.chunks.length * assembly.chunkSize );
				if ( ! assembly || response.regionChunkIndex !== assembly.chunks.length || typeof response.regionBodyChunk !== 'string' || response.regionBodyChunk.length !== expectedLength ) {
					rejectPending( new Error( 'Invalid WebRTC region response chunk sequence' ) );
					return;
				}
				assembly.chunks.push( response.regionBodyChunk );
				if ( assembly.chunks.length === assembly.chunkCount ) {
					const complete = { ...assembly.response, regionBody: assembly.chunks.join( '' ) };
					if ( complete.regionBody.length !== assembly.bodyLength ) rejectPending( new Error( 'Incomplete WebRTC region response body' ) );
					else resolvePending( complete );
				}
				return;
			}
			if ( response.type === 'region.response' && response.regionBodyLength !== undefined ) {
				const bodyLength = response.regionBodyLength, chunkCount = response.regionBodyChunks, chunkSize = response.regionBodyChunkSize;
				if ( pending.regionResponse || ( response.regionBody !== undefined && response.regionBody !== '' ) || ! Number.isSafeInteger( bodyLength ) || bodyLength < 1 || bodyLength > MAX_WEBRTC_REGION_RESPONSE_BASE64_CHARS
					|| ! Number.isSafeInteger( chunkCount ) || chunkCount < 1 || chunkCount > 2048
					|| ! Number.isSafeInteger( chunkSize ) || chunkSize < 4 || chunkSize > MAX_WEBRTC_REGION_RESPONSE_CHUNK_CHARS || chunkSize % 4
					|| chunkCount !== Math.ceil( bodyLength / chunkSize ) ) {
					rejectPending( new Error( 'Invalid WebRTC region response chunk metadata' ) );
					return;
				}
				pending.regionResponse = { response, bodyLength, chunkCount, chunkSize, chunks: [] };
				return;
			}
			if ( response.type === 'error' ) rejectPending( worldResponseError( response ) );
			else resolvePending( response );
		} );
		channel.addEventListener( 'close', () => this.#closeRTC( new Error( 'Direct WebRTC data channel closed' ) ), { once: true } );
		peer.addEventListener( 'connectionstatechange', () => {
			this.#recordRTCState( peer );
			if ( peer.connectionState === 'connected' || peer.connectionState === 'failed' || peer.connectionState === 'closed' ) this.#recordRTCStats( peer );
			if ( peer.connectionState === 'failed' || peer.connectionState === 'closed' ) this.#closeRTC( new Error( 'Direct WebRTC connection closed' ) );
		} );
		peer.addEventListener( 'iceconnectionstatechange', () => {
			this.#recordRTCState( peer );
			if ( [ 'connected', 'completed', 'failed', 'disconnected' ].includes( peer.iceConnectionState ) ) this.#recordRTCStats( peer );
		} );
		peer.addEventListener( 'icegatheringstatechange', () => this.#recordRTCState( peer ) );
		try {
			const offer = await peer.createOffer();
			await peer.setLocalDescription( offer );
			await waitForICEGathering( peer, signal );
			invariant( peer.localDescription?.sdp && peer.localDescription.sdp.length <= 64 * 1024, 'WebRTC offer is invalid or too large' );
			initialOfferCandidates = new Set( [ ...peer.localDescription.sdp.matchAll( /^a=(candidate:[^\r\n]*)/gm ) ].map( ( match ) => match[ 1 ] ) );
			const response = await this.#requestSocket( socket, { type: 'webrtc.offer', sdp: peer.localDescription.sdp, requestId: `webrtc-${globalThis.crypto?.randomUUID?.() || Date.now()}`, ...( this.rendezvous ? { signalSessionId: this.signalSessionId } : {} ) }, signal );
			invariant( response.type === 'webrtc.answer' && response.worldId === this.worldId && typeof response.sdp === 'string' && response.sdp.length <= 64 * 1024, 'World gateway returned an invalid WebRTC answer' );
			await peer.setRemoteDescription( { type: 'answer', sdp: response.sdp } );
			remoteDescriptionReady = true;
			for ( const candidate of trickledCandidates ) sendCandidate( candidate );
			trickledCandidates.length = 0;
			await waitForDataChannel(channel, signal);
			return channel;
		} catch ( error ) {
			this.#closeRTC( error );
			throw error;
		}
	}

	#recordRTCState( peer ) {
		this.connectionDiagnostics.recordWebRTCState( {
			connectionState: peer.connectionState,
			iceConnectionState: peer.iceConnectionState,
			iceGatheringState: peer.iceGatheringState,
		} );
	}

	async #recordRTCStats( peer ) {
		if ( typeof peer?.getStats !== 'function' ) return;
		try {
			const stats = await peer.getStats();
			const entries = [ ...stats.values() ];
			let pair = entries.find( stat => stat.type === 'candidate-pair' && stat.selected === true ) || null;
			if ( ! pair ) {
				const selectedPairId = entries.find( stat => stat.type === 'transport' && stat.selectedCandidatePairId )?.selectedCandidatePairId;
				pair = selectedPairId ? stats.get( selectedPairId ) || null : null;
			}
			if ( ! pair ) pair = entries.find( stat => stat.type === 'candidate-pair' && stat.nominated === true && stat.state === 'succeeded' ) || null;
			if ( ! pair ) return;
			const local = stats.get( pair.localCandidateId );
			const remote = stats.get( pair.remoteCandidateId );
			this.connectionDiagnostics.recordWebRTCCandidatePair( {
				state: pair.state,
				localCandidateType: local?.candidateType,
				remoteCandidateType: remote?.candidateType,
				localProtocol: local?.protocol,
				remoteProtocol: remote?.protocol,
				relayProtocol: local?.relayProtocol || remote?.relayProtocol,
				currentRoundTripTime: pair.currentRoundTripTime,
			} );
		} catch { /* ICE stats are best effort and must never affect connection setup. */ }
	}

	#requestRTC( channel, message, signal ) {
		throwIfAborted( signal );
		if ( channel.readyState !== 'open' ) return Promise.reject( new Error( 'Direct WebRTC data channel is not open' ) );
		const requestId = message.requestId;
		return new Promise( ( resolve, reject ) => {
			const cleanup = () => { clearTimeout( timeout ); signal?.removeEventListener( 'abort', abort ); };
			const cancelServerRequest = () => {
				if ( message.type !== 'region.get' || channel.readyState !== 'open' ) return;
				try {
					const serialized = JSON.stringify( {
						type: 'region.cancel', worldId: this.worldId,
						requestId: `cancel-${globalThis.crypto?.randomUUID?.() || Date.now()}`,
						cancelRequestId: requestId,
					} );
					channel.send( serialized );
					this.#recordSerializedMessage( 'webrtc', 'sent', new TextEncoder().encode( serialized ).byteLength );
				} catch { /* The closed data channel cancels the request context. */ }
			};
			const timeout = setTimeout( () => { cancelServerRequest(); this.rtcPending.delete( requestId ); cleanup(); reject( new Error( 'World data channel request timed out' ) ); }, 30000 );
			const abort = () => { cancelServerRequest(); this.rtcPending.delete( requestId ); cleanup(); reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) ); };
			this.rtcPending.set( requestId, { resolve: ( value ) => { cleanup(); resolve( value ); }, reject: ( error ) => { cleanup(); reject( error ); }, timeout } );
			signal?.addEventListener( 'abort', abort, { once: true } );
			try {
				const serialized = JSON.stringify( message );
				channel.send( serialized );
				this.#recordSerializedMessage( 'webrtc', 'sent', new TextEncoder().encode( serialized ).byteLength );
			}
			catch ( error ) { this.rtcPending.delete( requestId ); cleanup(); reject( error ); }
		} );
	}

	#failRTCPending( error ) {
		for ( const pending of this.rtcPending.values() ) { clearTimeout( pending.timeout ); pending.reject( error ); }
		this.rtcPending.clear();
	}

	#closeRTC( reason = new Error( 'Direct WebRTC connection closed' ) ) {
		const peer = this.rtcPeerConnection;
		this.rtcPeerConnection = null;
		this.rtcChannel = null;
		this.#failRTCPending( reason );
		if ( peer && peer.connectionState !== 'closed' ) peer.close();
	}

	close() {
		this.pendingVisitorCacheUploads.clear();
		for ( const controller of this.assetUploads.values() ) controller.abort( new DOMException( 'World connector closed', 'AbortError' ) );
		if ( this.visitorCacheVisibilityHandler ) {
			globalThis.document?.removeEventListener( 'visibilitychange', this.visitorCacheVisibilityHandler );
			this.visitorCacheVisibilityHandler = null;
		}
		this.#closeRTC( new Error( 'World connector closed' ) );
		this.contentCapability = '';
		this.contentCapabilityExpiresAt = 0;
		this.socket?.close();
		this.webTransport?.close();
		this.socket = null;
		this.webTransport = null;
		this.webTransportFailed = false;
		this.rtcAttempted = false;
		this.iceServers = [];
	}
}

export function validateWorldObjects( objects, assets ) {
	invariant( Array.isArray( objects ) && objects.length <= 10000, 'World manifest has an invalid object list' );
	const ids = new Set();
	for ( const object of objects ) {
		invariant( object && Object.keys( object ).every( key => [ 'id', 'kind', 'label', 'assetId', 'priority', 'streamingBounds', 'transform', 'scale', 'collision', 'lods' ].includes( key ) ), 'World manifest contains an unsupported object field' );
		invariant( object && typeof object.id === 'string' && /^elsemesh-object:[\w.-]{1,128}$/.test( object.id ) && ! ids.has( object.id ), 'World manifest has an invalid or duplicate object ID' );
		ids.add( object.id );
		invariant( object?.priority === undefined || [ 'visible', 'nearby', 'background' ].includes( object.priority ), `World object ${object.id || '(unknown)'} has an invalid streaming priority` );
		if ( object?.streamingBounds !== undefined ) {
			const bounds = object.streamingBounds;
			invariant( bounds && validVector( bounds.center ) && bounds.center.every( ( value ) => Math.abs( value ) <= 10000 ) && Number.isFinite( bounds.radius ) && bounds.radius > 0 && bounds.radius <= 10000, `World object ${object.id || '(unknown)'} has invalid streaming bounds` );
			invariant( bounds.maxDistanceMeters === undefined || Number.isFinite( bounds.maxDistanceMeters ) && bounds.maxDistanceMeters > 0 && bounds.maxDistanceMeters <= 10000, `World object ${object.id || '(unknown)'} has an invalid maximum streaming distance` );
		}
		if ( object?.transform?.rotation !== undefined ) {
			const rotation = object.transform.rotation;
			invariant( Array.isArray( rotation ) && rotation.length === 4 && rotation.every( Number.isFinite ) && Math.abs( Math.hypot( ...rotation ) - 1 ) <= 1e-4 && object.collision?.enabled !== true, `World object ${object.id || '(unknown)'} has an invalid quaternion transform` );
		}
		validateObjectLODs( object, assets );
		const collision = object?.collision;
		if ( collision?.enabled !== true ) continue;
		const box = collision.shape === 'box' && validVector( collision.center ) && validVector( collision.halfExtents ) && collision.halfExtents.every( ( value ) => value > 0 && value <= 1000 ) && typeof collision.walkable === 'boolean' && typeof collision.solid === 'boolean';
		const heightfield = collision.shape === 'heightfield' && Number.isInteger( collision.columns ) && Number.isInteger( collision.rows ) && collision.columns >= 2 && collision.rows >= 2 && collision.columns <= 4097 && collision.rows <= 4097 && collision.columns * collision.rows <= 4194304 && collision.walkable === true && collision.solid === true;
		const compound = collision.shape === 'compound' && isValidWorldCollisionCompound( collision, object.scale || [ 1, 1, 1 ] );
		invariant( box || heightfield || compound, `World object ${object.id || '(unknown)'} has invalid collision bounds` );
	}
	return ids;
}

export function validateWorldPortals( portals = [], ids = new Set(), rules = {} ) {
	invariant( Array.isArray( portals ) && portals.length <= 1024, 'World manifest has an invalid portal list' );
	for ( const portal of portals ) {
		invariant( portal && typeof portal.id === 'string' && /^elsemesh-portal:[\w.-]{1,128}$/.test( portal.id ) && ! ids.has( portal.id ), 'World manifest has an invalid or duplicate portal ID' );
		invariant( isWorldID( portal.destinationWorldId ) && ( portal.destinationPeerId === undefined || typeof portal.destinationPeerId === 'string' && /^[A-Za-z0-9]{20,256}$/.test( portal.destinationPeerId ) ), `Portal ${portal.id} has an invalid destination` );
		validatePortalRouteContract( portal );
		invariant( portal.destinationGateway === undefined || validWorldGateway( portal.destinationGateway ), `Portal ${portal.id} has an invalid destination gateway` );
		invariant( portal.visual === undefined || [ 'timber', 'stone', 'metal' ].includes( portal.visual ), `Portal ${portal.id} has an unsupported visual style` );
		for ( const transform of [ portal.entry, portal.exit ] ) {
			invariant( transform && validVector( transform.position ) && transform.position.every( ( value ) => Math.abs( value ) <= 1e6 ) && Number.isFinite( transform.yaw ) && Math.abs( transform.yaw ) <= 360 && transform.rotation === undefined, `Portal ${portal.id} has an invalid transform` );
		}
		invariant( typeof portal.openView === 'boolean' && typeof portal.enabled === 'boolean', `Portal ${portal.id} has invalid flags` );
		if ( portal.back !== undefined ) {
			invariant( rules.requiredFeatures?.includes( 'elsemesh.portal-two-sided/1' ), 'Portal back requires elsemesh.portal-two-sided/1' );
			validatePortalBack( portal.back, validWorldGateway );
		}
		ids.add( portal.id );
	}
	return ids;
}

export function validateWorldComponents( components = [], rules, ids = new Set(), assets = [] ) {
	invariant( Array.isArray( components ) && components.length <= 128, 'World manifest has an invalid component list' );
	const assetRefs = new Map( assets.map( asset => [ asset.id, asset ] ) );
	for ( const component of components ) {
		invariant( component && typeof component === 'object' && ! Array.isArray( component ) && Object.keys( component ).every( key => [ 'id', 'type', 'priority', 'streamingBounds', 'assets', 'data' ].includes( key ) ) && typeof component.id === 'string' && /^elsemesh-component:[\w.-]{1,128}$/.test( component.id ) && ! ids.has( component.id ) && typeof component.type === 'string' && /^elsemesh\.[a-z0-9.-]+\/\d+$/.test( component.type ) && ( component.priority === undefined || [ 'visible', 'nearby', 'background' ].includes( component.priority ) ) && Array.isArray( component.assets ) && component.assets.length <= 256 && component.data && typeof component.data === 'object' && ! Array.isArray( component.data ) && Object.keys( component.data ).every( key => ! [ 'id', 'type', 'priority', 'streamingBounds', 'assets', 'data' ].includes( key ) ) && JSON.stringify( component.data ).length <= 64 * 1024, 'World manifest contains an invalid or duplicate component envelope' );
		if ( component.streamingBounds !== undefined ) invariant( validComponentStreamingBounds( component.streamingBounds ), `World component ${component.id} has invalid streaming bounds` );
		invariant( rules.requiredFeatures?.includes( component.type ), `World component ${component.type} is missing from requiredFeatures` );
		const componentAssetIDs = new Set();
		for ( const reference of component.assets ) {
			invariant( reference && typeof reference === 'object' && ! Array.isArray( reference ) && Object.keys( reference ).length === 2 && Object.keys( reference ).every( key => [ 'assetId', 'kind' ].includes( key ) ) && /^sha256:[0-9a-f]{64}$/.test( reference.assetId || '' ) && typeof reference.kind === 'string' && /^[a-z0-9][a-z0-9./-]{0,63}$/.test( reference.kind ) && ! componentAssetIDs.has( reference.assetId ), `World component ${component.id} has an invalid asset declaration` );
			const asset = assetRefs.get( reference.assetId );
			invariant( asset?.kind === reference.kind && asset.priority === ( component.priority || 'visible' ) && asset.bytes > 0, `World component ${component.id} has an invalid component asset reference` );
			componentAssetIDs.add( reference.assetId );
		}
		ids.add( component.id );
	}
	return ids;
}

function validComponentStreamingBounds( bounds ) {
	return bounds && typeof bounds === 'object' && ! Array.isArray( bounds ) && Object.keys( bounds ).every( ( key ) => [ 'center', 'radius', 'maxDistanceMeters' ].includes( key ) ) && validVector( bounds.center ) && bounds.center.every( ( value ) => Math.abs( value ) <= 10000 ) && Number.isFinite( bounds.radius ) && bounds.radius > 0 && bounds.radius <= 10000 && ( bounds.maxDistanceMeters === undefined || Number.isFinite( bounds.maxDistanceMeters ) && bounds.maxDistanceMeters > 0 && bounds.maxDistanceMeters <= 10000 );
}

function validWorldGateway( value ) {
	if ( typeof value !== 'string' ) return false;
	try {
		const gateway = new URL( value );
		return [ 'https:', 'wss:' ].includes( gateway.protocol ) && ! gateway.username && ! gateway.password && ( gateway.pathname === '' || gateway.pathname === '/' ) && ! gateway.search && ! gateway.hash;
	} catch {
		return false;
	}
}

export function validateWorldHosts( hosts = [] ) {
	invariant( Array.isArray( hosts ) && hosts.length <= 256, 'World manifest has an invalid host grant list' );
	const peerIDs = new Set();
	const failoverWindows = [];
	for ( const grant of hosts ) {
		invariant( grant && typeof grant.peerId === 'string' && /^[A-Za-z0-9]{20,256}$/.test( grant.peerId ) && ! peerIDs.has( grant.peerId ) && Number.isSafeInteger( grant.epoch ) && grant.epoch > 0 && Number.isSafeInteger( grant.expiresAt ) && grant.expiresAt > 0 && Array.isArray( grant.scopes ) && grant.scopes.length > 0 && grant.scopes.length <= 2 && new Set( grant.scopes ).size === grant.scopes.length && grant.scopes.every( ( scope ) => scope === 'content-cache' || scope === 'failover-authority' ), 'World manifest contains an invalid host grant' );
		const failover = grant.scopes.includes( 'failover-authority' );
		invariant( failover ? Number.isSafeInteger( grant.failoverAfter ) && grant.failoverAfter > 0 && Number.isSafeInteger( grant.failoverSeconds ) && grant.failoverSeconds >= 1 && grant.failoverSeconds <= 3600 && grant.failoverAfter <= grant.expiresAt - grant.failoverSeconds : grant.failoverAfter === undefined && grant.failoverSeconds === undefined, 'World manifest contains an invalid host grant failover window' );
		if ( failover ) failoverWindows.push( [ grant.failoverAfter, grant.failoverAfter + grant.failoverSeconds ] );
		peerIDs.add( grant.peerId );
	}
	for ( let i = 0; i < failoverWindows.length; i ++ ) for ( let j = i + 1; j < failoverWindows.length; j ++ ) invariant( failoverWindows[ i ][ 0 ] >= failoverWindows[ j ][ 1 ] || failoverWindows[ j ][ 0 ] >= failoverWindows[ i ][ 1 ], 'World manifest contains overlapping host grant failover windows' );
}

function validVector( value ) {
	return Array.isArray( value ) && value.length === 3 && value.every( ( item ) => Number.isFinite( item ) && Math.abs( item ) <= 1e6 );
}

function validSecureOrigin( value ) {
	try {
		const url = new URL( value );
		return url.protocol === 'https:' && ! url.username && ! url.password && ( url.pathname === '' || url.pathname === '/' ) && ! url.search && ! url.hash;
	} catch {
		return false;
	}
}

function validSecureGateway( value ) {
	try {
		const url = new URL( value );
		return [ 'https:', 'wss:' ].includes( url.protocol ) && ! url.username && ! url.password && ( url.pathname === '' || url.pathname === '/' ) && ! url.search && ! url.hash;
	} catch {
		return false;
	}
}

export function validZeroTierGateway( value ) {
	try {
		const gateway = new URL( value );
		if ( gateway.protocol !== 'http:' || gateway.username || gateway.password || ! [ '', '/' ].includes( gateway.pathname ) || gateway.search || gateway.hash ) return false;
		const port = gateway.port ? Number( gateway.port ) : 80;
		if ( ! Number.isInteger( port ) || port < 1 || port > 65535 ) return false;
		const hostname = gateway.hostname.replace( /^\[|\]$/g, '' ).toLowerCase();
		const ipv4 = hostname.split( '.' ).map( Number );
		return ipv4.length === 4 && ipv4.every( ( octet ) => Number.isInteger( octet ) && octet >= 0 && octet <= 255 ) && ipv4[ 0 ] === 172 && ipv4[ 1 ] === 22;
	} catch {
		return false;
	}
}

export function validGatewayForCurrentPage( value ) {
	if ( validSecureGateway( value ) ) return true;
	try {
		const gateway = new URL( value );
		const page = globalThis.location && new URL( globalThis.location.href );
		const loopback = ( hostname ) => [ 'localhost', '127.0.0.1', '::1', '[::1]' ].includes( hostname );
		return [ 'http:', 'ws:' ].includes( gateway.protocol ) && loopback( gateway.hostname ) && ( ! page || page.protocol === 'http:' && loopback( page.hostname ) );
	} catch {
		return false;
	}
}

function waitForAssetDownload( pending, signal ) {
	if ( signal?.aborted ) return Promise.reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
	pending.waiters ++;
	return new Promise( ( resolve, reject ) => {
		let finished = false;
		const finish = ( callback, value ) => {
			if ( finished ) return;
			finished = true;
			signal?.removeEventListener( 'abort', abort );
			pending.waiters --;
			if ( pending.waiters === 0 && ! pending.settled ) pending.controller.abort( new DOMException( 'No asset consumers remain', 'AbortError' ) );
			callback( value );
		};
		const abort = () => finish( reject, signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
		signal?.addEventListener( 'abort', abort, { once: true } );
		pending.promise.then( ( bytes ) => finish( resolve, bytes ), ( error ) => finish( reject, error ) );
	} );
}

async function requestWebTransport( session, message, signal, recordMessage ) {
	if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
	const stream = await session.createBidirectionalStream();
	await writeJSONStream( stream.writable, message, signal, recordMessage );
	const response = await withTimeout( readJSONStream( stream.readable, signal, recordMessage ), 30000, 'World request timed out', signal );
	if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
	if ( response.type === 'error' ) {
		throw worldResponseError( response );
	}
	invariant( response.requestId === message.requestId, 'World response does not match its request' );
	return response;
}

export function worldResponseError( response ) {
	const code = response.code || response.error;
	const message = code === 'invite_invalid' ? 'This invite is invalid or expired.'
		: code === 'invite_auth_required' ? 'Authenticate with this invite before the world can send its manifest or package content.'
		: code === 'visitor_identity_required' ? 'This invite can download its package while valid, but entering the game requires a saved browser key or a linked sign-in.'
		: response.error || response.code || 'World request failed';
	const error = new Error( message );
	error.gatewayResponse = true;
	if ( typeof code === 'string' ) error.code = code === 'invite_invalid' ? 'INVITE_INVALID' : code;
	return error;
}

async function writeJSONStream( writable, value, signal, recordMessage ) {
	if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
	const writer = writable.getWriter();
	const bytes = new TextEncoder().encode( JSON.stringify( value ) );
	const abort = () => { writer.abort( signal.reason ).catch( () => {} ); };
	signal?.addEventListener( 'abort', abort, { once: true } );
	try {
		await writer.write( bytes );
		recordMessage?.( 'sent', bytes.byteLength );
		if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
		await writer.close();
	} finally {
		signal?.removeEventListener( 'abort', abort );
		writer.releaseLock();
	}
}

async function readJSONStream( readable, signal, recordMessage ) {
	if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
	const reader = readable.getReader();
	const chunks = [];
	let length = 0;
	const abort = () => { reader.cancel( signal.reason ).catch( () => {} ); };
	signal?.addEventListener( 'abort', abort, { once: true } );
	try {
		if ( signal?.aborted ) abort();
		for (;;) {
			const { value, done } = await reader.read();
			if ( done ) break;
			length += value.byteLength;
			invariant( length <= 384 * 1024, 'World gateway response exceeds the size limit' );
			chunks.push( value );
		}
		if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
	} finally {
		signal?.removeEventListener( 'abort', abort );
		reader.releaseLock();
	}
	const bytes = new Uint8Array( length );
	let offset = 0;
	for ( const chunk of chunks ) { bytes.set( chunk, offset ); offset += chunk.byteLength; }
	recordMessage?.( 'received', length );
	return JSON.parse( new TextDecoder().decode( bytes ) );
}

function withTimeout( promise, milliseconds, message, signal ) {
	if ( signal?.aborted ) return Promise.reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
	return new Promise( ( resolve, reject ) => {
		const cleanup = () => { clearTimeout( timeout ); signal?.removeEventListener( 'abort', abort ); };
		const timeout = setTimeout( () => { cleanup(); reject( new Error( message ) ); }, milliseconds );
		const abort = () => { cleanup(); reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) ); };
		signal?.addEventListener( 'abort', abort, { once: true } );
		Promise.resolve( promise ).then( ( value ) => { cleanup(); resolve( value ); }, ( error ) => { cleanup(); reject( error ); } );
	} );
}

function waitForICEGathering( peer, signal ) {
	if ( peer.iceGatheringState === 'complete' || hasPublicICECandidate( peer.localDescription?.sdp ) ) return Promise.resolve();
	if ( signal?.aborted ) return Promise.reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
	return new Promise( ( resolve, reject ) => {
		const cleanup = () => {
			clearTimeout( timeout );
			signal?.removeEventListener( 'abort', abort );
			peer.removeEventListener( 'icecandidate', onCandidate );
			peer.removeEventListener( 'icegatheringstatechange', onStateChange );
		};
		const finish = ( error = null ) => {
			cleanup();
			if ( error ) reject( error );
			else resolve();
		};
		const onCandidate = ( event ) => {
			if ( event.candidate?.type === 'srflx' || event.candidate?.type === 'relay' ) finish();
		};
		const onStateChange = () => {
			if ( peer.iceGatheringState === 'complete' ) finish();
		};
		const abort = () => finish( signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
		const timeout = setTimeout( () => finish( new Error( 'WebRTC ICE gathering produced no public candidate before timeout' ) ), 12000 );
		peer.addEventListener( 'icecandidate', onCandidate );
		peer.addEventListener( 'icegatheringstatechange', onStateChange );
		signal?.addEventListener( 'abort', abort, { once: true } );
		// Gathering may remain open after a usable server-reflexive or relay
		// candidate arrives. The rendezvous path sends one bounded SDP offer,
		// so use the first public candidate instead of waiting for trickle ICE
		// that this signaling protocol does not yet carry.
		onStateChange();
	} );
}

function hasPublicICECandidate( sdp = '' ) {
	return /^a=candidate:.*\btyp\s+(?:srflx|relay)\b/m.test( sdp );
}

function waitForDataChannel( channel, signal ) {
	if ( channel.readyState === 'open' ) return Promise.resolve();
	return waitForEvent( channel, 'open', () => channel.readyState === 'open', 15000, 'WebRTC data channel did not open', signal );
}

function waitForEvent( target, eventName, ready, timeoutMs, timeoutMessage, signal ) {
	if ( signal?.aborted ) return Promise.reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
	return new Promise( ( resolve, reject ) => {
		const cleanup = () => {
			clearTimeout( timeout );
			target.removeEventListener( eventName, changed );
			target.removeEventListener( 'close', closed );
			signal?.removeEventListener( 'abort', abort );
		};
		const finish = () => { cleanup(); resolve(); };
		const changed = () => { if ( ready() ) finish(); };
		const closed = () => { cleanup(); reject( new Error( 'WebRTC channel closed during setup' ) ); };
		const abort = () => { cleanup(); reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) ); };
		const timeout = setTimeout( () => { cleanup(); reject( new Error( timeoutMessage ) ); }, timeoutMs );
		target.addEventListener( eventName, changed );
		target.addEventListener( 'close', closed, { once: true } );
		signal?.addEventListener( 'abort', abort, { once: true } );
		changed();
	} );
}

function validateICEServers( servers ) {
	if ( ! Array.isArray( servers ) ) return [];
	const result = [];
	for ( const server of servers.slice( 0, 8 ) ) {
		const urls = Array.isArray( server?.urls ) ? server.urls : typeof server?.urls === 'string' ? [ server.urls ] : [];
		const valid = urls.filter( ( value ) => typeof value === 'string' && value.length <= 255 && /^(stun|stuns):[^\s]+$/i.test( value ) ).slice( 0, 8 );
		if ( valid.length ) result.push( { urls: valid } );
	}
	return result;
}

function waitWithAbort( promise, signal ) {
	if ( ! signal ) return promise;
	if ( signal.aborted ) return Promise.reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) );
	return new Promise( ( resolve, reject ) => {
		const cleanup = () => signal.removeEventListener( 'abort', abort );
		const abort = () => { cleanup(); reject( signal.reason || new DOMException( 'Aborted', 'AbortError' ) ); };
		signal.addEventListener( 'abort', abort, { once: true } );
		Promise.resolve( promise ).then( ( value ) => { cleanup(); resolve( value ); }, ( error ) => { cleanup(); reject( error ); } );
	} );
}

export async function verifySignedWorldManifest( document, { loadWorldProviders = null } = {} ) {
	await verifySignedDocument( document, 'elsemesh.world/1' );
	// Signed manifests are validated as authored. This pre-publication schema
	// contract has no portal-preview compatibility adapter.
	const manifest = document.payload;
	invariant( manifest.protocol === 'elsemesh.world/1' && isWorldID( manifest.worldId ) && manifest.ownerPeerId === document.signer, 'Signed world manifest identity is invalid' );
	const contentDelivery = manifest.contentDelivery ?? 'private';
	invariant( [ 'private', 'hybrid', 'public' ].includes( contentDelivery ), 'Signed world manifest has an invalid content delivery mode' );
	if ( manifest.cdnBaseURL !== undefined ) {
		let normalizedCDNBase;
		try { normalizedCDNBase = normalizeWorldAssetCDNBase( manifest.cdnBaseURL ); } catch { throw new Error( 'Signed world manifest has an invalid CDN base URL' ); }
		invariant( contentDelivery !== 'private' && normalizedCDNBase === manifest.cdnBaseURL, 'Signed private or non-canonical CDN base URL is invalid' );
	}
	if ( manifest.dynamicRegionProvider !== undefined ) {
		const provider = manifest.dynamicRegionProvider;
		invariant( provider && typeof provider === 'object' && ! Array.isArray( provider ) && provider.schema === 'elsemesh.dynamic-region-provider/1' && typeof provider.mapPath === 'string' && provider.mapPath.length <= 1024 && ! provider.mapPath.startsWith( '/' ) && ! provider.mapPath.includes( '\\' ) && provider.mapPath.split( '/' ).every( segment => segment && segment !== '.' && segment !== '..' && /^[A-Za-z0-9_.-]+$/.test( segment ) ), 'Signed dynamic region provider declaration is invalid' );
	}
	await loadWorldManifestProviders( manifest, loadWorldProviders );
	validateWorldRequirements( manifest );
	validateWorldAssets( manifest.assets, contentDelivery );
	validateWorldExperience( manifest.experience, manifest.assets ?? null );
	validateWorldSpawn( manifest.spawn );
	validateWorldEntryPoints( manifest.entryPoints, manifest.entryPointPrompt, manifest.entryPointActionLabel, manifest.avatarOptions );
	const entityIDs = validateWorldObjects( manifest.objects, manifest.assets );
	validateWorldPortals( manifest.portals, entityIDs, manifest.rules );
	validateWorldComponents( manifest.components, manifest.rules, entityIDs, manifest.assets );
	validateWorldHosts( manifest.hosts );
	invariant( Number.isSafeInteger( manifest.authorityEpoch ) && manifest.authorityEpoch > 0, 'Manifest authority epoch is outside the supported range' );
	return {
		...manifest,
		components: ( manifest.components || [] ).map( worldComponentRuntimeRecord ),
	};
}

export function validateWorldAssets( assets, contentDelivery = 'private' ) {
	invariant( Array.isArray( assets ) && assets.length <= 10000, 'World manifest has an invalid asset list' );
	invariant( [ 'private', 'hybrid', 'public' ].includes( contentDelivery ), 'World manifest has an invalid content delivery mode' );
	const seen = new Set();
	for ( const asset of assets ) {
		invariant( asset && typeof asset === 'object' && ! Array.isArray( asset )
			&& Object.keys( asset ).every( key => [ 'id', 'bytes', 'kind', 'priority', 'path', 'cdnURL' ].includes( key ) )
			&& /^sha256:[0-9a-f]{64}$/.test( asset.id || '' ) && ! seen.has( asset.id )
			&& Number.isSafeInteger( asset.bytes ) && asset.bytes >= 0 && asset.bytes <= MAX_ASSET_BYTES
			&& typeof asset.kind === 'string' && /^[a-z0-9][a-z0-9./-]{0,63}$/.test( asset.kind )
			&& [ 'visible', 'nearby', 'background' ].includes( asset.priority )
			&& ( asset.cdnURL === undefined || isValidWorldAssetCDNURL( asset.cdnURL, asset.id ) ), 'World manifest contains an invalid asset reference' );
		seen.add( asset.id );
		invariant( contentDelivery !== 'private' || asset.cdnURL === undefined, 'Private asset delivery cannot declare public CDN assets' );
		invariant( contentDelivery !== 'public' || asset.cdnURL !== undefined, 'Public CDN delivery requires a CDN URL for every asset' );
	}
	return assets;
}

function validateWorldAssetSelectionSnapshot( snapshot, manifest, currentVersion = 0 ) {
	invariant( snapshot && typeof snapshot === 'object' && ! Array.isArray( snapshot )
		&& Number.isSafeInteger( snapshot.version ) && snapshot.version > currentVersion
		&& snapshot.manifestVersion === manifest?.version
		&& Array.isArray( snapshot.assets ) && snapshot.assets.length <= 10000
		&& Array.isArray( snapshot.objectIds ) && snapshot.objectIds.length <= 10000
		&& Array.isArray( snapshot.componentIds ) && snapshot.componentIds.length <= 128,
	'Worldd returned an invalid static asset selection snapshot' );
	const assetIDs = new Set( ( manifest.assets || [] ).map( asset => asset.id ) );
	const objectIDs = new Set( ( manifest.objects || [] ).map( object => object.id ) );
	const componentIDs = new Set( ( manifest.components || [] ).map( component => component.id ) );
	const seenAssets = new Set();
	let previousAssetID = '';
	for ( const item of snapshot.assets ) {
		invariant( item && typeof item === 'object' && Object.keys( item ).every( key => [ 'assetId', 'importance' ].includes( key ) )
			&& assetIDs.has( item.assetId ) && ! seenAssets.has( item.assetId ) && item.assetId > previousAssetID
			&& [ 'visible', 'nearby', 'background' ].includes( item.importance ), 'Worldd returned an invalid selected asset reference' );
		seenAssets.add( item.assetId );
		previousAssetID = item.assetId;
	}
	const checkIDs = ( values, known, label ) => {
		let previous = '';
		for ( const id of values ) {
			invariant( typeof id === 'string' && known.has( id ) && id > previous, `Worldd returned an invalid selected ${label} ID` );
			previous = id;
		}
	};
	checkIDs( snapshot.objectIds, objectIDs, 'object' );
	checkIDs( snapshot.componentIds, componentIDs, 'component' );
	return snapshot;
}

function decodeBase64( value ) {
	const normalized = value.replace( /-/g, '+' ).replace( /_/g, '/' );
	const binary = atob( normalized + '='.repeat( ( 4 - normalized.length % 4 ) % 4 ) );
	return Uint8Array.from( binary, ( char ) => char.charCodeAt( 0 ) );
}

function encodeBase64( bytes ) {
	let binary = '';
	for ( const byte of bytes ) binary += String.fromCharCode( byte );
	return btoa( binary ).replace( /=+$/, '' );
}

function concatenate( parts, length ) {
	const bytes = new Uint8Array( length );
	let offset = 0;
	for ( const part of parts ) { bytes.set( part, offset ); offset += part.length; }
	return bytes;
}

function hex( bytes ) { return Array.from( new Uint8Array( bytes ), ( byte ) => byte.toString( 16 ).padStart( 2, '0' ) ).join( '' ); }
