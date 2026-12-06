# Reproducible graphics review

## 2026-11-20 dynamic Tidewater beach phases: WebGPU and WebGL

Captured the authoritative Tidewater `main` WebGPU build (`4811ba48`), split
ElseMesh WebGPU, and split ElseMesh WebGL (`aa8c7925`) in isolated Chromium on
the same AMD Radeon Graphics host. WebGPU used RADV; WebGL used ANGLE RadeonSI.
All three screenshots use the exact `[15, 3, -58]` camera, yaw `pi`, pitch
`-0.08`, time of day `16.2`, a 1600×813 canvas, scale 1, high quality, and
disabled auto-exposure. The review DOM was hidden, and the browser input seat
was disabled. Each app started at simulation time `1000` and advanced 64
frames, then two groups of 30 frames at approximately `1/60` second per frame.
The three sampled simulation phases were approximately `1001.067`, `1001.567`,
and `1002.067` seconds; the WebGL samples were within 0.004 seconds of the
WebGPU samples.

![Authoritative Tidewater main WebGPU beach, dynamic phase 0](images/tidewater-main-beach-dynamic-2026-11-20.png)

![Split ElseMesh WebGPU beach, dynamic phase 0](images/elsemesh-split-webgpu-beach-dynamic-2026-11-20.png)

![Split ElseMesh WebGL beach, dynamic phase 0](images/elsemesh-split-webgl-beach-dynamic-2026-11-20.png)

The matched Tidewater-main/split WebGPU full-frame MAE is `0.159`, `0.140`,
and `0.133/255` across the three phases. Split WebGPU/WebGL is `18.748`,
`18.851`, and `18.827/255`; the regional mean across phases is `19.82/255`
for sky, `24.09/255` for open sea, `26.27/255` for swash, `14.11/255` for
sand, and `22.93/255` for the pier. WebGL remains visibly darker, its cloud
shapes and canopy differ, and the ocean/swash appearance is not aligned with
WebGPU. The earlier apparent spray mismatch between Tidewater `main` and split
WebGPU came from screenshots taken at different simulation phases. WebGL does
install a separate breaker presentation: its island-ocean adapter adds
terrain-sampled spray points and a shoreline-driven breaker-lip mesh. That is
not the WebGPU `Breakers` simulation; the two backends use distinct particle,
crest, and lip paths. The full-frame comparison does not isolate breaker-spray
parity, so the WebGL spray match remains unverified. A shared, renderer-neutral
breaker input/output contract and a feature-specific conformance fixture are
still needed. Their authored inputs currently diverge as well: WebGPU's
`buildStations()` samples a hard-coded beach interval (`x=-175..195`) at
`0.6 m`, while WebGL extracts terrain contours using a spacing of at least
`max(2 m, terrain.size/256)` and caps the result at 768 stations. A world-owned
shoreline station asset can supply one backend-neutral station set to both
engine presenters and remove the beach bounds from engine code. This is a
measured backend gap, not a Tidewater-main WebGL comparison. Tidewater parity
remains 93%.

### Breaker-state follow-up, 2026-11-20

After the captures above, Tidewater moved its 577 shoreline records into the
signed `wave-breaker-stations/1` asset (`tidewater` commit `a137b46`). The
WebGPU and WebGL world-component adapters now load that same station data.
The WebGL crest solver also re-samples the shore field during its two secant
refinements and applies the crest direction with the same sign as WebGPU.

Two conformance checks now compare the actual state layouts. A synthetic linear
shore field matches across five phases, with every station/wave slot agreeing
and maximum state error under 0.013 m. A second check uses Tidewater's signed
terrain and station assets at phases 1001.067, 1001.567, and 1002.067 seconds;
612, 604, and 614 active slots match, and every matched state value is within
0.03 m. One slot at 1002.067 falls on the `b = -0.6` visibility threshold
(WebGPU `b = -0.5947`) and differs within the documented 0.01 precision band.
This verifies shared station inputs and crest/lip state on the packaged terrain.
At the capture revision, WebGL still evaluated a separate procedural point
field over fixed station samples; the follow-up below replaces that path. These
state tests do not establish visible spray parity or a matched rendered-scene
result; no Tidewater parity percentage changes.

### WebGL spray uses the live crest state, 2026-11-20

The WebGL breaker adapter now builds its lip and spray presenters over one
three-row crest texture. Its 36,928-point Tidewater batch reads the same active
station/wave slots and crest positions as the WebGL lip mesh; the independent
terrain-sampled spray field and its duplicate shoreline-phase formula have
been removed. The isolated SwiftShader render fixture compiled both programs
and changed 5,299 pixels across its 50-station scene. That proves the shared
state path renders, not that its spray shape, density, timing, or appearance
matches Tidewater `main` WebGPU. An AMD production-scene comparison remains
required; no Tidewater parity percentage changes.

## 2026-11-20 matched split beach view: WebGPU and WebGL

Captured ElseMesh source revision `4b4e0f1f` in isolated Chromium on AMD
Radeon Graphics. The WebGPU capture used RADV through Vulkan; WebGL used
RadeonSI through ANGLE. Both used the `beach` pose (`[15, 3, -58]`, yaw
`3.14`, pitch `-0.08`, time of day `16.2`), fixed simulation time `1000`, a
1600×813 canvas at scale 1, high quality, and auto-exposure disabled. Each
renderer ran separately in the same no-input Weston display. The screenshot
capture path and viewport matched; non-canvas UI was hidden through that
browser's DevTools session. The page's normal host input seat remained disabled.

![ElseMesh split WebGPU beach at 4b4e0f1f](images/elsemesh-split-webgpu-beach-4b4e0f1f-2026-11-20.png)

![ElseMesh split WebGL beach at 4b4e0f1f](images/elsemesh-split-webgl-beach-4b4e0f1f-2026-11-20.png)

The WebGL image is visibly darker and less blue across the scene, has chunkier
clouds, and uses low-poly sphere-lobe crowns where WebGPU uses its octahedral
canopy impostors. The fixed-exposure RGB MAE is `18.54/255` over the canvas.
For sky `(100,100)-(1500,330)`, mean RGB is `(125.1,159.6,189.6)` in WebGPU
and `(112.0,145.4,176.2)` in WebGL; open sea `(500,340)-(1100,410)` is
`(111.0,146.8,164.2)` vs `(95.2,130.2,148.3)`; swash `(200,410)-(1400,500)`
is `(173.8,180.0,180.1)` vs `(154.6,153.9,150.7)`; sand
`(200,540)-(1400,813)` is `(213.1,194.9,160.2)` vs `(201.1,181.5,148.8)`.
These are diagnostic screen-space values, not calibrated color measurements.
They confirm current backend divergence at this pose; they do not compare the
current WebGPU capture directly with Tidewater `main`, whose matched source
comparison is documented above. No global grade adjustment is justified from
this measurement alone. The canopy migration must define one signed,
renderer-neutral content contract and have both ElseMesh adapters consume the
same canopy assets before removing the current world-owned presenters. Clouds
and shoreline materials need the same matched review after their shared inputs
are defined.

## 2026-11-19 authoritative Tidewater beach: WebGPU

Compared the split ElseMesh build at `65d2b30b` with the authoritative
`dgreenheck/tidewater` `tidewater/main` ref at `4811ba48`. Both used Chromium
156 on AMD Radeon Graphics (RADV RENOIR), WebGPU, a 1600×813 output, the exact
`beach` pose (`[15, 3, -58]`, yaw `3.14`, pitch `-0.08`, time of day `16.2`),
exposure `0.55`, auto-exposure enabled in both builds, and 64 settling frames
with `dt=0` and simulation time `1000`. The runtime uniform reported
`autoExposure.enabled=1` in each build. Both images are the scene output without
the DOM HUD, captured through the respective benchmark harnesses. The exported
source revisions and rendering setup were kept separate from the active source
checkout.

The matched images confirm that split WebGPU is very close to the original:
full-frame RGB mean absolute error is `0.349/255`. ROI MAE is `0.26` for sky,
`0.76` for open sea, `0.59` for swash, `0.24` for wet sand, `0.21` for dry
sand, and `2.32` for the pier. Mean full-frame RGB differs by only
`(-0.15, -0.19, -0.24)` (split minus Tidewater) for revision `65d2b30b`.
That result applies to that captured revision only; a later current-source
capture has a separate color offset recorded below. The earlier `5.01/255`
result came from disabling auto-exposure only in the split capture; it was not
a valid default-render comparison. These are diagnostic pixel measurements,
not calibrated color values.

![Authoritative Tidewater main WebGPU beach capture](images/tidewater-main-beach-2026-11-19.png)

![Split ElseMesh WebGPU beach capture](images/elsemesh-split-webgpu-beach-2026-11-19.png)

This closes only the matched beach-camera WebGPU comparison for revision
`65d2b30b`. Spray visibility, other world views and assets, LOD transitions,
and split WebGL parity remain open. An exploratory comparison against the
separate pre-split ElseMesh snapshot is not the authority for this visual gate.

## 2026-11-19 split revision 353bac83 beach check: WebGPU and WebGL

Revision `353bac83` rendered the bundled world
`elsemesh:example-island` on AMD Radeon Graphics (RADV RENOIR). Both captures
used a 1600×813 output, the `beach` camera (`[15, 3, -58]`, yaw `3.14`, pitch
`-0.08`), time of day `16.2`, exposure `0.55`, scale 1, and the same local
world route. The WebGPU runtime reported auto-exposure enabled with a measured
multiplier of `1.0`.

The WebGPU image came from `Bench.shots` at fixed simulation time `1000`, with
64 settling frames at `dt=0`. It was captured after the live app had started,
not from a fresh benchmark page, so pre-existing temporal history may affect
this comparison. Against the saved Tidewater main image, full-frame RGB MAE is
`5.47/255`; mean RGB is lower by `(4.73, 4.96, 5.22)` levels. ROI MAE is `5.36`
for sky, `8.68` for surf, `6.11` for shore, and `4.53` for sand. Detaching the
new local ground-cover component for a second capture did not remove the
offset (MAE `5.53/255`). Treat this as a current-source discrepancy to
investigate, not a confirmed exposure fix or a clean fresh-process parity
measurement.

![Current ElseMesh WebGPU beach capture at revision 353bac83](images/elsemesh-split-webgpu-353bac83-beach-2026-11-19.png)

The WebGL page was separately captured at the same camera and time. Chromium
reported `ANGLE (AMD, AMD Radeon Graphics (radeonsi renoir ACO), OpenGL ES
3.2)`. This is a visual inspection capture, not the offscreen `Bench.shots`
output, so no pixel metric is reported. It shows a different canopy and
water/shore appearance from WebGPU. The distant tree crowns are currently
generated as low-segment sphere lobes with hard-coded colors by the
world-owned `worlds/tidewater/renderers/WebGLVegetationPresentation.js` path;
that backend-specific world presenter is migration debt under the
renderer-neutral content boundary.

![Current ElseMesh WebGL beach capture at revision 353bac83](images/elsemesh-split-webgl-353bac83-beach-2026-11-19.png)

## 2026-11-19 village ground-cover parity: WebGPU

