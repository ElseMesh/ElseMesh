const ROUTES = new Set( [ 'invite-gateway', 'private-zerotier', 'signed-provider', 'directory-provider', 'rendezvous' ] );
const TRANSPORTS = new Set( [ 'webrtc', 'webtransport', 'websocket' ] );
const MESSAGE_DIRECTIONS = new Set( [ 'sent', 'received' ] );
const TRANSFER_SOURCES = new Set( [ 'cdn', 'worldd', 'peer' ] );
const LOCAL_NETWORK_STATES = new Set( [ 'prompt', 'granted', 'denied', 'declined', 'unavailable' ] );
const PRIVATE_ROUTE_PROBE_STATES = new Set( [ 'not-attempted', 'started', 'verified', 'blocked', 'failed', 'skipped' ] );
const FAILURE_REASONS = new Set( [
	'aborted', 'DIRECT_DATA_CHANNEL_REQUIRED', 'ICE_FAILED', 'WEBRTC_UNSUPPORTED', 'PUBLIC_PATH_UNAVAILABLE', 'WORLD_PUBLIC_PATH_UNAVAILABLE',
	'invite_auth_required', 'invite_invalid', 'INVITE_INVALID', 'visitor_identity_required', 'spawn_unavailable', 'spawn_outside_radius', 'invalid_spawn_candidates', 'presence_full', 'asset_not_selected', 'content_cache_not_authorized',
	'asset_not_in_manifest', 'invalid_asset_range', 'asset_unavailable', 'asset_offset_out_of_range', 'world_presence_required',
	'KTX2_WORKER_FAILED', 'KTX2_WORKER_TIMEOUT', 'KTX2_DECODE_FAILED', 'CDN_TIMEOUT',
	'dynamic_region_provider_unavailable', 'dynamic_region_response_not_object', 'dynamic_region_response_type_invalid',
	'dynamic_region_world_id_mismatch', 'dynamic_region_http_status_invalid', 'dynamic_region_headers_invalid',
	'dynamic_region_body_invalid', 'dynamic_region_body_encoding_invalid',
	'target_peer_unreachable', 'target_stream_unavailable', 'target_response_mismatch',
] );
const MAX_EVENTS = 64;
const MAX_ROUTE_ATTEMPTS = 16;
const MAX_WORK_RECORDS = 96;
const MAX_REQUEST_RECORDS = 128;
const MAX_ACTIVE_OPERATIONS = 32;
const MAX_WEBRTC_STATE_RECORDS = 24;
// Presence is a frequent heartbeat. Keeping every update in the bounded request
// ring would evict the content requests needed to diagnose a stalled load.
const REQUEST_TYPES = new Set( [ 'manifest.get', 'role-revocations.get', 'asset.get', 'region.get', 'invite.admit', 'portal.issue', 'portal.admit', 'visitor.challenge', 'presence.admit', 'peer-assets.asset.get' ] );
const WORK_STAGES = new Set( [ 'queued', 'fetching', 'preparing', 'installing', 'complete', 'failed' ] );
const STARTUP_PHASES = new Set( [
	'connecting', 'invite-admission', 'manifest', 'entry-selection', 'presence-admission', 'region-selection', 'asset-selection', 'asset-preload',
	'package-install', 'world-component-install', 'coarse-coverage', 'world-activation', 'ready', 'failed',
] );

function safeAssetID( value ) {
	return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test( value ) ? value : null;
}

function safeRequestID( value ) {
	return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test( value ) ? value : 'invalid';
}

function responseBytes( response ) {
	const encoded = response?.type === 'asset.chunk' ? response.chunk : response?.type === 'region.response' ? response.regionBody : null;
	if ( typeof encoded !== 'string' ) return null;
	const padding = encoded.endsWith( '==' ) ? 2 : encoded.endsWith( '=' ) ? 1 : 0;
	return Math.max( 0, Math.floor( encoded.length * 3 / 4 ) - padding );
}

