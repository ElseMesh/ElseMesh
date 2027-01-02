# Invite link verification evidence

This page is the evidence index for [`GOAL-invite-link.md`](../GOAL-invite-link.md).
It is a human-maintained verification record: source changes and tests do not
read it automatically. The goal links here when a completion claim depends on
runtime evidence; design documents link to specific checks where the result
informs a recommendation. Test procedures and long-lived behavior belong in
their topic documents, not in this log.

## How this record is used

| Record | Used by | Purpose |
| --- | --- | --- |
| Current verification snapshot and open gates | [`GOAL-invite-link.md`](../GOAL-invite-link.md) | Supports completion percentages and shows which live checks are still outstanding. |
| GitHub release-asset CORS check | [`world-authoring.md`](world-authoring.md) and [`world-network-design.md`](world-network-design.md) | Supports the recommendation not to use that browser fetch path without a verified CORS response. |
| Dated diagnostic and regression observations | Maintainers working on the linked topic docs | Preserve what the symptom or test actually established, including limits, without treating old runtime state as current. |

This is not generated telemetry and no build step consumes it. Its value is
traceability: it records the evidence behind goal status and specific
recommendations, while implementation guidance stays in the topic documents.

## Current verification snapshot — 2027-01-02

### Automated verification

- Focused browser checks passed for invite restoration, onboarding, streaming,
  portal handoff, CDN integrity and fallback, and connection diagnostics.
- `go test ./... -count=1` passed from the synced build tree with host network
  access, covering accountd, directoryd, world identity, and worldd. The worldd
  package and focused CDN inventory/sanitizer tests also passed.
- `node test/world-gateway-e2e.mjs` passed for invite restoration, authorized
  peer transfer, tamper rejection, provider recovery, hybrid CDN delivery and
  fallback, and WSS admission with resolver lookup. Its localhost ZeroTier
  fixture does not prove a direct cross-network browser route.
- `node test/world-cdn-static-origin.mjs` passed, including digest checks,
  CORS/cache headers, and six concurrent 512 KiB reads. This is a local-origin
  correctness check, not a public throughput or capacity measurement.
- On 2027-01-02, the provider exporter, CDN publisher, browser local-region
  connector, and focused worldd inventory/sanitizer checks passed with selected
  static-mesh LOD source aliases. The checks cover public delivery, hybrid
  signed-allowlist filtering, immutable hash resolution, and provider fallback
  behavior; they do not prove a large live export or higher-volume delivery.
- Mocked Google, Facebook, and Telegram client flows passed. No live provider
  sign-in has been verified.
- A full `npm test` run did not complete: a separately managed world package
  failed validation due to existing package state. This is separate from the
  focused invite checks.

### Live and browser checks

- Pi3 host-level checks verified the public Funnel and private ZeroTier route
  to the current world service. Health and signed node-record requests
  succeeded; unauthenticated manifest and asset requests returned 401. These
  are connectivity/admission-boundary checks, not browser invite evidence.
- A headless Chromium first visit through the public gateway reached `Ready`
  after selecting the required first-visit avatar option. In one run, 8 of 8
  selected immutable payloads came from the operator-hosted static origin.
  Another cold run received about 7.1 MB from worldd and 39 KB from the CDN;
  this shows that most startup bytes still came from worldd in that run.
  These same-host runs do not establish independent-network performance.
- Six simultaneous Pi3 reads of one 704,756-byte CDN object returned valid
  SHA-256 content, with individual durations of 27.7–39.5 seconds. This is a
  small sample showing correctness and modest observed throughput; it does not
  establish a service quota or general capacity.
- Flip7 was confirmed on the shared ElseMesh ZeroTier network, and a bounded
  device-side TCP handshake to the world's direct port succeeded. An attempt
  to inspect the invite in an isolated virtual display found no active virtual
  display and both built-in displays powered off. This turn did not start a
  display session because `--keep-active` cannot wake a sleeping device and
  the physical display must remain untouched. No scrcpy session remained.
  Flip7 browser admission and rendered gameplay remain unverified.
- At 12:23 UTC, Rethink on Flip7 reported its VPN active in DNS mode. Its
  current ZeroTier list contained ElseMesh and one other network, but not the
  expected `modest_henry` name; the other network was online on both Flip7 and
  Pi3 and advertised only a `/24` route. Flip7's Rethink `allowDefault` was
  enabled, but neither device received an IPv4 or IPv6 default route. A public
  IPv4 egress comparison showed Flip7 matching this host and differing from
  Pi3. No network membership or Rethink settings were changed. Pi3 still had
  IPv4 forwarding enabled and its postrouting SNAT rules present, so the
  available evidence points to a missing or different ZeroTier route/network
  configuration; it does not prove end-to-end forwarding. This does not
  satisfy the Modest Henry/Pi3 egress test and is separate from the pending
  invite and graphics checks.
- At 12:34 UTC, the previously documented Modest Henry network was re-enabled
  through the Rethink CLI on Flip7. It then reported online on both Flip7 and
  Pi3; its advertised IPv4 default route's next hop matched Pi3's address on
  that network, and Rethink had `allowDefault` enabled and the route installed.
  With proxies bypassed, Flip7's observed public IPv4 matched Pi3 and differed
  from this host. This verifies the separate network-egress requirement; it
  does not verify invite behavior or graphics. No link was used and no display
  was opened.
