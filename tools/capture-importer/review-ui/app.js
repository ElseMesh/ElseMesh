import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { fetchReviewSelection } from './review-loader.mjs';
import { auditSourcePointToModel, cameraFrameDistance, chooseFocusCandidate, clampLabelOffset, clampViewportLabel, focusDistance, markerLabelText, markerRecords, mergeDurableDecisionRecords, nearestMarkerAtPixel, nearestSurfacePoint, normalizeSourceReviewObject, rankHoles, summarizeDecisionProgress, summarizeMarkerVisibility, validateReviewDecision, worldUnitsForPixels } from './review-geometry.mjs';
import { deriveBoundaryLoops, loopPreviewQuality, makeLoopPreviewGeometry, makeCurvaturePatchPreviewGeometry, makeInsetCoreGeometry, matchAuditHoleToLoop, resolveMarkerAnchor, validatePatchPreviewGeometry } from './review-repair-preview.mjs';
import { classifyBoundaryLobes, parsePatchActionValue, rankPatchRepairOptions, serializeBoundaryTopologyProvenance, untangleBoundaryLoop, validateInsetCoreRayCoverage } from './review-boundary-topology.mjs';
import { analyzeAutoSeal, applyAutoSealDecisions, makeAutoSealPreview, makeBoundaryRibbonGeometry, makeUncertainBoundaryLine, restoreAutoSealSnapshot } from './review-auto-seal.mjs';

const $ = (id) => document.getElementById(id);
const state = { glbs: [], audit: null, auditBytes: null, auditHash: null, object: null, scene: null, renderer: null, camera: null, controls: null, holes: [], decisions: new Map(), durableDecisions: new Map(), drafts: new Map(), undo: [], autoSealSnapshot: null, autoSealAnalysis: null, autoSealBatchPreview: false, boundaryAnalysis: null, selected: null, hoveredId: null, focusResult: null, markerAnchors: new Map(), boundaryLoops: [], previewMatch: null, previewTopology: null, previewValidation: null, patchOptionId: 'all-simple-faces', markerGroup: null, previewGroup: null, focusBoundaryGroup: null, referenceGroup: null, clipping: null, viewMode: 'textured', preview: false, initialMaterials: new Map(), frame: 0, serverLoad: null, serverMeta: null, currentGlbName: null, currentAuditName: null, loading: false, heightM: null, bounds: null, sourceForwardRotation: null, settingCamera: false };
const viewport = $('viewport');
let renderer, webglAvailable = true;
try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false }); }
catch { webglAvailable = false; renderer = fallbackRenderer(); }
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor(0x202832, 1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;
renderer.localClippingEnabled = true;
viewport.append(renderer.domElement);
state.renderer = renderer;
state.scene = new THREE.Scene();
state.scene.background = new THREE.Color(0x202832);
state.camera = new THREE.PerspectiveCamera(42, 1, 0.005, 1000);
state.camera.position.set(0, 1.8, 7);
state.controls = new OrbitControls(state.camera, renderer.domElement);
state.controls.enableDamping = true;
state.controls.target.set(0, 1.6, 0);
state.controls.addEventListener('start', () => { if (!state.settingCamera) { setActivePreset(null); $('markerTooltip').hidden=true; if (state.selected) { setFocusStatus(''); updateSelectedMarkerBadge(); } } });
state.controls.addEventListener('change',()=>{if(state.selected)updateSelectedMarkerBadge();});
state.scene.add(new THREE.HemisphereLight(0xe4efff, 0x343b44, 2.0));
const key = new THREE.DirectionalLight(0xfff2dc, 2.7); key.position.set(-3, 5, 4); state.scene.add(key);
const fill = new THREE.DirectionalLight(0xb3d4ff, 1.1); fill.position.set(4, 2, -3); state.scene.add(fill);
state.markerGroup = new THREE.Group(); state.scene.add(state.markerGroup);
state.previewGroup = new THREE.Group(); state.scene.add(state.previewGroup);
state.focusBoundaryGroup = new THREE.Group(); state.scene.add(state.focusBoundaryGroup);
state.referenceGroup = new THREE.Group(); state.scene.add(state.referenceGroup);

function renderLoop() {
  requestAnimationFrame(renderLoop);
  if ($('turntable').checked && state.object) { const target=state.controls.target,offset=state.camera.position.clone().sub(target).applyAxisAngle(new THREE.Vector3(0,1,0),.004);state.camera.position.copy(target).add(offset);state.camera.lookAt(target);if(Date.now()-(state.lastMarkerRefresh??0)>500){state.lastMarkerRefresh=Date.now();renderMarkers();} }
  state.controls.update();
  scaleMarkerSprites();
  renderer.render(state.scene, state.camera);
}
renderLoop();

function resize() {
  const width = Math.max(1, viewport.clientWidth), height = Math.max(1, viewport.clientHeight);
  renderer.setSize(width, height, false);
  state.camera.aspect = width / height;
  state.camera.updateProjectionMatrix();
}
function fallbackRenderer(){const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');return{domElement:canvas,clippingPlanes:[],setPixelRatio(){},setClearColor(){},setSize(w,h){canvas.width=w;canvas.height=h;ctx.fillStyle='#202832';ctx.fillRect(0,0,w,h);ctx.fillStyle='#d5e0ea';ctx.textAlign='center';ctx.font='14px system-ui';ctx.fillText('WebGL preview unavailable in this browser session',w/2,h/2-8);ctx.fillText('Audit and decision forms remain available.',w/2,h/2+18)},render(){},set localClippingEnabled(_value){}}}
new ResizeObserver(resize).observe(viewport); resize();

async function sha256(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, '0')).join('');
}

async function loadAudit(file) {
  assertMatchingLods(state.currentGlbName, file.name);
  const bytes = await file.arrayBuffer();
  const audit = JSON.parse(new TextDecoder().decode(bytes));
  if (audit.protocol !== 'elsemesh.capture-mesh-audit/1' || !Array.isArray(audit.objects)) throw new Error('Unsupported or incomplete audit JSON. Expected elsemesh.capture-mesh-audit/1.');
  state.audit = audit; state.auditBytes = bytes; state.auditHash = await sha256(bytes); state.currentAuditName=file.name;
  state.drafts.clear();state.autoSealSnapshot=null;state.autoSealAnalysis=null;state.autoSealBatchPreview=false;$('undoAutoSealButton').disabled=true;$('autoSealSummary').textContent='Auto seal is local only. It never writes geometry or changes the package.';
  if ((!state.serverMeta || $('objectId').value === 'capture-object') && audit.objects[0]?.object) $('objectId').value = audit.objects[0].object;
  $('objectId').disabled=!!state.serverMeta?.decisionsUrl;
  state.holes = audit.objects.flatMap(object => (object.holes ?? []).map(hole => ({ ...hole, reportObject: object.object })));
  const keyName = localDecisionKey();
  let local = new Map();
  try { const saved = JSON.parse(localStorage.getItem(keyName) ?? '{}'); local = new Map((saved.decisions ?? []).map(item => [item.holeId, item])); }
  catch { local = new Map(); }
  state.decisions = local;
  if(state.serverMeta?.decisionsUrl){
    const response=await fetch(state.serverMeta.decisionsUrl);
    if(!response.ok)throw new Error(`Decision store ${state.serverMeta.decisionsUrl} failed: HTTP ${response.status} ${response.statusText}`);
    const durable=await response.json();
    if(durable.objectId!==state.serverMeta.objectId||durable.auditHash!==state.auditHash||String(durable.lod)!==String(state.serverMeta.lod)||!Array.isArray(durable.decisions))throw new Error('Durable decision store identity does not match the loaded package/source, audit, object and LOD.');
    state.durableDecisions=new Map(durable.decisions.map(item=>[item.holeId,item]));
    const merged=mergeDurableDecisionRecords(durable.decisions,[...local.values()]);
    state.decisions=merged.decisions;
    if(merged.imported){await writeDurableSnapshot(merged.decisions);setStatus(`Recovered ${merged.imported} browser-local decision(s) into the durable local decision file.`);}
    persistLocalSnapshot();
  }
  if(state.object)await deriveReviewLoops(state.currentGlbName??'');
  renderHoleList(); renderMarkers(); updateStatus(); updateLoadedMeta(); updateLoadControls();
}

function localDecisionKey(){return `elsemesh-hole-decisions:${$('objectId').value}:${state.auditHash}`;}
function persistLocalSnapshot(){if(!state.audit)return;localStorage.setItem(localDecisionKey(),JSON.stringify(serializeDecisions()));}
async function writeDurableSnapshot(decisions=state.decisions){
  if(!state.serverMeta?.decisionsUrl)return;
  const removedHoleIds=[...state.durableDecisions.keys()].filter(id=>!decisions.has(id));
  const response=await fetch(state.serverMeta.decisionsUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({objectId:state.serverMeta.objectId,auditHash:state.auditHash,lod:state.serverMeta.lod,decisions:[...decisions.values()],removedHoleIds})});
  if(!response.ok){let detail='';try{detail=(await response.json()).error??'';}catch{}throw new Error(`Durable decision save failed at ${state.serverMeta.decisionsUrl}: HTTP ${response.status}${detail?` · ${detail}`:''}`);}
  const result=await response.json();state.durableDecisions=new Map(result.decisions.map(item=>[item.holeId,item]));state.decisions=new Map(result.decisions.map(item=>[item.holeId,item]));
}

