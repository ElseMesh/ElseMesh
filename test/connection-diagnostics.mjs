import assert from 'node:assert/strict';
import { ConnectionDiagnostics } from '../src/network/ConnectionDiagnostics.js';

const diagnostics = new ConnectionDiagnostics();
const admissionRequest = diagnostics.startRequest( { requestId: 'admit-request-1', type: 'invite.admit' } );
diagnostics.finishRequest( admissionRequest, { error: Object.assign( new Error( 'invite=do-not-export-me' ), { code: 'INVITE_INVALID' } ) } );
const failed = diagnostics.startAttempt( 'raw-hostname-and-invite-secret' );
diagnostics.finishAttempt( failed, { success: false, error: Object.assign( new Error( 'invite=do-not-export-me' ), { code: 'raw-secret-code' } ) } );
const selected = diagnostics.startAttempt( 'private-zerotier' );
diagnostics.recordTransport( 'webrtc' );
diagnostics.finishAttempt( selected, { success: true, gatewayDataPolicy: 'world-data' } );
diagnostics.recordTransfer( 'cdn', 1024 );
diagnostics.recordTransfer( 'worldd', 256 );
diagnostics.recordSerializedMessage( 'webrtc', 'sent', 1432 );
diagnostics.recordSerializedMessage( 'webrtc', 'received', 384 );
diagnostics.recordTransferFailure( 'cdn', new Error( 'Authorization: secret-token' ) );
diagnostics.recordLocalNetworkAccess( 'prompt' );
diagnostics.recordLocalNetworkAccess( 'sensitive-private-ip' );
diagnostics.recordPrivateRouteProbe( 'verified' );
diagnostics.recordPrivateRouteProbe( 'gateway.example' );
diagnostics.recordTransfer( 'raw-url', 9999 );
diagnostics.recordWebRTCState( { connectionState: 'connecting', iceConnectionState: 'checking', iceGatheringState: 'complete' } );
diagnostics.recordWebRTCState( { connectionState: '198.51.100.8', iceConnectionState: 'unknown-secret', iceGatheringState: 'gathering' } );
diagnostics.recordWebRTCCandidatePair( {
	state: 'succeeded', localCandidateType: 'host', remoteCandidateType: 'srflx', localProtocol: 'udp', remoteProtocol: 'udp',
	relayProtocol: 'raw-private-detail', currentRoundTripTime: 0.0426, localAddress: '192.0.2.10', remoteAddress: '203.0.113.20',
} );

const snapshot = diagnostics.snapshot();
assert.equal( snapshot.protocol, 'elsemesh.connection-diagnostics/6' );
assert.equal( snapshot.selected.route, 'private-zerotier' );
assert.equal( snapshot.selected.transport, 'webrtc' );
assert.equal( snapshot.selected.gatewayDataPolicy, 'world-data' );
assert.ok( snapshot.selected.setupMs >= 0 );
assert.deepEqual( snapshot.transfers.payloadBytes, { cdn: 1024, worldd: 256 } );
assert.deepEqual( snapshot.transfers.serializedMessageBytes.webrtc, { sent: 1432, received: 384 } );
assert.deepEqual( snapshot.transfers.serializedMessageBytes.websocket, { sent: 0, received: 0 } );
assert.deepEqual( snapshot.transfers.failures, { cdn: 1, worldd: 0 } );
assert.equal( snapshot.localNetworkAccessState, 'prompt', 'local-network permission outcome is included as a safe category' );
assert.equal( snapshot.privateRouteProbeStatus, 'verified', 'the signed private endpoint probe is reported as a safe category' );
assert.deepEqual( snapshot.webRTC.states[ 0 ], { atMs: snapshot.webRTC.states[ 0 ].atMs, connectionState: 'connecting', iceConnectionState: 'checking', iceGatheringState: 'complete' } );
assert.equal( snapshot.webRTC.states[ 1 ].connectionState, null, 'nonstandard connection-state data is omitted' );
assert.equal( snapshot.webRTC.states[ 1 ].iceConnectionState, null, 'nonstandard ICE-state data is omitted' );
assert.deepEqual( snapshot.webRTC.selectedCandidatePair, {
	atMs: snapshot.webRTC.selectedCandidatePair.atMs,
	state: 'succeeded', localCandidateType: 'host', remoteCandidateType: 'srflx',
	localProtocol: 'udp', remoteProtocol: 'udp', relayProtocol: null, currentRoundTripTimeMs: 43,
}, 'candidate diagnostics keep only transport categories and rounded timing, never network addresses' );
const admissionDiagnostic = snapshot.requests.history.find( request => request.type === 'request-finished' && request.requestType === 'invite.admit' );
assert.ok( admissionDiagnostic, 'invite admission request is included in client diagnostics' );
assert.equal( admissionDiagnostic.reason, 'INVITE_INVALID', 'invite admission failure keeps its safe category' );
assert.equal( snapshot.events[ 1 ].reason, 'request-failed' );

