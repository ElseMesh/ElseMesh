import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { analyzeAutoSeal, applyAutoSealDecisions, restoreAutoSealSnapshot } from '../review-ui/review-auto-seal.mjs';
import { deriveBoundaryLoops } from '../review-ui/review-repair-preview.mjs';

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

test('temporary closure parity recommends an internal occluder for a body opening', () => {
  const sample = boxWithoutFace('top'), before = sample.mesh.geometry.attributes.position.array.slice();
  const analysis = analyzeAutoSeal(sample.root, [sample.hole], sample.derived, { intendedHeightM: 2 });
  assert.equal(analysis.modelEvidence.completeLoopCoverage, true);
  assert.equal(analysis.decisions[0].action, 'occluder');
  assert.equal(analysis.counts.occluded, 1);
  assert.equal(analysis.validation.interiorOpeningCandidates, 1);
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

test('branched, non-manifold, unmatched, and unproven exterior channels go to human review', () => {
  const sample = boxWithoutFace('top');
  const incomplete = { ...sample.derived, nonManifoldEdges: 1 };
  const analysis = analyzeAutoSeal(sample.root, [sample.hole], incomplete, { intendedHeightM: 2 });
  assert.equal(analysis.decisions[0].action, 'needs-human');
  assert.equal(analysis.counts.needsHuman, 1);
  const noChannelEvidence = analyzeAutoSeal(sample.root, [{ ...sample.hole, reason: 'opening' }], sample.derived, { intendedHeightM: 2 });
  assert.notEqual(noChannelEvidence.decisions[0].action, 'leave', 'the analyzer does not guess an exterior channel');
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
