# Client deployment and domain

The client is deployed from the ElseMesh engine repository. The build uses the
current `main` revision and displays its eight-character source stamp. Check the
Actions run for success and compare the published stamp with the source HEAD.

## GitHub Pages

Client: https://elsemesh.org/

`.github/workflows/deploy.yml` deploys pushes to `main`; `elsemesh.org` is the
canonical browser origin. The direct `elsemesh.github.io` origin currently
returns 404, so use `elsemesh.org` in invites and `--allow-browser-origin`
settings. The root client's Vite build stamp comes from the checked-out source
revision.

The client entry point consumes a virtual `defaultWorldPackage` binding so the
engine entry does not import a particular world's source. The public GitHub
Pages build leaves this unset, so the root stays private and asks visitors for
an invite instead of loading world content without admission. For a local or
private preview only, set
`ELSEMESH_DEFAULT_WORLD_DIR=worlds/<world-directory>` in the build environment.
ElseMesh loads that repository's conventional `default-world-package.js` entry;
configuration names only the world repository directory. The world choice is
deployment configuration, and the engine does not name a particular world in
its source. Do not set this option for a public deployment, because the default
package would be accessible without an invite.

The GitHub Pages workflow also needs the non-secret Actions repository variable
`ELSEMESH_DEFAULT_WORLD_REPOSITORY` set to the selected world's `owner/repo`
value. It sparse-checks only the legacy public audio and model source folders
into `worlds/default` for the current client build; it does not check out the
world's manifests, runtime package, or provider. The `public/audio` and
`public/models/{debris,props,whale}` compatibility links target that neutral
checkout directory. This keeps the deploy configuration to a repository
pointer while the client remains invite-gated.

## Selected ThruHolds

### World route links and invitation-gated launches

