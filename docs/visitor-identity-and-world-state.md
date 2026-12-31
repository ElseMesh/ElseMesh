# Visitor identity and world-local state

This is ElseMesh's **intended product model**, not a claim that all of its
capabilities are implemented. See [player presence](player-presence.md),
[network protocol](world-network-protocol.md) and
[network design](world-network-design.md) for current behavior and gaps.

## Independent world authority

Every ThruHold has an independently operated authority. Its owner decides who
may enter, how visitor presence is represented, which avatars and vehicles are
accepted, what content is moderated, and what world-local gameplay state is
stored. Worlds may define their own scores, inventory, progression, rules and
other per-visitor data, with no requirement that their semantics match those
of any other world.

## Owner player and invitation administration

**Roadmap — 45% done — World owner player and invitation administration.**
The current MVP supports pre-registering a provider identifier for a numeric
world-local player, revoking that registration, and sharing an owner-pinned
identity-required link. The app does not put a player number, bearer secret, or
provider identity in that link. Admission succeeds only after `accountd`
validates a provider login and `worldd` matches one of the returned,
world-scoped identifier hashes to a registered player.

For example, run:

```sh
worldd --world-profile <profile> \
  --register-provider-identifier google/email \
  --visitor-player-number <number> \
  --visitor-expires-in 24h
```

Then enter the identifier value on stdin. The command accepts these
provider/kind pairs: `google/email`, `google/sub`, `facebook/id`,
`facebook/url`, `telegram/sub`, `telegram/username`, and `telegram/phone`.
`worldd` normalizes the value, hashes it with the world's persistent WorldID,
and stores only the hash. It does not treat the supplied value as proof of
account control; the provider must return the corresponding verified claim at
sign-in. Google email matching requires Google's `email_verified` claim.
Facebook's stable app-scoped ID is available with the configured
`public_profile` permission. The current browser asks only for `public_profile`,
so Facebook profile-URL registrations do not match in this flow; that would
require a separately approved `user_link` claim. Telegram username and phone matches require those
claims to be present in the validated OIDC ID token, with the phone marked
verified. The provider account subject remains available as a stable fallback.
Do not pass raw email addresses or other personal identifiers in command-line
arguments or logs; the registration and revocation commands read values from
stdin. Registration expires after 24 hours by default, and owners can choose a
different positive window with `--visitor-expires-in`. After the first
successful identity claim, the world-local association persists until revoked.

To issue the matching link, enter the world in the app and choose **Share
world invite**. The resulting route requires a registered provider identity,
pins the intended owner's PeerID, and contains no player number or bearer
ticket. An owner may register multiple provider identifiers for the same
player so visitors can use any identity they control.

The following larger administration features remain planned: a private owner
web interface; stable opaque player records with list/show/edit operations;
per-invite provider allowlists and expiry controls; invite listing and
revocation; machine-readable command output; and validated export/import for
backup. The current storage is a world-local JSON file rather than the
transactional database proposed for that fuller management interface. Any
future owner web interface must bind to loopback by default, remain separate
from the public visitor gateway, and require owner authentication even when
reached through ZeroTier. Private-network reachability alone is not proof of
owner identity. Sequential player numbers remain routing data, not admission
credentials.

The fuller intended command shape remains:

```text
worldd player list
worldd player create --display-name "Alex"
worldd player show <player-id>
worldd player set <player-id> --display-name "Alex"
worldd player auth list <player-id>
worldd invite create --player <player-id> --provider google --provider telegram --expires-in 24h
worldd invite list --player <player-id>
worldd invite revoke <invite-id>
```

An invite may create its pending player record in one operation when a named
record is unnecessary. Owners should be able to see which providers the invite
allows and its expiry before sharing it. The commands in the example above are
design targets; only provider-identifier registration/revocation and the
identity-required **Share registered-player invite** route are currently implemented.

