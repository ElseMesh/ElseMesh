import * as THREE from 'three';
import { makeLoopPreviewGeometry, matchAuditHoleToLoop } from './review-repair-preview.mjs';

const RAY_DIRECTIONS = [
  new THREE.Vector3(1, 0.371, 0.217).normalize(),
  new THREE.Vector3(-0.151, 1, -0.269).normalize(),
  new THREE.Vector3(0.293, -0.173, 1).normalize(),
];

/** Conservative local auto-seal analysis. Source meshes are read only. Matched
 * loops are capped in a temporary triangle set solely to test point parity.
 * If the resulting shell is not completely accounted for, no automatic action
 * is proposed. */
export function analyzeAutoSeal(root, holes, derived, { intendedHeightM = 1, minRayAgreement = 1 } = {}) {
  if (!(intendedHeightM > 0)) throw new RangeError('intendedHeightM must be positive.');
  const assignments = matchLoopsOneToOne(holes, derived.loops);
  const completeLoopCoverage = derived.ignoredBoundaryEdges === 0 && derived.nonManifoldEdges === 0 &&
    derived.boundaryEdges === derived.loops.reduce((sum, loop) => sum + loop.points.length, 0) &&
    assignments.every(item => item.match.confident) && new Set(assignments.map(item => item.match.loop)).size === derived.loops.length;
  const sourceTriangles = collectTriangles(root);
  const virtualTriangles = completeLoopCoverage ? [...sourceTriangles, ...derived.loops.flatMap(loop => geometryTriangles(makeLoopPreviewGeometry(loop)))] : sourceTriangles;
  const bounds = new THREE.Box3().setFromObject(root), size = bounds.getSize(new THREE.Vector3());
  const results = [];
  for (const { hole, match } of assignments) {
    if (!completeLoopCoverage || !match.confident) {
      results.push({ holeId: hole.id, action: 'needs-human', reason: !completeLoopCoverage ? 'temporary closed-shell test is incomplete: boundary chains, non-manifold edges, unmatched loops, or unmatched findings remain' : match.reason, matchConfidence: match.confidence ?? 0 });
      continue;
    }
    const loop = match.loop, offset = Math.max(intendedHeightM * 0.004, Math.min(0.025, (hole.diameterM || loop.diameterM) * 0.12));
    const plus = classifyPoint(loop.center.clone().addScaledVector(loop.normal, offset), virtualTriangles, bounds);
    const minus = classifyPoint(loop.center.clone().addScaledVector(loop.normal, -offset), virtualTriangles, bounds);
    const insideOutside = (plus.inside && !minus.inside) || (!plus.inside && minus.inside);
    const confidence = Math.min(plus.agreement, minus.agreement);
    if (confidence < minRayAgreement || plus.ambiguous || minus.ambiguous) {
      results.push({ holeId: hole.id, action: 'needs-human', reason: 'multi-direction ray parity did not agree on both sides of the boundary', matchConfidence: match.confidence, occupancyAgreement: confidence });
      continue;
    }
    if (plus.inside === minus.inside) {
      if (!plus.inside && (hole.reason || '').toLowerCase().includes('channel')) {
        results.push({ holeId: hole.id, action: 'leave', category: 'left exterior channel', reason: 'both sides classify as exterior air', matchConfidence: match.confidence, occupancyAgreement: confidence });
      } else {
        results.push({ holeId: hole.id, action: 'needs-human', reason: plus.inside ? 'both loop sides classify inside the temporary solid' : 'both sides classify as exterior air; no explicit channel evidence in the audit', matchConfidence: match.confidence, occupancyAgreement: confidence });
      }
      continue;
    }
    const nearBase = loop.center.y - bounds.min.y <= Math.max(intendedHeightM * 0.018, 0.035) && Math.abs(loop.normal.y) >= 0.72;
    if (nearBase) {
      results.push({ holeId: hole.id, action: 'bottom-cap', category: 'capped', reason: 'matched loop is at the lower contact plane and separates interior from exterior', matchConfidence: match.confidence, occupancyAgreement: confidence });
      continue;
    }
    const maxPatchDiameter = intendedHeightM * 0.01;
    const patchAreaLimit = Math.PI * (maxPatchDiameter / 2) ** 2 * 1.5;
    const coherent = Number.isFinite(hole.normalSpreadDegrees) && hole.normalSpreadDegrees <= 18 && hole.selfIntersection !== true && hole.nearbySeparateComponent !== true;
    if (hole.action === 'auto-patch' && loop.diameterM <= maxPatchDiameter && loop.areaM2 <= patchAreaLimit && loop.points.length <= 48 && coherent) {
      results.push({ holeId: hole.id, action: 'patch', category: 'patched', method: 'curvature-aware', reason: 'audit auto-patch candidate passes scale, loop-size, normal-coherence, and separation gates', matchConfidence: match.confidence, occupancyAgreement: confidence });
    } else {
      results.push({ holeId: hole.id, action: 'occluder', category: 'occluded', reason: insideOutside ? 'one side classifies inside and the other outside; an inset internal core is the conservative action' : 'interior opening classification', matchConfidence: match.confidence, occupancyAgreement: confidence });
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
  const closing = results.filter(item => ['patch', 'bottom-cap'].includes(item.action));
  return {
    protocol: 'elsemesh.capture-hole-auto-seal/1',
    reliable: completeLoopCoverage && results.every(item => item.action !== 'needs-human'),
    modelEvidence: { completeLoopCoverage, boundaryEdges: derived.boundaryEdges, nonManifoldEdges: derived.nonManifoldEdges, ignoredBoundaryEdges: derived.ignoredBoundaryEdges, matchedLoops: assignments.filter(item => item.match.confident).length, loopCount: derived.loops.length },
    counts,
    decisions: results,
    validation: {
      rayMethod: 'three-direction parity against source triangles plus temporary matched-loop caps; not a package repair test',
      interiorOpeningCandidates: results.filter(item => ['occluder', 'bottom-cap', 'patch'].includes(item.action)).length,
      virtualClosureRaysBlocked: closing.length,
      externalShapeChangeUpperBoundM2: closing.reduce((sum, item) => sum + (holes.find(hole => hole.id === item.holeId)?.areaM2 || 0), 0),
      internalOccluderExternalShapeChangeM2: 0,
      note: 'Predicted local topology checks only. Final ray, silhouette, UV, atlas, collision, and manifold validation require a derived importer rebuild.'
    }
  };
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
      continuousSurface: candidate.action === 'patch' ? 'yes' : 'no',
      confidence: 'medium',
      note: `Seal interior (auto): ${candidate.reason}. Local decision only; no geometry or package was changed.`,
      autoSeal: { protocol: analysis.protocol, auditHash, intendedHeightM, matchConfidence: candidate.matchConfidence, occupancyAgreement: candidate.occupancyAgreement }
    };
    next.set(hole.id, record); applied.push(record);
  }
  return { decisions: next, applied };
}

