import * as THREE from 'three';

/**
 * Split a projected self-intersecting closed polyline into bounded planar faces.
 * The returned loops are review candidates, not authoritative repair boundaries:
 * the source audit v1 does not bind ordered vertices to a hole ID.
 */
export function untangleBoundaryLoop(loop, { intendedHeightM = 1, maxCrossings = 256, maxAdjustmentM = null } = {}) {
  if (!Array.isArray(loop?.points) || loop.points.length < 3) return emptyTopology('boundary has fewer than three points');
  const points = loop.points.map(point => point.isVector3 ? point.clone() : new THREE.Vector3(...point));
  const plane = fitProjectionPlane(points);
  if (!plane) return emptyTopology('could not fit a stable projection plane');
  const projected = points.map(point => projectPoint(point, plane));
  const diameterM = Math.max(1e-6, loop.diameterM ?? new THREE.Box3().setFromPoints(points).getSize(new THREE.Vector3()).length());
  const toleranceM = Math.max(1e-9, diameterM * 1e-8);
  const intersectionsByKey = new Map(), segmentIntersections = Array.from({ length: points.length }, () => []), vertexAliases = new Map(), topologyWarnings = [];
  for (let a = 0; a < points.length; a++) {
    const b = (a + 1) % points.length;
    for (let c = a + 1; c < points.length; c++) {
      const d = (c + 1) % points.length;
      if (a === c || b === c || d === a) continue;
      const hit = segmentIntersection(projected[a], projected[b], projected[c], projected[d], toleranceM);
      if (!hit) { if (collinearOverlap(projected[a],projected[b],projected[c],projected[d],toleranceM)) topologyWarnings.push({ type:'collinear-overlap-or-spur', segments:[a,c], reason:'overlapping projected edges cannot be split into unique planar graph faces' }); continue; }
      const key = `${Math.round(hit.point.x / toleranceM)}:${Math.round(hit.point.y / toleranceM)}`;
      let crossing = intersectionsByKey.get(key);
      if (!crossing) {
        crossing = { id: `crossing-${intersectionsByKey.size + 1}`, point2D: hit.point, samples: new Map(), segments: new Set(), angleDegrees: crossingAngle(projected[a], projected[b], projected[c], projected[d]) };
        intersectionsByKey.set(key, crossing);
      }
      const worldA = points[a].clone().lerp(points[b], hit.t), worldB = points[c].clone().lerp(points[d], hit.u);
      crossing.samples.set(a, worldA); crossing.samples.set(c, worldB); crossing.segments.add(a); crossing.segments.add(c);
      if (hit.t <= 1e-8) vertexAliases.set(a, crossing.id); else if (hit.t >= 1-1e-8) vertexAliases.set(b, crossing.id);
      if (hit.u <= 1e-8) vertexAliases.set(c, crossing.id); else if (hit.u >= 1-1e-8) vertexAliases.set(d, crossing.id);
      segmentIntersections[a].push({ t: hit.t, crossing }); segmentIntersections[c].push({ t: hit.u, crossing });
    }
  }
  const crossings = [...intersectionsByKey.values()];
  if (crossings.length > maxCrossings) return emptyTopology(`crossing count ${crossings.length} exceeds safety limit ${maxCrossings}`, { crossingsFound: crossings.length });
  const nodes = new Map();
  for (let i = 0; i < points.length; i++) nodes.set(`v:${i}`, { id: `v:${i}`, projected: projected[i], position: points[i], originalVertex: i });
  let maxVertexAdjustmentM = 0, adjustmentSquares = 0, adjustedSamples = 0;
  for (const crossing of crossings) {
    const samples = [...crossing.samples.values()];
    const position = samples.reduce((sum, point) => sum.add(point), new THREE.Vector3()).multiplyScalar(1 / samples.length);
    crossing.point3D = position;
    crossing.adjustmentM = Math.max(0, ...samples.map(point => point.distanceTo(position)));
    maxVertexAdjustmentM = Math.max(maxVertexAdjustmentM, crossing.adjustmentM);
    for (const point of samples) { adjustmentSquares += point.distanceToSquared(position); adjustedSamples++; }
    crossing.segments = [...crossing.segments].sort((a, b) => a - b);
    nodes.set(crossing.id, { id: crossing.id, projected: crossing.point2D, position, crossingId: crossing.id });
  }
  const graphEdges = [];
  for (let segment = 0; segment < points.length; segment++) {
    const events = [
      { t: 0, nodeId: vertexAliases.get(segment) ?? `v:${segment}` },
      ...segmentIntersections[segment].map(item => ({ t: item.t, nodeId: item.crossing.id })),
      { t: 1, nodeId: vertexAliases.get((segment + 1) % points.length) ?? `v:${(segment + 1) % points.length}` },
    ].sort((a, b) => a.t - b.t);
    const unique = events.filter((item, index) => index === 0 || Math.abs(item.t - events[index - 1].t) > 1e-9 || item.nodeId !== events[index - 1].nodeId);
    for (let i = 0; i + 1 < unique.length; i++) if (unique[i].nodeId !== unique[i + 1].nodeId) graphEdges.push({ a: unique[i].nodeId, b: unique[i + 1].nodeId, sourceSegment: segment });
  }
  const faces = walkBoundedFaces(nodes, graphEdges, points.length, projected, toleranceM);
  const lobes = [];
  const secondaryCrossings = [];
  for (const face of faces) {
    const facePoints = face.nodeIds.map(id => nodes.get(id).position.clone());
    const splitFaces = splitCrossingCycle(facePoints, face.projectedPoints, toleranceM, secondaryCrossings);
    for (const splitFace of splitFaces) {
    const index = lobes.length;
    const facePoints = splitFace.points;
    const metrics = measureLobe(facePoints, plane.normal);
    const sample = faceInteriorSample(splitFace.projectedPoints, toleranceM);
    const windingNumber = windingAt(projected, sample);
    const projectedCenter = splitFace.projectedPoints.reduce((sum, point) => sum.add(point), new THREE.Vector2()).multiplyScalar(1 / splitFace.projectedPoints.length);
    const localProjectedPoints = splitFace.projectedPoints.map(point => point.clone().sub(projectedCenter));
    const simple = !projectedSelfIntersections(splitFace.projectedPoints, toleranceM) && !hasRepeatedProjectedVertices(splitFace.projectedPoints, splitFace.points, toleranceM);
    if (metrics.areaM2 > toleranceM * toleranceM * 4) lobes.push({ id: `lobe-${index + 1}`, points: facePoints, projectedPoints: localProjectedPoints, projectionU: plane.u, projectionV: plane.v, ...metrics, windingNumber, sourceSegments: face.sourceSegments, simple });
    }
  }
  crossings.push(...secondaryCrossings);
  const inputSignedAreaM2 = signedArea(projected), areaAfterSignedM2 = lobes.reduce((sum, lobe) => sum + Math.sign(lobe.windingNumber) * lobe.areaM2, 0), areaAfterUnionM2 = lobes.reduce((sum, lobe) => sum + lobe.areaM2, 0);
  const perimeterBeforeM = closedPerimeter(points), perimeterAfterM = lobes.reduce((sum, lobe) => sum + lobe.perimeterM, 0);
  const signedAreaDeltaM2 = areaAfterSignedM2 - inputSignedAreaM2;
  const allowedAdjustmentM = maxAdjustmentM ?? Math.max(0.004, intendedHeightM * 0.005);
  const rmsVertexAdjustmentM = adjustedSamples ? Math.sqrt(adjustmentSquares / adjustedSamples) : 0;
  const maxPlaneDeviationM = plane.maxDeviationM;
  const minCrossingAngleDegrees = crossings.length ? Math.min(...crossings.map(item => item.angleDegrees)) : 180;
  const simpleFaces = lobes.length > 0 && lobes.every(lobe => lobe.simple);
  const signedAreaConserved = Math.abs(signedAreaDeltaM2) <= Math.max(1e-7, Math.abs(inputSignedAreaM2) * 1e-4);
  const adjustmentWithinLimit = maxVertexAdjustmentM <= allowedAdjustmentM;
  const stableCrossings = minCrossingAngleDegrees >= 2;
  const noAmbiguousOverlaps = topologyWarnings.length === 0;
  const decompositionValid = simpleFaces && signedAreaConserved && stableCrossings && noAmbiguousOverlaps;
  const tinyLobeAreaLimitM2 = Math.max(1e-6, areaAfterUnionM2 * 0.002);
  const tinyLobes = lobes.filter(lobe => lobe.areaM2 < tinyLobeAreaLimitM2).length;
  const constraints = [
    { name: 'all extracted lobes are simple', passed: simpleFaces, value: lobes.filter(lobe => !lobe.simple).length, limit: 0 },
    { name: 'signed projected area conserved by decomposition', passed: signedAreaConserved, value: signedAreaDeltaM2, limit: Math.max(1e-7, Math.abs(inputSignedAreaM2) * 1e-4) },
    { name: 'crossing angles are stable', passed: stableCrossings, value: minCrossingAngleDegrees, limit: 2 },
    { name: 'no collinear overlap/spur ambiguity', passed: noAmbiguousOverlaps, value: topologyWarnings.length, limit: 0 },
    { name: 'crossing vertex movement within limit', passed: adjustmentWithinLimit, value: maxVertexAdjustmentM, limit: allowedAdjustmentM },
    { name: 'no tiny lobe below review threshold', passed: tinyLobes === 0, value: tinyLobes, limit: 0 },
    { name: 'projection is locally planar', passed: maxPlaneDeviationM <= Math.max(0.01, diameterM * 0.1), value: maxPlaneDeviationM, limit: Math.max(0.01, diameterM * 0.1) },
  ];
  return {
    protocol: 'elsemesh.capture-boundary-topology/1', status: crossings.length ? decompositionValid ? 'decomposed' : 'decomposed-with-review-gates' : 'simple',
    boundaryPointCount: points.length, crossings, lobes, simpleFaces, decompositionValid, constraints, warnings: topologyWarnings,
    metrics: { perimeterBeforeM, perimeterAfterM, inputSignedAreaM2, areaAfterSignedM2, areaAfterUnionM2, signedAreaDeltaM2, unionAreaChangeM2: areaAfterUnionM2 - Math.abs(inputSignedAreaM2), maxVertexAdjustmentM, rmsVertexAdjustmentM, maxPlaneDeviationM, minCrossingAngleDegrees, tinyLobes, crossingCount: crossings.length, lobeCount: lobes.length },
    limits: { maxVertexAdjustmentM: allowedAdjustmentM, minCrossingAngleDegrees: 2, maxCrossings },
    projection: { origin: plane.origin.toArray(), normal: plane.normal.toArray(), u: plane.u.toArray(), v: plane.v.toArray(), toleranceM },
    originalPoints: points,
  };
}

