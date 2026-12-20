# 0012: The primary Bot may ask to create Bots; the user approves each one

Date: 2026-12-20. Status: accepted.

## Decision

- botd makes a second random token at each start, `PRIMARY_BOT_TOKEN`, and puts it only in the environment of the primary Bot's runs (chat and tasks). Like `BOT_TOKEN`, it is never written to disk and changes at every restart, so there is no file to protect or rotate.
- `POST /api/bots` with that token is the only thing it adds. Every other endpoint treats it as the shared Bot token: changing, deleting Bots and settings stay the user's (403). The shared `BOT_TOKEN`, which every Bot has, still gets 403 on `POST /api/bots`.
- The server, not the client, asks the user: an approval card it writes itself, the same card as `botctl approve`, answerable only by the logged-in user in the app or in Telegram. It says who asks and from where (the user's chat, a routine, or task #N from Bot X) and every field the Bot will get, whole: name, harness, model, color, shape (picked before the card when not given) and the full job. Deny: 403. No answer within `ASK_TIMEOUT_SECONDS`: 408. Nothing is created in either case.
- Stricter fields than for the user, refused with 400 before any card, so the card never hides, cuts or drops anything: name up to 40 ASCII letters, digits, spaces, `-` or `_`; model up to 60 ASCII characters; color and shape valid when given; job up to 2000 characters without control characters other than new lines. Names are unique ignoring case (Unicode lowercase).
- Limits: one request waiting for the user at a time; at most 6 cards a day (denied and unanswered count) and 3 Bots a day (`kv` counters `primary_asks:` and `primary_creates:<YYYYMMDD>`, UTC day); 429 beyond. Name and the creation limit are checked before the card and again, under a lock, after the approval.
- Every creation and every refused request from the primary is logged on stderr (`bots: ...`), with the outcome.
- `botctl bot create --name N [--harness] [--model] [--color] [--shape] [--job]` calls it with `PRIMARY_BOT_TOKEN` and waits for the answer.

## Why

- The user asked to create Bots by talking to the primary Bot. Giving it the shared token's rights would let any Bot create Bots; a separate token keeps that to one Bot, and the approval keeps the user in charge of each one.

## Limits

- All Bots run as the same OS user, so another Bot's process could in principle read the primary's environment (`/proc/<pid>/environ`). The token alone creates nothing: the user's approval, checked by the server, is the real gate.
- Without `AUTH_PASSWORD` the approval can be answered only in Telegram, as for `botctl approve`.
- Tasks other Bots hand to the primary run with its token too, so any Bot can ask the primary to create one; the card names that task and its Bot.
- If the user makes another Bot primary, runs of the old primary still going keep the token until they end. The card always goes to the current primary's chat.
