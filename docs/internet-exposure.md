# Internet exposure and gateway security

## Browser site

The static browser application is public. Invite tickets are credentials and
belong in the URL fragment, not the query string: fragments are not sent in the
initial request to the website host or CDN. The app removes the fragment from
browser history after parsing it, and the page sets a no-referrer policy before
loading subresources. The Cloudflare zone for
the site also applies `no-referrer`, `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, one-year HSTS, and an enforced CSP. The CSP
limits scripts to same-origin code plus the Google and Facebook sign-in
libraries, blocks plugin objects and injected base URLs, and prevents framing.
It allows HTTPS/HTTP/WebSocket connections because invite-selected world
gateways can be on different hosts; those endpoints still require signed
provider verification and invite admission. Styles allow inline declarations
for existing pages. Keep third-party and world content out of script execution
paths. The Cloudflare zone rule excludes the Telegram callback path so its
nonce-based CSP remains intact. These headers are Cloudflare configuration and
must be kept in sync with this policy when the zone is changed.

## Public resolver

WorldID lookup is intentionally public so an invite can locate its provider.
The resolver returns signed route records only, never a world manifest, asset,
or admission credential. ZeroTier private locators are restricted to IPv4
addresses in `172.22.0.0/16`.

The Worker applies a per-IP rate-limit binding to public lookups. Cloudflare's
binding is approximate and per edge location, so it is abuse control rather
than a strict global quota. Each lookup also scans at most 256 provider-index
keys, bounding KV work independently of the rate limiter.

## World gateways

Cloudflare Tunnel, Tailscale Funnel, and operator-managed HTTPS gateways are
public transports. Funnel membership, request IPs, and tunnel URLs do not
authenticate a player. `worldd` requires an invite or accepted portal handoff
before it returns manifests, assets, regions, or gameplay. Health and signed
provider-route metadata are public liveness/discovery data.

WebSocket, browser-host, and optional WebTransport connections share the
worldd gateway's process-local admission limits: at most 128 active browser
connections, eight per client address, and 30 new connections per client per
minute. WebTransport permits at most three concurrent request streams per
session. These limits bound ordinary application work; they are not a
volumetric DDoS defense and do not coordinate across multiple worldd
processes.

Keep the worldd HTTP listener on loopback behind an HTTPS/WSS gateway. If a
world owner exposes the native libp2p or WebRTC UDP listeners directly, open
only the ports needed for that hosting mode in both the host firewall and
edge router. A listening socket alone does not establish that it is reachable
from the public Internet; verify the host firewall, router/NAT, and public
address separately.
