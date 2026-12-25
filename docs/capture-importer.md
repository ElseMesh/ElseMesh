# Capture importer

`tools/capture-importer/` converts a static capture GLB into a local,
content-addressed placeable-object package. It runs locally and does not sign,
publish, or edit a world. Install dependencies with `npm ci` in that directory.

```sh
node bin/elsemesh-capture-import.mjs ~/Downloads/sleeper_textured_mesh_glb.glb \
  --out ~/elsemesh-objects/sleeper-statue \
  --id elsemesh-object:sleeper-statue --title "Sleeper statue" \
  --height 1.8 --forward -x --collision compound-statue \
  --source-url 'https://lumalabs.ai/capture/185de1cb-80ed-43b8-ae5f-17804b45f452?mode=sparkles'
```

The output `object.json` records source provenance and rights, normalised
dimensions and bounds, collision estimates, and content hashes and metrics for
each GLB. The runtime world source already models placed content as an
`asset-instance` with an `assetId`, `streamingBounds`, collision data, and
`lods` containing `assetId` plus `maxScreenFraction`. Convert the importer
manifest into that record with:

```sh
node bin/object-to-world-source.mjs ~/elsemesh-objects/sleeper-statue/object.json \
  /var/tmp/sleeper-world-object.json
```

The converter maps LOD0 to the instance's `assetId`, LOD1–LOD3 to its LOD
records, and the provisional compound boxes to ElseMesh compound collision
primitives. Add the resulting object to a private world source only after
reviewing placement, collision, LODs, source rights, and every asset hash. The
converter does not copy assets into a world or publish anything.

## Local hole review

Start the browser-only decision UI from this directory. To auto-load the local
Sleeper package at LOD1 or LOD0:

```sh
npm run review:holes -- --package /home/rebroad/elsemesh-objects/sleeper-statue-4m --lod 1
npm run review:holes -- --package /home/rebroad/elsemesh-objects/sleeper-statue-4m --lod 0
```

The server prints a loopback URL and the page loads automatically. The package
layout is `object.json`, `models/lod<N>.glb`, and a matching
`qa/<run>/lod<N>-audit-*.json`. Explicit file startup is also supported:

```sh
npm run review:holes -- --glb /path/to/lod1.glb --audit /path/to/lod1-audit.json
npm run review:holes -- --allow-root /path/to/review-data
```

With `--allow-root`, use the page's package/LOD inputs or URL parameters such
as `?package=/path/to/review-data/package&lod=1`. URL-selected paths are served
only through the loopback server's allowlist and only as GLB/glTF, JSON, or
image evidence. A `--package` startup path allowlists that package directory;
explicit GLB/audit startup paths allow those exact files. The server binds to
127.0.0.1. The page also has visible labelled GLB/audit inputs, drag/drop, a
reload-package control, and a built-in synthetic fixture. Bare startup shows
these examples in the page. Nothing is uploaded or written into the selected
package. The app reuses the repository's Three.js, GLTFLoader, and
OrbitControls modules.

The app ranks findings using a disclosed size/classification heuristic; it
does not call that a measured visual-impact score. The current audit report has
no ordered loop vertices, so its selected-region and action previews are
approximate. The UI shows unknown for missing curvature, per-view visibility,
and nearby non-manifold attribution. Do not treat the wire overlay or smooth
patch ghost as proof that a semantic opening should be closed.

Exported `elsemesh.capture-hole-decisions/1` records bind to the exact audit
JSON SHA-256, object ID, and intended height. Validate a file before use with:

```sh
node bin/validate-hole-decisions.mjs AUDIT.json DECISIONS.json OBJECT_ID
```

The capture importer accepts validated leave/unsure-only review files through
`--mesh-audit-report AUDIT.json --hole-decisions DECISIONS.json`. Stale hashes
are rejected by default. `--force-stale-hole-decisions` is an explicit escape
hatch whose warning is embedded in the manifest repair report. This MVP does
not yet apply patch, occluder, or bottom-cap geometry actions: the CLI rejects
them instead of silently reporting success. Per-hole application needs stable
ordered loop coordinates and stronger audit evidence first; the source GLB is
never overwritten.