export function connectionFailureReason( error ) {
	if ( error?.name === 'AbortError' ) return 'aborted';
	const candidate = error?.reason || error?.code;
	return FAILURE_REASONS.has( candidate ) ? candidate : 'request-failed';
}

export class ConnectionDiagnostics {
	constructor() {
		this.startedAt = performance.now();
		this.events = [];
		this.routeAttempts = [];
		this.nextRouteAttemptId = 1;
		this.selectedRoute = null;
		this.transport = null;
		this.gatewayDataPolicy = 'control-only';
		this.localNetworkAccessState = null;
		this.privateRouteProbeStatus = 'not-attempted';
		this.webRTCStates = [];
		this.webRTCCandidatePair = null;
		this.setupMs = null;
		this.payloadBytes = { cdn: 0, worldd: 0 };
		this.serializedMessageBytes = Object.fromEntries( [ ...TRANSPORTS ].map( transport => [ transport, { sent: 0, received: 0 } ] ) );
		this.transferFailures = { cdn: 0, worldd: 0 };
		this.nextWorkId = 1;
		this.activeWork = new Map();
		this.workHistory = [];
		this.pendingRequests = new Map();
		this.requestHistory = [];
		this.startupPhase = { name: 'connecting', startedAtMs: 0, updatedAtMs: 0 };
	}

