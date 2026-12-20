# 0015: A deterministic router picks the model of each task from a policy the user writes

Date: 2026-12-20. Status: accepted.

## Decision

- `server/src/router.rs` decides a task's model and effort in Rust, with no model call. Only tasks, never the Bots' chats or routines: a model change on a long resumed session rewrites its whole context cache.
- Off by default and opt-in per Bot: the policy (TOML, one row in `router_policy`; none = the built-in `router_default.toml` with `enabled = false`) lists the routed Bots. Any other Bot keeps its own model.
- Precedence: an explicit `--model` (also inherited by `--continue` and retry of a manual task), then the router for a listed Bot, then the Bot's model.
- Rules name levels (`low`, `mid`, `high`, `max`), not models. Each harness maps levels to its models in `[levels.<harness>]`, so a rule can't send `opus` to a Codex Bot. Saving checks every model against the harness's own list; an empty list (not logged in) is refused.
- Signals, in order: `delegate --kind`, else whole words in the title and the first 2000 characters, else `start`.
- One decision per task, stored in `route_log` before its first run and kept by every later run (limit, requeue). A retry copies the level as a new chain.
- Chains (`--continue`) never go down. They go up one level, at most `max_steps` times and never past `high`, on `--escalate`, on the `escalate_after_rounds`-th continue, or when the Bot ran `botctl escalate` and its task ended `done` (then the server queues the continue itself, once per chain).
- Caps only lower what the router would pick on its own and never block a task: Claude's 7-day window over `claude_week_high` (no automatic `high`) or `claude_week_all` (no step up), the Bot over its daily budget, a group of Bots over its daily cost. The asker reads the cap in the result's header.
- `GET /api/stats` estimates the saving from verified costs and relative prices in the policy, as `est*` fields.

## Why

- The rule "sonnet by default, opus only for security, concurrency, migrations" was only in the coordinator's prompt: not enforced, not logged, no caps, and wrong model names reached Codex Bots.
- An LLM classifier costs tokens on every task and can't be explained or reproduced. The coordinator is already an LLM: it labels better with `--kind`.
- Switching harness when Claude's week is full was left out: a Bot has the sessions, skills and MCP of its own harness.

## Limits

- `words` rules are coarse ("token" in a UI task picks `high`); `--kind` wins, and the statistics show how often `words` decided.
- The saving is an estimate: another model uses a different number of tokens. With a subscription the real limit is the weekly window; the stats show tokens per model.
- Bots run as the same system user and could write the database, as they can already write `tasks.model`.
- Known limits, accepted: the E2 continue and a manual `--continue` of the same task can run together; `POST /api/tasks/{id}/escalate` trusts the `from` of the body (same system user as every Bot endpoint), so the worst case is one more step within `max_steps` and the caps.
