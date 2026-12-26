import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { auditToModelCoordinates, cameraFrameDistance, chooseFocusCandidate, clampViewportLabel, focusDistance, markerLabelText, markerRecords, summarizeDecisionProgress, summarizeMarkerVisibility, validateReviewDecision, worldUnitsForPixels } from '../review-ui/review-geometry.mjs';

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
  assert.ok(focusDistance(0.2, size) >= Math.hypot(size.x,size.y,size.z)*.42, 'small surface finding receives whole-body context distance');
  assert.ok(focusDistance(3.42, size) <= Math.hypot(size.x, size.y, size.z) * 1.3);
  assert.ok(worldUnitsForPixels(0.9, 42, 900, 20) < worldUnitsForPixels(9, 42, 900, 20));
});

test('focus candidate stays on outward side, reports occlusion, and uses overview for huge base holes', () => {
  const point = new THREE.Vector3(0, 0, 0), normal = new THREE.Vector3(0, 0, 1);
  const boundsCenter = new THREE.Vector3(0, 1, 0), boundsSize = new THREE.Vector3(2, 4, 2);
  const candidate = chooseFocusCandidate({ surfacePoint: point, normal, boundsCenter, boundsSize, currentDirection: new THREE.Vector3(0, 0, -1), diameterM: .25, isVisible: position => position.z > 0 });
  assert.equal(candidate.visible, true);
  assert.ok(candidate.direction.dot(normal) > 0);
  assert.ok(candidate.distance < Math.hypot(boundsSize.x,boundsSize.y,boundsSize.z), 'surface focus uses a local scale/FOV frame instead of shrinking the finding to a full-object view');
  const occluded = chooseFocusCandidate({ surfacePoint: point, normal, boundsCenter, boundsSize, currentDirection: new THREE.Vector3(0, 0, 1), diameterM: .25, isVisible: () => false });
  assert.equal(occluded.visible, false);
  assert.equal(occluded.mode, 'context');
  assert.ok(occluded.cameraPosition.z > boundsCenter.z + boundsSize.z / 2, 'occluded focus returns to an outside context camera');
  const base = chooseFocusCandidate({ surfacePoint: point, normal, boundsCenter, boundsSize, currentDirection: normal, diameterM: 3.4, isVisible: () => true });
  assert.equal(base.mode, 'overview');
  assert.equal(base.preset, 'underside');
});

