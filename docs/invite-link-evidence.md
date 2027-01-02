# Invite link verification

This is the evidence index for [`GOAL-invite-link.md`](../GOAL-invite-link.md),
not an implementation or design spec. It answers three operational questions:
what has been verified, what remains unverified, and which dated observations
explain a known regression or hosting decision.

Use the sections this way:

- **Current verification snapshot** is the latest test and runtime evidence.
- **Still unverified** lists gates that remain open; the goal file owns the
  acceptance criteria and implementation progress.
- **Decision and regression notes** preserve the evidence behind specific
  fixes and recommendations. Those notes are historical context, not claims
  that an old service or device state is still current.

Other docs link here for specific evidence: [`world-authoring.md`](world-authoring.md)
and [`world-network-design.md`](world-network-design.md) cite the browser CORS
check; the goal links here for invite, device, and runtime verification. Durable
architecture and security rules remain in the relevant topic docs. This file
keeps only results needed to support those docs and the goal, rather than a
full command transcript.

## Current verification snapshot — 2027-01-02

### Automated checks

The following focused project checks passed on 2027-01-01:

- `node test/connection-help.mjs` and `node test/world-launcher.mjs`: shared
  ZeroTier onboarding is tied to relevant route failures; retry and same-entry
  reload preserve the bearer ticket and its embedded locator.
- On 2027-01-02, `node test/world-directory.mjs` passed with a mocked
  wrong-owner private-route case: the signed but mismatched endpoint receives
  no WebSocket admission, and the bearer ticket goes only to the independently
  verified public fallback. This does not replace a live cross-network check.
- On 2027-01-02, full `go test ./worldd -count=1` passed from the synced build
  tree with host network access. It covers linked-key continuity, unlinked-key
  rejection, provider-based key replacement, and the region descriptor/cell
  inventory sanitizers. It also verifies region descriptor metadata requires
  a valid content capability and rejects missing or invalid capabilities
  before proxying upstream. The sandboxed run was denied libp2p netlink access;
  the elevated rerun passed.
- On 2027-01-02, `node test/local-region-connector.mjs`,
  `node test/local-region-startup-cells.mjs`, and
  `node test/local-region-layers.mjs` passed from the synced build tree after
  the region response allowlist change.
- On 2027-01-02, the production browser bundle built with the legacy public
  audio/model asset paths available and without the separate AI Portals
  package. `node test/world-launcher.mjs`, `node test/connection-help.mjs`, and
  host-permission `node test/world-gateway-e2e.mjs` passed. The gateway E2E
  covers invite reload, authorized peer transfer and fallback, CDN delivery,
  and WSS admission. The main invite client no longer bundles AI Portals; the
  legacy public audio/model paths still need their asset files at build time.
  World providers are no longer auto-discovered from every mounted world
  directory; the build includes a provider only from the configured default
  package or an explicit provider-module override. A follow-up audit build
  using only the audio and model asset directories passed without world
  provider or other world source code; the Pages workflow now uses that sparse
  asset checkout. The resulting GitHub Pages workflow completed successfully;
  a live fetch of the deployed entry page and bundle returned HTTP 200, and
  the bundle contained neither the standalone AI Portals code nor a world
  provider module.
- After commit `d0e0aaf2`, the Pages workflow read the selected asset repository
  from the non-secret `ELSEMESH_DEFAULT_WORLD_REPOSITORY` Actions variable,
  validated its `owner/repo` form, and sparse-checked the selected audio/model
  folders into `worlds/default`. Workflow run 2892 completed successfully. A
  production build from the external build tree with the neutral asset path
  passed; live `https://elsemesh.org/` returned HTTP 200 and
  `/audio/wind.ogg` returned HTTP 200 with 415,921 bytes. This verifies build
  and deployment wiring for the current assets, not an invite or CDN request.
- `node test/world-portals.mjs`, `node test/world-view-cells.mjs`, and
  `node test/world-streaming-incremental-components.mjs`: portal transform,
  view-cell selection, and collision/nearby component priority.
- `node test/world-streaming.mjs`: the browser turns an unknown/expired invite
  response into the clear message “This invite is invalid or expired.”
