import assert from 'node:assert/strict';
import { ConnectionDiagnostics } from '../src/network/ConnectionDiagnostics.js';

const diagnostics = new ConnectionDiagnostics();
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

const snapshot = diagnostics.snapshot();
assert.equal( snapshot.protocol, 'elsemesh.connection-diagnostics/3' );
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
assert.equal( snapshot.events[ 1 ].reason, 'request-failed' );
const exported = JSON.stringify( snapshot );
assert.equal( exported.includes( 'do-not-export-me' ), false, 'error messages must not enter the exported diagnostic' );
assert.equal( exported.includes( 'secret-token' ), false, 'credentials must not enter the exported diagnostic' );
assert.equal( exported.includes( 'raw-hostname' ), false, 'route names must be fixed redacted categories' );
assert.equal( exported.includes( 'gateway.example' ), false, 'private probe diagnostics never export endpoint details' );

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
