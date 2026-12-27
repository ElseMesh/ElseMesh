# Capture hole review UI MVP

## Purpose and safety boundary

The local capture hole-review app is a decision instrument for an already
audited GLB. It helps an author inspect boundary findings in context and export
versioned decisions. It is not a general mesh editor and never writes to the
source GLB. It has no account, upload, paid service, or cloud dependency. The
browser loads local files; the local review server durably stores decisions by
package/source, exact audit hash, object ID and LOD. Browser localStorage is a
recovery mirror for decisions created by an earlier reviewer build.

The UI must keep two questions separate: whether the topology is a continuous
surface with a capture dropout, and whether the opening is semantically meant
to remain open. A smooth patch preview is not evidence that an opening should
be closed. Genuine voids remain open by default. Ambiguous openings can be
reviewed for a hidden internal occluder; underside sealing is a distinct
bottom-cap decision.

## Workflow

1. Run the Blender mesh audit in audit/review mode. From
   `tools/capture-importer/`, start a package auto-load for the 4 m Sleeper:
   `npm run review:holes -- --package /home/rebroad/elsemesh-objects/sleeper-statue-4m --lod 1`.
   Use `--lod 0` for hero inspection. The package resolver reads `object.json`,
   the selected `models/lod<N>.glb`, and the best matching
   `qa/<run>/lod<N>-audit-*.json`.
2. For repeat review, use `--allow-root DIR` and then select the package in the
   page or open `/?package=ABSOLUTE_PACKAGE_PATH&lod=1`. Explicit input is
   `--glb FILE --audit FILE`; the page also has visible labelled file controls,
   drag/drop, reload-package, and a self-contained synthetic fixture.
3. Inspect the ranked hole list and 3D context. Record semantic/topology
   answers, action, method, confidence, and an optional note. The UI shows
   unknown when the report lacks evidence; it does not infer a fact.
4. Export decisions JSON. The importer validates the object ID and SHA-256 of
   the exact audit JSON bytes before applying decisions. A mismatch is stale
   and rejected unless an explicit force option is supplied; forced use emits
   a warning and is recorded in the repair report.

## Loading and troubleshooting

Run the 4 m Sleeper package at LOD1 or LOD0 with these exact commands:

```sh
npm run review:holes -- --package /home/rebroad/elsemesh-objects/sleeper-statue-4m --lod 1
npm run review:holes -- --package /home/rebroad/elsemesh-objects/sleeper-statue-4m --lod 0
```

The server prints its loopback URL and request lines such as
`[hole-review] GET /api/resolve -> 200 application/json`. A successful page
shows the object ID, LOD, GLB and audit filenames, audit SHA-256, hole and
classification counts, plus measured GLB height. Failures stay visible with
endpoint, HTTP status, and response body when available. If the page stays
empty, open DevTools Console and Network and inspect the first error/request;
the import map must resolve both `three` and the `three/` subpath prefix, then
`/api/config`, `/api/resolve`, and both session file endpoints should succeed.
Check that GLB and audit LOD numbers match and that the package is inside the
server's startup `--allow-root` or `--package` scope.

## MVP interaction requirements

- Local static browser app; file picker and drag/drop for GLB plus audit JSON.
  Package and explicit-file startup, allowlisted URL loading, and visible
  labelled in-page inputs are supported. The server binds to loopback and
  never exposes an arbitrary-path endpoint.
- 3D orbit/pan/zoom, turntable, front/back/left/right/top/underside/eye-level/balcony camera presets,
  scale ruler, 1.8 m person and 2.1 m doorway
  references, textured/unlit/wireframe/x-ray/boundary-only modes, and clipping
  plane where supported. Balcony and top are required presets.
- Ranked/filterable hole list and finding details. Markers identify findings;
  colour and shape show the audit classification. Marker size is a screen-sized
  locator and does not encode hole size. The classification filter also filters
  markers. Marker display can show all, only the selected finding, or hide
  findings whose centroid is far from/inside/outside the nearby surface. Labels
  are collision-checked; hover shows the ID and evidence, and clicking a marker
  selects and focuses the finding. A depth-test toggle is available.
- Questions: genuine void, continuous-surface dropout, action, patch method,
  confidence, and note. Patch override of leave/genuine-void/high-weld-risk
  findings requires explicit confirmation, preserved in the decision record.
  An unsure action requires a short note and is counted in the separate unsure
  progress total; it does not count as a decided finding. Unsure notes may use
  low confidence.