ElseMesh connects these independently authored experiences into one traversable
world network. A visitor can carry a verifiable identity between worlds, but
does not carry the source world's gameplay rules or avatar selection as
authority. At the portal boundary the destination evaluates admission and
chooses the movement, interaction, simulation, and avatar-presentation rules
that apply after arrival. A destination may accept, map, or replace incoming
presentation according to its own authored policy; the owner/server enforces
that decision. A world-local choice may link appearance to permissions or
other local state, and that relationship remains explicit server-side state
rather than an inference from visible clothing.

A world does not need to agree with another world about which world a player
is currently "in". ElseMesh does not require globally exclusive membership,
a distributed source/destination portal commit, signed departure receipts or
a durable cross-world membership ledger. The current basic presence protocol accepts client-reported pose and
appearance; this is **not a constraint on world authority**. Each owner may
choose client-predicted physics, server-authoritative simulation, movement
and collision verification, anti-cheat, or a hybrid appropriate to its
gameplay. The `worldd` daemon must support extensible owner-controlled
simulation, state validation and correction contracts. These richer
capabilities are architectural requirements, not claims that today's
basic presence messages implement them.

## Portal and invitation arrivals

A visitor can enter a world in either of two ways:

- **Portal:** Discover and verify the destination, prepare the required scene,
  map the visitor's pose through the portal frames and request destination
  admission. Viewing through a portal does not create destination presence.
- **Invitation code:** Redeem an owner-authorized invitation through the
  intended admission service, then enter at the destination's chosen spawn.
  An ordinary world-share URL is not necessarily a redeemed invitation code.

Both routes are subject to the destination owner's access, visitor-capacity,
avatar and vehicle acceptability, complexity budgets and moderation rules. A
destination may permit entry through a portal without an invitation, or may
require invitation authorization even for portal visitors. A portal link is
never a way around an invitation-gated world's access policy. Another world's
admission decision does not bind the destination owner.

Portal-only admission uses an owner-signed, short-lived introduction from the
active source presence. The grant binds the destination world, both reciprocal
portal routes, the visitor's browser-key fingerprint, and a one-use nonce. The
destination accepts it only when its signed return route pins the source
owner's PeerID, then requires a fresh proof from the same browser key before
serving the destination manifest or package. Each world's owner remains
responsible for authoring the reciprocal route and pin. The browser does not
send source account subjects or provider tokens to the destination.

## Departure and session expiry

On a successful crossing, the client begins a new destination presence
session and stops publishing to the source. It should send an explicit source
leave where possible. If the leave is lost, the source expires the stale
session after a period without accepted presence updates; it need not ask the
destination whether the visitor arrived. A brief stale avatar or overlapping
connections can be acceptable, according to each world's own session rules.

**Two-stage inactivity lifecycle:** After **10 seconds** without an
accepted client presence update, an avatar becomes a transparent,
non-collidable **ghost**; other visitors can walk through it and it cannot
block admission/spawn occupancy. The owner retains its presence record until
**120 seconds** of silence, when it is removed. An accepted update from
the same session before expiry restores ordinary visible presence; an
explicit `presence.leave` removes it immediately. An unexpected connection
drop must not count as an intentional leave.

The authority measures time since the last accepted update; ghost state is
authoritative presentation/collision metadata, not a client-supplied claim.
A shorter timeout based on proximity to a portal is not part of this
baseline and mere proximity never proves departure. World-specific physics
may be stronger than the basic client-reported pose model, but ghosts must
remain nonblocking under those rules.

A failed destination admission may leave the visitor in the source or cause
the client to reconnect and retry. Freezing the source membership while
waiting for a remote signed commit is not a baseline requirement.

## Recognizing returning visitors

A visitor should ideally have a stable, **verifiable** identifier, such as a
public key accompanied by proof of possession, that can be recognized on a
later visit. This identifier is separate from ephemeral presence/session IDs,
world-owner identities, invitation codes and optional account login.

A world may associate its own scores, inventory, progression, permissions or
other saved records with that visitor identifier. When the visitor returns,
the world can restore **its own records**, regardless of which other worlds
were visited in the meantime. Each world chooses whether to save data and
whether concurrent sessions for the same identity are allowed. A claimed
unverified identifier must not be sufficient to retrieve private state.

