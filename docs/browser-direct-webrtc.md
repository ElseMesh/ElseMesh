# Direct browser-to-world WebRTC

## Purpose and boundary

The browser should be able to send world requests directly to the selected
`worldd` after the HTTPS/WSS gateway has introduced the peers, when the primary
route cannot be used. For invites, the embedded ElseMesh ZeroTier IPv4-plus-port
locator is always the first route attempted. If that direct route works, keep
the world session on ZeroTier; do not probe a public gateway or upgrade the
session to WebRTC. Only after ZeroTier fails or browser local-network access is
denied may the client try public gateways, WebRTC, or resolver-discovered
providers. The gateway remains the signaling path and an allowed compatibility
transport for these fallback routes. A direct data channel is not a new
identity system or an authorization grant. The client continues to verify the
owner-signed manifest and content hashes, and `worldd` continues to enforce its
world and host rules.

The browser client and daemon now implement this initial path. A real headless
Chromium test uses a loopback signaling gateway separate from the target
`worldd`, retrieves the target's signed manifest and a hash-verified asset over
the data channel, then closes the channel and confirms manifest retrieval falls
back through the gateway. This proves browser API and local peer-routing
interoperability; it does not prove connectivity across NATs or a public
deployment.

## Connection sequence

1. The invite's direct ZeroTier route has already failed or been denied before
   this sequence begins. The client opens the selected public fallback gateway
   and completes the existing `connect` handshake for a world and target
   PeerID. The gateway returns configured STUN URLs. If WebRTC is unavailable
   or the selected target rejects the offer, the client keeps the current
   fallback transport when its signed gateway data policy permits world data.
2. The browser creates an ordered, reliable `elsemesh` data channel
   and a WebRTC offer. It sends the offer when ICE gathering completes or as
   soon as a server-reflexive/relay candidate is available. This keeps the
   current one-offer/one-answer signaling exchange from stalling when a browser
   continues gathering after it already has a public candidate. Later browser
   candidates are sent as bounded `webrtc.candidate` signaling messages after
   the answer is applied; candidates already embedded in the offer are not
   repeated. The rendezvous accepts at most 64 candidates of up to 8 KiB each.
3. The client sends `webrtc.offer` over its authenticated gateway session. The
   gateway forwards the request to the selected PeerID using the existing
   authenticated libp2p route. A gateway must not answer on behalf of a target
   that it cannot reach or that does not own/host the requested world.
4. The target daemon validates the world and peer route, creates a bounded
   PeerConnection, applies the offer, waits for ICE gathering, and returns the
   SDP answer. It applies later candidates only to the PeerConnection bound to
   that authenticated rendezvous session. The gateway carries setup messages
   without modifying the SDP or handling world data. A random server-side
   session identifier is used only for cleanup; it is not exposed as a bearer
   credential.
5. The browser applies the answer and waits for the data channel to open. It
   then sends the existing JSON request shapes (`manifest.get`, `asset.get`,
   `presence.update`, and `presence.leave`) directly over the channel. Replies
   use the existing `peerResponse` shape and must match both `worldId` and
   `requestId`.
6. The browser may use an explicitly approved direct WebTransport or WebSocket
   path if WebRTC setup fails. This fallback sequence does not change the
   ZeroTier-first invite rule. It must not fall back to a `control-only`
   gateway for world-data bytes. An owner-approved `world-data` gateway may
   carry admitted selected assets and dynamic-region responses over HTTPS/WSS.
   If the only available gateway is `control-only`, fail data requests clearly
   when direct transport is unavailable. Mutating
   presence updates are never retried after an ambiguous disconnect; this
   avoids applying the same sequence twice. Late responses on the closed
   channel have no matching pending request and are ignored.

The initial offer/answer should travel over an existing gateway request rather
than adding an unauthenticated public signaling endpoint. The target's
PeerConnection and data-channel handlers must be bound to the world and the
gateway session that requested the offer. Presence identity must be derived
from that server-side session, as it is for the current gateway path; never
trust a browser-selected presence key.

## ICE and relay behavior

Direct ICE is the expected data path and must not require visitors or world
owners to configure router port forwards. Both peers should use ICE/STUN UDP
hole punching. The native `worldd` host should also attempt automatic UDP
mapping through supported gateway protocols (UPnP IGD, NAT-PMP, or PCP) for its
shared ICE socket, when available. Mapping must be implemented inside
`worldd`, with bounded discovery, a lease, renewal while the socket is active,
and cleanup on shutdown; it must not depend on a separate executable or ask
the user to edit router settings. The browser cannot perform router discovery
or create a mapping from ordinary web content, so visitor-side connectivity
uses browser ICE. A mapping at the visitor's router does not fix an unreachable
worldd host.

