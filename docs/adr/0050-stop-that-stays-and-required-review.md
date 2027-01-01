# 0050: A stop that stays, and reviews the server requires

Date: 2027-01-01. Status: accepted. Both off by default; only the logged-in user turns them on or off.

## Context

`/stop` cancelled what was open, but the next message, routine or restart could start work again. A review (ADR 0033) happened only when the delegating Bot asked for it: a rule in a prompt.

## Decision

- **Stop everything** (`halted`, Settings or Telegram's second /stop button). Turning it on does what /stop does and stops the runs of the chats. While it's on nothing new starts: tasks stay queued, messages from routines, webhooks and Bots wait, routines don't fire, meetings and night jobs don't start. The user's own messages are still answered. It survives a restart, and only the user lifts it.
- **Require a review** (`require_review`). botd refuses a delegation with `--repo` or `--dir`, or a follow-up of such work, without `--review`. The line (ADR 0033) then gives the rest: nothing after it starts, and it isn't "approved", without an approving verdict of another Bot.

## Limits

- Brakes, not isolation: all Bots are one system user. A Bot can still change files from its chat or from a task given no folder, and could write to the database.
- Not under the review rule: night jobs (their result is "to check"), the user's comments on a task's changes, and retries of a task already accepted.
- After a line's 3 reviews, more work on it is refused while the rule is on: the user decides.
- On resume, what waited starts, the reports of the cancelled tasks too.
