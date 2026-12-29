# Public browser-to-local-worldd WebRTC proof of concept

## Result

On 2026-12-05, ordinary headless Chromium 92 on `pi3` completed a direct
WebRTC data-channel request to a `worldd` process running on the development
host. The browser sent `manifest.get` and received the matching signed world
manifest. This is a cross-network proof: the selected ICE pair used public
server-reflexive (STUN) UDP candidates on both ends, and the pair was nominated
and succeeded.

| Browser-side candidate | worldd-side candidate | Data channel |
| --- | --- | --- |
| `[redacted IPv4]:43000` (`srflx`, UDP) | `[redacted IPv4]:33404` (`srflx`, UDP) | `open`, peer connection `connected` |

Chromium reported 1,579 bytes sent and 3,051 received on the selected pair at
the time of the check. The probe result was `PASS` for the `manifest.get`
request/reply. Neither candidate was a relay; TURN was not configured.

This used the standard Chromium browser engine, with no IWA, extension, VPN
client, or browser-side helper. The run was headless for automation. Pi3's
Internet route was `wlan0` via `[redacted IPv4]`; its `insane_puskas` ZeroTier
network remained `OK` before and after the test. The browser was launched with
Chromium's `default_public_interface_only` ICE policy. The local `worldd` had
no `--zerotier-network` configured and gathered ICE only on `wlo1`.

## Production invite retest — 2026-12-06

A separate test opened the deployed ElseMesh invite in standard headless
Chromium 92 on pi3, with the browser restricted to the public network
interface and the device not joined to the advertised ElseMesh ZeroTier
network. The deployed page loaded the JavaScript Ed25519 compatibility chunk,
looked up the invited provider, and continued without a signature or invite
resolution error. The page then reported that it could not establish the
direct UDP connection and displayed the shared ZeroTier onboarding.

This establishes that the older browser passed the signed-record and invite
resolution stages, but it does not establish why the direct ICE connection
failed: this run did not capture a selected candidate pair or browser-side ICE
failure details. Treat the UI message as the observed outcome, not proof that
pi3's network blocks UDP. The successful December 5 probe above used a separate
disposable page and a different `worldd` process/configuration; its nominated
server-reflexive pair does not prove that the deployed invite path works.
Capture `RTCPeerConnection.getStats()` and the ICE state transitions on the
deployed invite path before attributing the failure to the visitor network.

## Service-managed invite retest — 2026-12-07

The invite host now runs `cloudflared` and `worldd` as child processes of one
enabled systemd user service. The supervisor passes the generated Quick Tunnel
origin to `worldd`, which republishes its signed provider record under the
stable HostID. The visitor browser was run on pi3 with
`default_public_interface_only`, so its ICE policy excluded ZeroTier and other
non-public interfaces. A controlled termination of the service supervisor
caused systemd to restart the unit (`NRestarts=1`); the resolver then returned a
new gateway for the same HostID, and pi3 fetched its `/healthz` response. This
verifies restart and locator refresh, not a Quick Tunnel uptime guarantee.

The first retest exposed a host configuration problem: `worldd` advertised no
ICE servers, Chromium gathered only a host candidate, and ICE did not connect.
Adding the same STUN endpoint used in the December 5 POC produced a different
result. On the invite route, Chromium received HTTP 101 for the WSS upgrade,
the `connected` response and WebRTC answer, then reached ICE `connected`. The
selected candidate pair was nominated and `succeeded`, with server-reflexive
candidates at both ends. The WebRTC data channel opened and returned the signed
manifest and region responses. No world-data frame traversed the tunnel. This
proves that this pi3-to-host network pair can enter through the invite without
ZeroTier or TURN; it does not prove direct ICE will work on every NAT or
firewall.

The first render capture after those responses found `structuredClone` missing
in Chromium 92. `LocalRegionConnector` now copies its validated JSON experience
without that newer API, and the deployed bundle no longer contains the call.
The next capture had no connection error and reached the graphics-backend
startup screen, but the full scene did not finish rendering in this headless
browser run. Visual scene completion in a current desktop browser remains
unverified (**0% done**). The earlier December 6 ZeroTier-onboarding screen was caused
by the missing server STUN configuration; it was not evidence that pi3's public
network blocks UDP.

## Paths used

```mermaid
flowchart LR
  B[pi3 Chromium]
  C[Google STUN]
  CF[Cloudflare Quick Tunnel]
  P[Temporary local HTTP/WSS proxy]
  W[Local worldd]
  B -->|HTTPS page and WSS signaling| CF --> P --> W
  B <-->|Direct WebRTC data channel over UDP| W
  B -. candidate discovery .-> C
  W -. candidate discovery .-> C
```

The Cloudflare Quick Tunnel exposed only a disposable probe page and the WSS
signaling route. A temporary local Node proxy served the page and proxied
`/gateway` to `worldd` on loopback. Once signaling supplied the offer and
answer, Chromium and `worldd` sent the data-channel traffic directly over the
nominated UDP candidate pair. The measured candidate pair, rather than the
signaling route, is the evidence that world data did not traverse Cloudflare.

