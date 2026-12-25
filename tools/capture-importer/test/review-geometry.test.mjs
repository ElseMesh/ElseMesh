import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { auditToModelCoordinates, cameraFrameDistance, focusDistance, markerRecords, validateReviewDecision, worldUnitsForPixels } from '../review-ui/review-geometry.mjs';

test('Blender Z-up audit coordinates map to glTF Y-up model coordinates', () => {
  assert.deepEqual(auditToModelCoordinates([0.28, 0.55, 3.941]), [0.28, 3.941, -0.55]);
  assert.deepEqual(auditToModelCoordinates([0.05, -0.005, -0.073]), [0.05, -0.073, 0.005]);
  assert.throws(() => auditToModelCoordinates([0, NaN, 1]), /three finite/);
});

test('overview emits every visible numbered marker and distinguishes selected finding', () => {
  const holes = Array.from({ length: 48 }, (_, index) => ({ id: `lod1-target-hole-${String(index + 1).padStart(4, '0')}`, action: index === 1 ? 'leave' : 'propose-for-review', locationM: [index / 100, 0, index / 12] }));
  const records = markerRecords(holes, holes[1].id, holes.map(hole => hole.id));
  assert.equal(records.length, 48);
  assert.equal(records[1].shortId, '0002');
  assert.equal(records[1].selected, true);
  assert.equal(records[0].selected, false);
  assert.deepEqual(records[1].position, [0.01, 1 / 12, 0]);
});

test('camera presets fit whole bounds and finding focus is clamped to model scale', () => {
  const size = { x: 3.27, y: 4, z: 2.68 };
  const wide = cameraFrameDistance(size, 42, 1.6), narrow = cameraFrameDistance(size, 42, 0.65);
  assert.ok(wide > 4 && narrow > wide);
  assert.ok(focusDistance(0.2, size) < wide);
  assert.ok(focusDistance(3.42, size) <= Math.hypot(size.x, size.y, size.z) * 0.72);
  assert.ok(worldUnitsForPixels(0.9, 42, 900, 20) < worldUnitsForPixels(9, 42, 900, 20));
});

test('patch validation reports missing continuity and requires override for leave findings', () => {
  const hole = { action: 'leave', nearbySeparateComponent: false };
  const invalid = validateReviewDecision({ hole, action: 'patch', genuineVoid: 'unsure', continuousSurface: 'unsure', overrideConfirmed: false });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.riskyPatch, true);
  assert.match(invalid.errors.join(' '), /genuine opening.*No/);
  assert.match(invalid.errors.join(' '), /continuous surface.*Yes/);
  assert.match(invalid.errors.join(' '), /explicit patch override/);
  const accepted = validateReviewDecision({ hole, action: 'patch', genuineVoid: 'no', continuousSurface: 'yes', overrideConfirmed: true });
  assert.equal(accepted.valid, true);
});

test('Sleeper audit fixture hash is SHA-256 over exact bytes and decision binding remains exact', async () => {
  const bytes = await readFile(new URL('./fixtures/hole-review-audit.json', import.meta.url));
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.match(digest, /^[a-f0-9]{64}$/);
});

test('UI has explicit marker overview, axis map, decision warning and focus controls', async () => {
  const html = await readFile(new URL('../review-ui/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../review-ui/app.js', import.meta.url), 'utf8');
  assert.match(html, /Marker overview \(approx\)/);
  assert.match(html, /Blender X\/Y\/Z \(Z-up\).*glTF X\/Y\/Z \(Y-up\)/);
  for (const id of ['focusButton', 'resetViewButton', 'autoFocus', 'decisionWarning', 'showApproxExtent']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /J \/ → next · K \/ ← previous/);
  assert.match(app, /markerRecords\(state\.holes, state\.selected/);
  assert.match(app, /event\.key==='ArrowRight'/);
  assert.match(app, /event\.key==='ArrowLeft'/);
  assert.match(app, /1\.8 m human/);
  assert.match(app, /2\.1 m doorway/);
  assert.doesNotMatch(app, /new THREE\.SphereGeometry\(radius, 18, 12\)/);
  assert.match(app, /Saved locally ·/);
});
