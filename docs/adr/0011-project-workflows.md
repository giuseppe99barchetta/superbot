# 0011. Project workflows and monitoring

Accepted. Changed by 0023: the plan and the notes are on the server, and a workflow names its project by id.

## Context

The existing task runner already handles worker limits, task directories, failure propagation and forwarding results to dependent tasks. Project workflows need to use those same rules.

## Decision

A signed-in user can submit up to 16 steps. Each may start immediately or follow one earlier step. The server validates the entire graph and inserts the tasks together in a SQLite transaction. A client ID makes retrying an unconfirmed submission idempotent during the existing message retry window.

The lead Bot receives task replies. Automatic assignment uses active run count plus steps already assigned in this submission. Hidden Bots and the lead are excluded. Results pass along dependency edges. Failed dependencies follow the existing task cancellation rules.

A saved graph lives on the current device under the project name. Project notes are included in each project message and workflow task. Removing notes later leaves earlier messages and task records intact. Server copies include the notes when explicitly saved.

Mission Control shows live task and chat output and a session log of the latest 150 status changes. Usage figures are API equivalents. The scheduled report is a built-in routine using the reserved instruction `/superbot usage-report`. It reads per-Bot counters from the preceding 24 hours and posts a chat message without invoking an agent.

## Consequences

Users run project graphs manually. Scheduled single-Bot jobs and reports use the existing scheduler. Task alerts require a browser tab with notification permission. Artifact edits stay in the temporary editor until downloaded.
