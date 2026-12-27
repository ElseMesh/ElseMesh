import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { deriveBoundaryLoops, geometrySurfaceAreaM2, loopPreviewQuality, makeCurvaturePatchPreviewGeometry, makeInsetCoreGeometry, makeLoopPreviewGeometry, matchAuditHoleToLoop, nearestPointOnLoop, resolveMarkerAnchor, validatePatchPreviewGeometry } from '../review-ui/review-repair-preview.mjs';
import { sourceForwardQuaternion } from '../review-ui/review-geometry.mjs';

function plane(points, indices) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points.flat(), 3));
  geometry.setIndex(indices); geometry.computeVertexNormals();
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
}
const square = [[-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5], [-0.5, 0, 0.5]];

test('derives one ordered loop from an open flat surface and builds planar preview only from it', () => {
  const mesh = plane(square, [0, 2, 1, 0, 3, 2]);
  const before = [...mesh.geometry.attributes.position.array];
  const result = deriveBoundaryLoops(mesh, { weldToleranceM: 1e-5 });
  assert.equal(result.loops.length, 1);
  assert.equal(result.loops[0].points.length, 4);
  assert.ok(Math.abs(result.loops[0].areaM2 - 1) < 1e-6);
  assert.ok(Math.abs(result.loops[0].perimeterM - 4) < 1e-6);
  const preview = makeLoopPreviewGeometry(result.loops[0]);
  assert.ok(preview && preview.index.count >= 6);
  assert.deepEqual([...mesh.geometry.attributes.position.array], before, 'preview does not mutate source mesh');
});

test('derives a curved open-surface loop and keeps two close separate surfaces distinct', () => {
  const curved = [];
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
    const theta = col * Math.PI / 8;
    curved.push([Math.sin(theta), row * 0.5, Math.cos(theta)]);
  }
  const triangles = [];
  for (let row = 0; row < 2; row++) for (let col = 0; col < 2; col++) {
    const a = row * 3 + col, b = a + 1, c = a + 3, d = c + 1;
    triangles.push(a, c, b, b, c, d);
  }
  const curvedResult = deriveBoundaryLoops(plane(curved, triangles), { weldToleranceM: 1e-5 });
  assert.equal(curvedResult.loops.length, 1);
  assert.ok(curvedResult.loops[0].points.length >= 8);
  const group = new THREE.Group();
  group.add(plane(square, [0, 2, 1, 0, 3, 2]));
  group.add(plane(square, [0, 2, 1, 0, 3, 2]));
  assert.equal(deriveBoundaryLoops(group, { weldToleranceM: 1e-5 }).loops.length, 2);
});

test('matches audit evidence only when centroid and scale metrics agree; otherwise honest fallback', () => {
  const { loops } = deriveBoundaryLoops(plane(square, [0, 2, 1, 0, 3, 2]), { weldToleranceM: 1e-5 });
  const match = matchAuditHoleToLoop({ locationM: [0, 0, 0], diameterM: Math.SQRT2, areaM2: 1, perimeterM: 4 }, loops);
  assert.equal(match.confident, true);
  const far = matchAuditHoleToLoop({ locationM: [0, 0, 2], diameterM: Math.SQRT2, areaM2: 1, perimeterM: 4 }, loops);
  assert.equal(far.confident, false);
  assert.match(far.reason, /confidence gate/);
  const nearest = nearestPointOnLoop(loops[0], new THREE.Vector3(0, 1, 0));
  assert.ok(Math.abs(nearest.distance - Math.sqrt(1.25)) < 1e-6);
});

test('source-forward rotation is applied to audit centroid during fallback source loop matching',()=>{
  const center=new THREE.Vector3(0,0,1),points=[[-.5,0,.5],[.5,0,.5],[.5,0,1.5],[-.5,0,1.5]].map(point=>new THREE.Vector3(...point));
  const loop={points,center,normal:new THREE.Vector3(0,1,0),diameterM:Math.sqrt(2),perimeterM:4,areaM2:1};
  const hole={locationM:[1,0,0],diameterM:Math.sqrt(2),perimeterM:4,areaM2:1};
  const rotation=sourceForwardQuaternion('+z','-x');
  assert.equal(matchAuditHoleToLoop(hole,[loop]).confident,false);
  assert.equal(matchAuditHoleToLoop(hole,[loop],{forwardRotation:rotation}).confident,true);
});

