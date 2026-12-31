import assert from 'node:assert/strict';
import { WorldPresenceSession, makePresencePose } from '../src/network/WorldPresenceSession.js';
import { WorldConnector } from '../src/network/WorldConnector.js';
import { DEFAULT_APPEARANCE } from '../src/player/AvatarAppearance.js';
import { Vector3 } from '../src/engine/math/Vector3.js';
import { encodeWorldInviteTicket } from '../src/network/WorldInvite.js';

const own = 'player:' + 'a'.repeat(64), remote = 'player:' + 'b'.repeat(64);
let now = 0, options, sent = [], pending, closed = 0, disposed = 0, ghostStates = [], receivedCapability = '';
const created = [];
const player = { position: new Vector3(1,2,3), velocity: new Vector3(0,0,-3), mode: 'walk', yaw: 10000, pitch: .1 };
const connector = { worldId: 'elsemesh:test', gateway: 'http://127.0.0.1:5193', manifest: { ownerPeerId: 'owner', rules: { avatarComplexity: 20000 } }, setContentCapability(value) { receivedCapability = value; } };
const session = new WorldPresenceSession({connector, parent: {add(group){created.push(group)}}, clock: () => now,
 createConnector(value){ options=value; return {updatePresence(pose,{signal}){ sent.push({pose,signal}); return new Promise((resolve,reject)=>{pending={resolve,reject}})},close(){closed++}} },
 createAvatar({appearance,maxComplexity}){ assert.equal(maxComplexity,20000); return {group:{},setAppearance(){},setGhost(value){ghostStates.push(value)},update(dt,pose){this.pose=pose},dispose(){disposed++}} },
});
assert.equal(options.nodeId,'owner','presence targets signed owner even when content gateway belongs to a replica');
let rendezvousOptions;
const routePeerId = '12D3KooWAbcdefghijk1234567890123456';
const rendezvousProvider = { nodeId: routePeerId, gateway: '', rendezvous: true, zeroTierNodeId: '0123456789', zeroTierNetworkId: 'e3918db4832a3056' };
const rendezvousRegion = {
 ...connector, nodeId: '', gateway: 'https://elsemesh.org',
 zeroTierNodeId: '0123456789', zeroTierNetworkId: 'e3918db4832a3056',
 zeroTierGateway: 'http://172.22.125.89:43127', zeroTierNodeRecord: { protocol: 'elsemesh.node/1' },
 providers: [ rendezvousProvider ], directory: 'https://resolver.example',
 manifest: { ...connector.manifest, ownerPeerId: routePeerId },
};
const rendezvousSession = new WorldPresenceSession({ connector: rendezvousRegion, parent: { add() {} },
 createConnector(value) { rendezvousOptions = value; return { close() {} }; },
});
assert.equal(rendezvousOptions.gateway, '', 'a private HTTP ZeroTier address is not passed as a public gateway candidate');
assert.equal(rendezvousOptions.zeroTierGateway, rendezvousRegion.zeroTierGateway, 'presence preserves the validated private ZeroTier route');
assert.deepEqual(rendezvousOptions.providers, [ rendezvousProvider ], 'presence preserves its owner rendezvous candidate');
assert.equal(rendezvousOptions.directory, rendezvousRegion.directory, 'presence preserves the Worker rendezvous directory');
assert.doesNotThrow(() => new WorldConnector(rendezvousOptions), 'the owner presence route remains a valid gateway-less Worker rendezvous');
rendezvousSession.dispose();
const admissionTicket = { worldId: 'elsemesh:0123456789abcdef', privateIPv4: '172.22.1.1', port: 43127, playerNumber: 42, ownerPeerIdHash: 'AAAAAAAAAAAAAAAAAAAAAA', secret: 'AAAAAAAAAAAAAAAAAAAAAA' };
admissionTicket.ticketCode = encodeWorldInviteTicket( admissionTicket );
let invitePresenceOptions;
const inviteRouteSession = new WorldPresenceSession({ connector: { ...rendezvousRegion, inviteTicket: admissionTicket, accountSessionToken: 'account-session', inviteIdentityBindingPending: true }, parent: { add() {} },
 createConnector(value) { invitePresenceOptions = value; return { close() {} }; },
});
assert.deepEqual(invitePresenceOptions.inviteTicket, admissionTicket, 'the owner admission connector retains the original invite ticket');
assert.equal(invitePresenceOptions.accountSessionToken, 'account-session', 'the owner admission connector carries the visitor account session for identity binding');
assert.equal(invitePresenceOptions.inviteIdentityBindingPending, true, 'the owner admission connector retains the pending identity binding state');
inviteRouteSession.dispose();
let reauthenticationOptions;
const reauthenticationSession = new WorldPresenceSession({ connector: {
 ...rendezvousRegion, inviteTicket: admissionTicket, contentCapability: 'f'.repeat(64),
 contentCapabilityExpiresAt: Date.now() + 60_000,
}, parent: { add() {} }, createConnector(value) { reauthenticationOptions = value; return { close() {} }; } });
assert.deepEqual(reauthenticationOptions.inviteTicket, admissionTicket, 'a replacement owner connection can authenticate again with the invite ticket');
assert.equal(reauthenticationOptions.contentCapability, undefined, 'a session-bound capability is not copied to a new owner connection');
assert.equal(reauthenticationOptions.contentCapabilityExpiresAt, undefined, 'a session-bound capability expiry is not copied to a new owner connection');
reauthenticationSession.dispose();

