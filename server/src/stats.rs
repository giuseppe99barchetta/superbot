//! Numbers for the Statistics page: sums and counts of what the runs reported, plus fixed rules that point at what to look at.
//! Nothing here calls a model. What is measured and what is estimated is told by the field names: `est*` is an estimate.

use crate::db::Db;
use rusqlite::params;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Default)]
pub struct Filter {
    pub bot: Option<String>,
    pub harness: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub project: Option<String>,
}

// ?1 from, ?2 to, ?3 bot, ?4 harness, ?5 model, ?6 effort, ?7 project: its id, or `none`.
fn project() -> String {
    format!("coalesce({}, 'none')", crate::projects::OF_USAGE)
}
fn filter() -> String {
    format!("u.created_at >= ?1 AND u.created_at < ?2 AND (?3 IS NULL OR u.bot_id = ?3) AND (?4 IS NULL OR u.harness = ?4)
  AND (?5 IS NULL OR coalesce(u.model, 'default') = ?5) AND (?6 IS NULL OR coalesce(u.effort, 'default') = ?6)
  AND (?7 IS NULL OR {} = ?7)", project())
}
const SUMS: &str = "'runs', COUNT(*), 'input', coalesce(SUM(u.input), 0), 'output', coalesce(SUM(u.output), 0), 'cacheRead', coalesce(SUM(u.cached), 0),
  'cacheCreate', SUM(u.cache_create), 'costUsd', SUM(u.cost_run), 'costUnverifiedUsd', SUM(CASE WHEN u.cost_basis IS NULL THEN u.cost_usd END),
  'apiCalls', SUM(u.turns), 'compactions', SUM(u.compactions)";

fn pct(v: &mut [f64], p: f64) -> Option<f64> {
    v.sort_by(|a, b| a.total_cmp(b));
    v.get(((v.len() as f64 * p) as usize).min(v.len().saturating_sub(1))).copied()
}

pub fn stats(db: &Db, from: i64, to: i64, f: &Filter) -> Value {
    // Before the lock below: prices for the router's estimate, from the policy in force (or the built-in one).
    // A v1 policy gives relative weights; with v2, USD prices (only their ratio counts here).
    let policy = crate::router::load(db).unwrap_or_else(|_| crate::router::Any::V1(crate::router::Policy::parse(crate::router::DEFAULT).unwrap_or_default()));
    // Model lists only for v2, which stores aliases but prices ids.
    let lists: Vec<_> = match &policy {
        crate::router::Any::V1(_) => Vec::new(),
        crate::router::Any::V2(_) => crate::adapters::NAMES.iter().flat_map(|h| crate::adapters::models(h)).collect(),
    };
    let price = |m: &str| match &policy {
        crate::router::Any::V1(p) => p.price_of(m),
        crate::router::Any::V2(p) => p.price(crate::router::find(&lists, m).map_or(m, |o| &o.id)).map(|x| x.input),
    };
    let (w, project) = (filter(), project());
    let c = db.c();
    use rusqlite::types::Value as V;
    let text = |o: &Option<String>| o.clone().map_or(V::Null, V::Text);
    let p = |from: i64, to: i64| rusqlite::params_from_iter([V::Integer(from), V::Integer(to), text(&f.bot), text(&f.harness), text(&f.model), text(&f.effort), text(&f.project)]);
    let one = |sql: &str, from: i64, to: i64| -> Value {
        c.query_row(sql, p(from, to), |r| r.get::<_, String>(0)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null)
    };
    let many = |sql: &str| -> Vec<Value> {
        let mut s = match c.prepare(sql) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("statistics: {e}");
                return Vec::new();
            }
        };
        s.query_map(p(from, to), |r| r.get::<_, String>(0)).map(|rows| rows.flatten().filter_map(|x| serde_json::from_str(&x).ok()).collect()).unwrap_or_default()
    };
    let total = one(&format!("SELECT json_object({SUMS}) FROM usage u WHERE {w}"), from, to);
    let before = one(&format!("SELECT json_object({SUMS}) FROM usage u WHERE {w}"), from - (to - from), from);
    let by = |key: &str, name: &str| {
        many(&format!(
            "SELECT json_object('key', {key}, 'name', {name}, {SUMS}) FROM usage u LEFT JOIN bots b ON b.id = u.bot_id WHERE {w} GROUP BY {key}
             ORDER BY coalesce(SUM(u.cost_run), 0) DESC, SUM(u.input) + SUM(u.output) DESC LIMIT 30"
        ))
    };
    let groups = json!({
        "bot": by("u.bot_id", "coalesce(b.name, u.bot_id)"), "model": by("coalesce(u.model, 'default')", "coalesce(u.model, 'default')"),
        "harness": by("u.harness", "u.harness"), "effort": by("coalesce(u.effort, 'default')", "coalesce(u.effort, 'default')"),
        "project": by(&project, &format!("coalesce((SELECT p.name FROM projects p WHERE p.id = {project}), 'No project')")),
    });
    // Per finished task: the runs of one task together.
    let tasks = many(&format!(
        "SELECT json_object('id', u.task_id, 'bot', coalesce(b.name, u.bot_id), 'runs', COUNT(*), 'apiCalls', SUM(u.turns), 'toolCalls', SUM(u.tool_results),
           'peakContext', MAX(u.ctx_last), 'costUsd', SUM(u.cost_run), 'tokens', SUM(u.input) + SUM(u.output)) FROM usage u LEFT JOIN bots b ON b.id = u.bot_id
         WHERE {w} AND u.task_id IS NOT NULL GROUP BY u.task_id ORDER BY coalesce(SUM(u.cost_run), 0) DESC, SUM(u.input) DESC LIMIT 2000"
    ));
    let col = |k: &str| -> Vec<f64> { tasks.iter().filter_map(|t| t[k].as_f64()).collect() };
    let spread = |k: &str| json!({ "p50": pct(&mut col(k), 0.5), "p90": pct(&mut col(k), 0.9) });
    let per_task = json!({ "tasks": tasks.len(), "apiCalls": spread("apiCalls"), "toolCalls": spread("toolCalls"), "costUsd": spread("costUsd"), "tokens": spread("tokens"),
                           "peakContext": spread("peakContext"), "top": tasks.iter().take(5).collect::<Vec<_>>() });
    // Context: where the runs ended, how many calls ran with a big context, the sessions that grew most.
    let bucket = "CASE WHEN u.ctx_last < 50000 THEN '<50k' WHEN u.ctx_last < 100000 THEN '50-100k' WHEN u.ctx_last < 150000 THEN '100-150k' WHEN u.ctx_last < 200000 THEN '150-200k' WHEN u.ctx_last < 250000 THEN '200-250k' ELSE '250k+' END";
    let buckets = many(&format!("SELECT json_object('bucket', {bucket}, 'runs', COUNT(*), 'costUsd', SUM(u.cost_run)) FROM usage u WHERE {w} AND u.ctx_last IS NOT NULL GROUP BY {bucket}"));
    let calls_past = one(
        &format!("SELECT json_object('total', COUNT(*), 'over100k', coalesce(SUM(t.ctx > 100000), 0), 'over150k', coalesce(SUM(t.ctx > 150000), 0), 'over200k', coalesce(SUM(t.ctx > 200000), 0),
                   'over250k', coalesce(SUM(t.ctx > 250000), 0)) FROM usage_turn t JOIN usage u ON u.id = t.usage_id WHERE {w}"),
        from,
        to,
    );
    let sessions = many(&format!(
        "SELECT json_object('bot', coalesce(b.name, u.bot_id), 'task', MAX(u.task_id), 'runs', COUNT(*), 'apiCalls', SUM(u.turns), 'firstContext', MIN(u.ctx_first), 'peakContext', MAX(u.ctx_last),
           'compactions', SUM(u.compactions), 'costUsd', SUM(u.cost_run)) FROM usage u LEFT JOIN bots b ON b.id = u.bot_id
         WHERE {w} AND u.session_id IS NOT NULL GROUP BY u.session_id ORDER BY coalesce(SUM(u.cost_run), 0) DESC, MAX(u.ctx_last) DESC LIMIT 8"
    ));
    // Tools: calls and result size per tool, from the per-run tool lists.
    let mut tools: BTreeMap<String, [u64; 2]> = BTreeMap::new();
    {
        let mut s = c.prepare(&format!("SELECT u.tools FROM usage u WHERE {w} AND u.tools IS NOT NULL LIMIT 20000")).unwrap();
        for t in s.query_map(p(from, to), |r| r.get::<_, String>(0)).unwrap().flatten() {
            for (k, v) in serde_json::from_str::<BTreeMap<String, [u64; 2]>>(&t).unwrap_or_default() {
                let e = tools.entry(k).or_default();
                e[0] += v[0];
                e[1] += v[1];
            }
        }
    }
    let tool_bytes: u64 = tools.values().map(|v| v[1]).sum();
    let mut tool_list: Vec<_> = tools.into_iter().collect();
    tool_list.sort_by_key(|(_, v)| std::cmp::Reverse(v[1]));
    let tool_list: Vec<Value> = tool_list.iter().take(12).map(|(k, v)| json!({ "tool": k, "calls": v[0], "resultBytes": v[1], "estTokens": v[1] / 4 })).collect();
    // Runs that did not end well, and rows with nothing to count.
    let ends = many(&format!("SELECT json_object('end', coalesce(u.end_reason, 'unknown'), 'runs', COUNT(*)) FROM usage u WHERE {w} GROUP BY coalesce(u.end_reason, 'unknown')"));
    let odd = one(
        &format!("SELECT json_object('zeroTokenRuns', coalesce(SUM(u.input = 0), 0), 'partialRuns', coalesce(SUM(u.usage_status = 'partial'), 0), 'retriedRuns', coalesce(SUM(u.attempt > 0), 0),
                   'unknownCostRuns', coalesce(SUM(u.cost_basis = 'unknown_baseline'), 0), 'noUsageRuns', coalesce(SUM(u.usage_status = 'none'), 0)) FROM usage u WHERE {w}"),
        from,
        to,
    );
    // Usage windows as the harness reported them with the runs (history; Settings has the live reading).
    let limits: Vec<Value> = {
        let mut s = c.prepare("SELECT harness, win, created_at, utilization, resets_at, status FROM rate_limit WHERE created_at >= ?1 AND created_at < ?2 ORDER BY created_at LIMIT 5000").unwrap();
        s.query_map(params![from, to], |r| Ok(json!({ "harness": r.get::<_, String>(0)?, "window": r.get::<_, String>(1)?, "at": r.get::<_, i64>(2)?, "utilization": r.get::<_, f64>(3)?,
                                                      "resetsAt": r.get::<_, i64>(4)?, "status": r.get::<_, String>(5)? }))).unwrap().flatten().collect()
    };
    // The model router: one row per task it decided (or that had --model), with that task's runs.
    let routed: Vec<Routed> = {
        let sql = "SELECT r.root, r.level, r.model, r.baseline, r.source,
              EXISTS (SELECT 1 FROM route_log x WHERE x.root = r.root AND x.step > r.step),
              (SELECT SUM(u.cost_run) FROM usage u WHERE u.task_id = r.task_id AND u.cost_basis IN ('delta', 'exact')),
              (SELECT coalesce(SUM(u.input + u.output), 0) FROM usage u WHERE u.task_id = r.task_id)
            FROM route_log r WHERE r.created_at >= ?1 AND r.created_at < ?2 AND (?3 IS NULL OR r.bot_id = ?3) AND (?4 IS NULL OR r.harness = ?4)
              AND (?5 IS NULL OR r.model = ?5) AND (?6 IS NULL OR coalesce(r.effort, 'default') = ?6)
              AND (?7 IS NULL OR coalesce((SELECT tp.project_id FROM messages m JOIN thread_project tp ON tp.thread_id = m.thread_id WHERE m.id = r.task_id), 'none') = ?7) LIMIT 20000";
        let row = |r: &rusqlite::Row| -> rusqlite::Result<Routed> {
            Ok(Routed { root: r.get(0)?, level: r.get(1)?, model: r.get(2)?, baseline: r.get(3)?, source: r.get(4)?, went_up_later: r.get(5)?, cost: r.get(6)?, tokens: r.get(7)? })
        };
        let rows = c.prepare(sql).and_then(|mut s| s.query_map(p(from, to), row)?.collect());
        rows.unwrap_or_else(|e| {
            eprintln!("statistics: {e}");
            Vec::new()
        })
    };
    let router = router_numbers(&routed, &price);
    let out = json!({ "from": from, "to": to, "total": total, "before": before, "groups": groups, "perTask": per_task, "contextBuckets": buckets, "callsPast": calls_past,
                      "topSessions": sessions, "tools": tool_list, "toolResultBytes": tool_bytes, "ends": ends, "odd": odd, "rateLimits": limits, "router": router });
    let tips = suggestions(&out);
    let mut out = out;
    out["suggestions"] = json!(tips);
    out
}