function visibleHoles() {
  const query = $('search').value.toLowerCase();
  const classification = $('classificationFilter').value, filter = $('decisionFilter').value, queue=$('queueSort').value;
  const filtered=state.holes.filter(hole => {
    const decision = state.decisions.get(hole.id);
    const text = `${hole.id} ${hole.reason ?? ''} ${hole.locationM ?? ''}`.toLowerCase();
    return (!query || text.includes(query)) && (classification === 'all' || hole.action === classification) &&
      (filter === 'all' || (filter === 'decided' ? !!decision && decision.action !== 'unsure' && decision.genuineVoid !== 'unsure' && decision.continuousSurface !== 'unsure' : filter === 'unsure' ? !!decision && decision.action === 'unsure' : !decision));
  });
  return rankHoles(filtered,queue);
}
function renderHoleList() {
  const list = $('holeList'); list.replaceChildren();
  if (!state.audit) { list.innerHTML = '<li class="empty-list">Load an audit JSON to see findings.</li>'; return; }
  for (const hole of visibleHoles()) {
    const item = document.createElement('li'); item.className = hole.id === state.selected ? 'selected' : ''; item.dataset.holeId=hole.id;
    const decision = state.decisions.get(hole.id);
    const symbol = hole.action === 'leave' ? '◆' : hole.action === 'auto-patch' ? '○' : '●';
    item.innerHTML = `<span class="badge ${escapeClass(hole.action)}">${symbol}</span><span class="id"></span><span class="meta"></span>`;
    item.querySelector('.id').textContent = hole.id;
    item.querySelector('.meta').textContent = `${format(hole.diameterM, 'm')} · ${format(hole.areaM2, 'm²')} · ${hole.action}${decision ? ` · decision: ${decision.action}` : ''}`;
    item.addEventListener('click', () => selectHole(hole.id)); list.append(item);
  }
  const progress=summarizeDecisionProgress(state.holes,state.decisions);
  $('progress').textContent = `${progress.decided} decided · ${progress.unsure} unsure · ${progress.unreviewed} unreviewed`;
  document.querySelector(`#holeList [data-hole-id="${CSS.escape(state.selected??'')}"]`)?.scrollIntoView({block:'nearest'});
}
function format(value, unit = '') { return Number.isFinite(value) ? `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 4 })}${unit}` : 'unknown'; }
function val(value, unit = '') { return value === undefined || value === null ? 'unknown' : format(value, unit); }
function escapeClass(value) { return /^[a-z-]+$/.test(value ?? '') ? value : ''; }
function yesNo(value) { return value === true ? 'yes' : value === false ? 'no' : 'unknown'; }
function textCell(dl, label, value) { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = label; dd.textContent = value; dl.append(dt, dd); }
function selectHole(id) {
  const hole = state.holes.find(item => item.id === id); if (!hole) return;
  if(state.selected===id){if($('autoFocus').checked&&state.object)focusMarker(hole);return;}
  rememberDraft();
  state.selected = id;
  if(state.autoSealBatchPreview)updatePreview();
  if ($('autoFocus').checked && state.object) focusMarker(hole); else { state.focusResult=null; setFocusStatus(''); }
  renderHoleList(); renderEvidence(hole); renderMarkers(); updateLoadControls(); loadDecisionForm(hole);
}
function renderEvidence(hole) {
  const target = $('evidence'); target.replaceChildren(); const title = document.createElement('h2'); title.textContent = 'Evidence'; target.append(title);
  const dl = document.createElement('dl');
  const component = state.audit.objects.find(object => object.object === hole.reportObject);
  const values = [
    ['ID', hole.id], ['Audit location (Blender X/Y/Z, Z-up, m)', (hole.locationM ?? []).map(v => format(v, '')).join(', ') || 'unknown'],
    ['Model centroid (glTF X/Y/Z, Y-up, m)', reviewPoint(hole.locationM).toArray().map(v => format(v, '')).join(', ')],
    ['LOD/report object', hole.reportObject ?? 'unknown'], ['Max dimension', val(hole.diameterM, ' m')], ['Area', val(hole.areaM2, ' m²')],
    ['Perimeter', val(hole.perimeterM, ' m')], ['Boundary complexity', hole.boundaryEdges === undefined ? 'unknown' : `${hole.boundaryEdges} edges / ${hole.boundaryVertices ?? 'unknown'} vertices`],
    ['Component/sheet', component?.connectedComponents === undefined ? 'unknown' : `${component.connectedComponents} components; per-hole sheet unknown`],
    ['Nearby component', hole.nearbySeparateComponent === undefined ? 'unknown' : `${yesNo(hole.nearbySeparateComponent)}; distance ${val(hole.nearbyComponentDistanceM, ' m')}`],
    ['Nearby non-manifold', 'unknown (not attributed per hole in this audit schema)'], ['Normal coherence', hole.normalSpreadDegrees === undefined ? 'unknown' : `${format(hole.normalSpreadDegrees, '°')} spread`],
    ['Curvature discontinuity', 'unknown (not measured in this audit schema)'], ['Weld risk', hole.nearbySeparateComponent === true ? 'high: separate surface nearby' : hole.nearbySeparateComponent === false ? 'not flagged by current proximity test' : 'unknown'],
    ['Self-intersection risk', hole.selfIntersection === undefined ? 'unknown' : yesNo(hole.selfIntersection)], ['Visual impact', 'unknown (rank is a size/classification heuristic)'],
    ['Eye / balcony / top / backlit visibility', 'unknown (no per-view projection evidence in audit JSON)'], ['Audit classification', hole.action ?? 'unknown'], ['Rationale', hole.reason ?? 'unknown'],
  ];
  const focus=state.focusResult?.holeId===hole.id?state.focusResult:null;
  const anchor=markerPositionInfo(hole);
  values.splice(3,0,['Marker anchor',`${anchor.kind} locator; ${anchor.centroidFlag}; ${anchor.match?.confident?`${Math.round(anchor.match.confidence*100)}% loop match`:'no confident loop match'}`]);
  values.splice(4,0,['Nearby finding locators',nearbyFindingSummary(hole,anchor.point)]);
  if(focus)values.splice(4,0,['Focus view',focus.visible?`surface line of sight; nearest mesh surface ${focus.distanceFromCentroid.toFixed(3)} m from centroid`:focus.reason??'centroid-only fallback']);
  for (const [label, value] of values) textCell(dl, label, value);
  target.append(dl);
}
function loadDecisionForm(hole) {
  const saved = state.decisions.get(hole.id);
  const decision = state.drafts.get(hole.id) ?? saved ?? { action: 'unsure', method: 'curvature-aware', genuineVoid: 'unsure', continuousSurface: 'unsure', confidence: 'medium', note: '' };
  state.patchOptionId=decision.patchCandidateId??state.patchOptionId;
  $('action').value = decision.action==='patch'?'patch':decision.action; $('method').value = decision.action==='patch'?(decision.method??'curvature-aware'):'not-applicable'; $('genuineVoid').value = decision.genuineVoid ?? 'unsure'; $('continuousSurface').value = decision.continuousSurface ?? 'unsure'; $('confidence').value = decision.confidence ?? 'medium'; $('note').value = decision.note ?? ''; $('overrideConfirm').checked = decision.overrideConfirmed === true;
  updateActionHelp();
  $('decisionState').textContent = saved ? saved.action === 'unsure' ? 'Saved unsure note · counted as unsure' : 'Saved locally' : 'Unsaved';
  $('undoDecision').disabled = !state.undo.some(item => item.holeId === hole.id); $('resetDecision').disabled = false; $('previewOpacity').disabled=false;
  updateDecisionValidation();
  updatePreview();
}
function rememberDraft(){if(!state.selected||!state.holes.some(hole=>hole.id===state.selected))return;const selected=parsePatchActionValue($('action').value);state.drafts.set(state.selected,{action:selected.action,patchCandidateId:selected.candidateId??state.patchOptionId,method:$('method').value,genuineVoid:$('genuineVoid').value,continuousSurface:$('continuousSurface').value,confidence:$('confidence').value,note:$('note').value,overrideConfirmed:$('overrideConfirm').checked});}
function updateActionHelp(){const selected=parsePatchActionValue($('action').value),help={patch:'Patch fills a missing surface. Choose a candidate in the Action menu; the preview is approximate and final repair needs importer rebuild and atlas rebake.',occluder:'Internal occluder leaves the outside gap open but blocks see-through into the object interior.', 'bottom-cap':'Bottom cap closes an underside or base opening; it does not change collision yet.',leave:'Leave open preserves a real gap or exterior air channel.',unsure:'Unsure saves a note and does not count this finding as decided.'};$('actionHelp').textContent=help[selected.action]??help.unsure;}
function updateDecisionValidation() {
  const hole = state.holes.find(item => item.id === state.selected); if (!hole) return;
  const selected=parsePatchActionValue($('action').value),result = validateReviewDecision({hole, action:selected.action, genuineVoid:$('genuineVoid').value, continuousSurface:$('continuousSurface').value, overrideConfirmed:$('overrideConfirm').checked,note:$('note').value});
  $('overrideLabel').hidden = !result.riskyPatch;
  $('decisionWarning').hidden = result.errors.length === 0;
  $('decisionWarning').textContent = result.errors.join(' ');
  $('saveDecision').disabled = !result.valid;
  $('saveDecision').title = result.errors.join(' ');
  if(result.valid&&state.drafts.has(hole.id)&&!state.decisions.has(hole.id))$('decisionState').textContent='Unsaved changes';
}

async function loadGlbs(files) {
  state.glbs = [...files].filter(file => file.name.toLowerCase().endsWith('.glb'));
  if (!state.glbs.length) throw new Error('Choose at least one .glb file.');
  const preferred = state.glbs.find(file => /lod1/i.test(file.name)) ?? state.glbs[0];
  assertMatchingLods(preferred.name,state.currentAuditName);
  const lod=preferred.name.match(/lod([0-3])/i)?.[1];if(lod!==undefined)$('packageLod').value=lod;
  await loadGlb(preferred);
}
async function loadGlb(file) {
  assertMatchingLods(file.name,state.currentAuditName);
  const url = URL.createObjectURL(file);
  try {
    const gltf = await new GLTFLoader().loadAsync(url);
    if (state.object) state.scene.remove(state.object);
    state.sourceForwardRotation=null;
    if(state.serverMeta?.sourceMode){
      try{const normalized=normalizeSourceReviewObject(gltf.scene,Number(state.serverMeta.intendedHeightM),state.serverMeta.sourceForward,state.serverMeta.targetForward);state.sourceForwardRotation=normalized.forwardRotation;state.object=normalized.root;}catch(error){throw new Error(`Could not normalize source GLB: ${error.message}`);}
    }else state.object = gltf.scene;
    state.scene.add(state.object);
    state.initialMaterials.clear(); state.object.traverse(item => { if (item.isMesh) state.initialMaterials.set(item, item.material); });
    const bounds = new THREE.Box3().setFromObject(state.object), size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3()); state.bounds=bounds.clone();
    state.controls.target.copy(center);
    const height = size.y || 1, distance = height * 2.2;state.heightM=state.serverMeta?.sourceMode?Number(state.serverMeta.intendedHeightM):size.y;
    state.camera.position.copy(center).add(new THREE.Vector3(0, height * .15, distance));
    state.camera.near = Math.max(0.001, height / 2000); state.camera.far = height * 100; state.camera.updateProjectionMatrix();
    $('scaleReadout').textContent = `GLB bounds (model Y-up): ${size.x.toFixed(2)} W × ${size.y.toFixed(2)} H × ${size.z.toFixed(2)} D m`;
    state.currentGlbName=file.name;$('emptyState').hidden=true;$('turntable').disabled=false;$('viewMode').disabled=false;$('markerDepth').disabled=false;$('references').disabled=false;$('clipToggle').disabled=false;$('clipHeight').disabled=!$('clipToggle').checked;
    document.querySelectorAll('[data-camera]').forEach(button=>button.disabled=false);
    state.preview=false;await deriveReviewLoops(file.name);
    buildReferences(bounds); renderMarkers(); applyViewMode(); updateLoadedMeta(); updateLoadControls(); setCamera('front');setStatus(`Loaded ${file.name}; ${height.toFixed(3)} m high. Source bytes were not modified.${webglAvailable ? '' : ' WebGL is unavailable; 3D preview disabled.'}`);
  } finally { URL.revokeObjectURL(url); }
}
async function deriveReviewLoops(fileName){state.boundaryLoops=[];state.boundaryAnalysis=null;state.previewMatch=null;state.markerAnchors.clear();state.focusResult=null;if(!state.object)return;if(state.serverMeta?.sourceMode){const loops=sourceBoundaryLoopsFromAudit();state.boundaryLoops=loops;state.boundaryAnalysis={loops,boundaryEdges:state.audit.objects.reduce((sum,item)=>sum+(item.boundaryEdges??0),0),nonManifoldEdges:state.audit?.summary?.nonManifoldEdges??state.audit.objects.reduce((sum,item)=>sum+(item.nonManifoldEdges??0),0),ignoredBoundaryEdges:state.audit.objects.reduce((sum,item)=>sum+(item.boundaryChains??0),0)};$('previewInfo').textContent=`Canonical source review: ${loops.length}/${state.holes.length} ordered source boundary loops loaded from the Blender audit; ${state.boundaryAnalysis.nonManifoldEdges} non-manifold edges. Loop IDs are source-region fingerprints. Raw GLB is normalized in memory; no source or package file is changed.`;return;}const triangleCount=meshTriangleCount(state.object);if(/lod0/i.test(fileName)||triangleCount>180000){$('previewInfo').textContent='Boundary preview derivation skipped for this dense LOD; use LOD1 for interactive loop matching.';return;}setStatus(`Loaded ${fileName||'GLB'}; deriving review-only boundary loops…`);await new Promise(resolve=>setTimeout(resolve,0));const derived=deriveBoundaryLoops(state.object,{weldToleranceM:Number(state.audit?.thresholds?.auditWeldToleranceM)||4e-7});state.boundaryAnalysis=derived;state.boundaryLoops=derived.loops;$('previewInfo').textContent=`Derived ${derived.loops.length} closed boundary loops from ${derived.boundaryEdges} boundary edges; ${derived.ignoredBoundaryEdges} branched/open edges ignored; ${derived.nonManifoldEdges} non-manifold edges. Source geometry was not changed.`;}
function sourceBoundaryLoopsFromAudit(){const loops=[];for(const hole of state.holes){if(!Array.isArray(hole.boundaryPointsM)||hole.boundaryPointsM.length<3)continue;const points=hole.boundaryPointsM.map(point=>auditSourcePointToModel(point,state.sourceForwardRotation));let normal=new THREE.Vector3();for(let i=0;i<points.length;i++){const a=points[i],b=points[(i+1)%points.length];normal.x+=(a.y-b.y)*(a.z+b.z);normal.y+=(a.z-b.z)*(a.x+b.x);normal.z+=(a.x-b.x)*(a.y+b.y);}if(normal.lengthSq()<1e-14)normal.set(0,1,0);else normal.normalize();loops.push({id:hole.canonicalSourceRegionId,canonicalSourceRegionId:hole.canonicalSourceRegionId,points,center:reviewPoint(hole.locationM),normal,diameterM:hole.diameterM,perimeterM:hole.perimeterM,areaM2:hole.areaM2});}return loops;}
function buildReferences(bounds) {
  state.referenceGroup.clear(); const height = bounds.getSize(new THREE.Vector3()).y; const base = bounds.min.y;
  const x = bounds.getCenter(new THREE.Vector3()).x; const z = bounds.max.z + Math.max(.7, height * .24);
  addLine([[x,base,z],[x,base+1.8,z]],0x77c7ff); addLine([[x+.08,base,z],[x+.08,base+2.1,z]],0xffd277);
  addLine([[x-.1,base,z],[x+.15,base,z]],0xd7e2ee); addLine([[x-.1,base+1.8,z],[x+.15,base+1.8,z]],0x77c7ff); addLine([[x-.1,base+2.1,z],[x+.15,base+2.1,z]],0xffd277);
  // Schematic human outline and doorway are scale references, not anatomy.
  const personX=x+.15,personZ=z+.2;
  const head=new THREE.Mesh(new THREE.SphereGeometry(.11,12,8),new THREE.MeshBasicMaterial({color:0x77c7ff,wireframe:true,depthTest:false}));head.position.set(personX,base+1.68,personZ);state.referenceGroup.add(head);
  addLine([[personX,base+1.56,personZ],[personX,base+.88,personZ]],0x77c7ff);
  addLine([[personX,base+1.4,personZ],[personX-.2,base+1.08,personZ],[personX,base+1.05,personZ],[personX+.2,base+1.38,personZ]],0x77c7ff);
  addLine([[personX,base+.88,personZ],[personX-.16,base,personZ],[personX,base+.88,personZ],[personX+.16,base,personZ]],0x77c7ff);
  addBoxFrame(new THREE.Vector3(x+.35,base+1.05,z),new THREE.Vector3(.9,2.1,.12),0xffd277);
  const humanLabel=makeTextSprite('1.8 m person');humanLabel.userData.markerPixels=[112,20];humanLabel.position.set(personX,base+1.91,personZ);state.referenceGroup.add(humanLabel);
  const doorLabel=makeTextSprite('2.1 m doorway');doorLabel.userData.markerPixels=[124,20];doorLabel.position.set(x+.35,base+2.2,z);state.referenceGroup.add(doorLabel);
  humanLabel.userData.referenceLabel=true;doorLabel.userData.referenceLabel=true;
  $('references').dispatchEvent(new Event('change'));
}
function addLine(points,color) { const geometry=new THREE.BufferGeometry().setFromPoints(points.map(p=>new THREE.Vector3(...p))); const line=new THREE.Line(geometry,new THREE.LineBasicMaterial({color,depthTest:false})); state.referenceGroup.add(line); }
function addBoxFrame(center,size,color) { const geometry=new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x,size.y,size.z)); const line=new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({color,depthTest:false})); line.position.copy(center); state.referenceGroup.add(line); }