const heartbeatBounded = new ConnectionDiagnostics();
const timedCDNFailure = new ConnectionDiagnostics();
timedCDNFailure.recordTransferFailure( 'cdn', Object.assign( new Error( 'CDN request exceeded the client deadline' ), { code: 'CDN_TIMEOUT' } ) );
assert.equal( timedCDNFailure.snapshot().events[ 0 ].reason, 'CDN_TIMEOUT', 'a stalled CDN request keeps its safe timeout category in diagnostics' );
for ( let index = 0; index < 256; index ++ ) {
	const heartbeatRequest = heartbeatBounded.startRequest( { requestId: `presence-${ index }`, type: 'presence.update' } );
	assert.equal( heartbeatRequest, null, 'high-rate presence updates do not enter the bounded request history' );
	heartbeatBounded.finishRequest( heartbeatRequest, { response: { type: 'presence' } } );
}
const contentRequest = heartbeatBounded.startRequest( { requestId: 'content-after-heartbeats', type: 'region.get', assetId: `sha256:${'b'.repeat( 64 )}`, workId: 7 } );
heartbeatBounded.finishRequest( contentRequest, { response: { type: 'region.response', regionBody: 'YWJj' } } );
assert.ok( heartbeatBounded.snapshot().requests.history.some( request => request.requestType === 'region.get' && request.requestId === 'content-after-heartbeats' ), 'content request correlation survives sustained presence heartbeats' );
const ktx2Work = heartbeatBounded.startWork( { kind: 'startup-asset', assetId: `sha256:${'c'.repeat( 64 )}` } );
heartbeatBounded.finishWork( ktx2Work, { success: false, error: Object.assign( new Error( 'private decoder text' ), { code: 'KTX2_WORKER_TIMEOUT' } ) } );
assert.equal( heartbeatBounded.snapshot().startupWork.history.at( - 1 ).reason, 'KTX2_WORKER_TIMEOUT', 'KTX2 worker stalls retain their safe diagnostic category' );

