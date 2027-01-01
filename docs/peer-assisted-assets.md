# Peer-assisted immutable asset delivery

## Goal and boundary

Use already cached immutable assets from peers to reduce downloads from the
owner `worldd`, a gateway, or a CDN. `worldd` remains authoritative for visitor
admission, world and portal transitions, asset selection, and selection
priority. Peer availability is an optional source for an asset that `worldd`
has already selected for the visitor. A peer must not choose the world, reveal
an unselected asset inventory, or grant access to a world.

There are two peer roles. Authorized `worldd` cache nodes already synchronize
owner-declared assets over libp2p and can be listed as provider candidates.
An admitted browser may optionally seed selected, verified asset bytes into an
owner-authorized daemon cache. Browsers do not advertise or serve to other
browsers; there is no browser-to-browser tracker or global peer index.

Asset identity remains the existing `sha256:<digest>` plus declared byte
length. The receiver verifies the complete assembled asset against both values
before it enters the persistent browser cache or is passed to a decoder. A
peer's claim, signature, cache index, or transport success is never proof that
the bytes are correct.

## Delivery policy

The world manifest's private, hybrid, or public static-asset policy controls
peer delivery too:

- **Private:** both peers need current authorization for this WorldID. The
  serving peer may offer only the asset IDs selected for the requesting
  visitor. New grants stop when the visitor's admission is revoked. For a
  bearer invite claim linked to an identity, the owner sends revocation IDs to
  each cache that holds a grant; the cache rejects grant replay and closes a
  matching active transfer. A disconnected cache can keep an already-issued
  grant until its short expiry.
- **Hybrid:** assets explicitly marked for public distribution may be served
  without an admission grant. All other assets use the private rule.
- **Public:** static assets may be served to any requester. Manifests, player
  admission, spatial selection, portal decisions, and live state remain
  controlled by `worldd`.

An operator's choice to publish content applies equally to CDN and peer
copies. The peer protocol does not create a separate content classification.

## Discovery and request flow

1. The browser connects to the world using the normal transport order: the
   invite's direct ElseMesh ZeroTier locator first, then public gateway and
   other available routes. It completes normal invite or portal admission
   before requesting any private asset.
2. `worldd` sends only the selected entry/current-view asset IDs and bounded
   upcoming assets chosen from player location, nearby portals, importance,
   and cache capacity. It does not send provider-wide inventories, total
   region counts, or peer candidate totals to the browser.
