# 0019: One page for who uses the machine, with fixed rules for advice

Date: 2026-12-21. Status: accepted.

## Decision

- The page asks the same rule that starts tasks (`Load::room`), so what it says can't differ from what happens.
- Only the admin's instance shows it. The others publish their numbers and Bots' names in `<port>.use`, a file apart from `<port>.json` so older versions never read it.
- One look at `/proc` every 10 seconds serves the rule and the page. A Bot is found by the `BOT_ID` its processes inherit; the person's total is the service's cgroup, else the sum of its processes.
- History is in `load.sqlite`, not in `app.sqlite`: a new table there would make backups unreadable by the previous version.
- The code writes facts, limits and advice. A local model may only explain them: it gets no names, and its answer is shown as text, with a label, or dropped if it has a number that isn't in the facts.

## Limits

- Limits of the suggestions are starting values, constants in `system.rs`.
- A process that starts and ends between two looks shows only in the service's total ("Not matched to a Bot").
- The check on numbers doesn't catch a wrong meaning; hence the label.
