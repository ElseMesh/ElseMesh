import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { classifyBoundaryLobes, parsePatchActionValue, rankPatchRepairOptions, serializeBoundaryTopologyProvenance, untangleBoundaryLoop, validateInsetCoreRayCoverage } from '../review-ui/review-boundary-topology.mjs';
import { makeCurvaturePatchPreviewGeometry, makeInsetCoreGeometry } from '../review-ui/review-repair-preview.mjs';

const figureEightPoints = [[-1,0,-1],[1,0,1],[-1,0,1],[1,0,-1]].map(point => new THREE.Vector3(...point));
function loop(points) { return { points: points.map(point => point.clone()), center: points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).multiplyScalar(1 / points.length), normal: new THREE.Vector3(0,1,0), diameterM: 2.828, perimeterM: 8, areaM2: .01 }; }

test('figure-eight graph split yields two simple lobes and preserves signed projected area', () => {
  const source = loop(figureEightPoints), before = source.points.map(point => point.toArray()), result = untangleBoundaryLoop(source, { intendedHeightM: 4 });
  assert.equal(result.metrics.crossingCount, 1);
  assert.equal(result.metrics.lobeCount, 2);
  assert.ok(result.lobes.every(lobe => lobe.simple));
  assert.ok(result.constraints.find(item => item.name.includes('area conserved')).passed);
  assert.ok(Math.abs(result.metrics.signedAreaDeltaM2) < 1e-8);
  assert.deepEqual(source.points.map(point => point.toArray()), before, 'analysis leaves source loop points unchanged');
  const provenance = serializeBoundaryTopologyProvenance(result);
  assert.equal(provenance.previewOnly, true);
  assert.equal(provenance.repairApplicable, false);
  assert.equal(provenance.originalBoundary.length, 4);
  assert.equal(provenance.crossings.length, 1);
});

test('a tiny lobe is identified and cannot be promoted to a patch', () => {
  const points = [[-.58,0,.17],[-.60,0,.18],[.09,0,-.74],[-.96,0,-.45]].map(point => new THREE.Vector3(...point));
  const result = untangleBoundaryLoop(loop(points), { intendedHeightM: 4 });
  assert.equal(result.metrics.crossingCount, 1);
  assert.equal(result.metrics.lobeCount, 2);
  assert.equal(result.metrics.tinyLobes, 1);
  const classified = classifyBoundaryLobes(result, { reason: 'ordinary opening', normalSpreadDegrees: 2, nearbySeparateComponent: false }, { action: 'patch', matchConfidence: .95 });
  assert.ok(classified.every(item => item.classification !== 'patch-candidate'));
  assert.match(classified.find(item => item.areaM2 < .001).reason, /tiny lobe/);
});

test('overlapping spur edges fail the graph safety gate rather than bridging geometry', () => {
  const points = [[-1,0,-1],[1,0,-1],[1,0,1],[0,0,0],[.5,0,.5],[0,0,0],[-1,0,1]].map(point => new THREE.Vector3(...point));
  const result = untangleBoundaryLoop(loop(points), { intendedHeightM: 4 });
  assert.ok(result.warnings.some(item => item.type === 'collinear-overlap-or-spur'));
  assert.equal(result.decompositionValid, false);
  const decisions = classifyBoundaryLobes(result, { reason: 'opening', normalSpreadDegrees: 1 }, { action: 'occluder', matchConfidence: .9 });
  assert.ok(decisions.every(item => item.classification === 'unsure'));
});

