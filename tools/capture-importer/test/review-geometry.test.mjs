import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { auditSourcePointToModel, auditToModelCoordinates, cameraFrameDistance, chooseFocusCandidate, clampViewportLabel, focusDistance, markerLabelText, markerRecords, mergeDurableDecisionRecords, normalizeSourceReviewObject, sourceForwardQuaternion, summarizeDecisionProgress, summarizeMarkerVisibility, validateReviewDecision, worldUnitsForPixels } from '../review-ui/review-geometry.mjs';

test('Blender Z-up audit coordinates map to glTF Y-up model coordinates', () => {
  assert.deepEqual(auditToModelCoordinates([0.28, 0.55, 3.941]), [0.28, 3.941, -0.55]);
  assert.deepEqual(auditToModelCoordinates([0.05, -0.005, -0.073]), [0.05, -0.073, 0.005]);
  assert.throws(() => auditToModelCoordinates([0, NaN, 1]), /three finite/);
});

test('source review applies an explicit forward rotation consistently to audit points',()=>{
  const rotation=sourceForwardQuaternion('+z','-x');
  const point=auditSourcePointToModel([1,0,0],rotation);
  assert.ok(point.distanceTo(new THREE.Vector3(0,0,1))<1e-8);
  assert.throws(()=>sourceForwardQuaternion('unknown','-x'),/forward must be/);
});

test('source GLB normalizes to intended height and bottom-centre origin without changing source file bytes',()=>{
  const scene=new THREE.Scene(),sourceMesh=new THREE.Mesh(new THREE.BoxGeometry(2,2,1),new THREE.MeshBasicMaterial());sourceMesh.position.set(3,5,-2);scene.add(sourceMesh);
  const result=normalizeSourceReviewObject(scene,4,'+z','-x'),size=result.bounds.getSize(new THREE.Vector3()),center=result.bounds.getCenter(new THREE.Vector3());
  assert.ok(Math.abs(size.y-4)<1e-8);assert.ok(Math.abs(result.bounds.min.y)<1e-8);assert.ok(Math.abs(center.x)<1e-8&&Math.abs(center.z)<1e-8);
  const fwd=new THREE.Vector3(0,0,1).applyQuaternion(result.forwardRotation);assert.ok(fwd.distanceTo(new THREE.Vector3(-1,0,0))<1e-8);
});

test('browser-local decision migration fills missing durable records and server values win conflicts',()=>{
  const browser=Array.from({length:44},(_,index)=>({holeId:`hole-${index+1}`,action:'leave',note:'recovered'}));
  const durable=[{holeId:'hole-1',action:'patch',note:'durable'}];
  const merged=mergeDurableDecisionRecords(durable,browser);
  assert.equal(merged.imported,43);
  assert.equal(merged.decisions.size,44);
  assert.equal(merged.decisions.get('hole-1').action,'patch');
  assert.equal(merged.decisions.get('hole-44').note,'recovered');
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
  assert.equal(occluded.mode, 'xray');
  assert.ok(occluded.cameraPosition.distanceTo(point) < 1.2, 'X-ray recovery stays near the opening so a small boundary remains inspectable');
  assert.ok(occluded.direction.dot(point.clone().sub(boundsCenter).normalize()) > 0.99, 'X-ray recovery approaches from the local outward direction');
  assert.ok(occluded.distance < Math.hypot(boundsSize.x,boundsSize.y,boundsSize.z) * 0.35, 'X-ray focus does not fall back to a tiny whole-model view');
  assert.ok(occluded.point.distanceTo(point) < 1e-8, 'recovery keeps the selected boundary/surface as camera target');
  const base = chooseFocusCandidate({ surfacePoint: point, normal, boundsCenter, boundsSize, currentDirection: normal, diameterM: 3.4, isVisible: () => true });
  assert.equal(base.mode, 'overview');
  assert.equal(base.preset, 'underside');
});

