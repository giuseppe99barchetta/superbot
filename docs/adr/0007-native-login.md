# 0007: The app has its own login; sessions are cookies backed by the database

Date: 2026-12-18. Status: accepted.

## Decision

- The browser logs in on the app's own page (`POST /api/login` with `AUTH_PASSWORD`), not through the browser's HTTP Basic popup. botd never sends `WWW-Authenticate`.
- A login is an `HttpOnly; SameSite=Strict` cookie with 256 random bits. The database keeps only SHA-256 of the token and the password (`sessions` table, additive), so a database copy can't log in, and a new password ends every session. Sessions end 30 days after the login and after 7 days without the user's input (settings `session_days`, `session_idle_days`): the page sends with every request the seconds since its last key, click or wheel (`X-SuperBot-Idle`), so polls and the live stream never renew a session.
- `Secure` (with the `__Host-` prefix) unless the Host is a loopback name over plain HTTP: plain HTTP is for the server itself only.
- With the cookie, writes need a custom header (`X-Requested-With: SuperBot`) and an `Origin` that matches the Host, and nothing counts cross-site (`Sec-Fetch-Site`).
- Failed passwords (login and Basic) wait progressively per address (the proxy's `X-Forwarded-For` only from a local peer) and overall.
- HTTP Basic and the Bots' Bearer token still work, sent up front, for `botctl`, scripts and deploys. Basic from a browser (any request with `Sec-Fetch-Site`/`-Dest`/`-User`, an `Origin` or a `Mozilla/` User-Agent: Chromium sends no Fetch Metadata over plain HTTP outside loopback) is ignored: a browser resends a Basic it once had by itself, so a logout wouldn't end its access.

## Why

- The popup can't be styled, has no logout, keeps the password in the browser until it quits, and sends it on every request.
- Sessions in the database survive restarts and can be ended one by one or all together, without new dependencies beyond SHA-256 (`sha2`).

## Not done

- Passkeys or a second factor: to be weighed after this.
- One user only: no accounts, the password is still `AUTH_PASSWORD`.
