import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fetchReviewSelection } from '../review-ui/review-loader.mjs';

const meta = { objectId: 'test-object', lod: 1, glbName: 'lod1.glb', auditName: 'lod1-audit-final.json', glbUrl: '/api/files/test/glb', auditUrl: '/api/files/test/audit' };

test('review loader passes valid GLB and matching audit payloads into UI state callbacks', async () => {
  const seen = [], statuses = [];
  const fetchImpl = async endpoint => {
    if (endpoint.startsWith('/api/resolve')) return Response.json(meta);
    if (endpoint === meta.glbUrl) return new Response(new Uint8Array([0x67, 0x6c, 0x54, 0x46]), { headers: { 'content-type': 'model/gltf-binary' } });
    if (endpoint === meta.auditUrl) return Response.json({ protocol: 'elsemesh.capture-mesh-audit/1', objects: [] });
    throw new Error(`unexpected endpoint ${endpoint}`);
  };
  const result = await fetchReviewSelection({
    params: { package: '/safe/package', lod: '1' }, fetchImpl,
    fileFactory: (bytes, name, type) => ({ bytes, name, type }),
    onResolved: value => seen.push(['resolved', value.objectId, value.lod]),
    onStatus: message => statuses.push(message),
    loadAudit: async file => seen.push(['audit', file.name, file.type, (await new Response(file.bytes).json()).protocol]),
    loadGlb: async file => seen.push(['glb', file.name, file.type, (await new Response(file.bytes).arrayBuffer()).byteLength]),
  });
  assert.deepEqual(seen, [
    ['resolved', 'test-object', 1],
    ['audit', 'lod1-audit-final.json', 'application/json', 'elsemesh.capture-mesh-audit/1'],
    ['glb', 'lod1.glb', 'model/gltf-binary', 4],
  ]);
  assert.deepEqual(result.meta, meta); assert.equal(statuses.at(-1), 'Loaded test-object LOD1: lod1.glb + lod1-audit-final.json.');
});

test('review loader reports endpoint, HTTP status and body instead of silently failing', async () => {
  await assert.rejects(() => fetchReviewSelection({
    params: { package: '/blocked/package', lod: '1' },
    fetchImpl: async () => Response.json({ error: 'path is outside the configured allowlist' }, { status: 403 }),
    loadAudit: () => assert.fail('audit callback must not run'), loadGlb: () => assert.fail('GLB callback must not run'),
  }), /\/api\/resolve\?package=.*HTTP 403\s+— path is outside the configured allowlist/);
});

test('review loader verifies resolver audit hash against exact fetched bytes before loading', async () => {
  const auditBytes = new TextEncoder().encode('{"protocol":"elsemesh.capture-mesh-audit/1","objects":[]}');
  const auditHash = createHash('sha256').update(auditBytes).digest('hex');
  const selection = { ...meta, auditHash: '0'.repeat(64) };
  const fetchImpl = async endpoint => endpoint.startsWith('/api/resolve') ? Response.json(selection) : endpoint === selection.glbUrl
    ? new Response(new Uint8Array([0x67, 0x6c, 0x54, 0x46]), { headers: { 'content-type': 'model/gltf-binary' } })
    : new Response(auditBytes, { headers: { 'content-type': 'application/json' } });
  assert.notEqual(selection.auditHash, auditHash);
  await assert.rejects(() => fetchReviewSelection({ params: {}, fetchImpl, loadAudit: () => {}, loadGlb: () => {} }), /audit hash mismatch/i);
});

test('review loader rejects wrong asset content type with endpoint context', async () => {
  await assert.rejects(() => fetchReviewSelection({
    params: {}, fetchImpl: async endpoint => endpoint.startsWith('/api/resolve')
      ? Response.json(meta) : new Response('bad', { headers: { 'content-type': 'text/html' } }),
    loadAudit: () => {}, loadGlb: () => {},
  }), /load GLB from \/api\/files\/test\/glb: unexpected content type text\/html/);
});
