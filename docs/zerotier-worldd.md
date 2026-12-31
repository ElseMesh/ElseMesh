# ZeroTier networking for worldd

There is one supported world-server executable: `worldd`. It embeds libzt
and can join ZeroTier when `--zerotier-network` is configured; pass an empty
value to run the same daemon without joining ZeroTier. Historical references
below to a separate CGO-free build describe a removed variant, not a second
supported server. See [ThruHolds](thruholds.md) for the current build and
operating instructions.

## Dedicated ElseMesh network

The owner created ZeroTier network `e3918db4832a3056` in Central for ElseMesh.
An authenticated Central UI inspection on 2026-10-10 confirmed that it is
public, has 6PLANE enabled, and uses the managed IPv4 route `172.22.0.0/16`.
A native client previously received `[redacted IPv4]/16`, consistent with that
range. On 2026-10-10, a disposable libzt `worldd` identity (`[redacted test ZeroTier NodeID]`)
also joined and received `[redacted IPv4]`, within the configured `/16`, plus its
expected 6PLANE address. The host kernel's route lookup for `[redacted IPv4]`
selected the ordinary `wlo1` default gateway (`[redacted IPv4]`), confirming that
this userspace libzt address is not installed as a host OS route. The current
implementation advertises and listens on both assigned managed IPv4 and
6PLANE IPv6 addresses, and routes in-prefix IPv4 libp2p TCP dials through
libzt. Same-host and Linux–Flip7 managed-address libp2p sessions are recorded
below; direct physical path and independent-NAT reachability are separate,
unverified gates. The locally stored Legacy API
token still returns HTTP 403; that blocks API reads but does not prevent
checking the settings in Central's web UI.
The Legacy API's `physicalAddress` is the IP address the member last spoke
to the controller through ([API schema](https://docs.rs/zerotier-central-api/latest/zerotier_central_api/types/struct.Member.html)); it is not a list of all peer paths or a hole-punching guarantee. A blank Central field means no such address is currently recorded for that member. A successful local join and 6PLANE assignment do not by themselves prove that Central's member record has a physical address.

The packaged daemon name is `worldd`. Its default build includes embedded
ZeroTier support and joins this network without a network-ID argument.
ZeroTier membership is optional: set `--zerotier-network=` when the owner
uses another public route such as a tunnel. The `/16` route can overlap with
private networks on a user's device; inspect local routes before relying on
managed IPv4. `worldd` reports an assigned managed IPv4 address in startup
logs, advertises its managed IPv4 and 6PLANE IPv6 addresses, and routes managed
IPv4 TCP peer traffic through libzt. IPv4 routing is restricted to the actual
prefix reported by libzt for the joined network; other IPv4 traffic uses the
normal host dialer. Managed IPv4 can overlap a user's local routes, so prefer
6PLANE where address ambiguity prevents reliable routing.

`--zerotier-udp-port N` selects libzt's primary physical UDP port before the
node starts; zero preserves libzt's default selection. Startup logs the actual
primary port. This does not disable ZeroTier's optional secondary-port/NAT
fallback and does not promise that a router preserves the mapping for another
protocol. `worldd`'s shared Pion ICE mux can select a matching fixed port with
`--webrtc-udp-port-min N --webrtc-udp-port-max N`. With embedded ZeroTier,
worldd defaults that socket to UDP `42902`, separate from the libp2p TCP/QUIC
port `42901`; pass both bounds as `0` to request an ephemeral port. `worldd`
keeps libzt running and binds a second Pion packet socket to the same numeric
UDP port inside libzt's virtual IPv4 network. Pion also keeps its normal host
UDP socket for public ICE. The two sockets use separate network stacks; neither
takes over nor stops libzt's physical UDP socket. Visitors use ordinary system
ZeroTier clients and do not need a modified ZeroTier install. This provides an
overlay ICE candidate, but it does not guarantee that a peer is a member of the
overlay or that a public ICE path succeeds. Rendezvous, STUN, and the HTTPS/WSS
gateway remain separate connectivity mechanisms.

The Legacy Central API token at `~/.config/zerotier/central-api-token` is an
administration credential, not a runtime setting. Keep it owner-readable only
(mode `0600`), do not copy it into a repository or world/client configuration,
and do not include it in command output or logs. A read-only request to the
documented Legacy API endpoint returned HTTP 403 on 2026-10-10; the local file
is still mode `0600`. The saved credential is not accepted, but current network
settings have been checked through the authenticated Central UI. Replacing the
local API credential is not required for world runtime or peer connectivity.
Never share the token in chat or source control.

The 2026-11-21 Central UI inspection confirmed this custom, stateless policy.
It explicitly drops frame types other than IPv4, ARP, and IPv6; its default
action also drops unmatched packets, so only the listed traffic is allowed:

```text
drop not ethertype ipv4 and not ethertype arp and not ethertype ipv6;
accept ethertype arp;
accept ipprotocol tcp and dport 42901;
accept ipprotocol tcp and sport 42901;
accept ipprotocol udp and dport 42901;
accept ipprotocol udp and sport 42901;
accept ipprotocol udp and dport 42902;
accept ipprotocol udp and sport 42902;
accept ipprotocol 1;
accept ipprotocol 58;
```

Both source and destination port rules are required because custom ZeroTier
rules are stateless. This permits peer traffic on TCP/UDP `42901` and WebRTC
ICE on UDP `42902`; it is not a public-host firewall rule. The rules were
saved and persisted in Central. If either daemon port changes, update the
policy as well.
These rules govern traffic inside the overlay; the host firewall separately
needs to permit libzt's outbound UDP bootstrap/peer traffic over the physical
network. The browser HTTPS/WSS gateway does not need an overlay rule unless
clients intentionally connect to it over ZeroTier.

The configured custom rules are a narrow policy for TCP and QUIC on `42901`
and WebRTC on `42902`. Keep any future ports similarly explicit and update
both directions where the rules engine is stateless. See the
[ZeroTier Rules Engine guide](https://docs.zerotier.com/rules/) before changing
the policy. These rules apply only to overlay traffic; they do not open the
machine's public firewall.

Public membership means anyone who knows this network ID may join; application
identity signatures and world permissions must still be enforced by ElseMesh.

`worldd` listens for libp2p TCP and QUIC on port `42901` by default (the port
can be changed with `--p2p-port`). Permit TCP and UDP on the chosen peer port
in the network flow rules and the host firewall. TCP carries the TCP transport;
QUIC carries UDP. If using the default, announce the assigned 6PLANE address
when starting it so peers can dial the overlay address:

```sh
worldd --announce-address /ip6/<this-host-6plane-address>/tcp/42901 \
  --announce-address /ip6/<this-host-6plane-address>/udp/42901/quic-v1
```

The daemon's TCP and QUIC listeners bind on IPv6 when an IPv6 announce address
is supplied. Use a currently assigned address for that host only. The last
recorded network policy allowed TCP 42901 explicitly and UDP through a broader
existing rule; verify that policy in Central before relying on it. ZeroTier
flow rules are enforced in the distributed network path, so verify the
required peer traffic in both directions. If either transport cannot connect,
check Central's rules and the local OS firewall for the selected port on the
ZeroTier interface.

## Browser access and decentralized world access

Ordinary browsers do not join the ZeroTier LAN. Publish the daemon's HTTPS/WSS
gateway and configure the hosted client to use that gateway for signaling and
fallback. The client can use a direct WebRTC data channel to a standalone
`worldd`; this has passed a loopback Chromium check but not a cross-NAT or
public test. Browser-hosted owner sessions still need the reverse gateway path
and do not yet support direct WebRTC; see [browser hosting](browser-hosting.md).
Do not expose the Central API token to a browser.

Portal links identify worlds and peers using signed ElseMesh identity. A ZeroTier
address is a transport locator, not proof of ownership or permission. Central
may be unavailable after setup: world identity, portal resolution, and access
authorization must continue to work without a Central API request.

## Embedded libzt transport

Embedded libzt uses runtime-selected UDP sockets for its encrypted outer
transport. Systems with packet filtering should track the active sockets
dynamically; a fixed physical UDP port is not part of the worldd contract.
Do not expose worldd's inner TCP or HTTP listener on the public interface for
libzt. The HTTP gateway shares the libzt TCP peer listener: detected HTTP
connections are handed directly to the existing in-process HTTP server through
a `net.Listener`, preserving connection-scoped authenticated peer metadata;
libp2p traffic continues through the loopback TCP forwarder. This keeps overlay
gateway traffic on the configured `--p2p-port` and its corresponding ZeroTier
Central flow rule even when the loopback HTTP port is ephemeral. See ZeroTier's
[corporate firewall guidance](https://docs.zerotier.com/corporate-firewalls/)
and [root server whitelist](https://docs.zerotier.com/whitelist/) for the
outer-path requirements.

For accepted overlay TCP sockets, the libzt fork's `zts_getpeerinfo()` returns
the authenticated origin NodeID and observed hop count. `worldd` uses only the
authenticated NodeID, hashes it together with the WorldID, and links it to the
player during invite admission. Public TCP/HTTPS connections have no such
identity. The hop count is mutable route metadata and is never admission proof.
The browser cannot provide either value. This does not associate an inner UDP
packet or a physical UDP endpoint with a NodeID.

The ElseMesh ZeroTier network is public membership. It encrypts and
authenticates overlay traffic, but membership alone is not player authorization.
Each hosted world must use its own persistent embedded ZeroTier identity, so
the world's `worldd` HostID is its current overlay identity, not the world's
permanent identity. Do not share one `--zerotier-data` directory between
worldd instances. A versioned `i3-` invite contains the persistent 8-byte
WorldID, owner PeerID hash, 128-bit random secret, player number, and required
four-byte private IPv4-plus-port locator; it never contains the ZeroTier
NodeID or network ID. The browser tries that direct locator first. The
configured HTTPS resolver is a later fallback and carries no world data.
`worldd` stores a SHA-256 verifier, player number, expiry,
revocation state, and optional world-scoped account identity. Tickets do not
expire by default; an owner may set a finite lifetime up to 24 hours. Create
one from the destination world's persistent data directory with
`worldd --create-invite PLAYER_NUMBER`,
`--invite-private-ipv4 <172.22-address>`, and the same fixed `--p2p-port` as
the running daemon; it prints an `https://elsemesh.org/#invite=` URL. The
private locator is mandatory so a player already on ElseMesh ZeroTier can
take that route before any public gateway or resolver request.

Google account binding requires `--accountd-url` on `worldd` and accountd
configuration in the browser app. `accountd` remains a separate process and is
not started by `worldd`; run it under a service manager or deployment
supervisor. It can be shared by multiple world hosts. When a visitor submits a
session for invite binding, `worldd` checks `accountd` on demand with a
four-second timeout and distinguishes an unavailable service from a rejected
session. A valid bearer ticket itself authorizes guest admission and package
delivery without `accountd`, until its optional expiry, revocation, or linkage
to a verified identity. Identity-required routes do require a recognized
identity. Issuing an invite enables the private-content gate before the
manifest, package chunks, role state, regions, or presence are returned. Each
content capability lasts at most 24 hours and never past an explicit ticket
expiry; for a non-expiring ticket, the browser can re-admit with that ticket
when its capability expires. After identity linkage, a previously linked
browser key can silently recognize the visitor. If that key is lost, a
previously linked provider identity can authorize its replacement.

`worldd` includes libzt and joins the dedicated network by default, without
installing the separate ZeroTier One service or passing `--zerotier-network`.
Edit the source checkout. The unified build helper uses an existing independent
build sibling when `cpto` is installed; if that sibling resolves to the source
tree, or `cpto` is unavailable, it builds in the source tree. It does not copy
or synchronize trees. Build libzt for the target platform first. With the
standard sibling layout, the helper discovers `../libzt/include` and the
matching library under the sibling `libzt.build`; set `LIBZT_SOURCE_ROOT`,
`LIBZT_BUILD_ROOT`, or the specific include/library variables only for a
nonstandard installation. To use another prepared server tree explicitly, pass
its `server` directory with `--build-server` and select the source checkout
separately with `--source-root`.

```sh
cd "$HOME/src/elsemesh"
tools/build-server.sh --os linux --arch amd64
```

This creates `worldd` under the selected server tree's `bin/` directory.
The script prints the artifact path after a successful build and embeds the
source checkout's current commit; set `BUILD_REVISION` explicitly when building
from a source snapshot without Git metadata. It places the matching `libzt.so`
beside the binary and embeds an `$ORIGIN` runtime search path, so the binary
starts without a separate `LD_LIBRARY_PATH` when both files remain together.
The default network ID is compiled into `worldd`, so operators do not need to
pass an ID to join it. Set `--zerotier-network=` to disable ZeroTier membership,
or provide another network ID to join a different network.

The build helper includes libzt by default. An owner who is certain that
ZeroTier will not be used can exclude it with
`tools/build-server.sh --without-zerotier`; that build omits the bundled
`libzt.so` and defaults to no ZeroTier membership. This choice affects the
binary's capabilities, while `--zerotier-network=` only disables membership
for a run of the default binary. The no-ZeroTier binary cannot mint a real
`172.22.0.0/16` locator. Its invite command requires `--invite-gateway` and
creates a ticket or identity route that starts on that public gateway or a
configured resolver.

The former CGO-free build used a host-managed ZeroTier interface. That
separate build target was removed so identity, hosting, and optional ZeroTier
joining belong to the same `worldd` daemon. It is not a supported second
server mode.

### Observed physical peer endpoints

The current libzt source already exposes active physical path observations with
`zts_core_query_path_count(peerId)` and `zts_core_query_path(peerId, index,
buffer, length)`. The caller holds libzt's core lock around both queries. Each
successful path query returns an endpoint string in `IP/UDP-port` form; expired
paths are excluded. This is learned from the running node's peer state, not a
ZeroTier Central lookup. In the current libzt implementation, a missing peer
returns `ZTS_ERR_NO_RESULT`; a peer present in the core peer list can return a
count of zero when it has no queryable direct path. The query filters out
expired paths, non-IP address families, and endpoints with UDP port zero. A
zero count does not distinguish a relay-only peer from a peer with no recently
observed direct path. The address and port can change and only describe a
currently observed ZeroTier path. `worldd` queries them only through the
opt-in loopback diagnostic; normal peer traffic continues over the managed
ZeroTier overlay.

This API is sufficient to observe the endpoint and port; no libzt source patch
is currently needed for that information. It does not export a socket handle,
reserve a port for another protocol, or guarantee that a distinct UDP protocol
can traverse the same NAT mapping. ZeroTier owns its transport socket and
expects authenticated ZeroTier packets. A future direct ElseMesh transport
would need a proved endpoint-exchange and NAT-traversal protocol plus safe
packet demultiplexing (or its own socket/mapping); it must keep the managed
overlay as fallback. Do not treat a path query result as a routable stable
address or permission to bypass overlay identity and world authorization.

For an opt-in local diagnostic, start `worldd` with
`--zerotier-path-diagnostics`; keep its `--http` listener bound to a numeric
loopback address such as the default `127.0.0.1:5200`. Then query a known
10-digit ZeroTier peer ID:

```sh
curl 'http://127.0.0.1:5200/debug/zerotier/paths?peerId=0123456789'
```

The endpoint returns the currently observed physical `IP/UDP-port` paths, an
empty list when the peer is known but has no queryable direct path, or 404 when
libzt does not know that peer. The endpoint is disabled by default; startup
rejects it if the HTTP listener is not bound to a loopback IP. `/healthz`
returns only `status: ok`; it is exposed through public gateways and deliberately
does not disclose peer counts, node identity, or WorldID. Use daemon logs and
local diagnostics when investigating libp2p or DHT state. The health endpoint
does not report ZeroTier peer/path status.
Requests also must arrive from
loopback without proxy-forwarding headers and use a loopback Host value. Do not add this diagnostic path to a
public reverse-proxy allowlist: physical endpoint addresses are sensitive and
ephemeral. This query observes ZeroTier's path only; it does not switch traffic
to a different protocol.

On 2026-10-11, focused handler tests passed in both ordinary and `zerotier`
builds, and Linux amd64 plus Android arm64 diagnostic binaries were built.
The runtime endpoint was exercised against a live peer on both platforms. The
Linux response contained duplicate RFC1918/local candidates; it did not reveal
a public endpoint. On Flip7, the query returned HTTP 200 with an empty list for
the Linux peer ID. This confirms that libzt had a peer record but no currently
queryable direct physical endpoint for it; the result cannot distinguish
relay-only transport from no direct path. That test build's `/healthz` reported
`dhtPeers:1`, which counted ElseMesh/libp2p peers in that historical build and
was not ZeroTier path status. Current source keeps `/healthz` to liveness only.
The managed-address peer
session is evidence of overlay-carried application traffic, but direct-vs-
relayed physical transport remains unverified. Public Host and forwarded
requests were rejected. These tests did not establish independent-NAT
connectivity or direct-transport viability.
Temporary daemons, profiles, and ADB forwards were removed after the check;
existing Flip7 daemons and display state were left alone.

The embedded node identity is persisted under each world's data directory at
`<world data>/zerotier/identity.public` and `identity.secret`. The default
world data directory is `~/.config/elsemesh/worldd/`; named profiles and
world-source profiles use their own directories. The private secret file and
its directory are owner-only. `elsemesh-node-id` records the first successful
node ID; if the identity files are lost, incomplete, or produce a different
ID, `worldd` stops instead of silently accepting a replacement identity.

The former device-wide `$XDG_CONFIG_HOME/elsemesh/zerotier/` path is not
selected automatically by the per-world default. Existing identities remain
on disk; pass `--zerotier-data <path>` to keep using one for a chosen world.
Never run two libzt-enabled processes against the same identity directory.
Older `$XDG_CONFIG_HOME/tidewater/worldd/` data and identity layouts also
require explicit paths when using the current daemon; the historical
migration recorded below describes an earlier build, not current startup
behavior.
Back up each world's complete `zerotier` directory and restore it with that
world on a new installation. By default, each `worldd` profile stores its
embedded ZeroTier identity under `<world data>/zerotier`, giving each world a
stable, distinct HostID across restarts. Separate worlds can run concurrently
when they use separate world data directories. The former device-wide
`~/.config/elsemesh/zerotier/` identity is not selected automatically; pass it
with `--zerotier-data` to preserve that identity for one world. Never run two
libzt-enabled processes against the same identity directory. An explicit
`--zerotier-data` path otherwise selects the identity directory for that
process.
`worldd` waits up to 60 seconds for network membership/configuration, computes its
network-scoped 6PLANE address from its stable ZeroTier node ID, and announces
that address on TCP port 42901. TCP dials to that network's 6PLANE `/40` prefix
go through libzt; inbound connections are bridged to the ordinary libp2p TCP
listener. Other TCP addresses and QUIC/WebSocket/WebTransport/WebRTC keep their
normal paths. The address is a transport locator only; signed identity and
world authorization remain authoritative.

On Linux and Android, `worldd` first inspects host interfaces and selects
active hardware-backed links (or links with a default route) that have a global
unicast address. It asks libzt to exclude the other interface-name prefixes
before startup. This avoids ZeroTier discovery traffic over loopback,
container bridges, and existing ZeroTier interfaces while keeping multiple
usable uplinks available. If inspection fails or finds no usable uplink, it
leaves libzt's own interface discovery enabled. The startup log lists the
selected interfaces and excluded prefixes.

An explicit exclusion remains available for a known problematic interface:

```sh
worldd --zerotier-blacklist-interface example0
```

The argument is an interface-name prefix (maximum 15 bytes) and calls libzt's
`zts_init_blacklist_if()` before node start. It adds to the automatic policy
and changes only this libzt node's interface selection; it does not alter host
routes or firewall policy.

This path requires a libzt build for each target architecture and its native
dependencies. For Android arm64, build `libzt.so` with the Android NDK for
`arm64-v8a` and API 26 or newer, then cross-build `worldd` with the matching
NDK compiler. The Android arm64 build and Flip7 daemon validation are recorded
below; this repository does not yet distribute prebuilt libzt libraries.
The build also depends on the licensing terms and notices shipped with the
exact libzt version; keep those notices with distributed builds. Users who
already have ZeroTier One can use the native setup above without cgo. A browser
does not join ZeroTier: it connects through the HTTPS/WSS gateway or supported
browser peer path.

## Build and validation status

Android arm64 was built on Linux with NDK r29 (`29.0.14206865`), ABI
`arm64-v8a`, and minimum API 26. The libzt configuration used
`ZTS_NDK_ONLY=ON`, shared-library output, and disabled host-only tests and
examples. Run `tools/build-libzt-android.sh` from the ElseMesh source checkout
to synchronize the adjacent libzt source into `libzt.build/elsemesh-source`
and build from that mirror against the existing ZeroTierOne `exp3` checkout.
Outputs go to `libzt.build/android-arm64-elsemesh-exp3`; the script rejects
build paths inside ElseMesh, libzt, or ZeroTierOne source trees. It does not
copy ZeroTierOne into `libzt/ext` or link a build tree to a source tree. CMake
reads the existing ZeroTierOne checkout as an input and writes generated files
only into the external build directory. Override `LIBZT_SOURCE_ROOT`,
`ZEROTIERONE_SOURCE_ROOT`, `LIBZT_BUILD_ROOT`, `LIBZT_SOURCE_MIRROR`,
`LIBZT_ANDROID_BUILD`, or `ANDROID_NDK_ROOT` for a different layout. The
equivalent manual CMake commands are:

```sh
NDK=/path/to/android-ndk
BUILD_ROOT=/mnt/kingston/builds/rebroad/src/libzt.build
mkdir -p "$BUILD_ROOT/elsemesh-source"
cpto --no-lngit --nogit /path/to/libzt "$BUILD_ROOT/elsemesh-source"
cmake -S "$BUILD_ROOT/elsemesh-source" -B "$BUILD_ROOT/android-arm64-elsemesh-exp3" \
  -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" \
  -DZTS_ZEROTIERONE_SOURCE_DIR=/path/to/ZeroTierOne \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-26 \
  -DZTS_NDK_ONLY=ON -DBUILD_SHARED_LIB=ON -DBUILD_STATIC_LIB=OFF \
  -DBUILD_HOST_SELFTEST=OFF -DBUILD_HOST_EXAMPLES=OFF \
  -DALLOW_INSTALL_TARGET=OFF -DZTS_DISABLE_CENTRAL_API=ON
cmake --build "$BUILD_ROOT/android-arm64-elsemesh-exp3" --target zt-shared --parallel
```

This build was validated against the ElseMesh owner's ZeroTierOne `exp3` fork
at commit `be0d1923d88d62f7c9e9499d96a1fb541a870153` (including the Android
thread-affinity fix). Set
`ZTS_ZEROTIERONE_SOURCE_DIR` to the existing checkout; libzt reads its source
directly and writes build outputs only under the external CMake build
directory. No copy or symlink into `ext/ZeroTierOne` is needed. libzt detects
the fork's `node/ECC.hpp` API and selects its C++17, `ZT_Node_Config`, and
ECC-key compatibility path. When the pinned upstream `C25519` API is present
instead, it retains the C++11 and upstream constructor path. The fork also
skips unsupported CPU-affinity pinning on Android (ZeroTierOne commit
`be0d1923d`).

The resulting `libzt.so` is an AArch64 Android shared library and depends
only on Android system libraries. Build `worldd` against that library and
the matching NDK compiler with:

```sh
CC=/path/to/ndk/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android26-clang \
CXX=/path/to/ndk/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android26-clang++ \
tools/build-server.sh \
  --target worldd --os android --arch arm64 \
  --build-server /path/to/prepared/external/server-build \
  --output /path/to/prepared/external/server-build/bin/android-arm64
```

The build helper omits the Linux `libstdc++` linker flag on Android and applies
the Go linker compatibility option needed by the Android network-interface
dependency. The helper automatically bundles the matching Android `libzt.so`
beside `worldd`; keep both files together when installing it.

On the Flip7, two temporary `worldd` processes with separate libzt state
directories joined network `e3918db4832a3056`. They received distinct 6PLANE
addresses, dialed each other over the 6PLANE TCP path, and each reported one
DHT peer. This verifies Android arm64 loading and a successful libzt-backed
peer connection on one device. It does not establish connectivity between
different devices or different NATs, and it did not exercise the game
renderer. Test identities and files were kept under Termux `$PREFIX/tmp`; no
permanent phone identity was created or changed.

On 2026-10-10, a fresh Flip7 node and a Linux `worldd` node on this
development host joined `e3918db4832a3056` with distinct ZeroTier IDs and
6PLANE addresses. While the Linux process was running, the Flip7 health
endpoint briefly reported one DHT peer; a later sample returned zero. This is
evidence of an inter-device peer connection, but not a stable/sustained path
or a world/portal asset exchange. The two devices produced the same hash when
their public IPv4 egress responses were compared, so the run does not prove
separate-NAT traversal. The restricted-shell attempt timed out; the same Linux
test identity joined when run with host-network access. This distinguishes the
execution environments but does not identify the network-layer cause.

Host `adb devices -l` lists no attached phone, but the Termux ADB client can
connect to the phone's local debug endpoint at `127.0.0.1:5555`. At the latest
screen check Android reported `mWakefulness=Dozing`; the capture was black, so
it did not verify rendering or visual quality. The renderer check still needs
an awake, unlocked phone. The temporary daemon was stopped; the persistent
phone ZeroTier identity was not touched.

On 2026-10-10, `tools/build-worldd.sh` was run with no `LIBZT_*` overrides.
It discovered the sibling libzt source and external build, produced the Linux
binary and colocated `libzt.so`, and `ldd` resolved that library through the
binary's `$ORIGIN` path with no `LD_LIBRARY_PATH`. A separate Android arm64
cross-build did the same using the NDK. The installed pair ran on the Flip7
with `LD_LIBRARY_PATH` unset; a temporary daemon joined the default network
and reported its 6PLANE address. This verifies default build discovery,
runtime library loading, and Android network join; it does not establish a
second-device or separate-NAT connection.

After the fork-compatibility changes, a clean 128-step `zt-shared` rebuild
passed with `ZTS_ZEROTIERONE_SOURCE_DIR` pointing directly to the `exp3`
checkout. The generated Ninja rules name source files under that checkout;
all object files and libraries are written under the external libzt build
tree. `worldd` was rebuilt against the resulting artifact. `llvm-readelf`
confirmed both outputs are Android AArch64/API 26 binaries; `worldd`
depends on `libzt.so` plus Android system libraries.

The rebuilt binaries were then copied to a disposable Termux directory on the
Flip7. Their SHA-256 hashes matched the external build artifacts, and
`worldd --version` printed `d8f2eb2017c7892a6b094fe1cab06250f622a0a8`. A
fresh temporary libzt identity (`[redacted test ZeroTier NodeID]`) joined network
`e3918db4832a3056` at `[redacted 6PLANE address]`; `/healthz` returned
`status: ok` with `dhtPeers: 0`. Android still denied libp2p's interface
enumeration (`netlinkrib: permission denied`), while the ZeroTier join and
loopback health endpoint succeeded. The process was stopped and its temporary
identity and files were removed. This validates the new binary on-device, not
peer connectivity, portal transfer, or renderer appearance.

A native Linux amd64 `zt-shared` build and `worldd` link also passed with
`ZTS_ZEROTIERONE_SOURCE_DIR` set to the same fork checkout. A disposable Linux
daemon joined the dedicated network as node `[redacted test ZeroTier NodeID]` at
`[redacted 6PLANE address]`; its loopback `/healthz` returned HTTP 200 and
`status: ok` with `dhtPeers: 0`. The daemon was stopped and its temporary
identity removed. This confirms Linux startup and health against the direct
source build, but not peer discovery or public reachability.

That Flip7 runtime smoke used an independent build-tree copy of the same
ZeroTierOne `exp3` commit. The subsequent direct-source CMake build passed,
but it has not been redeployed: the host's next SSH attempt returned `No route
to host`. The direct-source build is compile-verified; its exact artifact has
not received a second device runtime check.

## Remaining validation

An earlier Linux amd64 `worldd` build joined the dedicated ElseMesh network;
its disposable node ID was `[redacted test ZeroTier NodeID]` and it announced 6PLANE address
`[redacted 6PLANE address]`. On 2026-10-04, two separate Linux `worldd`
processes, each with its
own libzt state directory and ZeroTier identity, both joined public network
`e3918db4832a3056` and received distinct 6PLANE addresses
`[redacted 6PLANE address]` and `[redacted 6PLANE address]`. These were isolated test identities using
explicit separate storage paths; normal installations now reuse the single
device-wide identity described above. That earlier Linux pair test failed
before the custom connection adapter was fixed. The later Flip7 test above
confirms that the adapter can establish a peer connection. The managed IPv4
address was not queried through libzt; current `worldd` code only uses and
announces the 6PLANE IPv6 address.

### Latest clean two-device retry (2026-10-10)

The Android arm64 daemon was rebuilt from source revision
`bc0f06b22ea5b46568f73a922bf45352c3977c32` with NDK r29 and the existing
libzt build whose CMake cache points directly to
`/mnt/kingston/@home/rebroad/src/ZeroTierOne`. Its binary and `libzt.so` were
copied to a disposable Termux directory; SHA-256 hashes matched the external
build artifacts. The source `server` directory was synchronized into the
external build tree with `cpto --no-lngit --nogit`; no build-to-source links
were created.

One Linux node and one Flip7 node each used fresh, separate world and libzt
state directories. Both joined `e3918db4832a3056` and returned healthy local
`/healthz` responses. The Linux node was `[redacted test ZeroTier NodeID]` at
`[redacted 6PLANE address]`; the phone was `[redacted test ZeroTier NodeID]` at
`[redacted 6PLANE address]`. The phone's bootstrap dial to the Linux
6PLANE TCP address on port `42901` timed out, and both health responses showed
`dhtPeers: 0`. This clean retry does not establish inter-device connectivity.
This retry used the then-current pre-policy state; the Central policy was
checked and saved afterward through the authenticated UI. The timeout does not
identify the cause. Both test daemons and their disposable files were removed
after the run.

### Post-policy peer check and current access state (2026-10-10)

After saving the stateless Central policy documented above, a new Linux node
(`[redacted test ZeroTier NodeID]`, `[redacted 6PLANE address]`) and a new Flip7 node
(`[redacted test ZeroTier NodeID]`, `[redacted 6PLANE address]`) joined the dedicated network.
Both local `/healthz` endpoints returned `status: ok`, but the phone's bootstrap
dial to the Linux node at TCP `42901` timed out and both reported
`dhtPeers: 0`. The separate-NAT condition was not established, and this result
does not prove whether Central, host routing, libzt path establishment, or the
network topology caused the failure.

The Linux connection adapter now retains libzt's `zts_connect` return code in
the error even when libp2p's context deadline also fires. This diagnostic was
built for Linux amd64 and Android arm64, and `go test -tags zerotier ./worldd`
passed on Linux. It has not yet been exercised on the Flip7: the current host
has no ADB device listed, and `ssh flip7` resolves to `[redacted IPv4]` but fails
with `No route to host`; the host's ZeroTier neighbor entry for that address is
incomplete. A Linux-only network-enabled smoke test did join the network as
`[redacted test ZeroTier NodeID]` (`[redacted 6PLANE address]`) and returned healthy local status,
but had no bootstrap peer and therefore showed `dhtPeers: 0`.

After that retry, two Linux `worldd` processes with fresh, isolated
identities were run on the same host using the final `c303ce6` build-tree
artifact. Both joined the dedicated network as `[redacted test ZeroTier NodeID]`
(`[redacted 6PLANE address]`) and `[redacted test ZeroTier NodeID]`
(`[redacted 6PLANE address]`). The second daemon bootstrapped to the first
using its 6PLANE `/ip6/.../tcp/42901` address, and both `/healthz` responses
reported `dhtPeers: 1`. This verifies a successful libzt-backed daemon peer
connection over 6PLANE on one host. It does not validate different hosts,
separate-NAT traversal, or sustained world-content exchange. The processes and
their test identities were stopped and removed after the check. The executable
and `libzt.so` remained in the external `.build` tree; no build-to-source links
were created.

Use a network-enabled test shell for live libzt checks. A first attempt from the
restricted build shell could not bring the node online; that was a sandbox
network restriction, not evidence of a ZeroTier runtime failure. Source edits
remain under the source tree and binaries under the mirrored external build
tree; the trees are copied/synchronized with `cpto`, not linked together.

### Managed IPv4 implementation and live check (2026-10-10)

`worldd` now reads the assigned IPv4 address and prefix from libzt, binds a
libzt IPv4 TCP listener on the configured daemon port, advertises the resulting
`/ip4/.../tcp/...` address, and uses libzt for TCP dials only when the IPv4
destination lies inside that assigned prefix. The 6PLANE IPv6 listener and
route remain enabled. Unit tests cover IPv4/IPv6 address announcements and
invalid-address rejection. Linux amd64 and Android arm64 builds passed, and
`go test -tags zerotier ./worldd` passed on Linux.

In a disposable two-node check, Linux received `[redacted IPv4]/16` and Flip7
received `[redacted IPv4]/16`; both also received 6PLANE addresses and reported
both IPv4 and IPv6 TCP multiaddresses. Flip7's bootstrap attempt to the Linux
managed IPv4 address on TCP `42901` timed out. This verifies assignment,
listener startup, and address advertisement, but not IPv4 peer connectivity.
The test ended when the Flip7 went offline. Its disposable test files remain
under Termux's private temporary directory and did not replace the normal
installation or persistent ZeroTier identity. No phone retry is possible
while it is offline, so the cause of the timeout is unresolved.

### Managed IPv4 Linux peer check (2026-10-10)

Two Linux `worldd` processes using separate temporary world data and libzt
identities joined the same public network. They received
`[redacted IPv4]/16` and `[redacted IPv4]/16`; the first node listened on the
flow-rule-allowed TCP port `42901`. The second bootstrapped to the first using
`/ip4/[redacted IPv4]/tcp/42901`. Both local `/healthz` responses identified
their expected process and reported `dhtPeers: 1`. This verifies a managed
IPv4 TCP connection and bidirectional libp2p peer session on one Linux host.
The test used the allowed port; an earlier attempt using `43901` was invalid
because the Central policy does not allow that port. This does not validate
separate hosts, distinct NATs, or internet relay behavior. Both daemon
processes were stopped and their temporary state removed.

### Later Flip7 runtime retry (2026-10-10)

A current Android arm64 `worldd` and matching `libzt.so` were run from a
separate Termux temporary directory, leaving the installed daemon and its
persistent identity untouched. The node record reports PeerID
`[redacted test libp2p peer ID]`, IPv4
`[redacted IPv4]/16`, and 6PLANE `[redacted 6PLANE address]` on TCP port
`42902`. Its local `/healthz` returned `status: ok`, but `dhtPeers` remained
zero while it attempted to bootstrap to a temporary Linux node. Thus the daemon
joined the network and advertised both address families, but this retry did
not prove cross-device peer connectivity. The host's ordinary ZeroTier client
is on a different overlay and has no route to this 6PLANE address; peer testing
must use the daemon's embedded libzt path on both sides. The Linux test process
did not expose a reachable local HTTP listener during this retry, so its
startup/listener state must be resolved before attributing the zero-peer result
to Central policy, host firewall, or NAT behavior. The phone's TCP ADB
connection was available, but it did not change this network result.

The remaining tests are:

1. Repeat the live peer check across independently routed/NATed networks and
   record whether the path is direct or relayed.
2. Verify the saved Central flow policy continues to allow the configured
   daemon ports and replies when those ports change.
3. Test browser gateway/WebRTC access and relay fallback without ZeroTier in
   the browser.
4. Confirm operation while the Central API is unavailable.
5. Check the game renderer and visual quality on the Flip7; the completed
   Android network check exercised only the headless daemon.

### Listener shutdown check (2026-10-10)

An earlier implementation set a 250 ms receive timeout on each libzt listener.
That did not bound `zts_accept`: inspection of the libzt lwIP socket code showed
that its `lwip_accept()` path does not apply `SO_RCVTIMEO`. On Android, SIGTERM
while a peer was connected then caused `FORTIFY: pthread_mutex_lock called on a
destroyed mutex` while a goroutine was still in `zts_accept` as libzt was being
freed. The earlier idle Android shutdown check therefore did not verify the
active-peer shutdown path.

The implementation makes listener sockets nonblocking, cancels and joins
accept loops before teardown, closes the libp2p host before closing libzt
listeners, and waits for accepted bridge proxies before calling
`zts_node_free()`. Focused Linux tests and Linux/Android arm64 builds passed.
The later Linux and Android active-peer results are recorded below; earlier
idle-only shutdown checks did not verify active-peer shutdown.

The earlier isolated Android runtime attempt used the revised binary and a
previously successful test identity, but its bootstrap dial timed out and
`dhtPeers` stayed at zero, so it did not exercise shutdown with an active peer.
The subsequent 6PLANE attempt could not be recovered after its observation
handle disappeared. These historical attempts do not establish the current
Android shutdown result; the verified active-peer test is recorded below.

### Linux active-peer shutdown verification (2026-10-11)

The shutdown hang was in the application adapter's concurrent use of a libzt
socket: libp2p may read, write, and close a connection from different
goroutines, while libzt's lwIP build has `LWIP_NETCONN_FULLDUPLEX` and
`LWIP_NETCONN_SEM_PER_THREAD` disabled. Enabling lwIP's alpha full-duplex mode
in the vendored library would also require per-thread API semaphore hooks and
safe mailbox wake-and-drain behavior in its Unix `sys_arch.c`; toggling those
options alone would be unsafe.

The Go adapter now uses short socket-operation timeouts and serializes each
libzt C socket call, while retaining concurrent Go `Read` and `Write` callers.
Its listener accept loop is nonblocking and joined before teardown. This keeps
the library's existing socket configuration and avoids concurrent C calls on
the same socket.

Verification used two disposable Linux `worldd` processes with fresh world
and ZeroTier state directories. Both joined network `e3918db4832a3056`. The
second bootstrapped to the first at its ZeroTier managed IPv4 address
`[redacted IPv4]`, on the Central-allowed TCP port `42901`; its own local
listener used a separate port. Both `/healthz` endpoints reported one live
DHT peer. This exercised the libzt-backed dial path and active-peer shutdown,
but used two processes on the same host and does not prove cross-host,
independent-NAT reachability. SIGTERM shut down each daemon with exit status
0. No SIGQUIT or forced kill was needed. A separate host-LAN bootstrap also
exited cleanly, but the managed-IPv4 run is the stronger libzt-path check.

This result does not presently justify modifying libzt itself. Revisit a
library change only if broader tests expose a libzt defect the adapter cannot
correctly handle. The Linux and Android active-peer shutdown results below
confirm the application adapter handles the tested connection lifecycle.
Cross-NAT traversal, relay fallback, and full world-content exchange remain
separate validation gates.

### Linux–Flip7 managed-IPv4 peer and shutdown verification (2026-10-11)

The Linux test daemon was kept alive in a tracked terminal session. It used a
fresh test identity, network `e3918db4832a3056`, managed IPv4
`[redacted IPv4]/16`, and `--zerotier-blacklist-interface spod`; `/healthz`
reported `status: ok`. Its p2p listener used the Central-allowed TCP port
`42901`. The Flip7 test used a different temporary identity, joined the same
network at `[redacted IPv4]/16`, and bootstrapped to that Linux address. The
phone `/healthz` reported `dhtPeers: 1`, confirming a live cross-device
managed-IPv4 peer. SIGTERM then stopped the Android daemon with exit status 0;
the Linux test daemon was also stopped cleanly. The matching Android binary
and `libzt.so` hashes were checked against the build artifacts before
deployment, and the user's other Termux daemons and persistent identities were
left untouched.

The test establishes a live peer between separate devices, but not separate
NATs: both may have shared the same network egress. It also does not yet verify
portal handoff, content transfer, sustained peer stability, or relay fallback.

### Local persistent identity checks (2026-10-11)

The current Linux `worldd` was rebuilt from this checkout into the external
ElseMesh build tree. With a fresh isolated Linux data directory, two separate
`worldd --print-node-id` invocations returned the same libp2p PeerID
(`[redacted test libp2p peer ID]`); its `node.key` was
mode `0600`. Focused `go test -count=1 ./worldd -run 'TestZeroTierIdentity|TestMigrateLegacyZeroTierStorage'` also passed, covering the persistent ZeroTier node-ID marker, replacement/loss rejection, and legacy state migration.

These checks confirm the local libp2p key persists across fresh CLI
invocations and the ZeroTier marker logic behaves as intended. They do not
by themselves prove that a real libzt node retains its host ID through a live
daemon restart or software upgrade. A disposable live libzt restart on this
Linux host is verified below. It does not prove survival of the user's
pre-existing identity through a software upgrade or peer connectivity across
separate NATs. The host ZeroTier CLI still cannot read its service token in
this execution environment, and the Flip7 is not currently reachable over ADB
or SSH.

### Disposable Linux libzt join and restart (2026-10-11)

The latest Linux `worldd` build was run with fresh world and libzt state
under `/var/tmp/elsemesh-libzt-smoke.xL23KM`, loopback HTTP `127.0.0.1:55200`,
and P2P port `42911`. Without an interface blacklist, it joined the default
network `e3918db4832a3056` as ZeroTier node `[redacted test ZeroTier NodeID]`, receiving
`[redacted IPv4]/16` and `[redacted 6PLANE address]`. `/healthz` returned
`status: ok`; `dhtPeers` and `dhtRoutingPeers` were both zero. After SIGTERM,
the same binary restarted with the same state directory and reported the same
ZeroTier node ID and both addresses. Its libp2p PeerID and world ID also
remained the same. The secret key and ID-marker files were mode `0600`. The
test daemon exited cleanly and the disposable state was removed. No user's
persistent identity, route, or firewall rule was changed.

### Automatic interface selection and ECHO rate-gate check (2026-10-11)

Two disposable Linux daemons with separate ZeroTier state directories joined
`e3918db4832a3056` using the automatic interface policy. An initial test using
custom ports `43041` and `43042` timed out. That result was invalid: the
configured flow rules allow TCP peer traffic on `42901`, not those custom
ports.

The corrected test ran the first daemon on TCP `42901` at managed IPv4
`[redacted IPv4]` and the second daemon on local TCP `42902` at `[redacted IPv4]`.
The second bootstrapped to the first at `/ip4/[redacted IPv4]/tcp/42901`. Both
`/healthz` endpoints reported `libp2pPeers: 1` and `dhtRoutingPeers: 1`. This
proves the two libzt-backed daemons exchanged peer traffic when the dial target
used the allowed port. Since both daemons ran on one host, this does not prove
cross-device or cross-NAT connectivity.

`ZT_SECURITY: EXCESSIVE_ECHO` events from the connected peer still appeared on
the selected Wi-Fi address. The per-path inbound ECHO gate originally allowed
six replies per second. That matched the maximum heartbeat cadence at the
minimum bond failover interval (500 ms / 3), leaving no tolerance for
millisecond rounding or scheduling jitter. The gate now allows up to ten
replies per second, above the designed heartbeat rate while still bounding
responses to an authenticated peer. Suppressed replies are classified as
rate-limit hits, not protocol violations, so routine timing overlap does not
inflate the protocol-violation score. The earlier `bf5dfff60` change made that
classification correction; the threshold margin is a subsequent ZeroTierOne
source change. Both test daemons were stopped and their temporary state
removed; persistent identities and Central policy were untouched.

### Android arm64 rebuild with automatic interface selection (2026-10-11)

After adding automatic Linux/Android interface selection,
`tools/build-worldd.sh` rebuilt the Android target from commit
`a59453c0a3b934aa60789e4c33aad169a70b9318` using NDK r29 (14206865) and
Android API 26. `file` and `readelf` confirmed an AArch64 Android PIE with
`/system/bin/linker64`; the bundled `libzt.so` SHA-256 matched the external
Android libzt build. This verifies cross-compilation and packaging only. The
Flip7 currently has no ADB transport, and SSH to its configured LAN address
returns `No route to host`, so this binary has not been installed or exercised
on the phone.

### ECHO accounting fix packaged for Linux and Android (2026-10-11)

ZeroTierOne `bf5dfff60` changes only threat accounting for ECHOs rejected by
the existing six-per-second per-path reply gate. The Linux CMake build and
Android NDK r29/API 26 CMake build both recompiled
`node/SecurityMonitor.cpp`; both resulting `worldd` packages include the
matching `libzt.so`. Linux library SHA-256: `f40aad27b0e056365a55b1695b4d724592b733ba6170559ebcdbd2a1e0da6a7a`;
Android library SHA-256: `e594d8c8c5c433e9d585fa58ee57d5a2b202751ef5c6443be3d6874dee8794dd`.
The Linux `worldd --help` smoke check passed and `ldd` resolved its bundled
library. The Android binary is an AArch64 PIE using `/system/bin/linker64`;
its SHA-256 is `27de51fd0e509991ddbc3d59f5de344cca8ffac7eed6c19e07d0769a8ccf55b4`.
No Android device is currently connected through ADB, so installation, normal
peer ECHO cadence, and post-fix threat scoring remain unverified on the Flip7.

### Ten-per-second ECHO threshold rebuilt and checked (2026-10-11)

The current ZeroTierOne `exp3` source is commit
`9cf0e785ee8c918eb2a1c3fd601f3ff019eec15d`. It sets
`ZT_PEER_ECHO_RATE_LIMIT` to ten replies per second; `Path::rateGateEchoRequest`
therefore permits a reply after at least 100 ms. The designed maximum normal
heartbeat cadence is six replies per second. `SecurityMonitor` classifies a
suppressed `SEC_EXCESSIVE_ECHO` as a rate-limit hit rather than a protocol
violation.

The current Linux `libzt.so` was rebuilt from that checkout and bundled beside
`worldd`; both copies have SHA-256
`26f663cb601b0882649a2a4f824ef53a858f83c177139988f87f436f70304454`. Two
disposable Linux daemons using this build joined the dedicated network and
held a libp2p/DHT peer connection for 75 seconds. Both health responses
reported one libp2p peer and one DHT routing peer, and neither daemon emitted
an `EXCESSIVE_ECHO` event during that interval. This checks normal connected
operation. A temporary direct `Path` harness also verified that six replies
spaced 166 ms apart are accepted, intervals shorter than 100 ms are rejected,
and a 1 ms burst permits ten replies across its 1,000 ms sample. It did not
inject an over-limit packet burst through a live ZeroTier peer or inspect the
resulting production threat score.

The Android arm64 library was also rebuilt against the same ZeroTierOne
checkout with NDK r29/API 26. Its SHA-256 is
`b366353d832c8a8d3b0df8d7860c3ebf9687aea72ce55bfa1d55e3732438126d`. A new
Android `worldd` was built from ElseMesh revision
`041ecb8cae3972179dfb427c808a02822fbe36a2`; the bundled library hash matches
the CMake output. `file` and `llvm-readelf` confirm an Android AArch64/API 26
binary, `/system/bin/linker64`, `$ORIGIN` runpath, and the bundled `libzt.so`
dependency. This cross-build supersedes the older Android package hashes in
the preceding section, but it has not been installed or run on a phone.
Current ADB lists no device, and SSH to the Flip7's configured LAN address
returns `No route to host`.

### Rolling ECHO threat-score window (2026-10-11)

ZeroTierOne `exp3` commit `6bcec45a6` keeps lifetime violation counters for
reporting while computing threat levels from bounded five-minute buckets. A
suppressed `SEC_EXCESSIVE_ECHO` increments the rate-limit count and does not
increment protocol violations. This prevents old rate-limit events from
permanently elevating a later event's score; the 13-bucket window spans at
most 65 minutes. The focused `zerotier-selftest` passed: 50 suppressed ECHO
events raised the score, lifetime accounting remained intact, and after 65
minutes one new ECHO event scored LOW. The Linux selftest was built with
`ZT_SSO_SUPPORTED=0` to avoid the unrelated `zeroidc` Cargo/Android-linker
failure in the default host build. This is unit-level evidence only: a live
over-limit packet burst and its production event score remain unverified.

### Default Android `worldd` cgo build (2026-10-11)

A fresh build from ElseMesh `8d23b2964cece02ed3fc7d24810afd3a6ac87f72` now
passes with NDK r29/API 26 when the Android compiler is selected explicitly
and no extra C++ runtime library is injected:

```sh
BUILD=/mnt/kingston/builds/rebroad/src/elsemesh.build/android-sso-check
NDK=/home/rebroad/Android/Sdk/ndk/29.0.14206865
CC="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android26-clang" \
tools/build-server.sh \
  --target worldd --os android --arch arm64 \
  --build-server "$BUILD/server" --output "$BUILD/out-default"
```

The build input was synced into the isolated external build directory; the
existing server build outputs were not overwritten. `file` and
`readelf` identify an AArch64 Android PIE with `/system/bin/linker64`, API 26,
and `$ORIGIN` runpath. Its dynamic dependencies are `libzt.so` plus Android
platform libraries; neither the daemon nor bundled libzt needs
`libc++_shared.so` in this default configuration. The bundled libzt SHA-256
matches the external Android libzt build:
`65d054a19651c576b415b90f4717c1e64c7c4c4918ba852083ce35e204512de1`.
The daemon binary SHA-256 is
`b8d1351f1e2982111a7237bb1c4c1fec0e567f141b5ae00a2a92438a73c4ce9d`, and its
embedded build revision matches the source HEAD.

This resolves the earlier cross-linker uncertainty for the default build
configuration only. A build that explicitly adds `-lc++_shared` does acquire a
runtime dependency on that library; do not add that flag unless the matching
NDK runtime is packaged beside the binary. This cross-build still does not
prove that the daemon starts or joins the overlay on Android. ADB currently
lists no device and SSH to the Flip7 reports `Network is unreachable`.

### Linux libzt identity survives daemon restart (2026-10-11)

The current Linux `worldd` build (`6c31bc89`) started twice with the default
network `e3918db4832a3056` and the same isolated `--zerotier-data` directory.
Both starts joined as ZeroTier node `[redacted test ZeroTier NodeID]` and received IPv4
`[redacted IPv4]` plus 6PLANE `[redacted 6PLANE address]`. The private
`identity.secret` stayed mode `0600`. The daemon was stopped cleanly between
starts; the temporary world and ZeroTier data were removed after verification.
This verifies persistence across a daemon restart with the current Linux build,
not across a software upgrade, a device reboot, or on Android.

The actual upgrade path was also exercised using an external build of the
pre-migration parent revision `2cb4840` followed by the current `worldd`
build. The older daemon created its libzt state at
`$XDG_CONFIG_HOME/tidewater/worldd/zerotier`; the current daemon migrated it to
`$XDG_CONFIG_HOME/elsemesh/zerotier` without an explicit network-ID argument.
The node remained `[redacted test ZeroTier NodeID]`, its 6PLANE address remained
`[redacted 6PLANE address]`, and the exact `identity.secret` contents were
preserved with mode `0600`. The current daemon also received IPv4
`[redacted IPv4]`. Both daemons were stopped between runs and the isolated test
configuration was removed. This validates the tested legacy-to-current Linux
migration; Android upgrade behavior still needs a device test.

The full ZeroTier-tagged daemon suite passed on 2026-10-11 from the external
`.make/server` tree with explicit libzt include and library paths. It was run
in a network-enabled shell because the restricted shell cannot enumerate local
network interfaces or launch the headless Chromium integration test.
