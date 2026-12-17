# 0004: Bots delegate without waiting

Date: 2026-12-17. Status: accepted.

## Decision

- A Bot hands work to another Bot with `botctl delegate` and finishes its turn. The result arrives later as a new message that starts its next turn.
- Each delegation is a row in the `tasks` table, with the id of the message that carries it. A task ends once, and its outcome is delivered once: to a waiting `ask`, or as a message.
- User messages go ahead of results, and results ahead of routines.
- `botctl ask` still waits, except for the main Bot. `--wait` always waits.
- A task cut off by a restart is reported as interrupted and never re-run.

## Why

- A Bot that waited for another one was blocked for minutes, and the user couldn't reach it.
- The message queue already survives restarts and starts turns. Results as messages reuse it, with no second scheduler and no polling.
- It lives in the server and `botctl`, so it works the same on every harness.
- Re-running could repeat an action like sending an email. The asker can check what happened and decide.

## Limits

- A Bot doing a task for another Bot can't delegate, because its own answer goes out when its turn ends. It can use `ask --wait`.
- A Bot still runs one task at a time.
- Results over 20,000 characters are cut in the message. `botctl task <id>` has the full text.
- All Bots share one API token, so the asker check on `cancel` prevents mistakes, not attacks.
- A session started before this change keeps its old instructions. Its `botctl ask` still works, and no longer waits for the main Bot.
