# 0005: Tasks run in workers, next to the conversation

Date: 2026-12-17. Status: accepted. Who decides the steps after a review: changed by ADR 0033.

## Decision

- Each task from another Bot runs as a worker: a new harness session with the Bot's identity, model, and memory. The Bot's conversation keeps its own session and queue.
- A worker is a row in `tasks`, not a new kind of Bot. Its status, folder, and session live there.
- The scheduler runs when something changes: a new task, or the end of a run. It has limits in all, per Bot, and per harness, and no timer.
- Tasks get their own folder, or a git worktree with `--repo`. Shared folders and named locks are never used by two tasks at once.
- `--after` and `--continue` are enough for plan, build, review, and correct. The coordinating Bot decides the steps. There is no workflow engine.
- The request a task comes from is the border: results, sessions, and repeated commands stay within it.
- One run of a Bot uses its screen. The others get an invisible browser without sign-ins.

## Why

- One queue per Bot meant that a long task blocked the Bot for everyone, the user included.
- Parallel runs can't share a harness session. A new one per task also keeps a review independent from the work it reviews.
- The cost is memory, since each worker is a harness process. Limits keep that predictable.

## Limits

- Not a sandbox: all workers are the same Linux user, with the same files, sign-ins, and keys. Folders and locks only hold for tasks that declare them.
- A worker doesn't see the Bot's chat. The task's text must carry the context.
- Worktrees pile up until somebody removes them.
- Before going back to an older version, cancel the queued tasks: it would run them in the Bots' chats.
