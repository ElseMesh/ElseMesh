import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { analyzeAutoSeal, applyAutoSealDecisions, makeAutoSealPreview, makeBoundaryRibbonGeometry, makeUncertainBoundaryLine, restoreAutoSealSnapshot } from '../review-ui/review-auto-seal.mjs';
import { deriveBoundaryLoops, makeCurvaturePatchPreviewGeometry, makeInsetCoreGeometry } from '../review-ui/review-repair-preview.mjs';

function boxWithoutFace(face = 'top', { half = 1, height = 2 } = {}) {
  const faces = {
    top: [[3, 2, 6, 3, 6, 7]], bottom: [[0, 4, 5, 0, 5, 1]],
    sides: [[0, 1, 2, 0, 2, 3], [1, 5, 6, 1, 6, 2], [5, 4, 7, 5, 7, 6], [4, 0, 3, 4, 3, 7]]
  };
  const vertices = [[-half,0,-half],[-half,0,half],[-half,height,half],[-half,height,-half],[half,0,-half],[half,0,half],[half,height,half],[half,height,-half]];
  const indices = [...faces.sides.flat(), ...(face === 'top' ? [] : faces.top.flat()), ...(face === 'bottom' ? [] : faces.bottom.flat())];
  const position = new Float32Array(indices.flatMap(index => vertices[index]));
  const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  const root = new THREE.Group(); const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })); root.add(mesh);
  const derived = deriveBoundaryLoops(root, { weldToleranceM: 1e-5 });
  const loop = derived.loops[0];
  const hole = { id: 'h1', locationM: [loop.center.x, -loop.center.z, loop.center.y], diameterM: loop.diameterM, perimeterM: loop.perimeterM, areaM2: loop.areaM2, action: 'propose-for-review', reason: 'synthetic opening', normalSpreadDegrees: 2, selfIntersection: false, nearbySeparateComponent: false };
  return { root, mesh, hole, derived };
}

test('local parity recommends an internal occluder and reports real before/after ray intersections', () => {
  const sample = boxWithoutFace('top'), before = sample.mesh.geometry.attributes.position.array.slice();
  const analysis = analyzeAutoSeal(sample.root, [sample.hole], sample.derived, { intendedHeightM: 2 });
  assert.equal(analysis.modelEvidence.matchedLoops, 1);
  assert.equal(analysis.decisions[0].action, 'occluder');
  assert.equal(analysis.counts.occluded, 1);
  assert.equal(Object.values(analysis.counts).reduce((sum, value) => sum + value, 0), analysis.decisions.length, 'all findings belong to exactly one action bucket');
  assert.equal(analysis.validation.interiorRaySamples, 1);
  assert.equal(analysis.validation.interiorRaySeeThroughBefore, 1);
  assert.equal(analysis.validation.interiorRaySeeThroughAfter, 0);
  assert.equal(analysis.validation.interiorRayBlockedByPreview, 1);
  assert.ok(analysis.validation.closureAreaM2 > 0);
  assert.equal(analysis.validation.internalOccluderExternalShapeChangeM2, 0);
  assert.deepEqual(sample.mesh.geometry.attributes.position.array, before, 'analysis leaves source position bytes unchanged');
});

test('lower contact opening gets a bottom cap recommendation', () => {
  const sample = boxWithoutFace('bottom');
  const analysis = analyzeAutoSeal(sample.root, [sample.hole], sample.derived, { intendedHeightM: 2 });
  assert.equal(analysis.decisions[0].action, 'bottom-cap');
  assert.equal(analysis.counts.capped, 1);
  assert.ok(analysis.validation.externalShapeChangeUpperBoundM2 > 0);
});

test('tiny audited same-sheet dropout receives only the curvature-aware patch recommendation', () => {
  const sample = boxWithoutFace('top', { half: .01, height: 4 });
  sample.hole.action = 'auto-patch'; sample.hole.normalSpreadDegrees = 2;
  const analysis = analyzeAutoSeal(sample.root, [sample.hole], sample.derived, { intendedHeightM: 4 });
  assert.equal(analysis.decisions[0].action, 'patch');
  assert.equal(analysis.decisions[0].method, 'curvature-aware');
  assert.equal(analysis.counts.patched, 1);
});