function markerPosition(hole) {
  const cached=state.markerAnchors.get(hole.id);if(cached)return cached.point.clone();
  const centroid=reviewPoint(hole.locationM);
  if(state.focusResult?.holeId===hole.id&&state.focusResult.markerPoint)return state.focusResult.markerPoint.clone();
  if(!state.object)return centroid;
  const anchor=resolveMarkerAnchor(hole,state.boundaryLoops,state.object,{forwardRotation:state.serverMeta?.sourceMode?state.sourceForwardRotation:null});state.markerAnchors.set(hole.id,anchor);return anchor.point.clone();
}
function renderMarkers() {
  disposeGroup(state.markerGroup);
  if(!state.object){$('markerCount').textContent='0 markers; load a matching GLB for spatial context';$('selectedMarkerBadge').hidden=true;return;}
  const holes = visibleHoles(), labelMode=$('markerLabels').value,displayMode=$('markerDisplay').value,focusActive=state.focusResult?.focusActive===true;
  const displayHoles=holes.filter(hole=>(!focusActive||hole.id===state.selected)&& (displayMode!=='selected'||hole.id===state.selected)).filter(hole=>displayMode!=='hide-unanchored'||!markerPositionInfo(hole).centroidFlag.startsWith('centroid '));
  state.camera.updateMatrixWorld(true);
  const visibility=new Map(displayHoles.map(hole=>[hole.id,markerVisibility(hole)]));
  const summary=summarizeMarkerVisibility([...visibility.values()]);
  const allLabels=labelMode==='all'?placeMarkerLabels(displayHoles):new Map();
  for (const baseData of markerRecords(state.holes, state.selected, displayHoles.map(hole=>hole.id))) {
    const markerData={...baseData,labelled:baseData.selected||labelMode==='hover'&&baseData.id===state.hoveredId};
    const hole=state.holes.find(item=>item.id===markerData.id), marker=makeMarker(hole,markerData,visibility.get(hole.id)); state.markerGroup.add(marker);
    if(markerData.selected){const previewAction=state.autoSealBatchPreview?state.autoSealAnalysis?.decisions.find(item=>item.holeId===hole.id)?.action:state.selected===hole.id?$('action').value:null,patchPreview=previewAction==='patch';const ring=new THREE.Sprite(new THREE.SpriteMaterial({map:ringTexture(),color:0x48e4ff,depthTest:$('markerDepth').checked,depthWrite:false}));ring.position.copy(markerPosition(hole));ring.userData.markerPixels=patchPreview?[14,14]:[26,26];ring.userData.holeId=hole.id;ring.renderOrder=10;state.markerGroup.add(ring);}
    if(markerData.labelled&&markerData.selected){const label=makeIdSprite(markerData.shortId,$('markerDepth').checked);label.userData.markerPixels=[42,20];label.userData.labelAnchor=markerPosition(hole);label.userData.labelOffsetPx=[30,-24];label.userData.holeId=hole.id;label.renderOrder=12;state.markerGroup.add(label);}
    else if(markerData.labelled){const label=makeIdSprite(markerData.shortId,$('markerDepth').checked);label.userData.markerPixels=[42,20];label.userData.labelAnchor=markerPosition(hole);label.userData.labelOffsetPx=[28,-18];label.userData.holeId=hole.id;label.renderOrder=11;state.markerGroup.add(label);}
    if(labelMode==='all'&&allLabels.has(hole.id)){const label=makeIdSprite(baseData.shortId,$('markerDepth').checked);label.userData.markerPixels=[50,20];label.userData.labelAnchor=markerPosition(hole);label.userData.labelOffsetPx=allLabels.get(hole.id);label.userData.holeId=hole.id;label.renderOrder=11;state.markerGroup.add(label);}
    if($('showApproxExtent').checked && Number.isFinite(hole.diameterM)){const centroid=reviewPoint(hole.locationM),anchor=markerPositionInfo(hole);const radius=Math.max(.02,Math.min(.38,hole.diameterM/2));const extent=new THREE.Mesh(new THREE.SphereGeometry(radius,12,8),new THREE.MeshBasicMaterial({color:0x75dfff,transparent:true,opacity:.08,wireframe:true,depthTest:$('markerDepth').checked,depthWrite:false}));extent.position.copy(centroid);extent.userData.approximateExtent=true;state.markerGroup.add(extent);if(!['near surface','matched boundary'].includes(anchor.centroidFlag)){const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints([centroid,anchor.point]),new THREE.LineDashedMaterial({color:0x75dfff,dashSize:.035,gapSize:.025,depthTest:false}));line.computeLineDistances();line.userData.approximateExtent=true;state.markerGroup.add(line);const badge=makeTextSprite(anchor.centroidFlag.toUpperCase());badge.userData.markerPixels=[180,22];badge.userData.labelAnchor=anchor.point;badge.userData.labelOffsetPx=[14,22];state.markerGroup.add(badge);}}
  }
  const labelledIds=labelMode==='all'?[...allLabels.keys()]:displayHoles.filter(hole=>hole.id===state.selected||labelMode==='hover'&&hole.id===state.hoveredId).map(hole=>hole.id);
  const visibleLabels=labelledIds.filter(id=>visibility.get(id)?.visible).length;
  $('markerCount').textContent=focusActive?`Focus view · ${summary.onscreen} selected locator on-screen${summary.surfaceOccluded?' (surface occluded)':''} · ${Math.max(0,state.holes.length-1)} other markers hidden`:state.viewMode==='xray'?`${summary.visible} locator-visible in X-ray / ${summary.total} findings · ${summary.occluded} clipped or off-screen · ${visibleLabels} ID labels visible`:$('markerDepth').checked?`${summary.visible} surface-visible / ${summary.total} findings · ${summary.occluded} occluded, clipped or off-screen · ${visibleLabels} ID labels visible`:`${summary.onscreen} in viewport / ${summary.total} findings · ${summary.surfaceOccluded} far-side markers dimmed through mesh · ${visibleLabels} ID labels surface-visible`;
  updateSelectedMarkerBadge();
}
function markerVisibility(hole){state.camera.updateMatrixWorld(true);const point=markerPosition(hole),ndc=point.clone().project(state.camera),rect=renderer.domElement.getBoundingClientRect(),px=[(ndc.x+1)*rect.width/2,(1-ndc.y)*rect.height/2],projected=px[0]>=0&&px[0]<=rect.width&&px[1]>=0&&px[1]<=rect.height,inFront=ndc.z>=-1&&ndc.z<=1,clipped=$('clipToggle').checked&&!!state.clipping&&point.y<state.clipping.constant;let occluded=false;if(projected&&inFront&&!clipped&&state.viewMode!=='xray'){const vector=point.clone().sub(state.camera.position),distance=vector.length(),raycaster=new THREE.Raycaster(state.camera.position,vector.normalize(),.005,Math.max(.006,distance-.035));occluded=raycaster.intersectObject(state.object,true).length>0;}return{id:hole.id,projected,inFront,clipped,occluded,px,visible:projected&&inFront&&!clipped&&(!occluded||!$('markerDepth').checked||state.viewMode==='xray')};}
function placeMarkerLabels(holes){state.camera.updateMatrixWorld(true);const rect=renderer.domElement.getBoundingClientRect(),placed=[],result=new Map(),width=42,height=20;for(const hole of holes){const visibility=markerVisibility(hole);if(!visibility.visible)continue;const [x,y]=visibility.px;for(const offset of [[32,-22],[-32,-22],[32,22],[-32,22],[0,-30],[0,30]]){const ox=clampViewportLabel([x,y],offset,[width,height],[rect.width,rect.height],placed);const left=x+ox[0]-width/2,top=y+ox[1]-height/2,box={left,top,right:left+width,bottom:top+height};if(placed.every(other=>box.right<other.left||box.left>other.right||box.bottom<other.top||box.top>other.bottom)){placed.push(box);result.set(hole.id,ox);break;}}}return result;}
function updateSelectedMarkerBadge(){const badge=$('selectedMarkerBadge'),hole=state.holes.find(item=>item.id===state.selected);if(!hole||!state.object){badge.hidden=true;return;}const visibility=markerVisibility(hole),anchor=markerPositionInfo(hole),stateText=visibility.clipped?'clipped':!visibility.projected||!visibility.inFront?'off-screen':state.viewMode==='xray'?'visible in X-ray (approximate)':visibility.occluded?$('markerDepth').checked?'occluded by surface':'far-side, shown dimmed':'visible',boundaryText=anchor.kind==='uncertain-boundary'?' · boundary approximate / self-intersecting':'';$('selectedMarkerText').textContent=`${markerLabelText(hole.id)} · selected locator ${stateText}${boundaryText}`;$('revealMarkerButton').textContent=$('markerDepth').checked?'Depth-test off':'Depth-test on';badge.title=`${hole.id}; ${stateText}; ${anchor.centroidFlag}; locator is approximate and is not the exact boundary`;$('selectedMarkerBadge').hidden=false;}
function reviewPoint(locationM){return auditSourcePointToModel(locationM,state.serverMeta?.sourceMode?state.sourceForwardRotation:null);}
function markerPositionInfo(hole){markerPosition(hole);return state.markerAnchors.get(hole.id)??{point:reviewPoint(hole.locationM),centroidFlag:'unknown'};}
function nearbyFindingSummary(hole, point){const nearby=state.holes.filter(item=>item.id!==hole.id).map(item=>({id:item.id,distance:markerPositionInfo(item).point.distanceTo(point)})).sort((a,b)=>a.distance-b.distance).slice(0,3);return nearby.length?`${nearby.map(item=>`${markerLabelText(item.id)} ${item.distance.toFixed(2)} m`).join('; ')} (locator-to-locator distances; openings may be larger)`:'unknown';}
function displayMarkerHoles(){const mode=$('markerDisplay').value;return visibleHoles().filter(hole=>mode!=='selected'||hole.id===state.selected).filter(hole=>mode!=='hide-unanchored'||!markerPositionInfo(hole).centroidFlag.startsWith('centroid '));}
function projectedMarkerRecords(clientX,clientY){if(!state.object)return[];state.camera.updateMatrixWorld(true);const rect=renderer.domElement.getBoundingClientRect(),pointer=[clientX-rect.left,clientY-rect.top];return displayMarkerHoles().map(hole=>{const p=markerPosition(hole).clone().project(state.camera);return{id:hole.id,pixel:[(p.x+1)*rect.width/2,(1-p.y)*rect.height/2],depth:p.z,point:markerPositionInfo(hole).point};}).filter(item=>item.depth>=-1&&item.depth<=1);}
function markerStateLabel(hole){const decision=state.decisions.get(hole.id);if(!decision)return'unreviewed';if(decision.action==='unsure'||decision.genuineVoid==='unsure'||decision.continuousSurface==='unsure')return'unsure note';return'decided';}
function markerHoverText(hole){const anchor=markerPositionInfo(hole),confidence=anchor.match?.confident?`${Math.round(anchor.match.confidence*100)}% loop match`:anchor.match?`no confident loop match (${Math.round(anchor.match.confidence*100)}%)`:'loop match unavailable';const p=anchor.point,visibility=markerVisibility(hole),view=visibility.occluded?$('markerDepth').checked?'far-side; depth-tested marker is occluded':'far-side marker is shown dimmed with depth-test off':visibility.clipped?'clipped by active plane':'surface-visible';return`${hole.id} · ${hole.action}\nDiameter ${format(hole.diameterM,' m')} · area ${format(hole.areaM2,' m²')}\nModel locator ${p.x.toFixed(3)}, ${p.y.toFixed(3)}, ${p.z.toFixed(3)} m · height ${p.y.toFixed(3)} m\n${markerStateLabel(hole)} · ${confidence}\nRaw centroid to locator ${format(anchor.distance,' m')} · ${anchor.centroidFlag}\nView status: ${view}`;}
let lastPointerDown=null;
renderer.domElement.addEventListener('pointerdown',event=>{lastPointerDown=[event.clientX,event.clientY];});
renderer.domElement.addEventListener('pointermove',event=>{if(lastPointerDown&&Math.hypot(event.clientX-lastPointerDown[0],event.clientY-lastPointerDown[1])>5)return;const hit=nearestMarkerAtPixel(projectedMarkerRecords(event.clientX,event.clientY),[event.clientX-renderer.domElement.getBoundingClientRect().left,event.clientY-renderer.domElement.getBoundingClientRect().top],28);const id=hit?.id??null;if(id!==state.hoveredId){state.hoveredId=id;renderMarkers();}const tooltip=$('markerTooltip');if(id){const hole=state.holes.find(item=>item.id===id);tooltip.textContent=markerHoverText(hole);tooltip.hidden=false;}else tooltip.hidden=true;});
renderer.domElement.addEventListener('pointerup',event=>{const start=lastPointerDown;lastPointerDown=null;if(!start||Math.hypot(event.clientX-start[0],event.clientY-start[1])>5)return;const rect=renderer.domElement.getBoundingClientRect(),pixel=[event.clientX-rect.left,event.clientY-rect.top],hit=nearestMarkerAtPixel(projectedMarkerRecords(event.clientX,event.clientY),pixel,28);if(hit)selectHole(hit.id);});
function ringTexture(){const canvas=document.createElement('canvas');canvas.width=96;canvas.height=96;const ctx=canvas.getContext('2d');ctx.strokeStyle='#fff';ctx.lineWidth=8;ctx.beginPath();ctx.arc(48,48,34,0,Math.PI*2);ctx.stroke();ctx.beginPath();ctx.moveTo(48,4);ctx.lineTo(48,92);ctx.moveTo(4,48);ctx.lineTo(92,48);ctx.stroke();return new THREE.CanvasTexture(canvas);}
function scaleMarkerSprites(){if(!state.camera)return;const right=new THREE.Vector3().setFromMatrixColumn(state.camera.matrixWorld,0),up=new THREE.Vector3().setFromMatrixColumn(state.camera.matrixWorld,1);for(const group of [state.markerGroup,state.previewGroup,state.referenceGroup])for(const item of group.children){const pixels=item.userData.markerPixels;if(pixels){const distance=Math.max(.05,state.camera.position.distanceTo(item.position));item.scale.set(worldUnitsForPixels(distance,state.camera.fov,viewport.clientHeight,pixels[0]),worldUnitsForPixels(distance,state.camera.fov,viewport.clientHeight,pixels[1]??pixels[0]),1);if(group===state.referenceGroup&&item.userData.referenceLabel){const ndc=item.position.clone().project(state.camera),labelWidth=pixels[0],labelHeight=pixels[1]??20,visible=ndc.z>=-1&&ndc.z<=1&&Math.abs(ndc.x)<.92&&Math.abs(ndc.y)<.92;item.visible=visible;}}if(item.userData.labelAnchor){const distance=Math.max(.05,state.camera.position.distanceTo(item.userData.labelAnchor));const unit=worldUnitsForPixels(distance,state.camera.fov,viewport.clientHeight,1);let offset=item.userData.labelOffsetPx??[0,0];if(group===state.markerGroup){const ndc=item.userData.labelAnchor.clone().project(state.camera),anchor=[(ndc.x+1)*viewport.clientWidth/2,(1-ndc.y)*viewport.clientHeight/2];offset=clampLabelOffset(anchor,offset,item.userData.markerPixels,[viewport.clientWidth,viewport.clientHeight]);}item.position.copy(item.userData.labelAnchor).addScaledVector(right,unit*offset[0]).addScaledVector(up,-unit*offset[1]);}}}
function makeMarker(hole,markerData,visibility=markerVisibility(hole)) {
  const canvas=document.createElement('canvas');canvas.width=128;canvas.height=128;const ctx=canvas.getContext('2d');
  const color=hole.action==='leave'?'#43c5d4':hole.action==='auto-patch'?'#43d17c':hole.action==='internal-occluder'?'#b68cff':'#f0a644';
  ctx.fillStyle='#111923';ctx.beginPath();ctx.arc(64,64,55,0,Math.PI*2);ctx.fill();ctx.fillStyle=color;
  if(hole.action==='leave'){ctx.beginPath();ctx.moveTo(64,14);ctx.lineTo(114,64);ctx.lineTo(64,114);ctx.lineTo(14,64);ctx.closePath();ctx.fill();}
  else if(hole.action==='internal-occluder'){ctx.fillRect(22,22,84,84);}
  else{ctx.beginPath();ctx.arc(64,64,45,0,Math.PI*2);ctx.fill();}
  ctx.strokeStyle=markerData.selected?'#8af2ff':'#fff';ctx.lineWidth=markerData.selected?8:4;ctx.beginPath();ctx.arc(64,64,56,0,Math.PI*2);ctx.stroke();
  if(markerData.labelled){ctx.fillStyle='#07111a';ctx.font='bold 34px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(markerData.shortId,64,66);}
  const previewAction=state.autoSealBatchPreview?state.autoSealAnalysis?.decisions.find(item=>item.holeId===hole.id)?.action:state.selected===hole.id?$('action').value:null,patchPreview=markerData.selected&&previewAction==='patch';
  const focusActive=state.focusResult?.focusActive===true;
  const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(canvas),depthTest:$('markerDepth').checked,depthWrite:false,opacity:visibility.occluded&&!$('markerDepth').checked ? 0.4 : focusActive&&!markerData.selected ? 0.1 : 1}));sprite.position.copy(markerPosition(hole));sprite.userData.markerPixels=markerData.selected?(patchPreview?[10,10]:[18,18]):[12,12];sprite.userData.holeId=hole.id;sprite.userData.farSide=visibility.occluded;sprite.renderOrder=markerData.selected?11:focusActive?1:5;return sprite;
}
function focusMarker(hole,{forceBest=false}={}) {
  if(!state.object)return;
  state.referenceGroup.visible=$('references').checked&&!state.focusResult?.focusActive;
  const centroid=reviewPoint(hole.locationM),anchor=markerPositionInfo(hole),nearest=anchor.kind==='unmatched'?nearestSurfacePoint(state.object,centroid):anchor,target=anchor.point.clone();
  const uncertainLoop=anchor.kind==='uncertain-boundary'?anchor.match?.loop:null;
  const focusSurface=anchor.kind==='boundary'&&anchor.match?.loop?{point:target.clone().addScaledVector(anchor.match.loop.normal,-.012),normal:anchor.match.loop.normal,distance:anchor.distance}:uncertainLoop?{point:uncertainLoop.center,normal:uncertainLoop.normal,distance:anchor.distance}:anchor.kind==='surface'?anchor:nearest;
  const size=state.bounds?.getSize(new THREE.Vector3())??new THREE.Vector3(1,1,1),center=state.bounds?.getCenter(new THREE.Vector3())??new THREE.Vector3(),current=state.camera.position.clone().sub(state.controls.target).normalize(),candidateDirection=forceBest?current.clone().negate():current;
  const raycaster=new THREE.Raycaster();
  const candidate=focusSurface?chooseFocusCandidate({surfacePoint:focusSurface.point,normal:focusSurface.normal,boundsCenter:center,boundsSize:size, currentDirection:candidateDirection,diameterM:uncertainLoop?Math.max(hole.diameterM??0,uncertainLoop.diameterM):hole.diameterM,aspect:state.camera.aspect,fov:state.camera.fov,isVisible:(position,point)=>{
    const ray=point.clone().sub(position),distance=ray.length();if(distance<1e-5)return false;raycaster.set(position,ray.normalize());raycaster.near=.004;raycaster.far=distance+.02;const hit=raycaster.intersectObject(state.object,true)[0];return !!hit&&hit.distance>=distance-.035;
  }}):null;
  state.focusResult={holeId:hole.id,focusActive:true,surfacePoint:focusSurface?.point??null,distanceFromCentroid:nearest?.distance??Infinity,markerPoint:target.clone(),visible:candidate?.visible??false,reason:candidate?.reason??'no nearby triangle found',direction:candidate?.direction?.toArray()??null,cameraPosition:candidate?.cameraPosition?.toArray()??null};
  if(candidate?.mode==='context'){state.settingCamera=true;state.controls.target.copy(state.bounds.getCenter(new THREE.Vector3()));state.camera.position.copy(candidate.cameraPosition);state.camera.up.set(0,1,0);state.camera.lookAt(state.controls.target);state.controls.update();state.settingCamera=false;state.camera.updateMatrixWorld(true);setActivePreset(null);state.focusResult={...state.focusResult,visible:candidate.visible,reason:candidate.reason};finalizeFocusMarker(hole,'Full-object context selected because close candidates were occluded.');return;}
  if(candidate?.mode==='overview'){state.referenceGroup.visible=false;const capAction=(state.autoSealBatchPreview?state.autoSealAnalysis?.decisions.find(item=>item.holeId===hole.id)?.action:$('action').value)==='bottom-cap',viewDirection=capAction?new THREE.Vector3(-1,-.36,1.65).normalize():new THREE.Vector3(0,-1,.02).normalize(),viewDistance=cameraFrameDistance(size,state.camera.fov,state.camera.aspect,capAction?1.06:1.22,viewDirection),viewPosition=center.clone().addScaledVector(viewDirection,viewDistance);state.settingCamera=true;state.controls.target.copy(center);state.camera.position.copy(viewPosition);state.camera.up.set(0,1,0);state.camera.lookAt(center);state.controls.update();state.settingCamera=false;state.camera.updateMatrixWorld(true);setActivePreset(null);state.focusResult={holeId:hole.id,focusActive:true,surfacePoint:focusSurface?.point??null,distanceFromCentroid:nearest?.distance??Infinity,markerPoint:target.clone(),visible:true,reason:capAction?'oblique cap-vs-base context view':'full-object underside context'};finalizeFocusMarker(hole,capAction?`Oblique cap-vs-base context for ${hole.id}; the translucent cap is compared against the full statue base.`:`Full-object underside context for ${hole.id}. The marker is a locator; it does not claim an exact boundary.`);return;}
  let direction=candidate?.direction??current,distance=candidate?.distance??focusDistance(hole.diameterM,size),cameraTarget=candidate?.point?.clone()??target.clone();
  if(candidate?.mode==='surface'){
    cameraTarget.lerp(center,.12);
  }
  state.settingCamera=true;state.controls.target.copy(cameraTarget);state.camera.position.copy(candidate?.cameraPosition??cameraTarget.clone().addScaledVector(direction,distance));state.camera.up=Math.abs(direction.dot(new THREE.Vector3(0,1,0)))>.92?new THREE.Vector3(0,0,-1):new THREE.Vector3(0,1,0);state.camera.lookAt(cameraTarget);state.controls.update();state.settingCamera=false;state.camera.updateMatrixWorld(true);setActivePreset(null);
  if(candidate?.mode==='xray'){$('viewMode').value='xray';applyViewMode();state.focusResult={...state.focusResult,xray:true,reason:candidate.reason};}
  finalizeFocusMarker(hole,`Focused ${hole.id} with context framing; marker is a ${anchor.kind} locator (${anchor.centroidFlag}), not a boundary shape.`);
}
function finalizeFocusMarker(hole,visibleReason){state.focusResult={...(state.focusResult??{}),focusActive:true};renderMarkers();const visibility=markerVisibility(hole),surfaceVisible=state.viewMode!=='xray'&&visibility.projected&&visibility.inFront&&!visibility.clipped&&!visibility.occluded;state.focusResult={...(state.focusResult??{}),visible:surfaceVisible,displayed:visibility.visible,reason:state.viewMode==='xray'?'locator visible in X-ray; boundary remains approximate':visibility.clipped?'active clip plane hides the selected locator':visibility.occluded?'selected locator is behind the surface from this camera':!visibility.projected||!visibility.inFront?'selected locator is outside the current view':'selected locator is visible'};renderMarkers();renderFocusBoundary(hole);updateSelectedMarkerBadge();setFocusStatus(state.viewMode==='xray'?`${hole.id} locator visible in X-ray for local context; this does not prove a hole boundary.`:surfaceVisible?visibleReason:visibility.occluded&&!$('markerDepth').checked?`${hole.id} is far-side; selected approximate locator is shown dimmed through the surface. This is locator recovery, not proof of surface visibility.`:`${hole.id} locator is ${visibility.clipped?'clipped':visibility.occluded?'occluded by surface':'off-screen'} from this camera. Use Best view, Depth-test off, or X-ray; centroid and boundary remain approximate.`);}
function renderFocusBoundary(hole){
  disposeGroup(state.focusBoundaryGroup);
  const anchor=markerPositionInfo(hole),uncertain=anchor.kind==='uncertain-boundary'&&!!anchor.match?.loop,loop=anchor.match?.confident?anchor.match.loop:uncertain?anchor.match.loop:null;
  if(!loop){$('previewInfo').textContent=`No ordered boundary candidate for ${hole.id}; marker stays a surface locator and no outline is available.`;return;}
  if(uncertain){
    const outline=makeUncertainBoundaryLine(loop);outline.userData.holeId=hole.id;outline.userData.action='uncertain-boundary';outline.renderOrder=16;state.focusBoundaryGroup.add(outline);
    if(anchor.centroid&&anchor.point.distanceTo(anchor.centroid)>.025){const leader=new THREE.Line(new THREE.BufferGeometry().setFromPoints([anchor.centroid,anchor.point]),new THREE.LineDashedMaterial({color:0xffa45a,dashSize:.045,gapSize:.03,depthTest:false,depthWrite:false}));leader.computeLineDistances();leader.userData.holeId=hole.id;leader.userData.action='centroid-to-uncertain-boundary';state.focusBoundaryGroup.add(leader);}
    $('previewInfo').textContent=`Boundary approximate: dashed orange loop is a low-confidence candidate for ${hole.id}; audit reports a self-intersection. Locator/leader indicate the candidate opening only. No repair geometry is implied or applied.`;return;
  }
  const widthM=Math.max(.032,Math.min(.06,loop.diameterM*.05)),geometry=makeBoundaryRibbonGeometry(loop,{widthM,offsetM:.0015}),action=state.autoSealAnalysis?.decisions.find(item=>item.holeId===hole.id)?.action??parsePatchActionValue($('action').value).action,color=action==='leave'?0x57f4ff:action==='needs-human'?0xffd05c:action==='occluder'?0x79f5e8:action==='patch'?0xff238b:0xffffff;const outline=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide,depthTest:false,depthWrite:false}));outline.userData.holeId=hole.id;outline.userData.action='selected-boundary';outline.renderOrder=16;state.focusBoundaryGroup.add(outline);
}
function setFocusStatus(text){$('focusStatus').textContent=text;$('focusStatus').hidden=!text;const hole=state.holes.find(item=>item.id===state.selected),id=hole?markerLabelText(hole.id):'',visible=state.focusResult?.visible,anchor=hole?markerPositionInfo(hole):null,uncertain=anchor?.kind==='uncertain-boundary';$('focusBanner').textContent=!text?'':uncertain?`${id} · BOUNDARY APPROXIMATE · SELF-INTERSECTING LOOP (orange dashed)`:state.viewMode==='xray'?`${id} · locator visible in X-ray; approximate only`:visible===false?`${id} · locator occluded/off-screen; use Best view or depth-test off`:visible===true?`${id} · locator visible; approximate surface position`:text;$('focusBanner').hidden=!text;}
function meshTriangleCount(root){let count=0;root.traverse(item=>{if(item.isMesh)count+=(item.geometry.index?.count??item.geometry.attributes.position.count)/3;});return count;}
function updatePreview() {
  if(state.autoSealBatchPreview){disposePreview();state.previewMatch=null;state.previewTopology=null;state.previewValidation=null;disposeGroup(state.focusBoundaryGroup);state.previewGroup=makeAutoSealPreview(state.autoSealAnalysis,state.boundaryLoops,{selectedId:state.selected});state.scene.add(state.previewGroup);state.previewGroup.visible=true;const c=state.previewGroup.userData.previewCounts;$('previewInfo').textContent=`Approximate batch preview — ${c.previewSurfaces} repair surfaces, ${c.leaveOutlines} review/open boundary outlines${c.selectedBoundary?' · selected boundary emphasized':''}. Selected repair is bright; other repairs and markers are dimmed. Cyan=left open; amber=needs human. Not saved; final repair still requires importer rebuild, UV/atlas rebake, LOD/collision/manifest regeneration and re-audit; package is unchanged.`;$('previewBanner').textContent='BATCH REPAIR PREVIEW · approximate · not saved · package unchanged';$('previewBanner').hidden=false;$('previewTopologyInfo').textContent='Batch auto-seal uses its own local analysis. Per-finding boundary untangling appears when a finding is selected outside batch mode.';return;}
  disposePreview();state.previewMatch=null;state.previewTopology=null;state.previewValidation=null;disposeGroup(state.focusBoundaryGroup);
  if(!state.selected){$('previewInfo').textContent='Select a finding to see its approximate action preview. Geometry and package remain unchanged.';$('previewBanner').hidden=true;$('previewTopologyInfo').textContent='Select a finding to inspect crossing/lobe analysis. Derived mesh loops are candidates; audit v1 does not bind ordered vertices to a finding.';return;}
  const hole=state.holes.find(h=>h.id===state.selected);if(!hole){$('previewInfo').textContent='Select a finding to see its approximate action preview.';$('previewBanner').hidden=true;return;}
  const match=matchAuditHoleToLoop(hole,state.boundaryLoops,{forwardRotation:state.serverMeta?.sourceMode?state.sourceForwardRotation:null}),opacity=Number($('previewOpacity').value||78)/100;
  const topology=match.loop?untangleBoundaryLoop(match.loop,{intendedHeightM:state.heightM??state.audit?.intendedHeightM??1}):null;
  const patchOptions=topology?.metrics?.crossingCount?rankPatchRepairOptions(topology,hole):[];
  syncPatchActionMenu(patchOptions);
  const selection=parsePatchActionValue($('action').value),action=selection.action;
  const lobeClasses=topology?classifyBoundaryLobes(topology,hole,{action,matchConfidence:match.confidence??0}):[];
  state.previewMatch=match;state.previewTopology=topology?serializeBoundaryTopologyProvenance(topology,{previewOnly:true}):null;
  let geometries=[],explanation='',warning='',validation=null,patchAssessment=null;
  const uncertain=!!match.loop&&!match.confident,confidence=Math.round((match.confidence??0)*100),crossings=topology?.metrics?.crossingCount??0,lobeCount=topology?.metrics?.lobeCount??0;
  renderFocusBoundary(hole);
  const addGeometry=(geometry,loop,repairAction,{uncertainCandidate=uncertain}={})=>{if(geometry)geometries.push({geometry,loop,action:repairAction,uncertain:uncertainCandidate});};
  if(topology&&crossings>0){
    for(const lobe of topology.lobes){
      const points=[...lobe.points,lobe.points[0]],outline=new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color:0xffd26b,depthTest:false,depthWrite:false}));outline.renderOrder=17;outline.userData.action='untangled-lobe-outline';outline.userData.lobeId=lobe.id;state.previewGroup.add(outline);
    }
    for(const crossing of topology.crossings){const marker=new THREE.Mesh(new THREE.SphereGeometry(Math.max(.008,Math.min(.02,(hole.diameterM??.1)*.025)),8,6),new THREE.MeshBasicMaterial({color:0xff4b36,depthTest:false,depthWrite:false}));marker.position.copy(crossing.point3D);marker.renderOrder=19;marker.userData.action='removed-crossing';marker.userData.crossingId=crossing.id;state.previewGroup.add(marker);}
  }
  if(action==='patch') {
    if(!topology||!match.loop) explanation=`PATCH PREVIEW UNAVAILABLE · ${match.reason}; audit v2 ordered boundary identity or better geometry evidence is needed.`;
    else if(crossings>0){
      const option=patchOptions.find(item=>item.id===selection.candidateId)??patchOptions[0],optionLobes=option?topology.lobes.filter(lobe=>option.lobeIds.includes(lobe.id)):[],candidates=optionLobes.map(lobe=>makeCurvaturePatchPreviewGeometry(lobe,{offset:.006}));
      patchAssessment=validatePatchPreviewGeometry(candidates,hole);
      if(option&&candidates.length&&candidates.every(Boolean)&&patchAssessment.safe){for(let i=0;i<candidates.length;i++)addGeometry(candidates[i],optionLobes[i],'patch',{uncertainCandidate:true});const ratio=option.relativeAreaError===null?'audit area unknown':`${(option.relativeAreaError*100).toFixed(1)}% area difference from audit`;explanation=`PATCH OPTION · ${option.title} · ${candidates.length} curvature-fitted face preview(s), ${patchAssessment.areaM2.toFixed(8)} m² surface (${(patchAssessment.coverage*100).toFixed(1)}% of audited hole). ${ratio}. ${option.risk} ${confidence}% loop match; NOT APPROVED or repair-applicable.`;}
      else explanation=`PATCH OPTION PREVIEW UNAVAILABLE · ${option?.title??'no safe simple lobe option'}; no fill is drawn. ${patchAssessment.reason||option?.risk||'No simple faces were extracted.'}`;
    } else {const geometry=$('method').value==='planar'?makeLoopPreviewGeometry(match.loop,{offset:.012}):makeCurvaturePatchPreviewGeometry(match.loop,{offset:.012});patchAssessment=validatePatchPreviewGeometry([geometry],hole);if(geometry&&patchAssessment.safe){addGeometry(geometry,match.loop,'patch',{uncertainCandidate:false});explanation=`PATCH · ${$('method').value==='planar'?'planar cap':'curvature-fitted surface'} approximation · ${confidence}% loop match · ${patchAssessment.areaM2.toFixed(8)} m² preview (${(patchAssessment.coverage*100).toFixed(1)}% of audited hole)`;}else explanation=`PATCH PREVIEW UNAVAILABLE · ${patchAssessment.reason}; no repair surface was drawn.`;}
  } else if(action==='occluder') {
    const candidates=topology?.lobes?.length?topology.lobes.filter(lobe=>['occluder-candidate','occluder-preview-only'].includes(lobeClasses.find(item=>item.lobeId===lobe.id)?.classification)):[];
    const cores=candidates.map(lobe=>makeInsetCoreGeometry(lobe,{scale:uncertain?.58:.72,insetM:.045}));
    const validCores=cores.map((geometry,index)=>({geometry,loop:candidates[index]})).filter(item=>item.geometry);
    if(validCores.length){const candidateValidation=validateInsetCoreRayCoverage(validCores.map(item=>item.loop),validCores.map(item=>item.geometry),{root:state.object}),safeCores=validCores.filter((item,index)=>candidateValidation.exteriorChecks[index]?.passed),rejected=validCores.length-safeCores.length;for(const item of safeCores){const kind=lobeClasses.find(entry=>entry.lobeId===item.loop.id)?.classification;addGeometry(item.geometry,item.loop,'occluder',{uncertainCandidate:uncertain||kind==='occluder-preview-only'});}validation=safeCores.length?validateInsetCoreRayCoverage(safeCores.map(item=>item.loop),safeCores.map(item=>item.geometry),{root:state.object}):candidateValidation;state.previewValidation={...validation,candidateCores:validCores.length,shownCores:safeCores.length,rejectedContainmentCores:rejected};const tentative=safeCores.filter(item=>lobeClasses.find(entry=>entry.lobeId===item.loop.id)?.classification==='occluder-preview-only').length;explanation=`${uncertain||tentative?'UNCERTAIN CANDIDATE ':''}INTERNAL OCCLUDER · ${safeCores.length}/${validCores.length} candidate inset lobe core(s) shown${rejected?` · ${rejected} rejected by fitted-boundary containment`:''}${tentative?` · ${tentative} zero-winding channel/semantic candidate(s), amber`:''}; ${crossings} crossing(s) split into simple faces; shown-core ray checks ${validation.raysBlockedByCore}/${validation.raySamples} blocked, ${validation.raysStillSeeThroughAfter} still see through; fitted-boundary containment ${validation.exteriorNonInterference?'passes':'not proven'}. Preview evidence only; no lobe is repair-applicable.`;}else explanation=`INTERNAL OCCLUDER PREVIEW UNAVAILABLE · no stable simple lobe core could be built (${crossings} crossing(s), ${lobeCount} lobe(s)); inspect crossings/lobes. No convex-hull bridge is added across channels.`;
  } else if(action==='bottom-cap') {
    if(crossings>0&&topology?.decompositionValid){const caps=topology.lobes.map(lobe=>makeLoopPreviewGeometry(lobe,{offset:.018}));if(caps.length&&caps.every(Boolean)){for(let i=0;i<caps.length;i++)addGeometry(caps[i],topology.lobes[i],'bottom-cap');explanation=`UNCERTAIN BOTTOM CAP · ${caps.length} simple lobe cap candidate(s) · ${crossings} crossing(s) removed in projection; preview only, not a unified repair surface.`;}else explanation=`BOTTOM CAP PREVIEW UNAVAILABLE · at least one lobe is not safely triangulable; no partial closure is shown.`;}
    else {const geometry=match.loop?makeLoopPreviewGeometry(match.loop,{offset:.018}):null;addGeometry(geometry,match.loop,'bottom-cap');explanation=geometry?`BOTTOM CAP · pale closure approximation · ${confidence}% loop match; not collision/final geometry`:'BOTTOM CAP PREVIEW UNAVAILABLE · no safe simple candidate surface was found.';}
  } else if(action==='leave') explanation=uncertain?`LEAVE OPEN · preserve this candidate as an uncertain opening; ${confidence}% match. Untangled lobes are geometric regions, not proof of exterior channels.`:'LEAVE OPEN · no repair geometry; preserve the opening/channel. Matched boundary outline is shown for review.';
  else explanation=uncertain?`UNSURE · no repair geometry proposed; candidate boundary is approximate at ${confidence}% match.`:'UNSURE · no repair geometry proposed; review the matched boundary and record a note if needed.';
  for(const item of geometries){const color=item.uncertain?0xffa248:item.action==='occluder'?0x26c9c4:item.action==='bottom-cap'?0x8db5ff:0xff238b,shownOpacity=item.uncertain?Math.min(.58,opacity):item.action==='bottom-cap'?Math.min(.32,opacity):item.action==='occluder'?Math.min(.8,opacity):Math.min(.98,opacity),mesh=new THREE.Mesh(item.geometry,new THREE.MeshBasicMaterial({color,transparent:shownOpacity<.999,opacity:shownOpacity,side:THREE.DoubleSide,depthWrite:false,depthTest:false}));mesh.renderOrder=8;mesh.userData.approximate=true;mesh.userData.action=item.action;state.previewGroup.add(mesh);}
  const gateFailures=topology?.constraints.filter(item=>!item.passed).length??0,patchGateFailures=patchAssessment&&!patchAssessment.safe?patchAssessment.reasons.length:0;
  const topologySummary=topology?`${crossings} crossing(s) · ${lobeCount} lobe(s) · max crossing vertex adjustment ${topology.metrics.maxVertexAdjustmentM.toFixed(4)} m · projected area delta ${topology.metrics.signedAreaDeltaM2.toExponential(2)} m² · ${gateFailures+patchGateFailures} safety gate(s) failed`:'No candidate loop available for graph decomposition.';
  if(uncertain) warning=`SELF-INTERSECTION PREVIEW · ${action==='occluder'?`${geometries.length} lobe core(s) shown`:action==='patch'?(geometries.length?`PATCH CANDIDATE · ${patchOptions.find(item=>item.id===selection.candidateId)?.title??'candidate surface'} · uncertain, not approved`:'no patch surface: safety gates failed'):action.toUpperCase()} · ${confidence}% loop match · not saved/applicable`;
  else if(action==='patch'&&!geometries.length) warning=`PATCH PREVIEW UNAVAILABLE · ${explanation}`;
  else warning=`${action==='leave'?'LEAVE OPEN':action==='unsure'?'UNSURE':action.toUpperCase()} · ${geometries.length?'approximate geometry preview':'annotation only'} · not saved/applied`;
  if(topology&&crossings>0)warning+=` · ${crossings} crossings → ${lobeCount} lobes`;
  $('previewBanner').textContent=warning;$('previewBanner').hidden=false;
  const classificationText=lobeClasses.length?lobeClasses.map(item=>`${item.lobeId}: ${item.classification} · ${item.reason}`).join('\n'):'No lobe-specific classification available.';
  $('previewTopologyInfo').textContent=topology?`${topology.protocol} · ${topology.status}\nOriginal loop: ${topology.boundaryPointCount} points · ${topology.metrics.perimeterBeforeM.toFixed(4)} m perimeter · signed projected area ${topology.metrics.inputSignedAreaM2.toFixed(6)} m²\nCrossings: ${crossings} · lobes: ${lobeCount} · lobe perimeter sum ${topology.metrics.perimeterAfterM.toFixed(4)} m · lobe area union ${topology.metrics.areaAfterUnionM2.toFixed(6)} m²\nAdjustment: max ${topology.metrics.maxVertexAdjustmentM.toFixed(5)} m / RMS ${topology.metrics.rmsVertexAdjustmentM.toFixed(5)} m · max plane deviation ${topology.metrics.maxPlaneDeviationM.toFixed(5)} m · min crossing angle ${topology.metrics.minCrossingAngleDegrees.toFixed(2)}°\n${topology.constraints.map(item=>`${item.passed?'PASS':'REVIEW'} ${item.name}: ${typeof item.value==='number'?item.value.toFixed(5):item.value}`).join('\n')}\n${patchAssessment?`Patch surface check: ${patchAssessment.areaM2.toExponential(3)} m² / audited ${patchAssessment.targetAreaM2?.toExponential(3)??'unknown'} m² · coverage ${patchAssessment.coverage===null?'unknown':`${(patchAssessment.coverage*100).toFixed(2)}%`} · ${patchAssessment.safe?'PASS':'REJECT'}${patchAssessment.reason?` · ${patchAssessment.reason}`:''}\n`:''}Lobe action labels (reviewer-selected, not inferred semantics):\n${classificationText}\nPreview ray validation: ${validation?`${validation.raysBlockedByCore}/${validation.raySamples} core rays blocked; ${validation.raysStillSeeThroughAfter} remain open; fitted-boundary non-interference ${validation.exteriorNonInterference?'passed':'not proven'}. ${validation.scope}`:'not run for this selected action.'}\nProvenance: original loop, crossings, adjusted vertices, lobes, metrics and constraints are retained in review memory only. Preview only; repairApplicable=false. Audit v1 has aggregate boundary metrics but no ordered hole-boundary identity; final importer repair requires audit v2 or deterministic source-mesh boundary IDs.`:'No matching derived loop. Audit v1 lacks ordered boundary vertices; no lobe geometry is invented.';
  state.previewMatch=match;state.previewTopology=topology?serializeBoundaryTopologyProvenance(topology,{previewOnly:true}):null;
  $('previewInfo').textContent=`Approximate repair preview — ${explanation.replace(/[.\s]+$/,'')}. ${topologySummary}. Not saved or applied to the package. Final repair requires importer rebuild, UV/atlas rebake, LOD/collision/manifest regeneration and re-audit.`;
  renderMarkers();
}
function syncPatchActionMenu(options){const select=$('action'),current=select.value,existing=[...select.querySelectorAll('option:not([data-patch-candidate])')].map(option=>option.cloneNode(true));const group=document.createElement('optgroup');group.label='Patch candidates · preview only';for(const candidate of options){const option=document.createElement('option');option.dataset.patchCandidate='true';option.value=candidate.actionValue;option.textContent=candidate.title;option.title=`Boundary coverage ${(candidate.boundaryCoverage*100).toFixed(0)}% · interior closure ${(candidate.closureCoverage*100).toFixed(0)}% · normal/curvature continuity ${(candidate.continuity*100).toFixed(0)}% · possible channel bridge ${(candidate.channelBridgeRisk*100).toFixed(0)}%. ${candidate.risk}`;group.append(option);}select.replaceChildren(...existing,...(options.length?[group]:[]));const currentCandidate=options.find(option=>option.actionValue===current);if(currentCandidate){state.patchOptionId=currentCandidate.id;select.value=currentCandidate.actionValue;}else if(current==='patch'&&options.length){const preferred=options.find(option=>option.id===state.patchOptionId)??options[0];state.patchOptionId=preferred.id;select.value=preferred.actionValue;}else if(current.startsWith('patch-candidate:')){select.value='unsure';}else select.value=current||'unsure';}
function disposeGroup(group){for(const item of group.children){item.geometry?.dispose();for(const material of Array.isArray(item.material)?item.material:item.material?[item.material]:[]){material.map?.dispose();material.dispose();}}group.clear();}
function disposePreview(){disposeGroup(state.previewGroup);}
function makeTextSprite(text,depthTest=false){const c=document.createElement('canvas');c.width=512;c.height=64;const x=c.getContext('2d');x.fillStyle='#111b';x.fillRect(0,0,c.width,c.height);x.fillStyle='white';x.font='bold 24px system-ui';x.fillText(text,10,42);const s=new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(c),depthTest}));s.scale.set(.9,.112,1);return s;}
function makeIdSprite(text,depthTest=false){const canvas=document.createElement('canvas');canvas.width=160;canvas.height=64;const context=canvas.getContext('2d');context.fillStyle='#111d';context.fillRect(0,0,160,64);context.strokeStyle='#d9e8f4';context.lineWidth=4;context.strokeRect(2,2,156,60);context.fillStyle='#fff';context.font='bold 42px system-ui';context.textAlign='center';context.textBaseline='middle';context.fillText(text,80,33);return new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(canvas),depthTest,depthWrite:false}));}

