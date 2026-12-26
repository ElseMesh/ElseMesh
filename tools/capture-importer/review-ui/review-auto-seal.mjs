import * as THREE from 'three';
import { makeLoopPreviewGeometry, makeInsetCoreGeometry, makeCurvaturePatchPreviewGeometry, matchAuditHoleToLoop } from './review-repair-preview.mjs';

const RAY_DIRECTIONS = [
  new THREE.Vector3(1, 0.371, 0.217).normalize(),
  new THREE.Vector3(-0.151, 1, -0.269).normalize(),
  new THREE.Vector3(0.293, -0.173, 1).normalize(),
];

/** Makes local decisions from per-finding evidence. Non-manifold edges and
 * unmatched loops are recorded and scoped to nearby findings; neither is a
 * global veto. Temporary loop surfaces are analysis-only and never mutate GLB. */
export function analyzeAutoSeal(root, holes, derived, { intendedHeightM = 1, minRayAgreement = 2 / 3 } = {}) {
  if (!(intendedHeightM > 0)) throw new RangeError('intendedHeightM must be positive.');
  const assignments = matchLoopsOneToOne(holes, derived.loops);
  const sourceTriangles = collectTriangles(root);
  const loopTriangles = derived.loops.flatMap(loop => geometryTriangles(makeLoopPreviewGeometry(loop)));
  const analysisTriangles = [...sourceTriangles, ...loopTriangles];
  const bounds = new THREE.Box3().setFromObject(root), diagonal = bounds.getSize(new THREE.Vector3()).length();
  const results = [];

  for (const { hole, match } of assignments) {
    if (!match.confident) {
      results.push({ holeId: hole.id, action: 'needs-human', reason: match.reason, matchConfidence: match.confidence ?? 0 });
      continue;
    }
    const loop = match.loop;
    // A user-authored leave classification is an explicit keep-open instruction.
    if (hole.action === 'leave') {
      results.push({ holeId: hole.id, action: 'leave', category: 'left exterior channel', reason: 'preserved the audit leave classification; auto seal adds no surface to this opening', matchConfidence: match.confidence });
      continue;
    }
    const nearBase = loop.center.y - bounds.min.y <= Math.max(intendedHeightM * 0.025, 0.045) && Math.abs(loop.normal.y) >= 0.65;
    if (nearBase && match.confidence >= 0.84) {
      const cap = makeLoopPreviewGeometry(loop);
      if (cap) {
        cap.dispose();
        results.push({ holeId: hole.id, action: 'bottom-cap', category: 'capped', method: 'bottom-cap', reason: 'high-confidence matched loop lies at the lower contact plane; a boundary-shaped underside cap can be previewed despite nearby unrelated non-manifold topology', matchConfidence: match.confidence, occupancyAgreement: null, closureAreaM2: loop.areaM2 });
        continue;
      }
    }
    const nearbyNonManifoldM = nearestNonManifoldDistance(loop, derived.nonManifoldSegments ?? []);
    const nonManifoldLimit = Math.max(0.025, Math.min(0.09, loop.diameterM * 0.18));
    if (nearbyNonManifoldM <= nonManifoldLimit) {
      results.push({ holeId: hole.id, action: 'needs-human', reason: `a non-manifold edge is ${nearbyNonManifoldM.toFixed(3)} m from this boundary; local inside/outside evidence may be unreliable`, matchConfidence: match.confidence, nearbyNonManifoldM });
      continue;
    }

    const offset = Math.max(intendedHeightM * 0.004, Math.min(0.025, (hole.diameterM || loop.diameterM) * 0.12));
    const plus = classifyPoint(loop.center.clone().addScaledVector(loop.normal, offset), analysisTriangles, bounds);
    const minus = classifyPoint(loop.center.clone().addScaledVector(loop.normal, -offset), analysisTriangles, bounds);
    const agreement = Math.min(plus.agreement, minus.agreement);
    const separatesInterior = plus.inside !== minus.inside && agreement >= minRayAgreement;
    if (!separatesInterior) {
      // Short loops with clear surface continuity can still be repaired even if
      // global parity is compromised by distant open/non-manifold topology.
      const patchLimit = Math.max(0.012, intendedHeightM * 0.018);
      const featureRisk = /face|hand|text|silhouette|sharp|feature/i.test(`${hole.reason ?? ''} ${hole.locationLabel ?? ''}`);
      const tinyContinuous = loop.diameterM <= patchLimit && loop.areaM2 <= Math.PI * patchLimit * patchLimit / 4 &&
        loop.points.length <= 96 && Number.isFinite(hole.normalSpreadDegrees) && hole.normalSpreadDegrees <= 28 &&
        hole.selfIntersection !== true && hole.nearbySeparateComponent !== true && !featureRisk;
      if (tinyContinuous) {
        results.push({ holeId: hole.id, action: 'patch', category: 'patched', method: 'curvature-aware', reason: 'tiny single boundary loop with coherent surrounding surface; local patch is below the scale-aware area and feature-risk limits', matchConfidence: match.confidence, occupancyAgreement: agreement, closureAreaM2: loop.areaM2 });
      } else {
        results.push({ holeId: hole.id, action: 'needs-human', reason: plus.ambiguous || minus.ambiguous ? 'ray parity is inconsistent on one side and this loop does not meet the tiny continuous-surface patch gate' : 'both sides classify alike and this loop is too large or feature-sensitive for an automatic patch', matchConfidence: match.confidence, occupancyAgreement: agreement, nearbyNonManifoldM });
      }
      continue;
    }

    const patchLimit = Math.max(0.012, intendedHeightM * 0.018);
    const featureRisk = /face|hand|text|silhouette|sharp|feature/i.test(`${hole.reason ?? ''} ${hole.locationLabel ?? ''}`);
    const tinyContinuous = loop.diameterM <= patchLimit && loop.areaM2 <= Math.PI * patchLimit * patchLimit / 4 &&
      loop.points.length <= 96 && Number.isFinite(hole.normalSpreadDegrees) && hole.normalSpreadDegrees <= 28 &&
      hole.selfIntersection !== true && hole.nearbySeparateComponent !== true && !featureRisk;
    if (tinyContinuous) {
      results.push({ holeId: hole.id, action: 'patch', category: 'patched', method: 'curvature-aware', reason: 'tiny single boundary loop with coherent surrounding surface; local patch is below the scale-aware area and feature-risk limits', matchConfidence: match.confidence, occupancyAgreement: agreement, closureAreaM2: loop.areaM2 });
    } else {
      results.push({ holeId: hole.id, action: 'occluder', category: 'occluded', method: 'inset-core', reason: 'matched opening separates interior from exterior; an inset boundary-shaped core blocks interior sight/rays while leaving the exterior silhouette unchanged', matchConfidence: match.confidence, occupancyAgreement: agreement, closureAreaM2: loop.areaM2 });
    }
  }

  const counts = { patched: 0, capped: 0, occluded: 0, leftExteriorChannel: 0, needsHuman: 0 };
  for (const item of results) {
    if (item.action === 'patch') counts.patched++;
    else if (item.action === 'bottom-cap') counts.capped++;
    else if (item.action === 'occluder') counts.occluded++;
    else if (item.action === 'leave') counts.leftExteriorChannel++;
    else counts.needsHuman++;
  }
  for (const item of results) {
    const assignment = assignments.find(candidate => candidate.hole.id === item.holeId);
    if (assignment?.match.confident) {
      item.previewLoop = assignment.match.loop;
      item.nearbyNonManifoldM = nearestNonManifoldDistance(assignment.match.loop, derived.nonManifoldSegments ?? []);
      item.nearbyNonManifold = item.nearbyNonManifoldM <= Math.max(0.025, Math.min(0.09, assignment.match.loop.diameterM * 0.18));
    }
  }
  const closeDecisions = results.filter(item => ['patch', 'bottom-cap', 'occluder'].includes(item.action));
  const validation = validatePredictedClosures(root, results, assignments, sourceTriangles, bounds, intendedHeightM);
  return {
    protocol: 'elsemesh.capture-hole-auto-seal/2',
    reliable: closeDecisions.length > 0 && results.every(item => item.action !== 'needs-human' || !!item.reason),
    modelEvidence: {
      completeLoopCoverage: assignments.every(item => item.match.confident),
      boundaryEdges: derived.boundaryEdges, nonManifoldEdges: derived.nonManifoldEdges,
      ignoredBoundaryEdges: derived.ignoredBoundaryEdges,
      matchedLoops: assignments.filter(item => item.match.confident).length,
      loopCount: derived.loops.length,
      locallyAffectedByNonManifold: results.filter(item => item.nearbyNonManifold).length,
      unmatchedFindings: assignments.filter(item => !item.match.confident).map(item => item.hole.id)
    },
    counts, decisions: results, validation
  };
}