/** Action-specific lobe labels are evidence summaries, not semantic inference. */
export function classifyBoundaryLobes(topology, hole, { action = 'unsure', matchConfidence = 0 } = {}) {
  const featureRisk = /face|hand|text|silhouette|sharp|feature/i.test(`${hole.reason ?? ''} ${hole.locationLabel ?? ''}`);
  const patchGlobalGate = topology.decompositionValid && topology.metrics.tinyLobes === 0 &&
    topology.metrics.maxVertexAdjustmentM <= topology.limits.maxVertexAdjustmentM &&
    topology.metrics.maxPlaneDeviationM <= Math.max(0.01, (hole.diameterM ?? 1) * 0.1) &&
    matchConfidence >= 0.8 && Number.isFinite(hole.normalSpreadDegrees) && hole.normalSpreadDegrees <= 28 &&
    hole.nearbySeparateComponent !== true && !featureRisk;
  return topology.lobes.map(lobe => {
    let classification = 'unsure', reason = 'no semantic opening/continuity evidence is available for this lobe';
    if (!lobe.simple) reason = 'lobe still self-intersects after planar graph decomposition';
    else if (lobe.areaM2 < Math.max(1e-6, topology.metrics.areaAfterUnionM2 * 0.002)) reason = 'tiny lobe may be a capture spur or a real narrow channel';
    else if (action === 'patch' && patchGlobalGate) { classification = 'patch-candidate'; reason = 'selected Patch action plus decomposition, movement, normal, proximity, feature and confidence gates pass'; }
    else if (action === 'patch') reason = 'Patch is not promoted: match/topology/normal/proximity/feature safety gates do not all pass';
    else if (action === 'occluder' && lobe.simple && lobe.windingNumber !== 0 && lobe.areaM2 >= Math.max(1e-6, topology.metrics.areaAfterUnionM2 * 0.002) && topology.metrics.maxVertexAdjustmentM <= topology.limits.maxVertexAdjustmentM && topology.warnings.length === 0) { classification = 'occluder-candidate'; reason = 'selected Internal occluder action; this simple nonzero-winding lobe can preview an inset core; interior connection still needs ray validation'; }
    else if (action === 'occluder' && lobe.simple && lobe.windingNumber === 0 && lobe.areaM2 >= Math.max(1e-6, topology.metrics.areaAfterUnionM2 * 0.002) && topology.warnings.length === 0) { classification = 'occluder-preview-only'; reason = 'zero-winding lobe may be an exterior channel; show an amber candidate core for review, never promote it as a repair'; }
    else if (action === 'occluder' && lobe.windingNumber === 0) reason = 'lobe has zero source-loop winding and is not simple/large enough; it may be exterior channel area';
    else if (action === 'occluder') reason = lobe.simple ? 'lobe is below the tiny-lobe threshold or crossing adjustment is unstable' : 'lobe remains self-intersecting after graph and cycle decomposition';
    else if (action === 'leave') { classification = 'leave-channel-candidate'; reason = 'reviewer-selected Leave open; exterior-channel connectivity is not inferred from the boundary loop'; }
    return { lobeId: lobe.id, classification, actionBasis: action, reason, areaM2: lobe.areaM2, perimeterM: lobe.perimeterM, diameterM: lobe.diameterM, simple: lobe.simple, windingNumber: lobe.windingNumber, sourceSegments: lobe.sourceSegments };
  });
}

