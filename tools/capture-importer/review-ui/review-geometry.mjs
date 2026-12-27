export function auditToModelCoordinates(locationM = [0, 0, 0]) {
  if (!Array.isArray(locationM) || locationM.length < 3 || !locationM.slice(0, 3).every(Number.isFinite)) {
    throw new TypeError('Audit locationM must contain three finite Blender-space coordinates.');
  }
  // Blender audit output is X/Y/Z with Z up. glTF review space is X/Y/Z with Y up.
  // Blender's +Y depth points toward glTF -Z; Blender +Z maps to glTF +Y.
  const [x, y, z] = locationM;
  return [x, z, y === 0 ? 0 : -y];
}

export function sourceForwardQuaternion(sourceForward, targetForward = '-x') {
  const directions = { '+x': new THREE.Vector3(1,0,0), '-x': new THREE.Vector3(-1,0,0), '+z': new THREE.Vector3(0,0,1), '-z': new THREE.Vector3(0,0,-1) };
  const source=directions[sourceForward],target=directions[targetForward];
  if(!source||!target)throw new TypeError('Source and target forward must be -x, +x, -z, or +z.');
  const angle=Math.atan2(source.z*target.x-source.x*target.z,source.dot(target));
  return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),angle);
}

export function normalizeSourceReviewObject(scene, intendedHeightM, sourceForward, targetForward = '-x') {
  if(!(intendedHeightM>0))throw new RangeError('Intended source review height must be positive.');
  const centered=new THREE.Group();centered.add(scene);
  const rawBounds=new THREE.Box3().setFromObject(centered),rawSize=rawBounds.getSize(new THREE.Vector3());
  if(!(rawSize.y>0))throw new RangeError('Source GLB has no nonzero Y-up height.');
  const rawCenter=rawBounds.getCenter(new THREE.Vector3()),forwardRotation=sourceForwardQuaternion(sourceForward,targetForward),root=new THREE.Group();
  centered.position.sub(new THREE.Vector3(rawCenter.x,rawBounds.min.y,rawCenter.z));
  root.add(centered);root.scale.setScalar(intendedHeightM/rawSize.y);root.quaternion.copy(forwardRotation);root.updateMatrixWorld(true);
  return{root,forwardRotation,bounds:new THREE.Box3().setFromObject(root),scale:intendedHeightM/rawSize.y,rawBounds,rawSize};
}

export function auditSourcePointToModel(locationM, forwardRotation = null) {
  const point=new THREE.Vector3(...auditToModelCoordinates(locationM));
  if(forwardRotation)point.applyQuaternion(forwardRotation);
  return point;
}

export function mergeDurableDecisionRecords(durableRecords = [], browserRecords = []) {
  const decisions=new Map((durableRecords??[]).map(item=>[item.holeId,item]));
  let imported=0;
  for(const item of browserRecords??[])if(!decisions.has(item.holeId)){decisions.set(item.holeId,item);imported++;}
  return{decisions,imported};
}

export function cameraFrameDistance(size, verticalFovDegrees, aspect, margin = 1.16, direction = [0, 0, 1]) {
  const view = (direction.isVector3 ? direction.clone() : new THREE.Vector3(...direction)).normalize();
  const worldUp = Math.abs(view.dot(new THREE.Vector3(0, 1, 0))) > 0.98 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(view, worldUp).normalize();
  const up = new THREE.Vector3().crossVectors(right, view).normalize();
  const extent = axis => Math.abs(axis.x) * size.x + Math.abs(axis.y) * size.y + Math.abs(axis.z) * size.z;
  const verticalHalf = verticalFovDegrees * Math.PI / 360;
  const horizontalHalf = Math.atan(Math.tan(verticalHalf) * Math.max(aspect, 0.1));
  const projected = Math.max(extent(right) / (2 * Math.tan(horizontalHalf)), extent(up) / (2 * Math.tan(verticalHalf)));
  return Math.max(0.1, extent(view) / 2 + projected * margin);
}

export function focusDistance(diameterM, boundsSize) {
  const diagonal = Math.hypot(boundsSize.x, boundsSize.y, boundsSize.z);
  // Keep folds and small openings in body context. Centroid locators can sit
  // inside concave surfaces, so very tight framing is both misleading and
  // likely to put the camera inside the captured shell.
  const modelLimit = Math.max(0.8, diagonal * 1.3);
  return Math.max(0.8, Math.min(modelLimit, Math.max(1.1 * diagonal, (Number(diameterM) || 0.08) * 3.6)));
}

