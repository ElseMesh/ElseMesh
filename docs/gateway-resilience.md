# Personal ThruHold gateways and fallback providers

ElseMesh separates a world's identity from the machines that can serve it. This lets an owner keep one ThruHold while their desktop, Flip7, or a trusted friend's daemon is online independently.

`worldd` uses a distinct persistent embedded libzt identity for each hosted
world and its overlay connection. The host operating system does not need to
join the ZeroTier network. Visitors do not need ZeroTier installed: every
invite carries the private IPv4-plus-port locator and the browser tries it
first. If the route is unavailable or Local Network Access is denied, the
browser falls back to the public gateway and then WorldID-based
resolver/directory lookup. The invite contains neither ZeroTier NodeID nor
network ID. The Worker resolves records but carries no world traffic. Owners
must keep the invite locator aligned with the running `worldd` address and
fixed `--p2p-port`.

## Identifiers and routes

| Value | Identifies | Browser can connect directly? |
| --- | --- | --- |
| `elsemesh:<name>` ThruHold ID | The signed world and its content | No; it needs a provider route |
| ZeroTier node ID (10 hex characters) | A persistent `worldd` overlay identity | No; it needs an accompanying private gateway or resolver |
| libp2p PeerID | One daemon/provider identity | No; it is not a network address |
| HTTPS/WSS gateway origin | A browser-reachable endpoint for that provider | Yes, if the browser can route to it and TLS, origin policy, and world authorization pass |

A gateway does not have to be public. For a browser whose host OS is already
connected to an overlay, an HTTPS/WSS origin routed over that overlay can be
tried directly. This requires the visitor's device and the world host to have
an independently configured network route; ElseMesh does not provide that
overlay client. For ordinary Internet visitors, use a public HTTPS/WSS gateway
or outbound tunnel and enforce ElseMesh admission at `worldd`. A ZeroTier-managed HTTP/
WebSocket endpoint can be attempted by Chrome 142+ from the hosted HTTPS page
when the browser's device has a ZeroTier route and the visitor grants Local
Network Access. The direct endpoint must pass ElseMesh's signed node and world
checks, and `worldd` must allow the ElseMesh page origin for its WebSocket
gateway. Other browsers or denied permissions fall back to the HTTPS/WSS
provider gateway. See [Chrome Local Network Access](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access).

The ZeroTier ID is useful to identify which persistent daemon the owner means. `worldd` adds its local ZeroTier node ID, network ID and, when its HTTP bridge is available, private HTTP gateway to its signed `elsemesh.node/1` advertisement. The Worker accepts only the configured network ID `e3918db4832a3056` and exposes `GET /v1/zerotier/{networkId}/{nodeId}`; the response includes signed provider records and the ThruHold IDs they advertise. The browser verifies each provider signature, resolves a single-world node to its canonical ThruHold ID, then verifies the signed world manifest. The existing `/v1/worlds/{worldId}` lookup remains unchanged.

The association is signed by the provider's libp2p identity, using the node ID read from that daemon's local libzt runtime. It is a locator assertion, not a ZeroTier cryptographic proof or authorization credential. The directory and browser must never use it to grant access: world signatures and owner grants remain authoritative, and another signed world cannot impersonate the owner's manifest. Do not substitute a discovered physical IP/UDP port for the gateway: libzt path observations are transient and are not browser-routable addresses.

## Invite route order

The client accepts a sequence of matching `nodeId` and `gateway` query arguments. Keep each pair in the same order. For example, use an owner's desktop first, then a Flip7 replica, then a separately administered cache:

```text
https://elsemesh.org/?worldId=elsemesh%3Amy-island
  &nodeId=<desktop-libp2p-peer-id>&gateway=https%3A%2F%2Fdesktop-gateway.example
  &nodeId=<flip7-libp2p-peer-id>&gateway=wss%3A%2F%2Fflip7-gateway.example
  &nodeId=<cache-libp2p-peer-id>&gateway=https%3A%2F%2Fcache-gateway.example
```