function applyViewMode() {
  state.viewMode=$('viewMode').value;
  if(state.object)state.object.traverse(item=>{if(!item.isMesh)return;const original=state.initialMaterials.get(item);if(!original)return;
    if(state.viewMode==='boundary'){item.visible=false;return;}item.visible=true;
    if(state.viewMode==='textured'){item.material=original;return;}
    const materials=(Array.isArray(original)?original:[original]).map(source=>{const mat=source.clone();if(state.viewMode==='unlit')return new THREE.MeshBasicMaterial({color:source.color??0xdedbd4,map:source.map??null,side:THREE.DoubleSide});if(state.viewMode==='wireframe'){mat.wireframe=true;mat.side=THREE.DoubleSide;return mat;}mat.transparent=true;mat.opacity=.23;mat.depthWrite=false;mat.side=THREE.DoubleSide;return mat;});item.material=Array.isArray(original)?materials:materials[0];
  });
  state.markerGroup.visible=true;state.previewGroup.visible=!!state.selected;
}

function updateStatus() { const n=state.holes.length;setStatus(state.audit?`Audit loaded: ${n} boundary findings · SHA-256 ${state.auditHash.slice(0,16)}… · ${state.audit.intendedHeightM ?? 'unknown'} m intended height`: 'No files loaded.'); }
function setStatus(text){$('status').textContent=text;}
function showLoadError(error){$('loadError').hidden=false;$('loadError').textContent=`Load error: ${error.message}`;setStatus(`Load failed: ${error.message}`);}
function clearLoadError(){$('loadError').hidden=true;$('loadError').textContent='';}
function setLoading(value,message=''){state.loading=value;document.body.setAttribute('aria-busy',String(value));$('status').classList.toggle('loading',value);for(const id of ['loadPackageButton','reloadPackageButton','syntheticFixtureButton'])$(id).disabled=value||id==='reloadPackageButton'&&!state.serverLoad?.package;if(value)$('loadError').hidden=true;if(message)setStatus(message);updateLoadControls();}
function updateLoadControls(){const hasAudit=!!state.audit,hasModel=!!state.object,hasSelection=!!state.selected&&hasAudit;
  $('exportButton').disabled=!hasAudit||state.loading;$('importButton').disabled=!hasAudit||state.loading;$('reloadPackageButton').disabled=state.loading||!state.serverLoad?.package;
  for(const id of ['search','classificationFilter','decisionFilter','queueSort'])$(id).disabled=!hasAudit;
  $('markerLabels').disabled=!hasModel||!hasAudit;$('markerDisplay').disabled=!hasModel||!hasAudit;
  for(const id of ['genuineVoid','continuousSurface','action','method','confidence','note','overrideConfirm','saveDecision','resetDecision'])$(id).disabled=!hasSelection;
  for(const id of ['focusButton','resetViewButton','autoFocus'])$(id).disabled=!hasModel;
  $('showApproxExtent').disabled=!hasAudit;
  $('undoDecision').disabled=!hasSelection||!state.undo.some(item=>item.holeId===state.selected);
  $('autoSealButton').disabled=!hasAudit||!hasModel||state.loading;$('undoAutoSealButton').disabled=!state.autoSealSnapshot;
  $('turntable').disabled=!hasModel;$('viewMode').disabled=!hasModel;$('markerDepth').disabled=!hasAudit;$('references').disabled=!hasModel;$('clipToggle').disabled=!hasModel;$('clipHeight').disabled=!hasModel||!$('clipToggle').checked;
  document.querySelectorAll('[data-camera]').forEach(button=>button.disabled=!hasModel);
}
function assertMatchingLods(glbName,auditName){if(!glbName||!auditName)return;const glb=glbName.match(/lod([0-3])/i)?.[1],audit=auditName.match(/lod([0-3])/i)?.[1];if(glb!==undefined&&audit!==undefined&&glb!==audit)throw new Error(`LOD mismatch: ${glbName} is LOD${glb}, but ${auditName} is LOD${audit}. Load matching LOD files.`);}
function updateLoadedMeta(){const meta=state.serverMeta;const objectId=$('objectId').value||'unknown';const lod=meta?.lod??(state.currentGlbName?.match(/lod([0-3])/i)?.[1]??'unknown');const height=state.heightM===null?'height unknown':`${state.heightM.toFixed(3)} m high`;const counts={auto:0,review:0,leave:0,occluder:0};for(const hole of state.holes){if(hole.action==='auto-patch')counts.auto++;else if(hole.action==='leave')counts.leave++;else if(hole.action==='internal-occluder')counts.occluder++;else counts.review++;}
  if(!state.audit&&!state.currentGlbName){$('loadedMeta').textContent='No object loaded.';return;}
  $('loadedMeta').textContent=`Object: ${objectId} · LOD ${lod} · GLB: ${state.currentGlbName??'not loaded'} · audit: ${state.currentAuditName??'not loaded'} · SHA-256: ${state.auditHash??'not loaded'} · holes: ${state.holes.length} (auto-patch ${counts.auto}, review ${counts.review}, leave ${counts.leave}, occluder ${counts.occluder}) · ${height}`;}
