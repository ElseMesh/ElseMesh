import assert from 'node:assert/strict';
import { Vector3 } from '../src/engine/math/Vector3.js';
import { Colliders } from '../src/world/Colliders.js';
import { worldSpawnAdmissionCandidates, worldSpawnCandidates, worldSpawnCollisionObjectIDs } from '../src/network/WorldSpawn.js';
import { playerCapsuleParameters } from '../src/network/WorldRules.js';

const colliders = new Colliders();
colliders.addBox( new Vector3( 0, 1, 0 ), new Vector3( 0.5, 1, 0.5 ), 0, { solid: true } );
const spawn = { position: [ 0, 2.62, 0 ], yaw: 0, pitch: 0 };
const admissionCandidates = worldSpawnAdmissionCandidates( spawn, 1 );
assert.deepEqual( admissionCandidates[ 0 ], [ 0, 1, 0 ], 'admission prefers the authored spawn position' );
assert.ok( admissionCandidates.length > 1, 'admission supplies nearby alternatives when the preferred position is occupied' );
assert.ok( admissionCandidates.every( ( [ x, , z ] ) => Math.hypot( x, z ) <= 1 + 1e-9 ), 'admission candidates stay inside the world-authored spawn radius' );
assert.ok( admissionCandidates.every( ( candidate, index ) => index === 0 || Math.hypot( candidate[ 0 ], candidate[ 2 ] ) + 1e-9 >= Math.hypot( admissionCandidates[ index - 1 ][ 0 ], admissionCandidates[ index - 1 ][ 2 ] ) ), 'admission candidates are ordered by distance for worldd validation' );
const candidates = worldSpawnCandidates( spawn, 2, colliders );
assert.ok( candidates.length > 0, 'search finds legal positions around a blocked preferred spawn' );
assert.ok( Math.hypot( candidates[ 0 ][ 0 ], candidates[ 0 ][ 2 ] ) > 0.8, 'occupied starting capsule is skipped' );
assert.ok( candidates.every( ( [ x, , z ] ) => Math.hypot( x, z ) <= 2 + 1e-9 ), 'all candidates remain within the authored horizontal radius of the preferred position' );
const free = worldSpawnCandidates( { ...spawn, position: [ 10, 2.62, 10 ] }, 0, colliders );
assert.deepEqual( free, [ [ 10, 1, 10 ] ], 'zero radius keeps the exact preferred point and ground adjusts its feet height' );
assert.throws( () => worldSpawnCandidates( spawn, -1, colliders ), /Invalid world spawn search/ );
assert.deepEqual( playerCapsuleParameters( { playerCapsule: { radiusMeters: 0.42, heightMeters: 1.76 } } ), { radiusMeters: 0.42, heightMeters: 1.76 }, 'world-authored player capsule dimensions are preserved' );
assert.throws( () => playerCapsuleParameters( { playerCapsule: { radiusMeters: 0.42, heightMeters: 0.8 } } ), /player capsule dimensions/ );
const capsuleProbe = new Colliders();
capsuleProbe.addBox( new Vector3( 0.39, 1.1, 0 ), new Vector3( 0.03, 0.1, 0.03 ), 0, { solid: true } );
assert.equal( worldSpawnCandidates( spawn, 0, capsuleProbe ).length, 1, 'the shared 0.3 m radius clears the probe obstacle' );
assert.equal( worldSpawnCandidates( spawn, 0, capsuleProbe, { playerCapsule: { radiusMeters: 0.42, heightMeters: 1.76 } } ).length, 0, 'a world-sized capsule rejects the probe obstacle' );
const objectIDs = worldSpawnCollisionObjectIDs( { objects: [
	{ id: 'elsemesh-object:near', transform: { position: [ 2, 2.62, 0 ], yaw: 0 }, collision: { enabled: true, shape: 'box', center: [ 0, 0, 0 ], halfExtents: [ 0.5, 1, 0.5 ] } },
	{ id: 'elsemesh-object:far', transform: { position: [ 50, 2.62, 0 ], yaw: 0 }, collision: { enabled: true, shape: 'box', center: [ 0, 0, 0 ], halfExtents: [ 0.5, 1, 0.5 ] } },
	{ id: 'elsemesh-object:cylinder', transform: { position: [ 2.5, 0, 0 ], yaw: 0 }, scale: [ 1, 1, 1 ], collision: { enabled: true, shape: 'compound', cylinders: [ { center: [ 0, 0, 0 ], radius: 0.5, halfHeight: 1 } ] } },
	{ id: 'elsemesh-object:terrain', transform: { position: [ 500, 0, 500 ], yaw: 0 }, collision: { enabled: true, shape: 'heightfield' } },
	{ id: 'elsemesh-object:decor', transform: { position: [ 0, 0, 0 ], yaw: 0 }, collision: { enabled: false, shape: 'none' } },
] }, spawn, 2 );
assert.deepEqual( [ ...objectIDs ].sort(), [ 'elsemesh-object:cylinder', 'elsemesh-object:near', 'elsemesh-object:terrain' ], 'spawn loads every potentially intersecting box, cylinder, and heightfield, but skips distant or noncolliding objects' );
const capsuleObjectIDs = worldSpawnCollisionObjectIDs( { objects: [
	{ id: 'elsemesh-object:capsule-edge', transform: { position: [ 0.45, 2.62, 0 ], yaw: 0 }, scale: [ 1, 1, 1 ], collision: { enabled: true, shape: 'box', center: [ 0, 0, 0 ], halfExtents: [ 0.05, 1, 0.05 ] } },
] }, spawn, 0, { radiusMeters: 0.42, heightMeters: 1.76 } );
assert.deepEqual( [ ...capsuleObjectIDs ], [ 'elsemesh-object:capsule-edge' ], 'spawn preloads collision within the world-authored capsule radius' );
console.log( 'world spawn placement invariants passed' );
