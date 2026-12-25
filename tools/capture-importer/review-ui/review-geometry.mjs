export function auditToModelCoordinates(locationM = [0, 0, 0]) {
  if (!Array.isArray(locationM) || locationM.length < 3 || !locationM.slice(0, 3).every(Number.isFinite)) {
    throw new TypeError('Audit locationM must contain three finite Blender-space coordinates.');
  }
  // Blender audit output is X/Y/Z with Z up. glTF review space is X/Y/Z with Y up.
  // Blender's +Y depth points toward glTF -Z; Blender +Z maps to glTF +Y.
  const [x, y, z] = locationM;
  return [x, z, y === 0 ? 0 : -y];
}

export function cameraFrameDistance(size, verticalFovDegrees, aspect, margin = 1.16) {
  const radius = Math.hypot(size.x, size.y, size.z) / 2;
  const verticalHalf = verticalFovDegrees * Math.PI / 360;
  const horizontalHalf = Math.atan(Math.tan(verticalHalf) * Math.max(aspect, 0.1));
  return Math.max(0.1, radius / Math.sin(Math.min(verticalHalf, horizontalHalf)) * margin);
}

export function focusDistance(diameterM, boundsSize) {
  const modelLimit = Math.hypot(boundsSize.x, boundsSize.y, boundsSize.z) * 0.72;
  return Math.max(0.42, Math.min(modelLimit, Math.max(0.22 * Math.hypot(boundsSize.x, boundsSize.y, boundsSize.z), (Number(diameterM) || 0.08) * 2.4)));
}

export function worldUnitsForPixels(distance, verticalFovDegrees, viewportHeight, pixels) {
  return 2 * distance * Math.tan(verticalFovDegrees * Math.PI / 360) * pixels / Math.max(viewportHeight, 1);
}

export function validateReviewDecision({ hole, action, genuineVoid, continuousSurface, overrideConfirmed }) {
  const errors = [];
  const riskyPatch = action === 'patch' && (hole?.action === 'leave' || genuineVoid === 'yes' || hole?.nearbySeparateComponent === true);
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