let reusedOwnerPresence = 0, reusedTransport, reusedCapability = '';
const admittedOwnerConnection = {
 nodeId: 'owner', requestRegionProvider() {}, close() {},
 updatePresence(pose, { spawnCandidates }) {
  reusedOwnerPresence++;
  return Promise.resolve({ type: 'presence', worldId: connector.worldId, requestId: 'reused-owner', playerId: own,
   contentCapability: 'e'.repeat(64), contentCapabilityExpiresAt: Math.floor(Date.now() / 1000) + 3600,
   players: [ { ...pose, position: spawnCandidates[ 0 ], id: own, updatedAt: Date.now() } ],
  });
 },
};
const dynamicOwnerRoute = {
 ...connector, presenceEnabled: true, ownerConnector: admittedOwnerConnection,
 setRegionTransport(value) { reusedTransport = value; },
 setContentCapability(value) { reusedCapability = value; },
};
const reusedOwnerSession = new WorldPresenceSession({ connector: dynamicOwnerRoute, parent: { add() {} },
 createConnector() { throw new Error('an already admitted dynamic world must keep its owner connection'); },
});
await reusedOwnerSession.admitAtSpawn({ position: [ 0, 3, 8 ] });
assert.equal(reusedOwnerPresence, 1, 'dynamic presence uses the owner connection that admitted the invite');
assert.equal(reusedTransport, admittedOwnerConnection, 'dynamic region requests share that admitted owner connection');
assert.equal(reusedCapability, 'e'.repeat(64), 'the owner capability reaches the dynamic region connector');
reusedOwnerSession.dispose();