Compared the authoritative `dgreenheck/tidewater` `tidewater/main` ref at
`4811ba48` with ElseMesh split revision `63f18831`, using Chromium 156 on AMD
Radeon Graphics (RADV RENOIR), WebGPU, a 2560×1267 output, the same `village`
pose (`[62, 7, -62]`, yaw `0.34`, pitch `-0.12`, time of day `15.5`), and
fixed simulation time `1000`. The ElseMesh runtime now installs the signed
`elsemesh.ground-cover-field/1` component through its normal backend registry;
the view shows the authored grass coverage and LOD models again.

![Tidewater main and split ElseMesh WebGPU village views](images/tidewater-main-vs-elsemesh-webgpu-village-ground-cover-2026-11-19.jpg)

Full-frame RGB MAE is `5.35/255`; mean RGB is lower in the split image by
`(4.26, 4.11, 3.40)` levels. This view therefore still has a small color
difference to investigate. In a separate `dt=0`, `simtime=0` run, toggling
auto-exposure produced byte-identical frames; that is useful evidence, but it
was not the same simulation time as this comparison. Other views, spray
visibility, LOD transitions, shadows, and WebGL parity remain open.

## 2026-11-18 matched hosted beach: WebGPU and WebGL

Captured the same hosted `beach` camera on Chromium 156 at 1600×813, with
`quality=1`, render scale 1, and simulation time 1000. WebGPU ran on AMD RADV
Renoir; WebGL ran through ANGLE/AMD RadeonSI. Both pages loaded
`elsemesh:example-island` and the signed `elsemesh-component:scanned-debris`
with the same 141 placements, four model classes, and three authored mesh LODs.
At this camera, the shared visibility planner selected zero camera-visible
groups for each class on both renderers. That confirms equal planner input and
selection here; it does not yet verify the debris appearance in this view.

The broad beach and pier composition matches, but the rendered color and light
do not: WebGL is darker and less blue in the sky, open sea, swash, wet sand, and
pier. Approximate gamma-encoded screen-space ROI mean RGB values (WebGPU versus
WebGL) were sky `119/156/190` vs `99/136/174`, open sea `114/148/170` vs
`97/134/157`, swash `158/176/177` vs `139/157/163`, wet sand `167/166/166` vs
`152/144/140`, and pier `118/133/133` vs `96/116/120`. Dry sand was closer:
`211/187/137` vs `202/182/149`. These measurements are diagnostic image
samples, not calibrated colorimetric values or an FPS benchmark. The capture
record does not establish that auto-exposure was disabled or that reflection
settings matched. It confirms a visible color difference but cannot isolate
whether lighting, image-based reflections, exposure, or tone mapping caused it.
The shared `?noAutoExposure` review option now disables auto-exposure in both
WebGPU and WebGL while retaining the normal automatic default otherwise. Use it
with `?view=beach&quality&scale=1&simtime=1000` for a fixed-exposure recapture,
and verify shadows/reflections before interpreting ROI color differences.

The WebGPU static-model runtime selected shadow-only batches for the four
scanned-debris classes (`5, 1, 7, 4`). This capture predates `0c3dabde`, which
aligns the generic WebGL adapter with that shared authored shadow-LOD selection.
The capture used the same numeric post-grade defaults now shared by both
backends. The remaining color difference therefore persists with those inputs
and needs a separate lighting, material, or tone-mapping diagnosis; sharing the
defaults alone does not explain or resolve it.
The adapter conformance test, WebGL render fixture (343 foreground pixels, eight
programs, no GL errors), WebGPU render fixture (252 foreground pixels), and
external production build pass after the change. The WebGL shadow-only batch
uses the authored shadow LOD, writes neither color nor depth in the color pass,
and casts through its fade-aware depth material. A matched AMD hosted capture
after this change is still needed to verify the resulting shadow appearance and
cost in Tidewater. Users may tune engine-owned quality controls to meet a
minimum-FPS target, but both backends must keep the same authored objects,
placements, geometry/LOD assets, texture sources, variants, and material
inputs. Quality changes may adjust cost or sample a different mip of the same
texture; they must not switch to a backend-specific content set. Tidewater
parity remains 93%.

[Hosted WebGPU beach](images/tidewater-hosted-webgpu-beach-amd-radv-2026-11-18.png) ·
[Hosted WebGL beach](images/tidewater-hosted-webgl-beach-amd-radeonsi-2026-11-18.png).

### Cloud field source audit

The two renderers currently feed different procedural cloud content to their
sky presenters. Both now consume `CLOUD_PROFILE` for 45% coverage, density
scale 0.07, and a 750–2400 m cloud layer. WebGPU's `Clouds` generates weather,
3D shape/detail, synoptic and fibre fields, an occupancy SDF, and a temporally
accumulated view. The WebGL fallback still generates its own 512² 2D noise and
64³ volume, then marches 12 samples through that shared height range. The
focused source check confirms the shared scalar profile and does not compare
cloud pixels or prove equivalent cloud shapes. This source audit confirms a
remaining cloud-content parity gap; it does not establish the cause of the
beach color differences above. Closing the gap requires a common
renderer-neutral cloud content input or field, followed by matched rendered
views.

## 2026-11-17 hosted WebGL shadow coverage

Hosted WebGL used one 1024² directional shadow map spanning 600 m. In the
hosted `village` capture, the boardwalk and nearby vegetation cast little
legible shadow detail. The engine now shares its renderer-neutral 10/60/400 m
cascade distances and 1/2/4-frame update cadence with both renderers; the
WebGL backend translates that profile through Three.js cascaded shadow maps.
WebGL keeps 1024² maps per cascade, while WebGPU uses 2048².

The before and after captures use the hosted `village` camera (`timeOfDay=15.5`,
`simtime=1000`) at 1600×813. Runtime reported WebGL, hosted world
`elsemesh:example-island`, shadows enabled, three cascades, 394 shadow-casting
meshes, and 543 shadow-receiving meshes. Chromium's WebGL renderer string was
`ANGLE (AMD, AMD Radeon Graphics (radeonsi renoir ACO), OpenGL ES 3.2)`. The
new image shows the boardwalk, buildings, and vegetation shadows. This verifies
the hosted WebGL shadow path in this view; it does not establish full
WebGL/WebGPU appearance parity or a performance change. The instantaneous HUD
sample was 18 fps with 45.2 ms gap, 15.6 ms CPU, and 37.8 ms GPU; no controlled
before/after performance comparison was made.

[Before cascaded WebGL shadows](images/hosted-tidewater-webgl-shadows-before-2026-11-17.png) · [After](images/hosted-tidewater-webgl-shadows-cascaded-2026-11-17.png).

## 2026-11-17 hosted WebGPU shadow restoration

The hosted WebGPU path had two missing pieces: hosted shadow cascades were
disabled, and package GLB meshes kept the engine defaults `castShadow=false`
and `receiveShadow=false`. The first was aligned with the built-in WebGPU
shadow setup in `b4b5627e`; `3a71343e` now applies cast/receive flags to hosted
package meshes and each streamed mesh LOD. The generic `world-object-lod`
test asserts both flags on the base asset and streamed levels.

An isolated AMD WebGPU review captured the `village` view at 2560×1267 and
simulation time 1000. Browser diagnostics identified the Radeon RADV adapter;
runtime state reported WebGPU, shadows enabled, and three cascades. Comparing
the pre-split `23c30bf6` image to the hosted image gives full-frame RGB MAE
4.21/255; before the package-mesh fix it was 8.70/255. The comparison shows
the house, fish-stand, and boardwalk shadows visible in hosted WebGPU in the
same locations as the pre-split reference. It is evidence for this view and
shadow path only: broader view/material parity, wave spray, WebGL comparison,
and performance remain open, so no parity percentage changes.

[Pre-split and hosted shadow comparison](images/tidewater-hosted-webgpu-shadows-2026-11-17.png).

The same review captured one hosted `surf` phase at the same 2560×1267 viewport
and simulation time. Against the pre-split `surf` capture, full-frame RGB MAE
is 2.52/255 and the breaker-band MAE is 2.71/255. The whitewater sheet and
visible breaker shapes are present in both. This is one static phase and does
not establish particle-spray motion or phase-by-phase parity; those checks
remain open.

[Pre-split and hosted surf comparison](images/tidewater-hosted-webgpu-surf-2026-11-17.png).

A fresh hosted WebGPU run then captured `beach`, `surf`, and `swash` in the same
order, with 64 settling frames, `dt=0.5`, and three samples 30 frames apart.
Chromium reported the AMD Radeon RADV RENOIR adapter and WebGPU enabled. The
hosted `beach` sequence follows the same three breaker/whitewater phases as the
pre-split sequence shown in the 2026-11-15 reference sheet. Approximate MAE
after matching the reference JPEG panels to the 1100×544 hosted frames was
2.32–2.44/255 full frame and 2.69–2.81/255 over the shoreline/wave band. The
JPEG contact sheet is a lossy reference, so these numbers are indicative rather
than raw-frame parity metrics. The hosted run also collected `surf` and
`swash`, but no matching raw pre-split sequences are retained for those poses;
their phase parity remains open.

[Pre-split and hosted WebGPU beach spray phases](images/tidewater-hosted-webgpu-wave-spray-phases-2026-11-17.jpg).

## Hosted WebGPU shadows with FPS priority, 2026-11-17

Linux FPS priority previously disabled WebGPU sun shadows both during shadow
construction and when switching graphics priority. Both gates are removed, so
FPS priority can adjust render scale, frame pacing, refraction, and antialiasing
without omitting shadows. `desktop-adaptive-scale.mjs` verifies that switching
to FPS keeps shadows enabled; `hosted-webgpu-routing.mjs` verifies the shared
shadow setup has no FPS-mode disable. Both focused checks and the external
production build passed. Pages deployment run 44108687480 succeeded and
published commit `779c7def` at the configured `https://elsemesh.org/` domain.
This is code and deployment evidence only; no new image was captured, so the
visual result in the FPS profile still needs a fresh review. The wider
WebGPU/WebGL and pre-split parity gates remain open.

## 2026-11-15 matched pre-split and split WebGPU views

The original ElseMesh build at `23c30bf62aae2aefd0f2bcdd3edc650cf960ce3e`
and the committed split build at `2b346e09` were captured in the same AMD
WebGPU browser (RADV RENOIR), at 2560×1267. Each page was freshly loaded before
capture. The static `village`, `pier`, and `beach` views used 64 settling frames
at `dt=0`; full-frame RGB MAE was 1.34/255, 0.31/255, and 0.30/255. The
village crops for the central house, row of houses, and boardwalk were
3.07/255, 2.02/255, and 2.21/255. The
[static comparison sheet](images/tidewater-presplit-split-webgpu-static-views-2026-11-15.jpg)
shows those views.

For animated wave and spray checks, both fresh pages used the same `beach`,
`surf`, `swash` view order, 64 frames per view at `dt=0.5`, then three captures
30 frames apart. `Bench.shots()` advances simulation time continuously across
its view list, so keeping that order identical is required for phase-matched
images. Over the wave/shoreline band, RGB MAE was 0.30–0.33/255 at `beach`,
0.37–0.49/255 at `surf`, and 0.40–2.06/255 at `swash`. Full-frame MAE was
0.10–0.17/255, 0.83–3.20/255, and 0.19–0.66/255 respectively. The
[three-phase beach comparison](images/tidewater-presplit-split-webgpu-wave-spray-2026-11-15.jpg)
shows the matched wave crests and spray.

