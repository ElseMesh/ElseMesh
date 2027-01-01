# Invite link verification notes

This document records dated implementation and runtime observations for the
invite-link work. These are point-in-time results, not current-state guarantees;
rerun checks before relying on live service or device state.

On 2026-12-29, Flip7 was unavailable from this host: `adb devices -l` listed
no devices, direct SSH to its Termux port returned `No route to host`, and the
configured SSH proxy could not complete its connection. No network settings
were changed and no browser or virtual-display session was started. The
Flip7 invite, direct ZeroTier browser, and scene-rendering checks remain open.

## Gateway exposure and service checks

On 2026-12-24, the supervised friend-invite gateway returned health 200 and a
fresh 24-hour player-5 invite was generated for the pending Flip7 check. The
invite secret is intentionally not recorded here. The Quick Tunnel is used
only as the gateway transport; no Cloudflare CDN storage or asset publication
was used. An attempted read-only Flip7 route check failed because its SSH
handshake failed and its configured ADB device was absent, so Flip7 loading
and Pi3-routed egress still require device-side verification.

On 2026-12-24, the already-configured Tailscale Funnel also proxied to the
loopback `worldd` gateway. Read-only requests from Pi3 returned 200 for
`/healthz` and 401 for an unauthenticated manifest request. This verifies the
public Funnel route reaches `worldd` from another host and preserves admission
gating; it does not verify an invited browser session or Flip7 routing. No
world assets were published to a CDN.

On 2026-12-24, the live ElseMesh app and the active supervised world gateway
both responded successfully. A fresh 24-hour bearer invite was generated for
the next unassigned player. Local ticket validation confirmed the 47-byte
format, fragment-only bearer placement, and public gateway route. A live fetch
of the gateway's signed node record verified its signature and matched the
ticket's owner pin, WorldID, and gateway URL. This invite contains no private
ZeroTier locator because the active `worldd` HTTP listener is bound to
loopback; it exercises the public gateway route, not a direct ZeroTier TCP
listener. Flip7 browser loading and its Pi3-routed egress remain unverified.

A follow-up 24-hour test invite includes the two-byte `172.22.0.0/16` private
IPv4 suffix and two-byte `worldd` TCP port in the ticket, plus the public
gateway fallback. Its signed node-record preflight verified the signature,
owner pin, WorldID, public gateway, and matching private gateway. The ticket
remains 47 bytes and contains no ZeroTier network ID or NodeID. Flip7 has not
yet exercised the direct path or public fallback.

On 2026-12-24, Pi3's route lookup for the private gateway selected Wi-Fi rather
than its ZeroTier interface, which was down; a bounded private `/healthz`
request timed out. A separate `/healthz` request from Pi3 through the public
Quick Tunnel returned 200. This verifies the public fallback from Pi3 only,
not the Flip7 egress route or direct private path.

On 2026-12-28, Pi3 was still joined to the shared ElseMesh ZeroTier network
and ZeroTier reported the network `OK` with its assigned `172.22.0.0/16`
address, but the Linux TAP interface was administratively down. That left no
overlay route, so the private gateway address was sent toward Wi-Fi. Bringing
the existing TAP interface up restored the connected overlay route. From Pi3,
the route lookup then selected that interface and direct HTTP requests to the
private `worldd` gateway returned 200 for `/healthz` and
`/.well-known/elsemesh/node`. The ZeroTier service remained active throughout;
this was an interface-state issue, not a missing network authorization or
resolver failure. This confirms Pi3's direct private route is working now;
recheck after a reboot before treating interface recovery as persistent.

Also on 2026-12-28, Rethink on Flip7 showed its remembered Modest Henry network
disabled. The network was enabled without disabling the existing management
overlay. Rethink then reported Modest Henry `OK`, with its IPv4 default route
via Pi3. Pi3 has IPv4 forwarding enabled and an SNAT rule for the Modest Henry
subnet on its internet interface. A public-IP probe from Pi3 succeeded, but
Flip7's public egress was not independently observed. After the route change,
host ADB shell commands timed out. A temporary SSH-forwarded ADB attempt via
Pi3 failed, and bounded TCP probes from Pi3 to Flip7's ADB port failed on both
the management and Modest Henry addresses. The headless scrcpy client also
could not push its server. No browser invite was opened and no phone display
was used. The configured route and Pi3 forwarding are verified; public egress
and invite redemption remain open checks.

At 2026-12-28 16:06 UTC, a fresh 24-hour Player 6 test invite was created
with the current private ZeroTier locator and Tailscale Funnel fallback. The
invite store confirmed it active and unrevoked at the time of the check.
Its bearer URL was provided directly to the user and is not recorded here.
This is for the Flip7 Modest Henry public-fallback test; it does not exercise
direct access from the shared ElseMesh ZeroTier network.

On 2026-12-28, Flip7 was switched from Modest Henry to the shared ElseMesh
ZeroTier network while retaining its separate SSH management network. ZeroTier
reported ElseMesh `OK` with an assigned private IPv4 address. A host-level
request from Flip7 to the ZeroTier worldd gateway's `/healthz` returned HTTP
200, confirming that the direct overlay route works from the device. Chrome
opened the existing invite on a fresh isolated virtual display, but stopped at
7% and reported that Local Network access was turned off in Android settings.
The browser did not reach world rendering. This separates a working Flip7
host-level ZeroTier route from the still-blocked browser permission path; it is
not a graphics result and did not route through Pi3.

At the same check, HTTPS probes from the host to the invite's public Tailscale
Funnel returned HTTP 200 for `/healthz` and the signed node-record endpoint.
This verifies that the public fallback was reachable from the host at that
time; it does not prove Flip7 reached that fallback, completed invite
admission, or rendered the world.

A later isolated Flip7 Chrome run still stopped at 7% with a connection error
and no rendered world, despite Flip7's host-level HTTP 200 responses from both
the ZeroTier worldd health endpoint and public Funnel health/node endpoints.
The exact browser failure stage was not captured, so this does not establish
whether the public fallback was attempted or whether it failed during invite
admission. Chrome's Android Local Network permission remained off.

On 2026-12-28, after syncing the committed source to the external build tree,
`node test/world-directory.mjs` passed its signed-provider and private-route
fallback checks. `node test/world-gateway-e2e.mjs` passed the local headless
Chromium integration for signed resolver lookup, invite admission, asset
delivery, tampered peer-chunk rejection, and authorized-provider recovery.
Those tests use local fixtures and do not verify the live Flip7 invite or
rendering.

Also on 2026-12-28, local CDN checks passed for `test/world-asset-cdn.mjs`,
`test/world-provider-cdn-export.mjs`, `test/world-cdn-publisher.mjs`, and
`test/world-asset-cdn-browser.mjs`. They cover digest-addressed URLs, provider
revision pinning, verified local publication output, browser hash validation,
shared CacheStorage reuse, and priority retention. The publisher test used a
fake Wrangler executable; there was no remote publication or Cloudflare
credential access. Live first-visit delivery from an operator-controlled
static host remains unverified.

Also on 2026-12-28, `test/world-launcher.mjs`, `test/world-streaming.mjs`,
`test/world-portals.mjs`, and `test/world-identity.mjs` passed. These cover
ticket encoding and retry retention, invite admission and expiry, portal
crossing, and stable world identity. The streaming test injected a WebTransport
reset and recovered through the WebSocket gateway.

On 2026-12-24, the `worldd` expiry maintainer was covered by a regression test
that runs its startup cleanup against an expired invite, an expired unbound
claim, and an expired identity-linked claim. The first two were removed from
`invites.json`; the identity-linked claim remained. Focused invite lifecycle
tests passed in the external build tree.

On 2026-12-24, unauthenticated probes found `worldd`, `accountd`, the region
provider, and cloudflared's metrics listener bound to loopback. The supervised
public Quick Tunnel forwarded to the `worldd` gateway, not directly to
`accountd`. The pre-admission node record returned route identity but no
manifest. Public health returned 200; manifest and fake asset requests returned
401; invalid lookup returned 400; provider configuration returned public client
settings; `/api/me` returned 401; and an allowed-origin account challenge
returned 200. A Pi3 `/api/provider-config` check showed Google, Facebook, and
Telegram client IDs without secret fields; this did not verify provider sign-in.
Direct HTTP `/v1/` provider routes were not registered when a public gateway,
directory, or ZeroTier route was configured. The provider's loopback descriptor
returned 200 while public `worldd` `/v1/descriptor` returned 404, leaving
dynamic-region data on the authenticated gateway path. Local `GET
/api/world/proposals` returned 405; public requests to that route timed out or
reset once through the Quick Tunnel. The deployed `worldd` revision `4c256318`
returned 401 for unauthenticated manifest and fake-asset requests locally and
through the public tunnel. This was an application-gateway review, not a full
audit of unrelated host services.

A follow-up found Tailscale Funnel forwarding only `/` to
`http://127.0.0.1:45465`. Pi3 probes returned 200 for health and node record,
401 for manifest, fake asset, and `/api/me`, 404 for role revocations, 200 for
provider configuration, 400 for malformed lookup IDs, and 405 for GET proposals.
A syntactically valid but unknown WorldID returned 200 with no providers. The
host socket table showed wildcard TCP listeners on ports 3127–3130, 9935, and
9993, plus UDP on 9935. Bounded TCP checks from Pi3 to the host's public egress
address did not connect to those TCP ports; this covers only that path and time,
not UDP or other networks. Process ownership was unavailable through the
checked `ss`/`lsof` view, and the live nftables ruleset could not be read without
a sudo password. The purpose of those listeners and current firewall state
therefore remained unverified.

An audit found that an admitted browser could fetch the complete signed
role-revocation document, which may contain stable account-key fingerprints and
is not needed by the browser. Source revision `b64c2887` removed the public HTTP
read; `worldd` node synchronization remains on authenticated libp2p. The
default `worldd` build was installed and the supervised service restarted. The
installed `worldd` and `libzt.so` matched the build. Local probes returned
health 200, manifest 401, and role-revocation GET 404; Pi3 observed the same
statuses through Tailscale Funnel and Cloudflare Quick Tunnel. The focused Go
test was updated but not run. This closed the browser read exposure at that
revision, not the broader host firewall and unrelated-service audit.

## Rate-limit and proposal checks

A public Funnel probe showed that changing client-supplied `X-Forwarded-For`
values created fresh rate-limit identities for loopback-proxied requests: 59 of
61 invalid lookup requests returned 400, none returned 429, and two timed out.
Revision `e783f2ee` made `worldd` and `accountd` ignore forwarding headers when
their socket peer is loopback and use bounded aggregate proxy buckets instead;
direct socket peers retain per-IP limits. Focused regression tests passed in
the external build tree. After installation, a 601-request local gateway probe
with distinct spoofed forwarding addresses returned 578 invalid-WorldID 400
responses and 23 rate-limit 429 responses; earlier requests had already
consumed part of the shared minute window. Pi3 observed expected unauthenticated
Funnel statuses, but a 601-attempt public threshold probe was inconclusive due
to 502 responses, client URL errors, and timeouts. Direct TCP probes from Pi3 to
the host's public address timed out on ports 22, 80, 443, 5900, 12345,
3127–3130, 9935, 9993, 41641, 37126, 45465, 39102, and 42901. This is evidence
for that path and time only; UDP and other networks were not covered.

Source review found that owner proposal intake read up to 16 MiB per request
before checking the account signature and had no request-rate limit. Revision
`07657173` added a six-submission-per-minute cap before reading each proposal
body; direct peers are keyed by socket address and loopback proxies share the
aggregate key. Focused proposal and gateway tests passed from the external build
tree. After installation, seven POSTs from Pi3 through Tailscale Funnel with
distinct spoofed `X-Forwarded-For` values returned six invalid-submission 403
responses followed by 429, confirming the cap runs before body validation and
the header cannot bypass it.

## Browser and transport checks

On 2026-12-14, a public-only Chromium client on Pi3 established WSS through
Tailscale Funnel and direct ICE/WebRTC without ZeroTier, passed the visitor
challenge and invite admission, fetched the signed manifest and dynamic-region
responses, and received a presence acknowledgement. This did not verify a
human-operated phone, provider sign-in, a complete scene, or ZeroTier-origin
identity binding.

On 2026-12-23, Flip7's ZeroTier route report showed its default IPv4 route
through Pi3; a read-only public-egress check returned the same address from
Flip7 and Pi3. This verified the configured egress route, but
not invite loading in a browser. An isolated scrcpy run failed while pushing
its server over ADB, before a virtual display was created. ADB later
reconnected, but Flip7 reported 2% battery and no active charger, so another
browser attempt was stopped. On 2026-12-24, host ADB again listed no connected
device and the configured Termux SSH route failed before opening a shell. No
virtual display or invite attempt was made.

On 2026-12-24, browser cell-index requests were changed to ask for a compact
collision-coverage boolean. `worldd` obtains the provider-wide collision
inventory internally, computes the summary fail-closed, and strips the
inventory and diagnostic paths before returning selected cells. Browser
requests cannot set provider-only inventory or CDN-publication flags. Focused
browser, provider, and `worldd` tests passed; full selected-region streaming and
live rendering remained open.

On 2026-12-14, a same-LAN phone reported `invalid entry-region selection` before
a provider rebuild and `worldd` restart refreshed the pinned descriptor with
valid entry-region IDs. This was a provider-descriptor failure, not evidence
about public reachability. From Pi3 outside the tailnet, isolated Chromium 92
used a disposable one-hour invite, reached the world-authored entry and avatar
choices, then reported connected ICE and began loading visible base models
(`11 / 252` after about 11 minutes). The full scene did not render, and the
nominated ICE candidate pair was not captured. Temporary invite material,
browser profile, and SSH DevTools forward were removed. This verified public
invite entry and the start of dynamic-region delivery, not a completed playable
scene.

A later isolated Chromium 92 session on Pi3 opened the active 24-hour invite
with `default_public_interface_only` ICE policy. The browser displayed the
private-route choice; **Continue over the internet** reached the signed
entry-room loading screen. Progress reached 11% at 30 seconds and 16% at 60
seconds, then remained at 16% through 120 seconds. This verified the invite
page and public-route choice, not a connected gameplay session, selected ICE
pair, or completed scene.

A diagnostic run with `regionDiagnostics=1` remained at 7% for 90 seconds after
choosing the public route. Chromium captured a WSS signaling handshake and
frames; the page logged that this gateway is `control-only` and asset bytes
require a direct WebRTC data channel or available CDN. WebAssembly code
generation was disallowed and movement switched to JavaScript. This identified
an asset-transport blocker for that run, not a successful data-channel
connection or completed scene.

A later Pi3 run instrumented `RTCPeerConnection` and used the public-only ICE
policy. After the visitor chose the public route, the page reported that direct
UDP could not be established and displayed shared ZeroTier onboarding with
instructions to retry using the private route or a network that permits UDP.
The peer connection was closed before stats were collected; there was no
selected candidate pair or gameplay session. This verified direct-UDP failure
detection and onboarding on that Pi3 path, not connection after joining
ZeroTier, the Flip7 route through Pi3, or a completed scene.

Authenticated ZeroTier NodeID binding is implemented for accepted overlay TCP
connections: libzt attaches the authenticated origin to the accepted socket,
and `worldd` reads it from server-owned connection context before binding the
world-scoped identity. Focused tests and the default `worldd` build passed for
that work; public TCP/HTTPS connections do not carry a ZeroTier identity.

On 2026-12-24, connection diagnostics schema v2 began reporting decoded asset
payload bytes separately from exact UTF-8 bytes of serialized WebSocket,
WebTransport, and WebRTC messages, split by transport and direction. Focused
diagnostic, CDN, directory/WebSocket, rendezvous/WebRTC, and WebTransport
streaming/fallback tests passed in the external build tree. These
application-message totals include JSON/base64
overhead but cannot measure lower-level WebSocket, TLS, SCTP, QUIC, UDP, or IP
framing. No live browser or Flip7 report has yet been captured.

On 2026-12-24, persistent local region cache eviction was updated to remove
entries past its 30-day retention cap before comparing their priorities, and a
successful rewrite now starts a fresh retention period. The focused cache and
local-region connector tests passed. They confirm that unexpired visible data
survives background admission, expired high-priority data can release
capacity, and rewriting it refreshes retention. World-authored spatial zones
and live scene selection remain unverified.

## CDN exporter check

On 2026-12-24, the provider CDN exporter rejected the active local provider
because its catalog exceeded the previous 2,048-region cap. The limit was
increased to 16,384, the live provider catalog was within that bound, and a
regression test exercised a larger catalog without fetching payload bytes. This
removed the tooling rejection; no assets were exported, published, or
live-verified, so the shared CDN gate remained open.