/**
 * Rank preview-only patch choices by geometric coverage and safety evidence.
 * Audit area is deliberately a weak tie-breaker: on a self-intersecting loop,
 * signed/lobe areas can cancel or undercount the missing surface.
 */
export function rankPatchRepairOptions(topology, hole) {
  const faces = topology?.lobes?.filter(lobe => lobe.simple && lobe.areaM2 > 0) ?? [];
  if (!faces.length) return [];
  const targetAreaM2 = Number(hole?.areaM2) > 0 ? Number(hole.areaM2) : null;
  const areaFace = targetAreaM2
    ? [...faces].sort((a, b) => Math.abs(a.areaM2 - targetAreaM2) - Math.abs(b.areaM2 - targetAreaM2))[0]
    : [...faces].sort((a, b) => b.areaM2 - a.areaM2)[0];
  const nonzero = faces.filter(lobe => lobe.windingNumber !== 0).sort((a, b) => b.areaM2 - a.areaM2);
  const optionDefs = [
    { id: 'area-matched-face', label: 'closest area match', lobes: areaFace ? [areaFace] : [], risk: 'One simple face nearest the audit area; area is weak evidence for a self-intersecting loop.' },
    { id: 'winding-lobes', label: 'conservative lobes', lobes: nonzero, risk: 'Fills only nonzero-winding faces; this can leave part of the opening unsealed.' },
    { id: 'all-simple-faces', label: 'broad (all simple faces)', lobes: faces, risk: 'Covers every simple face; review carefully for an exterior channel or overfill.' },
  ];
  const seen = new Set();
  const options = optionDefs.flatMap(option => {
    const lobeIds = option.lobes.map(lobe => lobe.id);
    const key = lobeIds.join('|');
    if (!lobeIds.length || seen.has(key)) return [];
    seen.add(key);
    const areaM2 = option.lobes.reduce((sum, lobe) => sum + lobe.areaM2, 0);
    const totalAreaM2 = faces.reduce((sum, lobe) => sum + lobe.areaM2, 0);
    const sourceSegments = new Set(option.lobes.flatMap(lobe => lobe.sourceSegments ?? []));
    const boundaryCoverage = topology.boundaryPointCount && sourceSegments.size
      ? Math.min(1, sourceSegments.size / topology.boundaryPointCount)
      : totalAreaM2 ? Math.min(1, areaM2 / totalAreaM2) : 0;
    const closureCoverage = totalAreaM2 ? Math.min(1, areaM2 / totalAreaM2) : 0;
    const zeroWindingAreaM2 = option.lobes.filter(lobe => lobe.windingNumber === 0).reduce((sum, lobe) => sum + lobe.areaM2, 0);
    const channelBridgeRisk = areaM2 ? zeroWindingAreaM2 / areaM2 : 0;
    const normalContinuity = Number.isFinite(hole?.normalSpreadDegrees) ? Math.max(0, 1 - hole.normalSpreadDegrees / 180) : 0.65;
    const planeScale = Math.max(0.01, (hole?.diameterM ?? 1) * 0.1);
    const curvatureContinuity = Number.isFinite(topology.metrics?.maxPlaneDeviationM)
      ? Math.max(0, 1 - topology.metrics.maxPlaneDeviationM / planeScale) : 0.65;
    const continuity = (normalContinuity + curvatureContinuity) / 2;
    const broadCoverage = totalAreaM2 ? Math.min(1, areaM2 / totalAreaM2) : 0;
    const silhouettePreservation = Math.max(0, 1 - channelBridgeRisk * 0.5 - Math.max(0, broadCoverage - boundaryCoverage) * 0.25);
    const relativeAreaError = targetAreaM2 ? Math.abs(areaM2 - targetAreaM2) / targetAreaM2 : null;
    const areaTieBreak = relativeAreaError === null ? 0.5 : 1 / (1 + relativeAreaError);
    const score = 0.35 * boundaryCoverage + 0.3 * closureCoverage + 0.17 * continuity + 0.1 * silhouettePreservation + 0.06 * (1 - channelBridgeRisk) + 0.02 * areaTieBreak;
    return [{ id: option.id, actionValue: `patch-candidate:${option.id}`, label: option.label, lobeIds, areaM2, targetAreaM2, relativeAreaError, boundaryCoverage, closureCoverage, continuity, silhouettePreservation, channelBridgeRisk, score, risk: option.risk, previewOnly: true, repairApplicable: false }];
  });
  options.sort((a, b) => b.score - a.score || a.relativeAreaError - b.relativeAreaError);
  return options.map((option, index) => ({
    ...option,
    title: `Patch — ${option.label}${index === 0 ? ' · most likely' : ''}`,
    rank: index + 1,
  }));
}

