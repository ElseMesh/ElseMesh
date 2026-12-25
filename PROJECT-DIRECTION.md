# ElseMesh project direction

## Queued roadmap: captured worlds from ordinary imagery

**0% done — guided captured-world creation.** After the capture-importer/statue
work, scope a no-LiDAR photo/video path that uses splats as reconstruction
intermediates and produces editable tiers, lighting, navigation, provenance,
rights, privacy and confidence records. The proposed bundle and smallest
Tier 0/1 investigation are in [`docs/captured-world-pipeline.md`](docs/captured-world-pipeline.md).
Do not implement reconstruction until Edmund confirms the scope. Treat the
Sleeper room as a future local test only; rights remain unconfirmed. Keep each
world's content and policy with its owner/worldd. A neighbour may replicate or
serve it only under an explicit destination-owner grant to that exact
worldd identity; adjacency or a portal link alone grants no permission.

Completion percentages below are working estimates for each named requirement,
based on the evidence and open acceptance gates in [implementation status](docs/elsemesh-status.md)
and the linked runbooks. They measure requirement completion, not code volume.
Completed milestones have been moved to [GOAL-done.md](GOAL-done.md). Reassess
these estimates when new verification evidence is recorded.

World behavior extensions must be owner-signed modules executed in dedicated,
bounded browser Workers. Workers may use JavaScript or WebAssembly (WASM); neither
runtime is preferred in advance. Choose the better-performing option using
reproducible, same-workload benchmarks on supported hardware. Measure end-to-end
CPU/frame time and responsiveness as well as startup, download/transfer,
instantiation, first-use, and memory costs. Do not select a runtime based on
assumptions about language or format; a kernel-only microbenchmark is not
sufficient. Keep correctness and conformance coverage for both implementations
while comparing them.

## Current priority: finish Tidewater package integration and parity

**Repository separation: 100% — complete.** The structural split and its
verified submodule boundary are recorded in [GOAL-done.md](GOAL-done.md).

**Tidewater package integration and parity: 93%.** This estimate follows the
current acceptance record in [`SPLIT-progress.md`](SPLIT-progress.md). Tidewater
authored data and gameplay modules are in its pinned world repository. The
signed package loads through ElseMesh's versioned interfaces. The authoritative
appearance target is the WebGPU build from the `tidewater/main` branch of
`dgreenheck/tidewater`; pre-split ElseMesh captures are useful for identifying
regressions introduced by the split, but do not replace the original game's
appearance as the parity target. The matched AMD comparison recorded on
2026-11-19 found no meaningful default-path darkening at the beach camera after
matching auto-exposure settings. Production-water fishing has also been
exercised through live WebGPU and WebGL browser sessions.

The remaining gates are to compare additional views and materials and measure
supported-hardware FPS with a controlled method. Tidewater's signed-Worker
browser test now compares WebGPU and WebGL through cast, catch, sale, and shop
purchase from matched fresh in-memory wallets; it asserts matching ending
state. This test uses synthetic water and does not establish production-water
or persisted-profile parity. Keep the timber, houses, fish stand, harbour,
vegetation, LOD, water, spray, and lighting/shadows as distinct visual
findings. The WebGPU headless review on 2026-11-17 confirmed
that the hosted package used the AMD RADV adapter and rendered its three-cascade
shadow path; its headless FPS is not a performance measurement. WebGL remains a
content/gameplay alignment check after the original WebGPU appearance is
established. See [`SPLIT-progress.md`](SPLIT-progress.md) for the detailed
evidence and open gates; existing captures do not alone establish completion.
Users may adjust an engine-owned minimum-FPS target and related quality
controls. The engine may adapt render scale, shadow/reflection cost, texture
mip or residency, and selection among the shared authored LOD assets at runtime
to approach that target. These are adjustable rendering-cost settings, not
separate content variants: WebGPU and WebGL must resolve the same authored
objects, placements, geometry, texture sources, variants, and material inputs
through the same visibility/LOD policy. A renderer may sample a different mip
level or residency tier from the same authored texture when quality settings
require it; the texture asset and source content remain shared. The active
quality level may differ between WebGPU and WebGL when their measured frame
rates differ, so their current LOD or mip selection may differ while both use
the same authored asset families and engine policy. At matched view and quality
settings both renderers must select the same LOD assets. Quality controls may
reduce rendering cost or choose coarser levels from the shared assets, but must
not drop object classes or switch to backend-specific objects, placements,
geometry, or texture sets.

