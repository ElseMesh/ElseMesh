import * as THREE from 'three';
import { auditToModelCoordinates, nearestSurfacePoint } from './review-geometry.mjs';

/** Derive closed, degree-two boundary loops from the selected GLB mesh. This is
 * a review aid only: duplicated coordinates are welded for analysis, never in
 * the loaded source geometry. Branched/open chains are intentionally ignored. */
export function deriveBoundaryLoops(root, { weldToleranceM = 4e-7 } = {}) {
  if (!(weldToleranceM > 0)) throw new RangeError('weldToleranceM must be positive.');
  root.updateMatrixWorld(true);
  const vertexPositions = [], edgeUse = new Map();
  root.traverse(mesh => {
    if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
    const geometry = mesh.geometry, attr = geometry.attributes.position, index = geometry.index;
    // Keep each mesh node in a separate weld domain so touching or coincident
    // shells from distinct nodes can never be fused by the review tolerance.
    const vertices = new Map();
    const vertexId = point => {
      const key = `${Math.round(point.x / weldToleranceM)},${Math.round(point.y / weldToleranceM)},${Math.round(point.z / weldToleranceM)}`;
      let id = vertices.get(key);
      if (id === undefined) { id = vertexPositions.length; vertices.set(key, id); vertexPositions.push(point.clone()); }
      return id;
    };
    const idAt = i => vertexId(new THREE.Vector3().fromBufferAttribute(attr, i).applyMatrix4(mesh.matrixWorld));
    const count = index?.count ?? attr.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const a = idAt(index ? index.getX(i) : i), b = idAt(index ? index.getX(i + 1) : i + 1), c = idAt(index ? index.getX(i + 2) : i + 2);
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        if (u === v) continue;
        const key = u < v ? `${u}:${v}` : `${v}:${u}`;
        const edge = edgeUse.get(key) ?? { a: Math.min(u, v), b: Math.max(u, v), count: 0 };
        edge.count++; edgeUse.set(key, edge);
      }
    }
  });
  const boundary = [...edgeUse.values()].filter(edge => edge.count === 1), nonManifold = [...edgeUse.values()].filter(edge => edge.count > 2), nonManifoldEdges = nonManifold.length, adjacency = new Map();
  for (const edge of boundary) for (const [a, b] of [[edge.a, edge.b], [edge.b, edge.a]]) {
    if (!adjacency.has(a)) adjacency.set(a, []);
    adjacency.get(a).push(b);
  }
  const unused = new Set(boundary.map(edge => edge.a < edge.b ? `${edge.a}:${edge.b}` : `${edge.b}:${edge.a}`)), loops = [];
  while (unused.size) {
    const first = unused.values().next().value, [start, next] = first.split(':').map(Number);
    const ids = [start]; let previous = start, current = next; unused.delete(first); let closed = false;
    while (ids.length <= boundary.length + 1) {
      if (current === start) { closed = true; break; }
      ids.push(current);
      const neighbors = adjacency.get(current) ?? [];
      if (neighbors.length !== 2) break;
      const following = neighbors[0] === previous ? neighbors[1] : neighbors[0];
      const edgeKey = current < following ? `${current}:${following}` : `${following}:${current}`;
      if (!unused.has(edgeKey)) break;
      unused.delete(edgeKey); previous = current; current = following;
    }
    if (!closed || ids.length < 3) continue;
    const points = ids.map(id => vertexPositions[id]);
    const metrics = measureLoop(points);
    loops.push({ points, ...metrics });
  }
  return { loops, boundaryEdges: boundary.length, nonManifoldEdges, nonManifoldSegments: nonManifold.map(edge => ({ a: vertexPositions[edge.a].clone(), b: vertexPositions[edge.b].clone() })), ignoredBoundaryEdges: [...unused].length };
}