export function parsePatchActionValue(value) {
  const match = /^patch-candidate:([a-z0-9-]+)$/i.exec(value ?? '');
  return match ? { action: 'patch', candidateId: match[1] } : { action: value, candidateId: null };
}

/** Apply an inset core per lobe and report actual triangle-ray coverage. */
export function validateInsetCoreRayCoverage(lobes, coreGeometries, { root = null, rayDepthM = 0.1, maxSamples = 96 } = {}) {
  const samples = [];
  for (let i = 0; i < Math.min(lobes.length, coreGeometries.length); i++) {
    const loop = lobes[i], geometry = coreGeometries[i], position = geometry.getAttribute('position'), index = geometry.index;
    if (!position || !index) continue;
    const triangleCount = Math.floor(index.count / 3), stride = Math.max(1, Math.ceil(triangleCount / maxSamples));
    for (let triangle = 0; triangle < triangleCount; triangle += stride) {
      const ia = index.getX(triangle * 3), ib = index.getX(triangle * 3 + 1), ic = index.getX(triangle * 3 + 2);
      const a = new THREE.Vector3().fromBufferAttribute(position, ia), b = new THREE.Vector3().fromBufferAttribute(position, ib), c = new THREE.Vector3().fromBufferAttribute(position, ic);
      const point = a.add(b).add(c).multiplyScalar(1 / 3), normal = loop.normal.clone().normalize(), ray = new THREE.Ray(point.clone().addScaledVector(normal, rayDepthM), normal.clone().negate());
      samples.push({ ray, point, normal, geometry, loop });
    }
  }
  let coreBlocked = 0, beforeSeeThrough = 0;
  let afterSeeThrough = 0;
  for (const sample of samples) {
    const sourceHits = root ? new THREE.Raycaster(sample.ray.origin, sample.ray.direction, 0, rayDepthM * 2).intersectObject(root, true).length > 0 : false;
    if (!sourceHits) beforeSeeThrough++;
    let hit = false;
    const geometry = sample.geometry, position = geometry.getAttribute('position'), index = geometry.index;
    for (let i = 0; i + 2 < index.count && !hit; i += 3) {
      const a = new THREE.Vector3().fromBufferAttribute(position, index.getX(i));
      const b = new THREE.Vector3().fromBufferAttribute(position, index.getX(i + 1));
      const c = new THREE.Vector3().fromBufferAttribute(position, index.getX(i + 2));
      const intersection = sample.ray.intersectTriangle(a, b, c, false, new THREE.Vector3());
      if (intersection && intersection.distanceTo(sample.ray.origin) <= rayDepthM * 1.5) hit = true;
    }
    if (hit) coreBlocked++;
    if (!hit && !sourceHits) afterSeeThrough++;
  }
  const exteriorChecks = coreGeometries.map((geometry, index) => validateInsetGeometryInsideLobe(lobes[index], geometry));
  const exteriorNonInterference = exteriorChecks.length > 0 && exteriorChecks.every(item => item.passed);
  return {
    protocol: 'elsemesh.capture-occluder-preview-validation/1', raySamples: samples.length,
    interiorRaySeeThroughBefore: root ? beforeSeeThrough : null, raysBlockedByCore: coreBlocked,
    raysStillSeeThroughAfter: afterSeeThrough, coreRayCoverage: samples.length ? coreBlocked / samples.length : 0,
    exteriorChecks, exteriorNonInterference, externalShapeChangeUpperBoundM2: exteriorNonInterference ? 0 : null,
    validated: samples.length > 0 && coreBlocked === samples.length && exteriorNonInterference,
    scope: root ? 'finite source-mesh ray samples plus core triangle intersections and fitted-boundary containment; this does not prove all-view visibility or watertight whole-object interior parity' : 'core triangle ray coverage and fitted-boundary containment only; source-mesh ray parity was not supplied',
  };
}