export function restoreAutoSealSnapshot(snapshot) {
  return { decisions: new Map(snapshot.decisions), drafts: new Map(snapshot.drafts) };
}

function matchLoopsOneToOne(holes, loops) {
  const candidates = holes.map(hole => ({ hole, match: matchAuditHoleToLoop(hole, loops) })).sort((a, b) => (b.match.confidence ?? 0) - (a.match.confidence ?? 0));
  const used = new Set();
  for (const item of candidates) {
    if (!item.match.confident || used.has(item.match.loop)) item.match = { ...item.match, confident: false, reason: used.has(item.match.loop) ? 'derived loop already matched to another audit finding' : item.match.reason };
    else used.add(item.match.loop);
  }
  return candidates;
}

function collectTriangles(root) {
  root.updateMatrixWorld(true);
  const triangles = [];
  root.traverse(mesh => {
    if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
    const position = mesh.geometry.attributes.position, index = mesh.geometry.index;
    for (let i = 0; i + 2 < (index?.count ?? position.count); i += 3) {
      triangles.push([
        new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld),
        new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(mesh.matrixWorld),
        new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2).applyMatrix4(mesh.matrixWorld)
      ]);
    }
  });
  return triangles;
}

function geometryTriangles(geometry) {
  if (!geometry) return [];
  const position = geometry.attributes.position, index = geometry.index, triangles = [];
  for (let i = 0; i + 2 < (index?.count ?? position.count); i += 3) triangles.push([
    new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i) : i),
    new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1),
    new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2)
  ]);
  geometry.dispose();
  return triangles;
}

function classifyPoint(point, triangles, bounds) {
  const agreement = [], diagonal = bounds.getSize(new THREE.Vector3()).length();
  for (const direction of RAY_DIRECTIONS) {
    const ray = new THREE.Ray(point.clone(), direction), distances = [], target = new THREE.Vector3();
    for (const [a, b, c] of triangles) {
      const hit = ray.intersectTriangle(a, b, c, false, target);
      if (!hit) continue;
      const distance = hit.distanceTo(point);
      if (distance > Math.max(1e-5, diagonal * 1e-6)) distances.push(distance);
    }
    distances.sort((a, b) => a - b);
    let crossings = 0, previous = -Infinity;
    for (const distance of distances) if (distance - previous > Math.max(1e-5, diagonal * 1e-5)) { crossings++; previous = distance; }
    agreement.push(crossings % 2 === 1);
  }
  const inside = agreement.filter(Boolean).length >= 2;
  const count = agreement.filter(value => value === inside).length;
  return { inside, agreement: count / agreement.length, ambiguous: count < 2 };
}