let workerResolvedOptions;
const workerResolvedSession = new WorldPresenceSession({ connector: { ...rendezvousRegion, providers: [] }, parent: { add() {} },
 createConnector(value) { workerResolvedOptions = value; return { close() {} }; },
});
assert.equal(workerResolvedOptions.gateway, '', 'a ZeroTier resolver invite never substitutes the browser page as the owner gateway');
assert.deepEqual(workerResolvedOptions.providers, [ rendezvousProvider ], 'presence can reconstruct its owner rendezvous route from the Worker locator');
assert.doesNotThrow(() => new WorldConnector(workerResolvedOptions), 'a reconstructed owner rendezvous candidate passes connector validation');
workerResolvedSession.dispose();
session.update(.016,player); assert.equal(sent.length,1);
assert.ok(Math.abs(sent[0].pose.yaw)<=Math.PI,'accumulated player yaw is normalized for bounded wire protocol');
now=500; session.update(.016,player); assert.equal(sent.length,1,'one in-flight request prevents overlapping publishes');
const pose = {...sent[0].pose,id:remote,position:[4,2,3],updatedAt:1000};
pending.resolve({type:'presence',worldId:connector.worldId,requestId:'one',playerId:own,players:[pose]});
await session.pending;
session.update(.016,player); assert.equal(created.length,1,'validated remote snapshot creates an avatar');
assert.equal(ghostStates.at(-1),false,'Live remote avatar is rendered as opaque');
assert.equal(sent.length,2,'publication resumes after the request completes');
now=550; session.update(.016,player); assert.equal(sent.length,2,'10Hz cadence remains bounded');
pending.resolve({type:'presence',worldId:connector.worldId,requestId:'two',playerId:own,players:[]}); await session.pending;
session.update(.016,player); assert.equal(disposed,1,'departure releases avatar resources');
now=600;session.update(.016,player); assert.equal(sent.length,3);
session.dispose(); assert.equal(closed,1); assert.equal(sent[2].signal.aborted,true,'handoff aborts pending presence');
pending.resolve({type:'presence',worldId:connector.worldId,requestId:'late',playerId:own,players:[pose]}); await session.pending;
session.update(.016,player); assert.equal(created.length,1,'late source-world response cannot resurrect an avatar after handoff');
session.dispose(); assert.equal(closed,1,'disposal is idempotent');
let admissionOptions, admittedPose;
const admissionRouteCalls = [];
const admissionSession = new WorldPresenceSession({connector,parent:{add(){}},clock:()=>700,
 createConnector(){return {getManifest(){admissionRouteCalls.push('manifest');return Promise.resolve(connector.manifest)},updatePresence(pose,options){admissionRouteCalls.push('presence');admittedPose=pose;admissionOptions=options;return Promise.resolve({type:'presence',worldId:connector.worldId,requestId:'admit',playerId:own,contentCapability:'b'.repeat(64),players:[{...pose,position:options.spawnCandidates[0],id:own,updatedAt:700}]})},close(){}}},
});
const accepted = await admissionSession.admit(player, [[1,1,3],[1.6,1,3]]);
assert.deepEqual(admissionRouteCalls, ['manifest', 'presence'], 'the owner route completes its rendezvous handshake before presence admission');
assert.equal(receivedCapability, 'b'.repeat(64), 'admission forwards the owner capability to the region connector');
assert.equal(admittedPose.sequence,0,'admission creates the session before its regular update sequence');
assert.deepEqual(admissionOptions.spawnCandidates,[[1,1,3],[1.6,1,3]],'invitation candidates reach the owner for atomic player occupancy checks');
assert.deepEqual(accepted.position,[1,1,3],'admission returns the owner-selected position');
admissionSession.dispose();
let spawnAdmissionPose, spawnAdmissionCandidates;
const spawnAdmissionSession = new WorldPresenceSession({
	connector: { ...connector, manifest: { ...connector.manifest, rules: { ...connector.manifest.rules, spawnRadius: 2 } } }, parent:{add(){}},
	createConnector(){return {updatePresence(pose,options){spawnAdmissionPose=pose;spawnAdmissionCandidates=options.spawnCandidates;return Promise.resolve({type:'presence',worldId:connector.worldId,requestId:'spawn',playerId:own,contentCapability:'c'.repeat(64),players:[{...pose,position:options.spawnCandidates[0],id:own,updatedAt:700}]})},close(){}}},
});
const admittedSpawn = await spawnAdmissionSession.admitAtSpawn({position:[2,8.62,3],yaw:0.5,pitch:0.1});
assert.ok(spawnAdmissionPose.position.every((value,index)=>Math.abs(value-[2,7,3][index])<1e-9),'bootstrap admission uses the world-authored eye spawn converted to the shared feet pose');
assert.ok(spawnAdmissionCandidates.length>1,'bootstrap admission submits nearby alternatives so an occupied signed spawn does not block entry');
assert.ok(spawnAdmissionCandidates[0].every((value,index)=>Math.abs(value-[2,7,3][index])<1e-9),'bootstrap admission cannot choose an arbitrary client-provided spawn');
assert.ok(admittedSpawn.position.every((value,index)=>Math.abs(value-[2,7,3][index])<1e-9));
spawnAdmissionSession.dispose();
const appliedRegionSelections = [], acknowledgedRegionSelections = [];
const dynamicRegionConnector = {
 ...connector, presenceEnabled: true,
 async updateRegionSelection(selection, { position }) { appliedRegionSelections.push( { selection, position } ); },
 setContentCapability() {},
};
const regionSelectionSession = new WorldPresenceSession( { connector: dynamicRegionConnector, parent: { add() {} },
 createConnector() { return {
  getManifest() { return Promise.resolve( connector.manifest ); },
  updatePresence( pose, options ) { return Promise.resolve( { type: 'presence', worldId: connector.worldId, requestId: 'selection', playerId: own,
   contentCapability: 'd'.repeat( 64 ), players: [ { ...pose, position: options.spawnCandidates[ 0 ], id: own, updatedAt: 700 } ],
   regionSelection: { version: 1, regions: [ { id: 'entry-region', importance: 'visible' } ] },
  } ); },
  acknowledgeRegionSelection( version ) { acknowledgedRegionSelections.push( version ); },
  close() {},
 }; },
} );
await regionSelectionSession.admitAtSpawn( { position: [ 2, 8.62, 3 ] } );
assert.deepEqual( appliedRegionSelections.map( value => value.selection ), [ { version: 1, regions: [ { id: 'entry-region', importance: 'visible' } ] } ], 'presence applies the owner selection for the admitted pose before acknowledging it' );
assert.ok( appliedRegionSelections[ 0 ].position.every( ( value, index ) => Math.abs( value - [ 2, 7, 3 ][ index ] ) < 1e-9 ), 'selection uses the server-accepted player position' );
assert.deepEqual( acknowledgedRegionSelections, [ 1 ], 'the owner selection version is acknowledged only after client-side application succeeds' );
regionSelectionSession.dispose();
const missingCapabilityRegion = { ...connector, presenceEnabled: true };
const missingCapabilitySession = new WorldPresenceSession({ connector: missingCapabilityRegion, parent: { add() {} },
	createConnector() { return { updatePresence(pose) { return Promise.resolve({ type: 'presence', worldId: connector.worldId, requestId: 'missing-capability', playerId: own, players: [{ ...pose, id: own, updatedAt: 700 }] }); }, close() {} }; },
});
await assert.rejects( missingCapabilitySession.admitAtSpawn( { position: [ 2, 8.62, 3 ] } ), /did not issue a local region content capability/, 'hosted region admission must fail closed without the owner-issued content capability' );
missingCapabilitySession.dispose();
let authoritativeNow = 1000, authoritativeRequests = 0;
const authorityPlayer = {
 position: new Vector3( 0, 1, 0 ), velocity: new Vector3( 0, 0, - 3 ), mode: 'walk', yaw: 0, pitch: 0,
 input: { axes: { x: 0, y: 0 }, moveAxes() { return this.axes; } },
 setHostedWorldAuthoritativePose( position, yaw, pitch, mode ) {
  this.position.set( ...position ); this.velocity.set( 0, 0, 0 ); this.yaw = yaw; this.pitch = pitch; this.mode = mode;
 },
};
const authoritySession = new WorldPresenceSession({ connector, parent: { add() {} }, clock: () => authoritativeNow,
 onError() {}, createConnector() { return {
  updatePresence(pose) {
   authoritativeRequests++;
   if (authoritativeRequests === 2) {
    const error = new Error('movement_blocked:collision_bounds_block_path:test-wall');
    error.gatewayResponse = true;
    return Promise.reject(error);
   }
   return Promise.resolve({ type: 'presence', worldId: connector.worldId, requestId: `authority-${authoritativeRequests}`, playerId: own,
    players: [{ ...pose, id: own, updatedAt: authoritativeNow }] });
  }, close() {},
 }; },
});
await authoritySession.admit(authorityPlayer);
assert.deepEqual(authoritySession.lastAcceptedPose.position, [ 0, 1, 0 ], 'admission records the first owner-approved pose');
authorityPlayer.position.set( 0, 1, - 0.5 );
authorityPlayer.velocity.set( 0, 0, - 3 );
authoritativeNow += 200;
authoritySession.update( 1 / 60, authorityPlayer, authoritativeNow );
await authoritySession.pending;
assert.deepEqual(authorityPlayer.position.toArray(), [ 0, 1, 0 ], 'a rejected owner pose restores the last owner-approved feet position');
assert.deepEqual(authorityPlayer.velocity.toArray(), [ 0, 0, 0 ], 'a rejected owner pose clears predicted velocity');
assert.equal(authorityPlayer.worldMovementAuthorityBlocked, true, 'owner rejection blocks further local movement');
assert.deepEqual(authoritySession.lastRejectedPose.position, [ 0, 1, - 0.5 ], 'the rejected predicted pose is retained for diagnosis');
assert.match(authoritySession.lastRejectedPose.error, /movement_blocked:collision_bounds_block_path:test-wall/, 'the denial reason is retained with the rejected pose');
authoritativeNow += 2100;
authoritySession.update( 1 / 60, authorityPlayer, authoritativeNow );
await authoritySession.pending;
assert.equal(authorityPlayer.worldMovementAuthorityBlocked, true, 'an accepted stopped pose keeps local physics frozen until fresh movement input');
assert.equal(authorityPlayer.worldMovementAuthorityCanResume, true, 'the owner-approved stop arms movement recovery after controls are released');
authoritativeNow += 100;
authoritySession.update( 1 / 60, authorityPlayer, authoritativeNow );
await authoritySession.pending;
assert.equal(authorityPlayer.worldMovementAuthorityBlocked, true, 'idle accepted heartbeats do not restart gravity after an owner rejection');
authorityPlayer.input.axes = { x: 0, y: 1 };
authoritativeNow += 100;
authoritySession.update( 1 / 60, authorityPlayer, authoritativeNow );
await authoritySession.pending;
assert.equal(authorityPlayer.worldMovementAuthorityBlocked, false, 'fresh input resumes movement only after the owner accepted a stopped pose');
assert.equal(authorityPlayer.worldMovementAuthorityCanResume, false, 'movement recovery latch clears when local simulation resumes');
authoritySession.dispose();

