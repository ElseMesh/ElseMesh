# World and network protocol design

This low-level companion describes current wire and runtime behavior, with
recommended extensions clearly separated from implemented protocol. The
high-level model is in [world-network-design.md](world-network-design.md).

For external design references, see
[Second Life streaming references](secondlife-streaming-references.md). Those
native projects inform queueing, caching, range requests, and LOD policy only;
ElseMesh rendering remains browser-side WebGL/WebGPU.

## Identity and trust boundaries

- `worldId` is the stable `elsemesh:...` identifier. The owner's signed
  manifest is the authority for world content and rules.
- For provider discovery, the stable ElseMesh HostID is the owner's profile
  PeerID derived from `node.key`, bound to `worldId` by a signed host/session
  advertisement. Keep ElseMesh HostID distinct from ZeroTier Host ID (called
  NodeID in its API/config) and network ID;
  ZeroTier roots provide overlay path discovery, not ElseMesh world
  registration or membership authorization. When `worldd` is configured for
  ZeroTier, ztlib identifies the server node by default; this does not prove a
  visitor's identity. For TCP connections accepted through libzt, `worldd`
  reads the authenticated remote NodeID from that accepted socket and may
  associate it with a world-local player record. This value comes from
  ZeroTier packet authentication, not the source IP, MAC, or browser request.
  Browser hosts can advertise
  the same HostID through their gateway without a ZeroTier client. IRC may be
  evaluated as a separate discovery lookup method, not an identity proof.
- `ownerPeerId` identifies the owner node. Optional portal peer/gateway fields
  are routing hints. Browser routes use HTTPS/WSS.
- Daemon-to-daemon world RPC streams negotiate `/elsemesh/world/1.0.0`. This
  protocol ID follows the current ElseMesh world-manifest generation; v1 stream
  peers are not negotiated as a compatibility fallback.
- Content is addressed by SHA-256; clients verify signed declarations and
  downloaded bytes. A cache provider is not thereby a world owner.
- The signed manifest may contain up to 256 host grants. Each grant names a
  PeerID, scopes (`content-cache` and/or `failover-authority`), expiry and
  epoch. Failover grants also define a bounded activation window. Windows for
  different delegates may not overlap.
- Gateway and WebTransport sessions assign a fresh random 128-bit presence
  session. The server derives the player key from its own identity plus that
  session. Browser-supplied player/session identity is overwritten.
- Presence pose and appearance are self-reported, ephemeral presentation data;
  they are not authenticated account identity or authoritative simulation.
- The desired stable visitor identity for restoring a world's saved records
  is distinct from current session-derived IDs, owner/node identities,
  invitation grants and optional accounts. It is not implemented by
  existing presence sessions.
- Worlds own their visitor presence independently. No globally exclusive
  player membership or atomic two-owner portal transaction is required.
- Existing request paths serve signed manifests, asset bytes, and data-channel
  messages. They do not discover or dynamically decode game-backed world
  regions. A game-backed provider needs a signed region descriptor, bounded
  region discovery/request/cancellation, content integrity, and memory/cache
  controls. A video/audio game-session relay would be a different protocol and
  does not meet independent multi-avatar requirements.
- Region collision is explicit data, not inferred from render meshes. The
  region loader must validate provider collision limits and register/remove
  those shapes with the active region and its instance transforms.
- Presence updates remain client-reported poses. The owner bounds horizontal
  displacement by the signed movement speed using a capped 100 ms burst credit;
  a first pose without spawn candidates must also stay within the signed spawn
  radius. These checks prevent arbitrary distant admission and repeated speed
  bursts but are not collision validation. Portal handoffs outside the spawn
  radius require an owner-verifiable handoff proof before admission. Hosts must
  reject swept paths that intersect authoritative collision before treating a
  reported position as traversable.
- Dynamic doors require an authoritative interaction request and a
  host-committed transition carrying the stable door ID, sequence/transition
  ID, start time, target state, and collision change. The same committed event
  carries the sound event ID/reference so clients animate and play the effect
  once. Current presence is self-reported pose/appearance only and cannot
  authorize a door state or sound event.

## Spatial package selection

**Roadmap — 60% done.** Dynamic-region providers and static signed packages
now return versioned per-visitor selections based on admitted presence,
bounded movement lookahead, and world-authored portal-proximity zones. Static
package selection is bound to the visitor capability, private asset requests
outside it are rejected, and WebGL/WebGPU startup applies its initial
selection before package preload. The browser validates snapshots, filters
later object/component streaming, and aborts a view batch when its content is
no longer wanted. Cache-capacity-aware selection and a moving-visitor test of
selection-driven cancellation remain incomplete.

The target protocol applies to every world type and provider. After admission,
`worldd` chooses the current and predicted-nearby content from the accepted
visitor pose, signed world-authored bounds and priorities, movement envelope,
and nearby enabled portal entries. A destination `worldd` makes its own
selection after validating the portal handoff and destination entry. Dynamic
regions, static objects, and asset-backed components use the same per-visitor
selection authority; provider adapters may supply their own bounded selector
but may not move the decision to the browser.

Each selection update carries a monotonically increasing version, a manifest
or provider revision binding, selected content references, and their
importance (`visible`, `nearby`, or `background`). It does not disclose
provider-wide indexes, total map/region counts, candidate inventories, or
unselected asset IDs. `worldd` authorizes each private content request only
when its ID is in the caller's current selection and its admission capability
is valid. Publicly selected CDN assets remain publicly retrievable by the
owner's explicit delivery policy; that does not expose a manifest or grant
play.

The browser applies its local cache and retention rules to selected data.
It may report bounded hints for currently selected IDs if scheduling needs to
avoid retransmission, but it does not send an unrestricted cache inventory.
Higher-importance cached content must not be evicted to make room for
predicted-next-location data. A small world may select all required content
when the priority/cache budget allows it; a large world streams progressively.
When a visitor moves, worldd replaces the selection snapshot and the browser
uses it for later requests. Its view loader aborts stale batches. Static and
dynamic asset RAM caches, progressive dynamic byte-range RAM caches, dynamic
OPFS entries, and persistent shared-CDN CacheStorage use importance-aware
admission or eviction. The shared CDN cache is keyed by content digest across
worlds, tracks priority and recency in each cached response, and uses a
device-memory-derived byte budget. It may evict only lower-priority entries;
when making room would require evicting equal- or higher-priority content, the
new cache entry is declined and the verified bytes remain usable for the
current request. Selection-change cancellation and cache behavior still need
moving-visitor verification.

## Owner-signed browser behavior events

An experience extension reference may include an `events` array of up to 16
unique ElseMesh event IDs. The owner signature covers this subscription list.
The browser dispatches only event IDs the module declared; omitting `events`
subscribes to none. The current engine event is
`elsemesh.world.activated/1`, with a JSON payload containing `type` and
`worldId`. The module runs in its dedicated JavaScript Worker and returns a
bounded JSON result to the registered behavior adapter. App and renderer
objects never cross the Worker boundary. WebGPU and WebGL share this event
contract.

Worlds may also subscribe to `elsemesh.world.input/1` to receive keyboard
input. The normalized payload contains `phase` (`down` or `up`), a bounded
physical `code`, the `repeat` flag, four modifier booleans, and the active
`worldId`. It never includes DOM targets, typed text, or browser event objects.
The engine keeps renderer-neutral key polling available for normal gameplay;
when a signed Worker subscribes to this event, the engine routes the physical
key event to that Worker and does not also expose that press to engine key
polling. A Worker may return state through its registered behavior result
handler. Keyboard input is client-local and grants no server authority; worldd
still validates authoritative interactions and presence separately.