/** Returns visible, clearly approximate repair surfaces for the current batch. */
export function makeAutoSealPreview(analysis, loops, { showLeave = true, selectedId = null } = {}) {
  const group = new THREE.Group();
  const actionColors = { patch: 0xff9f28, 'bottom-cap': 0x8db5ff, occluder: 0x26c9c4 };
  let previewSurfaces = 0, leaveOutlines = 0, selectedPreview = false;
  for (const item of analysis.decisions) {
    if (item.action === 'needs-human' || (item.action === 'leave' && !showLeave)) continue;
    const matched = item.previewLoop ?? loops.find(candidate => candidate.holeId === item.holeId);
    if (!matched) continue;
    const selected = item.holeId === selectedId;
    if (item.action === 'leave') {
      const points = matched.points.map(point => point.clone().addScaledVector(matched.normal, 0.009));
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: selected ? 0x54f0ff : 0x49cbd4, transparent: !selected, opacity: selected ? 1 : 0.42, depthTest: false }));
      line.userData.holeId = item.holeId; line.userData.action = 'leave'; line.renderOrder = selected ? 12 : 3; group.add(line); leaveOutlines++; continue;
    }
    let geometry;
    if (item.action === 'patch') geometry = makeCurvaturePatchPreviewGeometry(matched);
    else if (item.action === 'bottom-cap') geometry = makeLoopPreviewGeometry(matched);
    else if (item.action === 'occluder') geometry = makeInsetCoreGeometry(matched, { scale: 0.74, insetM: 0.035 });
    if (!geometry) continue;
    const material = new THREE.MeshBasicMaterial({ color: selected && item.action === 'patch' ? 0xff238b : actionColors[item.action], side: THREE.DoubleSide, transparent: true, opacity: selected ? (item.action === 'bottom-cap' ? 0.36 : 0.98) : (item.action === 'bottom-cap' ? 0.1 : 0.12), depthWrite: false, depthTest: !selected });
    const mesh = new THREE.Mesh(geometry, material); mesh.userData.holeId = item.holeId; mesh.userData.action = item.action; group.add(mesh);
    mesh.renderOrder = selected ? 12 : 2;
    if (selected) selectedPreview = true;
    const points = matched.points.map(point => point.clone().addScaledVector(matched.normal, item.action === 'occluder' ? -0.035 : 0.012));
    const lineGeometry = new THREE.BufferGeometry().setFromPoints([...points, points[0]]);
    const edge = new THREE.Line(lineGeometry, new THREE.LineBasicMaterial({ color: selected ? 0xffffff : actionColors[item.action], transparent: !selected, opacity: selected ? 1 : 0.32, depthTest: false })); edge.userData.holeId = item.holeId; edge.renderOrder = selected ? 14 : 4; group.add(edge); previewSurfaces++;
  }
  group.userData.previewCounts = { previewSurfaces, leaveOutlines, selectedPreview };
  group.userData.dispose = () => { for (const child of group.children) { child.geometry?.dispose(); for (const material of Array.isArray(child.material) ? child.material : child.material ? [child.material] : []) material.dispose(); } };
  return group;
}