Run the review contract tests with `npm test`. Run Blender topology tests
separately with `npm run test:blender` when Blender is installed.

The direct importer simplifies each source primitive independently. Luma's 81 chunks hit a topology/error floor, so use the whole-mesh Blender path when one material and genuinely coarser geometry are required. It reduces each target first, creates and packs that reduced mesh's UVs, then bakes base colour from the high-poly source onto it with selected-to-active projection and an automatic cage:

```sh
blender --background --python tools/blender/rebake_capture_atlas.py -- \
  --input ~/Downloads/sleeper_textured_mesh_glb.glb \
  --out /var/tmp/elsemesh-sleeper-atlas \
  --height 1.8 --atlas-size 4096 --ratios 0.075,0.0226,0.008
node tools/capture-importer/bin/package-rebaked-lods.mjs \
  ~/elsemesh-objects/sleeper-statue/object.json \
  /var/tmp/elsemesh-sleeper-atlas \
  ~/elsemesh-objects/sleeper-statue 3 2048
```

Defaults are three ratios 0.075/0.0226/0.008, 89-degree Smart UV charts, a two-pixel chart gap at the 4096 bake resolution, 16-pixel bake dilation, 16 Cycles bake samples, a 0.01 m automatic cage extrusion and a 0.06 m maximum ray distance. The default atlas gate requires at least 43% summed UV triangle area, 98% non-black texels after guarded gutter fill, and no more than 1% dark face-centre samples. It rejects low UV coverage and dark-gutter reports before packaging. The bake colour is sRGB base colour only; indirect/direct lighting are disabled. The resulting material uses metallic 0, roughness 1, and no normal map; exported vertex normals are present. JPEG runtime atlases use q92/q88/q84 at 2048/1024/512 by default. LOD selection remains the ordinary perceived-size selector in every view, including through portals.

For the high-poly source, the original GLB is 39,912,024 bytes with 999,939 triangles, 701,656 vertices and 81 primitives/materials/textures. A 0.001 m weld leaves 951,745 source triangles for reduction. The selected two-pixel-gap bake produced 71,380 / 21,509 / 7,612 triangles. Its UV triangle areas are 43.364% / 44.121% / 44.899%, with 2,828 / 1,669 / 806 connected islands. LOD0 islands have area min/p50/p90/max 0.056 / 71.31 / 1,008 / 899,716 texel², bounding-box width 0.050 / 7.24 / 26.82 / 1,179.11 texels, and height 1.13 / 21.41 / 78.45 / 1,836.22 texels. LOD1 and LOD2 distributions are retained in each package's `source.processingInput.levels`.

The requested 50% UV triangle coverage was not reached. Recorded trials were 42.51% with 3,175 LOD0 islands, 43.656% with 2,978 islands after the 1 mm weld and 85-degree chart limit, and 45.606% with 2,828 islands at 89 degrees, all using a one-pixel pack gap. The 89-degree result was visually checked against the source and retained folds and silhouette. A two-pixel gap at 4096 then lowered coverage to 43.364% while keeping 2,828 charts; it gives a one-pixel nominal separation after 2K downsampling. A four-pixel trial fell to 34.48%. The limitation is the capture's thousands of small/disconnected surface charts, including subpixel islands; gaining more area by merging across sharp folds risks texture distortion, while merging disconnected pieces requires remeshing/retopology and changes the source surface. We keep the 2 px gap and 43% measured gate rather than shrink it to chase area.