The first runtime implementation enables UPnP IGD WANIPConnection:1 mapping by
default for `worldd`'s shared ICE socket. It requests the same external and
internal UDP port, verifies that the gateway installed the expected mapping,
renews the one-hour lease, and removes only a matching mapping on shutdown.
`--webrtc-upnp=false` disables this behavior. NAT-PMP and PCP discovery are not
implemented yet; ordinary ICE/STUN remains active when UPnP is absent or fails.
The mapping has been created and removed successfully on pi3's router. A
separate live test on 2026-12-05 verified a direct WebRTC data channel between
Chromium on pi3 and a local `worldd` process across the public Internet. That
test used Google STUN because its local gateway did not answer UPnP discovery;
the selected pair was server-reflexive UDP on both sides, with no TURN relay.
See [the pi3 public-path test report](browser-webrtc-pi3-poc.md) for the
measured addresses, signaling path, commands, dependencies, and limits.

Automatic mapping is an assist, not a guarantee: gateways may disable it,
upstream NAT or CGNAT may prevent it, and endpoint-dependent mappings can still
defeat direct ICE. `worldd` must keep attempting ordinary ICE when automatic
mapping is unavailable and report the actual connection failure. STUN improves
direct-path discovery but does not relay traffic. TURN credentials are not
currently configurable, and a TURN data relay is not part of the current
signaling-only Worker design. Never put relay credentials in a world package,
invite URL, source repository, or long-lived client bundle.

The daemon shares one Pion ICE UDP mux across peer connections. Without
embedded ZeroTier, it binds an ephemeral UDP port by default; set both
`--webrtc-udp-port-min` and `--webrtc-udp-port-max` to select the first
available port in a bounded range. With embedded ZeroTier, it defaults to UDP
`42902` so the overlay can allow one stable WebRTC port separately from
libp2p's `42901`; passing both bounds as `0` restores ephemeral selection. A
one-port range is valid. By default, ICE gathers candidates from all available
interfaces. On multi-homed hosts, repeat `--webrtc-interface` to constrain
candidates to specific interfaces and avoid advertising unreachable private
or overlay addresses. If a gateway automatically maps the selected UDP port,
`worldd` must advertise the mapped external candidate only when its address
and port are known and verified. `--webrtc-nat-1to1-ip` remains an explicit
diagnostic/advanced override; it is not the normal setup path and does not
create a mapping. Keep the HTTPS/WSS signaling path available while attempting
direct UDP.

The existing HTTPS/WSS gateway remains a fallback only when that route is an
approved data path. A Cloudflare public-hostname Tunnel may carry bounded
lookup and WebRTC signaling, but must not carry large world-asset transfers.
Each public gateway's owner-signed node record now carries a
`gatewayDataPolicy`. It defaults to `control-only`; in that mode, the browser
tries an opted-in CDN first, then requires a direct WebRTC channel for static
asset bytes and dynamic-region provider responses. It reports the blocked
fallback instead of moving those bytes to the HTTPS/WSS gateway. An operator
may set `--public-gateway-data-policy world-data` only when the public gateway
is an approved content path. That policy allows admitted, selected region
responses and asset requests over public HTTPS/WSS routes to that `worldd`
listener; it does not bypass invite/portal admission or the visitor's current
asset selection. A browser that reaches the signed private ZeroTier gateway
can use that path for world data. ZeroTier remains an optional daemon-to-daemon
transport and does not make a browser join the overlay.

## Limits and safety

- Bound SDP size, offer concurrency, pending setup time, data-channel message
  size, in-flight requests, and per-peer sessions. Close idle or failed peer
  connections and remove their routing/session state.
- The current daemon caps the process at 32 WebRTC sessions and one offer per
  gateway session, allows three concurrent RPCs per data channel, rejects
  duplicate request IDs, and closes idle sessions after two minutes.
- Accept only the supported world RPC types. Do not expose arbitrary daemon
  HTTP handlers or filesystem operations over a data channel.
- Validate every request's world ID, request ID, asset declaration, byte
  range, and authorization using the same code path as gateway requests.
- The random connection identifier stays server-side, is short-lived, and is
  bound to the selected world and PeerConnection. It is not a bearer token.