export function serializeBoundaryTopologyProvenance(topology, { previewOnly = true } = {}) {
  const vec = value => value?.isVector3 ? value.toArray() : value;
  return {
    protocol: 'elsemesh.capture-boundary-repair-provenance/1', previewOnly, repairApplicable: false,
    originalBoundary: topology.originalPoints.map(vec),
    crossings: topology.crossings.map(crossing => ({ id: crossing.id, sourceSegments: crossing.segments, projectedPoint: crossing.point2D.toArray(), point3DM: crossing.point3D.toArray(), vertexAdjustmentM: crossing.adjustmentM, crossingAngleDegrees: crossing.angleDegrees })),
    lobes: topology.lobes.map(lobe => ({ id: lobe.id, points: lobe.points.map(vec), areaM2: lobe.areaM2, perimeterM: lobe.perimeterM, diameterM: lobe.diameterM, windingNumber: lobe.windingNumber, simple: lobe.simple, sourceSegments: lobe.sourceSegments })),
    metrics: topology.metrics, constraints: topology.constraints, status: topology.status,
  };
}

function walkBoundedFaces(nodes, edges, pointCount, originalProjected, toleranceM) {
  const outgoing = new Map(), halfEdges = [];
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i], forward = halfEdges.length, reverse = forward + 1;
    halfEdges.push({ id: forward, from: edge.a, to: edge.b, twin: reverse, sourceSegment: edge.sourceSegment }, { id: reverse, from: edge.b, to: edge.a, twin: forward, sourceSegment: edge.sourceSegment });
    if (!outgoing.has(edge.a)) outgoing.set(edge.a, []); if (!outgoing.has(edge.b)) outgoing.set(edge.b, []);
    outgoing.get(edge.a).push(forward); outgoing.get(edge.b).push(reverse);
  }
  for (const [nodeId, ids] of outgoing) ids.sort((a, b) => {
    const origin = nodes.get(nodeId).projected;
    const pa = nodes.get(halfEdges[a].to).projected, pb = nodes.get(halfEdges[b].to).projected;
    return Math.atan2(pa.y - origin.y, pa.x - origin.x) - Math.atan2(pb.y - origin.y, pb.x - origin.x);
  });
  for (const edge of halfEdges) {
    const at = outgoing.get(edge.to), reverseIndex = at.indexOf(edge.twin);
    edge.next = at[(reverseIndex - 1 + at.length) % at.length];
  }
  const visited = new Set(), faces = [];
  for (const start of halfEdges) {
    if (visited.has(start.id)) continue;
    const cycle = []; let edge = start, guard = 0;
    while (!visited.has(edge.id) && guard++ <= halfEdges.length + 1) { visited.add(edge.id); cycle.push(edge); edge = halfEdges[edge.next]; if (edge.id === start.id) break; }
    if (edge.id !== start.id || cycle.length < 3) continue;
    const nodeIds = cycle.map(item => item.from), contour = nodeIds.map(id => nodes.get(id).projected), area = signedArea(contour);
    if (area <= toleranceM * toleranceM * 2) continue;
    const sample = faceInteriorSample(contour, toleranceM), winding = windingAt(originalProjected, sample);
    faces.push({ nodeIds, projectedPoints: contour, sourceSegments: [...new Set(cycle.map(item => item.sourceSegment))].sort((a, b) => a - b), area, winding });
  }
  return faces;
}