async function loadFromServer(params, {replaceUrl=false}={}){
  clearLoadError();setLoading(true,'Resolving package/files…');state.serverLoad=params.package?{...params}:null;
  try{
    const result=await fetchReviewSelection({params,onStatus:setStatus,onResolved:meta=>{resetLoadedData();state.serverMeta=meta;$('objectId').value=meta.objectId;setReviewLodControl(meta);},loadAudit,loadGlb});
    const {meta}=result;state.serverMeta=meta;state.serverLoad={...params};state.currentGlbName=meta.glbName;state.currentAuditName=meta.auditName;state.glbs=[];setReviewLodControl(meta);
    $('emptyState').hidden=true;updateLoadedMeta();updateLoadControls();selectHole(visibleHoles()[0]?.id);setCamera('front');setStatus(`Loaded ${meta.objectId} · LOD${meta.lod} · ${meta.holeCount} holes · ${meta.glbName} + ${meta.auditName}.`);
    if(replaceUrl){const url=new URL(location.href);for(const key of ['package','lod','glb','audit'])url.searchParams.delete(key);for(const [key,value]of Object.entries(params))if(value)url.searchParams.set(key,value);history.replaceState(null,'',url);}
    return meta;
  }catch(error){showLoadError(error);return null;}finally{setLoading(false);}
}
function ensureSourceReviewOption(select){let source=select.querySelector('option[data-source-review]');if(!source){source=document.createElement('option');source.value='source';source.textContent='Source (raw GLB)';source.dataset.sourceReview='true';select.insertBefore(source,select.firstElementChild);}return source;}
function setReviewLodControl(meta){const select=$('packageLod');const source=select.querySelector('option[data-source-review]');if(meta.sourceReviewAvailable||meta.sourceMode)ensureSourceReviewOption(select);else source?.remove();select.disabled=false;select.value=String(meta.sourceMode?'source':meta.lod);}
function resetLoadedData(){if(state.object)state.scene.remove(state.object);state.object=null;state.bounds=null;state.audit=null;state.auditBytes=null;state.auditHash=null;state.holes=[];state.selected=null;state.decisions=new Map();state.durableDecisions=new Map();state.undo=[];state.autoSealSnapshot=null;state.autoSealAnalysis=null;state.boundaryAnalysis=null;state.glbs=[];state.boundaryLoops=[];state.markerAnchors.clear();state.previewMatch=null;state.focusResult=null;state.currentGlbName=null;state.currentAuditName=null;state.heightM=null;state.sourceForwardRotation=null;state.initialMaterials.clear();state.markerGroup.clear();state.previewGroup.clear();disposeGroup(state.focusBoundaryGroup);$('undoAutoSealButton').disabled=true;$('autoSealSummary').textContent='Auto seal is local only. It never writes geometry or changes the package.';$('emptyState').hidden=false;$('loadedMeta').textContent='Loading selected files…';$('progress').textContent='0 decided · 0 unsure · 0 unreviewed';$('exportButton').disabled=true;$('importButton').disabled=true;renderHoleList();updateLoadControls();}
async function loadSynthetic(){clearLoadError();state.serverLoad=null;state.serverMeta=null;setLoading(true,'Loading built-in synthetic fixture…');try{const endpoint='/api/synthetic-fixture',response=await fetch(endpoint);if(!response.ok)throw new Error(`Synthetic fixture failed at ${endpoint}: HTTP ${response.status} ${response.statusText}`);if(!(response.headers.get('content-type')??'').startsWith('application/json'))throw new Error(`Synthetic fixture failed at ${endpoint}: expected application/json, got ${response.headers.get('content-type')??'no content type'}`);const audit=await response.json();if(audit.protocol!=='elsemesh.capture-mesh-audit/1'||!Array.isArray(audit.objects))throw new Error(`Synthetic fixture at ${endpoint} has an invalid audit schema.`);resetLoadedData();state.serverMeta={objectId:'synthetic-capture',lod:'fixture'};$('objectId').value='synthetic-capture';state.currentGlbName='in-memory synthetic demo mesh';await loadAudit(new File([JSON.stringify(audit,null,2)+'\n'],'synthetic-lod1-audit.json',{type:'application/json'}));const geometry=new THREE.SphereGeometry(.55,32,20),material=new THREE.MeshStandardMaterial({color:0xbcb8b0,roughness:.8});state.object=new THREE.Mesh(geometry,material);state.object.position.y=.9;state.scene.add(state.object);state.initialMaterials.clear();state.initialMaterials.set(state.object,material);state.heightM=1.1;const bounds=new THREE.Box3().setFromObject(state.object);state.bounds=bounds.clone();buildReferences(bounds);$('emptyState').hidden=true;document.querySelectorAll('[data-camera]').forEach(button=>button.disabled=false);renderMarkers();updateLoadControls();updateLoadedMeta();selectHole(visibleHoles()[0]?.id);setCamera('front');setStatus(`Loaded synthetic-capture fixture · ${state.holes.length} holes · no external files accessed.`);}catch(error){showLoadError(error);}finally{setLoading(false);}}
function serializeDecisions(){return {protocol:'elsemesh.capture-hole-decisions/1',objectId:$('objectId').value.trim(),auditHash:state.auditHash,intendedHeightM:state.audit?.intendedHeightM??null,createdAt:new Date().toISOString(),decisions:[...state.decisions.values()]};}
async function persist(){if(!state.audit)return;await writeDurableSnapshot(state.decisions);try{persistLocalSnapshot();}catch(error){setStatus(`Durable decision saved; browser-local mirror unavailable: ${error.message}`);}renderHoleList();}