An earlier animated capture used different view order on the two builds and
was discarded; it shifted the simulation clock before the beach pose. The
static and phase-matched images above are the current evidence. This closes
the sampled WebGPU appearance check for village houses, pier, beach, surf, and
swash; close-up prop/material coverage, other times of day, and WebGL
appearance remain open. The overall Tidewater parity estimate is unchanged.

## 2026-11-15 AMD WebGPU rendered fishing and upgrade

The isolated Weston review browser was explicitly started with Vulkan and
WebGPU enabled, ANGLE on Vulkan, and `/dev/dri/renderD128`. Chromium's live GPU
diagnostics identified `ANGLE (AMD, Vulkan 1.4.354 (AMD Radeon Graphics (RADV
RENOIR)), radv-26.1.6)` and reported WebGPU enabled. This was an AMD hardware
run, not a software renderer fallback.

In the built-in Tidewater scene, real keyboard and mouse input drove fishing
against the production water query. Ten fish were caught through natural bites
and fights, then sold to Joe for $63. The rendered Marta shop accepted the
$60 fishing-line upgrade; the game state afterward showed $5, an empty cooler,
and line level 1 (15 lb mono). The retained
[post-purchase scene](images/tidewater-rendered-webgpu-line-upgrade-amd-2026-11-15.png)
shows the updated shop and live world. The HUD briefly showed about 15 FPS in
this scene; that instantaneous display is not a controlled performance result.

One earlier cast at 17–18 m depth remained in `wait` with a non-finite bite
timer, even though a later sample at the bobber showed fishable bay habitat.
A subsequent cast produced finite natural bites and catches. The landing-time
habitat discrepancy is not yet explained. The rendered real-water catch, sale,
and purchase path was first verified on WebGPU; the AMD WebGL live path is
recorded below. Remaining visual parity checks are still open.

## 2026-11-15 AMD WebGL start interaction crash

The same Weston launcher and `review-browser.mjs` were used with
`?renderer=webgl`. Before the start interaction, ElseMesh reported
`backend: webgl`; `WEBGL_debug_renderer_info` reported
`ANGLE (AMD, AMD Radeon Graphics (radeonsi renoir ACO), OpenGL ES 3.2)`, and
the Weston log identified `/dev/dri/renderD128` and the AMD Radeon Graphics
device. The start screen rendered normally on this adapter.

Five isolated browser profiles were tried: two mouse starts and three Enter
starts. One retry disabled both `Input.requestLock()` and the separate
`WebGLFallback.requestLock()` pointer-lock path. All five Chromium processes
then terminated with the same SIGSEGV: fault address `0x8`, instruction offset
`0xd698ec0` in `/usr/lib/chromium/chromium`. The crash dumps identify each
dedicated review profile. Kernel logs show no OOM kill or AMD GPU reset, and
Weston continued running on AMD.

Inspecting the five retained minidumps confirms the same exception site and
main-thread frame chain in every run. Matching Debian debug symbols resolve the
fault to `views::DesktopWindowTreeHostLinux::LockMouse(aura::Window*)`, called
through Chromium's `RenderWidgetHostViewEventHandler::LockPointer` and
`PointerLockController::RequestToLockPointer`. Each context has `R11=0`; the
faulting instruction is `push 0x8(%r11)` at Chromium 156.0.8078.79 offset
`0xd698ec0`. This confirms that the crash occurs in Chromium's native pointer-
lock path, while the Weston compositor and AMD renderer remain alive.

Source inspection found that `WebGLFallback.requestLock()` called
`Input.requestLock() || canvas.requestPointerLock()`. `Input.requestLock()`
returns no value after issuing its request, so WebGL immediately issued a
second native request. The fallback now makes one request through `Input` and
uses the canvas request only when `Input` is absent; a focused regression check
covers both cases and passes from the external build; the rebuilt production
bundle also succeeds. AMD device selection was already verified and was not the
missing prerequisite. The remaining crash was specific to running the review
in Weston with `--no-input`; its nested window had no pointer-lock seat. The
checked-in launcher now supports `WESTON_ENABLE_INPUT=1` while retaining its
no-input default for other reviews.

## 2026-11-15 AMD WebGL rendered fishing and upgrade

After rebuilding the committed WebGL pointer-lock fix, a fresh browser profile
started the built-in Tidewater world on the AMD Radeon through ANGLE GL. With
the input-enabled Weston session, the start control acquired pointer lock and
the browser remained alive. Real keyboard and mouse input moved down the pier,
cast to bay-only water at about 4 m depth, waited for natural bites, struck,
and reeled through the tension band. The six catches were a 0.70 kg mullet
($4), two jacks (5.77 kg/$35 and 1.74 kg/$10), two sergeant majors
(0.21 kg/$1 and 0.10 kg/$1), and a 1.01 kg yellowtail ($12), totaling $63.

The rendered Joe panel sold all six fish for $63. The rendered Marta panel then
accepted the $60 fishing-line upgrade; the fresh profile ended with $3, an
empty cooler, and line level 1 (15 lb mono). This matches the WebGPU run's sale
and upgrade amounts. Its recorded $5 ending balance is not directly comparable:
the WebGL profile started at $0, while the WebGPU run's starting wallet was not
recorded and Tidewater saves the wallet per browser profile. The retained
[WebGL post-purchase scene](images/tidewater-rendered-webgl-line-upgrade-amd-2026-11-15.png)
shows Marta's upgraded stock and the $3 balance. This closes the real-water
WebGL catch, sale, and upgrade gate; remaining view/material and controlled FPS
comparisons are still open.

## 2026-11-15 AMD fresh-profile wallet baseline

Separate temporary Chromium profiles were opened in the named, input-enabled
1600×900 Weston display; both page captures are 1600×813. CDP
`SystemInfo.getInfo` identified AMD Radeon
Graphics (RADV RENOIR), with `webgpu` enabled, for the WebGPU run. The WebGL
canvas reported `ANGLE (AMD, AMD Radeon Graphics (radeonsi renoir ACO), OpenGL
ES 3.2)` through `WEBGL_debug_renderer_info`. Both profiles entered the
built-in Tidewater world and showed a starting wallet of `$0` and an empty
30 kg cooler. This establishes the current fresh-profile baseline for both
renderers; it does not recover the unrecorded initial balance from the earlier
WebGPU sale/upgrade run, so that run's `$5` ending balance cannot be compared
directly with WebGL's `$3` ending balance. The onboarding panel remained visible
in these captures; they are wallet-state evidence, not matched visual or FPS
captures.

[Fresh WebGPU profile](images/tidewater-fresh-wallet-webgpu-amd-2026-11-15.png),
[fresh WebGL profile](images/tidewater-fresh-wallet-webgl-amd-2026-11-15.png).

## 2026-11-15 AMD straight spawn-to-pier walk

The live walk reproduced the player's route from the default start. Before the
fix, the start was at `x=53.6` while the pier stairs and deck were centered at
`x=55` with a 1.3 m half-width. Straight-ahead movement left the player beside
the deck; live state reached submerged terrain and no walkable collider. The
Tidewater-authored built-in start and signed world spawn now share the pier
centerline. A fresh WebGPU profile started at `[55, 2.46, -77]`; after walking
straight with sprint, the player was at `[55.98, 2.3, -60.38]` and the live
collider reported the 2.3 m deck. A separate fresh WebGL profile started at
the same `[55, 2.46, -77]`; it reached `[55, 2.3, -59.06]` with the same live
deck height. Both runs used the AMD Radeon through the configured ANGLE paths.
This verifies the start-to-deck movement and collision in both renderers. The
captures are movement evidence, not matched camera/material comparisons or a
fishing-path parity result.

[WebGPU walk](images/tidewater-pier-start-webgpu-amd-2026-11-15.png),
[WebGL walk](images/tidewater-pier-start-webgl-amd-2026-11-15.png).

## 2026-11-14 Tidewater procedural vertex-color correction

The split Tidewater geometry builder emitted authored vertex colors as a custom
`tint` attribute, while the shared `elsemesh.material-graph/1` `colorRGB` input
reads the standard `color` attribute. That contract mismatch left procedural
village and rowboat meshes without their authored paint in the shared material
graphs. Tidewater's `Batch.build()` now publishes those same values as
`color`; its internal tint buffer remains available to the GLB exporter. The
Tidewater material test checks the emitted RGB values and compiles the shared
graphs for both WebGPU and WebGL. A live AMD WebGPU check confirmed that the
procedural meshes now carry `color` and the rowboat paint is restored.

A second issue was the shoreline runup default: commit `15279077` changed the
shared coefficient from the pre-split WebGPU value `1.0` to `0.65` while
aligning hosted WebGL. The swash shader multiplies its runup by this coefficient,
so the split swash sheet receded during later wave phases. Restoring `1.0`
returns both renderer paths to the pre-split value. The
[`ocean-shore-runup-contract`](../test/ocean-shore-runup-contract.mjs) test
checks that WebGPU and WebGL consume the shared value.

The corrected split build was compared with pre-split ElseMesh
`23c30bf62aae2aefd0f2bcdd3edc650cf960ce3e` in the same browser on AMD Radeon
Graphics (RADV RENOIR). Both used WebGPU, 2560×1267 raw render-target captures,
the same beach and `swashAbove` poses at time of day 16.2, 64 settling frames,
then two samples 30 frames apart at `dt=0.5`. RGB MAE over the full images,
scaled to 8-bit channel values, was `0.12, 0.14, 0.19` for the three beach
phases and `0.40, 0.70, 0.44` for the three `swashAbove` phases. The matched
[phase-2 beach comparison](images/tidewater-presplit-split-webgpu-beach-phase2-2026-11-14.png)
shows the swash sheet, and the
[boat comparison](images/tidewater-presplit-split-webgpu-boats-phase0-2026-11-14.png)
shows the restored painted hulls.

Tidewater's WebGL/WebGPU shoreline query and production boat harness also
passes: 13 terrain samples have 0.0094 m height MAE (0.0504 m max); the
18-second production boat trace ends 0.103 m apart, and the wake-enabled trace
stays within 0.084 m. This harness checks query and gameplay behavior, not live
WebGL image parity. Other views/materials, live WebGL appearance, and
supported-hardware FPS remain open.

### WebGL surf-medium follow-up

WebGPU adds shallow-water sediment and bubble scattering from the authored
shore exposure; WebGL had omitted that optical term. WebGL now uses the same
depth fade, exposure channel, shared turbidity default, and absorption/scattering
coefficients. The focused contract, WebGL FFT shader render, and external
production build pass. A live AMD ANGLE GL capture at `swashAbove`, simulation
time 1000 s, and a 1600×813 canvas showed Rec. 709 means of 113.0 in open sea,
215.0 in the swash, and 199.9 on dry sand, versus 129.5, 195.4, and 181.9 in
the pre-split WebGPU capture. Relative to the prior WebGL capture, open-sea
luminance rose from 108.9 to 113.0, while swash and dry-sand means were
unchanged. These screen captures include each backend's color pipeline, so the
measurements are diagnostic rather than pixel-exact. The coefficient path is
now present, but the visual gap remains: investigate water reflection/lighting
and the terrain wet-sand/material path before calling WebGL parity complete.
[Current live WebGL capture](images/tidewater-split-webgl-swash-above-surf-medium-2026-11-14.png).

### WebGL refraction-source follow-up

