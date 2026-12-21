//! Weekly tuning of a v2 policy (spec 31 §4.13): deterministic, from the router's own log, never a model.
//! It only proposes one step at a time on a rule's kind, a Bot's start, or a budget; the policy changes when
//! the user approves (or, with `mode = "auto"`, after a trial in shadow). Never what is locked, never a protected
//! kind down, never the rest of the policy.

use super::{level_v2, PolicyV2, LEVELS_V2};
use chrono::{DateTime, Datelike, TimeZone};
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// Kinds tuning never lowers. Fixed in code, on purpose.
pub const PROTECTED: [&str; 8] = ["security", "concurrency", "migration", "database-migration", "data-integrity", "protocol", "incident", "recovery"];
pub const DAY: i64 = 86_400_000;
/// The data tuning reads, and how often an element may change: 4 weeks.
pub const WINDOW: i64 = 28 * DAY;
/// An applied change is checked this long after; a ready proposal nobody answers expires this long after its trial.
pub const CHECK_AFTER: i64 = 14 * DAY;
const HIGH: usize = 2;

/// One chain of the last 4 weeks, as the router logged its first task.
#[derive(Clone, Debug, Default)]
pub struct Chain {
    pub at: i64,
    pub bot: String,
    pub bot_id: String,
    pub kind: Option<String>,
    /// How v2 picked the first task's level (kind, words, bot, start…), applied or shadow.
    pub source: String,
    /// The level the first task really ran at: its model and effort on the policy's map. None: not on it.
    pub level: Option<usize>,
    /// The chain ended `done` with no failure signal.
    pub success: bool,
    pub escalated: bool,
    pub rejected: bool,
    pub no_progress: bool,
    pub cost: f64,
}

#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Rate {
    pub n: usize,
    pub success: f64,
    pub escalated: f64,
    /// Escalated or a review rejected.
    pub failed: f64,
    #[serde(rename = "noProgress")]
    pub no_progress: f64,
    /// Mean cost per chain, API-equivalent USD.
    pub cost: f64,
}

pub fn rate<'a>(chains: impl Iterator<Item = &'a Chain>) -> Rate {
    let all: Vec<&Chain> = chains.collect();
    let n = all.len();
    let share = |f: &dyn Fn(&Chain) -> bool| if n == 0 { 0.0 } else { all.iter().filter(|c| f(c)).count() as f64 / n as f64 };
    Rate {
        n,
        success: share(&|c| c.success),
        escalated: share(&|c| c.escalated),
        failed: share(&|c| c.escalated || c.rejected),
        no_progress: share(&|c| c.no_progress),
        cost: if n == 0 { 0.0 } else { all.iter().map(|c| c.cost).sum::<f64>() / n as f64 },
    }
}

/// Did a change make things worse: 15 points more escalations, or 15 points less success?
pub fn worse(before: &Rate, after: &Rate) -> bool {
    after.escalated - before.escalated >= 0.15 - 1e-9 || before.success - after.success >= 0.15 - 1e-9
}

#[derive(Clone, Debug, PartialEq)]
pub struct Proposal {
    /// kind.<k> | bot_policy.<Bot>.start | task_budget.soft_limit_usd | task_budget.hard_limit_usd | caps.groups.<g>.day_usd
    pub target: String,
    pub from: String,
    pub to: String,
    pub reason: String,
    pub stats: Value,
    /// Chains involved × cost difference: the order proposals are made in.
    pub impact: f64,
}

fn locked(p: &PolicyV2, what: &str) -> bool {
    p.tuning.locked.iter().any(|l| l.eq_ignore_ascii_case(what))
}

/// Did the user lock this target? A kind is locked by the rule it's in. Asked again when a proposal is applied: the
/// lock may be newer than the proposal.
pub fn is_locked(p: &PolicyV2, target: &str) -> bool {
    match target.strip_prefix("kind.") {
        Some(k) => p.rules.iter().position(|r| r.kind.iter().any(|x| x == k)).is_some_and(|n| locked(p, &format!("rule.{n}"))),
        None => locked(p, target),
    }
}