This is one URL; line breaks above are for readability. Invites from the
default build carry the direct ZeroTier IPv4-plus-port locator. The client
always attempts that route first with a short bounded timeout, before any public gateway or
resolver/directory request. If the direct route fails or browser permission is
denied, it tries an explicit HTTPS/WSS gateway, signed provider routes and
WebRTC rendezvous as available; it then uses `worldResolver` to find current
providers when needed. A visitor without ZeroTier can use those public
fallbacks; ZeroTier is not required. Portal and bare-WorldID routes can lack
an embedded locator and may need `worldResolver` to discover one. The client
has no world picker accepting a bare ZeroTier
NodeID; a NodeID is not a world identity and is not included in an invite. An
invite or portal supplies the stable WorldID, and the client verifies the same
owner-signed manifest whichever provider route succeeds. Up to eight explicit
candidates are accepted. Secure pages reject arbitrary HTTP/WS gateways; the
separate ZeroTier gateway field accepts only IPv4 literals from the shared
ElseMesh `172.22.0.0/16` range and is subject to browser Local Network Access
rules. The browser never needs to join ZeroTier itself.

When sharing a URL, include only providers that already serve the same world and have the necessary owner-signed host grant. A PeerID/gateway in a link does not grant content-cache or failover-authority permission. Each daemon must have its own persistent identity directory; do not copy a private node key from desktop to phone or friend. Issue/renew grants through the world's owner-authorized manifest workflow.

## Intended deployment

1. Run `worldd` independently on the owner's desktop and Flip7, each with a persistent libzt state directory and the same authorized world package. Give each daemon a public HTTPS/WSS gateway route. A browser reaches the gateway; it never joins ZeroTier.
2. Grant a separately operated daemon the narrow `content-cache` scope and required world access. Grant `failover-authority` only if the owner wants that node to publish bounded temporary authority after an explicit delay. Owner recovery must supersede temporary authority under the signed epoch rules.
3. Share a multi-provider invite as above. Stop one provider at a time and check that the client selects the next permitted provider and verifies identical asset hashes.
4. Set the successful invite as the browser's local home ThruHold. The preference is stored in that browser only; it does not keep any daemon alive.