- `node test/world-rendezvous.mjs`, `node test/connection-help.mjs`, and
  `node test/world-asset-cdn.mjs`: transport fallback, onboarding trigger, and
  CDN policy validation after wording cleanup.
- Focused `go test ./worldd` cases for invite identity binding, non-expiring
  ticket validity, expiry pruning, and revocation passed.
- On 2027-01-01, `node test/world-gateway-e2e.mjs` passed once with its
  temporary plain `worldd` build and once with the installed ZeroTier-enabled
  `worldd`. Both runs covered invite restoration, browser-key-authorized peer
  delivery, tamper rejection, authorized-provider recovery, hybrid CDN
  delivery/fallback, and live WSS invite admission with resolver lookup. The
  ZeroTier-enabled run derived each test ticket's private locator from the
  owner's signed node record; because this was a localhost fixture, it does
  not prove a direct cross-network ZeroTier browser connection.
- `node test/world-asset-cdn-browser.mjs`: headless Chromium Cache Storage
  retained current visible content while evicting lower-priority predicted
  background data in its local fixture.
- `go test ./worldd -run 'TestWorldRequestDiagnostic' -count=1` and
  `node test/connection-diagnostics.mjs` passed against the current source.
  The default ZeroTier-enabled `worldd` built from commit `25544182` was
  installed in the supervised friend-invite service; the running executable
  hash matched the build artifact.