Bake dilation is 16 texels at 4096: runtime equivalent is 8 px at 2048, 4 px at 1024, and 2 px at 512. The 2 px pack gap becomes 1 px at LOD0 runtime size. Black bake-background pixels are replaced by the median non-black baked colour only when dark face-centre samples remain below the 1% safety threshold. In selected LOD0, 69.62% of atlas texels were non-black before this guarded fill, 100% after, and 0.0028% of face-centre samples were dark. Decoded runtime JPEG downscales to 2048/1024/512/256 had 0 pixels with all RGB channels below 8; the 2048 image had 4 pixels below 24 and smaller mips had none. The 9 m orthographic base-colour render from the packaged GLB shows no black flecking or pale halo. The same-camera close crops of face/head, hands, drapery/chair and plinth show no new seams; source and LOD0 retain the same small tan/grey capture variation. JPEG 2K and 4K LOD0 were visually indistinguishable at 960x1200. The 4K atlas is 1.89 MB versus 0.70 MB at 2K and increases the LOD0 GLB by about 1.19 MB, so 2048 q92 is selected.

QA renders and the 4096 atlas/UV overlay are kept outside the repository under `~/elsemesh-objects/sleeper-statue/qa/20261225T052000Z-atlas-fix/`. Blender 4.3.2 was run headlessly with `tools/blender/render_capture_lods.py`, a 960x1200 frame, 32 Cycles samples, orthographic scale 2.5 for source/LOD0/1/2 and 2K/4K A/B, plus an unlit base-colour pair and a scale-9 distance view. The logs and exact commands are in that directory. Cycles denoising is disabled because OIDN is unavailable in this headless environment; low-sample diffuse grain is visible in lit renders, so compare silhouettes and surface features against the unlit base-colour pair as well. The asset owner confirms the source is their own public-domain video; the local object manifest records that provenance. This workflow remains local and does not sign or publish a world.

## 4 m monument quality preset

The importer derives quality targets from intended display height while leaving
human-scale defaults unchanged. At 1.8 m the targets remain 75,000 / 22,500 /
8,000 triangles and 2048 / 1024 / 512 textures. At 4 m they become 166,667 /
50,000 / 12,000 / 3,000 and 4096 / 2048 / 1024 / 256. The optional fourth
level is added only at intended heights of at least 3 m. These are quality
budgets, not a promise that every capture will hit the exact triangle counts.

The 4 m package was independently regenerated from the 39,912,024-byte
high-poly GLB (999,939 triangles, 701,656 vertices and 81 primitive/material/
texture chunks), with a 0.001 m weld leaving 951,745 triangles for whole-mesh
simplification. Its final levels use 166,667 / 50,000 / 11,999 / 2,400
triangles. LOD3 was set to 2,400 instead of the default 3,000 after the
screen-size check showed the seated figure and plinth silhouette remained
recognizable at about 7.3% of frame height; it is visibly softer at inspection
scale and is for distant skyline/portal views only. Transitions at 45%, 18%,
and 7% projected height are provisional; this was a fixed-camera proxy, not a
runtime portal test. The selector remains the same perceived-size selector in
world and through a portal.

Each level has one primitive, one material and one JPEG texture. Package
metrics (bounds are local metres; hashes are SHA-256 of each GLB):

| LOD | Triangles | GLB bytes | Texture | Texture bytes / quality | UV area | Islands | Runtime dilation | GLB SHA-256 | Bounds min to max |
| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- | --- |
| 0 | 166,667 | 7,677,024 | 4096² JPEG | 1,937,639 / q92 | 42.853% | 4,070 | 32 px | `35fde8115bfab8740f36132b8dfe025e804a930a23fe4fa51f33458dcf1ada22` | (-1.6331, 0, -1.3408) to (1.6328, 3.9999, 1.3408) |
| 1 | 50,000 | 2,204,064 | 2048² JPEG | 582,603 / q88 | 43.553% | 2,535 | 16 px | `42d03114a3e0c39731b2709462dc6bd8234940e3358d4c993058045662b50812` | (-1.6322, 0, -1.3409) to (1.6336, 4, 1.3419) |
| 2 | 11,999 | 635,504 | 1024² JPEG | 168,692 / q84 | 43.345% | 1,251 | 8 px | `6b744ab2be7063f2300155b89c087d336321b180c89058a39ef1d1ef16ba0bdc` | (-1.6362, 0.0073, -1.3423) to (1.6327, 3.9975, 1.3407) |
| 3 | 2,400 | 119,224 | 256² JPEG | 14,972 / q82 | 45.103% | 362 | 2 px | `0ebe5bf47351dd9ba4e2329f2002668d6898edf9b33c34fb8b8925429fbe9fd3` | (-1.6523, 0.0034, -1.3356) to (1.6348, 4.0136, 1.3463) |