export function applyAutoSealDecisions(decisions, holes, analysis, { auditHash, intendedHeightM }) {
  const next = new Map(decisions), applied = [];
  for (const candidate of analysis.decisions) {
    if (candidate.action === 'needs-human' || next.has(candidate.holeId)) continue;
    const hole = holes.find(item => item.id === candidate.holeId);
    if (!hole) continue;
    const record = {
      holeId: hole.id, action: candidate.action,
      method: candidate.action === 'patch' ? 'curvature-aware' : 'not-applicable',
      genuineVoid: candidate.action === 'patch' ? 'no' : 'yes',
      continuousSurface: candidate.action === 'patch' ? 'yes' : 'no', confidence: 'medium',
      note: `Seal interior (auto): ${candidate.reason}. Local decision only; no geometry or package was changed.`,
      autoSeal: { protocol: analysis.protocol, auditHash, intendedHeightM, matchConfidence: candidate.matchConfidence, occupancyAgreement: candidate.occupancyAgreement, category: candidate.category, closureAreaM2: candidate.closureAreaM2 }
    };
    next.set(hole.id, record); applied.push(record);
  }
  return { decisions: next, applied };
}

export function restoreAutoSealSnapshot(snapshot) { return { decisions: new Map(snapshot.decisions), drafts: new Map(snapshot.drafts) }; }

