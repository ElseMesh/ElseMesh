#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validateHoleDecisions } from './hole-decisions.mjs';

const [auditPath, decisionsPath, objectId, ...flags] = process.argv.slice(2);
const forceStale = flags.includes('--force-stale');
if (!auditPath || !decisionsPath || !objectId || flags.some(flag => flag !== '--force-stale')) {
  console.error('Usage: node bin/validate-hole-decisions.mjs AUDIT.json DECISIONS.json OBJECT_ID [--force-stale]');
  process.exitCode = 2;
} else {
  const auditBytes = await readFile(resolve(auditPath));
  const audit = JSON.parse(auditBytes);
  const decisions = JSON.parse(await readFile(resolve(decisionsPath), 'utf8'));
  const result = validateHoleDecisions({ audit, auditBytes, decisions, objectId, forceStale });
  for (const warning of result.warnings) console.warn(`warning: ${warning}`);
  for (const error of result.errors) console.error(`error: ${error}`);
  if (result.applicable) console.log(`valid decisions for ${objectId}; audit sha256 ${result.auditHash}`);
  else process.exitCode = 1;
}
