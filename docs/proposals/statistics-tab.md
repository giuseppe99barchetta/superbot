# Proposal: Statistics tab

Status: built (Settings > Statistics, `GET /api/stats`). Not built from this list: per-Bot trend charts, and the compaction savings estimate (it stays in `tools/usage-diag.py`). No LLM call anywhere: every number is a count or a sum of what the harnesses already report, and every suggestion is a fixed rule.

## Where
A new section **Statistics** in Settings (`SettingsView.svelte`), next to Budget. It reuses the side nav, the `head()` snippet, and the existing tokens and cards, so it looks like the rest. Server-side one read-only endpoint, `GET /api/stats?days=N&bot=&harness=&model=&effort=`, user-only like the settings endpoints. It loads when the section opens, with a Refresh button. No timer, no polling, no stream. No new dependency: charts are plain inline SVG (sparkline bars), tables are tables.

## Real or estimated
Every figure carries one of three marks, and a short legend sits under the title:
- **Measured**: reported by the harness (tokens, API calls, cache read/write, tool output sizes, rate-limit use).
- **API-equivalent**: cost the API would charge. Never shown as money spent on a subscription. Verified (exact or session delta) and unverified (older rows) are two numbers, never summed.
- **Estimate**: anything derived (tokens from characters, compaction savings, a suggestion's saving). Labelled "est." and says how it was made.

## Sections, top to bottom
1. **Overview**: period picker (24 h, 7 d, 30 d), runs, tasks done, tokens in/out, API-equivalent cost (verified | unverified), compaction count, interrupted runs. Each with the change against the previous period of the same length.
2. **Rate limits**: for each window (5 hour, 7 day) the use as a percent, status, and the reset time, plus a small history line. See below.
3. **Where it goes**: a table with a group switch Bot | Model | Harness | Effort. Columns: runs, input (ordinary), cache read, cache write, output, cost. A bar behind each row shows its share.
4. **Per completed task**: median and p90 of API calls, tool calls, tokens re-read, and cost; the five most expensive tasks (title, Bot, calls, peak context, cost).
5. **Context**: per-call context growth of the five heaviest sessions (sparkline), share of cost by context size (<50k ... >=250k), calls past 100k/150k/200k, compactions with trigger and before/after tokens.
6. **Tools**: calls and result size per tool (p50, p95, share of result tokens), repeated Bash commands and repeated test runs.
7. **Anomalies**: runs that ended `stopped`, `timeout`, `limit`, `error`, `lost_session`; runs with no usage; zero-token rows; retries. A count each, and a link to the task.
8. **Suggestions**: see below.
9. **Filters**: Bot, harness, model, effort, and the period, kept in the URL hash so a view can be shared.

On a phone the sections stack as the other Settings sections do. Tables scroll sideways inside their card.

## Suggestions (rules, no model)
A suggestion appears only when its rule fires, shows the evidence numbers, and says whether the saving is measured or estimated. First rules:
- one Bot or model is over half of the cost;
- sessions that grew past 200k with no compaction, and the cost share of calls beyond it (estimate, from the simulation in `tools/usage-diag.py`);
- Bash output is most of the tool-result tokens;
- many replies to a coordinator within five minutes of each other;
- a high share of runs ends in `timeout` or `error`;
- the fixed first context is large (tools, MCP, skills): points to the context profiles proposal;
- unverified cost is present (old rows), or a harness reports no cost (Codex): says why a number is missing.
Never says "switch model" or changes anything itself.

## Rate-limit history, natively
Claude Code already emits a `rate_limit_event` on every run: `utilization`, `resetsAt`, and `status` for the `five_hour` and `seven_day` windows (checked on the installed version; the adapter now drops it). Proposal: the Claude adapter turns it into an event; the runner stores a row `rate_limit(created_at, window, utilization, resets_at, status)` only when a value moved by at least one point or the window reset, so the table stays small. It costs nothing: the data comes with the run. Codex has no such event in its stream, so its rows are absent and the section says so. Retention follows `usage_turn_days`.

## Server changes it needs
- `GET /api/stats`, aggregates from `usage`, `usage_turn`, `tasks`, and the new `rate_limit` table; old rows without the newer columns count as "not measured" and say so.
- `AgentEvent::RateLimit`, one table, one hourly prune.
- Tests: the endpoint on a fixture, each rule with a firing and a quiet case, the sections render with empty data.

## Not included
Per-message text, prompts, file paths, or titles beyond what the Tasks view already shows. No export, no alerts (the budget alert stays where it is).
