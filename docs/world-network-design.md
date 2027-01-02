# World and network design

This is the high-level design for ElseMesh worlds, the network that connects
them, and portal handover. It starts with the intended product model and then
records what the current implementation actually guarantees. The protocol
details and limits live in [world-network-protocol.md](world-network-protocol.md).

## Design goals

### World hosts and dynamic region providers

For every provider type—signed static packages, bridge-backed worlds, and
future providers—schedule content by importance and whether the browser
already has the exact verified bytes cached. Prioritize collision and movement
safety data at the player's current location, then visible content and the
reachable movement frontier. Nearby portal destinations also become important
as the player approaches them, so prepare their preview and crossing data in
time. Predicted-next-location data is less important than current-location or
portal-crossing data already retained in cache. A cache hit should avoid a
download and should not displace more important uncached data. The browser
already knows its own cache; if server scheduling needs that information,
exchange bounded hints for relevant content IDs rather than a full browser
cache inventory. Send the metadata needed to verify and use selected content,
but do not add redundant totals (such as total region count), complete
provider indexes, or unrelated catalogs to browser-facing manifests,
descriptors, or invite responses. Preserve signatures and content-integrity
checks for all data that is sent.

World size changes how much content can be fetched early. A small world may
fetch all required content when its verified byte cost fits within the
browser's available cache budget without evicting data of equal or higher
importance. A large world should stream progressively and keep cache admission
focused on the player's location, reachable movement, and nearby portal
destinations. The browser owns cross-world cache admission and eviction,
because `worldd` cannot know which bytes in a particular browser profile are
more valuable. Rank retained content by spatial relevance and safety first;
use recency to order entries of similar importance. Cache policy and prefetch
must be bounded by byte budgets, not by region counts.

Use the stable ElseMesh profile PeerID derived from its persistent `node.key`
as the world **HostID**. Bind it to `worldId` in an owner-signed provider or
session advertisement. Keep `worldId`, ElseMesh HostID, ZeroTier Host ID
(called NodeID in its API/config), and ZeroTier network ID distinct. ElseMesh
HostID and `worldId` are the normal discovery identities. The plain
`elsemesh.org` entry remains a single-user experience and does not ask the
visitor to join ZeroTier. An invite first tries its signed private route when
available and the normal public provider/rendezvous route. ZeroTier join help
appears only after a route failure where the shared network could provide an
alternative. The network ID comes from client configuration and is not copied
into the invite. A visitor joins the one shared ElseMesh network once on the
device; worlds do not each require a separate network. World-level admission
and player authorization remain separate from network membership. The Worker
carries lookup and signaling traffic only, not world content.

ZeroTier roots establish overlay paths; they do not register ElseMesh worlds
or authorize world membership. A ZeroTier NodeID identifies a ZeroTier node,
but does not register an ElseMesh world or by itself identify a social
account. Participating world hosts and invited player devices join the shared
ElseMesh network. A browser uses its device's OS route; it does not run ztlib
or join the network itself. ZeroTier can establish direct peer paths and relay
when direct connectivity fails. Treat overlay reachability as transport only:
every `worldd` still checks that world's signed admission policy and player
permissions. The owner's association of an authenticated ZeroTier Host ID
with a world-local player record remains distinct from social-account linking.
IRC may be evaluated as an alternative lookup method, but lookup does not
replace authenticated identity.

Each hosted world uses its own persistent `worldd` data directory and embedded
ZeroTier identity. The default libzt state path is `<world data>/zerotier`, so
separate `--world-profile` or world-source profiles get distinct HostIDs while
restarts preserve each HostID. Set `--zerotier-data` only when intentionally
choosing a different persistent identity path.

The ordinary package provider serves declared, hash-verified assets. A dynamic
region provider needs bounded on-demand decoding and delivery, cancellation,
content integrity, and memory/cache limits. `worldd` owns the allowed region
scope and checks requested cells against the player's last admitted pose and
the owner's view and movement limits before forwarding them to the provider.
The browser can ask for cells needed by its current view, but it cannot expand
the region scope or make `worldd` serve cells outside that admitted view. A
provider may index many source-map candidates. Its total candidate count and
complete region index are provider-side implementation details: they may be
reported to `worldd` for operational use, but must not be sent to a browser or
player. Do not expose counts, a world-wide ID list, or unrelated region
metadata in the initial descriptor or invite response. `worldd` keeps the
provider's authorization scope server-side. The `worldd` runtime now supports
a world-owned spatial selection policy in the private provider descriptor.
Each bounded zone names only region IDs already inside that provider's
authorized scope and assigns an importance such as `nearby` or
`visible`. `worldd` validates and pins this policy, then evaluates it
against the visitor's server-accepted pose, a two-second movement envelope,
and proximity to an enabled signed portal. It sends a versioned snapshot of
only that visitor's currently selected IDs and their importance, and only
when the selection changes. Bridge-backed providers can pass world-authored
spatial selection zones to `worldd` without exposing those rules to the
browser. A bridge must emit zones only when the owning world has validated
the regions' world-space placement; candidate relationships alone do not
establish safe spatial bounds. Until a world supplies that evidence and
configuration, its provider remains on its entry-region selection.
The browser may fetch metadata and cells only for IDs in its current
server-issued selection; it cannot broaden that selection or choose an
arbitrary region. `worldd` checks catalog and content requests against the
same per-visitor selection. Do not send total counts, the full policy, or
unrelated IDs to the browser. Small worlds can declare an
always-selected zone only when its verified content fits the browser's
available cache budget without displacing equal- or higher-importance data.
Browser cache hints may refine content priority but must not authorize access.

Per-world map IDs, entry pose, preview layers, spatial selection zones, and
presentation belong in configuration owned by that world's repository; the
world provider reads that configuration and publishes the validated descriptor
consumed by `worldd`. Do not put world map IDs or titles into shared runtime
source. It must not pretend that transiently converted game data is the same
as an authored static package. Game-specific implementation details belong
with the owning world repository.

### Static asset delivery and CDN caching

World discovery and world content have different routes. The invited
worldd remains authoritative for the signed manifest, invite and player
authorization, presence, collision, movement, and dynamic region requests.
Immutable render assets may be fetched directly by the browser from a
world-selected CDN, so a visitor does not have to download every mesh and
texture through the worldd data channel. The Cloudflare Worker remains outside
the content data plane. A CDN response is only a byte source: the browser
checks the declared size and content hash before decoding it, and falls back to
an authorized worldd or cache provider if the CDN request fails.

World source has one `contentDelivery` setting: `private`, `hybrid`, or
`public`. It defaults to `private`. Private mode rejects CDN URLs. Hybrid mode
uses `publicAssetIds` to select the assets whose bytes the owner accepts making
public; all other assets remain available only through authorized providers.
Public mode gives every package asset a public CDN URL. Both hybrid and public
mode require a shared `--cdn-base-url` when converting the source to a signed
manifest. This keeps the operator choice small while making public exposure
explicit and reviewable in the world's own repository.

Each public signed-manifest `cdnURL` must end in `/sha256/<digest>` matching
the asset ID. Use the same base URL across worlds to give byte-identical assets
the exact same URL and cache key. World ID, manifest ID, and world-specific
path prefixes must not be part of the key for shared immutable bytes. Publishers
upload the digest object once and all world manifests reference that same CDN
object. CDN objects use immutable cache headers, and a new object is published
when the bytes change. World operators consent to treating published assets as
public-domain content for distribution; copyright-sensitive derived content
is outside project scope.
Do not upload bridge output or other content merely because it is present in
worldd's local store. A world owner must opt the relevant assets in to the
selected distribution target. The public-content decision is independent of
whether the content came from a bridge or a static package.

Cloudflare R2 behind a custom domain is one possible CDN target, using an
account controlled by the world operator. Never use the Cloudflare account
that operates ElseMesh services or an individual developer's account for world
asset publication. The publisher uploads opted-in objects directly to R2,
while browsers fetch them through Cloudflare's cache. Do not put the resolver
Worker in this path. Public CDN assets are intentionally retrievable by anyone
who knows or discovers their content hash. Private assets continue through an authorized
world provider. R2's public development URL is for testing and is not the
production cache path. This target still has an unresolved cost-control gate:
R2 storage and operations above the free allowance are billable, and Cloudflare
does not currently document an R2 spending limit. Do not describe this as
zero-cost or activate it for unrestricted public reads until a hard storage
and request ceiling is enforced. A Worker Free front end would fail closed
after the account's 100,000 requests per day, but that quota is shared across
the account's Workers, including the resolver, and it does not cap R2 storage.
That option needs an isolated account or explicit resolver-capacity analysis
plus a separate storage quota before it can be accepted.