- On 2027-01-02, a fresh credential-free Funnel check returned 200 for health
  and the signed node record, 401 for unauthenticated manifest, asset, and
  account-profile requests, and 403 for the loopback-only path diagnostic.
  Provider configuration returned 200 for the ElseMesh Origin and 403 for an
  unrelated Origin. From Pi3, the signed private gateway route selected a
  ZeroTier interface; health returned 200 and unauthenticated manifest access
  returned 401. These are route and admission checks, not browser invite use.
- On 2027-01-02, an owner-selected region export completed against the live
  loopback provider. The staged publication matched the active signed
  manifest, provider revisions, and CDN base, and retained every previously
  published object. A newly added mesh LOD object fetched through the public
  Tailscale origin passed byte-length and SHA-256 checks and returned the
  expected ElseMesh CORS and one-year immutable-cache headers. The candidate
  receipt is kept separately from the active receipt; browser delivery through
  those new aliases and higher-volume performance remain unverified.
- At 2027-01-02 11:41 UTC, Pi3 independently fetched a newly published CDN
  object through Funnel and received HTTP 200, the expected byte length,
  ElseMesh CORS, and one-year immutable caching. From Pi3, unauthenticated
  manifest and asset requests still returned 401. This verifies public-origin
  reachability and the intended public-asset/admission boundary, not browser
  use of the candidate aliases.
- At 12:04 UTC, an isolated headless Chromium page loaded from
  `https://elsemesh.org` fetched one candidate mesh LOD through Funnel as a
  CORS response (`Response.type === "cors"`), received HTTP 200 and the
  expected 1,196 bytes, and verified the SHA-256 in Web Crypto. The browser
  also received `Cache-Control: public, max-age=31536000, immutable`. This
  proves browser CORS and integrity for the public object URL, but not that
  worldd's inactive candidate receipt has selected or advertised the alias.
- A fresh player-9 test ticket with a 24-hour expiry was issued on 2027-01-02
  with both the direct ZeroTier locator and public Funnel route. Its bearer URL
  was delivered to the user and is intentionally not stored in the repository.
  At 11:47 UTC, the invite store showed one active ticket and no active claim
  for player 9; device verification is pending.
- Pi3's remote test fixture still times out on its temporary ZeroTier gateway
  port, while the production locator check succeeds. The exact cause is
  unconfirmed; the fixture timeout is not evidence that the production route
  is broken.

### Open verification gates

- Flip7 invite admission and complete rendering over the direct ElseMesh
  ZeroTier route, using an isolated virtual display.
- A fresh Flip7 diagnostics report paired with worldd request traces to
  identify the earlier loading stall.
- Live Google, Facebook, and Telegram sign-in and identity-bound invite flows.
- Larger cold downloads and higher-volume delivery over independent networks,
  including the observed limits of the operator's selected static host.
- Flip7's Modest Henry default-route and public-egress check, separately from
  the direct ElseMesh visual test.

See the goal file for the full acceptance criteria and implementation
percentages. Current diagnostic fields and collection steps are documented in
[`browser-direct-webrtc.md`](browser-direct-webrtc.md); this page records what
was actually observed.

## Findings that drive current behavior

### Dynamic-region response error

The original response behind `Worldd returned an invalid dynamic region
response` was not captured, so its cause is unknown. A browser normalization
fix accepts valid chunked `200` and `304` responses when optional
`regionHeaders` is omitted; focused tests cover those shapes. That is
consistent with the symptom but does not prove it was the phone's response.
See [`browser-direct-webrtc.md`](browser-direct-webrtc.md) for the diagnostic
contract.

### Retry preserves the invite

A retry after the URL fragment had been sanitized once reloaded a clean URL and
lost the bearer ticket. Retry now restores the same ticket, and same-entry
reload keeps it in browser history state without putting it in the webpage
request. `test/world-launcher.mjs` covers retry, reload, and the embedded
locator. Live-device verification remains open. See
[`thruholds.md`](thruholds.md) for the route contract.

### Loading stall diagnostics

The earlier Flip7 report stopped at 16 of 123 startup assets, with one asset
in `installing` and no progress for about 74 seconds. That placed the stall
after region delivery but did not identify the pending operation or prove it
was the same session shown in the user's screenshot. Diagnostics now include
install checkpoints and correlated request IDs; the instrumented daemon was
installed on 2027-01-01. A fresh device report is still required. A separate
first-visit Chromium run stalled at `entry-selection` because the test profile
had no saved avatar choice; after choosing one, loading completed. That was a
test-harness wait, not evidence about the Flip7 asset-install stall.

### Peer-upload grant lifetime

An intermittent browser test found an upload grant could outlive admission.
The cause was `presence.update` reporting the shorter 120-second presence
refresh deadline as the content-capability expiry. worldd now reports the
actual capability expiry; presence cleanup remains independently timed. The
focused capability test and browser gateway E2E passed after the fix. See
[`peer-assisted-assets.md`](peer-assisted-assets.md#authorization-and-revocation).

### GitHub release assets lack browser CORS in the checked path

<a id="github-release-asset-cors-check"></a>

A read-only cross-origin `HEAD` check on 2026-12-24 followed a public GitHub
release-asset redirect and found no `Access-Control-Allow-Origin` header on
the final response. A sampled `raw.githubusercontent.com` path had the same
limitation. The asset body was not downloaded. These endpoints are not treated
as verified browser CDN origins; a CORS-enabled proxy would itself become the
asset host. See [`world-authoring.md`](world-authoring.md) and
[`world-network-design.md`](world-network-design.md) for hosting guidance.