/// Nearest-rank percentile of sorted values.
fn pct(sorted: &[f64], q: f64) -> f64 {
    sorted[((q * sorted.len() as f64).ceil() as usize).clamp(1, sorted.len()) - 1]
}

/// A number as the policy text gets it: cents.
fn money(v: f64) -> String {
    format!("{}", (v * 100.0).round() / 100.0)
}

/// A budget moved toward the observed p90, by 20% at most, never below the p75 the 20% allows; None when the
/// change is under 10%.
fn toward(cur: f64, mut values: Vec<f64>, min: usize) -> Option<(f64, Value)> {
    if values.len() < min || cur <= 0.0 {
        return None;
    }
    values.sort_by(f64::total_cmp);
    let (p75, p90) = (pct(&values, 0.75), pct(&values, 0.90));
    let to = p90.clamp(cur * 0.8, cur * 1.2).max(p75.min(cur * 1.2));
    let to = money(to).parse::<f64>().unwrap();
    ((to - cur).abs() >= cur * 0.1).then(|| (to, json!({ "n": values.len(), "p75": p75, "p90": p90 })))
}

/// The proposals of one week, best first, at most `max_changes_per_week`. `recent`: targets changed or proposed
/// in the last 4 weeks, or still open; they wait.
pub fn propose(p: &PolicyV2, chains: &[Chain], group_days: &BTreeMap<String, Vec<f64>>, recent: &[String]) -> Vec<Proposal> {
    let min = p.tuning.min_sample.max(1) as usize;
    let skip = |target: &str| recent.iter().any(|r| r.eq_ignore_ascii_case(target));
    let mut out = Vec::new();
    let mut step = |target: String, from: usize, to: usize, what: String, at: &Rate, by: &Rate, impact: f64| {
        let why = if to > from {
            format!("{} chains at {}: {:.0}% escalated or rejected, {:.0}% succeeded", at.n, LEVELS_V2[from], at.failed * 100.0, at.success * 100.0)
        } else {
            format!("{} chains already ran at {}: {:.0}% succeeded, {:.0}% escalated", by.n, LEVELS_V2[to], by.success * 100.0, by.escalated * 100.0)
        };
        let stats = json!({ "level": LEVELS_V2[from], "at": at, "below": by });
        out.push(Proposal { reason: format!("{what}: {why} → {}", LEVELS_V2[to]), target, from: LEVELS_V2[from].into(), to: LEVELS_V2[to].into(), stats, impact });
    };
    // Up when a level fails too often; down only with proof at the level below (shadow proves nothing about a level never run).
    let judge = |at: &Rate, below: &Rate, l: usize, top: usize, bottom: usize, protected: bool| -> Option<usize> {
        if at.n >= min && (at.failed >= 0.30 || at.success < 0.70) && l < top {
            Some(l + 1)
        } else if !protected && l > bottom && below.n >= min && below.success >= 0.90 && below.escalated <= 0.10 {
            Some(l - 1)
        } else {
            None
        }
    };
    for (n, rule) in p.rules.iter().enumerate() {
        let Some(l) = level_v2(&rule.level) else { continue };
        for k in &rule.kind {
            let target = format!("kind.{k}");
            if skip(&target) || locked(p, &format!("rule.{n}")) {
                continue;
            }
            let of = |lv: usize| rate(chains.iter().filter(|c| c.kind.as_deref() == Some(k) && c.level == Some(lv)));
            let (at, below) = (of(l), if l > 0 { of(l - 1) } else { Rate::default() });
            if let Some(to) = judge(&at, &below, l, HIGH, 0, PROTECTED.contains(&k.as_str())) {
                let impact = if to > l { at.n as f64 * at.cost } else { below.n as f64 * (at.cost - below.cost).abs().max(below.cost) };
                step(target, l, to, format!("kind {k}"), &at, &below, impact);
            }
        }
    }
    for (x, bp) in &p.bot_policy {
        let target = format!("bot_policy.{x}.start");
        if skip(&target) || locked(p, &target) {
            continue;
        }
        let lv = |v: &Option<String>, d: &str| level_v2(v.as_deref().unwrap_or(d));
        let (Some(l), Some(lo), Some(hi)) = (lv(&bp.start, &p.start), lv(&bp.min_level, "low"), lv(&bp.max_level, "high")) else { continue };
        let mine = |c: &&Chain| (c.bot.eq_ignore_ascii_case(x) || c.bot_id == *x) && c.kind.is_none() && matches!(c.source.as_str(), "bot" | "start");
        let of = |at: usize| rate(chains.iter().filter(mine).filter(|c| c.level == Some(at)));
        let (at, below) = (of(l), if l > 0 { of(l - 1) } else { Rate::default() });
        if let Some(to) = judge(&at, &below, l, hi.min(HIGH), lo, false) {
            let impact = if to > l { at.n as f64 * at.cost } else { below.n as f64 * (at.cost - below.cost).abs().max(below.cost) };
            step(target, l, to, format!("{x} start, tasks without a kind"), &at, &below, impact);
        }
    }
    let tb = &p.task_budget;
    if tb.enabled {
        let costs: Vec<f64> = chains.iter().map(|c| c.cost).collect();
        // The hard limit keeps its ratio to the soft one: both follow the chains' p90.
        for (key, cur, scale) in [("soft_limit_usd", tb.soft_limit_usd, 1.0), ("hard_limit_usd", tb.hard_limit_usd, tb.hard_limit_usd / tb.soft_limit_usd)] {
            let target = format!("task_budget.{key}");
            if skip(&target) || locked(p, &target) {
                continue;
            }
            if let Some((to, stats)) = toward(cur, costs.iter().map(|c| c * scale).collect(), min) {
                let reason = format!("{target}: chain cost p90 ${:.2} over {} chains", stats["p90"].as_f64().unwrap() / scale, stats["n"]);
                out.push(Proposal { impact: costs.len() as f64 * (to - cur).abs(), target, from: money(cur), to: money(to), reason, stats });
            }
        }
    }
    for (g, grp) in &p.caps.groups {
        let target = format!("caps.groups.{g}.day_usd");
        let Some(days) = group_days.get(g).filter(|_| !skip(&target) && !locked(p, &target)) else { continue };
        if let Some((to, stats)) = toward(grp.day_usd, days.clone(), min) {
            let reason = format!("group {g}: daily cost p90 ${:.2} over {} days", stats["p90"].as_f64().unwrap(), stats["n"]);
            out.push(Proposal { impact: days.len() as f64 * (to - grp.day_usd).abs(), target, from: money(grp.day_usd), to: money(to), reason, stats });
        }
    }
    out.sort_by(|a, b| b.impact.total_cmp(&a.impact).then_with(|| a.target.cmp(&b.target)));
    out.truncate(p.tuning.max_changes_per_week.max(0) as usize);
    out
}

