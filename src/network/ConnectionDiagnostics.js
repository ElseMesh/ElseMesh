const ROUTES = new Set( [ 'invite-gateway', 'private-zerotier', 'signed-provider', 'directory-provider', 'rendezvous' ] );
const TRANSPORTS = new Set( [ 'webrtc', 'webtransport', 'websocket' ] );
const MESSAGE_DIRECTIONS = new Set( [ 'sent', 'received' ] );
const TRANSFER_SOURCES = new Set( [ 'cdn', 'worldd', 'peer' ] );
const LOCAL_NETWORK_STATES = new Set( [ 'prompt', 'granted', 'denied', 'declined', 'unavailable' ] );
const PRIVATE_ROUTE_PROBE_STATES = new Set( [ 'not-attempted', 'started', 'verified', 'blocked', 'failed', 'skipped' ] );
const FAILURE_REASONS = new Set( [ 'aborted', 'DIRECT_DATA_CHANNEL_REQUIRED', 'ICE_FAILED', 'WEBRTC_UNSUPPORTED', 'PUBLIC_PATH_UNAVAILABLE', 'WORLD_PUBLIC_PATH_UNAVAILABLE' ] );
const MAX_EVENTS = 64;
const MAX_ROUTE_ATTEMPTS = 16;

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
		this.setupMs = null;
		this.payloadBytes = { cdn: 0, worldd: 0 };
		this.serializedMessageBytes = Object.fromEntries( [ ...TRANSPORTS ].map( transport => [ transport, { sent: 0, received: 0 } ] ) );
		this.transferFailures = { cdn: 0, worldd: 0 };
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

	snapshot() {
		return {
			protocol: 'elsemesh.connection-diagnostics/3',
			elapsedMs: Math.round( Math.max( 0, performance.now() - this.startedAt ) ),
			selected: this.selectedRoute ? {
				route: this.selectedRoute,
				transport: this.transport,
				gatewayDataPolicy: this.gatewayDataPolicy,
				setupMs: this.setupMs,
			} : null,
			routeAttempts: this.routeAttempts.map( ( { id, ...attempt } ) => ( { ...attempt } ) ),
			localNetworkAccessState: this.localNetworkAccessState,
			privateRouteProbeStatus: this.privateRouteProbeStatus,
			transfers: {
				payloadBytes: { ...this.payloadBytes },
				// These exact UTF-8 JSON message sizes include ElseMesh framing and
				// base64 expansion, but browser APIs do not expose lower-layer bytes.
				serializedMessageBytes: Object.fromEntries( Object.entries( this.serializedMessageBytes ).map( ( [ transport, directions ] ) => [ transport, { ...directions } ] ) ),
				failures: { ...this.transferFailures },
			},
			events: this.events.map( event => ( { ...event } ) ),
		};
	}
}