function matchLoopsOneToOne(holes, loops) {
  const pairs = [];
  for (const hole of holes) for (const loop of loops) {
    const match = matchAuditHoleToLoop(hole, [loop]);
    pairs.push({ hole, match });
  }
  pairs.sort((a, b) => b.match.confidence - a.match.confidence);
  const usedHoles = new Set(), usedLoops = new Set(), assigned = [];
  for (const pair of pairs) {
    if (!pair.match.confident || usedHoles.has(pair.hole) || usedLoops.has(pair.match.loop)) continue;
    usedHoles.add(pair.hole); usedLoops.add(pair.match.loop); assigned.push(pair);
  }
  for (const hole of holes) if (!usedHoles.has(hole)) {
    const best = pairs.find(pair => pair.hole === hole)?.match;
    assigned.push({ hole, match: { ...(best ?? {}), confident: false, reason: best?.reason ?? 'no derived loop candidate' } });
  }
  return assigned;
}

function nearestNonManifoldDistance(loop, segments) {
  let minimum = Infinity;
  for (const segment of segments) {
    const a = segment.a, b = segment.b, edge = b.clone().sub(a), denominator = Math.max(edge.lengthSq(), 1e-20);
    for (const point of loop.points) {
      const t = Math.max(0, Math.min(1, point.clone().sub(a).dot(edge) / denominator));
      minimum = Math.min(minimum, point.distanceTo(a.clone().addScaledVector(edge, t)));
    }
  }
  return minimum;
}

function collectTriangles(root) {
  root.updateMatrixWorld(true); const triangles = [];
  root.traverse(mesh => {
    if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
    const position = mesh.geometry.attributes.position, index = mesh.geometry.index;
    for (let i = 0; i + 2 < (index?.count ?? position.count); i += 3) triangles.push([
      new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld),
      new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(mesh.matrixWorld),
      new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2).applyMatrix4(mesh.matrixWorld)
    ]);
  });
  return triangles;
}
function geometryTriangles(geometry) {
  if (!geometry) return [];
  const p = geometry.attributes.position, index = geometry.index, triangles = [];
  for (let i = 0; i + 2 < (index?.count ?? p.count); i += 3) triangles.push([
    new THREE.Vector3().fromBufferAttribute(p, index ? index.getX(i) : i),
    new THREE.Vector3().fromBufferAttribute(p, index ? index.getX(i + 1) : i + 1),
    new THREE.Vector3().fromBufferAttribute(p, index ? index.getX(i + 2) : i + 2)
  ]);
  geometry.dispose(); return triangles;
}
function classifyPoint(point, triangles, bounds) {
  const votes = [], diagonal = bounds.getSize(new THREE.Vector3()).length();
  for (const direction of RAY_DIRECTIONS) {
    const ray = new THREE.Ray(point.clone(), direction), distances = [], target = new THREE.Vector3();
    for (const [a, b, c] of triangles) {
      const hit = ray.intersectTriangle(a, b, c, false, target);
      if (hit) { const distance = hit.distanceTo(point); if (distance > Math.max(1e-5, diagonal * 1e-6)) distances.push(distance); }
    }
    distances.sort((a, b) => a - b); let crossings = 0, previous = -Infinity;
    for (const distance of distances) if (distance - previous > Math.max(1e-5, diagonal * 1e-5)) { crossings++; previous = distance; }
    votes.push(crossings % 2 === 1);
  }
  const inside = votes.filter(Boolean).length >= 2, agreement = votes.filter(value => value === inside).length / votes.length;
  return { inside, agreement, ambiguous: agreement < 2 / 3 };
}