/// The first Sunday 05:00 (local) at or before `now`; tuning runs once after it. With no run ever, only on a Sunday.
pub fn due<Tz: TimeZone>(last: Option<i64>, now: &DateTime<Tz>) -> bool {
    let sunday = now.date_naive() - chrono::Days::new(now.weekday().num_days_from_sunday() as u64);
    let at = |d: chrono::NaiveDate| now.timezone().from_local_datetime(&d.and_hms_opt(5, 0, 0).unwrap()).earliest();
    let Some(mut start) = at(sunday) else { return false };
    if start > *now {
        let Some(before) = at(sunday - chrono::Days::new(7)) else { return false };
        start = before;
    }
    match last {
        Some(l) => l < start.timestamp_millis(),
        None => start.date_naive() == now.date_naive(),
    }
}

/// What tuning may change, as the text says now: a rule kind's level, a Bot's start, budgets.
fn view(p: &PolicyV2) -> BTreeMap<String, String> {
    let mut v = BTreeMap::new();
    for r in &p.rules {
        for k in &r.kind {
            v.insert(format!("kind.{k}"), r.level.clone());
        }
        if !r.words.is_empty() {
            v.insert(format!("words.{}", r.words.join("|")), r.level.clone());
        }
    }
    for (x, bp) in &p.bot_policy {
        v.insert(format!("bot_policy.{x}.start"), bp.start.clone().unwrap_or_else(|| p.start.clone()));
        v.insert(format!("bot_policy.{x}"), format!("{:?} {:?} {:?}", bp.min_level, bp.max_level, bp.auto_escalate));
    }
    v.insert("start".into(), p.start.clone());
    v.insert("task_budget.soft_limit_usd".into(), money(p.task_budget.soft_limit_usd));
    v.insert("task_budget.hard_limit_usd".into(), money(p.task_budget.hard_limit_usd));
    v.insert("task_budget.enabled".into(), p.task_budget.enabled.to_string());
    for (g, grp) in &p.caps.groups {
        v.insert(format!("caps.groups.{g}.day_usd"), money(grp.day_usd));
        v.insert(format!("caps.groups.{g}"), grp.bots.join("|"));
    }
    v
}