- Patch, occluder-disc, bottom-cap, and leave previews. The reviewer derives
  closed degree-two loops from the selected GLB in memory, welds duplicate
  coordinates only for analysis at the audit tolerance, and matches each loop
  to audit centroid/diameter/perimeter/area. A curvature-aware patch preview is
  not implemented; that default shows an annotation only. A planar patch is
  available only when explicitly selected. Confident matches can show a dark
  approximate internal core or opaque pale bottom cap; these are schematics,
  not fitted repair geometry. Unmatched findings remain annotation-only. The
  opacity control and preview toggle compare against the same camera. Previews
  do not alter the GLB, decisions, or audit.
- Before displaying a patch, the reviewer measures its generated triangle area.
  It rejects empty or near-zero surfaces below 10% of the audited hole area,
  surfaces above four times that area, and findings whose audit flags a nearby
  separate sheet. The viewport says why a patch is unavailable; topology area
  delta alone is not treated as proof that a visible patch was generated.
- Keyboard previous/next, action shortcuts, preview toggle, presets, undo/reset,
  local autosave, decision import/export, and progress counts.

## Seal interior (auto)

`Seal interior (auto)` is an explicit, one-click local decision pass. It runs on
the currently loaded LOD and audit, adds decisions only for unreviewed findings,
and leaves existing decisions and drafts alone. `Undo auto seal` restores the
exact prior decision and draft maps. The action does not export, write GLB or
manifest bytes, or apply a geometry repair.

The reviewer derives ordered boundary loops from the loaded GLB and matches
each finding against audit centroid, diameter, perimeter, and area. It builds
temporary analysis surfaces only in memory and scopes non-manifold warnings to
the nearest loop. A distant non-manifold edge no longer vetoes every finding.
Unmatched loops, nearby non-manifold edges, inconsistent ray parity, and large
or feature-sensitive holes receive individual human-review reasons. Existing
`leave` findings stay open. Tiny coherent loops may receive curvature-fitted
patch proposals; lower-contact openings with a confident triangulable loop may
receive a bottom cap; other confidently interior-connected openings receive a
boundary-shaped inset core proposal.

One click adds local decisions for unreviewed findings and displays a batch
preview: a selected patch is bright magenta, a selected cap is translucent
blue, selected inset cores are teal, non-selected repair surfaces are faint,
and preserved exterior channels have cyan boundary outlines. These are review
emphasis colours, not final material choices. The individual action preview
uses the same derived loop surfaces. For a self-intersecting candidate, the
reviewer projects the ordered GLB boundary to a PCA plane, inserts graph nodes
at segment crossings, walks bounded faces, and splits residual crossing or
repeated-vertex face cycles. Orange points mark projected crossings; yellow
outlines mark extracted lobes.
Per-lobe labels follow the reviewer-selected action and do not infer whether a
gap is a semantic void or an exterior channel.

Patch promotion for a crossed loop is gated by simple extracted lobes, signed
area conservation, stable crossing angles, bounded crossing-vertex movement,
no tiny lobes, a confident audit-to-loop match, coherent recorded normals, no
nearby separate component, and no feature-risk label. If any gate fails, no
repair-applicable patch is produced. The reviewer may still compare explicitly
labelled candidate surfaces; the panel names the failed gates and the option's
semantic risks. The internal
occluder preview instead creates a separate inset core for each simple lobe. It
never uses a convex hull to bridge a self-intersecting loop. A zero-winding
lobe may be an exterior channel, so it is amber and preview-only; its core is
not repair-applicable. Candidate cores that fail fitted-boundary containment
are omitted and counted. The panel reports finite rays that hit shown core
triangles and whether their vertices remain inside the fitted lobe and behind
its plane. Those checks do not prove global watertightness, all-view visibility,
or destination-interior connectivity, so the preview remains non-authoritative.

The untangler preserves the original boundary and records crossings, averaged
crossing positions and their displacement, lobe metrics, signed-area
conservation, perimeter changes, planarity, crossing angles, and safety-gate
results in review memory. It does not edit the GLB or decision record. Audit v1
contains aggregate counts and metrics but no ordered vertices bound to a hole
ID, so a live-GLB candidate cannot be promoted to an importer repair. Exact
application requires audit v2 (or equivalent deterministic source-mesh boundary
IDs and ordered coordinates), followed by UV/atlas rebake, LOD/bounds/collision
regeneration, validation, and re-audit. Both batch and individual previews are
explicitly approximate and are not saved geometry.