The original WebGPU water samples a separate below-water-only refraction pass.
WebGL had instead built transmitted light mostly from a flat seabed-color map
with a fixed blue-green tint. WebGL now transmits its rendered refraction sample
and no longer binds that seabed-color map to the water shader. This restores
visible underwater stones and seabed detail. The matched AMD ANGLE GL capture
at the same pose, time, and canvas measured 144.9 open-sea, 219.3 swash, and
199.9 dry-sand Rec. 709 means, versus 129.5, 195.4, and 181.9 in the pre-split
WebGPU capture. The sea and swash now overshoot luminance, and the dry-sand gap
is unchanged. Screen captures include backend color pipelines, so these means
are diagnostic. WebGL still samples the full scene copy rather than a guarded,
below-water-only scene; underwater lighting and wet-terrain parity remained open at that capture.
[Current refraction capture](images/tidewater-split-webgl-swash-above-refracted-scene-2026-11-14.png).

The follow-up now adds an engine-owned half-resolution WebGL below-water
refraction pass using the same shared 0.4 m clip margin as WebGPU. The focused
render fixture verifies above-water objects are omitted, intersecting geometry
is clipped, submerged coverage remains, and renderer/scene state is restored.
A live AMD capture at the same `swashAbove` pose after this pass measured 145.0,
219.3, and 199.9 for the same regions. This confirms the pass runs but does not
close the color gap. The [current capture](images/tidewater-split-webgl-swash-above-refraction-pass-2026-11-14.png)
is visual smoke evidence, not a performance result. Underwater lighting,
wet-terrain appearance, other views, and supported-hardware FPS parity remain
open.

### WebGL sky fill and foam lighting follow-up

The WebGL terrain used both a sky PMREM and a full-strength hemisphere light
for diffuse fill. The WebGPU terrain gets diffuse sky irradiance through its
shared lighting path, so WebGL was counting ambient sky twice. WebGL now keeps
the hemisphere light only when no sky PMREM is available. At the matched
`swashAbove` pose, open-sea and dry-sand Rec. 709 means moved from 145.0 and
199.9 to 131.2 and 184.3, close to pre-split WebGPU's 129.5 and 181.9. WebGL
swash foam also now receives wrapped directional sun and sky lighting instead
of a constant pale color. The latest capture measures 133.2 open sea, 214.3
swash, and 184.3 dry sand; WebGPU remains at 129.5, 195.4, and 181.9. The foam
change did not close the swash gap. Tidewater's WebGPU path uses the stateful
`SurfFoam` lighting model with relief normals, self-shadowed bubbles, and
forward-scattered thin edges. The last AMD capture predates the WebGL shore-state
port below, so it is not current evidence for that implementation.
These ROI numbers are diagnostic screen captures, not pixel-exact backend
proof. [Last confirmed AMD WebGL capture](images/tidewater-split-webgl-swash-above-sky-ibl-foam-lit-2026-11-14.png).
Other views/materials and supported-hardware FPS remain open.

### WebGL surf-foam pattern port, 2026-11-14

The WebGL water shader now uses the same world-space, dual-phase lace lookup
and coverage breakup as WebGPU `SurfFoam`, instead of a single scrolling lace
sample. It feeds the fallback's analytic breaker and swash values into that
shader path. The WebGL path still has no persistent `ShoreSim` texture or
per-pixel shore-flow state, so flow transport currently uses an explicitly
approximate shallow-water speed estimate. The focused WebGL water render test
compiled and executed this shader, and the external production build passed.
The state-port follow-up below replaces that speed estimate with a persistent
shore-state texture.

### WebGL persistent shore-state port, 2026-11-14

WebGL now maintains an RGBA ping-pong shoreline field: foam, wetness, stranded
residue, and flow speed. Foam advects by the analytic shoreline direction and
the same run-up-speed equation as WebGPU's swash solver; the water shader
consumes that state and the terrain reads wetness from the green channel. The `webgl`
terrain GPU fixture verifies initial foam/wetness/flow, wetness decay to 0.941
after two seconds against the expected 0.931, and nonzero stranded residue.
The WebGL water shader render and external production build also pass. WebGL
now shares the breaker profile, wave arrival and amplitude inputs, depth-blended
particle flow, and mottled breaker/swash foam generation with WebGPU. Spray
deposits and `SurfFoam` relief lighting remain unmatched.

The earlier note that `/dev/dri` was unavailable was incorrect: the AMD render
node is accessible when Chromium is launched in the named Weston Wayland
session. Fresh captures from source revision `63d08782` verify WebGL on AMD
Radeon via ANGLE/GL and WebGPU on AMD Radeon Graphics (RADV RENOIR) via
ANGLE/Vulkan. Both use the `swashAbove` pose, 16.2 time of day, and 1600×813
canvas. Each run advanced for about five seconds after starting at simulation
time 1000 s so the persistent shoreline state could initialize. The separate
runs were not phase-locked, so the screen measurements are diagnostic, not a
pixel-parity result. Rec. 709 ROI means for open sea, swash, and dry sand are
94.6, 181.0, and 150.7 in WebGL, versus 122.3, 190.7, and 182.3 in WebGPU.
WebGL still shows a substantial sea and sand color gap and darker vegetation;
parity remains incomplete.
[WebGL capture](images/tidewater-split-webgl-shore-state-amd-2026-11-14.png),
[WebGPU capture](images/tidewater-split-webgpu-shore-state-amd-2026-11-14.png).
The images include instantaneous FPS overlays and are not controlled
performance benchmarks. Tidewater parity remains 90%.

## 2026-11-14 matched AMD diffuse-light diagnosis

Fresh captures from ElseMesh engine source `b980b40f` and Tidewater source
`fdb5a98d9f4b` use the `swashAbove` camera, fixed simulation time 1000 s, the
same 1600×813 page viewport, and separate WebGL and WebGPU Chromium sessions in
the named Weston display. The WebGL page reported
`ANGLE (AMD, AMD Radeon Graphics (radeonsi renoir ACO), OpenGL ES 3.2)`; browser
`SystemInfo` for WebGPU reported
`ANGLE (AMD, Vulkan 1.4.354 (AMD Radeon Graphics (RADV RENOIR)), radv-26.1.6)`
with `webgpu` enabled. Both browser sessions used the AMD render node. These
are compositor screenshots, so the following channel means are diagnostic and
not pixel-exact renderer comparisons.

Mean RGB values in four fixed screen crops (WebGL vs WebGPU) were:

| Region | WebGL RGB | WebGPU RGB |
| --- | --- | --- |
| Sea (100,300)–(500,700) | 122.5, 141.8, 111.0 | 133.7, 171.4, 151.8 |
| Swash (760,180)–(980,480) | 224.4, 213.2, 192.2 | 227.3, 218.4, 200.5 |
| Dry sand (1180,420)–(1400,620) | 204.8, 182.5, 139.4 | 222.2, 209.7, 185.8 |
| Upper-right vegetation (1100,50)–(1500,200) | 97.5, 88.5, 66.8 | 155.1, 148.1, 115.6 |

The WebGL runtime had exposure 0.55, auto-exposure 1.0, and a sky environment
texture; its hemisphere fill was set to zero. A disposable page-only probe
held the existing hemisphere light at 1.5. This raised dry-sand means to
213.4, 199.0, 166.8 and vegetation means to 106.4, 105.0, 80.1, while the
vegetation still remained much darker than WebGPU. This confirms ambient fill
contributes to the gap, but simply restoring the old fill is not a complete
parity fix. The source paths still differ: WebGPU's shared material hook uses
atmosphere-derived sky irradiance and horizon color, while WebGL standard
materials depend on a sky-cubemap PMREM. Water has a separate atmosphere path.
The next renderer change should align those engine-owned lighting inputs and
verify the resulting materials, instead of changing Tidewater albedo data.

[Matched WebGL capture](images/tidewater-split-webgl-amd-dark-scene-2026-11-14.png),
[matched WebGPU capture](images/tidewater-split-webgpu-amd-dark-scene-2026-11-14.png).
The temporary lighting probes were not saved as accepted output and did not
modify source. No parity gate or percentage changed; Tidewater parity remains
90%.

### Atmosphere diffuse translation follow-up

The engine now feeds WebGL standard/physical and diffuse-only materials the
atmosphere sky-irradiance and horizon outputs used by the WebGPU lighting hook.
The WebGL sky PMREM remains responsible for reflected radiance; its diffuse IBL
contribution is replaced, so this does not add a second ambient fill. The engine
composes the adapter with existing material shader hooks and applies it as
streamed scene nodes are added. A focused fixture checks the WebGL shader
translation, preservation of PMREM reflections, hook composition, and late
material additions. The production build and focused lighting tests pass.

The follow-up was captured on the same AMD Weston setup at `swashAbove`, fixed
simulation time 1000 s, and a 1600×813 canvas. WebGL reported AMD Radeon via
ANGLE/RadeonSI; browser-level WebGPU `SystemInfo` reported AMD Radeon Graphics
via RADV/Vulkan with `webgpu` enabled. Against the earlier WebGL capture, the
four diagnostic RGB crops moved from 122.5/141.8/111.0 to 124.8/147.2/121.4
for sea, 224.4/213.2/192.2 to 225.0/215.6/198.8 for swash,
204.8/182.5/139.4 to 206.4/189.2/159.1 for dry sand, and
97.5/88.5/66.8 to 99.2/93.8/76.2 for upper-right vegetation. The current
WebGPU crops are 133.7/171.4/151.8, 227.3/218.4/200.5,
222.2/209.6/185.8, and 155.1/148.0/115.6, respectively. The diffuse change
brightened those WebGL regions, but vegetation and sand remain visibly darker
than WebGPU; this does not close renderer parity. The captures are compositor
screenshots with different backend color pipelines, so the crop values are
diagnostic rather than a pixel-exact conformance result.

[Current WebGL capture](images/tidewater-split-webgl-amd-atmosphere-diffuse-2026-11-14.png),
[current WebGPU capture](images/tidewater-split-webgpu-amd-atmosphere-diffuse-2026-11-14.png).
No parity gate or percentage changed; Tidewater parity remains 90%.

### WebGL atmosphere lighting route, 2026-11-15

The first live material-lighting patch added atmosphere light to Three.js's
plain `irradiance` accumulator. A closer read of the installed Three.js 0.180
chunks showed that this is the path used by Lambert/Phong, while physical
materials resolve `iblIrradiance` through `RE_IndirectSpecular`; that physical
function uses its IBL irradiance for both multiscatter-compensated indirect
diffuse and specular. The WebGPU physical material uses the same compensated
environment diffuse model. WebGL now supplies atmosphere irradiance through
`iblIrradiance` for Standard/Physical materials and through plain `irradiance`
for Lambert/Phong, retaining PMREM radiance for reflections. The new test
asserts those installed Three.js shader relationships and PMREM separation.

The WebGL atmosphere also now renders its horizon LUT during construction.
Previously that target was only updated after a sun-direction change, leaving
the initial horizon sample uninitialized when startup used the existing sun
direction. Focused material-lighting and LUT-initialization checks pass, as does
the external production build.

A fresh production capture used the named Weston Wayland display, Chromium's
native Wayland path, ANGLE/RadeonSI (`AMD Radeon Graphics (radeonsi renoir
ACO)`), and `/dev/dri/renderD128`. It shows the `swashAbove` view at simulation
time 1000 s on a 1600×813 canvas. The live scene confirms that 261 meshes,
including the WebGL palm/tree batches, received the engine hook; the hemisphere
fill is zero and the atmosphere is enabled. Its
four fixed crop means (WebGL vs pre-split WebGPU) were:

| Region | WebGL RGB | WebGPU reference RGB |
| --- | --- | --- |
| Sea | 124.9, 147.3, 121.5 | 133.7, 171.4, 151.8 |
| Swash | 225.0, 215.6, 198.9 | 227.3, 218.4, 200.5 |
| Dry sand | 206.4, 189.5, 159.2 | 222.2, 209.7, 185.8 |
| Vegetation | 99.7, 95.8, 76.6 | 155.1, 148.0, 115.6 |

The corrected physical IBL route does not materially change these screen
regions, and the vegetation and sand gaps remain. This capture verifies the
AMD review configuration and current output; it does not establish parity or
performance. Tidewater parity remains 90%.
[AMD WebGL capture](images/tidewater-split-webgl-amd-atmosphere-physical-ibl-2026-11-15.png).

### Rendered vendor interaction check, 2026-11-15

The production build stamped `3de22a1b` was opened at its ordinary Tidewater
spawn, without a named review camera or fixed simulation time. Both checks used
the same isolated Weston Wayland display, 1600×813 canvas, and AMD device.
Chromium reported ANGLE/RadeonSI for WebGL and browser-level ANGLE/Vulkan
`AMD Radeon Graphics (RADV RENOIR)` with WebGPU enabled for WebGPU.

In both renderers, actual arrow-key look, WASD movement, and the E interaction
key walked the player from the authored start into Joe's range; his rendered
fish-buyer panel opened. The player then crossed the rendered scene to Marta;
her upgrade list opened in both. At interaction, Joe was 1.60 m away in WebGL
and 1.45 m in WebGPU; Marta was 1.56 m away in WebGL and 2.13 m in WebGPU.
The WebGL run showed about 16–27 FPS and WebGPU about 7–14 FPS during these
interactions. These changing HUD readings are observations, not a controlled
performance comparison. The cooler was empty, so this run did not catch or sell
a fish or buy an upgrade. Existing signed-Worker browser coverage still tests
those gameplay actions with synthetic water and a HUD fixture.

The two captures confirm that the fish stand, chandlery, and their panels are
present and usable in the fully rendered scene on both backends. The shoreline,
vegetation, building materials, and performance still differ visibly, and the
two sequential captures are not a pixel-matched comparison against the
pre-split WebGPU baseline. Tidewater parity remains 90%.
[WebGL Marta shop](images/tidewater-rendered-webgl-marta-shop-amd-2026-11-15.png),
[WebGPU Marta shop](images/tidewater-rendered-webgpu-marta-shop-amd-2026-11-15.png).

### Matched AMD frame-time sample, 2026-11-15

I measured 20 seconds of `requestAnimationFrame` intervals at the stationary
`swashAbove` view, simulation time 1000 s, and 1600×813 canvas after an 8-second
startup warmup. The split build was `3de22a1b`; its WebGPU browser reported the
AMD RADV Renoir adapter and `webgpu` enabled. The pre-split build came from
`23c30bf62aae2aefd0f2bcdd3edc650cf960ce3e`. All 765 tracked file blobs in its
existing isolated build tree were checked against that commit before the build.
Both WebGPU samples used full render scale. The current WebGL run used the same
view, time, canvas, Weston display, and RadeonSI device.

| Build/backend | Frames | Mean frame interval | Median | 95th percentile |
| --- | ---: | ---: | ---: | ---: |
| Pre-split WebGPU, `23c30bf6`, start dismissed | 194 | 104.2 ms (9.6 FPS) | 99.4 ms | 206.4 ms |
| Split WebGPU, `3de22a1b`, start dismissed | 256 | 78.2 ms (12.8 FPS) | 77.3 ms | 150.9 ms |
| Split WebGL | 474 | 42.3 ms (23.7 FPS) | 40.9 ms | 67.9 ms |

The matched split sample is faster than this pre-split sample, but the result is
not stable enough to attribute to the code change. A first pre-split run left
its older start overlay visible and measured 82.9 ms mean / 79.6 ms median;
after dismissing that overlay, the repeat measured 104.2 / 99.4 ms. That
26%-scale variation makes the single paired difference inconclusive. Neither
pre-split run reproduced the remembered 27 FPS. The measured WebGPU GPU
timestamps ranged about 70–130 ms while CPU work stayed around 8 ms, indicating
a GPU-bound render. WebGL is faster here but its vegetation and material detail
remain visibly different.

The static `simtime` view keeps frame `dt` at zero, so it does not exercise the
normal gameplay-time workload or adaptive LOD warmup. The current split build
was in Visual Quality mode at render scale 1 with render-load bias 0. FPS mode
does enable adaptive LOD, but it also starts with a 0.7 canvas scale and turns
off TAA and shadows, so that is not a resolution-preserving comparison. These
samples are from one review host and do not establish device-wide performance
acceptance. Tidewater parity remains 90%; supported-hardware gameplay
performance and the visible material gap remain open.

### Repeated AMD WebGPU pass profile against the pre-split build, 2026-11-15

I repeated the comparison with the existing `?bench` timestamp profiler so the
same render passes could be compared directly. Chromium ran through native
Wayland in the dedicated Weston display; browser-level CDP reported
`ANGLE (AMD, Vulkan 1.4.354 (AMD Radeon Graphics (RADV RENOIR)), radv-26.1.6)`.
The split source was `18705823`; the pre-split build was the retained
`23c30bf62aae2aefd0f2bcdd3edc650cf960ce3e` build. Each run used the `swashAbove`
camera, 1600×813 output, default visual-quality settings, 90 warm-up frames,
then 120 measured frames at `dt=1/60`. I used the same benchmark implementation
from the pre-split build and from the split build, overriding only its output
size to keep the earlier comparison's resolution.

| Build | Run GPU averages | Median run GPU average | Median of per-run frame medians | Median CPU frame |
| --- | --- | ---: | ---: | ---: |
| Pre-split WebGPU | 82.84, 77.70, 77.18 ms | 77.70 ms | 75.69 ms | 8.27 ms |
| Split WebGPU | 77.65, 81.08, 76.91 ms | 77.65 ms | 75.30 ms | 7.60 ms |

The median run averages differ by 0.05 ms (about 0.1%), much less than the
run-to-run spread. The average across the three runs is 79.24 ms pre-split and
78.55 ms split. The largest individual pass costs were also nearly unchanged:
opaque averaged 22.31 ms pre-split / 22.10 ms split; water plus transparency
averaged 19.15 / 19.17 ms; TAAU 5.43 / 5.39 ms; refraction 4.83 / 4.79 ms.
This matched AMD workload shows no measurable GPU-frame regression attributable
to the split. It also does not reproduce 27 FPS: pass profiling drives frames
back-to-back rather than measuring display presentation cadence, and both builds
remain GPU-bound in this view. This is one AMD device and one camera, not a
device-wide performance or visual-parity result. Tidewater parity remains 90%.

## 2026-11-07 Tidewater main beach-grit baseline

The baseline was rendered from the original `tidewater/main` ref at
`4811ba48d795197de5621985f404e765c0b7c0ef`, with WebGPU. The ElseMesh image is
the signed `elsemesh:example-island` package rendered through hosted WebGL. Both
use the named `beach` camera (`[15, 3, -58]`, yaw `3.14`, pitch `-0.08`) and
time `16.2`, at 1588×867. Hosted WebGL's player grounding moved its camera to
`y=2.823`, so the pair differs by 0.177 m vertically; the pose is close but
not exact.

The original `PebbleField` uses 4 m blue-noise patches with 18 cobble, 44 chip,
and 150 small-pebble slots. Hosted WebGL now uses that same slot layout,
category-specific signed density channels, hash inputs, size ranges, and
distance fades. The live hosted session loaded the 1024×1024 authored density
asset and created 2,169 debris instances. The image now shows fine scattered
beach grit instead of the oversized isolated stones from the prior built-in
WebGL fallback capture.

The source audit used this Tidewater `main` commit as the authority. Its
`PebbleField.js` matches the current WebGPU field implementation except that
ElseMesh supplies its packaged terrain detail texture. Both renderer paths now
use the same engine-owned category-specific stone and shell-chip geometry
generator. A direct source comparison matches representative Tidewater stone
positions, normals, UVs, and indices within Float32 precision. The hosted
WebGL beach uses the same authored categories/variants, density selection,
region-dependent stone palette, shell hues, nearshore darkening, and 0.8 base
roughness; its live field merged 2,169 details into one 25,083-vertex mesh.
Hosted WebGL now samples the exact packaged 512×512 terrain detail texture with
the source's triplanar coordinates and weights, then applies its base stone
roughness, detail modulation, bump, wet darkening, and wet roughness response.
The live program contains those shader paths, links successfully, and reports no
program info log. The render still approximates source-specific pits, veins,
contact dusting/AO, and shell glass/pumice variants. The two hosted captures
show the successive geometry and detail-texture passes; a matched pixel
comparison of the beach-grit region remains open against the upstream image
above. Sky, water, shoreline, terrain, wood, and supported-hardware FPS gates
also remain open.

![Original Tidewater main WebGPU beach](images/tidewater-main-webgpu-beach-2026-11-07.png)

![ElseMesh hosted WebGL beach](images/elsemesh-hosted-webgl-beach-2026-11-07.png)

![ElseMesh hosted WebGL beach after matching the Tidewater pebble palette](images/elsemesh-hosted-webgl-beach-pebble-material-2026-11-07.png)

![ElseMesh hosted WebGL beach using the packaged terrain detail texture](images/elsemesh-hosted-webgl-beach-terrain-detail-2026-11-07.png)

The lower-right `61c122a1` badge is the reused Vite server's startup revision;
the review page served the newer source working tree.

## 2026-11-07 WebGL HDR scene-color water correction

The original Tidewater main WebGPU image above remains the appearance baseline.
In the split WebGL path, enabling the HDR post-processing target changed
`uSceneColor` from the old sRGB framebuffer copy to a linear `NoColorSpace`
texture. The water shader still decoded both samples as sRGB, darkening its
refraction and screen-space reflections. The shader now decodes only the legacy
framebuffer path; the HDR path samples linear color directly.

The isolated WebGL2 review reached the named beach pose
(`[15, 2.823, -58]`, yaw `3.14`, pitch `-0.08`), reported
`uSceneColorSRGB=0`, and had no GL error. At 1588×780, mean RGB in the same
`(550,350)-(1000,425)` sea crop rose from `(49.1,76.5,88.5)` before the fix to
`(62.7,94.6,107.4)` after it; the original Tidewater main image measures
`(87.6,118.2,127.8)`. These regional means are diagnostic only: the player
camera is 0.177 m lower than the original free camera, and wave phase is not
synchronized. Water color and broader material parity remain open.

![ElseMesh split WebGL beach after linear scene-color fix](images/elsemesh-webgl-water-colorspace-fix-2026-11-07.png)

## 2026-11-07 engine-wide Babylon.js WebGPU prototype

The isolated prototype lives in
[`test/babylon-engine-prototype`](../test/babylon-engine-prototype/README.md),
under ElseMesh rather than a world repository. Its common rendering path uses
Babylon's WebGPU engine, glTF loader, and the existing world connector. It can
select either a local bridge provider or a hosted world's signed
manifest and registered provider modules.

