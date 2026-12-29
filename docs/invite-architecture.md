# Invite connection architecture

This diagram separates the public app, discovery, admission, and world-data
paths. A public gateway or resolver record locates a world; neither one grants
admission.

```mermaid
flowchart LR
    Player[Player browser]
    Site[elsemesh.org static app and public client config]
    Ticket[Invite fragment: WorldID, owner pin, bearer; optional ZeroTier IPv4 and port]
    ZT[Shared ElseMesh ZeroTier route<br/>direct TCP to worldd]
    Funnel[Tailscale Funnel or another public HTTPS/WSS gateway]
    Resolver[World resolver<br/>signed provider route lookup]
    Worldd[worldd<br/>invite or portal admission<br/>selected manifest, regions, live state]
    Accountd[optional accountd<br/>world-local verified identities]
    Providers[Google, Facebook, Telegram]
    RTC[Direct browser WebRTC data channel]
    CachePeer[Owner-authorized worldd cache peer]
    CDN[Optional operator-controlled CDN<br/>hybrid or public assets]

    Player -->|GET app files and config| Site
    Site -->|HTML, JS, CSS only| Player
    Player -->|invite URL fragment stays in browser| Ticket
    Ticket -->|first attempt when a locator is present| ZT
    ZT -->|signed node record, then admission request| Worldd
    Player -.->|if no private locator or direct ZeroTier route fails| Funnel
    Funnel -.->|HTTPS/WSS to loopback listener| Worldd
    Player -.->|if explicit gateway cannot connect and lookup is needed| Resolver
    Resolver -.->|signed provider metadata by WorldID; no world data| Player
    Player -.->|verified resolved provider route| Funnel
    Worldd -->|same-origin browser API proxy over loopback| Accountd
    Player -.->|same-origin authentication API through gateway| Worldd
    Accountd <-->|verify provider credentials| Providers
    Worldd -->|signaling/setup only| Player
    Player <-->|direct UDP when ICE succeeds; world data| RTC
    Worldd -.->|location and importance based selection| Player
    Worldd -->|selected asset candidates and scoped grants| Player
    Worldd -->|owner-authorized asset sync over libp2p| CachePeer
    Player <-->|direct WebRTC chunks after grant and browser-key proof| CachePeer
    Player -.->|only when signed policy permits selected assets| CDN
```

## Connection order

1. The browser loads the static app and public client configuration from
   `elsemesh.org`. This does not include a world's private manifest, selected
   regions, or live state.
2. The browser reads the invite ticket from the URL fragment, removes it from
   the visible URL, and retains the validated ticket in the current history
   entry's state so a reload can restore it. The ticket contains the persistent
   WorldID, owner pin, and bearer credential. In the default build it also
   contains a direct `172.22.0.0/16` IPv4-plus-port locator; a build made with
   `--without-zerotier` leaves the four locator bytes zero. It never contains a
   ZeroTier network ID or NodeID.
3. If the ticket has a private locator, the browser fetches and verifies the
   signed node record at that address, then attempts the direct ZeroTier
   connection first. A browser must be on the shared ElseMesh ZeroTier network
   for this route to work. A public-only invite skips this step.
4. If the private route fails, local-network access is denied, or no private
   locator is present, the browser
   tries the public gateway carried by the invite, such as a Tailscale Funnel
   URL. Funnel is public, so `worldd` still checks the invite or accepted
   portal handoff before returning private data. A working ZeroTier WebSocket
   stays in use; the client does not upgrade it to WebRTC or switch it to a
   public gateway.
5. If that explicit route is unavailable, the browser may query the configured
   resolver by WorldID. The resolver returns signed provider route metadata;
   it carries no invite credential, manifest, assets, or gameplay.
6. Only after owner and world verification does the browser send the bearer
   ticket to `worldd`. `worldd` decides admission and returns the manifest and
   only the regions/assets selected for the visitor's location and nearby
   portals. It also owns presence and live world state.
7. For an asset in that current selection, the browser may ask `worldd` for
   an authorized cache peer and a short-lived, asset-scoped grant. The browser
   proves its linked browser key and fetches verified chunks directly over
   WebRTC from that cache `worldd`; the asset bytes do not pass through the
   owner `worldd`. If the peer is unavailable or ICE fails, the browser uses
   the next delivery source allowed by the world's private, hybrid, or public
   policy. Browsers do not serve assets to other browsers.

The invite route order is sequential: the embedded ZeroTier locator first
when present, then the invite's public gateway, then resolver-discovered
provider routes if needed. A public-only invite begins at its public gateway.
Once the direct ZeroTier connection succeeds, it remains the session transport.
Only after it fails does the browser try public alternatives. For a
public gateway, the browser uses its signaling WebSocket to attempt a direct
WebRTC data channel first; if that cannot be established, it falls back to
WebTransport and then WebSocket, subject to the gateway's signed data policy.
Additional signed provider routes are considered only when the current route
cannot connect. Setup and signaling may use the selected world gateway or a
configured rendezvous service; neither one carries WebRTC asset bytes. The
resolver is a discovery mechanism, not a transport, and is contacted only
when the invite's explicit routes cannot provide the world.

## Portal handoff and local admission

The source `worldd` signs a one-use portal grant that expires after 90 seconds.
It names both WorldIDs and portal sides, the configured route and scale, a
fresh nonce, and the visitor's browser-key fingerprint. The destination
`worldd` verifies the source owner signature and its own reverse portal route,
consumes the nonce once, then challenges the browser key before issuing a
destination-local content capability. Provider tokens and account sessions are
not copied between worlds.

After the destination accepts the handoff, its own player/admission state
controls that session. Disabling the source portal prevents future grants; it
does not eject a visitor who already entered the destination. The destination
capability can last up to 24 hours, with active presence still required. A
cross-world ejection or logout feature would need an explicit revocation
protocol; it is not part of the current portal handoff.

## Data and identity boundaries

- `worldd` is authoritative for player admission, asset selection, live state,
  and the world-local player database. A signed route or WorldID is not
  authorization.
- `accountd` is optional and separate. When enabled on the world host,
  `worldd` proxies the browser-facing authentication API to it over loopback.
  `accountd` verifies provider credentials and returns a world-scoped identity;
  it does not replace worldd's admission decision.
- WebRTC carries data directly between browser and `worldd` when ICE succeeds.
  A gateway can remain `control-only`; an owner may explicitly enable
  `world-data` if the public HTTPS/WSS gateway is an approved content path.
  That permits admitted, currently selected dynamic-region responses and
  asset requests over HTTPS/WSS without weakening worldd admission checks.
- For peer-assisted delivery, `worldd` selects candidate cache daemons and
  authorizes only the visitor's currently selected assets. An authorized cache
  daemon synchronizes owner-approved immutable content over libp2p; the browser
  then transfers selected chunks directly with it over WebRTC. This path does
  not use a browser peer index or relay asset bytes through the gateway.
- A CDN is an optional asset source for content the world owner has selected
  for hybrid or public delivery. CDN bytes are verified by size and SHA-256.
  The user's Cloudflare account is not part of this design or its testing.
- A browser with no ElseMesh ZeroTier access naturally falls through to the
  public gateway. A visitor on another ZeroTier network does not gain access
  to the private locator merely by having ZeroTier installed.

See [Tailscale Funnel hosting](tailscale-funnel.md),
[direct WebRTC](browser-direct-webrtc.md), and
[internet exposure and gateway security](internet-exposure.md) for deployment
and security details.

When `worldd` is built with `--without-zerotier`, it creates public-only
invites. The zero locator bytes make the browser skip the direct ZeroTier
attempt and start with the configured public gateway or resolver.
