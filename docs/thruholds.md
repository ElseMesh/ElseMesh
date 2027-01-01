# ThruHolds on ElseMesh

## Goal and trust model

Each ThruHold is a world hosted by an independently operated ElseMesh node on Linux or Android/Termux. ThruHolds connect to one another through portals while remaining independently hosted and governed. Each has a stable `elsemesh:<id>` wire identifier, an owner identity, a signed versioned manifest, and one current authority epoch. Nodes have libp2p PeerIDs. Browser visitors connect to the selected node's HTTPS gateway; the gateway connects to world peers over libp2p. No central service is required for an already-known peer to host a ThruHold.

The current browser app is a visitor and does not yet expose world hosting. The
Go gateway has a loopback-tested authenticated reverse-host protocol for signed
manifest and asset retrieval, but the browser worker/UI, hosted presence, and
public deployment are not implemented. Direct WebRTC is also not implemented.
See [browser hosting](browser-hosting.md) for details.

The daemon is a transport and content service. The world owner controls the manifest, world rules, and grants. A grant independently enables `content-cache` and/or bounded `failover-authority`; caching never grants write or authority rights. Failover windows for different delegates must not overlap, preventing two owner-authorized delegates from issuing the same next epoch at once. An owner-signed failover window permits a delegate to issue a temporary higher-epoch authority lease when its window opens; the signed lease is bound to the exact host-grant epoch, and the daemon schedules activation even when it started before the window and stops serving the lease when it expires. During a valid lease, a failover-only node can be discovered through DHT or the optional directory and serve the owner-signed manifest; the browser verifies the lease and uses that node as the current authority. Asset bytes still require a separate `content-cache` grant and are retried through other providers. Manifest versions and authority epochs must fit JavaScript's safe-integer range, and each delegated lease must advance exactly one epoch. The lease does not authorize edits, produce a delegate-signed replacement world manifest, or transfer simulation state; runtime conflict recovery and shared simulation authority still need implementation before this is suitable for concurrent writes.

Run `npm run test:world-gateway` for a local owner/cache integration check. It builds temporary `worldd` nodes, signs a world manifest, syncs an owner-authorized cache over libp2p, connects the production `WorldConnector` through a trusted temporary HTTPS/WSS proxy, and verifies content-hash recovery after the owner is stopped. The test exercises Node's native WebSocket implementation with a test-scoped trusted certificate; it does not replace browser-engine or WebTransport testing.

For the two current development-world links, build commands and restart instructions, see [testing two worlds](testing-two-worlds.md).

## Hosting a checked-in world profile

For the normal case, pass the world repository directory directly to the
server:

```sh
worldd /path/to/world-content
```

The directory must contain the exported `world-source.json` and hash-named
`assets/` directory. On first start, `worldd` validates the referenced assets
in place, signs its manifest with a persistent local identity, and stores that
identity plus the signed manifest under the standard ElseMesh config
directory, keyed by the source's `worldId`. It does not copy the repository's
assets into the profile. A private `asset-source.path` file records which
repository asset directory to serve; `--asset-source` can override it for a
manifest-based launch. If a matching saved profile already exists, its owner
identity is reused. Later starts serve that saved signed version; changed
content is refused until the owner publishes a reviewed source update. This
keeps ordinary startup to one path argument without silently replacing signed
world content.

For local browser development, run the app with `npm run dev` and open the URL
printed by Vite. A bare loopback page opens the built-in preview or a saved
invite; it does not fetch a world manifest to discover an uninvited world.
Every hosted world still requires an invite or portal before the browser can
receive its manifest. For an end-to-end invite test, create a ticket with
`worldd --create-invite <player-number> <world-directory> --invite-private-ipv4 <172.22-address> --p2p-port <fixed-port>` and open the emitted ElseMesh URL. The daemon must also advertise a public HTTPS/WSS gateway or configured resolver for players outside ZeroTier; a loopback-only public route is not reachable from the ElseMesh page. The
daemon port is an API gateway, not a web page; open the URL printed by Vite.

Optional networking and storage settings remain flags. Put flags before the
directory, for example `worldd --http 127.0.0.1:0 --p2p-port 0
/path/to/world-content`; port `0` asks the operating system to choose an
available gateway port. Use `--worlds-dir` to choose the config root or
`--data` to select one explicit persistent data directory.

The longer profile helper below remains available for provisioning and
specialized setups.

`tools/serve-world-profile.mjs` provisions one named owner profile, signs its runtime manifest with that profile's persistent node key, verifies the package in place, then starts the supplied daemon binary serving from the specified source asset directory. It does not make a second package copy. Give every simultaneously running profile its own P2P and HTTP ports. The helper refuses to overwrite an existing profile manifest; once provisioned, the same command can restart it without `--source` or `--assets` because the asset-source path is saved in the profile.