let transientNow = 5000, transientRequests = 0, transientErrors = 0;
const transientPlayer = {
	position: new Vector3( 0, 1, 0 ), velocity: new Vector3( 0, 0, 0 ), mode: 'walk', yaw: 0, pitch: 0,
	setHostedWorldAuthoritativePose( position, yaw, pitch, mode ) {
		this.position.set( ...position ); this.velocity.set( 0, 0, 0 ); this.yaw = yaw; this.pitch = pitch; this.mode = mode;
	},
};
const transientSession = new WorldPresenceSession( { connector, parent: { add() {} }, clock: () => transientNow,
	onError() { transientErrors ++; }, createConnector() { return {
		updatePresence( pose ) {
			transientRequests ++;
			if ( transientRequests === 2 ) {
				const error = new Error( 'presence_rate_limited' );
				error.gatewayResponse = true;
				return Promise.reject( error );
			}
			return Promise.resolve( { type: 'presence', worldId: connector.worldId, requestId: `transient-${transientRequests}`, playerId: own,
				players: [ { ...pose, id: own, updatedAt: transientNow } ] } );
		}, close() {},
	}; },
} );
await transientSession.admit( transientPlayer );
transientPlayer.position.z = -0.5;
transientPlayer.velocity.z = -3;
transientNow += 200;
transientSession.update( 1 / 60, transientPlayer, transientNow );
await transientSession.pending;
assert.deepEqual( transientPlayer.position.toArray(), [ 0, 1, -0.5 ], 'a transient rate limit preserves the locally predicted position' );
assert.equal( transientPlayer.worldMovementAuthorityBlocked, false, 'a transient rate limit does not latch the movement block' );
assert.equal( transientErrors, 0, 'a transient rate limit does not report an authority failure to the user' );
transientNow += 99;
transientPlayer.position.z = -0.1;
transientSession.update( 1 / 60, transientPlayer, transientNow );
assert.equal( transientRequests, 2, 'the client waits through the short rate-limit retry interval' );
transientNow ++;
transientSession.update( 1 / 60, transientPlayer, transientNow );
await transientSession.pending;
assert.equal( transientRequests, 3, 'presence publication retries after the rate-limit interval' );
assert.deepEqual( transientSession.lastAcceptedPose.position, [ 0, 1, -0.1 ], 'the next owner-approved movement pose is accepted without a release-and-repress cycle' );
transientSession.dispose();

