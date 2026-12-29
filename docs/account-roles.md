# Optional account and world roles

This document specifies the account boundary for ElseMesh. `server/accountd` implements opt-in Google ID-token verification, Facebook access-token verification through Meta Graph API token inspection, and Telegram OIDC Authorization Code with PKCE. Each provider login requires a fresh challenge-bound Ed25519 proof of possession, exact-origin CORS, short-lived in-memory sessions, and a private provider-to-key mapping file. The browser includes opt-in provider controls and a non-extractable account key. For invite admission, the browser sends its short-lived account session to `worldd`, which asks `accountd` over loopback for a WorldID-scoped account subject and hashes of any verified provider claims available in the session; `worldd` still selects the player and makes the admission decision. Portable signed identity credentials for crossing worlds remain unimplemented. `worldd` consumes owner-signed `world.content.edit` grants at the proposal-inbox write path; this queues unsigned, reviewable proposals and does not publish or sign world content.

## Trust boundaries

- Worlds, nodes, and owners keep their existing cryptographic identities. A provider account is never a source of world ownership, node identity, manifest authority, or host grants.
- Guest play remains available by default when a visitor is signed out or the account service is unavailable. A signed world access policy may require a verified ElseMesh account; account sign-in is not a platform-wide login gate.
- A provider proves control of an external account to an optional account broker. It does not issue world roles. Only the key that owns a ThruHold can issue or revoke that world's role grants.
- Role grants target an account public key, not an email address or raw provider subject. A browser creates the key and proves possession. The broker maps each verified `(issuer, subject)` pair to that key so several identities can resolve to the same account; Google, Facebook and Telegram sign-in all use this mapping.
- The broker currently records each verified provider identity against the browser key used at sign-in. Provider records remain separate; explicit cross-provider linking and account-recovery UX are not yet implemented. A provider claim such as a verified email may match an exact world-admin registration, but it never merges account-broker provider records. Name and network address are never identity or merge keys. Signed portable provider-identity introduction across trusted worlds is not implemented. See [visitor identity and world-local state](visitor-identity-and-world-state.md#multiple-sign-in-methods-for-one-visitor).
- Account and role endpoints are separate from `worldd`'s public manifest, asset, and lookup endpoints and from `directoryd`. CORS is never authorization. Account endpoints require explicit allowed origins and do not accept credentialed wildcard CORS.

## Returning visitor recognition is separate

A future verifiable visitor identifier should let a world reconnect a
returning visitor to **that world's** own saved scores, inventory and
progression. It is separate from ephemeral presence sessions, invitation
grants, world ownership and the optional provider-backed account service
documented here. Owners should demand proof of visitor identity before
restoring saved private data; ordinary guest visits need not require
provider sign-in. Stable visitor-key binding to persistent world-local
records is not yet implemented. See
[visitor identity and world-local state](visitor-identity-and-world-state.md).

## Sign-in and consent

The optional browser UI appears when the connected world advertises a secure HTTPS/WSS gateway and its `accountd` reports at least one configured provider. The browser sends all account API requests through the connected world's gateway; `worldd` proxies them to its configured account service. Google sign-in obtains a fresh broker challenge, supplies its nonce to Google Identity Services, and sends the returned ID token only over HTTPS to accountd. Accountd verifies its signature, issuer, audience, expiration, issued-at time, and one-time nonce. Facebook sign-in uses the JavaScript SDK popup and submits its access token to accountd, which inspects it through Meta's Graph API `debug_token` endpoint and uses only the verified stable app-scoped user ID. Telegram sign-in uses Authorization Code with PKCE and server-side ID-token verification; its fixed callback is `https://elsemesh.org/api/auth/telegram/callback`. Provider identifiers such as a Google email or Telegram username are used only when present in a verified provider response; accountd returns their WorldID-scoped SHA-256 digests to `worldd`, never the raw values. Raw email, display name, and profile image are not persisted.

Provider client IDs are returned by the selected `accountd` through the public, credential-free `GET /api/provider-config` route and are not stored in the shared browser config. The selected provider set controls which sign-in buttons appear. An unexpired invite bearer remains usable without provider sign-in, and a previously verified account-linked browser key can provide continuity after sign-in. An unlinked browser key is not a lasting identity. Provider configuration does not change admission: every world still requires an invite or accepted portal handoff. Signed portal admission is implemented in source, but production handoff verification remains outstanding. Configure each provider app for the exact game-site origin and configure `accountd` to allow that exact HTTPS origin. The account API uses the selected world's HTTPS gateway: `worldd` reverse-proxies its browser-facing account routes to `accountd` over loopback. This avoids a second public service or tunnel, but means the world host is trusted with the contents of provider sign-in requests. Provider credentials and authorization codes are short-lived credentials: never place account sessions in a URL, log provider data, or persist tokens in local storage. The client holds sign-in results in memory only long enough to complete the broker exchange. Account-broker session tokens are short-lived bearer tokens kept in memory and sent without cookies.

Facebook sign-in currently requests only `public_profile` and binds the verified app-scoped Facebook user ID. That permission does not provide a profile URL. A Facebook URL can match a pre-registration only when Meta returns the URL as a verified `user_link` claim; the current ElseMesh app and browser flow do not request that permission, so an administrator-entered profile URL is not proof today. Do not fall back to matching a name or an unverified URL.

`accountd` is not part of the browser build and currently runs as a separate binary and process on the same machine as its world's `worldd`. It is not a protocol requirement that it remain separate; this deployment keeps provider verification and account storage in an optional service, with startup and restart handled by the supervisor. Configure the environment variables for each provider being enabled: Google client ID; Facebook app ID and secret; and Telegram client ID and secret. Configure `ELSEMESH_ACCOUNT_ALLOWED_ORIGINS` with the exact canonical HTTPS game origin, without paths or wildcards. The listener accepts only loopback addresses. `worldd-cloudflared-supervisor.py --accountd <path>` starts accountd, waits for its `/healthz` endpoint, and passes its loopback URL to `worldd`; if accountd exits, the supervisor stops the service group so systemd restarts it. When configured, `worldd` proxies only the browser-facing API routes through the world's HTTPS gateway; the browser chooses that gateway from the connected world's signed provider record. The proxy handles request and response bodies, including provider tokens, authorization codes and the short-lived account session; the world host must be trusted with these values even though accountd performs verification. During invite admission, the browser sends its short-lived account session token to `worldd`; `worldd` asks accountd over loopback for the world-scoped identity. Google, Facebook and Telegram identities are verified before mapping them to an account key; email and display name are not merge keys. The Telegram callback relay at `elsemesh.org` does not replace a world's accountd or own world-local player records. The on-disk `accounts.json` contains opaque account IDs and public-key fingerprints only, with mode `0600`. Sign-in challenges expire after five minutes and are single-use. Bearer sessions expire after 15 minutes, exist only in process memory, and are invalidated by logout, key unlink, account deletion, or process restart. The routes are `GET /api/challenge`, `POST /api/session`, `POST /api/session/facebook`, `POST /api/auth/telegram/start`, `POST /api/auth/telegram/callback`, `GET /api/me`, `DELETE /api/me/key`, `POST /api/logout`, and `DELETE /api/account`.

Keeping `accountd` separate makes provider sign-in optional and keeps its
configuration, account store, and failure handling out of the `worldd` binary.
It also permits separate process credentials, though the shared host remains
trusted and `worldd` can see proxied sign-in bodies. Embedding accountd could
remove one process and the loopback HTTP hop, but would couple provider code,
configuration, and failures directly to the world daemon. The current
supervisor already starts and restarts the pair together, so keeping the
separate process adds little operator work while preserving a cleaner code and
configuration boundary.

The provider-app choice and player authority are separate settings. The current source supports an account service configured with provider applications owned by its operator. The planned options are (1) **bring your own provider app**, with client IDs and secrets kept on that world host, and (2) **ElseMesh sign-in**, where an ElseMesh-hosted verifier uses the shared provider apps without disclosing their secrets to world owners. In both cases each world's `worldd` keeps its own player records and makes the admission decision. The shared verifier would authenticate identity; it would not grant entry to a world. **Roadmap — 0% done — shared provider verifier and portable identity credential:** no hosted verification service or cross-world credential is implemented yet.

## Account key and role grants

Each account device generates an Ed25519 signing key locally and sends only its public key to the broker after proving possession. The browser persists the non-extractable private `CryptoKey` in IndexedDB. The public key is exportable for the broker's proof-of-possession exchange. This follows the Ed25519 key-generation rules in the [Web Cryptography specification](https://www.w3.org/TR/WebCryptoAPI/#ed25519-operations). Browser profile access, device compromise, or clearing site data can expose or destroy locally held credentials. The private key never goes to a provider, the broker, or a world node. Provider-specific key registration and cross-provider recovery need end-to-end verification. Account recovery does not recover a world-owner key.

The first role-grant format accepts Ed25519 account keys. The public fingerprint is `sha256:` followed by lowercase hex SHA-256 of the raw 32-byte Ed25519 public key. Signed role payloads use canonical JSON and reject unknown fields. Supported scopes are `world.content.edit`, `world.players.manage`, `world.portals.manage`, and `world.roles.manage`; a client or daemon must reject any other scope until a protocol version defines it.

The owner issues a versioned, owner-signed `elsemesh.world-role/1` grant that binds:

- the world ID and owner PeerID;
- a random grant ID and monotonically increasing grant version;
- the account public-key fingerprint;
- a bounded set of role IDs/scopes;
- issue and expiry times.

Role grants cannot change the manifest, alter host grants, or grant ownership. `visitor` and read-only access require no role grant. `builder` and other future roles authorize only explicit actions defined by a versioned world capability; clients and nodes reject unknown scopes. The grant is not authority for concurrent simulation writes.

The owner publishes signed revocation state with a monotonically increasing serial and an expiry. A `worldd` gateway accepts an owner-signed state at `PUT /api/world/roles/revocations`, persists the complete signed document with mode `0600`, and rejects serial rollback. There is no public HTTP `GET`: the document can contain stable account-key fingerprints, and browser visitors do not need it. Nodes sync over authenticated libp2p from configured peers using `--role-state-from <peer-id>`; source documents are checked against the exact world and owner signatures, and old serials never replace newer local state. This may be pointed directly at the owner or at another already-synced world node. A persisted document remains a rollback floor after its 15-minute freshness window expires, but consumers must reject it for authorization until a fresh document arrives. Guest reads do not depend on role-state availability. A new owner key must explicitly transfer world ownership and reissue or revoke roles; a Google account cannot transfer a world.

## Registered-player identity management

The connected world's Account panel exposes **Register player identity** and
**Remove registered player identity** to a signed-in browser. The browser asks
for a signed role grant, a player number, and the player's world sign-in ID.
The sign-in ID is the world-scoped SHA-256 account subject returned by
`accountd`; the player can copy it with **Copy world sign-in ID**. The browser
key signs the request and `worldd` stores only the subject hash, player number,
and expiry. Provider identifiers remain available through the local CLI for
owners who need to pre-register individual verified Google, Facebook, or
Telegram claims directly.

The request is accepted only by the owner node, only when its exact-world
owner-signed grant names the submitting account-key fingerprint and includes
`world.players.manage`, and only while fresh owner revocation state is
available and the grant is not revoked. The request is bounded, no-store, and
signed over canonical JSON with the
`elsemesh.world-player-identity-submission/1` domain. CORS and gateway
reachability do not authorize the action. Registration expires within one
year; removing an identity marks it revoked. If the owner revokes the grant,
the account loses the ability to manage more identities, while identities
already registered to players remain until they expire or are individually
revoked.

To prepare the grant, the administrator signs in to the world and copies the
account-key fingerprint shown by the Account panel. The owner signs a grant
for that exact fingerprint using the local owner key:

```json
{
  "protocol": "elsemesh.world-role/1",
  "worldId": "elsemesh:<world-id>",
  "ownerPeerId": "<owner-peer-id>",
  "grantId": "grant_<random-unique-id>",
  "version": 1,
  "accountKeyFingerprint": "sha256:<account-key-sha256>",
  "scopes": ["world.players.manage"],
  "issuedAt": 1798500000,
  "expiresAt": 1798503600
}
```

The example timestamps are illustrative; the owner tool validates them against
the current clock and the 90-day grant maximum. Save the unsigned payload as
`player-manager.grant.json` and sign it with the selected world profile:

```sh
worldd --world-profile <profile> --manifest /path/to/world.json \
  --sign-role-grant ./player-manager.grant.json \
  --role-document-out ./player-manager.grant.signed.json
```

Share the signed document with the administrator. The role state must also be
freshly published; the player-management endpoint fails closed when it is
missing or older than 15 minutes. Keep the owner private key on the world host
and do not put it in the browser or a role-grant file.

## Delegated proposal intake

`POST /api/world/proposals` is the first delegated content action. It is accepted only by the node whose local key matches the world's owner PeerID. The request is an `elsemesh.world-proposal-submission/1` envelope containing the account's raw Ed25519 public key, the exact-world owner-signed role grant, and an `elsemesh.world-proposal/1` patch bound to a source hash and world ID. The non-extractable browser account key signs the canonical unsigned envelope with the domain prefix `elsemesh.world-proposal-submission/1\n`. `AccountClient.submitWorldProposal()` creates and sends that envelope after sign-in.

The node checks the account-key fingerprint, grant signature and lifetime, fresh owner revocation state, grant/key revocation, proposal world ID, source-hash syntax, allowlisted operation names, and the scopes required by every operation before storing anything. Object and world edits require `world.content.edit`; portal add, update, and remove operations require `world.portals.manage`. A proposal containing both operation types requires both scopes. Missing or expired revocation state fails closed for this write; guest reads and portal travel remain available. Identical submissions are idempotent. The owner node stores accepted envelopes under its private `--data` directory at `proposals/`, with mode `0700` for the inbox and `0600` for each file. The inbox is bounded to 4096 entries and 256 MiB, with a 16 MiB request limit.

Owners can create the signed role documents with `worldd`; the input JSON is the unsigned payload only. Both commands require the selected profile's `node.key` and exact signed `--manifest`, validate the world and time bounds, write a new `0600` file, and refuse to overwrite an existing output. A role grant input contains `protocol`, `worldId`, `ownerPeerId`, `grantId`, `version`, `accountKeyFingerprint`, `scopes`, `issuedAt`, and `expiresAt`. Revocation input contains `protocol`, `worldId`, `ownerPeerId`, `serial`, `issuedAt`, `expiresAt`, `grantIds`, and `accountKeyFingerprints`; its serial must exceed the persisted rollback floor.

```sh
worldd --world-profile island --manifest ./island.world.signed.json \
  --sign-role-grant ./grant.json --role-document-out ./grant.signed.json

worldd --world-profile island --manifest ./island.world.signed.json \
  --sign-role-revocations ./revocations.json --role-document-out ./revocations.signed.json

curl --fail --request PUT --header 'Content-Type: application/json' \
  --data-binary @revocations.signed.json https://world.example/api/world/roles/revocations
```

Publish a fresh revocation snapshot before accepting delegated proposals, including an empty snapshot when no grants have been revoked yet. Republish before the 15-minute freshness window expires. Grant `issuedAt` and `expiresAt` are Unix seconds; grants may live for at most 90 days.

Queueing is not acceptance: proposals remain unsigned and are not visible in the runtime manifest. Local owner commands list and export proposals; they require the matching signed manifest and the local identity key to be the manifest owner. They do not create an HTTP read endpoint, and reject inbox files whose content no longer matches the content ID or account signature.

```sh
# List IDs, account fingerprints, grant IDs, base-source hashes, and operation counts.
# Point --manifest at the signed world.json in the selected profile directory.
worldd --world-profile island --manifest /path/to/island/world.json --list-proposals

# Export only the unsigned patch; the destination must not already exist.
worldd --world-profile island --manifest /path/to/island/world.json \
  --export-proposal sha256:<proposal-id> --proposal-out ./proposal.json

# Apply it to the exact source snapshot named by its sourceHash, then review the diff.
node tools/apply-world-proposal.mjs --source ./island.world-source.json \
  --proposal ./proposal.json --out ./candidate.world-source.json
```

After rejecting a proposal or completing its publication, remove that exact queued submission:

```sh
worldd --world-profile island --manifest /path/to/island/world.json \
  --remove-proposal sha256:<proposal-id>
```

Removal requires the existing local owner key and matching signed manifest. It verifies the submission content ID, account signature, owner grant and world binding before deleting the private inbox file and syncing the directory. The command prints the removed submission metadata and preserves exported patches and world content. Missing, tampered, symlinked or wrong-world entries fail without removal. This is explicit inbox cleanup, not a publication or grant revocation: an editor with a still-valid grant can submit the same proposal again. Revoke the grant or account key when further submissions should be disallowed. Export any review record you want to retain before cleanup.

Export verifies the stored submission content ID and account signature, and checks that the owner-signed grant still names this world and account and contains the scopes required by its operations. A queued submission was authorized against fresh revocation state when it arrived; export does not make it accepted and does not override a later revocation. The owner must review the patch and candidate assets, apply it to the exact source snapshot named by its `sourceHash`, and inspect the resulting candidate before invoking publication. Publishing is an explicit local owner action; proposal intake never publishes automatically. Do not expose the private proposal inbox through the static web root.

### Owner publication

After reviewing the candidate source and its assets, publish it to the selected owner profile with:

```sh
node tools/publish-world-source.mjs \
  --worldd ./worldd \
  --data ~/.config/elsemesh/worlds/tidewater \
  --base-source ./island.world-source.json \
  --source ./candidate.world-source.json \
  --assets ./worlds/tidewater/assets
```

The command first asks `worldd` to verify the active signed manifest and confirm that the local node key is its owner. Runtime manifests record the SHA-256 of the exact source file used to produce them. The supplied `--base-source` must match that active signed hash, so a candidate based on an older source snapshot cannot be published. Existing manifests without a source hash require an explicit reviewed base file once; that publish records the baseline hash. The candidate must name the same world, and `worldd` independently hashes both source files (each must be a regular file no larger than 16 MiB) before signing. Publication preserves the current discoverability setting and authority epoch, constructs exactly the next manifest version, verifies and imports every referenced content-addressed asset, archives the previous signed manifest under `manifest-history/`, then atomically activates the new signed `world.json`. A failed validation or package import leaves the active manifest untouched. A publication lock prevents concurrent publishers; after a process crash, remove `.publish.lock` only after confirming no publisher is running. Restart the running `worldd` process after successful publication so it loads the new manifest. The owner profile and private proposal inbox must remain outside any static web root.

## Revocation, deletion, and recovery

- A user can unlink a browser key from an account; provider identity mappings remain available for recovery until the account itself is deleted, and active broker sessions for that key are invalidated.
- A world owner can revoke a role grant by grant ID or account-key fingerprint, publish fresh signed revocation state, and issue a replacement grant if appropriate.
- Revocation prevents new role-gated actions when the node receives the fresh signed state. It cannot retract data already downloaded or guarantee immediate revocation on an offline node; grants therefore expire and sensitive actions require fresh state.
- Account deletion removes the broker's provider-to-account mappings and account metadata. It does not delete worlds, node identities, signed public history, or owner keys.
- World-owner recovery uses the existing offline owner-key backup and signed ownership-transfer process. Google recovery can restore an account-to-device association only; it cannot restore or replace a lost owner key.

## Implementation sequence

1. Implement and test the owner-signed role-grant and revocation document formats, with bounded fields, exact-world binding, key fingerprints, and safe-integer timestamps. The validation foundation, owner signing commands, and proposal-inbox consumer are present in `server/worldd`.
2. Implement the optional browser integration for the `accountd` broker. Google ID-token verification, Facebook token inspection, Telegram OIDC/PKCE, key proof-of-possession, private provider-to-account mappings, short-lived sessions, exact-origin CORS, unlink, and deletion are implemented. The client UI and local key storage are also implemented; operators must configure provider credentials, enable supervised `accountd`, and provide an HTTPS world gateway for live sign-in. The shared Telegram callback relay is deployed at `https://elsemesh.org/api/auth/telegram/callback`.
3. Persist owner-signed revocation state at each node and enforce increasing serials. The gateway storage API, opt-in libp2p synchronization, and fresh-state checks before proposal intake are implemented. Extend enforcement to future delegated actions as they are added. Keep asset reads and guest travel available without login.
4. Deploy no provider credentials or account broker by default. Each operator opts in and configures the Google client and/or Meta app credentials it intends to use.

Until an operator configures an account broker and provider credentials, social sign-in and delegated proposal submission are unavailable. Current role enforcement covers proposal intake only; it does not authorize direct manifest/asset writes, portal administration, role management, simulation writes, or proposal acceptance/publication.
