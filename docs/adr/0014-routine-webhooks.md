# 0014: Routines start from webhooks with a secret URL, the body reaches the Bot as fenced data

Date: 2026-12-20. Status: accepted.

## Decision

- `POST /hooks/<token>` (or `POST /hooks` with the token as Bearer) starts a routine. The route sits before the login middleware and outside `/api/`: it gets the Host check, skips the login, and no existing route or the middleware changes.
- The token is 256 random bits; only its SHA-256 is stored, looked up by hash. It shows once at creation or rotation. Optional GitHub signature (`X-Hub-Signature-256`): the HMAC secret must be stored in clear to verify it.
- Order in the handler: per-address limiter, token, routine on, body (256 KiB, UTF-8), signature, then one `BEGIN IMMEDIATE` transaction that dedups by delivery id, applies 30 runs an hour per webhook and 3 waiting runs per routine, reads the routine again and queues the message and the `routine_runs` row together.
- Runs queue, never merge: dropping all but the last would lose events silently. The cron's run condition doesn't apply to an outside event; only `enabled` does.
- The body is kept in `routine_runs`, not in the message: out of the chat, the search and the live updates. The prompt fences it with a nonce per run and says it is untrusted data.
- Only the logged-in user creates, rotates and tests webhooks. Bots may list, revoke and read runs: reducing access needs no login, and a token handed to a Bot would be a lasting way in from outside while their approvals can be bypassed (same system user).
- Backups drop signed webhooks (the secret) and keep unsigned ones (only a hash).

## Why

- Routines ran only on a schedule. Users want GitHub, Home Assistant or a script to start one. GitHub can't send custom headers, so the token must fit in the URL.
- `/api/hooks/...` would need an exception in the login middleware for every route; a separate port would need new config and proxy rules.

## Limits

- Prompt injection from the body is lowered, not removed: the app tells to use `botctl approve` for irreversible actions.
- The token is in the proxy's access log unless `/hooks/` is left out or the Bearer form is used.
- Without a delivery id anyone with the URL can replay a body, within the limits. GitHub's Redeliver is a duplicate; use Test.
- The HMAC secret is readable by the Bots until botd runs as its own system user.
