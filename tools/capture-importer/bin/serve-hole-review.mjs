#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyntheticAudit } from '../review-ui/synthetic-fixture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const uiRoot = resolve(here, '../review-ui');
const helpPath = resolve(here, '../../../docs/capture-hole-review.md');
const repoRoot = resolve(here, '../../..');
let vendorRoot = resolve(here, '../node_modules/three');
try { await access(join(vendorRoot, 'build/three.module.js')); }
catch { vendorRoot = resolve(here, '../../../node_modules/three'); }
await access(join(vendorRoot, 'build/three.module.js'));

const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'], ['.json', 'application/json; charset=utf-8'],
  ['.glb', 'model/gltf-binary'], ['.gltf', 'model/gltf+json'], ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
]);
const SERVABLE = new Set(['.glb', '.gltf', '.json', '.png', '.jpg', '.jpeg']);

export function resolveBuildHash(root = repoRoot, run = execFileSync) {
  try {
    const hash = run('git', ['rev-parse', '--short=8', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().toLowerCase();
    return /^[0-9a-f]{8}$/.test(hash) ? hash : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function resolveBuildDirty(root = repoRoot, run = execFileSync) {
  try { return run('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().length > 0; }
  catch { return null; }
}

export function parseArgs(argv) {
  const result = { allowRoots: [], port: Number(process.env.PORT ?? 4177), lod: 1 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { result.help = true; continue; }
    if (!['--package', '--lod', '--glb', '--audit', '--allow-root', '--port', '--decision-dir', '--source-glb', '--height', '--source-forward', '--forward'].includes(arg)) throw new Error(`Unknown option: ${arg}`);
    if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error(`Missing value for ${arg}`);
    const value = argv[++i];
    if (arg === '--package') result.packagePath = value;
    else if (arg === '--glb') result.glbPath = value;
    else if (arg === '--audit') result.auditPath = value;
    else if (arg === '--allow-root') result.allowRoots.push(value);
    else if (arg === '--lod') result.lod = Number(value);
    else if (arg === '--port') result.port = Number(value);
    else if (arg === '--decision-dir') result.decisionDir = value;
    else if (arg === '--source-glb') result.sourceGlbPath = value;
    else if (arg === '--height') result.intendedHeightM = Number(value);
    else if (arg === '--source-forward') result.sourceForward = value;
    else if (arg === '--forward') result.targetForward = value;
  }
  if ((result.glbPath || result.sourceGlbPath) && !result.auditPath) throw new Error('--glb/--source-glb and --audit must be supplied together');
  if (result.auditPath && !result.glbPath && !result.sourceGlbPath) throw new Error('--audit requires --glb or --source-glb');
  if (result.glbPath && result.sourceGlbPath) throw new Error('Use either --glb or --source-glb');
  if (result.packagePath && result.glbPath) throw new Error('Use either --package or explicit --glb files, not both');
  if (result.sourceGlbPath && !result.auditPath) throw new Error('--source-glb requires --audit from a read-only source mesh audit');
  if (result.sourceGlbPath && !Number.isFinite(result.intendedHeightM)) throw new Error('--source-glb requires --height in metres');
  if (result.sourceGlbPath && !result.sourceForward) throw new Error('--source-glb requires explicit --source-forward; orientation is never guessed');
  if (!result.sourceGlbPath && (result.sourceForward || result.targetForward || result.intendedHeightM !== undefined)) throw new Error('--height/--source-forward/--forward require --source-glb');
  if (!(result.sourceForward ?? '+z').match(/^[+-][xz]$/) || !(result.targetForward ?? '-x').match(/^[+-][xz]$/)) throw new Error('source forward and target forward must be -x, +x, -z, or +z');
  if (result.sourceGlbPath && !(result.intendedHeightM > 0)) throw new Error('--height must be positive');
  if (!Number.isInteger(result.lod) || result.lod < 0 || result.lod > 3) throw new Error('--lod must be 0, 1, 2, or 3');
  if (!Number.isInteger(result.port) || result.port < 0 || result.port > 65535) throw new Error('--port must be 0–65535');
  return result;
}

export const HELP = `Usage:
  npm run review:holes -- [--package DIR] [--lod 0|1|2|3] [--source-glb FILE.glb --audit SOURCE-AUDIT.json --height METRES --source-forward AXIS --forward AXIS]
  npm run review:holes -- --glb FILE.glb --audit FILE.json
  npm run review:holes -- --source-glb FILE.glb --audit SOURCE-AUDIT.json --height 4 --source-forward +z --forward -x
  npm run review:holes -- --allow-root DIR [--port 4177]

Sleeper examples:
  npm run review:holes -- --package /home/rebroad/elsemesh-objects/sleeper-statue-4m --lod 1
  npm run review:holes -- --package /home/rebroad/elsemesh-objects/sleeper-statue-4m --lod 0
  blender --background --python tools/blender/audit_capture_mesh.py -- --input /home/rebroad/Downloads/sleeper_textured_mesh_glb.glb --height 4 --report /home/rebroad/elsemesh-objects/sleeper-source-review/source-audit.json --audit-only --include-boundary-points
  npm run review:holes -- --package /home/rebroad/elsemesh-objects/sleeper-statue-4m --lod 1 --source-glb /home/rebroad/Downloads/sleeper_textured_mesh_glb.glb --audit /home/rebroad/elsemesh-objects/sleeper-source-review/source-audit.json --height 4 --source-forward -x --forward -x

Only loopback is served. Package paths and URL-selected files must be inside
--allow-root; --package authorizes that exact package directory. Explicit
--glb/--audit files are individually allowlisted. URL forms:
  /?package=/allowed/package&lod=1 (or lod=source when configured)
  /?glb=/allowed/lod1.glb&audit=/allowed/lod1-audit.json
`;

export function defaultDecisionDir(env = process.env, home = homedir()) {
  const dataHome = env.XDG_DATA_HOME || join(home, '.local', 'share');
  return resolve(dataHome, 'elsemesh', 'capture-hole-review');
}

function inside(root, target) {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

async function real(path) { return realpath(resolve(path)); }

export async function makeConfig(options = {}) {
  const allowRoots = [];
  for (const root of options.allowRoots ?? []) allowRoots.push(await real(root));
  let packagePath = null;
  if (options.packagePath) {
    packagePath = await real(options.packagePath);
    const info = await stat(packagePath);
    if (!info.isDirectory()) throw new Error('--package must be a directory');
    if (!allowRoots.some(root => inside(root, packagePath))) allowRoots.push(packagePath);
  }
  const explicitFiles = new Map();
  if (options.glbPath || options.sourceGlbPath || options.auditPath) {
    const selectedGlbPath = options.sourceGlbPath ?? options.glbPath;
    if (!selectedGlbPath || !options.auditPath) throw new Error('--glb/source-glb and --audit must be paired');
    for (const [kind, path, extensions] of [
      ['glb', selectedGlbPath, new Set(['.glb', '.gltf'])],
      ['audit', options.auditPath, new Set(['.json'])],
    ]) {
      const target = await real(path);
      if (!extensions.has(extname(target).toLowerCase())) throw new Error(`--${kind} has an unsupported file extension`);
      if (!allowRoots.some(root => inside(root, target))) {
        // Explicit CLI files grant access only to these exact two files.
        explicitFiles.set(kind, target);
      }
      else explicitFiles.set(kind, target);
    }
  }
  let sourceGlbPath = null;
  if (options.sourceGlbPath) {
    sourceGlbPath = await real(options.sourceGlbPath);
    if (extname(sourceGlbPath).toLowerCase() !== '.glb') throw new Error('--source-glb must be a .glb file');
    explicitFiles.set('glb', sourceGlbPath);
  }
  const decisionDir = resolve(options.decisionDir ?? defaultDecisionDir());
  const sourceAuditPath = sourceGlbPath && options.auditPath ? await real(options.auditPath) : null;
  if (sourceAuditPath && extname(sourceAuditPath).toLowerCase() !== '.json') throw new Error('--audit must be a JSON file');
  return { allowRoots, explicitFiles, packagePath, sourceGlbPath, sourceAuditPath, intendedHeightM: options.intendedHeightM ?? null,
    sourceForward: options.sourceForward ?? '+z', targetForward: options.targetForward ?? '-x', decisionDir,
    lod: options.lod ?? 1, buildHash: resolveBuildHash(), buildDirty: resolveBuildDirty(), sessions: new Map(), decisionLocks: new Map() };
}


async function authorizedTarget(path, config, exactKind = null) {
  const target = await real(path);
  if (!SERVABLE.has(extname(target).toLowerCase())) throw new Error('file type is not served');
  if (exactKind && config.explicitFiles.get(exactKind) === target) return target;
  if (!config.allowRoots.some(root => inside(root, target))) throw new Error('path is outside the configured allowlist');
  return target;
}

async function resolvePackage(packagePath, lod, config) {
  if (lod === 'source') {
    if (!config.sourceGlbPath || !config.sourceAuditPath) throw new Error('Canonical source review is not configured on this server.');
    return resolveExplicit(config.sourceGlbPath, config.sourceAuditPath, null, config);
  }
  const root = await real(packagePath);
  if (!config.allowRoots.some(allowed => inside(allowed, root))) throw new Error('package path is outside the configured allowlist');
  const info = await stat(root);
  if (!info.isDirectory()) throw new Error('package path must be a directory');
  const manifestPath = join(root, 'object.json');
  const manifest = JSON.parse(await readFile(await authorizedTarget(manifestPath, config, 'manifest'), 'utf8'));
  if (!Array.isArray(manifest.lods)) throw new Error('package object.json has no LOD records');
  const lodRecord = manifest.lods.find(item => Number(item.level) === lod);
  if (!lodRecord?.file || typeof lodRecord.file !== 'string') throw new Error(`package has no LOD${lod} file`);
  if (isAbsolute(lodRecord.file)) throw new Error('manifest LOD path must be relative to the package');
  const glbPath = await authorizedTarget(resolve(root, lodRecord.file), config);
  if (!inside(root, glbPath)) throw new Error('manifest LOD path escapes the package directory');
  if (!['.glb', '.gltf'].includes(extname(glbPath).toLowerCase())) throw new Error('manifest LOD must be GLB or glTF');

  const auditPath = await findAudit(root, lod, config) ?? await embeddedAudit(root, lod, manifest, config);
  if (!auditPath) throw new Error(`no LOD${lod} audit JSON found in package QA files or object.json`);
  const auditBytes = Buffer.isBuffer(auditPath) ? auditPath : await readFile(auditPath);
  const audit = JSON.parse(auditBytes.toString('utf8'));
  validateAudit(audit);
  const sessionId = randomUUID();
  config.sessions.set(sessionId, { glbPath, auditBytes, auditName: Buffer.isBuffer(auditPath) ? `lod${lod}-embedded-audit.json` : basename(auditPath), objectId: manifest.id ?? manifest.title ?? basename(root), lod, scopeType: 'package', scopeKey: root });
  return sessionResponse(sessionId, config.sessions.get(sessionId), Boolean(config.sourceGlbPath));
}

async function findAudit(root, lod, config) {
  const names = [];
  const qa = join(root, 'qa');
  let dirs;
  try { dirs = await readdir(qa, { withFileTypes: true }); } catch { return null; }
  for (const entry of dirs) {
    const path = join(qa, entry.name);
    if (entry.isFile() && isAuditName(entry.name, lod)) names.push(path);
    if (!entry.isDirectory()) continue;
    let files = [];
    try { files = await readdir(path, { withFileTypes: true }); } catch { continue; }
    for (const file of files) if (file.isFile() && isAuditName(file.name, lod)) names.push(join(path, file.name));
  }
  names.sort((a, b) => auditRank(basename(b)) - auditRank(basename(a)) || b.localeCompare(a));
  for (const name of names) {
    try { const file = await authorizedTarget(name, config); if (inside(root, file)) return file; } catch { /* Skip symlink/out-of-package candidate. */ }
  }
  return null;
}
function isAuditName(name, lod) { return new RegExp(`^lod${lod}-audit(?:-[a-zA-Z0-9._-]+)?\\.json$`, 'i').test(name); }
function auditRank(name) {
  if (/final2\.json$/i.test(name)) return 50;
  if (/final\.json$/i.test(name)) return 40;
  if (/audit-v\d+\.json$/i.test(name)) return 30;
  if (/audit\.json$/i.test(name)) return 20;
  return 10;
}

async function embeddedAudit(root, lod, manifest, config) {
  const sourceAudit = manifest.source?.processingInput?.meshAudit;
  if (!sourceAudit) return null;
  validateAudit(sourceAudit);
  const selected = sourceAudit.objects.filter(object => new RegExp(`lod${lod}(?:\\D|$)`, 'i').test(object.object ?? ''));
  if (!selected.length) return null;
  const report = { ...sourceAudit, objects: selected };
  report.summary = { ...sourceAudit.summary, holeCount: selected.reduce((sum, object) => sum + (object.holes?.length ?? 0), 0), componentCount: selected.reduce((sum, object) => sum + (object.connectedComponents ?? 0), 0) };
  return Buffer.from(`${JSON.stringify(report, null, 2)}\n`);
}

async function resolveExplicit(glbPath, auditPath, lod, config) {
  const glb = await authorizedTarget(glbPath, config, 'glb');
  const audit = await authorizedTarget(auditPath, config, 'audit');
  if (!['.glb', '.gltf'].includes(extname(glb).toLowerCase())) throw new Error('--glb must be GLB or glTF');
  const auditBytes = await readFile(audit);
  const parsed = JSON.parse(auditBytes.toString('utf8')); validateAudit(parsed);
  const resolvedLod = lod ?? Number(basename(glb).match(/lod([0-3])/i)?.[1] ?? parsed.objects?.[0]?.object?.match(/lod([0-3])/i)?.[1] ?? config.lod);
  const sessionId = randomUUID();
  const sourceMode = !!config.sourceGlbPath && glb === config.sourceGlbPath;
  if(sourceMode&&(!parsed.sourceReview?.canonicalRegions||!parsed.sourceReview?.boundaryPointsIncluded||parsed.objects.some(object=>(object.holes??[]).some(hole=>!hole.canonicalSourceRegionId||!Array.isArray(hole.boundaryPointsM)))))throw new Error('Source review audit must contain canonicalSourceRegionId and ordered boundaryPointsM; run Blender audit with --include-boundary-points.');
  const sourceAssetHash=sourceMode?createHash('sha256').update(await readFile(glb)).digest('hex'):null;
  const objectId=sourceMode?`source:${basename(glb,extname(glb))}`:parsed.objectId ?? parsed.objects?.[0]?.object ?? basename(glb, extname(glb));
  const session = { glbPath: glb, auditBytes, auditName: basename(audit), objectId, lod: sourceMode ? 'source' : resolvedLod,
    scopeType: sourceMode ? 'source-glb' : 'explicit-files', scopeKey: sourceMode ? sourceAssetHash : `${glb}\0${audit}`, sourceAssetHash };
  if (sourceMode) Object.assign(session, { sourceMode: true, intendedHeightM: config.intendedHeightM, sourceForward: config.sourceForward, targetForward: config.targetForward });
  config.sessions.set(sessionId, session);
  return sessionResponse(sessionId, config.sessions.get(sessionId), Boolean(config.sourceGlbPath));
}

function validateAudit(audit) {
  if (audit?.protocol !== 'elsemesh.capture-mesh-audit/1' || !Array.isArray(audit.objects)) throw new Error('audit must use elsemesh.capture-mesh-audit/1');
}
function sessionResponse(id, session, sourceReviewAvailable = false) {
  const auditHash=createHash('sha256').update(session.auditBytes).digest('hex');
  return { sessionId: id, objectId: session.objectId, lod: session.lod, glbName: basename(session.glbPath), auditName: session.auditName, auditHash,
    holeCount: JSON.parse(session.auditBytes).objects.reduce((sum, item) => sum + (item.holes?.length ?? 0), 0), glbUrl: `/api/files/${id}/glb`, auditUrl: `/api/files/${id}/audit`, decisionsUrl: `/api/decisions/${id}`,
    sourceMode: session.sourceMode ?? false, sourceReviewAvailable, sourceAssetHash:session.sourceAssetHash??null, intendedHeightM: session.intendedHeightM ?? null, sourceForward: session.sourceForward ?? null, targetForward: session.targetForward ?? null };
}

function auditHash(bytes){return createHash('sha256').update(bytes).digest('hex');}
function decisionStorePath(config,session){
  const identity=JSON.stringify([session.scopeType,session.scopeKey,auditHash(session.auditBytes),session.objectId,String(session.lod)]);
  const key=createHash('sha256').update(identity).digest('hex');
  return join(config.decisionDir,`${key}.json`);
}
async function readDurableDecisions(config,session){
  const file=decisionStorePath(config,session),hash=auditHash(session.auditBytes);
  try{
    const data=JSON.parse(await readFile(file,'utf8'));
    if(data.protocol!=='elsemesh.capture-hole-review-store/1'||data.objectId!==session.objectId||data.auditHash!==hash||String(data.lod)!==String(session.lod)||!Array.isArray(data.decisions))throw new Error(`Decision file ${file} does not match this review identity.`);
    return data;
  }catch(error){if(error.code==='ENOENT')return{protocol:'elsemesh.capture-hole-review-store/1',objectId:session.objectId,auditHash:hash,lod:session.lod,decisions:[],savedAt:null};throw error;}
}
async function writeDurableDecisions(config,session,data){
  await mkdir(config.decisionDir,{recursive:true});
  const file=decisionStorePath(config,session),temporary=`${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary,`${JSON.stringify(data,null,2)}\n`,{mode:0o600});
  await rename(temporary,file);
}
async function mergeDurableDecisionFile(config,session,incoming,removed){
  const file=decisionStorePath(config,session),locks=config.decisionLocks??(config.decisionLocks=new Map()),previous=locks.get(file)??Promise.resolve();
  let release;const gate=new Promise(resolve=>{release=resolve;}),current=previous.then(()=>gate);locks.set(file,current);await previous;
  try{
    const stored=await readDurableDecisions(config,session),decisions=new Map(stored.decisions.map(item=>[item.holeId,item]));
    for(const id of removed)decisions.delete(id);
    for(const item of incoming)decisions.set(item.holeId,item);
    const next={protocol:'elsemesh.capture-hole-review-store/1',objectId:session.objectId,auditHash:auditHash(session.auditBytes),lod:session.lod,decisions:[...decisions.values()],savedAt:new Date().toISOString()};
    await writeDurableDecisions(config,session,next);return next;
  }finally{release();if(locks.get(file)===current)locks.delete(file);}
}
async function readJsonBody(request,maxBytes=2*1024*1024){
  const chunks=[];let total=0;
  for await(const chunk of request){total+=chunk.byteLength;if(total>maxBytes)throw new Error(`request body exceeds ${maxBytes} bytes`);chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new Error('request body must be valid JSON');}
}

export function createReviewServer(config) {
  return createServer(async (request, response) => {
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'POST') return send(response, 405, 'method not allowed', 'text/plain; charset=utf-8');
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.pathname.startsWith('/api/')) response.once('finish', () => console.log(`[hole-review] ${request.method} ${url.pathname} -> ${response.statusCode} ${response.holeReviewContentType ?? ''}`));
      if (url.pathname === '/api/config') return sendJson(response, 200, { configured: Boolean(config.packagePath || config.explicitFiles.size || config.sourceGlbPath), packagePath: config.packagePath, lod: config.lod, sourceMode: Boolean(config.sourceGlbPath && !config.packagePath), sourceReviewAvailable: Boolean(config.sourceGlbPath), allowRootCount: config.allowRoots.length });
      if (url.pathname === '/api/synthetic-fixture') return sendJson(response, 200, createSyntheticAudit());
      if (url.pathname === '/help') return send(response, 200, await readFile(helpPath), 'text/markdown; charset=utf-8');
      if (url.pathname === '/api/resolve') {
        const hasExplicitUrlSelection = ['glb', 'audit'].some(key => url.searchParams.has(key));
        const packagePath = url.searchParams.get('package') || (!hasExplicitUrlSelection ? config.packagePath : null);
        const useConfiguredExplicitFiles = !hasExplicitUrlSelection && !packagePath;
        const glbPath = url.searchParams.get('glb') || (useConfiguredExplicitFiles ? config.explicitFiles.get('glb') : null);
        const auditPath = url.searchParams.get('audit') || (useConfiguredExplicitFiles ? config.explicitFiles.get('audit') : null);
        const lodParameter = url.searchParams.get('lod');
        const lod = lodParameter === 'source' ? 'source' : Number(lodParameter ?? config.lod);
        if (lod !== 'source' && (!Number.isInteger(lod) || lod < 0 || lod > 3)) return sendJson(response, 400, { error: 'lod must be source, 0, 1, 2, or 3' });
        if (packagePath && (glbPath || auditPath)) return sendJson(response, 400, { error: 'choose a package or explicit glb/audit pair' });
        if (packagePath) return sendJson(response, 200, await resolvePackage(packagePath, lod, config));
        if (glbPath || auditPath) {
          if (!glbPath || !auditPath) return sendJson(response, 400, { error: 'glb and audit must be supplied together' });
          return sendJson(response, 200, await resolveExplicit(glbPath, auditPath, lodParameter === null ? null : lod, config));
        }
        if (config.sourceGlbPath && config.sourceAuditPath) return sendJson(response, 200, await resolveExplicit(config.sourceGlbPath, config.sourceAuditPath, null, config));
        return sendJson(response, 400, { error: 'No startup package or files configured. Enter an allowlisted package path or use file controls.' });
      }
      const decisionMatch=url.pathname.match(/^\/api\/decisions\/([0-9a-f-]{36})$/);
      if(decisionMatch){
        const session=config.sessions.get(decisionMatch[1]);
        if(!session)return sendJson(response,404,{error:'unknown or expired load session'});
        if(request.method==='GET'||request.method==='HEAD')return sendJson(response,200,await readDurableDecisions(config,session));
        const payload=await readJsonBody(request);
        if(payload.objectId!==session.objectId||payload.auditHash!==auditHash(session.auditBytes)||String(payload.lod)!==String(session.lod))return sendJson(response,409,{error:'decision identity does not match the loaded package/source, audit hash, object, or LOD'});
        const knownIds=new Set(JSON.parse(session.auditBytes).objects.flatMap(item=>(item.holes??[]).map(hole=>hole.id)));
        if(!Array.isArray(payload.decisions))return sendJson(response,400,{error:'decisions must be an array'});
        const seen=new Set();
        for(const decision of payload.decisions){
          if(!decision||typeof decision.holeId!=='string'||!knownIds.has(decision.holeId))return sendJson(response,400,{error:`unknown hole ID: ${decision?.holeId??'missing'}`});
          if(seen.has(decision.holeId))return sendJson(response,400,{error:`duplicate hole ID: ${decision.holeId}`});
          seen.add(decision.holeId);
        }
        const removed=payload.removedHoleIds??[];
        if(!Array.isArray(removed)||removed.some(id=>typeof id!=='string'||!knownIds.has(id)))return sendJson(response,400,{error:'removedHoleIds must contain only known hole IDs'});
        const removedSet=new Set(removed);
        if(removedSet.size!==removed.length)return sendJson(response,400,{error:'removedHoleIds contains duplicates'});
        const stored=await mergeDurableDecisionFile(config,session,payload.decisions,removedSet);
        return sendJson(response,200,{ok:true,decisionCount:stored.decisions.length,objectId:stored.objectId,auditHash:stored.auditHash,lod:stored.lod,decisions:stored.decisions});
      }
      const match = url.pathname.match(/^\/api\/files\/([0-9a-f-]{36})\/(glb|audit)$/);
      if (match) {
        const session = config.sessions.get(match[1]);
        if (!session) return sendJson(response, 404, { error: 'unknown or expired load session' });
        if (match[2] === 'audit') return send(response, 200, session.auditBytes, 'application/json; charset=utf-8');
        if (match[2] === 'glb') {
          const bytes = await readFile(await authorizedTarget(session.glbPath, config, 'glb'));
          return send(response, 200, bytes, MIME.get(extname(session.glbPath).toLowerCase()));
        }
      }
      if (url.pathname.startsWith('/api/')) return sendJson(response, 404, { error: 'unknown API endpoint' });
      if (url.pathname === '/favicon.ico') return send(response, 204, '', 'image/x-icon');
      const isVendor = url.pathname.startsWith('/vendor/three/');
      const root = isVendor ? vendorRoot : uiRoot;
      let requestPath;
      try { requestPath = decodeURIComponent(isVendor ? url.pathname.slice('/vendor/three/'.length) : url.pathname.replace(/^\/+/, '')); }
      catch { return send(response, 400, 'bad path encoding', 'text/plain; charset=utf-8'); }
      const file = resolve(root, requestPath || 'index.html');
      if (!inside(root, file)) return send(response, 403, 'forbidden', 'text/plain; charset=utf-8');
      const info = await stat(file);
      if (!info.isFile()) return send(response, 404, 'not found', 'text/plain; charset=utf-8');
      const type = MIME.get(extname(file).toLowerCase()) ?? 'application/octet-stream';
      if (!isVendor && (requestPath || 'index.html') === 'index.html') {
        const buildHash = /^[0-9a-f]{8}$/.test(config.buildHash ?? '') ? config.buildHash : 'unknown';
        const dirtyNote = config.buildDirty === true ? ' (tracked working tree modified)' : config.buildDirty === false ? ' (clean tracked working tree)' : ' (working tree state unknown)';
        const html = (await readFile(file, 'utf8')).replaceAll('__ELSEMESH_BUILD_HASH__', buildHash).replaceAll('__ELSEMESH_BUILD_STATE__', dirtyNote);
        return send(response, 200, request.method === 'HEAD' ? '' : html, type);
      }
      response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'cross-origin-resource-policy': 'same-origin' });
      if (request.method === 'HEAD') return response.end();
      return createReadStream(file).pipe(response);
    } catch (error) {
      return sendJson(response, error.message.includes('allowlist') || error.message.includes('escapes') ? 403 : 400, { error: error.message });
    }
  });
}

function send(response, code, body, type) {
  response.holeReviewContentType = type;
  response.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin' });
  return response.end(body);
}
function sendJson(response, code, value) { return send(response, code, JSON.stringify(value), 'application/json; charset=utf-8'); }

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) { console.log(HELP); return; }
  const config = await makeConfig(options);
  const server = createReviewServer(config);
  server.listen(options.port, '127.0.0.1', () => {
    const address = server.address();
    console.log(`Capture Hole Review: http://127.0.0.1:${address.port}/`);
    console.log('Bound to loopback. Only configured package/files and allow-root paths can be read.');
    console.log(`Durable local decisions: ${config.decisionDir}`);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`error: ${error.message}`); process.exitCode = 1; });
}