test('occluder lobe cores block sampled rays and stay inside their fitted boundary', () => {
  const result = untangleBoundaryLoop(loop(figureEightPoints), { intendedHeightM: 4 });
  const cores = result.lobes.map(lobe => makeInsetCoreGeometry(lobe, { scale: .58, insetM: .045 }));
  const validation = validateInsetCoreRayCoverage(result.lobes, cores, { root: new THREE.Group() });
  assert.ok(validation.raySamples > 0);
  assert.equal(validation.interiorRaySeeThroughBefore, validation.raySamples);
  assert.equal(validation.raysBlockedByCore, validation.raySamples);
  assert.equal(validation.raysStillSeeThroughAfter, 0);
  assert.equal(validation.exteriorNonInterference, true);
  assert.equal(validation.externalShapeChangeUpperBoundM2, 0);
  assert.equal(validation.validated, true);
});

test('occluder action previews simple lobes independently while rejecting uncertain zero-winding channel faces', () => {
  const points = [[-1,0,-1],[1,0,1],[-1,0,1],[1,0,-1]].map(point => new THREE.Vector3(...point));
  const result = untangleBoundaryLoop(loop(points), { intendedHeightM: 4 });
  const classes = classifyBoundaryLobes(result, { reason: 'ambiguous crossing', normalSpreadDegrees: 179 }, { action: 'occluder', matchConfidence: .58 });
  const candidates = result.lobes.filter(lobe => ['occluder-candidate', 'occluder-preview-only'].includes(classes.find(item => item.lobeId === lobe.id)?.classification));
  assert.equal(candidates.length, 2);
  const cores = candidates.map(lobe => makeInsetCoreGeometry(lobe, { scale: .58, insetM: .045 }));
  assert.ok(cores.every(Boolean), 'cores are built from individually simple lobes, never a hull of the raw crossing loop');
  const validation = validateInsetCoreRayCoverage(candidates, cores, { root: new THREE.Group() });
  assert.equal(validation.raysBlockedByCore, validation.raySamples);
  assert.equal(validation.raysStillSeeThroughAfter, 0);
  assert.ok(classes.every(item => item.classification !== 'patch-candidate'), 'low confidence and severe normal spread never promote a patch');
});

test('patch options rank coverage and sealing before misleading signed audit area', () => {
  const topology = { lobes: [
    { id: 'small-a', simple: true, areaM2: .003, windingNumber: 1, sourceSegments: [0,1,2,3,4,5,6,7,8,9] },
    { id: 'area-match', simple: true, areaM2: .0282, windingNumber: 0, sourceSegments: Array.from({length: 80}, (_,i)=>i+10) },
    { id: 'small-b', simple: true, areaM2: .004, windingNumber: -1, sourceSegments: [90,91,92,93,94,95,96,97,98,99] },
    { id: 'broad-face', simple: true, areaM2: .02, windingNumber: 0, sourceSegments: Array.from({length: 55}, (_,i)=>i+100) },
    { id: 'bad-face', simple: false, areaM2: .0282, windingNumber: 1, sourceSegments: [160] },
  ], boundaryPointCount: 161, metrics: { maxPlaneDeviationM: .002 } };
  const options = rankPatchRepairOptions(topology, { areaM2: .0282, diameterM: .5752, normalSpreadDegrees: 178.829 });
  assert.equal(options[0].id, 'all-simple-faces');
  assert.deepEqual(options[0].lobeIds, ['small-a','area-match','small-b','broad-face']);
  assert.ok(options[0].boundaryCoverage > options[1].boundaryCoverage);
  assert.ok(options[0].closureCoverage > options[1].closureCoverage);
  assert.equal(options.find(option => option.id === 'area-matched-face').relativeAreaError, 0);
  assert.ok(options.every(option => option.previewOnly && !option.repairApplicable));
  assert.equal(options[0].actionValue, 'patch-candidate:all-simple-faces');
  assert.equal(options[0].title, 'Patch — broad (all simple faces) · most likely');
  assert.equal(parsePatchActionValue(options[0].actionValue).candidateId, 'all-simple-faces');
  assert.equal(parsePatchActionValue('leave').action, 'leave');
});