A live export then exposed that the deployed loopback bridge binary lacked the
`payloadAssets` metadata already present in source. Installing the current
bridge fixed that contract. A full export next exceeded the bridge worker's
64 MiB internal index-response limit on one provider region, even after the
owner tool switched to compact provider-only pages. The exporter now accepts an
owner-selected region-ID file and verifies that every selection belongs to the
pinned provider catalog. A local export of one selected region completed with
two payloads totaling 320 bytes. This verifies selected-region export plumbing,
not a useful world-sized transfer or a public CDN download. The world manifest
remained in its default private mode; nothing was published.

A follow-up selected all 11 regions configured for the provider's preview entry
and confirmed they were present in its 6,830-region catalog. That export did
not complete: one provider request reached the exporter's 60-second default
timeout before it wrote its inventory, after 79 verified payload files
totaling 153,352,760 bytes had been written to local scratch. Treat this as a
lower bound only, not a measured total or a successful export. The exporter now
supports request timeouts up to ten minutes and reuses previously verified
payload files on retry. A retry with a five-minute per-request timeout was
stopped by its 30-minute service runtime limit after writing 1,247 verified
payload files totaling about 2.5 GB; it did not write the final inventory.
The next retry resumed from those digest-verified files and completed the
selected preview-entry export: 1,268 immutable payloads totaling 2,530,187,444
bytes, with a largest payload of 23,642,800 bytes. This establishes a complete
export for the selected preview-entry regions, not the whole provider catalog
or a public CDN download. No assets were published and the world manifest
remained private.

## Dynamic-region 304 response compatibility

On 2026-12-24, the focused browser rendezvous test and Go region/WebRTC response
tests passed from the external build tree. The browser test covers a chunked
region response and a valid 304 response that omits empty `regionHeaders`.
The live ElseMesh app bundle was also inspected and contains the corresponding
normalization to an empty header map before response validation. This is the
fix from `2c49bab5`; the reported `Worldd returned an invalid dynamic region
response` is consistent with the earlier browser client rejecting a valid 304.
The original response was not captured, so this does not prove that was the
specific response the phone received. This verifies the current bundle and
focused protocol contract; it does not reproduce the original phone session
or verify the full world scene.

At 2026-12-24 17:11 UTC, `test/world-rendezvous.mjs` was extended to cover a
successful chunked 200 response that also omits `regionHeaders`; both that
case and the existing 304 case passed from the external build tree. This
confirms omitted optional headers are accepted for both response classes,
while the original device-specific cause remains unconfirmed.

At 2026-12-24 17:19 UTC, `test/world-asset-cdn-browser.mjs` once failed its
Chromium DevTools startup assertion when run alongside other tests. No browser
process remained after cleanup. A sequential rerun passed and confirmed one
immutable digest response was reused across two world loads. The initial
startup failure has not been reproduced or explained; no code change was made.

At 2026-12-24 17:25 UTC, `cloudflare/world-resolver/test.mjs` passed after its
fake KV was updated to retain `expirationTtl`. The test now asserts that an
announcement gives the provider record and both lookup indexes a 30-day TTL,
and that a signed route update writes all three again with a fresh 30-day TTL.
It also verifies that a record more than 30 days old is excluded even when a
stale index key remains. No Worker deployment or Cloudflare credentials were
used.

At 2026-12-24 17:30 UTC, `TestDirectoryPublicationTracksChangesAndRefreshesBeforeExpiry`
passed from the external build tree. It checks immediate publication when the
signed route changes, no early duplicate publication, and refresh at the
29-day deadline, before the Worker TTL expires. The live worldd service was
not restarted.

## Current supervised invite service and pre-admission gate

On 2026-12-24, the local supervised invite service was updated to source
revision `0b180bd3`. `worldd` and `accountd` built successfully with the current
libzt library, the invite store remained on protocol v6, and the pre-existing
unexpired invites and identity records were preserved. The first restart probe
ran before `worldd` opened its listener and triggered rollback; after checking
startup logs, the deployment was repeated with a bounded readiness wait. Both
local health endpoints then returned HTTP 200 and both installed binaries
reported the intended revision.

Unauthenticated requests through the new public HTTPS gateway returned HTTP
401 for both `/api/world/manifest` and a syntactically valid `/api/assets/`
request. This verifies that those routes reject a request without a visitor
content capability before returning manifest or asset bytes. The gateway is an
existing Quick Tunnel used for HTTPS transport; no world assets were published
to a CDN. A new 24-hour player-4 invite was issued for a client check. Its
successful browser admission, complete scene load, and the requested Flip7
route-through-Pi3 behavior remain unverified.

## Authenticated ZeroTier identity propagation

On 2026-12-24, the current libzt fork (`25c4315`) was inspected end to end:
authenticated origin NodeID and observed hop metadata travel from the verified
ZeroTier packet into the LWIP pbuf, then onto the TCP child PCB at passive
open, and `zts_getpeerinfo()` reads it from an accepted socket. `worldd` calls
that API in its accepted-connection path and ignores zero or out-of-range
NodeIDs. The ZeroTierOne `exp3` source (`b4cfc88b3`) keys the existing
IP/ZeroTier-address and endpoint statistics by the authenticated packet
origin; the CLI retains its IP/ZeroTier-address view.

The libzt selftest now asserts a nonzero authenticated NodeID after accepted
IPv4 and IPv6 overlay connections. The `selftest-c` target compiled in a
dedicated external CMake build. It has not been run with a separate ZeroTier
client. A read-only Pi3 route check selected Wi-Fi for the world’s private
overlay address, so Pi3 can verify the public HTTPS gateway but cannot serve
as the overlay peer for this test. Runtime same-IP concurrency, local-origin
unknown identity, and direct/relayed path cases remain unverified.

## Browser-key invite authentication review

On 2026-12-24, a source review traced the browser-key challenge and invite
admission path. `worldd` issues a one-use challenge bound to the current
presence and WorldID, and verifies the Ed25519 proof before deriving the key
fingerprint. A bearer ticket accepted with only that proof leaves the claim
unlinked and reports `identityAuthenticated: false`; it does not persist the
fingerprint as an identity. After a provider identity is verified, the claim
stores that identity and the browser-key fingerprint, and `worldd` revokes
outstanding bearer-only content capabilities for that claim. On return, a
previously linked key can silently recognize the player; a different key
requires the already-linked provider identity to replace it.

Existing Go tests cover unlinked-key rejection after expiry, browser continuity
for a linked identity, recovery with a verified provider, replacement-key
revocation, and provider-identity revocation. On 2026-12-24, those focused
invite tests passed from the external build tree after syncing the committed
source. This verifies the server-side invite state rules, not browser key
storage or live provider login; those still require end-to-end testing.

## Local world discovery and pre-admission manifest gate

On 2026-12-24, a source trace found that the loopback launcher tried to read
`/api/world/manifest` before it had an invite capability. `worldd` correctly
rejects that request, so the launcher could not discover the selected local
world despite the old development guide saying it would. The unauthenticated
manifest proxy and automatic discovery path were removed; a bare local page
now stays in the built-in preview or follows a previously saved invite. The
guide now directs hosted-world testing through an actual invite and a gateway
the browser can reach.

The focused `worldd` test `TestWorldDeniesContentBeforeInviteAdmission` passed,
as did the browser-side `test/world-launcher.mjs` and
`test/local-region-connector.mjs` checks from the external build tree. These
checks cover admission denial and route behavior. The account-client protocol
test and a full production browser build also passed. A live browser invite to
a loopback-only daemon is intentionally not claimed as supported or verified.

The focused HTTP regression test
`TestHTTPManifestAndAssetRequireValidInviteCapability` also passed from the
external build tree. It confirms both the manifest and
asset HTTP routes reject missing and expired content capabilities; a valid
capability serves the declared asset with private immutable cache headers.

## Browser account identity proxy route

On 2026-12-24, a read-only public-gateway probe returned 404 for
`/api/world-identity`, even though `accountd` implements the authenticated
world-scoped identity endpoint and `AccountClient.getWorldIdentity()` uses it.
The worldd account-proxy allowlist omitted that route. The allowlist now mounts
it, and `TestAccountdBrowserProxyForwardsWorldIdentity` passed from the external
build tree, checking the path, WorldID query, bearer header, and browser Origin.
The already-running friend-invite service has not been restarted with this
change, so its public route remains on the older binary until the pending
Flip7 invite check is complete. This endpoint is used by the world invite
sharing UI; the existing bearer invite admission path does not depend on it.

## Operator-controlled CDN staging and browser cache

On 2026-12-24, `test/world-cdn-publisher.mjs` and
`test/world-asset-cdn.mjs` passed from the external build tree. The publisher
test verifies an owner-signed hybrid allowlist, content-addressed paths, local
static-directory staging, integrity checks, and publication-failure handling;
its Wrangler commands use test stubs. `test/world-asset-cdn-browser.mjs` also
passed in isolated headless Chromium against a local HTTPS fixture and confirmed
that two worlds reuse one verified immutable digest URL from the browser cache.
No assets were deployed to a real CDN, and no Cloudflare account was used.

On 2026-12-24, remote R2 and Pages publication were changed to require an
explicit `--wrangler` path; the publisher no longer selects the resolver's
Wrangler or `ELSEMESH_WRANGLER` implicitly. The publisher test passed with
ambient `ELSEMESH_WRANGLER` set to a stub and confirmed remote publication is
rejected without the explicit operator-controlled path. Credential-free local
static staging still passed. No remote upload was attempted.

## Fresh invite prepared for Flip7

On 2026-12-24, the supervised gateway was active. Its public health and signed
node-record endpoints returned HTTP 200, and an unauthenticated manifest
request returned HTTP 401. A fresh player-6 bearer invite was created with the
required private ZeroTier IPv4-plus-port locator and an HTTPS Quick Tunnel
route. The invite URL, bearer secret, private locator, and exact expiry are
intentionally not recorded here. This prepares the user-side Flip7 check;
browser admission, the route through Pi3, and complete scene loading remain
unverified. The Quick Tunnel is transport only; no CDN assets were published.

Later on 2026-12-24, the supervised service and both local health endpoints
were rechecked without restarting the service. The player-6 invite remained
unclaimed and valid through its recorded expiry. The browser directory test
now covers the bearer boundary directly: a correctly pinned signed gateway
receives the compact ticket, while a validly signed gateway for a different
owner or a different WorldID receives no `invite.admit` request.
`node test/world-directory.mjs` passed from the external build tree. The
bearer itself cannot be reconstructed from `invites.json`, which stores only
invite metadata and claim hashes.

At 2026-12-24 16:46 UTC, the previous Player 6 ticket had expired. A new
Player 7 ticket was created with the required private ZeroTier locator and
the still-running Quick Tunnel gateway. The stored invite count and validity
were checked without printing the bearer or its exact expiry. The
public signed node-record endpoint and local `worldd` health both returned
HTTP 200. The URL was delivered directly to the user for the Flip7 check; it
is not stored in repository files. No service restart or CDN publication was
performed.

At 2026-12-24 16:47 UTC, the Player 7 invite was still unclaimed and
unexpired. The public provider-config endpoint returned the configured Google,
Facebook, and Telegram client IDs without exposing secrets. The public signed
node-record endpoint and local `worldd` health returned HTTP 200; unauthenticated
manifest and asset requests through the current Quick Tunnel both returned
HTTP 401. `/api/world-identity` still returned HTTP 404 because the supervised
service is running the older installed binary; the source allowlist fix is
covered by `TestAccountdBrowserProxyForwardsWorldIdentity` but has not been
deployed. No restart was made while the user-side invite check is pending.

At 2026-12-24 16:55 UTC, the external build tree passed the complete Go
`accountd` test package plus `test/account-client.mjs` and
`test/world-launcher.mjs`. These cover Google verifier signature/audience/
issuer and nonce checks, Facebook app-scoped ID verification, Telegram OIDC
state/claim/signature checks, origin enforcement, public provider config,
browser proof construction, and invite route storage. They use local fixtures;
real provider sign-in and callbacks remain unverified.

At 2026-12-24 16:56 UTC, the accountd secret directory was mode `0700` and
both `FACEBOOK_APP_SECRET` and `TELEGRAM_CLIENT_SECRET` were mode `0600`; no
secret values were read. `tools/test_worldd_cloudflared_supervisor.py` passed,
checking that private credentials are supplied to the supervised accountd
child and omitted from the supervisor's environment summary.

At 2026-12-24 17:04 UTC, a fresh read-only check on Pi3 found both the
`modest_henry` and `elsemesh` ZeroTier networks connected. Its route to a
public Cloudflare address selected Wi-Fi (`wlan0`), and the public Quick
Tunnel health and signed node-record endpoints both returned HTTP 200. This
confirms public gateway reachability from Pi3's normal uplink, but Pi3 is not
a ZeroTier-free client at this time. No network membership was changed, and
no invite bearer was sent to Pi3. The Flip7/Pi3 route test remains pending.

At 2026-12-24 17:09 UTC, the actual Player 7 URL was parsed locally and its
ticket WorldID and owner pin were matched against the live signed node record;
the signed public gateway also matched the URL. This read-only preflight did
not send an admission message or consume the invite. A metadata-only check
afterward confirmed that the ticket remained unclaimed and unexpired.

At 2026-12-24 17:35 UTC, the full `go test ./worldd -count=1` suite passed
from the external build tree with host network permissions. Two gateway-limit
tests had stale loopback fixtures: the live request classifier deliberately
aggregates loopback-proxied requests under one shared bucket, while the tests
had filled a separate `127.0.0.1` bucket. The fixtures now fill the actual
aggregate proxy bucket. Both affected tests and the full suite pass. The first
unprivileged run also hit sandbox netlink permission failures; no source
network behavior was changed to accommodate the sandbox.

At 2026-12-24 17:40 UTC, the browser asset-cache check passed from the external
build tree with host permissions. An earlier unprivileged attempt did not start
Chromium's DevTools endpoint; its dedicated profile cleanup ran and a scoped
process check found no leftover test browser. The passing run loaded the same
immutable digest URL through two world records and observed one asset transfer.
It used only a local HTTPS fixture; no CDN account or remote host was contacted.

## GitHub release asset CORS check

At 2026-12-24 18:00 UTC, a read-only HEAD request to a public GitHub release
asset sent `Origin: https://elsemesh.org` and followed GitHub's redirect. The
responses were HTTP 302 then 200, with no `Access-Control-Allow-Origin` header
on the final response. The asset body was not downloaded. GitHub documents up
to 1,000 assets per release, files under 2 GiB, and no aggregate release-size
or bandwidth limit, but the sampled route does not satisfy the browser's
cross-origin `fetch()` requirement. This excludes unproxied release assets as
the current browser CDN target; it does not rule out a future CORS-enabled
delivery path.

At 2026-12-24 18:09 UTC, the production browser build passed from the external
build tree after the World panel action was renamed to **Share
registered-player invite**. The output bundle contains both that label and the
share-sheet explanation that an identity registered to the world is
required. A read-only fetch of the current `elsemesh.org` page and referenced
bundle still showed the former **Share world invite** label. The source change
is pushed but not deployed; the supervised invite service was left running.

At 2026-12-24 18:11 UTC, GitHub Pages run `51640986090` completed both its
production build and deploy jobs successfully. A fresh read-only request to
`elsemesh.org` referenced `assets/index-BtKPH2iE.js`; that live bundle contains
**Share registered-player invite** and the explanation that an identity
registered to the world is required. This verifies the UI wording is
deployed. The `worldd` invite service was not restarted.

At 2026-12-24 18:15 UTC, GitHub Pages run `51641617286` also completed
successfully after the share-sheet text was broadened to say “An identity
registered to this world is required.” A fresh read-only request to
`elsemesh.org` referenced `assets/index-LMxjp_ob.js`, which contains that text
and **Share registered-player invite**. This wording matches admission's
accepted provider identity or authenticated ZeroTier identity, with browser-key
proof. No `worldd` restart occurred.

The full `worldd` suite result above includes
`TestZeroTierAuthenticatedNodeAutomaticallyLinksInviteIdentity`: it admits a
bearer ticket using server-attached ZeroTier NodeID, admits the same identity
again after the bearer expiry, and confirms that JSON from a browser cannot
populate the trusted NodeID field. The ZeroTier TCP-multiplexer test also
checks that the accepted overlay connection's authenticated NodeID reaches
HTTP request context; it is behind the `zerotier && cgo` build tags and was not
part of the ordinary full-suite run above. On 2026-12-24 at 18:19 UTC,
`go test -tags zerotier -run '^TestZeroTierTCP' ./worldd -count=1` passed from
the external build tree with the documented Linux amd64 libzt header and
library paths. This is focused protocol evidence, not a live ZeroTier invite
redemption from Flip7.

At 2026-12-24 18:22 UTC, focused `worldd` tests passed for pre-admission
manifest/asset/region denial, missing and expired HTTP capabilities, selected
cell CDN-reference filtering, and publication-receipt pinning to the signed
manifest and provider cache revision. These checks verify local gateway and
provider protocol behavior; they do not prove a live CDN response or replace
the pending Flip7 invite check.