function measureLoop(points) {
  const center = points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).multiplyScalar(1 / points.length);
  const normal = new THREE.Vector3();
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    normal.x += (a.y - b.y) * (a.z + b.z); normal.y += (a.z - b.z) * (a.x + b.x); normal.z += (a.x - b.x) * (a.y + b.y);
  }
  if (normal.lengthSq() < 1e-16) return { center, normal: new THREE.Vector3(0, 1, 0), perimeterM: perimeter(points), areaM2: 0, diameterM: diameter(points) };
  normal.normalize();
  const areaM2 = Math.abs(points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return sum + new THREE.Vector3().crossVectors(point.clone().sub(center), next.clone().sub(center)).dot(normal) / 2;
  }, 0));
  return { center, normal, perimeterM: perimeter(points), areaM2, diameterM: diameter(points) };
}
function perimeter(points) { let total = 0; for (let i = 0; i < points.length; i++) total += points[i].distanceTo(points[(i + 1) % points.length]); return total; }
function diameter(points) {
  const bounds = new THREE.Box3().setFromPoints(points);
  return bounds.getSize(new THREE.Vector3()).length();
}

export function matchAuditHoleToLoop(hole, loops, { distanceLimitM = null, excludeLoops = new Set(), forwardRotation = null } = {}) {
  if(hole?.canonicalSourceRegionId){
    const canonical=loops.find(loop=>loop.canonicalSourceRegionId===hole.canonicalSourceRegionId&&!excludeLoops.has(loop));
    if(canonical)return{loop:canonical,distanceM:0,diameterRatio:0,perimeterRatio:0,areaRatio:0,confidence:1,confident:true,reason:'canonical source-region fingerprint matches the ordered audited boundary'};
  }
  const location = new THREE.Vector3(...auditToModelCoordinates(hole.locationM));if(forwardRotation)location.applyQuaternion(forwardRotation);
  const limit = distanceLimitM ?? Math.max(0.035, (Number(hole.diameterM) || 0) * 0.5);
  let best = null;
  for (const loop of loops) {
    if (excludeLoops.has(loop)) continue;
    const distanceM = loop.center.distanceTo(location);
    const diameterRatio = ratio(loop.diameterM, hole.diameterM);
    const perimeterRatio = ratio(loop.perimeterM, hole.perimeterM);
    const areaRatio = ratio(loop.areaM2, hole.areaM2);
    const distanceScore = Math.max(0, 1 - distanceM / limit);
    const score = 0.42 * distanceScore + 0.22 * (1 - Math.min(1, diameterRatio)) + 0.2 * (1 - Math.min(1, perimeterRatio)) + 0.16 * (1 - Math.min(1, areaRatio));
    if (!best || score > best.confidence) best = { loop, distanceM, diameterRatio, perimeterRatio, areaRatio, confidence: score };
  }
  const confident = !!best && best.distanceM <= limit && best.confidence >= 0.66 && best.diameterRatio <= 0.8;
  return best ? { ...best, confident, reason: confident ? 'centroid and loop scale metrics agree' : 'no loop met the centroid and scale confidence gate' } : { confident: false, confidence: 0, reason: 'no closed degree-two boundary loops were derived' };
}

/** Local curved patch preview. Boundary vertices are kept fixed; interior
 * vertices follow a quadratic least-squares surface fitted to the ordered
 * ring. This is a review approximation, not final repair geometry or UVs. */
export function makeCurvaturePatchPreviewGeometry(loop, { offset = 0.004 } = {}) {
  if (!loop?.points || loop.points.length < 4) return null;
  const normal = loop.normal.clone().normalize();
  const axis = Math.abs(normal.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(axis, normal).normalize(), v = new THREE.Vector3().crossVectors(normal, u).normalize();
  const center = loop.center.clone();
  const contour = loop.points.map(point => new THREE.Vector2(point.clone().sub(center).dot(u), point.clone().sub(center).dot(v)));
  if (contourSelfIntersects(contour)) return null;
  const fit = fitQuadratic(loop.points, center, u, v, normal);
  if (!fit) return null;
  const triangles = THREE.ShapeUtils.triangulateShape(contour, []);
  if (!triangles.length) return null;
  const positions = loop.points.flatMap(point => point.toArray()), indices = [];
  for (const [a, b, c] of triangles) {
    const xy = [contour[a], contour[b], contour[c]], x = (xy[0].x + xy[1].x + xy[2].x) / 3, y = (xy[0].y + xy[1].y + xy[2].y) / 3;
    const z = evaluateQuadratic(fit, x, y), interior = center.clone().addScaledVector(u, x).addScaledVector(v, y).addScaledVector(normal, z + offset);
    const middle = positions.length / 3; positions.push(...interior.toArray()); indices.push(a, b, middle, b, c, middle, c, a, middle);
  }
  const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); geometry.setIndex(indices); geometry.computeVertexNormals();
  return geometry;
}