Sleeper LOD1 hole 0028 remains an intentionally uncertain example: live mesh
analysis finds a 58% loop match, 2 projected crossings, 4 bounded faces, two
tiny candidate lobes, and two larger zero-winding faces. Selecting Internal
occluder shows one amber core after the other fails containment; the shown core
blocks 87/87 sampled candidate-surface rays. This is preview evidence only,
not proof that the larger face is interior rather than an exterior channel.
Patch remains withheld because confidence, crossing displacement, area
conservation, and planarity gates fail. Audit v2 must bind ordered boundary
vertices and stable source component/sheet identity before importer application.
For Patch, the reviewer offers ranked preview choices: the single simple face
whose area best matches the audit area (first), nonzero-winding lobes only
(conservative), and all simple faces (broad/high-risk). For 0028 the first
candidate face is 0.02728 m² against the 0.0282 m² audit area (about 3.1%
difference). These are comparison previews only and do not change the saved
decision, relax patch gates, or authorize a package repair.

The result panel reports per-finding finite segment/triangle checks against
the source mesh and temporary preview surfaces, exterior-channel ray samples,
closure area, and an external-shape-change upper bound. These are local
predictions, not post-repair ray or silhouette tests. A successful local
decision pass is not a repaired package. A real repair remains a separate
derived-output importer job that must rebake UV/atlas data and regenerate LOD,
bounds, collision, manifest, and audit results. Undo restores the prior local
decision and draft maps exactly; the package and audit bytes are read-only.

Decision prompts include plain-language help: a continuous-surface dropout is
one material surface with a missing patch; a gap between separate parts or
real empty space is not. Patch fills a missing surface, an internal occluder
blocks sight into an interior while leaving the exterior opening, a bottom cap
closes a lower opening, leave preserves a real air gap, and unsure records
uncertainty. The first question asks whether the loop opens into air/interior;
Yes is compatible with a cap or occluder because those actions close the view,
not the outside form. The separate continuity question asks whether one outer
surface is missing a patch. Help buttons open keyboard-focusable tooltips.

The canvas locator is always paired with a compact selected-finding badge. The
marker caption separates surface-visible findings from occluded/off-screen
findings. With depth testing disabled, far-side locators are dimmed and labeled
as such in hover details. Focus checks line of sight, rejects candidate
cameras below the model base or inside its axis-aligned bounds, and uses a
local X-ray view when no nearby opaque-mesh view can expose a finding. Large
base openings use an underside full-object view. This is a conservative
bounds/visibility heuristic, not a watertight inside-mesh proof; X-ray and
depth-test recovery are explicitly labeled as locator views.

Findings, Evidence, and Decision each have an independent vertical scroll area.
Their scrollbars remain visible in Chromium on Linux; the decision actions stay
sticky at the bottom of their pane. The View tools pane is collapsed by default
and scrolls independently when opened. List and keyboard selection scroll the
selected row into view.

Sleeper LOD1 local validation on 2026-12-26 produced 1 patch, 1 cap, 33
occluders, 8 exterior channels left open, and 5 findings for human review (43
decisions total). Nine source findings are classified `leave`; eight had
confident loop matches and stayed open. Unmatched finding 0028 remains in the
human queue because its geometry could not be matched safely. This is the
current 8/5 result; an earlier 7/6 report was stale. The five review reasons
are four large/feature-sensitive loops (0004, 0005, 0046, 0047) and unmatched
0028. Undo returned progress to 0 decided / 0 unsure / 48 unreviewed.

## Versioned data contracts

### Audit input

Current Blender reports use `protocol: "elsemesh.capture-mesh-audit/1"` and
contain `toolVersion`, `intendedHeightM`, `thresholds`, `summary`, and
`objects[]`. Each object has `object`, topology counts, components/floaters,
and `holes[]`. A hole can include `id`, `boundaryVertices`, `boundaryEdges`,
`diameterM`, `areaM2`, `perimeterM`, `locationM`, `normalSpreadDegrees`,
`selfIntersection`, `nearbyComponentDistanceM`, `nearbySeparateComponent`,
`silhouetteMarginM`, `action`, and `reason`. Missing fields are unknown.
Reports written for display do not currently include ordered boundary vertex
positions or per-edge adjacency, so exact boundary highlighting/curvature and
nearby non-manifold detail require an audit protocol extension; the MVP must
label any derived visualization approximate.

