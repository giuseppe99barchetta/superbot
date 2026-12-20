# 0012: The primary Bot may ask to create Bots; the user approves each one

Date: 2026-12-20. Status: accepted.

## Decision

- botd makes a second random token at each start, `PRIMARY_BOT_TOKEN`, and puts it only in the environment of the primary Bot's runs (chat and tasks). Like `BOT_TOKEN`, it is never written to disk and changes at every restart, so there is no file to protect or rotate.
- `POST /api/bots` with that token is the only thing it adds. Every other endpoint treats it as the shared Bot token: changing, deleting Bots and settings stay the user's (403). The shared `BOT_TOKEN`, which every Bot has, still gets 403 on `POST /api/bots`.
- The server, not the client, asks the user: an approval card it writes itself ("Create a new Bot "N" (harness, model). Job: ..."), the same card as `botctl approve`, answerable only by the logged-in user in the app or in Telegram. Deny: 403. No answer within `ASK_TIMEOUT_SECONDS`: 408. Nothing is created in either case.
- Limits: at most 3 Bots a day from the primary token (counter `primary_creates:<YYYYMMDD>` in `kv`), a name not already taken (any case), job up to 2000 characters, harness and model validated as for the user. Name and limit are checked before the card and again, under a lock, after the approval.
- Every creation and every refused request from the primary is logged on stderr (`bots: ...`), with the outcome.
- `botctl bot create --name N [--harness] [--model] [--color] [--shape] [--job]` calls it with `PRIMARY_BOT_TOKEN` and waits for the answer.

## Why

- The user asked to create Bots by talking to the primary Bot. Giving it the shared token's rights would let any Bot create Bots; a separate token keeps that to one Bot, and the approval keeps the user in charge of each one.

## Limits

- All Bots run as the same OS user, so another Bot's process could in principle read the primary's environment (`/proc/<pid>/environ`). The token alone creates nothing: the user's approval, checked by the server, is the real gate.
- Without `AUTH_PASSWORD` the approval can be answered only in Telegram, as for `botctl approve`.