/** Reject patch candidates that collapse, are too small to represent the
 * audited opening, overfill it, or sit beside an explicitly separate sheet. */
export function validatePatchPreviewGeometry(geometries, hole, { minAreaCoverage = 0.1, maxAreaCoverage = 4, minAreaM2 = 1e-10 } = {}) {
  const list = Array.isArray(geometries) ? geometries : [geometries], usable = list.filter(Boolean);
  const missingGeometry = list.some(geometry => !geometry);
  const triangleAreas = usable.map(geometrySurfaceAreaM2);
  const areaM2 = triangleAreas.reduce((sum, area) => sum + area, 0);
  const targetAreaM2 = Number(hole?.areaM2) > 0 ? Number(hole.areaM2) : null;
  const coverage = targetAreaM2 ? areaM2 / targetAreaM2 : null;
  const reasons = [];
  if (!usable.length || triangleAreas.some(area => !Number.isFinite(area))) reasons.push('candidate has no finite triangles');
  if (missingGeometry) reasons.push('one or more candidate lobe surfaces could not be triangulated');
  if (areaM2 < minAreaM2) reasons.push(`candidate surface area is effectively zero (${areaM2.toExponential(2)} m²)`);
  if (targetAreaM2 && coverage < minAreaCoverage) reasons.push(`candidate covers only ${(coverage * 100).toFixed(2)}% of audited hole area ${targetAreaM2.toFixed(8)} m²`);
  if (targetAreaM2 && coverage > maxAreaCoverage) reasons.push(`candidate is ${(coverage * 100).toFixed(0)}% of audited hole area and may overfill`);
  if (hole?.nearbySeparateComponent === true) {
    const distance = Number(hole.nearbyComponentDistanceM), diameter = Number(hole.diameterM);
    reasons.push(Number.isFinite(distance)
      ? `nearby separate sheet is only ${distance.toFixed(4)} m from this ${Number.isFinite(diameter) ? `${diameter.toFixed(4)} m` : 'small'} boundary; loop identity is ambiguous`
      : 'audit flags a nearby separate sheet; loop identity is ambiguous');
  }
  return { safe: reasons.length === 0, areaM2, targetAreaM2, coverage, triangleCount: triangleAreas.reduce((sum, area, index) => sum + Math.floor(usable[index].index?.count ? usable[index].index.count / 3 : (usable[index].attributes?.position?.count ?? 0) / 3), 0), reasons, reason: reasons.join('; ') || 'candidate area and loop identity pass preview gates' };
}

export function geometrySurfaceAreaM2(geometry) {
  const positions = geometry?.attributes?.position, index = geometry?.index;
  if (!positions) return NaN;
  const count = index?.count ?? positions.count;
  if (count < 3 || count % 3 !== 0) return NaN;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let area = 0;
  for (let i = 0; i < count; i += 3) {
    a.fromBufferAttribute(positions, index ? index.getX(i) : i);
    b.fromBufferAttribute(positions, index ? index.getX(i + 1) : i + 1);
    c.fromBufferAttribute(positions, index ? index.getX(i + 2) : i + 2);
    if (![a.x,a.y,a.z,b.x,b.y,b.z,c.x,c.y,c.z].every(Number.isFinite)) return NaN;
    area += b.clone().sub(a).cross(c.clone().sub(a)).length() * 0.5;
  }
  return area;
}

/** Small, boundary-shaped inset core preview. It blocks an opening from inside
 * without creating an opaque oversized sphere over nearby forms. */
export function makeInsetCoreGeometry(loop, { scale = 0.68, insetM = 0.025 } = {}) {
  if (!(scale > 0 && scale < 1)) throw new RangeError('core scale must be between zero and one.');
  const center = loop.center.clone().addScaledVector(loop.normal, -insetM);
  let points = loop.points.map(point => center.clone().add(point.clone().sub(loop.center).multiplyScalar(scale)));
  if (points.length < 3) return null;
  const normal = loop.normal.clone().normalize();
  const axis = Math.abs(normal.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(axis, normal).normalize(), v = new THREE.Vector3().crossVectors(normal, u).normalize();
  const contour = points.map(point => new THREE.Vector2(point.clone().sub(center).dot(u), point.clone().sub(center).dot(v)));
  if (contourSelfIntersects(contour)) return null;
  const triangles = THREE.ShapeUtils.triangulateShape(contour, []);
  if (!triangles.length) return null;
  const positions = points.flatMap(point => point.toArray()), indices = [];
  for (const [a, b, c] of triangles) {
    const middle = points[a].clone().add(points[b]).add(points[c]).multiplyScalar(1 / 3).addScaledVector(normal, -insetM * 0.15);
    const index = positions.length / 3; positions.push(...middle.toArray()); indices.push(a, b, index, b, c, index, c, a, index);
  }
  const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); geometry.setIndex(indices); geometry.computeVertexNormals();
  return geometry;
}