The source-wide intended bounds are 3.2656 × 4 × 2.682 m, bottom-centre
origin, forward -x. The provisional floor footprint is an ellipse with 1.4696
× 1.2069 m radii. The compound collision uses a plinth box and a figure/chair
box; its status remains a visual estimate for owner review.

The four reduced meshes were independently unwrapped with 89-degree Smart UV
charts, average island scale and packing. The two-pixel pack gap is at 4096;
selected-to-active sRGB base-colour bake used 16 samples, an automatic cage
with 0.025 m extrusion, 0.12 m max ray distance, and 32 px `EXTEND` dilation.
That yields 32 / 16 / 8 / 2 dilation texels at the four runtime texture sizes.
Guarded gutter fill replaced near-black bake-background RGB with the median
pale baked colour, only after the dark-face-centre check passed. Every atlas
reports 100% non-black pixels after fill and 0% dark face-centre samples. UV
coverage remains below the aspirational 50%: the measured 42.85–45.10% and
island distributions are recorded above and in `object.json`. Joining more
charts across folds would trade away surface fidelity; the 42% gate is kept.

JPEG mip inspection found only 3 pure-black pixels in the 4096 LOD0 level and
1 in the 2048 LOD1 level (each below 0.00005%); counts fall to zero at their
next mip and remain zero at smaller levels. LOD2 and LOD3 have zero at all
checked mips. The same-view distance render showed no black-gutter flecking or
pale halos. Some dark marks visible around the crossed arms and drapery are
also present in the source capture, rather than newly introduced bake seams.
Source-to-LOD0 base-colour and lit comparisons, full-height contact, face,
hands, drapery/chair and plinth crops, 2,400-triangle small-projection view,
scale reference, atlas, UV overlay, and exact headless render logs are under
`~/elsemesh-objects/sleeper-statue-4m/qa/20261225T120000Z-monument-review/`.
The scale reference includes a 2.1 m doorway guide. Blender 4.3.2 ran in
background at 960×1200 and 32 Cycles samples. Headless OIDN denoising was
unavailable, so low-sample grain is visible in lit images; unlit/base-colour
views were used to judge texture transfer and seams. No world was signed or
published.

`tools/blender/blender_cleanup_capture.py` is the optional headless Blender cleanup path for loose fragments, normals, holes, scale, and origin. It keeps material slots and does not perform an atlas rebake. Review the saved blend and exported GLB before importing it. `tools/blender/rebake_capture_atlas.py` runs the whole-mesh atlas/simplification path. `tools/blender/render_capture_lods.py` renders package GLBs with one fixed camera and light for visual comparison. The `separate_loose_parts` operator in the cleanup script did not finish in the earlier headless run and was stopped; do not treat that path as verified for this capture.

### Boundary and floater audit

Use the report-first Blender tool for boundary loops, non-manifold topology,
and disconnected components. It never writes over its source. Audit is
read-only by default; `--audit-only` is an explicit alias, while `--mode
review` also emits a front orthographic render and projected numbered SVG
overlay. Combine them into an annotated PNG with `annotate-mesh-audit.mjs`:

```sh
blender --background --python tools/blender/audit_capture_mesh.py -- \
  --input ~/elsemesh-objects/sleeper-statue-4m/models/lod0.glb \
  --height 4 --mode review \
  --report /var/tmp/sleeper-mesh-audit.json \
  --review-render /var/tmp/sleeper-review.png \
  --review-svg /var/tmp/sleeper-review-overlay.svg
node tools/capture-importer/bin/annotate-mesh-audit.mjs \
  /var/tmp/sleeper-review.png /var/tmp/sleeper-review-overlay.svg \
  /var/tmp/sleeper-review-annotated.png
```