At 2026-12-24 18:24 UTC, a read-only GET to a public
`raw.githubusercontent.com` source file with `Origin: https://elsemesh.org`
returned HTTP 200 without an `Access-Control-Allow-Origin` response header.
The body was discarded rather than saved. That raw-file endpoint therefore
does not satisfy the browser's cross-origin asset-fetch contract without a
separate CORS-enabled proxy or host.

The focused local `test/world-cdn-origin-verifier.mjs` fixture also passed from
the external build tree. Its assertions cover CORS allow-origin matching,
one-year `public, immutable` cache policy, exact byte count, SHA-256 integrity,
non-200 responses, HTTPS origin validation, and omission of redirect following.
It uses a stubbed `fetch`; this verifies the verifier's contract, not any live
asset origin.

At 2026-12-24 18:37 UTC, `test/world-rendezvous.mjs`,
`test/world-streaming.mjs`, and `test/world-cdn-publisher.mjs` passed in the
external build tree. The relevant connector and test files matched the source
tree byte-for-byte. Running the first test directly in the source tree could
not resolve the declared `@noble/ed25519` dependency because source
`node_modules` is absent; the existing build-tree dependency was available.
These results cover rendezvous/region response handling, view-streaming and
recovery behavior, and local publisher policy. They do not prove a live CDN
publication or browser download.

At 2026-12-25 16:29 UTC, a read-only SSH check of Flip7's ZeroTier state found
it connected to a network other than the shared ElseMesh network and with no
assigned `172.22.0.0/16` IPv4 address. The Android route query returned no
default-route entry, so the Pi3 egress route could not be established from
this state. No network membership was changed. The existing Player 7 ticket
remained unexpired at the time of this check; no replacement ticket was
created, and no invite secret or ZeroTier network ID was recorded.

At 2026-12-25 16:35 UTC, after syncing the committed source to the external
build tree, `node test/world-rendezvous.mjs` passed. The added malformed-status
case confirms that dynamic-region validation identifies the specific invalid
HTTP status while continuing to reject the response. This is a local protocol
test; it does not reproduce the earlier live-world error or establish that the
Flip7 route is ready.

At 2026-12-27 19:22 UTC, Flip7 reported the `modest_henry` ZeroTier network
connected with an assigned private IPv4 address. Its observed public egress
matched Pi3. Android denied the Termux shell permission to read the
kernel route table, so the route table itself was not observed; matching
egress is the evidence that Flip7's public request exited through Pi3. The
Tailscale Funnel `https://machine.tailnet.ts.net` returned HTTP 200 for
`/healthz` from Flip7, and its signed node record advertised the same WorldID
as the invite service. The old Quick Tunnel hostname no longer resolved.

A new Player 7 bearer invite was then generated with the public Funnel as its
only route; it contains no private ZeroTier locator. Its secret and exact
expiry are not stored in this document. The invite store confirmed it was
valid and unclaimed at the time of the check. This is a preflight only:
browser redemption, manifest
delivery, scene loading, and rendered gameplay still need the Flip7 check.

On 2026-12-27, the player reported that Flip7 still showed the control-only
asset transport error after connecting to the shared ElseMesh ZeroTier network.
The exact private-route or ICE failure was not captured. After selecting
**Retry connection**, the browser reported that an invite or portal was
required. Source inspection confirmed the cause: startup removes the bearer
ticket from the URL fragment, while the retry button previously reloaded the
sanitized URL without restoring it. The retry action now reconstructs the
ticket fragment in memory before replacing the current page; the fragment
remains client-side and is removed again by normal startup parsing. This fix
does not identify why the ZeroTier/WebRTC path failed or change the
`control-only` asset policy.

That retry-button fix did not cover a normal page reload: the ticket was held
only by the current JavaScript closure after its URL fragment was cleared. The
current implementation stores the validated ticket in the same browser
history entry's state and restores it before default-world redirection, while
keeping the URL clean. Portal navigation replaces that state.
`test/world-launcher.mjs` now checks reload recovery of the original ticket
and private locator, and rejects invalid or corrupted history-state values.

At 2026-12-27, the external-build-tree `node test/world-gateway-e2e.mjs`
integration passed after its fixture was changed to issue real compact bearer
invites. Three independent player tickets admitted through the owner's WSS
gateway, presence capacity was enforced, and the admitted visitor downloaded
an asset whose SHA-256 matched. A fourth ticket used a local signed WorldID
resolver record to reach the owner gateway. Its optional remote-host mode now
limits unauthenticated probing to signed route metadata; that remote branch was
not enabled in this run. This is local integration evidence; it does not prove
a live Flip7 connection, a selected ZeroTier route on Flip7, or rendered
gameplay.

Later on 2026-12-27, the host's supervised friend-invite worldd was found
active on its existing install. Its signed node record advertises a private
gateway; the Tailscale Funnel
`https://machine.tailnet.ts.net` returned HTTP 200 from `/healthz` and
proxies that same loopback listener. The deployed ElseMesh JavaScript bundle
contains the new ZeroTier-first invitation UI. A new Player 1 invite was
created with the direct locator and the Tailscale Funnel origin. Its 47-byte
ticket decoded to player 1 and carried the required private locator. The invite
store confirmed it unrevoked at the time of the check. The bearer URL
is intentionally not stored here.

An immediate SSH check of Flip7's configured management endpoint failed, so its current
network membership and egress were not verified in this preflight. The
previous Modest Henry/Pi3 observation is not evidence of its current route.
Browser redemption and rendered gameplay still need the player's phone test.

After issuing that phone invite, the production Linux/amd64 `worldd` was built
with the default options in the external build tree from revision `b4767efb`. Its
CLI help confirms `--create-invite` requires a `172.22.0.0/16` address and
encodes the listener port from `--p2p-port`. The installed service was not
replaced or restarted while the new phone invite was available.

At 2026-12-27 22:57 UTC, the external build tree's
`node --test test/world-directory.mjs` passed against files byte-identical to
the source tree. Its invite-route assertions record the attempt order as
`private-metadata`, `private-gateway`, then (only after the private route is
made unreachable in the fixture) `directory`, `public-gateway`. This confirms
the browser tries the invite's embedded ZeroTier IPv4-plus-port locator before
public gateway or resolver fallback. It is local mocked-route evidence; it
does not establish that a live browser can reach the invite's private route or
finish gameplay. The previously issued Player 1 ticket remained valid at the
time of the check; it was not used for a browser test in this run. Exact expiry
details are intentionally omitted.

At 2026-12-27 23:23 UTC, the Player 1 ticket remained inside its 24-hour
validity window. A read-only SSH preflight to Flip7 over Modest Henry timed
out. The configured `flip7` SSH alias still points to an earlier management
address. No network
membership or device display was changed; the current Flip7 network route and
live invite result remain unverified.

At 2026-12-28 00:48 UTC, the ZeroTier-primary transport regression passed in
`test/world-rendezvous.mjs`: a reachable private route carried manifest data
over its ZeroTier WebSocket and did not open WebRTC. The invite retry
regression passed in `test/world-launcher.mjs`: retry rebuilt the original
bearer ticket in the URL fragment and restored its embedded private locator.
The production browser bundle also built successfully in the external build
tree. Commit `d7319f5b` was visible in the public site's build stamp. The
follow-up retry-helper commit `9cde05c0` had a GitHub Pages run in progress;
the public site still served the earlier inline retry handler at this check,
which already restored the same ticket fragment.

The friend-invite worldd service was active. Its previous Quick Tunnel hostname
did not resolve, while the configured Tailscale Funnel health endpoint returned
HTTP 200. A separate 24-hour Player 2 test invite was created with the direct
ZeroTier locator plus that Funnel fallback; its bearer URL is intentionally not
stored here. Flip7 redemption, selected transport, and rendered gameplay still
need a live phone check.

At 2026-12-28 00:52 UTC, `https://elsemesh.org/` showed build stamp
`9cde05c0`, confirming that the retry-helper commit had deployed. The Player 2
invite was still valid at the time of the check. The Flip7 result has
not yet been reported, so neither the public fallback nor successful direct
ZeroTier gameplay is verified on that device.

At 2026-12-28 01:01 UTC, the external-build-tree
`npm run test:world-gateway` integration passed. Its fixture started an owner
and an owner-authorized `content-cache` worldd, waited for the cache node to
download and digest-verify the owner's asset over libp2p, then verified invite
admission and browser-side asset integrity through the owner gateway. This
confirms daemon cache synchronization and owner-served browser delivery; it
does not establish that the browser received bytes from the cache node.

At 2026-12-28 02:12 UTC, the friend-invite service was running an older
`worldd` binary (`0b180bd3`) that predated the required invite locator and the
current ZeroTier-first route fixes. The current Linux/amd64 `worldd` build
(`c593af0b`) was built with the default options and installed; the existing
invite store was preserved. There were no established HTTP or direct-gateway connections at
restart. After restart, `worldd --version` reported `c593af0b`, local
`/healthz` returned 200, and an unauthenticated manifest request returned 401.
From Pi3, the active Tailscale Funnel returned 200 for health and the signed
node record, and 401 for the unauthenticated manifest.

A fresh 24-hour Player 3 test invite was created with the current direct
ZeroTier IPv4-plus-port locator and the Tailscale Funnel fallback. Its bearer
URL is intentionally not stored in the repository. Flip7 must first try it on
the Modest Henry network to exercise the public fallback; a separate run on
the shared ElseMesh ZeroTier network is still needed to verify the primary
private route. Neither browser redemption nor rendered world content has yet
been observed for this invite.

At 2026-12-28 02:33 UTC, `worldd` was rebuilt from source revision `be650b32`
and restarted to apply a signed role-update rate limit. No established HTTP
or direct-gateway connections were present at restart. The invite store was
preserved, and local checks confirmed health 200 and unauthenticated manifest
401. The Player 3 test invite remained in its existing store; its bearer URL
is still omitted from repository evidence.

At 2026-12-28 02:45 UTC, `node test/world-gateway-e2e.mjs` passed from the
external build tree. It selected a temporary WorldID provider, completed WSS
invite admission, verified the signed resolver record, and delivered and
integrity-checked an asset. The resolver/gateway fixture was local; this does
not replace the pending Flip7 test or prove a public-internet browser session.

At 2026-12-28 03:09 UTC, `go test ./... -count=1` passed for the full Go server
module from the external build tree, including `accountd`, `directoryd`,
`internal/worldidentity`, and `worldd`. The first run in the ordinary sandbox
could not read host route information needed by libp2p/WebRTC tests; rerunning
with host network permissions passed. This is server-suite evidence, not a
browser-to-cache peer-transfer or live Flip7 result.

At 2026-12-28 03:17 UTC, the active worldd issued a new 24-hour Player 10 test
ticket with its embedded direct ZeroTier IPv4-plus-port locator and an explicit
Tailscale Funnel fallback. The bearer URL is intentionally omitted here. From
Pi3, Funnel returned HTTP 200 for both `/healthz` and the signed node-record
endpoint. The signed record currently sets `gatewayDataPolicy` to
`control-only`; asset transfer through Funnel therefore still depends on a
working direct WebRTC path unless the world operator opts into `world-data`.
Flip7 redemption and retry remain unverified.

At 2026-12-28 03:36 UTC, the task-owned worldd/accountd service switched from
its supervised Cloudflare Quick Tunnel to the already configured Tailscale
Funnel. The installed supervisor was older than repository source and rejected
the existing-gateway mode; installing the byte-matched repository supervisor
fixed startup. worldd now advertises the stable Funnel with
`gatewayDataPolicy: world-data`, and the resolver returns that same route.
From Pi3, Funnel health and signed node metadata returned HTTP 200, while an
unauthenticated `/api/world/manifest` request returned HTTP 401. The service
and existing Player 10 ticket survived; the ticket remained unclaimed and
valid through its original expiry. This enables asset bytes over the
authenticated Funnel fallback but does not yet verify browser redemption or
successful gameplay on Flip7.

At 2026-12-28 04:15 UTC, a separate short-lived invite was exercised from
headless Chromium 92 on Pi3 with `default_public_interface_only` ICE. The
browser attempted the embedded ZeroTier node-record route first; that request
failed from Pi3, then the signed node record through Tailscale returned HTTP
200. The Funnel WebSocket upgraded with HTTP 101, and signaling exchanged a
WebRTC offer and answer. Chromium did not reach the game start screen within
90 seconds; DevTools evaluations timed out while the loader remained visible.
No invalid dynamic-region message was observed, but this run does not prove
admission, world-data delivery, WebRTC data-channel readiness, or gameplay.
The Chromium process, isolated profile, and local DevTools tunnel were stopped
and removed afterward. A current-browser Flip7 run remains necessary.

At 2026-12-28 04:34 UTC, worldd revision `599837ea` was installed with invite
store pruning every five minutes. The full Go server suite passed before
deployment. Startup pruning left zero expired invite records and retained
unexpired records. From Pi3, the signed node record still advertised the
Tailscale Funnel with `world-data`; Funnel health returned HTTP 200 and an
unauthenticated manifest request returned HTTP 401. The Player 10 Flip7 ticket
remained present and unexpired. This verifies expiry cleanup and the admission
gate after deployment, not browser redemption or gameplay.

At 2026-12-28 06:20 UTC, the friend-invite service was rebuilt from source
revision `d0f6171dccc90a6687f9d1ffa43becad1d32c198` with the repository's
default server build options and restarted at its stable install path. An
initial build without libzt was replaced before invite testing. The current daemon log confirms its embedded
ZeroTier gateway and fixed listener are active; its signed node record is
available through the Tailscale Funnel. Local and public checks returned HTTP
200 for signed node metadata and HTTP 401 for an unauthenticated manifest.
Focused `go test -tags zerotier` selection/admission tests passed. GitHub Pages
deployment for the same source revision completed successfully. A fresh
24-hour bearer invite with both the embedded direct locator and public Funnel
fallback was prepared; its bearer URL is omitted here. Flip7 has not yet
redeemed it, and its Modest Henry route through Pi3 has not been verified.

On 2026-12-28, source revision `22276f0e` made dynamic OPFS cache entries
promote their persisted importance when their selected assets move to a
higher-priority tier. From the external build tree,
`node test/local-region-connector.mjs` and
`node test/local-region-disk-cache.mjs` passed. The connector regression also
confirmed promotion of an already cached progressive range and its parent
asset's disk-cache priority update request. This does not verify a live moving
visitor or browser-managed shared-CDN CacheStorage eviction.

On 2026-12-28, source revision `62fec264` made a newer worldd region-selection
snapshot abort an older in-flight dynamic-region catalog request before stale
selection metadata can be applied. From the external build tree,
`node test/local-region-connector.mjs` and
`node test/world-presence-session.mjs` passed. The connector regression
verified the old request was aborted and the newer region set remained active.
This verifies the client-side supersession behavior, not a live moving visitor,
portal approach, or rendered-world transition.

On 2026-12-28, source revision `ced4f5f4` added the `peer-assets.grant.get`
worldd gateway request. It returns an owner-signed short-lived peer grant only
when the presence capability is active, the browser key was proved during
admission, requested assets remain selected for that visitor, and the serving
peer has an active owner-signed `content-cache` grant. The full `worldd`
package suite passed from the external build tree. No browser currently
requests or consumes the grant, so this does not verify peer discovery,
browser-to-cache key proof, or asset transfer.

On 2026-12-28, source revision `bcd4a789` added importance-aware eviction to
the dynamic provider's in-memory progressive byte-range cache. A focused test
confirmed that a visible range can displace nearby data, background data is
not admitted when it would displace visible ranges, and a cached range is
promoted when its parent asset becomes more important. From the external build
tree, `node test/local-region-connector.mjs`, `node test/world-streaming.mjs`,
`node test/world-directory.mjs`, and
`node test/world-streaming-incremental-components.mjs` passed. The streaming
test printed its expected WebTransport-to-WebSocket fallback diagnostic. These
checks do not verify a moving visitor, live portal approach, rendered content,
or the browser-managed persistent shared-CDN cache.

On 2026-12-28 at 10:09 UTC, the active friend-invite `worldd` created a fresh
24-hour invite for the next available player number, with its embedded direct
ZeroTier locator and the configured public Funnel fallback. The bearer URL is
not recorded here. At 10:28 UTC, Pi3 fetched the Funnel's signed node-record
endpoint and received HTTP 200. No `tailscale` CLI was found on Pi3's PATH,
and Pi3 was still joined to the ElseMesh ZeroTier network, so membership alone
does not establish the request path. A route lookup for the public Funnel
hostname's resolved address selected Pi3's `wlan0` interface and local source
address. This is the kernel route for that address at check time; it does not
prove which resolved address the HTTP client used. Pi3 reached the public node
record, but this does not verify invite admission, asset delivery, gameplay,
or Flip7's Modest Henry egress route; Flip7 has not yet redeemed this invite.