export function summarizeMarkerVisibility(records) {
  const onscreen = records.filter(record => record.projected && record.inFront && !record.clipped);
  const surfaceVisible = onscreen.filter(record => !record.occluded);
  const surfaceOccluded = onscreen.length - surfaceVisible.length;
  return { total: records.length, onscreen: onscreen.length, visible: surfaceVisible.length, surfaceOccluded, occluded: records.length - surfaceVisible.length, offscreen: records.length - onscreen.length };
}

export function markerLabelText(id) {
  return String(id).match(/(\d{4})$/)?.[1] ?? String(id);
}

export function clampViewportLabel(anchorPx, requestedPx, labelSizePx, viewportSizePx, excludedRects = [], margin = 6) {
  const offset = clampLabelOffset(anchorPx, requestedPx, labelSizePx, viewportSizePx, margin);
  const [width, height] = labelSizePx;
  const box = { left: anchorPx[0] + offset[0] - width / 2, top: anchorPx[1] + offset[1] - height / 2 };
  box.right = box.left + width; box.bottom = box.top + height;
  const overlaps = rect => !(box.right < rect.left || box.left > rect.right || box.bottom < rect.top || box.top > rect.bottom);
  if (!excludedRects.some(overlaps)) return offset;
  for (const candidate of [[0, -height - 8], [0, height + 8], [-width / 2 - 8, 0], [width / 2 + 8, 0]]) {
    const next = clampLabelOffset(anchorPx, candidate, labelSizePx, viewportSizePx, margin);
    const nextBox = { left: anchorPx[0] + next[0] - width / 2, top: anchorPx[1] + next[1] - height / 2 };
    nextBox.right = nextBox.left + width; nextBox.bottom = nextBox.top + height;
    if (!excludedRects.some(rect => !(nextBox.right < rect.left || nextBox.left > rect.right || nextBox.bottom < rect.top || nextBox.top > rect.bottom))) return next;
  }
  return offset;
}

export function nearestSurfacePoint(root, point) {
  const target = point.isVector3 ? point : new THREE.Vector3(...point);
  root.updateMatrixWorld(true);
  let nearest = null;
  root.traverse(mesh => {
    if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
    const geometry = mesh.geometry, position = geometry.attributes.position, index = geometry.index;
    for (let offset = 0, triangleIndex = 0; offset + 2 < (index?.count ?? position.count); offset += 3, triangleIndex++) {
      const ia = index ? index.getX(offset) : offset, ib = index ? index.getX(offset + 1) : offset + 1, ic = index ? index.getX(offset + 2) : offset + 2;
      const a = new THREE.Vector3().fromBufferAttribute(position, ia).applyMatrix4(mesh.matrixWorld);
      const b = new THREE.Vector3().fromBufferAttribute(position, ib).applyMatrix4(mesh.matrixWorld);
      const c = new THREE.Vector3().fromBufferAttribute(position, ic).applyMatrix4(mesh.matrixWorld);
      const closest = new THREE.Vector3(); new THREE.Triangle(a, b, c).closestPointToPoint(target, closest);
      const distance = target.distanceTo(closest);
      if (!nearest || distance < nearest.distance) {
        const normal = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
        nearest = { point: closest, normal, distance, mesh, triangleIndex };
      }
    }
  });
  return nearest;
}

export function candidateFocusDirections(surfacePoint, normal, boundsCenter, currentDirection) {
  const vectors = [
    normal, normal.clone().negate(),
    surfacePoint.clone().sub(boundsCenter), currentDirection,
    new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0),
    new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0),
    new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1),
    ...[-1, 1].flatMap(x => [-1, 1].flatMap(y => [-1, 1].map(z => new THREE.Vector3(x, y, z)))),
  ];
  const unique = [];
  for (const vector of vectors) {
    if (!vector || vector.lengthSq() < 1e-10) continue;
    const direction = vector.clone().normalize();
    if (!unique.some(other => other.dot(direction) > 0.995)) unique.push(direction);
  }
  return unique;
}