$('glbInput').addEventListener('change',async e=>{clearLoadError();setLoading(true,`Loading ${e.target.files.length} GLB file(s)…`);state.serverMeta=null;state.serverLoad=null;try{const files=[...e.target.files],preferred=files.find(file=>/lod1/i.test(file.name))??files[0];if(preferred&&state.currentAuditName){const glbLod=preferred.name.match(/lod([0-3])/i)?.[1],auditLod=state.currentAuditName.match(/lod([0-3])/i)?.[1];if(glbLod!==undefined&&auditLod!==undefined&&glbLod!==auditLod)resetLoadedData();}await loadGlbs(files);selectHole(visibleHoles()[0]?.id)}catch(error){showLoadError(error)}finally{setLoading(false);e.target.value='';}});
$('auditInput').addEventListener('change',async e=>{const file=e.target.files[0];if(!file)return;clearLoadError();setLoading(true,`Loading audit ${file.name}…`);state.serverMeta=null;state.serverLoad=null;try{if(state.currentGlbName){const glbLod=state.currentGlbName.match(/lod([0-3])/i)?.[1],auditLod=file.name.match(/lod([0-3])/i)?.[1];if(glbLod!==undefined&&auditLod!==undefined&&glbLod!==auditLod)resetLoadedData();}await loadAudit(file);selectHole(visibleHoles()[0]?.id);updateLoadedMeta()}catch(error){showLoadError(error)}finally{setLoading(false);e.target.value='';}});
$('loadPackageButton').addEventListener('click',()=>{const path=$('packagePathInput').value.trim();if(!path){showLoadError(new Error('Enter a local package directory. The server must have been started with this package or an enclosing --allow-root.'));return;}loadFromServer({package:path,lod:$('packageLod').value},{replaceUrl:true});});
$('reloadPackageButton').addEventListener('click',()=>{if(state.serverLoad?.package)loadFromServer(state.serverLoad);else showLoadError(new Error('Reload requires a package loaded from the local review server.'));});
$('syntheticFixtureButton').addEventListener('click',loadSynthetic);
async function startupLoad(){try{const url=new URL(location.href),selection={};for(const key of ['package','lod','glb','audit'])if(url.searchParams.has(key))selection[key]=url.searchParams.get(key);if(selection.package||selection.glb||selection.audit){if(Boolean(selection.glb)!==Boolean(selection.audit))throw new Error('URL load requires both glb and audit parameters.');if(selection.package&&!selection.lod)selection.lod='1';$('packagePathInput').value=selection.package??'';if(selection.lod)$('packageLod').value=selection.lod;await loadFromServer(selection);return;}setStatus('Checking local review server startup selection…');const response=await fetch('/api/config');if(!response.ok)throw new Error(`/api/config failed: HTTP ${response.status} ${response.statusText}`);const config=await response.json();if(config.sourceReviewAvailable)ensureSourceReviewOption($('packageLod'));if(config.configured){if(config.packagePath){$('packagePathInput').value=config.packagePath;$('packageLod').value=String(config.lod);await loadFromServer({package:config.packagePath,lod:String(config.lod)});}else await loadFromServer({lod:'source'});}else setStatus('No files loaded. Choose a package or matching GLB and audit JSON, or load the synthetic fixture.');}catch(error){showLoadError(error);}}
 $('packageLod').addEventListener('change',async e=>{if(state.serverLoad?.package){await loadFromServer({...state.serverLoad,lod:e.target.value},{replaceUrl:true});return;}const file=state.glbs.find(item=>item.name.match(/lod([0-3])/i)?.[1]===e.target.value);if(file)try{await loadGlb(file)}catch(error){showLoadError(error)}else if(state.object)setStatus(`LOD${e.target.value} is not among the loaded GLB files.`)});
