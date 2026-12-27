import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReviewServer, makeConfig, parseArgs, resolveBuildDirty, resolveBuildHash } from '../bin/serve-hole-review.mjs';
import { createSyntheticAudit } from '../review-ui/synthetic-fixture.mjs';

const audit = {
  protocol: 'elsemesh.capture-mesh-audit/1', intendedHeightM: 4,
  summary: { holeCount: 1 }, objects: [{ object: 'fixture-lod1', holes: [{ id: 'fixture-hole-1' }] }],
};

async function fixture(t, options = {}) {
  const base = await mkdtemp(join(tmpdir(), 'elsemesh-review-'));
  const packageDir = join(base, 'pkg');
  await mkdir(join(packageDir, 'models'), { recursive: true });
  await mkdir(join(packageDir, 'qa', 'run'), { recursive: true });
  await writeFile(join(packageDir, 'object.json'), JSON.stringify({ id: 'fixture-object', lods: [
    { level: 0, file: 'models/lod0.glb' }, { level: 1, file: 'models/lod1.glb' },
  ] }));
  await writeFile(join(packageDir, 'models/lod0.glb'), Buffer.from('LOD0-GLB'));
  await writeFile(join(packageDir, 'models/lod1.glb'), Buffer.from('LOD1-GLB'));
  await writeFile(join(packageDir, 'qa/run/lod0-audit-final.json'), JSON.stringify({ ...audit, objects: [{ ...audit.objects[0], object: 'fixture-lod0' }] }));
  await writeFile(join(packageDir, 'qa/run/lod1-audit.json'), JSON.stringify({ ...audit, objects: [{ object: 'older-audit', holes: [] }] }));
  await writeFile(join(packageDir, 'qa/run/lod1-audit-final.json'), JSON.stringify(audit));
  const decisionDir=options.decisionDir??join(base,'decision-store');
  const config = await makeConfig({ packagePath: packageDir, lod: 1, decisionDir });
  const server = createReviewServer(config);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(base, { recursive: true, force: true }); });
  return { base, packageDir, decisionDir, url, server };
}

test('CLI parses package, LOD and allow-root and rejects incomplete explicit files', () => {
  assert.deepEqual(parseArgs(['--package', '/tmp/pkg', '--lod', '0', '--allow-root', '/tmp']), {
    allowRoots: ['/tmp'], port: 4177, lod: 0, packagePath: '/tmp/pkg',
  });
  assert.throws(() => parseArgs(['--glb', 'one.glb']), /must be supplied together/);
  assert.deepEqual(parseArgs(['--source-glb','raw.glb','--audit','source-audit.json','--height','4','--source-forward','-x','--forward','-x']).sourceForward,'-x');
  assert.equal(parseArgs(['--package','pkg','--source-glb','raw.glb','--audit','source-audit.json','--height','4','--source-forward','-x']).packagePath,'pkg','package and source review share one server');
  assert.throws(() => parseArgs(['--source-glb','raw.glb','--audit','source-audit.json','--height','4']), /explicit --source-forward/);
  assert.throws(() => parseArgs(['--lod', '4']), /--lod must be/);
});

test('build hash is an eight-character Git HEAD value with an explicit unknown fallback', () => {
  assert.match(resolveBuildHash(), /^[0-9a-f]{8}$/);
  assert.equal(resolveBuildHash('/no-such-repository', () => { throw new Error('git unavailable'); }), 'unknown');
  assert.equal(resolveBuildHash('/repo', () => 'not-a-commit\n'), 'unknown');
  assert.equal(resolveBuildDirty('/repo', () => { throw new Error('git unavailable'); }), null);
});

