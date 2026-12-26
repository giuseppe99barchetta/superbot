# 0036: Meetings that start by themselves

Date: 2026-12-25. Status: proposed.

## Context

A meeting (ADR 0035) starts only when the user opens one. The user wants them also when they are needed: above all before big or important work, where agreeing on the approach may save a round of corrections, and also when work is stuck.

## Decision

- **Off unless the user turns it on** (`meeting_auto`). Under it each reason has its own switch.
- **A rule decides, never a model**: `meeting::matters`, on what `botctl delegate` says of the work. Security, concurrency, migration or protocol work (its `--kind`, or without one a word of its title), or over the usual time limit with a review. `--meeting yes|no` wins over the rule, not over the user's limits. Only new development handed out with `delegate`: never `ask`, night work, retries, project steps, reviews or corrections.
- **The work waits, but not for long** (`meeting_wait`, 15 minutes). `tasks.meet` says why, `tasks.meet_end` what came of it. The wait is a condition of `Db::ready`, counted from the end of what the work came after, so it ends even if the meetings' loop is dead. If the meeting can't be, for good, the work starts at once and says why.
- **The minutes are advice.** They go in the work's prompt before its task, which comes first where they differ. Its review doesn't get them.
- **When work is stuck**: a line refused three times or blocked, or two failures in a request, quiet for 10 minutes and with nothing open. The minutes go to the user in the main Bot's chat. Nothing starts.
- **Brakes, for both**: 2 a day, 4 hours between two, 20% of the plan's 5 hours and week left free, no key that could be billed, a free place, two Bots that can sit down. The second kind leaves the last meeting of the day to the first.
- **No chains.** Who speaks has no tools, a work has one meeting ever, and a request made of minutes (`Minutes of meeting #`) gets none.
- **The user may also ask the main Bot for one** (`botctl meeting`, 2026-12-26). It isn't a meeting by itself: the user's words are the reason, so the switch and the hours between two don't apply. All the rest does: the cap, the number a day (one count with the others), the room in the plan, one at a time, no tools, the notice and the stop in the app. The server lets it through only from a run of the main Bot that answers a message of the user, so never from a task, a routine or a result: a meeting's outcome, which comes back to the main Bot as a message, can't open another, and its request gets none by itself after. Whether the user really asked is up to the Bot: the server can't read that. The Bot writes the material, up to 12,000 characters: one that may hold a secret is refused.
- **What they read** is at most 8000 characters of what the work's Bot reads anyway. A piece that may hold a secret is left out whole.

New columns only, null in the rows that were there: a version before ignores them, and the work that waited starts.

## Limits

- They read no file: they know a specification only by the answer its Bot ended with.
- The words are looked for in the title only. Without `--kind` the rule sees little.
- Whether it saves more than it costs isn't known: about 55,000 tokens each, by estimate. Compare the rounds of the lines that had one (`meet_end = 'minutes'`) with those that the brakes left without.
