# Shared player presence

Today the default browser runs gameplay and physics locally wherever
practical; presence is client-reported pose and appearance that the owner
validates and relays. This is **not an architectural prohibition on owner
simulation**. Worlds can require authoritative physics, collision and
movement validation or anti-cheat, and `worldd` must support those optional
world-defined policies and accepted-state corrections. These capabilities
go beyond the current basic presence protocol. Guest presence does not require a Google account. The production `WorldConnector` exposes update/leave requests and validates outgoing poses. `PlayerPresence` validates snapshots, binds world/session/request IDs, removes departed peers and interpolates remote poses with shortest-path heading rotation. The active-world frame publisher and animated remote avatar renderer are integrated. Only entered worlds publish presence; handoff disposes the previous session and its avatar resources.

## Product boundary: presence is not persistent identity

A world independently admits and expires visitors. Portal arrivals and
invitation-code entries establish new destination sessions under that world's
policy; the source handles explicit leave or inactivity expiry. There is no
globally exclusive cross-world membership or required two-owner commit.

Current `playerId` values are session-derived and cannot recognize a returning
visitor or restore gameplay state. While a bearer ticket is valid, a visitor
can link a verified account identity and an IndexedDB-held key to the invite.
Tickets do not expire by default; an owner may set an expiry up to 24 hours.
After expiry, `worldd` accepts a fresh proof from that key only when the key is
already linked to the verified identity on the claim; the key cannot make an
otherwise anonymous claim persistent. If that browser key is lost, the visitor
must prove the provider identity already bound to the claim before replacing
it. This recognition does not yet restore saved scores, inventory or
progression. Each world retains authority over any future saved records, and
those records do not transfer between worlds.
See [visitor identity and world-local state](visitor-identity-and-world-state.md).

## Connection and ownership

Both the existing WebSocket gateway and WebTransport gateway accept `presence.update` and `presence.leave` after their ordinary world handshake. They bind every request to the selected world and target node, overwrite any browser-supplied session identifier with a fresh random 128-bit identifier, and derive the player ID from that session plus the gateway's identity. The client cannot select another player's ID.

A gateway can forward these requests to the world owner over the existing authenticated libp2p stream. The owner namespaces the forwarded session by the actual remote peer ID, not a claimed JSON identity. Clients arriving through different gateways share the owner's presence set. A cache or failover manifest provider rejects live presence authority with `presence_owner_required`; replica permission does not grant simulation or presence authority. The browser integration must use an owner connection for presence when content comes from a cache. Delegated live authority and continuity across owner failure remain outstanding.

A successful update returns `type: "presence"`, matching `worldId`/`requestId`, `playerId` for that connection and a sorted `players` snapshot. Each entry has `id`, the pose fields below, and an owner-generated Unix-millisecond `updatedAt`. The server holds at most 128 players per world, accepts at most 20 updates per second per active player, rejects repeated/decreasing sequences, and marks entries as ghosts after 10 seconds without an accepted update.
Ghosts remain in snapshots with `ghost: true`, are rendered at reduced
opacity, and are excluded from spawn/player collision. They are removed
after 120 seconds of silence. An explicit `presence.leave` removes a
visitor immediately; an unexpected transport disconnect leaves the record
for the normal ghost-and-expiry grace period. A new transport session gets a new player identity. Account identity is not implied by that ephemeral ID. A source world expires abandoned presence without relying on destination acknowledgement. A shorter timeout near a portal is a possible future heuristic, not implemented behavior or proof that the visitor departed.

## Pose and appearance contract

An update request contains `type: "presence.update"` and `pose`:

Protocol `/4` carries the selected world entry and avatar option when the signed
manifest defines them. The owner checks that the option, avatar profile, and
world-authored uniform palette match, and rejects changing the entry or option
after admission.

```json
{
  "protocol": "elsemesh.player-presence/4",
  "sequence": 1,
  "position": [1, 2, 3],
  "yaw": 0.3,
  "pitch": -0.2,
  "moving": false,
  "mode": "walk",
  "avatarProfileId": "elsemesh.avatar.stock-female/1",
  "entryPointId": "starting-area-a",
  "avatarOptionId": "world-authored-option-a",
  "appearance": {
    "style": "female",
    "shirt": "#8b1c2b",
    "trousers": "#3e2434",
    "skin": "#c68c67",
    "hair": "#33251c"
  }
}
```