The first bridge-backed result rendered through Babylon using separate clones for
each placement. Its 7–8 FPS result was not a renderer comparison: it used a
different loaded snapshot and was not measured under controlled load. The
initial Tidewater path successfully validated its signed manifest and loaded
29 nearby GLB placements
(2.8 MiB), but the view was mostly empty: required terrain, vegetation, and
village-material presentation are not ported. Its single 17 FPS sample is not
comparable to the bridge-backed sample because scene complexity and competing host
load differed. Those initial runs showed that the shared data boundary can feed
Babylon; they did not establish renderer parity, a performance gain, or a
Tidewater migration.

### Matched bridge scene WebGPU run

On 2026-11-07, the production ElseMesh WebGPU path and Babylon WebGPU prototype
were compared sequentially in the same maximized Weston Chromium process. Both
used the same local bridge provider and browser cache, pose (`[0, 8.62, 90]`,
yaw `3.14159`, pitch `-0.1`, time `16.2`), 1588×780 canvas at DPR 1, and GPU.
Two frozen production snapshots were replayed by exact object/component IDs.
Each renderer was warmed for 30 seconds before a 45-second sample with 180
readings at 250 ms intervals.

| Snapshot (objects/components) | Renderer | Median FPS | Median CPU | P90 CPU | Median GPU | P90 GPU |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Bridge scene initial (72/77) | ElseMesh WebGPU | 13.47 | 10.0 ms | 15.3 ms | 34.08 ms | 36.04 ms |
| Bridge scene initial (72/77) | Babylon WebGPU | 14.35 | 9.5 ms | 14.3 ms | 26.54 ms | 28.11 ms |
| Expanded nearby set (76/118) | ElseMesh WebGPU | 12.81 | 11.9 ms | 16.8 ms | 35.45 ms | 36.37 ms |
| Expanded nearby set (76/118) | Babylon WebGPU | 11.31 | 11.0 ms | 22.6 ms | 48.56 ms | 52.23 ms |

The small initial set favored Babylon in this run; the expanded set favored
ElseMesh, particularly in GPU time. This rules out a general claim that
Babylon is faster from these measurements. Babylon installed 815 visible
placements out of 823 selected in the initial set and 1,088 out of 1,096 in
the expanded set; 8 selected GLBs had no renderable geometry and were skipped
in both cases. Babylon still does not reproduce ElseMesh's world-specific
lighting, post-processing, atmosphere, component behavior, or complete texture
path. The exact object/component IDs, pose, viewport, and GPU were matched, but
the final draw and shading workloads were not pixel- or feature-identical.
ElseMesh sampled GPU timing every 250 ms while Babylon's instrumentation
sampled each frame, so measurement overhead also differs. Treat these results
as a reason to profile representative loads and optimize the current bottleneck
before considering a production renderer migration.

Next evaluation should add or adapt Tidewater's required presentation
components to Babylon, then compare both production backends and Babylon at
matched camera poses, resolution, GPU, and host load. Record first-visible
time, CPU/GPU frame time, memory, draw submissions, and transferred bytes.
Also bundle or explicitly configure Babylon's KTX2 decoder: its default URL is
remote, and an earlier prototype run logged a 404, so compressed-texture support
is not yet verified as self-contained.

## 2026-11-04 WebGL tone-mapping correction

The Reinhard change and its associated capture were based on an incorrect
source reading: WebGPU's final presentation pass uses ACES filmic tone mapping,
not Reinhard. WebGL has been returned to Three.js ACES filmic tone mapping, with
the current app exposure. The saved
[`hosted-tidewater-webgl-reinhard-2026-11-04.png`](images/hosted-tidewater-webgl-reinhard-2026-11-04.png)
is an experiment using the wrong curve and must not be used as parity evidence.

This aligns the tone-mapping curve, but WebGPU also applies GPU-metered
auto-exposure, color grading, vignette, grain, and its own output transfer.
WebGL does not yet share those operations. The previous isolated headless
Chromium capture reached Ready with no JavaScript exceptions, but it cannot
validate the corrected curve or visual parity. The local Chromium WebGPU
attempt fell back because its adapter reports `maxSampledTexturesPerShaderStage
16 < 21` and `maxStorageTexturesPerShaderStage 4 < 5`; a fresh same-host WebGPU
pair remains unavailable.

A fresh headless Chromium run then rendered the hosted signed package with a
confirmed WebGL2 context and reached Ready. The capture uses the signed spawn
and a 1280×720 viewport; the review hid only the start overlay after load. It
is software-backed and is not FPS evidence. One resource request returned 404
(the URL has not yet been identified), with no JavaScript exception. Compared
visually with the saved WebGPU capture at the same spawn and resolution, WebGL
still has turquoise water, broad pale beach bands, and darker, simpler house
and wood materials. The captures were made separately, so this is visual
diagnosis rather than a synchronized pixel comparison.

![Hosted Tidewater WebGL2 after restoring ACES output](images/hosted-tidewater-webgl-aces-2026-11-04.png)

## 2026-10-30 matched hosted WebGPU/WebGL check

Both isolated browsers loaded the same signed Tidewater package and were set
to the same camera pose (`[56.08, 3.92, -55.2]`, yaw `π`, pitch `0`) with an
emulated 1280×720 viewport. The other browser was moved away for each capture
to avoid its remote avatar overlapping the camera. These captures are a visual
diagnostic; they were made at different simulation times and are not a
pixel-difference comparison.

![Hosted WebGPU pier view at the matched pose](images/parity-2026-10-30-hosted-webgpu-pier.png)

![Hosted WebGL pier view at the matched pose](images/parity-2026-10-30-hosted-webgl-pier.png)

The WebGL view has obvious visual differences: the near shore is strongly
striped and pale, and the sea is flatter and darker than the WebGPU view. This
is not visual parity. The 1280×720 captures were taken separately, so wave
phase and other animated details are not aligned.

Source inspection after these captures found a concrete surface mismatch:
`WebGLWaterQuery` used the WebGL GPU FFT, but `WebGLFallback._makeWater()` still
deformed the visible water mesh with five analytic sine waves and derived its
base slope from those same waves. The visible WebGL mesh now samples the same
FFT displacement texture and derives fragment normals from the displaced
geometry. An isolated 192×144 Chromium render compiled all five shader programs
without GL errors; toggling FFT displacement changed 9,268 pixels. This proves
the visible mesh uses the FFT path, not parity with the hosted WebGPU scene.
Color, breaker foam, synchronized wave phase, and performance still need
matched live captures and comparison against the retained pre-split WebGPU
baseline.

After that paired capture, hosted WebGL was updated to consume the signed
terrain package's shore field and to build a high-resolution shore patch from
the packaged sand and height data. The isolated 1280×720 WebGL capture below
loaded both ocean and shore meshes with no unsupported hosted components. It
still shows obvious differences in water color and shape, beach presentation,
terrain, and wood materials. A same-build hosted WebGPU pairing could not be
captured: Chromium exposed the WebGPU API and entered the WebGPU startup path,
but `App.init()` constructed the built-in Tidewater village before loading the
hosted package, then failed because the hosted launch has no local fish
presentation profile (`Cannot read properties of null (reading 'PLACEMENT')`).
This is an initialization coupling to remove, not evidence of missing GPU
support; the WebGL capture does not close visual parity. Vite, the gateway, and
both libp2p transports bound OS-assigned ports for this run; the capture used
the addresses announced at startup rather than reserved port numbers.

![Hosted WebGL pier view after consuming the packaged shoreline field](images/parity-2026-10-30-hosted-webgl-shorefield-pier.png)

A synchronized two-second forward sprint started both players at
`[56.176, 1.633, -65.873]`, facing along the pier. WebGPU advanced 2.253 seconds
of simulation and moved 11.583 m; WebGL advanced 2.111 seconds and moved
10.603 m. Their distance per simulated second was 5.14 m/s and 5.02 m/s
respectively. This is one short walking segment, not broad gameplay parity.
Both browsers were running at very low frame rates together, so this result
does not establish an FPS comparison.

A separate controlled boarding input was then run in each live renderer. From
the same pier-edge player pose (`[57.5, 2.3, 36.5]`, yaw `π`), holding A, Space,
and Shift for 1.2 seconds put both players in `deck` mode with the “Take the
helm” prompt. The runs were sequential, so the boat was at a different wave
phase in each; this confirms the same boarding outcome, not an identical
trajectory or boat motion. At the farther pose `[56.08, 2.3, 36.5]`, both
renderers missed the deck. WebGPU helm entry, matched drive/steer behavior, and
visual checks against the retained pre-split WebGPU baseline remain open.

## 2026-10-30 hosted shoreline field correction

A matched live WebGPU beach capture exposed that the hosted `TerrainGPU` had
only its 1×1 no-shore placeholder. Tidewater's terrain component had constructed
it with no shore field, so the hosted water lacked the incoming-wave direction
and exposure data. Terrain package protocol 2 now includes Tidewater's baked
four-channel shore field, generated from the authored swell direction in its
world repository. The hosted component passes the decoded field to the generic
terrain renderer.

The isolated browser loaded a 512×512 field, built the 128×128 shore-direction
lookup, and activated all 577 hosted breaker stations at the matched beach
pose. The screenshot shows the restored turquoise shallows and breaking foam.
This confirms the shoreline correction against the retained pre-split capture
in [`parity-2026-10-27-webgpu.png`](images/parity-2026-10-27-webgpu.png); it
does not close the remaining water-pattern or multi-view parity checks.

![Hosted WebGPU beach after packaging the shoreline field](images/parity-2026-10-30-webgpu-shorefield.png)

## 2026-10-30 live hosted WebGPU gameplay probes

The isolated WebGPU browser loaded the signed Tidewater package with 38 world
components and 61 content assets. After walking to Joe's fish stand, the
in-world prompt appeared and pressing the use key opened Joe's buyer panel.
The empty-cooler state was shown, confirming the hosted WebGPU interaction path
from avatar proximity through the world behavior to its UI.

The moored lobster boat was then observed without input for 10 seconds (227
samples). It remained marked moored and undriven; planar drift was 0.020 m and
maximum tilt was 8.07 degrees. This checks idle stability only. A later probe
entered the boat through a runtime method rather than normal boarding and did
not keep a matched drive-and-steer input sequence, so it is not underway parity
evidence.

The corresponding hosted WebGL fish-buyer interaction was recorded in the
October 29 runtime check below. These probes close the live fish-stand
interaction check on both backends, but do not establish matched boat driving
or broad gameplay parity.

## 2026-10-30 live WebGL boat boarding input

The hosted WebGL player walked along the pier, jumped onto the moored boat, and
reached the “Take the helm” prompt. Pressing E once changed the player from
`deck` to `boat`, set `driven: true` and `moored: false`, and retained the
“Leave helm” prompt after keyup and a later runtime sample. Before this fix,
the WebGL frame loop did not clear the one-frame `Input.pressed` set; the same
E press could be consumed again on the next frame and immediately leave the
helm. Calling `input.endFrame()` at the end of the WebGL frame restores the
same one-shot input lifecycle already used by WebGPU. This verifies WebGL
boarding and helm entry only; matched WebGPU boarding and underway steering
traces are still outstanding.

## Current WebGPU/WebGL runtime check, 2026-10-29

The signed Tidewater package was served by a temporary local `worldd` profile
and loaded through the external build in Chromium 156 on a headless Weston
display. The browser selected WebGPU for the visual captures. Both used the
named beach pose (`p=[15,3,-58]`, `yaw=3.14`, `pitch=-0.08`, time `16.2`), a
1280×577 CSS viewport, DPR 1, quality priority, and render scale 1. The paired
captures below show the current built-in Example Island and the signed hosted
package; they are diagnostic images, not a pre-split baseline comparison.

