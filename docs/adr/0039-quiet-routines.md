# 0039: Routines that run once, stay silent, watch a command, or keep out of the chat's session

Date: 2026-12-27. Status: accepted.

## Context

A single date could only be a cron, which comes back every year. A routine that had nothing to say said so, with a notification. To watch something, a Bot had to start every time to look at it. And each run read the whole chat again.

## Decision

All of it is off by default: a routine that was there does what it did.

- **Once.** `at` is a minute on the server's clock, saved as `once_at` with the same cron, which is only for people and for an older version. The routine turns itself off in the transaction that starts it, so no crash makes it run twice. Missed with the server off, it catches up within 6 hours; later it is off and `skipped`, and "Run now" still starts it. A webhook spends it too, a test doesn't. To turn it on again it needs a new time.
- **Silence.** With `quiet` the Bot may answer `[SILENT]`. What it says is held until the run ends: if that went well and the signal is the last word, nothing is said and the routine's line leaves the chat too (`messages.status = 'silent'`), unless a card, a task or a note hangs on it. In every other case (error, limit, time over, stop) all it said shows, then the error. Nothing said means nothing unread and no notification, since those follow the bubble.
- **A check without a model.** With the condition `check` the server runs a command on the schedule. The Bot starts only if the output isn't the one of before, and isn't empty. The first look only notes it. The output reaches the Bot as untrusted data in the fence of ADR 0014, and never the chat or an event. When the command stops working the chat hears it once.
- **Only the user adds a command**: logged in, or by approving a card. The server writes the card, with the whole command, and saves exactly that. An approval for the whole request (ADR 0025) doesn't count. A restore takes the commands away: each has to be approved again.
- **A session of its own.** With `clean` the run starts a new session and leaves the chat's alone. The chat hears what it said as from a run that stepped aside (ADR 0032): the last result of each routine, 1,500 characters each, of the last 10.

## Rejected

- Deleting the routine after its run: its history and "Run now" would go.
- Only a flag on a yearly cron: what does it mean once skipped, or turned on again?
- Hiding the answer in the page: the notification and the unread mark would be there.
- Deciding by the exit code of the command: it looks like an error.

## Limits

- The approval covers the command line, not the files it calls: a Bot can change a script after the yes.
- It guards against mistakes and misleading texts, not against a hostile Bot: with the same Linux user it can write the database.
- The command has the user's network and permissions. The sandbox of the night work would stop the very things worth watching. Its environment has no token and no saved key.
- It has a minute, 64 KiB of output, and two run at a time. A process that leaves its group (`setsid`) outlives it.
- The fence lowers prompt injection, it doesn't remove it.
- The result of a task that a silent or clean routine gave out comes to the chat as always.
- botd killed in the middle of a quiet run loses what it held; the notice of the interruption shows.
- An older version runs a routine with a time of its own every year, says `[SILENT]` in the chat, and never starts one with a check.