/** A face walk can revisit an articulation vertex or retain a crossing from a
 * noisy/near-coincident arrangement. Split those cycles again instead of
 * treating the whole walk as one polygon. Each result is still only a review
 * candidate because audit v1 does not bind this loop to an authored hole. */
function splitCrossingCycle(points, projected, tolerance, crossings, depth = 0) {
  if (depth > 32 || points.length < 3) return [];
    const repeated = findRepeatedVertex(projected, points, tolerance);
  if (repeated) {
    const [i, j] = repeated;
    const first = points.slice(i, j), second = [...points.slice(j), ...points.slice(0, i)];
    const first2 = projected.slice(i, j), second2 = [...projected.slice(j), ...projected.slice(0, i)];
    return [...splitCrossingCycle(first, first2, tolerance, crossings, depth + 1), ...splitCrossingCycle(second, second2, tolerance, crossings, depth + 1)];
  }
  const hit = firstNonAdjacentIntersection(projected, tolerance);
  if (!hit) return [{ points, projectedPoints: projected }];
  const point3D = points[hit.a].clone().lerp(points[(hit.a + 1) % points.length], hit.t)
    .add(points[hit.b].clone().lerp(points[(hit.b + 1) % points.length], hit.u)).multiplyScalar(.5);
  const point2D = hit.point;
  const first = [point3D, ...points.slice(hit.a + 1, hit.b + 1)];
  const first2 = [point2D, ...projected.slice(hit.a + 1, hit.b + 1)];
  const second = [point3D, ...points.slice(hit.b + 1), ...points.slice(0, hit.a + 1)];
  const second2 = [point2D, ...projected.slice(hit.b + 1), ...projected.slice(0, hit.a + 1)];
  crossings.push({ id: `face-crossing-${crossings.length + 1}`, point3D, point2D, segments: [hit.a, hit.b], angleDegrees: crossingAngle(projected[hit.a], projected[(hit.a + 1) % points.length], projected[hit.b], projected[(hit.b + 1) % points.length]), adjustmentM: 0, stage: 'face-cycle-split' });
  return [...splitCrossingCycle(first, first2, tolerance, crossings, depth + 1), ...splitCrossingCycle(second, second2, tolerance, crossings, depth + 1)];
}
function findRepeatedVertex(projected, points, tolerance) {
  for (let i = 0; i < projected.length; i++) for (let j = i + 2; j < projected.length; j++) {
    if (i === 0 && j === projected.length - 1) continue;
    if (projected[i].distanceToSquared(projected[j]) <= tolerance * tolerance && points[i].distanceToSquared(points[j]) <= tolerance * tolerance) return [i, j];
  }
  return null;
}
function hasRepeatedProjectedVertices(projected, points, tolerance) { return !!findRepeatedVertex(projected, points, tolerance); }
function firstNonAdjacentIntersection(points, tolerance) {
  for (let i = 0; i < points.length; i++) for (let j = i + 2; j < points.length; j++) {
    if (i === 0 && j === points.length - 1) continue;
    const hit = segmentIntersection(points[i], points[(i + 1) % points.length], points[j], points[(j + 1) % points.length], tolerance);
    if (hit && hit.t > 1e-8 && hit.t < 1 - 1e-8 && hit.u > 1e-8 && hit.u < 1 - 1e-8) return { a: i, b: j, ...hit };
  }
  return null;
}