**Share registered-player invite** creates an owner-pinned route for a
reachable provider. It requires the visitor to authenticate with an identity
already registered to a world player; it does not contain a bearer
ticket. The route format and lookup path are in the
[invitation wire contract](world-network-protocol.md#invitation-admission-and-launch-grants).
For invite-gated presence, `worldd --create-invite PLAYER_NUMBER` requires
`--invite-private-ipv4 <172.22-address>` and the same fixed `--p2p-port` as the
running daemon. It creates a versioned `i3-` ticket and prints an
`https://elsemesh.org/#invite=...` URL. Invites do not expire by default;
owners can set a finite bearer window of up to 24 hours with
`--invite-expires-in 24h`. Its 47-byte payload contains an 8-byte persistent
WorldID, required 4-byte private IPv4-plus-port locator, 16-bit
player number, 16-byte owner PeerID fingerprint, and 16-byte random secret,
plus a one-byte mode header. It contains neither a ZeroTier NodeID nor network
ID. The browser verifies the owner-signed provider record before sending the
secret. `worldd` stores only its SHA-256 verifier, player number, expiry,
revocation state, and optional bound account identity. The resolver looks up
the persistent WorldID and returns current signed provider records; it does
not redeem tickets or carry world data.

To issue a fresh URL for a player whose old unclaimed bearer link was lost or
needs replacement, add `--replace-invite` to the same `--create-invite`
command. `worldd` revokes active unclaimed links for that player atomically
with the new ticket; already claimed invites and other players' links remain
unchanged. To revoke one ticket whether it is unclaimed or claimed, pass its
ticket on stdin to `worldd --revoke-invite`:

```sh
read -r -s -p 'Invite ticket: ' invite_ticket; printf '\n';
printf '%s\n' "$invite_ticket" | worldd --world-profile <profile> --revoke-invite
unset invite_ticket
```

This revokes that ticket's future admissions. A content capability already
issued to a live session remains bounded by its own 24-hour maximum lifetime;
restarting `worldd` also clears its in-memory sessions. Revoking a ticket does
not revoke an independently registered provider or ZeroTier identity; use the
identity revocation controls for that.

For a known invitee, an owner can pre-register one or more provider identifiers
for a world-local player, then share an identity-required route from **Share
world invite**. For example:

```sh
worldd --world-profile <profile> \
  --register-provider-identifier google/email \
  --visitor-player-number <number> \
  --visitor-expires-in 24h
```

Enter the identifier value on stdin. `worldd` normalizes it, hashes it with
the persistent WorldID, and stores only that hash. The entered value does not
prove account control; access is granted only when `accountd` verifies a
provider login and returns a matching world-scoped claim. The registration
window defaults to 24 hours; after the first successful claim, the association
remains until the owner revokes it with `--revoke-provider-identifier`. The
identity-required route contains neither a player number nor a bearer secret;
`worldd` selects the player's number from the verified match. Do not put raw
emails, phone numbers, or profile URLs in shell arguments or logs. See
[visitor identity administration](visitor-identity-and-world-state.md#owner-player-and-invitation-administration)
for supported provider identifier types and current administrative limits.

To register several known identifiers for one player atomically, pass a JSON
array to `--register-provider-identifiers` on stdin:

```json
[
  { "type": "google/email", "value": "<Google email>" },
  { "type": "telegram/username", "value": "<Telegram username>" }
]
```

```sh
worldd --world-profile <profile> \
  --register-provider-identifiers \
  --visitor-player-number <number> \
  < /path/to/0600-provider-identifiers.json
```

The file must be mode `0600` and should be removed after registration. The
batch accepts up to 16 identifiers and writes nothing if any entry is invalid,
duplicates another normalized identity, or conflicts with another player.
Only WorldID-scoped hashes are persisted.

For browser-based administration of a world account subject, an owner can
issue a short-lived `world.players.manage` grant for the administrator's
account-key fingerprint. In the connected world's Account panel, that
administrator can register or revoke a player's copied world sign-in ID.
This changes only the world-local identity-to-player mapping; it does not
create an invite or admit the player by itself. Provider identifiers can
still be registered directly with the local CLI. The signed grant and fresh
owner revocation-state requirements are documented in
[account roles](account-roles.md#registered-player-identity-management).

Provider account binding requires the host to enable `accountd` and `worldd` to
point to its loopback or configured HTTPS listener. The browser always sends
account requests to the connected world's secure gateway; `worldd` proxies
them to the selected account service. `accountd` returns the public provider
client IDs for that world, so no provider ID or account endpoint needs to be
compiled into the shared client. The client offers sign-in after the world connection is available, so a failed account
service does not prevent guest entry. If visitors bind while the ticket is
valid, that account can continue using the same code after expiry. Google,
Facebook, and Telegram sign-in are implemented in source. Provider client IDs
are served by each configured `accountd`; the Meta app used by the ElseMesh
account service remains limited to app roles while in Development, pending
business verification. When environment variables are unset, `accountd` reads its
Facebook app secret from `~/.config/elsemesh/accountd/FACEBOOK_APP_SECRET` and
its Telegram client secret from
`~/.config/elsemesh/accountd/TELEGRAM_CLIENT_SECRET`. The Telegram file must
contain the OIDC Client Secret shown in BotFather's Login Widget settings, not
the separate Bot API token issued when the bot was created. These are value-only
files (no variable name or quotes), mode `0600`, under directories mode `0700`.
Explicit `ELSEMESH_*_SECRET` environment variables take precedence. Configure
the Telegram OIDC client ID as `ELSEMESH_TELEGRAM_CLIENT_ID` in the selected
world's `accountd` environment. `accountd` returns provider client IDs through
its public `/api/provider-config` route, and `worldd` proxies that route to the
connected browser; do not put world-specific IDs in `public/elsemesh-config.js`.
In BotFather, open the bot's **Login Widget** and add these two Allowed URLs
exactly:

- `https://elsemesh.org`
- `https://elsemesh.org/api/auth/telegram/callback`

The second URL is the OIDC redirect URI and is served by the deployed callback
Worker. This flow uses Login Widget's Allowed URLs; the legacy `/setdomain`
setting and bot group/privacy settings are not required. The OIDC flow requests
`openid profile phone` so `accountd` can match a pre-registered phone only when
Telegram returns it with `phone_number_verified: true`; Telegram may ask the
visitor to share their number. No messaging or group permissions are needed.
Use the Login Widget's Client ID and Client Secret, not the Bot API token.
Current `worldd` source associates authenticated ZeroTier NodeIDs only
with accepted libzt TCP sockets; UDP/WebRTC paths do not receive this identity
metadata. The bearer ticket is in the URL fragment, so the static-site request
does not send it to the website host or CDN. The client removes the fragment
from browser history after parsing it, and link-preview GETs do not redeem it.
`accountd` remains a separate process; `worldd` does not embed it. One centrally
managed instance can serve multiple worlds. For a colocated deployment, the
[`elsemesh-worldd-accountd.service`](../deploy/systemd/elsemesh-worldd-accountd.service.example)
uses the service supervisor's optional `--accountd` mode to launch accountd as
a separate child process, wait for `/healthz` before starting `worldd`, and
restart the service group if accountd exits. Configure at least one provider
and the exact allowed origin in a protected environment file; see
[`accountd.env.example`](../deploy/systemd/accountd.env.example). Install that
file so the service account can read it (for example, mode `0640` owned by
`root:elsemesh`). Provider client IDs are public identifiers. Keep
`ELSEMESH_FACEBOOK_APP_SECRET` and `ELSEMESH_TELEGRAM_CLIENT_SECRET` private
in that file; accountd uses them only for server-side provider verification
and token exchange. Telegram's registered redirect URI is
`https://elsemesh.org/api/auth/telegram/callback`; the callback Worker relays
the short-lived code to the browser, which submits it to the selected world's
accountd. The
supervisor passes a loopback accountd URL to `worldd`, which proxies only the
browser-facing account API paths through its own HTTPS gateway. The browser
derives the endpoint from the connected world's HTTPS/WSS gateway, so it does
not need a host-specific URL in the static site. When a visitor submits an
account session for invite binding, `worldd` checks it against accountd with a
four-second timeout and
reports service unavailability separately from an invalid or expired session.
Account-service failure does not disable guest visits or unexpired bearer
tickets.

For ordinary visitors, a stable HTTPS/WSS gateway hostname is simplest,
commonly through a named reverse tunnel whose client connects outbound from the
owner's network. The tunnel carries the HTTPS/WSS signaling connection; WebRTC
carries world data directly between browser and `worldd` when ICE succeeds.
The [WebRTC POC](browser-webrtc-pi3-poc.md) records the verified path and its
limits.

A Cloudflare Quick Tunnel's process must be supervised for the full period
that its invite is expected to work. The example
[`elsemesh-worldd-quick-tunnel.service`](../deploy/systemd/elsemesh-worldd-quick-tunnel.service.example)
starts `cloudflared` first, passes its generated HTTPS origin to `worldd`, and
stops/restarts both together if either exits. A restart can produce a different
hostname; `worldd` then republishes its signed provider record under the same
WorldID, so the invite's directory lookup can find the current gateway. Links
that already resolved the previous hostname may need to retry discovery. This
supervision does not provide an uptime guarantee: Quick Tunnels are temporary
testing endpoints, and Cloudflare documents that they have no uptime
guarantee. On 2026-12-06, the service-managed tunnel's current hostname and
provider record returned HTTP 200 from `pi3`; a request to the superseded
hostname returned error 1033. That was a reachability check of the then-current
HostID-indexed resolver path, not 24-hour availability or the WebRTC data path.
The current invite ticket uses WorldID lookup. Do not rely on a
Quick Tunnel as the sole route for an invite until independent visitors can
reach it reliably throughout the invite window. Use a stable named tunnel for
deployments that need a fixed hostname. Keep the resolver and gateway service
available for as long as the invite is intended to work. `worldd` publishes
its signed provider data at startup, when that data changes, and every 29 days; the
resolver removes entries that have not been updated in 30 days. A stable tunnel
hostname hides changes to the owner's public IP, so those do not require a
resolver write. The invite's ticket expiry and any host-grant expiry remain
independent from the provider locator.

All hosted worlds require invite or verified portal admission. `worldd`
requires an invite content capability before returning a manifest or asset,
and requires recognized
identity before admitting gameplay presence. A plain world URL or a route
record cannot unlock content. Signed portal admission is implemented in source:
the destination verifies the source-session grant, reciprocal route, owner pin,
and fresh browser-key proof before admitting the visitor. Production handoff
verification remains outstanding, so portal views and crossings still need
live end-to-end verification. See the [wire contract](world-network-protocol.md#invitation-admission-and-launch-grants)
and [trusted-neighbor identity introduction](world-network-protocol.md#trusted-neighbor-identity-introduction).

GitHub Pages serves the app files; it does not resolve a changing world
address. The configured HTTPS resolver looks up the ticket's stable WorldID
and returns current signed provider records only. Worlds may publish
invite-only route records for WorldID invite resolution even when public discovery is off,
but only after the first invite is created. `worldd` persists that registration
state and refreshes the route before its 30-day resolver expiry. A running
daemon publishes within about one second of invite creation; an offline daemon
publishes when it next starts. The deployed Worker accepts invite-only route
records for exact WorldID lookup and omits them from broader ZeroTier NodeID
discovery; live lookup verified that behavior. The lookup does not return the
manifest, and `worldd` still gates all world content on admission. For ordinary browser visitors, use a
stable HTTPS/WSS tunnel hostname to carry signaling to the owner-side gateway;
the tunnel client connects outward, so the owner need not open an incoming
router port. After signaling, WebRTC carries world data directly to `worldd`
when ICE succeeds. The [WebRTC POC](browser-webrtc-pi3-poc.md) documents this
path and its limits. A visitor's device does not need ZeroTier for that public
route. The invite's direct ZeroTier gateway is attempted first when the
visitor is already on the shared network, but the web page cannot create that
membership.
The resolver performs lookup/signaling only; see
[gateway resilience](gateway-resilience.md#optional-cloudflare-resolver).

On 2026-11-18, `https://elsemesh.org/?invite=codex-test` returned the ElseMesh
Pages app directly with HTTP 200 and no `Location` redirect. The custom domain
is currently serving the Pages site, so this URL form reaches the client
without redirect query-string handling. If deployment later changes to an
HTTP redirect to another origin, configure it to preserve the complete query
string and verify the final app receives `invite` unchanged.

An invite ticket has no expiry by default. Owners may choose an expiry of up
to 24 hours with `--invite-expires-in`; tickets may also be revoked. Every
hosted world rejects manifest, package, region and presence requests unless the browser presents a valid bearer ticket or a
previously bound identity. After expiry, a browser key permits silent return
only if it was linked to a verified account identity on the claim; the key
cannot make an otherwise anonymous bearer claim persistent. If that key is
lost, the visitor can sign in with the provider identity already bound to the
claim and register a replacement key. An authenticated NodeID from an accepted
ZeroTier TCP socket can also be associated with the admitted player; do not
infer visitor identity from an arbitrary IP address. Keep provider credentials
and reusable account tokens out of invite URLs. World operators may choose
private, hybrid, or public static asset delivery in the world source; published
CDN assets are public by design, while admission and live play remain gated.
See
[visitor identity and world-local state](visitor-identity-and-world-state.md)
for the broader identity and admission model.

The static client accepts `worldId`, `nodeId`, `gateway` and `directory` query
arguments. For example (replace the placeholder with an actual world gateway):

```text
https://elsemesh.org/?worldId=elsemesh%3Aexample-island&gateway=https%3A%2F%2Fworld-host.example
```

Pages hosts the renderer, not `worldd` or discovery. A hosted-world invite needs a
reachable HTTPS/WSS gateway with the appropriate browser origin configuration.
The development backend binds to dynamically assigned loopback ports and is
not accessible from a phone or from an HTTPS Pages client. Use the local links in
[Testing two worlds](testing-two-worlds.md) for development.
`?example=1` explicitly selects the complete offline procedural island.
Use **Share registered-player invite** in the World panel to construct a
hosted route for an identity already registered to a player.
Browser home/visit preferences are origin-local. Preferences saved on the old
`elsemesh.github.io` origin do not transfer to `elsemesh.org`.

### Personal home world and ZeroTier identity

A bare visit to `https://elsemesh.org/` starts the built-in Example Island.
Invite and portal links open their selected world directly, and `?example=1`
selects the built-in island explicitly. The current app does not show a world
picker or a **Set as home** control. A validated home route, if already stored
in the browser profile, is local to that browser and Pages origin rather than
a server-side account setting.

The `nodeId` query argument is a **libp2p PeerID**, not a ZeroTier node ID.
ZeroTier's stable 10-hex node ID identifies the daemon's overlay identity; it
is not a browser-routable address and the browser does not join the ZeroTier
network. A world invite needs a stable `worldId` and a reachable HTTPS/WSS
`gateway`. The gateway or owner daemon can use its embedded libzt connection
to reach the persistent ZeroTier node and serve that world. GitHub Pages only
serves the client files, so this requires a separately running gateway/daemon
and a public route to its HTTPS/WSS endpoint. The host has no persistent
gateway; a temporary unlisted direct-test gateway was active during the
2026-10-11 check. See [the gateway preflight](relay-deployment.md#current-host-deployment-preflight-2026-10-11).

An invite may contain multiple repeated `nodeId`/`gateway` pairs, in matching
order, so the browser can try the desktop, phone, and a trusted replica
independently. Every pair must refer to a provider authorized by the same
signed ThruHold manifest. The client supports up to eight candidates and
validates the signed manifest after connecting. Example format and current
implementation limits are in [gateway resilience](gateway-resilience.md).

For a browser-hosted personal world, the owner must start **Host a world from
this browser** and keep that session connected to the gateway. It is not a
persistent substitute for the owner's `worldd`; visitors lose access when
the host tab disconnects. Once a reachable invite exists, setting it as the
browser's home makes it the default for that browser.

## Custom domains

`elsemesh.org` is served by GitHub Pages. `elsemesh.com` redirects over HTTPS
to `elsemesh.org`, preserving the request path and query string. Both zones
are active on Cloudflare; the `.com` zone retains its previous Namecheap
forwarding MX and SPF records. Current DNS configuration and verification
evidence are maintained in [gateway resilience](gateway-resilience.md#public-gateway-setup-still-required).

The resolver is live, but its read-only lookup for
`elsemesh:example-island` returned an empty provider list. Do not infer that a
world is discoverable merely because the client and resolver are deployed.
The private direct gateway invite used for the current test is intentionally
not written here or published through the resolver.

GitHub Pages serves the static client only. It does not serve `/api/lookup` or
`/gateway`; world access requires a separate gateway/daemon. See the live
gateway evidence and limitations in [gateway resilience](gateway-resilience.md)
and the deployment procedures below.

Reference: [GitHub custom-domain documentation](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site).