Invite claims can link a non-extractable Ed25519 browser key held in IndexedDB
to a verified, world-scoped account identity. Before admission, the browser
signs a fresh world-scoped challenge; `worldd` stores the key fingerprint with
the claim. Proof of a key by itself cannot make an unlinked bearer claim
persistent. After the verified account is linked, a matching key permits
silent reuse after an optional bearer expiry without repeating provider
sign-in. Tickets have no expiry by default and remain usable until revoked or
linked. If the browser key is lost, signing in with the provider identity
already bound to the claim allows `worldd` to replace the fingerprint. A claim
with no verified account binding becomes unusable when its bearer ticket
expires or is revoked and cannot be recovered by its browser key alone. This
does not yet create a stable player profile or persist gameplay state across
sessions. A visitor admitted by a
valid invite or verified portal may remain a guest without linking an external
account; a bare world URL does not grant guest access.

Every hosted world requires invite or verified portal admission. `worldd`
requires a valid invite content capability before returning the signed
manifest, package chunks, role state, dynamic regions, or presence. Each
content capability lasts at most 24 hours. When a ticket has an explicit
expiry, its bearer-issued content capabilities, including those attached to
an active presence, are clamped to that deadline; presence refreshes cannot
extend bearer access. For a non-expiring ticket, the browser can re-admit
using that ticket when its capability expires. Linking a verified identity
immediately revokes bearer-only capabilities. After ticket expiry, `worldd` requires the
account identity already bound to the claim, or a fresh browser-key proof
whose fingerprint was linked to that verified identity. Invite clients use
`worldd` for private package bytes. Hybrid and public content-delivery modes
may serve selected or all static asset bytes through a public CDN without an
invite; this does not authorize the manifest, player identity, dynamic regions,
or live play. World operators consent to public distribution for any asset
they select for CDN publication.

## Facebook, Google, and Telegram visitor authentication

Visitors must be able to authenticate an ElseMesh account by signing in with
Facebook, Google, or Telegram. The external provider verifies control of its
account. ElseMesh maps the provider's issuer-scoped stable subject to the
user-held ElseMesh account key. Email is not a durable account identifier, but
a verified email claim may match an exact world-admin registration. The
browser proves possession of that key and receives a
short-lived account session from `accountd`. For invite admission, the browser
sends that session token to `worldd`, which asks `accountd` over loopback for a
world-scoped visitor identity. The current invite flow does not use a signed
visitor assertion. Provider sign-in does not grant world access by itself: the
world owner still applies invitations, visitor limits, bans and other signed
admission rules.

IP addresses are transport locators, not account identities. This includes
`localhost` and a ZeroTier virtual IP: addresses can be shared, reassigned,
proxied or changed, so `worldd` must not infer that an IP belongs to a Facebook,
Google, or Telegram account or use an IP match to link a person to a world
owner. A ZeroTier Host ID (NodeID) identifies its authenticated ZeroTier node;
it does not by itself link to a Facebook, Google, Telegram, or ElseMesh
account. Do not infer it from the source IP. Linking it to another account
identity is a separate explicit account-linking operation. A local world owner
likewise authenticates as an account or owner key, not by being `localhost`.

Invite- or verified-portal-admitted guest access does not require an external
account. `accountd` verifies Google ID tokens and Facebook access tokens. The
Facebook browser flow uses Meta's JavaScript SDK popup and submits its user
access token to `POST /api/session/facebook`; accountd inspects it through
Graph API `/debug_token`, verifies the app ID, validity and expiry, then uses
only the stable app-scoped user ID. Raw provider subjects and tokens are not
stored. Provider identities can be linked to one ElseMesh account by proving
the same browser-held Ed25519 key. Account sessions remain in memory and are
never stored in the invite URL. In the current deployment, the browser sends
provider responses to the world's HTTPS gateway; `worldd` reverse-proxies
those account API requests to the colocated `accountd` process. `worldd`
therefore handles the request contents and is part of the trusted sign-in
boundary, even though `accountd` performs provider verification and stores the
account mapping. After sign-in, the browser sends its short-lived account
session token to `worldd` during invite admission; `worldd` asks `accountd`
over loopback for the world-scoped identity. The process split is a current
deployment choice, not a requirement of the browser flow.