`worldd` used `stun:stun.l.google.com:19302` for ICE candidate discovery. STUN
revealed each peer's public mapped address and port; it did not relay the data
channel. The official [WebRTC peer-connection guide](https://webrtc.org/getting-started/peer-connections)
uses this STUN URL in its ICE configuration example.

The gateway at `[redacted IPv4]` did not answer UPnP discovery on `wlo1` in this run,
so `worldd` had no UPnP mapping and logged that it was continuing with
ICE/STUN. The STUN-derived candidate pair was sufficient. The `worldd`
UPnP-discovery code was also narrowed in commit `0202ecd9` so an explicit
`--webrtc-interface wlo1` allowlist scopes gateway discovery to that interface
instead of probing ZeroTier interfaces.

## Reproducing the setup

Use a fresh disposable world directory and a fresh Quick Tunnel URL. Start the
local page/signaling proxy, then start `cloudflared`:

```sh
node /var/tmp/elsemesh-webrtc-poc/proxy.mjs
cloudflared tunnel --url http://127.0.0.1:5189 --no-autoupdate
```

Start the locally built `worldd` with that exact tunnel origin allowed:

```sh
worldd \
  --worlds-dir /var/tmp/elsemesh-webrtc-poc/worlds \
  --world-profile browser-poc \
  --world-name 'Browser WebRTC probe' \
  --http 127.0.0.1:5201 \
  --p2p-port 0 \
  --dht-mode client \
  --webrtc-interface wlo1 \
  --webrtc-stun-server stun:stun.l.google.com:19302 \
  --allow-browser-origin https://<quick-tunnel-host>.trycloudflare.com
```

Do not pass `--zerotier-network`. The browser test URL is:

```text
https://<quick-tunnel-host>.trycloudflare.com/probe.html?worldId=<world-id>&nodeId=<worldd-peer-id>
```

On pi3, use standard Chromium with a dedicated temporary profile and the
public-interface-only ICE policy. The DevTools port is only needed if the
automation needs to read the final result:

```sh
chromium-browser \
  --headless --no-sandbox --disable-gpu --disable-dev-shm-usage \
  --no-proxy-server --disable-background-networking \
  --force-webrtc-ip-handling-policy=default_public_interface_only \
  --remote-debugging-port=19231 \
  --user-data-dir=/var/tmp/elsemesh-pi3-chromium \
  'https://<quick-tunnel-host>.trycloudflare.com/probe.html?worldId=<world-id>&nodeId=<worldd-peer-id>'
```

Treat the test as passed only when the page reports `PASS`, the data channel is
open, `manifest.get` returns the expected world and request IDs, the selected
candidate pair is `succeeded` and nominated, and neither candidate type is
`relay`. Capture the selected pair from `RTCPeerConnection.getStats()`.

## Dependencies and limits

| Dependency | Role in this proof | Limits and operational implications |
| --- | --- | --- |
| Chromium WebRTC | Browser ICE, DTLS/SCTP data channel, and the `manifest.get` request | Requires outbound UDP to gather and check candidates. Browser policy limits candidates to pi3's default public interface; it does not turn the browser into a raw UDP socket API. |
| Google STUN at `stun.l.google.com:19302` | Lets both peers learn their public mapped UDP address and port | STUN provides discovery, not relay. The cited WebRTC guide documents the example endpoint but gives no quota or availability guarantee; do not infer production capacity from this one-session test. The STUN operator sees each peer's public IP and mapped port. |
| Cloudflare Quick Tunnel | Temporary public HTTPS page and WSS signaling route back to the local proxy | Quick Tunnels are for development, have no uptime guarantee, use a hostname that changes on restart, support at most 200 in-flight requests, and do not support SSE. Anyone with the URL can reach the exposed local service until the tunnel stops. See [Cloudflare Quick Tunnel limits](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/). |
| Local proxy | Serves the disposable page and bridges WSS `/gateway` to loopback `worldd` | Test-only helper; not required when a deployed HTTPS/WSS gateway and page already exist. |
| `worldd` | Owns the world, signs its manifest, answers gateway signaling, and handles the WebRTC data channel | Current implementation permits 32 active WebRTC sessions per process, one offer per signaling session, SDP up to 64 KiB, data-channel messages up to 2 MiB, and three concurrent RPCs per session. Idle WebRTC sessions close after two minutes. See `server/worldd/webrtc.go`. |
| Network path | Direct UDP between the two nominated public candidates | This run succeeded without UPnP or TURN. Some NATs, CGNATs, or firewalls can prevent direct ICE even with STUN; this build has no TURN relay configured, so those cases will fail rather than relay. |

This proof used one browser, one worldd session, and one small manifest
request. It does not establish production availability, high concurrency, or
success through every NAT/firewall combination. A production deployment can
replace the Quick Tunnel with its regular website and WSS signaling endpoint.
It can keep WebRTC data direct. The project deliberately excludes TURN because
relaying world traffic creates an ongoing bandwidth cost. STUN remains for
candidate discovery, but cannot relay a connection. Visitors normally use
ordinary internet without joining ZeroTier; if direct UDP fails, the client
must explain that the direct path failed and offer ElseMesh's shared ZeroTier
network as an alternate route, without claiming the network requires it unless
that has been established. Never silently switch to a paid relay.
**Roadmap — 10% done — direct-ICE reliability:** one cross-network pair has
completed direct WebRTC successfully, but reliability across representative
NAT/firewall types remains unmeasured. Improve browser diagnostics and retry
guidance without adding a TURN dependency or recurring service cost.