test('served review title tooltip uses the server Git HEAD without visible header hash', async t => {
  const { url } = await fixture(t);
  const response = await fetch(`${url}/`);
  assert.equal(response.status, 200);
  const html = await response.text();
  const hash = resolveBuildHash();
  const dirty = resolveBuildDirty();
  const state = dirty === true ? ' (tracked working tree modified)' : dirty === false ? ' (clean tracked working tree)' : ' (working tree state unknown)';
  assert.ok(html.includes(`<strong id="reviewTitle" title="Served source commit: ${hash}${state}">Capture Hole Review</strong>`));
  assert.doesNotMatch(html, /build-stamp|build [0-9a-f]{8}/, 'the hash is tooltip-only, not visible in the header');
  assert.doesNotMatch(html, /__ELSEMESH_BUILD_(?:HASH|STATE|MARKER)__/);
});

test('served title uses unknown instead of an invalid build hash', async t => {
  const server = createReviewServer({ allowRoots: [], explicitFiles: new Map(), packagePath: null, lod: 1, buildHash: 'invalid', buildDirty: null, sessions: new Map() });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); });
  const html = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();
  assert.ok(html.includes('title="Served source commit: unknown (working tree state unknown)"'));
  assert.doesNotMatch(html, /build-stamp|build unknown/);
});