for(const id of ['search','classificationFilter','decisionFilter','queueSort'])$(id).addEventListener('input',()=>{renderHoleList();renderMarkers();});
for(const id of ['action','genuineVoid','continuousSurface','overrideConfirm','note','confidence'])$(id).addEventListener(id==='note'?'input':'change',()=>{if(id==='action'){const selected=parsePatchActionValue($('action').value);if(selected.candidateId)state.patchOptionId=selected.candidateId;$('method').value=selected.action==='patch'?($('method').value==='planar'?'planar':'curvature-aware'):'not-applicable';state.autoSealBatchPreview=false;updateActionHelp();}rememberDraft();updateDecisionValidation();updatePreview()});
$('method').addEventListener('change',()=>{rememberDraft();updatePreview()});
$('previewOpacity').addEventListener('input',updatePreview);
$('saveDecision').addEventListener('click',async()=>{const hole=state.holes.find(item=>item.id===state.selected);if(!hole)return;const selected=parsePatchActionValue($('action').value),action=selected.action,genuineVoid=$('genuineVoid').value,continuousSurface=$('continuousSurface').value;const validation=validateReviewDecision({hole,action,genuineVoid,continuousSurface,overrideConfirmed:$('overrideConfirm').checked,note:$('note').value});if(!validation.valid){$('decisionWarning').hidden=false;$('decisionWarning').textContent=validation.errors.join(' ');$('decisionState').textContent='Not saved · resolve the warning below';return}
  const previous=state.decisions.get(hole.id)??null;state.undo.push({holeId:hole.id,previous});state.decisions.set(hole.id,{holeId:hole.id,action,...(action==='patch'?(selected.candidateId?{patchCandidateId:selected.candidateId}:{}):{}),...(hole.canonicalSourceRegionId?{canonicalSourceRegionId:hole.canonicalSourceRegionId,sourceAssetHash:state.serverMeta?.sourceAssetHash,canonicalSourceLocationM:hole.locationM}:{}),method:$('method').value,genuineVoid,continuousSurface,confidence:$('confidence').value,note:$('note').value.trim(),...(validation.riskyPatch?{overrideConfirmed:true,overrideReason:'reviewer explicitly confirmed the UI warning'}:{}),...(previous?.history?{history:previous.history}: {})});
  try{await persist();}catch(error){if(previous)state.decisions.set(hole.id,previous);else state.decisions.delete(hole.id);state.undo.pop();$('decisionWarning').hidden=false;$('decisionWarning').textContent=`Could not save decision: ${error.message}`;$('decisionState').textContent='Not saved · durable store error';return}
  state.drafts.delete(hole.id);state.autoSealSnapshot=null;$('undoAutoSealButton').disabled=true;$('decisionState').textContent=action==='unsure'?`Saved unsure note · counted as unsure · ${$('objectId').value} · ${state.auditHash.slice(0,12)}…`:`Saved locally · ${$('objectId').value} · ${state.auditHash.slice(0,12)}…`;$('undoDecision').disabled=false;renderMarkers();updatePreview();});
$('undoDecision').addEventListener('click',async()=>{const index=state.undo.map(item=>item.holeId).lastIndexOf(state.selected);if(index<0)return;const [item]=state.undo.splice(index,1),before=new Map(state.decisions);if(item.previous)state.decisions.set(item.holeId,item.previous);else state.decisions.delete(item.holeId);state.drafts.delete(item.holeId);try{await persist();}catch(error){state.decisions=before;state.undo.splice(index,0,item);showLoadError(error);return}loadDecisionForm(state.holes.find(h=>h.id===state.selected));$('decisionState').textContent=state.decisions.has(state.selected)?'Restored previous saved decision':'Undo complete · no saved decision';state.preview=false;updatePreview();});
$('resetDecision').addEventListener('click',async()=>{if(!state.selected)return;const before=new Map(state.decisions),beforeDraft=state.drafts.get(state.selected);state.decisions.delete(state.selected);state.drafts.delete(state.selected);try{await persist();}catch(error){state.decisions=before;if(beforeDraft)state.drafts.set(state.selected,beforeDraft);showLoadError(error);return}state.preview=false;loadDecisionForm(state.holes.find(h=>h.id===state.selected));$('decisionState').textContent='Reset · no saved decision';updatePreview();});
$('autoSealButton').addEventListener('click',async()=>{
  if(!state.object||!state.audit)return;
  const button=$('autoSealButton');button.disabled=true;$('autoSealSummary').textContent='Checking boundary matches and temporary inside/outside ray parity…';setStatus('Seal interior (auto): analyzing geometry in memory.');
  await new Promise(resolve=>setTimeout(resolve,0));
  try{
    const derived={loops:state.boundaryLoops,boundaryEdges:state.audit.summary?.boundaryEdges??0,nonManifoldEdges:state.audit.summary?.nonManifoldEdges??0,ignoredBoundaryEdges:0};
    // The browser loop pass reports its own topology counts; use those rather
    // than audit totals, which may describe the unprocessed source mesh.
    if(state.boundaryAnalysis)Object.assign(derived,state.boundaryAnalysis);
    const analysis=analyzeAutoSeal(state.object,state.holes,derived,{intendedHeightM:state.audit.intendedHeightM??state.heightM??1});state.autoSealAnalysis=analysis;
    state.autoSealSnapshot={decisions:new Map(state.decisions),drafts:new Map(state.drafts)};
    const applied=applyAutoSealDecisions(state.decisions,state.holes,analysis,{auditHash:state.auditHash,intendedHeightM:state.audit.intendedHeightM??state.heightM});
    state.decisions=applied.decisions;
    for(const decision of applied.applied)state.drafts.delete(decision.holeId);
    try{await persist();}catch(error){const restored=restoreAutoSealSnapshot(state.autoSealSnapshot);state.decisions=restored.decisions;state.drafts=restored.drafts;state.autoSealSnapshot=null;throw error;}
    state.autoSealBatchPreview=true;state.preview=true;disposePreview();state.previewGroup=makeAutoSealPreview(analysis,state.boundaryLoops,{selectedId:state.selected});state.scene.add(state.previewGroup);state.previewGroup.visible=true;
    const c=analysis.counts,v=analysis.validation;
    const added={patch:0,'bottom-cap':0,occluder:0,leave:0};for(const decision of applied.applied)added[decision.action]=(added[decision.action]??0)+1;
    const reasons=analysis.decisions.filter(item=>item.action==='needs-human').map(item=>`${item.holeId}: ${item.reason}`).join(' · ');
    $('autoSealSummary').textContent=`Auto seal: ${c.patched} patch · ${c.capped} cap · ${c.occluded} occluder · ${c.leftExteriorChannel} exterior channel left open · ${c.needsHuman} need human. Added ${applied.applied.length} new decisions; existing decisions were kept. Matched loops ${analysis.modelEvidence.matchedLoops}/${analysis.modelEvidence.loopCount}; ${analysis.modelEvidence.nonManifoldEdges} non-manifold edges recorded, ${analysis.modelEvidence.locallyAffectedByNonManifold} findings locally affected. Interior segment rays: ${v.interiorRaySamples} sampled, ${v.interiorRaySeeThroughBefore} see-through before, ${v.interiorRaySeeThroughAfter} after, ${v.interiorRayBlockedByPreview} newly blocked by preview. Exterior channels: all ${v.exteriorChannelsPreserved}/${v.exteriorChannelSamples} left unchanged; ${v.exteriorChannelsOpenInSource} sample segments traverse source, ${v.exteriorChannelsBlockedInSource} already hit source geometry. Closure area ${v.closureAreaM2.toFixed(5)} m²; external-shape change upper bound ${v.externalShapeChangeUpperBoundM2.toFixed(5)} m²; inset-core external change 0 m². ${reasons?`Needs human: ${reasons}`:'No unresolved findings.'} Estimates are based on temporary surfaces and segment/triangle intersections; no package geometry was changed.`;
    if(state.selected)loadDecisionForm(state.holes.find(hole=>hole.id===state.selected));
    renderHoleList();renderMarkers();updateLoadedMeta();$('undoAutoSealButton').disabled=!state.autoSealSnapshot;setStatus(`Seal interior (auto) completed locally · ${applied.applied.length} decisions recorded · package unchanged.`);
  }catch(error){state.autoSealSnapshot=null;$('undoAutoSealButton').disabled=true;$('autoSealSummary').textContent=`Auto seal did not apply decisions: ${error.message}`;setStatus(`Seal interior (auto) failed: ${error.message}`);}
  finally{button.disabled=!state.object||!state.audit;}
});
 $('undoAutoSealButton').addEventListener('click',()=>{
  if(!state.autoSealSnapshot)return;
  const restored=restoreAutoSealSnapshot(state.autoSealSnapshot);state.decisions=restored.decisions;state.drafts=restored.drafts;state.autoSealSnapshot=null;state.autoSealBatchPreview=false;state.preview=false;disposePreview();persist();
  if(state.selected)loadDecisionForm(state.holes.find(hole=>hole.id===state.selected));
  renderHoleList();renderMarkers();$('undoAutoSealButton').disabled=true;$('autoSealSummary').textContent='Auto seal undone. The prior local decision and draft maps were restored exactly; the package was never changed.';setStatus('Auto seal undone · prior local decision state restored.');
});
 $('bestViewButton').addEventListener('click',()=>{const hole=state.holes.find(item=>item.id===state.selected);if(!hole)return;focusMarker(hole,{forceBest:true});const visibility=markerVisibility(hole);if(visibility.occluded&&$('markerDepth').checked){$('markerDepth').checked=false;renderMarkers();state.focusResult={...(state.focusResult??{}),displayed:visibility.projected&&visibility.inFront&&!visibility.clipped};updateSelectedMarkerBadge();setFocusStatus(`${hole.id} has no clear line of sight from the best candidate view; its locator is shown dimmed through the surface. This is locator recovery, not proof that the hole is visible.`);}});
 $('revealMarkerButton').addEventListener('click',()=>{ $('markerDepth').checked=!$('markerDepth').checked;renderMarkers();const hole=state.holes.find(item=>item.id===state.selected);if(hole)finalizeFocusMarker(hole,$('markerDepth').checked?'Depth-tested selected locator restored.':'Depth-test off: far-side selected locator is dimmed through the surface.');});