test('non-manifold edges do not globally veto independent loops; unmatched findings alone go to review', () => {
  const sample = boxWithoutFace('top');
  const incomplete = { ...sample.derived, nonManifoldEdges: 1, nonManifoldSegments: [{ a: new THREE.Vector3(10, 10, 10), b: new THREE.Vector3(10, 11, 10) }] };
  const analysis = analyzeAutoSeal(sample.root, [sample.hole], incomplete, { intendedHeightM: 2 });
  assert.equal(analysis.decisions[0].action, 'occluder');
  assert.equal(analysis.counts.needsHuman, 0);
  const unknown = analyzeAutoSeal(sample.root, [sample.hole], { ...sample.derived, loops: [] }, { intendedHeightM: 2 });
  assert.equal(unknown.decisions[0].action, 'needs-human');
  const leave = analyzeAutoSeal(sample.root, [{ ...sample.hole, action: 'leave', reason: 'known exterior channel' }], sample.derived, { intendedHeightM: 2 });
  assert.equal(leave.decisions[0].action, 'leave');
  assert.equal(leave.counts.leftExteriorChannel, 1);
});

test('batch preview builds distinct boundary-shaped patch, inset core, and cap geometry', () => {
  const sample = boxWithoutFace('top', { half: .03, height: 2 });
  sample.hole.action = 'auto-patch'; sample.hole.normalSpreadDegrees = 2;
  const analysis = analyzeAutoSeal(sample.root, [sample.hole], sample.derived, { intendedHeightM: 2 });
  analysis.decisions[0].action = 'patch';
  const patch = makeCurvaturePatchPreviewGeometry(sample.derived.loops[0]);
  const core = makeInsetCoreGeometry(sample.derived.loops[0]);
  const batch = makeAutoSealPreview(analysis, sample.derived.loops, { selectedId: sample.hole.id });
  assert.ok(patch && patch.index.count > 0);
  assert.ok(core && core.index.count > 0);
  assert.equal(batch.children.length, 2, 'one translucent surface plus a contrasting boundary outline');
  assert.deepEqual(batch.userData.previewCounts,{previewSurfaces:1,leaveOutlines:0,selectedPreview:true,selectedBoundary:true});
  assert.equal(batch.children[0].material.opacity,0.98,'selected repair is emphasized');
  assert.equal(batch.children[1].material.color.getHex(),0xff238b,'selected patch boundary has a distinct high-contrast color');
  assert.ok(batch.children[1].geometry.boundingBox.getSize(new THREE.Vector3()).length()>0,'selected repair boundary is rendered as a visible ribbon');
  batch.userData.dispose();
});

test('preserved exterior channels receive an outline without repair geometry',()=>{
  const sample=boxWithoutFace('top');sample.hole.action='leave';
  const analysis=analyzeAutoSeal(sample.root,[sample.hole],sample.derived,{intendedHeightM:2});
  const preview=makeAutoSealPreview(analysis,sample.derived.loops,{selectedId:sample.hole.id});
  assert.equal(preview.children.length,1);
  assert.equal(preview.children[0].userData.action,'leave');
  assert.deepEqual(preview.userData.previewCounts,{previewSurfaces:0,leaveOutlines:1,selectedPreview:false,selectedBoundary:true});
  preview.userData.dispose();
});

test('boundary ribbon follows matched loop coordinates and remains centred on the opening',()=>{
  const sample=boxWithoutFace('top'),loop=sample.derived.loops[0],geometry=makeBoundaryRibbonGeometry(loop,{widthM:.02,offsetM:.0015});
  assert.ok(geometry);
  const box=geometry.boundingBox,loopBox=new THREE.Box3().setFromPoints(loop.points);
  assert.ok(box.min.x<=loopBox.min.x&&box.max.x>=loopBox.max.x);
  assert.ok(box.min.y<=loopBox.min.y+.002&&box.max.y>=loopBox.max.y-.002);
  assert.ok(box.min.z<=loopBox.min.z+.002&&box.max.z>=loopBox.max.z-.002);
  geometry.dispose();
});