Exact daemon commands and grant workflows depend on the public gateway configuration and are documented in [ThruHolds](thruholds.md), [relay deployment](relay-deployment.md), and [personal home and ZeroTier identity](deployment.md#personal-home-world-and-zerotier-identity). Do not publish a gateway URL until its TLS/WSS route and firewall policy have been checked.

## Optional Cloudflare resolver

The private Cloudflare Worker implements `GET /v1/worlds/{worldId}` and `GET /v1/zerotier/{networkId}/{nodeId}` with signed KV entries that expire 30 days after their last update. `POST /v1/announce` verifies the provider, world, and optional authority-lease signatures, checks current owner grants, and stores the signed provider node advertisement plus authorization metadata. A later announcement replaces the same provider entry and resets its 30-day lifetime. For invite-only routes, `worldd` waits until its first invite has been created before publishing; a non-discoverable signed manifest can be resolved by its known WorldID without appearing in ZeroTier NodeID lookup results. It publishes on startup, when signed provider data changes, and every 29 days. Time-limited host grants are still enforced when records are returned. An offline provider can remain listed for up to 30 days, so the client must handle connection failure and try another provider when available. Body size is bounded and a Cloudflare rate-limit binding limits repeated writes by provider identity. The lookup API returns a bounded set of signed node documents, not an unsigned address book; the browser verifies them before connecting. The ZeroTier ID never overrides the world's signed owner identity or scopes. Public protocol details are in this document; operator deployment instructions remain in the private source repository.

For an invite whose owner address can change, put a stable world/ZeroTier
identity in the signed ticket, then resolve that identity to the provider's
latest signed gateway advertisement. `worldd` must publish a gateway origin
that visitors can actually reach; the directory does not infer a new public IP
or proxy traffic. A stable DNS name updated by dynamic DNS or an outbound
reverse tunnel can keep the gateway origin usable. GitHub Pages can host the
client but cannot host this changing registry or gateway path.

The Worker is an optional lookup/bootstrap service. It does not store world packages, private keys, or ZeroTier credentials. The deployed `elsemesh-world-resolver` is at `https://elsemesh-world-resolver.rebroad.workers.dev`; `/healthz` is verified and the hosted client sets this origin in `public/elsemesh-config.js`. A custom HTTPS hostname remains optional. A named Cloudflare Tunnel is a possible bounded control-plane route for lookup or WebRTC signaling, but world assets must not be transferred through its public hostname. If direct WebRTC or another explicitly approved data path is unavailable, the client must fail clearly instead of silently using the Tunnel for asset delivery. Cloudflare's current Tunnel FAQ says public-hostname routes on Free, Pro, and Business plans are subject to its large-file/video service terms; verify the applicable plan and terms before any future change to this rule.

### Public HTTPS/WSS data gateway

On 2026-11-19, both `elsemesh.org` and `elsemesh.com` became active Cloudflare
zones using `jeremy.ns.cloudflare.com` and `tori.ns.cloudflare.com`. The
`.org` zone keeps the GitHub Pages apex A records, `www` CNAME, and Pages
challenge TXT record DNS-only. HTTPS to `elsemesh.org` returns HTTP 200 from
GitHub Pages. The `.com` zone has proxied apex and wildcard placeholder A
records and a Cloudflare Single Redirect to `https://elsemesh.org` that
preserves path and query; HTTPS was verified to return 301 with both intact.
The previous Namecheap forwarding MX and SPF records are also present in the
Cloudflare `.com` zone. No child-zone DNSSEC DS record is published for either
domain, and Namecheap's DNSSEC controls show disabled.

The deployed resolver continues to use its `workers.dev` origin and needs no
custom DNS for HostID lookup. A DNS-only `worldd.elsemesh.org` record is not
configured because no durable public `worldd` HTTPS/WSS route exists yet. A
public data gateway remains useful for WebSocket/WebTransport fallback and
visitors whose WebRTC path fails. When one is available, point that record at
the current public gateway address and update it dynamically. The router must
expose the gateway to the Internet. Do not proxy world-content traffic through Cloudflare. See Namecheap's [DNS
service limits](https://www.namecheap.com/support/api/methods/domains-dns/)
and Cloudflare's [partial DNS](https://developers.cloudflare.com/dns/zone-setups/partial-setup/)
and [subdomain-zone availability](https://developers.cloudflare.com/dns/zone-setups/subdomain-setup/).

The owner-signed node record declares `gatewayDataPolicy`, which defaults to
`control-only`. In that mode, the client tries an opted-in CDN first and then
requires direct WebRTC or the signed private ZeroTier route for asset and
dynamic-region provider bytes. An owner may select `world-data` only for an
approved public content gateway. In that mode, `worldd` still checks invite or
portal admission, the current content capability, and the visitor's selected
assets/regions before returning bytes over HTTPS/WSS. Public tunnels remain
subject to their provider's limits and terms; prefer an operator-approved
Tailscale Funnel or another gateway when it fits the owner's deployment.

Direct WebRTC still needs public ICE reachability. Rendezvous mode defaults to Cloudflare's STUN endpoint
`stun.cloudflare.com:3478`. The source now includes a signaling-only Durable
Object room: worldd connects outward, the browser sends only `connect` and SDP
signaling through the room, and the manifest/assets must travel directly over
WebRTC. This removes the requirement for inbound router forwarding when direct
ICE succeeds; it does not solve symmetric/restrictive NATs and does not relay
world data. If direct connectivity fails and no HTTPS/WSS data gateway is
configured, the client must report failure. On 2026-11-19, the Worker was
deployed as version `aaa554ef-a8a7-4068-a6ad-63cb41cb916a`. A registration
bug was fixed: `worldd` refreshes its signed node-record timestamps, so its
signature legitimately changes after the directory announcement. The Worker
now checks the fresh record's signer and route against the stored authorized
announcement, then still requires the host to prove possession of that key
with a one-use challenge. A live host registered and remained connected.

The local libzt port-handoff probe passes: libzt starts on the selected port,
stops synchronously, Pion binds that port, then after Pion closes libzt
re-ignites with the same identity and port. This verifies local bind/restart
behavior only, not preservation of a public NAT mapping. A pi3 visitor outside
the project's ZeroTier network resolved the signed provider and completed
Worker signaling with ZeroTier and tunnel interfaces excluded. With handoff
enabled on its selected UDP socket, both sides gathered public STUN-reflexive
candidates on different public IPs, but ICE failed before opening a
world-data channel. The capture did not observe inbound peer datagrams, so the
failure point remains unidentified. The Worker remains signaling-only and
does not relay assets.
The same-host empty-world browser and admission check is recorded in
[`PROGRESS.md`](../PROGRESS.md); independent-network ICE and production-world
asset rendering remain unverified.

The pi3 visitor's router was discoverable as a UPnP IGD in a read-only SSDP
probe, but pi3 has no `upnpc` utility installed. No mapping was requested or
changed. In this test pi3 is the visitor, not the `worldd` host; a mapping on
the visitor side alone cannot make the host's ICE socket reachable. The
automatic-mapping implementation target and its limits are specified in
[`browser-direct-webrtc.md`](browser-direct-webrtc.md).

After adding the integrated `worldd` mapper, the opt-in ARMv7 live test ran on
pi3. It created the verified mapping `[redacted IPv4]:34718/UDP` to
`[redacted IPv4]:34718` and exited successfully. The follow-up test verifies that
the mapping is removed before it exits. This confirms that pi3's gateway
accepts the mapping request; it does not test inbound peer checks or a complete
WebRTC data channel.

Constrained ICE gathering to one selected interface still failed. A capture
recorded outbound checks to pi3's public candidate and no inbound peer
datagrams. The STUN-reflexive candidate used a different public UDP port than
the bound local socket. `worldd` now supports `--webrtc-nat-1to1-ip` to
advertise a public IP at the local candidate port when an owner explicitly
forwards that same UDP port to the host. Candidate generation is covered by
worldd tests, but a real router forward and external data channel remain
untested. A separate STUN probe queried two servers from the same UDP socket.
Both destinations returned the same public IPv4 but different mapped UDP
ports; repeating each destination within a run returned its same mapping. The
absolute mapped ports changed across fresh runs. This supports
destination-dependent mapping on this path, but does not by itself prove the
cause of the failed ICE checks. Do not treat one STUN server's mapped port as
a stable endpoint for arbitrary peers.

The next transport work is to test inbound peer checks and a full cross-network
data channel with `worldd` behind an IGD-capable gateway. `worldd` now has
best-effort UPnP IGD WANIPConnection:1 mapping for the Pion UDP socket, with
lease renewal and verified cleanup. NAT-PMP and PCP remain unimplemented.
Manual port forwarding is an optional diagnostic only, never a setup
requirement. Keep any temporary host firewall exception source/interface/port
specific and remove it after each run. Do not treat a successful local
re-ignition as proof that an idle public mapping survives.

Do not treat an idle UDP mapping as a permanent public listener. NAT mapping
timeouts vary, and outbound traffic is what refreshes a mapping; the IETF
baseline recommends a timer of at least two minutes, but the actual gateway
behavior must be measured ([RFC 4787](https://www.rfc-editor.org/rfc/rfc4787/)).
After the last browser peer leaves, its ICE consent checks stop, so preserving
ZeroTier traffic while idle does not guarantee reachability from a future
non-ZeroTier browser: filtering may be specific to the ZeroTier root or peer
endpoints. Without experimental port handoff, `worldd` starts libzt for the
daemon lifetime and does not change it based on player count. The opt-in
handoff mode instead stops libzt for the daemon lifetime; it does not yet
re-ignite libzt when visitors leave. The local API probe confirms that, after
Pion releases the selected port, libzt can re-ignite with the same identity and
port. The intended player-aware lifecycle is to re-ignite libzt immediately
after the last visitor leaves, then leave it running continuously while the
world is idle; when a visitor arrives, hand the selected port to Pion only for
the active session. Do not periodically stop and restart libzt while waiting:
continuous operation is what preserves ZeroTier's own active overlay paths.
This port alternation is not implemented or externally validated. Re-igniting
restores the optional ZeroTier route; it does not preserve Pion's separate
browser ICE mapping or guarantee a public NAT mapping for non-ZeroTier peers.
Prefer the direct HTTPS/WSS gateway when the signed provider record advertises
one; the browser already tries secure gateway providers before Worker
rendezvous. Keep the Durable Object rendezvous as a bounded fallback, not a
required signaling dependency. On 2026-12-06, the deployed signaling endpoint
returned Cloudflare's `Exceeded allowed volume of requests in Durable Objects
free tier` error, so rendezvous was unavailable while directory announcements
continued to succeed. Any fallback retry policy must back off after platform
quota errors and account for setup messages and reconnects. Verify that a new
browser can establish a fresh direct pair after idle. ICE connectivity checks
and nomination follow
[RFC 8445](https://www.rfc-editor.org/rfc/rfc8445.html).
Cloudflare describes Quick Tunnels as temporary testing endpoints, not durable
invite gateways. See Cloudflare's [partial DNS setup](https://developers.cloudflare.com/dns/zone-setups/partial-setup/), [Tunnel FAQ](https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/),
and [Quick Tunnel guidance](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

Do not edit `mame-proxy`; it is an unrelated MAME browser emulator. Keep API tokens in local secret storage and deploy them through Cloudflare's secret mechanism, never in this repository or a browser URL.

## Current implementation and verification boundary

A 2026-11-20 repeat of the live pi3 probe after late-candidate support again
completed Worker lookup and SDP signaling but did not establish the direct
WebRTC data channel. The fresh libzt identity joined while system ZeroTier was
active, using a separate UDP socket; this does not support a local bind
collision as the cause. Independent-network NAT reachability remains
unresolved. See the dated probe details in [`PROGRESS.md`](../PROGRESS.md).

The client supports ordered provider fallback, verifies signed ZeroTier node records, and validates the owner-signed world manifest after connecting. Source supports rendezvous-only signed advertisements, a host-identity challenge, bounded WebRTC signaling, and direct WebRTC data channels. A public gateway carries world-data only when the owner-signed policy explicitly allows it; otherwise world-data stays on direct WebRTC or the signed private route. The Worker contract tests cover the signaling state machine and reject world-data messages.

`test/world-rendezvous.mjs` exercises gateway-less HostID discovery, public-gateway failure followed by rendezvous, and confirms the browser client does not send manifest requests over the Worker. `server/worldd/rendezvous_test.go` runs the host handshake against a local signaling fixture and serves the signed manifest over a Pion WebRTC data channel. The opt-in `server/worldd/rendezvous_live_test.go` follows an invite through the deployed Worker and verifies the signed provider and Durable Object signaling. Its 2026-11-19 cross-internet run from pi3 completed lookup and signaling with visitor ZeroTier/tunnel ICE interfaces excluded, then failed direct ICE before a data channel opened. No browser rendering check has passed through this invite route.

On 2026-11-20, Worker version `907c1894-c6a8-4eae-b9a4-2c44ca5464e8`
resolved a temporary invite for a live `worldd` host; the pi3 ARMv7 probe
received the SDP answer over signaling but failed to open the direct data
channel. The visitor gathered `[redacted IPv4]:45020`; the host gathered the
server-reflexive candidate `[redacted IPv4]:20817`. The probe trickled zero
candidates because gathering completed before the answer arrived, so this run
does not demonstrate late-candidate recovery. Host-side UPnP discovery failed
with `EPERM` while sending SSDP multicast; no mapping or firewall rule was
changed. Read-only NAT-PMP and PCP probes to the default gateway
`[redacted IPv4]:5351` timed out. The host has no public IPv6 address or default
IPv6 route; its only global-scope IPv6 address is the ZeroTier ULA. Thus UPnP
support is still unknown, and this host has no verified automatic mapping or
public IPv6 path. This confirms lookup and signaling on the deployed Worker,
not independent-network world-data reachability.

On the same host/Pi3 pair, the system `zerotier-one` daemons currently report
each other as `DIRECT`, not `RELAY`. This is a different node identity and UDP
socket from the embedded-libzt `worldd` and Pion ICE sockets used in the failed
probe. The WebRTC test did attempt ICE connectivity checks using its gathered
public candidates; the host capture showed outgoing checks and no incoming
peer datagrams. The available evidence points to a socket-specific NAT mapping
or filtering difference, but does not identify which endpoint or router rule
prevented the Pion candidate pair from connecting. ZeroTier's working direct
path therefore does not prove that the separate WebRTC UDP mapping is
reachable.

The headless Chromium integration test passed from the external build tree:
`go test ./worldd -run '^TestChromiumWorldConnectorUsesDirectWebRTC$' -count=1
-v`. It opened a browser-to-worldd WebRTC data channel, fetched the signed
manifest and asset, then closed WebRTC and verified the direct WSS gateway
fallback. This proves browser transport behavior on localhost, not Worker
invite discovery or public NAT traversal; the live cross-internet invite still
has not opened a WebRTC data channel in a browser.

The Worker carries lookup and offer/answer signaling only. World content must
use a direct provider connection; the cross-internet probe has not yet
established that connection for the current host/network pair.

`test/world-gateway-e2e.mjs` exercises the worldd WSS gateway and browser connector against a signed in-process resolver fixture. Its normal mode resolves the running worldd's signed provider record by HostID, then verifies that the client opens WSS to worldd directly; the fixture carries no world content. The private Worker's own repository tests its KV, Durable Object, announcement validation, and lookup behavior. Each temporary daemon receives a separate temporary `--zerotier-data` directory so tests cannot reuse or alter the host's persistent libzt identity. An opt-in live mode uses `ELSEMESH_TEST_DIRECTORY_URL`, `ELSEMESH_TEST_PUBLIC_GATEWAY`, and `ELSEMESH_TEST_HTTP_PORT` to publish a disposable provider record to the deployed Worker, resolve it by the actual embedded-libzt HostID, then fetch the signed manifest and verify asset bytes through the selected worldd gateway. That mode creates an expiring external directory record and requires an operator-managed public route to the local gateway; stop and remove the route after the run. The live run used a same-host Node client and temporary Cloudflare Quick Tunnel; it verified Worker lookup and worldd content delivery without proving an independent browser/device or stable public gateway. The same test also covers two-visitor admission, capacity enforcement, owner shutdown, and authorized cache recovery. `test/world-directory.mjs` separately verifies bounded private-route-first behavior, HostID discovery fallback, signature validation before private access, and the public HTTPS/WSS route for visitors without ZeroTier. Its private-IP behavior is mocked. Separately, a live pi3 test temporarily joined the configured ZeroTier network under a narrowly scoped nftables policy and retrieved the signed node record and manifest over worldd's private HTTP/WebSocket gateway. The test used Node's WebSocket API, not a browser; pi3 left the network and the temporary firewall policy was removed.

The deployed Worker is `https://elsemesh-world-resolver.rebroad.workers.dev`, restricted to network `e3918db4832a3056`; the hosted client config points to it. Public GitHub Pages serves the client only; it does not serve the resolver API or world gateway. A durable public HTTPS world gateway and a visual browser run remain unverified. By default, worldd gathers ICE candidates across interfaces; `--webrtc-interface` can constrain that set, but the pi3 public-ICE test still failed with the host restricted to `wlo1`. Browser-native ZeroTier joining is not part of this design.