test('loop geometry is a preview-only planar closure, suitable for bottom-cap schematic but not curved repair proof', () => {
  const loop = { points: square.map(point => new THREE.Vector3(...point)), center: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0) };
  const geometry = makeLoopPreviewGeometry(loop, { offset: -0.02 });
  assert.ok(geometry);
  assert.equal(geometry.attributes.position.count, 4);
  assert.match('planar approximation; final repair needs importer rebake', /planar approximation/);
});

test('patch preview safety rejects collapsed/near-zero surfaces relative to the audited hole area',()=>{
  const collapsed=new THREE.BufferGeometry();collapsed.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,0,0,0,0,0,0],3));collapsed.setIndex([0,1,2]);
  assert.equal(geometrySurfaceAreaM2(collapsed),0);
  const result=validatePatchPreviewGeometry([collapsed],{id:'synthetic-hole',areaM2:0.0001,diameterM:0.02});
  assert.equal(result.safe,false);assert.equal(result.coverage,0);assert.match(result.reason,/effectively zero/);assert.match(result.reason,/0\.00%/);
  const tiny=new THREE.BufferGeometry();tiny.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,0.0001,0,0,0,0.0001,0],3));tiny.setIndex([0,1,2]);
  assert.equal(validatePatchPreviewGeometry([tiny],{areaM2:0.0001}).safe,false,'nonzero but sub-threshold area is still rejected');
  assert.match(validatePatchPreviewGeometry([null],{areaM2:0.0001}).reason,/could not be triangulated/);
  const loop={points:square.map(point=>new THREE.Vector3(...point)),center:new THREE.Vector3(),normal:new THREE.Vector3(0,1,0),areaM2:1,diameterM:Math.SQRT2};
  const visiblePatch=makeCurvaturePatchPreviewGeometry(loop);
  const visibleAssessment=validatePatchPreviewGeometry([visiblePatch],{areaM2:1});
  assert.equal(visibleAssessment.safe,true,'ordinary area-covering patch previews remain available');
  assert.ok(visibleAssessment.coverage>=0.1);
});

test('Sleeper LOD1 hole 0047 patch is rejected for collapsed area and nearby separate sheet',()=>{
  const hole={id:'lod1-target-hole-0047',areaM2:0.000115967,diameterM:0.018982,nearbySeparateComponent:true,nearbyComponentDistanceM:0.016113};
  const degenerate=new THREE.BufferGeometry();degenerate.setAttribute('position',new THREE.Float32BufferAttribute([0.111882,0.633256,1.095444,0.111882,0.633256,1.095444,0.111882,0.633256,1.095444],3));degenerate.setIndex([0,1,2]);
  const assessment=validatePatchPreviewGeometry([degenerate],hole);
  assert.equal(assessment.safe,false);assert.equal(assessment.targetAreaM2,hole.areaM2);assert.equal(assessment.coverage,0);
  assert.match(assessment.reason,/effectively zero/);assert.match(assessment.reason,/nearby separate sheet is only 0\.0161 m/);
  const visibleTriangle=new THREE.BufferGeometry();visibleTriangle.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,0.02,0,0,0,0.02,0],3));visibleTriangle.setIndex([0,1,2]);
  const separateSheetAssessment=validatePatchPreviewGeometry([visibleTriangle],hole);
  assert.equal(separateSheetAssessment.safe,false,'adequate preview area does not override ambiguous loop identity beside a separate sheet');
  assert.ok(separateSheetAssessment.coverage>0.1);
});

test('curved or crossing loops are suppressed instead of suggesting a misleading cap', () => {
  const points = [new THREE.Vector3(-1, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 0.4, 1), new THREE.Vector3(-1, 0, 0.4)];
  const warped = { points, center: new THREE.Vector3(0, .1, .35), normal: new THREE.Vector3(0, 0, 1), diameterM: 2.5 };
  assert.equal(loopPreviewQuality(warped).safe, false);
  assert.equal(makeLoopPreviewGeometry(warped), null);
});