## Invitation admission and launch grants

World access may be invitation-gated independently of signed content and
provider identity checks. An owner-authorized invitation names a world and may
bind admission to a stable identity. A ZeroTier-configured `worldd` uses ztlib
for its server node identity; that identifies the host, not a browser visitor.
A visitor can use a public HTTPS/WSS route from an ordinary browser. If the
private ZeroTier route is selected, the visitor's device needs access to that
overlay network. A time-limited ticket can be bound to a verified account
identity for continued use after the ticket expires.
Portals and invitation codes are alternative arrival routes: both are
subject to destination admission. A portal may admit visitors without codes
where permitted, but cannot bypass a destination's invitation requirement.

The public entry point is an ElseMesh invitation URL such as
`https://elsemesh.org/?gateway=<https-origin>#invite=<ticket>`. The current
versioned `i3-` ticket contains the persistent WorldID, a four-byte locator
field, player number, truncated owner PeerID hash, and a cryptographically
random 128-bit secret. Keep this bearer credential in the fragment so the
static website request does not send it to the website host or CDN. The
optional `gateway` query parameter carries a public
HTTPS/WSS origin such as a world owner's Tailscale Funnel endpoint. It is a
route hint, not an identity proof.
It never contains a ZeroTier NodeID, network ID, or embedded signed node
record. `worldd` stores only a SHA-256 verifier with the player number,
expiration, revocation state, optional world-scoped provider subject, and the
fingerprint of a browser key linked to that verified identity. Tickets have no
expiry by default. An owner may set an expiry of up to 24 hours or revoke a
ticket at any time. Every hosted world requires admission from startup. `worldd` gates
manifest, package, region and presence requests behind an issued capability.
While a ticket remains valid,
the bearer ticket itself authorizes admission and package delivery. After an
optional expiry, `worldd` requires the verified identity bound to the claim or a fresh
challenge signed by the browser key already linked to that identity; an
unlinked key cannot make an anonymous bearer claim persistent. If that key is
lost, the previously bound and freshly verified provider identity can
authorize its replacement. When a ticket has an expiry, claims made without a
verified provider identity expire with it: both the admission capability and
any presence-scoped content capability are clamped to that ticket's original
deadline, so refreshing presence cannot extend access. Tickets without an
expiry remain usable until revoked or linked to a verified identity; each
issued content capability still has its own bounded lifetime. Linking an identity
revokes existing bearer-only capabilities immediately. Private asset bytes
remain on authorized providers; hybrid/public modes may serve selected or all
static asset bytes publicly. This does not authorize the manifest or play. The
account session token
is sent directly to `worldd` over the existing world connection and is never
placed in the URL. Google, Facebook, and Telegram accountd flows are
implemented in source and configured for the supervised test gateway. Google
is in Production with branding review pending; Meta remains in Development
pending business verification; Telegram's OIDC client and callback relay are
configured. End-to-end provider sign-in remains unverified. For accepted
ZeroTier TCP connections, libzt exposes authenticated NodeID metadata through
`zts_getpeerinfo`; `worldd` binds a WorldID-scoped hash of that NodeID to the
admitted player. Focused tests and the default `worldd` build pass. On
2026-12-14, a public-only pi3 browser also verified bearer admission, manifest
and dynamic-region delivery, and a presence acknowledgement through the signed
public gateway without ZeroTier; that does not verify authenticated NodeID
binding on ZeroTier TCP.
Do not infer identity from an arbitrary IP address or public Internet
connection.

**Roadmap — 75% done — compact, identity-bound invites:** `worldd` can
pre-register exact provider identifier hashes for a world-local player and
match verified WorldID-scoped provider claim hashes without exposing raw
identifiers. The normal owner
workflow is to pre-register one or more verified authentication methods on a
world-local player. The friend receives an authentication-required route link;
`worldd` selects the player only when a validated provider identity matches
that record. The link needs neither a player number nor a bearer secret. The
server-side player record carries the 24-hour initial claim deadline; after a
successful claim, the account association permits later visits. Reject
unknown or ambiguous identities with a recovery explanation. Provider
end-to-end verification, a registration UI, and recovery UX remain. A separate,
less common “anyone with this link” invite carries the 16-bit player number
and at least 128 random secret bits; `worldd` validates both against its
server-side invite record. The player number is not authority by itself.

The compact-ticket redesign is **85% done**: `worldd --new-world-id` creates
the chosen fixed-width ID, and `i3-` bearer tickets encode that ID, the
private locator when ZeroTier is included, player number, owner pin, and bearer
secret. A no-ZeroTier build encodes four zero locator bytes and requires a
public gateway for bearer invites. Browser parsing tries a present private
route first and retains public gateway and WorldID
resolver fallback.
The local `directoryd` now accepts route records for invite-only worlds and returns
only signed provider records from WorldID lookup. A world registers this route
only after its first invite has been created; the registration persists after
the bearer ticket expires. The Cloudflare Worker accepts non-discoverable world
announcements for exact WorldID lookups while omitting them from the broader
ZeroTier NodeID lookup. The Worker is deployed; live lookup confirmed that the
exact WorldID still returns its signed provider and the private route is absent
from NodeID listing. Unit coverage exists for the Worker, local directory, and
`worldd` publisher. A public-only pi3 browser completed invite admission,
manifest and dynamic-region requests, and a presence update over the signed
public route; this test embedded the gateway directly and did not exercise
resolver fallback or the private locator. The fixed WorldID is 8
random bytes, rendered as
`elsemesh:` plus 16 lowercase hex digits. The 47-byte bearer payload has a
one-byte mode, 8-byte WorldID, 4-byte locator field (all zero when absent),
2-byte player
number, 16-byte owner PeerID fingerprint, and 16-byte random secret. It
encodes to 63 base64url characters plus the `i3-` prefix. The private locator
stores the two host octets of `172.22.0.0/16` and the `worldd` TCP port. The
owner pin lets the browser verify the signed target before sending the
bearer secret. The network ID comes from ElseMesh configuration. Identity-
required invites remain separate and select a player only after verified
identity matching. Keep provider identities and credentials out of the
ticket.

For invites from the default build, the browser tries the required private
IPv4-plus-port route first. A no-ZeroTier invite leaves the locator field zero
and starts with its public HTTPS/WSS gateway or resolver. Before sending the
ticket secret, the browser verifies the signed node record, WorldID, and owner
pin. If direct access is unavailable, the configured HTTPS resolver looks up
providers by the persistent WorldID. The resolver handles lookup/signaling
only, while world data flows directly between the browser and `worldd`. The
browser verifies the provider record and owner-signed manifest before
accepting content. Keep provider credentials and contact details out of the
URL. Admission happens on the world connection, not on link-preview GETs; the
client removes the ticket from browser history after parsing it.

The private gateway is plain HTTP/WebSocket over the shared ZeroTier network.
Because the invite page is served over HTTPS, Chromium's Local Network Access
permission is required for this browser-to-private-address route. Check the
`local-network` permission before probing the private endpoint. If the browser
reports `prompt`, or the permission query is unavailable or rejects the
permission name, ask the visitor to choose the private route; start the signed
node-record fetch from that click so the browser can show its permission
prompt. Declare `targetAddressSpace: "local"` on the fetch. If permission is
denied, the request fails, or the visitor declines, continue through the public
HTTPS/WSS route. Never send the invite credential until the signed node record
matches the ticket's WorldID and owner pin. Browsers without Local Network
Access support can still use a public route when direct Internet connectivity
works.