The renderer architecture is hybrid across worlds and renderer-neutral within
each world. ElseMesh owns backend selection and translates portable content and
simulation through its WebGPU and WebGL presenters. Native world definitions
must not select a renderer or contain backend code. The engine determines which
registered presenter can consume each world's authored contracts and the
browser's supported features, then chooses a suitable backend for that world.
An existing world format may use an ElseMesh compatibility bridge that reads it
unchanged when that is the only faithful path; AI Portals should initially use
the Three.js/WebGL compatibility path without changes to its repository.

Renderer choice can change as the player crosses between worlds. On a portal
transition, preserve the browser client's player and simulation state while
ElseMesh selects the destination world's presenter. A portal view into another
world must use that destination's compatible presentation path and remain a
contiguous, LOD-aware view from the mapped camera position. Define and verify
the render-target/composition boundary for WebGL-to-WebGPU and
WebGPU-to-WebGL portal views; do not assume both worlds must share one backend
or that the same backend must render the whole visit. A world author must not
have to implement both renderers.

WebGPU and WebGL views of portable worlds must be tested against the same
world-authored inputs. For Tidewater visual parity, compare WebGPU to the
authoritative `dgreenheck/tidewater` `tidewater/main` WebGPU output; use a
pre-split ElseMesh render only to isolate split regressions. Then verify that
WebGL presents the same authored content and appearance. Both backends must
consume the same world-authored objects, geometry
and LOD assets, textures, material data, variants, placements, and shared
visibility/LOD decisions. This includes vegetation, shoreline logs and debris,
buildings, stands, and harbour props. Do not recreate WebGPU content as a
WebGL-specific copy or substitute hand-built objects for the authored assets.
Do not copy WebGPU shaders into WebGL; ElseMesh owns paired backend adapters that
translate the same content and renderer-neutral material contracts for each GPU
API. A distant proxy is valid only when it is an authored LOD asset selected by
the shared LOD plan. Do not keep separate world/game loops or move
renderer-specific presenters into Tidewater. Keep Tidewater authored content
and gameplay modules in its repository, with ElseMesh providing generic
browser-worker hosting,
lifecycle, and message transport. World modules are owner-signed,
hash-verified assets executed in dedicated workers; JavaScript and WebAssembly
are both candidates, and the same-world workload must determine the selected
runtime through measured end-to-end performance. Pass versioned messages
without engine object references, bound execution time, and terminate
unresponsive workers. Keep each world's event vocabulary and gameplay rules in
that world package, not in the ElseMesh engine. Preserve per-world state
isolation and the declared shared, player, group, or persistent scopes. Keep
player platform identity across portals without leaking instance state.

**Graphical world editor: 0%.** After package import and multiplayer acceptance
pass, build the editor in ElseMesh so it edits the mounted Tidewater repository.

The repository split itself is complete. Its boundary decisions and acceptance
record are in [GOAL-done.md](GOAL-done.md); this file tracks the remaining
product work.

## Active engine/world-separation continuation

The current implementation goal also requires finishing the behavior and
identity boundary across world packages:

- Keep reusable behavior dispatch and browser-worker hosting generic in the
  engine registry. World-owned JavaScript or WebAssembly modules define
  world-specific events and gameplay; sign and hash their assets, pass
  versioned messages, bound execution time, and terminate unresponsive
  workers. Choose whichever worker implementation, JavaScript or WebAssembly,
  has better measured end-to-end performance on supported hardware, including
  startup, transfer, instantiation, first-use, responsiveness, and memory
  costs. Do not add Tidewater-specific
  events or gameplay rules to the engine.
- The ElseMesh v3 wire and ID namespace migration is complete; see
  [GOAL-done.md](GOAL-done.md). Keep rejecting old protocols and IDs without a
  compatibility parser.
- Keep Tidewater and other authored world data in their respective world repositories;
  the engine supplies generic providers and versioned runtime contracts.
