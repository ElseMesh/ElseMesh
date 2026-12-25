import { createHash } from 'node:crypto';

export const DECISIONS_PROTOCOL = 'elsemesh.capture-hole-decisions/1';

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function validateHoleDecisions({ audit, auditBytes, decisions, objectId, forceStale = false }) {
  const errors = [];
  const warnings = [];
  if (audit?.protocol !== 'elsemesh.capture-mesh-audit/1') errors.push('unsupported audit protocol');
  if (decisions?.protocol !== DECISIONS_PROTOCOL) errors.push('unsupported decisions protocol');
  const actualHash = sha256(auditBytes);
  if (decisions?.auditHash !== actualHash) {
    if (forceStale) warnings.push(`forced stale audit: decisions ${decisions?.auditHash ?? '(missing)'} != current ${actualHash}`);
    else errors.push('stale audit hash; export decisions again or explicitly force with warning');
  }
  if (decisions?.objectId !== objectId) errors.push(`object ID mismatch: decisions ${decisions?.objectId ?? '(missing)'} != ${objectId}`);
  if (decisions?.intendedHeightM !== audit?.intendedHeightM) errors.push('intendedHeightM does not match audit');
  if (!Array.isArray(decisions?.decisions)) errors.push('decisions must be an array');

  const holes = new Map((audit?.objects ?? []).flatMap(object => (object.holes ?? []).map(hole => [hole.id, hole])));
  const seen = new Set();
  for (const decision of decisions?.decisions ?? []) {
    if (!decision || typeof decision.holeId !== 'string' || !holes.has(decision.holeId)) {
      errors.push(`unknown hole ID: ${decision?.holeId ?? '(missing)'}`);
      continue;
    }
    if (seen.has(decision.holeId)) errors.push(`duplicate decision for ${decision.holeId}`);
    seen.add(decision.holeId);
    if (!['patch', 'occluder', 'bottom-cap', 'leave', 'unsure'].includes(decision.action)) errors.push(`invalid action for ${decision.holeId}`);
    if (!['yes', 'no', 'unsure'].includes(decision.genuineVoid)) errors.push(`invalid genuineVoid for ${decision.holeId}`);
    if (!['yes', 'no', 'unsure'].includes(decision.continuousSurface)) errors.push(`invalid continuousSurface for ${decision.holeId}`);
    if (!['low', 'medium', 'high'].includes(decision.confidence)) errors.push(`invalid confidence for ${decision.holeId}`);
    const hole = holes.get(decision.holeId);
    const riskyPatch = decision.action === 'patch' && (
      hole.action === 'leave' || decision.genuineVoid === 'yes' || hole.nearbySeparateComponent === true
    );
    if (riskyPatch && decision.overrideConfirmed !== true) errors.push(`patch override for ${decision.holeId} requires explicit confirmation`);
    if (decision.action === 'patch' && (decision.genuineVoid !== 'no' || decision.continuousSurface !== 'yes')) {
      errors.push(`patch for ${decision.holeId} requires genuineVoid=no and continuousSurface=yes`);
    }
  }
  return { errors, warnings, auditHash: actualHash, applicable: errors.length === 0 };
}