/// A task the router decided, with its runs' verified cost and tokens.
struct Routed {
    root: i64,
    level: Option<String>,
    model: String,
    baseline: Option<String>,
    source: String,
    /// A later task of its chain went a level up: this attempt was thrown away.
    went_up_later: bool,
    cost: Option<f64>,
    tokens: i64,
}

/// Tasks per level and per source, chains that went up, tokens per model, and the estimated saving: the cost of each
/// routed task at its baseline (the Bot's model) minus what it cost, by the policy's relative prices, less what the
/// attempts later escalated cost. Only verified costs count. `est*`: an estimate (another model uses other tokens).
fn router_numbers(rows: &[Routed], price: &dyn Fn(&str) -> Option<f64>) -> Value {
    let up: std::collections::HashSet<i64> = rows.iter().filter(|r| r.went_up_later).map(|r| r.root).collect();
    let chains: std::collections::HashSet<i64> = rows.iter().map(|r| r.root).collect();
    let group = |key: &dyn Fn(&Routed) -> String| -> Vec<Value> {
        let mut g: BTreeMap<String, (i64, f64, i64, i64)> = BTreeMap::new();
        for r in rows {
            let e = g.entry(key(r)).or_default();
            *e = (e.0 + 1, e.1 + r.cost.unwrap_or(0.0), e.2 + r.tokens, e.3 + i64::from(up.contains(&r.root)));
        }
        g.into_iter().map(|(k, (n, cost, tokens, ups))| json!({ "key": k, "tasks": n, "costUsd": cost, "tokens": tokens, "upPct": 100.0 * ups as f64 / n as f64 })).collect()
    };
    let (mut saved, mut wasted, mut unpriced) = (0.0, 0.0, 0);
    for r in rows.iter().filter(|r| !matches!(r.source.as_str(), "manual" | "fallback")) {
        let Some(cost) = r.cost else { continue };
        if r.went_up_later {
            wasted += cost;
        }
        match (r.baseline.as_deref().map(price), price(&r.model)) {
            (Some(Some(base)), Some(own)) => saved += cost * (base / own - 1.0),
            _ => unpriced += 1,
        }
    }
    json!({
        "tasks": rows.len(),
        "byLevel": group(&|r| r.level.clone().unwrap_or_else(|| r.source.clone())),
        "bySource": group(&|r| r.source.clone()),
        "tokensByModel": group(&|r| r.model.clone()),
        "chains": chains.len(),
        "chainsUp": up.len(),
        "chainsUpPct": if chains.is_empty() { 0.0 } else { 100.0 * up.len() as f64 / chains.len() as f64 },
        "estSavedUsd": saved,
        "estWastedUsd": wasted,
        "estNetUsd": saved - wasted,
        "unpricedTasks": unpriced,
    })
}