For temporary local hosting, use `--autoport`. The daemon binds OS-assigned
loopback HTTP and libp2p TCP/QUIC ports, then prints the selected gateway
address and actual peer addresses at startup. `--autoport` and `--http` are
mutually exclusive. An explicit `--p2p-port` overrides automatic P2P allocation
when a stable peer port is needed. Do not use ephemeral peer ports when a
deployment depends on fixed firewall forwarding or ZeroTier's shared bridge
port. With `--zerotier-network=` empty, worldd defaults to ephemeral HTTP and
P2P ports. When a ZeroTier network is selected, it keeps the bridge-compatible
P2P port unless `--p2p-port` is explicitly supplied.

Build `worldd` for the host first, then run (from the repository root):

```sh
node tools/serve-world-profile.mjs \
  --worldd /path/to/worldd \
  --worlds-dir "$HOME/.config/elsemesh/worlds" \
  --profile island-example \
  --source worlds/tidewater/world-source.json \
  --assets worlds/tidewater/assets \
  --autoport
```

To advertise a newly provisioned world through the node's DHT without operating a directory, pass `--discoverable true --dht-mode server` to `tools/serve-world-profile.mjs`; the helper puts discoverability in the owner-signed manifest and starts `worldd` as a DHT server. `worldd` itself has no `--discoverable` flag. Existing profiles need an owner-reviewed source update and signed manifest publication before becoming discoverable. Peers still need a shared reachable DHT/bootstrap route. A portal may omit `destinationPeerId`: the client asks its configured directory or current gateway to resolve providers by the stable destination world ID. Keep a peer ID in the portal only when you intentionally want to pin a particular provider.

On Android/Termux, the helper places temporary manifest files under `$PREFIX/tmp`; on Linux it uses `/var/tmp`. The persistent identity, signed `world.json`, and installed content-addressed assets stay under `<worlds-dir>/<profile>`. For browser invites, configure a reachable HTTPS/WSS gateway with `--public-gateway` and add `--directory-url` for resolver-based fallback. `worldd` registers its invite-resolution route after the first invite is created, and keeps it refreshed while the service runs. For direct WebRTC invites without a public data gateway, use both `--directory-url` and `--rendezvous`; the helper announces the signed provider and keeps its outbound signaling connection to the directory. Browser signaling uses HTTPS/WSS on port 443, while all direct WebRTC peers share one worldd UDP socket. worldd can attempt an automatic UPnP mapping for that UDP socket; no inbound signaling port or manual router rule is required. Direct ICE can still fail on incompatible NATs, so rendezvous alone does not guarantee reachability. The WebSocket gateway accepts same-origin clients by default; for the separately hosted ElseMesh client, explicitly allow its exact HTTPS origin with repeatable `--allow-browser-origin https://elsemesh.org`. For direct loopback browser access, allow the exact local origin printed by Vite. It does not allow arbitrary cross-origin browser connections. Android hosting may need explicit reachable addresses; pass each as `--announce-address /ip4/.../tcp/...` (or the documented QUIC form). Repeat `--bootstrap`, `--relay`, `--announce-address`, and `--allow-browser-origin` for additional values.

## Connectivity and links

Node-to-node connections use libp2p TCP/QUIC, DHT discovery on the ElseMesh protocol namespace, optional static bootstrap peers, NAT traversal, and opt-in circuit relays. Browser clients cannot use native TCP/QUIC directly, so the node exposes a WebSocket gateway intended to sit behind HTTPS. An optional WebTransport HTTP/3 gateway can be enabled for browsers that support the pinned draft; clients prefer it on HTTPS and fall back to WSS if connection setup fails. Keep WSS available because WebTransport draft support varies by browser and deployment. Public deployment must configure TLS, reachable UDP for HTTP/3, request limits, rate limits, and a trusted bootstrap/DHT mesh.

For the concrete volunteer-node setup, persistent identities, multi-bootstrap and static-relay configuration, and the current deployment verification gaps, see [Community bootstrap and relay nodes](relay-deployment.md).

Android restricts the netlink interface scan used by libp2p. On Termux, provide each reachable interface address with repeatable `--announce-address` values; accepted forms are `/ip4/<address>/tcp/<port>`, `/ip6/<address>/tcp/<port>`, and the corresponding `/udp/<port>/quic-v1` form. These addresses are advertised in signed node records and DHT results. A private Wi-Fi address is only reachable on that LAN; Internet access still needs a forwarded public port or a configured relay. Without an address reachable by intended peers, the daemon can run and serve the local browser gateway but other nodes may not dial it.