Tailscale Funnel is one public HTTPS/WSS gateway option, not a private tailnet
route. The player does not need Tailscale. Funnel exposes the selected
`worldd` service publicly, so all application admission remains in `worldd`
and `accountd`; the invite link's endpoint is only a locator. Funnel must
target the loopback `worldd` port, never the `accountd` port. See
[Tailscale Funnel hosting](tailscale-funnel.md) for setup and alternatives.

Each public HTTPS/WSS gateway route in the signed node record has a
`gatewayDataPolicy`. It defaults to `control-only`; the browser may use that
route for admission and signalling but will not send asset or dynamic-region
bytes over it. The browser tries an opted-in CDN first for eligible static
assets, then needs direct WebRTC or the signed private ZeroTier route. Set
`--public-gateway-data-policy world-data` only when the public gateway is an
approved content path. That permits admitted, currently selected dynamic-region
responses and asset requests over HTTPS/WSS; worldd still enforces the same
capability and selection checks. The choice applies to all public routes
serving the same `worldd` listener.

### Invite resolution and connection ports

The `i3-` bearer ticket contains no ZeroTier NodeID or network ID. It may
include a private IPv4-plus-port locator for a direct attempt. The invite URL
may also carry a public HTTPS/WSS gateway origin in its `gateway` parameter.
The browser verifies the signed provider against the WorldID and owner pin
before disclosing the bearer secret. Otherwise the persistent WorldID is
looked up through the configured HTTPS resolver, which returns current signed
provider records. The resolver is not in the live content or simulation path.

```mermaid
flowchart LR
    Browser[Friend's browser]
    Pages[GitHub Pages<br/>ElseMesh app files]
    Resolver[HTTPS resolver / directory<br/>lookup and WebRTC signaling]
    Edge[World HTTPS/WSS gateway<br/>Tailscale Funnel, Cloudflare, or owner gateway]
    subgraph Host[World owner's machine]
        Tunnel[cloudflared, Tailscale Funnel, or owner gateway connector]
        Worldd[worldd process<br/>world-aware content coordinator<br/>and live state authority]
        Accountd[accountd process<br/>provider verification and account records]
        Tunnel -->|loopback HTTP| Worldd
        Worldd -->|loopback: resolve world identity| Accountd
    end
    Google[Google]
    Meta[Facebook / Meta]
    Telegram[Telegram]
    Callback[elsemesh.org Telegram callback relay]
    CDN[Operator-selected HTTPS asset host or CDN<br/>private: none<br/>hybrid: signed allowlist<br/>public: all static assets]

    Browser -->|GET app| Pages
    Browser -->|GET private signed route metadata, before ticket disclosure| Worldd
    Browser -->|GET WorldID provider records / WebRTC signaling| Resolver
    Resolver -->|signed PeerID, gateway and addresses| Browser
    Browser -->|HTTPS/WSS signaling and account API| Edge
    Edge -->|owner's outbound tunnel connection| Tunnel
    Browser -->|login request| Google
    Google -->|ID token| Browser
    Browser -->|login request| Meta
    Meta -->|access token| Browser
    Browser -->|OIDC login request| Telegram
    Telegram -->|redirect code and state| Callback
    Callback -->|code and state via browser popup| Browser
    Worldd -->|reverse proxy for account API| Accountd
    Accountd -->|verify provider response| Google
    Accountd -->|debug_token verification| Meta
    Accountd -->|OIDC code exchange and ID-token verification| Telegram
    Accountd -->|account response through reverse proxy| Worldd
    Worldd --> Tunnel
    Tunnel --> Edge
    Edge -->|account response| Browser
    Browser <-->|WebRTC data channel: world RPCs, invite proof and session token| Worldd
    Browser -->|primary invite route: direct ZeroTier TCP| Worldd
    Worldd -->|signed manifest, asset IDs, URLs and streaming bounds| Browser
    Browser -->|fetch opted-in immutable asset bytes by SHA-256| CDN
    Browser -->|private asset or CDN-failure fallback after admission| Worldd
```

