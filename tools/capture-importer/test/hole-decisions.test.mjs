import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { DECISIONS_PROTOCOL, sha256, validateHoleDecisions } from '../bin/hole-decisions.mjs';

const bytes = await readFile(resolve('test/fixtures/hole-review-audit.json'));
const audit = JSON.parse(bytes);
const objectId = 'elsemesh-object:fixture';
const baseDecision = {
  holeId: 'fixture-lod1-hole-0001', action: 'leave', method: 'not-applicable',
  genuineVoid: 'unsure', continuousSurface: 'unsure', confidence: 'medium', note: '',
};
function decisions(overrides = {}) {
  return { protocol: DECISIONS_PROTOCOL, objectId, auditHash: sha256(bytes), intendedHeightM: 2, createdAt: '2026-12-25T00:00:00.000Z', decisions: [{ ...baseDecision, ...overrides }] };
}

test('review decision schema validates exact audit bytes and round trips', () => {
  const input = decisions({ action: 'patch', genuineVoid: 'no', continuousSurface: 'yes', method: 'curvature-aware' });
  const encoded = JSON.stringify(input);
  const decoded = JSON.parse(encoded);
  const result = validateHoleDecisions({ audit, auditBytes: bytes, decisions: decoded, objectId });
  assert.equal(result.applicable, true);
  assert.equal(result.errors.length, 0);
  assert.equal(decoded.decisions[0].action, 'patch');
});

test('stale audit hashes reject unless explicit force adds a warning', () => {
  const input = decisions(); input.auditHash = '0'.repeat(64);
  assert.match(validateHoleDecisions({ audit, auditBytes: bytes, decisions: input, objectId }).errors.join(' '), /stale audit hash/);
  const forced = validateHoleDecisions({ audit, auditBytes: bytes, decisions: input, objectId, forceStale: true });
  assert.equal(forced.applicable, true);
  assert.match(forced.warnings.join(' '), /forced stale audit/);
});

test('patch requires continuity evidence and explicit confirmation for leave/void/weld risk', () => {
  const risky = decisions({ holeId: 'fixture-lod1-hole-0002', action: 'patch', genuineVoid: 'no', continuousSurface: 'yes' });
  assert.match(validateHoleDecisions({ audit, auditBytes: bytes, decisions: risky, objectId }).errors.join(' '), /requires explicit confirmation/);
  risky.decisions[0].overrideConfirmed = true;
  assert.equal(validateHoleDecisions({ audit, auditBytes: bytes, decisions: risky, objectId }).applicable, true);
  const noContinuity = decisions({ action: 'patch', genuineVoid: 'no', continuousSurface: 'unsure' });
  assert.match(validateHoleDecisions({ audit, auditBytes: bytes, decisions: noContinuity, objectId }).errors.join(' '), /continuousSurface=yes/);
});

test('unknown and duplicate hole IDs are rejected', () => {
  const input = decisions(); input.decisions.push({ ...baseDecision });
  input.decisions[0].holeId = 'not-in-audit';
  const result = validateHoleDecisions({ audit, auditBytes: bytes, decisions: input, objectId });
  assert.match(result.errors.join(' '), /unknown hole ID/);
  input.decisions = [{ ...baseDecision }, { ...baseDecision }];
  assert.match(validateHoleDecisions({ audit, auditBytes: bytes, decisions: input, objectId }).errors.join(' '), /duplicate decision/);
});
