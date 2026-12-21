# 0017: Model router v2: four levels, failure signals, shadow first

Date: 2026-12-21. Status: accepted. Extends [0015](0015-model-router.md): a policy without `version` is still read and applied exactly as described there.

## Decision

- `version = 2` in the policy selects v2 (`server/src/router/`). The decision is a pure Rust function (`decide_v2`): no model call. Still only tasks, one decision per run, stored in `route_log` with its reason.
- Four levels: `low`, `mid`, `high`, `critical`. No rule and no start may pick `critical`: only an escalation reaches it. Each Bot has a start, a range and `auto_escalate`.
- Order of precedence: a paused harness waits; a chain over its hard budget gets no new run; an explicit `--model` runs as given; then rules (`kind`, else whole phrases), the Bot's start, escalation, the Bot's range, the quota and cost caps (which win over `min_level`), the harness's model map, the fallback, shadow mode.
- Escalation only on concrete signals (failed tests twice, review rejected twice, no change in the repository, too complex, asked by the Bot). Never on the number of rounds. Errors a stronger model can't fix (network, quota, permissions, credentials, timeouts) never count; the list is fixed in code.
- Quota caps read only windows that exist (Claude and Codex, 5 hours and week), with the age of the reading. No reading or an old one is unknown, never zero.
- A context too big to resume becomes a handoff built from what's already stored (no summary call). A session id never moves between harnesses. Fallback to another harness is off by default, at most once per chain, never for `--model`, excluded Bots or reviews.
- Shadow mode is on for a new install, which therefore changes no model. An existing install stays on v1 off until the user converts and saves (`POST /api/router/convert` saves nothing).
- Weekly tuning proposes small changes from the router's own log, tries them in shadow, and applies them only on approval (or in `auto`, with limits and revert). Protected kinds are never lowered.
- Keys of the requested policy that can't change behaviour are refused with the reason, not ignored.

## Why

- v1 went up on `--escalate` or on the number of continues, and read only Claude's weekly window. Rounds are not evidence that a model is too weak.
- An LLM classifier or summarizer costs tokens, isn't reproducible, and the summary would come from the model that just failed.
- A log-only first period gives numbers on what would change before anything does.

## Limits

- Costs are API-equivalent estimates from built-in prices (checked 2026-12-20), not money billed on a subscription; a price change recomputes the past. Codex reports no cache writes. The shadow report prices the same tokens at both models.
- A model without a price counts in budgets at the dearest known rates, so an unknown model can stop a chain early but never pass unseen. The user sets its real price in `[prices]`.
- A task in a subfolder of a repository has no `no_progress` signal and no git part in its handoff: only a folder that is the top of its work tree is read.
- After a fallback the Bot runs without its own harness's skills.
- A downgrade to a version before v2 finds a policy it can't read and turns the router off (`router.error` in health).
- `botctl signal` and `escalate` trust the `from` of the body, as every Bot endpoint (same system user).