World content delivery defaults to private. Owners can configure hybrid
delivery for selected public assets or public delivery for all static assets.
Eligible signed manifests may carry a canonical `cdnBaseURL`; private
manifests cannot.
The manifest, dynamic selection, player identity, and live state remain invite-
or portal-gated in every mode. A public asset URL or digest makes those bytes
retrievable by anyone; it grants no access to the world itself. Browser hash
verification and authorized-provider fallback remain required. Generated
dynamic-region CDN delivery remains in progress (**75% done**). The browser
accepts content-addressed references only from cells in its current selected
response, derives public-mode URLs from the signed CDN base, verifies bytes,
and falls back to the admitted provider. Hybrid mode still requires an exact
owner-manifest asset match. `worldd` requests references only for authorized
cells in hybrid/public mode, and the provider hashes the bytes from its
revision-pinned payload cache. The operator exporter walks the loopback
provider in bounded batches and creates a digest-verified inventory. The
publisher writes a receipt after successful upload; `worldd` validates the
receipt against its signed manifest and pinned provider revisions, then
filters unlisted references. Deployed CDN delivery remains unverified.
See the [shared CDN roadmap](elsemesh-status.md#shared-cdn-for-first-time-region-visitors).
Portal views now obtain a short-lived, source-owner-signed grant from the
visitor's active source presence before requesting destination content. The
grant binds the visitor's browser-key fingerprint and exact reciprocal portal
route. The destination accepts it only when its signed return route pins the
source owner PeerID, then checks a fresh destination-scoped proof of the same
key before issuing a content capability. Portal-only routes therefore need
reciprocal portal IDs/sides, reciprocal scale ratios, and the source owner's
PeerID in the destination return route's `destinationPeerId`. Missing pins fail
closed.

When a host enables supervised `accountd`, `worldd` exposes only the broker's
browser API paths through the same public HTTPS/WSS gateway and forwards them to
the separate `accountd` process over loopback. In the current supervised
deployment both processes run on the same world-owner machine; the supervisor
starts and monitors `accountd` with `worldd`. The browser chooses the connected
world's secure gateway as its account API origin, so the static ElseMesh site
does not need a per-host tunnel URL or another public service. The proxy means
`worldd` handles provider sign-in request contents and the response containing
the short-lived account session before forwarding them. The world host is
trusted with these values; they must not be logged. `accountd` performs provider
verification and keeps account records. Keeping `accountd` as a separate
process is the current implementation, not a protocol requirement; it could
be embedded in `worldd` without changing the browser-to-gateway flow.

For ZeroTier access, `--p2p-port` is the stable TCP port advertised on the
managed ZeroTier address. The libp2p TCP/QUIC listeners and the ZeroTier TCP
bridge share this port; the bridge distinguishes HTTP gateway requests and
forwards those to the separate local `--http` listener. That local listener
defaults to an ephemeral loopback port and is not included in the invite. If a
reverse proxy needs a fixed upstream, configure `--http` to a fixed local
port. The public HTTPS/WSS gateway origin remains stable at the proxy, usually
on port 443.

With ZeroTier disabled, the default `--p2p-port 0` selects ephemeral libp2p
ports; use a fixed port if those direct peer addresses must remain stable
across restarts. The optional WebTransport listener has its own UDP port, and
WebRTC may use its configured UDP port range. Those are transport endpoints,
not fields in the invite. Provider records are signed locators with a 30-day
directory lifetime. After invite-triggered registration, `worldd` publishes on
startup, when signed provider data changes, and every 29 days to keep the entry
alive. It does not publish an invite-resolution route before an invite exists.
Changed data includes an
advertised address, gateway, or authorization manifest. It does not send
frequent periodic liveness refreshes. A stable port and gateway hostname avoid
locator changes; if the public IP changes behind a stable tunnel hostname, the
resolver entry does not need to change. An offline provider can remain in
lookup for up to 30 days, so clients must report an unreachable provider and
try other listed providers when available.

For the ordinary-browser tunnel path, publish a stable HTTPS/WSS hostname and
keep the tunnel client and `worldd` online. The tunnel client opens an
outbound connection, so the owner does not need to configure an inbound HTTPS
port on their router. As in the [WebRTC POC](browser-webrtc-pi3-poc.md), the
tunnel carries page/signaling requests only; after negotiation, browser and
`worldd` exchange world requests and state directly over the WebRTC data
channel. Do not use a temporary Quick Tunnel URL for a shareable invite: its
hostname can change when restarted. A non-expiring invite requires the
resolver and stable tunnel/rendezvous endpoint to remain available for as long
as the owner wants the link to work. The
signed provider locator remains in the resolver until replaced or until 30
days pass without an update; that lifetime does not consume or invalidate the
invite. A time-limited host grant remains enforced separately by the signed
world manifest.

ElseMesh uses one shared public ZeroTier network across worlds and invites;
joining a different world must not require joining another network. Its
network ID is configured in the client and resolver and is not serialized into
the ticket. A browser page does not run ztlib or join ZeroTier itself. The
private direct route requires the visitor's device to be on the shared
network; otherwise a reachable public HTTPS/WSS gateway is needed. Network
membership provides a route, not world access: `worldd` still checks the
world's invitation and admission rules. The resolver may also provide WebRTC
signaling, but it does not relay world data. A ZeroTier HostID identifies a
route, not a visitor's identity.

When a signed provider record has no public gateway but sets `rendezvous: true`,
the client uses the Worker's Durable Object room after the private ZeroTier
attempt. The host maintains an outbound WebSocket to that room and proves
possession of its libp2p identity with a one-use challenge. The room relays only
bounded connection, SDP offer/answer, and ICE-candidate messages. The browser
and worldd then exchange manifests, simulation messages, and assets directly
over WebRTC. The room is not a world-data gateway or TURN relay. Direct ICE
still depends on usable STUN candidates and compatible NATs; if it fails, the
client reports the failure or tries a separately advertised HTTPS/WSS data
gateway.

The signed directory record carries stable locators such as the ZeroTier
managed gateway. It must not treat a public IP and UDP port as a durable host
address: NAT mappings can change or depend on the remote peer. The browser and
worldd exchange gathered ICE candidates in SDP and bounded trickle messages
through the signaling room; world traffic then uses the nominated direct ICE
path. The Worker returns and forwards connection setup only, not the resulting
game data.

Hosted HTTPS pages cannot generally connect to private IPs without browser
permission. Chrome 142 and newer supports local-network requests from secure
contexts, including HTTP fetch and WebSocket URLs using private IP literals,
behind the user's Local Network Access permission. The browser must still have
the ZeroTier OS route, and `worldd` must allow the ElseMesh page origin for its
WebSocket gateway. Other browsers or denied permissions fall through to the
HTTPS/WSS provider gateway. See [Chrome Local Network Access](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access).

An operator may provide an HTTPS/WSS gateway through a separately configured
overlay or outbound tunnel. The visitor must have a network route to a private
gateway; a public gateway must enforce admission at `worldd`. ElseMesh does
not include or manage a third-party overlay client. A gateway used only for
signaling does not become the world-data path: after negotiation, browser and
`worldd` exchange world traffic directly when the selected transport permits.

ElseMesh already has an optional signed provider locator: `worldd` can publish
its current gateway advertisement, and the client can look it up by world ID
or ZeroTier network/node ID. This resolves a stable identity to the current
HTTPS/WSS gateway; it does not proxy world traffic or redeem invite codes.
The deployment must still provide a reachable gateway, such as a stable DNS
hostname or reverse tunnel. See [gateway resilience](gateway-resilience.md)
for its expiry, refresh and deployment behavior.

The browser connects to the selected HTTPS/WSS gateway and verifies the
owner-signed world manifest. Before requesting that manifest, it presents the
invite ticket and any already-bound browser-key or account proof to
`worldd`. The daemon returns a short-lived content capability only after
admission. Manifest, asset, role-revocation, and dynamic-region requests
require that capability; an unrecognized browser cannot fetch the package
before admission. Invite tickets do not expire by default; an owner can set an
expiry of up to 24 hours or revoke them. A recognized bound identity can
authorize a new capability for a returning visitor after an optional ticket
expiry.

Dynamic-region descriptor and explicitly scoped catalog requests may happen
after content admission but before the visitor's first presence update. They
require the same content capability. `worldd` keeps the provider's complete
authorized region scope server-side and exposes only the entry-region IDs
selected for the initial view; it must not expose candidate totals, unrelated
region IDs, or an unscoped catalog. The browser requests metadata only for
those selected IDs. Spatial cell and lease requests require an active presence
and are checked against that visitor's last admitted pose, owner-defined view
distance, and bounded collision lookahead. `worldd` now supports expanding the
selected region set as a visitor moves or approaches an enabled signed portal.
The provider supplies private, bounded zones; the daemon validates every
referenced region against its authorized scope, evaluates them against the
accepted pose and two-second movement envelope, and binds portal zones to
enabled signed portal entry positions. The current bridge provider has not yet
started emitting zones, so it still uses its fixed entry selection. Cache
admission must protect higher-priority current content from
predicted-next-location prefetches.

For selected-cell responses, the browser may request only a compact
`collisionCoverage` boolean. On the first bounded cell-index batch for a
region, `worldd` asks the provider for its complete collision source inventory,
computes whether all required sources were indexed, and strips that inventory
and its diagnostic paths before responding. Missing or malformed inventory
produces `false`. Later batches omit the summary. Browser requests cannot set
the provider-only `sourceInventory`, `payloadAssets`, or paged `indexOnly`
flags; owner export tools use compact bounded index pages directly against a
loopback provider.

The selection policy is world-authored and private to `worldd`:
bounded spatial zones map to IDs already present in the provider's authorized
scope, with an importance such as `nearby` or `visible`. A descriptor
change after startup is rejected; the daemon pins and validates the policy
with the provider source revision. On each accepted presence update, `worldd`
evaluates the visitor's authoritative pose and movement envelope against those
zones. Portal-entry prefetch zones are bound to an enabled signed portal and activate
only when the visitor is within the configured distance of its signed entry
position. When the current selection changes, or the client has not
acknowledged its version, the response carries a versioned snapshot of only
that visitor's selected IDs and their importance, never the zone definitions,
candidate totals, or full authorized inventory. The browser
fetches metadata only for newly needed IDs and ranks resulting
assets using the server-supplied importance together with more specific
collision and visibility priorities. Region requests are authorized against
the same per-visitor selection, so an ID once known by the browser is not
permanently authorized after the visitor leaves its selection. The browser
acknowledges a selection version only after fetching the selected metadata;
`worldd` resends a newer snapshot while the client is behind. A bounded browser
cache hint may help choose between otherwise eligible data, but cannot select
or authorize content on its own. Small worlds can declare an
always-selected zone when its byte budget fits without evicting equal- or
higher-importance content.

The provider's optional `spatialSelection` descriptor field has this shape:

```json
{
  "spatialSelection": [
    {
      "regionIds": ["region-id-selected-by-provider"],
      "importance": "nearby",
      "bounds": { "min": [-40, -20, -5], "max": [40, 20, 25] },
      "prefetchDistanceMeters": 32
    },
    {
      "regionIds": ["region-id-for-visible"],
      "importance": "visible",
      "portalId": "portal-id-from-signed-world",
      "prefetchDistanceMeters": 45
    },
    {
      "regionIds": ["small-world-shared-region"],
      "importance": "background",
      "alwaysSelected": true
    }
  ]
}
```

Each region ID must already be in the provider's authorized `regionScope`.
Spatial bounds are world-space meters with three-element `min` and `max`
vectors; ordinary zones need a positive prefetch distance. A portal zone has
no bounds and must name an enabled portal in the signed world document. An
always-selected zone has no bounds, portal ID, or prefetch distance. The
provider may declare at most 2,048 zones, each with at most 128 IDs; distances
are capped at 10,000 m, coordinates at 1,000,000 m, and each visitor snapshot
at 10,000 IDs and 48 KiB. `worldd` adds a bounded movement lookahead based on
the signed movement limit and applies up to 8 m of release hysteresis to
already-selected zones. This policy stays in the provider/world configuration:
the browser receives only the current selected IDs and their importance.

### ZeroTier browser transport and invites

Direct browser access to a ZeroTier IP requires the browser's device to be a
member of that ZeroTier network. A regular web page does not join ZeroTier
merely by receiving an address; it uses the device's existing OS route.
Invites from the default build carry a private provider route and the client
tries it before any public provider or resolver/directory route. A build made
with `--without-zerotier` instead creates public-gateway-only invites and the
client skips the absent private route. It does not
show ZeroTier onboarding before attempting that route. The UI offers ZeroTier help when the
rendezvous answers but direct WebRTC fails, or when the public WebSocket path
cannot be established after the invite or resolver supplied a signed private
ZeroTier gateway. It does
not infer that the browser is generally offline: DNS, a captive portal, a down
host, or a blocked endpoint can look similar. A bearer or registered-player
default-build invite already carries its private gateway address, so resolver availability
does not affect the first ZeroTier attempt. For a portal or bare WorldID route
without an invite locator, an unreachable resolver may leave the browser
without a private gateway to offer.

Joining the overlay can help when the visitor can join the shared network and
the invited world's private gateway is reachable. Default-build invites carry
that address and port directly, so the first connection attempt does not
depend on the HTTPS resolver. A worldd built without ZeroTier requires a
public HTTPS/WSS gateway and creates invites without a private locator. If a
private route is unreachable or Local Network
Access is denied, the client continues to its public gateway, WebRTC, and
resolver/directory providers. ZeroTier onboarding alone cannot
repair a stale or incorrect locator; world owners must use the current stable
ZeroTier address and the same fixed `--p2p-port` as the running `worldd`. The
ZeroTier help is presented as a fallback for this world's unreachable public
path only when a private route is actually available or the rendezvous data
path failed. The network ID must not appear anywhere in an invite, including
inside an embedded signed node record; clients obtain it from shared ElseMesh
configuration. Invites carry the direct address and port; portal and bare
WorldID routes may obtain current private gateway metadata from the resolver.
Per-world admission remains separate from overlay membership. Ordinary
WebRTC uses the browser's ICE implementation and can use UDP without
ZeroTier. Do not use the server's ztlib identity as the visitor's or trust a
client-supplied HostID without proof.

Issue #173 is an open question from 2022 about compiling libzt to WASM; it
contains no implementation recipe or linked working branch. Browser-side
ZeroTier remains exploratory, not a dependency.

Here, a **transport adapter** means the code that connects libzt's expected
UDP packet send/receive operations to browser networking APIs. WASM does not
grant raw UDP access: Emscripten documents WebRTC DataChannels and WebTransport
datagrams as alternatives, but supplies no C/C++ API for either. A DataChannel
connects to a WebRTC peer, while WebTransport connects to a server; neither
lets the browser send arbitrary UDP packets directly to ZeroTier roots and
peers. The adapter therefore needs either a protocol-aware browser transport
supported by the remote ZeroTier peers, or a reachable gateway/relay that
forwards the ZeroTier packets. That relay must be discoverable at a stable
endpoint, so it is an online dependency. This is substantial networking work,
not merely a compiler flag.

A normal browser extension does not provide a raw UDP socket API. A Chromium
extension can communicate with a separately installed native messaging host;
that host could run libzt, but every visitor would need to install and maintain
both pieces. The historical `chrome.sockets.udp` API belongs to Chrome Apps,
not ordinary extensions. Treat a native companion as an optional client
distribution, not as a browser-only fix for ICE reachability. See [Chrome
Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
and the [Chrome Apps UDP API](https://developer.chrome.com/docs/apps/reference/sockets/udp).

Browser-managed ZeroTier is unproven and is not part of the supported baseline.
Only investigate it if a measured user need justifies the networking and
performance work. Standard browser networking does not expose raw UDP sockets;
a WASM port would need a WebRTC or WebTransport adapter and a compatible peer
or relay. See [Emscripten networking
limits](https://emscripten.org/docs/porting/networking.html) and the open
[libzt WebAssembly investigation](https://github.com/zerotier/libzt/issues/173).
Its optional, non-blocking status is tracked in
[project direction](../PROJECT-DIRECTION.md#product-requirements). Ordinary
visitors use the signed public HTTPS/WSS gateway. A device already connected
to the shared ZeroTier network may use its native ZeroTier route.

Invitation codes and launch grants are capabilities, not account role grants.
They must not contain private keys or reusable account session tokens. Enforce
bounded clock skew, replay protection, rate limits, durable redemption state,
and revocation checks at the gateway and world authority.

## Trusted-neighbor identity introduction

One ElseMesh account key may have multiple separately verified sign-in methods
linked to it. For a portal crossing, the account broker issues a short-lived
authentication assertion whose audience is the destination world. With visitor
consent, it records the verified method(s) used and their authentication
time/assurance, but contains no external provider token or raw provider subject.
The source owner signs a one-time introduction binding that assertion to the
source session, source world, destination world, portal, expiry, and a unique
nonce. This statement proves provenance from a neighbor; it cannot add account
methods, roles, or permissions to the broker's assertion.

The destination accepts the handoff without another interactive login only
when its own policy trusts the source world's owner key and accepts the
assertion's account proof and authentication methods. On acceptance it creates
or updates a destination-local known-player record keyed by a pairwise subject
for that world, and records the disclosed methods and introduction provenance.
The assertion is single-use, audience-bound, expiry-checked, and replay
protected. The destination's bans, admission rules, visitor limits, and world
roles remain authoritative; trust in a neighbor conveys identity provenance,
not the neighbor's privileges. If the proof is missing, stale, or insufficient,
the destination falls back to its own guest, invitation, or login policy.

Account-linked methods are merged only after separate proof of control and
account-key authorization. Email, display name, IP address, and ZeroTier IP
must never be used to merge accounts. Use destination-specific account subjects
so a world can recognize a returning visitor without exposing a globally
correlatable identifier to every other world.

The planned auth-bound invitation flow (**65% done**) offers supported
Facebook, Google, and Telegram sign-in. `accountd` returns WorldID-scoped
hashes of verified provider claims, and `worldd` can pre-register an exact
provider identifier, match one or more claims to one world-local player, and
reject expired or ambiguous matches. The owner CLI reads raw identifiers from
stdin and stores only their digests. The existing authentication-required
route contains no player number or bearer secret. Provider end-to-end testing,
registration UI, and recovery UX remain. `worldd` can also bind a verified
account subject to a bearer invite claim and link a browser key only alongside
that verified identity. When
`worldd` is configured for ZeroTier, an authenticated visitor NodeID can also
be a registered identity, but the ZeroTier address is only a route. The
owner need not know the visitor's NodeID if the visitor can use another
registered method, such as Google. `worldd`'s ztlib identity proves the
server's network node, not the visitor's. For TCP connections accepted through
libzt, `zts_getpeerinfo` returns the authenticated remote NodeID that ZeroTier
attached to that socket. `worldd` hashes it together with the WorldID before
using it as a world-local player identity. Never derive it from an IP or MAC
address, browser field, or public Internet connection. The observed hop count
is mutable route metadata and must not affect admission. The port-source
statistics API is for path diagnostics and CLI reporting; it is not used to
infer identity from a UDP source-address-and-port pair. After
entry through a recognized method, allow additional identities to be linked
to the same player only after separate proof of control. Do not expose
ZeroTier identity secrets to browser code. The browser WebAssembly path
remains an unverified benchmark target described above. The exact association
and account-linking lifecycle remains an implementation design gate. After authentication, a
separate consent record selects at most one provider profile and link for the
public player card, or selects no public link. This choice need not be the
method used for sign-in, but any other provider identity selected must already
be verified as linked to the same ElseMesh account. The account broker keeps
the provider subjects and bearer tokens private; only the chosen display label
and profile link are sent in public presence. Trusted-neighbor introductions
carry the selected public identity only when the visitor consents and the
destination accepts it.

The visitor signs the disclosure with the account key and binds it to the
target world. This proves consent, not that a self-entered URL belongs to that
provider account; only mark a profile link provider-verified when provider
proof binds that URL to the linked identity.

Only `worldd` instances configured to use ZeroTier offer this login method.
For those instances, the authenticated ZeroTier NodeID is a
world-local player identity only after the owner associates it with a player
record. It is not an invitation-time requirement, a public social profile, or
a network IP address.

Profile-link resolution is provider-specific. Use provider-returned public
URLs when available; otherwise the visitor may enter a URL only as an
explicitly unverified custom link. Validate HTTPS and the provider's allowed
host list, display verification status, and never construct profile URLs from
email addresses or provider subjects. For example, Google People API may return
`urls[]`, Facebook's `user_link` permission has availability restrictions,
and Telegram sign-in may return a username suitable for a `t.me` link. These
values can be absent or change, so the visitor can update or withdraw them.

## Presence ghosting and world-defined simulation authority

After 10 seconds without an accepted client update, the owner includes
`ghost: true` for that visitor in presence snapshots. The avatar remains
visible but translucent and cannot obstruct movement or spawn occupancy.
The owner removes it after 120 seconds of silence. A valid update before
expiry restores opaque collidable presence; explicit `presence.leave`
removes it immediately. Unexpected connection loss is not an explicit
leave. The ghost flag comes from the authority, not a client pose.

The present basic protocol reports client-calculated pose/appearance.
This is a baseline, not the world-authority ceiling: the `worldd`
daemon must be extensible for independently authored world rules,
server-authoritative physics, movement/collision validation, gameplay
simulation, anti-cheat and owner-issued state corrections. Those richer
protocols need specific implementation and tests and are not implied by
the existing presence messages.

## Current request paths

1. Browser connects to the configured gateway and selects a world/target node.
   WebSocket or WebTransport serves the ordinary request path.
2. Optionally, the gateway forwards a bounded WebRTC offer to the selected
   target. The browser uses an ordered reliable data channel for supported
   world RPCs. If setup fails, gateway transport remains available.
3. Requests are restricted to defined RPC types and bound to the selected
   world, target, request ID, and transport session. WebRTC is opportunistic;
   local integration has passed, but cross-NAT reachability and TURN remain
   unverified.
4. Participating worldd hosts and invited player devices use the shared
   ZeroTier overlay at the OS level. It does not make the browser itself a
   ZeroTier participant; the browser uses its device's network route.

Gameplay and physics run in each visitor's browser wherever practical. Presence
updates must reach the owner so other visitors can see the resulting avatar
positions and modes. The owner validates and stores the latest pose for each
active connection, then returns a sorted snapshot; receiving presence does not
make the server run that visitor's ordinary gameplay simulation. A cache or
failover provider returns `presence_owner_required` rather than becoming a
second simulation authority.

## Neighbor redundancy: current protocol and requested preference model

The current host-grant protocol already provides part of the redundancy
foundation. The owner signs grants for provider PeerIDs. `content-cache` lets a
provider preload and serve the complete hash-verified package. A separate
`failover-authority` grant allows that daemon, during its bounded owner-signed
window, to obtain a temporary authority lease and serve the unchanged
owner-signed manifest. A failover-only grant does not include package bytes;
that delegate also needs `content-cache` to serve assets. Owner recovery takes
priority over an active delegate. The delegate cannot sign a replacement world
manifest, accept edits, or take over presence/simulation authority.

An admitted browser may request an owner-signed peer asset grant from the
owner's `worldd` gateway with `peer-assets.grant.get`, supplying a serving
PeerID and bounded asset-ID list. The request is tied to the active presence
session and content capability. `worldd` accepts it only when the browser key
was proved during admission, all requested assets remain in the visitor's
current worldd selection, and the serving PeerID has an active owner-signed
`content-cache` grant. The `peer-assets.granted` reply carries the short-lived
owner-signed grant. The browser may also request `peer-assets.candidates.get`
for the same bounded list of currently selected asset IDs. The reply returns
at most four currently connected cache PeerIDs that have an active signed
`content-cache` grant and confirm every requested asset is locally verified.
The owner probes at most sixteen connected caches with a short timeout. The
reply omits a total-candidate count. Availability is not reserved, so a peer
may still go offline before transfer; the request sends no asset bytes. The
browser loader obtains a grant and uses the returned peer IDs to open a direct
WebRTC data channel through owner-side signaling. On that cache-targeted
session, the cache exposes
`peer-assets.challenge.get`, `peer-assets.authorize`, and
`peer-assets.asset.get`. Authorization consumes a fresh session challenge,
checks the owner's signed grant against the cache's local manifest, verifies
the bound browser-key signature, and then enforces the grant's asset, request,
byte, and expiry limits on each chunk. The owner gateway carries setup
signaling only; asset chunks travel on the direct data channel.

Portal adjacency is never a hosting grant. A neighbouring world/worldd may
replicate, cache or serve destination content only when that destination
owner's signed manifest names that exact worldd PeerID with explicit,
unexpired scopes. The existing grant names the node and `content-cache` or
`failover-authority`; the current schema does not yet express per-asset/state
scope, read-only versus interactive/write permission, storage or bandwidth
budgets, privacy class, or a revocation list. Until that signed grant schema
exists, only the currently implemented node scopes apply and there is no
self-appointed neighbour failover. A portal client viewing content through
the aperture is ordinary destination access under the destination's own
authorization; it grants no extra storage or serving rights to the source
world.

Any future neighbour replica must retain the destination owner's signed
manifest, content hashes, version and provenance. A delegated provider may
serve only the unchanged destination-signed content; there is no legacy
manifest adapter in the current pre-publication runtime. If an owner has old
source, the owner migrates that source and signs a new manifest. Delegated service must
be revocable and auditable, disclose stale/degraded state, enforce expiry and
privacy, and define cache freshness/invalidation. Interactive state needs
explicitly delegated write scope plus fencing and split-brain prevention; a
read-only failover cannot accept gameplay writes or claim owner authority.

Provider discovery currently orders an available owner first, active failover
delegates second, and cache providers third. PeerID is the stable tie-break
within each tier. The client can also accept up to eight explicit
`nodeId`/`gateway` pairs in invite order, then continue signed discovery and
recovery. This supports operator-curated URL order but does not encode an
owner-authored ranking in the signed manifest. It also does not associate
providers with neighboring world IDs or ensure that they are geographically or
topologically near.

The requested design is for an owner to designate neighboring worlds as
eligible replicas and publish an ordered preference list. A versioned signed
redundancy policy should bind each rank to the neighbor world ID and its
owner-approved hosting PeerID(s), per-asset/state and read/write scopes,
content revision/hash, expiry/revocation, resource budgets, privacy limits,
freshness/invalidation rules, and bounded failover conditions. Neighbor
ranking or a portal link must never grant hosting rights; explicit destination
owner authorization is required for every serving identity.
Clients and directory selection should honor that order after owner failure,
while still verifying the original owner's manifest and grants.

For full simulation continuity, every configured standby synchronously
replicates the authoritative mutable state needed to resume play: presence,
vehicle and object state, inventories, and other world simulation/event state.
An action becomes committed only when every configured standby acknowledges
it. This intentionally trades write availability for consistency: if a
standby cannot acknowledge, the update is not committed. If no eligible
provider can prove it has the latest committed state, visitors enter read-only
mode rather than continuing a divergent simulation.

One shared, heartbeat-driven, expiring authority lease selects the active
simulation server. Fencing epochs prevent a former owner or delegate from
continuing to accept writes after authority changes. When the owner returns,
it first synchronizes the latest committed state from the active authority,
then reclaims authority promptly with a higher fencing epoch; the transition
must not allow owner and delegate to simulate concurrently. Owner-defined
neighbor ranking selects which eligible, state-current standby takes over.

In read-only mode, visitors may move locally and traverse any signed portal
whose destination can be resolved and prepared. Their presence and gameplay
actions are not published or committed in the read-only world. On arrival, the
destination's own authority state determines whether normal play or read-only
traversal applies. This allows visitors to reach exits toward neighboring
worlds even while their current world lacks a safe writable authority.

This is not a blanket claim that the current system implements neighbor-ranked
redundancy. Current grants authorize provider nodes and current discovery
orders by role tier, with PeerID ties. The owner-configurable neighbor ranking
is missing. Also missing is failover of live presence, simulation state, or
write authority; the current leases only preserve bounded manifest authority,
and cached content can preserve package delivery. The ranked neighbor policy,
all-standby synchronous state replication, shared heartbeat lease, fencing,
owner resynchronization, and read-only portal traversal are future behavior.

## Current presence limits and checks

The presence protocol is `elsemesh.player-presence/4`; other protocol versions
are rejected. A pose includes monotonic per-session sequence, bounded
position/orientation, mode, avatar profile identity, appearance, optional
world-authored entry and avatar-option IDs, and optional vehicle type and
speed. The owner requires an entry-point ID when the signed manifest declares
entry points and an avatar-option ID when it declares avatar options. It
validates the selected IDs and palette against the signed manifest and keeps
that selection fixed for the presence session. Position is limited to ±100,000
m; yaw to ±1,000 radians; pitch to ±1.5 radians. Appearance is selected from
built-in male/female styles and four hex colors; no arbitrary URLs, shaders, or
executable code are accepted.

The owner holds at most 128 players per world. Existing records may update at
most once per 50 ms (20 Hz); stale/decreasing sequences fail. Records expire
after ten seconds without an accepted update. Browser publishing runs at 10 Hz
with one update request in flight. Closing a connection sends leave when
possible; TTL handles abrupt loss. These limits are process/world-local and do
not create an aggregate cap across a fleet of gateways or worlds.

World rules also require `maxVisitors` and horizontal `spawnRadius`.
The daemon applies the per-world visitor limit during the first presence update.
Invitation entry supplies a bounded, nearest-first `spawnCandidates` list in
that request; each feet position must be finite, within the signed radius, and
ordered by horizontal distance from the preferred spawn. Under the owner lock,
the daemon selects the first candidate that does not overlap another visitor,
or rejects admission if none is available. The browser derives candidates from
the signed world collision package and omits positions intersecting colliders.
This validates placement against honest clients and prevents concurrent player
overlap; presence remains client-reported and is not authoritative movement or
anti-cheat. Portal arrivals omit spawn candidates to preserve their mapped
pose, but still pass through the destination capacity check. Missing owner
admission or a full spawn area fails closed.

## World content delivery and live state

`worldd` is the world-aware content coordinator as well as the authority for
live world state. Its owner-signed manifest defines the available package,
asset identities, streaming bounds, priorities, and authorized providers. The
current browser uses that contract and its view to choose the next relevant
assets, then obtains bytes from the provider. When an owner signs an asset
reference with a `cdnURL`, the browser may fetch those immutable bytes directly
from the configured HTTPS host and verify the declared size and SHA-256. A CDN
reduces repeated asset-byte transfers through `worldd`; it does not select the
world, authorize a provider, replace the signed manifest, or carry live state.
If the CDN object is absent or invalid, the browser falls back to an authorized
world provider. World operators consent to treating published assets as
public-domain content for distribution; copyright-sensitive derived content is
out of scope.

Keep the ElseMesh engine and other reusable static application files on an
ordinary web host such as GitHub Pages. World content follows its configured
private, hybrid, or public static asset policy. Verified immutable content is
cached by SHA-256 identity and retained according to importance and browser
storage capacity; content updates produce new IDs. Private delivery gates new
downloads but cannot revoke bytes already delivered to a browser. Public
immutable assets may remain cached permanently. `worldd` and its provider
choose or expose the content available to the browser, while the browser
fetches the particular visible or nearby assets it needs.
For dynamic-region OPFS, private and non-public hybrid entries are protected
from app-driven pressure eviction for their first 24 hours and have a
30-day maximum age, defaulting to that full month. Entries backed by an
explicitly published immutable CDN asset have no age expiry; browser quota
pressure can still evict them after the same 24-hour protection. SHA-256 asset
IDs and provider cache revisions make updated content a new cache identity.
Changing presence, doors, vehicles, and other shared simulation state continue
over the world data connection to the authoritative `worldd`.

The world rule `avatarComplexity` is validated within 1–100,000 triangles and
is passed to the browser remote-avatar loader, which selects available meshes
under the cap and falls back to a simple avatar. It is not checked against
client-provided geometry because clients do not send geometry. It does not
limit the number of render instances beyond the 128-record server ceiling and
does not sum avatar costs into an owner-enforced aggregate budget.

Vehicle pose is accepted only for the bundled boat/deck modes, only when the
signed world enables `vehiclePolicy`, includes a compatible
`elsemesh.downeast-boat/1` component and supplies valid maximum speed and
combined complexity limits. The server uses the fixed 46,845-triangle boat
contract and checks `avatarComplexity + boat triangles` against the signed
maximum. The browser additionally checks destination policy before a portal
crossing and applies the speed cap. This validates presence claims; it does not
make boat physics authoritative. Presence carries the stable `avatarProfileId`
derived from the validated appearance style. Vehicle modes carry the stable
component `vehicleType`. Signed `avatarPolicy.allowedProfiles` can restrict
which profile IDs may enter, and `vehiclePolicy.allowedCombinations` can
restrict exact avatar/vehicle pairs. The owner repeats these checks during
presence admission, and the browser applies them before showing a portal view
or completing handoff. The current runtime implements only the two stock
avatar profiles and `elsemesh.downeast-boat/1`; other IDs cannot be selected or
simulated until a world package and engine runtime register them.

Other bounded inputs include 128 KiB WebSocket messages, WebRTC session and
in-flight RPC ceilings, bounded package/asset declarations, manifest entity
counts, and bounded asset streaming concurrency. Refer to
[direct WebRTC](browser-direct-webrtc.md), [world authoring](world-authoring.md),
and [player presence](player-presence.md) for the implementation-specific
details.

## Portal handover sequence in the client

1. Select the signed route matching the side of the portal plane. Front and
   optional back routes have distinct destination records; the back requires
   `elsemesh.portal-two-sided/1`.
2. Ask the active source presence session for an owner-signed, short-lived
   admission grant bound to the exact route and browser key. Resolve the
   destination by world ID (or validate the pinned provider), prove possession
   of that same key to the destination, and present the grant before fetching
   its owner-signed manifest or assets. The destination checks its reciprocal
   signed route and the pinned source-owner PeerID. A reused source-world
   gateway is only a route/discovery service unless it is also authorized to
   serve the destination world. Abort preparation if the portal is no longer
   selected. Missing or mismatched agreement means no preview and no crossing.
3. Render a read-only view of the destination when requested and prepared. Do
   not start destination presence while the visitor is only looking through it.
4. Hold the player at the source threshold until destination content is ready.
   For a boat, check destination opt-in, component/berth compatibility, and
   combined complexity; hold at the threshold if any check fails.
5. Map position, velocity, yaw, and pitch through source entry and destination
   exit frames. `scaleRatio` is destination units per source unit (default `1`);
   apply it to offsets from the entry frame and linear velocity. Rotate
   orientation and angular velocity without scaling. The ratio must be
   positive, finite, and have a finite reciprocal; mapped positions must remain
   within the existing world-presence bounds. Author the reciprocal on a
   complementary route. The destination's own avatar/vehicle profiles define
   body dimensions and movement limits after arrival. For a supported boat
   transfer, map boat pose and linear momentum by the ratio, preserve angular
   velocity magnitude, and apply the destination speed limit.
6. Deactivate source hosted simulation/resources, switch active world root,
   collision set, connector, and signed movement rules; activate destination
   world and presence session, append lower priority content, and close the
   source connector. The URL/history is updated for the destination.

## Readiness contracts and portal light bridges

Signed world experience metadata may declare a readiness contract containing
bootstrap assets/components, the minimum visible set, required collision,
spawn, lighting, and simulation state, and per-portal view and crossing
requirements. The client should release the loading screen after that contract
is satisfied, then stream nearby and background content according to view,
distance, bandwidth, and cancellation priority. Remote launches should
initialize shared engine services without constructing the full built-in
Example Island first.

Portal lighting is not a separately published portal-side record. It is a
dynamic result of the destination scene currently available to the client. As
the visitor approaches, prioritize structures, surfaces, textures, lights, and
other objects nearest to and visible through the aperture, using progressive
arrival similar to Second Life. Bootstrap the destination's global environment
and dominant light sources too: a distant sun, sky, or emissive object can
illuminate the doorway without appearing through the aperture. Render a
portal view from the destination data currently available, then refine its
lighting as higher-priority destination data arrives. Apply the contribution only in a
portal-local volume and cap its cost and intensity. When the scene is
incomplete, use provisional or neutral lighting rather than presenting it as
final. Full cross-world shadow maps and global-illumination transfer are
deferred.

The handover is intentionally client-coordinated rather than an atomic
two-owner transaction. The client starts destination presence and sends a
best-effort source leave; the source expires silent sessions with its own
timeout. A shorter portal-adjacent timeout could improve cleanup, but merely
standing near a portal is not proof of departure. Neither a signed
source/destination commit receipt nor a frozen source pending remote
acknowledgement is required. Persistent inventories, scores, ownership and
gameplay state do not travel through portals: they are **world-local**.
A stable visitor identity is separately desired to restore a given world's
own saved records on return. See
[visitor identity and world-local state](visitor-identity-and-world-state.md).

The desired read-only failover path uses the last verified, fully acknowledged
world state as a static baseline. The visitor's avatar may move locally and
cross a signed portal after its destination is resolved and prepared, but the
read-only world does not publish that avatar's presence or accept gameplay
mutations. Each destination independently determines whether the visitor can
join writable simulation or remains in read-only traversal mode. This fallback
does not claim that presence or gameplay state has transferred.

## Desired policy extension: moderation and personal view

The desired model needs explicit separation between **admission**, **sharing**,
and **presentation**:

1. **Admission policy (owner enforced):** signed limits for population,
   per-avatar complexity, aggregate participant/triangle budget, allowed
   entity kinds, per-vehicle limits, carried-object count/complexity/bytes, and
   request/connection budgets. The owner must reject new sessions or updates
   before allocating unbounded state. A user override cannot change this layer.
2. **Sharing/moderation policy (owner default):** a signed allowlist/catalog of
   approved avatar and object definitions, plus rules for the normal visibility
   of approved content. Unapproved content is not broadcast by default;
   only the content creator/controller can share it directly, and only to
   visitors who opt in. References must be content hashes and versioned data
   contracts, never executable scripts or arbitrary URLs.
3. **Personal presentation preference (visitor local):** each visitor may
   choose to render compatible content that its creator/controller shares
   directly with them, even if it is outside the owner's default moderation
   list. Only opted-in viewers receive the unapproved content. The preference
   is local and per-world. It does not publish a policy change, increase
   admission limits, permit unauthorized downloads, or alter what other
   visitors see.
4. **Direct sharing:** share content directly from the person who created or
   controls it, after recipient opt-in. Use bounded data channels, size/rate
   limits, content type allowlists, hash verification, and short-lived routing.
   Do not use direct sharing to relay world writes or evade owner-side session
   and network quotas. A visitor can disable direct sharing.

Gameplay-affecting carried objects require world-server authority. A visitor's
direct presentation sharing does not grant an object write, ownership, or
simulation right; object state that changes the shared world must be validated
and committed by its authoritative world server.

Protocol extension should version these settings in the signed manifest and
define whether moderation applies to the sender, receiver, or public world
state. The current protocol has no moderation fields, object-sharing messages,
visitor override signal, direct client-to-client negotiation, or owner-configured
population cap. Do not imply these features exist until a versioned contract,
server enforcement, client controls, and tests land together.

## DoS hardening requirements for future versions

- Make the player cap owner-configurable but clamp it to an implementation
  maximum; enforce it atomically at the owner across all ingress transports.
- Add per-IP/peer/account handshake and failed-auth throttles, bounded pending
  sessions, global and per-world RPC budgets, connection idle timeouts, and
  bounded response sizes. Avoid trusting IP alone for identity.
- Set aggregate budgets: maximum active avatars, total avatar triangles, total
  vehicle/object complexity, carried entity count, and per-session bytes. Check
  admission before generating snapshots or allocating/rendering content.
- Bound each snapshot by count and serialized bytes. Paginate or spatially
  filter if higher population limits are later supported.
- Treat claimed client complexity as advisory. Only allow server-known,
  content-addressed definitions with measured metadata or server-side
  simulation rules; do not accept client-supplied complexity claims as proof.
- Define overload behavior (reject new join, shed stale/low-priority updates,
  or reduce snapshot detail) and make it deterministic and observable without
  logging credentials or private payloads.
- Test exhaustion and recovery on every gateway and owner path, including
  simultaneous joins through distinct gateways and cache-provider rejection.