function fitQuadratic(points, center, u, v, normal) {
  if (points.length < 6) return [0, 0, 0, 0, 0, points.reduce((sum, point) => sum + point.clone().sub(center).dot(normal), 0) / points.length];
  const matrix = Array.from({ length: 6 }, () => Array(7).fill(0));
  for (const point of points) {
    const relative = point.clone().sub(center), x = relative.dot(u), y = relative.dot(v), z = relative.dot(normal), row = [x*x, y*y, x*y, x, y, 1];
    for (let i = 0; i < 6; i++) { for (let j = 0; j < 6; j++) matrix[i][j] += row[i] * row[j]; matrix[i][6] += row[i] * z; }
  }
  for (let i = 0; i < 6; i++) {
    let pivot = i; for (let j = i + 1; j < 6; j++) if (Math.abs(matrix[j][i]) > Math.abs(matrix[pivot][i])) pivot = j;
    if (Math.abs(matrix[pivot][i]) < 1e-12) return [0, 0, 0, 0, 0, points.reduce((sum, point) => sum + point.clone().sub(center).dot(normal), 0) / points.length];
    [matrix[i], matrix[pivot]] = [matrix[pivot], matrix[i]];
    const divisor = matrix[i][i]; for (let k = i; k < 7; k++) matrix[i][k] /= divisor;
    for (let j = 0; j < 6; j++) if (j !== i) { const factor = matrix[j][i]; for (let k = i; k < 7; k++) matrix[j][k] -= factor * matrix[i][k]; }
  }
  return matrix.map(row => row[6]);
}
function evaluateQuadratic([a,b,c,d,e,f], x, y) { return a*x*x+b*y*y+c*x*y+d*x+e*y+f; }
function contourSelfIntersects(contour) {
  for (let i = 0; i < contour.length; i++) for (let j = i + 1; j < contour.length; j++) {
    if (j === i || j === (i + 1) % contour.length || i === (j + 1) % contour.length) continue;
    if (segmentsIntersect(contour[i], contour[(i + 1) % contour.length], contour[j], contour[(j + 1) % contour.length])) return true;
  }
  return false;
}

export function nearestPointOnLoop(loop, point) {
  const target = point.isVector3 ? point : new THREE.Vector3(...point);
  let nearest = null;
  for (let i = 0; i < loop.points.length; i++) {
    const a = loop.points[i], b = loop.points[(i + 1) % loop.points.length], edge = b.clone().sub(a);
    const t = Math.max(0, Math.min(1, target.clone().sub(a).dot(edge) / Math.max(edge.lengthSq(), 1e-20)));
    const candidate = a.clone().addScaledVector(edge, t), distance = candidate.distanceTo(target);
    if (!nearest || distance < nearest.distance) nearest = { point: candidate, distance };
  }
  return nearest;
}