![Current built-in Example Island WebGPU beach](images/parity-2026-10-29-webgpu-builtin-beach.png)

![Current signed Tidewater package WebGPU beach](images/parity-2026-10-29-webgpu-hosted-beach.png)

In this run the hosted foreground sand appears smoother, with lower-contrast
fine ripples than the built-in view. The wave and foam patterns also differ,
but their simulation phases were not aligned. Runtime inspection found the same
WebGPU backend, terrain material module list and defines, wind speed/direction,
and sampled heights at five aligned beach points. An earlier offline check
also found the exported heights, normals, splat masks, and detail texture equal
to the regenerated engine inputs. A deterministic follow-up below did not
reproduce the apparent sand difference, so this initial capture is not
sufficient evidence of a sand rendering defect. The water comparison remains
open.

The hosted WebGL runtime was separately checked for content and gameplay, not
visual similarity. It activated all 38 of 38 declared components, constructed
the fish stand, Joe's buyer, Marta's chandlery, and the boat controller, and
opened Joe's buyer panel after a controlled in-range interaction. The registry
registration failure found during this check was fixed in commit `5c24533`; the
focused registry and WebGL content tests plus the production build pass. This
does not establish WebGL visual parity.

### 2026-10-29 deterministic WebGPU follow-up

The apparent hosted-sand difference above did not reproduce in a seeded
`Bench.shots` capture. Built-in Example Island and the signed hosted package
were rendered by WebGPU at 1280×577, render scale 1, with the same beach view,
wind speed and direction, and `G.time=1000`. The hosted package was fully
precompiled and warmed before its capture. Randomness was seeded and the
benchmark used `dt=0`, holding the scene at the same simulation time.

![Deterministic built-in WebGPU beach](images/parity-2026-10-29-webgpu-deterministic-builtin.png)

![Deterministic hosted WebGPU beach](images/parity-2026-10-29-webgpu-deterministic-hosted.png)

An RGB pixel comparison found a mean absolute difference of 0.23/255 across
the beach region and 0.04/255 across the sky; the sea region differed by
2.36/255. The foreground sand therefore appears closely matched in this
controlled run, and the earlier apparent sand-ripple discrepancy remains
unreproduced rather than confirmed. The water still has visible pattern
differences and remains an open parity item. These two current-build captures
do not compare against the pre-split renderer and do not close overall visual
parity.

## Tidewater split runtime parity follow-up, 2026-10-28

The live signed Tidewater package was checked in an isolated Chromium session.
The WebGPU run used the Radeon Vulkan adapter. It connected to
`elsemesh:example-island`,
activated the fishing behavior and hosted boat, and showed the fish stand and
Joe's vendor as active. During a 6.4-second idle sample, the moored boat moved
2.9 cm from its starting position; peak roll was 5.1° and pitch 1.7°.

The same hosted manifest was then loaded with the WebGL fallback. All 38
declared world components were supported, with none omitted. The packaged fish
stand geometry and Joe's vendor loaded; invoking the in-range interaction
opened Joe's buyer panel. In a 4-second idle sample the boat remained moored
and upright (peak roll 9.6°, pitch 5.3°). Focused checks passed for WebGL boat
stability, fish-stand placement and colliders, vendor/gameplay behavior, and
the Tidewater-authored declarative fishing rules.

This verifies the fish stand and idle-boat gameplay paths in both renderers;
it does not close visual parity. The matched WebGPU comparison below still
records small water, foam, shoreline, debris, and minimap differences. The
current WebGL live capture also shows renderer-specific water and ground
artifacts, so WebGL is accepted here for shared content and gameplay only, not
as a visual match to the pre-split WebGPU renderer.

### 2026-10-28 WebGPU terrain follow-up

The built-in Example Island and signed Tidewater package were captured in the
same ElseMesh build with the same WebGPU adapter and beach camera pose
(`p=[15,3,-58]`, `yaw=3.14`, `pitch=-0.08`, time `16.2`). The hosted beach
shows a stronger repeated ripple pattern across the foreground sand. The
water/foam pattern differs too, but its simulation phase was not controlled, so
that part of the comparison is inconclusive.

The sand pattern is a runtime/rendering candidate, not evidence of stale
Tidewater data. A fresh export from the current engine reproduced the checked-in
terrain-surface asset exactly (`sha256:0d22d7f65330eaf827604de10d3d1e77af7c43ad08b1991dca31781129dc037a`),
and the packaged 512×512 detail texture is byte-for-byte equal to the engine's
generated detail texture. A second read-only check reconstructed the built-in
terrain, including the village's pad flattening, baked its normal and splat
maps, and compared all four arrays with the decoded package asset. Heights,
normals, splat masks, and detail texture were byte-for-byte equal. This rules
out those terrain inputs as the source of the stronger hosted ripples, but does
not prove that the live shader inputs and sampling state matched during the
captures. The shared terrain shader deliberately adds fine wind ripples to dry
sand; a controlled runtime comparison still needs to record aligned world
points, height and mask samples, wind state, CDLOD level and morph, and material
defines, then isolate that ripple contribution. This check does not accept
WebGL visual parity; the isolated WebGL capture did not produce a usable world
image.

![Built-in and signed-package WebGPU beach comparison](images/parity-2026-10-28-webgpu-beach.png)

### 2026-10-28 hosted ground and WebGL water follow-up

The signed package was reopened at the named beach pose in an isolated
Radeon-backed Chromium display. A direct provider ID was included in the local
invite. The browser connected to `elsemesh:example-island`; the initial
discovery-only link returned HTTP 400 because no directory was configured.

The live WebGL player had fallen below the signed terrain: at the beach spawn,
the packaged heightfield returned `1.203 m`, while the player's feet had fallen
below sea level. Hosted movement considered object colliders but omitted the
signed terrain heightfield. `Player.updateHostedWorld` now takes the higher of
the signed terrain surface and signed object colliders, without consulting the
hidden local island terrain. In the post-fix sample, the WebGL player's feet
were at `1.203 m` and its camera at `2.823 m` in walk mode.
The WebGPU player was also switched from the named review camera back to walk
mode; it remained grounded on the hosted collision surface at the same spawn.

The hosted WebGL ocean also used an unsubdivided four-vertex plane with no
terrain-height texture, so its deep-water waves covered the beach. It now uses
the packaged height and sand data and a subdivided water surface. The beach and
sky remain visible, though the WebGL shoreline and ground materials still
differ substantially from WebGPU. These matched renderer captures are not the
pre-split visual baseline and do not close parity.

`npm run build`, `node test/world-hosted-player.mjs`, and
`npm run test:webgl-content` passed in the external build tree. The WebGPU
capture retained the beach view; WebGL was grounded and connected to the same
signed world. The WebGL image still shows a pale terrain patch, simplified
hills, and a narrow teal water band compared with WebGPU's broader water,
shallow surf, and foam.

![Hosted Tidewater beach after the shared WebGPU ground fix](images/parity-2026-10-28-webgpu-hosted-ground-fix.png)

![Hosted Tidewater beach after the WebGL ground and water fix](images/parity-2026-10-28-webgl-hosted-ground-water-fix.png)

## Tidewater post-split parity review, 2026-10-27

Compared the pre-split ElseMesh tree at `23c30bf62aae2aefd0f2bcdd3edc650cf960ce3e`
with the packaged `worlds/tidewater` content pinned at
`cbcac318a28ccc0acfc71ee5a0ffa4f95db7b02a`. WebGPU views use a 1280×577 viewport, render scale 1, shadows, TAA, fixed-time
named camera poses, and an isolated headless Weston display with the Radeon
Vulkan adapter. The user's desktop browser and display were not used. The
contact sheet pairs pre-split on the left with packaged Tidewater on the right;
rows run beach, village, valley, and summit.

### WebGPU matched comparison

![Pre-split and packaged Tidewater WebGPU views](images/parity-2026-10-27-webgpu-rtcfix.png)

All four views retain the same broad island composition, terrain, vegetation,
village buildings, boardwalk, beach, pier, and summit inlet. Village and valley
content are especially close. Remaining world-rendering deltas are the water
surface and shallow-water/foam patterns, plus small shoreline and debris
details; they are most noticeable at the beach and summit. The packaged capture
also lacks the pre-split minimap overlay, which is an engine UI difference, not
a Tidewater asset difference. These views support close scene parity at the
checked poses, not pixel identity or parity at every camera position.

The packaged WebGPU page reported `remoteWorldActive: true` with one active
world. The first live check exposed missing `worldId` fields in direct WebRTC
requests; the client now includes the world ID. The response path now sends JSON
text and the client also decodes binary `ArrayBuffer`/`Blob` frames. The live
isolated browser then loaded the packaged manifest over WebRTC and captured all
four views.

### WebGL content and gameplay review

![Packaged Tidewater WebGL views at the four review poses](images/webgl-2026-10-27-review.png)

WebGL was reviewed separately at the same four named camera poses to check
content support and runtime behavior. It is not a visual parity baseline: the
original ElseMesh renderer was WebGPU, and WebGL never achieved visual parity.
The isolated page selected WebGL and reported one omitted package feature. It
used Chromium ANGLE/OpenGL on the Radeon Graphics adapter (Mesa 26.1.6), with
Vulkan disabled, at a 1280×577 viewport and the same four named camera poses.
The fallback shows pale, flat beach ground and dark water; the village view is
under the pier; the valley has oversized vegetation; and the summit view sees
the terrain underside. The omitted package feature is
`elsemesh.village-materials/2` (`elsemesh-component:island-village-materials`).
These are recorded as renderer limitations; they do not define the WebGPU
visual parity target. WebGL acceptance concerns shared world content and
gameplay behavior, including fishing and boat interaction.

The pinned submodule check verified 60 Tidewater assets. `npm run build`, the
full `npm test` suite, and `go test ./worldd` pass from the external build tree
with the shared Go cache configured. The multi-world profile fixture is not part of this renderer review.

The current ElseMesh build accepts review-camera URL parameters so a view can be opened in a local build or the fork deployment:

- `?view=beach` opens the beach and pier overview.
- `?view=village` opens the beach buildings.
- `?view=tValley` opens the mountain valley and trail approach.
- `?view=tSummit` opens the summit.
- `?pose=<URL-encoded-JSON>` restores a captured pose with `p` (three coordinates), `yaw`, `pitch`, and optional `time`. The shape matches the JSON returned by the existing `window.__pose()` review helper.

These opt-in parameters switch to the existing free camera; they do not affect ordinary launches. Named poses also set a fixed time of day, so lighting is consistent across captures.

The upstream `dgreenheck.github.io/tidewater/` deployment does not include these review-camera parameters. A URL such as `?view=beach` there is ignored, so its spawn view cannot be treated as the same pose as one of the named ElseMesh views. Before calling an image comparison like-for-like, arrange for both builds to use the same camera pose, viewport, time of day, render scale, anti-aliasing, shadows, and water-reflection settings. Otherwise report the mismatch and use screenshots only to identify candidate differences.

## Flip7 native Chrome WebGL smoke check, 2026-10-24

