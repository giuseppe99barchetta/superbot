# 0025: One approval for a whole request

Date: 2026-12-23. Status: accepted.

## Context

`botctl approve` answers only the process that waits. When one request passes through several Bots, each asks again, because a yes quoted in a task's text proves nothing.

## Decision

- **The approved card is the permission.** `botctl approve --work "<all you will do>"` posts an approval card with `work: true`. Approve writes `until`, 3 days later (`WORK_DAYS`). No table, no migration: an older binary shows it as a normal approval.
- **It covers its thread**: the request and every task it led to (ADR 0020). `botctl approved` prints what still holds, from the server, whole. The prompt only says that there is something to read, never what: another Bot could imitate a text there.
- **Only the chat that got the user's request can ask**: not a task, a routine, a webhook, nor a result of what those asked for.
- **A Bot can't widen it.** `botctl thread` is refused if either thread has such an approval, given or still asked. The user can still move and merge.
- **Nor write in the user's name there.** With a Bot's token, a message can't go on with a thread nor answer a card, approved or not: one sent just before the yes would profit from it too. It can still open a thread of its own.
- **The yes says what the user was told**: the page sends the days it showed (`workDays`). Without them, or with others, the server refuses and the card stays open. So a page left open since before this never gives 3 days with its ordinary confirm.
- **A Bot asks only for itself.** `approve`, `handoff` and `update` need the key of a run of that Bot at work (`BOT_RUN_KEY`), as secrets do (ADR 0027): a `BOT_ID` alone can be written by anyone. So do creating, changing and deleting a routine: a Bot its own ones, the primary Bot everyone's, the user all of them in the app.
- **It ends** after 3 days, when the user withdraws it, or with a restore from a backup, which might bring back one withdrawn since. A restart keeps it.
- The card, the confirm and Telegram all say that it covers the whole request, and for how long. On the page that line is apart from the Bot's text, which can't imitate it.

## Limits

- It informs the Bots and blocks nothing: the server doesn't see a `git push`. Withdrawing stops no command that already runs.
- Bots share one system user: a hostile one can write in the database. This guards against mistakes and against instructions hidden in a text.
- The run's key is in the environment of its commands, which the other Bots' processes can read: it stops mistakes and hidden instructions, not a hostile Bot.
- What always needs its own yes (purchases, deleting data, new access) is in the Bots' rules, not in the code.
- Without `AUTH_PASSWORD` a call with no token counts as the user's, as for notes (ADR 0021): set one to keep Bots out.
- Withdrawing needs the app and `AUTH_PASSWORD`; Telegram has no command for it.

## Rejected

- A table of permissions: it would repeat the card.
- An automatic yes when a text looks alike: the server can't judge that.
- Tying it to the first message only: it would be lost as soon as the user answers a question.
