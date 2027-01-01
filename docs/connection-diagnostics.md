# Connection and startup diagnostics

The loading screen always has a **Download diagnostics** button, including
before a world connection is available and after retry or portal navigation
changes the URL route. If connection diagnostics have not initialized, the
report sets `connectionDiagnosticsAvailable` to `false` and still exports the
loader state; otherwise it includes the current loader stage and detail count,
route and transport outcome,
bounded startup-asset history, and recent or still-pending gateway requests.
For WebRTC it includes a bounded ICE/connection-state history and the latest
selected candidate-pair categories: host/server-reflexive/relay type,
UDP/TCP protocol, relay protocol, and rounded current RTT. Candidate IP
addresses, ports, candidate strings, and ICE server URLs are never exported.
The report also names the current startup phase (`invite-admission`,
`manifest`, `entry-selection`, `presence-admission`, `region-selection`,
`asset-selection`, `asset-preload`, package/component installation, coarse
coverage, or world activation), with elapsed and idle time. Entry selection
and server presence admission are separate so a browser waiting for the
visitor's choice can be distinguished from a request waiting on `worldd`.
Each asset becomes visible in startup work before its browser cache-size
lookup, so a stalled memory or disk-cache check is distinguishable from a
provider request or later preparation/install phase. The active asset hash,
expected size, current phase, and idle time remain available while the request
is pending.
It also keeps the most recent 48 loader stage/detail updates, time since the
last update, stage age, page visibility, maximum visible animation-frame gap,
and Long Task Timing count/maximum duration when the browser supports it.
These fields help tell a stalled request or install from progress callbacks
stopping, a hidden/throttled tab, or a busy main thread. They do not identify
which JavaScript task caused a long task.
For startup assets it records the content hash, byte size when known, whether
the browser is fetching, preparing, or installing it, the current source/cache
phase, elapsed and idle time, and safe failure categories. Progressive GLB
loads identify the range or assembly phase. Scene installation further reports
material-adapter preparation, GLB parsing, texture asset fetch/decode/GPU
upload, geometry construction, and scene insertion. Texture decoding separates
KTX2 worker parsing from browser raster bitmap decoding and readback. KTX2
workers have an error-aware pool and a 60-second response bound; worker errors
and non-responses become safe `KTX2_WORKER_FAILED` or `KTX2_WORKER_TIMEOUT`
work reasons instead of leaving startup pending forever. The mobile WebGL path
also records GLB parse, collision-payload handling, model-instance creation,
and scene insertion checkpoints. A phase is the most recent checkpoint, so an
old `updatedAtMs` identifies where an asynchronous operation stopped making
progress.

The report keeps the newest 96 startup-work events and 128 gateway-request
events, plus at most 32 active operations. High-rate `presence.update`
heartbeats are omitted from the bounded request history so they cannot evict
asset and region request correlations during a long load. Their transport
bytes remain in transfer totals. It records no invite ticket,
content capability, account token, provider URL, region path, or raw exception
text. Asset SHA-256 IDs and request IDs are included so a world operator can
match browser activity with `worldd` logs.

`worldd` emits paired `worldd request trace` log entries for invite admission,
manifest, role-revocation, asset, dynamic-region, portal, visitor-challenge,
and peer asset requests. Match the `request_id` in the browser report to the
server entry. The start entry shows that `worldd` received the request; the
completion entry includes outcome, safe failure category, elapsed time,
response type, response bytes, and region HTTP status when applicable. Invite
admission traces include neither the bearer ticket nor browser proof, account
session token, or issued content capability. Logs omit visitor credentials, IP
addresses, world identifiers, region paths, and raw error messages.

## Reading a stuck load

- A pending browser request with a matching server start and no completion
  points to work that has not returned from `worldd` or its provider.
- A pending request with no matching server start points to delivery, gateway
  queueing, or a request that did not reach `worldd`.
- A completed server entry with the same request ID, while the browser still
  lists it as pending, points to response delivery or browser-side dispatch.
- An active startup asset with no pending gateway request identifies the
  browser phase: cache access, shared CDN, peer cache, progressive GLB assembly,
  or installation into the scene.
- Malformed dynamic-region replies retain a safe specific reason in both the
  request record and startup work: response type, WorldID, HTTP status, headers,
  missing body, or body encoding. This distinguishes those protocol failures
  from a generic failed request without storing raw response data.

These records narrow the failing stage. Browser console or device logs may
still be needed for browser crashes, GPU failures, or process termination that
prevents the report from being downloaded.