Bearer invites use a compact `i3-` ticket containing the persistent 8-byte
WorldID and a four-byte locator field. In the default build, the field holds
the direct ZeroTier IPv4-plus-port locator; a build made with
`tools/build-server.sh --without-zerotier` stores four zero bytes and requires
a public gateway for `--create-invite`. The ticket stays in the URL fragment
and never contains a ZeroTier NodeID, network ID, or signed node record. After
parsing, the browser removes the fragment and keeps the validated ticket in
that browser-history entry so a same-entry reload or explicit retry restores
the same invite without sending the bearer in the webpage request.
`worldd --create-invite PLAYER_NUMBER --invite-private-ipv4 <172.22-address>
--p2p-port <fixed-port>` creates a non-expiring bearer ticket by default;
`--invite-expires-in 24h` sets an optional expiry (maximum 24 hours). Owners
can revoke a ticket with `--revoke-invite`, or replace unclaimed invites for a
player with `--replace-invite`. Use the same fixed `--p2p-port` as the running
daemon.

The World panel's **Share registered-player invite** control creates a
different, identity-required route. The default build includes its direct
locator; a no-ZeroTier build omits that field when a public gateway or resolver
is available. The visitor must prove an identity already registered to a
player in that world. This can be a verified provider identity or an
authenticated ZeroTier identity; the browser also proves possession of its
linked browser key. The route contains neither a player number nor a bearer
ticket. When a locator is present, clients try it before the public gateway or
resolver/directory. A no-ZeroTier invite starts with its public route.
Visitors without ZeroTier or a usable private route continue to public
HTTPS/WSS or WebRTC paths. The resolver does not carry world data. See
[gateway resilience](gateway-resilience.md#identifiers-and-routes). Portal
crossings update the address bar to the destination route. Configured
discovery resolves only the known destination WorldID to signed provider
records; it does not provide a public world list or grant access. The browser
verifies those records before trying their gateways. The URL selects a route;
ownership and permissions still come from signed world documents, never from
unsigned query parameters.

`worldResolver` in `public/elsemesh-config.js` supports fallback route resolution; the player interface has no picker for entering a bare WorldID or ZeroTier NodeID. Invites from the default build carry their private HTTP/WebSocket gateway directly, so the client tries it before any public gateway or resolver request. A no-ZeroTier build instead creates invites without a private locator and requires a public gateway or resolver. A private address is a locator, not proof of ZeroTier identity or world admission. The invite does not contain a ZeroTier network ID or NodeID; the shared network ID comes from ElseMesh configuration. Direct private access requires an operating-system route to that address and, in Chromium, a Local Network Access grant initiated by a user click when the browser requests it. If permission is denied or the connection fails, the client automatically continues over available public gateways, WebRTC, and signed resolver providers. See [gateway resilience](gateway-resilience.md) for route behavior; Worker operations are maintained in the private source repository.

Players enter hosted worlds through invite links or portals. The client does not display a ThruHold picker, a **Choose a ThruHold** option, or an Xbox-controls option. Opening a hosted world directly uses the route in its invite; a bare app URL opens the built-in Example Island unless a validated home route is already stored for that browser. A `?example=1` route always selects the built-in island. The client records a hosted world in origin-local visit storage after its signed manifest and initial content load; this storage is not a visible world-picker menu. Invite links are parsed and rebuilt on the current ElseMesh page from supported world, host, provider, and resolver locators, so they cannot navigate the app to another website. Invite routes reject ZeroTier network IDs and embedded signed node records; the browser gets the shared network ID from ElseMesh configuration. Default-build invites embed the direct private address; no-ZeroTier invites omit it and require a public route. Resolver metadata is only needed for portal or bare-WorldID routes, or for public provider fallback. The world daemon's signed manifest remains the authority for content and access. Secure pages require HTTPS/WSS gateways; plain HTTP gateways are accepted only for loopback development or resolver-verified private ZeroTier gateways described in [gateway resilience](gateway-resilience.md#identifiers-and-routes).

An optional `directoryd` service provides HTTPS provider lookup and signed node links. It is not required for hosting, world authority, or access to a known node. Invite route records are registered after a world's first invite and returned by exact WorldID lookup without a manifest, asset listing, or public world list. A portal can also supply a destination WorldID for provider lookup. Returned provider entries may include node-signed locators paired with owner-signed manifests; nodes are eligible only under owner or cache grants, or a valid failover-authority lease. A locator remains stored until replaced or until 30 days pass without an update, while time-limited grants are still checked when lookup results are returned. Lookups order the owner first, then an active failover authority, then cache providers, with PeerID as a stable tie-breaker within each tier. This lets a recovered owner reclaim preferred service while still allowing browser fallback when it is unreachable. Directory lookup and DHT provider discovery allow credential-free cross-origin browser GETs for a WorldID already supplied by an invite or portal; neither endpoint grants access or changes a world's authority. Nodes publish cache entries only after every manifest asset is present and hash-verified. The browser verifies the node record and then verifies the owner-signed world manifest and provider grant or lease. Community relays remain operator opt-in, bounded, and observable.

## Portals and streaming

A portal is a signed-manifest record containing a stable destination world ID, optional destination PeerID, optional HTTPS/WSS gateway origin, entry/exit transforms, and `openView`. When the PeerID is omitted, the client discovers providers for the destination world ID through its configured directory or a gateway's lookup service. The browser opens a separate destination connector. It may reuse the current world's gateway as a route or discovery service, but that does not authorize the current world's server to provide destination content. That server can serve the destination manifest or assets only if the destination owner has authorized it as a provider for that destination; a failover authority also needs a separate `content-cache` grant to serve assets. This permits owners to keep links stable while providers change, while retaining PeerID pinning for intentionally fixed routes. As the player approaches, the browser loads the destination `visible` tier, then uses the mapped aperture camera to request additional objects by view coverage and perceived-size LOD; `nearby` and `background` content continues after arrival. Assets within a stage load with bounded concurrency: data-saver and slow-link hints limit downloads to one, moderate links use two, and unknown or faster links use three. After each completed asset, a smoothed transfer-rate estimate can lower or restore concurrency for the next batch; explicit concurrency settings override these defaults. Browsers without Network Information API hints use measured rate when available and otherwise retain the default. Each completed file is checked against its content hash. Neighbor cache grants allow replicas to serve immutable bytes, not to change the owner's manifest.

### Static content and live world state

Serve the ElseMesh browser application and other reusable static files from a
regular web host such as GitHub Pages. `worldd` remains the world-aware
coordinator: it owns and signs the manifest, defines the available content,
and supplies the references and streaming metadata the browser uses to load
the right world content. The current client applies those signed priorities and
bounds to its view and requests the relevant assets. When an asset has a CDN
reference, the client downloads its bytes directly from that web host rather
than making `worldd` transfer them. Live visitor presence, changing object or
vehicle state, door state, and other owner-controlled simulation messages
continue through the world data connection. `worldd` therefore coordinates
content and live state; it need not serve every static byte itself.

World packages may assign an HTTPS `cdnURL` to an explicitly published,
content-addressed asset. The CDN URL is covered by the owner-signed manifest,
and the browser checks both byte length and SHA-256 before use. This supports
long-lived immutable caching and reduces repeated asset transfer through
`worldd`; CDN failure falls back to an authorized world provider. Only publish
assets the owner is entitled to distribute in that form. A world may instead
leave `cdnURL` unset so the authorized provider supplies the bytes.

World operators may publish static assets through the configured public CDN
policy. Generated region data can also be published when its provider supports
immutable content-addressed output; until then, `worldd` or its provider serves
those responses. Dynamic interactions and changing world state continue to use
the live `worldd` channel. The browser's origin-private region cache stores
verified immutable content by asset ID and evicts it according to importance
and available storage, not a fixed time window. Changed content has a new
SHA-256 ID, so old entries can remain cached without serving the update. Private
delivery gates new downloads through world admission; it cannot erase bytes a
visitor has already received. Published static assets follow the owner's
private, hybrid, or public policy, and the browser may retain them for reuse
while storage permits.

The current connector and daemon provide signed manifest/chunk transport foundations. A browser URL with `worldId` and optional `gateway`/`nodeId` selects a ThruHold; the client verifies the manifest and asset hashes, loads static GLB instances, and replaces the procedural example scene. This first renderer supports embedded base-color textures and static triangle meshes. Authored box collision bounds are transformed with their asset instance; grid heightfield collision is extracted from a single GLB mesh when the signed manifest declares its row and column counts. Hosted worlds use a grounded first-person controller against only the active package colliders, so the hidden procedural example island, its reef, water, and boat do not affect hosted-world movement. Signed movement rules can set walk, sprint, and jump speeds within bounded ranges; legacy manifests retain the current defaults. Owners can also sign an aggregate `maxPackageBytes` cap; the converter, daemon, and browser validate it against unique referenced assets before publication or download. Collision is enabled only for the active world. Linked-world portals open an independent connector to the destination and fetch its signed manifest and content from an authorized destination provider. The browser maps its camera through the source entry and destination exit, then renders the destination root into the doorway every frame with LOD selected for that mapped camera. The aperture target is currently 256 × 512. A per-fragment world-space clip at the destination exit removes geometry on the virtual camera side of the threshold. Oblique reversed-depth projection places the signed exit plane at the near clip boundary, with the per-fragment world-space clip retained as a fallback; projection-space tests cover the threshold and both sides. Full dynamic destination simulation, including fish, boat behavior, and shared gameplay state, remains incomplete. The player waits at the entry plane until usable destination assets load, then the client swaps the active world and maps the player through the signed entry-to-exit transform. The arrival preserves position relative to the doorway, view yaw/pitch and all three world-space velocity components, so an off-center crossing or jump remains continuous with the portal view. The destination then applies its signed gravity and movement parameters; controller contact and boat/deck attachment are re-established in that world. Inventories and authoritative simulation sessions do not yet transfer. `nearby` and `background` assets are appended after arrival. Portal entries face local -Z, and crossing from the +Z side triggers the transfer. Ordinary world objects may include an asset-local streamingBounds sphere and per-object priority; the client requests bounded objects intersecting the active camera frustum plus a small nearby buffer, then appends just those instances. Objects without bounds retain eager-loading compatibility. The client cancels a batch when its objects leave selection or higher-priority view work is waiting. Portal preparation aborts manifest lookup and staged downloads when the player leaves the selected portal or completes a handoff. Concurrent consumers of an asset share one hash-verified download, and one consumer canceling its wait does not interrupt other consumers; the underlying transfer stops after its final consumer leaves. The `visible` streaming tier supplies assets early so the portal view can open as soon as its initial content is ready. A fixed-seed island vegetation component now uses the browser’s existing deterministic JavaScript and shader renderer in hosted roots and portal views. The first active hosted world reuses its existing full vegetation group; `?noVeg` remains an opt-out. The vegetation component is specific to the example island. The `elsemesh.static-reef/1` component references documented `elsemesh.reef-placement/1` records in bounded, hash-addressed tiles and reconstructs the built-in Reef geometry, materials, and LODs; the current static package does not include fish, collision, or live Reef simulation. A separate `elsemesh.water-body/1` component draws up to four non-overlapping bounded square deep-water surfaces from a signed world sea level; it uses no island terrain and carries destination levels through portal views. It has no terrain interaction, shoreline, collision, or underwater gameplay. Player/session simulation transfer and full retry/failover behavior remain incomplete.

## Source, manifest, policy

Authoring source is `elsemesh.world-source/1` (see [world authoring](world-authoring.md)); version 3 requires world-authored visitor limits and spawn radii. Runtime manifests use `elsemesh.world/1`, are signed by the owner identity, and contain immutable asset references, portals, rules, and host grants. These versions identify document structure and interpretation; they do not version a world's authored content. The daemon rejects invalid signatures, IDs, bounds, priorities, and grants. The browser independently validates portal and component records and enforces globally unique object, portal, and component IDs across the signed manifest. Optional `rules.requiredFeatures` are versioned content/behavior capability IDs, not WebGPU/WebGL selections. The daemon validates their syntax and uniqueness, and the browser rejects a world if it requires a capability the current client does not support. This prevents a client from silently treating a required simulation or rendering behavior as optional. When both graphics backends implement a capability, they consume the same world data; a backend that lacks support has an implementation gap. Worlds are replaceable providers: the procedural island is the built-in example world, and a selected hosted world takes its place as active content. Each world keeps its authored source and reproducible runtime package in its own content repository; the engine repository consumes those packages through its world loader. The hosted example requires `elsemesh.terrain-surface/1` with profile `example-island-v1`: clients render the signed heightfield, baked normal/rock/AO and terrain masks, detail texture, and material metadata, while the GLB supplies collision and fallback geometry. The content-addressed terrain asset is portable and does not require the island generator seed. See [the terrain package fidelity contract](../worlds/tidewater/docs/schemas/terrain-package.md). The full playable island continues to use its procedural JavaScript implementation. A world node can import and serve the package using the same owner-signed manifest flow as other worlds. Blender is an authoring/interchange tool, not a replacement runtime format. Dynamic procedural systems require explicit runtime component support and are not represented by static GLB assets alone.

Account login is optional and distinct from world identity. The provider-to-world-role trust model, consent, revocation, deletion, and recovery rules are specified in [account roles](account-roles.md). The browser derives the HTTPS account endpoint from its connected world gateway, then loads that world's public provider client IDs through `accountd`'s `/api/provider-config` route proxied by `worldd`; world-specific IDs do not belong in `elsemesh-config.js`. The browser shows the configured sign-in controls and binds the session to a browser-held Ed25519 key. The client can submit a signed, role-authorized world-edit proposal to the owner gateway; owner review and publication remain separate, explicit steps. This repository implements the broker and client but does not operate the service or provide deployment credentials. Guest access and unexpired invite tickets work without account login; reusing an invite after expiry requires an account-bound identity.

## Current implementation and operation

The sole world-server executable is `worldd`; “ThruHold” refers to a hosted world, not a second daemon. `worldd` persists a node identity, serves a signed local starter manifest, accepts an owner-signed manifest, exposes browser gateways and content-addressed assets, and supports optional discovery/relay configuration. Its implementation is organized under the internal Go source path `server/worldd`; that path does not name another executable. The server does not host the static ElseMesh browser client; host that separately. The default browser gateway is WebSocket. To enable WebTransport, provide a separate HTTP/3 UDP listener and certificate/key; make the browser's HTTPS host/port route to that listener over UDP while TCP HTTPS/WSS continues to route to the gateway or reverse proxy. For example, a public `:443/udp` forwarding rule can target `worldd --webtransport :5201`; the certificate must cover the public host. The client tries WebTransport at `/gateway-webtransport` on the configured HTTPS origin, then falls back to `/gateway` over WSS. When `worldd` joins ZeroTier, it also exposes an HTTP/WebSocket gateway through its assigned private address and publishes signed gateway metadata. Invites from the default build carry the private address suffix and port from the shared `172.22.0.0/16` range, then use WorldID for public resolver fallback if the direct route fails. A build made with `--without-zerotier` omits that locator and uses a public gateway or resolver. Visitors do not need ZeroTier for public fallback. Pass `--allow-browser-origin https://<ElseMesh-origin>` so the hosted app can use the gateway. Public gateway routes share bounded connection limits; optional WebTransport also caps concurrent request streams per session. Manifest and asset responses remain invite or portal gated. See [internet exposure and gateway security](internet-exposure.md). `src/network/WorldConnector.js` verifies signed documents and content hashes and fetches prioritized chunks; `src/network/WorldPackage.js` builds the currently supported static GLB instances. Author a Blender source document, import its GLB assets, convert it to an unsigned runtime manifest, then sign it using the same persistent node identity:
Generate a new 8-byte WorldID with `worldd --new-world-id` and persist its output in the world's `world-source.json` before creating its first signed manifest. The command prints a random ID and does not associate it with the local daemon or ZeroTier identity; keep the value unchanged when hosting moves to another machine.

`tools/build-server.sh` is the single daemon build entry point. With no options it builds `worldd` for the current Go target and writes it to the selected server tree's `bin/worldd`, alongside `libzt.so`. ZeroTier is part of this default build; it discovers the sibling libzt source and matching build by default. `worldd` joins the configured ElseMesh network unless `--zerotier-network` is empty. An owner who knows they will not use ZeroTier can omit libzt from the binary with `tools/build-server.sh --without-zerotier`. A no-ZeroTier build can create bearer and identity-required invites only through a public gateway or resolver; it omits the private locator and the browser skips the ZeroTier attempt. libzt itself must already be built for the requested target unless this opt-out is used.

Choose a target platform or build the complete service bundle:

```sh
tools/build-server.sh --os android --arch arm64
tools/build-server.sh --target all --os linux --arch amd64
```

`worldd` is the only world-server binary. It embeds libzt and joins the configured ZeroTier network when `--zerotier-network` is nonempty; it also runs without ZeroTier when that option is empty. `--target all` builds `worldd`, `directoryd`, and `accountd`. KTX2 encoding currently runs in the source provider through the reusable native C ABI library in `native/ktx2`; the world bridge streams encoded chunks directly into its GLB buffer. A `worldd` KTX2 service and shared content cache are deferred until another world needs centralized encoding. `worldd` should link the same library rather than implement a second encoder; transport and cache design are in [world-network-design.md](world-network-design.md). The daemon build needs matching libzt headers and library; use `--libzt-source`, `--libzt-build`, `--libzt-include`, and `--libzt-lib` for a nonstandard layout. For an Android `worldd` build, select `--os android --arch arm64` and set the NDK `CC` and `CXX`. Every binary embeds the source revision; Android adds `-checklinkname=0` for its network-interface dependency, while Linux keeps normal linker checks.

`accountd` is optional and exits without configuration. Configure the Google OAuth web client and browser origins before starting it, and put a local HTTPS reverse proxy in front of its loopback listener. By default it asks the OS for an available loopback port and prints the selected address. Pass `--http 127.0.0.1:<port>` when the proxy needs a stable upstream:

```sh
export ELSEMESH_GOOGLE_CLIENT_ID='<your OAuth web client ID>'
export ELSEMESH_ACCOUNT_ALLOWED_ORIGINS='https://rebroad.github.io,https://thruhold.org'
accountd --data "$HOME/.local/share/elsemesh/accountd"
```

```sh
worldd --data ./world-data --print-node-id
worldd --data ./world-data --import-asset ./assets/boat.glb
node tools/world-source-to-manifest.mjs --source ./island.world-source.json --owner <PeerID> --assets ./world-data/assets --out ./world-data/unsigned.json
worldd --data ./world-data --sign-manifest ./world-data/unsigned.json --manifest-out ./world-data/world.signed.json
worldd --data ./world-data --manifest ./world-data/world.signed.json --webtransport :5201 --webtransport-tls-cert fullchain.pem --webtransport-tls-key privkey.pem
```

### Multiple local ThruHolds

`worldd` normally keeps one node identity, signed manifest, and content store in its selected data directory. Named profiles create separate directories under `--worlds-dir` (default: `$XDG_CONFIG_HOME/elsemesh/worlds`, or the platform's Go user config directory), including independent node keys. Profile names are lowercase slugs containing letters, digits, hyphens, and underscores. List and initialize profiles with:

```sh
worldd --list-world-profiles
worldd --world-profile example-island --world-name "Example Island" --print-node-id
```

Start either profile by selecting its name. For local processes, use ephemeral P2P and HTTP ports; for public deployments, choose reachable ports and configure forwarding explicitly. Each process has its own PeerID; do not copy one `node.key` into simultaneous processes. `--data` remains available for an explicit single-profile path and cannot be combined with `--world-profile`.

```sh
worldd --world-profile example-island --p2p-port 0 --http 127.0.0.1:0
```

These profiles provide isolated runtime storage and two independently served ThruHolds; they do not merge the identities into one multi-world daemon. Canonical Blender sources and exported packages remain in the repository's `worlds/` tree.

Back up a node identity before migrating its world data. Export creates a new file with mode `0600` and refuses to overwrite an existing file; store that key offline in a protected location, never in shared Android storage or Git. Restore accepts only a `0600` backup and refuses to replace an existing `node.key`. Both commands print the PeerID so you can confirm the restored identity matches:

```sh
worldd --data ./world-data --export-node-key ./offline-backup/node.key
worldd --data ./new-world-data --import-node-key ./offline-backup/node.key
worldd --data ./new-world-data --print-node-id
```

These commands copy the raw libp2p private-key encoding; protect the backup as a signing credential. Identity rotation is distinct from recovery and still needs a signed ownership-transfer protocol before old PeerIDs can be safely retired.

To let clients resolve WorldIDs already supplied by invites or portals through an optional directory, create the runtime manifest with `tools/world-source-to-manifest.mjs --discoverable true`, then sign it. Provider discovery is off by default. It does not create an app-side world list or grant access. Set the node's externally reachable browser gateway and directory URL:

```sh
worldd --data ./world-data --manifest ./world-data/world.signed.json \
  --public-gateway https://world-host.example \
  --public-gateway-data-policy control-only \
  --directory-url https://thruhold.org
directoryd --http 127.0.0.1:<directoryd-port> --data ./directory-data
```

`--public-gateway-data-policy` is signed into the node record. It defaults to
`control-only`, allowing connection setup and small control messages while
keeping asset and dynamic-region bytes on CDN, direct WebRTC, or an authorized
private route. Set it to `world-data` only when the public HTTPS/WSS gateway is
an approved content path. This permits admitted, currently selected region
responses and asset requests over HTTPS/WSS; worldd continues enforcing the
visitor capability and selection. The policy applies to all public gateways
serving that `worldd` listener.

For local use, `directoryd` asks the OS for an available loopback port and prints the selected address. A public reverse proxy or service manager needs a stable upstream, so configure an available loopback port explicitly as shown above.

On Android/Termux, add explicit reachable libp2p addresses when interface discovery is restricted, for example `--announce-address /ip4/<reachable-ipv4>/tcp/<worldd-port> --announce-address /ip4/<reachable-ipv4>/udp/<worldd-port>/quic-v1` for a peer-reachable network.

Transfer the Android arm64 `worldd` binary and its matching `libzt.so` to the device, then inside Termux install both (keep identity keys and world data in Termux-private storage, not shared storage):

```sh
cp "$HOME/worldd" "$PREFIX/bin/worldd"
cp "$HOME/libzt.so" "$PREFIX/bin/libzt.so"
chmod 700 "$PREFIX/bin/worldd"
mkdir -p "$HOME/.local/share/elsemesh/world"
worldd --data "$HOME/.local/share/elsemesh/world" --print-node-id
```

Then start it with the signed manifest and reachable announce addresses shown above. Termux background execution and network reachability remain device/operator responsibilities; Android may suspend processes that are not kept alive by the user's service setup.

Run `directoryd` behind HTTPS and rate limiting; its default listener is loopback. Or deploy the optional private Worker resolver. Invite route announcements begin after the first invite is created; `worldd` refreshes them at startup, when signed provider data changes, and every 29 days. Provider announcements expire 30 days after the last update, so clients must handle unreachable providers. Optional provider discovery requires an owner-authorized node and `discoverable: true`; it resolves a known WorldID and does not create a public world list or bypass invite/portal admission. Browser links can select a directory without relying on the page's own host: `https://elsemesh.org/?worldId=elsemesh:...&directory=https%3A%2F%2Fresolver.example`. The public client and its resolver/gateway services are separate deployments.

`--import-asset` prints the content hash to assign to a source object. Add owner grants in the source document's `hosts` list before conversion; signing validates the runtime document and never overwrites an existing signature file. A manifest must be signed by the owning identity before other nodes can host it. The grant format has source validation and converter support, while a dedicated grant-management UI is still pending.

To seed an owner-authorized neighbor cache, first get that node's PeerID with `worldd --data ./neighbor-cache --print-node-id`, add an unexpired grant for that PeerID to the canonical source document's `hosts` list, convert and sign the manifest, then provide the signed manifest to the neighbor. A cache-only entry looks like `{ "peerId": "<peer-id>", "scopes": ["content-cache"], "expiresAt": 1900000000, "epoch": 1 }`. Add `failover-authority` only with an explicit `failoverAfter` and `failoverSeconds` window. Start the neighbor with `--cache-from <owner-peer-id>` and a `--bootstrap` multiaddr for that source if it is not discoverable through DHT. The cache node fetches missing assets over libp2p, verifies the complete SHA-256 before an atomic install, and only advertises a discoverable world after all its manifest assets are verified locally. A live gateway's `/api/lookup` returns the local provider plus other DHT advertisers, including authorized caches. Use `--cache-sync-interval` to adjust retry cadence. Only the owner or a node with an active `content-cache` grant can serve asset bytes; a `failover-authority` grant alone never permits content serving.

Role revocation state is separately replicated because role enforcement must not require asset-cache permission. On each replica that needs fresh role state, pass `--role-state-from <owner-peer-id>` and a `--bootstrap` multiaddr if the owner is not discoverable. Each replica then checks the owner's signed world-role revocation document over libp2p at startup and every minute by default; use `--role-state-sync-interval` to set a cadence from one second to ten minutes. It verifies the owner signature, world ID, schema, and serial before storing state. Nodes can also sync from another same-world peer that already has the owner state. The signed state remains public data and does not grant edit rights by itself.

```sh
worldd --data ./neighbor-cache --manifest ./world.signed.json \
  --bootstrap /ip4/<owner-ip>/tcp/42901/p2p/<owner-peer-id> \
  --cache-from <owner-peer-id>
```

Build/test with Go 1.24.6 or newer. Use `tools/build-server.sh` for daemon builds; it applies the Android linker compatibility flag when needed. For public browsers, serve the web app, directory and gateway through HTTPS/WSS. The daemons' default HTTP binds are loopback. DHT bootstrap peers must support the ElseMesh provider-discovery prefix `/elsemesh/kad/1.0.0`; the world RPC stream independently uses `/elsemesh/world/1.0.0`. Generic public IPFS bootstrap peers do not advertise under the ElseMesh DHT prefix.

See the `server/worldd` Go package for `worldd`, alongside `server/directoryd` and `server/accountd`. These are evolving prototypes. The repository does not deploy a public directory or account service, complete the owner policy engine, simulate dynamic destinations in portal views, or provide robust multi-writer simulation. `accountd` implements optional Google, Facebook, and Telegram sign-in; operators must configure provider credentials, deploy the Telegram callback relay, and allow the exact browser origin. Portal views use oblique reversed-depth clipping with fragment clipping as a fallback. Desktop Chrome loaded the published game and the secure-origin WebGPU diagnostic passed adapter, device, and buffer creation. The current Flip7 build was delivered over SSH and its URL opened, but Android denied screen capture, so device rendering, appearance, and WebGPU initialization remain unverified.

The Go test suite includes a local two-node cache integration test. It starts owner and neighbor libp2p hosts, transfers the owner-signed manifest and a multi-chunk asset over the world protocol, then verifies that the neighbor installed bytes matching the declared size and SHA-256. Run it with `cd server && go test ./worldd -run TestAuthorizedNeighborFetchesSignedManifestAndAssetOverLibp2p -count=1`. This exercises the transfer and integrity path on loopback; it does not prove public Internet reachability, NAT traversal, or directory deployment.
