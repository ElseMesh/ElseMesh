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

For Edmund's high-poly source, the original GLB is 39,912,024 bytes with 999,939 triangles, 701,656 vertices and 81 primitives/materials/textures. A 0.001 m weld leaves 951,745 source triangles for reduction. The selected two-pixel-gap bake produced 71,380 / 21,509 / 7,612 triangles. Its UV triangle areas are 43.364% / 44.121% / 44.899%, with 2,828 / 1,669 / 806 connected islands. LOD0 islands have area min/p50/p90/max 0.056 / 71.31 / 1,008 / 899,716 texel², bounding-box width 0.050 / 7.24 / 26.82 / 1,179.11 texels, and height 1.13 / 21.41 / 78.45 / 1,836.22 texels. LOD1 and LOD2 distributions are retained in each package's `source.processingInput.levels`.

The requested 50% UV triangle coverage was not reached. Recorded trials were 42.51% with 3,175 LOD0 islands, 43.656% with 2,978 islands after the 1 mm weld and 85-degree chart limit, and 45.606% with 2,828 islands at 89 degrees, all using a one-pixel pack gap. The 89-degree result was visually checked against the source and retained folds and silhouette. A two-pixel gap at 4096 then lowered coverage to 43.364% while keeping 2,828 charts; it gives a one-pixel nominal separation after 2K downsampling. A four-pixel trial fell to 34.48%. The limitation is the capture's thousands of small/disconnected surface charts, including subpixel islands; gaining more area by merging across sharp folds risks texture distortion, while merging disconnected pieces requires remeshing/retopology and changes the source surface. We keep the 2 px gap and 43% measured gate rather than shrink it to chase area.

Bake dilation is 16 texels at 4096: runtime equivalent is 8 px at 2048, 4 px at 1024, and 2 px at 512. The 2 px pack gap becomes 1 px at LOD0 runtime size. Black bake-background pixels are replaced by the median non-black baked colour only when dark face-centre samples remain below the 1% safety threshold. In selected LOD0, 69.62% of atlas texels were non-black before this guarded fill, 100% after, and 0.0028% of face-centre samples were dark. Decoded runtime JPEG downscales to 2048/1024/512/256 had 0 pixels with all RGB channels below 8; the 2048 image had 4 pixels below 24 and smaller mips had none. The 9 m orthographic base-colour render from the packaged GLB shows no black flecking or pale halo. The same-camera close crops of face/head, hands, drapery/chair and plinth show no new seams; source and LOD0 retain the same small tan/grey capture variation. JPEG 2K and 4K LOD0 were visually indistinguishable at 960x1200. The 4K atlas is 1.89 MB versus 0.70 MB at 2K and increases the LOD0 GLB by about 1.19 MB, so 2048 q92 is selected.

QA renders and the 4096 atlas/UV overlay are kept outside the repository under `~/elsemesh-objects/sleeper-statue/qa/20261225T052000Z-atlas-fix/`. Blender 4.3.2 was run headlessly with `tools/blender/render_capture_lods.py`, a 960x1200 frame, 32 Cycles samples, orthographic scale 2.5 for source/LOD0/1/2 and 2K/4K A/B, plus an unlit base-colour pair and a scale-9 distance view. The logs and exact commands are in that directory. Cycles denoising is disabled because OIDN is unavailable in this headless environment; low-sample diffuse grain is visible in lit renders, so compare silhouettes and surface features against the unlit base-colour pair as well. The original source is public-domain video as confirmed by Edmund; the local object manifest records that provenance. This workflow remains local and does not sign or publish a world.

`tools/blender/blender_cleanup_capture.py` is the optional headless Blender cleanup path for loose fragments, normals, holes, scale, and origin. It keeps material slots and does not perform an atlas rebake. Review the saved blend and exported GLB before importing it. `tools/blender/rebake_capture_atlas.py` runs the whole-mesh atlas/simplification path. `tools/blender/render_capture_lods.py` renders package GLBs with one fixed camera and light for visual comparison. The `separate_loose_parts` operator in the cleanup script did not finish in the earlier headless run and was stopped; do not treat that path as verified for this capture.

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