export function resolveMarkerAnchor(hole, loops, root, { markerOffsetM = 0.012, forwardRotation = null } = {}) {
  const centroid = new THREE.Vector3(...auditToModelCoordinates(hole.locationM));
  if(forwardRotation)centroid.applyQuaternion(forwardRotation);
  const match = matchAuditHoleToLoop(hole, loops,{forwardRotation});
  if (match.confident) {
    const closest = nearestPointOnLoop(match.loop, centroid), point = closest.point.clone().addScaledVector(match.loop.normal, markerOffsetM);
    const centroidFlag = closest.distance > Math.max(0.15, (hole.diameterM ?? 0) * 0.2) ? 'centroid far from matched boundary' : 'matched boundary';
    return { point, kind: 'boundary', match, centroidFlag, distance: closest.distance, centroid };
  }
  // An audit-marked self-intersecting boundary must remain discoverable even
  // when its candidate cannot pass the exact-loop confidence gate. Keep the
  // finding locator on that candidate's nearest edge and label it uncertain;
  // callers must not use it as repair geometry or claim an exact match.
  if (hole.selfIntersection === true && match.loop) {
    const closest = nearestPointOnLoop(match.loop, centroid), point = closest.point.clone().addScaledVector(match.loop.normal, markerOffsetM);
    return { point, kind: 'uncertain-boundary', match, centroidFlag: 'self-intersecting boundary approximate', distance: closest.distance, centroid, normal: match.loop.normal };
  }
  const nearest = root ? nearestSurfacePoint(root, centroid) : null;
  if (!nearest) return { point: centroid, kind: 'unmatched', match, centroidFlag: 'no nearby surface', distance: Infinity, centroid };
  const point = nearest.point.clone().addScaledVector(nearest.normal, markerOffsetM), signed = centroid.clone().sub(nearest.point).dot(nearest.normal), distance = nearest.distance;
  const centroidFlag = signed > 0.015 ? 'centroid outside side of surface (approx)' : signed < -0.015 ? 'centroid inside side of surface (approx)' : distance > Math.max(0.15, (hole.diameterM ?? 0) * 0.35) ? 'centroid far from surface' : 'near surface';
  return { point, kind: 'surface', match, centroidFlag, distance, centroid, normal: nearest.normal };
}

/** Generate a planar preview mesh from a matched boundary. It is not a final
 * repair: curved patches need importer-side surface fitting, UV rebake and audit. */
export function makeLoopPreviewGeometry(loop, { offset = 0 } = {}) {
  const points = loop.points;
  if (points.length < 3 || !loop.normal?.lengthSq()) return null;
  const axis = Math.abs(loop.normal.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(axis, loop.normal).normalize(), v = new THREE.Vector3().crossVectors(loop.normal, u).normalize();
  const center = loop.center.clone().addScaledVector(loop.normal, offset);
  const contour = points.map(point => new THREE.Vector2(point.clone().sub(center).dot(u), point.clone().sub(center).dot(v)));
  if (!loopPreviewQuality(loop, contour).safe) return null;
  const triangles = THREE.ShapeUtils.triangulateShape(contour, []);
  if (!triangles.length) return null;
  const positions = [], indices = [];
  for (const point of contour) positions.push(center.x + u.x * point.x + v.x * point.y, center.y + u.y * point.x + v.y * point.y, center.z + u.z * point.x + v.z * point.y);
  for (const triangle of triangles) indices.push(...triangle);
  const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); geometry.setIndex(indices); geometry.computeVertexNormals();
  return geometry;
}

export function loopPreviewQuality(loop, contour = null) {
  const points = loop.points, normal = loop.normal;
  const maxDeviationM = Math.max(...points.map(point => Math.abs(point.clone().sub(loop.center).dot(normal))));
  const planarLimitM = Math.max(0.01, loop.diameterM * 0.1);
  if (maxDeviationM > planarLimitM) return { safe: false, maxDeviationM, planarLimitM, reason: 'loop is too curved for an honest planar preview' };
  if (!contour) {
    const axis = Math.abs(normal.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const u = new THREE.Vector3().crossVectors(axis, normal).normalize(), v = new THREE.Vector3().crossVectors(normal, u).normalize();
    contour = points.map(point => new THREE.Vector2(point.clone().sub(loop.center).dot(u), point.clone().sub(loop.center).dot(v)));
  }
  for (let i = 0; i < contour.length; i++) for (let j = i + 1; j < contour.length; j++) {
    if (j === i || j === (i + 1) % contour.length || i === (j + 1) % contour.length) continue;
    if (segmentsIntersect(contour[i], contour[(i + 1) % contour.length], contour[j], contour[(j + 1) % contour.length])) return { safe: false, maxDeviationM, planarLimitM, reason: 'projected loop self-intersects' };
  }
  return { safe: true, maxDeviationM, planarLimitM, reason: 'simple loop is near-planar enough for a schematic closure' };
}

function segmentsIntersect(a, b, c, d) {
  const orient = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const abC = orient(a, b, c), abD = orient(a, b, d), cdA = orient(c, d, a), cdB = orient(c, d, b);
  return abC * abD < -1e-12 && cdA * cdB < -1e-12;
}

function ratio(actual, expected) { if (!(expected > 0) || !Number.isFinite(actual)) return 1; return Math.abs(actual - expected) / expected; }