At 10:37 UTC, Pi3 attempted the invite's direct private locator. Its route
lookup selected the WLAN default gateway and the node-record request timed out.
`zerotier-cli` reported the ElseMesh network as `OK` with an assigned
`172.22.0.0/16` address, but the corresponding interface was `DOWN` and no
active `172.22.0.0/16` route was installed. This is a failed Pi3 direct-route
check; it does not establish how the locator behaves on a connected client.

At 11:25 UTC, the supervised friend-invite service was restarted on the
default `worldd` build for source revision `a928b656`. Its signed node
record still advertised the invite's original private locator. Local health
returned 200, unauthenticated manifest access returned 401, and Pi3 fetched
the public Funnel node record with HTTP 200. After startup cleanup, the
player-5 invite remained active and unclaimed. This confirms deployment and
ticket-store persistence, not invite admission, asset delivery, or gameplay.
The signed profile manifest contains no static assets and declares a dynamic
region provider; its configured loopback `/healthz` returned 200 after restart.
This verifies provider liveness only, not a successful region response or
rendered scene.

## Peer asset grant replay-budget checks, 2026-12-28

From the external server build tree, `go test ./worldd -run
'^TestPeerAssetGrantBudget' -count=1` passed. The focused tests verify that
repeated authorization using the same signed grant consumes one daemon-wide
byte/request budget, that a full table rejects a new unique grant, and that
expired replay records are pruned before a new grant is admitted. This Go-only
check does not exercise browser-to-cache WebRTC or asset-hash verification; a
later browser integration run is recorded below.

## Browser-to-cache WebRTC integration, 2026-12-28

`npm run test:world-gateway` passed from the external build tree. Its headless
Chromium visitor used an invite, received the owner's current asset selection,
requested an authorized cache peer, proved possession of a fresh Ed25519
browser key, and downloaded the fixture over WebRTC. The connector verified
the asset SHA-256; diagnostics recorded the full fixture size under `peer`
and zero asset bytes under `worldd`. The test also ran the invite, resolver,
presence-capacity, and WSS gateway cases. `go test ./worldd -count=1` passed.

A second invite run altered the first cache-peer asset chunk in the browser
test harness. The connector rejected the peer payload by SHA-256, recorded no
accepted peer bytes, and fetched the complete asset from the owner `worldd`
fallback. Both browser runs used separate profiles and the full test process
exited cleanly after stopping its owned Chromium and daemons.

The first browser run exposed two server binding defects that were fixed
before the passing run: peer candidate/grant requests did not receive the
gateway-owned presence key, and presence updates minted a second capability
without the invite selection binding. The fixture is isolated on one host and
uses a localhost Vite origin plus a local world gateway. It does not prove an
independent Internet route, public gateway behavior, Flip7 behavior, or
peer-cache transfer across ZeroTier and non-ZeroTier networks.

## Friend-invite worldd deployment, 2026-12-28

Built `worldd` from source revision `397f9397` with the default server build
options, which bundle the ElseMesh libzt fork, and installed it at the service's stable binary path. The
bundled build's `libzt.so` SHA-256 matched the installed library; the service
was stopped before replacing `worldd` and restarted at 13:18 UTC. The running
binary reports revision `397f9397`. Post-restart checks returned HTTP 200 from
`/healthz` and HTTP 401 from unauthenticated `/api/world/manifest`. The
public Funnel endpoint returned HTTP 200 for the signed node record. The
existing Player 5 invite remains active and unclaimed. These checks verify
deployment, public route liveness, and admission gating, not a browser invite
redemption or rendered world.

At 2026-12-28 14:18 UTC, `node test/world-directory.mjs` passed from the
current source tree. Its invite-route assertions verify that the embedded
ZeroTier locator is attempted first without a resolver lookup, that a
successful ZeroTier session stays on that route, and that a failed private
attempt proceeds to signed directory discovery and a public provider. This
confirms route-selection behavior in the mocked provider fixture, not a live
Flip7 connection.

At 2026-12-28 14:20 UTC, Pi3 reached the live Tailscale Funnel endpoint over
HTTPS: the signed node record returned 200, the unauthenticated world manifest
returned 401, and `/healthz` returned 200. This confirms remote public-gateway
reachability and the unauthenticated manifest gate; it does not exercise an
invite redemption or browser transport selection.

At 2026-12-28 14:34 UTC, Pi3 fetched the public `/api/provider-config` through
Funnel. It returned `elsemesh.account-provider-config/1` and its Google,
Facebook, and Telegram IDs matched the already approved IDs. The public static
config intentionally contains no provider IDs; the selected world's accountd
supplies them. A local check of the running `accountd` process confirmed
non-empty environment values for the Google client ID, Facebook app ID and
secret, and Telegram client ID and secret without reading or printing their
values. The accountd config directory is mode 700 and both secret files are
mode 600. This verifies deployed configuration and file permissions, not
provider token validity or successful Google, Facebook, or Telegram sign-in.

At 2026-12-28 14:42 UTC, after syncing source revision `f4cdda4a` into the
external build tree, `go test ./accountd -count=1` passed. The suite covers
Google signature, audience, issuer, and nonce validation; Facebook
`debug_token` app/user checks and world-scoped identity hashing; and Telegram
OIDC state, PKCE, token signature/claims, and state-replay rejection. These
provider simulations do not establish successful sign-in with the live Google,
Facebook, or Telegram applications.

At 2026-12-28 14:48 UTC, after syncing the current source, focused `worldd`
selection tests passed for accepted-pose, bounds, importance, and nearby-portal
selection; versioned region and static-asset selections; expansion as the
visitor approaches a region; suppression of unchanged snapshots; and omission
of package-total counts from the browser response. These tests do not exercise
live movement, cache eviction under real browser quota, or rendered portal
approach.

At 2026-12-28 14:53 UTC, `node test/world-rendezvous.mjs` passed from the
current source tree. It covered a chunked 200 response and a 304 response with
omitted optional headers, plus rejection of a malformed HTTP status field.
This verifies the current protocol fixture; the original phone response was
not captured, so its specific invalid-response cause remains unconfirmed.

At 2026-12-28 14:56 UTC, `node test/connection-help.mjs` and
`node test/world-directory.mjs` passed from the current source tree. The route
fixture verifies that denied Local Network Access prevents the private identity
probe and falls through to the signed public provider. The help-model test
returns ZeroTier onboarding only after a relevant direct/public path failure
and only with a valid shared-network ID. This is mocked route/UI-model
coverage, not a live Flip7 fallback test.

At 2026-12-28 16:16 UTC, `npm run test:world-gateway` passed from the external
build tree after syncing the committed test files. Headless Chromium measured
three asset-source cases: a cold browser received the complete fixture from a
warm cache peer with zero owner-worldd asset bytes; a tampered peer chunk was
rejected and the owner supplied the complete asset; and with the only cache
peer stopped, worldd returned no candidates and the browser received zero peer
bytes before downloading the complete asset from the owner. This is isolated
same-host evidence; direct-ICE failure, CDN fallback, independent-network
performance, and Flip7 remain unverified.

At 2026-12-28 16:24 UTC, the external-build-tree `npm run
test:world-gateway` integration passed with an additional browser case for an
advertised cache peer whose WebRTC negotiation fails. The browser accepted
zero peer bytes and downloaded the complete fixture from the admitted owner.
This verifies setup-failure fallback in the local fixture, not an actual ICE
connection failure or an independent-network route.

At 2026-12-28 16:29 UTC, bounded HTTPS requests from Pi3 through the active
Tailscale Funnel returned 200 for `/healthz` and the signed node record, and
401 for an unauthenticated world manifest and asset request. This confirms the
pending invite's public gateway and admission gates are reachable; it does not
verify the Player 6 bearer ticket, browser transport fallback, or gameplay.

At 2026-12-28 16:47 UTC, `node test/world-streaming.mjs` passed from both the
source tree and, after syncing the test directory, the external build tree. The
source and build copies of `WorldConnector.js` and `world-streaming.mjs` had
matching SHA-256 digests. The selection-change case verifies that an in-flight
asset download is aborted when a newer `worldd` snapshot no longer selects it,
while a still-selected download continues. This is focused client-fixture
coverage, not live movement or browser cache behavior.

At 2026-12-28 16:57 UTC, the external-build-tree `npm run
test:world-gateway` passed with elevated localhost access. Its isolated headless
Chromium cases verified browser-key-authorized cache-peer delivery, tampered
peer-chunk rejection with owner recovery, WebRTC negotiation-failure recovery,
no-peer owner fallback, and an isolated live WSS invite/resolver/asset flow.
From the source tree, `node test/world-rendezvous.mjs` passed the chunked 200,
headerless 200, and headerless 304 region-response cases and rejected a
malformed HTTP status. `go test ./worldd -run 'Test.*Region' -count=1` also
passed in the external build tree; the compared `main.go`, `region_provider.go`,
`webrtc_response.go`, and `webrtc_response_test.go` files had matching source
and build SHA-256 digests. These are isolated fixtures, not a reproduction of
the original phone session or a rendered-world check.

At 2026-12-28 17:04 UTC, the running `worldd` signed node record advertised its
per-world private libzt gateway. Pi3 fetched that signed record over the
private locator and received HTTP 200; its route lookup selected the ElseMesh
ZeroTier interface. The host's system ZeroTier client remains disconnected, but
the worldd-owned ZeroTier node is live and directly reachable from Pi3. This
verified only signed-record transport, not browser invite admission or gameplay;
no bearer ticket was sent or consumed.

At 2026-12-28 19:36 UTC, Pi3 fetched the ZeroTier worldd health endpoint
directly and received HTTP 200. This is a stronger check than the earlier
signed-record request: it confirms that a request from Pi3 reaches the running
worldd over the embedded libzt gateway. The device and worldd addresses are
omitted; the latter is distinct from the host's system ZeroTierOne address.
The host-level ZeroTierOne client was briefly
joined during diagnosis and then returned to its prior disconnected state.
This verifies the direct overlay route and health response only, not bearer
admission, asset delivery, or gameplay.

On 2026-12-28, source revision `540887a7` added priority metadata and bounded
eviction to the shared immutable CDN CacheStorage. Its focused unit test passed
from both the source and external build trees. The test verifies lower-priority
eviction, equal-priority protection, importance promotion, and handling of
legacy entries without priority metadata. Headless Chromium in the external
build tree verified that two world loads reuse one digest URL and that real
CacheStorage evicts a background asset to retain a visible asset. The
world-streaming, local-region connector, and local-region disk-cache tests also
passed from the external build tree. These checks do not verify a live moving
visitor, portal approach, or behavior under real browser storage pressure.

After syncing that source, `npm run test:world-gateway` passed from the
external build tree. Headless Chromium verified browser-key-authorized cache
delivery, tampered-chunk rejection and owner recovery, WebRTC negotiation
failure fallback, no-peer owner fallback, default-off visitor seeding,
successful opt-in seeding, and a live fixture WSS invite, resolver, and asset
flow. This remains an isolated same-host integration test, not a remote-network
ICE failure or a Flip7 invite session.

On 2026-12-28, `test/world-streaming.mjs` added and passed a focused peer-source
cache case: bytes returned by the peer path are inserted into the common asset
cache using the current `worldd`-selected importance. The WebRTC gateway
integration separately verifies a real peer transfer. Together these checks
cover priority propagation after peer receipt, but not a remote browser's full
invite flow or ICE failure after connectivity checks begin.

At 2026-12-28 21:05 UTC, Pi3's ElseMesh ZeroTier interface was `UP`, the
network remained `OK`, and its host route selected that interface. A direct
request to the live worldd
`/healthz` returned 200. This confirms Pi3's current overlay route after the
earlier interface-down incident; reboot persistence is still unverified.

The same evening, an isolated headless Chromium 92 run opened the active invite
page from Pi3. The browser attempted the ticket's direct private locator, but
Chromium reported `mixed-content` for the HTTP request from the HTTPS site.
It then reached the public Funnel gateway (HTTP 200), opened its WSS signaling
connection, exchanged four WebSocket frames, and created a WebRTC peer
connection. Chromium remained at “Starting the graphics backend…” (6%) for the
75-second probe and did not expose a manifest or rendered world before timing
out. This is not a successful invite/admission test: Pi3's host-level ZeroTier
route works, but this old headless browser did not complete graphics startup.
The browser mixed-content block is separate from the earlier TAP-interface
state and must not be reported as a ZeroTier membership failure.
Chromium also logged that WebAssembly code generation was disallowed by its
embedder and fell back to JavaScript movement support. This message does not
identify why graphics-backend initialization remained stalled.

At 2026-12-28 23:12 UTC, the active signed node record still advertised a
private ZeroTier locator. Pi3's route lookup selected its ElseMesh ZeroTier
interface, and a request to the locator's `/healthz` returned HTTP 200. This
confirms overlay-interface reachability to the live worldd, but does not show
whether ZeroTier carried the packets directly or through a relay. The running
friend-invite service does not enable `--zerotier-path-diagnostics`, so it
cannot report that per-peer route metadata in this deployment.

At the same check, source review of the ZeroTierOne fork confirmed that
`Node::processWirePacket()` passes the packet-authenticated source address to
the IP/ZeroTier-address statistics rows consumed by `zerotier-cli stats`;
those rows do not derive the NodeID by matching an observed endpoint. Its
direct/relayed counters use the mutable packet-hop field and remain route
observations, not identity proof. The libzt `port-statistics` target compiled
successfully in the external build tree after confirming its example source
and API header matched the canonical fork. This compile does not verify a live
second-node stats comparison or a direct-versus-relayed path.

At 2026-12-28 23:30 UTC, the tagged `worldd` test
`TestZeroTierPathHandlerIsLoopbackOnlyAndReturnsFreshPaths` passed in the
external build tree with cache disabled. It verifies that the opt-in
loopback-only `/debug/zerotier/paths` response includes authenticated source
endpoint counters and labels the mutable ZeroTier hop field as route
observation rather than identity proof; non-loopback requests do not reach the
path queries. The active friend-invite service does not enable
`--zerotier-path-diagnostics`, so direct-versus-relayed status remains
unverified in the live deployment.

