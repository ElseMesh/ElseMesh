export async function fetchReviewSelection({ params = {}, fetchImpl = globalThis.fetch, fileFactory = (bytes, name, type) => new File([bytes], name, { type }), onStatus = () => {}, onResolved = () => {}, loadAudit, loadGlb }) {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== ''));
  const resolveUrl = `/api/resolve${query.size ? `?${query}` : ''}`;
  onStatus(`Resolving review selection: ${resolveUrl}`);
  const meta = await fetchJson(fetchImpl, resolveUrl, 'resolve review selection');
  if (!meta.glbUrl || !meta.auditUrl) throw new Error('Review resolver response is missing GLB or audit URL.');
  onResolved(meta);
  onStatus(`Loading ${meta.glbName} and ${meta.auditName} for ${meta.objectId} LOD${meta.lod}…`);
  const [glbBytes, auditBytes] = await Promise.all([
    fetchBytes(fetchImpl, meta.glbUrl, 'GLB'),
    fetchBytes(fetchImpl, meta.auditUrl, 'audit JSON'),
  ]);
  if (meta.auditHash) {
    const digest = await crypto.subtle.digest('SHA-256', auditBytes);
    const actualHash = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
    if (actualHash !== meta.auditHash) throw new Error(`Audit hash mismatch for ${meta.auditName}: resolver ${meta.auditHash}, fetched bytes ${actualHash}.`);
  }
  const glbFile = fileFactory(glbBytes, meta.glbName, meta.glbName.toLowerCase().endsWith('.gltf') ? 'model/gltf+json' : 'model/gltf-binary');
  const auditFile = fileFactory(auditBytes, meta.auditName, 'application/json');
  await loadAudit(auditFile);
  await loadGlb(glbFile);
  onStatus(`Loaded ${meta.objectId} LOD${meta.lod}: ${meta.glbName} + ${meta.auditName}.`);
  return { meta, glbFile, auditFile };
}

async function fetchJson(fetchImpl, endpoint, purpose) {
  const response = await request(fetchImpl, endpoint, purpose);
  let value;
  try { value = await response.json(); }
  catch { throw new Error(`${purpose} failed at ${endpoint}: expected JSON, got HTTP ${response.status} ${response.statusText}.`); }
  if (!response.ok) throw endpointError(purpose, endpoint, response, value?.error ?? JSON.stringify(value));
  return value;
}

async function fetchBytes(fetchImpl, endpoint, purpose) {
  const response = await request(fetchImpl, endpoint, purpose);
  if (!response.ok) {
    let body = '';
    try { body = (await response.text()).slice(0, 400); } catch {}
    throw endpointError(`load ${purpose}`, endpoint, response, body);
  }
  const expected = purpose === 'GLB' ? ['model/gltf-binary', 'model/gltf+json'] : ['application/json'];
  const type = (response.headers.get('content-type') ?? '').split(';')[0];
  if (!expected.includes(type)) throw new Error(`load ${purpose} from ${endpoint}: unexpected content type ${type || '(missing)'}.`);
  return await response.arrayBuffer();
}

async function request(fetchImpl, endpoint, purpose) {
  try { return await fetchImpl(endpoint); }
  catch (error) { throw new Error(`${purpose} request failed at ${endpoint}: ${error.message}`); }
}

function endpointError(purpose, endpoint, response, body) {
  return new Error(`${purpose} failed at ${endpoint}: HTTP ${response.status} ${response.statusText}${body ? ` — ${body}` : ''}`);
}