	#event( event ) {
		this.events.push( { atMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) ), ...event } );
		if ( this.events.length > MAX_EVENTS ) this.events.splice( 0, this.events.length - MAX_EVENTS );
	}

	startAttempt( route ) {
		const safeRoute = ROUTES.has( route ) ? route : 'signed-provider';
		const startedAt = performance.now();
		const id = this.nextRouteAttemptId ++;
		this.routeAttempts.push( { id, route: safeRoute, result: 'started', elapsedMs: null } );
		if ( this.routeAttempts.length > MAX_ROUTE_ATTEMPTS ) this.routeAttempts.splice( 0, this.routeAttempts.length - MAX_ROUTE_ATTEMPTS );
		this.#event( { type: 'route-attempt', route: safeRoute, result: 'started' } );
		return { id, route: safeRoute, startedAt };
	}

	finishAttempt( attempt, { success, error, gatewayDataPolicy = 'control-only' } = {} ) {
		if ( ! attempt || ! ROUTES.has( attempt.route ) ) return;
		const result = success ? 'connected' : 'failed';
		const event = { type: 'route-attempt', route: attempt.route, result, elapsedMs: Math.round( Math.max( 0, performance.now() - attempt.startedAt ) ) };
		if ( ! success ) event.reason = connectionFailureReason( error );
		const summary = this.routeAttempts.find( candidate => candidate.id === attempt.id );
		if ( summary ) {
			summary.result = result;
			summary.elapsedMs = event.elapsedMs;
			if ( event.reason ) summary.reason = event.reason;
		}
		this.#event( event );
		if ( success ) {
			this.selectedRoute = attempt.route;
			this.gatewayDataPolicy = gatewayDataPolicy === 'world-data' ? 'world-data' : 'control-only';
			this.setupMs ??= Math.round( Math.max( 0, performance.now() - this.startedAt ) );
		}
	}

	recordTransport( transport ) {
		if ( ! TRANSPORTS.has( transport ) || this.transport === transport ) return;
		this.transport = transport;
		this.#event( { type: 'transport-selected', transport } );
	}

	recordTransportFailure( transport, error ) {
		if ( ! TRANSPORTS.has( transport ) ) return;
		this.#event( { type: 'transport-failed', transport, reason: connectionFailureReason( error ) } );
	}

	recordWebRTCState( { connectionState, iceConnectionState, iceGatheringState } = {} ) {
		const safeState = ( value, allowed ) => typeof value === 'string' && allowed.has( value ) ? value : null;
		const state = {
			atMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) ),
			connectionState: safeState( connectionState, new Set( [ 'new', 'connecting', 'connected', 'disconnected', 'failed', 'closed' ] ) ),
			iceConnectionState: safeState( iceConnectionState, new Set( [ 'new', 'checking', 'connected', 'completed', 'failed', 'disconnected', 'closed' ] ) ),
			iceGatheringState: safeState( iceGatheringState, new Set( [ 'new', 'gathering', 'complete' ] ) ),
		};
		if ( state.connectionState === null && state.iceConnectionState === null && state.iceGatheringState === null ) return;
		this.webRTCStates.push( state );
		if ( this.webRTCStates.length > MAX_WEBRTC_STATE_RECORDS ) this.webRTCStates.splice( 0, this.webRTCStates.length - MAX_WEBRTC_STATE_RECORDS );
		this.#event( { type: 'webrtc-state', connectionState: state.connectionState, iceConnectionState: state.iceConnectionState, iceGatheringState: state.iceGatheringState } );
	}

	recordWebRTCCandidatePair( pair = {} ) {
		const candidateTypes = new Set( [ 'host', 'srflx', 'prflx', 'relay' ] );
		const protocols = new Set( [ 'udp', 'tcp', 'ssltcp' ] );
		const relayProtocols = new Set( [ 'udp', 'tcp', 'tls' ] );
		const category = ( value, allowed ) => typeof value === 'string' && allowed.has( value.toLowerCase() ) ? value.toLowerCase() : null;
		const roundTripMs = Number.isFinite( pair.currentRoundTripTime ) && pair.currentRoundTripTime >= 0
			? Math.round( pair.currentRoundTripTime * 1000 ) : null;
		this.webRTCCandidatePair = {
			atMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) ),
			state: category( pair.state, new Set( [ 'waiting', 'in-progress', 'succeeded', 'failed' ] ) ),
			localCandidateType: category( pair.localCandidateType, candidateTypes ),
			remoteCandidateType: category( pair.remoteCandidateType, candidateTypes ),
			localProtocol: category( pair.localProtocol, protocols ),
			remoteProtocol: category( pair.remoteProtocol, protocols ),
			relayProtocol: category( pair.relayProtocol, relayProtocols ),
			currentRoundTripTimeMs: roundTripMs,
		};
		this.#event( { type: 'webrtc-candidate-pair', state: this.webRTCCandidatePair.state, localCandidateType: this.webRTCCandidatePair.localCandidateType, remoteCandidateType: this.webRTCCandidatePair.remoteCandidateType, localProtocol: this.webRTCCandidatePair.localProtocol, remoteProtocol: this.webRTCCandidatePair.remoteProtocol, relayProtocol: this.webRTCCandidatePair.relayProtocol, currentRoundTripTimeMs: roundTripMs } );
	}

	recordLocalNetworkAccess( state ) {
		if ( ! LOCAL_NETWORK_STATES.has( state ) ) return;
		this.localNetworkAccessState = state;
		this.#event( { type: 'local-network-access', state } );
	}

	recordPrivateRouteProbe( state ) {
		if ( ! PRIVATE_ROUTE_PROBE_STATES.has( state ) ) return;
		this.privateRouteProbeStatus = state;
		this.#event( { type: 'private-route-probe', state } );
	}

	recordTransfer( source, bytes ) {
		if ( ! TRANSFER_SOURCES.has( source ) || ! Number.isSafeInteger( bytes ) || bytes < 0 ) return;
		if ( ! Object.prototype.hasOwnProperty.call( this.payloadBytes, source ) ) this.payloadBytes[ source ] = 0;
		this.payloadBytes[ source ] += bytes;
		this.#event( { type: 'payload-transfer', source, bytes } );
	}

	recordSerializedMessage( transport, direction, bytes ) {
		if ( ! TRANSPORTS.has( transport ) || ! MESSAGE_DIRECTIONS.has( direction ) || ! Number.isSafeInteger( bytes ) || bytes < 0 ) return;
		this.serializedMessageBytes[ transport ][ direction ] += bytes;
		this.#event( { type: 'serialized-message', transport, direction, bytes } );
	}

	recordTransferFailure( source, error ) {
		if ( ! TRANSFER_SOURCES.has( source ) ) return;
		if ( ! Object.prototype.hasOwnProperty.call( this.transferFailures, source ) ) this.transferFailures[ source ] = 0;
		this.transferFailures[ source ] ++;
		this.#event( { type: 'transfer-failed', source, reason: connectionFailureReason( error ) } );
	}

	startWork( { kind, assetId = null, stage = 'queued', phase = null, expectedBytes = null } = {} ) {
		if ( kind !== 'startup-asset' || ! WORK_STAGES.has( stage ) ) return null;
		if ( this.activeWork.size >= MAX_ACTIVE_OPERATIONS ) this.activeWork.delete( this.activeWork.keys().next().value );
		const id = this.nextWorkId ++;
		const now = Math.round( Math.max( 0, performance.now() - this.startedAt ) );
		const work = {
			id, kind, assetId: safeAssetID( assetId ), stage,
			phase: typeof phase === 'string' && /^[a-z0-9-]{1,48}$/.test( phase ) ? phase : null,
			startedAtMs: now, updatedAtMs: now,
			expectedBytes: Number.isSafeInteger( expectedBytes ) && expectedBytes >= 0 ? expectedBytes : null,
		};
		this.activeWork.set( id, work );
		this.#recordWork( { type: 'work-started', ...work } );
		return id;
	}

	updateWork( id, stage, { bytes = null, phase = null } = {} ) {
		const work = this.activeWork.get( id );
		if ( ! work || ! WORK_STAGES.has( stage ) || stage === 'complete' || stage === 'failed' ) return;
		work.stage = stage;
		if ( typeof phase === 'string' && /^[a-z0-9-]{1,48}$/.test( phase ) ) work.phase = phase;
		work.updatedAtMs = Math.round( Math.max( 0, performance.now() - this.startedAt ) );
		if ( Number.isSafeInteger( bytes ) && bytes >= 0 ) work.bytes = bytes;
		this.#recordWork( { type: 'work-stage', id, kind: work.kind, assetId: work.assetId, stage, phase: work.phase, bytes: work.bytes ?? null } );
	}

	finishWork( id, { success, error, bytes = null } = {} ) {
		const work = this.activeWork.get( id );
		if ( ! work ) return;
		this.activeWork.delete( id );
		const stage = success ? 'complete' : 'failed';
		this.#recordWork( {
			type: 'work-finished', id, kind: work.kind, assetId: work.assetId, stage,
			elapsedMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) - work.startedAtMs ),
			bytes: Number.isSafeInteger( bytes ) && bytes >= 0 ? bytes : work.bytes ?? null,
			reason: success ? undefined : connectionFailureReason( error ),
		} );
	}

	setStartupPhase( name ) {
		if ( ! STARTUP_PHASES.has( name ) ) return;
		const now = Math.round( Math.max( 0, performance.now() - this.startedAt ) );
		if ( this.startupPhase?.name === name ) {
			this.startupPhase.updatedAtMs = now;
			return;
		}
		this.startupPhase = { name, startedAtMs: now, updatedAtMs: now };
		this.#event( { type: 'startup-phase', phase: name } );
	}

	#recordWork( record ) {
		this.workHistory.push( { atMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) ), ...record } );
		if ( this.workHistory.length > MAX_WORK_RECORDS ) this.workHistory.splice( 0, this.workHistory.length - MAX_WORK_RECORDS );
	}

	startRequest( { requestId, type, assetId = null, offset = null, length = null, workId = null } = {} ) {
		if ( ! REQUEST_TYPES.has( type ) ) return null;
		if ( this.pendingRequests.size >= MAX_ACTIVE_OPERATIONS ) this.pendingRequests.delete( this.pendingRequests.keys().next().value );
		const atMs = Math.round( Math.max( 0, performance.now() - this.startedAt ) );
		const record = {
			requestId: safeRequestID( requestId ), type, assetId: safeAssetID( assetId ), atMs,
			workId: Number.isSafeInteger( workId ) && workId > 0 ? workId : null,
			offset: Number.isSafeInteger( offset ) && offset >= 0 ? offset : null,
			length: Number.isSafeInteger( length ) && length >= 0 ? length : null,
		};
		this.pendingRequests.set( record.requestId, record );
		this.#recordRequest( { type: 'request-started', ...record } );
		return record.requestId;
	}

	finishRequest( requestId, { response = null, error = null } = {} ) {
		if ( ! requestId ) return;
		const pending = this.pendingRequests.get( requestId );
		if ( ! pending ) return;
		this.pendingRequests.delete( requestId );
		this.#recordRequest( {
			type: 'request-finished', requestId, requestType: pending.type, assetId: pending.assetId,
			atMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) ),
			elapsedMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) - pending.atMs ),
			workId: pending.workId,
			route: this.selectedRoute, transport: this.transport,
			responseType: typeof response?.type === 'string' && /^[a-z0-9.-]{1,64}$/.test( response.type ) ? response.type : null,
			responseBytes: responseBytes( response ), reason: error ? connectionFailureReason( error ) : null,
		} );
	}

	#recordRequest( record ) {
		this.requestHistory.push( record );
		if ( this.requestHistory.length > MAX_REQUEST_RECORDS ) this.requestHistory.splice( 0, this.requestHistory.length - MAX_REQUEST_RECORDS );
	}

	snapshot() {
		return {
			protocol: 'elsemesh.connection-diagnostics/6',
			elapsedMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) ),
			startupPhase: {
				...this.startupPhase,
				elapsedMs: Math.max( 0, Math.round( performance.now() - this.startedAt ) - this.startupPhase.startedAtMs ),
				idleMs: Math.max( 0, Math.round( performance.now() - this.startedAt ) - this.startupPhase.updatedAtMs ),
			},
			selected: this.selectedRoute ? {
				route: this.selectedRoute,
				transport: this.transport,
				gatewayDataPolicy: this.gatewayDataPolicy,
				setupMs: this.setupMs,
			} : null,
			routeAttempts: this.routeAttempts.map( ( { id, ...attempt } ) => ( { ...attempt } ) ),
			localNetworkAccessState: this.localNetworkAccessState,
			privateRouteProbeStatus: this.privateRouteProbeStatus,
			webRTC: {
				states: this.webRTCStates.map( state => ( { ...state } ) ),
				selectedCandidatePair: this.webRTCCandidatePair ? { ...this.webRTCCandidatePair } : null,
			},
			transfers: {
				payloadBytes: { ...this.payloadBytes },
				// These exact UTF-8 JSON message sizes include ElseMesh framing and
				// base64 expansion, but browser APIs do not expose lower-layer bytes.
				serializedMessageBytes: Object.fromEntries( Object.entries( this.serializedMessageBytes ).map( ( [ transport, directions ] ) => [ transport, { ...directions } ] ) ),
				failures: { ...this.transferFailures },
			},
			startupWork: {
				active: [ ...this.activeWork.values() ].map( work => ( { ...work, elapsedMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) - work.startedAtMs ), idleMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) - work.updatedAtMs ) } ) ),
				history: this.workHistory.map( record => ( { ...record } ) ),
			},
			requests: {
				pending: [ ...this.pendingRequests.values() ].map( request => ( { ...request, elapsedMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) - request.atMs ) } ) ),
				history: this.requestHistory.map( record => ( { ...record } ) ),
			},
			events: this.events.map( event => ( { ...event } ) ),
		};
	}
}
