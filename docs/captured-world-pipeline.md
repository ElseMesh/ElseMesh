# Captured-world pipeline proposal

**Status: roadmap and proposed bundle only — 0% done.** This does not authorize or
implement scene reconstruction. Edmund must confirm scope before a prototype
starts. The rights and privacy status of the Sleeper room capture is
unconfirmed; it is a local engineering test candidate only and must not be
published.

## Product goal and capture assumptions

Make a first editable world from ordinary phone or camera photos/video. A
guided capture should explain coverage, overlap, motion blur, scale references,
privacy-sensitive regions and missing views. LiDAR, depth sensors and AR
tracking can improve scale or alignment when present, but the baseline must
work without them. The pipeline may build a splat as a capture intermediate
and visual reference; a splat is not the final editable scene.

The proposed stages are:

1. Import originals with file hashes, timestamps where available, consent and
   rights records, subject/face/license-plate privacy flags, and capture notes.
2. Reconstruct cameras and a splat/mesh from ordinary imagery; use optional
   device depth/AR only as additional measurements.
3. Produce an editable package containing a room shell, placeable hero objects
   with LODs and collision, and a residual splat for unclassified detail.
4. Separate PBR material inputs from baked illumination where reconstruction
   allows it. Store capture lighting as an editable rig: environment HDRI or
   spherical harmonics, direct sun/window/lamp lights, exposure and white
   balance. Original capture lighting is the default preset. Shadows are
   computed or cached and invalidated when the rig changes.
5. Add collision/navmesh, bounds, spawn and portal anchors, and per-element
   confidence, provenance, rights and privacy metadata. Keep uncertain
   elements editable and reviewable instead of presenting guesses as facts.

Perceived-size LOD applies to mesh density, splat density and texture
resolution both in-world and through an open portal. Reachability and the
active mapped view decide which content to stream; a portal does not define a
separate asset class. Each world/worldd owns and serves its own resulting
bundle. A neighbouring world can replicate or serve it only under an explicit,
scoped, unexpired destination-owner grant to that exact worldd identity; a
portal link is not consent. Replicas preserve the destination's signatures,
hashes, version and provenance and disclose stale/degraded state. Write-capable
failover requires separate delegation and split-brain fencing; it is not part
of this capture proposal.

## Tiers

| Tier | Deliverable | Editable lighting |
| --- | --- | --- |
| 0 | Fixed-lighting splat room, bounds and spawn anchor | Captured appearance baked/fixed |
| 1 | Room shell, hero objects with LOD/collision, residual splat, navigation and anchors | Original-lighting preset plus editable environment and direct lights |
| 2 | Fully authored PBR scene with editable materials, lighting and gameplay content | Fully editable, with cached shadows invalidated on rig changes |

## Proposed captured-world bundle

Bundle root: `elsemesh.captured-world/1` with content-addressed files and one
owner-authored source document. The source document is the editable catalogue;
the signed `elsemesh.world/1` manifest remains the runtime authorization and
delivery record. Suggested records:

```json
{
  "protocol": "elsemesh.captured-world/1",
  "capture": {
    "tier": 1,
    "inputs": [{ "id": "sha256:…", "kind": "image/jpeg", "rights": "review-required", "privacy": [] }],
    "reconstruction": { "tool": "…", "version": "…", "settings": {}, "cameraSet": "sha256:…" }
  },
  "elements": [
    { "id": "elsemesh-capture-element:room", "kind": "room-shell", "assetId": "sha256:…", "confidence": 0.96, "provenance": ["sha256:…"], "rights": "review-required", "privacy": [], "bounds": {}, "collision": {}, "navmesh": "sha256:…" },
    { "id": "elsemesh-capture-element:chair", "kind": "placeable-object", "assetId": "sha256:…", "lods": [], "confidence": 0.82, "provenance": ["sha256:…"], "rights": "review-required", "privacy": [], "bounds": {}, "collision": {} },
    { "id": "elsemesh-capture-element:residual", "kind": "residual-splat", "assetId": "sha256:…", "confidence": 0.55, "provenance": ["sha256:…"], "rights": "review-required", "privacy": [] }
  ],
  "lighting": {
    "defaultPreset": "captured-original",
    "environment": { "kind": "spherical-harmonics", "assetId": "sha256:…" },
    "directLights": [], "exposure": 0.0, "whiteBalanceKelvin": 6500,
    "shadowCache": { "assetId": "sha256:…", "invalidatedBy": ["lighting", "geometry", "transform"] }
  },
  "anchors": { "spawn": [], "portals": [] }
}
```

This is a proposal, not a frozen schema. The catalogue should map placeable
objects to ordinary world-source asset-instance and LOD records; room shell,
residual splat, lighting and confidence/provenance remain typed portable
component data until their renderer-neutral contracts are specified for both
WebGPU and WebGL.

## Smallest no-LiDAR prototype to scope after approval

The smallest useful Tier 0/1 investigation is one small indoor room captured
with an ordinary phone video plus a short set of still photos. It should
produce: a local-only capture report and rights/privacy checklist; reconstructed
cameras and splat; one shell plus one hero object if decomposition is viable;
one coarse LOD and collision/navmesh; bounds and spawn anchor; original-light
preset plus one editable light; confidence/provenance records; and a same-view
before/after render. No public hosting, signing, or Sleeper-room use is implied.
The evaluation should measure capture coverage needed, processing time, scale
uncertainty without depth, geometry/texture editability, portal-view LOD,
lighting separation quality, and privacy handling. If decomposition fails,
Tier 0 remains the fallback evidence, not a claim that the splat is editable.

## Gates

- **0% done — Capture authorization:** confirm capture subject, rights, privacy
  and allowed local retention before selecting source imagery.
- **0% done — Prototype scope:** confirm scope and acceptance criteria with
  Edmund before implementing any reconstruction step.
- **0% done — Renderer-neutral contracts:** specify shell, splat, lighting and
  confidence contracts before either renderer receives an adapter.
- **0% done — Local review boundary:** keep reconstruction output unsigned and
  local until the owning world author reviews it and separately authorizes
  publication.
