# 0033: Lines: work, review and fixes without the asker in between

Date: 2026-12-25. Status: accepted. Changes 0005 ("the coordinating Bot decides the steps").

## Context

Every step of a job came back to the main Bot, whose chat is the most expensive one: a job of ten tasks was ten turns there. Fixes often started in a new session, so the author read everything again. And a task that waited for a review started when the review was *done*, whatever it said.

## Decision

- **A line** is a work, its review, and the fixes the review asks for: `botctl delegate --review <Bot>`. Its steps are ordinary tasks, tied by `after` and `continues`. No new table and no second orchestrator: how it stands is read from its tasks.
- Three columns in `tasks`: `line` (the id of the first work), `review`, `verdict`. A version before them ignores them.
- **The verdict is said, not guessed**: `botctl verdict approved|minor|changes|blocked`, from the run that does the review, proved by its key. The server adds the commit and whether something wasn't committed. The last one before the run ends counts, and only if the run ends well. No verdict is never an approval.
- **The next step is stored before the review ends**, work and review in one transaction, and waits for it. A crash or a stop in between takes it down with the review: nothing runs twice.
- **Three reviews at most**, then the user decides. `--continue --review` goes on in the same line, so the count holds, also after work done by hand.
- **One message, at the end.** What waits with `--after` waits for the approval of the whole line, or is cancelled. If the line goes on before that has started, or before a usage limit puts it back in the queue, it waits for the new approval.
- A line publishes nothing: that is a task after it.

## Rejected

- A table for lines: a second copy of what the tasks say, to keep true at every crash.
- Reading the verdict from the review's text: a model that judges the judge.
- A new session for every review: a fresher eye, but it reads everything again.
- Small fixes made by the reviewer: whoever judges doesn't write.

## Known limits

- All Bots are one system user: the key of a run guards against mistakes, not against a Bot that wants to cheat.
- A retry from the app makes a task outside the line: its result goes to the asker, with no review.
- Before going back to an older version, cancel the open lines: there they are plain chains, and what waits starts when the review ends.