/// The value of a target in a policy, as tuning writes it.
pub fn current(p: &PolicyV2, target: &str) -> Option<String> {
    view(p).remove(target)
}

/// Each line with the byte offset it starts at.
fn lines(text: &str) -> Vec<(usize, &str)> {
    let mut at = 0;
    text.split_inclusive('\n')
        .map(|l| {
            let o = at;
            at += l.len();
            (o, l)
        })
        .collect()
}

fn is_header(line: &str) -> bool {
    line.trim_start().starts_with('[')
}

/// Byte ranges of the sections with this header (`[x]` or `[[x]]`), in order: from after the header line to the next header.
fn sections(text: &str, header: &str) -> Vec<(usize, usize)> {
    let ls = lines(text);
    let mut out = Vec::new();
    for (i, (o, l)) in ls.iter().enumerate() {
        if l.split('#').next().unwrap_or("").trim() == header {
            let end = ls[i + 1..].iter().find(|(_, l)| is_header(l)).map_or(text.len(), |(o, _)| *o);
            out.push((o + l.len(), end));
        }
    }
    out
}

/// Does this line set `key`? Then the byte range of its value (without a trailing comment).
fn value_of(line: &str, key: &str) -> Option<(usize, usize)> {
    let rest = line.trim_start().strip_prefix(key)?;
    let rest = rest.trim_start().strip_prefix('=')?;
    let start = line.len() - rest.len();
    let body = rest.split('#').next().unwrap_or("").trim_end_matches(['\r', '\n']);
    let lead = body.len() - body.trim_start().len();
    Some((start + lead, start + body.trim_end().len()))
}

/// Sets `key = value` in the section that starts at `s` (after its header) and ends at `e`; adds it after the header if missing.
fn set_in(text: &str, (s, e): (usize, usize), key: &str, value: &str) -> String {
    for (o, l) in lines(&text[s..e]) {
        if let Some((a, b)) = value_of(l, key) {
            return format!("{}{value}{}", &text[..s + o + a], &text[s + o + b..]);
        }
    }
    format!("{}{key} = {value}\n{}", &text[..s], &text[s..])
}

/// `day_usd` of a group written inline in `[caps.groups]`, or as its own `[caps.groups.<g>]` section.
fn set_group(text: &str, g: &str, value: &str) -> Option<String> {
    if let Some(&sec) = sections(text, &format!("[caps.groups.{g}]")).first() {
        return Some(set_in(text, sec, "day_usd", value));
    }
    let (s, e) = *sections(text, "[caps.groups]").first()?;
    let (o, l) = lines(&text[s..e]).into_iter().find(|(_, l)| [g.to_string(), format!("\"{g}\"")].iter().any(|k| value_of(l, k).is_some()))?;
    let at = l.find("day_usd")?;
    let (a, b) = value_of(&l[at..], "day_usd")?;
    let num = l[at + a..at + b].find(|c: char| !(c.is_ascii_digit() || "+-._eE".contains(c))).unwrap_or(b - a);
    let start = s + o + at + a;
    Some(format!("{}{value}{}", &text[..start], &text[start + num..]))
}