- Do not report a direct connection until ICE reaches `connected` or
  `completed` and a request/reply round trip succeeds.
- **TODO — 96% done — connection-path diagnostics:** the signed
  `gatewayDataPolicy` defaults to `control-only`; the client blocks asset and
  dynamic-region fallback over that path and shows the reason in connection help. The
  browser report includes selected route category, transport, gateway policy,
  provider attempts, safe failure categories, local-network permission,
  transfer totals, serialized-message bytes, loader stage, bounded startup
  asset work, correlated request IDs, a bounded loader progress timeline,
  visible animation-frame gaps, and Long Task Timing counts where supported.
  A frozen `16 / 86` report can show the last progress update, any active asset
  phase and idle duration, pending request, and whether the page was visible or
  had long main-thread tasks. Dynamic-region range requests retain their
  startup work ID and SHA-256 asset ID through `worldd` logging. Reports and
  logs omit invite/account credentials, provider IDs, hostnames, raw exception
  text, and region paths. Serialized-message totals include
  JSON/base64 overhead, not lower-level WebSocket, TLS, SCTP, QUIC, UDP, or IP
  framing. Focused diagnostics, GLB-range, local-region, and `worldd` tests
  pass; the instrumented daemon is deployed and the page serves its matching
  build. Verify the correlated report with a successful Flip7 run.
- **Reported dynamic-region validation error:** the browser now accepts valid
  chunked `200` and `304` responses when optional `regionHeaders` is omitted.
  This matches a class of response that can trigger “Worldd returned an
  invalid dynamic region response,” but the original Flip7 response was not
  captured, so this is not a confirmed diagnosis. `test/world-rendezvous.mjs`
  covers both response forms.
- **TODO — 75% done — shared ZeroTier fallback onboarding:** the loader offers
  the shared ElseMesh network when direct UDP/WebRTC fails or a public route is
  unavailable while a signed private route exists. It shows the network ID,
  copy support, desktop/Android join steps, administrator-approval guidance,
  and retry; joining once works across participating worlds, while each owner
  still controls admission. Browser tests cover permission grant, denial,
  decline, unavailable permission queries, and public fallback. Verify the
  live-site flow from a current browser and on Flip7. Do not imply that browser
  WebRTC lacks UDP or that an extension alone can provide raw UDP.
- Treat browser-hosted worlds separately: their owner worker currently
  registers through a reverse WebSocket. Direct access to a browser-hosted
  owner needs an independently verified browser-worker WebRTC path; the daemon
  gateway remains required for that workflow until such support exists.

## Verification gates

Before claiming public direct WebRTC reachability, tests must prove:

1. **Passed locally:** headless Chromium uses a separate signaling gateway to
   negotiate with the target daemon, retrieves a signed manifest and
   hash-verified asset, closes the channel, and recovers over gateway fallback.
2. **Passed on 2026-11-19:** isolated headless Chromium used the deployed
   Worker to resolve a live HostID, attempted the signed private ZeroTier
   gateway, completed rendezvous fallback, and retrieved the live world's
   signed manifest over a direct WebRTC data channel. Browser and worldd were
   on the same host, so this does not prove connectivity across networks.
3. **Passed across public networks on 2026-12-05:** standard Chromium on pi3
   negotiated with local `worldd` through public HTTPS/WSS signaling, then
   completed a `manifest.get` round trip over a direct WebRTC UDP data channel.
   Both selected candidates were server-reflexive, and no TURN relay was used.
4. Invalid SDP, mismatched worlds, unauthorized providers, stale connection
   IDs, oversized messages, duplicate request IDs, and unauthorized asset
   ranges are rejected.
5. ICE failure, data-channel closure, and daemon restart recover over the
   existing WebTransport/WebSocket path without hanging a portal load or
   corrupting an asset transfer.
6. **Direct ICE across independent public NATs passed on 2026-12-05** as
   described above. TURN is deliberately out of scope to avoid recurring
   relay bandwidth costs. Production-scale direct-ICE reliability remains
   unverified; localhost-only Pion tests do not prove internet reachability.
   If direct UDP fails, the browser explains that this network needs the
   shared ElseMesh ZeroTier connection and offers its onboarding steps.
7. The real-browser local integration test covers browser APIs and the Linux
   daemon. Android renderer checks remain separate; Flip7 checks must wait until
   the device is available.

See [browser hosting](browser-hosting.md) and
[relay deployment](relay-deployment.md) for the current gateway path and its
deployment limits.
