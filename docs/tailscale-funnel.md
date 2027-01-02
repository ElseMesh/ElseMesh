# Host `worldd` with Tailscale Funnel

Tailscale Funnel gives a `worldd` owner a public HTTPS endpoint without a
public IP address, router port forwarding, a player-side Tailscale client, or a
separate domain name. Funnel is public: anyone can reach the gateway URL. It
provides transport and TLS, not world admission. `worldd` and `accountd` must
still enforce invites, identity checks, and content capabilities.

```mermaid
flowchart LR
    Browser[Player browser<br/>no Tailscale required]
    Pages[ElseMesh static app<br/>elsemesh.org]
    Funnel[Public HTTPS/WSS<br/>machine.tailnet.ts.net]
    Taild[Host Tailscale daemon<br/>Funnel relay]
    Worldd[worldd<br/>loopback listener]
    Accountd[accountd<br/>loopback only]

    Browser -->|loads app| Pages
    Browser -->|invite URL: gateway + bearer ticket| Funnel
    Funnel -->|HTTPS/WSS proxy| Taild
    Taild -->|local HTTP| Worldd
    Worldd -->|provider verification| Accountd
```

## Set up the host

1. [Install Tailscale](https://tailscale.com/download) on the machine that
   runs `worldd`, run `sudo tailscale up` on Linux, and complete sign-in to the
   world owner's tailnet. Choose a stable machine name in the admin console.
   This is host setup; the player does not need to join this tailnet.
2. In the Tailscale admin console, enable MagicDNS and HTTPS certificates for
   the tailnet. Enabling HTTPS publishes the machine name and tailnet DNS name
   in the public Certificate Transparency ledger. Do not use a machine name
   that reveals private information.
3. Allow Funnel in the tailnet policy. The Tailscale CLI can offer to add this
   setting when Funnel is first enabled. The equivalent policy entry is:

   ```json
   "nodeAttrs": [
     {
       "target": ["autogroup:member"],
       "attr": ["funnel"]
     }
   ]
   ```

   Limit who can enable Funnel according to the tailnet's administration
   policy. This setting authorizes tailnet members to configure Funnel; it
   does not restrict who can visit an already-running public Funnel.
4. Configure `worldd` to listen on loopback, for example
   `127.0.0.1:<worldd-port>`. Keep `accountd` on its own loopback port and do
   not Funnel that port. The public proxy target must be only the `worldd`
   listener. `worldd` handles the browser's account routes and forwards
   provider verification to `accountd` internally.
5. Start Funnel for the `worldd` port:

   ```sh
   tailscale funnel --bg <worldd-port>
   ```

   The command uses public HTTPS port 443 by default and proxies to the local
   port. For another permitted public port, specify it explicitly, for example:

   ```sh
   tailscale funnel --bg --https=8443 <worldd-port>
   ```

   Funnel accepts HTTPS on public ports **443, 8443, and 10000**. It requires
   TLS; plain HTTP is not a public Funnel mode. WebSocket connections use
   `wss://` through the HTTPS listener.
6. Confirm the configuration and copy the public address:

   ```sh
   tailscale funnel status
   ```

   The address has this form:

   ```text
   https://<machine>.<tailnet>.ts.net
   ```

   Keep the same machine and tailnet names to keep that address stable. Check
   Funnel status again after changing the machine name or listener.

## Create an invite

Pass the public origin to `worldd` when creating a bearer invite:

```sh
worldd --worlds-dir ~/.config/elsemesh/worlds \
  --world-profile <profile> \
  --create-invite <player-number> \
  --invite-private-ipv4 '172.22.<host-octets>' \
  --p2p-port <same-fixed-port-as-running-worldd> \
  --invite-gateway 'https://<machine>.<tailnet>.ts.net'
```

The running `worldd` logs its ZeroTier browser gateway. Use that `172.22.0.0/16`
address and the same fixed `--p2p-port` when generating the invite. The compact
ticket carries the private IPv4 suffix and port; the URL also carries the
public HTTPS gateway. The browser tries the private route first and falls
through to Funnel when the player is not on the shared ElseMesh network or the
private attempt fails. It does not race Funnel against ZeroTier. If ZeroTier
connects, the session stays on that route. If it fails, the browser tries the
public gateway and can use direct WebRTC through its signaling connection
before falling back to gateway data transports allowed by the signed policy.
The ticket does not contain a Tailscale auth key,
tailnet ID, or Tailscale device identity.

If the owner is certain they will not use ZeroTier, build `worldd` with
`tools/build-server.sh --without-zerotier`. In that build, omit
`--invite-private-ipv4` and `--p2p-port` when creating a bearer invite; keep
`--invite-gateway` set to the Funnel origin. Its ticket has four zero locator
bytes, and the browser starts with the public route. The World panel also
creates identity-required links without `privateGateway` when this public
route is available. The default build still includes ZeroTier and keeps the
private locator as the first route.

For resolver fallback, start the long-running `worldd` with
`--public-gateway 'https://<machine>.<tailnet>.ts.net'`. Its signed node record
defaults to `gatewayDataPolicy: control-only`: the browser uses Funnel for
admission, signalling, and small control messages, while asset and dynamic-
region bytes use an opted-in CDN or direct WebRTC/ZeroTier path. Set
`--public-gateway-data-policy world-data` only when you want admitted, selected
world content to cross that public gateway and have checked its bandwidth and
service limits. worldd still enforces the visitor capability and current
content selection. The policy covers every public HTTPS/WSS route to the same
`worldd` listener.

The browser first fetches only the gateway's signed `/.well-known/elsemesh/node`
record. It checks that the signature, WorldID, and owner-key pin match the
ticket before disclosing the bearer secret in the admission request. A gateway
URL from the link is a locator, not proof of identity. If the gateway is
unavailable, the browser can still use the configured WorldID resolver when
the invite was created with resolver fallback enabled.

Bearer tickets have no expiry by default. A world owner may set an expiry of
up to 24 hours or revoke a ticket. The bearer authorizes admission and package
delivery until that expiry or until the visitor links a verified identity,
whichever comes first. The linked identity can continue to authorize that
player. `worldd` still checks admission before returning a manifest, asset, or
gameplay response. A Funnel URL alone never makes a world public.

For resolver fallback, also configure `worldd` with
`--public-gateway '<alternate HTTPS origin>'` and its normal
`--directory-url`. `worldd` publishes that origin in its signed provider
record. The invite's `gateway` parameter is tried first; if it is unreachable,
the browser looks up the signed provider record by WorldID and can try the
advertised alternate. This lets a world owner use Funnel as the preferred
route and a separately supervised Cloudflare Quick Tunnel as a best-effort
fallback to the same `worldd` listener. The resolver is only used after the
explicit route fails or when no route is in the invite. It does not carry
session or asset traffic.

This is one preferred route plus one resolver-advertised route, not a general
multi-gateway pool. The browser verifies the same WorldID and owner pin before
disclosing the invite secret to either endpoint. A broken WebSocket can be
reconnected through the alternate endpoint, but an active session does not
move seamlessly between tunnels. The invite ticket itself remains unchanged.

To supervise `worldd` while using an already configured Funnel, start the
repository supervisor with its fixed public origin. This mode does not start
`cloudflared`; Tailscale owns the Funnel listener and the supervisor owns the
`worldd` process (and optional local `accountd`):

```sh
python3 tools/worldd-cloudflared-supervisor.py \
  --public-gateway 'https://<machine>.<tailnet>.ts.net' \
  --worldd /path/to/worldd \
  --accountd /path/to/accountd \
  --accountd-data /path/to/accountd-data \
  -- --worlds-dir /path/to/worlds --world-profile <profile> \
     --http 127.0.0.1:45465 --p2p-port 42901 \
     --directory-url https://<resolver-origin> \
     --allow-browser-origin https://elsemesh.org
```

Omit `--accountd` and `--accountd-data` when provider sign-in is not enabled.
Keep the worldd HTTP listener on loopback, and configure Funnel to proxy that
same port. The signed node record advertises the stable `.ts.net` origin, so
resolver fallback and newly generated registered-player invites use the
reachable route without depending on an ephemeral Quick Tunnel hostname.

For a systemd deployment with accountd, use
[`elsemesh-worldd-accountd.service.example`](../deploy/systemd/elsemesh-worldd-accountd.service.example)
and set `ELSEMESH_PUBLIC_GATEWAY` in the protected environment file to the
Funnel origin. The supervisor starts accountd and worldd but does not start or
control Tailscale; the Funnel remains a separately managed Tailscale service.

Cloudflare Quick Tunnels are for testing and development. They have no uptime
guarantee, their hostname changes when recreated, and each supports at most
200 in-flight requests. Cloudflare also states that public hostname routes on
Free, Pro, and Business plans must use a designated paid service for video
and other large files. Do not rely on a Quick Tunnel as a production route for
large world assets without checking the applicable Cloudflare terms and
service. See [Cloudflare Quick Tunnel limitations](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)
and the [Cloudflare Tunnel FAQ](https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/).

## Public access and security

Funnel is open to requests from the public internet. Tailnet ACLs and Tailscale
device sharing do not authenticate a Funnel visitor. Keep these boundaries:

- Expose only the `worldd` HTTP/WebSocket gateway port. Never point Funnel at
  `accountd`, the operating system, SSH, or a general reverse proxy that can
  reach unrelated local services.
- Keep `worldd`'s invite, identity, origin, and content-capability checks
  enabled. Reject manifest and asset requests until admission succeeds.
- Treat invite URLs as bearer secrets. Do not log, publish, or put them in
  analytics. Revoke a leaked invite in `worldd`; stopping Funnel only removes
  this transport and does not revoke the invite record.
- Do not use a request's source address, a Funnel header, or Tailscale
  membership as a player identity. Funnel is a public proxy; the player must
  still present the invite and then link a verified identity if they need
  access after its expiry.
- Keep provider secrets in `accountd`'s private host configuration. Funnel
  should target `worldd`, which proxies account operations to loopback
  `accountd`; never publish the accountd port.

Tailscale terminates the public TLS connection on the Funnel host and forwards
the request to the configured local service. Bind `worldd` to loopback and
retain the protections above; do not make an unauthenticated world-data port
public directly.

## Stop Funnel

For the default HTTPS port:

```sh
tailscale funnel --https=443 off
```

Use the configured port if Funnel listens on 8443 or 10000:

```sh
tailscale funnel --https=8443 off
```

Inspect the current setup with `tailscale funnel status`. To remove the whole
Funnel configuration, use `tailscale funnel reset`; this resets all Funnel
listeners on that machine, so prefer turning off only the port used by this
world.

Funnel is a web-service proxy, not a remote shell. Normal Funnel does not make
SSH available; use a separate, authenticated remote-administration method.

## Troubleshooting

- **The `*.ts.net` name does not resolve from the public internet.** MagicDNS
  resolves tailnet names for tailnet clients. Public DNS for a Funnel endpoint
  becomes available when Funnel is running; DNS propagation can take several
  minutes. Check `tailscale funnel status` and query a public resolver. A
  MagicDNS name by itself does not make a service publicly reachable.
- **The endpoint resolves but returns 502 or cannot connect.** Confirm
  `worldd` is active and listening on the port being proxied, and that the
  local target is the loopback `worldd` listener. Funnel does not start or
  supervise `worldd`.
- **Funnel refuses to start.** Check that MagicDNS and HTTPS certificates are
  enabled, Funnel is allowed by `nodeAttrs`, and the selected public port is
  443, 8443, or 10000. Tailscale may require an administrator to approve the
  first-time Funnel setup.
- **The browser reports a gateway origin or admission error.** Include the
  exact HTTPS origin in `--invite-gateway`, allow the ElseMesh app origin in
  `worldd`, and check that the signed node record reports the invited WorldID.
  Do not disable owner-pin or invite checks to work around a mismatch.
- **HTTPS works but the browser gateway will not stay connected.** Confirm the
  Funnel proxy forwards HTTP upgrade requests to `worldd`'s `/gateway` path and
  that WSS is used by the browser. A health-page response alone does not prove
  WebSocket or world admission works.
- **The host or Funnel is offline.** The invite cannot connect until both the
  host's Tailscale daemon and the `worldd` service are back online. Funnel
  does not add host availability or a service-level guarantee.

## Limits and relay alternative

Tailscale's [Funnel overview](https://tailscale.com/docs/features/tailscale-funnel)
documents Funnel as beta and applies non-configurable bandwidth limits, but
does not publish a numeric bandwidth allowance. The allowed public HTTPS ports
are fixed at `443`, `8443`, and `10000`. Funnel depends on the host, Tailscale
daemon, and Tailscale's relay infrastructure remaining available. Treat it as
a useful low-setup option, not an unlimited-capacity or availability
commitment. Funnel is available on Tailscale plans today; owners should
re-check current plan and product terms before relying on it.

Cloudflare Quick Tunnels are a separate temporary testing product, not a
comparable bandwidth allowance for Tailscale Funnel or a general limit for
all Cloudflare Tunnels. Cloudflare currently documents no uptime guarantee,
a limit of 200 in-flight requests per Quick Tunnel (additional requests
receive `429`), no Server-Sent Events support, and a hostname that changes
when the tunnel is recreated. Do not infer a 200-request limit for named
Cloudflare Tunnels from this Quick Tunnel limit. Neither vendor's published
figure provides a like-for-like monthly data-transfer allowance for comparing
asset bandwidth.

For higher or more predictable traffic, an ElseMesh relay/gateway could accept
an outbound authenticated connection from `worldd` and provide a stable public
HTTPS/WSS origin. The relay would route by WorldID and forward authorized
requests to the owning `worldd`; the worldd would remain the authority for
admission, manifests, and assets. Relay operators would need capacity and
bandwidth, so a no-cost deployment would require self-hosted or community-run
relays and would not promise unlimited capacity. This relay service is a
roadmap item (**0% done**), not an implemented Funnel substitute; see the
[implementation status](elsemesh-status.md) for its scope.

Other existing options remain available: a public HTTPS gateway managed by
the world owner, the configured resolver plus a signed public route, or a
temporary tunnel service for testing. All options must keep world content
behind `worldd` admission.

Official references, checked 2026-12-29: [Tailscale Funnel requirements and
limitations](https://tailscale.com/docs/features/tailscale-funnel), [the
Funnel CLI and allowed ports](https://tailscale.com/docs/reference/tailscale-cli/funnel),
[Tailscale HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates),
and [Cloudflare Quick Tunnel limitations](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).
