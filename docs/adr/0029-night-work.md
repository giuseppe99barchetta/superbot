# 0029: Night work

Date: 2026-12-24. Status: accepted. Off by default.

## Context

A plan's limits go unused at night, and small jobs with a clear test could be done then. The risks are using up what the user needs in the morning, paying for extra usage, repeating a mistake for hours, and trusting a Bot that says "done".

## Decision

- **One loop in botd** (`server/src/night.rs`), no routine and no model that decides. Three modes: off, observe (it only writes down what it would have started, and why not), active. An update never turns it on, and a restore turns it off.
- **Only listed jobs**, added by the user in Settings, in projects the user allowed. Adding one is the go-ahead for it. Bots can't add, allow or start any.
- **One job at a time**, only inside its hours, with no other work, no word from the user for 30 minutes, room on the machine, and the plan's limits read recently. Unknown or old limits mean no start. So does an API key, or a login that isn't a plan.
- **The rules are asked again at the last moment**: in the transaction that adds the task, and just before, during and after the tests. A Stop or a project taken back meanwhile starts nothing and costs no attempt. Tests held up by their project don't hold up other jobs.
- **Caps**: starts and points of the weekly limit for a night, minutes for a job, and a share of the 5-hour and weekly limits that is always kept.
- **It stops at once** when the user writes, other work comes, the hours end, a limit is met or can't be read any more, or on Stop. The work stays in its folder; a job starts at most twice.
- **botd runs the tests, not the Bot**: on a copy of the job's files, in `bwrap` with no network, no home and an empty environment. "Completed" means they passed, still not reviewed. No test command, changed tests or test settings, or skipped tests: "to check".
- **On its own branch**, in its own worktree. By default without commits. Nothing is pushed or merged.
- The morning report is made of the log, without a model.

## Limits

- **These are brakes, not isolation.** All Bots run as one Linux user, so a Bot could write to the database, or undo the settings that keep git from pushing. Writing code at night safely needs a separate instance.
- Extra usage turned on in an AI account can't be seen from here: the user turns it off there.
- A plan's percentages are whole points and include every other use, so a night can go about one point over. When the week begins again during a night, nothing more starts on that harness until the next one, also after a restart. That is seen only if a reading falls in between.
- Codex's limits are only seen while Codex works, so its jobs start rarely.
- The signs of changed tests are read from names and lines: they miss some, and cry wolf at times.