const assetID = `sha256:${'a'.repeat( 64 )}`;
const work = diagnostics.startWork( { kind: 'startup-asset', assetId: assetID, stage: 'fetching', expectedBytes: 4096 } );
diagnostics.updateWork( work, 'preparing', { phase: 'progressive-assembly' } );
const requestId = 'c6508396-f351-4b72-a823-3534fd63c4ed';
const trackedRequest = diagnostics.startRequest( { requestId, type: 'asset.get', assetId: assetID, offset: 192, length: 192, workId: work } );
diagnostics.finishRequest( trackedRequest, { response: { type: 'asset.chunk', chunk: 'YWJj' } } );
const pendingRequest = diagnostics.startRequest( { requestId: '4f0531e8-c5ac-4f85-87bf-544e912563d4', type: 'region.get' } );
const activeState = diagnostics.snapshot();
diagnostics.setStartupPhase( 'asset-preload' );
const preloadStallState = diagnostics.snapshot();
assert.equal( preloadStallState.startupPhase.name, 'asset-preload', 'the report identifies the startup stage awaiting completion' );
assert.equal( preloadStallState.startupPhase.idleMs, 0, 'startup phase idle time starts at its latest checkpoint' );
diagnostics.setStartupPhase( 'entry-selection' );
assert.equal( diagnostics.snapshot().startupPhase.name, 'entry-selection', 'a browser waiting for a world entry or avatar choice has a distinct diagnostic phase' );
diagnostics.setStartupPhase( 'presence-admission' );
assert.equal( diagnostics.snapshot().startupPhase.name, 'presence-admission', 'a browser waiting for worldd presence admission has a distinct diagnostic phase' );
const finishedRequest = activeState.requests.history.find( request => request.requestId === requestId && request.type === 'request-finished' );
assert.equal( finishedRequest.requestId, requestId, 'the browser report carries the same request ID that worldd logs' );
assert.equal( finishedRequest.responseBytes, 3, 'completed request byte counts are included' );
assert.equal( finishedRequest.workId, work, 'asset requests link back to the startup work item' );
assert.equal( activeState.requests.pending[ 0 ].requestId, pendingRequest, 'a hung request remains visible in the report' );
assert.equal( activeState.startupWork.active[ 0 ].assetId, assetID, 'the currently loading immutable asset is identified' );
assert.equal( activeState.startupWork.active[ 0 ].phase, 'progressive-assembly', 'the stalled startup subphase is identified' );
diagnostics.finishWork( work, { success: false, error: Object.assign( new Error( 'private response text' ), { code: 'raw-secret-code' } ) } );
const redactedWork = JSON.stringify( diagnostics.snapshot().startupWork );
assert.equal( redactedWork.includes( 'private response text' ), false, 'startup diagnostics omit raw exception text' );
assert.equal( redactedWork.includes( 'raw-secret-code' ), false, 'startup diagnostics omit untrusted error codes' );
const exported = JSON.stringify( snapshot );
assert.equal( exported.includes( 'do-not-export-me' ), false, 'error messages must not enter the exported diagnostic' );
assert.equal( exported.includes( 'secret-token' ), false, 'credentials must not enter the exported diagnostic' );
assert.equal( exported.includes( 'raw-hostname' ), false, 'route names must be fixed redacted categories' );
assert.equal( exported.includes( 'gateway.example' ), false, 'private probe diagnostics never export endpoint details' );
assert.equal( exported.includes( '192.0.2.10' ), false, 'WebRTC candidate IP addresses are not exported' );
assert.equal( exported.includes( '203.0.113.20' ), false, 'remote WebRTC candidate IP addresses are not exported' );
assert.equal( exported.includes( 'raw-private-detail' ), false, 'unrecognized relay protocol metadata is omitted' );

for ( let index = 0; index < 100; index ++ ) diagnostics.recordTransportFailure( 'webtransport', new Error( 'opaque' ) );
const afterTraffic = diagnostics.snapshot();
assert.equal( afterTraffic.events.length, 64, 'diagnostic history is bounded' );
assert.deepEqual( afterTraffic.routeAttempts.map( attempt => [ attempt.route, attempt.result ] ), [
	[ 'signed-provider', 'failed' ],
	[ 'private-zerotier', 'connected' ],
], 'route summary survives when message events rotate out of the event ring' );
assert.equal( afterTraffic.routeAttempts[ 0 ].reason, 'request-failed', 'route summary retains only a safe failure category' );
for ( let index = 0; index < 20; index ++ ) {
	const attempt = diagnostics.startAttempt( index % 2 ? 'private-zerotier' : 'invite-gateway' );
	diagnostics.finishAttempt( attempt, { success: false } );
}
const boundedAttempts = diagnostics.snapshot().routeAttempts;
assert.equal( boundedAttempts.length, 16, 'route attempt summary is bounded independently of event history' );
assert.equal( boundedAttempts[ 0 ].route, 'invite-gateway', 'bounded summary retains the most recent attempts' );
assert.equal( boundedAttempts.at( -1 ).route, 'private-zerotier', 'bounded summary keeps newest attempt last' );
console.log( 'connection diagnostics retain bounded route summaries after message events rotate out of the event ring' );