The local client ran in Android Chrome on a scrcpy virtual display at
720×1600, density 280, logical display 7, mapped to SurfaceFlinger display ID
`11529215046550001813`. The activity and captures were confined to that
virtual display; neither physical panel was targeted. WebGL mode loaded the
island scene and packaged Whale. A Chrome DevTools camera follow showed the
Whale render underwater, and a forced call to its existing blow effect emitted
visible particles through the new WebGL spray batch. The forced emission checks
the presentation adapter; it does not prove the natural blow timing or particle
physics match the WebGPU spray simulation.

This run exposed and fixed three startup faults in the fallback path: Vite
treated fetched extensionless package assets as JavaScript, the vegetation
loader tried to append scalar `villagePalms` metadata as an array, and the
WebGL water query lacked the `get(slot)` method used by the shared Whale brain.
The Vite raw-byte and URL-module routes, placement append helper, and spray
batch have focused regression tests; the full `npm test` suite and production
build pass.

This is a renderer smoke check, not a matched comparison. It used the built-in
island rather than a hosted package, did not compare against WebGPU at the same
pose, and did not establish lighting, shadow, spray-physics, LOD, density, or
performance parity. The screenshot includes the review UI and is only useful
for confirming that the Whale and emitted particles appeared.

## Flip7 hosted grass-density review, 2026-10-23

The current source was served locally from a temporary, loopback-only Example
Island profile. Its signed manifest included the content-addressed
`grass-density/1` mask. Chrome ran on Rebroad scrcpy commit `b59a3d82`'s
persistent display-only virtual display at 720×1600, density 320, CSS viewport
360×696, DPR 2, and render scale 1. Chrome's activity was verified on logical
display 24; captures used only SurfaceFlinger display ID
`11529215048938202412`. The app showed source stamp `a0034d9a`.

Hosted and built-in renders used pose `[62, 7, -62]`, yaw `0.34`, pitch
`-0.12`, and 15:30. Grass is visible on the beach in both frames, so the
hosted package no longer has the complete grass omission seen in the earlier
2026-10-23 comparison. This confirms rendered grass presence with the packaged
mask; it does not establish matching density at every location, LOD behavior,
other views, or sustained performance. The hosted HUD read about 20 FPS and the
built-in HUD about 18 FPS during these captures; these are individual readings,
not performance acceptance results. See the [hosted frame](images/flip7-hosted-grass-village-2026-10-23.png)
and [built-in frame](images/flip7-built-in-grass-village-2026-10-23.png).

## Flip7 hosted-package renderer fix and matched start view, 2026-10-22

The local hosted Example Island initially stayed black. Runtime logs identified
two failures: the hosted static-fish-props component had no `update()` method,
and the terrain shader combined the hosted heightfield with lighting hooks bound
to the built-in heightfield. The update loop now skips optional component update
methods, and hosted terrain activates underwater and ground-bounce hooks bound
to its own terrain GPU module. `TerrainGPU` also binds its configured detail
texture, so packaged and built-in terrain modules agree on that resource.

On the Flip7, Chrome ran only on scrcpy virtual displays at 720×1600, density
420, CSS viewport 274×505, and render scale 1. The hosted world and built-in
world were captured at position [53.6, 4.53, -77], yaw 3.14, pitch -0.05, and
16:12. The hosted app became active and its render-frame counter advanced past
1,700 without the terrain-binding error. Its HUD ranged from 25 to 34 FPS in
the matched capture; readings varied between captures, so this is not a
performance acceptance result. The authored pier, beach, and ocean appear
broadly similar in the two frames. Small material, shadow, and gameplay
differences still need review. See the [hosted frame](images/flip7-hosted-example-2026-10-22.png)
and [built-in frame](images/flip7-built-in-example-2026-10-22.png).

This verifies the hosted Android start view and a matched-pose Android visual
review. Desktop comparison, other island views, gameplay parity, and sustained
performance acceptance remain open. Chrome's player-presence warning about a
closed direct WebRTC channel also remains; the world render itself continued.

## Follow-up browser check, 2026-10-01

The desktop Chrome tab for `https://rebroad.github.io/tidewater/?view=beach` showed a white 3D view while its ElseMesh HUD and performance panel remained active (10 fps, 466 × 295 render size, 50% scale, shadows and water reflections off). The upstream tab completed startup and rendered the beach scene. The two captures used different viewports and the upstream ignored `?view=beach`, so they are not a like-for-like graphics comparison. This differs from the earlier same-day check, which observed both pages rendering. Root cause of the white current view is unknown; inspect fresh renderer diagnostics before attributing it to the world package or making visual changes. The Flip7 had no ADB device, and SSH to its configured `192.168.192.7:8022` endpoint returned `Network is unreachable`.

Record the browser viewport and Performance-tab render scale with each capture: Linux adaptive rendering can lower internal resolution when it misses its 24 FPS target, while the Android path retains its full-quality settings.

## Browser check, 2026-10-01

The Flip7 was not reachable over ADB or SSH during this check, so Chrome on the desktop was used to inspect both deployed pages. Both started and rendered. The upstream page reported 1166 × 683 render size, 100% scale, shadows on, and water reflections on. The fork page at `?view=beach` reported 466 × 295, 50% scale, shadows off, and water reflections off; its URL-selected view worked. The browser tabs had different viewport sizes, and the upstream ignored the named-view URL, so these captures do not establish visual parity. They do confirm that Linux adaptive defaults visibly change rendering settings; those settings are Linux-only in `src/App.js`, with Android excluded by platform detection. A matched camera and viewport comparison remains required before deciding whether scene content or materials regressed.

## Mountain color parity

The island exporter currently writes its 513 × 513 heightfield as a static GLB with hand-authored `COLOR_0` values. That export choice approximates terrain zones; it is not a limit of export or of GLB. Those vertex colors cannot carry the original shader’s layered detail textures, slope-dependent rock, wetness, triplanar rock, or terrain lighting, so drawing that mesh as the final visual surface made the mountain look flatter and differently colored than upstream.

The signed `elsemesh.terrain-surface/1` component now carries the deterministic heightfield, baked normal/rock/AO and terrain masks, detail texture, palette, and material parameters. The terrain GLB stays for collision and fallback. The exporter test checks deterministic bytes and the versioned original-terrain material profile. Matched-view screenshots against upstream and Flip7 visual confirmation remain outstanding; see [the terrain export fidelity contract](../worlds/tidewater/docs/schemas/terrain-package.md).

## Village texture package

The Example Island village GLBs now embed the portable material textures in signed standard glTF slots. All eight material roles, including wood, use signed `elsemesh.material-graph/1` data compiled by ElseMesh for both backends; the Tidewater material component, profile resolver, and WebGL material adapter have been removed. The 768-node wood graph rendered in the hosted WebGPU and isolated WebGL package fixtures. Matched-camera review against upstream and the Flip7 remains required before claiming visual parity; see [the village material contract](village-material-profile.md).

## WebGL fallback check, 2026-10-10

The hosted page initially reported `WebGL fallback failed (Cannot read properties of undefined (reading 'WebGLRenderer'))` after WebGPU adapter creation failed. `three@0.180` exposes `WebGLRenderer` as a named ESM export, not a default export. Commit `58f253c` changed the lazy import to use the module namespace and added a regression check. The Pages workflow succeeded, and the live page showed build stamp `58f253c8`; its fallback error changed to `WebGL fallback failed (Error creating WebGL context.)`. That confirms the module import defect is fixed and the renderer constructor was reached. This Chrome session has neither a usable WebGPU adapter nor a usable WebGL context, so it still cannot verify scene rendering. No game click or pointer-lock request was used. The separate `npm run test:webgl-backend` check and production build pass.

## WebGL whale shadow follow-up, 2026-10-24

The WebGL whale now has a custom depth material that applies the packaged
height relief and the same animated rig pose used by its visible material.
The focused package test verifies shader injection and that each LOD uses that
depth material. A live compile could not be completed here: Termux Chromium's
headless SwiftShader GPU process exited with code 11, reported
`BindToCurrentSequence failed`, and returned no WebGL context. This does not
verify the rendered shadow or establish whale visual parity.

## WebGL fallback scene and asset path, 2026-10-11

Commit `40554cf` expanded the fallback scene with terrain colors derived from
the packaged terrain masks and height data, multi-scale terrain detail,
camera-following grass, and packaged vegetation placements. The full client
test suite and Vite production build pass from the external build tree, and
`npm run test:webgl-backend` passes. These checks establish that the fallback
code bundles and backend selection works; they do not show how the scene looks
or performs on an actual WebGL context. Matched-view browser verification is
still outstanding, and the earlier browser session had no usable WebGL
context. The optional Blender worker runtime test was also attempted but
could not enter its Bubblewrap namespace in this container; it remains
unverified here.

## Flip7 virtual-display smoke check, 2026-10-10

The deployed `https://elsemesh.github.io/` page was opened in Chrome on the
scrcpy virtual display only (logical display 29, 720×1600; SurfaceFlinger ID
`11529215050196523144`). The start page advanced into the playable island after
a tap explicitly sent to display 29. The resulting view showed the pier, beach,
ocean, HUD, touch controls, and commit badge `e9399014`; the HUD reported
29 FPS. No white-texture failure appeared in that view. This verifies a
single start-area renderer smoke check on the phone. It does not verify the
mountain, trail, village, seabed, boat, LOD transitions, or visual parity.

The original `https://dgreenheck.github.io/tidewater/` page was opened on the
same virtual display and viewport. It initially showed shader compilation at
38%; after loading, it reached its playable pier start view. The two views
show broadly similar pier, beach, and ocean materials, with no white-texture
failure in the ElseMesh view. The current HUD read 29 FPS and the original read
23 FPS at capture time. This is an approximate start-view comparison only:
camera pose, time, exposure, and render settings were not captured precisely
enough to call it a controlled match or sign off on visual parity. The retained
captures show the [current playable scene](images/flip7-virtual-current-2026-10-10.png)
and the [original playable scene](images/flip7-virtual-baseline-playable-2026-10-10.png).
Neither physical Flip7 display was targeted.

## Direct unlisted gateway on Flip7, 2026-10-11

The current hosted client was opened with a direct Example Island invite through
an unlisted Cloudflare Quick Tunnel to the local `worldd` gateway. The public
`/healthz` endpoint returned HTTP 200. No gateway was published to the Worker
directory or DHT; the random Quick Tunnel URL was shared directly for this
test and was not added to project documentation or discovery. The tunnel is
temporary, has no uptime guarantee, and anyone who obtains its URL can reach
the gateway and served content.

Chrome ran only on scrcpy virtual display 30 (720×1600; SurfaceFlinger ID
`11529215048683042661`). The initial invite reached the hosted loading page,
then the playable pier view. The on-screen stamp `8340dfcd` matched the
`main` HEAD at capture time, and the HUD reported about 54 FPS. The pier wood,
beach, and water rendered without the earlier white-texture failure. The
captured view is available at
[the Flip7 direct-gateway screenshot](images/flip7-unlisted-direct-gateway-2026-10-11.png).

This verifies one public HTTPS/WSS gateway path and the start area on one
device. It does not establish an independent-network/NAT test, relay or WebRTC
fallback, portal traversal, matched visual parity against the original, or
persistent gateway availability. A desktop Chrome attempt remains unable to
create either a WebGPU adapter or WebGL context, so it could not render the
scene. During the first phone launch attempt, shell handling split the invite
URL at its `&` separators; quoting the complete remote `am start` command fixed
the test invocation. No source change was needed for that issue.
