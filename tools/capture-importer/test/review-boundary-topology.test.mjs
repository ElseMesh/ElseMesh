import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { classifyBoundaryLobes, rankPatchRepairOptions, serializeBoundaryTopologyProvenance, untangleBoundaryLoop, validateInsetCoreRayCoverage } from '../review-ui/review-boundary-topology.mjs';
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

test('patch options rank the closest audit-area lobe first and retain conservative and broad alternatives', () => {
  const topology = { lobes: [
    { id: 'small-a', simple: true, areaM2: .00001, windingNumber: 1 },
    { id: 'area-match', simple: true, areaM2: .02728, windingNumber: 0 },
    { id: 'small-b', simple: true, areaM2: .00001, windingNumber: -1 },
    { id: 'broad-face', simple: true, areaM2: .05408, windingNumber: 0 },
    { id: 'bad-face', simple: false, areaM2: .0282, windingNumber: 1 },
  ] };
  const options = rankPatchRepairOptions(topology, { areaM2: .0282 });
  assert.equal(options[0].id, 'area-matched-face');
  assert.deepEqual(options[0].lobeIds, ['area-match']);
  assert.ok(options[0].relativeAreaError < .04);
  assert.deepEqual(options[1].lobeIds, ['small-a', 'small-b']);
  assert.deepEqual(options[2].lobeIds, ['small-a', 'area-match', 'small-b', 'broad-face']);
  assert.ok(options.every(option => option.previewOnly && !option.repairApplicable));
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