test('package resolution selects manifest LOD and serves only its GLB and matching audit with MIME types', async t => {
  const { url } = await fixture(t);
  const config = await (await fetch(`${url}/api/config`)).json();
  assert.equal(config.configured, true); assert.equal(config.lod, 1);
  const resolved = await fetch(`${url}/api/resolve`);
  assert.equal(resolved.status, 200);
  const meta = await resolved.json();
  assert.equal(meta.objectId, 'fixture-object'); assert.equal(meta.lod, 1); assert.equal(meta.holeCount, 1); assert.equal(meta.auditName, 'lod1-audit-final.json');
  const glb = await fetch(`${url}${meta.glbUrl}`), auditResponse = await fetch(`${url}${meta.auditUrl}`);
  assert.equal(glb.headers.get('content-type'), 'model/gltf-binary');
  assert.equal(Buffer.from(await glb.arrayBuffer()).toString(), 'LOD1-GLB');
  assert.match(auditResponse.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(await auditResponse.json(), audit);
  const { createHash } = await import('node:crypto');
  assert.equal(meta.auditHash, createHash('sha256').update(Buffer.from(JSON.stringify(audit))).digest('hex'));
});

test('durable decisions migrate across server ports/origins and keep all 44 recovered reviews', async t => {
  const base=await mkdtemp(join(tmpdir(),'elsemesh-review-durable-')),packageDir=join(base,'pkg'),decisionDir=join(base,'durable');
  await mkdir(join(packageDir,'models'),{recursive:true});await mkdir(join(packageDir,'qa'),{recursive:true});
  const holes=Array.from({length:48},(_,index)=>({id:`hole-${String(index+1).padStart(4,'0')}`}));
  const report={...audit,summary:{holeCount:48},objects:[{object:'fixture-lod1',holes}]};
  await writeFile(join(packageDir,'object.json'),JSON.stringify({id:'sleeper-source',lods:[{level:1,file:'models/lod1.glb'}]}));
  await writeFile(join(packageDir,'models/lod1.glb'),'LOD1-GLB');
  await writeFile(join(packageDir,'qa','lod1-audit-final.json'),JSON.stringify(report));
  let first=createReviewServer(await makeConfig({packagePath:packageDir,lod:1,decisionDir}));
  await new Promise(resolve=>first.listen(0,'127.0.0.1',resolve));
  const firstUrl=`http://127.0.0.1:${first.address().port}`,firstMeta=await(await fetch(`${firstUrl}/api/resolve`)).json();
  const migrated=holes.slice(0,44).map(hole=>({holeId:hole.id,action:'leave',genuineVoid:'yes',continuousSurface:'no',confidence:'high',note:'recovered browser decision'}));
  const write=await fetch(`${firstUrl}${firstMeta.decisionsUrl}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({objectId:firstMeta.objectId,auditHash:firstMeta.auditHash,lod:firstMeta.lod,decisions:migrated})});
  assert.equal(write.status,200);assert.equal((await write.json()).decisionCount,44);
  await new Promise(resolve=>first.close(resolve));
  const second=createReviewServer(await makeConfig({packagePath:packageDir,lod:1,decisionDir}));
  await new Promise(resolve=>second.listen(0,'127.0.0.1',resolve));
  const secondUrl=`http://127.0.0.1:${second.address().port}`,secondMeta=await(await fetch(`${secondUrl}/api/resolve`)).json();
  const restored=await(await fetch(`${secondUrl}${secondMeta.decisionsUrl}`)).json();
  assert.notEqual(firstUrl,secondUrl,'the browser origin/port changed');
  assert.equal(secondMeta.auditHash,firstMeta.auditHash);assert.equal(restored.decisions.length,44);
  assert.equal(restored.decisions[0].note,'recovered browser decision');
  const post=async(decisions,removedHoleIds=[])=>fetch(`${secondUrl}${secondMeta.decisionsUrl}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({objectId:secondMeta.objectId,auditHash:secondMeta.auditHash,lod:secondMeta.lod,decisions,removedHoleIds})});
  assert.equal((await(await post([{holeId:'hole-0045',action:'leave'}])).json()).decisionCount,45,'a stale second-port client adds without replacing recovered records');
  await Promise.all([post([{holeId:'hole-0046',action:'leave'}]),post([{holeId:'hole-0047',action:'leave'}])]);
  const afterConcurrent=await(await fetch(`${secondUrl}${secondMeta.decisionsUrl}`)).json();assert.equal(afterConcurrent.decisions.length,47,'concurrent ports merge new hole decisions');
  const afterReset=await post([{holeId:'hole-0045',action:'leave'}],['hole-0001']);
  const resetState=await afterReset.json();assert.equal(resetState.decisionCount,46);assert.ok(!resetState.decisions.some(item=>item.holeId==='hole-0001'),'explicit reset removes only its selected record');
  t.after(async()=>{await new Promise(resolve=>second.close(resolve));await rm(base,{recursive:true,force:true});});
});

test('source GLB resolver requires and serves canonical source audit regions without package writes', async t => {
  const base=await mkdtemp(join(tmpdir(),'elsemesh-review-source-')),glbPath=join(base,'raw.glb'),auditPath=join(base,'source-audit.json'),decisionDir=join(base,'decisions');
  await writeFile(glbPath,Buffer.from('RAW-SOURCE-GLB'));
  await writeFile(auditPath,JSON.stringify({protocol:'elsemesh.capture-mesh-audit/1',intendedHeightM:4,sourceReview:{canonicalRegions:true,boundaryPointsIncluded:true},summary:{holeCount:1},objects:[{object:'raw-source',holes:[{id:'raw-source-hole-0001',canonicalSourceRegionId:'source-region-sha256:abc',locationM:[0,0,2],boundaryPointsM:[[0,0,1],[1,0,1],[0,0,2]]}]}]}));
  const server=createReviewServer(await makeConfig({sourceGlbPath:glbPath,auditPath,intendedHeightM:4,sourceForward:'-x',targetForward:'-x',decisionDir}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
  const url=`http://127.0.0.1:${server.address().port}`,response=await fetch(`${url}/api/resolve`),meta=await response.json();
  assert.equal(response.status,200);assert.equal(meta.sourceMode,true);assert.equal(meta.objectId,'source:raw');assert.equal(meta.lod,'source');assert.equal(meta.intendedHeightM,4);assert.match(meta.sourceAssetHash,/^[a-f0-9]{64}$/);
  assert.equal(Buffer.from(await(await fetch(`${url}${meta.glbUrl}`)).arrayBuffer()).toString(),'RAW-SOURCE-GLB');
  const stored=await(await fetch(`${url}${meta.decisionsUrl}`)).json();assert.equal(stored.decisions.length,0);assert.equal(stored.lod,'source');
});

test('one package server resolves Source (raw GLB) and LODs through the same selector', async t => {
  const { url, packageDir, base } = await fixture(t);
  const glbPath=join(base,'raw.glb'),auditPath=join(base,'source-audit.json');
  const original=Buffer.from('RAW-SOURCE-GLB');
  await writeFile(glbPath,original);
  await writeFile(auditPath,JSON.stringify({protocol:'elsemesh.capture-mesh-audit/1',intendedHeightM:4,sourceReview:{canonicalRegions:true,boundaryPointsIncluded:true},summary:{holeCount:1},objects:[{object:'raw-source',holes:[{id:'raw-source-hole-0001',canonicalSourceRegionId:'source-region-sha256:abc',locationM:[0,0,2],boundaryPointsM:[[0,0,1],[1,0,1],[0,0,2]]}]}]}));
  const config=await makeConfig({packagePath:packageDir,sourceGlbPath:glbPath,auditPath,intendedHeightM:4,sourceForward:'-x',targetForward:'-x',decisionDir:join(base,'decisions')});
  const server=createReviewServer(config);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
  const unifiedUrl=`http://127.0.0.1:${server.address().port}`;
  const defaultResponse=await fetch(`${unifiedUrl}/api/resolve`),defaultMeta=await defaultResponse.json();
  assert.equal(defaultResponse.status,200);assert.equal(defaultMeta.lod,1);assert.equal(defaultMeta.sourceReviewAvailable,true,'startup default remains the configured package LOD');
  const root=`${unifiedUrl}/api/resolve?${new URLSearchParams({package:packageDir,lod:'1'})}`;
  const lodResponse=await fetch(root),lodMeta=await lodResponse.json();
  assert.equal(lodResponse.status,200);assert.equal(lodMeta.lod,1);assert.equal(lodMeta.objectId,'fixture-object');assert.equal(lodMeta.sourceReviewAvailable,true,JSON.stringify(lodMeta));
  const sourceResponse=await fetch(`${unifiedUrl}/api/resolve?${new URLSearchParams({package:packageDir,lod:'source'})}`),sourceMeta=await sourceResponse.json();
  assert.equal(sourceResponse.status,200);assert.equal(sourceMeta.sourceMode,true);assert.equal(sourceMeta.sourceReviewAvailable,true);assert.equal(sourceMeta.lod,'source');assert.equal(sourceMeta.objectId,'source:raw');assert.equal(sourceMeta.intendedHeightM,4);
  assert.match(sourceMeta.sourceAssetHash,/^[a-f0-9]{64}$/);
  assert.equal(Buffer.from(await(await fetch(`${unifiedUrl}${sourceMeta.glbUrl}`)).arrayBuffer()).toString(),'RAW-SOURCE-GLB');
  const sourceDecisions=await(await fetch(`${unifiedUrl}${sourceMeta.decisionsUrl}`)).json();assert.equal(sourceDecisions.lod,'source');assert.equal(sourceDecisions.decisions.length,0);
  const sourceDefaultResponse=await fetch(`${unifiedUrl}/api/resolve?lod=source`),sourceDefaultMeta=await sourceDefaultResponse.json();
  assert.equal(sourceDefaultResponse.status,200);assert.equal(sourceDefaultMeta.sourceMode,true);assert.equal(sourceDefaultMeta.lod,'source');
  assert.deepEqual(await readFile(glbPath),original,'source GLB remains byte-for-byte unchanged');
});

test('URL-selected package and explicit files are allowlist checked against traversal', async t => {
  const { url, packageDir, base } = await fixture(t);
  const packageQuery = new URLSearchParams({ package: packageDir, lod: '0' });
  const selected = await (await fetch(`${url}/api/resolve?${packageQuery}`)).json();
  assert.equal(selected.lod, 0);
  const outsideGlb = join(base, 'outside.glb'); const outsideAudit = join(base, 'outside.json');
  await writeFile(outsideGlb, 'NO'); await writeFile(outsideAudit, JSON.stringify(audit));
  const rejected = await fetch(`${url}/api/resolve?${new URLSearchParams({ glb: outsideGlb, audit: outsideAudit })}`);
  assert.equal(rejected.status, 403);
  const escapedPackage = await fetch(`${url}/api/resolve?${new URLSearchParams({ package: join(packageDir, '..'), lod: '1' })}`);
  assert.equal(escapedPackage.status, 403);
});

test('explicit file arguments and URL explicit-file selection serve safe GLTF and JSON', async t => {
  const base = await mkdtemp(join(tmpdir(), 'elsemesh-review-explicit-'));
  const gltfPath = join(base, 'lod0.gltf'), auditPath = join(base, 'mesh.json');
  await writeFile(gltfPath, '{"asset":{"version":"2.0"},"scenes":[{"nodes":[]}],"scene":0}');
  await writeFile(auditPath, JSON.stringify(audit));
  const config = await makeConfig({ glbPath: gltfPath, auditPath });
  const server = createReviewServer(config); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(base, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${url}/api/resolve?${new URLSearchParams({ glb: gltfPath, audit: auditPath })}`);
  const meta = await response.json(); assert.equal(response.status, 200); assert.equal(meta.lod, 0);
  const gltf = await fetch(`${url}${meta.glbUrl}`);
  assert.equal(gltf.headers.get('content-type'), 'model/gltf+json');
  assert.match(await gltf.text(), /"version":"2.0"/);
});

test('built-in synthetic fixture is self-contained and contains review findings', () => {
  const fixture = createSyntheticAudit();
  assert.equal(fixture.protocol, 'elsemesh.capture-mesh-audit/1');
  assert.equal(fixture.objects[0].holes.length, 3);
  assert.equal(fixture.objects[0].holes[1].action, 'leave');
});

test('synthetic fixture endpoint returns valid load data and help route is available', async t => {
  const { url } = await fixture(t);
  const response = await fetch(`${url}/api/synthetic-fixture`);
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /^application\/json/);
  const data = await response.json(); assert.equal(data.protocol, 'elsemesh.capture-mesh-audit/1'); assert.equal(data.objects[0].holes.length, 3);
  const help = await fetch(`${url}/help`); assert.equal(help.status, 200); assert.match(help.headers.get('content-type'), /^text\/markdown/);
});

test('page exposes stable labelled file and package controls plus URL startup support', async () => {
  const html = await readFile(new URL('../review-ui/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../review-ui/app.js', import.meta.url), 'utf8');
  for (const id of ['loadPackageButton', 'reloadPackageButton', 'syntheticFixtureButton', 'glbInput', 'auditInput', 'loadedMeta', 'loadError']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /Load GLB\s*<input id="glbInput" type="file"/);
  assert.match(html, /Load audit JSON\s*<input id="auditInput" type="file"/);
  assert.match(html, /"three\/":"\/vendor\/three\//);
  assert.match(html, /id="emptyState"/); assert.match(html, /id="pairHelp"/); assert.match(html, /href="\/help"/);
  assert.match(html, /<strong id="reviewTitle" title="Served source commit: __ELSEMESH_BUILD_HASH____ELSEMESH_BUILD_STATE__">Capture Hole Review<\/strong>/);
  assert.doesNotMatch(html, /build-stamp|build __ELSEMESH_BUILD_HASH__/);
  assert.match(html, /data-camera="balcony"[^>]+disabled/); assert.match(html, /id="action" disabled/); assert.match(html, /id="clipHeight"[^>]+disabled/);
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  for (const match of app.matchAll(/\$\('([^']+)'\)/g)) assert.ok(ids.has(match[1]), `app references missing element #${match[1]}`);
  assert.match(app, /new URL\(location\.href\)/); assert.match(app, /loadFromServer\(selection\)/);
});