test('low-confidence self-intersecting finding gets only an orange dashed candidate boundary',()=>{
  const points=[[-1,0,-1],[1,0,1],[-1,0,1],[1,0,-1]],vertices=[[0,0,0],...points],indices=[];
  for(let i=0;i<points.length;i++)indices.push(0,1+((i+1)%points.length),1+i);
  const root=new THREE.Group(),mesh=new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute(vertices.flat(),3)).setIndex(indices),new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));root.add(mesh);mesh.geometry.computeVertexNormals();
  const derived=deriveBoundaryLoops(root,{weldToleranceM:1e-5}),hole={id:'0028',locationM:[0,0,0],diameterM:2.8,areaM2:.028,perimeterM:2.2,selfIntersection:true,action:'leave'};
  const analysis=analyzeAutoSeal(root,[hole],derived,{intendedHeightM:4});
  assert.equal(analysis.decisions[0].action,'needs-human');
  assert.equal(analysis.decisions[0].previewUncertain,true);
  const preview=makeAutoSealPreview(analysis,derived.loops,{selectedId:'0028'});
  assert.equal(preview.children.length,1);
  assert.equal(preview.children[0].userData.action,'uncertain-boundary');
  assert.equal(preview.children[0].material.isLineDashedMaterial,true);
  assert.equal(preview.userData.previewCounts.selectedBoundary,true);
  const separate=makeUncertainBoundaryLine(derived.loops[0]);
  assert.equal(separate.userData.uncertain,true);
  preview.userData.dispose();
  separate.geometry.dispose();separate.material.dispose();
});

test('self-intersecting occluder boundary gets a clearly inset convex-hull core fallback', () => {
  const loop = { center: new THREE.Vector3(), normal: new THREE.Vector3(0, 0, 1), diameterM: 2, areaM2: 1, points: [new THREE.Vector3(-1,-1,0), new THREE.Vector3(1,1,0), new THREE.Vector3(-1,1,0), new THREE.Vector3(1,-1,0)] };
  const core = makeInsetCoreGeometry(loop, { scale: .6, insetM: .05 });
  assert.ok(core && core.index.count >= 9);
  assert.ok([...core.attributes.position.array].every(Number.isFinite));
  assert.ok(core.boundingBox === null);
  core.computeBoundingBox();
  assert.ok(core.boundingBox.min.z < 0, 'fallback remains inset behind the matched opening');
});

test('auto seal applies only unreviewed local decisions and undo snapshot restores exact maps', () => {
  const holes = [{ id: 'h1' }, { id: 'h2' }], prior = new Map([['h1', { holeId: 'h1', action: 'leave', note: 'keep' }]]), drafts = new Map([['h2', { action: 'unsure', note: 'draft' }]]);
  const analysis = { protocol: 'elsemesh.capture-hole-auto-seal/1', decisions: [
    { holeId: 'h1', action: 'occluder', reason: 'would override' },
    { holeId: 'h2', action: 'bottom-cap', reason: 'lower opening', matchConfidence: .9, occupancyAgreement: 1 }
  ] };
  const snapshot = { decisions: new Map(prior), drafts: new Map(drafts) };
  const applied = applyAutoSealDecisions(prior, holes, analysis, { auditHash: 'abc', intendedHeightM: 4 });
  assert.equal(applied.applied.length, 1);
  assert.equal(applied.decisions.get('h1').note, 'keep');
  assert.equal(applied.decisions.get('h2').action, 'bottom-cap');
  const restored = restoreAutoSealSnapshot(snapshot);
  assert.deepEqual([...restored.decisions], [...prior]);
  assert.deepEqual([...restored.drafts], [...drafts]);
});