The audit hash is lowercase SHA-256 over the exact selected JSON file bytes.
The GLB is never mutated by opening or reviewing it.

Audit `locationM` uses Blender world axes in metres: X right, Y depth, Z up,
after normalization to the intended display height. The review GLB uses glTF
axes with Y up, so the single audit-to-model transform is `(x, y, z) ->
(x, z, -y)`. The UI displays both triples. Markers prefer a confident derived
boundary-loop point; otherwise they use the nearest surface point to the
transformed centroid. A marker is only a locator, not a hole centre or boundary
shape. Raw centroid and approximate extent/leader are opt-in. The selected
marker gets a cyan ring and selected ID label plus a screen-space status badge;
other markers remain available for hover and click. Labels use short IDs and
are omitted when they would overlap; the caption reports surface-visible,
occluded/off-screen, and actually visible label counts. The badge offers a
one-click best-view retry and a depth-test toggle.

Whole-object camera presets fit the mesh bounds from the requested direction.
Selection focus uses a matched boundary point or nearest surface point, tries
camera directions with ray visibility checks and context framing, and rejects
a candidate below the model base or inside the mesh bounds. If no close view
has line of sight, a small/ordinary finding enters local X-ray framing instead
of falling back to a full-object view; the badge says the locator is visible
in X-ray and is not evidence of an exact boundary. Large base loops use
full-object underside framing. Manual camera input clears the active preset
indicator. Unsure save validation includes the note field; after an unsure save
the count moves from unreviewed to unsure, and Undo restores the previous
count and clears the transient status. Re-selecting the same finding preserves
its unsaved draft. Patch
decisions remain blocked until continuity and genuine-void answers are supplied;
leave-classified, void, and nearby-component patch overrides require the visible
explicit confirmation. Save errors and successful local saves are shown inline.
The finding order is a heuristic based on classification, a silhouette flag,
area, and diameter; it is not a measured per-camera visibility score. J/Right
moves next and K/Left moves previous (Up/Down are also supported).

### Decisions output

`elsemesh.capture-hole-decisions/1` is JSON with `objectId`, `auditHash`,
`intendedHeightM`, `createdAt`, and `decisions[]`. Each decision has
`holeId`, `action` (`patch`, `occluder`, `bottom-cap`, `leave`, or `unsure`),
`method`, `genuineVoid` (`yes`, `no`, `unsure`), `continuousSurface`
(`yes`, `no`, `unsure`), `confidence` (`low`, `medium`, `high`), optional
`note`, and optional explicit override evidence. Decisions are keyed by hole
ID, never by list position. The importer requires an exact audit hash and
matching object identity by default.

### Repair report

An applied repair report records protocol/version, source-not-overwritten,
object ID, audit and decisions hashes, tool version, thresholds, each reviewed
hole/action/method/result, forced-stale status, added patch area and budget,
remaining holes, non-manifold regression, atlas/UV and dark-sample gates,
validator result, and QA evidence paths. A decision is not proof of successful
application: the report must distinguish requested, applied, skipped, and
failed actions.

## Importer and repair safety

The decisions schema validator rejects stale hashes and unknown/duplicate hole
IDs. The current reviewer does not apply geometry-changing decisions to a
package: `unsure` cannot be applied, `leave` is a no-op, and patch/occluder/
bottom-cap remain review records plus in-memory previews. A deterministic
package repair job is a separate, unimplemented contract gate; no generated
geometry is written from this UI.

Auto-patching is restricted to tiny, simple, continuous single loops with
coherent surrounding normals/curvature, no self-intersection, no nearby
separate component or weld risk, no face/hand/text/sharp/silhouette critical
region, and passing scale-aware per-hole/total budgets plus UV/atlas gates.
Genuine voids stay open unless an explicit occluder or bottom cap is approved.
Every geometry-changing result requires rebake/atlas and package validation.

## Limitations and next contract gate

The MVP can rank and record review decisions from existing reports. Existing
audit JSON does not retain ordered loop coordinates, stable source triangle
references, curvature samples, per-hole visual projections, or nearby
non-manifold attribution. Those fields are needed for exact boundary overlay,
evidence-backed visibility and curvature previews, and stable deterministic
repair of an individually selected loop. Until that audit contract and
application path exist, the UI must show approximate context only and the
importer must reject geometry-changing decisions instead of pretending they
were applied. Leave/no-op decisions can be validated and recorded safely.