The report records loop diameter, area, perimeter, centroid in metres at the
intended height, boundary complexity, normal spread, silhouette proximity,
non-manifold edge/vertex counts, components and floater locations. Automatic
thresholds scale with `--height`; use `--max-diameter`, `--max-area`, and
`--max-total-patched-area` to override them. Geometry alone cannot determine
whether a cavity is intentional or whether a location is a face, hand, text,
or sharp feature. Therefore no loop is patch-eligible without an explicit
`--patch-region X,Y,Z,R` allow-list; use `--protect-region` for semantic
exclusions. Large, complex, self-intersecting, silhouette-adjacent, and
unapproved loops remain review/leave actions. The audit canonicalizes exact
UV-seam vertex duplicates in a temporary BMesh at a recorded sub-micron
tolerance; the input GLB is never changed. The explicit `--repair` path applies
that narrow canonicalization and selected loop caps only in Blender's
in-memory copy, exports to a distinct `--output` GLB, and records the action,
thresholds and topology changes. It never repairs an opening without an
approved region. Repaired meshes require a fresh UV unwrap and selected-to-
active atlas rebake before packaging.

Pass the JSON report to `package-rebaked-lods.mjs` as its final optional
argument. The package stores it under `source.processingInput.meshAudit`.
`validate-package.mjs` warns when no topology report is present, warns for
audit-only loops, rejects patch-budget or non-manifold regressions, requires a
repair report when repair was enabled, and gates repaired LODs on atlas
non-black, dark-centroid and runtime-margin checks. Validation is read-only by
default. Pass `--record-validation` to store the resulting validator status
and per-LOD mip results in the repair report inside `object.json`.

The asset-free regression fixture
`tools/capture-importer/test/fixtures/sleeper-audit-regression.json` records
the reviewed Sleeper topology counts (cleaned source: 999,330 triangles, five
components, 5,853 boundary edges, 56 non-manifold edges, 106 chains), the
approximately 4 cm drapery pinhole and 164-triangle detached under-forearm
fragment, and the decision to leave arm/body/chair gaps and the plinth
underside open. It includes no generated statue GLBs or renders. Run the
synthetic Blender topology cases with `npm run test:blender` from
`tools/capture-importer`.

LOD selection is based on projected/perceived size in the active view. A portal
uses the mapped destination camera and its render target, so the aperture and
resolution affect projected size through the normal selector. Reachability and
view state determine which world content is streamed; there is no portal-only
asset or LOD class.


## Legacy priority and portal compatibility

The repository is pre-publication and has no verified deployed signed manifest that requires runtime compatibility. Browser and `worldd` reject the retired `portal-preview` asset/object/component priority, `elsemesh.portal-preview-static/1`, and the `replacesObjectId` field; signature verification does not trigger a projection or mutation. This is an intentional pre-publication compatibility break. Existing signed manifests are not modified or served through an adapter; their owner must migrate their own unsigned source and publish a newly signed version.

There is no legacy converter because no real legacy source file, deployed manifest, external user, or expressly permitted old-content replica has been identified. Historic code and test fixtures alone are not a reason to keep conversion semantics. If an actual owner's source is supplied later, make an explicit owner-side migration against that data and require review of object/collision loss before signing. The normal converter, Blender tools, browser, and `worldd` reject the retired records today.

Local browser cache schema advances to 3 without a schema-2 adapter. Schema-2 entries were generated by this unpublished prototype, not identified as user data in circulation; the local cache is disposable and old entries are discarded. Tests cover cache rejection, source converter/Blender/runtime rejection, signed-manifest integrity, through-portal LOD and streaming, and preserved portal rendering/handoff.

A portal still renders the destination world through the aperture. `WorldPortalView` uses a mapped destination camera and exit-plane clipping. The destination connector selects visible objects against that mapped camera, promotes an intersecting `nearby` or `background` destination asset for fetch from the destination worldd, and uses the same camera for perceived-size LOD selection. The host world does not rewrite, store, or publish destination source; neighboring worldd service requires an explicit active grant from the destination owner to that exact identity.