At 2026-12-28 23:34 UTC, current Chrome Local Network Access documentation
confirmed that permission-gated requests from an HTTPS page to a private HTTP
endpoint are exempted from mixed-content blocking when the request declares
`targetAddressSpace: "local"`; Chrome 142 is the documented launch version.
See [Chrome's Local Network Access guide](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)
and [launch notes](https://developer.chrome.com/blog/local-network-access?hl=en).
The earlier Chromium 92 mixed-content failure therefore does not establish a
failure in a current Chrome browser. At this check, host ADB listed no devices
and the configured Flip7 Termux SSH endpoint failed its handshake. The current
direct invite and rendering check could not be run; this host-side access
failure does not establish that the phone is offline.

At 2026-12-29 11:17 UTC, the current Chrome Local Network Access guide clarified
that permission-gated requests require a secure context, an explicit user
gesture when permission is `prompt`, `targetAddressSpace: "local"`, and
standard CORS. It explicitly deprecates the legacy PNA
`Access-Control-Allow-Private-Network` response header; do not add that header
as a workaround. See the [current Chrome guide](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access).

At 2026-12-28 23:39 UTC, the current source-tree `node test/world-launcher.mjs`
and `node test/world-rendezvous.mjs` checks passed. The retry cases reconstruct
the original bearer fragment, preserve the embedded private locator and public
fallback, and keep the secret out of the website query. The routing cases
verify that a reachable ZeroTier WebSocket serves the manifest without opening
WebRTC, and that an unreachable private route is tried before the signed
public gateway and rendezvous fallback. These are isolated fixtures, not a
live Flip7 invite or rendering result.

At 2026-12-28 23:42 UTC, the live signed node record advertised its private
locator and the configured public Tailscale Funnel. Pi3's route lookup
selected its ElseMesh ZeroTier interface; a request from Pi3 to the private locator's
`/healthz` returned HTTP 200. This confirms current host-level route and
service reachability from Pi3. It does not show whether the ZeroTier packets
used a direct physical path or a relay, nor does it test browser admission or
rendering.

At 2026-12-28 23:53 UTC, the same Pi3 route returned HTTP 401 for an
unauthenticated `/api/world/manifest` request and for `/api/assets/` with a
syntactically valid but nonexistent SHA-256 ID. No invite capability or real
asset ID was sent. This confirms the live private gateway rejects these
unauthenticated requests; it does not verify an admitted invite or asset flow.

At 2026-12-29 00:06 UTC, `npm run test:world-gateway` passed from the source
tree with the freshly built external `worldd` binary and exit code 0. In
addition to authorized WebRTC cache delivery, tampered-chunk rejection,
negotiation-failure recovery, missing-peer fallback, opt-in visitor seeding,
and WSS invite/resolver delivery, the suite now injects a synthetic failed
`RTCPeerConnection.connectionState` after the cache-peer data channel reaches
`connected`. The browser rejected that peer attempt, accepted zero incomplete
peer-asset bytes, and retrieved the complete fixture from the authorized
owner. This verifies recovery from a post-connect failure state in Chromium;
it is not a real network ICE failure or independent-network measurement.

At 2026-12-29 00:34 UTC, source and external-build SHA-256 digests matched for
`region_provider.go` and `region_provider_test.go`. The focused
`go test -buildvcs=false -count=1 -run
'^TestRegionProviderGatewayProxiesValidatedStreamingAPI$' .` passed. It
verifies that the browser-facing dynamic-region descriptor includes only the
entry-region IDs, strips provider-wide scope, spatial-selection zones, map
graph and `candidateCount` fields, and returns 404 for the operator map-graph
route. It also checks selected catalog and region-content forwarding; it does
not inspect every live provider response body.

At 2026-12-29 00:38 UTC, `node test/world-source-manifest.mjs`,
`node test/world-cdn-publisher.mjs`, and the focused Go
`TestWorldManifestContentDeliveryModes` test passed. The source-to-manifest
fixture checks the default-private mode and hybrid/public URL rules; the Go
test validates all three signed-manifest delivery modes. The publisher test
uses temporary files and stub Wrangler executables, not a real CDN account or
credentials. These checks cover configuration, local staging, and publication
receipt behavior, not a live first-visit CDN download or deployed cache/CORS
headers.

At 2026-12-29 00:52 UTC, host `adb devices -l` listed no connected devices.
The configured `flip7` SSH alias also failed its connection handshake. This
host therefore could not verify Flip7's active ZeroTier membership, open its
isolated virtual display, or observe the current invite flow. This is a host
access limitation; it does not establish that the phone is offline. The
separate Flip7 direct ElseMesh visual check remains open.

At 2026-12-29 01:05 UTC, `npm run test:world-gateway` passed with host-network
access. Its Chromium peer-recovery case now closes the actual browser
`RTCPeerConnection` after the cache data channel reaches `open` and the peer
reaches `connected`. The browser observed the connection's native state as
`closed`, accepted zero peer asset bytes, and fetched the complete asset from
the authorized owner. This verifies recovery after browser-side teardown of
an established connection; it does not reproduce an ICE/network failure or
measure an independent-network transfer.

At 2026-12-29 01:15 UTC, `npm run test:account-client` and the new
`npm run test:account-provider-client` passed. The latter runs the browser's
Google, Facebook, and Telegram client flows against a mock world account
gateway, checks Ed25519 proof of the shared non-extractable browser key, and
checks no-cookie/no-cache request settings plus world-identity session use.
Provider credentials and responses are mocked; this does not verify a live
Google, Meta, or Telegram account or provider-console configuration.

At 2026-12-29 01:18 UTC, `go test ./accountd -count=1` passed from the
external build tree after source synchronization. The accountd tests exercise
Google signature/audience/issuer and nonce checks, Facebook Graph token
inspection and stable app-scoped identity, and Telegram OIDC code exchange,
PKCE, signature, nonce, and state replay handling against test fixtures. They
do not verify the configured production credentials or real provider callbacks.

At 2026-12-29 01:32 UTC, `go test ./accountd -count=1` passed again after
adding Facebook profile-link coverage. Mock Graph responses verify that
`facebook/url` is returned only when the token inspection includes `user_link`
and the `/me` profile ID matches the token's app-scoped ID. The test also
checks that the profile request is skipped without `user_link` and that a
mismatched profile ID contributes no URL. The existing public-profile-only
session test verifies that no Facebook URL hash is returned without the
permission. This does not grant or test `user_link` in the production Meta app.

At 2026-12-29 01:48 UTC, the full `go test ./worldd -count=1` suite passed
after adding atomic batch registration for up to 16 provider identifiers.
The focused registration tests verify strict bounded JSON input, normalization,
duplicate rejection, all-or-nothing conflict handling, and hash-only
persistence. A built `worldd` binary also processed a synthetic two-identifier
stdin batch; the resulting `invites.json` had mode `0600`, contained both
world-scoped hashes, and contained neither raw value. This verifies the CLI
path with synthetic inputs, not an owner UI or live provider sign-in.

At 2026-12-29 02:04 UTC, `go test ./worldd ./accountd -count=1` passed from the
external build tree after syncing the committed source. This reruns both
server suites, including the invite, account-provider, role, gateway, and
network integration coverage. It does not verify a live provider sign-in or a
Flip7 session. The current Flip7 direct-ZeroTier graphics check remains
unverified because neither ADB nor the configured SSH path could reach the
device from this host.

At 2026-12-29 02:28 UTC, `go test ./worldd ./accountd -count=1` passed from the
external build tree after syncing the player identity management implementation.
Server tests verify registration and revocation through the owner node, private
store permissions, account-key and owner signatures, role scope and revocation
checks, wrong-world rejection, raw-value rejection, and the one-year expiry
bound. `node test/account-provider-client.mjs` and JavaScript syntax checks also
passed; the browser test verifies the signed request with cookies omitted and
cache disabled against a mock gateway. These checks do not verify a live world,
provider account, or administrator handoff of the signed role grant.

At 2026-12-29 02:35 UTC, `npm run build` passed in the external build tree after
syncing the implementation. The generated `dist/assets/index-D2bUk47R.js`
contains the registration controls and `world-player-identity-submission`
protocol. This confirms production-bundle inclusion; it does not verify the
controls in a live browser or on Flip7.

At 2026-12-29 03:03 UTC, `go test ./worldd -count=1` passed after adding
`--replace-invite`. The regression test confirms the old unclaimed ticket is
revoked, the replacement and another player's ticket remain valid, and claimed
records are preserved.

On 2026-12-29, a one-shot CLI built from the committed source replaced the
active unclaimed player-1 ticket using the current signed-node locator and
running P2P port. The new 24-hour URL carries the bearer in its fragment and
the public gateway in its query. The running service remained active without
restart. This creates a ready-to-test URL; browser redemption and rendering
remain unverified.

At 2026-12-29 03:12 UTC, the new ticket's 47-byte payload was checked without
redeeming it. Its WorldID, private IPv4-plus-port locator, and public gateway
matched the live node record, and the player number was 1. The bearer remained
in the URL fragment. This validates the generated link metadata, not client
transport selection or world rendering.

At 2026-12-29 03:15 UTC, `npm run test:world-gateway` passed from the synced
external build tree with host networking. Headless Chromium verified
cache-peer WebRTC delivery, tampered-chunk rejection, fallback after failed
negotiation and connection closure, no-peer fallback, opt-in browser seeding,
and WSS invite/resolver/asset flow against test fixtures. It does not redeem
the player-1 URL created above or measure transfer across independent networks
or on Flip7.

At 2026-12-29 03:28 UTC, `go test ./worldd -run
'TestWorldPlayerIdentityManagement' -count=1` passed from the external build
tree. The committed source was synchronized and `worldd` was rebuilt with the
default options as revision `2cd0a75b74a0e98a1efacfc5f79d62b677fb14a1`.
The installed friend-invite service was restarted with that binary while
preserving its world and account data. Local `/healthz` returned HTTP 200 and
`OPTIONS /api/world/player-identities` returned HTTP 204. The public Tailscale
Funnel returned HTTP 200 for `/healthz` and HTTP 204 for the same preflight.
This proves that the new endpoint is mounted and reachable; it does not prove
the owner-authorized registration request succeeds in a browser.

At 2026-12-29 03:28 UTC, a fresh 24-hour player-1 bearer invite was created
with the required direct ZeroTier locator and the public Tailscale
Funnel fallback. The prior active unclaimed player-1 invite was replaced.
The bearer URL was delivered directly to the user and is intentionally not
stored here. Flip7 redemption, selected transport, provider authentication,
and rendered gameplay remain unverified.

At 2026-12-29 03:39 UTC, Pi3's route lookup selected its ElseMesh ZeroTier
interface. The direct
locator's `/healthz` and the public Funnel `/healthz` both returned HTTP 200
from Pi3 after the service update. This verifies host-level reachability of
both routes from Pi3; it does not show Flip7's route choice or prove browser
admission, asset delivery, or rendering.

At 2026-12-29 03:42 UTC, the configured Flip7 SSH path again failed its
network handshake, and host ADB had no attached device. The device's current
ZeroTier membership, display, and browser session could not be inspected or
changed from this host. This access failure does not establish that Flip7 is
offline; the direct Flip7 invite and rendering gate remains open.

At 2026-12-29 03:55 UTC, `npm run test:world-gateway` passed from the synced
external build tree. Its headless Chromium case injected
an `RTCPeerConnection.connectionState` getter reporting `failed` after
`setRemoteDescription` accepted the cache peer's answer and before the browser
used that data channel.
The browser recorded the peer failure, accepted zero peer bytes, and retrieved
the full asset from the authorized owner `worldd`. This is simulated
connection-state failure handling; it does not demonstrate a real ICE/NAT
failure, CDN selection after failure, or delivery across independent networks.

At 2026-12-29 04:03 UTC, `npm run test:world-gateway` passed again from the
synced external build tree. The fixture's signed hybrid manifest declares a
private asset and one CDN-published asset at a local operator-controlled HTTPS
test origin. A cold Chromium profile fetched the selected CDN asset from that
origin and recorded its complete byte count as CDN traffic, with zero peer or
worldd asset bytes. The test then made the local CDN return 503 and injected a
failed peer connection after its answer; the browser recorded the CDN and
peer failures, accepted zero peer bytes, and received the complete asset from
the authorized owner worldd. This uses no Cloudflare service or account. It
does not verify a real public CDN, real ICE/NAT failure, or cross-network
performance.

At 2026-12-29 04:23 UTC, Pi3's direct ZeroTier health check and public Funnel
health check both returned HTTP 200. These are separate host-level reachability
checks; neither demonstrates Flip7's selected transport, admission, or rendered
scene. Invite-store expiry details are intentionally omitted from this public
evidence log.

At 2026-12-29 04:32 UTC, a browser-User-Agent GET to the public `elsemesh.org`
page and its referenced `index-D2bUk47R.js` bundle returned HTTP 200. The
bundle's SHA-256 was
`59f3b410e83a139cc810b27ff3692c9728eafd7e886bb10cf97acaffb3db34a4`, matching
the corresponding current build-tree asset. The bundle contains the deployed
player-identity submission protocol. A request using Python's default
User-Agent received 403 from both the host and Pi3; no browser-like request
failed. This verifies the public client bundle is deployed, not invite
redemption, transport selection, or rendering in a real browser.

## Flip7 direct-network attempt and latest integration run

On 2026-12-29, Flip7's Rethink CLI reported the shared ElseMesh ZeroTier
network active. Android's route lookup used Rethink's VPN interface for the
worldd address. This is host-route evidence only and does not prove browser
transport selection.

A separate short-lived test invite was opened in Chrome on a new scrcpy virtual
display; the existing friend invite was left unchanged. Android reported the
device locked and dozing. The display-specific capture was blank and scrcpy
disconnected. No invite redemption or rendering was verified. The phone was
not unlocked and no credentials were entered. The separate test ticket later
expired and was absent from the invite store.

The focused Go invite/cache integration passed. The full
`npm run test:world-gateway` suite passed twice after one earlier run timed out
while syncing an authorized cache. The passing runs covered peer delivery,
integrity rejection and fallback, hybrid CDN fallback, peer failure fallback,
visitor seeding, and WSS invite/resolver/asset flow. These are same-host fixture
checks; live Flip7 admission and rendering remain unverified.

On 2026-12-29, Pi3 fetched the signed node record through the public Funnel and
then received HTTP 200 from its advertised private ZeroTier worldd health
endpoint. This is host-level connectivity evidence only. No invite ticket was
used from Pi3, and this does not verify browser admission, asset delivery, or
graphics.

Also on 2026-12-29, a browser-User-Agent request to the deployed lazy JavaScript
chunk containing the dynamic-region validator returned HTTP 200 and matched
the local production artifact. The chunk includes specific messages for
invalid response type, WorldID, status, headers, and body. This confirms the
deployed client can report which field failed; it does not identify the cause
of the earlier Flip7 error or verify its live region response.

At 2026-12-29 06:25 UTC, source-tree regression checks passed: the roadmap
progress validator (two TODO items), the browser WebRTC rendezvous test, the
focused `worldd` invite/region Go tests, and `npm run test:world-gateway`. The
gateway suite covered authorized WebRTC cache delivery and integrity fallback,
peer negotiation/ICE/connection failures, hybrid CDN delivery and fallback,
browser cache opt-in and seeding, and WSS invite/resolver/asset flow. These
checks do not replace the open Flip7 direct-ZeroTier invite and rendering gate.

At 2026-12-29 06:30 UTC, the running `worldd` executable matched the installed
build artifact byte for byte; the artifact was built after the latest
worldd/browser dynamic-region protocol source change. Its journal contained
no structured `dynamic_region_*` provider error codes. Source and focused
fixture checks agree on the response fields, including an explicit empty
`regionBody` for empty responses. This makes a simple stale-binary or current
source/fixture field-name mismatch less likely, but does not reproduce the
browser failure or identify its cause. The live invalid-response report
remains unresolved.

At 2026-12-29 06:45 UTC, `node test/world-launcher.mjs`,
`node test/connection-help.mjs`, and `npm run test:roadmap-progress` passed
after adding same-entry history-state recovery for sanitized invite reloads.
The launcher test verifies that reload restores the same ticket and embedded
ZeroTier locator, while malformed and corrupted history-state values cannot
create an invite. These are source-level checks; a live browser reload and
Flip7 admission remain unverified.

At 2026-12-29 06:50 UTC, the GitHub Pages workflow for commit `74e2646b`
completed successfully. Cache-busted requests to the public page, active
entry bundle, and lazy `WorldConnector` bundle returned HTTP 200. The active
entry and connector bundle matched the local production build; the connector
bundle contains the invite history-state recovery key. This verifies
deployment, not a live browser reload.

At 2026-12-29 06:56 UTC, a fresh 24-hour player-1 test invite was created with
the direct ZeroTier locator and public gateway route. It replaced the prior
unclaimed player-1 ticket; the invite store then showed exactly one active
unclaimed player-1 ticket and no player-1 claim records. The bearer URL is
provided directly to the user and is not recorded here. Flip7 redemption,
reload behavior, direct transport selection, and rendered content remain
unverified.

At 2026-12-29 07:07 UTC, `npm run test:world-gateway` passed with a new
headless Chromium reload case. The test loaded the actual `worldLinkFromLocation`
module, removed an invite fragment into the current history entry's state,
performed a real page reload, and verified the same ticket and embedded
ZeroTier locator were restored while the ticket stayed out of the URL. It then
cleared history state and confirmed the previous invite no longer resolved.
This verifies browser history behavior in Chromium, not Flip7's live invite or
transport selection.

At 2026-12-29 07:10 UTC, a request to the live local world gateway's public
provider-config route returned HTTP 200 for the allowed ElseMesh origin and
reported configured Google, Facebook, and Telegram client IDs; their values
were not recorded. `go test ./accountd -count=1` and
`npm run test:account-provider-client` passed. The browser test uses a mock
world account gateway. These checks do not verify live provider sign-in,
callback, identity matching, or claim recovery.

At 2026-12-29 07:38 UTC, a short-lived spare invite was admitted by the live
headless browser probe after its local-network prompt was clicked. The page
logged local-region diagnostics and did not report an invalid dynamic-region
response, but it stayed in its connection-loading stage and no rendered scene
was assessed. The connection report had lost its selected route because `App`
had replaced `WorldConnector` with `LocalRegionConnector`. The implementation
now passes the owner connector's diagnostic snapshot through that replacement;
focused local-region and world-gateway Chromium tests pass. A second live
probe after deployment is needed to verify that the browser report exposes the
selected route and transport.

At 2026-12-29 07:43 UTC, the deployed diagnostic pass-through was verified in
the live host-side headless browser. After Chrome reported local-network access
as denied, the signed public invite gateway route connected with WebRTC and
the client recorded payload transfers. No invalid dynamic-region response
reason appeared. The browser did not complete scene loading within the probe
window, and this same-host check does not prove separate-network ICE or Flip7
rendering. The short-lived spare claim remains unbound and expires; the
player-1 invite was not used.

At 2026-12-29 07:49 UTC, Pi3's host-level check confirmed it is joined to the
shared ElseMesh ZeroTier network, its route to the current worldd private
locator uses ZeroTier, and both the ZeroTier worldd health endpoint and public
Funnel health endpoint returned HTTP 200. Pi3 has Chromium 92. These results
are connectivity evidence only; Pi3 was not used to assess graphics or
rendering and no invite was redeemed from it.

At 2026-12-29 07:58-08:05 UTC, Flip7's route table showed the shared ElseMesh
ZeroTier subnet on its ZeroTier interface. An ADB-triggered TCP connect from
Flip7 itself to the running worldd's embedded libzt gateway and configured
invite port succeeded. Pi3 was not in this path, and no invite bearer or
application request was sent. This verifies direct host-level TCP reachability
only; Flip7's browser route selection, invite admission, asset delivery, and
rendering remain unverified. The phone reported Dozing, so no browser or
display interaction was attempted.

At 2026-12-29 08:12-08:14 UTC, Pi3's route to the ZeroTier worldd locator was
classified as ZeroTier. Health requests from Pi3 returned HTTP 200 from both
the ZeroTier worldd locator and the public Tailscale Funnel hostname. These
are separate network-path checks only; no invite was redeemed, and Pi3 was
not used for browser or rendering assessment.

At 2026-12-29 08:20 UTC, Flip7 itself sent `GET /healthz` to the direct
worldd ZeroTier locator and received `HTTP/1.0 200 OK`. Pi3 was not in the
path and no invite bearer was sent. This verifies HTTP service reachability
from Flip7 over ZeroTier; browser Local Network Access, signed node-record
verification, invite admission, asset delivery, and rendering remain
unverified.

At 2026-12-29 08:30 UTC, `TestHTTPManifestAndAssetRequireValidInviteCapability`
passed for private, hybrid, and public delivery settings. It denies missing
and expired capabilities, rejects an asset outside the current selection, and
serves a selected asset with a valid capability. The full `go test ./worldd
-count=1` suite passed from the external build tree with network permissions.

At 2026-12-29 08:38 UTC, an unauthenticated `GET /api/world/manifest` from
Flip7 over the direct ZeroTier locator returned `HTTP/1.0 401 Unauthorized`;
the response contained no manifest document. No invite bearer was sent. This
confirms the live direct endpoint preserves manifest admission gating, but
does not verify successful invite admission or asset delivery.

At 2026-12-29 08:40 UTC, an unauthenticated direct request from Flip7 for a
nonexistent asset ID also returned `HTTP/1.0 401 Unauthorized`. The handler
checks admission before asset lookup, so this response did not include asset
bytes. No invite bearer was sent.

At 2026-12-29 08:43 UTC, Pi3 requested the manifest and a nonexistent asset
through the public Tailscale Funnel hostname. Both returned HTTP 401 without
an invite capability. This confirms the public fallback gateway preserves the
same worldd admission gate; no invite bearer was sent, and no content was
retrieved.

During a 2026-12-29 09:25-09:28 UTC headless Chromium probe using a short-lived
test invite, the browser clicked the explicit **Try ZeroTier route** action.
It attempted the invite's private locator and then contacted the public
Tailscale gateway; the signed node record reported `gatewayDataPolicy:
world-data`. The loader reached 16% but made no dynamic-region request to
worldd during the probe; it showed neither invite rejection nor the earlier
invalid-region error. This was the deployed browser bundle before the source
policy fix. It did not prove successful admission or scene loading; it exposed
that the region request still required direct WebRTC even when the owner had
approved public `world-data` delivery.

At 2026-12-29 10:11 UTC, a live Node 22 `WorldConnector` probe used a
short-lived invite against the running worldd and its public Tailscale Funnel
gateway. The client verified the signed manifest, completed invite admission,
received a session content capability, and requested the region catalog for
the regions selected by worldd. Diagnostics reported route `invite-gateway`,
transport `websocket`, and policy `world-data`; the selected catalog returned
HTTP 200 with 2,775 response bytes. The probe closed its presence session and
did not record the invite URL or selected region IDs. This was run on the same
host as worldd, so it verifies the source client and live WSS gateway path but
not a client on a separate internet connection. It did not test dynamic cell
payloads, static assets, CDN delivery, Flip7, or rendered content.

At 2026-12-29 10:53 UTC, Flip7 loaded the deployed browser bundle marked
`addadb3e` in an isolated virtual display while connected directly to the
shared ElseMesh ZeroTier network; Pi3 was not in the path. A fresh short-lived
invite passed avatar selection and began loading the world without the earlier
`invite_auth_required` failure. The browser diagnostics selected
`invite-gateway` over WebSocket with `world-data`; Local Network Access was
reported unavailable, so the browser did not use the ticket's private
ZeroTier locator. Diagnostics counted 6,582,830 worldd payload bytes and zero
CDN bytes. The loading screen remained at 16 of 123 starting items (37%) at
4:31, with no rendered scene. This verifies deployed invite admission and the
public WSS fallback from Flip7, but not browser-direct ZeroTier, completion of
dynamic-region loading, or a playable scene. The temporary invite URL was not
recorded.

At 2026-12-29 11:17 UTC, Pi3's route to the current worldd private locator used
ZeroTier. From Pi3, the signed node-record endpoint returned HTTP 200 and its
OPTIONS request returned 204 with the ordinary CORS origin header. This
confirms service reachability and standard CORS on that path; it does not
explain Flip7 Chrome's unavailable Local Network Access probe or prove the
Flip7 browser's direct route.

At 2026-12-29 11:54 UTC, Flip7's Rethink/ZeroTier network listing showed the
shared ElseMesh network active with an assigned `172.22.0.0/16` address. The
management SSH path was unavailable, but an authorized ADB connection allowed
read-only state inspection. Android reported the device locked and dozing,
with both physical displays off. No virtual display was created and no
browser or invite was launched. Network membership alone does not prove that
Chrome can use the private locator; the direct browser and rendered-scene
checks remain open until Flip7 is unlocked for the isolated-display test.

At 2026-12-29 12:30 UTC, Flip7 was unlocked and awake, and its ElseMesh
ZeroTier membership remained active. The old player-2 test link opened the
expired-invite recovery prompt, so it did not test admission. The temporary
scrcpy display was stopped and removed. On the worldd host, the ZeroTier
service was active but no host-system address in the shared `172.22.0.0/16`
range was assigned. That host-system observation alone does not determine the
status of the daemon's per-world libzt node.

At 2026-12-29 12:42 UTC, the browser's `verifySignedDocument` implementation
verified the current public `elsemesh.node/1` record and its signer identity.
Using the signed record's `zeroTierGateway` locator, Flip7 directly requested
worldd `/healthz` and received HTTP 200 in 2.04 seconds. No invite bearer was
sent. This confirms the per-world libzt route is reachable while the host's
system ZeroTier client has no shared-network address; rejoining that host
client is not required for this direct route. It does not verify browser
Local Network Access, invite admission, asset delivery, or rendering.

At 2026-12-29 13:17 UTC, a fresh 24-hour spare-player invite using that
verified per-world libzt locator and the public Funnel route was opened in
Chrome on Flip7's isolated virtual display. Existing player invites were not
replaced. The deployed page marker was `8e89c654`. The browser reached the
world-loading screen, but the live redacted connection report selected the
public invite gateway over WebSocket with `world-data`; Local Network Access
was `unavailable`, with no successful private browser route. It counted 7,024
worldd payload bytes, zero CDN bytes, and zero WebRTC/WebTransport message
bytes. The page remained at 7% without a rendered scene. The direct host-level
health check above and this browser result distinguish reachable libzt TCP
from Chrome's failed private-route preflight. Flip7's ADB transport later
disconnected, ending the virtual display; temporary captures and the DevTools
forward were removed. The bearer URL is not stored here.

At 2026-12-29 13:25 UTC, a read-only Rethink CLI query on Flip7 reported
Chrome's per-app policy as allowed with no firewall. This rules out a Rethink
package-policy block as the cause of the browser route difference; Chrome's
Local Network Access behavior remains unresolved.

At 2026-12-29 13:30 UTC, a read-only ZeroTier query on Pi3 showed both the
Modest Henry and ElseMesh networks online. Pi3 is therefore not a non-ElseMesh
client for the public-fallback invite test in its current state; its public
Funnel health response is connectivity evidence, not proof of an invite flow
without the shared ElseMesh overlay.

At 2026-12-29 13:36 UTC, Flip7's Termux shell sent an OPTIONS preflight with
Origin `https://elsemesh.org` to the signed per-world libzt node endpoint. It
returned HTTP 204 with standard `Access-Control-Allow-Origin` and
`Access-Control-Allow-Methods` headers. The response did not include the
legacy `Access-Control-Allow-Private-Network` header. This confirms the direct
HTTP endpoint's ordinary CORS response; it does not demonstrate Chrome's
Local Network Access permission or browser route selection.

On 2026-12-29, after the browser report gained a redacted private-route probe
status, the deployed page marker was `b58d4ab1` and the local worldd health
check returned 200. A fresh 24-hour spare-player-7 invite was created without
replacing another player's invite. The bearer URL is not stored here. An
isolated scrcpy virtual display was created on Flip7 and Chrome was launched
there. The captured recording frame showed a previously open no-ip page, while
SurfaceFlinger screenshots of the virtual display were black; ADB then stopped
responding and disconnected. Therefore this attempt does not verify that the
new invite opened, its private-route probe result, admission, or scene
rendering. No Pi3 route was used, and Flip7's current LSMASH membership was not
independently confirmed during this attempt. The task-owned scrcpy client and
Android server were stopped, the virtual display was removed, and both
physical displays were verified off.

At 2026-12-29 15:09 UTC, the friend-invite service was rebuilt with the default
`tools/build-server.sh` command and restarted at source revision `70d4d503`.
ZeroTier is included in this default `worldd` build. The installed binary's
SHA-256 matched the build artifact, the service returned HTTP 200 on its local
health endpoint after startup, and the public Funnel health endpoint returned
HTTP 200. The existing invite store remained on protocol v6.

Using that installed binary, a temporary invite for an unused test player was
created without `--invite-expires-in`. Its stored expiry was zero, confirming
that the default is no expiry. `--revoke-invite` then marked it revoked. The
ticket was not admitted or shared, and its bearer code was not recorded. The
full `go test ./worldd -count=1` suite passed from the external build tree.

At 2026-12-29, commit `fcf53120` added public-only invites for a `worldd`
binary built with `tools/build-server.sh --without-zerotier`. In those tickets
the four locator bytes are zero; pre-registered identity routes omit
`privateGateway`. Both variants built from the committed source and reported
the full revision: the default binary dynamically loaded its bundled
`libzt.so`, while the opt-out binary had no `libzt.so`. The `worldd` package
suite, `test/world-launcher.mjs`, and `test/world-portals.mjs` passed. The local
`test/world-gateway-e2e.mjs` also passed Chromium invite reload, bearer
admission, signed WorldID resolver lookup without a ticket locator, and
authorized asset delivery against its temporary local gateway and resolver.
This verifies the no-ZeroTier public route in a local fixture; it does not
verify an external Funnel, a separately hosted no-ZeroTier world, or a Flip7
session.

After deploying the default build at revision `fcf53120` on 2026-12-29, local
gateway health and the public Tailscale Funnel health endpoint both returned
HTTP 200. The existing invite-store hash was unchanged during deployment. A
separate 24-hour test invite was then created for the next unused player with
the signed `172.22.0.0/16` locator and public Tailscale gateway; its bearer URL
is not recorded here. Flip7's Modest Henry route result is still pending.

At 2026-12-29 16:25 UTC, Pi3's route to the current invite locator selected its
ElseMesh ZeroTier interface. From Pi3, the ZeroTier worldd health endpoint and
the public Tailscale Funnel health endpoint both returned HTTP 200. This is a
host-level route and reachability check only; it does not redeem the invite or
verify the browser's selected transport.

At 2026-12-29 16:28 UTC, `tools/build-server.sh --without-zerotier` also
cross-compiled `worldd` from source revision `c7c6d0fc` for Linux/arm64 and
Android/arm64. ELF inspection identified both as AArch64; the Linux output is
static, and the Android output uses `/system/bin/linker64`. Neither output
contains `libzt.so`. These were compile and artifact checks, not runtime tests
on either target.

At 2026-12-29 17:08 UTC, Pi3 reached the public Tailscale Funnel. Read-only
requests returned HTTP 200 for `/healthz`, 401 for `/api/world/manifest`, and
401 for a syntactically valid fake asset digest. This verifies current public
gateway reachability and pre-admission rejection from Pi3; no invite was
redeemed and no manifest or asset bytes were returned.

At 2026-12-29 17:16 UTC, Pi3's route lookup for the public Funnel hostname
selected `wlan0`, not the ElseMesh ZeroTier interface. This confirms that
Pi3's public-gateway requests use its ordinary internet route even while the
host may also be connected to ZeroTier. It does not establish a client run
with ZeroTier disabled or a browser invite session.

At 2026-12-29 17:19 UTC, focused `worldd` tests passed for per-visitor region
selection, provider descriptor filtering, and pre-admission content denial.
The fixtures verify that responses expose only selected entry/nearby region
IDs, omit provider-wide region scope and `candidateCount`, hide the map-graph
inventory route, and reject content requests without admission. This is
server-side fixture coverage; it does not verify a live browser response.

At 2026-12-29 17:29 UTC, the full `directoryd` Go package suite passed after
syncing source revision `c6b5c2df` to the external build tree. Its new route
regression test confirms that `GET /v1/nodes` is not mounted and `/healthz`
returns only service status. The suite also covers exact-WorldID provider
lookup and signed announcement validation. This is source-level coverage;
`directoryd` is optional and was not deployed or probed publicly in this check.

At 2026-12-29 17:34 UTC, the Cloudflare resolver test suite passed from the
external build tree at submodule revision `be9ac94`. Its new regression
assertion confirms that `GET /v1/nodes` returns 404 rather than a global
provider/world listing. No Worker deployment was performed for this test.

At 2026-12-29 17:44 UTC, the full `directoryd` Go package suite passed after
syncing source revision `c9a03798` to the external build tree. Regression
coverage verifies direct-IP lookup throttling, an aggregate loopback-proxy
lookup limit despite changed `X-Forwarded-For` values, and announcement
throttling before body validation. The source also limits validated updates
per signed node. `directoryd` remains optional and was not deployed publicly
for this check.

At 2026-12-29 17:50 UTC, the active friend-invite service was confirmed to
start `accountd` as a supervised child with the protected accountd config
directory. The config directories were mode `0700`; `FACEBOOK_APP_SECRET` and
`TELEGRAM_CLIENT_SECRET` were regular files at mode `0600`. Accountd health and
`/api/provider-config` both returned HTTP 200; Google, Facebook, and Telegram
client IDs were present, and no secret/token fields were returned. Since
accountd refuses to start when either configured secret is missing, the live
service state confirms those files were loaded. This verifies configuration
pickup, not a provider sign-in.

At 2026-12-29 17:54 UTC, `go test ./accountd -count=1` passed from the external
build tree after syncing source revision `d701c978`. The added test verifies
that value-only secret files are trimmed, while group-readable files and
symlinks are rejected. It does not exercise live provider token validation.

At 2026-12-29 17:57 UTC, the active service process tree was inspected without
printing environment values. The accountd child contained the Facebook and
Telegram secret variable names; neither the worldd child nor the supervisor
contained secret/token variables. The supervisor carried only public provider
IDs, and no cloudflared child was running in the stable-Funnel configuration.
This verifies the current secret-process boundary, not a live provider login.

At 2026-12-29 18:04 UTC, a separate 24-hour player-4 test invite was created
after local and public gateway health checks returned HTTP 200 and the signed
node record's private locator matched the active invite listener. The invite
store confirmed the ticket unrevoked and unclaimed until
2026-12-30 18:04:27 UTC. The existing player-3 friend invite remained
unrevoked and unclaimed. The test bearer URL was provided directly to the user
and is intentionally not stored here; it has not yet been redeemed.

At 2026-12-31 11:56 UTC, the managed worldd service was restarted with the
diagnostic-enabled binary from ElseMesh source revision `4547b98f`. The
installed binary reports that revision and matches the staged SHA-256; the
existing `libzt.so` matched the build copy. The service returned HTTP 200 from
loopback `/healthz` and remained active with its supervised accountd child.
The public page also served build marker `4547b98f` and the loading-screen
diagnostics button. A fresh no-expiry player-1 invite was created with the
current direct ZeroTier locator and public gateway fallback; the invite store
shows it active and unclaimed. Its bearer URL is not stored here. No browser
session has used it yet, so paired browser/server request traces and complete
scene loading remain unverified.

On 2026-12-31, the loading report was extended to retain the last 48 loader
progress updates and report detail-idle time, stage age, page visibility,
maximum visible animation-frame gap, and supported Long Task Timing counts.
This supplements the per-asset active/history records and correlated pending
requests already in the report, helping distinguish a stalled transfer or
install from progress callbacks ceasing or a busy/throttled browser main
thread. It does not identify a specific browser task by source; that still
requires the captured report and matching `worldd` request trace.

At 2026-12-31 12:49 UTC, the user systemd friend-invite service was active
with the diagnostic-enabled worldd process. Its journal contained startup
records from 11:56 UTC but no traced manifest, asset, or dynamic-region
requests afterward. This means there is no server request to correlate yet;
it does not rule out a browser connection failure before the first application
request. A new invite attempt and its downloaded browser report are still
needed to locate the failure.

At 2026-12-31 12:55 UTC, `node test/world-launcher.mjs` passed against the
current source. Its assertions confirm that an explicit retry restores the
same bearer ticket in the fragment, retains the embedded ZeroTier locator, and
preserves the public gateway fallback. This is source-level coverage; the
phone's reported retry behavior still needs a live reproduction.

At 2026-12-31 12:59 UTC, Pi3 reached the current Tailscale Funnel hostname
through `wlan0` and its ordinary Wi-Fi gateway. `/healthz` returned 200, while
unauthenticated manifest and syntactically valid asset requests returned 401.
No invite or asset credential was used. This confirms public cross-network
reachability and pre-admission denial from Pi3; it does not verify invite
admission, browser loading, or rendered content.

At 2026-12-31 13:01 UTC, the Funnel hostname's resolved IPv4 addresses all
used Pi3's `wlan0` route. A read-only egress check returned different public
addresses from Pi3 and the worldd host. Together, these observations confirm
that the preceding Pi3 requests used its separate ordinary-internet egress,
not the shared ElseMesh ZeroTier route. The observed public addresses are not
stored here.

On 2026-12-31, `PROJECT-DIRECTION.md`'s invitation section was aligned with
the current compact ticket, no-expiry-by-default, ZeroTier-first, public
fallback, and accountd design. `npm run test:roadmap-progress` passed and
reported valid percentages for both roadmap TODO entries. This checks roadmap
formatting, not invite runtime behavior.

At 2026-12-31 13:13 UTC, six focused `worldd` Go tests passed from the
external build tree after syncing the committed source. Coverage included
denial of content before invite admission, HTTP manifest/asset capability
checks, non-expiring invite validity until revoke/link, explicit ticket expiry,
and linked-identity reuse. These tests verify source behavior, not an admitted
browser session over the public or ZeroTier routes.

At 2026-12-31 13:31 UTC, the external production build succeeded after source
revision `90339532` added specific browser diagnostic reasons for malformed
dynamic-region replies. `node test/world-streaming.mjs` and
`node test/connection-diagnostics.mjs` passed from the synced build tree. The
GitHub Pages workflow completed successfully, the public page reported build
`90339532`, and its `FrameWorkMeter-BR3XkmCS.js` bundle contained all six
specific response-validation reason codes. This proves deployment of the new
diagnostic categorization, not the cause of the still-unreported phone load.

At 2026-12-31 13:34 UTC, the supervised friend-invite service remained active.
Its journal had no `worldd request trace` entries after the 13:31 diagnostic
deployment. This gives no new server-side request to correlate and does not
rule out a connection failure before a traced application request.

At 2026-12-31 13:39 UTC, a redacted read of the active friend-invite store
found one player-1 invite record, unrevoked, unclaimed, non-expiring, and not
expired. The bearer URL and stored verifier were not printed. The existing
invite remains available for the Flip7 diagnostic run.

At 2026-12-31 13:43 UTC, Pi3's route to the invite's embedded ZeroTier
locator selected Pi3's ElseMesh ZeroTier interface, and a TCP connect to the
worldd listener succeeded. The probe closed without sending application data
or an invite credential. This verifies Pi3's direct ZeroTier route and
listener reachability, not browser admission or world loading.

At 2026-12-31 13:45 UTC, Pi3 fetched the listener's public signed-node-record
endpoint over that same ZeroTier route and received HTTP 200. No invite or
world-content request was made. This confirms that the direct locator can
serve its pre-admission provider record from Pi3; it does not verify browser
Local Network Access permission, owner-pin validation, invite admission, or
scene loading.

At 2026-12-31 13:48 UTC, the same endpoint returned HTTP 200 with
`Access-Control-Allow-Origin: *` when requested with `Origin:
https://elsemesh.org`. A browser-shaped OPTIONS request returned 204 and
allowed GET/OPTIONS. From the synced build tree, `node test/world-directory.mjs`
and `node test/connection-help.mjs` passed. Current [Chrome Local Network
Access guidance](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)
says permission prompts plus standard CORS headers govern LNA; the older
`Access-Control-Allow-Private-Network` PNA header is not a requirement for new
code. This reduces the likelihood that the missing legacy header explains the
Flip7 failure, but does not verify Flip7's actual browser permission flow.

At 2026-12-31 13:53 UTC, unauthenticated manifest and syntactically valid
asset requests over Pi3's verified direct ZeroTier route both returned HTTP
401. No invite or content capability was sent. This verifies that direct
ZeroTier reachability does not bypass admission for those HTTP routes; it does
not exercise invite redemption or browser loading.

At 2026-12-31 13:56 UTC, Pi3's ordinary internet route queried the resolver
for the active invite world's exact WorldID and received HTTP 200. The JSON
contained only `worldId` and one `providers` entry; the returned WorldID
matched, and no manifest or asset field was present. The provider record was
discarded after checking the response shape. This verifies current exact-ID
route discovery, not browser-side signature validation or resolver failover.

At 2026-12-31 14:15 UTC, GitHub Pages workflow `52978739203` completed
successfully for source revision `433fbcdab3d53705ee69a8ee23e14a494899f573`.
The host's installed friend-invite `worldd` was then updated to that revision
and its user service restarted without changing the persistent invite store.
The service returned to `active/running`, and its local `/healthz` returned
HTTP 200. The new server binary includes invite-admission request tracing.
No browser admission request has reached it since restart, so there is not yet
a paired admission trace or a diagnosis of the phone's earlier stalled load.
A direct page request from this host's command-line HTTP client returned 403;
the successful Pages workflow proves deployment, but the live browser bundle
was not independently inspected from this host.

At 2026-12-31 14:18 UTC, Flip7's Rethink ZeroTier state reported the ElseMesh
network `OK` with its `172.22.0.0/16` managed route. Android's route lookup for
the worldd locator selected that route on `tun1`. A separate remembered
ZeroTier network was also active, but the direct worldd destination selected
the ElseMesh route. The new player-1 invite embeds that direct locator; the
previous unclaimed player-1 ticket was replaced. The phone has not yet opened
the new link, so this is route evidence only, not an invite or scene-load test.

At about 2026-12-31 14:29 UTC, Chrome on Flip7 opened the fresh player-1 invite
on a scrcpy virtual display. The client selected the private ZeroTier route,
WebSocket transport, and `world-data` policy. `worldd` traces show successful
invite admission and manifest responses, followed by completed dynamic-region
responses with HTTP 200, 206, and 204. The browser report showed 16 of 123
startup assets complete, one active work item in `installing`, no pending
gateway requests, a visible page, a maximum visible frame gap of 143 ms, and a
single 136 ms long task. The item had not updated for about 74 seconds. This
locates the stall after the region requests, in browser-side asset/scene
installation; it does not identify the exact awaited operation. The report's
128-entry request history contained only frequent `presence.update` heartbeats,
which had evicted the content request records. Revision `2a33a5f6` omits those
heartbeats from detailed history and adds install checkpoints for material
adapter preparation, GLB parse/build, texture fetch/decode/GPU upload, geometry
construction, and scene insertion. Focused diagnostics, GLB-range,
local-region, world-package, and production-build checks passed from the
external build tree. A new live capture after browser deployment is still
needed to identify the exact stalled install phase.

After browser revision `2b5d43d4` was deployed, a repeated invite attempt
failed at 16% with `spawn_unavailable` before startup work began. The browser
report contained successful invite, manifest, and region requests but omitted
the initial `presence.update`, because all presence traffic was excluded from
its request history. The daemon also did not trace presence requests, so the
server-side denial could not be correlated with the browser report. Source
instrumentation now records only the one-time spawn-admission request as
`presence.admit`, exports its safe failure code, and emits matching `worldd`
start/completion traces with the same request ID. Routine presence heartbeats
remain omitted, and the trace excludes spawn positions and credentials. Source
revision `967438d5` was built and installed; the friend-invite service
restarted active, local `/healthz` returned `{"status":"ok"}`, and installed
`worldd` plus `libzt.so` checksums matched the build. GitHub Pages workflow
`52995090894` completed successfully for the revision. No fresh browser run
has yet produced a matching admission report and daemon trace.

At 2026-12-31 16:15 WET, the host could no longer see Flip7 through the
available ADB servers, so a fresh virtual-display capture could not start.
Termux SSH also presented a host key different from the one already pinned;
that key was not removed or accepted. No device network state or screen input
was changed during this check. The invite store then contained one unexpired
player-1 bearer ticket. Source review showed the browser's early admission
path supplied only the authored spawn even when the world permits a spawn
radius. Revision `72b56e3a` now supplies ordered nearby candidates for atomic
selection by `worldd`, anchors the radius to the selected entry point, and
collision-checks the selected position after loading the corresponding
collision data. Focused world-spawn, presence-session, hosted WebGPU routing,
and `worldd` entry-point admission checks passed; the production client build
also completed. The updated `worldd` and matching `libzt.so` were installed,
the service restarted active, and local `/healthz` returned 200. GitHub Pages
workflow `53000850306` completed successfully. A fresh Flip7 browser run is
still pending because no paired ADB server currently sees the device and the
stored Termux SSH host key was not bypassed.

At 2026-12-31 16:42 WET, after confirming the restarted daemon's current
ZeroTier locator, a fresh no-expiry player-1 bearer invite was issued for the
spawn-allocation build. The invite store contains one active no-expiry
player-1 bearer ticket. Its bearer URL was sent directly to the user and is
not stored in this repository; no browser result has been observed yet.

At 2026-12-31 17:16 WET, Flip7 became visible through the existing ADB
transport. A fresh virtual display was created. Its first ElseMesh tab showed
stale client build `67a53bd5`; the live index reported build `861e9a7e`. A
cache-busted navigation loaded `861e9a7e`, and the daemon logged successful
`visitor.challenge`, `invite.admit`, `manifest.get`, and two `region.get`
requests. No `presence.admit` or `asset.get` trace followed in this capture,
and no browser diagnostics report was collected. The Chrome target mapping
changed during inspection and the virtual display returned to an unrelated
existing tab, so this run does not verify complete scene loading or prove the
browser's selected route. The scrcpy session and temporary DevTools forward
were stopped; the device was put back to sleep and the disposable captures
were removed. A clean Flip7 render, direct ZeroTier route proof, and a paired
browser diagnostics report remain outstanding.

Source review found another possible wait before presence admission: `App`
awaits `chooseWorldAdmission` after loading the manifest. When the browser has
no saved avatar-option choice, that code shows an avatar picker before it
creates `WorldPresenceSession`. The active world manifest has multiple avatar
options, so the absence of a `presence.admit` trace is consistent with a
pending choice, but the Flip7 browser report was not collected and this is not
confirmed as the cause of the run's stop.

For the 20:05 WET loading screenshot, the current friend-invite service
journal contains no `worldd request trace` entries from 19:55 through 20:20.
The newest available browser-related traces are from 17:16 WET: challenge,
invite admission, manifest, and two dynamic-region reads all completed. This
does not identify the later stall: it may have used browser cache/CDN/peer
delivery, stopped before a worldd request, or belong to a separate browser
run. A matching browser diagnostics report is still required.

At 2026-12-31 18:25 WET, the live embedded `worldd` startup journal identified
its direct ZeroTier browser gateway and port. The previous host-level
`zerotier-cli` query was empty because the service uses its own embedded libzt
node; the `worldd` startup entry is the correct source for this ticket
locator. The invite store already had linked claims for player 1, so a new
no-expiry player-2 bearer invite was issued without replacing those claims.
Offline decoding confirmed player number 2, the embedded ZeroTier locator,
owner pin, and public Tailscale Funnel fallback. The store records the ticket
active with no expiry; the bearer URL is not stored here. A Funnel `/healthz`
request returned HTTP 200. At the latest Rethink CLI snapshot, Flip7's
ElseMesh ZeroTier network was `OK`; Modest Henry was not listed. No browser
redemption has been observed yet.

Also on 2026-12-31, Flip7's Rethink-managed ElseMesh network reported `OK`,
and a host-level HTTP request from Flip7 to the invite's embedded ZeroTier
gateway returned 200. This confirms the device can route to the live worldd
gateway over the shared overlay. It does not show that Chrome granted Local
Network access, selected that route, admitted the invite, or loaded the scene.

A read-only Android AppOps query on 2026-12-31 reported Chrome's
`ACCESS_LOCAL_NETWORK` as `allow` and also retained an earlier rejection
timestamp. The OS app-op is currently allowed; the origin-specific Chrome
permission and browser route selection were not inspected, so the earlier
Local Network denial is not established as the cause of the current stall.

On 2026-12-31, after syncing the committed source to the external build tree,
`node test/world-gateway-e2e.mjs` passed with host access for isolated
Chromium. It verified invite-ticket restoration after reload, browser-key
authorized peer asset delivery, tampered-chunk rejection and owner fallback,
peer negotiation-failure fallback, injected post-answer ICE-failure fallback,
hybrid CDN delivery and fallback, established-peer-close recovery, no-peer
recovery, default-off and opted-in browser uploads, and signed resolver/WSS
delivery. The sandboxed attempt failed before test assertions because Chromium
could not open its DevTools socket; the rerun with the repository-required
host access exited successfully. The post-answer ICE case is simulated, not a
natural ICE/NAT failure. This fixture does not establish independent-network,
public CDN, or Flip7 behavior.

The cache-retention update was committed as `2e696bfa`; its focused
`local-region-disk-cache`, `local-region-connector`, and `world-asset-cdn`
tests passed, and the production browser bundle built successfully. GitHub
Pages run `53021448909` completed successfully, and a live `https://elsemesh.org/`
fetch reported build `2e696bfa`. This verifies source-to-site deployment, not
OPFS behavior on Flip7 or a live first-visit CDN download.

After the cache-retention change, the isolated Chromium
`node test/world-gateway-e2e.mjs` was rerun from the external build tree with
host access and exited successfully. It rechecked invite reload, admitted
asset delivery, peer transfer and failure recovery, hybrid CDN delivery, and
signed resolver/WSS routing. The ICE failure remains simulated; this run does
not verify natural ICE/NAT behavior, OPFS retention on a device, or public CDN
delivery.

At 2026-12-31 20:04 UTC, Flip7 was reachable through ADB and SSH. Its Rethink
ZeroTier CLI reported ElseMesh `OK` at an assigned `172.22.0.0/16` address and
the existing management overlay `OK`; Modest Henry was not listed. Android's
route table still contained `10.111.222.0/24` on `tun1`, so that interface
entry alone is not evidence that Modest Henry is currently active. A request
from Flip7 to the live world's embedded ZeroTier gateway returned HTTP 200;
the public Tailscale Funnel health endpoint also returned HTTP 200. These are
host-level reachability results, not Chrome route selection, invite admission,
or scene-rendering results.

A fresh player-3 bearer invite was created with a 24-hour expiry and both the
direct ZeroTier locator and public Funnel fallback. Offline decoding confirmed
the player number and both routes; the ticket is active in the invite store.
Its bearer URL is not stored here. Flip7 is currently dozing with the
notification shade in focus. No app was launched and no display was woken; an
isolated browser invite run remains pending.

At 2026-12-31 20:14 UTC, the friend-invite `worldd` system service was active.
Its journal contained no invite, manifest, region, presence, or asset request
traces after the player-3 test link was sent. This does not establish whether
the link was opened; it only means no corresponding request had reached the
trace-producing `worldd` paths by that check. The browser diagnostics report
and a completed Flip7 scene load remain pending.

At 2026-12-31 20:19 UTC, a no-cache fetch of the live ElseMesh homepage
returned HTTP 200 and HTML containing the loading-screen **Download
diagnostics** button. The served HTML referenced the `76c6343a` application
shell revision and had `Last-Modified: 2026-12-31 20:17:43 UTC`. This confirms
the deployed page exposes the diagnostics control, but does not prove that
Flip7 has loaded this page or exercised the button.

At 2026-12-31 20:26 UTC, Pi3 reached the configured public Tailscale Funnel
health endpoint over HTTPS and received HTTP 200 on port 443. This confirms
public-gateway reachability from the separate host; it does not verify invite
admission, asset delivery, or browser scene loading.

At 2026-12-31 20:33 UTC, the host-installed ZeroTier firewall helper was
tightened to exclude loopback-only worldd UDP sockets from its dynamic
`worldd_zerotier_ports` set. Its 30-second systemd timer is active. The live
set now contains only the externally bound worldd UDP transport port, and a
post-sync HTTP health request from Flip7 to the embedded ZeroTier gateway
returned 200. This confirms the direct host-level route still works after
removing the unnecessary loopback-port allowance; it does not establish
Chrome route selection, invite admission, or scene loading.

At 2026-12-31 20:39 UTC, a fresh read-only UPnP/IGD query on the host's LAN
found no discoverable device. This does not rule out manual router forwarding
or other upstream NAT configuration.

At 2026-12-31 20:41 UTC, Pi3's public IPv4 egress was distinct from this
host's. TCP probes from Pi3 to the host's public IPv4 on the known SSH,
Tailscale HTTPS, accountd, region-provider, and worldd TCP listener ports all
reported closed or filtered. The public Funnel hostname remains a separate
reachable route. This does not determine UDP reachability, manual router
mappings, or all upstream NAT behavior.

At 2026-12-31 20:47 UTC, the committed libzt `main` source was synchronized
to its external build tree and `make -j2 port-statistics` succeeded. The
example compiles against `zts_node_get_port_source_stats`; this does not prove
runtime packet attribution. Source review of ZeroTierOne's `exp3` branch
confirmed that stats rows use the authenticated packet-origin NodeID with the
observed IP endpoint, while direct/relayed hop values remain mutable route
observations. Live concurrent-peer and direct-versus-relayed attribution
checks remain unverified.

At 2026-12-31 21:03 UTC, a forced rebuild of the committed ZeroTierOne `exp3`
source completed and `zerotier-selftest` exited 0, including its rolling
security-threat-window test. An earlier incremental binary failed that test;
its external-tree objects predated the rolling-window source. The rebuilt
selftest is general regression evidence, not a test of authenticated-origin
NodeID attribution or direct-versus-relayed packet reporting.

At 2026-12-31 21:10 UTC, a focused ZeroTierOne selftest was added for two
distinct peer IDs sharing one observed IP/UDP endpoint. It verifies separate
IP/NodeID and endpoint rows and distinct observed direct/relayed counters.
`make -j2 selftest` and `make -j2 zerotier-cli` both succeeded, and the full
selftest exited 0. Commit `95920143d` was pushed to the personal fork's
`exp3` branch. This verifies aggregation and CLI compilation; it does not
verify that live packet authentication feeds the correct NodeID into those
rows.

At 2026-12-31 21:49 UTC, a follow-up check found Flip7 visible through its
existing ADB connections, but Android reported the device locked and dozing;
no virtual display or browser was started. The friend-invite worldd service
was active, and its newest request traces remained from the earlier
17:16 UTC browser run (challenge, invite admission, manifest, and two region
responses). A fresh no-expiry player-4 invite was issued without replacing
the active player-2 or player-3 tickets; its bearer URL was sent to the user
and is not stored here. The focused browser diagnostics test passed. A paired
Flip7 report is still needed to identify the stage and active work item from
the reported `16 / 86` stall; the device must be unlocked before that isolated
virtual-display run.

At 2026-12-31 22:11 UTC, Flip7 was unlocked and a fresh scrcpy virtual display
was created. Chrome opened an existing non-incognito browsing session instead
of an isolated browser context, so the invite was not opened and no ticket was
submitted. The task-owned scrcpy client was stopped, its virtual display was
destroyed, and the temporary host and device captures were removed. The
player-4 invite remains active with no expiry. Do not retry navigation through
the existing browser session; obtain an isolated browser context or have the
user open the invite and download the report.

At 2026-12-31 22:18 UTC, `node test/world-streaming.mjs` and
`node test/world-rendezvous.mjs` both exited 0. The streaming test verifies
that malformed dynamic-region replies retain a specific safe failure reason
in the browser report; the rendezvous test verifies large region responses
are reassembled from ordered WebRTC chunks. This confirms current protocol
validation and diagnostics coverage, but does not identify the earlier
Flip7 runtime failure because that run has no paired browser report or
matching worldd trace.

At 2026-12-31 22:22 UTC, `node test/world-cdn-publisher.mjs`,
`node test/world-asset-cdn.mjs`, and `node test/world-provider-cdn-export.mjs`
all exited 0. They cover credential-free static-directory staging, publisher
receipt validation, provider revision pinning, browser digest/size checks,
and cache policy. These are local fixtures only: no external CDN was
published, no Cloudflare account or credential was used, and no cold browser
download from a live static origin was verified. The active world manifest
remains private.

At 2026-12-31 22:33 UTC, Flip7 was joined to `modest_henry` and remained
connected to the shared ElseMesh network. Rethink reported the Modest Henry
network `OK`, `allowDefault: true`, and an advertised `0.0.0.0/0` route via
Pi3's overlay address `192.168.194.3`; Pi3's ZeroTier CLI confirmed that
address is assigned to its Modest Henry interface. Flip7's observed public
IPv4 egress matched Pi3's in the same check. This verifies the default-route
and egress path through Pi3; it is a connectivity check, not an invite,
browser transport-selection, or graphics result.

At 2026-12-31 22:37 UTC, Flip7 was switched back to the shared ElseMesh
network and Modest Henry was disabled through Rethink. The ZeroTier CLI
reported ElseMesh `OK` at `172.22.229.130/16`, Modest Henry no longer
appeared as joined, and Flip7's observed public egress no longer matched
Pi3's. This restores the direct ElseMesh network for its separate visual and
invite checks; no browser invite was opened during either route test.

At 2026-12-31 22:42 UTC, credential-free GET checks from Pi3 through the
active public Funnel returned 200 for `/healthz` and the signed node record,
and 401 for `/api/world/manifest` and a syntactically valid asset path. This
rechecks the public discovery versus admitted-content boundary from a host
outside the hosting LAN; it does not verify a valid invite, asset download,
or browser-selected transport.

At 2026-12-31 22:45 UTC, a read-only fetch of the live public node-record
response from Pi3 showed the current Tailscale Funnel origin, `world-data`
gateway policy, and a private gateway in the configured `172.22.0.0/16`
range. The advertised public gateway field did not contain the old Quick
Tunnel host. This checked the response fields; it did not independently
verify the node-record signature or prove browser route selection.

At 2026-12-31 22:48 UTC, a credential-free HTTP GET from Flip7 to the live
worldd health route through its direct shared ElseMesh ZeroTier locator
returned 200. This confirms host-level direct reachability from the device;
it does not show Chrome selecting that route, admitting an invite, or loading
the world.

At 2026-12-31 22:51 UTC, the live public node-record response fetched from
Pi3 passed the repository's `verifySignedDocument` Ed25519 verification for
`elsemesh.node/1`. Its signed route fields matched the current Tailscale
Funnel and private ZeroTier hosting configuration. This verifies the record
signature and fields; it still does not establish Chrome route selection or
invite admission.

At 2026-12-31 22:54 UTC, credential-free account-proxy GET checks from Pi3
with the allowed ElseMesh Origin returned 200 for `/api/provider-config`,
200 for `/api/challenge`, and 401 for `/api/me` without a session. The
provider-config JSON contained only `protocol`, Google client ID, Facebook
App ID, and Telegram client ID fields; no secret or token field was present.
This verifies the public config/challenge/session boundary, not a real
Google, Facebook, or Telegram sign-in.

At 2026-12-31 22:58 UTC, the committed source was synchronized with `cpto -r`
to the external ElseMesh build tree and `go test ./accountd -count=1` exited
0. This verifies accountd's local provider-verification and session test
suite; it does not establish a live Google, Facebook, or Telegram login.

At 2026-12-31 23:11 UTC, the active friend-invite `worldd` journal had no
request traces later than 17:16 UTC. The current service is configured with
embedded libzt: it joined the shared network at `172.22.251.0`, advertised
`http://172.22.251.0:42901` as its ZeroTier browser gateway, and bound its
underlying UDP transport to port 34576. The active nftables input rule allows
that dynamic `worldd_zerotier_ports` set on the physical Wi-Fi interface; this
is the libzt transport path, not a host TCP listener on the virtual address.
The player-4 invite remains unclaimed, unrevoked, and has no expiry. The
reported later loading screenshot has no matching server request trace in the
available journal, so its browser route and failing asset/region cannot yet be
correlated. A fresh browser **Download connection report** is needed to match
request IDs and identify whether loading stopped before a request reached
`worldd`, during a pending request, or in browser-side cache/asset installation.

At 2026-12-31 23:16 UTC, `node test/world-gateway-e2e.mjs` passed twice in a
row from the external build tree. Both runs covered invite reload, authorized
browser-key WebRTC transfer, tampered-chunk rejection, ICE and negotiation
fallbacks, CDN delivery, owner fallback, cache seeding, and resolver-discovered
gateway access. An earlier run had fallen back successfully to the owner but
reported zero peer bytes; these two passes do not establish that the earlier
peer-transfer failure is fixed or explain the separate Flip7 stall.

At 2026-12-31 23:27 UTC, the loader report control was changed to remain
available before connection diagnostics initialize. A click now exports the
loader stage and progress history even without a connection snapshot, with
`connectionDiagnosticsAvailable: false`. `npm run build` and
`node test/connection-diagnostics.mjs` passed in the external build tree.
GitHub Pages deployment `53055130936` succeeded for commit `9714f3b2`; a
read-only check of `https://elsemesh.org/` returned the matching commit tag,
visible loader button markup, and a JavaScript bundle containing the new
availability field. A fresh Flip7 report is still needed to match the
reported stall with browser and worldd requests.

At 2026-12-31 23:34 UTC, the report assembly was extracted into a pure helper
and covered for both pre-connection and connected reports; the test also checks
that the initial loader markup exposes the control. The new
`test/connection-diagnostics-report.mjs` and existing
`test/connection-diagnostics.mjs` both passed from the external build tree.
GitHub Pages deployment `53055861988` succeeded for commit `afb2f115`; a
read-only fetch confirmed the matching commit tag, visible report button, and
deployed report helper. This guards the early-loader export path; the live
Flip7 stall still needs a fresh downloaded report for request correlation.

At 2026-12-31 23:34 UTC, there were still no friend-invite worldd request
traces newer than 17:16 UTC. The accepted-packet counter on the host's dynamic
libzt UDP firewall rule had advanced by one packet since the earlier check;
that aggregate counter cannot attribute packets to Flip7. Flip7's configured
SSH route to `192.168.192.7:8022` failed its network handshake, and the
configured USB ADB serial was absent. No device browser was opened and no
invite was used. Current device-side route and browser diagnostics therefore
remain unavailable until Flip7 is reachable or its user supplies a report.

At 2026-12-31 23:43 UTC, client diagnostics schema v6 added a bounded history
of WebRTC connection, ICE connection, and ICE gathering states plus the latest
selected candidate-pair type, transport protocol, relay protocol, and rounded
RTT. Browser candidate addresses, ports, candidate strings, and ICE server
URLs are omitted. `npm run build`, the diagnostics and early-report tests, the
signaling WebRTC integration test, and the full `node
test/world-gateway-e2e.mjs` passed from the external build tree. The signaling
fixture verified that a selected host-to-server-reflexive UDP pair is captured
while candidate IPs stay out of the report. Live Flip7 report capture and
direct ZeroTier world rendering remain unverified.

At 2026-12-31 23:45 UTC, GitHub Pages deployment `53057212683` succeeded for
commit `c43d4263`. A read-only fetch confirmed the live page commit tag and
diagnostic button; its loaded secondary browser bundle returned 200 and
contained the v6 protocol, ICE-state and candidate-pair fields. The main entry
bundle does not contain these strings because the transport module is split
into a separate chunk. This verifies publication, not Flip7's runtime report.

At 2026-12-31 23:53 UTC, the browser gateway fixture was extended to include
the connection diagnostics in its result and require an injected failed ICE
setup to appear as `connectionState: failed`. The first full E2E run stopped
later at the opt-in visitor-cache upload with a timing validation error
(`outlives-admission`); the same full test passed on immediate rerun, including
the new failed-state assertion and all subsequent fallback cases. Treat the
upload timing result as intermittent and not fixed. These local runs still do
not identify the separate Flip7 stall.

At 2026-12-31 23:59 UTC, the upload-grant timing issue was traced to
`presence.update` reporting a 120-second presence refresh deadline as
`contentCapabilityExpiresAt`, even though the admitted content capability and
the signed peer grant remain valid to the invite's own expiry. `worldd` now
reports the actual capability expiry; `presenceTTL` still independently
controls live-player cleanup. The bearer capability test now checks the full
expiry on initial admission and every refresh. That focused Go test passed,
and the full browser gateway E2E passed, including opt-in cache upload and the
injected ICE-failure report assertion. An ordinary sandbox run of the full
`worldd` Go package suite failed eight WebRTC/host-network tests because
libp2p could not query route interfaces (`netlinkrib: operation not
permitted`). The same full suite passed when rerun with the repository-required
elevated network access at 2027-01-01 00:01 UTC.

At 2027-01-01 10:16 UTC, startup diagnostics were split into
`invite-admission`, `entry-selection`, and `presence-admission` phases so an
idle browser report distinguishes provider authorization, a pending visitor
choice, and a pending worldd presence request. Production build,
`test/connection-diagnostics.mjs`, `test/world-avatar-options.mjs`,
`test/world-rendezvous.mjs`, and the full `test/world-gateway-e2e.mjs` passed
from the external build tree. This verifies phase handling and regression
coverage; live Flip7 report capture remains outstanding.

At 2027-01-01 10:56 UTC, a read-only scan of the current friend-invite
`worldd` journal found a startup exchange at 00:20:51: visitor challenge,
invite admission, and manifest all completed, followed by two successful
dynamic-region responses (HTTP 200). No later asset or peer-asset request
traces were present in the scanned journal. There is no matching browser
report, so this exchange cannot be identified as the reported Flip7 stall;
the absent traces also cannot distinguish CDN delivery, browser cache, or
browser-side preparation/install. A fresh Flip7 report is still required to
pair the browser work ID and request IDs with server-side traces.

At 2027-01-01 11:00 UTC, the host ADB server returned an empty device list.
No Flip7 virtual display was created and no physical display was touched.
This is only a device-availability check; it supplies no new browser or
rendering evidence and leaves the live Flip7 diagnostic capture outstanding.

At 2027-01-01 11:32 UTC, the external build-tree checks
`test/world-cdn-publisher.mjs`, `test/world-cdn-origin-verifier.mjs`,
`test/world-provider-cdn-export.mjs`, and `test/world-asset-cdn-browser.mjs`
all passed. The browser test used a local HTTPS origin and verified shared
immutable-asset caching and cache priority; publisher fixtures used local
output and fake Wrangler executables. No Cloudflare credentials, remote
bucket, or remote CDN upload were used. This verifies credential-free local
staging and browser behavior, not a live first-visit download from an
operator-controlled CDN.

At 2027-01-01 11:36 UTC, the external build-tree checks
`test/world-streaming.mjs`, `test/local-region-startup-cells.mjs`,
`test/world-asset-cdn.mjs`, `test/world-texture-priority.mjs`, and
`test/local-region-camera-cells.mjs` all passed. These cover cache admission
by importance, view and through-portal asset selection, texture workload
priority, camera-frustum cell selection, and cancellation/fallback behavior.
`world-streaming.mjs` deliberately injects a WebTransport reset and confirms
WebSocket recovery; the warning in its output is expected. This verifies the
local selection and cache logic, not rendered movement or portal transitions
on Flip7.

At 2027-01-01, source-tree checks `node test/connection-help.mjs` and
`node test/world-launcher.mjs` passed. The first confirms ZeroTier onboarding
is only constructed for relevant direct/public connection failures with a
valid shared-network ID. The second confirms an explicit retry retains the
same invite ticket and embedded ZeroTier locator, with any public gateway
preserved as fallback. These focused checks do not replace the outstanding
Flip7 live connection and rendering tests.

At 2027-01-01, source-tree checks `node test/world-portals.mjs`,
`node test/world-view-cells.mjs`, and
`node test/world-streaming-incremental-components.mjs` passed. They cover
portal crossing/orientation, frustum-based cell selection, and incremental
component installation with collision and nearby-content priority. They do
not verify live movement, cache eviction under a real browser workload, or a
rendered portal transition on Flip7.

At 2027-01-01, Pi3 reported `OK` membership on the shared ElseMesh ZeroTier
network. A route lookup to the current worldd private address selected Pi3's
ElseMesh interface, and a direct `/healthz` request returned HTTP 200. This
confirms the present Pi3-to-worldd overlay path at the host level; it does not
exercise invite admission, browser transport selection, or graphics, and Pi3
remains unsuitable for visual-performance conclusions.

At 2027-01-01 12:02 UTC, a separate player-6 test invite was created with an
explicit 24-hour expiry, the embedded ZeroTier locator, and the existing
public HTTPS gateway. The invite store showed it unclaimed and unrevoked.
From Pi3, `/healthz` returned HTTP 200 over both the private ZeroTier route
and public Funnel route. This is only route preflight; invite redemption,
browser route selection, content loading, and Flip7 rendering remain
unverified. The bearer URL is intentionally not stored in this repository.

At 2027-01-01, after clarifying route and asset-delivery error wording,
`node test/world-rendezvous.mjs`, `node test/connection-help.mjs`, and
`node test/world-asset-cdn.mjs` passed from the source tree. These confirm
transport fallback, its onboarding trigger, and CDN policy validation remain
unchanged.

At 2027-01-01, the repository Markdown roadmap scan found that every explicit
TODO or roadmap item in the project documentation already includes a `% done`
value. The scan excluded this chronological evidence file and third-party
documentation; no percentage edits were needed.