$('markerTooltip').addEventListener('pointerleave',()=>{$('markerTooltip').hidden=true;});
$('exportButton').addEventListener('click',()=>{if(!state.audit)return;const data=serializeDecisions();const blob=new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'});const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=`${data.objectId.replace(/[^\w.-]+/g,'-')}-hole-decisions.json`;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)});
$('importButton').addEventListener('click',()=>$('decisionsInput').click());
$('decisionsInput').addEventListener('change',async e=>{try{const data=JSON.parse(await e.target.files[0].text());if(data.protocol!=='elsemesh.capture-hole-decisions/1'||data.auditHash!==state.auditHash||data.objectId!==$('objectId').value.trim())throw new Error('Decision file protocol, object ID, or audit hash does not match the loaded audit.');const valid=new Set(state.holes.map(h=>h.id));for(const d of data.decisions??[])if(!valid.has(d.holeId))throw new Error(`Unknown hole ID: ${d.holeId}`);state.decisions=new Map((data.decisions??[]).map(d=>[d.holeId,d]));await persist();renderHoleList();if(state.selected)loadDecisionForm(state.holes.find(h=>h.id===state.selected));setStatus('Decision list imported and validated against current audit bytes.')}catch(error){showLoadError(error)}});

document.querySelectorAll('[data-camera]').forEach(button=>button.addEventListener('click',()=>setCamera(button.dataset.camera)));
function setActivePreset(preset){document.querySelectorAll('[data-camera]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.camera===preset)));}
function setCamera(preset){if(!state.object)return;const bounds=state.bounds??new THREE.Box3().setFromObject(state.object),center=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3()),eye={front:[-1,.04,0],back:[1,.04,0],left:[0,.04,1],right:[0,.04,-1],top:[0,1,.02],underside:[0,-1,.02],eye:[-1,-.04,0],balcony:[-1.35,.72,1.8]}[preset]??[-1,.04,0],direction=new THREE.Vector3(...eye).normalize(),r=cameraFrameDistance(size,state.camera.fov,state.camera.aspect,1.22,direction);state.settingCamera=true;state.controls.target.copy(center);state.camera.position.copy(center).addScaledVector(direction,r);state.camera.up=(preset==='top'||preset==='underside')?new THREE.Vector3(0,0,-1):new THREE.Vector3(0,1,0);state.camera.lookAt(center);state.controls.update();state.settingCamera=false;state.camera.updateMatrixWorld(true);state.focusResult=null;disposeGroup(state.focusBoundaryGroup);setFocusStatus('');$('markerTooltip').hidden=true;state.referenceGroup.visible=$('references').checked;setActivePreset(preset);state.preview=false;updatePreview();renderMarkers();}
$('focusButton').addEventListener('click',()=>{const hole=state.holes.find(item=>item.id===state.selected);if(hole)focusMarker(hole)});
$('resetViewButton').addEventListener('click',()=>setCamera('front'));
$('viewMode').addEventListener('change',applyViewMode);
$('markerDepth').addEventListener('change',renderMarkers);
$('showApproxExtent').addEventListener('change',renderMarkers);
$('markerDisplay').addEventListener('change',renderMarkers);$('markerLabels').addEventListener('change',renderMarkers);
$('turntable').addEventListener('change',()=>{setActivePreset(null);setFocusStatus('');$('markerTooltip').hidden=true;if($('turntable').checked){state.preview=false;updatePreview();}renderMarkers();});
$('viewControlsSummary')?.addEventListener('click',()=>setTimeout(resize,0));
window.__holeReviewDebug=()=>({objectId:$('objectId').value,glb:state.currentGlbName,audit:state.currentAuditName,auditHash:state.auditHash,holeCount:state.holes.length,loopCount:state.boundaryLoops.length,boundaryAnalysis:state.boundaryAnalysis?{boundaryEdges:state.boundaryAnalysis.boundaryEdges,nonManifoldEdges:state.boundaryAnalysis.nonManifoldEdges,ignoredBoundaryEdges:state.boundaryAnalysis.ignoredBoundaryEdges}:null,autoSeal:state.autoSealAnalysis,markers:state.holes.map(hole=>{const anchor=markerPositionInfo(hole);return{id:hole.id,action:hole.action,kind:anchor.kind,flag:anchor.centroidFlag,distanceM:anchor.distance??null,matchConfidence:anchor.match?.confidence??null,matched:!!anchor.match?.confident,matchLoop:anchor.match?.loop?{pointCount:anchor.match.loop.points.length,diameterM:anchor.match.loop.diameterM,areaM2:anchor.match.loop.areaM2,perimeterM:anchor.match.loop.perimeterM,center:anchor.match.loop.center.toArray()}:null,point:anchor.point.toArray()};}),markerVisibility:state.holes.map(hole=>({id:hole.id,...markerVisibility(hole)})),projectedMarkers:state.holes.map(hole=>{const p=markerPosition(hole).clone().project(state.camera),rect=renderer.domElement.getBoundingClientRect();return{id:hole.id,x:rect.left+(p.x+1)*rect.width/2,y:rect.top+(1-p.y)*rect.height/2,depth:p.z};}),focusResult:state.focusResult,focusMarkerCount:state.markerGroup.children.filter(item=>item.userData.holeId).length,focusBoundaryCount:state.focusBoundaryGroup.children.length,focusBoundaryAction:state.focusBoundaryGroup.children[0]?.userData.action??null,referenceVisible:state.referenceGroup.visible,scaleCaptionRect:$('scaleRefCaption').getBoundingClientRect().toJSON(),badgeRect:$('selectedMarkerBadge').getBoundingClientRect().toJSON(),preview:state.preview,previewCounts:state.previewGroup.userData.previewCounts??null,previewMatch:state.previewMatch?{confident:state.previewMatch.confident,confidence:state.previewMatch.confidence,reason:state.previewMatch.reason}:null,previewTopology:state.previewTopology,previewValidation:state.previewValidation,progress:summarizeDecisionProgress(state.holes,state.decisions)});
$('references').addEventListener('change',()=>{state.referenceGroup.visible=$('references').checked&&!state.focusResult?.focusActive;$('scaleRefCaption').hidden=!$('references').checked;$('scaleRefText').textContent=$('references').checked?'Scale references: 1.8 m person · 2.1 m doorway. 3D figures hide during focused views; the metric remains screen-fixed.':'Scale references are hidden.';});
for(const button of document.querySelectorAll('.help-tip')){const popover=button.querySelector('.help-popover');let hideTimer;const reveal=()=>{clearTimeout(hideTimer);popover.hidden=false;const rect=button.getBoundingClientRect(),width=popover.offsetWidth,height=popover.offsetHeight;let left=rect.right+width+16<=window.innerWidth?rect.right+8:rect.left-width-8;left=Math.max(12,Math.min(window.innerWidth-width-12,left));let top=rect.bottom+height+8<=window.innerHeight?rect.bottom+6:rect.top-height-6;top=Math.max(12,Math.min(window.innerHeight-height-12,top));popover.style.left=`${left}px`;popover.style.top=`${top}px`;};const dismiss=()=>{clearTimeout(hideTimer);hideTimer=setTimeout(()=>{if(!button.matches(':hover')&&!popover.matches(':hover')&&!button.contains(document.activeElement))popover.hidden=true;},140);};button.addEventListener('pointerenter',reveal);button.addEventListener('focus',reveal);button.addEventListener('pointerleave',dismiss);popover.addEventListener('pointerenter',()=>clearTimeout(hideTimer));popover.addEventListener('pointerleave',dismiss);button.addEventListener('blur',dismiss);button.addEventListener('keydown',event=>{if(event.key==='Escape'){popover.hidden=true;button.focus();}});button.addEventListener('click',()=>popover.hidden?reveal():popover.hidden=true);}
function updateClip(){const bounds=state.object?new THREE.Box3().setFromObject(state.object):new THREE.Box3(new THREE.Vector3(-1,0,-1),new THREE.Vector3(1,4,1));const y=bounds.min.y+(bounds.max.y-bounds.min.y)*Number($('clipHeight').value)/100;state.clipping=new THREE.Plane(new THREE.Vector3(0,-1,0),y);renderer.clippingPlanes=$('clipToggle').checked?[state.clipping]:[];$('clipHeight').disabled=!state.object||!$('clipToggle').checked;$('clipHeightValue').textContent=$('clipToggle').checked?`${y.toFixed(2)} m`:'Off';applyViewMode();renderMarkers();}
$('clipToggle').addEventListener('change',updateClip);$('clipHeight').addEventListener('input',updateClip);
$('objectId').addEventListener('change',()=>{if(state.audit)try{const saved=JSON.parse(localStorage.getItem(`elsemesh-hole-decisions:${$('objectId').value.trim()}:${state.auditHash}`)??'{}');state.decisions=new Map((saved.decisions??[]).map(item=>[item.holeId,item]));renderHoleList()}catch{state.decisions=new Map()}});
document.addEventListener('keydown',event=>{if(event.target instanceof Element&&event.target.matches('input,textarea,select'))return;const list=visibleHoles();if(!list.length)return;let index=list.findIndex(h=>h.id===state.selected);if(event.key==='j'||event.key==='ArrowDown'||event.key==='ArrowRight'){event.preventDefault();selectHole(list[(index+1+list.length)%list.length].id)}else if(event.key==='k'||event.key==='ArrowUp'||event.key==='ArrowLeft'){event.preventDefault();selectHole(list[(index-1+list.length)%list.length].id)}else if(event.key==='1'){$('action').value='patch';$('action').dispatchEvent(new Event('change'))}else if(event.key==='2'){$('action').value='occluder';$('action').dispatchEvent(new Event('change'))}else if(event.key==='3'){$('action').value='bottom-cap';$('action').dispatchEvent(new Event('change'))}else if(event.key==='4'){$('action').value='leave';$('action').dispatchEvent(new Event('change'))}});
const drop=$('viewport');drop.addEventListener('dragover',event=>{event.preventDefault();drop.classList.add('dragover')});drop.addEventListener('dragleave',event=>{if(!drop.contains(event.relatedTarget))drop.classList.remove('dragover')});drop.addEventListener('drop',async event=>{event.preventDefault();drop.classList.remove('dragover');const files=[...event.dataTransfer.files],audit=files.find(file=>file.name.toLowerCase().endsWith('.json')),glbs=files.filter(file=>file.name.toLowerCase().endsWith('.glb'));clearLoadError();setLoading(true,`Loading dropped ${glbs.length} GLB(s) and ${audit?'audit JSON':'no audit JSON'}…`);state.serverMeta=null;state.serverLoad=null;try{if(audit)await loadAudit(audit);if(glbs.length)await loadGlbs(glbs);if(audit&&state.object)selectHole(visibleHoles()[0]?.id);if(!audit||!glbs.length)throw new Error('Drop both a GLB and matching audit JSON together.');}catch(error){showLoadError(error)}finally{setLoading(false);}});
startupLoad();

function escapeText(value){return String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]))}
