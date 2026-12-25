#!/usr/bin/env node
/**
 * ElseMesh capture importer.
 *
 * Converts a static real-world capture GLB (for example a Luma textured-mesh
 * export) into a normalised placeable-object package:
 *
 *   <out>/object.json
 *   <out>/README.md
 *   <out>/models/lod0.glb ... lod3.glb
 *
 * LODs are ordinary distance/perceived-size LODs. There is deliberately no
 * "portal view" asset class: a portal is a view into another world, so the
 * same LOD selection applies, based on perceived/projected size through the
 * portal aperture and render target just as in-world.
 *
 * The importer does not sign, publish or modify an ElseMesh world. It emits
 * hash-identified assets and a draft catalogue manifest for owner review.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import {
  cloneDocument,
  dedup,
  prune,
  simplify,
  textureCompress,
  weld,
} from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { deriveDefaultThresholds, deriveQualityTargets } from './quality-targets.mjs';
import { validateHoleDecisions } from './hole-decisions.mjs';

const HELP = `Usage:
  elsemesh-capture-import INPUT.glb --out DIR [options]

Required:
  --out DIR                 Output package directory
  --height METRES           Real total height incl. plinth/base (or use --scale)

Options:
  --scale FACTOR            Scale factor instead of --height
  --id ID                   Stable object ID (default: elsemesh-object:<slug>)
  --title TITLE             Human title (default: input filename)
  --forward -x|+x|-z|+z     Local forward direction metadata (default: -z)
  --source-url URL          Capture/source URL for provenance
  --source-original FILE    Original capture when INPUT is an atlas-rebaked intermediate
  --mesh-audit-report FILE  Versioned capture mesh audit/repair JSON to embed
  --hole-decisions FILE    Reviewed decisions JSON bound to the exact audit hash
  --force-stale-hole-decisions  Force a stale review hash and record a warning
  --creator NAME            Capture creator for provenance
  --rights-status STATUS    Rights status (default: unconfirmed)
  --rights-note TEXT        Rights/licence note
  --collision MODE          auto | compound-statue | none (default: auto)
  --lod-triangles LIST      Target triangles (human defaults: 75000,22500,8000; scales with --height)
  --texture-caps LIST       Max texture dimension per LOD (human defaults: 2048,1024,512; scales with --height)
  --jpeg-quality LIST       JPEG quality per LOD (default: 92,88,84)
  --simplify-errors LIST    Meshoptimizer error limits (default: 0.005,0.02,0.05)
  --thresholds LIST         maxScreenFraction for lod1.. (default: 0.45,0.07)
  --single-sided            Keep source material sidedness (default: double-sided)
  --force                   Replace output directory if it exists
  --help                    Show this help

Example (Sleeper high-poly export on Debian):
  node bin/elsemesh-capture-import.mjs ~/Downloads/sleeper_textured_mesh_glb.glb \\
    --out ~/elsemesh-objects/sleeper-statue \\
    --id elsemesh-object:sleeper-statue \\
    --title "Sleeper statue" \\
    --height 1.8 \\
    --forward -x \\
    --collision compound-statue \\
    --source-url "https://lumalabs.ai/capture/185de1cb-80ed-43b8-ae5f-17804b45f452?mode=sparkles"
`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      args._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (['force', 'single-sided', 'help', 'force-stale-hole-decisions'].includes(key)) {
      args[key] = true;
    } else {
      if (i + 1 >= argv.length) throw new Error(`Missing value for --${key}`);
      args[key] = argv[++i];
    }
  }
  return args;
}

function numberList(value, fallback, name) {
  const list = (value ?? fallback).split(',').map((part) => Number(part.trim()));
  if (!list.length || list.some((n) => !Number.isFinite(n) || n <= 0)) {
    throw new Error(`--${name} must be a comma-separated list of positive numbers`);
  }
  return list;
}

function slugify(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'capture-object';
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function documentStats(document) {
  let triangles = 0;
  let vertices = 0;
  let primitives = 0;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      primitives += 1;
      const position = primitive.getAttribute('POSITION');
      if (!position) continue;
      vertices += position.getCount();
      const indices = primitive.getIndices();
      triangles += (indices ? indices.getCount() : position.getCount()) / 3;
      const array = position.getArray();
      for (let i = 0; i < array.length; i += 3) {
        for (let axis = 0; axis < 3; axis += 1) {
          min[axis] = Math.min(min[axis], array[i + axis]);
          max[axis] = Math.max(max[axis], array[i + axis]);
        }
      }
    }
  }
  return {
    triangles: Math.round(triangles),
    vertices,
    primitives,
    materials: document.getRoot().listMaterials().length,
    textures: document.getRoot().listTextures().length,
    bounds: { min, max, size: max.map((v, i) => v - min[i]) },
  };
}

function hasNodeTransforms(document) {
  return document.getRoot().listNodes().some((node) => {
    const t = node.getTranslation();
    const r = node.getRotation();
    const s = node.getScale();
    return t.some((v) => v !== 0)
      || r[0] !== 0 || r[1] !== 0 || r[2] !== 0 || r[3] !== 1
      || s.some((v) => v !== 1);
  });
}

function collisionFor(mode, size) {
  const [width, height, depth] = size;
  if (mode === 'none') return { status: 'none', shape: 'none', walkable: true, solid: false, boxes: [] };
  if (mode === 'compound-statue') {
    return {
      status: 'provisional-visual-estimate-review-in-blender',
      shape: 'compound-boxes',
      walkable: false,
      solid: true,
      boxes: [
        {
          label: 'plinth',
          center: [round(width * 0.02), round(height * 0.042), 0],
          halfExtents: [round(width * 0.45), round(height * 0.042), round(depth * 0.45)],
        },
        {
          label: 'figure-and-chair',
          center: [round(-width * 0.02), round(height * 0.528), 0],
          halfExtents: [round(width * 0.41), round(height * 0.472), round(depth * 0.39)],
        },
      ],
    };
  }
  if (mode !== 'auto') throw new Error('--collision must be auto, compound-statue or none');
  return {
    status: 'provisional-single-box-review-in-blender',
    shape: 'box',
    walkable: false,
    solid: true,
    boxes: [{
      label: 'object',
      center: [0, round(height / 2), 0],
      halfExtents: [round(width * 0.42), round(height / 2), round(depth * 0.42)],
    }],
  };
}

function round(value) {
  return Math.round(value * 10000) / 10000;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args._.length !== 1) {
    console.log(HELP);
    if (!args.help) process.exitCode = 2;
    return;
  }

  const inputPath = resolve(args._[0].replace(/^~(?=\/)/, process.env.HOME ?? '~'));
  if (!existsSync(inputPath)) throw new Error(`Input does not exist: ${inputPath}`);
  if (!args.out) throw new Error('--out is required');
  if (!args.height && !args.scale) throw new Error('Give --height (preferred) or --scale');
  if (args.height && args.scale) throw new Error('Give only one of --height and --scale');

  const outDir = resolve(args.out.replace(/^~(?=\/)/, process.env.HOME ?? '~'));
  if (existsSync(outDir) && !args.force) throw new Error(`Output exists: ${outDir} (use --force to replace it)`);
  if (args['force-stale-hole-decisions'] && !args['hole-decisions']) throw new Error('--force-stale-hole-decisions requires --hole-decisions');

  const scaledQualityTargets = deriveQualityTargets(args.height ?? 1.8);
  const lodTargets = numberList(args['lod-triangles'] ?? scaledQualityTargets.lodTriangles.join(','), '75000,22500,8000', 'lod-triangles');
  const textureCaps = numberList(args['texture-caps'] ?? scaledQualityTargets.textureCaps.join(','), '2048,1024,512', 'texture-caps');
  const jpegQuality = numberList(args['jpeg-quality'] ?? [92, 88, 84, 82].slice(0, lodTargets.length).join(','), '92,88,84', 'jpeg-quality');
  const simplifyErrors = numberList(args['simplify-errors'] ?? [0.005, 0.02, 0.05, 0.08].slice(0, lodTargets.length).join(','), '0.005,0.02,0.05', 'simplify-errors');
  const thresholds = numberList(args.thresholds ?? deriveDefaultThresholds(lodTargets.length).join(','), '0.45,0.07', 'thresholds');
  const lodCount = lodTargets.length;
  for (const [name, list] of Object.entries({ textureCaps, jpegQuality, simplifyErrors })) {
    if (list.length !== lodCount) throw new Error(`${name} must have ${lodCount} entries to match --lod-triangles`);
  }
  if (thresholds.length < lodCount - 1) throw new Error(`--thresholds needs at least ${lodCount - 1} entries`);

  const inputBytes = await readFile(inputPath);
  const inputStat = await stat(inputPath);
  const io = new NodeIO();
  const source = await io.read(inputPath);
  const sourceStats = documentStats(source);
  if (!sourceStats.triangles) throw new Error('Input contains no triangles');
  const meshAudit = args['mesh-audit-report'] ? JSON.parse(await readFile(resolve(args['mesh-audit-report']), 'utf8')) : null;
  if (meshAudit) validateMeshAuditReport(meshAudit);
  if (args['hole-decisions'] && !args['mesh-audit-report']) throw new Error('--hole-decisions requires --mesh-audit-report');
  const holeDecisionsBytes = args['hole-decisions'] ? await readFile(resolve(args['hole-decisions'])) : null;
  const holeDecisions = holeDecisionsBytes ? JSON.parse(holeDecisionsBytes) : null;
  const title = args.title ?? basename(inputPath).replace(/\.[^.]+$/, '');
  const objectId = args.id ?? `elsemesh-object:${slugify(title)}`;
  const decisionCheck = holeDecisions ? validateHoleDecisions({
    audit: meshAudit,
    auditBytes: await readFile(resolve(args['mesh-audit-report'])),
    decisions: holeDecisions,
    objectId,
    forceStale: args['force-stale-hole-decisions'] === true,
  }) : null;
  if (decisionCheck && !decisionCheck.applicable) throw new Error(`Hole decisions rejected: ${decisionCheck.errors.join('; ')}`);
  if (holeDecisions?.decisions.some(decision => ['patch', 'occluder', 'bottom-cap'].includes(decision.action))) {
    throw new Error('Hole decisions contain geometry-changing actions, but deterministic per-hole application is not implemented. No geometry was changed; use leave/unsure decisions until an audited per-hole applier is available.');
  }
  if (source.getRoot().listAnimations().length || source.getRoot().listSkins().length) {
    throw new Error('Animated/skinned captures are not supported by this importer yet');
  }
  const originalPath = args['source-original'] ? resolve(args['source-original'].replace(/^~(?=\/)/, process.env.HOME ?? '~')) : inputPath;
  const originalBytes = await readFile(originalPath);
  const originalStat = await stat(originalPath);
  const originalStats = args['source-original'] ? documentStats(await io.read(originalPath)) : sourceStats;
  const warnings = [];
  if (hasNodeTransforms(source)) {
    warnings.push('Source has node transforms; bounds/normalisation use geometry positions. Flatten/apply transforms in Blender first for exact results.');
  }
  if (sourceStats.primitives > 8) {
    warnings.push(`Source has ${sourceStats.primitives} primitives/materials; draw-call reduction needs texture-atlas rebake/material merging.`);
  }

  const sourceSize = sourceStats.bounds.size;
  const sourceCenter = sourceStats.bounds.max.map((v, i) => (v + sourceStats.bounds.min[i]) / 2);
  const scale = args.height ? Number(args.height) / sourceSize[1] : Number(args.scale);
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('Invalid height/scale');
  const dimensions = sourceSize.map((v) => v * scale);

  // Normalise geometry: metres, Y-up, origin at bottom-centre of bounds.
  // Keeping this in geometry (not a node transform) makes the GLB directly
  // placeable by ElseMesh and predictable in Blender.
  for (const mesh of source.getRoot().listMeshes()) {
    mesh.setName(slugify(title));
    for (const primitive of mesh.listPrimitives()) {
      const position = primitive.getAttribute('POSITION');
      const array = position.getArray().slice();
      for (let i = 0; i < array.length; i += 3) {
        array[i] = (array[i] - sourceCenter[0]) * scale;
        array[i + 1] = (array[i + 1] - sourceStats.bounds.min[1]) * scale;
        array[i + 2] = (array[i + 2] - sourceCenter[2]) * scale;
      }
      position.setArray(array);
    }
  }
  for (const node of source.getRoot().listNodes()) node.setName(slugify(title));
  source.getRoot().listMaterials().forEach((material, index) => {
    material.setName(`${slugify(title)}-capture-${index}`);
    if (!args['single-sided']) material.setDoubleSided(true);
    material.setMetallicFactor(0);
    material.setRoughnessFactor(1);
  });
  source.getRoot().getAsset().generator = 'ElseMesh capture importer';

  await MeshoptSimplifier.ready;
  if (existsSync(outDir)) await rm(outDir, { recursive: true, force: true });
  await mkdir(join(outDir, 'models'), { recursive: true });
  const lods = [];
  for (let level = 0; level < lodCount; level += 1) {
    const document = cloneDocument(source);
    const ratio = Math.min(1, lodTargets[level] / sourceStats.triangles);
    const transforms = [weld({ tolerance: 0.00001 })];
    if (ratio < 0.999) {
      transforms.push(simplify({
        simplifier: MeshoptSimplifier,
        ratio,
        error: simplifyErrors[level],
        // Locking borders across Luma's many texture chunks prevents useful
        // reduction. The cost is possible seam cracks; see quality notes.
        lockBorder: false,
      }));
    }
    transforms.push(
      textureCompress({
        encoder: sharp,
        targetFormat: 'jpeg',
        quality: jpegQuality[level],
        resize: [textureCaps[level], textureCaps[level]],
      }),
      dedup(),
      prune(),
    );
    await document.transform(...transforms);
    const bytes = await io.writeBinary(document);
    const file = `models/lod${level}.glb`;
    await writeFile(join(outDir, file), bytes);
    const stats = documentStats(document);
    const lod = {
      level,
      name: `lod${level}`,
      file,
      assetId: `sha256:${sha256(bytes)}`,
      bytes: bytes.byteLength,
      triangles: stats.triangles,
      geometryRole: level > 0 && lodTargets[level] === lodTargets[level - 1] && simplifyErrors[level] === simplifyErrors[level - 1]
        ? 'texture-refinement'
        : 'geometry-and-texture',
      vertices: stats.vertices,
      primitives: stats.primitives,
      materials: stats.materials,
      textures: stats.textures,
      boundsM: {
        min: stats.bounds.min.map(round),
        max: stats.bounds.max.map(round),
        size: stats.bounds.size.map(round),
      },
      maxScreenFraction: level === 0 ? null : thresholds[level - 1],
      thresholdStatus: 'provisional',
    };
    lods.push(lod);
    console.log(`${lod.name}: ${lod.triangles} triangles, ${lod.bytes} bytes, ${lod.primitives} primitives`);
  }

  const forwardMap = { '-x': [-1, 0, 0], '+x': [1, 0, 0], '-z': [0, 0, -1], '+z': [0, 0, 1] };
  const forwardName = args.forward ?? '-z';
  if (!forwardMap[forwardName]) throw new Error('--forward must be -x, +x, -z or +z');
  let holeReview = null;
  if (holeDecisions) {
    holeReview = {
      protocol: holeDecisions.protocol,
      auditHash: decisionCheck.auditHash,
      decisionsHash: sha256(holeDecisionsBytes),
      createdAt: holeDecisions.createdAt,
      status: decisionCheck.warnings.length ? 'forced-stale-no-geometry-actions' : 'validated-no-geometry-actions',
      warnings: decisionCheck.warnings,
      actions: holeDecisions.decisions.map(decision => ({ ...decision, result: decision.action === 'leave' ? 'applied-no-op' : 'not-requested' })),
      remainingHoleCount: meshAudit.summary.holeCount,
      validatorResult: 'pending-package-validation',
    };
  }
  const streamingRadius = Math.sqrt(
    (dimensions[0] / 2) ** 2 + (dimensions[1] / 2) ** 2 + (dimensions[2] / 2) ** 2,
  );
  const manifest = {
    protocol: 'elsemesh.placeable-object/1-draft',
    id: objectId,
    title,
    status: 'prototype',
    ...(holeReview ? { repairReport: holeReview } : {}),
    source: {
      file: basename(originalPath),
      bytes: originalStat.size,
      sha256: sha256(originalBytes),
      triangles: originalStats.triangles,
      vertices: originalStats.vertices,
      primitives: originalStats.primitives,
      materials: originalStats.materials,
      textures: originalStats.textures,
      bounds: originalStats.bounds,
      processingInput: args['source-original'] || meshAudit || holeReview ? {
        ...(args['source-original'] ? {
          file: basename(inputPath),
          bytes: inputStat.size,
          sha256: sha256(inputBytes),
          triangles: sourceStats.triangles,
          vertices: sourceStats.vertices,
          primitives: sourceStats.primitives,
          materials: sourceStats.materials,
          textures: sourceStats.textures,
          method: 'welded whole-mesh simplification after base-colour atlas rebake',
        } : {}),
        ...(meshAudit ? { meshAudit } : {}),
        ...(holeReview ? { holeReview } : {}),
      } : undefined,
      url: args['source-url'] ?? null,
      creator: args.creator ?? null,
      rights: {
        status: args['rights-status'] ?? 'unconfirmed',
        note: args['rights-note'] ?? 'Do not publish or redistribute until capture/artwork rights and licence are confirmed.',
      },
    },
    coordinateSystem: {
      units: 'metres',
      up: [0, 1, 0],
      forward: forwardMap[forwardName],
      origin: 'bottom-centre of overall bounds',
    },
    dimensionsM: dimensions.map(round),
    boundsM: {
      min: [-dimensions[0] / 2, 0, -dimensions[2] / 2].map(round),
      max: [dimensions[0] / 2, dimensions[1], dimensions[2] / 2].map(round),
    },
    streamingBounds: {
      center: [0, round(dimensions[1] / 2), 0],
      radius: round(streamingRadius),
    },
    placement: {
      surface: 'floor',
      defaultScale: 1,
      scaleRange: [0.5, 2],
      yaw: 'free',
      footprint: {
        shape: 'ellipse',
        radiiM: [round(dimensions[0] * 0.45), round(dimensions[2] * 0.45)],
        status: 'provisional',
      },
    },
    collision: collisionFor(args.collision ?? 'auto', dimensions),
    lodSelection: {
      basis: 'perceived-screen-size',
      portal: 'same-as-in-world',
      note: 'No portal-specific preview asset. A portal is a view into another world; select LOD by projected/perceived size through the portal aperture and render target, exactly as for in-world viewing.',
    },
    lods,
    material: {
      doubleSided: !args['single-sided'],
      metallicFactor: 0,
      roughnessFactor: 1,
      textureFormat: 'jpeg',
    },
    warnings,
    qualityNotes: [
      'Simplification is per glTF primitive. Captures split into many texture chunks can show seam/crack artefacts in coarse LODs.',
      'The direct path retains source material primitives; use the Blender reduced-target atlas path when a one-primitive whole-mesh LOD is required.',
      'The Blender atlas path reduces and unwraps each target LOD before a selected-to-active bake from the high-poly source. Its report gates UV area, chart sizes, black gutters, and runtime margins.',
      'Boundary holes and disconnected components are measured by the optional Blender mesh-audit tool; repairs require explicit patch-region allow-lists and a fresh atlas rebake.',
      'Collision and LOD thresholds are provisional and need in-world review.',
    ],
  };
  await writeFile(join(outDir, 'object.json'), JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(join(outDir, 'README.md'), packageReadme(manifest));
  console.log(`Wrote ${join(outDir, 'object.json')}`);
  for (const warning of warnings) console.warn(`warning: ${warning}`);
}

function packageReadme(manifest) {
  const rows = manifest.lods
    .map((lod) => `| ${lod.name} | ${lod.triangles} | ${lod.bytes} | ${lod.file} |`)
    .join('\n');
  return `# ${manifest.title} — ElseMesh placeable-object prototype

Generated by the ElseMesh capture importer from \`${manifest.source.file}\`.
Normalised to ${manifest.dimensionsM[1]} m total height, bottom-centre origin,
metres, Y-up, forward ${JSON.stringify(manifest.coordinateSystem.forward)}.

| LOD | Triangles | Bytes | File |
|---|---:|---:|---|
${rows}

LOD selection is by perceived/projected screen size. There is no separate
visible asset: viewing through a portal uses the same LOD rule as
in-world viewing, with the portal aperture/render target affecting perceived
size.

See \`object.json\` for hashes, bounds, streaming bounds, provisional collision,
placement rules, provenance, rights status and quality notes. Importing or
placing this object in ElseMesh remains an owner-reviewed world-source change;
this package does not sign or publish a world.
`;
}

function validateMeshAuditReport(report) {
  if (report.protocol !== 'elsemesh.capture-mesh-audit/1') throw new Error('Unsupported capture mesh audit report protocol');
  if (typeof report.repairEnabled !== 'boolean' || !report.thresholds || !report.summary || !Array.isArray(report.objects)) {
    throw new Error('Capture mesh audit report is incomplete');
  }
  const holes = report.objects.flatMap((object) => object.holes ?? []);
  if (holes.length !== report.summary.holeCount) throw new Error('Capture mesh audit hole count does not match report records');
  if (report.summary.patchedAreaM2 > report.thresholds.maxTotalPatchedAreaM2) throw new Error('Capture mesh audit exceeds total patch area budget');
  if ((report.nonManifoldRegression?.edges ?? 0) > 0 || (report.nonManifoldRegression?.vertices ?? 0) > 0) throw new Error('Capture mesh audit has a non-manifold regression');
  if (report.repairEnabled && (!report.derivedOutput || !Array.isArray(report.repairs))) throw new Error('Repair report must identify derived output and repairs');
}

main().catch((error) => {
  console.error(`error: ${error.message}`);
  process.exitCode = 1;
});