let unavailableNow = 8000, unavailableRequests = 0;
const unavailablePlayer = {
	position: new Vector3( 0, 1, 0 ), velocity: new Vector3( 0, 0, 0 ), mode: 'walk', yaw: 0, pitch: 0,
	setHostedWorldAuthoritativePose( position, yaw, pitch, mode ) {
		this.position.set( ...position ); this.velocity.set( 0, 0, 0 ); this.yaw = yaw; this.pitch = pitch; this.mode = mode;
	},
};
const unavailableSession = new WorldPresenceSession( { connector, parent: { add() {} }, clock: () => unavailableNow,
	onError() {}, createConnector() { return {
		updatePresence( pose ) {
			unavailableRequests ++;
			if ( unavailableRequests === 2 ) return Promise.reject( new Error( 'World gateway connection failed' ) );
			return Promise.resolve( { type: 'presence', worldId: connector.worldId, requestId: `unavailable-${unavailableRequests}`, playerId: own,
				players: [ { ...pose, id: own, updatedAt: unavailableNow } ] } );
		}, close() {},
	}; },
} );
await unavailableSession.admit( unavailablePlayer );
unavailablePlayer.position.z = -0.5;
unavailableNow += 200;
unavailableSession.update( 1 / 60, unavailablePlayer, unavailableNow );
await unavailableSession.pending;
assert.deepEqual( unavailablePlayer.position.toArray(), [ 0, 1, -0.5 ], 'a transport failure preserves local movement instead of snapping back to the last confirmed position' );
assert.equal( unavailablePlayer.worldMovementAuthorityBlocked, false, 'a transport failure does not latch an owner movement block' );
unavailableSession.dispose();
const entryUniform = {...DEFAULT_APPEARANCE, shirt:'#8b1c2b', trousers:'#3e2434'};
const restrictedWorld = {...connector, manifest:{...connector.manifest, rules:{...connector.manifest.rules,
 avatarPolicy:{allowedProfiles:['elsemesh.avatar.stock-female/1']}}}};