export function chooseFocusCandidate({ surfacePoint, normal, boundsCenter, boundsSize, currentDirection, diameterM, isVisible, aspect = 1, fov = 42 }) {
  const diagonal = Math.hypot(boundsSize.x, boundsSize.y, boundsSize.z);
  if ((Number(diameterM) || 0) >= Math.max(1.2, boundsSize.y * 0.34)) {
    const direction = new THREE.Vector3(0, -1, 0), distance = cameraFrameDistance(boundsSize, 42, 1, 1.2, direction), cameraPosition = boundsCenter.clone().addScaledVector(direction, distance);
    return { mode: 'overview', preset: 'underside', point: surfacePoint.clone(), direction, distance, cameraPosition, visible: true, reason: 'large opening uses underside full-object context' };
  }
  // Frame a matched opening large enough to inspect while keeping a local
  // strip of surrounding form. The previous 30% model-height floor made tiny
  // repairs such as 0041 collapse to a few pixels even in Best view.
  const localSpan = Math.max((Number(diameterM) || 0.08) * 2.2, boundsSize.y * 0.22, 0.58);
  const localDistance = Math.max(0.55, localSpan / (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2)));
  // Keep Best view local. A diagonal, whole-model candidate sometimes won
  // because its ray happened to clear the shell, leaving a tiny opening that
  // looked unfocused. If local candidates are blocked, X-ray recovery below
  // gives the reviewer the same context at a useful scale.
  const distances = [...new Set([localDistance, localDistance * 1.25, localDistance * 1.6])];
  const radial = surfacePoint.clone().sub(boundsCenter).normalize();
  const candidates = candidateFocusDirections(surfacePoint, normal, boundsCenter, currentDirection);
  const boundsMinY=boundsCenter.y-boundsSize.y/2,boundsHalf=new THREE.Vector3(boundsSize.x/2,boundsSize.y/2,boundsSize.z/2);
  let best = null;
  for (const direction of candidates) for (const distance of distances) {
    const cameraPosition = surfacePoint.clone().addScaledVector(direction, distance);
    // Keep an ordinary hole focus above the object's base and outside its
    // bounding box. A valid ray alone can still leave the camera inside a
    // concave captured shell or under the plinth.
    const delta=cameraPosition.clone().sub(boundsCenter);
    if(cameraPosition.y<boundsMinY-0.02||Math.abs(delta.x)<=boundsHalf.x&&Math.abs(delta.y)<=boundsHalf.y&&Math.abs(delta.z)<=boundsHalf.z)continue;
    const visible = isVisible(cameraPosition, surfacePoint);
    // Let line of sight decide which side is usable; triangle winding on
    // captured shells is not reliable enough to impose an outward normal.
    const score = direction.dot(currentDirection) * 0.35 + direction.dot(radial) * 0.35 + direction.dot(normal) * 0.2 - Math.abs(distance / diagonal - 0.42) * 0.1 - Math.max(0, Math.abs(direction.y) - 0.25) * 1.5;
    if (visible && (!best || score > best.score)) best = { mode: 'surface', point: surfacePoint.clone(), direction, distance, cameraPosition, visible: true, score };
  }
  if (best) return best;
  // When every opaque-mesh ray is blocked, retain a useful local framing and
  // explicitly request X-ray. A full-object fallback made Best view a no-op
  // for fold and far-side findings; X-ray makes the selected locator honest
  // and lets the reviewer inspect its surrounding surface context.
  // X-ray is the explicit recovery mode when every opaque ray is blocked.
  // Keep the camera just outside the local surface shell and near the opening;
  // projecting the point to the far side of the whole AABB made small holes
  // such as 0041 occupy only a few pixels. The radial direction is a stable
  // fallback when captured winding makes the boundary normal unreliable.
  const direction = radial.lengthSq() > 1e-8 ? radial : candidates[0] ?? new THREE.Vector3(0, 0, 1);
  const localRadius = Math.max(0.62, localDistance);
  const distance = localRadius;
  const cameraPosition = surfacePoint.clone().addScaledVector(direction, distance);
  return { mode: 'xray', point: surfacePoint.clone(), direction, distance, cameraPosition, visible: false, reason: 'no opaque-mesh line of sight; local framing uses X-ray so the approximate locator remains inspectable' };
}