function fitProjectionPlane(points) {
  const origin = points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).multiplyScalar(1 / points.length);
  const covariance = Array.from({ length: 3 }, () => [0, 0, 0]);
  for (const point of points) { const d = point.clone().sub(origin).toArray(); for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) covariance[row][col] += d[row] * d[col]; }
  const { values, vectors } = jacobiEigen(covariance), order = [0, 1, 2].sort((a, b) => values[a] - values[b]);
  const normal = new THREE.Vector3(vectors[0][order[0]], vectors[1][order[0]], vectors[2][order[0]]).normalize();
  const u = new THREE.Vector3(vectors[0][order[2]], vectors[1][order[2]], vectors[2][order[2]]).normalize();
  const v = new THREE.Vector3().crossVectors(normal, u).normalize();
  if (!normal.lengthSq() || !u.lengthSq() || !v.lengthSq()) return null;
  const maxDeviationM = Math.max(...points.map(point => Math.abs(point.clone().sub(origin).dot(normal))));
  return { origin, normal, u, v, maxDeviationM };
}

function jacobiEigen(source) {
  const a = source.map(row => [...row]), v = [[1,0,0],[0,1,0],[0,0,1]];
  for (let iter = 0; iter < 48; iter++) {
    let p = 0, q = 1;
    for (const [i,j] of [[0,1],[0,2],[1,2]]) if (Math.abs(a[i][j]) > Math.abs(a[p][q])) [p,q] = [i,j];
    if (Math.abs(a[p][q]) < 1e-14) break;
    const angle = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]), c = Math.cos(angle), s = Math.sin(angle);
    const app = c*c*a[p][p] - 2*s*c*a[p][q] + s*s*a[q][q], aqq = s*s*a[p][p] + 2*s*c*a[p][q] + c*c*a[q][q];
    for (let k = 0; k < 3; k++) if (k !== p && k !== q) { const akp = a[k][p], akq = a[k][q]; a[k][p] = a[p][k] = c*akp - s*akq; a[k][q] = a[q][k] = s*akp + c*akq; }
    a[p][p] = app; a[q][q] = aqq; a[p][q] = a[q][p] = 0;
    for (let k = 0; k < 3; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c*vkp - s*vkq; v[k][q] = s*vkp + c*vkq; }
  }
  return { values: [a[0][0],a[1][1],a[2][2]], vectors: v };
}