function validatePredictedClosures(root, results, assignments, sourceTriangles, bounds, intendedHeightM) {
  let interiorRaySamples = 0, interiorSeeThroughBefore = 0, interiorSeeThroughAfter = 0, exteriorChannelSamples = 0, exteriorChannelsOpenInSource = 0, exteriorChannelsBlockedInSource = 0;
  let externalShapeChangeUpperBoundM2 = 0, closureAreaM2 = 0, occluderAreaM2 = 0;
  const byId = new Map(assignments.map(item => [item.hole.id, item.match.loop]));
  for (const result of results) {
    const loop = byId.get(result.holeId); if (!loop) continue;
    const halfSpan = Math.max(0.04, Math.min(intendedHeightM * 0.08, loop.diameterM * 0.32));
    const start = loop.center.clone().addScaledVector(loop.normal, halfSpan);
    const end = loop.center.clone().addScaledVector(loop.normal, -halfSpan);
    const sourceBlocked = segmentHit(start, end, sourceTriangles);
    const action = result.action;
    if (action === 'leave') { exteriorChannelSamples++; if (!sourceBlocked) exteriorChannelsOpenInSource++; else exteriorChannelsBlockedInSource++; continue; }
    if (!['patch', 'bottom-cap', 'occluder'].includes(action)) continue;
    interiorRaySamples++; if (!sourceBlocked) interiorSeeThroughBefore++;
    const previewGeometry = action === 'patch' ? makeCurvaturePatchPreviewGeometry(loop) : action === 'bottom-cap' ? makeLoopPreviewGeometry(loop) : makeInsetCoreGeometry(loop, { scale: 0.74, insetM: 0.035 });
    const closureTriangles = geometryTriangles(previewGeometry);
    const blockedAfter = sourceBlocked || segmentHit(start, end, closureTriangles);
    if (!blockedAfter) interiorSeeThroughAfter++;
    const area = loop.areaM2 || 0; closureAreaM2 += area;
    if (action === 'occluder') occluderAreaM2 += area;
    else externalShapeChangeUpperBoundM2 += area;
  }
  return {
    rayMethod: 'per-finding finite segment/triangle intersections against source mesh and preview closure surface; analysis estimate only',
    interiorRaySamples, interiorRaySeeThroughBefore: interiorSeeThroughBefore,
    interiorRaySeeThroughAfter: interiorSeeThroughAfter,
    interiorRayBlockedByPreview: interiorSeeThroughBefore - interiorSeeThroughAfter,
    exteriorChannelSamples, exteriorChannelsPreserved: exteriorChannelSamples,
    exteriorChannelsOpenInSource, exteriorChannelsBlockedInSource,
    closureAreaM2, externalShapeChangeUpperBoundM2, internalOccluderExternalShapeChangeM2: 0,
    note: 'Predicted local surface checks. Final ray, silhouette, UV, atlas, collision, and manifold validation require an explicit derived importer rebuild.'
  };
}
function segmentHit(start, end, triangles) {
  const direction = end.clone().sub(start), length = direction.length(); direction.normalize();
  const ray = new THREE.Ray(start, direction), target = new THREE.Vector3();
  return triangles.some(([a, b, c]) => { const hit = ray.intersectTriangle(a, b, c, false, target); return !!hit && hit.distanceTo(start) <= length; });
}
