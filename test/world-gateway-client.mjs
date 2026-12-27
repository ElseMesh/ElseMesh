import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { WorldConnector, worldLinkFromLocation } from '../src/network/WorldConnector.js';
import { PLAYER_PRESENCE_PROTOCOL } from '../src/network/PlayerPresence.js';

const [ worldID, ownerPeerID, cachePeerID, gateway, assetID, assetPath ] = process.argv.slice( 2 );
const inviteURLs = process.argv.slice( 8 );
assert.equal( inviteURLs.length, 3, 'gateway admission fixture receives three independent player invites' );
const inviteConnector = inviteURL => new WorldConnector( worldLinkFromLocation( new URL( inviteURL ) ) );
const connector = inviteConnector( inviteURLs[ 0 ] );

try {
	const manifest = await connector.getManifest();
	assert.equal( manifest.ownerPeerId, ownerPeerID, 'connector verifies the owner-signed manifest through HTTPS/WSS' );
	assert.equal( connector.nodeId, ownerPeerID, 'initial manifest is served by the requested owner peer' );

	const pose = { protocol: PLAYER_PRESENCE_PROTOCOL, sequence: 1, position: [ 0, 1.38, 8 ], yaw: 0, pitch: 0, moving: false, mode: 'walk', avatarProfileId: 'elsemesh.avatar.stock-male/1', appearance: { style: 'male', shirt: '#7194aa', trousers: '#27313d', skin: '#c68c67', hair: '#33251c' } };
	const spawnCandidates = [ [ 0, 1.38, 8 ], [ 0.6, 1.38, 8 ], [ -0.6, 1.38, 8 ], [ 0, 1.38, 8.6 ], [ 0, 1.38, 7.4 ] ];
	const own = await connector.updatePresence( pose, { spawnCandidates } );
	assert.match( own.contentCapability || '', /^[a-f0-9]{64}$/, 'owner issues a session-bound region-content capability at admission' );
	const ownPose = own.players.find( ( player ) => player.id === own.playerId );
	assert.deepEqual( ownPose.position, [ 0, 1.38, 8 ], 'first WSS visitor keeps the preferred spawn position' );
	const observer = inviteConnector( inviteURLs[ 1 ] );
	try {
		await observer.getManifest();
		const shared = await observer.updatePresence( pose, { spawnCandidates } );
		assert.match( shared.contentCapability || '', /^[a-f0-9]{64}$/, 'each admitted visitor receives a content capability' );
		assert.notEqual( shared.contentCapability, own.contentCapability, 'different presence sessions receive distinct content capabilities' );
		assert.notEqual( shared.playerId, own.playerId, 'production connectors receive distinct session-bound player IDs' );
		assert.equal( shared.players.length, 2, 'production WSS connections share owner presence' );
		const observerPose = shared.players.find( ( player ) => player.id === shared.playerId );
		const sharedOwnPose = shared.players.find( ( player ) => player.id === own.playerId );
		assert.deepEqual( observerPose.position, [ 0.6, 1.38, 8 ], 'simultaneous WSS visitor is assigned the nearest unoccupied candidate' );
		assert.deepEqual( sharedOwnPose.position, [ 0, 1.38, 8 ], 'snapshot retains the first visitor at the preferred position' );
		const capped = inviteConnector( inviteURLs[ 2 ] );
		try {
			await capped.getManifest();
			await assert.rejects( () => capped.updatePresence( pose, { spawnCandidates } ), /presence_full/, 'owner gateway enforces the signed world visitor cap' );
		} finally { capped.close(); }
		await observer.leavePresence();
	} finally { observer.close(); }
	const downloaded = await connector.getAsset( assetID );
	const expected = await readFile( assetPath );
	assert.deepEqual( Buffer.from( downloaded ), expected, 'admitted invitee receives and verifies the content-addressed asset' );
	assert.equal( connector.nodeId, ownerPeerID, 'the owner gateway serves the admitted session' );
	assert.equal( connector.manifest.ownerPeerId, ownerPeerID, 'the browser verifies the owner-signed manifest' );
	await connector.leavePresence();
	process.send( { type: 'result', ok: true, servedBy: connector.nodeId } );
} catch ( error ) {
	process.send( { type: 'result', ok: false, error: error.stack || String( error ) } );
	process.exitCode = 1;
} finally {
	connector.close();
}