/// Fixed rules. Each one shows the numbers it stands on and whether a saving it names is measured or estimated.
fn suggestions(s: &Value) -> Vec<Value> {
    let n = |v: &Value| v.as_f64().unwrap_or(0.0);
    let mut out = Vec::new();
    let mut tip = |id: &str, text: String, evidence: Value| out.push(json!({ "id": id, "text": text, "evidence": evidence }));
    let runs = n(&s["total"]["runs"]);
    if runs == 0.0 {
        return out;
    }
    let cost = n(&s["total"]["costUsd"]);
    for (dim, label) in [("bot", "Bot"), ("model", "model")] {
        let rows = s["groups"][dim].as_array().cloned().unwrap_or_default();
        if let Some(top) = rows.first().filter(|r| cost > 0.0 && n(&r["costUsd"]) / cost > 0.5 && rows.len() > 1) {
            tip(&format!("top-{dim}"), format!("One {label} is {:.0}% of the API-equivalent cost: look at what it does first.", 100.0 * n(&top["costUsd"]) / cost),
                json!({ "name": top["name"], "costUsd": top["costUsd"], "measured": true }));
        }
    }
    let past = &s["callsPast"];
    if n(&past["total"]) > 0.0 && n(&past["over200k"]) / n(&past["total"]) > 0.1 {
        tip("big-context", format!("{:.0}% of the model calls ran with more than 200k tokens of context. Every call re-reads all of it: shorter sessions or a compaction would cost less (an estimate: run tools/usage-diag.py for the model).", 100.0 * n(&past["over200k"]) / n(&past["total"])),
            json!({ "callsOver200k": past["over200k"], "calls": past["total"], "measured": true }));
    }
    let bytes = n(&s["toolResultBytes"]);
    if let Some(t) = s["tools"].as_array().and_then(|a| a.first()).filter(|t| bytes > 0.0 && n(&t["resultBytes"]) / bytes > 0.5) {
        tip("tool-output", format!("{} output is {:.0}% of what tools returned. Long output stays in the context for the rest of the session: ask for less of it (head, tail, grep).", t["tool"].as_str().unwrap_or("A tool"), 100.0 * n(&t["resultBytes"]) / bytes),
            json!({ "tool": t["tool"], "resultBytes": t["resultBytes"], "estTokens": t["estTokens"], "measured": true }));
    }
    let bad: f64 = s["ends"].as_array().into_iter().flatten().filter(|e| matches!(e["end"].as_str(), Some("error" | "timeout" | "lost_session"))).map(|e| n(&e["runs"])).sum();
    if bad >= 3.0 && bad / runs > 0.05 {
        tip("failing-runs", format!("{:.0}% of the runs ended in an error, a timeout, or a lost session. Each one paid for its context and gave nothing back.", 100.0 * bad / runs), json!({ "runs": bad, "of": runs, "measured": true }));
    }
    if n(&s["total"]["costUnverifiedUsd"]) > 0.0 {
        tip("unverified-cost", "Some older runs have a cost that cannot be checked (it was summed from per-session totals). It is shown apart and left out of the main figure.".into(), json!({ "costUnverifiedUsd": s["total"]["costUnverifiedUsd"], "measured": true }));
    }
    if n(&s["odd"]["noUsageRuns"]) + n(&s["odd"]["zeroTokenRuns"]) > 0.0 {
        tip("no-usage", "Some runs reported no usage at all (a stopped run, or a harness that says nothing). Their real use is not in these figures.".into(), json!({ "noUsageRuns": s["odd"]["noUsageRuns"], "zeroTokenRuns": s["odd"]["zeroTokenRuns"], "measured": true }));
    }
    let read = n(&s["total"]["cacheRead"]);
    let all = n(&s["total"]["input"]);
    if all > 0.0 && read / all > 0.8 && n(&s["total"]["compactions"]) == 0.0 {
        tip("reread", format!("{:.0}% of the input tokens were cache reads: the context is re-read on every call. The cost is the context size times the number of calls.", 100.0 * read / all), json!({ "cacheRead": read, "input": all, "measured": true }));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn router_saving_is_measured_on_verified_costs() {
        let r = |root, level: &str, model: &str, source: &str, up, cost: Option<f64>| Routed {
            root, level: Some(level.into()), model: model.into(), baseline: Some("opus".into()), source: source.into(), went_up_later: up, cost, tokens: 10,
        };
        let rows = [
            r(1, "mid", "sonnet", "start", true, Some(3.0)),  // thrown away: its chain went up
            r(1, "high", "opus", "escalate", false, Some(5.0)), // same model as the baseline: no saving
            r(2, "low", "haiku", "kind", false, Some(1.0)),
            r(3, "mid", "sonnet", "words", false, None),        // no verified cost
            r(4, "high", "haiku", "manual", false, Some(2.0)),  // the asker's choice, not the router's
        ];
        let price = |m: &str| [("haiku", 1.0), ("sonnet", 3.0), ("opus", 5.0)].into_iter().find(|(k, _)| m.contains(k)).map(|(_, v)| v);
        let v = router_numbers(&rows, &price);
        // sonnet 3.0 * (5/3 - 1) = 2.0; haiku 1.0 * (5/1 - 1) = 4.0
        assert!((v["estSavedUsd"].as_f64().unwrap() - 6.0).abs() < 1e-9, "{v}");
        assert_eq!((v["estWastedUsd"].as_f64(), v["estNetUsd"].as_f64()), (Some(3.0), Some(3.0)));
        assert_eq!((v["tasks"].as_i64(), v["chains"].as_i64(), v["chainsUp"].as_i64(), v["chainsUpPct"].as_f64()), (Some(5), Some(4), Some(1), Some(25.0)));
        let mid = v["byLevel"].as_array().unwrap().iter().find(|g| g["key"] == "mid").unwrap();
        assert_eq!((mid["tasks"].as_i64(), mid["costUsd"].as_f64(), mid["upPct"].as_f64()), (Some(2), Some(3.0), Some(50.0)));
        assert_eq!(router_numbers(&[], &price)["chainsUpPct"], 0.0);
    }

    #[test]
    fn rules_fire_on_evidence_and_stay_quiet_without() {
        assert!(suggestions(&json!({ "total": { "runs": 0 } })).is_empty());
        let s = json!({ "total": { "runs": 10, "costUsd": 10.0, "cacheRead": 90, "input": 100, "compactions": 0 },
                        "groups": { "bot": [{ "name": "Ann", "costUsd": 8.0 }, { "name": "Ben", "costUsd": 2.0 }], "model": [] },
                        "callsPast": { "total": 100, "over200k": 30 }, "tools": [{ "tool": "Bash", "resultBytes": 900, "estTokens": 225 }], "toolResultBytes": 1000,
                        "ends": [{ "end": "error", "runs": 4 }], "odd": {} });
        let ids: Vec<_> = suggestions(&s).iter().map(|t| t["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(ids, ["top-bot", "big-context", "tool-output", "failing-runs", "reread"]);
        let quiet = json!({ "total": { "runs": 10, "costUsd": 10.0, "cacheRead": 10, "input": 100, "compactions": 0 }, "groups": { "bot": [{ "name": "Ann", "costUsd": 5.0 }, { "name": "Ben", "costUsd": 5.0 }], "model": [] },
                            "callsPast": { "total": 100, "over200k": 1 }, "tools": [], "toolResultBytes": 0, "ends": [], "odd": {} });
        assert!(suggestions(&quiet).is_empty());
    }
}