/// Removes `"k"` and one comma next to it from a section of `[[rule]]`.
fn drop_kind(text: &str, (s, e): (usize, usize), k: &str) -> Option<String> {
    let q = format!("\"{k}\"");
    let at = s + text[s..e].find(&q)?;
    let end = at + q.len();
    let after = &text[end..e];
    let tail = after.len() - after.trim_start_matches([' ', '\t']).len();
    if after[tail..].starts_with(',') {
        let more = after[tail + 1..].len() - after[tail + 1..].trim_start_matches([' ', '\t']).len();
        return Some(format!("{}{}", &text[..at], &text[end + tail + 1 + more..]));
    }
    let before = text[s..at].trim_end();
    before.ends_with(',').then(|| format!("{}{}", &text[..s + before.len() - 1], &text[at + q.len()..]))
}

/// The policy text with `target` set to `to`, line by line (the rest of the text, comments included, stays as it is).
/// Checked: the result parses, and differs from the old one in `target` only. Strict validation is the caller's.
pub fn edit(text: &str, target: &str, to: &str) -> Result<String, String> {
    let old = PolicyV2::parse(text).map_err(|e| e.to_string())?;
    let num = || to.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).map(money).ok_or_else(|| format!("{to} isn't an amount"));
    let level = || level_v2(to).map(|_| format!("\"{to}\"")).ok_or_else(|| format!("{to} isn't a level"));
    let parts: Vec<&str> = target.splitn(3, '.').collect();
    let new = match parts[..] {
        ["kind", k] => {
            let n = old.rules.iter().position(|r| r.kind.iter().any(|x| x == k)).ok_or_else(|| format!("no rule has kind {k}"))?;
            let sec = *sections(text, "[[rule]]").get(n).ok_or("rules aren't written as [[rule]] sections")?;
            if old.rules[n].kind.len() == 1 {
                set_in(text, sec, "level", &level()?)
            } else {
                let rest = drop_kind(text, sec, k).ok_or_else(|| format!("can't find \"{k}\" in rule {n}"))?;
                let nl = if rest.ends_with('\n') { "" } else { "\n" };
                format!("{rest}{nl}\n[[rule]]                      # added by tuning\nkind = [\"{k}\"]\nlevel = {}\n", level()?)
            }
        }
        ["bot_policy", _, "start"] => {
            let x = target.trim_start_matches("bot_policy.").trim_end_matches(".start");
            let sec = sections(text, &format!("[bot_policy.{x}]")).into_iter().chain(sections(text, &format!("[bot_policy.\"{x}\"]"))).next();
            set_in(text, sec.ok_or_else(|| format!("no [bot_policy.{x}] section"))?, "start", &level()?)
        }
        ["task_budget", key @ ("soft_limit_usd" | "hard_limit_usd")] => match sections(text, "[task_budget]").first() {
            Some(&sec) => set_in(text, sec, key, &num()?),
            None => format!("{text}{}\n[task_budget]\n{key} = {}\n", if text.ends_with('\n') { "" } else { "\n" }, num()?),
        },
        ["caps", "groups", rest] if rest.ends_with(".day_usd") => set_group(text, rest.trim_end_matches(".day_usd"), &num()?).ok_or_else(|| format!("can't find group {rest}"))?,
        _ => return Err(format!("tuning doesn't change {target}")),
    };
    let p = PolicyV2::parse(&new).map_err(|e| format!("the edit doesn't parse: {e}"))?;
    let (mut a, b) = (view(&old), view(&p));
    let want = if target.starts_with("kind.") || target.ends_with(".start") { to.to_string() } else { num()? };
    a.insert(target.to_string(), want);
    if a != b || p.rules.iter().filter(|r| !r.words.is_empty()).count() != old.rules.iter().filter(|r| !r.words.is_empty()).count() {
        return Err(format!("the edit of {target} would change more than {target}"));
    }
    Ok(new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    const TEXT: &str = r#"version = 2
enabled = true
shadow_mode = true
bots = ["Dev", "Arc"]
start = "mid"
[levels.claude]
low      = { model = "haiku",  effort = "low" }
mid      = { model = "sonnet", effort = "medium" }
high     = { model = "opus",   effort = "medium" }
critical = { model = "opus",   effort = "high" }
[[rule]]
kind = ["docs", "feature", "test"]   # the usual work
level = "mid"
[[rule]]
kind = ["security"]
level = "high"
[[rule]]
kind = ["changelog"]
level = "low"
[[rule]]
words = ["deadlock"]
level = "high"
[bot_policy.Dev]
start = "mid"   # keep
min_level = "low"
max_level = "critical"
[bot_policy.Arc]
min_level = "mid"
max_level = "high"
[caps.groups]
dev = { bots = ["Dev", "Arc"], day_usd = 100 }
[task_budget]
soft_limit_usd = 5
hard_limit_usd = 15
[tuning]
mode = "propose"
min_sample = 5
max_changes_per_week = 2
locked = []
"#;

    fn chains(n: usize, kind: Option<&str>, level: usize, ok: usize, esc: usize, cost: f64) -> Vec<Chain> {
        (0..n)
            .map(|i| Chain { bot: "Dev".into(), kind: kind.map(Into::into), source: if kind.is_some() { "kind" } else { "bot" }.into(), level: Some(level), success: i < ok, escalated: i < esc, cost, ..Default::default() })
            .collect()
    }

    fn policy(edit: &[(&str, &str)]) -> PolicyV2 {
        let mut t = TEXT.to_string();
        for (a, b) in edit {
            assert!(t.contains(a), "{a}");
            t = t.replacen(a, b, 1);
        }
        PolicyV2::parse(&t).unwrap()
    }

    /// Budgets left out, so a test sees only the proposals it is about.
    const NB: (&str, &str) = ("[task_budget]\n", "[task_budget]\nenabled = false\n");

    fn targets(ps: &[Proposal]) -> Vec<(&str, &str, &str)> {
        ps.iter().map(|p| (p.target.as_str(), p.from.as_str(), p.to.as_str())).collect()
    }

    #[test]
    fn proposals_need_a_sample_and_proof_below() {
        let p = policy(&[NB]);
        let none = BTreeMap::new();
        // 4 failing docs chains: under min_sample (5), nothing.
        assert_eq!(propose(&p, &chains(4, Some("docs"), 1, 0, 4, 1.0), &none, &[]), []);
        // 5 at mid, 2 escalated (40%): up. 5 feature chains that ran at low (caps, --model) and all went well: down.
        let mut c = chains(5, Some("docs"), 1, 5, 2, 1.0);
        c.extend(chains(5, Some("feature"), 0, 5, 0, 0.1));
        let ps = propose(&p, &c, &none, &[]);
        assert_eq!(targets(&ps), [("kind.docs", "mid", "high"), ("kind.feature", "mid", "low")]);
        assert!(ps[0].reason.contains("5 chains at mid: 40% escalated"), "{}", ps[0].reason);
        // Shadow proves nothing: good chains at mid alone never move a kind down.
        assert_eq!(propose(&p, &chains(9, Some("test"), 1, 9, 0, 1.0), &none, &[]), []);
        // A protected kind never goes down, but may go up only to high: security is already there.
        assert_eq!(propose(&p, &chains(9, Some("security"), 1, 9, 0, 1.0), &none, &[]), [], "no proof at high, and never down");
        let bad = chains(9, Some("security"), 2, 0, 9, 1.0);
        assert_eq!(propose(&p, &bad, &none, &[]), [], "rules never reach critical");
        // Low success alone is enough to go up.
        assert_eq!(targets(&propose(&p, &chains(10, Some("changelog"), 0, 6, 0, 1.0), &none, &[])), [("kind.changelog", "low", "mid")]);
    }

    #[test]
    fn proposals_respect_locks_recent_changes_and_the_weekly_limit() {
        let mut c = chains(5, Some("docs"), 1, 0, 5, 3.0);
        c.extend(chains(5, Some("changelog"), 0, 0, 5, 2.0));
        c.extend(chains(5, None, 1, 0, 5, 1.0));
        let none = BTreeMap::new();
        let p = policy(&[NB, ("max_changes_per_week = 2", "max_changes_per_week = 5")]);
        assert_eq!(targets(&propose(&p, &c, &none, &[])), [("kind.docs", "mid", "high"), ("kind.changelog", "low", "mid"), ("bot_policy.Dev.start", "mid", "high")]);
        // Ordered by impact, at most max_changes_per_week.
        assert_eq!(targets(&propose(&policy(&[NB]), &c, &none, &[])), [("kind.docs", "mid", "high"), ("kind.changelog", "low", "mid")]);
        let p = policy(&[NB, ("max_changes_per_week = 2", "max_changes_per_week = 0")]);
        assert_eq!(propose(&p, &c, &none, &[]), []);
        // Locked rule, locked start, a target changed lately: skipped.
        let p = policy(&[NB, ("max_changes_per_week = 2", "max_changes_per_week = 5"), ("locked = []", r#"locked = ["rule.0", "bot_policy.dev.start"]"#)]);
        assert_eq!(targets(&propose(&p, &c, &none, &["KIND.changelog".into()])), []);
    }

    #[test]
    fn a_kind_is_locked_by_its_rule() {
        let p = PolicyV2::parse("version = 2\n[[rule]]\nkind = [\"docs\"]\nlevel = \"mid\"\n[[rule]]\nkind = [\"test\"]\nlevel = \"mid\"\n[tuning]\nlocked = [\"rule.1\", \"task_budget.soft_limit_usd\"]").unwrap();
        let is = |t: &str| is_locked(&p, t);
        assert!(!is("kind.docs") && is("kind.test") && is("task_budget.soft_limit_usd") && !is("task_budget.hard_limit_usd"));
    }

    #[test]
    fn budgets_move_toward_the_p90_by_a_fifth_at_most() {
        let p = policy(&[("max_changes_per_week = 2", "max_changes_per_week = 5")]);
        // Chains cost 10 each: p90 10, soft 5 → 6 (+20%), hard keeps its 3× → 18.
        let ps = propose(&p, &chains(6, Some("x"), 3, 6, 0, 10.0), &BTreeMap::new(), &[]);
        assert_eq!(targets(&ps), [("task_budget.hard_limit_usd", "15", "18"), ("task_budget.soft_limit_usd", "5", "6")]);
        // Group dev spends 70-90 a day: 100 → 90 (p90). Under 10% of a change: nothing.
        let days = BTreeMap::from([("dev".to_string(), vec![70.0, 75.0, 80.0, 85.0, 90.0])]);
        assert_eq!(targets(&propose(&p, &[], &days, &[])), [("caps.groups.dev.day_usd", "100", "90")]);
        let days = BTreeMap::from([("dev".to_string(), vec![95.0; 5])]);
        assert_eq!(propose(&p, &[], &days, &[]), []);
        let days = BTreeMap::from([("dev".to_string(), vec![1.0; 4])]);
        assert_eq!(propose(&p, &[], &days, &[]), [], "4 days < min_sample");
    }

    #[test]
    fn edits_change_the_target_and_nothing_else() {
        let p = |t: &str| PolicyV2::parse(t).unwrap();
        // A kind alone in its rule: the rule's level changes.
        let t = edit(TEXT, "kind.changelog", "mid").unwrap();
        assert_eq!(current(&p(&t), "kind.changelog").as_deref(), Some("mid"));
        assert_eq!(t.lines().count(), TEXT.lines().count());
        // A kind with others: it moves to a new rule at the end; the others and the comment stay.
        let t = edit(TEXT, "kind.feature", "high").unwrap();
        assert!(t.contains(r#"kind = ["docs", "test"]   # the usual work"#), "{t}");
        assert_eq!((current(&p(&t), "kind.feature").as_deref(), current(&p(&t), "kind.docs").as_deref()), (Some("high"), Some("mid")));
        let t = edit(&t, "kind.test", "low").unwrap();
        assert!(t.contains(r#"kind = ["docs"]   # the usual work"#), "{t}");
        // Back again: the edit reads the text as it is now.
        let t = edit(&t, "kind.feature", "mid").unwrap();
        assert_eq!(current(&p(&t), "kind.feature").as_deref(), Some("mid"));
        // A Bot's start: replaced (comment kept) or added.
        let t = edit(TEXT, "bot_policy.Dev.start", "high").unwrap();
        assert!(t.contains("start = \"high\"   # keep"));
        let t = edit(TEXT, "bot_policy.Arc.start", "high").unwrap();
        assert_eq!(current(&p(&t), "bot_policy.Arc.start").as_deref(), Some("high"));
        // Budgets and an inline group.
        let t = edit(TEXT, "task_budget.soft_limit_usd", "6.5").unwrap();
        assert!(t.contains("soft_limit_usd = 6.5\n"));
        let t = edit(TEXT, "caps.groups.dev.day_usd", "90").unwrap();
        assert!(t.contains(r#"dev = { bots = ["Dev", "Arc"], day_usd = 90 }"#), "{t}");
        // Nothing else is tunable; a target that isn't there fails.
        assert!(edit(TEXT, "enabled", "false").unwrap_err().contains("doesn't change"));
        assert!(edit(TEXT, "kind.nope", "high").is_err());
        assert!(edit(TEXT, "caps.groups.ops.day_usd", "9").is_err());
        assert!(edit(TEXT, "kind.docs", "top").is_err());
        // Written another way than the editor reads: refused, not guessed.
        let dotted = TEXT.replace("[bot_policy.Arc]\nmin_level = \"mid\"", "[bot_policy]\nArc.min_level = \"mid\"").replace("\nmax_level = \"high\"\n[caps", "\nArc.max_level = \"high\"\n[caps");
        assert!(edit(&dotted, "bot_policy.Arc.start", "high").is_err());
    }

    #[test]
    fn worse_is_fifteen_points() {
        let r = |success: f64, escalated: f64| Rate { n: 10, success, escalated, ..Default::default() };
        assert!(!worse(&r(0.8, 0.1), &r(0.7, 0.2)));
        assert!(worse(&r(0.8, 0.1), &r(0.65, 0.1)));
        assert!(worse(&r(0.8, 0.1), &r(0.8, 0.25)));
    }

    #[test]
    fn due_once_after_sunday_five() {
        let tz = FixedOffset::east_opt(3600).unwrap();
        let at = |d: u32, h: u32| tz.with_ymd_and_hms(2026, 12, d, h, 0, 0).unwrap(); // 20/12/2026 is a Sunday
        assert!(!due(None, &at(20, 4)), "before 05:00");
        assert!(due(None, &at(20, 5)));
        assert!(!due(None, &at(22, 9)), "never ran: waits for Sunday");
        let ran = at(20, 6).timestamp_millis();
        assert!(!due(Some(ran), &at(20, 7)), "a restart doesn't run it again");
        assert!(!due(Some(ran), &at(27, 4)));
        assert!(due(Some(ran), &at(27, 5)));
        assert!(due(Some(ran), &at(29, 10)), "botd was down on Sunday: it runs when it's back");
    }
}