Position is the avatar's feet in signed world coordinates: right-handed, Y-up, meters. Exactly three finite coordinates are required, each within ±100,000 m. Sequence is a JavaScript-safe nonnegative integer and increases within an active session. Yaw is finite and bounded to ±1,000 radians; the client should normalize its accumulated heading. Pitch is finite within ±1.5 radians. Supported modes are `walk`, `swim`, `deck` and `boat`. Every pose includes `avatarProfileId`, which must match the profile selected by the validated appearance style. A `deck` or `boat` pose also includes a stable `vehicleType` and finite, nonnegative `vehicleSpeed` in metres per second. The owner applies signed avatar allowlists to every admission. Vehicle presence additionally requires destination vehicle acceptance, a compatible berth, an allowed avatar/vehicle pair when configured, avatar-plus-vehicle complexity within budget, and reported speed within the signed cap. Portal handoff applies those same profile and pair rules before crossing. The current runtime supports the two stock avatar profiles and the bundled Downeast boat. Presence remains self-reported presentation state; it does not make vehicle physics authoritative or prevent a modified client from lying about its speed. It does not authorize ownership, driving or teleportation. Appearance styles are the allowlisted `male`/`female` values; all four colors are lowercase six-digit `#rrggbb` strings. Peers cannot supply model paths or materials. Server timestamps avoid relying on synchronized client clocks.

The browser should publish at 10 Hz with at most one request in flight,
interpolate remote snapshots over approximately 100 ms, and retain silent
visitors as translucent nonblocking ghosts after 10 seconds. A client that
receives no fresh snapshots also ghosts its last observed remote avatars
at 10 seconds and drops them at 120 seconds; a valid owner snapshot with
a missing player removes that avatar immediately. Release GPU resources
on explicit departure/handoff or final expiry. Only the active world publishes; preparing a portal destination must not create a player there. On handoff, leave the source, join the destination with the mapped pose, and clear source avatar instances. Open-doorway remote-avatar previews need a separate read-only subscription; publishing the visitor's own state during preview is incorrect.

## Evidence and remaining work

`presence_test.go` exercises two real WebSocket clients through a separate libp2p gateway to an owner, including attempted shared-session spoofing, separate IDs, shared snapshots, explicit leave and disconnect grace periods. It also checks capacity, expiry, rate limits, stale sequences, invalid coordinates and non-owner rejection. `webtransport_integration_test.go` joins over real HTTP/3 WebTransport and then WebSocket, checks that both transports see the same players with separate identities, and checks WebTransport leave.

Live two-browser visual proof, Flip7 rendering, read-only portal presence and owner-failure session recovery remain outstanding. Frame publication, stock avatar rendering and GPU cleanup have targeted automated coverage. The production-connector HTTPS/WSS integration test also joins two sessions, verifies peer poses and departure, then confirms that owner loss and cache recovery do not grant the cache live presence authority. The complete Go suite and focused race checks pass. Client tests cover snapshot isolation, invalid appearances, reordered updates, departures, stale visibility and interpolation. These tests establish publisher and renderer lifecycle behavior; actual connected visual presentation still requires live verification.

## Distance-based avatar detail

Remote avatars select full geometry within 18 metres, medium beyond 18 metres,
and low beyond 45 metres. Returning thresholds are 14 and 38 metres, providing
hysteresis. Distance is measured between local and remote player positions.
Each replacement retains the old mesh until the new one is ready, rejects stale
asynchronous loads and releases the replaced GPU resources. Appearance colors
and the idle/walk/run/helm animation selection remain active at every level.
The generated assets and reproducible Blender workflow are documented in
`tools/blender/avatar-lods.md`; their skeletons, clips, weights and material
structure are checked by `test/avatar-lod-assets.mjs`.

This implements remote-avatar distance LOD only. General world-object LOD,
projected-size selection, portal-view selection, sustained-load adaptation,
and visual transition/animation quality remain requirements in
PROJECT-DIRECTION.md under Later goals.
Textures retain their full resolution at these mesh levels. The signed avatar
complexity cap still rejects over-budget selected geometry rather than choosing
a lower level solely to satisfy the cap.

A live two-browser check exposed premature disposal of a stale character's
textures while mipmap commands remained in the frame encoder. Model cleanup now
waits for submission when an encoder is pending. A regression test verifies
resources remain alive until the submit hook and are released only once.

Local Chrome verification on 2026-10-02 used two independent visitors to an
isolated hosted world at loopback port 5206. The second visitor's
textured avatar appeared, then disappeared on disconnect. Reloading the cleanup
fix produced no additional WebGPU errors in the captured log; earlier errors
remained in the log history. The overlapping default spawn put the camera inside
the other avatar, so this check does not establish full-body animation quality,
near/far visual fidelity or Flip7 performance. Those gates remain open.