export function clampLabelOffset(anchorPx, requestedPx, labelSizePx, viewportSizePx, margin = 6) {
  const [width, height] = viewportSizePx, [labelWidth, labelHeight] = labelSizePx;
  const targetX = Math.max(margin + labelWidth / 2, Math.min(width - margin - labelWidth / 2, anchorPx[0] + requestedPx[0]));
  const targetY = Math.max(margin + labelHeight / 2, Math.min(height - margin - labelHeight / 2, anchorPx[1] + requestedPx[1]));
  return [targetX - anchorPx[0], targetY - anchorPx[1]];
}

export function nearestMarkerAtPixel(markers, pixel, maxDistancePx = 24) {
  let best = null;
  for (const marker of markers) {
    const distance = Math.hypot(marker.pixel[0] - pixel[0], marker.pixel[1] - pixel[1]);
    if (distance <= maxDistancePx && (!best || distance < best.distance)) best = { id: marker.id, distance };
  }
  return best;
}

export function summarizeDecisionProgress(holes, decisions) {
  let decided = 0, unsure = 0;
  for (const hole of holes) {
    const decision = decisions.get(hole.id);
    if (!decision) continue;
    if (decision.action === 'unsure') unsure++;
    else if (decision.genuineVoid !== 'unsure' && decision.continuousSurface !== 'unsure') decided++;
  }
  return { decided, unsure, unreviewed: holes.length - decided - unsure };
}

export function rankHoles(holes, mode = 'review-order') {
  const category = { 'propose-for-review': 0, leave: 1, 'auto-patch': 2, 'internal-occluder': 3 };
  return [...holes].sort((a, b) => {
    if (mode === 'largest-area') return (b.areaM2 ?? -1) - (a.areaM2 ?? -1);
    if (mode === 'largest-diameter') return (b.diameterM ?? -1) - (a.diameterM ?? -1);
    if (['propose-for-review', 'leave', 'auto-patch', 'internal-occluder'].includes(mode)) return Number(b.action === mode) - Number(a.action === mode) || (b.areaM2 ?? -1) - (a.areaM2 ?? -1);
    const score = hole => (Number(hole.areaM2) || 0) * 1000 + (Number(hole.diameterM) || 0) * 50 + (3 - (category[hole.action] ?? 2));
    return score(b) - score(a);
  });
}

export function worldUnitsForPixels(distance, verticalFovDegrees, viewportHeight, pixels) {
  return 2 * distance * Math.tan(verticalFovDegrees * Math.PI / 360) * pixels / Math.max(viewportHeight, 1);
}

export function validateReviewDecision({ hole, action, genuineVoid, continuousSurface, overrideConfirmed, note = '' }) {
  const errors = [];
  const riskyPatch = action === 'patch' && (hole?.action === 'leave' || genuineVoid === 'yes' || hole?.nearbySeparateComponent === true);
  if (action === 'unsure' && !note.trim()) errors.push('Add a short note explaining what remains uncertain before saving an unsure note.');
  if (action !== 'unsure' && genuineVoid === 'unsure') errors.push('Choose Yes or No for whether this is a genuine opening or void, or save an unsure note instead.');
  if (action !== 'unsure' && continuousSurface === 'unsure') errors.push('Choose Yes or No for surface continuity, or save an unsure note instead.');
  if (action === 'patch' && genuineVoid !== 'no') errors.push('For Patch, answer “genuine opening or void?” with No.');
  if (action === 'patch' && continuousSurface !== 'yes') errors.push('For Patch, answer “one continuous surface with a dropout?” with Yes.');
  if (riskyPatch && !overrideConfirmed) errors.push('This patch conflicts with the audit classification or nearby-surface warning. Check the explicit patch override to save.');
  return { valid: errors.length === 0, errors, riskyPatch };
}

export function markerRecords(holes, selectedId, visibleIds) {
  const visible = new Set(visibleIds);
  return holes.filter(hole => visible.has(hole.id)).map(hole => ({
    id: hole.id,
    shortId: hole.id.match(/(\d{4})$/)?.[1] ?? hole.id,
    action: hole.action ?? 'unknown',
    selected: hole.id === selectedId,
    position: auditToModelCoordinates(hole.locationM),
  }));
}
import * as THREE from 'three';