- In the optional Pi3 remote mode, all local browser/cache checks passed, but
  Pi3's probe to the disposable owner timed out: that fixture chose a random
  P2P port outside the shared network's fixed-port policy. This is not a
  failure of the fixed-port live invite route; Pi3's direct health and
  unauthenticated admission checks are recorded in
  [`internet-exposure.md`](internet-exposure.md#live-friend-invite-exposure-check).

These are focused local checks. They do not prove a live browser invite,
rendered scene, portal crossing, or CDN first-visit download.

On 2027-01-02, `node test/world-cdn-static-origin.mjs` passed after fixing the
static origin's explicit-port option parsing. It verifies the default and
explicit ports, rejects duplicate options, and checks digest-only serving,
CORS, immutable-cache headers, and hash verification. The same test fetches
six 512 KiB copies concurrently and checks each response's length and SHA-256.
This verifies local origin concurrency and integrity, not public Funnel
throughput or capacity.

On 2027-01-02, the focused `world-gateway-e2e`, `world-rendezvous`,
`world-streaming`, `world-asset-cdn`, `connection-help`, and `world-launcher`
checks passed from the external build tree. The end-to-end run covered invite
restoration, authorized peer transfer, tamper rejection, provider recovery,
hybrid CDN delivery/fallback, and WSS admission with resolver lookup. A full
`npm test` run did not complete: root tests passed through the renderer checks,
then an integration test stopped in a separately managed world package because
the build copy still contains retired source metadata. The canonical package
working tree also has uncommitted changes and currently fails source validation
on an unsupported object field. Those world-repository changes were left
untouched; this suite failure is separate from the focused invite checks.

Also on 2027-01-02, `node test/account-client.mjs`,
`node test/account-provider-client.mjs`, and `go test ./accountd -count=1`
passed. The browser test covers mock Google, Facebook, and Telegram flows
against a mock gateway; this does not verify live provider credentials,
production app approval, or a real sign-in.

The 2027-01-02 diagnostics checks `node test/connection-diagnostics.mjs`,
`node test/connection-diagnostics-report.mjs`, and
`go test ./worldd -run 'TestWorldRequestDiagnostic' -count=1` also passed. They
cover bounded/redacted browser summaries, report availability before connection
setup, and server request correlation; they do not supply a fresh Flip7 report
or identify the previously reported stall.

Current portal and admission checks also passed: `node test/world-portals.mjs`
and `go test ./worldd -run 'Portal|WorldIdentity|Invite' -count=1`. These cover
browser portal transform/handoff behavior and the matching worldd portal,
identity, and invite cases. They do not prove a live cross-world portal visit.

`go test ./worldd -run 'ZeroTier' -count=1` also passed. The matching cases
cover authenticated ZeroTier NodeID propagation through accepted TCP connection
context and the loopback-only diagnostic route. They do not establish which
transport Flip7 selected during a browser invite.

### Host connectivity

On 2027-01-01, Pi3 reported `OK` on the shared ElseMesh ZeroTier network. Its
route to the current worldd locator selected the ElseMesh interface and
`/healthz` returned HTTP 200. A separate request through the public Tailscale
Funnel also returned HTTP 200. These checks verify Pi3 host-level routes only;
they do not prove invite admission or browser transport selection. Pi3 is for
connectivity checks, not graphics or visual-performance assessment.

At 05:04 WET on 2027-01-02, Pi3 routed the public Funnel hostname over
`wlan0`. The worldd health endpoint returned HTTP 200. A 1,008-byte immutable
asset fetched from the Funnel's static-origin port 8443 returned HTTP 200 and
matched its published SHA-256 and byte count. No invite credential was used.
This verifies a small-object public CDN path from Pi3, not larger-volume
throughput or browser delivery.

At 18:28 UTC, the friend-invite service was restarted with the ZeroTier-enabled
worldd built from commit `90f63131`; its local `/healthz` returned HTTP 200.
The previously active unclaimed player-6 test invite was replaced with a fresh
non-expiring ticket carrying the direct ZeroTier locator and public Tailscale
gateway. The bearer URL was delivered to the user and is not stored here. Its
redemption status remains unverified until the user opens it.

At 19:58 WET, the supervised service was restarted with the current
ZeroTier-enabled `worldd` from commit `25544182`, activating the later loading
diagnostics. The running process executable hash matched the built artifact.
The public Funnel returned HTTP 200 for `/healthz`, and unauthenticated
manifest and asset requests returned 401. No invite was reissued. These checks
confirm service and admission behavior after restart; they do not diagnose the
previous loading stall or verify a direct browser connection.

At 20:07 WET, a fresh non-expiring player-3 test invite was created with the
current direct ZeroTier locator and public Tailscale gateway. It did not
replace any existing invite, and its bearer URL was delivered to the user but
is not stored in this repository. Flip7 verification is pending.

At 20:20 WET, Pi3 routed to the current signed direct ZeroTier locator over
its ElseMesh interface. `/healthz` returned HTTP 200; unauthenticated
manifest and asset requests returned 401. This confirms post-deployment
host-level reachability and admission enforcement, not browser transport
selection or rendered gameplay.

At 20:57 WET, the current daemon revision `981db78e` was deployed with the
loopback-only ZeroTier path diagnostics enabled alongside the local region
provider. Pi3's direct health request returned 200. The local path report
showed one physical path and classified the observed packets as 24 direct and
2 relayed; this is a mutable hop-field observation, not identity proof. The
diagnostic route returned 403 through the public Funnel, while the
unauthenticated manifest remained 401. Flip7 browser transport and loading
remain unverified.

At 21:35 UTC, read-only host checks confirmed the supervised `worldd` service
was still active and Tailscale Funnel still routed its public HTTPS endpoint
to the loopback world gateway. A fresh non-expiring player-8 test invite was
issued with the current direct ZeroTier locator and public gateway fallback;
existing player invitations and linked claims were left unchanged. The bearer
URL was delivered in the conversation and is intentionally not stored here.
Flip7 browser verification is pending.

At 21:43 UTC, the existing public Funnel returned HTTP 200 for `/healthz`
and HTTP 401 for unauthenticated `/api/world/manifest` and `/api/assets/`
requests. No invite or account credentials were sent.

At 21:49 UTC, the public `/api/provider-config` route returned HTTP 200 with
the expected protocol and non-empty Google, Facebook, and Telegram client-ID
fields; the values were not printed. The supervised service was active, and
the accountd secret files were mode `0600` under `0700` directories. This
confirms configuration delivery and file permissions, not provider sign-in.

At 22:41 UTC, an isolated Chromium 156 client with no host ZeroTier route
tested a temporary player-10 invite. After the in-app direct-route action was
clicked with browser Local Network Access prompts configured to deny, the
client marked the private probe blocked, selected the
invite's public gateway over WebRTC with `world-data`, and reached loader
`Ready` at 100% in about 18.5 seconds. The browser received 6,811,545 bytes
from `worldd` and zero CDN bytes; it recorded no runtime exceptions or
transfer failures. This reproduced and then verified the fix for WebGL
fallback presence admission calling the player before construction. The
temporary invite was revoked. This verifies a headless public-route path, not
Flip7 graphics, direct ZeroTier, or CDN delivery.

At 00:32 UTC on 2027-01-02, a fresh headless Chromium profile entered through
the public gateway with a temporary invite and loaded the selected entry area
from the Tailscale Funnel static origin on HTTPS port 8443. The host route to
the invite's private ZeroTier address used its ordinary Wi-Fi gateway, so this
run exercised the public path. Chromium received 8 of 8 selected immutable
payloads from the static origin (HTTP 200, 16,295 encoded bytes, zero failed
CDN requests), reached `Ready` at 100% in 31 seconds, and raised no runtime
exception. Each requested hash was present in the owner-published inventory.
The live worldd loaded the complete published inventory at the pinned provider
revision. The temporary test invites were cleaned up. This proves first-visit
delivery for selected payloads through this operator-hosted origin; it does
not establish edge-CDN performance or Funnel capacity at larger traffic
volumes.

On 2027-01-02, the Flip7 Rethink CLI reported the ElseMesh ZeroTier VPN active
and allowed both Termux and Chrome. A Termux HTTP request to the invite's
direct ZeroTier node-record endpoint returned HTTP 200. This proves device
route reachability only; browser local-network permission, invite admission,
and rendered gameplay still need the user-facing Flip7 check.

Also on 2027-01-02, Pi3's route to the public Funnel hostname used its Wi-Fi
interface, not the available ZeroTier interface. From that public path, one
hash-addressed CDN object returned HTTP 200, the static-origin root returned
404, and unauthenticated worldd manifest and asset API requests returned 401.
Pi3 has a separate route to the private world locator over ZeroTier; this
check specifically used the public Funnel address and is connectivity/security
evidence only, not a graphics or Flip7 browser test.

A separate 15,922,972-byte immutable object was fetched from the same public
Funnel address over Pi3's Wi-Fi route. It returned HTTP 200 and the exact
SHA-256 in 199.86 seconds (about 80 kB/s). A first probe with a 120-second
client deadline received 11,681,792 bytes before that deadline; a retry with a
five-minute deadline completed the object. This is an observed slow but
progressing transfer, not a provider rate-limit measurement. The browser now
aborts a CDN fetch only after 30 seconds without response/body progress, then
tries its authorized peer/provider fallback. Focused tests cover both a
stalled fetch and a slow stream that continues making progress; the production
bundle builds with this change, and the GitHub Pages deployment completed
successfully. A read-only fetch of the live site returned HTTP 200; its
referenced lazy-loaded chunk also returned HTTP 200 and contained the
30-second idle timeout and `CDN_TIMEOUT` failure code. This verifies deployed
client code, not a real-device timeout followed by provider fallback.

A read-only request to the live `/api/provider-config` endpoint returned HTTP
200 for the configured ElseMesh Origin and advertised Google, Facebook, and
Telegram client IDs. The response contained no secret- or token-named fields.
This verifies public provider configuration only; it does not verify a real
provider sign-in or identity-bound invite.

A later public-path concurrency check from Pi3 resolved the Funnel hostname to
`176.58.90.63` and selected `wlan0` via `192.168.0.1`, not ZeroTier. Six
simultaneous requests for the same 704,756-byte digest object all returned
HTTP 200 and passed SHA-256 verification. Individual requests took 27.7–39.5
seconds and the group completed in about 40 seconds. This is roughly 4.2 MB
served concurrently over that run; it confirms correctness and concurrent
serving through this route, while showing low observed throughput. It does not
measure a Funnel quota or establish a provider-wide limit.

A current Pi3 check selected its ElseMesh ZeroTier interface for the invite's
private locator. Direct `/healthz` and signed node-record requests returned
200; unauthenticated manifest and syntactically valid asset requests returned
401. No invite credential was used. This confirms the direct host route and
the admission boundary from Pi3, not browser transport selection or Flip7
rendering.

On 2027-01-02, Pi3 used the saved invite's embedded private locator to fetch
only `/.well-known/elsemesh/node`. The signed record matched the ticket's
WorldID and owner pin, the exact locator, and the configured ZeroTier network.
No bearer credential was sent. This verifies the pre-admission private-route
identity check from Pi3, not browser transport selection or invite admission.

The saved Flip7 test URL was also checked without printing its bearer code. It
has the 47-byte invite in the URL fragment, no invite query parameter, both a
private locator and public gateway, and an unexpired player-10 ticket record
with no claim. This confirms the test link is structurally usable; it does
not establish that a browser has opened or redeemed it.

At 2027-01-02 07:15 UTC, Pi3 requested the active production world's signed
node record through its embedded ZeroTier locator and received HTTP 200. The
loopback-only worldd path report for Pi3 aggregated 166 authenticated packets,
163 observed direct and 3 observed relayed packets across five source
endpoints. The hop-derived direct/relayed fields are mutable observations,
not identity proof. No invite or account credential was sent; this confirms
Pi3 host-level transport only, not browser invite admission or Flip7 rendering.

The remote-Pi3 mode of `test/world-gateway-e2e.mjs` passed its local browser,
invite, peer-transfer, upload, tamper, and fallback checks, then timed out
requesting the temporary owner's ZeroTier gateway on its randomly selected
virtual P2P port. Pinning and temporarily allowing the fixture's physical
libzt UDP port did not change that result. A separate request from Pi3 to the
stable production locator succeeded. The fixture now accepts explicit owner
P2P and libzt UDP ports; the test's temporary P2P port remains incompatible
with the observed remote route, and the precise network or port-policy cause
is unconfirmed. This failure does not contradict the successful production
locator check and does not prove a browser connection.

At 2027-01-02 07:21 UTC, the remote fixture was rerun with owner P2P port
42903 and physical libzt UDP port 42904; the latter was temporarily added to
the host's worldd UDP allow set and removed automatically after the run. Pi3
still timed out connecting to the temporary virtual gateway. Bridge tracing
confirmed the libzt listener was created but recorded no accepted TCP
connection. Pi3's IPv4 INPUT and OUTPUT policies are `ACCEPT`; its only
explicit IPv4 INPUT reject is for `192.168.194.0/24`, outside the ElseMesh
range. This makes a generic Pi3 host-firewall block unlikely, but does not
distinguish an ElseMesh flow rule from another gateway-bridge issue. The
production worldd and its 42902 UDP allow-set entry remained unchanged, and
the production invite remains unclaimed.

On 2027-01-02, a fresh headless Chromium profile opened a temporary one-hour
invite on the worldd host. With browser Local Network Access denied, it skipped
the embedded private locator and connected through the public invite gateway
using WebRTC. The client reached `Ready` in about 41 seconds, reporting
7,427,841 payload bytes from worldd, 42,444 bytes from the operator-hosted CDN,
and zero asset-transfer failures. A first run stayed at `entry-selection`
because the new browser had no saved avatar choice; after the test selected the
first world-authored option, startup completed. This verifies a same-host
public-gateway browser load, not an independent-network or Flip7 browser path.
The temporary player-11 invite was revoked and the isolated profile removed.

Flip7 was confirmed connected to the shared ElseMesh ZeroTier network with an
address in `172.22.0.0/16`; a bounded TCP handshake from Flip7 to the world's
direct P2P port succeeded. This proves host-level port reachability, not that
Chrome can use the private address. For the visual gate, scrcpy created virtual
display 20 and launched Chrome there, but Android reported the virtual display
OFF and its virtual-only capture was black. No wake or physical-display action
was used. The host client exited while its Android-side scrcpy server remained
alive; that exact session-owned server was then stopped and Android removed the
virtual display. Browser admission and rendering on Flip7 remain unverified.

### Still unverified

- On 2027-01-02, an invite VIEW intent was sent to Flip7's isolated Android
  virtual display 19. The Chrome task on that display remained asleep and a
  capture of the mapped virtual display was black, so the browser page, ticket
  redemption, transport, and rendering could not be confirmed. The task-owned
  display and scrcpy process were stopped without waking or unlocking the
  phone; this attempt provides no invite success or failure evidence.
- Flip7 browser admission over the direct ElseMesh ZeroTier route and complete
  world rendering.
- A fresh Flip7 connection report paired with worldd request traces to locate
  the reported loading stall.
- Live Google, Facebook, and Telegram sign-in and identity-bound invite flows.
- Large cold downloads and higher-volume delivery across independent networks,
  including the effect of Tailscale Funnel's non-configurable bandwidth limits.
- Flip7's Modest Henry default-route and public-egress check, separately from
  the direct ElseMesh visual test.

See the goal file for the complete acceptance criteria and progress summary.

## Decision and regression notes

### Dynamic-region response error

The reported `Worldd returned an invalid dynamic region response` is not
diagnosed conclusively: the original response was never captured. A browser
normalization fix accepts valid chunked `200` and `304` responses when optional
`regionHeaders` is omitted, and `test/world-rendezvous.mjs` covers those forms.
That response shape is consistent with the earlier symptom, but does not prove
it was the phone's response. Current diagnostic requirements are in
[`browser-direct-webrtc.md`](browser-direct-webrtc.md).

### Retry originally lost the bearer ticket

On 2026-12-27, a retry after the URL fragment had been sanitized returned
“This world requires an invite or portal to enter.” Source inspection found
that the retry reloaded the clean URL without restoring the ticket. Retry now
restores the same ticket; same-entry reload keeps it in browser history state
without putting it in the webpage request. `test/world-launcher.mjs` covers
retry, reload, and the embedded locator. Live device verification remains
open. The user-facing route contract is documented in
[`thruholds.md`](thruholds.md).

### Loading stalled during browser-side installation

On 2026-12-31, one Flip7 run selected the direct ZeroTier route and WSS with
`world-data`, then completed invite admission, manifest delivery, and dynamic
region responses. Its browser report showed 16 of 123 startup assets complete
and one asset in `installing` without progress for about 74 seconds. This
located that run's stall after region delivery, but did not identify the
awaited operation or establish that it was the same session as the user's
reported screenshot. Diagnostics were extended with install checkpoints and
correlated request IDs, and the instrumented daemon was installed on
2027-01-01; a fresh report is still needed. The later journal scan had no
matching browser report, so its successful requests cannot be paired with the
screenshot.

On 2027-01-02, an isolated first-visit Chromium session on the worldd host used
a temporary one-hour invite and had no local-network permission. It denied the
private-route probe, then connected through the public invite gateway using
WebRTC. Invite admission, manifest delivery, and two dynamic-region responses
succeeded; worldd transferred 6,936 payload bytes with zero transfer failures,
and the browser recorded no failed network requests. The client report then
stayed in `entry-selection` for nearly five minutes with no pending request or
active asset work. This fresh browser had no saved world-entry/avatar choice;
the run did not answer that first-visit prompt, so it never tested subsequent
asset loading. This distinguishes the test harness's first-visit wait from the
earlier Flip7 report's stalled asset installation, but does not diagnose the
Flip7 session. The temporary invite was revoked and the isolated browser
profile removed.

### Peer-upload grant expiry mismatch

An intermittent browser test found an upload grant could outlive admission.
The cause was `presence.update` reporting the shorter 120-second presence
refresh deadline as the content-capability expiry. worldd now reports the
actual capability expiry; presence cleanup remains independently timed. The
focused capability test and full browser gateway E2E passed after the fix.
Keep the distinction explicit in
[`peer-assisted-assets.md`](peer-assisted-assets.md#authorization-and-revocation).

### GitHub release assets lack browser CORS in the checked path

<a id="github-release-asset-cors-check"></a>

A read-only cross-origin `HEAD` check on 2026-12-24 followed a public GitHub
release-asset redirect and found no `Access-Control-Allow-Origin` header on
the final response. A separate check found the same limitation on the sampled
`raw.githubusercontent.com` path. The asset body was not downloaded. This is
why those endpoints are not treated as a verified browser CDN origin; a
CORS-enabled proxy would itself become the asset host. The durable hosting
guidance is in [`world-authoring.md`](world-authoring.md) and
[`world-network-design.md`](world-network-design.md).
