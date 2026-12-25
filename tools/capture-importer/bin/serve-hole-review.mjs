#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { access, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const uiRoot = resolve(here, '../review-ui');
let vendorRoot = resolve(here, '../node_modules/three');
try { await access(join(vendorRoot, 'build/three.module.js')); }
catch { vendorRoot = resolve(here, '../../../node_modules/three'); }
await access(join(vendorRoot, 'build/three.module.js'));
const port = Number(process.env.PORT ?? 4177);

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const isVendor = url.pathname.startsWith('/vendor/three/');
    const root = isVendor ? vendorRoot : uiRoot;
    const requestPath = isVendor ? url.pathname.slice('/vendor/three/'.length) : url.pathname.replace(/^\/+/, '');
    const relative = normalize(requestPath || 'index.html');
    const file = resolve(root, relative);
    if (file !== root && !file.startsWith(root + sep)) {
      response.writeHead(403).end('forbidden');
      return;
    }
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file');
    const type = extname(file) === '.js' ? 'text/javascript; charset=utf-8' : extname(file) === '.css' ? 'text/css; charset=utf-8' : extname(file) === '.json' ? 'application/json' : extname(file) === '.glb' ? 'model/gltf-binary' : 'text/html; charset=utf-8';
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'cross-origin-resource-policy': 'same-origin' });
    createReadStream(file).pipe(response);
  } catch {
    response.writeHead(404).end('not found');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Capture Hole Review: http://127.0.0.1:${port}/`);
  console.log('Only loopback is bound. Files are selected locally in the browser.');
});