function projectPoint(point, plane) { const d = point.clone().sub(plane.origin); return new THREE.Vector2(d.dot(plane.u), d.dot(plane.v)); }
function segmentIntersection(a, b, c, d, epsilon) {
  const rx = b.x-a.x, ry = b.y-a.y, sx = d.x-c.x, sy = d.y-c.y, denominator = rx*sy-ry*sx;
  if (Math.abs(denominator) <= epsilon*epsilon) return null;
  const qx = c.x-a.x, qy = c.y-a.y, t = (qx*sy-qy*sx)/denominator, u = (qx*ry-qy*rx)/denominator;
  if (t < -1e-8 || t > 1+1e-8 || u < -1e-8 || u > 1+1e-8) return null;
  const normalizedT = Math.max(0,Math.min(1,t)), normalizedU = Math.max(0,Math.min(1,u));
  return { t:normalizedT, u:normalizedU, point: new THREE.Vector2(a.x+rx*normalizedT,a.y+ry*normalizedU) };
}
function collinearOverlap(a,b,c,d,epsilon){const ab=b.clone().sub(a),ac=c.clone().sub(a),ad=d.clone().sub(a);if(Math.abs(ab.x*ac.y-ab.y*ac.x)>epsilon*ab.length()||Math.abs(ab.x*ad.y-ab.y*ad.x)>epsilon*ab.length())return false;const axis=Math.abs(ab.x)>=Math.abs(ab.y)?'x':'y',left=Math.max(Math.min(a[axis],b[axis]),Math.min(c[axis],d[axis])),right=Math.min(Math.max(a[axis],b[axis]),Math.max(c[axis],d[axis]));return right-left>epsilon;}
function crossingAngle(a, b, c, d) { const ab = b.clone().sub(a).normalize(), cd = d.clone().sub(c).normalize(); return Math.asin(Math.min(1, Math.abs(ab.x*cd.y-ab.y*cd.x))) * 180 / Math.PI; }
function signedArea(points) { let area = 0; for (let i=0;i<points.length;i++){const a=points[i],b=points[(i+1)%points.length];area += a.x*b.y-b.x*a.y;} return area/2; }
function windingAt(points, point) { let winding = 0; for (let i=0;i<points.length;i++){const a=points[i],b=points[(i+1)%points.length],side=(b.x-a.x)*(point.y-a.y)-(point.x-a.x)*(b.y-a.y);if(a.y<=point.y&&b.y>point.y&&side>0)winding++;else if(a.y>point.y&&b.y<=point.y&&side<0)winding--;} return winding; }
function faceInteriorSample(points, tolerance) { const a=points[0],b=points[1],edge=b.clone().sub(a),length=Math.max(edge.length(),tolerance),offset=Math.min(length*.01,Math.max(tolerance*4,1e-8)); return a.clone().add(b).multiplyScalar(.5).add(new THREE.Vector2(-edge.y/length,edge.x/length).multiplyScalar(offset)); }
function projectedSelfIntersections(points, tolerance) { let count=0; for(let i=0;i<points.length;i++)for(let j=i+1;j<points.length;j++){if(j===i||j===(i+1)%points.length||i===(j+1)%points.length)continue;if(segmentIntersection(points[i],points[(i+1)%points.length],points[j],points[(j+1)%points.length],tolerance))count++;}return count; }
function measureLobe(points, normal) { const center=points.reduce((sum,point)=>sum.add(point),new THREE.Vector3()).multiplyScalar(1/points.length);return{center,normal:normal.clone(),areaM2:Math.abs(signedArea(points.map(point=>new THREE.Vector2(point.clone().sub(center).dot(planeU(normal)),point.clone().sub(center).dot(planeV(normal)))))),perimeterM:closedPerimeter(points),diameterM:new THREE.Box3().setFromPoints(points).getSize(new THREE.Vector3()).length()}; }
function planeU(normal){const axis=Math.abs(normal.y)<.9?new THREE.Vector3(0,1,0):new THREE.Vector3(1,0,0);return new THREE.Vector3().crossVectors(axis,normal).normalize();}
function planeV(normal){return new THREE.Vector3().crossVectors(normal,planeU(normal)).normalize();}
function closedPerimeter(points){let total=0;for(let i=0;i<points.length;i++)total+=points[i].distanceTo(points[(i+1)%points.length]);return total;}
function validateInsetGeometryInsideLobe(loop, geometry) {
  if (!loop?.projectedPoints?.length) return { passed: false, insideBoundary: false, insetBehindBoundary: false, reason: 'lobe projection is missing' };
  const position = geometry.getAttribute('position'), u = loop.projectionU, v = loop.projectionV, normalOffsets = [], outsidePoints = [];
  for (let i = 0; i < position.count; i++) {
    const point = new THREE.Vector3().fromBufferAttribute(position, i), relative = point.clone().sub(loop.center);
    const projected = new THREE.Vector2(relative.dot(u), relative.dot(v));
    if (!pointInPolygon(projected, loop.projectedPoints, 1e-5)) outsidePoints.push(i);
    normalOffsets.push(relative.dot(loop.normal));
  }
  const maxNormalOffsetM = Math.max(...normalOffsets), insideBoundary = outsidePoints.length === 0, insetBehindBoundary = maxNormalOffsetM < -1e-4;
  return { passed: insideBoundary && insetBehindBoundary, insideBoundary, insetBehindBoundary, outsideVertexCount: outsidePoints.length, maxNormalOffsetM, reason: insideBoundary && insetBehindBoundary ? 'core vertices remain inside the fitted lobe and behind its boundary plane' : 'core may cross the fitted lobe boundary or protrude beyond its plane' };
}
function pointInPolygon(point, polygon, epsilon = 0) {
  let inside = false;
  for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const a=polygon[i],b=polygon[j],cross=(point.x-a.x)*(b.y-a.y)-(point.y-a.y)*(b.x-a.x);
    const within=point.x>=Math.min(a.x,b.x)-epsilon&&point.x<=Math.max(a.x,b.x)+epsilon&&point.y>=Math.min(a.y,b.y)-epsilon&&point.y<=Math.max(a.y,b.y)+epsilon;
    if(Math.abs(cross)<=epsilon&&within)return true;
    if((a.y>point.y)!==(b.y>point.y)&&point.x<(b.x-a.x)*(point.y-a.y)/(b.y-a.y)+a.x)inside=!inside;
  }
  return inside;
}
function emptyTopology(reason, extra = {}) { return { protocol:'elsemesh.capture-boundary-topology/1',status:'unresolved',reason,boundaryPointCount:0,crossings:[],lobes:[],simpleFaces:false,decompositionValid:false,constraints:[],warnings:[{type:'unresolved',reason}],metrics:{perimeterBeforeM:0,perimeterAfterM:0,inputSignedAreaM2:0,areaAfterSignedM2:0,areaAfterUnionM2:0,signedAreaDeltaM2:0,unionAreaChangeM2:0,maxVertexAdjustmentM:0,rmsVertexAdjustmentM:0,maxPlaneDeviationM:0,minCrossingAngleDegrees:0,tinyLobes:0,crossingCount:0,lobeCount:0},originalPoints:[],...extra }; }