test('Sleeper 0028 regression ranks broad all-simple-faces first despite area-match coincidence', async () => {
  const regression = JSON.parse(await readFile(new URL('./fixtures/sleeper-0028-boundary-review.json', import.meta.url), 'utf8'));
  const topology = { boundaryPointCount: 155, metrics: { maxPlaneDeviationM: .01 }, lobes: [
    { id: 'face-a', simple: true, areaM2: .008, windingNumber: 1, sourceSegments: Array.from({length: 38},(_,i)=>i) },
    { id: 'face-b', simple: true, areaM2: .0282, windingNumber: 0, sourceSegments: Array.from({length: 44},(_,i)=>i+38) },
    { id: 'face-c', simple: true, areaM2: .007, windingNumber: -1, sourceSegments: Array.from({length: 35},(_,i)=>i+82) },
    { id: 'face-d', simple: true, areaM2: .006, windingNumber: 0, sourceSegments: Array.from({length: 38},(_,i)=>i+117) },
  ] };
  const options = rankPatchRepairOptions(topology, { areaM2: regression.auditMetrics.areaM2, diameterM: regression.auditMetrics.perimeterM / Math.PI, normalSpreadDegrees: regression.auditMetrics.normalSpreadDegrees });
  assert.equal(options[0].id, 'all-simple-faces');
  assert.deepEqual(options[0].lobeIds, ['face-a','face-b','face-c','face-d']);
  assert.equal(options.find(option => option.id === 'area-matched-face').relativeAreaError, 0);
  assert.ok(options[0].channelBridgeRisk > 0, 'broad choice exposes its possible channel-bridging cost');
  assert.ok(options[0].score > options.find(option => option.id === 'area-matched-face').score, 'coverage/sealing evidence outweighs exact aggregate-area agreement');
  assert.equal(options[0].repairApplicable, false);
});

test('Action menu owns patch candidates and has no separate patch-preview selector', async () => {
  const html = await readFile(new URL('../review-ui/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../review-ui/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /patchOption(Label|Help)?/);
  assert.match(html, /<select id="action"/);
  assert.match(app, /syncPatchActionMenu\(patchOptions\)/);
  assert.match(app, /updatePreview\(\)/);
  assert.match(app, /patch-candidate:/);
  assert.doesNotMatch(app, /syncPatchOptionPicker|\$\('patchOption'\)/);
  assert.match(app, /Boundary coverage .*channel bridge/);
});

test('simple 0004-style confident loop still produces curvature patch preview; 0028 stays non-patch until evidence passes', async () => {
  const square = [[-0.5,0,-0.5],[0.5,0,-0.5],[0.5,0,0.5],[-0.5,0,0.5]].map(point => new THREE.Vector3(...point));
  const simple = untangleBoundaryLoop(loop(square), { intendedHeightM: 4 });
  assert.equal(simple.metrics.crossingCount, 0);
  assert.ok(makeCurvaturePatchPreviewGeometry(simple.lobes[0]));
  const regression = JSON.parse(await readFile(new URL('./fixtures/sleeper-0028-boundary-review.json', import.meta.url), 'utf8'));
  assert.equal(regression.auditMetrics.boundaryPoints, 155);
  assert.equal(regression.reviewDerivedMetrics.candidateLoopConfidence, .58);
  assert.equal(regression.reviewDerivedMetrics.confidentRepairThreshold, .8);
  assert.equal(regression.reviewDerivedMetrics.projectedCrossings, 2);
  assert.equal(regression.reviewDerivedMetrics.boundedFaces, 4);
  assert.equal(regression.reviewDerivedMetrics.shownInsetCores, 1);
  assert.equal(regression.reviewDerivedMetrics.shownCoreRaysBlocked, regression.reviewDerivedMetrics.shownCoreRaySamples);
  assert.equal(regression.auditMetrics.selfIntersection, true);
  assert.equal(regression.semanticExpectation.patch, 'needs-human-or-uncertain-preview');
  assert.equal(regression.semanticExpectation.internalOccluder, 'candidate-preview-with-ray-and-exterior-checks');
});
