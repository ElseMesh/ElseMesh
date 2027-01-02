# ElseMesh implementation status

This document tracks the agreed ElseMesh direction against the current code. It is a progress ledger, not a reduced definition of the project. `elsemesh.` remains the namespace for world contracts; protocol versions identify document structure and interpretation, while authored world content stays in its content repository. ElseMesh is the project and ThruHold is an independently owned world.

## World bridge repositories

World bridge requirements, design, and implementation status are maintained in
the optional world owner's repository documentation,
not in this general ElseMesh status ledger.

## Bridge-driven world selection and entry metadata

The provider evolution is additive: a deployment may configure a default
static package from its local `worlds/` directory, and an explicit
launch/profile override selects a bridge provider without a world-specific
branch in the engine. Entry prompts, choice labels,
stable IDs, spawn poses, and optional avatar palettes are world-authored data
interpreted by a generic ElseMesh chooser. See
[world and network design](world-network-design.md#world-selection-and-world-authored-entry-choices)
for the contract. This is a design requirement, not a claim that an override
or bridge provider is already wired into the normal browser launch.

## Authored entry rules (2026-10-24)

Each world source and signed runtime manifest now requires `maxVisitors` and
`spawnRadius`. Tidewater sets these to 128 visitors and an 8 m horizontal
invitation-spawn search radius. Invitation entry loads collision data around
the authored spawn, sends nearest-first free candidates, and is admitted
atomically by owner presence; the daemon enforces the visitor cap and chooses
the first unoccupied candidate. Entry fails closed if the bounded area is full
or owner admission fails. Portal handoffs keep their mapped arrival pose and
still require destination visitor capacity. The source and runtime document
protocols are now `elsemesh.world-source/1` and `elsemesh.world/1`; these
versions describe structure, not authored world-content revisions.

## Invite- and portal-gated world admission

- **60% done — Closed-by-default invite and portal admission:** `worldd` now treats every
  hosted world as invite- or portal-gated, including worlds with no invite
  file. Gateway manifest and asset requests require an invite content
  capability; HTTP manifest and asset routes do too. Dynamic-world descriptor
  and scoped catalog requests can run after content admission but before first
  presence; spatial cells and leases still require active presence and view
  checks.
  Gameplay presence requires a valid invite admission or recognized identity.
  For ZeroTier TCP gateway connections, libzt attaches the authenticated
  remote NodeID to the accepted socket; `worldd` binds a WorldID-scoped hash of
  that identity to the player. It does not derive NodeID from IP, MAC, or
  browser input. Focused tests and the default `worldd` build pass. On
  2026-12-14, a remote pi3 client received HTTP 200 from the live private
  `/healthz` gateway after its existing ZeroTier interface was temporarily
  enabled, then the interface was restored to down. This verifies TCP route
  reachability only; invite admission and live NodeID-to-player binding over
  ZeroTier remain unverified.
  A browser key provides silent return only after it has been linked to a
  verified identity; an unlinked key cannot extend or replace the bearer
  ticket's optional expiry.
  Portal view now obtains a 90-second source-owner signature,
  bound to the active source presence, browser-key fingerprint, and exact
  reciprocal route, before asking the destination for content. Destination
  admission checks its signed reciprocal route and pinned source-owner PeerID,
  verifies a fresh key proof, and consumes each grant once. Portal-only routes
  must configure the reciprocal IDs/sides, scale ratios, and owner PeerID pin;
  no production portal handoff has been verified yet.

Focused spawn, presence-session, source-manifest, portal, proposal, and
directory-signature tests pass. The complete Go worldd suite passes with
`go test -ldflags='-checklinkname=0' ./... -count=1`; the secure WSS gateway/cache end-to-end test passes with two live visitors
receiving separate spawn positions and a third rejected at the signed cap. The
browser-host worker test also passes. Presence admission candidate selection is
covered across authenticated peer forwarding, WebTransport, WebSocket, and the
WebRTC data channel. Both Node harnesses now apply the Android linker
workaround automatically. At the time this entry was first recorded, `adb
devices -l` showed no attached phone; the later native Chrome WebGL check is
recorded below.

## Android test suite (2026-10-24)

The default Node suite skips only `worlds/tidewater/test/reef-placement-render.mjs`,
`worlds/tidewater/test/village-materials.mjs`, `worlds/tidewater/test/world-export.mjs`,
`worlds/tidewater/test/whale-world-package.mjs`, and `engine-smoke.mjs` on Android because they
require the Node Dawn binding for rendering or GPU texture baking; all
remaining suite commands still run. These checks remain enabled on other
platforms. Migrating them to an
Android-compatible headless browser is a low-priority follow-up, not a
prerequisite for Android game rendering.

## Hosted game-state isolation (2026-10-24)

`App.init()` now creates the built-in fishing game only for unlinked Example
Island launches. A hosted invite no longer reads the Example Island's local
`GameState` or constructs hidden local vendors, rod, and catch objects before
loading its world. This keeps the local save and local-only game runtime out of
hosted world initialization; fishing gameplay is still not a portable world
component.

Design goal: world content is backend-neutral, with WebGPU and WebGL consuming
the same world data and behavior through separate presentation adapters. WebGL
fallback is part of package parity acceptance. Its hosted loader now uses
the shared `WorldObjectLOD` controller and bounded load queue for authored
variants, with Three.js-specific alpha-hash material fades. It still does not
drop the Example Island package's verified terrain, vegetation placements, or
grass mask: it decodes them through the shared codecs and uses them for hosted
terrain queries, plant instances, and camera-following grass. The WebGL grass
geometry and its 42 m draw radius remain an approximation and need matched-view
review. Hosted ambient-audio beds now use the shared `SoundScape` service and
its data-only asset cache, spatial positions, and condition mixing; assets
beyond the initial visible preload are still deferred. Hosted fish props now
consume the same signed placement records and procedural geometry selector as
the primary renderer. WebGL uses the shared jaw/curl/sag CPU deformation helper;
normals and material shading remain approximations. Species markings and
shader-level surface effects still need parity work. Hosted wildlife uses the
shared simulation and WebGL presentation adapter when packaged terrain is
available; the fallback reports that capability accurately. The hosted boat
component now uses the shared boat controller and canonical boat model in
WebGL, positioned by its signed berth object. Static reef placements now render
in built-in and hosted WebGL through canonical geometry and distance LODs, but
WebGL now also uses the authored placement flex/seed and shared analytic swell
for soft-organism sway and colony warping. FFT swell, deformed normals,
procedural Reef materials, shadows, fish simulation, and reef collision remain
missing. The packaged whale now loads its signed route, geometry, textures, and
LOD levels into a Three.js material that uses the existing Whale simulation
and rig pose; hosted capability is reported only after package loading
succeeds. WebGL whale LODs now cast shadows through a custom depth material
that applies the same height relief and animated rig pose as the visible
material; its shader setup is covered by `worlds/tidewater/test/webgl-whale-package.mjs`. The
Flip7 native Chrome WebGL fallback now serves Tidewater's extensionless assets
correctly, merges only plant-placement arrays, and exposes the shared
water-query sample API used by WhaleBrain. Whale's existing spray emissions now
render through a lightweight CPU-backed WebGL particle batch. `npm test` and
the production build pass. A live check on isolated virtual display 7 rendered
the world and packaged Whale; a forced blow produced visible spray particles.
This proves renderer initialization and those specific WebGL paths. It is not
a matched view against WebGPU or the built-in renderer. Standard WebGL lighting,
spray physics parity, authored grass/LOD density matching, and broader visual
acceptance remain open. Other declared behaviors remain unsupported.
Feature omission or approximation in
fallback mode cannot count as package parity.
Both WebGPU and WebGL need
matched-view acceptance against the built-in world; the LOD shader has bundled
successfully but has not yet been compiled in a live browser or visually
reviewed.

Repository ownership as of 2026-12-13: world repositories are independent
checkouts beneath the ignored `worlds/` directory and are not submodules of the
ElseMesh engine repository.
Older dated rows below record the earlier bundled-cave state as historical
verification evidence.

## Flip7 hosted-package follow-up (2026-10-22)

The local hosted Example Island now renders on the Flip7 after fixing an
unconditional update call for static hosted components and switching
terrain-dependent underwater and ground-bounce lighting hooks to the hosted
heightfield. A matched Android comparison at the authored pier spawn and 16:12
is recorded in [graphics-review.md](graphics-review.md). This closes the
previously missing hosted Android start-view smoke check, not the remaining
desktop comparison, broader visual review, gameplay parity, or performance
acceptance. A direct WebRTC player-presence channel still closes during the
local check; it did not stop the hosted world from loading and rendering.

## Hosted village review (2026-10-23)

The hosted review-camera preset now remains active during rendering; hosted
world frames previously reset it to the player's spawn each frame. At the
same village pose and time on the Flip7, the hosted and built-in scenes both
rendered. The hosted scene lacks the beach grass visible in the built-in scene,
consistent with the current static-vegetation package carrying plant placements
but no grass. The matched frames are in [graphics-review.md](graphics-review.md).
This identifies a parity gap; it does not sign off on village or island visual
acceptance.

## Portable hosted grass package (2026-10-23)

The Tidewater package now includes a deterministic `grass-density/1` mask,
referenced by `elsemesh.static-vegetation/1` and guarded by the required
`elsemesh.static-grass/1` feature. The client samples it with the packaged
terrain surface; the exporter does not regenerate the island on the client.
Codec, source-manifest, client component-validation, asset-index, and Go
contract checks cover the new asset path. A matched Flip7 village review
confirmed that beach grass renders in both hosted and built-in views. This
confirms presence at the reviewed view and time only; full density and LOD
parity remain open. See [graphics-review.md](graphics-review.md) for capture
conditions and limits. A 2026-10-24 multi-view follow-up stopped when the
wireless ADB transport disconnected before hosted and built-in frames could be
matched; the 2026-10-23 captures remain the latest visual evidence. The
new `worlds/tidewater/test/vegetation-parity.mjs` regenerates built-in vegetation from the
source terrain and village. It verifies that the seeded plant-placement asset
matches byte for byte and all four channels of the 1024×1024 grass mask match
the content-addressed Tidewater mask. This verifies deterministic
source-to-package vegetation data, not rendered distribution or LOD behavior.
The environment and build verification are recorded in
[PROGRESS.md](../PROGRESS.md).

## Tidewater package LOD coverage (2026-10-24)

The CPU-only `test/elsemesh-lod-package.mjs` confirms that all 143 non-terrain
objects have a valid screen-size transition and reference geometry with fewer
triangles than the base asset. Those instances resolve to six shared asset
pairs for the village, moored boat, and four scanned debris models. Only the
full terrain and its low-detail terrain placeholder omit geometry LODs.
This verifies package coverage and triangle reduction; rendered transitions,
material fidelity at distance, and matched-view desktop/Flip7 parity remain
open. The check is part of `npm test`.

## Unified world daemon and KTX2 service direction (2026-11-01)

`worldd` is the only world-server executable. The separate CGO-free build
variant was removed; optional ZeroTier joining is a runtime setting of the
same daemon. `server/worldd` remains an internal Go source/package path. KTX2
encoding currently uses the reusable native C ABI library in `native/ktx2`;
the world bridge calls it in process and streams encoded chunks into the GLB
buffer. A `worldd` encoding service and shared cross-visitor texture cache are
deferred until another world needs centralized encoding. `worldd` should link
the same library rather than implement a second encoder.

The full `server/worldd` Go suite passes on Termux with
`go test -ldflags=-checklinkname=0 ./worldd -count=1`. This followed a switch
from hard-link publication to same-directory atomic rename for proposal files,
which Android app storage permits. The desktop Chromium WebRTC test is skipped
on Android and remains a Linux acceptance check.

## Implemented foundations

Graphics comparisons can use the named and captured camera URL parameters documented in [graphics-review.md](graphics-review.md), so a view and time of day can be reproduced after a normal page load without changing the phone or browser environment.

## Client suite and production build (2026-10-11)

The checked-in `package.json` test command had duplicate and concatenated paths,
introduced when `terrain-data.mjs` was added in commit `61977c5`.
The command has been reconstructed from its last valid predecessor with that
test added once. After syncing the current source to the external `.make` tree,
`npm test` passed with exit code 0 across 44 commands, and `npm run build`
passed with Vite 8.3.0 (253 modules transformed). The optional sandboxed Blender
worker remained skipped because its explicit opt-in was not set. These checks
do not replace the outstanding matched-view and Flip7 graphics verification.

## Latest verification note (later 2026-10-10)

The Flip7 is reachable over SSH and ADB again. To avoid disturbing either
physical screen, Chrome was opened on scrcpy's isolated virtual display only:
Android logical display 29, 720×1600, SurfaceFlinger ID
`11529215050196523144`. The deployed ElseMesh root loaded to the playable
island; its HUD showed 29 FPS and the bottom-right stamp `e9399014`, matching
repository HEAD `e939901`. The pier, beach, ocean, touch controls, and HUD were
visible, with no white-texture failure in this start view. This is a renderer
smoke check, not a matched-view or full-content comparison. The same-size
The original Tidewater page initially showed shader compilation at 38%; after
it finished loading, it reached the playable pier start view on the same
720×1600 virtual display. A first visual review found broadly similar pier,
beach, and ocean materials and no white-texture failure. The current HUD showed
29 FPS; the original showed 23 FPS. Camera pose, time, exposure, and render
settings were not captured precisely enough for a controlled parity result.
The [current view](images/flip7-virtual-current-2026-10-10.png) and [original
playable view](images/flip7-virtual-baseline-playable-2026-10-10.png) are
retained for review.

The disposable current-build Android `worldd` also reports `status: ok` and
advertises ZeroTier IPv4 `[redacted IPv4]/16` plus 6PLANE
`[redacted 6PLANE address]`; its health endpoint reports `dhtPeers: 0`. This
does not verify a peer connection. See the current retry details in
[`zerotier-worldd.md`](zerotier-worldd.md).

### Earlier 2026-10-10 build note (device availability later superseded)

Flip7 is offline until further notice; do not attempt SSH or ADB validation until it is available again. From source revision `3742e45afa3da1a8ea83e660a329a792954bd80a`, the Android arm64 `worldd` and bundled `libzt.so` were rebuilt in the external build tree with NDK r29/API 26. `file` and `llvm-readelf` confirmed Android AArch64 artifacts, Android system-library dependencies, and the `$ORIGIN` library runpath; the binary contains the expected source revision. `go test -tags zerotier ./worldd` passed from the external Linux build tree with its libzt include/library paths configured. These are compile/test results only: no phone execution, ZeroTier join, renderer, or visual check was possible. GitHub Pages deployment for this revision completed successfully.

After commit `892050d`, `server/go.mod` uses `github.com/elsemesh/elsemesh.github.io/server`; `go test ./...` and the libzt-tagged worldd suite pass from the external build tree. The Android arm64 binary was rebuilt from that commit and reports the new module path and matching revision in its Go build metadata. It has not been run on the offline Flip7.

| Capability | Current evidence | Boundary |
| --- | --- | --- |
| Hosted Downeast boat component | `src/network/HostedBoat.js`, `src/App.js`, `src/player/Player.js`, `src/player/BoatController.js`, `src/ui/AppUI.js`, `src/audio/SoundScape.js`, `../worlds/tidewater/docs/schemas/downeast-boat.md` | A signed `elsemesh.downeast-boat/1` component binds a world berth to the trusted built-in model and physics. The active hosted world has isolated colliders and a terrain-free water query; falling onto the deck boards automatically, deck position follows boat motion, E takes the helm, and hosted boat controls/audio use its own controller. Browser, source, and Go validators require a GLB berth in the ordinary visible tier and declared water/sea level. Automated tests cover component validity, deck landing/rocking, and audio mixing. Flip7 visual verification remains pending. On 2026-10-10, SSH and the phone's self-paired ADB endpoint were reachable, but Android reported the keyguard locked and the captured display was black; the host ADB server still lists no device. |
| Destination avatar and vehicle admission | `src/network/WorldRules.js`, `src/network/PlayerPresence.js`, `src/App.js`, `server/worldd/world.go`, `server/worldd/presence.go`, `docs/schemas/world-source.schema.json` | Signed `avatarPolicy.allowedProfiles` restricts stable avatar profile IDs. Signed `vehiclePolicy.allowedCombinations` can restrict exact avatar/vehicle pairs. Presence protocol `/3` carries profile and vehicle type identities; the owner checks profile allowlists, supported vehicle, pair allowlists, speed and complexity. Portal views and handoff use the same profile and pair policy. The current runtime supports two stock profiles and the bundled Downeast boat; generic runtime registration, per-profile complexity contracts and authoritative vehicle physics remain open. Focused browser/source/daemon checks cover policy validation and admission. |
| Current-main two-world portal verification (2026-10-02) | `test/serve-world-profile-e2e.mjs`, source revision `ac653a4e12f8` | Re-ran the end-to-end profile test after the bounded Blender mesh-authoring commit. Separate world profiles started with distinct owner identities; the live browser connector discovered the destination through a signed portal, verified its manifest, and fetched the preview asset before crossing. The Flip7 SSH shell is reachable again; host ADB lists no attached transport, so this test still does not verify client rendering on device. |
| Flip7 local committed-client delivery smoke (2026-10-02) | Build `5797c003`, host static server on `127.0.0.1:5189`, SSH reverse tunnel to phone port `5190` | The phone fetched the generated page over the SSH tunnel; its HTML contains the exact source commit stamp, and `termux-open-url` opened that local URL. This confirms phone-to-host delivery and browser launch only. Host `adb devices -l` remains empty; `/system/bin/screencap -p` over Termux SSH reports capture failure and returns no image, so renderer appearance and GPU success are not verified. |
| Flip7 current-build delivery attempt (2026-10-02) | Production build `48f90725`, existing SSH reverse tunnel at phone `127.0.0.1:5190` | SSH fetched the local production page from the phone-side tunnel and verified the HTML stamp `48f90725`; `termux-open-url` was invoked for that URL. Host `adb devices -l` is empty. Termux SSH cannot query SurfaceFlinger (`Permission Denial`) or capture the display (`screencap: Failed to take screenshot`), even with Android's reported default display ID. This verifies delivery and the launch request only; Flip7 rendering, appearance, and WebGPU initialization remain unverified. |
| World-picker verification (2026-10-02) | `src/network/WorldLauncher.js`, `test/world-launcher.mjs`, `npm test`, `go test ./...`, `npm run build` | Route/storage tests, the full client suite, Go daemon suites, and production bundle build pass with the start-screen world picker. The current app allows returning to the built-in island, reopening recently visited hosted worlds, and entering an invite route. Flip7 visual interaction remains unverified because its ADB transport is offline. |
| Start-screen world picker and personal home route | `src/ui/UI.js`, `src/main.js`, `src/network/WorldLauncher.js`, `test/world-launcher.mjs`, `docs/thruholds.md` | The start screen can return to the built-in procedural island, reopen up to 12 recently visited hosted worlds, accept a pasted invite URL, and mark a visited invite as this browser's home ThruHold. Bare app visits route to that same-origin, gateway-validated invite; explicit world links are preserved and `?example=1` bypasses the home selection. The preference is browser-local and does not host the world. Focused tests cover storage, route precedence, query preservation, and rejection of external or insecure stored routes. On 2026-10-02, Chrome loaded a locally hosted world, exposed it in the picker, saved it as home, then opened the bare app URL and redirected back to that hosted world; no browser console errors appeared. After commit `bacc1023` was pushed and the preview rebuilt, the same browser displayed the matching `bacc1023` stamp and again loaded the home invite from the bare URL. The full source-tree `npm test` and `go test ./...` suites passed, including local portal discovery and prefetch. This verifies the local browser path, not a remote/public server or Flip7 interaction. Flip7 capture remains unavailable: SSH works, but host and Termux ADB list no device and Android denies capture to the SSH user. |
| Multiple local world profiles | `server/worldd/profiles.go`, `server/worldd/main.go`, `tools/serve-world-profile.mjs`, `docs/thruholds.md` | Named profiles isolate node identity, signed manifest, content store, and revocation state under one worlds directory. On 2026-10-01, two Linux world-server processes served separate generated worlds simultaneously on distinct ports; both returned healthy endpoints with distinct world IDs and PeerIDs, and `--list-world-profiles` listed both. `tools/serve-world-profile.mjs` provisions a checked-in source package into a fresh profile, signs it with that profile's node key, imports its verified assets, and starts the daemon; it can restart existing profiles and refuses to replace an existing signed manifest. CLI validation and a live helper test now provisioned and served two profiles simultaneously, verified both signed manifests' distinct world IDs and owner PeerIDs, and confirmed both profiles were listed. The profile test provisions separate signed world packages. One daemon process serving multiple worlds remains unimplemented. |
| Current-source Flip7 node smoke (2026-10-02) | `tools/build-server.sh android-arm64`, `server/worldd` | Built Android arm64 binaries from source revision `ca13bb29984ec8991ee15e02cc79d49172bfb1a1`. The Flip7 Termux binary reported that exact revision, generated a PeerID, started `worldd`, returned `/healthz` and a signed v1 starter manifest with matching world IDs, then shut down and removed its temporary files. The live node saw zero DHT peers; Android's network-interface query still fails with `Cannot bind netlink socket: Permission denied`. SSH access works, but host and on-device `adb devices` list no transport, so this check does not verify client rendering or provide a screenshot. |
| Flip7 ADB availability recheck (2026-10-02) | Host `adb`, Avahi Wireless Debugging discovery, `ssh flip7` | SSH reaches the SM-F766B on Android 16. Host ADB and Termux's on-device ADB both list no connected target. Wireless Debugging advertises a connect service, but the host has no route to its LAN address; forwarding that service through SSH leaves the host transport offline. This does not restore screenshots or renderer verification, which remain outstanding. |
| Browser build identification | `vite.config.js`, `index.html`, `.github/workflows/deploy.yml` | A fixed label at the bottom-right displays the first eight characters of the exact Git HEAD SHA used for that build on desktop and touch screens; GitHub Pages supplies the workflow's checked-out commit SHA. |
| Linux and Termux world node | `server/worldd`; `tools/build-server.sh` | Linux amd64/arm64 and Android arm64 binaries build from the external checkout. On the Flip7, both Android binaries reported the embedded source SHA; `worldd --print-node-id` generated a PeerID; and a short live daemon run served `/healthz`, the node record, and the signed starter-manifest endpoints before clean SIGTERM shutdown. On 2026-10-01, two Android `worldd` processes built from `2a3601d6c929c1f7a93cad663f4bbee5d5b78073` connected over libp2p using a bootstrap multiaddr; the owner served its signed manifest and a cache-granted peer fetched and installed a 34-byte asset whose SHA-256 matched. Both reported one DHT peer, both daemons stopped, and disposable Termux data was removed. Also on 2026-10-01, the Android arm64 build from `e3f005a` started on the SM-F766B, generated a node PeerID, and served `/healthz` plus a signed starter manifest over localhost with `--role-state-from` enabled. The configured test peer was intentionally unreachable, so this confirmed the daemon's retry path, not Android-to-peer revocation transfer. Android netlink address discovery returned permission denied and advertised loopback only; Internet reachability still needs an explicit reachable address, relay, or other tested path. On the same day, the published browser client loaded to the playable scene on the SM-F766B with its touch controls and HUD visible; the on-screen counter read 36 fps at capture time. This is a single visual smoke check, not a like-for-like graphics regression comparison. On 2026-10-02, the Android arm64 binary built from `32c65c7d8ff355a11d744a29aba9299b65c4ce2f` ran on the SM-F766B through SSH, reported that exact revision, generated a disposable node identity, signed a temporary world manifest, and ran the new owner `--list-proposals` command successfully. The temporary Termux files were removed. The client page was opened, but its screen could not be captured: host ADB had no attached transport, the advertised Wi-Fi ADB endpoint was unreachable, and the unprivileged Termux shell was denied SurfaceFlinger capture. Public deployment still requires operator-managed TLS, ports, and process lifetime. |
| Persistent cryptographic node identity and signed world documents | `server/worldd/identity.go`, `server/worldd/world.go` | Node-key backup and restore are explicit no-overwrite operations with 0600 permission checks. Signed ownership transfer and key rotation remain unimplemented. |
| Node discovery and optional directory | `server/worldd`, `server/directoryd`, `src/network/WorldConnector.js` | Public lookup endpoints support credential-free CORS for static browser clients on independent origins. `thruhold.org` is an optional deployment target; this repository does not operate that service or domain. |
| Static circuit-relay wiring | `server/worldd/main.go`, `server/worldd/relay_integration_test.go`, `docs/relay-deployment.md` | `--relay-service` and repeated `--relay` addresses feed the shared libp2p option builder; repeated multiaddrs for one PeerID are merged. A focused real-libp2p loopback test proves a private AutoRelay peer can answer a ping over a `/p2p-circuit` connection. Separate-NAT traversal, public relay deployment, and browser gateway access through a remote relay remain unverified. |
| Browser WebTransport with WSS fallback | `server/worldd/webtransport.go`, `src/network/WorldConnector.js` | A real HTTP/3/QUIC integration test exercises the WebTransport connect and signed-manifest request over an ephemeral loopback UDP endpoint; `go test ./worldd -run TestBrowserWebTransportGatewayServesSignedManifest -count=1`. The WebSocket gateway accepts same-origin clients by default and requires explicit exact-origin allow-list entries for independent client sites. Browser-engine interop and a public HTTP/3 deployment remain unverified; secure WebSocket fallback has separate end-to-end coverage. |
| Signed portals and staged asset delivery | `src/network/PortalHandoff.js`, `src/network/WorldPortalView.js`, `src/network/WorldConnector.js`, `src/network/WorldStreaming.js`, `src/App.js` | Open portals render prepared destination GLB content through a 2.42 × 4.9 m aperture using a mapped camera at 256 × 512 and up to 10 updates/s; an oblique reversed-depth projection places the exit plane at the near clip boundary, with per-fragment clipping retained as a fallback when the plane cannot be applied safely. Tests verify retained destination geometry, the exact threshold, and rejection of camera-side geometry. Bounded objects stream when in view or nearby; consumers of the same asset share one in-flight download, canceled after its last consumer leaves. Download concurrency responds to data-saver, connection-quality, and verified transfer-rate estimates. A missing, malformed, or hash-invalid asset response now excludes that provider for the connector session, rediscovers signed providers, and retries the content-addressed asset from another authorized node. The browser validates portal/component records and cross-kind ID uniqueness. Dynamic destination systems remain. |
| Authored doorway frames | `src/network/WorldPackage.js`, `docs/schemas/world-source.schema.json`, `worlds/tidewater/world-source.json`, a second world package | Signed portals can opt into a `timber`, `stone`, or `metal` frame. The island uses a timber frame. Frames are static decoration around the open preview aperture; they do not supply collision or door animation. Omitted styles preserve the frameless appearance of older worlds. |
| World-ID portal provider discovery | `src/network/WorldConnector.js`, `server/worldd/main.go`, `worlds/tidewater/world-source.json`, a second world package, `test/serve-world-profile-e2e.mjs` | Independent world packages can use signed portal records without a pinned PeerID. The profile end-to-end test provisions packages under separate owner identities, starts discoverable DHT peers, then uses the production browser connector to find a destination, verify its owner-signed manifest, and fetch its visible asset before handoff. This proves local two-node connectivity and prefetch from the actual packaged portals, not a public DHT deployment or visual traversal on device. |
| Owner-scoped immutable neighbor caching | `server/worldd/cache.go`, `server/worldd/cache_integration_test.go`, `server/worldd/files.go`, `test/world-gateway-e2e.mjs` | Cache grants do not authorize edits or simulation writes. Signed package assets can be preloaded as a complete, hash-verified set; failover-only grants cannot import or serve those assets. `npm run test:world-gateway` launches real owner/cache daemons, uses the production `WorldConnector` over a trusted, temporary HTTPS/WSS proxy, then stops the owner and verifies recovery from the authorized cache with the unchanged owner signature and SHA-256 content ID. Browser-engine and WebTransport verification remain open. |
| Bounded delegated authority lease | `server/worldd/world.go`, `server/worldd/main.go`, `server/directoryd/main.go` | Overlapping delegate windows are rejected. A live lease lets a failover-only delegate be discovered and serve the owner-signed manifest; directory lookup prefers a recovered owner, then an active delegate, then cache providers. Announcements validate and retain any supplied lease even when the same node also has `content-cache`. A delegate still cannot serve assets without `content-cache`, sign a replacement manifest, or take over simulation. Concurrent simulation, split-brain recovery, and shared write conflict resolution are not implemented. |
| Replaceable static world package | `src/network/WorldPackage.js`, `src/world/Colliders.js`, `tools/world-source-to-manifest.mjs` | Renderer supports static GLB triangle meshes with embedded base-color textures, box/compound/heightfield collision, and bounded component records. Compound world-source collisions now carry boxes and vertical cylinders; the built-in WebGPU and WebGL paths replace presentation-generated colliders with this shared source set. Optional Unreal `elsemeshCollision` GLB extras register with the same world lifetime: boxes use transformed box bounds, spheres/capsules use vertical cylinders, and convex vertex/index meshes use convex planes with top facets for ground sampling. Character movement resolves hulls using the engine's vertical-capsule approximation, not PhysX-equivalent contact handling. Focused tests cover transformation, hull blocking and floor sampling, duplicate registration, malformed-data rollback, and world-handoff cleanup; runtime parity still needs the matched movement rerun. |

| Hosted village material fidelity | `tools/export-world.mjs`, `src/network/WorldPackage.js`, `src/network/WorldVillageMaterial.js`, `docs/village-material-profile.md` | The source exporter preserves exact tint and four-component village material parameters, restores original glass/rope/cloth/net/flag batch folding, and tags hashed GLB materials with a bounded trusted profile. Hosted rendering binds the original wood, hard, metal, thatch, stone, fabric and net shaders and texture bake from the existing village catalog; package cleanup preserves App-owned GPU resources. An explicit signed required feature prevents clients that lack this renderer from accepting the package. Structural/export/package-renderer tests pass; public live and Flip7 visual confirmation is pending. |
| Sustained-load geometry LOD | `src/network/RenderLoadLOD.js`, `src/core/FrameWorkMeter.js`, `src/network/WorldObjectLOD.js`, `src/player/RemoteAvatar.js`, `src/App.js` | Bounded full-frame GPU timestamp queries and CPU frame submission cost feed a slow overload/recovery policy. Fresh GPU samples are counted once, stale readbacks and startup warmup cannot drive degradation. World object and remote avatar variants receive the per-camera load bias; objects occupying at least 25% of view height and avatars within 8 m retain full geometry. Remote-avatar and packaged-world-object swaps use complementary screen-door cross-fades, preserve outgoing geometry through the transition, and apply the same fade in shadow rendering. Camera reversal smoothly reverses the object blend. Focused tests cover overload, stability, recovery, variant switching, object transition progression/reversal, collision stability and avatar transition state. Headless WebGPU smokes rendered complementary avatar and masked packaged-object levels through color and shadow passes; the packaged moored-boat base and distance GLBs rendered in 72 draws across 48 pipelines. The hosted island village ships a 48,260-triangle distance variant and the moored lobster boat preview ships a 16,395-triangle variant; both retain their full-detail base, and the boat also preserves its material, color and UV inputs. The 141 scanned debris placements now select the original assets' third mesh level at distance, reducing their aggregate geometry from 75,290 to 17,783 triangles (76.4%) while retaining the same albedo, UVs and normals. Matched Blender 4.3.2 renders of each source model scored 0.961–0.992 SSIM at one fixed angle. The isolated GLB renders do not verify browser lighting, portal views or actual-game transitions. Full-scene matched views and Flip7 visual checks remain required. |
| Reproducible island source package | `worlds/tidewater/`, `tools/export-world.mjs`, `worlds/tidewater/ReefPlacements.js` | Package exports terrain, vertex-tinted static village/pier geometry with a 48,260-triangle distance level (the full 137,888-triangle base remains collision and near-view geometry), a static boat preview with a 65%-smaller distant geometry variant, scanned driftwood/shell props, deterministic vegetation placements, a portable `grass-density/1` mask, 83,601 reef placements in 29 signed spatial tiles, eight original OGG ambience beds, and the animated humpback component as hash-verified assets/components. Reef tiles use the existing species geometry/material/LOD renderer; they contain no fish simulation or collision. The whale component carries its route, seed, surfacing fraction and speeds plus model JSON, geometry and both textures; its renderer uses the packaged bytes and existing client LOD. The signed `elsemesh.terrain-surface/1` package carries height, normal/rock/AO, terrain masks, detail texture, linear palette, and base material parameters under the versioned original-terrain profile; the GLB remains for collision and fallback. Its decoded heightfield now exposes matching bilinear height and exported sand-mask queries for dependent runtimes. Export determinism, village material preservation, and moored-boat LOD hashes/materials/attributes/local bounds are verified by `worlds/tidewater/test/world-export.mjs`; the optional GPU smoke renders both boat levels. The grass mask is generated by `worlds/tidewater/tools/export-grass-density.mjs`, hash-verified, and consumed with the matching packaged terrain; visual parity after this change is not yet verified. Matched-view visual checks against upstream and Flip7 still remain. Vegetation reuses current plant species and LODs. The live example grass retains its procedural terrain-mask path; `?noVeg` remains an opt-out. `elsemesh.ambient-audio/1` streams and plays signed loops with optional spatial positions through shared `SoundScape`; registered world behaviors supply their own day/night and underwater gain state. Continuous ambience is packaged. Hosted boat interaction and humpback simulation are now declared components; birds/shore wildlife, fish schools, fishing, animated village details and other general simulation systems remain incomplete. The complete procedural island remains in the game source. |
| Blender interchange and source validation | `tools/blender/world_source.py`, `docs/world-authoring.md`, `docs/schemas/world-source.schema.json` | Blender source is unsigned; only the owner node signs a runtime manifest. |
| Hash-bound unsigned source proposals and owner inbox review | `tools/apply-world-proposal.mjs`, `server/worldd/proposal_submission.go`, `docs/schemas/world-proposal.schema.json` | Delegated editors can submit role-authorized patches to the owner node. Local owner-only `worldd --list-proposals` and `--export-proposal` commands verify inbox content IDs and account signatures, then export an unsigned patch for source-bound application. Publication checks the supplied base snapshot against the source hash in the active signed manifest. The owner still reviews manually. Owner-only `--remove-proposal` verifies the stored content ID, signatures and world binding before deleting and syncing a single reviewed inbox entry. Cleanup tests cover wrong IDs/owners/worlds, tampering, symlinks and preserving exported patches. The offline AI candidate review page now emits a hash-bound accept/reject decision record; inbox handoff, proposal-inbox UI, and durable rejection history remain unimplemented. |
| Owner-controlled manifest publication | `server/worldd/publish.go`, `tools/publish-world-source.mjs`, `docs/account-roles.md` | The local publisher verifies the active owner signature and profile identity, compares the exact base-source SHA-256 with the value recorded in the signed manifest, preserves world ownership and authority epoch, requires the next manifest version, verifies/imports the complete content-addressed asset package, archives the previous signed manifest, and atomically activates the new one. Legacy manifests without a source hash can adopt an explicitly reviewed base source on their first publication. The owner explicitly runs publication after reviewing a source candidate; proposal intake never triggers it. It was exercised end-to-end against a temporary profile with the checked-in island package (46 assets, v1 to v2). Remote manifest writes, concurrent editing, and an integrated owner publication UI remain open. |
| Local provider-neutral AI editor interface | `tools/ai-editor-mcp.mjs`, `tools/ai-edit-review-html.mjs`, `docs/schemas/ai-edit-decision.schema.json`, `test/ai-edit-mcp.mjs`, `test/ai-edit-review-html.mjs`, `docs/ai-editor-worker.md` | The official MCP stdio adapter exposes scoped task context, one-time typed plan submission, and isolated candidate execution with fixed owner-selected task/output paths. Tool calls cannot select arbitrary files, view keys, or publish. The offline review page records an accepted/rejected decision bound to the base and candidate hashes; acceptance requires explicit inspection confirmation and never publishes. Tests check decision generation/identity and verify no network requests are made. Remote hosting, proposal-inbox handoff, provider orchestration, integrated publication UI, and opt-in accepted-task training data remain unimplemented. |
| Portal view component animation tick (2026-10-02) | `src/network/WorldPortalView.js`, `src/network/PortalHandoff.js`, `test/world-portals.mjs` | The 10 Hz open-portal view advances each installed destination component by the elapsed preview time, capped at 100 ms to avoid giant catch-up steps after a pause. Tests cover first-frame initialization, normal cadence, long-pause clamping, timestamp reversal, and mapped-camera delivery. A live visual check of animated destination content in the browser renderer remains outstanding. |
| Typed Blender mesh authoring and isolated AI worker | `tools/blender/world_actions.py`, `tools/create-ai-edit-task.mjs`, `tools/run-ai-edit-worker.mjs`, `tools/prepare-ai-edit-publication.mjs`, `tools/ai-edit-review-html.mjs`, `test/ai-edit-worker-runtime.mjs`, `test/prepare-ai-edit-publication.mjs`, `docs/ai-editor-worker.md` | Hash-bound plans create bounded primitive props, place existing GLBs, replace an asset on an existing stable-ID object, and add/update/remove objects and portals. Eleven authoring validator tests pass. On 2026-10-02, Blender 4.3.2 ran through the actual Bubblewrap worker with private namespaces and resource limits. It loaded the owner's read-only task, created a bounded prop GLB, verified its generated SHA-256, rendered a 640 × 420 offline Workbench preview, saved a candidate `.blend`, and emitted an unsigned source, before/after report, and review page. The runtime check verified the PNG signature, dimensions, hash, image framing, and absence of the temporary camera from the saved scene, then fed that actual output into the owner-package preparer and verified its copied assets, preview, and unsigned publication checklist. The preparation test also rejects stale source reports and tampered assets. Offline accept/reject decision recording is implemented; proposal-inbox integration, integrated publication UI, provider orchestration, remote hosting, and opt-in accepted-task training data remain unimplemented. |

## Shared player presence foundation

The updated goal includes visible players and avatars. The versioned owner-hosted presence contract is recorded in [player-presence.md](player-presence.md). `server/worldd/presence.go` binds ephemeral players to actual browser sessions and authenticated forwarding gateways; both WebSocket and WebTransport share the owner's bounded, expiring presence set. Real two-client/libp2p forwarding and mixed HTTP/3/WebSocket tests cover isolation, snapshots and departures. The production connector exposes validated update/leave requests; a client snapshot/interpolation model uses an engine-owned appearance schema. `WorldPresenceSession` publishes active-world poses and owns animated `RemoteAvatar` instances; a two-browser local Chrome check confirmed a textured avatar appeared and was removed on disconnect. Secure WSS owner/cache end-to-end coverage and focused Go race checks pass. Public multi-browser visual proof, open-portal read-only presence, owner-failure recovery, near/far fidelity and Flip7 visual verification remain open; see [player-presence.md](player-presence.md) for the scope and limits of the local check.

## Live ZeroTier/Flip7 check (2026-10-10)

The Android arm64 `libzt.so` and `worldd` build ran on the SM-F766B. A
separate Linux daemon also joined the dedicated LAN; the Flip7 briefly reported
one DHT peer, then zero. Both devices had the same observed public IPv4 egress,
so this is only transient inter-device evidence, not a sustained or
separate-NAT test. A clean Android arm64 libzt rebuild against the ZeroTierOne
`exp3` fork and a linked `worldd` cross-build passed. The rebuilt daemon was
then run on the Flip7 with isolated state: it joined the dedicated LAN and
returned healthy with zero DHT peers. A subsequent clean build read the
existing `exp3` checkout directly through CMake, without a vendor copy or
symlink, and kept artifacts in the external build tree. That exact artifact
has not been redeployed because the later SSH attempt returned
`No route to host`. The Legacy Central
read-only API still returns HTTP 403 using the owner-only mode-0600 token
file. Host ADB lists no phone, but on-device ADB connects to localhost; the
phone is dozing and the latest capture is black, so visual verification remains
open. See [ZeroTier networking](zerotier-worldd.md) for addresses and the
remaining gates.

The same direct-source CMake path also built native Linux amd64 `libzt.so` and
`worldd`. A disposable Linux daemon joined the dedicated network and
returned HTTP 200 from `/healthz` with zero DHT peers before shutdown. This
verifies Linux startup, not peer discovery or public reachability.

## Remaining implementation gates

Percentages below are rough implementation-progress estimates for the named
item, not verification scores. A completed subtask does not close an item while
its stated acceptance work remains open; evidence and limits stay in the item
text.

### Browser-hosted owner and direct browser transport

The browser client now has an owner worker and controls at **World → Browser
hosting**. It loads a profile, verifies the owner-signed manifest and each
declared asset, checks `node.key` against the owner key, registers with a fresh
challenge, maintains heartbeats, and serves bounded asset ranges. Hosted-world
route links include the chosen gateway, but they do not yet provide browser-host
invite admission. The Go gateway enforces session and request limits. The
focused browser-host worker test creates a temporary signed profile, drives the
actual worker against a live loopback `worldd`, verifies its owner proof and
heartbeat, and confirms that an unadmitted visitor receives neither manifest
nor asset bytes; it is part of `npm test`. The separate
`world-gateway-e2e.mjs` test covers the secure WSS proxy path. The frontend
build, full npm test suite, Go `worldd` tests, and loopback WSS gateway test
passed for the current implementation. The current Example Island package
embeds village textures in its signed GLBs and requires no village-specific
material component.

`deploy/systemd/elsemesh-gateway.service.example` and
`deploy/caddy/elsemesh-gateway.Caddyfile.example` now provide a concrete
community deployment path: loopback-only daemon, exact browser-origin allow
list, TLS termination, and a narrow HTTP route allowlist. The WSS gateway and
native relay still need an operator to deploy this on a publicly reachable
host. A temporary Cloudflare Quick Tunnel smoke test reached the Example
Island's HTTPS health and signed-manifest routes and completed a public WSS
gateway handshake on 2026-10-11; it was shut down afterward and does not prove
external-browser or independent-network behavior. See
[relay deployment](relay-deployment.md#temporary-public-route-smoke-test-2026-10-11).

Still open:

- **20% done — Public owner session:** verify a real browser owner session
  against a deployed public WSS gateway.
- **20% done — Second-browser fetch:** verify another browser fetches world
  content from that deployed host.
- **35% done — Gateway deployment and external networks:** deploy the WSS
  gateway and native relay on a stable public route, then verify from an
  independent network. Service templates and a temporary Quick Tunnel smoke
  test exist; a durable deployment has not been verified.
- **0% done — Browser-host presence:** implement and verify presence for a
  browser-hosted world.
- **0% done — Browser-host invite admission:** let `worldd` validate a per-world
  bearer invite or accepted portal handoff for a reverse-hosted browser world
  before forwarding any manifest or asset request. The current share control
  creates a route-only link; this gateway does not handle `invite.admit` for a
  browser-hosted world yet.
- **10% done — Cross-NAT WebRTC:** verify direct data transport between peers
  behind independent restrictive NATs. The direct WebRTC code and local POC
  exist, but public cross-NAT behavior is unverified.
- **65% done — Quota-independent invite signaling:** make invited-browser
  setup work without a hard dependency on the signaling Worker's Durable Object
  free-tier request budget, or reduce setup, retry, and keepalive traffic enough
  to stay within the intended daily allowance. On 2026-12-06, the deployed
  signaling endpoint returned Cloudflare's `Exceeded allowed volume of
  requests in Durable Objects free tier` error before the browser reached
  `worldd`. Invited browsers now use a direct signed WSS gateway for the world
  session; an earlier stale link gateway failed, after which the browser
  resolved a current signed provider by WorldID. On 2026-12-14, a separate
  pi3 Chromium run used the direct signed Funnel gateway without ZeroTier or a
  resolver lookup: ICE connected, the WebRTC data channel opened, the browser
  completed its visitor challenge and bearer admission, fetched the signed
  manifest and dynamic regions, and received a presence acknowledgement. This
  verifies the public direct path without invoking the signaling Worker's
  Durable Object. Resolver fallback and its request count remain separate
  paths; measure signaling retry/keepalive counts and test ZeroTier fallback
  before closing this item.
- **96% done — Connection-path diagnostics:** a bounded, redacted loading
  report identifies the current startup phase and tracks active assets before
  memory/disk cache sizing, then through provider fetch, progressive
  preparation, and scene installation. Pending provider requests retain
  request IDs for matching with paired `worldd` trace logs. The report also
  includes selected route/transport, provider attempts, safe failure
  categories, local-network permission outcome, setup duration, decoded
  CDN/worldd payload bytes, and exact UTF-8 bytes for serialized WebSocket,
  WebTransport, and WebRTC messages. The loading screen exposes the download
  action; identifiers, hostnames, raw errors, invite codes, and credentials
  are omitted. Focused tests and the production bundle build pass. Remaining:
  capture a fresh stalled-load report and correlate it with the live server
  journal, then verify the direct ZeroTier Flip7 path. Browser APIs do not
  expose exact lower-level WebSocket, TLS, SCTP, QUIC, UDP, or IP framing.
- **85% done — Shared ZeroTier fallback onboarding:** the loader offers the
  shared ElseMesh network when direct UDP/WebRTC fails or a public route is
  unavailable while a signed private route is available. It includes a
  copyable network ID, desktop/Android steps, administrator-approval guidance,
  and retry. Connector tests cover permission outcomes and public fallback;
  live-site and Flip7 interaction remain open.
- **85% done — Compact route-first invite tickets:** `worldd` creates an `i3-`
  bearer ticket with an 8-byte persistent WorldID, required 4-byte
  `172.22.0.0/16` address-plus-port locator, 16-bit player number, 16-byte
  owner PeerID fingerprint, and 16-byte secret. The ticket contains neither a
  ZeroTier NodeID nor network ID; shared ZeroTier configuration supplies the
  network ID. The invite URL can additionally carry a public HTTPS/WSS
  `gateway` origin. The client tries its private locator before public gateway
  and resolver/directory paths. The browser verifies the signed provider, WorldID, and
  owner pin before sending the bearer ticket. `worldd` stores the verifier and
  expiry, and the resolver route is published only after the first invite. Local `directoryd`
  and the Worker can resolve an invite-only route by its known WorldID without
  returning a manifest or asset; non-discoverable worlds are omitted from
  ZeroTier NodeID lookup results. A public-only pi3 Chromium client reached the world
  through the direct signed Funnel gateway without ZeroTier, redeemed a bearer
  ticket, fetched the manifest and dynamic regions, and received a presence
  acknowledgement. The browser test did not capture a human-visible scene.
  A separate test invite carries the private IPv4-plus-port locator. The
  installed Chromium 156 reports `local-network` permission as `prompt` in an
  isolated check, and client tests cover grant, denial, decline, failed
  permission queries, and public fallback. This did not exercise a live-site
  permission prompt or invite over the private route; pi3's Chromium 92 is too
  old for that check. **Share registered-player invite** remains a separate
  identity-required link for a pre-registered provider identity; provider
  sign-in and phone testing remain open.
- **85% done — Tailscale Funnel world hosting:** owner setup, Funnel-specific
  invite gateway links, signed owner verification before bearer disclosure,
  and security/limitation guidance are implemented or documented. On
  2026-12-14, Tailscale Funnel was active as a second public route to the
  supervised `worldd`; a public-only pi3 browser established WSS and direct
  WebRTC through it, completed invite admission, and received presence. The
  current supervised world service is configured with the Tailscale Funnel
  gateway; the Quick Tunnel option is disabled and no `cloudflared` process is
  running. Funnel lifecycle supervision, larger-volume measurements, and
  uptime/cost comparison with an HTTPS relay remain.
- **0% done — Optional ElseMesh relay gateway:** document the architecture for
  a stable HTTPS/WSS ingress that forwards to `worldd` over an authenticated
  outbound connection, while leaving admission and content authority with
  `worldd`. The relay would require volunteer/self-hosted operators or a
  separately funded service; no shared relay implementation or capacity
  policy exists yet.

Direct browser-to-standalone-daemon WebRTC is implemented: headless Chromium
uses a separate loopback signaling gateway and target `worldd`, retrieves its
signed manifest and verified asset directly, then exercises gateway fallback
after closing the data channel. A separate Pion integration test covers
duplicate request-ID rejection. These tests do not prove public NAT traversal
or a deployed gateway. Standalone `worldd`/authorized caches remain the
durable host path. On 2027-01-02, ADB could reach Flip7, but both built-in
displays were OFF and no scrcpy virtual display existed. The graphics check
was left untouched because `--keep-active` cannot wake a sleeping device and
the physical display must remain unused. See
[browser-hosting.md](browser-hosting.md) for the workflow and exact
verification boundary.

Earlier Android arm64 `libzt.so` builds used the existing libzt checkout and
ZeroTierOne `exp3` fork (`be0d1923d`); CMake artifacts stayed in
`/mnt/kingston/builds/rebroad/src/libzt.build`, with no build-to-source
symlinks. The `worldd` revision then tested on the Flip7 was `0cfcde2`, and
two isolated `--print-node-id` starts reused their temporary identity. These
historical daemon checks are separate from the current display-off phone state;
they did not verify current client rendering or remote/NAT reachability.

### 1. Complete the island as a portable example world

- **55% done — Portable content and material fidelity:** preserve the village's material fidelity in the portable GLB and represent the boat and other interactive systems as versioned data-driven components without replacing or degrading the built-in procedural game path. Static reef placements now export deterministically to hash-verified 64 m tiles with conservative model bounds and render through the existing client Reef pipeline; fish simulation, collisions, and other reef behavior are still absent from hosted worlds. Static plant placements travel as signed-manifest-referenced, hash-verified world-space records; other worlds still need a general terrain-driven vegetation/grass contract.
- **55% done — Portable water, ambience and simulation:** the portable `elsemesh.water-body/1` deep-water component supports up to four non-overlapping bounded squares and named `deep-ocean`, `calm-lagoon`, and `storm` material profiles. Irregular shorelines, terrain interaction, and underwater effects remain. Signed `rules.seaLevel` and `rules.atmosphereLevel` are validated and transported; hosted sea level is applied, and portable water stores destination-specific level for portal views. Atmosphere has no runtime effect yet. The island-ocean component remains tied to the built-in island terrain. Signed `elsemesh.ambient-audio/1` beds are packaged, verified, streamed, and played through `SoundScape`; this contract covers continuous loops, not dynamic sound events. The hosted `elsemesh.example-island-wildlife/1` component runs trusted client-side bird and shore-animal presentation using signed deterministic placement inputs; remote animal authority and controlled visual acceptance remain open. A versioned component packages the island humpback's route, seed, simulation parameters, geometry and maps. Fishing is a registered browser behavior shared by WebGPU and WebGL, with world-authored vendor placements and bounded declarative bite-rate schedules; fishing and boat simulation remain browser-local, while the owner server validates and relays visitor presence. Static fish schools, broader dynamic effects, weather, and complete gameplay/visual parity remain open; the boat has an interactive hosted component but still needs broader parity checks.
- **100% done — Deterministic exporter and asset integrity:** make the exporter deterministic, verify every emitted hash, and keep all source assets and generation code in this repository. Current export verification is recorded above.
- **45% done — Hosted package visual acceptance:** load the resulting package as a hosted ThruHold and compare its authored scene against the built-in island on desktop and Android. Desktop/package foundations exist; matched acceptance on both platforms remains open.

### 2. Stream content by actual need

- **80% done — Location-, portal-, and cache-aware world delivery:** dynamic-region providers and static packages support versioned worldd-selected content based on admitted location, bounded movement lookahead, and authored portal proximity. Static selections are bound to the visitor capability, private asset requests outside the current selection are rejected, and WebGL/WebGPU startup applies the initial selection before package preload. The browser validates snapshots, filters subsequent object/component streaming, aborts in-flight view batches when their content is no longer wanted, and cancels superseded dynamic-region catalog requests. Static, dynamic-asset, and dynamic-range RAM caches plus dynamic OPFS and shared-CDN CacheStorage use byte budgets and importance-aware eviction; higher-ranked entries are promoted when selection importance rises. Remaining: verify cancellation and cache behavior through live movement and portal approach, and verify fallback and rendered content. World owners must provide validated placements rather than inferring bounds from candidate maps. Preserve signatures and hashes, and allow small-world prefetch only when it will not displace equally or more important data. Details are in [world-network-protocol.md](world-network-protocol.md#spatial-package-selection).
- **90% done — View-based selection:** use signed object bounds to request assets as they enter the view or nearby buffer, while keeping portal view assets ready before a crossing.
- **75% done — Bounded component streaming:** asset-backed component data supports signed world-space bounds, view/nearby selection, priority-ordered fetch, and cancellation when it leaves selection. Portal preparation installs the destination initial visible component set; mapped-view streaming then promotes destination assets selected by the aperture camera. Reef placement data now uses spatial tiles and the built-in runtime renderer. Legacy unbounded components remain eager.
- **50% done — Bandwidth-aware background work:** adapt background work to bandwidth and refine cancellation so useful shared-asset transfers are not restarted unnecessarily.
- **80% done — Portal asset readiness and integrity:** keep portal view assets available before crossing and hash-check every completed asset. Portal preparation now aborts when the player leaves its selected portal or completes a handoff; integration tests cover cancellation during manifest lookup, WebTransport readiness, and WebSocket connection setup. Browser integration tests cover concurrent missing-asset responses at the current provider, shared recovery through signed provider records to an owner-authorized cache, and final content-hash verification. A live Flip7 owner/cache pair also verified signed-manifest retrieval, owner-granted asset transfer, and installed SHA-256 over libp2p; browser portal recovery through a live multi-node gateway and broader device/network limits still need end-to-end coverage.
- **70% done — Streaming acceptance:** tests cover frustum entry/exit, portal approach, interrupted transfer, provider fallback, and deterministic reef tiles. Hosted-world visual comparison and Flip7 verification of the new package are still outstanding.

### Shared CDN for first-time region visitors

- **92% done — Shared delivery of generated region assets:** signed manifests offer private, hybrid, or public static-asset delivery; private remains the default, and public bytes do not bypass admission for manifests, play, region selection, or live state. `worldd` returns content-addressed payload references and static-mesh LOD source-key mappings only for cells in each visitor's authorized selection. The owner exporter pins provider revisions, pages compact provider-only cell indexes, can restrict export to an owner-selected region-ID file, resumes from previously verified digest files, and accepts a bounded per-request timeout. The publisher verifies each digest and size, stages immutable objects on an operator-controlled static origin or an explicitly configured storage service, and writes a worldd receipt only after publication succeeds. `worldd` advertises only receipt-matched hashes; hybrid mode intersects them with the signed manifest allowlist. The browser verifies CDN bytes and falls back to the admitted provider. A cold browser visit verified 8 of 8 selected payloads from the operator-hosted Tailscale Funnel static origin; another cold run still transferred about 7.1 MB from worldd and 39 KB from CDN. Focused exporter, publisher, browser connector, and worldd tests now cover selected static-mesh LOD aliases in public and hybrid mode, but those aliases have not yet been verified against the live provider inventory. Dynamic-region OPFS entries backed by explicitly published immutable hashes have no age expiry; private/non-public entries keep a 24-hour eviction floor and 30-day default maximum, subject to browser quota pressure. Never use the user's Cloudflare account or credentials for world CDN delivery. Remaining: publish and verify the live provider's selected mesh LOD aliases, and measure larger cold downloads and higher-volume delivery to decide how operators should handle Funnel limits or use another operator-controlled static host. Immutable assets are cached by SHA-256 identity and importance within browser storage budgets; private delivery cannot remove copies already downloaded.
- **96% done — Peer-assisted immutable asset delivery:** the architecture is documented in [peer-assisted assets](peer-assisted-assets.md). Owner-authorized `worldd` cache nodes synchronize and verify immutable assets over libp2p, and bounded candidate selection returns only connected peers that confirm the visitor's selected assets. An admitted gateway issues an owner-signed peer grant bound to the browser key, manifest, current asset selection, authorized cache peer, transfer limits, and expiry. The browser asset loader and dynamic-region loader use direct WebRTC cache sessions, prove the bound browser key, download bounded chunks, and verify complete assets by SHA-256; cache peers enforce grant budgets across resumed sessions and cap replay records at 4,096 live grants. Visitor cache upload is opt-in at both browser and owner daemon, scoped to selected verified bytes, and covered for default-off and successful upload behavior. Claim linking revokes bearer upload grants and closes active matching transfers. Peer-delivered assets enter the same importance-ranked browser caches as CDN and worldd assets. Focused Go tests and headless Chromium gateway end-to-end tests verify invite admission, selected-asset scope, browser-key proof, successful browser-to-cache transfer, rejection of a tampered peer chunk, negotiation-failure fallback, and injected post-answer ICE-failure fallback. These are isolated fixture tests, not cross-network or Flip7 verification. Remaining: verify complete invite flow on clients both on and off the shared ElseMesh ZeroTier network, test natural ICE/NAT failures, and measure cold/warm delivery across independent networks. Peer delivery supplements shared CDN and authorized-provider fallback; it must not require a paid relay or change the invite's ZeroTier-first connection order.

### 3. Finish portal and session continuity

- **55% done — Live portal view acceptance:** the portal view now advances installed components on its 10 Hz cadence, with a 100 ms delta cap. Verify animated destination content and clipping visually in a live browser renderer.
- **75% done — Session continuity and authority:** player handoff preserves doorway-relative eye position, yaw/pitch and full velocity, including jump/fall momentum; the actual application-swap test runs a destination physics frame and checks finite coordinates and the destination signed gravity. Preview-camera and reverse-transform tests prove positional continuity and preservation of speed. Compatible hosted boat pose and motion transfer under destination vehicle rules. Inventory and authoritative simulation session transfer, and server-authoritative vehicle enforcement, remain open. On 2026-10-02, the focused portal and hosted-player tests passed and the production build succeeded. Chrome loaded the rebuilt procedural example to the playable island HUD with commit stamp `4a23ee92`, no JavaScript errors, and the existing shore-field fallback warning. This startup check does not verify a live doorway crossing or Android rendering.
- **25% done — Portal recovery:** exercise unreachable destinations, stale providers, and interrupted handoffs with a usable retry/failover path.

### 4. Define dynamic simulation authority

- **45% done — Data-only simulation contracts:** specify versioned, data-only component contracts for procedural systems; never execute arbitrary downloaded JavaScript as world authority.
- **40% done — Simulation ownership:** decide which systems are deterministic client presentation and which require server simulation.
- **20% done — Concurrent-write safety:** add conflict handling and authority recovery before allowing concurrent writes. A higher-epoch signed lease alone does not guarantee that an unreachable former owner has stopped acting.

### 5. Build the separate AI editing service

- **55% done — Separate AI editing service:** connect an AI assistant to the hash-bound proposal and typed Blender action formats; keep the service separate from `worldd` and never give it owner signing keys. A local provider-neutral MCP stdio adapter now exposes scoped task context, one-time plan submission, and isolated candidate execution. It does not yet submit accepted source changes to the owner inbox or provide a hosted/multi-user service.
- **85% done — Blender worker:** provide Blender-aware tools and a disposable, resource-limited worker with access only to an explicit task bundle.
- **75% done — Owner review and publication flow:** show owners a structured source diff, asset hashes, validation results, and rendered preview before acceptance. The offline review page includes the candidate Workbench render; `tools/prepare-ai-edit-publication.mjs` builds a separate owner package with verified base and candidate assets and a regenerated review page. The page can save an unsigned, hash-bound accept/reject decision record; the owner still invokes the existing explicit publication command, and an integrated publication UI remains outstanding.
- **0% done — Accepted-task corpus:** build an opt-in corpus from accepted tasks so AI assistance can improve from Blender-specific examples without training on private or rejected world data.

### 6. Add optional account features without changing world ownership

- **80% done — Optional account linking:** the account and role security contract is recorded in [account-roles.md](account-roles.md). The opt-in `accountd` broker verifies Google ID tokens, Meta/Facebook access tokens, and Telegram OIDC Authorization Code with PKCE, then binds provider identities to a browser-held Ed25519 account key; the UI has provider-specific sign-in controls. A service-supervisor option starts `accountd` as a separate child, waits for health, and restarts the service group if it exits. `worldd` proxies only the browser-facing account API paths through the world's HTTPS gateway, and the client can derive the broker URL from its connected provider. Google is published in Production with branding review pending. The Meta app and Telegram OIDC client are configured; Meta remains in Development pending business verification. The Telegram callback Worker is deployed at `elsemesh.org`. The supervised friend-invite gateway and accountd health are verified live, but end-to-end provider callbacks/sign-ins remain unverified; Meta's Development restriction also prevents general visitors from using Facebook sign-in.
- **70% done — Returning invite recognition and key recovery:** a visitor can bind a verified world-scoped account identity to a live bearer claim, and the browser can link a non-extractable IndexedDB key to that identity with a fresh world-scoped challenge. Once linked, proof from that same key allows silent return; a key that was never linked to a verified identity cannot extend an anonymous bearer claim. A previously bound provider identity can authorize a replacement key after storage loss. Focused admission and bearer-expiry tests pass, and the current worldd is running from a stable install path with the v6 invite store. The public-only browser verified bearer admission through manifest retrieval; provider end-to-end sign-in, phone/browser verification, and clearer failure/recovery UX remain. Cookies are not required; account sessions stay in memory.
- **65% done — Identity-bound invites:** `accountd` returns world-scoped hashes of cryptographically verified provider claims; `worldd` can register exact identifiers from stdin or atomically batch up to 16 provider identifiers, match verified claims to one player, reject expired or ambiguous matches, and persist the stable account subject and linked browser key after admission. The existing authentication-required route carries no player number or bearer secret. Provider end-to-end tests, a world-owner registration UI, and recovery UX remain.
- **80% done — Account-independent worlds and role tools:** keep worlds and node identities usable without a Google account. Owner-signed role and revocation validators plus `--sign-role-grant` and `--sign-role-revocations` commands are implemented. `worldd` accepts, persists, and serves owner-signed revocation state per node; configured `--role-state-from` peers synchronize newer signed states over libp2p while preserving increasing serials across restarts. The owner-only `POST /api/world/proposals` inbox consumes `world.content.edit` grants, requires fresh revocation state, and stores unsigned proposals privately for owner review. Local owner-only listing, patch export, and explicit reviewed-source publication are implemented. Remote manifest/asset writes, portal and role management UI, proposal review UI, durable rejection history, and automatic source-currentness checks remain unimplemented.

## Avatar complexity budget verification (2026-10-10)

`rules.avatarComplexity` is enforced per remote avatar. If the requested stock
mesh exceeds the signed triangle cap, the client attempts the matching medium
and low meshes before using its simple fallback. The focused regression test
proves a 4,000-triangle cap chooses the 3,682-triangle male medium mesh, then
uses the low mesh at distance. Matched headless walk renders for both stock
avatars are recorded in [avatar-lods.md](../tools/blender/avatar-lods.md).
This is a per-avatar cap, not a cap on total remote players. Live browser,
portal-view and Flip7 visual checks remain outstanding.

## Completion standard

The network is not complete merely because nodes can exchange signed manifests and immutable assets. The remaining gates above need implementation, tests at the same scope as each claim, operational documentation, and a working end-to-end deployment. Desktop and Android rendering must both be checked; changes to the portable package must not silently replace or reduce quality in the existing procedural game.