GitHub Pages is not a default world-asset origin. GitHub's current terms restrict
free hosting for sites primarily directed at commercial transactions or
commercial SaaS; whether that applies depends on the service's use. Pages also
limits published sites to 1 GB and has a soft 100 GB/month bandwidth limit, so
the completed selected-entry export does not fit in one site. A smaller,
explicitly selected asset set may fit if its use meets the terms. The jsDelivr
API documents a 50 MB maximum for GitHub-backed packages, so it
cannot host the completed multi-gigabyte preview-entry export as one package;
its terms also prohibit general-purpose file/media hosting. See [GitHub Pages
terms](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features#pages),
[GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits),
[jsDelivr API restrictions](https://github.com/jsdelivr/data.jsdelivr.com), and
[jsDelivr terms](https://github.com/jsdelivr/jsdelivr/blob/master/Terms%20of%20Use.md).
GitHub Releases allow up to 1,000 assets per release and files under 2 GiB,
with no stated aggregate release-size or bandwidth cap. However, a live
cross-origin check of a public release asset followed its redirect and found
no `Access-Control-Allow-Origin` header on the final response. Do not use
release assets for browser CDN fetches unless the actual delivery path is
verified to provide CORS; adding a proxy would make that proxy the asset host.
See [GitHub release limits](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)
and the [browser fetch check](invite-link-evidence.md#github-release-asset-cors-check).
The public `raw.githubusercontent.com` endpoint also returned HTTP 200 without
`Access-Control-Allow-Origin` in a live cross-origin check, so it cannot be
used directly by the browser's verified `fetch()` path either. A proxy that
adds CORS would itself become the asset-serving host and would need its own
capacity and cost assessment. See the [raw endpoint check](invite-link-evidence.md#github-release-asset-cors-check).

CDN delivery reduces asset transfer time after the manifest is available; it
does not make ZeroTier route attempts, Worker lookup, signaling, or worldd
authorization faster. Measure those startup stages separately from first
collision-ready view and later visual refinement. Keep collision and
traversal-safety assets on their existing highest-priority authorized path;
CDN availability must not delay or bypass the movement gate. Progressive
texture/model tiers remain independently addressable and cacheable by their
own content identity.

The browser validates signed digest URLs, checks an origin-wide CacheStorage
entry keyed by the canonical digest URL, and verifies the cached size and
SHA-256 before use. In-flight downloads for the same URL are coalesced. On a
miss it fetches with credentials omitted, verifies the response, stores the
bytes for later world loads, and falls back to the authorized provider if CDN
delivery fails. An isolated Chromium test confirms two world loads use one
network transfer. CacheStorage is partitioned by the ElseMesh site origin and
browser profile; worlds using the same ElseMesh client share entries when they
name the same URL. A shared digest URL also gives the CDN one immutable object
and edge-cache key regardless of how many world manifests reference it. The
publisher at `tools/publish-world-cdn-assets.mjs` validates opted-in signed
assets, stages them into a local directory for any operator-managed static
host, and has optional R2 and Pages adapters. Remote Cloudflare publication
requires an explicit Wrangler executable authenticated to a separately
controlled world-operator account; the account used for ElseMesh services is
not used for CDN publication. A real upload and fetch through a deployed CDN,
including reuse by two world manifests, remain unverified. The current Pages
build does not publish the world package asset tree. This section is the
single design reference for the distribution path.
First-time delivery of generated regions through a shared CDN and peer-assisted
immutable asset delivery are tracked in the
[implementation roadmap](elsemesh-status.md#shared-cdn-for-first-time-region-visitors)
and the [peer-assisted delivery design](peer-assisted-assets.md).

Generated region delivery must keep selection and bytes as separate layers.
`worldd` authenticates the visitor, evaluates the accepted pose and nearby
portals, and sends only that visitor's current region selection and the URLs
needed for it. Never send the browser a complete provider inventory, total
candidate count, or all-region URL map. For a selected region, a provider may
reference a public CDN URL only when the payload is immutable and shared across
visitors. The URL must address the SHA-256 of the complete payload, and the
owner's configured `private`, `hybrid`, or `public` mode must permit its
publication. Keep pose-filtered cell catalogs, presence-specific responses,
movement checks, and other visitor-dependent data on the authorized `worldd`
path; do not make those responses public merely because they contain an ETag.

Public region payloads must be published before a cold visitor needs them.
The provider-side build or owner-run publisher needs to produce the payload,
its byte length, digest, content type, and immutable object from the exact
provider/cache revision that `worldd` has loaded. An authorized selected-cell
response may include only that cell's payload identities and source-key-to-
digest mappings for its usable static-mesh LODs; it must not expose the
provider inventory. The signed world manifest carries `cdnBaseURL` when the
owner configured hybrid or public delivery. The browser derives a digest URL
from that signed base only in public mode. In hybrid mode it uses a CDN URL
only when the exact digest and length already appear in the signed manifest's
asset allowlist. On CDN failure, the browser requests the same selected
payload from the authorized provider and checks its complete SHA-256 and
length. A later update creates a different digest URL, so old immutable
objects can remain cached. This removes repeated public payload transfer from
`worldd`; it does not remove world admission, region selection, or live-state
traffic.

Provider-wide collision indexing diagnostics stay inside `worldd`, too. The
browser requests only a compact `collisionCoverage` boolean when its first
bounded cell-index batch for a region needs to know whether absent cells can be
treated as empty. `worldd` translates that request into a provider-only
inventory query, computes the boolean fail-closed from the full provider
inventory, then removes `collisionSourceInventory` and its diagnostic paths
before returning the selected cells. Later batches omit the summary. Browser
requests cannot set the provider-only `sourceInventory` or `payloadAssets`
flags themselves.

The browser accepts selected-cell `payloadAssets` entries containing only
`{ payload, id, bytes, kind }` and selected-cell `cdnAssets` entries containing
`{ sourceId, id, bytes, kind }`. For static meshes, `sourceId` is the
engine-generated `local-mesh-lod:<encoded mesh path>:<encoded material key>:<lod>`
asset key used by the renderer; `id` is the immutable SHA-256 object. The
browser retains these mappings only for mesh LODs referenced by the selected
cell's generated model sets, then routes eligible downloads through the
existing SHA-256 CDN verifier with authorized-provider fallback. `worldd` gates
the cell-index request against the visitor's selection and pinned provider
revision, and filters payload references against its startup-loaded publication
receipt before forwarding them. It adds internal provider query flags only
after it has checked the visitor's selected cells and the world's delivery
mode. Private delivery never requests payload references; hybrid and public
delivery do. The provider computes collision and visual references from the
same cached bytes used by its payload route. `worldd` verifies the provider's
response headers against its startup-pinned source and cache revisions. The
owner-run exporter walks the loopback provider's cell catalogs in bounded
batches, fetches each unique whole-cell payload and usable local mesh LOD
through a provider lease, and creates the operator-side
`elsemesh.generated-assets/1` inventory with digest-named files and optional
`sourceIds` aliases. It pins the provider's WorldID, source revision, and cache
revision and verifies each downloaded payload against its declared digest and
size. The inventory stays with the operator and is not included in the browser
manifest.
After every R2 object uploads successfully, the publisher can write a
`elsemesh.published-assets/1` receipt to `published-cdn-assets.json` in the
worldd data directory. At startup, `worldd` accepts that receipt only when its
WorldID, signed-manifest signature, CDN base, source revision, and cache
revision match the running world/provider. `worldd` forwards only selected-cell
references whose ID, size, and kind appear in that receipt; hybrid delivery
also intersects the signed manifest allowlist. A missing, stale, or invalid
receipt disables generated CDN references and leaves the authorized-provider
path available. Restart `worldd` after publishing a new receipt. The browser can
also reuse an eligible selected asset from the owner-signed static manifest
when a dynamic region references the same digest, size, and CDN URL.

Generated payload flow has three records. The provider returns only
`payloadAssets` entries `{ payload, id, bytes, kind }` for each selected cell
that `worldd` authorized. The owner-run exporter creates a complete operator
inventory keyed by the provider's pinned source and cache revisions. The
browser receives only the selected cell's references, never the operator
inventory. In hybrid mode, the browser uses the CDN only for an exact match in
the owner-signed asset allowlist; in public mode, it derives the digest URL
from the signed CDN base. The provider does not choose the public URL or
delivery policy. The browser verifies the complete object against `id` and
`bytes` and falls back to the authorized provider path. Keep cell indexes,
collision evidence, provider-wide asset lists, candidate totals, and
unselected region IDs inside the authorized `worldd` path.

The exporter output is an operator-side JSON document with
`protocol: "elsemesh.generated-assets/1"`, the matching `worldId`, non-empty
`sourceRevision` and `cacheRevision` values, and an `assets` array of
`{ id, bytes, kind, sourceIds? }`. Optional `sourceIds` identify renderer asset
keys for selected local mesh LODs; the published receipt retains only aliases
for content objects accepted by the selected delivery policy. Each `id` is
`sha256:<64 lowercase hex digits>` and the corresponding local file is named
by that digest in the supplied assets directory. The publisher accepts this
inventory for public mode and hybrid mode; hybrid publication still includes
only hashes in the owner-signed CDN allowlist. Use
`tools/export-world-provider-cdn-assets.mjs` against the loopback provider to
create the inventory and digest-named files, then pass them to
`tools/publish-world-cdn-assets.mjs` with `--generated-inventory`. For example:
`node tools/export-world-provider-cdn-assets.mjs --provider http://127.0.0.1:PORT/ --assets build/cdn-assets --inventory build/generated-assets.json`;
`node tools/publish-world-cdn-assets.mjs --manifest world.json --assets build/cdn-assets --generated-inventory build/generated-assets.json --output-dir /srv/www/assets --cdn-base-url https://assets.example.net/worlds --publish --published-inventory /path/to/worldd-data/published-cdn-assets.json`.
The exporter pins source and cache revisions, verifies provider response
headers, and checks each downloaded payload against the provider reference.
The publisher can write to R2 or stage the selected immutable objects beneath an
existing static web root. A static host must serve the signed URL path with
cross-origin GET access and immutable cache headers. This avoids adding a
separate storage service but does not guarantee free or edge-cached hosting.
The receipt is written only after every upload or file copy succeeds. Tests must cover selected versus
unselected cells, private, hybrid, and public policy, stale provider revisions,
mismatched digest/size, missing CDN objects, and authorized-provider fallback.
In particular, a provider response must not make a cell payload public merely
by adding an ETag
or an arbitrary `cdnURL`.

Treat `WorldContentProvider` as an additive engine boundary, not a new
world-specific code path. The existing signed-package provider remains the
default implementation and must retain its manifest signature, per-asset hash,
startup, and browser-cache semantics. A region provider supplies a signed world
descriptor, source revision, cache revision, stable region IDs and bounds, and
requests for bounded render and simulation data. Requests carry cancellation
and subscriber lifetimes; identical in-flight requests are coalesced. A provider
may prepare regions ahead of time or convert them on demand; either way, conversion stays
off the renderer frame path and the host serves one shared result to every
visitor. Responses are checked against a content digest and declared limits
before installation. The host pins the provider's world ID, source revision,
and cache revision when it starts. Every provider response carries those values
in headers; missing or changed values are rejected so streamed collision and
render data cannot silently mix different installed content or converter
output. The host owns the shared bounded RAM and optional disk cache for all
visitors, keyed by world ID, source
revision, converter version, and region ID. `sourceRevision` identifies source
content; `cacheRevision` identifies the generated response set and includes
both source and converter identity. Browser OPFS caches scope asset IDs by world ID and `cacheRevision`,
so converter changes cannot reuse stale derived GLBs while source-derived
texture IDs remain tied to the source revision. Active reads stay pinned;
unused entries are evicted by LRU policy. Clients separately release decoded
CPU objects and GPU buffers/textures when a region leaves their active set.

Dynamic-provider entry metadata uses the generic
`elsemesh.world-entry-selection/1` schema. Provider titles are optional; without
one, the selected region label is used as the display title. The renderer and
package adapter do not interpret world-specific choice names or encode a game's
identity in runtime object IDs.

For HTTP providers, bind each active region request to a short renewable lease
scoped to its host, world, and region. Clients renew while they still need the
result and release on completion or abort; lease expiry handles abrupt client
loss. Coalesced work remains active while any subscriber lease remains and is
canceled when the final lease is released or expires.

### Server-authoritative movement and content scope

This is the required runtime contract. The current `worldd` presence endpoint
still receives client-reported poses; it enforces signed horizontal speed,
spawn-radius, visitor-cap, and spawn-overlap checks, but it does not yet sweep
movement against collision or derive player positions from input intent.

Treat the browser as an untrusted requester. It must not choose arbitrary
world-region IDs or claim a player position to unlock content. The active world
authority (`worldd`) tracks the accepted player pose and movement mode,
validates input against the world's collision and movement rules, and enforces
the configured speed/acceleration limits. A client sends input intent and
camera/view information; it does not authoritatively set position. World data
defines permitted movement profiles, while the engine/server validates them;
unknown speeds or collision do not grant extra movement.

The provider's complete region authorization scope is private to `worldd`.
`worldd` validates and pins it at startup, requires later provider responses to
retain it, and rejects region-content requests outside it before proxying to
the provider. The browser receives only the currently selected regions and
the metadata needed to render or traverse them. It must not receive the scope
list or its size. Accepted pose, collision, and reachable-route checks
determine which authorized regions may be selected at a given moment.

**Current implementation gap:** the dynamic-region descriptor currently
contains `regionScope.regionIds`, and `LocalRegionConnector` reads that list
and fetches catalog metadata for every listed ID while constructing the
manifest. `worldd` ignores the bridge's `regionCount` and `/healthz`
`regionCandidates` fields, so those counts are not required by its descriptor
contract; the browser must not receive them. Replace the eager browser
catalog-loading path with server-selected region metadata before treating this
design as implemented.

Collision and support use one canonical engine calculation and one canonical
collision dataset. The browser may run that shared calculation for responsive
local prediction, but it must not maintain a separate ground-height, floor
support, step-up, or contact calculation. `worldd` independently runs the same
calculation against its accepted pose and authoritative world data to reject
forged movement; independent authority does not mean different physics rules.
The browser's result is advisory and never grants permission to move or fetch
content. Until both callers use the shared implementation and collision data,
movement remains fail-closed. Conformance tests must cover identical support,
sweep, and step results in browser and `worldd` contexts.

Step height and walkable-slope angle are movement capabilities selected from
the active avatar or vehicle, not engine-wide movement limits. World rules may
declare bounded `stepHeightMeters` and optional `maxWalkableSlopeDegrees` in
`movementProfiles.avatars` and `movementProfiles.vehicles`, keyed by stable
profile/type IDs. The engine uses the active avatar profile while walking and
the active vehicle profile while aboard. A missing profile means zero
automatic step-up and retains the engine's existing default slope limit. This
keeps distinct bodies and vehicles from inheriting one another's traversal
capability and gives the authoritative movement validator the same explicit
contract.

Authorize visual-region leases from the server's current accepted pose and
bounded view, then include only visible regions and the minimal content
dependencies needed to render them. Collision and safety-prefetch may cover
the connected traversal frontier needed to avoid blocking a legal imminent
move, but must not become an unrestricted world scan. Validate every lease
against the same world, player/session, source revision, reachability policy,
and byte/concurrency limits. Ignore or reject client-supplied coordinates,
region IDs, movement modes, or view bounds that exceed the accepted state.
Shared cache hits still require authorization before bytes are served. This
limits denial-of-service amplification and prevents browser-side movement or
position spoofing from exposing arbitrary regions. Apply provider-specific
arrival and visibility rules in the world provider without weakening these
engine invariants.

Keep the provider interface independent of the renderer backend and source
format. The current GLB loader, WebGPU renderer, and WebGL fallback remain the
first supported render path; add streamed region lifecycle to these interfaces
instead of replacing the engine or requiring Unreal. Tidewater continues using
the static-package adapter and its current signed manifests and content hashes.
The provider contract need not mandate GLB: a source-specific importer may
construct ElseMesh runtime resources directly, provided it preserves content
integrity, declared resource limits, collision readiness, and the same region
lifecycle.

KTX2 encoding currently runs in the source provider through the reusable,
format-neutral native library at `native/ktx2`. A provider may decode a source
texture, pass bounded RGBA chunks through the C ABI, and write encoded output
directly into its asset buffer. This avoids a second process boundary and an
extra full-size encoded-output copy. The library bounds its worker pool and
serializes encode calls. Its API is independent of the source provider,
`worldd`, and the renderer, so the daemon can use the same implementation if
centralized encoding becomes useful.

This is not yet a `worldd` encoding service or content-addressed cross-visitor
texture cache. The source provider remains responsible for decoding source formats,
selecting mip/sample levels, and choosing metadata such as sRGB or normal-map
handling. If another world needs centralized encoding, `worldd` can reuse the
same library and accept bounded raw pixel streams with dimensions and encoding
options; it should validate sizes, limit concurrent work by memory budget,
deduplicate identical in-flight requests, and cache results by source digest
and encoding options. Keep the browser engine responsible for transcoding and
uploading KTX2 on its active WebGL or WebGPU backend.

The current C ABI streams encoded chunks to its caller in process; no
inter-process transport is needed for encoding. A dynamic provider and
`worldd` may exchange generated region data locally, but the daemon still
delivers selected content to each visitor unless a shared CDN supplies those
immutable bytes. Measure representative payload sizes and concurrent visitor
loads before adding shared memory. Shared memory can optimize only a same-host
provider-to-`worldd` handoff; it adds platform-specific allocation, ownership,
synchronization, and cleanup rules. Do not maintain a
second encoder implementation in `worldd`; link this library or deliberately
move it to a central package when more than one world needs the service.
Regression acceptance must cover Tidewater package loading and gameplay under
both WebGPU and WebGL while the new provider path is exercised separately.

### Reachability-driven content scheduling

Content priority follows where the player can get by traversing the world, not
just Euclidean distance from the player. The world supplies a navigable region
graph (or equivalent traversal data), the links and conditions between
regions, and the assets and quality variants needed by each region. The engine
owns the reusable graph search, traversal-cost scheduling, request
prioritization, cancellation/coalescing, and shared cache lifecycle. It
recomputes priorities as the player moves, changes movement mode, or opens a
route. A nearby region behind a wall or otherwise unreachable can therefore
rank below a farther room connected by an easy route. Priorities should reflect
estimated traversal time and loading/conversion latency, not assume that the
nearest region is the next one the player can enter.

For each reachable region, the engine requests collision and other movement
constraints early enough to keep the traversal gate safe, while visual content
is scheduled by reachability and expected arrival. Reaching a region remains
blocked until its required collision is ready. The visual scheduler may start
with low-resolution geometry and textures for farther reachable regions, then
request higher-resolution variants as they become more immediate or occupy
more of the view. Nearby, immediately enterable regions should receive the
quality needed for a usable view first; distant or costly-to-reach regions can
begin with cheaper variants. The engine owns this policy across worlds, while
world packages declare traversal semantics, region-to-content associations,
available detail tiers, and any world-specific constraints. Camera visibility
and projected size refine visual quality; they do not replace traversal
reachability as the basis for deciding which region to prepare next.

Reachability is also the content-authorization boundary. `worldd` starts from
the owner's accepted pose and selected avatar/vehicle movement profile, then
authorizes collision prefetch only for the connected movement frontier
produced from the world's traversal graph and canonical collision data. A
distance or time horizon bounds the graph search; being inside that radius
does not make a cell reachable. Incomplete collision, unknown blockers, denied
world-local access, and a closed door stop expansion along that route. The
door's own visible/collision content may be fetched so the visitor can interact
with it, but content beyond it becomes eligible only after the authoritative
door state makes passage traversable. Visual requests must also intersect the
accepted view. The browser evaluates the destination world with its mapped
portal camera; the destination worldd applies that world’s own signed
manifest, access, and asset policy. A portal link does not authorize a
neighbour to replicate or serve destination content. A client-supplied region ID, cell coordinate, pose, or ignored-collider
list never establishes reachability. If the bounded search cannot establish a
route, it returns no authorization for that route and leaves movement
fail-closed.

The browser movement controller checks a proposed displacement as sequential
horizontal and vertical swept segments. A blocker stops the intersecting axis
without discarding clear tangent motion, so a diagonal input can slide along a
wall while every accepted segment still requires collision readiness. The
authoritative `worldd` movement validator must preserve the same segmented
path semantics; this does not grant movement through unknown or unloaded
collision.

Texture quality tiers must be explicit content variants when they change
transfer size or decoded source data. A conventional GPU mip chain is still
needed for minification and reduces sampling aliasing, but it does not reduce
the bytes transferred if the full-resolution image was already downloaded.
Where source data provides suitable mip levels, providers should serve the
appropriate mip or mip range; otherwise they may generate tiered images during
conversion. Prefer a mip pyramid or independently addressable texture tiles
over point-sampled “every Nth pixel” images, which can alias and lose detail.
Use a texture format with mip/range support and browser GPU upload support
(for example, a validated KTX2/Basis Universal path) when it fits the target
backends. Keep levels associated with one stable texture identity and digest
each level/tile independently so caches can reuse common data without
duplicating complete image payloads. The engine chooses and upgrades tiers;
the world describes the variants and dependencies.

**No retransmission of delivered texture levels is a hard requirement.** The
initial visual package may carry geometry plus the coarse mip tail needed to
show it. A later quality upgrade for that same texture must request and transfer
only finer mip-level payloads that the client does not already have; it must
not resend geometry, coarse levels, or previously received level bytes. Fetch
and cache the KTX2 header/index/format metadata once, then address level data
independently by stable texture identity, level index, and digest. The provider
may expose KTX2 byte ranges or an equivalent per-level endpoint. This contract
must be measured at the wire/cache boundary, not inferred from GPU mip uploads.
If a chosen encoder/decoder path cannot meet it, change or patch that path
before adopting it for production streaming.

For GLB images shared across regions, reference a separately declared asset
with `image.extensions.EXT_elsemesh_asset_reference = { assetId }`, where
`assetId` is the immutable SHA-256 ID declared in the signed world manifest.
Do not add an arbitrary image URL. `WorldPackage` resolves this ID through
`connector.getAsset`, so normal provider verification and cache paths apply.
This supports shared image assets; it does not by itself implement mip-tier
selection, partial KTX2 transfer, or live texture upgrades.

A dynamic provider may discover a derived content-addressed image only after
serving its parent mesh GLB, when enumerating every possible dependency in the
initial world manifest is impractical. In that case, the client may register
the hash from a parent GLB accepted by the connector's configured integrity
checks, and the provider must require the same live
parent region/mesh/LOD lease for the image request and confirm that the hash is
referenced by that leased GLB. It must not accept arbitrary image IDs or URLs.
For remote signed worlds, the dependency still needs an authenticated parent
asset and a verifiable content identity; a claimed ETag alone does not prove
the integrity of a partial response. Independently fetched mip payloads need
signed or otherwise verifiable per-level digests before they are trusted from
untrusted providers.

KTX2 itself provides a level index containing byte offsets and lengths, and its
format allows each mip level to be supercompressed independently. The format
can therefore support fetching selected mip payloads without retransmitting
previously delivered levels. ElseMesh can plan metadata and selected-mip byte
ranges inside a range-capable asset, fetch only those intervals, rebuild a
standalone one-level container, and decode it on both the RGBA fallback and
WebGPU BC7 path. The current world loader still fetches complete GLBs and does
not yet supply image offsets to this helper or progressively update live
textures, so world startup does not yet save network bytes. Bridge-specific
acceptance criteria and current gaps belong in the owning world repository.

Cache layers retain different representations and have separate budgets:
shared host RAM/disk caches retain provider response variants for all visitors;
browser RAM/OPFS caches retain received response bytes per browser profile; and
the client runtime separately owns decoded images, parsed geometry, and GPU
textures including their generated mip levels. Cache keys must include the
variant (or mip/tile identity), and eviction of inactive runtime resources
must not discard persistent reusable source bytes. A cache hit at one layer
does not imply that another layer has room for the corresponding decoded or
GPU representation. Each byte cache stores only requested levels, updates
recency on access, and expires levels independently while preserving the same
immutable source/variant identity across host RAM/disk and browser RAM/OPFS.
Apply that rule at every cache boundary: do not populate a neighboring mip,
range, or quality variant merely because it shares a container with requested
bytes. Coalesce disjoint requests only when measured request/lease overhead is
greater than the cost of transferring the intervening unrequested bytes; keep
the resulting cached entries addressable and evictable at their requested
range or level granularity. If splitting or independently storing a tier costs
more CPU, metadata, or I/O than it saves, measure and retain the coarser cache
unit for that case rather than silently over-fetching at every layer.
Avoid pre-splitting every level into duplicate host files when serving selected
ranges from one shared response is cheaper; profile the index/storage overhead
before adding that representation.

For browser encoded bytes, RAM promotion is an additional working copy and
does not remove the OPFS copy. RAM and OPFS have independent budgets but use
the same least-recently-requested eviction signal. A RAM hit refreshes OPFS
recency at most once per entry per 30 seconds to limit metadata I/O. The
current browser byte caches use LRU and do not yet preserve the location- and
portal-based importance described above; priority-aware admission and eviction
remain an implementation gap. Whole-world prefetch must not evict content
needed at the player's current location or for a nearby portal crossing. The
current RAM budget uses `navigator.deviceMemory` only as a coarse physical-RAM
hint: 64 MiB per reported GiB (one sixteenth of the hint), split 80/20 between
full responses and byte ranges, with a 64 MiB floor and 1 GiB ceiling. For
example, a 2 GiB hint gets 128 MiB, an 8 GiB hint gets 512 MiB, and a 16 GiB
hint reaches the ceiling. When the browser does not expose that hint, it uses
a conservative 128 MiB total because available RAM cannot be inferred safely.
The reported value is approximate, coarsened,
browser-bounded, and not consistently available, so high-memory machines may
not receive a correspondingly larger budget in every browser. This heuristic
does not measure currently free RAM and cannot account for other tabs,
decoded/GPU allocations, or OS memory pressure. It therefore sets a bounded
starting ceiling, not a promise that this much RAM is always available; LRU
eviction must keep actual retained bytes within it. Tune the fraction and
ceiling using renderer-memory, eviction, and refetch measurements before
raising them. The shared host cache is a separate budget for all visitors and
must use the smaller of host and process/container headroom; it must not reuse
the per-browser budget. Provider cache limits, conversion concurrency, and
service cgroup limits are separate controls. A reclaimable cache is not a
process memory limit or a guarantee that conversion working memory fits.
Unload releases decoded/GPU and RAM state while requested encoded bytes remain
in OPFS until normal disk-LRU eviction. Choose host cache targets from the
owner's workload and hardware constraints, and keep source-format conversion,
cache tuning, and provider-specific evidence in the owning world repository.

Traversal data may be derived from authored world geometry, collision,
navigation data, and dynamic links, but the world/provider must expose a
predictable result to the engine. When a route is unknown or its conditions are
not yet resolved, the engine must not treat it as traversable; it can prepare
visible previews at low priority while keeping movement gated. The same engine
contract applies to static packages and dynamic region providers. See
[object LOD](world-object-lod.md) for geometry variant selection and
the owning world's bridge design for its game-content application.

Region data declares its collision readiness separately from visual readiness.
The physics adapter registers/unregisters region colliders with region lifetime,
and supports bounded primitive and convex data before any complex-triangle
fallback is considered. Renderer triangles never become collision implicitly.
Do not admit a player into a streamed area until its required spawn/traversal
collision is installed. Dynamic actors use stable world-scoped IDs and
versioned, host-authoritative state transitions; moving collision changes
atomically with actor state. Sound is a replicated event reference, not an
arbitrary client command, and clients deduplicate it by event ID. Network
messages and world data do not execute arbitrary scripts. Worlds provide
bounded declarative behavior data; clients validate that data against the
registered behavior schema and run it through browser-owned gameplay code.
This keeps world authorship separate from client executable code and is not a
downloaded-script mechanism.

Dynamic local providers use the world's authored startup-cell footprint for
entry readiness. Those cells may be promoted to visible priority before the
loading screen is released; other streamed cells stay background priority and
respect each object's optional `streamingBounds.maxDistanceMeters` while the
client explores. Collision-frontier requests remain independent of that visual
distance and must still be ready before movement enters their cells. This
prevents a wide initial camera view from making every visible region a blocking
conversion while preserving the traversal safety gate.

Within a visual priority tier, stream bounded region payloads in increasing
distance from the active camera to each cell's bounds, preserving authored
order for equal-distance or unbounded assets. This gives near opaque geometry
an earlier chance to cover distant scenery during progressive arrival. It is
an arrival-order heuristic, not occlusion culling: world connectivity and
collision readiness still govern which regions are reachable, and the depth
buffer determines the final visibility of fully loaded opaque geometry.

This is a general engine evolution; provider-specific milestones, source data,
and acceptance evidence remain in the corresponding world repository.

### World selection and world-authored entry choices

The default ElseMesh launch remains the existing Tidewater world and its
current signed static-package loading path. A command-line world/profile
override may select a different world or provider for a host process; it must
not change the default when omitted. World selection belongs to the launch or
hosting configuration, not a world-specific conditional in the renderer.
The selected provider still supplies and validates the world's identity,
revision, entry metadata, and region data through the shared provider boundary.

Entry-choice metadata is authored by the world. It may define a world-owned
action-button label, a prompt, a bounded list of stable choice IDs and
player-facing labels, and a mapping from each choice to an authored spawn pose
and optional avatar profile/appearance. ElseMesh validates and displays this
metadata using a generic chooser; it does not know a world's choice labels.
Store a visitor's selection per world. The world may link that choice to its
avatar body style, appearance, spawn, permissions, or other local rules; such
linked values form one owner-authorized world state, not independent client
fields. On portal entry the destination evaluates incoming presentation and
applies its own authored mapping and rules before admitting presence. The
source world's body style or gameplay rules do not carry authority across the
portal. Preserve personal appearance attributes only where the destination's
policy permits them. If a world provides no choices, keep the ordinary
authored spawn behavior. Reject malformed or unresolvable choices rather than
guessing positions.

World-authored choices may also grant access to authored regions or actions.
The engine keeps the selected choice and its linked presentation bound to the
admitted visitor session; `worldd` evaluates the destination world's access
rules before authorizing movement,
collision-frontier prefetch, or visual/content leases. A client-selected label,
avatar appearance, URL, or local state is not proof of permission. The world
defines the rule and its stable region/action identifiers; the generic engine
does not encode a particular world's groups or locations. Denied destinations
must remain unreachable and their protected content must not be served, even
when requested directly. Admission, portal handoff, and reconnect must carry
or revalidate the same choice under the destination world's policy.

Hosted worlds have no active waterline by default. A world opts into water by
declaring a supported water component and its own finite `rules.seaLevel`;
without both, the hosted player has no swim/waterline behavior. Tidewater's
built-in world continues to use its existing ocean. Hosted worlds may explicitly
request a water renderer or provide a better-suited implementation.

World-specific choice IDs, labels, prompts, entry points, appearance mappings,
and access rules are authored with that world. ElseMesh validates the generic
contract and enforces the resulting admission and movement decisions.

Game-backed regions also carry a collision layer derived from Unreal BodySetup
data; renderer triangles are not a substitute. Interactive doors are shared
world entities with host-authorized state transitions. The transition updates
door motion and collision as one state change and includes a sound event ID so
clients play the sound once. `worldd` now accepts owner-authorized
`world.door.set` requests for signed `elsemesh.interactive-door/1` definitions,
checks the visitor's admission, range, lock, and allowed-entry policy, and
replicates monotonic state/event IDs through presence snapshots. Sound assets
are signed `audio/ogg` references. The shared browser audio engine now consumes
those references as positional one-shot events, deduplicated by event ID. The
browser still needs to animate the authored door and change its collision with
the same transition; until those integrations exist, the protocol does not
make a door passable. See the [interactive door contract](schemas/interactive-door.md)
for the bounded source-data and state-message definition.

The provider API also serves non-game sources that are naturally regionized or
too large to package monolithically. It is a boundary around content production
and lifecycle; it does not change the definition of a world, provider identity,
or player session. A standalone daemon and an open browser-host tab may
implement the same provider contract subject to their different durability
limits.

A ThruHold is an independently owned, signed world. Its owner publishes the
world's content, portals, and default participation policy. The owner also
governs local visitor presence, avatar/vehicle moderation and any scores,
inventory or progression. Invite claims now use a stable, verifiable browser-key identity; a persistent player profile and saved gameplay state remain future work.
should let returning visitors reclaim **that world's** records; the current
session-derived player ID does not. There is no required exclusive
cross-world membership. See
[visitor identity and world-local state](visitor-identity-and-world-state.md). Clients discover a
world by stable world ID, verify the owner's signed manifest and content hashes,
then connect to the owner or an owner-authorized content provider. A provider
address is a route, not proof of ownership or permission.

For portal travel, a destination may accept a signed identity introduction from
a trusted neighboring world and avoid a second interactive login. The account
broker proves the linked sign-in methods; the source world proves the visitor
arrived through its trusted portal. The destination records its own
world-specific known-player identity and still applies its own admission and
moderation policy. See [visitor identity and world-local state](visitor-identity-and-world-state.md#reusing-authentication-through-a-trusted-neighboring-world)
for the assertion and privacy contract.

The owner should be able to protect the service from resource exhaustion by
setting a maximum population and caps on the complexity of avatars, vehicles,
and carried or spawned objects. Those limits need enforcement before expensive
work is admitted, and should account for aggregate cost as well as per-entity
cost. Reasonable byte, message, request-rate, concurrency, and session limits
are part of the same boundary.

World moderation and a visitor's personal viewing choice are separate policy
layers. The owner can select which shared avatars and objects are normally
visible to visitors. Unapproved content is shared directly by the person who
created or controls it, and only visitors who opt in receive it. That choice
affects only the visitor's presentation: it does not authorize writes, increase
server capacity, bypass the owner's admission and transport limits, or make
hidden content available to everyone. A bridge-backed world or access-controlled
asset still requires authorization. Clients should clearly identify when they
are viewing content outside the owner's default presentation policy.

Clients may use an owner-hosted gateway, a direct browser WebRTC data channel,
or an optional daemon-to-daemon ZeroTier/libp2p path. Gateways provide
signaling and compatibility fallback. Direct connections are optimizations,
not authority. Every path must preserve the same world identity, owner
authorization, bounded request handling, and signed content checks.

### Neighboring-world redundancy

A world owner should be able to nominate neighboring world operators as
redundant providers for this world, with an explicit preference order. A
neighbor participates only after the owner grants its daemon the relevant
hosting scopes and it has the required signed package data. If the owner is
unavailable, the system should select the first eligible provider in
owner-defined order, verify the unchanged owner-signed manifest and asset
hashes, and return authority to the owner when it recovers. Each configured
standby receives every committed simulation update; an update is committed
only after all configured standbys acknowledge it. A shared, heartbeat-driven,
expiring authority lease with fencing prevents two servers from simulating the
world at once. When the owner returns, it synchronizes the latest committed
state and reclaims authority promptly with a higher fencing epoch. A preference
list expresses failover order; it does not transfer world ownership or permit
a neighbor to rewrite the owner's signed source.

Serving static content and becoming the live world authority are separate
permissions. The current delegated failover lease can temporarily make an
authorized delegate discoverable and allow it to serve the owner's manifest;
`content-cache` is separately required to serve assets. Current delegation does
not replicate live presence, simulation, or shared state. The ranked, fully
replicated standby and fenced authority model above is a design requirement,
not a current capability.

If no authorized provider has the latest acknowledged state, the world becomes
read-only. Visitors may still move locally and traverse signed portals whose
destinations are available. They do not publish presence or commit gameplay
changes in that read-only world. A destination with an active authority may
accept normal play; otherwise the visitor continues in read-only mode.

## Simulation authority and presence lifecycle

The basic current presence channel accepts and relays client-reported
pose; that does not restrict the choices of independently owned
`worldd` instances. The daemon must support future owner-defined
physics/simulation, movement and collision validation and anti-cheat,
including authoritative corrections, as opt-in world capabilities.

Silence for 10 seconds makes a visitor transparent and non-collidable,
but retains their presence for reconnection. Ghosts do not block
other visitors or spawn placement. At 120 seconds, presence expires;
an explicit departure removes it immediately. Transport failure by
itself is not an intentional departure.

## World and portal lifecycle

World content is authored as editable source, converted to a deterministic
content-addressed package, reviewed, and published by its owner. The signed
manifest identifies world rules, assets, components, portal destinations, and
the owner. See [world authoring](world-authoring.md) and [owner publication](account-roles.md#owner-publication).

A portal is a signed route in its source world. The source owner defines its
entry frame, destination world, destination exit frame, preview choice, and
optional provider/gateway hints. Portal links are unsigned authoring documents;
they help two owners create complementary doorway records but do not grant
access or synchronize future edits. Each owner publishes their own route.

Portal coordinates use a bilateral route contract so worlds with different
scales cannot unilaterally reinterpret a visitor's position. The detailed
mapping, reciprocal agreement, and bounds are specified in the
[portal handover protocol](world-network-protocol.md#portal-handover-sequence-in-the-client).
The receiving world's avatar, vehicle, collision, and movement profiles govern
the entity after arrival.

When a visitor approaches a portal, the client resolves the destination,
verifies its signed manifest, and prepares the prioritized preview and visible
content. A preview is read-only: it must not create a destination presence
session or publish the visitor's pose. The visitor is held at the threshold
until required content is ready. On crossing, the client maps position,
orientation, and velocity through the two portal frames, switches active world
and transport session, and releases the source world resources. If the
destination accepts the current bundled boat and its declared limits are met,
boat pose and movement are mapped into the destination session with its
speed cap. Otherwise the visitor remains on the source side. Destination
admission does not require source departure confirmation: the client
leaves the source when possible and the source expires silent sessions
using its own timeout. No atomic inter-owner membership commit is required.

### Invitation-gated entry

All hosted worlds require invitation or verified portal admission. The share
URL is a short root URL such as `https://elsemesh.org/#invite=<opaque-ticket>`. Keep
`worldd` validates each ticket against persistent player/invite state,
including expiry, revocation, replay, and account requirements. A player
number or route claim supplied separately by the browser is not authority. A
path-form URL may be supported as an alias. The compact ticket work below is a
roadmap item (**90% done**: the 8-byte ID generator and `i3-` ticket encoding
exist, and local `directoryd` plus the deployed Worker resolve invite-only
worlds by known WorldID without returning manifests. The Worker supports
non-discoverable announcements and omits them from ZeroTier NodeID lookup.
The public-only pi3 browser completed admission and loaded manifest and dynamic
region responses through a signed public gateway. Every generated invite now
requires its direct ZeroTier IP and port, and browser route order has focused
coverage. Live browser verification of ZeroTier-first and public resolver
fallback remains pending).

#### Compact route-first ticket roadmap — 90% done

The shared ElseMesh ZeroTier IPv4 range is `172.22.0.0/16`. With that prefix
available in shared client configuration, a private route needs only the two
host octets (16 bits) and the `worldd` TCP port (16 bits). An invite must never
contain the ZeroTier network ID, including inside an embedded signed node
record. The browser gets the shared network ID from ElseMesh configuration.
Invites from the default build include the compact private IPv4-plus-port
locator so a device already on the shared network tries `worldd` before any
resolver request. A `--without-zerotier` build omits the locator and requires a
public gateway for bearer invites; its browser skips the unavailable ZeroTier
attempt. Resolver metadata remains useful for portal and bare-WorldID routes,
not as a prerequisite for invited ZeroTier access.

The same invite must continue to work for a browser outside ZeroTier. For that
fallback, the ticket carries the world's persistent 8-byte WorldID, which the
resolver maps to current provider records. It must not carry a ZeroTier
HostID/NodeID or network ID. The private IPv4 locator may change or be
reassigned, so it is only a direct-connection hint; the client verifies the
signed provider and world identity before sending the bearer ticket. If the
direct route fails, it tries the invite's public gateway and then resolves the
WorldID for signed provider fallback. A valid shared-network route avoids the
resolver; the resolver remains outside the world-data path.

Use a versioned binary ticket with canonical base64url text and fixed-width
fields. The current bearer ticket is 47 bytes: a one-byte
mode, 8-byte WorldID, required 4-byte private IPv4 suffix and port, 2-byte
player number, 16-byte owner PeerID fingerprint, and 16-byte random secret.
That encodes to 63 base64url characters, plus the three-character `i3-`
prefix. The owner fingerprint lets the browser verify the signed provider
before it discloses the bearer secret. `worldd` checks the player number
against the server-side invite record after validating the secret; the number
is not authority by itself. Bearer tickets do not expire by default; an owner
may set an expiry of up to 24 hours or revoke a ticket. A pre-bound identity
invite remains a separate route type and carries no player number or bearer
secret; the world-side player record determines which registered identities
can claim it. Keep any optional expiry and revocation server-side. Anyone who
has a bearer invite link can redeem it while the ticket is valid, so keep at
least 128 random bits (16 bytes), as the current implementation does, and
store only its hash in `worldd`. A finite 24-hour lifetime does not make a
short guessable code safe. A ticket pre-bound
to a specific Google, Facebook, Telegram, or verified ZeroTier NodeID identity
can omit both the bearer secret and player number only if every redemption
proves that identity and `worldd` derives the player from its server-side
association. The normal owner workflow is to pre-register the authentication
methods they know for one world-local player, then send that player an
authentication-required route link. If the visitor proves any registered
method, `worldd` selects that player; if none match, deny entry with a clear
message that this world does not recognize the player and explain how to
recover access (use another linked method or ask the owner to add one). Keep
provider subjects, OAuth tokens, and session tokens out of the URL. An
administrator's typed email, profile URL, username, or phone number is not
proof by itself. It can be used to match the visitor only when that same value
is returned in a cryptographically verified login response from the relevant
provider. On the first successful match, bind the provider's stable subject
to the world-local player for future logins. Google can return the email claim
with `email_verified`; Facebook can return `user_link` if the app has the
required permission and the field is available; Telegram OIDC can return a
username with `profile` or a verified phone with the user's `phone` consent.
For durable identity use the provider subject (`sub`/`id`) once bound, because
email addresses, profile URLs, and usernames may change or may not be exposed
to every application. Never infer identity by normalizing or guessing aliases.
For ZeroTier identity, verify the visitor's NodeID from the authenticated
libzt peer path; never treat the encoded server IPv4 address as the visitor's
identity. After an authorized first claim, `worldd` can preserve the account
association so the same visitor can return after the initial ticket expiry.
For this flow the server-side pre-registration record holds the initial
24-hour claim deadline; the URL itself is a route, not a bearer credential.
After the visitor claims the player with a matching identity, the saved account
association permits later visits after that deadline.

This compacts route and authorization data without weakening a public bearer
invite. The route fields are a locator, not permission to enter the world.
Invite onboarding shows the shared network ID only after the normal route has
failed and ZeroTier may provide an alternative. Browser-side ztlib remains
unnecessary.

Treat the private HTTP/WebSocket route as best-effort from an HTTPS browser.
A live hosted-browser check reached the production HostID lookup and loaded
the signed manifest with an admitted presence session through rendezvous WebRTC.
Its `ws://` private-gateway attempt still failed with an insecure-WebSocket
warning after the test worldd allowed `https://elsemesh.org`. A separate
ZeroTier peer's WebSocket upgrade with that Origin returned HTTP 101, proving
the server-side allowlist works; the browser's same-host failure may involve
Chromium policy or same-host ZeroTier routing. The rendezvous fallback uses the
Worker WebSocket only for signaling and does not require `--allow-browser-origin`.
Never send manifest, player, or asset data through the Worker. See the dated
result in [`PROGRESS.md`](../PROGRESS.md).

### ZeroTier visitor identity

The libzt fork now carries authenticated origin NodeID metadata from
ZeroTierOne packet authentication through the virtual-network ingress and
LWIP's TCP passive-open path to `zts_getpeerinfo()` on an accepted socket.
`worldd` serves accepted overlay HTTP connections directly through its HTTP
server so `ConnContext` retains that metadata; libp2p peer traffic continues
through the TCP forwarder. The browser cannot supply this field. On invite
admission, `worldd` hashes the NodeID together with the WorldID and atomically
associates that identity with the admitted player. Focused admission/listener
tests and the default `worldd` build pass.

This authenticated socket mapping applies only to TCP connections received
through the embedded ZeroTier listener. It does not derive a NodeID from a
WebRTC UDP packet's inner address, an observed physical UDP endpoint, a public
HTTPS connection, or an arbitrary source IP. Do not join those observations by
timing or client input. The mutable hop field is route diagnostics only and
must never control admission. Remembering a verified NodeID recognizes that
ZeroTier device; recommend a persistent provider link for recovery from a
different device. Browser-side ztlib/WebAssembly remains out of scope; the
browser uses its operating system's ZeroTier route.

End-to-end browser reachability on the private route is still open. A previous
HTTPS-origin browser attempt to the advertised `ws://` gateway failed with an
insecure-WebSocket warning, although the server accepted a separate peer's
WebSocket upgrade. Do not claim the new NodeID path is live until a browser can
reach the direct gateway and complete an invite on the shared network. The
rendezvous WebRTC route remains a separate fallback and does not inherit the
browser's ZeroTier NodeID.
Owners may choose a high-entropy bearer invitation or require
an authenticated account through any providers allowed by the invite, initially
Facebook, Google, and Telegram, linked through a verified account key. IP
addresses, including ZeroTier addresses, are routing
information, not account identity. An invitation without a provable static
identity is single-use. Reuse, inactivity expiry, revocation, and replay
protection are enforced by durable admission state. Every hosted world requires
an invite or destination-approved portal handoff. The invitation is separate
from account roles and does not replace owner-signed
manifest/provider validation.

An invitation can allow Facebook, Google, Telegram, or any selected subset of
those methods. After sign-in, the visitor chooses one linked public profile to
show other players, separately from the provider used to authenticate. The
trusted-neighbor handoff may preserve that choice with the visitor's consent;
authentication tokens and unselected identities remain private. See
[visitor identity and world-local state](visitor-identity-and-world-state.md#invite-provider-choices-and-public-identity)
for provider-link availability and the visibility contract.

See [Facebook, Google, and Telegram visitor authentication](visitor-identity-and-world-state.md#facebook-google-and-telegram-visitor-authentication)
and [ZeroTier sign-in](visitor-identity-and-world-state.md#zerotier-sign-in-and-player-association)
for account linking, owner-controlled NodeID association, and the rule that IP
addresses are route hints, not identities.

For a world entry, the destination owns the preferred spawn. Its version-2
source and signed runtime manifest must define `rules.maxVisitors` (1–128) and
`rules.spawnRadius` (0–100 m). Invitation entry starts at the authored spawn
pose. The client loads collision data for the spawn area and offers nearest-
first positions that do not intersect world colliders. The owner presence
service atomically enforces the visitor cap and chooses the first offered
position that does not overlap another visitor. The preferred pose is retained
when free; entry is rejected if no candidate is free within the authored
horizontal radius. A stale snapshot or unavailable owner is not proof of free
space, so admission fails closed. Portal arrivals retain their mapped pose and
skip spawn repositioning, while the destination visitor cap still applies.

This placement and capacity behavior is implemented. Invitation issuance,
redemption, revocation, identity binding, and signed launch assertions remain a
separate service and are not implied by a world URL or portal link. Presence
poses and candidate lists remain client-reported presentation state; they do
not provide authoritative movement or anti-cheat enforcement.

### Readiness and light continuity

The signed world experience may specify the minimum bootstrap, visible,
collision, spawn, lighting, and simulation content needed before the client
shows the first frame. Portal sides may specify a smaller preview set and a
crossing set. The client loads those sets first, holds the visitor at the
threshold until crossing requirements are ready, and continues view- and
distance-prioritized streaming afterward. A remote launch should not build the
entire procedural Example Island before activating the selected world.

Portal lighting is a dynamic result of the destination scene currently
available to the visitor. As the visitor approaches, prioritize the structures,
surfaces, textures, lights, and other objects nearest to and visible through
the aperture, using progressive arrival similar to Second Life. Bootstrap the
destination's global environment and dominant light sources too, because a
distant sun, sky, or emissive object may illuminate the doorway without
appearing through the aperture. The portal may show a provisional result and
refine its lighting as destination data arrives.
Apply the contribution only around the doorway and cap its cost and intensity.
Incomplete destination data must not be represented as final lighting. Full
cross-world global illumination and shadow transport are deferred.

### World-local gameplay state and objects

A world may independently assign visitor scores, inventory, quests,
progression, local permissions and gameplay objects. Each world chooses
its own schema and persistence policy. A stable, authenticated visitor ID
should eventually let it restore **its own records** when that visitor
returns; today's session IDs are not sufficient.

A world may implement local item ownership, dropping, trading, claims,
throwing or object persistence according to its own rules. These are
optional world-local mechanics; they are not portable entitlements.
Crossing a portal does not transfer inventory, currencies, scores, quests
or ownership of objects. A destination can accept mapped avatar/vehicle
presentation and pose without importing gameplay state. Atomic inter-owner
item exchange and cross-world membership recovery are not baseline
requirements. The current presence protocol does not include a general
world-local inventory or owned-object implementation.


## Security and denial-of-service model

Treat every browser and peer as untrusted. Parse bounded messages, validate
world and request IDs, reject stale presence sequences, bind transient player
identity on the server, and apply per-connection/per-peer throttles. Apply
limits at the owner, where admission and live presence authority reside. Cache
providers may serve authorized immutable content but do not gain live presence
authority merely by caching it. A compromised or abusive client must not be
able to claim another identity, inject executable content, or turn a personal
display override into authority over other visitors.

No client-side cap can force a malicious client to render cheaply. The owner
can bound admitted live participants and validate declared behavior; each
viewer must independently cap local rendering and downloads. Strong global
limits on carried objects require an authoritative object/inventory protocol;
the current presence protocol does not contain one.

## Desired avatar and vehicle admission policy

Avatar and occupied-vehicle pose may be proposed to a destination through a
portal, but the destination selects the accepted profile and local appearance
under its own signed policy. Its policy may set a per-avatar complexity ceiling, an
aggregate avatar-plus-vehicle ceiling, or a moderation catalog that allows
only named avatar profiles and explicitly permitted avatar/vehicle pairs.
The policy must use stable, versioned profile and component IDs with
content-addressed assets and engine-measured complexity metadata; a client may
not claim its own triangle count or supply arbitrary model URLs.

The browser checks the destination policy before showing a traversal-ready
portal or switching worlds. A denied incoming profile may be mapped to a
destination-authored replacement only when that mapping is explicit in the
destination policy; otherwise the crossing is blocked. The same rule applies
while aboard a vehicle, and any replacement must be in an allowed
avatar/vehicle pair. The owner applies the same profile, pair, speed, and
resource limits when admitting presence. These checks govern presentation and
admission, while ElseMesh selects the local WebGPU or WebGL presentation for
the same approved profile. Worlds describe policy and approved content without
choosing a renderer. The current implementation's first-supported-profile
fallback is provisional and must be replaced by an explicit destination-owned
mapping before it can satisfy this contract.

The current implementation establishes signed allowlists and stable presence
identities, but runtime selection still exposes only two stock avatar profiles
and one bundled boat. A reusable vehicle registry, profile-specific complexity
metadata, and catalogs beyond these stock profiles remain future work; the
current world-wide avatar cap and avatar-plus-boat budget are the limits the
engine can measure consistently.

## What the code supports today

- Owner-signed manifests and hash-verified world assets, with bounded manifest
  counts and optional signed aggregate package-byte limits.
- Owner-hosted presence with at most 128 live player records per world, a 20 Hz
  update ceiling per active record, increasing sequences, and a 10 second
  expiry. Browser clients normally send at 10 Hz.
- A signed `avatarComplexity` value applied by the browser to remote-avatar
  mesh selection. It caps triangles per remote avatar, not total world cost.
- A signed `avatarPolicy.allowedProfiles` allowlist and stable profile IDs in
  presence. Omission admits all profiles implemented by the client; an empty
  list denies all. The current client exposes two stock profiles.
- A bundled Downeast boat contract. Destinations can opt in, require a
  compatible boat component/berth, cap speed and avatar-plus-boat triangle
  complexity, and optionally allowlist exact avatar/vehicle pairs. The browser
  checks before portal views and handoff; the owner repeats admission checks.
  The runtime currently implements only this boat type.
- Signed front/back portal route data and client-side preview, preparation,
  pose mapping, and world switch. See [portal authoring](portal-authoring.md).
- WebSocket/WebTransport gateway requests, optional direct WebRTC requests,
  and optional daemon ZeroTier/libp2p transport. Owner presence remains the
  authority; cache replicas reject presence writes.
- Owner-signed hosting grants can authorize `content-cache` and/or bounded
  `failover-authority` for up to 256 provider nodes. Delegated authority windows
  cannot overlap. Directory lookup ranks a recovered owner first, active
  delegates second, and cache providers third; within a tier it uses PeerID as
  a stable tie-breaker.

## Current gaps and mismatches

1. **Population limit is fixed, not owner-configurable.** The daemon currently
   hard-codes 128 presence records. There is no signed world-level player cap,
   nor a separate gateway-wide admission budget keyed across all gateways.
2. **Avatar restrictions are incomplete.** Worlds can allowlist stable avatar
   profile IDs and set a shared per-avatar triangle cap. Profile-specific
   complexity metadata and a general avatar catalog are not implemented. The
   server does not inspect a client's actual mesh or enforce aggregate visible
   triangle cost; clients can ignore viewer-side caps.
3. **Vehicle support and combinations are narrow.** Only the bundled Downeast
   boat has a declared 46,845-triangle contract. Signed avatar/vehicle pair
   allowlists work for supported runtime types. Arbitrary vehicles, world-local inventory, object ownership, and
   server-authoritative object simulation are not represented by the presence
   protocol. Local dropping, trading, persistence, claims and disconnect
   handling are optional world-specific mechanics, not cross-world transfer
   requirements.
4. **No owner moderation catalog or personal override exists yet.** Presence
   snapshots currently go to all participants of that world connection, and
   there is no policy for selective avatar/object visibility or direct
   client-to-client content sharing. Thus the requested presentation override
   cannot currently be implemented as a preference toggle. It must not be
   confused with bypassing access control.
5. **Handover is intentionally client-coordinated.** The destination
   independently admits the visitor; a missed source leave is handled by
   source presence expiry. Atomic inter-owner commits and cross-world
   ownership transfer are not requirements. Outstanding work includes a
   stable, authenticated visitor identifier to restore **world-local**
   saved data and more comprehensive avatar/vehicle moderation.

6. **Neighbor preference order is not owner-configurable yet.** The code has
   ordered provider pairs in invite URLs and tiered directory selection, but
   the signed hosting grants do not record an owner-selected ranking among
   neighboring worlds. Current order within the delegate tier is a PeerID
   tie-break, not the owner's preference. A topology-aware, ranked neighbor
   failover list is therefore a design requirement, not an implemented policy.
7. **Direct browser networking is not universally reachable.** WebRTC has a
   tested local path and gateway fallback; cross-NAT public connectivity and
   TURN are outstanding. Browser-hosted owners still require the gateway path.
8. **Read-only failover traversal is not implemented.** The client has no
   read-only world mode that permits local movement and signed-portal traversal
   while suppressing presence and gameplay writes.
9. **Synchronous simulation standby is not implemented.** Current failover
   grants preserve bounded manifest authority and content delivery only. There
   is no replication of committed simulation state, all-standby acknowledgement,
   shared heartbeat lease, fencing epoch transition, or owner recovery sync.

These gaps mean current caps reduce accidental overload and bound several
protocol paths, but do not yet constitute comprehensive DoS resistance or the
requested owner-versus-personal moderation model.