3. If both the browser sharing toggle and the owner's `worldd
   --allow-visitor-cache-uploads` option are enabled, the browser may seed
   verified bytes for the current selection to up to four manifest-authorized
   cache nodes, stopping after the first successful cache. Upload is direct
   WebRTC and only runs while the page is visible and the connection is not
   reported as metered or slow. The daemon issues a short owner-signed upload
   grant bound to the browser key, WorldID, manifest, selected asset IDs,
   target cache node, and admission expiry. No inventory or address is
   advertised to other browsers.
4. When a selected asset is missing locally, the browser asks `worldd` for a
   suitable active peer. `worldd` returns a small bounded candidate list and
   a transfer grant, or reports no peer. The peer connection uses direct
   browser WebRTC data channels with existing world signaling. The rendezvous
   carries setup only; it never relays asset bytes.
5. The receiver requests bounded chunks by SHA-256 asset ID and byte range.
   It may resume a partial transfer, but only a complete verified asset can
   enter the reusable cache. Cancel stale predicted transfers when the
   visitor moves or a higher-priority current-view asset needs the bandwidth
   or cache space.
6. If no peer is available or direct ICE fails, try the next source allowed
   by the world policy: an opted-in CDN, an authorized direct world provider,
   an approved `world-data` gateway, or another valid provider route. A
   control-only gateway never becomes an asset relay. Do not add TURN or
   another paid relay as a hidden fallback.

Peer asset delivery is a data source after admission; it must not change the
invite's ZeroTier-first connection-attempt order.

## Existing daemon cache peers

Owner-authorized `worldd` nodes can use an owner-signed `content-cache` grant
to synchronize immutable assets from the owner over libp2p. The cache node
checks the owner-signed manifest, transfers bounded 192 KiB chunks, verifies
the declared byte count and SHA-256 digest before installing each asset, and
syncs the owner's signed role-revocation state. The directory can include
authorized cache peers in provider results, and browser provider recovery can
try another signed provider after the selected one fails.

This gives an operator-controlled daemon cache path without using a public
CDN. Visitor seeding is separately opt-in and does not create a global peer
index.
Provider discovery alone does not grant browser access. To support a private
browser invite, the owner `worldd` can exchange a current admitted presence
capability for a short-lived owner-signed peer grant over its gateway. It issues
the grant only for assets in that visitor's current selection, a browser key
proved during admission, and a peer authorized by the signed manifest. This
gives a cache peer independently verifiable admission scope. An admitted
browser can ask its owner gateway
for a bounded list of currently connected, manifest-authorized cache peer IDs.
The list is limited to four and scoped to asset IDs in the visitor's current
selection; it contains no provider inventory or candidate total. The owner
probes at most sixteen connected cache peers in parallel with a short timeout;
each cache answers only for the exact requested IDs and reports which it can
open from its locally verified asset store. A positive result is a short-lived
availability snapshot rather than a reservation, so transfer still falls back
if the cache goes offline or loses an asset. The browser connector has a request path
that requires current admission and selected assets, then verifies the owner
signature, WorldID, requester-key fingerprint, serving-peer authorization,
asset scope, byte/request bounds, and expiry before returning the grant to a
peer-transfer caller. Both the standard asset loader and the dynamic-region
loader now request candidates and grants, open a direct WebRTC session to a
cache `worldd`, prove the bound browser key against a fresh challenge, download
bounded chunks, and verify complete assets before caching them. Cache peers
enforce each grant's byte/request budget across resumed WebRTC sessions. The
local gateway integration exercises cache-node synchronization and owner-served
browser asset delivery. The 2026-12-28 headless Chromium gateway test also
completed a real browser-to-cache WebRTC transfer, rejected a tampered chunk,
and recovered through the authorized owner. This proves the protocol path in
an isolated fixture; it does not verify a transfer across independent networks
or on Flip7.

## Authorization and revocation

The current `contentCapability` is an opaque bearer value backed by
worldd-local state, so another browser cannot independently verify it. The
owner `worldd` can issue a short-lived signed grant for an admitted browser.
The grant binds the WorldID, manifest digest, requester browser-key
fingerprint, selected asset IDs, transfer direction, serving peer identity,
transfer limits, and expiry. The requester must still prove possession of its
non-extractable browser key when opening the peer channel. The cache's WebRTC
session issues a fresh challenge; the browser signs the direction, world,
manifest digest, serving peer, grant times, requester fingerprint, challenge
ID, and nonce. The cache verifies the owner signature and grant against its
locally stored owner-signed manifest, checks the proof against the grant's
browser-key fingerprint, and rejects another world, another requester key, an
unlisted asset, an expired grant, or requests beyond the grant's byte and
count budgets. The cache daemon accounts those budgets across all WebRTC
sessions presenting the same signed grant, so reopening a peer connection
cannot reset its limits. Expired usage records are pruned as new chunks are
authorized.

For visitor uploads, `worldd` issues the grant only after checking the
operator opt-in, current admission, proved browser key, current selection, and
an active non-owner `content-cache` grant. The browser uploads chunks of at
most 192 KiB. The cache accepts them only in order into a mode-0600 staging
file, then verifies the complete declared length and SHA-256 before importing
the asset into its normal content store. Incomplete files are removed when
the WebRTC session closes, and stale upload staging files are removed at
startup. The browser defaults to off, can disable sharing at any time, and
aborts an upload when the asset leaves the current selection, a selected
asset download takes priority, or the page becomes hidden.

Keep grants short enough to bound revocation delay and never outlive the
underlying invite, portal, or identity authorization. When an unlinked bearer
claim is linked to an identity, the owner groups its active upload grant IDs by
cache and sends authenticated revocation messages over libp2p. The cache stores
bounded revocation tombstones, rejects those grants on new sessions, and closes
matching active WebRTC uploads. Failed delivery is logged; disconnected caches
fall back to grant expiry. The revocation state is in memory, so a cache restart
also falls back to the remaining grant lifetime. Visitor upload grants have a
two-minute maximum lifetime and are shortened to the admission and cache
authorization expiry. The capability expiry is independent of the
presence-refresh deadline: a heartbeat may renew the session more frequently
without shortening a still-valid invite or the grants derived from its content
capability. Keep these timestamps distinct in presence responses.
An accepted portal handoff becomes a destination-local admission. Disabling
the source portal blocks future handoffs but does not revoke a destination
session that already accepted one. Destination-local revocation can stop new
upload grants and notify cache daemons; an already-issued grant still has the
offline/restart expiry boundary above. Publicly published hybrid/public assets
follow their explicit distribution policy and do not depend on private grants.

## Resource and privacy limits

- Browser upload is off by default and requires both visitor and world-operator
  opt-in. The control is available in both WebGPU and WebGL UI. Disabling it
  aborts current transfers without affecting downloads.
- Bound uploads to eight selected assets, 64 MiB total across target caches per
  live presence, two distinct cache targets per asset, four active uploads per
  cache daemon, 192 KiB chunks, and one upload at a time per browser connector.
  Pause on backgrounding and skip Data Saver, cellular, and slow 2G when the
  browser exposes those signals.
- Bound cache-side replay accounting to 4,096 live grant records. Once the
  table is full, reject a new unique grant until expired records are pruned;
  already-accounted grants retain their remaining byte and request budgets.
- Bound cache-side upload-revocation tombstones to 4,096 IDs and retain each
  only slightly beyond the maximum grant lifetime. If the table fills, fail
  closed by invalidating all upload grants issued through the current time and
  closing their active sessions; this briefly pauses otherwise valid uploads.
- Share only verified cached bytes. Never expose local files, cookies,
  account tokens, invite tickets, browser storage, arbitrary URLs, or an
  unrestricted cache index to another peer.
- Do not use browser-reported addresses or peer IDs as authorization. Bind
  each transfer to a fresh server grant and browser-key proof.
- Use content hashes to verify bytes, but do not assume a digest conceals
  whether a known asset is present. `worldd` should send only the IDs needed
  for the current selection.
- Preserve existing browser cache priority and retention rules. Peer data
  must not evict higher-priority current-view or nearby-portal data merely
  because it arrived sooner.
- Keep peer byte counts and failures in the existing bounded connection-path
  diagnostics without exposing raw network addresses, account identities,
  asset inventories, or invite values.

## Implementation gates

1. **100% done:** define, test, and issue owner-signed peer grants through
   admitted `worldd` gateway requests, bound to active asset selection and
   serving-peer authorization.
2. **100% done:** let an admitted browser request a grant for selected assets
   and validate the owner signature, requester key, serving peer, scope, and
   transfer bounds before handing it to a peer-transfer implementation.
3. **100% done:** return up to four currently connected, manifest-authorized
   cache peer IDs for requested selected assets through the per-world
   admission path. The owner probes a bounded set of connected caches for the
   exact selected IDs and returns only peers that confirm all requested bytes
   are locally verified. Do not introduce a global peer index.
4. **100% done:** the cache `worldd` accepts a direct WebRTC session challenge,
   owner-signed grant plus fresh browser-key proof, and bounded grant-scoped
   byte-range requests without routing asset bytes through the owner. The
   browser opens that session, consumes chunks, and verifies complete assets
   before inserting them into its cache; stale requests abort with the active
   asset download.
5. **98% done:** test wrong-world/manifest, wrong-key, unselected-asset,
   expired-grant, cache-authorization, aggregate byte/request budget, replay
   table capacity, expired-record pruning, and a successful browser-key-bound
   cache transfer. Headless Chromium also rejects one altered cache-peer chunk
   and recovers through the authorized owner. Visitor uploads now have
   direction-bound grants, operator/browser opt-ins, byte/asset/target/concurrency
   limits, visible-page and selection cancellation, and verified cache import.
   Headless Chromium verifies default-off behavior and a successful opted-in
   browser-to-cache upload. Unit and libp2p integration tests verify bearer
   claim revocation, active-session closure, and replay rejection. Remaining:
   cross-world ejection after a handoff, which would need a separate explicit
   revocation protocol and is outside the current portal model.
6. **85% done:** the headless Chromium fixture measures source and payload
  bytes for a cold browser with a warm cache peer, a tampered peer response,
  an advertised peer whose WebRTC negotiation fails, and no online cache
  peer. It verifies worldd fallback for peer unavailability and negotiation
  failure. A further case injects `connectionState=failed` after the peer
  answer and before its data channel is used; it records zero peer bytes and
  verifies that the owner supplies the full asset. With a hybrid manifest,
  another case verifies CDN-first delivery with zero worldd or peer asset
  bytes, then makes the CDN unavailable and confirms that a failed peer ICE
  setup falls back to the full owner asset. These are local simulated failure
  cases, not real ICE/NAT or public CDN tests. Remaining: measure delivery over
  independent networks.
7. **40% done:** peer-delivered bytes enter the same importance-ranked browser
   caches as CDN and worldd bytes, and focused tests confirm that visible
   selection promotes the downloaded asset. Remaining: verify complete invite
   flows on browsers both on and off the shared ElseMesh ZeroTier network.

The `elsemesh.peer-asset-grant/1` document is signed by the world owner and
binds the signed manifest payload digest, requester browser-key fingerprint,
authorized serving peer, and a sorted bounded list of selected SHA-256 asset
IDs. It declares the selected bytes and 192 KiB chunk-request limits. Its
two-minute maximum lifetime is shortened further by either the visitor's
admission expiry or the serving peer's `content-cache` grant expiry. Focused
tests cover the grant bindings and the gateway's admission, current-selection,
browser-key, and cache-peer checks. `go test ./worldd -count=1` passes. The
headless Chromium `test:world-gateway` integration also passes: an invitee
requests the selected asset, proves its browser key to the authorized cache
peer, verifies the returned asset, and records zero asset bytes from the owner
`worldd`. A second browser run alters a cache-peer chunk, confirms rejection by
the asset hash check, and recovers the full asset through the authorized owner
with zero accepted peer bytes. This is an isolated same-host integration
fixture, not an independent Internet or Flip7 run.

Implementation is **96% done**. The daemon-to-daemon `content-cache` path,
owner-signed hosting grant, provider discovery, and digest-verified cache
installation exist. Focused integration coverage confirms an authorized cache
node can synchronize an owner's signed asset over libp2p. The owner `worldd`
also issues a two-minute maximum grant through the admitted gateway, scoped to
selected assets and an authorized serving peer. The browser can request and
validate that grant against its current admission, browser key, world, peer,
and selected assets. Candidate discovery uses the owner daemon's active
libp2p connections and signed cache-host grants, then probes each candidate
for the exact selected assets and returns only confirmed local copies.
The browser asset loader now queries candidates, obtains a scoped grant from
the owner, opens a direct WebRTC channel to a cache peer through owner-side
signaling, proves its browser key, downloads bounded chunks, and verifies the
assembled SHA-256 before caching. Focused Go tests also verify that byte/request
budgets are shared across resumed sessions, that the live replay table is
capped, and that expired records are pruned before new grants are admitted.
The dynamic-region `LocalRegionConnector`
uses the same owner transport for manifest-selected immutable assets and keeps
its normal CDN and authorized-provider paths as fallback. The isolated
headless Chromium e2e verifies the browser-to-cache path through a real WebRTC
connection, rejects a tampered chunk, and confirms authorized owner fallback.
It also confirms an empty peer candidate list produces zero peer bytes and a
complete authorized-owner download, and injects `connectionState=failed` after
the peer answer to verify zero peer bytes and full owner fallback. This is a
simulated post-answer ICE failure; natural ICE/NAT failures and measurements
across independent networks remain unverified. Visitor uploads use a separate
direction-bound owner grant and a cache-side staging/import path. Focused Go
tests cover grant bounds, admission/selection checks, upload hash verification,
per-presence byte/asset/target budgets, and crash-left staging-file cleanup.
The browser e2e verifies opted-in WebRTC seeding and default-off behavior. A
libp2p integration verifies that linking a bearer claim notifies its cache,
closes a matching active upload, and blocks replay. Portal-admission revocation
propagation remains open.