**Roadmap — 80% done — public sign-in providers:** Google ID-token
verification, Facebook JavaScript popup plus server-side token inspection,
and Telegram OIDC Authorization Code with PKCE are implemented in source with
browser controls. All three public client IDs and the server-side provider
credentials are configured for the supervised friend-invite gateway. The
Google client is published in Production with branding review pending. The
Meta app is configured but remains in Development pending business
verification, which limits Facebook sign-in to app roles. The Telegram OIDC
client and callback relay are configured. The accountd health and Telegram
sign-in start endpoint were verified, but a full provider callback and
browser-to-world sign-in has not yet been verified for any provider. A world
host must enable accountd. The Facebook endpoint is
`POST /api/session/facebook` with `accessToken`, `challengeId`, `publicKey`
and `proof`; accountd inspects the token through Graph API `/debug_token` and
uses only the verified app-scoped user ID. See [Meta's debug-token
endpoint](https://developers.facebook.com/docs/graph-api/reference/debug_token)
and [Facebook Login for JavaScript](https://developers.facebook.com/docs/reference/javascript/FB.login/).

Telegram uses `POST /api/auth/telegram/start` and
`POST /api/auth/telegram/callback` on the selected world's accountd. The
browser redirects its popup to Telegram; the registered redirect URI is
`https://elsemesh.org/api/auth/telegram/callback`. A stateless Cloudflare
Worker at that URL relays the one-time authorization code and state to the
same-origin opener with `postMessage`. The browser submits them to its selected
accountd, which performs the secret-bearing token exchange and signature/claim
verification. This keeps world player records world-local; the callback
Worker carries no provider secret or session. The Worker is deployed at the
registered callback route and verified through Cloudflare's edge. The Telegram
OIDC client and protected secret file are configured for the local supervised
accountd service. The browser-to-Worker-to-accountd callback and final sign-in
still need an end-to-end test. See [Telegram Login](https://core.telegram.org/telegram-login).

## Provider choice and identity when crossing worlds

World owners should be able to choose either **Bring your own provider app** or
**ElseMesh sign-in**. In the first mode, the owner configures provider IDs and
private credentials in that world's account service; the service verifies the
login and the owner keeps the player database and admission policy locally. In
the second mode, an ElseMesh-hosted identity service verifies sign-ins using
the ElseMesh provider applications, while each world still keeps its own
player records and decides whether that identity may enter. The provider
secrets now on one host must stay server-side; making this option available to
remote world owners requires a hosted ElseMesh verification service, not
copying those secret files into each world installation.

**Roadmap — 25% done — selectable provider ownership and cross-world identity:**
each world's `accountd` can report its configured public provider IDs, and the
browser selects sign-in controls from the connected world through `worldd`'s
account proxy. Owners can configure their own provider credentials in their
account service. A shared ElseMesh identity service and portable credential
trusted by other worlds are not yet deployed. A shared ElseMesh identity
service can issue a short-lived, signed identity credential, bound to proof
from the browser key that was linked after verified sign-in. A destination
world verifies the credential using a configured ElseMesh public trust key,
checks its lifetime and audience, and then applies its own player mapping and
admission policy. It must not receive the provider token, the account session
token for another world, or the user's private browser key. The browser key
alone is not identity proof: the destination requires both a valid signed
credential and fresh proof from its linked key.

For worlds using their own provider apps, identities are local to that
provider configuration unless worlds explicitly trust an issuer. On a portal
crossing, the existing source-world handoff can prove that the same linked
browser key was admitted through a particular portal. It does not by itself
prove to the destination that Google, Facebook, or Telegram authenticated the
visitor. The destination can accept that handoff under its own portal policy,
or ask the visitor to authenticate with a provider it recognizes. A
cryptographically signed credential can avoid that second sign-in only when
the destination trusts the credential's issuer; signature validation prevents
forgery by strangers but does not make an untrusted issuer authoritative.
With a shared ElseMesh verifier, this would mean publishing its verification
key and configuring the destination to trust that issuer. With a world-owned
provider app, it would mean an explicit trust relationship with that world's
issuer. In either case, the destination still applies its own player mapping
and access policy.

Do not pass provider ID tokens or access tokens between worlds. OIDC ID tokens
are issued for a client audience, and OIDC permits pairwise subject identifiers
that differ between clients. A world must validate the token for its own
registered client, or accept a separate credential from an issuer it trusts.
See [OpenID Connect Core, ID Token validation and subject identifiers](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation).

## ZeroTier sign-in and player association

When `worldd` is configured for ZeroTier, its ztlib network transport is
enabled by default. This identifies the server node; it does not authenticate
the visitor. For direct access to a ZeroTier IP, the visitor's device must
also join and be authorized on that same network with its own ZeroTier
identity. A browser then reaches the managed IP through the device's ZeroTier
network interface.

The current libzt port-source statistics map an observed physical UDP
address-and-port pair to an authenticated remote NodeID. They do not map the
inner ZeroTier source address returned to `worldd` by the WebRTC packet socket
to that NodeID. This is separate from TCP: accepted libzt TCP sockets expose
the authenticated NodeID through `zts_getpeerinfo()`. UDP/WebRTC application
sessions still have no equivalent per-connection identity propagation. Never
treat an arbitrary source IP, a client-supplied NodeID,
the `172.22.0.0/16` address, or the server's own NodeID as visitor identity.
See the TCP binding implementation and remaining UDP limitation in
[`world-network-design.md`](world-network-design.md#zero-tier-visitor-identity).

**Automatic ZeroTier player association — design: 50%; implementation: 60%.**
For accepted ZeroTier TCP sockets, the libzt fork's `zts_getpeerinfo()` API
supplies the authenticated remote NodeID, which `worldd` hashes with the
WorldID and binds to the admitted player without visitor action. This is
covered by focused tests and the default `worldd` build, but browser reachability
and a live invite remain unverified. A remote pi3 client did reach the current
worldd private TCP health endpoint over ZeroTier when its existing overlay
interface was temporarily enabled; this did not exercise invite admission or
confirm NodeID binding. Association for UDP/WebRTC ingress remains
unimplemented. Recommend that visitors
also link a persistent account identity such as Google, Facebook, or Telegram
for recovery from another ZeroTier node or device. NodeID-only recovery works
only while they control the same ZeroTier node; losing or changing it without
another linked identity can lock them out after the invite's optional expiry.
Any provider identity must be added to the same player record without replacing
or weakening the ZeroTier association. A visitor connecting without ZeroTier
uses the bearer invite until its optional expiry, revocation, or linkage to a
verified identity, whichever happens first.

Browser-side ztlib/WebAssembly is not a delivery requirement. Browsers do not
provide raw UDP sockets, so such a port would need another network adapter and
would add implementation and performance risk. Only investigate it if a
measured use case requires joining ZeroTier from inside the browser. The
supported baseline is ordinary HTTPS/WSS to a signed public provider route;
an already-connected device may additionally use its operating-system
ZeroTier route without embedding the ZeroTier stack in the browser.

This ZeroTier player association does not automatically link Facebook, Google,
Telegram, or an ElseMesh account; those identities require their own verified
sign-in. Do not expose another user's identity secret or ZeroTier
control-plane credentials to browser code. `worldd` can pre-register multiple
verified provider-claim hashes for the same world-local player and match the
claims returned by `accountd`. It also binds an authenticated ZeroTier NodeID
received on an accepted libzt TCP socket to that player. The TCP association
is covered by focused admission and listener tests and the default `worldd`
build, but a live invite over an authenticated ZeroTier TCP connection
has not yet been verified. UDP/WebRTC connections still do not carry
authenticated visitor NodeID metadata. Full visitor recovery UX and
owner-facing registration/revocation UI remain unfinished. **General player
binding: 65% done.**

## Multiple sign-in methods for one visitor

The user's ElseMesh account key is the canonical account identity. A user may
link several independently verified external identities to that account,
including multiple Google accounts plus Facebook and Telegram accounts.
Linking a new method requires proof of control of that provider identity and
authorization from the existing account key; matching email addresses,
display names, IP addresses, or ZeroTier addresses never merge accounts. Each
provider identity is keyed by its issuer and stable provider subject. The target account broker must support
linking, unlinking, revocation, recovery, and key rotation without treating any
provider as the owner of the ElseMesh account. A display name such as `loz` is a
world-local label, not an identity.

In the current browser flow, provider requests pass through the selected
world's HTTPS gateway: `worldd` reverse-proxies them to `accountd` and can see
their request and response contents, including the short-lived account
session. The world host is therefore trusted with those values; gateway and
account-service logs must not record provider tokens, authorization codes or
session tokens. `accountd` performs provider verification, and the invite path
returns only a world-scoped account identity to `worldd` after validating the
short-lived account session. Neighboring worlds never receive provider
tokens, raw provider subjects, or another world's account session.

For cross-world identity, the planned shared verifier can issue a short-lived
signed credential that names the trusted issuer, destination audience,
verified account identity and permitted authentication assurance. It must be
bound to a browser key already linked after verified sign-in; the destination
requires a fresh proof from that key. The credential replaces neither the
destination's admission policy nor its local player mapping. This assertion
flow is not implemented yet; current portal handoff proves portal admission
and key continuity only.

**Implementation gap:** the current broker verifies Google, Facebook, and
Telegram sign-in and maps each provider identity to a browser-held account
key. Invite admission uses a short-lived account session through `worldd` and
`accountd`, not a signed provider assertion. Persistent world-local saved
state beyond invite/player association is still separate work. Cross-provider
account linking and its recovery behavior still need end-to-end verification.

## Invite provider choices and public identity

A bearer invitation has no expiry by default; an optional expiry can be at
most 24 hours. It authorizes entry until expiry, revocation, or the visitor
linking a verified identity to that claim, whichever happens first. Once linked,
the bearer secret stops authorizing new admission and outstanding bearer
content capabilities are revoked; the linked identity continues to authorize
that player after the ticket expires. An unlinked browser key does not end or
extend the bearer ticket's authority.

An invitation may authorize one or more sign-in providers: Facebook, Google,
and Telegram are the initial target set. The invitation creator selects the
allowed methods, and the visitor may authenticate through any enabled method.
The visitor can link it to an existing ElseMesh account after proving control
of that account, or create an account if needed. For a friend who uses all
three, the owner can enable all three choices on one invitation.
For a person-specific invite, every enabled provider option must be tied to an
identity that the invite authorizes for that same player; a login from an
unrelated account at an allowed provider is not enough. Provider verification
must establish the association before admission.

The normal owner workflow is to pre-register the authentication identifiers
they know for one world-local player, then send an authentication-required
world link. After the visitor signs in, the broker verifies the provider's
response and `worldd` matches the returned, verified claim to the registered
identifier. Any registered method for that player can select the same player;
the link does not need a bearer secret or a player number. If none of the
verified methods match, deny entry with a clear message that the world does
not recognize the player and explain how to use another registered method or
ask the owner to add one. Do not silently create a guest or a second player.
Each registered provider identifier must resolve to exactly one player in
that world; reject duplicate or ambiguous registrations rather than selecting
one arbitrarily.
The world-local pre-registration record carries the 24-hour initial claim
deadline; the route link itself is not a bearer credential. Once a matching
identity claims the player and binds the account, that account can return
after the deadline.

Provider-specific matching rules:

- **Google:** an administrator can pre-register an exact Gmail address. Match
  it only against the email claim in a verified Google ID token when
  `email_verified` is true. On a successful match, bind Google's stable `sub`
  to the world-local player for future logins. Google says email can change
  and should not be the durable account key; do not guess Gmail dot or plus
  aliases. See [Google's OpenID Connect reference](https://developers.google.com/identity/openid-connect/reference).
- **Facebook:** an administrator can pre-register a profile URL only if the
  authenticated Graph API response for this app returns the corresponding
  profile `link`/`user_link` field and the visitor grants any required
  permission. The field may be unavailable, so use Facebook's app-scoped user
  `id` as the durable subject after a successful match. Never treat a URL
  copied into a login form as provider proof. See [Meta's Graph API User
  reference](https://developers.facebook.com/docs/graph-api/reference/user).
- **Telegram:** the current OIDC login can return a verified stable `sub`, a
  username with the `profile` scope, and a verified phone number with the
  `phone` scope after user consent. An administrator may pre-register a
  Telegram ID, username, or phone; compare it only to the corresponding
  verified login claim, then use `sub` for future matching. Usernames can
  change, and the legacy Telegram Login Widget does not return a phone number.
  See [Telegram Login](https://core.telegram.org/bots/telegram-login).

Pre-registered contact identifiers and the provider subjects learned after a
successful match are account data. Do not place them in the
invite URL or expose them when reporting an unknown identity.

After authentication, the visitor must be asked which one of their verified
Facebook, Google, or Telegram identities they want other players to see. This
is a public-identity choice, separate from which provider authenticated the
session: a visitor may authenticate with Google and display a linked Facebook
or Telegram profile, if that identity was independently verified and linked
to the same account key. Show only the selected provider identity and its
chosen display label/link. Offer a
private/no-link choice, and let the visitor change or withdraw the selection.
A world may retain its own per-world choice; trusted portal handoff carries the
selection only with the visitor's consent and the destination's acceptance.
Authentication methods and linked identities stay private unless separately
disclosed by the visitor; a public profile choice does not disclose every
linked account.

Authentication subjects and tokens are never public profile links. Construct a
hyperlink only from a provider-returned or user-supplied profile URL that has
been checked against that provider's allowed HTTPS host and explicitly
confirmed by the visitor; never derive it from an email address or opaque
provider subject. The visitor's account key signs the disclosure for the
intended world, proving consent to publish it; it does not by itself prove the
URL belongs to the provider account. A host check confirms the destination
domain, not account ownership: mark user-entered links unverified unless provider proof binds them
to that account. Provider capabilities differ: Google People API can return
`urls[]`, but does not guarantee a public profile URL for every account;
Facebook profile links use the permission-gated `user_link` field and may not
resolve for every viewer; the Telegram login widget may return a username,
which can form a `t.me` link and may change. Missing or inaccessible profile
links must be shown as unavailable rather than invented. See the [Google People API](https://developers.google.com/people/api/rest/v1/people),
[Meta profile-link permission notes](https://developers.facebook.com/docs/facebook-login/changelog/),
and [Telegram login widget fields](https://core.telegram.org/widgets/login/).

**Implementation — 70% done:** `accountd` returns the stable world-scoped
account subject plus hashes of verified provider claims; raw provider values
are not sent to or persisted by `worldd`. `worldd` can pre-register an exact
provider identifier, match one or more verified claim hashes to one player,
reject expired or ambiguous registrations, and persist the account subject
and linked browser key after a successful match. The existing
authentication-required route carries no bearer secret or player number.
Operators can register or revoke identifiers without placing their values in
arguments or logs, for example:

```sh
read -r -s -p 'Provider identifier: ' provider_id
printf '\n'
printf '%s\n' "$provider_id" | worldd --register-provider-identifier google/email --visitor-player-number 17 /path/to/world-repository
unset provider_id
```

For several known identities, `worldd --register-provider-identifiers` reads a
bounded JSON array from stdin and registers the whole set under one store lock.
Each object has a `type` such as `google/email` and a `value` string. Keep that
input in a mode-`0600` file, pass the file as stdin, and remove it after the
command; raw identifiers are not written to the invite store or command line.
The batch contains 1–16 distinct normalized identities and fails without
writing any entry if one is invalid or assigned to another player.

The registration defaults to a 24-hour initial claim window. Supported types
are `google/email`, `google/sub`, `facebook/id`, `facebook/url`,
`telegram/sub`, `telegram/username`, and `telegram/phone`; only claims actually
returned and verified by the selected provider can match. Replace `--register`
with `--revoke-provider-identifier` to revoke an entry. Remaining work includes
provider-specific end-to-end verification, Meta's permission/app review for
profile URLs, clearer recovery UX, and validated public-profile selection and
visibility consent.

For browser administration of an account subject, the connected world Account
panel can register or revoke the player's copied **world sign-in ID**. The
administrator must sign in and present an exact-world owner-signed
`world.players.manage` role grant bound to the browser account-key fingerprint.
`worldd` accepts the bounded signed request only on the owner node and only
while owner revocation state is fresh. This browser action stores only the
world-scoped subject hash; it does not accept a player's raw email, phone
number, or provider subject. Use the local CLI above when registering verified
provider identifiers directly. The browser flow is covered by source tests;
its live provider and real-device use remains unverified.

## Reusing authentication through a trusted neighboring world

At portal crossing, the browser may present an account-broker assertion for
the destination world and a one-time introduction signed by the source world's
owner key. The introduction binds the verified account assertion to the
current source session, source world, destination world, portal, expiry, and
replay nonce. The source world cannot invent or strengthen the broker's
authentication claims. The destination verifies both signatures and accepts
the introduction only if its own signed access policy trusts that source
world and accepts the asserted authentication method and age.

When accepted, the destination creates or updates its own known-player record,
keyed by a destination-specific pseudonymous account subject. It may record the
verified method evidence, introduction source, first/last visit, and the local
display name chosen by that visitor, plus the selected public profile link if
the visitor consented to share it. The public player view exposes only the
single profile link the visitor selected; the set of linked accounts and
authentication methods remains private unless separately disclosed. The
browser need not prompt for another login while the proof is valid and the
destination's trust policy accepts it.
Each destination retains final control over access, bans, visitor limits,
avatar rules, and saved state; a neighbor's introduction grants no roles or
privileges. If the source is not trusted, the assertion has expired, the
destination requires stronger authentication, or account proof is unavailable,
the destination applies its ordinary guest/invitation policy and may ask the
visitor to authenticate directly.

Use a destination-specific subject by default so two unrelated worlds cannot
correlate a visitor merely by comparing IDs. The account broker can reproduce
the same subject for that destination on later visits, including visits reached
through a different linked sign-in method. Store the minimum evidence needed
for local recognition and authorization; discard consumed bearer assertions
and retain replay/revocation state only as long as required by policy.

**Implementation gap:** trusted-neighbor identity introductions, signed
cross-world account assertions, destination known-player records, and
no-reprompt portal handoff are design requirements only. Current portal
presence carries no verified account identity between worlds. A portal route
alone does not grant access:
until the handoff is implemented, a destination must reject manifest, asset,
and presence requests that lack a valid invite or other recognized admission.

## State that does and does not traverse a portal

The client may map position, orientation, velocity, compatible avatar
appearance and supported vehicle pose/mode into a destination session,
subject to the destination's approval and portal agreement. This is a proposed
arrival context, not transfer of authoritative gameplay ownership or source
world rules. The destination applies its own authored movement and interaction
rules immediately after admission and chooses the visitor's local avatar
appearance. If the destination links a choice such as team, class, or house to
appearance or access, its owner/server authorizes and records that linked
choice; a client cannot independently change its presentation or permissions.

Inventories, currencies, scores, quests, owned objects and progression stay
with the world that defined them. Worlds may have their own item ownership,
dropping, trading and persistence mechanics locally; there is no baseline
requirement for an atomic cross-world inventory or object exchange.

Implement additional inter-owner transactions only for a specific future
feature that demonstrably needs them.
