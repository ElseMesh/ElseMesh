# Telegram callback relay

This stateless Worker handles Telegram's registered redirect URI:

`https://elsemesh.org/api/auth/telegram/callback`

Telegram sends a short-lived authorization code and the accountd-generated
state to this path with a top-level `GET`. The Worker returns a no-store popup
page that forwards only those values with `postMessage` to the fixed
`https://elsemesh.org` opener. The browser then submits them to the same
world's accountd over its HTTPS gateway. Accountd performs the code exchange
with Telegram, verifies the ID token and PKCE proof, and issues the account
session. The Worker has no provider secret, does not exchange codes, and does
not handle account sessions or world data.

The handler accepts only `GET` on the exact callback path, bounds and validates
the callback parameters, escapes them before embedding them in the popup
script, and sets a restrictive CSP, `no-store`, and `no-referrer` headers. It
does not log the URL or query string.

## Local checks

```sh
npm ci
npm test
npm run deploy:dry-run
```

## Deploy

The pinned Wrangler config attaches only the callback path on the existing
`elsemesh.org` zone. Confirm the authenticated account and existing route
ownership before deployment:

```sh
npm exec wrangler -- whoami
npm run deploy:dry-run
npm run deploy
```

After deploying the Worker, register the exact redirect URI above in the
Telegram BotFather Login Widget settings. Configure accountd with
`ELSEMESH_TELEGRAM_CLIENT_ID` and `ELSEMESH_TELEGRAM_CLIENT_SECRET`, then put
the public client ID in `public/elsemesh-config.js` as
`telegramClientId`. The secret remains in the protected accountd environment.