## Reuse and licence boundary

The MVP reuses the repository's existing Three.js dependency for WebGL scene
rendering, GLTFLoader, and OrbitControls; it does not write a new GLB viewer.
Three.js is MIT licensed. Mesh auditing/repair continues to use the existing
external Blender CLI and its `bmesh` API; Blender is not bundled or linked into
the ElseMesh application. The existing importer uses glTF-Transform and
meshoptimizer; this UI does not replace those components.

No new geometry backend is introduced. Trimesh, Open3D, libigl, xatlas, and
model-viewer were not added because the current MVP can reuse the existing
Blender/BMesh and Three.js paths without introducing another dependency or
runtime. CGAL, PyMeshLab/MeshLab, and MeshFix remain excluded pending a specific
licence and distribution review; no GPL or commercial-restricted implementation
is bundled or linked by this feature.

## Tests and fixtures

Keep small synthetic JSON/mesh fixtures for flat and curved pinholes, a genuine
opening, nearby separate surfaces, underside sealing, stale audit rejection,
and decision round-trip. Keep only the Sleeper audit metrics needed for
regression in the repository; generated Sleeper GLBs, source meshes, and QA
renders remain outside Git. Tests must prove reviewing does not mutate bytes.

## Durable local decisions

When a review is opened through the local review server, decisions are stored
atomically in a local data file under `$XDG_DATA_HOME/elsemesh/capture-hole-review`
or `~/.local/share/elsemesh/capture-hole-review` when `XDG_DATA_HOME` is unset.
The file key includes the package/source identity, exact audit SHA-256, object ID
and LOD. It is shared by reviewer processes on different localhost ports. The
server binds to loopback and accepts decisions only for the active load session
and matching audit/object/LOD.

Browser localStorage remains a recovery mirror. On first load, durable records
win conflicts; browser-local records for missing hole IDs are merged into the
durable file. Opening the new reviewer again on the original port lets it
recover records left by an earlier browser build. Reviewers on other ports then
read the same durable file. A browser-local record cannot be fetched from a
different browser profile or device; import the existing decisions JSON there
if the original origin is unavailable.

## Canonical source GLB review

For source review, run the read-only Blender audit on the raw GLB. Keep the
report outside the package directory:

```sh
mkdir -p /home/rebroad/elsemesh-objects/sleeper-source-review
blender --background --python tools/blender/audit_capture_mesh.py -- \
  --input /home/rebroad/Downloads/sleeper_textured_mesh_glb.glb \
  --height 4 \
  --report /home/rebroad/elsemesh-objects/sleeper-source-review/source-audit.json \
  --audit-only --include-boundary-points
```

Then open that exact raw source and audit in the reviewer. State the source
forward axis explicitly; the example keeps the established `-x` orientation.
Run the package and source review in one server; the LOD selector contains
`LOD0`–`LOD3` and `Source (raw GLB)`:

```sh
npm run review:holes -- \
  --package /home/rebroad/elsemesh-objects/sleeper-statue-4m --lod 1 \
  --source-glb /home/rebroad/Downloads/sleeper_textured_mesh_glb.glb \
  --audit /home/rebroad/elsemesh-objects/sleeper-source-review/source-audit.json \
  --height 4 --source-forward -x --forward -x --port 4195
```

Choosing `Source (raw GLB)` switches to the source audit and canonical source
region IDs. Choosing an LOD switches back to that package LOD. The selector
does not convert or copy source decisions into LOD decisions; each review keeps
its own package/source identity and audit hash.

The reviewer scales the GLB to the intended height, moves its bottom-centre to
the origin and applies the explicit forward-axis rotation in memory. The audit
contains ordered normalized boundary points and a cycle-order-independent
canonical region fingerprint. Source decisions retain that region ID, source
GLB SHA-256 and normalized location, and are stored under the source identity
and audit hash. The raw GLB and existing packaged LODs stay read-only.

Source decisions provide the anchor for a later explicit derived build. That
build must map each canonical source region to each regenerated LOD, apply the
recorded repair or constrain decimation around it, then re-audit every LOD. If
the mapping is ambiguous or a decimated LOD reopens the region, the build must
stop for review. The reviewer does not export or apply geometry changes.