const restrictedSession = new WorldPresenceSession({connector:restrictedWorld,parent:{add(){}},appearance:entryUniform,
 createConnector(){return {close(){}}}});
assert.equal(restrictedSession.appearance.style,'female','engine admission selects a profile allowed by the destination world');
assert.equal(restrictedSession.appearance.shirt,entryUniform.shirt,'profile substitution preserves the world-selected house uniform');
assert.equal(restrictedSession.appearance.trousers,entryUniform.trousers,'profile substitution preserves the rest of the house palette');
assert.equal(restrictedSession.appearance.skin,entryUniform.skin,'profile substitution preserves the saved skin appearance');
assert.equal(restrictedSession.appearance.hair,entryUniform.hair,'profile substitution preserves the saved hair appearance');
assert.equal(restrictedSession.appearanceSubstituted,true,'the session exposes when the world profile policy changed the saved preference');
assert.equal(makePresencePose(player,0,restrictedSession.appearance).avatarProfileId,'elsemesh.avatar.stock-female/1','initial presence carries the world-allowed profile with the selected house uniform');
restrictedSession.dispose();
const houseManifest = { ...connector.manifest,
 rules: { ...connector.manifest.rules, avatarPolicy: { allowedProfiles: ['elsemesh.avatar.stock-female/1'] } },
 avatarOptions: [{ id: 'entry-a', profileId: 'elsemesh.avatar.stock-female/1', label: 'Entry A uniform', palette: { shirt: '#8b1c2b' } }],
 entryPoints: [{ id: 'entry-a-start', label: 'Entry A', position: [1, 2, 3], yaw: 0, avatarOptionId: 'entry-a', uniform: { shirt: '#8b1c2b', trousers: '#3e2434' } }],
};
const entryWorld = { ...connector, manifest: houseManifest };
const entrySession = new WorldPresenceSession({ connector: entryWorld, parent: { add() {} }, appearance: { ...entryUniform, style: 'female' }, avatarOptionId: 'entry-a', entryPointId: 'entry-a-start', createConnector() { return { close() {} }; } });
const entryPose = makePresencePose(player, 0, entrySession.appearance, undefined, { avatarOptionId: entrySession.avatarOptionId, entryPointId: entrySession.entryPointId });
assert.equal(entryPose.avatarOptionId, 'entry-a', 'presence carries the world-authored avatar option selected at entry');
assert.equal(entryPose.entryPointId, 'entry-a-start', 'presence carries the world-authored entry point selected by the visitor');
assert.throws(() => new WorldPresenceSession({ connector: entryWorld, parent: { add() {} }, appearance: { ...entryUniform, style: 'female' }, avatarOptionId: 'entry-a', entryPointId: 'wrong-entry', createConnector() { throw new Error('must reject a mismatched entry before transport setup'); } }), /selected world entry point/);
entrySession.dispose();
const doorId = 'elsemesh-component:region-one-door';
const doorSound = 'sha256:' + 'c'.repeat(64);
const doorUpdates = [], doorTransitions = [];
let doorRequestOpen = false;
const doorConnector = { ...connector, manifest: { ...connector.manifest, assets: [{ id: doorSound, kind: 'audio/ogg' }], components: [{ id: doorId, type: 'elsemesh.interactive-door/1' }] } };
const doorSession = new WorldPresenceSession({ connector: doorConnector, parent: { add() {} }, onDoorStates: (states, transitions) => { doorUpdates.push(states); doorTransitions.push(...transitions); }, createConnector() {
 return {
  updatePresence(pose) { return Promise.resolve({ type: 'presence', worldId: connector.worldId, requestId: 'door-admit', playerId: own, players: [{ ...pose, id: own, updatedAt: 800 }], doorStates: [{ id: doorId, open: false, sequence: 1, eventId: `${doorId}:1`, soundAssetId: doorSound, updatedAt: 850 }] }); },
  async setDoorState(id, open) {
   assert.equal(id, doorId);
   doorRequestOpen = open;
   return { type: 'world.door.state', worldId: connector.worldId, playerId: own, doorStates: [{ id, open, sequence: 2, eventId: `${id}:2`, soundAssetId: doorSound, updatedAt: 900 }] };
  },
  close() {},
 };
} });
await doorSession.admit(player);
assert.equal(doorSession.doorStates.get(doorId).open, false, 'admission receives the owner-authored initial door state');
assert.equal(doorTransitions.length, 0, 'admission does not replay a door sound from a prior state transition');
await doorSession.setDoorState(doorId, true);
assert.equal(doorRequestOpen, true, 'the admitted session requests an explicit desired state');
assert.equal(doorSession.doorStates.get(doorId).open, true, 'the session adopts the owner state response');
assert.equal(doorTransitions.length, 1, 'one newly observed transition is exposed for one-shot sound playback');
assert.equal(doorTransitions[0].eventId, `${doorId}:2`, 'the newly observed transition retains its event ID');
assert.equal(doorTransitions[0].soundAssetId, doorSound, 'the state event carries its signed sound asset ID');
assert.equal(doorUpdates.length, 2, 'initial and changed state snapshots are delivered to the renderer');
doorSession.dispose();
const genericAvatarWorld = { ...connector, manifest: { ...connector.manifest, avatarOptions: [
 { id: 'short-hair', profileId: 'elsemesh.avatar.stock-male/1', label: 'Short hair' },
 { id: 'ponytail', profileId: 'elsemesh.avatar.stock-female/1', label: 'Ponytail' },
] } };
assert.throws(() => new WorldPresenceSession({ connector: genericAvatarWorld, parent: { add() {} }, createConnector() { throw new Error('world avatar selection must be checked before transport'); } }), /world-authored avatar option/);
assert.throws(() => new WorldPresenceSession({ connector: genericAvatarWorld, parent: { add() {} }, avatarOptionId: 'unknown', createConnector() { throw new Error('unknown world avatar must be rejected before transport'); } }), /not defined by this world/);
const genericAvatarSession = new WorldPresenceSession({ connector: genericAvatarWorld, parent: { add() {} }, appearance: { ...DEFAULT_APPEARANCE, style: 'male' }, avatarOptionId: 'short-hair', createConnector() { return { close() {} }; } });
assert.equal(genericAvatarSession.avatarOptionId, 'short-hair', 'the selected world avatar is retained even without a uniform palette');
genericAvatarSession.dispose();
assert.throws(() => new WorldPresenceSession({
 connector: { ...connector, manifest: { ...connector.manifest, avatarOptions: [ { id: 'uniform', profileId: 'elsemesh.avatar.stock-male/1', label: 'Uniform', palette: { shirt: '#8b1c2b' } } ] } },
 parent: { add() {} }, createConnector() { throw new Error('palette-bound choices must be selected before transport'); },
}), /world-authored avatar option/);
assert.throws(()=>new WorldPresenceSession({connector:{...connector,manifest:{...connector.manifest,rules:{...connector.manifest.rules,
 avatarPolicy:{allowedProfiles:[]}}}},parent:{add(){}},appearance:entryUniform,createConnector(){throw new Error('must reject before creating a transport')}}),
 /does not permit any supported avatar profile/,'an empty world avatar profile policy rejects admission before transport setup');
const boatPose=makePresencePose({...player,mode:'boat',boat:{getYaw:()=>1,speed:7.5},helmYaw:.2,helmPitch:.4},4,DEFAULT_APPEARANCE,'elsemesh.test-vehicle/1');
assert.ok(Math.abs(boatPose.yaw-Math.atan2(Math.sin(1+Math.PI+.2),Math.cos(1+Math.PI+.2)))<1e-9);
assert.equal(boatPose.pitch,.4); assert.equal(boatPose.moving,false,'helm pose is distinct from walking');
assert.equal(boatPose.vehicleSpeed,7.5,'vehicle presence includes the speed checked against destination rules');
assert.equal(boatPose.vehicleType,'elsemesh.test-vehicle/1','vehicle presence carries its registered stable vehicle type');
assert.equal(boatPose.avatarProfileId,'elsemesh.avatar.stock-male/1','presence carries a stable profile identity');
console.log('ok   active-world publisher cadence, owner routing, avatar departure and handoff cleanup');