test('concave audit centroid outside the surface anchors at matched boundary; unmatched far centroid anchors to mesh surface', () => {
  const points=[],indices=[];
  const rect = (x0, x1, z0, z1) => {const base=points.length;points.push([x0,0,z0],[x1,0,z0],[x1,0,z1],[x0,0,z1]);indices.push(base,base+2,base+1,base,base+3,base+2);};
  rect(-1,-.5,0,.5);rect(-.5,.5,0,.5);rect(.5,1,0,.5);rect(-1,-.5,.5,2);rect(.5,1,.5,2);
  const uShape=plane(points,indices);
  const { loops } = deriveBoundaryLoops(uShape, { weldToleranceM: 1e-5 });
  const concave = resolveMarkerAnchor({ locationM:[0,-1,0], diameterM:2.828, areaM2:2.5, perimeterM:12 }, loops, uShape);
  assert.equal(concave.kind, 'boundary');
  assert.equal(concave.match.confident, true);
  assert.ok(concave.distance >= .49 && concave.distance <= .51, 'centroid lies in the open notch, half a metre from the boundary');
  assert.ok(Math.abs(concave.point.y) < .02, 'default marker is on the loop plane, not at centroid');

  const flat = plane(square, [0,2,1,0,3,2]);
  const fallback = resolveMarkerAnchor({ locationM:[0,-2,0], diameterM:.2, areaM2:.01, perimeterM:.4 }, deriveBoundaryLoops(flat,{weldToleranceM:1e-5}).loops, flat);
  assert.equal(fallback.kind, 'surface');
  assert.equal(fallback.centroidFlag, 'centroid far from surface');
  assert.ok(Math.abs(fallback.point.y - .012) < 1e-6);
});

test('self-intersecting unmatched audit finding keeps an explicitly uncertain boundary locator', () => {
  const points = [[-1,0,-1],[1,0,1],[-1,0,1],[1,0,-1]], verts = [[0,0,0], ...points], indices = [];
  for (let i=0;i<points.length;i++) indices.push(0, 1 + ((i + 1) % points.length), 1 + i);
  const mesh = plane(verts, indices), { loops } = deriveBoundaryLoops(mesh, { weldToleranceM: 1e-5 });
  assert.equal(loops.length, 1);
  const hole = { locationM:[0,0,0], diameterM:2.8, areaM2:.028, perimeterM:2.2, selfIntersection:true };
  const anchor = resolveMarkerAnchor(hole, loops, mesh);
  assert.equal(anchor.match.confident, false, 'fixture exercises the no-confident-loop path');
  assert.equal(anchor.kind, 'uncertain-boundary');
  assert.equal(anchor.centroidFlag, 'self-intersecting boundary approximate');
  assert.ok(anchor.distance < .02, 'locator stays at the candidate opening instead of snapping to unrelated solid surface');
  assert.equal(makeInsetCoreGeometry(anchor.match.loop, { scale: .58, insetM: .045 }), null, 'raw self-intersecting loops must be split into lobes before core geometry');
  assert.equal(makeLoopPreviewGeometry(anchor.match.loop), null, 'self-intersecting patch candidate is not drawn as a repair surface');
});

test('centroid on the inside side of a nearest surface is disclosed while marker stays surface-anchored', () => {
  const cube = new THREE.Group();
  for (const [axis, sign] of [['x',-1],['x',1],['y',-1],['y',1],['z',-1],['z',1]]) {
    const axes=['x','y','z'].filter(value=>value!==axis), points=[];
    for (const [a,b] of [[-1,-1],[1,-1],[1,1],[-1,1]]) { const point={x:0,y:0,z:0};point[axis]=sign;point[axes[0]]=a;point[axes[1]]=b;points.push([point.x,point.y,point.z]); }
    cube.add(plane(points,[0,2,1,0,3,2]));
  }
  const anchor=resolveMarkerAnchor({locationM:[0,0,0],diameterM:.1},[],cube);
  assert.equal(anchor.kind,'surface');
  assert.match(anchor.centroidFlag,/inside side of surface/);
  assert.ok(anchor.distance>0);
});