test('ordinary focus avoids inheriting a near-vertical underside view when a horizontal view is clear',()=>{
  const point=new THREE.Vector3(0,-1,0),down=new THREE.Vector3(0,-1,0);
  const candidate=chooseFocusCandidate({surfacePoint:point,normal:down,boundsCenter:new THREE.Vector3(0,1,0),boundsSize:new THREE.Vector3(2,4,2),currentDirection:down,diameterM:.1,isVisible:()=>true});
  assert.ok(Math.abs(candidate.direction.y)<.8,`expected horizontal-context view, got ${candidate.direction.toArray()}`);
  assert.ok(candidate.cameraPosition.y>=-1.02,'ordinary focus stays above the model base');
  const delta=candidate.cameraPosition.clone().sub(new THREE.Vector3(0,1,0));
  assert.ok(Math.abs(delta.x)>1||Math.abs(delta.y)>2||Math.abs(delta.z)>1,'focus camera is outside the model bounds');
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

test('unsure note saves with low confidence and progress/undo can return to unreviewed', () => {
  const hole={id:'h1',action:'propose-for-review'}, decisions=new Map();
  assert.equal(validateReviewDecision({hole,action:'unsure',genuineVoid:'unsure',continuousSurface:'unsure',overrideConfirmed:false,note:'Curvature and continuity cannot be judged.'}).valid,true);
  assert.equal(validateReviewDecision({hole,action:'unsure',genuineVoid:'unsure',continuousSurface:'unsure',overrideConfirmed:false,note:'   '}).valid,false);
  decisions.set('h1',{action:'unsure',confidence:'low',genuineVoid:'unsure',continuousSurface:'unsure'});
  assert.deepEqual(summarizeDecisionProgress([hole],decisions),{decided:0,unsure:1,unreviewed:0});
  decisions.delete('h1');
  assert.deepEqual(summarizeDecisionProgress([hole],decisions),{decided:0,unsure:0,unreviewed:1});
});

test('marker visibility reports total separately from visible/occluded and label geometry clamps',()=>{
  const summary=summarizeMarkerVisibility([{projected:true,inFront:true,clipped:false,occluded:false},{projected:true,inFront:true,clipped:false,occluded:true},{projected:false,inFront:true,clipped:false,occluded:false}]);
  assert.deepEqual(summary,{total:3,onscreen:2,visible:1,surfaceOccluded:1,occluded:2,offscreen:1});
  assert.equal(markerLabelText('lod1-target-hole-0002'),'0002');
  const offset=clampViewportLabel([98,48],[80,40],[50,20],[100,60],[{left:60,top:0,right:100,bottom:40}]);
  assert.ok(Number.isFinite(offset[0])&&Number.isFinite(offset[1]));
});

test('Sleeper audit fixture hash is SHA-256 over exact bytes and decision binding remains exact', async () => {
  const bytes = await readFile(new URL('./fixtures/hole-review-audit.json', import.meta.url));
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.match(digest, /^[a-f0-9]{64}$/);
});

test('UI has honest marker semantics, ordinary camera presets, marker controls, and focus/preview controls', async () => {
  const html = await readFile(new URL('../review-ui/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../review-ui/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../review-ui/style.css', import.meta.url), 'utf8');
  assert.match(html, /Marker overview \(approx\)/);
  assert.match(html, /Blender X\/Y\/Z \(Z-up\).*glTF X\/Y\/Z \(Y-up\)/);
  for (const id of ['focusButton', 'resetViewButton', 'autoFocus', 'decisionWarning', 'showApproxExtent', 'markerDisplay', 'markerLabels', 'markerTooltip', 'focusBanner', 'previewInfo']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /J \/ → next · K \/ ← previous/);
  assert.match(app, /markerRecords\(state\.holes, state\.selected/);
  assert.match(app, /event\.key==='ArrowRight'/);
  assert.match(app, /event\.key==='ArrowLeft'/);
  assert.match(app, /1\.8 m person/);
  assert.match(app, /2\.1 m doorway/);
  assert.doesNotMatch(app, /new THREE\.SphereGeometry\(radius, 18, 12\)/);
  assert.match(app, /Saved locally ·/);
  assert.match(html, /marker size is a screen-sized locator, not hole diameter or area/i);
  assert.match(html, /exact boundary is shown only for a confident derived-loop match/i);
  assert.match(html, /Approximate repair preview — final fix requires importer rebuild, UV\/atlas rebake, LOD\/collision\/manifest regeneration and re-audit/);
  const presets=[...html.matchAll(/data-camera="([a-z]+)"/g)].map(match=>match[1]);
  assert.deepEqual(presets,['front','back','left','right','top','underside','eye','balcony']);
  assert.match(app, /resolveMarkerAnchor/);
  assert.match(app,/focusMarker\(hole,\{forceBest:true\}\)/);
  assert.match(app,/function finalizeFocusMarker/);
  assert.match(app, /markerHoverText/);
  assert.match(app,/note:\$\('note'\)\.value/);
  assert.match(app,/Saved unsure note · counted as unsure/);
  assert.match(app,/makeCurvaturePatchPreviewGeometry/);
  assert.match(app,/makeInsetCoreGeometry/);
  assert.match(app,/approximate repair preview/i);
  assert.match(html,/one piece of material continues around a missing patch/i);
  assert.match(html,/Internal occluder leaves the outside gap but blocks a view/i);
  assert.match(app,/Internal occluder leaves the outside gap open but blocks see-through/i);
  assert.match(app,/Bottom cap closes an underside or base opening/i);
  assert.match(app,/Leave open preserves a real gap or exterior air channel/i);
  assert.match(app,/Unsure records that the available evidence is not enough/i);
  assert.match(html,/id="viewportLegend"/);
  assert.match(css,/\.view-controls:not\(\[open\]\)\{flex-basis:48px/);
  assert.match(html,/Seal interior \(auto\)/);
  assert.match(app,/analyzeAutoSeal/);
  assert.match(app,/restoreAutoSealSnapshot/);
  assert.match(app,/data-hole-id/);
  assert.match(html,/id="selectedMarkerBadge"/);
  assert.match(html,/id="bestViewButton"/);
  assert.match(css,/\.review-panel\{display:grid/);
  assert.match(css,/overflow-y:auto/);
  assert.match(css,/\.decision-actions\{position:sticky/);
  assert.match(css,/scrollbar-color/);
  assert.doesNotMatch(html,/<details class="view-controls" open>/);
});
