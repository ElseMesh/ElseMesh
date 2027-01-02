# Internet exposure and gateway security

## Browser site

The static browser application is public. Invite tickets are credentials and
belong in the URL fragment, not the query string: fragments are not sent in the
initial request to the website host or CDN. After parsing, the app removes the
fragment from the visible URL and retains the validated bearer ticket in the
current history entry's state for same-entry reload recovery. The page sets a
no-referrer policy before loading subresources. The Cloudflare zone for
the site also applies `no-referrer`, `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, one-year HSTS, and an enforced CSP. The CSP
limits scripts to same-origin code plus the Google and Facebook sign-in
libraries, blocks plugin objects and injected base URLs, and prevents framing.
It allows HTTPS/HTTP/WebSocket connections because invite-selected world
gateways can be on different hosts; those endpoints still require signed
provider verification and invite admission. Styles allow inline declarations
for existing pages. Keep third-party and world content out of script execution
paths. The Cloudflare zone rule excludes the Telegram callback path so its
nonce-based CSP remains intact. These headers are Cloudflare configuration and
must be kept in sync with this policy when the zone is changed.

## Public resolver

WorldID lookup is intentionally public so an invite can locate its provider.
The resolver returns signed route records only, never a world manifest, asset,
or admission credential. ZeroTier private locators are restricted to IPv4
addresses in `172.22.0.0/16`.

The Worker applies a per-IP rate-limit binding to public lookups. Cloudflare's
binding is approximate and per edge location, so it is abuse control rather
than a strict global quota. Each lookup also scans at most 256 provider-index
keys, bounding KV work independently of the rate limiter.

## World gateways

Cloudflare Tunnel, Tailscale Funnel, and operator-managed HTTPS gateways are
public transports. Funnel membership, request IPs, and tunnel URLs do not
authenticate a player. `worldd` requires an invite or accepted portal handoff
before it returns manifests, assets, regions, or gameplay. Health and signed
provider-route metadata are public liveness/discovery data.

WebSocket, browser-host, and optional WebTransport connections share the
worldd gateway's process-local admission limits. Direct requests are limited
to 128 active connections globally, eight per remote address, and 30 new
connections per address per minute. Requests arriving from a loopback reverse
proxy use one aggregate bucket because forwarded client-address headers are
not trusted: that bucket permits at most 128 active connections and 300 new
connections per minute. Public browser-gateway WebSocket writes have a
10-second deadline so a client that stops reading cannot hold a response
worker indefinitely. Browser-host and optional rendezvous WebSocket writes
have five-second deadlines. WebTransport permits at most three concurrent
request streams per session. These limits bound ordinary application work;
they are not a volumetric DDoS defense and do not coordinate across multiple
worldd processes. HTTP asset responses have a separate cap of 128 concurrent
streams globally and eight per direct remote address. Requests from loopback
reverse proxies share the 128-stream global bucket; excess requests receive
429 with a short `Retry-After`.

Keep the worldd HTTP listener on loopback behind an HTTPS/WSS gateway. If a
world owner exposes the native libp2p or WebRTC UDP listeners directly, open
only the ports needed for that hosting mode in both the host firewall and
edge router. A listening socket alone does not establish that it is reachable
from the public Internet; verify the host firewall, router/NAT, and public
address separately.

## Current worldd HTTP route inventory (source review, 2026-12-29)

These routes are mounted by `server/worldd/main.go`. Route presence does not
imply public access to world content; every hosted world enables invite
protection.

| Route | Methods | Exposure and checks |
| --- | --- | --- |
| `/healthz` | no explicit method restriction | Public, no-store, returns only `status: ok`. |
| `/.well-known/elsemesh/node` | `GET`, `OPTIONS` | Public signed node record; lookup rate-limited. Other methods return 405. |
| `/api/lookup?worldId=…` | `GET`, `OPTIONS` | Public provider discovery for the requested WorldID; rate-limited and bounded. It returns provider IDs and authority metadata, not a manifest or asset list. |
| `/api/world/manifest` | `GET` | Requires a valid world content capability and a node authorized to serve the manifest. Response is `private, no-store`. |
| `/api/assets/<sha256>` | `GET`, `HEAD` | Requires a valid world content capability, an owner or active content-cache grant, a manifest-declared asset, and a verified local asset file. Caps concurrent streams at 128 globally and eight per direct remote address; proxied streams share the global cap. Responses are private and immutable for up to 30 days. |
| `/api/world/roles/revocations` | `GET`, `PUT`, `OPTIONS` | Browser `GET` returns 404. `PUT` is rate-limited and accepts only a bounded, strictly decoded, owner-signed, current-serial revocation document. |
| `/api/world/player-identities` | `POST`, `OPTIONS` | Owner node only; bounded, no-store, Ed25519-account-key-signed registration or revocation; exact-world owner grant must include `world.players.manage`, and fresh owner revocation state is required. Stores only a world-scoped identity hash. Uses the shared signed-write rate limit. |
| `/api/world/proposals` | `POST`, `OPTIONS` | Always mounted; returns 503 when the owner proposal inbox is not configured. When enabled, owner node only, with bounded body, signed submission validation, and shared signed-write rate limit. |
| `/gateway` | WebSocket upgrade | Exact allowed browser Origin, connection and message limits, and a 10-second server write deadline. Establishes a session; manifest, asset, region, and gameplay requests still pass their own admission and scope checks. |
| `/browser-host` | WebSocket upgrade | Exact allowed browser Origin, connection/message limits, and five-second server write deadline. A nonce challenge and signed world registration are required before the host is installed. |
| `/api/provider-config`, `/api/challenge`, `/api/session`, `/api/session/facebook`, `/api/auth/telegram/start`, `/api/auth/telegram/callback`, `/api/me`, `/api/world-identity`, `/api/me/key`, `/api/logout`, `/api/account` | delegated to accountd | Mounted only when `--accountd-url` is configured, using an explicit path allowlist. Provider-token verification and account/session policy remain in accountd. |
| `/v1/*` | region-provider methods | Mounted on this listener only when a region provider is configured without a directory URL, public gateway, or ZeroTier network. Enforces path/method limits, exact Origin policy when an Origin is supplied, content-capability checks, and admitted presence/selection checks for region content. |
| `/gateway-webtransport` | WebTransport | Mounted only when the separate WebTransport listener is configured; shares the world gateway's connection and application admission limits. |
| `/debug/zerotier/paths` | `GET` | Mounted only with `--zerotier-path-diagnostics`; rejects non-loopback peers, non-loopback Host values, and forwarded-address headers. Returns physical path strings plus authenticated source-endpoint counters for the requested 40-bit peer ID. Direct/relayed counters are observations from the mutable ZeroTier hop field, not identity proof. |

The delegated accountd methods are: `GET` for `/api/provider-config`,
`/api/challenge`, `/api/me`, and `/api/world-identity`; `POST` for
`/api/session`, `/api/session/facebook`, `/api/auth/telegram/start`,
`/api/auth/telegram/callback`, and `/api/logout`; `DELETE` for
`/api/me/key` and `/api/account`. A bare `GET` to the world gateway's Telegram
callback path therefore returns 405 by design. This is separate from the
public callback relay at `https://elsemesh.org/api/auth/telegram/callback`,
which handles the provider's browser redirect and returns 400 to a bare GET.

This inventory describes source-level route registration and guards. It is not
proof that every optional route is enabled or reachable on a particular host.
For deployment, compare the effective `worldd` command line and listeners,
reverse-proxy routes, host firewall, and router/NAT rules against this table.

## Optional directoryd HTTP routes (source review, 2026-12-29)

`directoryd` is a separate optional process and defaults to a loopback listener.
If an operator places it behind public HTTPS, its source routes are:

| Route | Methods | Exposure and checks |
| --- | --- | --- |
| `/healthz` | `GET` | Public, no-store, reports only `status: ok`. |
| `/v1/announce` | `POST` | Accepts a bounded signed node/manifest announcement only after validating the node signature, owner-signed manifest, and provider grant; 2 MiB request cap, 60 requests/minute per direct IP or 600 per loopback-proxy aggregate, and six validated announcements/minute per signed node. Registry entries and stored JSON have fixed size caps. |
| `/v1/worlds/<WorldID>` | `GET`, `OPTIONS` | Public provider lookup for the exact requested WorldID; 60 requests/minute per direct IP or 600 per loopback-proxy aggregate. No global world listing. Returned provider records remain signed and must be verified by the browser. |
| `/v1/zerotier/<networkID>/<nodeID>` | `GET`, `OPTIONS` | Targeted lookup for the exact network and node IDs; 60 requests/minute per direct IP or 600 per loopback-proxy aggregate. Only providers whose signed manifest is discoverable are returned. This is not a network-wide node listing. |

There is no `/v1/nodes` inventory endpoint. The former route returned every
registered signed provider and their WorldIDs; no in-repo client used it. The
endpoint and registry count in `/healthz` were removed so
public lookup remains scoped to an already known WorldID or node locator.
Process-local limits ignore forwarded-address headers and group loopback proxy
requests into one bucket; they do not coordinate across directoryd instances
or replace reverse-proxy protection against volumetric traffic. This is
source-review evidence; `directoryd` is not part of the current supervised
world gateway deployment.

## Live audit snapshot (2026-12-24)

The public website returned HTTP 200 with one-year HSTS, the documented CSP,
`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and
`Referrer-Policy: no-referrer`. The Telegram callback's bare GET returned 400
with `no-store`, `no-referrer`, `nosniff`, frame denial, and its restrictive
CSP. The resolver's GET health check returned 200; a malformed world lookup
returned 400 and a valid unknown WorldID returned an empty 200 response. A
HEAD request to `/healthz` returns 404 because that Worker route accepts GET.

Through the active public HTTPS gateway, the signed node-record route returned
200, unauthenticated manifest and asset requests returned 401, and account
challenge requests returned 200 for the configured ElseMesh origin and 403
for an unrelated origin. The public provider configuration contained only its
protocol and provider client-ID fields; it contained no secret or token field.
No world assets were published to any CDN, and no Cloudflare account was used
for world asset delivery.

A separate internet host also reached the active public gateway: `/healthz`
returned 200 and unauthenticated manifest and asset requests returned 401.
This verifies the HTTPS gateway from outside the hosting LAN; it does not
verify the Flip7 route through that host or the router/NAT path for the
ZeroTier UDP socket.

The host's Tailscale Funnel also proxies to the loopback worldd listener. From
Pi3, `/healthz` and the signed node-record route returned 200; unauthenticated
manifest, asset, and `/api/me` requests returned 401; public provider config
returned 200; and GET `/api/world/proposals` returned 405. The Funnel endpoint
is public transport, not player authentication. This checks selected paths
through Funnel from a second host; it is not an exhaustive route, load, or
penetration test.

On the host, `worldd` HTTP, `accountd`, the region provider, and cloudflared's
metrics listener were bound to loopback. The effective nftables
`inet filter`/`INPUT` chain has a drop policy, with explicit exceptions for
established traffic, loopback, ZeroTier transport, and selected host-network
services. `worldd` HTTP is not one of those exceptions. A bounded TCP connect
scan from Pi3 to the host's observed outbound IPv4 address found the sampled
listener ports filtered, but the host's Wi-Fi address is private and that
outbound address may belong to upstream NAT. This does not verify inbound
router/NAT mappings, another public address, or LAN reachability. The active
HTTPS options are Tailscale Funnel and a supervised accountless Quick Tunnel,
both configured to forward only to the loopback `worldd` listener. The Quick
Tunnel is used for transport rather than CDN delivery and has no uptime
guarantee.

The Facebook and Telegram client secrets and the account database were mode
`0600`; their containing directories were mode `0700`. Resolver, Telegram
callback, accountd, invite-admission, region, response-chunking, and gateway
limit tests passed in the external build tree. These checks found no
unauthenticated manifest or asset response and no provider-secret exposure.
They are not a full external penetration or load test: provider sign-in with
real accounts, large-scale abuse resistance, external router/NAT reachability
of ZeroTier UDP, and the Flip7 invitation path remain unverified.

## Listener and firewall reconciliation (2026-12-24)

A later socket inventory found wildcard listeners owned by ZeroTier, I2P, and
the host's proxy/relay stack in addition to the loopback ElseMesh services.
Process ownership was confirmed with elevated `lsof`; these listeners do not
belong to `worldd`, `accountd`, or the region provider. The active native
`inet filter`/`INPUT` chain still has policy `drop`. Its narrow exceptions
allow the configured worldd ZeroTier UDP ports and selected ZeroTier transport
traffic; I2P listener ports are explicitly dropped on Wi-Fi, and the proxy
listeners are limited to specific forwarding or LAN cases. The separate
iptables compatibility `INPUT` chain reports `ACCEPT`, so it is not the
authoritative policy for this host.

A bounded TCP-connect probe from Pi3 to the host's current public egress
address found the sampled ZeroTier, I2P, proxy/relay, and worldd ports not
open. This confirms those TCP ports were not reachable through that sampled
path at that time; it does not rule out UDP exposure, an alternate router/NAT
mapping or public address, or another ingress interface. No firewall or
service state was changed.

## Current Quick Tunnel route checks (2026-12-24 16:51 UTC)

Through the active supervised Quick Tunnel, an untrusted Origin received 403
for `GET /api/provider-config`, 403 for the account-session CORS preflight,
and 403 for the WebSocket upgrade. The configured `https://elsemesh.org`
Origin received 204 for the same account preflight and 101 for the WebSocket
upgrade. The allowed WebSocket probe sent no application frame and closed only
after the client timeout; this verifies the handshake Origin check, not player
admission. `GET /debug/zerotier/paths` returned 404 and `GET
/api/world/proposals` returned 405. Unauthenticated manifest and asset
requests returned 401. The signed node record and provider configuration
remain public by design. `/api/world-identity` returned 404 on the running
older binary; the source fix is tested but pending deployment. No invite
credential was used in these checks, and no CDN was involved.

## Live audit snapshot (2026-12-27)

The host's active Tailscale Funnel proxies `https://machine.tailnet.ts.net`
to the loopback worldd HTTP listener. Through that URL, GET `/healthz` and
`/.well-known/elsemesh/node` returned 200; unauthenticated
`/api/world/manifest` and a syntactically valid `/api/assets/<sha256>` path
returned 401; `/api/lookup` returned only `worldId`, `providers`, and
`authority`; `/api/world/roles/revocations` returned 404; `/api/world/proposals`
returned 405; and the ZeroTier debug path returned 404 because it is not
mounted by this service. The account proxy returned 200 for public provider
configuration from the allowed ElseMesh Origin and 401 for `/api/me` without
a session. Source inspection confirms provider configuration contains only
provider client IDs, and accountd is bound to loopback. `ss` showed accountd
on `127.0.0.1:39102`, worldd HTTP on `127.0.0.1:45465`, and the Tailscale
HTTPS listener on `tailscale0`; worldd's embedded libzt gateway port remains
on loopback in the host socket table.

The signed node record still advertises the old Quick Tunnel origin
`https://example.trycloudflare.com`, which did not resolve
during this audit. The active Player 1 test invite explicitly uses the
working Tailscale Funnel URL, so this stale advertisement does not change that
invite; generic resolver routes and registered-player invites may still select
the stale origin. The running service is supervised by the Cloudflare tunnel
wrapper. A production Linux/amd64 `worldd` built with default options and
required locator generation has been built but not installed while the phone
invite is available.

The resolver Worker source has a per-IP/per-provider rate-limit binding,
strict signed-record validation, an exact-WorldID lookup, and a 256-key scan
cap; its focused Node test passed. From this host, the deployed `workers.dev`
health and WorldID lookup requests received Cloudflare HTTP 403 error 1010
before a Worker response was available. This does not distinguish an edge
rule from an egress-specific block and does not prove that browsers are
blocked. Worker observability is not enabled in the checked-in Wrangler
configuration. No account or Cloudflare credentials were read.

At 2026-12-27 23:04 UTC, a fresh read of the public signed node record still
advertised the old `trycloudflare.com` gateway while continuing to advertise
the direct ZeroTier locator. The Tailscale Funnel checks at 23:06 UTC
confirmed that Funnel itself was reachable. The active user service still
starts the Cloudflare-tunnel supervisor, so the checked-in Tailscale-oriented
systemd example has not yet been applied to this live service. Invites that
carry the Funnel origin directly avoid this stale resolver route; new generic
resolver-based connections may still receive it. The live service was left
running while its unexpired Player 1 invite awaits the requested device test.

These observations verify selected live paths and admission gates, not an
exhaustive penetration test, high-volume abuse resistance, or Flip7 gameplay.
The Flip7 SSH endpoint was unavailable during this audit, so the current
device network and egress route remain unverified.

## Player management and bridge checks (2026-12-29 03:35 UTC)

After deploying the current `worldd` revision, Pi3 reached
the public Tailscale Funnel route. `GET /api/world/player-identities` returned
405, an `OPTIONS` request from the configured ElseMesh Origin returned 204,
and an empty unsigned JSON `POST` returned 403 with the validation error for
the missing world sign-in ID. The request contained no provider token,
account key, role grant, invite ticket, or identity value and did not mutate
the player store. Source and focused tests separately cover the accepted
owner-granted, account-key-signed registration/revocation format. This does
not verify that the browser's real owner flow succeeds.

The loopback region provider returned 200 for `/healthz` and its presentation
logo. This confirms service liveness and one static route only; it does not
prove that a visitor's selected dynamic region or complete scene renders.

## Live Funnel admission and Origin recheck (2026-12-27 23:06 UTC)

Read-only checks through the active Funnel returned 200 for `/healthz`, the
signed node record, `/api/lookup`, and `/api/provider-config`; unauthenticated
manifest and well-formed asset requests returned 401, `/api/me` returned 401,
and `GET /api/world/proposals` returned 405. The lookup response for an
unknown WorldID contained only `worldId` and `providers` (no manifest or
asset inventory). Provider configuration returned the Google, Facebook, and
Telegram public client identifiers; no provider secret was present.

For `OPTIONS /api/session`, the configured `https://elsemesh.org` Origin
received 204 and `https://example.invalid` received 403. With an HTTP/1.1
WebSocket handshake, the unrelated Origin received 403. The configured Origin
received 101 Switching Protocols; the probe sent no WebSocket application
frame and closed after a three-second timeout. The initial HTTP/2 probe was
not treated as WebSocket evidence because the gateway uses the HTTP/1.1
Upgrade handshake. These checks cover selected endpoint and Origin behavior,
not invite redemption, an exhaustive route inventory, or load resistance.

## Browser extension input review (2026-12-27 23:39 UTC)

Source review found that the documented `WorldNavigator` widget inserted a
world-supplied inline SVG with `innerHTML` and copied world-supplied colors to
a CSS custom property. No production module currently imports this widget,
but its public API guide allows world code to supply these values. Revision
`a533c315` now rebuilds icons from allowlisted basic SVG elements and
presentation attributes, drops active/foreign elements and external
references, bounds input size and tree size, and restricts marker colors to
non-referencing CSS color forms. The focused `node --test
test/world-navigator.mjs` passed in the external build tree with source and
build files byte-identical. This closes the identified widget input path; it
is not a complete browser-side injection audit.

At 2026-12-27 23:44 UTC, a follow-up review found that the built-in `icon()`
helper also passed raw strings beginning with `<svg` through unchanged and
interpolated its extra class argument into SVG markup. Revision `abd2593e`
removes raw-SVG passthrough and accepts only simple class-name tokens in both
`icon()` and `brandMark()`. Revision `ea047860` adds these cases to the
existing navigator test. The combined focused test passed from the external
build tree with the changed source and test files byte-identical.

## World extension isolation review (2026-12-28 01:30 UTC)

Review found that signed world JavaScript extensions originally ran in an
ordinary same-origin Worker. A Worker has no page DOM, but it can use
same-origin IndexedDB and network APIs, so a signed extension could reach
ElseMesh browser storage or send requests despite being outside the engine
object graph.

The host now runs each extension Worker in a hidden iframe with
`sandbox="allow-scripts"` and an opaque origin. Its CSP denies network,
while the opaque origin isolates site storage and the iframe sandbox removes
other document capabilities; nested Worker constructors are disabled in the
extension Worker. The parent and extension communicate through the existing
bounded JSON message protocol. The isolated Chromium test
seeded a sentinel in the page's account-key IndexedDB store and verified the
extension saw `origin: "null"`, could not read the sentinel, could not send a
fetch request, and could not create a nested Worker. It also checked that no
request reached the test endpoint. The live local `worldd` browser test passed
with a real invite, signed extension asset, App activation dispatch, and
teardown. Unit tests and the production browser build passed.

This verifies the boundary in the tested Chromium build only. Other browser
engines remain unverified, and the worker deadline is still needed to bound
extension CPU use. This does not claim isolation from browser-engine
vulnerabilities.

## Signed node-record request limit (2026-12-28)

Source review found that `/.well-known/elsemesh/node` signed a fresh public
record for every GET without applying a request limit. GETs now share the
existing bounded world-lookup budget: 60 requests per minute per directly
observed client IP, or 600 per minute across loopback-proxied requests.
Excess requests receive HTTP 429 and `Retry-After: 60`. CORS preflight remains
available and does not consume the GET budget. Focused `worldd` HTTP tests
verify successful signed responses through the limit, the 429 response and
headers, and the preflight behavior. This limits repeated signing work; it is
not a general volumetric denial-of-service defense.

## Account API source review (2026-12-28)

`accountd` defaults to an ephemeral loopback listener; the owner may override
that address, so deployment must keep the service behind the `worldd` HTTPS
proxy. `worldd` mounts only the explicit browser API paths, not an unrestricted
reverse-proxy prefix. `accountd` enforces exact configured browser origins,
requires a matching origin-bound challenge for provider sign-in, caps JSON
requests at 16 KiB, applies per-client and aggregate loopback-proxy sign-in
limits, and bounds active challenge state. World-identity lookup, key removal,
and account deletion require a valid bearer session; logout removes the
submitted session token. Provider configuration exposes public client
identifiers only. The full `go test ./accountd -count=1` suite passed in the
external build tree. This is a source and unit-test review; the current live
listener address and a live sign-in flow were not checked in this pass.

## World resolver source review (2026-12-28)

The Worker exposes health, signed provider announcements, exact-WorldID route
lookup, an explicitly public ZeroTier-node lookup, and the optional signaling
WebSocket. Announcement bodies are capped at 2 MiB and accepted only after
signed node, manifest, and optional authority documents are verified. The
configured rate-limit binding covers announcements, lookups, and signaling;
provider records and indexes expire after 30 days. WorldID lookup returns
signed provider routes without manifests or asset inventories. ZeroTier-node
lookup includes only records whose signed world policy permits discovery.

The signaling Durable Object verifies an active registered rendezvous host,
requires a fresh host proof, caps each room at 32 visitors, bounds signaling
frames and SDP/candidates, and expires pending or idle sockets. It forwards
connection setup only; world data remains on the direct peer path or a
worldd-advertised gateway. `npm test` passed from the external build tree.
This verifies the checked-in Worker behavior, not the current deployed Worker
configuration, Cloudflare service limits, or resistance to distributed load.

## Optional ZeroTier path diagnostics (2026-12-28)

When `--zero-tier-path-diagnostics` is enabled, `worldd` mounts the path
diagnostic handler on its HTTP mux. The handler rejects requests unless both
the socket peer and request Host are loopback, and it rejects forwarding
headers before querying libzt. It returns fresh physical peer path strings
with `Cache-Control: no-store`; non-loopback, forwarded, and public-host
requests are denied before the path query. The full `worldd` package test run
includes checks for those denials. This remains available to other local
processes and is not an authenticated user-facing API.

## Tailscale Funnel checks from Pi3 (2026-12-28 01:55 UTC)

The active Tailscale Funnel status mapped `https://machine.tailnet.ts.net`
to `http://127.0.0.1:45465`. The current `worldd` and `accountd` listeners
were both loopback-only (`127.0.0.1:45465` and `127.0.0.1:39102`). The friend-
invite user service still launches the Cloudflare Quick Tunnel supervisor as
well, so both public ingress mechanisms are currently active; this check did
not alter or restart either one.

From Pi3 over SSH, the Tailscale Funnel returned 200 for `/healthz` and the
signed node record, 401 for unauthenticated manifest, asset, and account
session requests. The provider-config endpoint was checked only from the
hosting machine and returned 200; its body was not printed. These checks
confirm the external HTTPS path and selected admission gates from Pi3, not
invite redemption, asset delivery after admission, exhaustive endpoint
coverage, or the Pi3 ZeroTier egress route.

At 2026-12-28 02:17 UTC, handshake-only WebSocket probes from Pi3 through the
same Funnel returned 403 for `Origin: https://untrusted.example` and 101 for
the configured `https://elsemesh.org` origin. Neither probe sent an
application frame or invite credential, so this verifies Origin admission
only, not world access.

## World proposal submission review (2026-12-28)

The public proposal POST is mounted only when the owner proposal inbox is
available and the local node matches the signed world owner. It accepts a
bounded 16 MiB request, applies a six-per-minute per-client limit, and caps
the private inbox at 256 MiB and 4096 entries. Every submission must carry an
owner-signed role grant targeting the submitting Ed25519 account key, a fresh
owner-signed revocation state, an account-key signature over the canonical
submission, and operations allowed by the grant scopes. This endpoint queues
proposals for owner review; it does not apply them or grant world admission.
The full `worldd` package test run passed, including signed proposal,
tampering, revocation, scope, and denial coverage. This is source/test
evidence; no live proposal was submitted through the public gateway.
At 2026-12-28 02:24 UTC, a zero-byte POST from Pi3 returned HTTP 400 before
any proposal body or signature was supplied.

## Live account challenge Origin check (2026-12-28 02:37 UTC)

At 2026-12-28 02:37 UTC, account challenge requests through the Tailscale
Funnel returned 403 with an untrusted Origin and 200 with the configured
`https://elsemesh.org` Origin. The successful challenge body was discarded;
this verifies the live origin gate and proxy route, not provider sign-in.

## Deployed resolver check from Pi3 (2026-12-28 02:42 UTC)

An initial Pi3 lookup to the `workers.dev` resolver returned Cloudflare 403
because the probe used Python's default User-Agent. Cloudflare documents that
Browser Integrity Check can block default library signatures on `workers.dev`
with Error 1010; this is generated before Worker code runs ([Error 1010](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1010/), [`workers.dev` Browser Integrity Check](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)).
Repeating the read-only request with the documented descriptive application
User-Agent returned 200 from `/healthz` and 200 for the running world's exact
WorldID lookup. The lookup returned one provider and only `worldId` and
`providers` JSON fields; the record body and WorldID were not printed. This
confirms the deployed resolver route works for this client when it identifies
itself appropriately; it does not verify provider sign-in or invite admission.
A separate Pi3 check using Go's default `Go-http-client/1.1` User-Agent also
returned 200 from `/healthz`, so the Python-specific block does not by itself
show that worldd's resolver announcements are blocked.

## Signed role-update request limit (2026-12-28 02:33 UTC)

Source review found that the public `PUT /api/world/roles/revocations` route
bounded request size and verified owner signatures but did not rate-limit
parsing and validation work. It now shares a six-per-minute per-client signed
world-write budget with proposal submissions. Reverse-proxied callers share
one aggregate loopback bucket, since their forwarding headers are not trusted.
The focused handler test verifies the 429 and `Retry-After: 60` response before
document parsing; the full `worldd` package suite passed.

The current `worldd` build `be650b32` was installed and the running
service restarted with its invite store intact. Local checks returned 200 for
`/healthz`, 401 for an unauthenticated manifest request, and 400 for a
zero-byte role-update request. No role document was submitted. This verifies
the deployed route and admission gate; rate-limit behavior is covered by the
focused test rather than a live burst against the admin endpoint.

## Live route inventory spot check from Pi3 (2026-12-28 04:57 UTC)

From Pi3, the active Tailscale Funnel returned 200 for the signed node record.
Its record advertised the same Funnel origin currently configured on the
service, `gatewayDataPolicy: world-data`, and a direct ZeroTier locator. An
unauthenticated request for `/api/world/manifest` returned 401. No invite
credential or asset was requested. This confirms the live record and manifest
admission gate for these two paths; it is not an admitted invite/asset test or
an exhaustive comparison of proxy, host firewall, and router configuration.

## Refreshed gateway and host-listener check (2026-12-28)

Read-only checks against the currently active Funnel returned 200 for health
and signed node metadata, 401 for an unauthenticated manifest request, and
403 for provider configuration with an unrelated Origin. Funnel status maps
only `/` to the loopback `worldd` HTTP listener. The `worldd` HTTP gateway,
`accountd`, and the dynamic-region provider are bound to loopback in the host
socket inventory; the separate libzt UDP transport socket is bound to the
Wi-Fi interface and is covered by the explicit `worldd-libzt` firewall rule.
`accountd` and the region provider are not directly exposed by Funnel.

The native `inet filter` input chain currently has a `drop` policy. Its
`worldd-libzt` allowance is limited to the configured ZeroTier UDP port set on
the Wi-Fi interface. Socket ownership checks also found host-managed
ZeroTierOne and Squid listeners outside the ElseMesh service. Their existence
does not establish public reachability: the native input chain has
interface/address-specific proxy allowances and drops unmatched new traffic.
No firewall or service state was changed. This check did not probe every
listener from an independent public host or inspect upstream router/NAT
configuration, and it did not test an admitted invite or asset transfer.

## Current public-route admission spot check (2026-12-28 10:45 UTC)

From Pi3, the public Funnel returned 200 for the signed node record and
provider configuration, 401 for unauthenticated manifest and asset requests,
and 403 for `/api/challenge` with `Origin: https://untrusted.example`. The
provider-config response body was discarded. This is a selected-route check,
not an exhaustive route or load audit. A route lookup for a resolved Funnel
address selected Pi3's WLAN interface;
that lookup does not prove which address curl used. Pi3's direct request to
the invite's private ZeroTier locator timed out because the ElseMesh ZeroTier
interface was down and no active `172.22.0.0/16` route was installed. Neither
check verifies Flip7's Modest Henry egress or an admitted invite session.

## Deployed gateway hardening check (2026-12-28 11:25 UTC)

The supervised service now runs the `worldd` build from
revision `a928b656`. Its HTTP asset handler limits active responses to 128
globally and eight per direct remote address; loopback-proxied responses share
the global bucket. Browser-gateway writes have a 10-second deadline, while
browser-host and rendezvous writes have five-second deadlines. After restart,
local health returned 200, the signed node record retained the same private
locator, unauthenticated manifest access returned 401, and Pi3 fetched the
public Funnel node record with HTTP 200. The existing player-5 invite remained
active and unclaimed. The build succeeded, but invite redemption and admitted
asset transfer were not exercised here. Focused Go tests verify per-client,
global, and shared-proxy limiter accounting and capacity release; they do not
simulate slow readers or assert a live HTTP 429 under server saturation.

## Post-deployment socket and NAT review (2026-12-28 13:36 UTC)

After deploying `worldd` revision `397f9397`, the host socket
inventory showed the browser HTTP gateway on loopback only, `accountd` on
loopback only, and the libp2p TCP/UDP port on loopback only. The process also
owns a distinct UDP transport socket on the Wi-Fi interface for embedded
libzt. `tailscale funnel status` maps only the public HTTPS root to the
loopback worldd HTTP listener.

The native `inet filter` input chain has policy `drop`. Its `worldd-libzt`
exception accepts UDP on the Wi-Fi interface only for the current port set
`{37510, 42901}`; the active libzt transport socket is on 37510, while the
42901 TCP/UDP sockets are loopback-bound. This is an intentional ZeroTier
transport allowance, distinct from exposing the HTTP gateway on Wi-Fi. A
read-only `upnpc -l` query found no IGD device. The host firewall may filter
SSDP replies, and no upstream router configuration was inspected, so this
does not establish whether manual or upstream NAT mappings exist. Public
Funnel reachability is verified; direct ZeroTier UDP reachability through the
upstream router remains unverified.

## Refreshed exposure check (2026-12-28 14:25 UTC)

Read-only checks confirmed the same host boundary: the Tailscale Funnel exposes
only `/` to the loopback `worldd` HTTP listener; `accountd` and the libp2p TCP
listener remain loopback-bound; and the active `inet filter` input chain still
has a `drop` policy with only the configured ZeroTier UDP allowance for the
libzt transport. No UPnP IGD was discovered. Pi3 again received 200 from the
signed node record and health endpoint and 401 from the unauthenticated world
manifest. Upstream/manual router mappings and an admitted Flip7 session remain
unverified, so this is not a complete Internet-exposure audit.

At 2026-12-28 14:45 UTC, a targeted TCP probe from Pi3 to the host's public
egress address could not connect to ports 39102 (`accountd`), 42901 (libp2p),
or 45465 (`worldd` HTTP). The address itself was not recorded. This is
consistent with their loopback-only binds and the Pi3 route observed at that
time; it does not test the ZeroTier UDP transport, every possible port, or
manual/upstream router mappings.

## Independent public-ingress recheck (2026-12-28)

A later read-only probe checked 17 sampled TCP ports corresponding to current
non-loopback listeners from Pi3. Every connection timed out. The host and Pi3
reported different public egress addresses, so this was not a same-NAT
hairpin check. The native host input policy remains `drop`, and `upnpc -l`
reported no UPnP IGD. This supports that the sampled TCP listeners were not
reachable through that public path at that time; it does not prove that no
manual router mapping exists, and it does not assess UDP reachability. The
worldd ZeroTier UDP allowance remains intentional and needs a protocol-aware
external test if direct public UDP reachability must be established.

## External port scan and current host policy (2026-12-29 00:22 UTC)

From Pi3 on a separate internet connection, an Nmap TCP SYN scan of the
hosting host's top 1000 TCP ports found no open ports. A targeted UDP scan of
ports `53, 80, 443, 1900, 6771, 9935, 9993, 42901, 42902, 54716, 55455`
reported `open|filtered` with no response for every port. UDP silence cannot
distinguish a listener from a firewall drop, so this is not proof those ports
are closed. The live `inet filter` INPUT chain still has policy `drop`; its
worldd ZeroTier exception is limited to UDP ports `{42901, 42902}` on the
wireless interface. `upnpc -l` again found no IGD device. Funnel status maps
only `/` to `http://127.0.0.1:45465`. Manual router/NAT rules were not
inspected, and admitted browser or asset traffic was not tested in this scan.

At 2026-12-29 00:27 UTC, Pi3 scanned every TCP port present in the host's
current non-loopback listener snapshot, including nonstandard ports outside
Nmap's top 1000. All responded as `filtered` with no response; no listener was
reachable on that public path. At 00:28 UTC, a follow-up UDP scan of the
current wildcard sockets, including UDP 41641 for Tailscale and 42902 for
worldd, returned `open|filtered` with no response. At 00:29 UTC, the same
probe covered the ZeroTier and qBittorrent Wi-Fi-bound UDP ports 30494, 54716,
and 55747; these also returned `open|filtered`. This is inconclusive for UDP.
The host's external address was not stored. These scans do not inspect manual
router/NAT rules or prove whether the permitted worldd UDP socket is reachable
by a valid ZeroTier or WebRTC packet.

At 2026-12-29 00:43 UTC, Pi3 fetched `/api/provider-config` through Funnel with
`Origin: https://elsemesh.org` and received HTTP 200. Its response contained
only protocol and Google/Facebook/Telegram client-ID fields; it had no
secret- or token-named fields. The public `elsemesh-config.js` contains only
the resolver bootstrap URL, so provider IDs are supplied by the selected
world's accountd. This verifies credential-free configuration delivery, not
an end-to-end sign-in with any provider.

At 2026-12-29 02:41 UTC, the host's Funnel status still showed an active public
HTTPS route to a loopback listener. From Pi3, `GET /healthz` returned HTTP 200
and an unauthenticated `GET /api/world/manifest` returned HTTP 401. Pi3 was
connected to the shared ElseMesh ZeroTier network. The host's external
ZeroTierOne CLI was not joined to that network; the live signed node record
also advertised a private libzt locator. This verifies the public Funnel
response path and manifest admission gate from Pi3, not invite redemption or
authenticated assets. No Cloudflare service was used for this check.

On 2026-12-29, Pi3 fetched the signed node record and tested its
advertised private locator. `ip route get` selected Pi3's ElseMesh ZeroTier
interface and `172.22/16` source; `/healthz` returned HTTP 200 and an
unauthenticated `/api/world/manifest` returned HTTP 401. This verifies the
libzt-backed private route from a ZeroTier member and the manifest admission
gate. It does not verify a browser's direct transport selection, a valid invite,
or authenticated asset delivery.

## Current worldd gateway exposure (2026-12-29 04:10 UTC)

After the latest worldd restart, the active user unit advertises the Tailscale
Funnel origin and starts only the Funnel supervisor mode; the Funnel status
maps `https://machine.tailnet.ts.net` to `http://127.0.0.1:45465`. No
`cloudflared` process was present. The listener snapshot showed `worldd` HTTP
on `127.0.0.1:45465`, `accountd` on `127.0.0.1:39102`, and the region provider
on `127.0.0.1:38941`. `worldd`'s libzt physical UDP socket is bound to the Wi-Fi
address on port 42222; the host input chain has drop policy and explicitly
allows Wi-Fi UDP destinations in the `worldd_zerotier_ports` set (42222 and
42901). The Funnel's Tailscale interface has the HTTPS listener on port 443.
This verifies the configured public route and local bindings; it does not
prove upstream router/NAT behavior or enumerate exposure of unrelated host
services.

At 2026-12-29 04:13 UTC, Pi3 rechecked the account proxy through the active
Funnel. `/api/provider-config` returned 200 from the configured ElseMesh
Origin; `/api/me` without a session returned 401; and `OPTIONS /api/session`
returned 204 for `https://elsemesh.org` and 403 for `https://example.invalid`.
No provider token, account session, invite ticket, or identity value was sent.
This verifies the current provider-config route, unauthenticated account gate,
and Origin policy; it does not verify a real provider sign-in.

At 2026-12-29 04:22-04:23 UTC, Pi3 confirmed that its configured Modest Henry
network and Funnel host-health checks responded. Targeted TCP connections to
the known worldd, accountd, provider, and P2P ports did not complete through
the public Funnel hostname. These checks cover Funnel's public name, not a
raw host ingress address. No UDP probe was made, and Flip7's use of the
Modest Henry egress path remains unverified.

## Current listener and firewall check (2026-12-29 08:48 UTC)

The live Tailscale Funnel status still maps its public HTTPS origin to the
loopback `worldd` listener. The HTTP gateway, `accountd`, and the region
provider listeners are all bound to loopback. The host's `inet filter` INPUT
chain has default-drop policy; the `worldd_zerotier_ports` set is allowed for
UDP on the Wi-Fi interface, and there is no corresponding new TCP accept for
the loopback HTTP ports on that interface. `worldd` also has UDP sockets on
loopback and a wildcard address. Source and runtime state identify the
wildcard socket as the shared WebRTC ICE UDP port; it is intended for direct
peer connectivity and is included in the worldd UDP allow set. Pi3 reached
the public Funnel and received HTTP 401 for unauthenticated manifest and
asset requests. This confirms the local bindings, current firewall path, and
Funnel admission gate; upstream router/NAT exposure and external reachability
of the WebRTC UDP port still need independent review.

At 2026-12-29 08:53 UTC, the running `worldd` journal confirmed automatic
UPnP mapping is skipped while embedded ZeroTier is active. The shared ICE mux
uses the native UDP socket for public STUN candidates and the libzt UDP socket
for the private ZeroTier candidate. This records the configured candidate
paths; it does not prove that the public STUN-derived candidate is reachable
through the owner's router or supports independent-network ICE checks.

At 2026-12-29 08:59 UTC, Pi3's public egress address differed from the host's,
so it was suitable for an external reachability check. TCP connection probes
to the host's public address on 443 and the known worldd, accountd, and region
provider ports all returned closed or filtered. One UDP probe to the shared
WebRTC ICE port returned `open|filtered` with no response; the host's
worldd-UDP input-rule counter did not change. That UDP result is inconclusive
and does not prove an external packet reached the host. The public Tailscale
Funnel hostname remains reachable separately; no direct raw host TCP service
was observed from Pi3.

## Post-deployment Funnel admission checks (2026-12-29 16:15 UTC)

After installing `worldd` revision `fcf53120`, read-only HTTPS probes through
the public Tailscale Funnel returned 200 for the signed node record and public
provider configuration, 401 for unauthenticated manifest, asset, and account
session requests, and 204 for the allowed-Origin player-management preflight.
This rechecks the public route and unauthenticated admission boundary after
the deployment. It does not exercise a bearer invite, provider login, admitted
asset transfer, or browser session.
Read-only Tailscale Funnel/Serve status showed only `/` proxying to the
loopback `worldd` gateway. `ss` confirmed the `worldd` HTTP, `accountd`, and
region-provider listeners on loopback; the input firewall policy is drop, with
an explicit inbound UDP rule for the embedded ZeroTier listener. No other
public service mapping was present in the Funnel status.
The trusted-origin `/api/challenge` preflight returned 204. An untrusted-origin
preflight and an empty untrusted-origin challenge POST both returned 403.

## Current unauthenticated Funnel route check (2026-12-31)

Read-only requests through the currently active public Tailscale Funnel
returned 200 for `/healthz`, the signed node record, and `/api/provider-config`;
401 for `/api/world/manifest`, a valid-shaped fake asset path, and `/api/me`;
404 for `/api/world/roles/revocations`; 405 for `GET /api/world/proposals`;
and 400 for an invalid WorldID lookup. Provider configuration contained only
`facebookAppId`, `googleClientId`, `protocol`, and `telegramClientId` keys.
No authorization header, invite ticket, account session, or identity value was
sent. This confirms the current unauthenticated route boundary over Funnel;
it does not verify provider sign-in, admitted asset delivery, external raw-IP
ingress, or browser behavior.

## Current libzt socket firewall check (2026-12-31 20:30 UTC)

The live worldd HTTP listener and accountd listener were loopback-bound. The
worldd process had one UDP transport socket bound to the Wi-Fi interface and
another UDP socket bound only to loopback. The dynamic `worldd-libzt` input
rule previously accepted both destination ports on the Wi-Fi interface
because its helper collected every nonzero worldd UDP port. The loopback port
did not need a Wi-Fi firewall exception.

The host-installed ZeroTier firewall helper now excludes IPv4 and IPv6
loopback UDP sockets when populating `worldd_zerotier_ports`. The live set
then contained only the externally bound worldd UDP transport port. After the
sync, Flip7 still reached the embedded ZeroTier worldd health endpoint and
received HTTP 200. The public Funnel remains mapped only to the loopback HTTP
gateway; accountd remains loopback-bound. This tightens the host firewall
allowance without changing the browser gateway path. It does not inspect
upstream/manual NAT or prove invite admission and asset delivery.

At 2026-12-31 20:39 UTC, a fresh read-only UPnP/IGD query found no device on
the current LAN. This rules out a discoverable UPnP mapping through that LAN
at the time of the check; it does not rule out manual router forwarding or
another upstream NAT configuration.

At 2026-12-31 20:41 UTC, Pi3's public IPv4 egress was distinct from this
host's. From Pi3, TCP probes to this host's public IPv4 on the known SSH,
Tailscale HTTPS, accountd, region-provider, and worldd TCP listener ports all
reported closed or filtered. The public Funnel hostname remains a separate
reachable route. These results cover the tested TCP ports from Pi3; they do
not determine UDP reachability, manual router mappings, or all upstream NAT
behavior.

## Live friend-invite exposure check (2027-01-01 18:36 UTC)

The friend-invite service was restarted at 18:24 UTC with ZeroTier-enabled
worldd revision `90f63131`; its local `/healthz` returned 200. Tailscale
Funnel status showed only `/` proxying to `http://127.0.0.1:45465`. The
worldd HTTP gateway and accountd were bound to `127.0.0.1`; the host's
worldd TCP and UDP P2P sockets were also loopback-bound. The Tailscale HTTPS
listener was bound to `tailscale0` on port 443.

The loaded nftables `inet filter INPUT` chain has default-drop policy. Its
worldd-specific physical-ingress rule accepts UDP on the Wi-Fi interface only
for the dynamic `worldd_zerotier_ports` set, which currently contains port
31067. No HTTP, accountd, or P2P loopback port is admitted from Wi-Fi by that
rule.

Unauthenticated HTTPS requests through Funnel returned 200 for `/healthz`
and 401 for `/api/world/manifest`, a valid-shaped asset path, and `/api/me`.
No invite or account credentials were sent. No invite/admission/asset request
appeared in worldd logs between the fresh ticket's issuance at 18:28 UTC and
this check, so the Flip7 invitation has not yet been observed reaching
worldd. This check does not verify admitted delivery, direct raw-IP UDP
reachability, manual router mappings, or all upstream NAT behavior.

At 18:41 UTC, Pi3 confirmed a distinct public egress and routed directly over
its Wi-Fi interface to this host's raw public IPv4. TCP connects to ports 22,
443, 39102, 38941, 45465, and 42901 all timed out or were unreachable. A
single one-byte UDP probe to the current worldd libzt transport port 31067
did not increment the host's matching Wi-Fi INPUT counter (it remained at
3122 packets). This provides no evidence that the sampled probes reached the
host; it does not prove that every external source, UDP mapping, or manual
router configuration is closed.

At 18:45 UTC, a second public route matrix returned 200 for the signed node
record and public provider configuration; 401 for unauthenticated manifest,
asset, and `/api/me` requests; 404 for role revocations; 405 for `GET
/api/world/proposals`; and 400 for an invalid WorldID lookup. The account
session preflight returned 204 for `https://elsemesh.org` and 403 for an
untrusted Origin. Over HTTP/1.1, the gateway WebSocket upgrade returned 101
for the allowed Origin and 403 for an untrusted Origin. The accepted handshake
sent no application frame and closed after the probe timeout; it does not
verify player admission or gameplay.

At 18:48 UTC, `/api/provider-config` exposed only the Facebook, Google, and
Telegram client IDs plus the protocol name. The Facebook App Secret and
Telegram OIDC Client Secret files were both mode `0600` under mode `0700`
directories; their contents were not read. The installed gateway supervisor
matched the repository copy and loads those files for accountd while removing
provider-secret variables from a Cloudflared child environment. All six
`tools/test_worldd_cloudflared_supervisor.py` tests passed, including the
secret-filtering test. This verifies local handling and public config shape,
not live provider sign-in or identity-bound invite recovery.

## Post-diagnostics deployment check (2027-01-01 20:24 WET)

The current ZeroTier-enabled `worldd` from commit `25544182` was running with
its HTTP and account listeners on loopback. The loaded `inet filter INPUT`
chain still had default-drop policy. At this check, the dynamic
`worldd_zerotier_ports` set was empty, and `ss` showed the only worldd-owned
UDP socket on loopback. From Pi3, an HTTP request to the signed direct
ZeroTier locator nevertheless returned 200 for `/healthz`; unauthenticated
manifest and asset requests returned 401. This proves Pi3 can reach the
current daemon through the direct locator, but does not identify which
stateful or ZeroTierOne UDP path carried the packets or prove that a new
client can establish that path. No firewall rules were changed.

A six-second header-only capture on the Wi-Fi interface, filtered for inbound
UDP destination port `45110`, observed no matching packet during another Pi3
health request, which still returned 200. The capture stored no payload. This
narrowly rules out that port on that interface for the sampled request; it
does not identify the alternate path or establish that a fresh client follows
it.

At 18:51 UTC, Pi3's route to the invite's direct locator selected a ZeroTier
interface. Over that route, `/healthz` returned 200, while unauthenticated
manifest, asset, and account requests returned 401. This rechecks direct
overlay reachability and its admission boundary after the worldd deployment;
it does not redeem the test invite or prove Flip7 browser behavior.

At 20:57 WET, the current daemon revision `981db78e` was restarted with its
loopback-only `/debug/zerotier/paths` route enabled alongside the local region
provider. A fresh Pi3 request reached `/healthz`; the report showed one
physical path and 24 observed direct versus 2 observed relayed packets for
that peer. These counters derive from the mutable ZeroTier hop field and are
not identity proof. The public Funnel returned 403 for the diagnostic route
and 401 for an unauthenticated manifest request. No firewall rules changed.

## Current Funnel route and admission check (2027-01-02)

The supervised `worldd` service is active in configured-public-gateway mode.
Its HTTP listener and the static asset origin are loopback services; Tailscale
Funnel maps HTTPS to those two origins on ports 443 and 8443. The service
definition uses the existing gateway URL and does not request a Quick Tunnel;
no standalone `cloudflared` process was present during this check.

From Pi3, the public Funnel hostname resolved to a public address routed via
Pi3's Wi-Fi interface and gateway, not its ZeroTier interface. Read-only
requests returned 200 for `/healthz` and `/.well-known/elsemesh/node`, 401 for
unauthenticated `/api/world/manifest` and a syntactically valid
`/api/assets/<sha256>` path, 405 for `GET /api/world/proposals`, and 403 for
`/debug/zerotier/paths`. The latter confirms the opt-in diagnostic route is
present but rejects access through the public gateway. No invite, account
credential, identity, manifest, or asset body was sent or retrieved.

These are selected public-path checks against the current service. They do
not verify an admitted invite, every optional route, upstream router/NAT
rules, volumetric resistance, or Flip7 browser behavior.

An expanded status-only check from Pi3 with the configured ElseMesh Origin
returned 200 for exact-WorldID lookup, provider configuration, and account
challenge; 401 for unauthenticated world identity, session profile, manifest,
and asset requests; 404 for role-revocation GET; and 405 for unsupported GET
methods on player identity, proposal, session, key removal, logout, account,
and Telegram callback routes. The allowed session preflight returned 204.
With an untrusted Origin, provider configuration and challenge GETs and the
session preflight returned 403. No request included an invite, session token,
provider credential, identity, or mutation body; response bodies were not
printed.

The host listener check found `worldd` HTTP, accountd, the region provider,
and the static asset origin bound to loopback. The only observed HTTPS listeners
were on `tailscale0` for the two Funnel mappings. The loaded native
`inet filter` input chain had policy `drop`; the `worldd-libzt` exception was
limited to its current UDP port set on Wi-Fi. This confirms service binding and
host-firewall state only; it does not inspect upstream router/NAT rules or
establish public reachability of the UDP path.

## Live listener and firewall reconciliation (2027-01-02 06:40 UTC)

The supervised user service was active and its loopback `worldd` health check
returned 200. Current Tailscale Funnel status listed exactly two mappings:
public HTTPS port 443 to `127.0.0.1:45465` (`worldd`) and port 8443 to
`127.0.0.1:45467` (the static asset origin). The `worldd` HTTP listener,
`accountd` on `127.0.0.1:39102`, and the region provider on
`127.0.0.1:38941` were loopback-bound. The `worldd` TCP and UDP P2P sockets
on port 42901 were loopback-bound as well.

The `worldd` process also had a wildcard UDP socket on port 42902. The live
`inet filter` INPUT chain has default-drop policy, and its `worldd-libzt`
exception currently admits that UDP port on Wi-Fi. This is the embedded
ZeroTier underlay socket; it is the one intentional worldd raw-UDP ingress
path. This local observation does not establish whether an upstream router or
NAT forwards it from the public Internet.

An unrelated `i2pd` process listened on TCP and UDP port 9935 on wildcard
addresses. The loaded firewall explicitly drops that port on Wi-Fi and has no
general inbound accept rule for it; it is not one of the Funnel destinations.
ZeroTierOne had wildcard TCP/UDP sockets on port 9993 and UDP sockets on
30494 and 55310. Its Wi-Fi inbound exception is further constrained by the
configured source-MAC set. This audit did not establish the external
reachability of those ZeroTierOne sockets.

These observations reconcile the current local listener, Funnel, and host
firewall state. They do not prove router/NAT configuration or external
reachability of any raw UDP port. Funnel reported both public HTTPS mappings
enabled, but this listener reconciliation did not issue an external request.

At 2027-01-02 06:47 UTC, Pi3 used a distinct public egress address to probe
this host's direct public egress IPv4, with HTTP proxies explicitly bypassed.
TCP connects to ports 22, 443, 8443, 9935, 9993, 39102, 38941, 45465, 45467,
and 42901 all reported closed or filtered. A one-byte UDP probe to the
worldd-libzt port 42902 did not change the host's matching Wi-Fi INPUT
counter. These results show that the sampled probes were not observed as
accepted host traffic; they do not prove all router/NAT mappings or alternate
ingress paths are closed. No firewall or service state was changed.

At 2027-01-02 06:49 UTC, the same Pi3 client used the public Tailscale Funnel
without an invite or account credential. `/healthz` and
`/.well-known/elsemesh/node` returned 200; unauthenticated world manifest,
asset, and `/api/me` requests returned 401. This rechecks the intended public
HTTPS route separately from raw host ingress and confirms these selected
content/account requests remain admission-protected.

## Refreshed supervised gateway and private-route check (2027-01-02 10:09 UTC)

The supervised gateway remained active. Tailscale Funnel reported only the
world gateway on public HTTPS port 443 and the static asset origin on 8443;
both map to loopback services. The effective listener check found `worldd`,
`accountd`, and the region provider bound to loopback. `worldd`'s TCP P2P
listener is loopback-bound; its embedded libzt UDP transport is the one
worldd-owned wildcard socket. The active `inet filter` INPUT chain has a drop
policy. Its runtime `worldd_zerotier_ports` set contains only the current
libzt UDP port, admitted on the Wi-Fi interface; libzt still authenticates and
encrypts its overlay traffic. This local rule does not establish that an
upstream router or NAT forwards the port from the public Internet.

Credential-free requests through Funnel returned 200 for `/healthz` and the
signed node record, and 401 for an unauthenticated manifest, a syntactically
valid asset path, and `/api/me`. The loopback-only ZeroTier path diagnostic
route returned 403 through Funnel. `/api/provider-config` returned 200 with
the configured ElseMesh Origin and 403 with an unrelated Origin. It advertised
non-empty Google client ID, Facebook app ID, and Telegram client ID fields,
with no secret/token fields in the response; real provider authentication is
still unverified. From Pi3,
the signed private gateway route selected a ZeroTier interface; `/healthz`
returned 200 and an unauthenticated manifest returned 401. These checks cover
transport reachability and selected admission/CORS boundaries, not an admitted
browser invite or complete route penetration test.

The service process tree contained `worldd` and `accountd`; no standalone
`cloudflared` process or `codex exec-server` was present. Separate wildcard
listeners owned by redsocks, i2pd, and Steam were also observed. The active
host policy drops unmatched new inbound traffic; i2pd's TCP/UDP port is
explicitly dropped on Wi-Fi, and redsocks' listener is accepted only for
specific redirected flows. These unrelated listeners were not changed or
certified reachable through every interface. Router/NAT rules and exhaustive
public UDP reachability remain unverified. No invite or account credentials
were sent, and no secret files were read. A list-only UPnP query found no
Internet Gateway Device, so this host could not inspect any router port
forwardings; manually configured router/NAT rules remain unknown.

## Cross-network asset and admission recheck (2027-01-02 11:41 UTC)

From Pi3, with proxies bypassed, `/healthz` returned 200 while
`/api/world/manifest` and a valid `/api/assets/<sha256>` request without a
content capability returned 401. A newly published immutable asset fetched
through the public Funnel on port 8443 returned 200 and its declared byte
length, with `Access-Control-Allow-Origin: https://elsemesh.org` and
`Cache-Control: public, max-age=31536000, immutable`. Its SHA-256 was also
verified locally against the candidate publication receipt. This confirms
independent public-origin reachability and the intended public-asset versus
admission boundary for the sampled paths. The active `worldd` receipt was not
changed, so this does not verify browser delivery through the candidate mesh
LOD aliases. It is not an exhaustive route or load test and does not resolve
upstream ZeroTier UDP/NAT reachability.

## Read-only world-gateway route sweep (2027-01-02 11:55 UTC)

From Pi3, with proxies bypassed and no cookies or credentials, GET requests
through the public Funnel returned 200 for `/healthz` and the signed node
record; 401 for the world manifest, a valid asset path, and `/api/me`; 404 for
role revocations; 405 for player-identity, proposal, account, and the
world-gateway Telegram callback paths; and 403 for the loopback-only ZeroTier
path diagnostic. `/api/provider-config` returned 200 with the exact ElseMesh
Origin and 403 with an unrelated Origin. The separate `elsemesh.org` Telegram
callback relay returned 400 to a bare GET. The world-gateway callback's 405 is
expected because accountd accepts `POST` there after the relay posts the
authorization code and state to the opener; the public relay and world
accountd endpoint are different handlers. These are anonymous route and
Origin checks only; no provider login or authenticated mutation was attempted.
