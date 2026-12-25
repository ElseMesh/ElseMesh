export function createSyntheticAudit() {
  return {
    protocol: 'elsemesh.capture-mesh-audit/1', toolVersion: 'synthetic-review-fixture/1', mode: 'audit',
    repairEnabled: false, intendedHeightM: 2,
    thresholds: { maxAutoPatchDiameterM: 0.02, maxAutoPatchAreaM2: 0.0003, maxTotalPatchedAreaM2: 0.001 },
    summary: { holeCount: 3, patchedCount: 0, patchedAreaM2: 0, componentCount: 1 },
    objects: [{ object: 'synthetic-capture', connectedComponents: 1, holes: [
      { id: 'synthetic-hole-0001', boundaryVertices: 8, boundaryEdges: 8, diameterM: 0.012, areaM2: 0.00008, perimeterM: 0.035, locationM: [0, 1.3, 0], normalSpreadDegrees: 5, selfIntersection: false, nearbySeparateComponent: false, action: 'auto-patch', reason: 'synthetic flat pinhole' },
      { id: 'synthetic-hole-0002', boundaryVertices: 24, boundaryEdges: 24, diameterM: 0.22, areaM2: 0.018, perimeterM: 0.7, locationM: [0.2, 0.9, 0], normalSpreadDegrees: 45, selfIntersection: false, nearbySeparateComponent: true, action: 'leave', reason: 'synthetic genuine opening' },
      { id: 'synthetic-hole-0003', boundaryVertices: 12, boundaryEdges: 12, diameterM: 0.04, areaM2: 0.001, perimeterM: 0.14, locationM: [-0.2, 0.5, 0.1], normalSpreadDegrees: 18, selfIntersection: false, nearbySeparateComponent: false, action: 'propose-for-review', reason: 'synthetic curved dropout' },
    ] }],
  };
}