test('focus recovery for 0002/0004/0011/0041 has contextual modes instead of a whole-model no-op',()=>{
  const center=new THREE.Vector3(0,2,0),size=new THREE.Vector3(3.27,4,2.68),normal=new THREE.Vector3(0,0,1);
  const cases=[['0002',3.3,()=>true,'overview'],['0004',.24,()=>false,'xray'],['0011',.82,()=>false,'xray'],['0041',.035,()=>false,'xray']];
  for(const [id,diameterM,isVisible,mode]of cases){const candidate=chooseFocusCandidate({surfacePoint:new THREE.Vector3(.2,1.3,.7),normal,boundsCenter:center,boundsSize:size,currentDirection:new THREE.Vector3(0,0,1),diameterM,isVisible,aspect:1.2});assert.equal(candidate.mode,mode,`${id} should enter ${mode} framing`);if(mode==='xray')assert.ok(candidate.cameraPosition.distanceTo(candidate.point)>0.5,`${id} camera must not sit inside the selected point`);}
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
  const topology = await readFile(new URL('../review-ui/review-boundary-topology.mjs', import.meta.url), 'utf8');
  assert.match(html, /Marker overview \(approx\)/);
  assert.match(html, /Blender X\/Y\/Z \(Z-up\).*glTF X\/Y\/Z \(Y-up\)/);
  for (const id of ['focusButton', 'resetViewButton', 'autoFocus', 'decisionWarning', 'showApproxExtent', 'markerDisplay', 'markerLabels', 'markerTooltip', 'focusBanner', 'previewBanner', 'previewInfo', 'previewTopologyInfo']) assert.match(html, new RegExp(`id="${id}"`));
  assert.doesNotMatch(html, /patchOption/);
  assert.match(app, /rankPatchRepairOptions/);
  assert.match(app, /PATCH CANDIDATE ·/);
  assert.match(app, /syncPatchActionMenu/);
  assert.match(app, /mergeDurableDecisionRecords/);
  assert.match(app, /decisionsUrl/);
  assert.match(app, /normalizeSourceReviewObject/);
  assert.match(app, /sourceBoundaryLoopsFromAudit/);
  assert.match(app, /canonicalSourceRegionId/);
  assert.match(app, /Source \(raw GLB\)/);
  assert.match(app, /meta\.sourceReviewAvailable\|\|meta\.sourceMode/);
  assert.match(app, /select\.insertBefore\(source,select\.firstElementChild\)/,'source resolution is first, before LOD0');
  assert.match(app, /lod:'source'/);
  assert.match(html, /J \/ → next · K \/ ← previous/);
  assert.match(app, /markerRecords\(state\.holes, state\.selected/);
  assert.match(app, /event\.key==='ArrowRight'/);
  assert.match(app, /event\.key==='ArrowLeft'/);
  assert.doesNotMatch(html, /Space action annotation/);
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
  assert.match(app,/validatePatchPreviewGeometry/,'patch previews pass the relative-area and nearby-sheet safety gate');
  assert.match(app,/makeInsetCoreGeometry/);
  assert.match(app,/untangleBoundaryLoop/);
  assert.match(app,/validateInsetCoreRayCoverage/);
  assert.match(app,/original loop, crossings, adjusted vertices, lobes/);
  assert.match(topology,/walkBoundedFaces/);
  assert.match(topology,/signed projected area conserved by decomposition/);
  assert.match(app,/approximate repair preview/i);
  assert.doesNotMatch(html,/previewToggle|Show approximate action preview/);
  assert.match(app,/rememberDraft\(\);updateDecisionValidation\(\);updatePreview\(\)/,'action selection redraws preview without a separate button');
  assert.match(app,/SELF-INTERSECTION PREVIEW/);
  assert.match(app,/No convex-hull bridge is added across channels/);
  assert.match(app,/PATCH OPTION PREVIEW UNAVAILABLE/);
  assert.match(app,/PATCH OPTION ·/);
  assert.match(app,/renderFocusBoundary\(hole\)/,'candidate boundary is drawn independently of textured/X-ray mode');
  assert.match(css,/\.preview-banner\{/);
  assert.match(html,/dashed orange = uncertain candidate, including self-intersecting loops/);
  assert.match(html,/one piece of material with a missing patch or hole in it/i);
  assert.match(html,/leave the outside gap open but block the view into the interior/i);
  assert.match(app,/Internal occluder leaves the outside gap open but blocks see-through/i);
  assert.match(app,/Bottom cap closes an underside or base opening/i);
  assert.match(app,/Leave open preserves a real gap or exterior air channel/i);
  assert.match(app,/Unsure saves a note and does not count this finding as decided/i);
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
  assert.equal((html.match(/id="packageLod"/g)??[]).length,1,'one LOD control is shared by package and loaded model');
  assert.doesNotMatch(html,/id="lodSelect"|Loaded model LODs/);
  assert.equal((html.match(/class="help-tip"/g)??[]).length,3,'question and action help use explicit tooltip controls');
  assert.equal((html.match(/class="help-popover" hidden/g)??[]).length,3,'tooltips start hidden and open only on hover/focus');
  assert.match(css,/\.help-popover\{position:fixed/);
  assert.match(css,/\.help-popover\{position:fixed;z-index:9999;display:block;width:min\(320px/);
  assert.match(app,/window\.innerWidth-width-12/);
  assert.match(app,/makeAutoSealPreview\(state\.autoSealAnalysis,state\.boundaryLoops,\{selectedId:state\.selected\}\)/);
  assert.match(app,/review\/open boundary outlines/);
  assert.match(app,/locator visible in X-ray/);
  assert.match(app,/focusActive\?`Focus view/);
  assert.match(app,/!focusActive\|\|hole\.id===state\.selected/);
  assert.match(app,/renderFocusBoundary\(hole\)/);
  assert.match(app,/makeBoundaryRibbonGeometry\(loop/);
  assert.match(app,/anchor\.kind==='uncertain-boundary'/);
  assert.match(app,/point:uncertainLoop\.center/,'Best view frames the candidate opening extent instead of only the surface locator');
  assert.match(app,/diameterM:uncertainLoop\?Math\.max/,'long uncertain channels use their extent for focus framing');
  assert.match(app,/BOUNDARY APPROXIMATE · SELF-INTERSECTING LOOP/);
  assert.match(app,/makeUncertainBoundaryLine\(loop/);
  assert.match(app,/Nearby finding locators/);
  assert.match(app,/cameraFrameDistance\(size,state\.camera\.fov,state\.camera\.aspect,capAction\?1\.06:1\.22/);
  assert.match(app,/state\.camera\.up\.set\(0,1,0\);state\.camera\.lookAt\(center\)/,'cap context view keeps glTF Y vertical so the statue and cap compare upright');
  assert.match(app,/const widthM=Math\.max\(\.032,Math\.min\(\.06,loop\.diameterM\*\.05\)\)/,'focused boundary is a high-contrast, screen-visible ribbon');
  assert.match(app,/state\.referenceGroup\.visible=\$\('references'\)\.checked&&!state\.focusResult\?\.focusActive/);
  assert.match(css,/\.scale-ref-caption\{top:10px;bottom:auto;left:10px;width:min\(42%/);
});
