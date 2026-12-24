import assert from 'node:assert/strict';
import { connectionHelpForError } from '../src/network/ConnectionHelp.js';

const networkId = 'e3918db4832a3056';
const privateRoute = { zeroTierNetworkId: networkId, zeroTierGateway: 'http://172.22.1.2:4000', localNetworkAccessState: 'declined' };

assert.deepEqual( connectionHelpForError( { code: 'DIRECT_WORLD_PATH_UNAVAILABLE', reason: 'ICE_FAILED' }, privateRoute ), {
	zeroTierNetworkId: networkId, reason: 'ICE_FAILED', privateGatewayAvailable: true, localNetworkAccessState: 'declined',
}, 'failed direct ICE offers the shared network onboarding and retains the private route state' );
assert.equal( connectionHelpForError( { code: 'DIRECT_WORLD_PATH_UNAVAILABLE', reason: 'DIRECT_DATA_CHANNEL_REQUIRED' }, { ...privateRoute, zeroTierGateway: '' } ).privateGatewayAvailable, false, 'control-only asset failure can recommend the shared network without a private route record' );
assert.equal( connectionHelpForError( { code: 'WORLD_PUBLIC_PATH_UNAVAILABLE', reason: 'PUBLIC_PATH_UNAVAILABLE' }, privateRoute ).privateGatewayAvailable, true, 'failed public path offers onboarding when a signed private route exists' );
assert.equal( connectionHelpForError( { code: 'WORLD_PUBLIC_PATH_UNAVAILABLE' }, { zeroTierNetworkId: networkId, zeroTierGateway: '' } ), null, 'failed public path alone does not suggest ZeroTier without a signed private route' );
assert.equal( connectionHelpForError( { code: 'WORLD_PUBLIC_PATH_UNAVAILABLE' }, { ...privateRoute, zeroTierNetworkId: 'not-a-network-id' } ), null, 'invalid network IDs are not shown' );
assert.equal( connectionHelpForError( { code: 'WORLD_PUBLIC_PATH_UNAVAILABLE' }, { ...privateRoute, zeroTierNetworkId: 'sensitive-secret-should-not-be-rendered' } ), null );
assert.equal( connectionHelpForError( { code: 'UNRELATED' }, privateRoute ), null, 'unrelated errors do not trigger ZeroTier onboarding' );

const secretReason = 'bearer=never-render-this';
const redacted = connectionHelpForError( { code: 'DIRECT_WORLD_PATH_UNAVAILABLE', reason: secretReason }, privateRoute );
assert.equal( JSON.stringify( redacted ).includes( secretReason ), false, 'unrecognized error reasons are not copied into onboarding data' );
console.log( 'ZeroTier onboarding appears only after relevant direct/public path failure with valid shared-network context' );