- Verify Tidewater gameplay against `tidewater/main` where the original game
  exposes the same behavior, using pre-split ElseMesh traces as migration
  regression checks. Compare WebGL content and gameplay to the same world data
  and behavior; its visuals must also match the Tidewater appearance target,
  rather than being treated as a separate baseline.
- Treat avatar and vehicle presentation as portal-travelling entities. A
  destination may cap complexity or moderate participation with a signed
  allowlist of avatar profiles and permitted avatar/vehicle combinations. The
  engine owns backend-neutral transfer and enforcement; worlds author the
  accepted profiles and combinations. Current support is only a per-avatar
  stock-mesh cap and the bundled Downeast boat runtime. Signed avatar-profile
  and avatar/vehicle allowlists now gate portal and owner admission; broader
  avatar and vehicle catalogs and per-profile complexity metadata remain.

These gates are not complete merely because repository separation and the
existing registered browser behaviors are in place.

## Remaining goals

The requirements below remain part of the project's longer-term direction, but
they are secondary until Tidewater package integration and parity acceptance
are complete. Keep detailed protocols, procedures, schemas, and dated evidence
in `docs/`.

## Product requirements

- **World daemon and identity (75%):** provide the Go/libp2p `worldd` for Linux
  and Android/Termux, signed node/world manifests, content-addressed assets,
  distinct host/gateway/bootstrap/relay/cache roles, and no static client
  serving from the daemon, with owner-scoped neighbor caching and optional
  `thruhold.org` bootstrap links. See [ThruHolds](docs/thruholds.md),
  [world and network design](docs/world-network-design.md#design-goals), and
  [implementation status](docs/elsemesh-status.md).
- **World content and export (70%):** export deterministic, self-contained packages
  that carry the renderer's visual inputs and retain GLB collision/fallback
  data. Preserve the original island's visual quality, support the Linux FPS
  priority/Visual Quality choice, and preserve Android's full-quality path.
  Extend this with a region-provider boundary for worlds generated or decoded
  on demand: providers describe bounded regions and revisions, serve
  integrity-checked content, and support cancellation and shared host-side
  caching. Keep the signed static-package provider as the default adapter, so
  Tidewater manifests, asset hashes, startup, and package behavior remain
  unchanged while dynamic providers are introduced.
  See [world authoring](docs/world-authoring.md#replaceable-world-content-and-packaging), the
  [terrain package contract](worlds/tidewater/docs/schemas/terrain-package.md),
  [world and network design](docs/world-network-design.md#world-hosts-and-dynamic-region-providers),
  [graphics priority](docs/graphics-priority.md), and
  [graphics review](docs/graphics-review.md).
- **Bridge-backed world launch and entry selection:** allow the normal launch to
  continue opening Tidewater unchanged while an explicit command-line world
  override selects another provider/world. The selected world's data defines
  its entry prompt, choices, spawn poses, and optional appearance palettes;
  ElseMesh supplies a generic chooser and must not hardcode world names or
  world-specific behavior. Persist a visitor's choice per world and use it for
  arrival and avatar appearance. Keep implementation and evidence in
  [world and network design](docs/world-network-design.md#world-selection-and-world-authored-entry-choices)
  and [implementation status](docs/elsemesh-status.md).
- **Runtime presentation (75%):** implement distance-based object and avatar LOD
  with stable transitions and load-based recovery; preserve shared player
  presence, avatar appearance, animations, and vehicle rules. Apply the same
  package semantics in WebGL fallback, including authored object LODs and
  required world components. Dynamic regions must install and release render
  resources and collision together, and region-owned actors must support
  versioned, host-authoritative state changes without arbitrary downloaded
  scripts. See
  [world-object LOD](docs/world-object-lod.md#content-and-streaming-contract),
  [player presence](docs/player-presence.md), and
  [implementation status](docs/elsemesh-status.md).
- **Optional identity and editing (65%):** keep worlds usable without an account;
  support optional Google login, owner-signed roles/revocations, and the
  reviewable AI/Blender editing boundary. **Google, Facebook, and Telegram
  sign-in: 80% done.** Provider verification and browser sign-in flows are
  implemented in source; end-to-end sign-in remains unverified, and Meta's app
  remains in Development. **Provider selection, public identity choice, and
  trusted-neighbor introduction: 0% done.** Let an invite creator choose which
  verified providers a visitor may use. One ElseMesh account key can link
  multiple verified accounts from those providers. After sign-in, ask which
  verified, linkable public profile the visitor consents to show; keep this
  choice separate from the authentication proof, and allow no public link. A
  destination may accept a
  signed, destination-bound introduction from a trusted portal neighbor
  without prompting for sign-in again, then store its own known-player record
  while retaining final admission authority. **ZeroTier identity association
  via ztlib: 60% done.** `worldd` binds an authenticated NodeID from accepted
  overlay TCP sockets to the admitted player; focused tests and the
  ZeroTier-enabled build pass. Browser reachability and UDP/WebRTC identity
  propagation remain unverified. A public TCP connection does not provide a
  ZeroTier identity. **Optional, non-blocking browser-managed ZeroTier
  feasibility study: 0% done.** Only pursue it
  if a measured user need justifies joining ZeroTier inside the browser; public
  world-ID discovery and HTTPS/WSS access do not depend on it. See
  [account roles](docs/account-roles.md) and [visitor identity and world-local
  state](docs/visitor-identity-and-world-state.md), plus the [network
  protocol](docs/world-network-protocol.md#zerotier-browser-transport-and-invites).
- **Portals and multiple worlds (75%):** support independently configured portal
  sides, mapped arrival orientation/travel direction, owner-authorized sharing,
  preview/entry rules, and at least two separately hosted worlds including an
  independently authored world. See [portal authoring](docs/portal-authoring.md#share-one-side-with-a-friend) and the
  [two-world test runbook](docs/testing-two-worlds.md).
- **Loading and transport (70%):** use signed experience metadata for world-specific
  loading stages and readiness, stream content by priority, and derive portal
  lighting from the downloaded destination scene. Apply the same admission and
  readiness rules over WebTransport, secure WebSocket, WebRTC, and relay paths.
  See [world and network design](docs/world-network-design.md#readiness-and-light-continuity) and
  [world and network protocol](docs/world-network-protocol.md#readiness-contracts-and-portal-light-bridges).
- **Internet reachability (60%):** provide public HTTPS/WSS gateway, discovery, and
  relay deployment for devices behind NAT. Standalone daemons remain durable;
  browser hosting is explicitly temporary while its tab is open. See
  [gateway resilience](docs/gateway-resilience.md#intended-deployment),
  [browser hosting](docs/browser-hosting.md),
  [direct WebRTC](docs/browser-direct-webrtc.md), and
  [relay deployment](docs/relay-deployment.md#publish-a-browser-gateway-with-tls).
  **Connection-path diagnostics — 70% done:** the client keeps a bounded,
  redacted report of selected route and transport, provider attempts, safe
  failure categories, local-network permission outcome, setup duration,
  decoded CDN/worldd payload bytes, and exact UTF-8 bytes for serialized
  WebSocket, WebTransport, and WebRTC messages. Remaining: verify the report
  flow in live browsers, including Flip7. Do not silently send world assets
  through a Cloudflare Tunnel; it may carry bounded lookup and signaling. Use
  direct WebRTC or an explicitly configured CDN for asset bytes. A public
  gateway may carry world data only when its signed policy explicitly permits
  it. See [direct browser WebRTC](docs/browser-direct-webrtc.md) and
  [invite-link evidence](docs/invite-link-evidence.md).
- **ZeroTier (60%):** use the dedicated ElseMesh network
  `e3918db4832a3056` with the single `worldd` world server and
  optional embedded libzt membership configured at runtime. The former
  separate CGO-free server build is not a supported variant. The server may
  not expose Central credentials; treat physical path observations as
  transient. Verify routing, ports, peer discovery, and operation without
  Central. See [ZeroTier worldd setup and evidence](docs/zerotier-worldd.md#dedicated-elsemesh-network).
- **Publishing (90%):** host the current ElseMesh client at `elsemesh.org/`, retire
  `/elsemesh`, and show an eight-character source stamp matching the published
  ref. Add a permanent `elsemesh.com` redirect to `elsemesh.org` that preserves
  path and invite query parameters and works over HTTPS. See
  [deployment](docs/deployment.md#github-pages).

## Personal ThruHold and provider failover (70%)

The hosted client may open an owner's configured personal ThruHold by default.
Invites may identify a signed ThruHold, a ZeroTier locator, and ordered
`(libp2p PeerID, HTTPS/WSS gateway)` candidates. The browser resolves and
authenticates candidates but never treats a ZeroTier ID as an IP or joins
ZeroTier. Independent desktop, Flip7, and trusted-friend providers may serve
the same owner-authorized content; owner recovery supersedes temporary
failover authority. An optional resolver/Worker is lookup/bootstrap only and
must not hold world data or credentials.

Acceptance requires independent-provider and unrelated-network checks,
provider stopover and owner recovery, resolver/gateway outage behavior, and
separate lookup/content measurements. The canonical contract and current
boundary are [gateway resilience](docs/gateway-resilience.md#identifiers-and-routes), with operating
details in [deployment](docs/deployment.md) and [browser hosting](docs/browser-hosting.md).

## Invitation-gated launch and staged portal loading (65%)

Support opt-in invitation issuance, redemption, revocation, replay protection,
world/gateway-bound admission assertions, and enforcement on every transport.
**Invite discovery and same-host browser admission: 75% (3 of 4 verification gates).**

1. **Passed:** parse the compact route, verify the signed provider record, try
   its private ZeroTier gateway first, then fall back to HostID lookup.
2. **Passed:** resolve the signed provider and complete authenticated Worker
   signaling without sending world data through the Worker.
3. **Passed on 2026-11-20:** the deployed Pages client loaded an empty test
   world from a compact invite, tried the signed private ZeroTier gateway,
   fell back to HostID/Worker rendezvous, received the manifest directly over
   WebRTC, completed owner presence admission, and reached 100% Ready. Both
   browser-to-owner rendezvous handshakes returned an SDP answer. This was a
   same-host check with an empty world; it does not establish independent-
   network traversal or production-world rendering.
4. **Open:** verify a standard-browser visitor on an independent network
   receives world data and is admitted without joining the shared ZeroTier
   network. Direct WebRTC from pi3 still has an unresolved ICE failure. The
   friend-invite service now supervises a Cloudflare Quick Tunnel and publishes
   its HTTPS/WSS gateway; the public resolver was verified returning the fresh
   gateway for the invited HostID on 2026-12-08. A phone/browser admission test
   through that gateway is still pending. Packet and NAT evidence is recorded
   in [gateway resilience](docs/gateway-resilience.md#public-httpswss-data-gateway).

The Worker remains lookup/signaling only. When available, an invite carries a
short-lived signed private ZeroTier route hint and tries it before contacting
the Worker. Missing or stale hints fall back to HostID lookup; after that the
browser tries the current private route and public HTTPS/WSS or WebRTC paths.
The changing public IP/UDP port is exchanged as an ICE candidate during
signaling, not stored as a durable route. `worldd --webrtc-nat-1to1-ip` exists
for a known forwarded UDP port, but that path remains unconfigured and
untested. A supervised Cloudflare Quick Tunnel now supplies public HTTPS/WSS
for the friend-invite test service; its URL changes when the tunnel process
restarts, and the resolver maps the stable HostID to the current gateway. This
lets the browser use direct WSS without the signaling Worker for this route;
the Worker remains the signed resolver lookup. It must not relay world data.
Independent-network browser admission remains the open gate.

Compact tickets, provider identity pre-registration, and owner invite
management remain separate open requirements below.
The normal browser route is Worker lookup followed by direct HTTPS/WSS or
WebRTC to a reachable provider. **Bearer invite admission foundation: 70%.**
`worldd --create-invite PLAYER_NUMBER` issues a ticket with a random 128-bit
secret, defaulting to 24 hours and refusing any longer lifetime; the server
stores only its SHA-256 verifier and expires old
records, and gates manifest, package, region, and gameplay access on admission.
An invite can bind a verified world-scoped identity and a linked browser key;
an unlinked key cannot extend a bearer claim beyond 24 hours. Focused server
tests cover expiry, claim binding, key continuity, and invalid tickets. The
current `i1-` wire format is still longer than the planned compact format,
and browser-to-world phone acceptance remains pending. Per-invite abuse
controls and complete owner tooling also remain to be verified.

HostID is more durable than managed IPv4/IPv6 addresses, which can be
reassigned. The Worker resolves the HostID through the current signed worldd
registration and returns the managed address; it does not relay world data.
ZeroTier registration already gives worldd its current managed address, so
this lookup does not need a ZeroTier Central API key. The visitor's device
must join the shared network and the browser then connects directly to the
resolved private address and ticket port. The Worker remains useful for
address resolution and optional signaling, while the worldd validates the
player-bound invite. A direct-IP ticket could remove address lookup but would
become stale when the managed address changes. For browser-only visitors
outside ZeroTier, direct WebRTC may fail under restrictive NAT; a direct
HTTPS/WSS gateway requires inbound reachability. Do not silently route world
content through the lookup Worker.
See [invitation protocol](docs/world-network-protocol.md#invitation-admission-and-launch-grants).
**Three-provider friend-invite acceptance (0% end-to-end):** acceptance requires the owner
to create one world-local player and issue one `elsemesh.org?invite=` URL
allowing that invited person to authenticate through any of their enabled
Facebook, Google, or Telegram accounts. Each allowed account must be proven
and bound to that same player; authentication through an unrelated account
from an allowed provider must not redeem the invite. The browser must then
open the invited world from the URL. Provider verification code, client IDs,
server credentials, and the hosted test gateway are in place, but no complete
provider-to-world browser sign-in has been verified; Meta remains in
Development pending business verification. Keep contact details out of the
URL and logs; a typed phone number, email, or profile URL is not proof of
identity. **Owner player/invite management (CLI and private web UI): 15%.**
`worldd` has basic invite issue/revoke and verified-subject register/revoke
commands; full player records and the private management UI remain open. Provide
`worldd player` and `worldd invite` subcommands for scripts plus a small owner
web interface using the same validated operations. Support creating/editing
world-local player records, linking only verified identities, setting invite
provider allowlists/expiry, and revoking access. Keep the web UI on loopback by
default; if enabled on a private network, keep it off the visitor gateway and
require owner authentication. Support stable opaque IDs and structured CLI
output. The interface and security boundaries are specified in
[visitor identity and world-local state](docs/visitor-identity-and-world-state.md#owner-player-and-invitation-administration).
A bearer ticket may have a shorter owner-selected lifetime, but never more
than 24 hours. An identity-bound invite can require the visitor to authenticate
with one of the verified providers registered for that player: Facebook,
Google, and/or Telegram; those tickets do not need a bearer secret or player
number. The owner can enable all three, allowing the visitor to choose any
linked account. When `worldd` is configured for ZeroTier, ZeroTier identity
association is enabled by default. The owner need not know the visitor's
ZeroTier Host ID when creating an invite. The server's ztlib identity proves
the server node, not the visitor; the visitor Host ID can be associated with
the world-local record only after a verified client-side ZeroTier integration
proves control of it. Browser ztlib/WebAssembly remains a feasibility and
performance benchmark, not an implemented sign-in path. After
authentication, the visitor chooses which verified, publicly linkable
provider identity to show other players; authentication identity and visible
identity are separate choices, and a private/no-link
choice remains available. A signed ZeroTier route may carry the network ID and
managed IP, provided the visitor's device has joined and been authorized on
that network. Never include a private credential or
reusable account token. A ZeroTier NodeID identifies the
authenticated network node; an owner-controlled database association can make
it a player identifier in that world. This association does not prove a
Facebook, Google, or Telegram identity, and IP addresses remain route hints.
The destination `worldd` remains the final admission authority. Until
client-side ticket parsing, signature verification and remote admission are
implemented and verified, the browser can use direct world/gateway URLs or
configured resolver lookups; those are not revocable owner-issued tickets. A
remote visitor still needs a reachable secure gateway, tunnel, or
browser-compatible relay and an owner-authorized admission path. DNS or a
redirect only reaches the static
client; it does not make a private daemon reachable. The current Pages
deployment serves `https://elsemesh.org` directly (HTTP 200, no redirect in
the 2026-11-18 check); any future redirect must preserve the `invite` query.

Invitation launches use the destination world's authored spawn as the preferred
entry point. Move the player only when a player or colliding object occupies
that point, choose the nearest free location within the world's configured
maximum displacement, and reject entry if the bounded area has no free
location. Portal handoffs retain their mapped destination pose and bypass this
allocation. Every world must author both its maximum visitor count and its
spawn displacement radius; Tidewater's selected values are 128 visitors and
8 m. Owner-authoritative presence atomically enforces the visitor limit and
selects a free spawn candidate, preventing simultaneous entrants from
reserving the same spot. Invitation entry fails closed when the owner cannot
admit the visitor, because capacity and occupancy cannot otherwise be checked.
Signed experience metadata must declare bootstrap, minimum-visible, and
visible content; the client must hold at the threshold until crossing
requirements are met, then continue prioritized streaming. Portal lighting is a
provisional/refining result from the rendered destination scene, scoped to the
portal and bounded in cost; it is not a separately published light descriptor.

The normative requirements, wire contracts, and test plan are maintained in
[world and network design: invitation and readiness](docs/world-network-design.md#invitation-gated-entry),
[world and network protocol: admission and readiness](docs/world-network-protocol.md#invitation-admission-and-launch-grants),
and [portal authoring: preview readiness and light bridge](docs/portal-authoring.md#preview-readiness-and-light-bridge).

## Verification and completion (65%)

Run the focused source/build checks plus the live browser, two-world, gateway,
independent-network, and isolated Flip7 checks required by the linked docs.
Record dated results and remaining gates in
[implementation status](docs/elsemesh-status.md) and the relevant runbook.
Do not call the goal complete because code or local tests exist: completion
requires the documented deployment, cross-network, rendering, and content
acceptance evidence. Keep the repository clean, commit the implementation and
documentation, and push to the configured working remote where feasible.

## Bridge-driven engine evolution

Support source-backed worlds through a generic `WorldContentProvider` boundary
alongside the existing signed static-package provider. A provider may translate
an installed or otherwise authorized source into bounded, versioned regions at
runtime; it must preserve world ownership, admission, asset integrity, and
transport limits. The browser and daemon should share the same provider
contract, while a host owns one bounded RAM/disk cache shared among its
visitors. Cache entries are keyed by world, source revision, converter version,
and region, and must be evictable after they are no longer in use.

The normal world launch remains Tidewater. Add an explicit world/provider
override for bridge development and hosted deployment, with the chosen world
specified by world data or profile rather than a special-case branch in
ElseMesh. On entry, a world's validated metadata may present a prompt and
bounded choices that resolve to authored entry poses and appearance palettes.
The chooser is generic; world labels, choice IDs, spawn positions, and avatar
palette data are authored by each world. Retain a visitor's selection per world
and apply it consistently to invite entry and future portal entry.

This evolution is additive and must not make Tidewater depend on a bridge.
Retain its current signed manifests, content-addressed assets, startup and
rendering path as the static-provider regression baseline. Avoid a renderer or
engine replacement: keep the existing WebGPU renderer and WebGL fallback, and
extend their data interfaces for streamed geometry, textures, collision, and
dynamic entities. Detailed bridge milestones and source-specific constraints
belong in the applicable world repository; ElseMesh owns the reusable
provider, physics, entity, identity, and compatibility contracts.


## Deferred focus: earlier entry into streamed worlds (35%)

This work remains deferred until Tidewater package integration and parity
acceptance are complete. The entry/loading objective and its implementation
notes are retained here for continuity:

## Goal (35% overall)

Let a player enter a remote world as soon as the signed manifest, spawn area,
and minimum entry content are ready. Do not keep the loading screen up until
the whole world, all background assets, or every shader variant is loaded.

The existing world streamer should continue loading visible, nearby, portal,
and background content after the first frame. Portal preparation remains a
separate readiness problem: a portal view and a crossing must wait for the
destination content needed to render and safely cross that portal.

## Current process and blockers

Remote startup in `src/App.js` currently:

1. Fetches and verifies the world manifest.
2. Sets the signed spawn position.
3. Selects initial objects and components near or visible from the spawn,
   admitting unbounded records only through the `nearby` tier.
4. Downloads the selected initial assets, currently including the `nearby`
   tier.
5. Parses and installs those assets and components.
6. Activates the hosted world and presence, and schedules the remaining world
   content for view-driven streaming.
7. Returns from `App.init()`. The loader is hidden and the render loop starts;
   full remote-world shader precompilation and GPU warmup are deferred until
   after the first frame.

After `App.init()` returns, `src/main.js` hides the loading screen and starts
the render loop. The player’s spawn pose is known earlier, but the player
cannot be seen or move until the initial selected assets and components are
installed.

The current startup does not download every manifest asset: the initial asset
ID filter limits the request set, and unbounded records are admitted only
through the `nearby` tier. Remaining sources of entry delay include:

- selected initial assets must finish downloading before entry;
- large monolithic assets, such as terrain packages, cannot be partially
  downloaded;
- component installation can perform expensive decoding or runtime setup.

## Entry-ready phase (15%)

Define an explicit small bootstrap set required for the first usable frame:

- signed manifest and spawn data;
- collision or ground data for the spawn area;
- immediate visible and nearby geometry;
- required terrain or environment representation;
- global sky, sun, and ambient-light baseline;
- world components explicitly marked as required for entry.

Load and install only this set, then:

1. Activate the hosted world and presence.
2. Start the render loop.
3. Hide the loading screen with world-specific copy indicating that more
   content is loading.

The bootstrap contract must be explicit. Unbounded legacy objects/components
must not silently become startup blockers; give them streaming bounds or move
them into progressive loading. Keep the existing guest and signed-manifest
validation rules intact.

## Progressive phase (70%)

After the first frame, keep and extend the existing view-driven streaming:

- load objects visible through the camera;
- load nearby objects next;
- load background content afterward;
- cancel and reprioritize work when the player turns, moves, or changes portal;
- continue loading world components asynchronously;
- preserve hash verification, provider fallback, and bounded concurrency.

The existing `updateWorldStreaming()` loop already performs this work about
every 400 ms. It should remain event/view driven rather than becoming a full
world preload loop.

## Shader startup (20%)

Move full shader precompilation and GPU warmup out of the critical entry gate.
Compile only the minimum pipelines needed by the bootstrap scene before the
first frame. Compile remaining variants and perform additional warmup while the
player is already in the world. A first-use stall must be handled by the
progressive loading state rather than preventing all entry.

## Asset-format limitation (20%)

Priority labels cannot interrupt one large asset download. Truly early entry
for large worlds requires spatially chunked terrain/structure assets or a small
bootstrap collision/visual representation followed by detailed chunks. Treat
this as a packaging/content-streaming requirement, not only a client scheduler
change.

## Portal behavior (65%)

Portal views and crossings keep their own readiness thresholds. Before showing
a useful preview, fetch the destination manifest and the structures, textures,
lights, and objects visible through the aperture, plus the destination global
environment and dominant light baseline. Show a provisional view when data is
incomplete and refine it as higher-priority destination data arrives. Hold the
player at the threshold until the destination crossing set is ready.

Portal lighting is computed dynamically from the destination scene currently
downloaded and rendered by the client. It is not an authored or signed light
descriptor. Keep any transferred effect local to the doorway and cap its cost
and intensity. Full cross-world shadow maps and global illumination remain
deferred.

## Acceptance checks (35%)

- Demonstrate that the player is visible and controllable after the bootstrap
  set completes, before background assets finish.
- Verify delayed background assets continue loading after entry.
- Verify unbounded legacy content no longer blocks entry unexpectedly.
- Verify minimum pipeline compilation permits a usable first frame.
- Verify progressive loading reprioritizes and cancels correctly as the player
  moves.
- Verify portal views remain provisional until destination data arrives and
  refine progressively.
- Verify portal crossing still waits for its declared destination requirements.
- Verify large monolithic assets are documented as a remaining packaging gate.
- Run focused browser tests and a rendered two-world session; distinguish local
  startup success from independent-network and device acceptance.
