# ElseMesh ThruHold authoring and AI editor direction

For doorway placement, independent front/back routes and friend-to-friend connection exchange, see [adding and sharing portals](portal-authoring.md).

## Product direction

ThruHolds use the versioned `elsemesh.world-source/1` structure and formatting contract. That version identifies how the engine reads world source; it does not version a world's authored content. Terrain, vegetation placements, objects, assets, and world-specific settings live in each world-content repository, imported at `worlds/<world>`. These repositories contain world data and assets, not standalone applications. After Tidewater package import and authoritative multiplayer behavior pass acceptance, ElseMesh will provide the graphical world editor for Tidewater content. Blender interchange and the separate AI editor service remain supported authoring paths.

Each world owns its own objects, assets, LOD records, collision and rules. An open portal uses a separate destination connector and the destination mapped camera; destination objects visible through the aperture receive ordinary `visible` streaming demand and projected-size LOD selection. There is no portal-only asset class or replacement-object field. This repository is pre-publication and has no verified deployed manifest or owner source file requiring conversion. Browser, Blender tooling and `worldd` reject retired portal-preview priorities, the retired feature ID, and `replacesObjectId`; none mutates another world’s signed manifest. If a real legacy owner source is later identified, create a small owner-operated conversion after inspecting its actual data; until then the owner can make a breaking source update directly. See [the migration compatibility decision](capture-importer.md#portal-priority-and-source-migration).

A Blender project is a working scene, not the canonical network publication. Keep editable source and reproducible package assets under version control in the world-content repository. The Tidewater content repository is the source for the demo world; ElseMesh supplies the generic exporter, runtime, and validated behavior handlers. A selected hosted world replaces the currently active world content. Server runtime manifests are separately validated and owner-signed; never treat an AI proposal or `.blend` file as an authorization to publish.

## Replaceable world content and packaging

The game runtime should select a world provider by world ID. The procedural island is the default/demo provider; a packaged or remotely hosted world is another provider and occupies the same world-content slot. Shared engine services (renderer, camera, input, audio, and world-transition code) are not island content. Loading a different world must unload the island content instead of drawing it behind or around the selected world.

World content has three related forms, with distinct jobs:

1. **Editable source in Git:** world layout, object and interaction descriptions, source assets, Blender `.blend` files, and `elsemesh.world-source/1` documents live in the relevant world-content repository. This is the human-readable, reviewable source of truth.
2. **Built runtime package in Git:** deterministic export output, including runtime source and content-addressed assets, is committed beside the authored source so a node can seed its content store without rebuilding the world.
3. **Served content by `worldd`:** an owner-signed runtime manifest references the immutable package assets in the world repository. `worldd` verifies those files and serves them directly from that directory, without copying a second set into its profile. A node may still use `--import-package` when it deliberately needs a self-contained local content cache; the repository remains the canonical source for checked-in worlds.

The reproducible package under [`worlds/tidewater`](../worlds/tidewater/README.md) exports `TerrainData` as a vertex-colored heightfield GLB for collision and compatibility, deterministic static village/pier geometry as a tint-colored multi-material GLB, the moored boat berth and static preview, four CC0 scanned driftwood/shell assets with seeded placements, binary vegetation, tiled reef, shader-rendered fish-prop placement records, eight content-addressed OGG ambience beds, and versioned runtime components including the original terrain renderer and example-only `elsemesh.island-ocean/1`. Reef records use fixed-width `reef-placement/1` assets in aligned 64 m XZ tiles, each referenced by a bounded `elsemesh.static-reef/1` component and capped at 16 MiB; the client supplies the approved renderer implementation. Fish props use the bounded content-addressed `fish-props-placement/1` format and trusted built-in renderer. The hosted `elsemesh.downeast-boat/1` component binds the signed berth to the built-in boat model and physics, including automatic deck landing, rocking, helm, and driving; see [`../worlds/tidewater/docs/schemas/downeast-boat.md`](../worlds/tidewater/docs/schemas/downeast-boat.md). The `elsemesh.example-island-wildlife/1` component packages deterministic bird and shore-wildlife placement inputs and uses the exported terrain, footprints, pier-rail tags, vegetation, and hosted boat perches; see [`../worlds/tidewater/docs/schemas/example-island-wildlife.md`](../worlds/tidewater/docs/schemas/example-island-wildlife.md). Each scanned GLB embeds its albedo image and keeps the LOD1 mesh. The package still omits the village's GPU-baked tile textures, sign and lantern animation, fishing gameplay, and remote animal authority. It does not replace or alter the playable procedural island. Extend it as separate stable-ID assets or versioned runtime components so source changes remain reviewable. Large binary assets may be stored with Git LFS if repository size warrants it, while their hashes and package index remain versioned in Git. A world node can serve directly from the checked-in package or import it into a separate local content cache, then sign and publish with that node's world identity; private signing keys must never be committed.

Static vegetation may reference an optional content-addressed [`grass-density/1`](../worlds/tidewater/docs/schemas/grass-density.md) mask through `grassMaskAssetId`. This requires `elsemesh.static-grass/1` and a packaged terrain surface, which provides the matching heightfield for rendering the grass.

Regenerate just this CPU-derived asset and its source reference with `npm --prefix worlds/tidewater run export:grass-density`. Run the full island exporter before publishing other world changes so all generated assets and validation metadata stay synchronized.

### What “export” means and what it must preserve

An export is a conversion from editable source into a deterministic, content-addressed package that another node can store and serve. It is not a screenshot, and the serving node does not run the editor, generator, or renderer. The package must describe the world’s visible assets, collision, placements, portals, and supported behavior so the client can reconstruct the world without access to the author’s checkout. It should preserve the authored appearance within stated visual, size, and performance budgets.

For static Blender-authored models, this usually means exporting GLB geometry and its PBR texture maps. For procedural or dynamic content, the choices are to bake an appearance snapshot into portable assets, or to export the underlying data with a versioned renderer/behavior contract implemented by clients. The example island GLB keeps collision and fallback geometry. Its `elsemesh.terrain-surface/1` package transports exact height samples, normal/rock/AO and terrain masks, the detail texture, linear material palettes and parameters under the versioned `original-elsemesh-terrain-v1` renderer contract. A seed or profile name alone is insufficient. See [the terrain export fidelity contract](../worlds/tidewater/docs/schemas/terrain-package.md). Other supported clients must be able to render without access to this island’s private procedural setup. Keep a low-cost collision/visible representation separate from the full-quality visual representation when their budgets differ.

For custom GLB shading, prefer the bounded [renderer-neutral material graph](world-material-graph.md). It is signed asset data compiled by ElseMesh for the selected renderer; worlds do not provide WGSL or GLSL. A signed JavaScript behavior Worker may subscribe to browser lifecycle, frame, and keyboard events; declare `elsemesh.world.input/1` in the extension reference's signed `events` list to receive normalized keyboard phase/code/modifier data through both renderer paths. The Worker receives no DOM objects or typed text, and client keyboard input does not authorize server-side world interactions. See [owner-signed browser behavior events](world-network-protocol.md#owner-signed-browser-behavior-events).

The runtime package supports static meshes, embedded base-color textures, transforms, collision intent, world rules, portal records, data-only `elsemesh.ambient-audio/1`, the bundled Downeast boat runtime, and the Example Island-specific `elsemesh.example-island-wildlife/1` runtime. Ambient beds reference signed `audio/ogg` assets by SHA-256, are capped at 16 MiB each, and may declare gain, an acoustic output layer, and an optional world-space point with bounded distance attenuation. A registered world behavior interprets its own clock and environmental conditions, then supplies per-bed gain multipliers; ElseMesh only applies those values and handles decoding, spatial playback, and portal fades. The browser only decodes bytes already verified by `WorldConnector`; manifests cannot name arbitrary URLs. The existing `SoundScape` AudioContext plays these loops after the usual user gesture. Tidewater keeps its ambient labels and mix-derived levels in its registered world behavior data. One-shot fishing events are presented locally by each renderer; general world-authored event scheduling and wildlife audio parity remain open. The original audio files and source/license notes live in `worlds/tidewater/source/audio/`; `public/audio/` is a compatibility symlink used by the existing sound runtime. The wildlife component covers deterministic birds and shore wildlife for this example only; it does not define general wildlife authoring or authority. Portable weather and fish-school behavior still need runtime contracts. Fishing is a registered browser behavior shared by WebGPU and WebGL; Tidewater authors its vendor locations, fish catalog, and validated bite-rate schedule. Its signed JavaScript Worker runs bite and catch-fight simulation; the shared renderer adapter supplies browser-sampled habitat and time and presents the resulting state. The world server validates and relays visitor presence; it does not run ordinary fishing or boat simulation. Package parity and gameplay acceptance remain open while the browser-local behavior is aligned and verified.

Static GLB materials may use `KHR_materials_emissive_strength`; the loader applies both `emissiveFactor` and `emissiveStrength`. A world relying on this behavior must require `elsemesh.static-glb-emissive-strength/1`, so clients that do not implement it reject the world instead of silently rendering its lights incorrectly. This declares a required content feature, not a graphics backend: WebGPU and WebGL clients that support the feature consume the same world data through their respective presentation paths.

## Shared source format

### World-scoped avatar appearance (partial)

The engine currently supports a world-authored `avatarPolicy.allowedProfiles`
list over its registered stock avatar profiles. `WorldPresenceSession` applies
that policy before initial or portal admission: it preserves the visitor's
saved appearance when allowed, otherwise selects the first profile allowed by
the destination while retaining the selected outfit colors. An empty allowed
list rejects admission before a presence request is sent. The engine owns this
validation; each world owns its allowed-profile list and any uniform palettes
attached to its generic entry choices. The entry-choice UI is engine-provided
and does not contain game-specific choice labels.

The visitor's body-style preference is still global, and there is no
per-world avatar catalogue or world-specific robe/body asset contract yet.
Future world-specific appearance options must use bounded, versioned data or
assets rather than arbitrary downloaded behavior. A live game video bridge
shows the game's own avatar and does not insert remote ElseMesh avatars. See
the world owner's bridge design documentation.

The normative JSON Schema is [`schemas/world-source.schema.json`](schemas/world-source.schema.json).

World-authored local point and spot lights use the renderer-neutral
[`elsemesh.local-light-set/1` contract](schemas/local-light-set.md). Attach a
light to a moving world object with its stable `objectId`; both WebGPU and
WebGL follow the same local position and direction.

`rules.movementProfiles` can declare bounded `stepHeightMeters` and optional `maxWalkableSlopeDegrees` capabilities under `avatars` (stable avatar-profile IDs) and `vehicles` (registered vehicle component IDs). ElseMesh applies the selected avatar profile while walking and the selected vehicle type's profile aboard a vehicle. Missing profile entries mean no automatic step-up and retain the engine's existing default slope limit; worlds own these movement capabilities and the engine interprets them.

Worlds with named entry choices define `entryPointActionLabel` for the first button, `entryPointPrompt` for the question, and bounded `entryPoints` with stable IDs, labels, spawn poses, and optional uniform palettes. The client shows the world-owned action before revealing the choices; every operational choice must include a validated pose.
 The browser-side structural checks are in `src/network/WorldSource.js`; Blender import/export is provided by [`../tools/blender/world_source.py`](../tools/blender/world_source.py). The `elsemesh.ambient-audio/1` authored shape and runtime behavior are specified in [`schemas/ambient-audio.md`](schemas/ambient-audio.md).

The format uses right-handed, Y-up coordinates in meters. It records stable IDs, asset hashes, transforms, collision intent, world rules, style guidance, and portal endpoints. Asset instances may use a normalized `[x,y,z,w]` quaternion in addition to yaw when collision is disabled; the browser requires `elsemesh.static-glb-quaternion/1` for this transform. Collision objects and portals continue to use yaw-only transforms. `rules.gravity` is a multiplier applied to player movement acceleration (1 preserves the built-in 9.81 m/s²); the browser switches it when entering a linked world. `rules.seaLevel` and `rules.atmosphereLevel` are independent optional world-space Y coordinates in meters: sea level declares the sea surface, and atmosphere level declares the upper atmosphere boundary. A world may declare either, both, or neither. Hosted worlds have no active waterline unless they declare a supported water component and a finite `rules.seaLevel`; omission does not create a default sea. Hosted Tidewater worlds can opt into an appropriate renderer, while Tidewater’s built-in world retains its existing ocean. Hosted worlds apply `seaLevel` to the frame; the `elsemesh.water-body/1` renderer stores it and an optional named material profile (`deep-ocean`, `calm-lagoon`, or `storm`) per component so portal views can show the destination water level and look. The example-only `elsemesh.island-ocean/1` still uses the built-in terrain and water profile. A Downeast boat requires a sea level and one of these water renderers; its berth uses a collision-free visible object and is detailed in [`../worlds/tidewater/docs/schemas/downeast-boat.md`](../worlds/tidewater/docs/schemas/downeast-boat.md). `atmosphereLevel` is transported and validated but does not yet change rendering or simulate weather; it is a coordinate, not a weather preset. `rules.movement` optionally sets `walkSpeed`, `sprintSpeed`, and `jumpSpeed` in meters per second for hosted-world movement. Values are bounded (walk 0.5–10, sprint from walk speed to 15, jump 0–10); omitted values preserve the previous controller defaults (3, 6.2, 4.6). These rules apply to walking, keyboard/touch sprinting, and jumping in hosted static worlds. `rules.maxPackageBytes` optionally caps the aggregate size of the unique assets referenced by the world, in bytes (up to 16 GiB). The source converter, node, and browser reject packages that exceed the signed cap before the browser downloads assets. Omit it for legacy behavior. Only `default` and `elsemesh-default` physics profiles are accepted; they currently use the same movement model. `avatarComplexity` caps each remote avatar's triangle count. The client tries the matching medium and low stock meshes before showing its simple fallback, and distance LOD can select an even coarser mesh within the cap. It does not cap the number of remote players, so it is not a total world or session triangle budget. `rules.requiredFeatures` is an optional, unique list of versioned `elsemesh.<feature>/N` capability IDs; it describes content or behavior a client must support, not a graphics backend. The daemon validates the syntax and the browser refuses worlds that require capabilities it does not implement. WebGPU and WebGL clients should consume the same world data whenever both implement a required capability; a backend limitation is an implementation gap, not a world-format choice. Core browser requirements describe engine-wide behavior such as static GLB transforms and portal handoff. Versioned component requirements are registered by the world packages shipped with the client; the engine checks the generic component envelope, declared asset hashes, and capability ID, while the owning package supplies the component semantics. Unknown required IDs are rejected before rendering. Register a capability only when the client has a verified implementation for it. Objects and component data refer to content by SHA-256 ID; don't rely on a machine-specific filesystem path. Assign each asset a streaming priority: `visible` for the initial usable scene and content currently in view (including through an open portal), `nearby` for close supporting content, or `background` for the remaining world. The browser loads these tiers in order, with bounded concurrency within each tier. Portals identify a stable destination ThruHold ID, optional libp2p PeerID, optional secure browser gateway origin, local entry and destination exit transforms, and whether the opening should show the destination world. Omitting the PeerID lets the client discover providers by world ID through its configured directory or current gateway; pin a PeerID only when a fixed provider is intended. Without an explicit destination gateway, the browser reuses the current gateway.

Portal records may optionally select a client-rendered frame using `visual: "timber"`, `"stone"`, or `"metal"`. The frame is centered at the signed entry transform and surrounds the 2.42 × 4.9 m preview aperture. Omit `visual` to preserve the frameless appearance of older worlds. These frames are decorative only: they do not add collision or door animation, so authored colliders still define the passage. The example island uses a timber frame Other worlds may choose a stone frame.

Tidewater's tropical vegetation placement asset is a world-owned binary format. Its fixed field order, bounds, and compatibility rules are documented in [`../worlds/tidewater/docs/schemas/vegetation-placement.md`](../worlds/tidewater/docs/schemas/vegetation-placement.md). The bounded deep-water component and its current simulation limits are documented in [`schemas/water-body.md`](schemas/water-body.md). The hosted Downeast boat berth and gameplay contract is documented in [`../worlds/tidewater/docs/schemas/downeast-boat.md`](../worlds/tidewater/docs/schemas/downeast-boat.md).

The reference-island ocean component and its optional shared breaker-station asset are documented in [`schemas/island-ocean.md`](schemas/island-ocean.md).

Runtime component records are closed, versioned contracts. Authoring validation, owner signing, Go node decoding, and browser validation reject fields that are not declared for that component version; introduce new data under a new protocol version rather than relying on unknown fields being ignored.

For view-driven streaming, an object may declare `streamingBounds: { center: [x, y, z], radius, maxDistanceMeters? }` in asset-local meters and an object-level `priority`. The radius is scaled with the instance; the center is transformed by its signed yaw or quaternion. `maxDistanceMeters`, when supplied, caps the object's view-driven request distance even if it intersects the camera frustum; collision-frontier requests are handled separately and remain subject to the movement-readiness gate. The browser requests bounded objects intersecting the active view, plus objects within its nearby buffer, and appends only those instances. Objects without bounds keep legacy eager-loading behavior. Asset-backed component data may declare the same shape, but its center and radius are already in world-space meters; the browser selects the component when its sphere is in view or within the nearby buffer, then installs it after its referenced placement asset is fetched and verified. A component's `priority` must match its placement asset's priority; omission means `visible`. Component and object requests share the ordered, cancelable view-streaming batch. Components without bounds keep legacy eager-loading behavior. Portal preparation fetches the destination initial `visible` tier; mapped-view requests then promote additional destination content as needed. The same mapped camera drives destination LOD selection, so objects through the aperture use the ordinary perceived-size rule.

Example exchange:

```sh
blender --background island.blend --python tools/blender/world_source.py -- import worlds/elsemesh.world-source.json
blender --background island.blend --python tools/blender/world_source.py -- export worlds/elsemesh.world-source.json
```

The helper creates editable metadata empties in a dedicated collection and keeps the full JSON in a Blender text block. Mesh assets remain normal Blender objects/files and should be exported to GLB/glTF and content-addressed separately. Review source diffs after export; Blender saves are not automatically trusted or published.

Static asset instances may declare an enabled box collision in local asset coordinates: `center` and positive `halfExtents` vectors, plus explicit `walkable` and `solid` flags. Terrain may instead declare a `heightfield` with `columns`, `rows`, `walkable: true`, and `solid: true`; its GLB must contain exactly one mesh whose regular XZ-grid vertex count equals `columns * rows`. The browser extracts that mesh's vertex heights and applies the asset instance scale, yaw, and position when the active world is entered. Keep collision geometry intentional and review it in Blender; arbitrary visual triangle meshes are never treated as implicit collision geometry.

Owner-authorized serving permissions live in the source document's optional `hosts` list, so Blender and AI source edits retain the policy that will be signed. Each grant names a node PeerID, a unique subset of `content-cache` and `failover-authority` scopes, an expiry Unix timestamp, and a positive grant epoch. Failover grants also require an activation timestamp and a duration of 1–3600 seconds fully inside the grant expiry. The converter copies grants into the runtime manifest; only the owner node signs that manifest. Keep grants scoped to known neighbors and remove/re-issue them when permissions change. Portal adjacency itself grants no storage, replication, asset-serving, or interactive authority. A neighbour is eligible only when this destination owner names that exact worldd identity in a signed, active grant. The current schema does not yet express per-asset/state scope, read-only versus write authority, bandwidth/storage budgets, privacy limits, revocation records, or stale-state disclosure; do not infer those permissions. Delegated content service retains this owner's signed manifest, hashes, version and provenance. Source migration is owner-side only; there is no legacy signed-manifest serving adapter. An explicitly granted neighbour cannot rewrite or migrate destination content.

To produce a runtime document, import each GLB with `worldd --import-asset`, set the resulting ID on the matching source object, then run `tools/world-source-to-manifest.mjs`. For a checked-in world, `worldd /path/to/world-content` verifies and serves from that repository's hash-named `assets` directory. To validate a standalone signed package without copying it, use `--verify-package`; use `--import-package` only when intentionally installing a separate content cache:

```sh
worldd --data ./node --manifest ./world.signed.json \
  --verify-package ./worlds/tidewater/assets
```

`--verify-package` requires the owner or an active `content-cache` grant and checks each referenced file's type, byte count, and SHA-256 in place. It allows unrelated repository files because the signed manifest selects exactly what can be served. `--import-package` remains the explicit copy into a separate data-directory cache and verifies the complete listed package before installation. Use `--import-asset` for a single asset or before its ID is known. The converter carries `updatedAt` and owner host grants into the runtime manifest so the same source and assets produce byte-stable unsigned manifest content. Every world requires invite or verified portal admission. `--discoverable true` controls optional public DHT discovery; it does not grant content access. Resolver lookup by a known WorldID is separate and can publish an invite route after the first invite without making the world publicly discoverable. Blender export preserves `updatedAt` when metadata is unchanged; when it changes metadata, set `SOURCE_DATE_EPOCH` for reproducible timestamps. Finally, use `worldd --sign-manifest` with the world's persistent owner identity. Runtime signing keys stay on the owner node; the AI service must only return unsigned proposals.

Set `contentDelivery` in the world's source configuration. The default is `{ "mode": "private", "publicAssetIds": [] }`, which keeps every asset on the authorized world provider. For a hybrid world, list only the asset hashes that may be public, for example `{ "mode": "hybrid", "publicAssetIds": ["sha256:<digest>"] }`. For a fully public static package, use `{ "mode": "public", "publicAssetIds": [] }`; this makes every referenced static asset public. Hybrid and public modes require passing `--cdn-base-url https://<shared-asset-host>/<optional-prefix>` to the converter. It writes public asset URLs as `<base>/sha256/<digest>` into the owner-signed manifest. World operators consent to treating published assets as public-domain content for distribution; copyright-sensitive derived content is out of scope. These settings affect static asset bytes only: invites or accepted portal admission remain required for the manifest, dynamic selection, account flows, and play. Use the same base for every world that reuses those bytes, publish each object at that digest path with CORS enabled, and use `Cache-Control: public, max-age=31536000, immutable`. The browser verifies declared size and SHA-256 before use, stores verified bytes in ElseMesh-origin CacheStorage for later worlds, and falls back to the authorized provider if CDN delivery fails or makes no progress for 30 seconds. A slow but progressing response is allowed to finish. The converter does not upload assets.

For Cloudflare R2, direct egress is currently free, but storage and request operations beyond the monthly Standard-storage free allowances can be billed; the free tier is not a zero-cost guarantee. Cloudflare's documented product spending limits currently cover Workers and Durable Objects, not R2, so they cannot provide a hard R2 cost ceiling. Do not treat an R2 free tier as meeting ElseMesh's no-running-cost target unless the storage and request usage is bounded outside R2. R2's public `r2.dev` endpoint is rate-limited and intended for development. Production use needs an R2 custom domain, which also makes the bucket publicly reachable. Review the current [R2 pricing](https://developers.cloudflare.com/r2/pricing/), [spending limits](https://developers.cloudflare.com/billing/manage/spend-management/), and [public bucket requirements](https://developers.cloudflare.com/r2/buckets/public-buckets/) before creating or enabling a shared bucket.

After signing the manifest and configuring the asset hostname to serve the matching R2 bucket/prefix or static web root, inspect the publication plan:

```sh
node tools/publish-world-cdn-assets.mjs \
  --manifest ./world.signed.json \
  --assets /srv/elsemesh/assets \
  --bucket elsemesh-world-content \
  --cdn-base-url https://assets.example.net/public
```

The default is a dry run. Add `--publish` to publish owner-signed manifest assets with an explicit `cdnURL`. For R2, keep `--bucket`; the tool verifies the signature and each local SHA-256 before calling Wrangler `r2 object put` with immutable cache headers. Remote R2 or Pages publication requires an explicit `--wrangler /path/to/operator-controlled/wrangler` path; the tool never falls back to the resolver's Wrangler, `ELSEMESH_WRANGLER`, or other ambient selection. Wrangler uses ambient account credentials, so run it only from an environment authenticated to the world operator's separately controlled account. Never use credentials configured on this host for ElseMesh services or any individual developer's Cloudflare account; on this host, stage to a local directory and have the world operator publish from their own isolated environment. Local `--output-dir` staging remains credential-free. The bucket and CDN path must match the manifest URL; configure bucket CORS for the ElseMesh site origin separately. This Wrangler path supports objects up to 300 MiB; larger assets need a multipart-capable S3/R2 client.

For a no-additional-service-cost route, use an existing static web server or website host. Its document root must map the path in the signed `cdnBaseURL`; for example, if the base is `https://assets.example.net/public`, publish into the directory whose `public/sha256/<digest>` path is served at that URL:

```sh
node tools/publish-world-cdn-assets.mjs \
  --manifest ./world.signed.json \
  --assets /srv/elsemesh/assets \
  --output-dir /srv/www/assets \
  --cdn-base-url https://assets.example.net/public \
  --publish
```

The static output contains only selected digest-named objects, is safe to rerun, and does not delete old hashes. Configure the web server to allow cross-origin GETs from the ElseMesh site and serve objects with `Cache-Control: public, max-age=31536000, immutable`. This reuses existing hosting capacity; it does not guarantee a free public origin, edge caching, or a request/bandwidth ceiling. Test the final public URL and headers before enabling the delivery mode in a production manifest.

If the world operator has a Tailscale tailnet but no public web host, the included loopback-only origin can serve a staged directory through Tailscale Funnel. Install and sign in to Tailscale on the world host, enable MagicDNS and HTTPS certificates for the tailnet, and allow Funnel for the tagged host in the tailnet policy. Stage the public assets into a durable directory, then run:

```sh
node tools/publish-world-cdn-assets.mjs \
  --manifest ./world.signed.json \
  --assets /srv/elsemesh/assets \
  --output-dir /srv/elsemesh/cdn \
  --cdn-base-url https://<machine>.<tailnet>.ts.net:8443 \
  --publish

node tools/serve-world-cdn-assets.mjs \
  --root /srv/elsemesh/cdn \
  --origin https://elsemesh.org \
  --port 45467
```

In another shell, publish only that local service:

```sh
tailscale funnel --https=8443 --bg http://127.0.0.1:45467
tailscale funnel status
```

The public asset URL is `https://<machine>.<tailnet>.ts.net:8443/sha256/<digest>`. The helper binds to loopback, exposes only lowercase SHA-256 paths, denies directory listing and symlink targets, and sets the ElseMesh CORS and one-year immutable cache headers. Verify the final URLs and headers with `tools/verify-world-cdn-assets.mjs` before enabling CDN references in `worldd`. Funnel exposes a public URL, so these asset bytes are public; it does not grant game admission or expose manifests. Keep invite/portal admission and manifest selection in `worldd`.

This is an operator-hosted static origin, not an edge CDN: it can move asset bytes off `worldd`, but still uses the operator's host and connection and remains subject to Funnel's non-configurable bandwidth limits. Funnel HTTPS listens only on ports 443, 8443, or 10000. Stop the mapping with `tailscale funnel --https=8443 --bg off` or clear Funnel configuration with `tailscale funnel reset`. See the [Funnel CLI reference](https://tailscale.com/docs/reference/tailscale-cli/funnel) and [Funnel feature limits](https://tailscale.com/docs/features/tailscale-funnel). If those limits or host availability are unsuitable, use another operator-controlled static host or the planned peer-assisted delivery path.

For a public static CDN without an existing server, Cloudflare Pages Direct Upload can host a dedicated static asset project in the world owner's separately controlled Cloudflare account on its `pages.dev` address; players do not need a Cloudflare account or custom domain. The account used for ElseMesh website, resolver, or tunnel operations is explicitly excluded from CDN publication. One project can serve multiple worlds owned by the same operator when they use the same stable CDN base path, which also lets identical SHA-256 assets share one URL. The Pages publisher mode writes the signed content-addressed paths and a `_headers` rule for one-year immutable caching. Pages supplies wildcard CORS for static files. Create the project once, keep using a durable output directory so older digest paths remain available, and deploy that directory after staging:

```sh
wrangler pages project create <asset-project> --production-branch main

node tools/publish-world-cdn-assets.mjs \
  --manifest ./world.signed.json \
  --assets /srv/elsemesh/assets \
  --generated-inventory /srv/elsemesh/generated-assets.json \
  --output-dir /srv/elsemesh/pages-output \
  --cdn-base-url https://<asset-project>.pages.dev/world-assets \
  --cloudflare-pages --publish \
  --pages-project <asset-project> --pages-branch main \
  --published-inventory /srv/elsemesh/published-cdn-assets.json
```

The signed manifest's `cdnBaseURL` must exactly match the `--cdn-base-url` value. `--pages-project` asks the publisher to run Wrangler's Pages deployment after staging; it writes the `worldd` publication receipt only after that deploy succeeds. Before using this option, run `wrangler whoami` and confirm Wrangler is authenticated to the world operator's separately controlled Cloudflare account. The world operator creates and owns the Pages project; the Cloudflare account used for ElseMesh services is not used for world asset publication. Install the receipt where `worldd` reads its published-asset inventory, then restart `worldd`. Until the receipt matches the active signed manifest, `worldd` keeps serving authorized provider bytes and does not advertise CDN references. Configure `contentDelivery: "public"` to publish all generated assets in the supplied export inventory, or `"hybrid"` to publish only content hashes included in the signed manifest allowlist. The asset bytes are publicly fetchable in both modes; admission still gates manifests, selection, and play.

Cloudflare Pages is optional and must use a separate account controlled for that world; never use the Cloudflare account used for ElseMesh services or an individual developer's account. Static asset requests are currently free under the documented Pages limits, but provider limits and pricing may change. The publisher rejects oversized files and file trees before deployment. Cloudflare R2 currently includes 10 GB-month Standard storage, one million Class A requests, and ten million Class B requests monthly, with free Internet egress; usage beyond the included amounts is billed. R2 is optional and is not a zero-cost guarantee. Check [Pages limits](https://developers.cloudflare.com/pages/platform/limits/), [Pages static asset pricing](https://developers.cloudflare.com/pages/functions/pricing/), [Pages headers](https://developers.cloudflare.com/pages/configuration/headers/), [Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/), and [R2 pricing](https://developers.cloudflare.com/r2/pricing/) before deployment because provider limits and pricing can change. If an operator does not have a separately controlled account, use an existing operator-managed static host or keep asset delivery on the authorized provider.

For generated assets from a dynamic-region provider, run the exporter on the `worldd` host because it only accepts a loopback provider URL. Use a persistent asset directory and inventory path; after an interrupted export it verifies existing digest files and skips payloads already downloaded correctly. The final inventory is written only after the selected scope completes. Heavy provider requests use a 60-second default timeout, adjustable up to ten minutes with `--request-timeout-ms`:

```sh
node tools/export-world-provider-cdn-assets.mjs \
  --provider http://127.0.0.1:<provider-port> \
  --assets /srv/elsemesh/generated-assets \
  --inventory /srv/elsemesh/generated-assets.json \
  --regions-file /srv/elsemesh/regions-to-publish.txt \
  --request-timeout-ms 300000
```

The region selection file is one lowercase 64-digit provider region ID per line. It is an owner-side export scope, not browser input. Omitting it exports the full provider catalog. Keep the output directory from failed attempts and rerun with the same scope so verified files can be reused.

Do not assume GitHub Pages is the default world-asset origin. GitHub's current terms restrict free hosting for sites primarily directed at commercial transactions or commercial SaaS; whether that applies depends on the service's use. Pages also has a 1 GB published-site maximum and a soft 100 GB monthly bandwidth limit. The completed selected-entry export is larger than the site-size limit, although a smaller explicitly selected asset subset could fit. Adding another CDN in front does not remove the Pages terms or origin-size limit. Check [GitHub Pages terms](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features#pages) and [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) before considering it for a smaller subset.

jsDelivr is not a fallback for the completed selected-entry export: its current API documentation limits GitHub-backed packages to 50 MB, while that local export is larger. Its terms also prohibit using the service as general-purpose file or media hosting. GitHub Releases allow large, unmetered release files, but a sampled release-asset redirect returned no `Access-Control-Allow-Origin` header; do not use that route for browser fetches unless the actual CORS path is verified. See the [jsDelivr API restrictions](https://github.com/jsdelivr/data.jsdelivr.com), [jsDelivr terms](https://github.com/jsdelivr/jsdelivr/blob/master/Terms%20of%20Use.md), [GitHub release limits](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases), and [release-asset CORS check](invite-link-evidence.md#github-release-asset-cors-check). Prefer an existing operator-managed static host or a separately controlled CDN whose current limits and headers cover the export. No assets have been published through any of these alternatives.

If the static origin is proxied through Cloudflare and its origin headers cannot be changed, use a **Cache Response Rule** scoped to the exact asset hostname, the signed `/sha256/` path prefix, and response status `200`. Set `max-age` to `31536000`, and set the `public` and `immutable` directives. Cache Response Rules run before caching, so the policy reaches both Cloudflare's edge and browsers; matching only `200` avoids giving missing-asset and error responses the long lifetime. Cloudflare documents Cache Response Rules as available on the Free plan, with a ten-rule limit. The DNS record must be proxied. Do not use a Response Header Transform Rule for this purpose: those header changes do not affect Cloudflare's own cache. See [Cache Response Rules](https://developers.cloudflare.com/cache/how-to/cache-response-rules/), [Cache Response Rule settings](https://developers.cloudflare.com/cache/how-to/cache-response-rules/settings/), and [Response Header Transform Rules](https://developers.cloudflare.com/rules/transform/response-header-modification/).

After the static host or R2 objects are deployed, verify the live URLs against the signed manifest before enabling delivery:

```sh
node tools/verify-world-cdn-assets.mjs \
  --manifest ./world.signed.json \
  --assets /srv/elsemesh/assets \
  --cdn-base-url https://assets.example.net/public \
  --origin https://elsemesh.org
```

The verifier requires HTTP 200, CORS permission for the supplied browser origin, `public, immutable` caching with at least a one-year `max-age`, and exact SHA-256 and byte-length matches. It does not publish objects or alter the manifest. Add `--generated-inventory <path>` to include public generated region payloads in the check.

For generated region payloads, first run `tools/export-world-provider-cdn-assets.mjs` against the loopback provider. By default it scans the provider's full catalog. Large worlds can pass `--regions-file <path>` containing one canonical provider region ID per line to prepublish only an owner-selected area such as an entry or portal approach; unselected content continues through the authorized provider when `worldd` selects it. The exporter verifies each chosen ID against the pinned provider catalog. It writes digest-named files and an inventory pinned to that provider's world, source revision, and cache revision. The exporter uses compact, bounded provider-only cell-index pages and then fetches payload references in batches; these inventory requests are not forwarded from the browser, and no catalog total is sent to the player. Then pass `--generated-inventory` to the publisher. Public mode publishes every generated inventory entry; hybrid mode publishes generated hashes only when they are also in the owner-signed asset allowlist. Add `--published-inventory <worldd-data-dir>/published-cdn-assets.json` with `--publish` to write the local receipt only after every R2 upload or static-file copy succeeds. `worldd` loads that receipt at startup and forwards only selected payload hashes listed in it; restart `worldd` after a new publication. A missing or stale receipt leaves authorized provider delivery in place and disables generated CDN references.

World source can reference a shared asset by its existing `sha256:<digest>` ID without copying the file into the world's Git repository. Seed a shared hash-named asset store from one or more checked-in world packages with `node tools/sync-world-asset-store.mjs --store /srv/elsemesh/assets --assets worlds/tidewater/assets --assets worlds/other-world/assets`. The importer verifies every source hash, installs each digest only once, keeps existing valid entries, and rejects corrupt or conflicting bytes; it never deletes from the store or edits a world repository. Point `world-source-to-manifest.mjs --assets` at the shared store, then run `worldd` with `--asset-source` set to that store so the world host can verify and serve the asset. The signed manifest still lists the asset for that world. Keep this store outside source repositories and back it up as world content. CDN publication is a separate opt-in for public assets.

### Apply a reviewable proposal

`tools/apply-world-proposal.mjs` applies a bounded unsigned patch to one exact source snapshot. The proposal format is defined in [`schemas/world-proposal.schema.json`](schemas/world-proposal.schema.json). It binds both `worldId` and `sourceHash`; the hash is SHA-256 of the source file bytes, so a proposal for another world or an older edit is rejected instead of silently rebasing. The allowlisted operations add, update, or remove stable-ID objects and portals, or update selected world metadata. Protected IDs and arbitrary script execution are not accepted.

```sh
node tools/apply-world-proposal.mjs --source ./island.world-source.json \
  --proposal ./proposal.json --out ./candidate.world-source.json
```

The tool applies operations to a copy, runs the same source validator used by Blender/client code, and creates a new output file only if the complete result is valid. Review the resulting diff and candidate assets before converting or signing. The proposal tool never imports Blender scripts, signs a manifest, or publishes content.

An account with an owner-issued `world.content.edit` grant can submit the unsigned proposal to the owner's `worldd` using `AccountClient.submitWorldProposal(gateway, proposal, grant)`. The owner node requires fresh signed revocation state and stores the signed submission under `<worldd --data>/proposals/` for manual review. See [account-roles.md](account-roles.md) for the envelope, limits, and security boundary. Queueing a proposal does not accept, apply, or publish it; owners still review the source diff and candidate assets and perform the normal signing workflow themselves.

### Apply typed Blender preview actions

`tools/blender/world_actions.py` is the Blender-side companion for data-only scene edits. It accepts a JSON plan bound to the exact source-file bytes with `sourceHash`. Existing operations add, update, or remove stable-ID asset instances and portals. `mesh.create` adds a new stable-ID object and creates its asset from up to 12 fixed primitive parts (`box`, `cylinder`, or `uv-sphere`) with four fixed material presets. Each part has bounded dimensions and position; a plan may create at most 16 assets and 96 parts total. The runner exports each asset as GLB, names it by its SHA-256, writes the hash into the source object, and saves a separate candidate asset directory. No model-provided code, Blender operator names, or asset paths are evaluated. Existing asset instances still require a `sha256:` asset, whose digest the runner verifies before import. Existing source markers created by `world_source.py` are the edit targets, so start from a Blender file imported from the same source snapshot.

Run it in a disposable copy of the scene. It writes an unsigned source candidate and a separate `.blend` candidate, refusing to overwrite either destination. When a plan includes `mesh.create`, also pass a new `--out-assets` directory; the runner refuses to overwrite it. Review all candidates and run the ordinary source and asset validators before publishing. The runner does not sign or publish. Pure plan validation does not require Blender. The runtime integration check imports a hash-verified island GLB, creates and hashes a primitive mesh GLB, writes all candidate artifacts, reopens the `.blend`, and verifies both stable IDs and the generated content hash:

```sh
python3 worlds/tidewater/test/blender-world-actions.py
BLENDER_EXECUTABLE=/path/to/blender python3 worlds/tidewater/test/blender-world-actions-runtime.py
```

An example data-only mesh action is:

```json
{
  "op": "mesh.create",
  "object": {
    "id": "elsemesh-object:wooden-crate",
    "kind": "asset-instance",
    "label": "Wooden crate",
    "priority": "visible",
    "transform": { "position": [2, 0, -1], "yaw": 0 },
    "scale": [1, 1, 1],
    "collision": { "shape": "box", "enabled": true, "center": [0, 0.5, 0], "halfExtents": [0.5, 0.5, 0.5], "walkable": false, "solid": true }
  },
  "parts": [
    { "shape": "box", "dimensions": [1, 1, 1], "position": [0, 0, 0], "material": "wood" }
  ]
}
```

On 2026-10-02 this completed with Blender 4.3.2 on Linux. It verifies that Blender can execute this typed scene action; it does not establish an isolated service worker, arbitrary AI task handling, or publication.

```sh
blender working-copy.blend --background --python tools/blender/world_actions.py -- \
  --plan plan.json --source island.world-source.json --assets worlds/tidewater/assets \
  --out-source candidate.world-source.json --out-blend candidate.blend
```

Enabled collision supports one box, a regular-grid heightfield, or a compound with up to 2048 asset-local boxes and 2048 vertical cylinders. Compound boxes store a local center, positive half extents, yaw, and walkable/solid flags. Cylinders store a local center, radius, half-height, and optional tag; their parent instance must use uniform horizontal scale. The loader applies the parent transform and removes every registered shape during world handoff.

## AI editor service

The service is a planned, separate authoring product, not part of the world daemon's authority path. Its first implementation should be a tool-using assistant rather than model fine-tuning: provide a bounded Blender workspace and explicit operations through `bpy`, alongside schema-aware JSON edits. This yields inspectable actions and avoids training a model to emit opaque scene files.

A task starts from a versioned world-source snapshot, referenced asset catalog, style guide, coordinate conventions, and relevant neighborhood/portal context. The agent produces a patch (stable IDs plus add/update/remove operations), Blender Python actions for mesh work when needed, and a short rationale. The service applies changes in an isolated working copy, exports candidate GLB assets, computes hashes, validates the source and asset limits, then renders preview images and a structured diff. The owner reviews and accepts or rejects the proposal. Only accepted content is converted into a new owner-signed world manifest and published.

Required safety and quality boundaries:

- Run generated Blender scripts in a disposable, resource-limited worker with no ambient network or host filesystem access. Expose only the task files and a small documented helper API.
- Validate JSON against the schema and project rules; validate GLB size, hashes, triangle budgets, transforms, collision declarations, and portal destinations before preview.
- Keep every operation attributable to a task and model; store the source revision, tool calls, generated files, validation output, preview, and reviewer decision.
- Never give the assistant node identity keys, owner signing keys, deployment credentials, or direct write access to a live world.
- Require human review for world publication and for edits that alter rules, portals, ownership, or neighbor permissions.
- Make retries deterministic from a pinned source revision, prompt/context bundle, model identifier, and tool version. Use an explicit patch format so a failed task can be discarded without corrupting the source.

## Training and evaluation path

Initially, "teach the AI Blender" means give it good Blender-specific tools, examples, and feedback—not train a foundation model from scratch. Build a curated task set from accepted changes: object placement, transform correction, simple prop creation, portal placement, style matching, and repair of invalid source documents. Each example should pair the request and source snapshot with the accepted patch, Blender operations, preview, and validation results. Exclude rejected/bridge-backed world data unless its owner opts in.

Evaluate on held-out worlds and measure schema validity, correct IDs/links, rule compliance, visual review scores, performance budgets, and how often owners accept with no edits. Fine-tuning can be considered later if these evaluations show repeatable tool-use failures that prompting and tools cannot address. Preserve provenance and owner consent for any training data.

## Implementation boundary

The current repository contains the source-format helper, Blender interchange script, ElseMesh node/client foundation, a deterministic terrain, village, pier, boat, and debris island package, and a browser loader for static GLB instances in a signed hosted ThruHold. That loader can replace the procedural example scene, stream authored priority tiers, register authored box and heightfield collision, render prepared static GLB content through an open portal using a mapped destination camera, clip source-side geometry at the signed destination exit plane, and hand off the player through configured portals. Hosted static worlds use the grounded first-person controller and their active-world colliders. The versioned hosted Downeast boat component supplies automatic deck landing, boat-relative movement as the hull rocks, helm access, and the existing driving controller. Portal views use a fixed 2.42 × 4.9 m aperture and 256 × 512 render target refreshed at up to 10 Hz; oblique reversed-depth projection places the exit plane at the near clip boundary, with fragment clipping as a fallback; dynamic destination wildlife, fishing systems, and remote simulation remain unimplemented. Object assets use signed bounds and frustum/nearby selection; asset-backed component data can also declare signed world-space bounds and follows the same priority tiers. Downloads are canceled when a pending batch leaves selection, while already loaded content stays cached. Legacy unbounded components remain eager. Signed manifests now record the exact source-file hash, and the owner publication command checks the supplied base snapshot against it before replacing content. Proposal acceptance still requires human review. Extending the island package to remaining content, the AI editor service, isolated Blender worker, and preview/review UI remain future implementation work. This document describes intended boundaries; it does not claim those services are running.

## Proposed service contract

The initial service boundary should stay separate from `worldd` so world hosting remains decentralized and owners can run without an AI account. A task API can use these operations:

- `POST /v1/edit-tasks` with `{worldId, baseRevision, request, allowedOperations, assetIds}` creates an isolated proposal task.
- `GET /v1/edit-tasks/{taskId}` returns queued/running/ready/failed state, validation findings, previews, and a patch reference.
- `POST /v1/edit-tasks/{taskId}/review` records owner accept/reject and optional comments. Acceptance creates a candidate revision; it does not itself publish or sign it.
- `GET /v1/edit-tasks/{taskId}/patch` downloads a patch bound to the exact base revision. Applying it to a changed source must fail and require a rebase/review.

The worker should receive a capability-limited task bundle, not arbitrary world-server credentials. Its Blender adapter should expose named operations (create/edit mesh, place asset instance, position portal marker, export candidate GLB, render preview) and a bounded `bpy` subset; direct Python execution can be an early prototype only inside a disposable sandbox. Store audit events and artifact hashes, and delete private task bundles according to owner-configured retention.

The service should be optional and deployable by a world owner or community operator. A hosted service must not become a mandatory discovery service, acquire world signing keys, or silently reuse authored worlds as training data. Keep a local CLI/worker path so authors can run the same validators without trusting a hosted AI service.

## ThruHold loading presentation

Each ThruHold may provide loading-screen copy, environment choices, navigation HUD settings, and registered behaviors in `presentation.json` beside its authoring files. The exporter embeds this document as the source's `experience` object, and the owner publication tool carries it into the signed manifest. The ElseMesh loader supplies the progress UI and sanitizes all values as plain text; genre, tagline, loading note, rotating tips, and stage labels belong to the ThruHold author. The shared controls sheet uses the authored tagline as its world guide, while detailed activity instructions belong in the ThruHold's tips. `experience.environment` selects the renderer-neutral sky (`none` or `atmosphere`) and clouds (`none` or `procedural`) supported by the engine; omitted choices mean no visible sky or clouds, and procedural clouds require the atmospheric sky. Both WebGPU and WebGL use this same profile. A world may provide `environment.timeOfDay: { "hour": 22.5 }` as its authored initial time and supply its current time through `app.setWorldTimeOfDay(worldId, hour)` from its registered runtime. ElseMesh only replaces that time with the engine time control when the world explicitly sets `"engineOverride": true`; absent a world time profile, the engine does not enable a time-of-day cycle and uses neutral midday lighting. Day/night and related world behavior stay world-owned. `experience.navigation.compass` supplies world-owned north/east/south/west labels and uses the world theme colors. An optional `experience.navigation.map` supplies map display settings plus a `layers` array. Each layer supplies an image URL, accessible label, world X/Z bounds, and optional height range. A single layer without `heightRange` applies everywhere; multiple layers require sorted, non-overlapping `{minY,maxY}` ranges in world-space Y-up coordinates, use half-open intervals, and may leave gaps where the map is hidden. Local provider paths resolve against that provider; hosted worlds may use HTTPS URLs.

`map.orientation` is `heading-up` (default) or `north-up`. Heading-up centers the player marker and rotates the map image opposite the selected heading so forward stays at the top; north-up keeps the map fixed and rotates the marker. `map.headingSource` selects `view` (default) or `avatar` heading for the map independently of the compass readout. `map.zoom` is an optional finite scale from 1 to 16 (default 1); larger values show a smaller local area. The engine keeps the navigation HUD docked at the bottom-right across worlds. When a portal handoff commits, it applies the destination world's authored labels, theme colors, map image, orientation, and zoom at that same position. The engine owns HUD placement, heading inputs, marker placement, zoom, and rendering, so each world authors only its map data and presentation settings. The marker is hidden outside the selected layer's bounds. Both renderers use this same DOM HUD contract. `experience.behaviors` maps each behavior ID to its own authored data. Behavior IDs and payloads are resolved and validated by the client registry; unknown IDs are rejected. Keep stage keys limited to the engine's documented stages (`gpu`, `atmosphere`, `terrain`, `village`, `vegetation`, `ocean`, `reef`, `simulation`, `shaders`, `world`, `compile`, and `warmup`). Worlds without an experience descriptor use a neutral loader fallback.

The checked-in Example Island package demonstrates per-world presentation. Change its `presentation.json` file, then run the world exporter before validating or publishing the updated source.

### Large-map delivery requirement

The current HUD map source is a whole image per layer. Large maps must move to spatial tile responses instead of downloading an entire floor image. The world provider supplies source-derived tile metadata and serves only requested tile payloads; the engine schedules tiles intersecting the minimap view first, then preloads nearby tiles along reachable paths through its shared cancellable streaming queue and cache. Tile requests must be authorized by the same reachable-region lease rules as world content, so the browser cannot select arbitrary map coordinates. This tile contract and scheduler integration are not implemented yet.

## Initial arrival pose

Set optional top-level `spawn` in `world-source.json` before publishing:

```json
"spawn": { "position": [53.6, 4.447713719743241, -77], "yaw": 3.141592653589793, "pitch": -0.05 }
```

`position` is the **camera eye**, in world-space meters (Y up). Allow 1.62 meters above the standing surface. `yaw` and `pitch` are radians; pitch must lie between -1.5 and 1.5, yaw between -360 and 360, and coordinates within ±1,000,000 meters. The island exporter derives this pose from the original boardwalk start and its collision height. Worlds without a spawn keep the previous `[0,3,8]` entrance. Each world's `rules` must also define `maxVisitors` and `spawnRadius`. `maxVisitors` limits simultaneous visitors; `spawnRadius` is the maximum horizontal distance in meters that invitation entry may search from the preferred spawn when a player or colliding object occupies it. The engine keeps the preferred spawn if free, otherwise it chooses the nearest free location within that radius and rejects entry if none is available. Entering through a portal uses the portal's mapped arrival pose and skips spawn repositioning.

Republish the source through the owner profile to update its signed manifest; changing the checked-in source does not change an already running server's published snapshot.
