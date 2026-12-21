//! Router v2 decision (spec 31 §4.3): pure, from the policy, the Bot, and what the runner read. Never asks a model.
//! Each step may only lower what the one before chose, except escalation (up) and the harness switch.

use super::{level_v2, names, tokens, PolicyV2, Price, Target, LEVELS_V2, WORDS_IN};
use crate::db::{Bot, CostRow};

const MID: usize = 1;
const CRITICAL: usize = 3;

/// Signals that may escalate, as the asker, the Bot or the server sends them, and the trigger each one feeds.
pub const SIGNALS: [(&str, &str); 5] = [
    ("tests_failed", "repeated_test_failure"),
    ("review_rejected", "repeated_review_rejection"),
    ("no_progress", "no_verifiable_progress"),
    ("complexity_limit", "complexity_limit"),
    ("explicit_request", "explicit_bot_request"),
];
/// Failures a stronger model doesn't fix: recorded, never a reason to go up. Fixed in code on purpose.
pub const IGNORED: [&str; 10] =
    ["network_error", "tool_unavailable", "permission_denied", "rate_limit", "quota_exhausted", "missing_credentials", "user_input_required", "external_service_error", "timeout", "lost_session"];
/// May an asker send this code with `--signal`? Not `no_progress`: only the server sees that.
pub fn asker_signal(code: &str) -> bool {
    code != "no_progress" && (SIGNALS.iter().any(|(c, _)| *c == code) || IGNORED.contains(&code))
}

/// Kinds that only read: they never report `no_progress`.
pub const READ_ONLY: [&str; 5] = ["review", "research", "analysis", "report", "planning"];

/// Is a reading unusable: older than `max_age` minutes, or more than 5 minutes in the future (a wrong clock, or a
/// session file somebody wrote)? Its real age is unknown then.
pub fn stale(now: i64, seen_at: i64, max_age: i64) -> bool {
    (now - seen_at) / 60_000 > max_age || seen_at > now + 5 * 60_000
}

/// A usage window as last read. `used` is 0..1.
#[derive(Clone, Debug)]
pub struct Window {
    pub used: f64,
    pub seen_at: i64,
    pub rejected: bool,
}

/// The caps when the task starts: the windows of the harness it will run on (None = no reading, or already reset),
/// the Bot's daily budget and its groups.
#[derive(Clone, Debug, Default)]
pub struct ReadingV2 {
    pub now: i64,
    pub five_hour: Option<Window>,
    pub week: Option<Window>,
    pub over_budget: bool,
    pub over_group: Option<String>,
}

/// The task before this one in its chain, on the same harness, as v2 stored it.
#[derive(Clone, Debug)]
pub struct PrevV2 {
    pub level: usize,
    pub step: i64,
    pub source: String,
    pub rule: Option<i64>,
}

#[derive(Debug, Default)]
pub struct InputV2<'a> {
    pub kind: Option<&'a str>,
    /// Title and text.
    pub text: &'a str,
    /// An explicit `--model`.
    pub manual: bool,
    pub prev: Option<PrevV2>,
    /// Steps the chain already went up, whatever its last task ran on: a --model or a fallback doesn't start them again.
    pub steps: i64,
    /// Signal codes of the chain since its last escalation (all of them before the first).
    pub signals: Vec<String>,
    /// The context of the chain's last run, in tokens.
    pub ctx_last: Option<i64>,
    pub caps: ReadingV2,
    /// API-equivalent cost of the chain so far.
    pub chain_usd: f64,
    /// The hard limit the user allowed for this chain, if they did.
    pub allowed_usd: Option<f64>,
    /// The Bot's harness is paused for this many minutes.
    pub wait_min: Option<i64>,
    /// The Bot's harness can't run at all.
    pub down: bool,
    /// Harnesses that could run now.
    pub free: Vec<String>,
    /// The chain already moved to another harness once.
    pub switched: bool,
}

/// What the runner does with a decision.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Apply {
    /// The harness is paused: the task waits, as without a router.
    Wait,
    /// Over the chain's hard budget: no new run until the user allows it.
    Block,
    /// An explicit --model: it runs as given; the decision is only logged.
    Manual,
    /// Not routed: the Bot's model, nothing logged.
    Off,
    /// Shadow mode: the Bot's model; the decision is only logged.
    Shadow,
    /// The decision's model and effort.
    Route,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Cap {
    pub cap: String,
    /// How old the reading was, in minutes, for a window.
    #[serde(rename = "ageMin")]
    pub age_min: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Budget {
    #[serde(rename = "chainUsd")]
    pub chain_usd: f64,
    pub soft: f64,
    pub hard: f64,
    /// off | ok | soft | hard
    pub state: &'static str,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DecisionV2 {
    pub apply: Apply,
    /// Where it runs: the Bot's harness, or the one it falls back to.
    pub harness: String,
    pub level: usize,
    /// None: the harness doesn't map the level (a policy saved before a model went away).
    pub target: Option<Target>,
    /// kind | words | bot | start | escalate:<trigger> | fallback_switch, or the chain's.
    pub source: String,
    pub rule: Option<i64>,
    pub caps: Vec<Cap>,
    /// The cap that kept it lower than it would be, if one did: what the asker hears.
    pub cap: Option<String>,
    /// The chain's signals since its last escalation, and the triggers they meet.
    pub signals: Vec<String>,
    pub triggers: Vec<String>,
    pub step: i64,
    /// This decision itself went a level up. `source` can't say it: a continue keeps its chain's.
    pub escalated: bool,
    pub reason: String,
    /// resume | native | handoff for a continue; None for the first task of a chain.
    pub ctx_mode: Option<&'static str>,
    pub switched_from: Option<String>,
    pub budget: Budget,
}

impl DecisionV2 {
    pub fn level_name(&self) -> &'static str {
        LEVELS_V2[self.level]
    }
}

/// The API-equivalent cost of a run from its tokens: what isn't cached, cache writes, cache reads, output.
pub fn estimate(p: &Price, r: &CostRow) -> f64 {
    let write = r.cache_create.unwrap_or(0);
    let fresh = (r.input - r.cached - write).max(0);
    (fresh as f64 * p.input + write as f64 * p.cache_write + r.cached as f64 * p.cache_read + r.output as f64 * p.output) / 1e6
}

/// What the asker reads when a chain is over its hard budget.
pub fn over_hard(root: i64, b: &Budget) -> String {
    format!("Chain #{root} is over its hard budget (${:.2} of ${:.2}): the user must allow it", b.chain_usd, b.hard)
}

/// Does `text` hold `phrase` as whole consecutive words, in any case?
fn has_phrase(text: &[String], phrase: &str) -> bool {
    let p = tokens(phrase);
    !p.is_empty() && text.windows(p.len()).any(|w| w == p.as_slice())
}

/// The first task of a chain: the kind's rule, else (only without a kind) the words', else the Bot's start, else the global one.
fn base(p: &PolicyV2, bot: &Bot, i: &InputV2) -> (usize, String, Option<i64>, String) {
    let rule = match i.kind {
        Some(k) => p.rules.iter().position(|r| r.kind.iter().any(|x| x == k)).map(|n| (n, "kind", format!("kind {k}"))),
        None => {
            let text = tokens(&i.text.chars().take(WORDS_IN).collect::<String>());
            p.rules.iter().enumerate().find_map(|(n, r)| r.words.iter().find(|w| has_phrase(&text, w)).map(|w| (n, "words", format!("words \"{w}\""))))
        }
    };
    if let Some((n, source, why)) = rule {
        let l = level_v2(&p.rules[n].level).unwrap_or(MID);
        return (l, source.into(), Some(n as i64), format!("{why} → {}", LEVELS_V2[l]));
    }
    match p.bot_policy(bot).and_then(|b| b.start.as_deref()).and_then(level_v2) {
        Some(l) => (l, "bot".into(), None, format!("{} start → {}", bot.name, LEVELS_V2[l])),
        None => {
            let l = level_v2(&p.start).unwrap_or(MID);
            (l, "start".into(), None, format!("start → {}", LEVELS_V2[l]))
        }
    }
}

/// The highest level the caps allow on harness `h`, why, and whether they also stop escalation.
fn caps(p: &PolicyV2, bot: &Bot, h: &str, r: &ReadingV2) -> (usize, Vec<Cap>, Vec<String>, Option<String>, Option<String>) {
    let unknown = level_v2(&p.caps.unknown_usage_max_level).unwrap_or(MID);
    let (mut top, mut caps, mut why, mut no_up, mut lowest) = (CRITICAL, Vec::new(), Vec::new(), None, None);
    let mut lower = |to: usize, cap: String, age_min: Option<i64>, stops: bool, text: String| {
        if to < top {
            lowest = Some(cap.clone());
        }
        top = top.min(to);
        if stops && no_up.is_none() {
            no_up = Some(cap.clone());
        }
        why.push(format!("{text} → max {}", LEVELS_V2[to]));
        caps.push(Cap { cap, age_min });
    };
    if p.caps.bot_day_budget && r.over_budget {
        lower(MID, "budget".into(), None, true, format!("{} over its daily budget", bot.name));
    }
    if let Some(g) = &r.over_group {
        lower(MID, format!("group {g}"), None, true, format!("group {g} over its daily cost"));
    }
    let c = &p.caps;
    let wins = match h {
        "claude" => [("5h", &r.five_hour, c.claude_5h_high, c.claude_5h_all, c.max_age_5h_minutes), ("week", &r.week, c.claude_week_high, c.claude_week_all, c.max_age_week_minutes)],
        "codex" => [("5h", &r.five_hour, c.codex_5h_high, c.codex_5h_all, c.max_age_5h_minutes), ("week", &r.week, c.codex_week_high, c.codex_week_all, c.max_age_week_minutes)],
        // No usage windows to read (pi): how much is left is unknown, like a missing reading.
        _ => {
            lower(unknown, format!("unknown {h} usage"), None, false, format!("{h}: no usage windows"));
            return (top, caps, why, no_up, lowest);
        }
    };
    for (name, w, high, all, max_age) in wins {
        let age = w.as_ref().map(|w| (r.now - w.seen_at) / 60_000);
        match w {
            None => lower(unknown, format!("unknown {h} {name}"), None, false, format!("{h} {name}: no reading")),
            Some(w) if stale(r.now, w.seen_at, max_age) => {
                let (age, what) = match age {
                    Some(a) if a >= 0 => (age, format!("reading {a} min old")),
                    _ => (None, "reading dated in the future".into()),
                };
                lower(unknown, format!("unknown {h} {name}"), age, false, format!("{h} {name}: {what}"))
            }
            Some(w) if w.rejected || w.used >= 1.0 || w.used > all => {
                lower(MID, format!("{h} {name} {:.2}", w.used), age, true, format!("{h} {name} {:.2} > {all:.2}", w.used))
            }
            Some(w) if w.used > high => lower(MID, format!("{h} {name} {:.2}", w.used), age, false, format!("{h} {name} {:.2} > {high:.2}", w.used)),
            Some(_) => {}
        }
    }
    (top, caps, why, no_up, lowest)
}

/// Where a chain stands against its budget; `allowed` is the hard limit the user raised it to.
pub fn budget(p: &PolicyV2, chain_usd: f64, allowed: Option<f64>) -> Budget {
    let tb = &p.task_budget;
    let hard = allowed.map_or(tb.hard_limit_usd, |a| a.max(tb.hard_limit_usd));
    let state = match () {
        _ if !tb.enabled => "off",
        _ if chain_usd >= hard => "hard",
        _ if chain_usd >= tb.soft_limit_usd => "soft",
        _ => "ok",
    };
    Budget { chain_usd, soft: tb.soft_limit_usd, hard, state }
}

/// The triggers the signals meet, in the policy's list only.
fn triggers(p: &PolicyV2, signals: &[String]) -> Vec<String> {
    let e = &p.escalation;
    SIGNALS
        .iter()
        .filter(|(code, trigger)| {
            let n = signals.iter().filter(|s| s == code).count() as i64;
            let need = match *code {
                "tests_failed" => e.max_same_failure,
                "review_rejected" => e.max_review_rejections,
                _ => 1,
            };
            n >= need && e.triggers.iter().any(|t| t == trigger)
        })
        .map(|(_, t)| t.to_string())
        .collect()
}

/// The harness to fall back to, if the policy allows it here (spec 31 §4.8).
fn fallback<'a>(p: &'a PolicyV2, bot: &Bot, i: &InputV2) -> Option<&'a String> {
    let f = &p.fallback;
    let quota = i.wait_min.is_some_and(|m| m > f.min_wait_minutes) && f.on_quota_exhausted;
    let ok = f.enabled && !i.manual && !i.switched && i.kind != Some("review") && !f.exclude_bots.iter().any(|w| names(w, bot)) && (quota || (i.down && f.on_harness_unavailable));
    let alts = f.harnesses.get(&bot.harness).filter(|_| ok)?;
    alts.iter().find(|h| **h != bot.harness && i.free.contains(h) && p.levels.contains_key(*h))
}

/// The level, model and effort of a task, and what the runner does with them.
pub fn decide_v2(p: &PolicyV2, bot: &Bot, i: &InputV2) -> DecisionV2 {
    let budget = budget(p, i.chain_usd, i.allowed_usd);
    let (_, min, max) = p.range(bot);
    let mut why = Vec::new();
    let mut apply = match () {
        _ if i.manual => Apply::Manual,
        _ if !p.routes(bot) => Apply::Off,
        _ if p.shadow_mode => Apply::Shadow,
        _ => Apply::Route,
    };
    // Known first: a switch keeps the level, takes no step, and reads the caps of the harness it goes to.
    let alt = fallback(p, bot, i).filter(|_| matches!(apply, Apply::Route | Apply::Shadow));
    let harness = alt.unwrap_or(&bot.harness).clone();
    let (mut level, mut source, rule, mut step) = match &i.prev {
        None => {
            let (l, s, r, w) = base(p, bot, i);
            why.push(w);
            (l, s, r, 0)
        }
        Some(prev) => {
            why.push(format!("chain at {}", LEVELS_V2[prev.level.min(CRITICAL)]));
            (prev.level.min(CRITICAL), prev.source.clone(), prev.rule, prev.step)
        }
    };
    step = step.max(i.steps);
    let (top, mut caps, cap_why, no_up, lowest) = caps(p, bot, &harness, &i.caps);
    let mut cap = None;
    let triggers = triggers(p, &i.signals);
    let mut escalated = false;
    if let (Some(_), Some(t)) = (&i.prev, triggers.first()) {
        let auto = p.bot_policy(bot).and_then(|b| b.auto_escalate).unwrap_or(p.escalation.auto_escalate);
        let not = match () {
            _ if alt.is_some() => Some("harness switch".to_string()), // the signal stays for the next continue
            _ if !p.escalation.enabled => Some("escalation off".into()),
            _ if !auto => Some("auto_escalate off".into()),
            _ if step >= p.escalation.max_steps => Some("max steps".into()),
            _ if matches!(budget.state, "soft" | "hard") => Some("task soft".into()),
            _ if level >= max => Some("max level".into()),
            _ if no_up.is_some() => no_up.clone(),
            _ if level + 1 > top => caps.last().map(|c| c.cap.clone()),
            _ => None,
        };
        match not {
            Some(n) => {
                if n == "task soft" {
                    caps.push(Cap { cap: n.clone(), age_min: None });
                }
                cap = alt.is_none().then(|| n.clone());
                why.push(format!("{t}: no escalation ({n})"));
            }
            None => {
                (level, step, source, escalated) = (level + 1, step + 1, format!("escalate:{t}"), true);
                why.push(format!("{t} → {}", LEVELS_V2[level]));
            }
        }
    }
    let clamped = level.clamp(min, max);
    if clamped != level {
        why.push(format!("{} range {}..{} → {}", bot.name, LEVELS_V2[min], LEVELS_V2[max], LEVELS_V2[clamped]));
        level = clamped;
    }
    let not_up = cap.clone();
    if level > top {
        level = top;
        cap = lowest;
        why.extend(cap_why);
        if top < min {
            caps.push(Cap { cap: "cap below min".into(), age_min: None });
        }
    }
    let ctx_mode = i.prev.as_ref().map(|_| match i.ctx_last {
        _ if alt.is_some() => "handoff",
        Some(ctx) if escalated && p.context.compact_before_escalation && ctx > p.context.soft_limit_tokens => {
            if p.context.compact == "native" && harness == "claude" && ctx <= p.context.hard_limit_tokens { "native" } else { "handoff" }
        }
        _ => "resume",
    });
    // The same session never goes down: its cache was built for the model it has.
    if let (Some(prev), Some("resume")) = (&i.prev, ctx_mode)
        && level < prev.level
    {
        level = prev.level.min(CRITICAL);
        cap = not_up; // nothing was lowered in the end
        why.push(format!("same session → stays {}", LEVELS_V2[level]));
    }
    let map = |h: &str, l: usize| p.levels.get(h).and_then(|m| m.get(LEVELS_V2[l])).cloned();
    let mut target = map(&harness, level);
    // Fable has a weekly window of its own that isn't read: unknown.
    let unknown = level_v2(&p.caps.unknown_usage_max_level).unwrap_or(MID);
    if target.as_ref().is_some_and(|t| t.model.contains("fable")) && level > unknown {
        level = unknown;
        target = map(&harness, level);
        caps.push(Cap { cap: "unknown fable week".into(), age_min: None });
        cap = Some("unknown fable week".into());
        why.push(format!("Fable week unknown → {}", LEVELS_V2[level]));
    }
    let (mut ctx_mode, mut switched_from) = (ctx_mode, None);
    if let Some(alt) = alt {
        why.push(format!("{} waits → {alt}", bot.harness));
        (switched_from, ctx_mode, source) = (Some(bot.harness.clone()), Some("handoff"), "fallback_switch".into());
    }
    // In shadow mode a switch is only logged: the task waits like any other.
    if (i.wait_min.is_some() || i.down) && (alt.is_none() || apply == Apply::Shadow) {
        apply = Apply::Wait;
    }
    if p.enabled && !p.shadow_mode && budget.state == "hard" && apply != Apply::Wait {
        apply = Apply::Block;
        why.insert(0, format!("chain ${:.2} ≥ hard ${:.2}", budget.chain_usd, budget.hard));
    }
    DecisionV2 { apply, harness, level, target, source, rule, caps, cap, signals: i.signals.clone(), triggers, step, escalated, reason: why.join("; "), ctx_mode, switched_from, budget }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bot(name: &str, harness: &str) -> Bot {
        Bot { id: format!("id-{name}"), name: name.into(), harness: harness.into(), ..Default::default() }
    }

    const POLICY: &str = r#"
version = 2
enabled = true
shadow_mode = false
bots = ["Dev", "Arc", "Rev", "Ops"]
start = "mid"
[levels.claude]
low      = { model = "haiku",  effort = "low" }
mid      = { model = "sonnet", effort = "medium" }
high     = { model = "opus",   effort = "medium" }
critical = { model = "opus",   effort = "high" }
[levels.codex]
low      = { model = "gpt-6.3-astra", effort = "low" }
mid      = { model = "gpt-6.3-astra", effort = "medium" }
high     = { model = "gpt-6.3-astra", effort = "high" }
critical = { model = "gpt-6.3-astra", effort = "xhigh" }
[[rule]]
kind = ["mechanical"]
level = "low"
[[rule]]
kind = ["security", "migration"]
level = "high"
[[rule]]
words = ["race condition", "deadlock"]
level = "high"
[bot_policy.Dev]
min_level = "low"
max_level = "critical"
[bot_policy.Arc]
start = "high"
min_level = "mid"
max_level = "critical"
[bot_policy.Rev]
min_level = "mid"
max_level = "critical"
[escalation]
max_steps = 2
[caps.groups]
dev = { bots = ["Dev"], day_usd = 120 }
[task_budget]
enabled = true
soft_limit_usd = 5
hard_limit_usd = 15
[fallback]
enabled = true
min_wait_minutes = 120
exclude_bots = ["Rev"]
[fallback.harnesses]
claude = ["codex"]
codex = ["claude"]
"#;

    const NOW: i64 = 1_000_000_000_000;

    fn win(used: f64, age_min: i64) -> Option<Window> {
        Some(Window { used, seen_at: NOW - age_min * 60_000, rejected: false })
    }

    /// Fresh, low readings: no window caps anything.
    fn calm() -> ReadingV2 {
        ReadingV2 { now: NOW, five_hour: win(0.1, 1), week: win(0.1, 1), ..Default::default() }
    }

    fn policy(edit: &[(&str, &str)]) -> PolicyV2 {
        let text = edit.iter().fold(POLICY.to_string(), |t, (a, b)| {
            assert!(t.contains(a), "{a}");
            t.replacen(a, b, 1)
        });
        PolicyV2::parse(&text).unwrap()
    }

    fn input<'a>(kind: Option<&'a str>, text: &'a str) -> InputV2<'a> {
        InputV2 { kind, text, caps: calm(), free: vec!["claude".into(), "codex".into()], ..Default::default() }
    }

    fn prev(level: usize, step: i64) -> Option<PrevV2> {
        Some(PrevV2 { level, step, source: "kind".into(), rule: Some(1) })
    }

    fn sig(codes: &[&str]) -> Vec<String> {
        codes.iter().map(|s| s.to_string()).collect()
    }

    /// (apply, harness, level, model, source)
    fn short(d: &DecisionV2) -> (Apply, &str, &str, &str, &str) {
        (d.apply, d.harness.as_str(), d.level_name(), d.target.as_ref().map_or("", |t| t.model.as_str()), d.source.as_str())
    }

    fn caps_of(d: &DecisionV2) -> Vec<&str> {
        d.caps.iter().map(|c| c.cap.as_str()).collect()
    }

    /// AC6: one row per row of the table in §4.3, first row that holds.
    #[test]
    fn the_decision_table_in_order() {
        let p = policy(&[]);
        let (dev, cl) = (bot("Dev", "claude"), "claude");
        // 1. Paused, no fallback (a short pause): it waits. Also for --model.
        let i = InputV2 { wait_min: Some(30), ..input(Some("security"), "") };
        assert_eq!(decide_v2(&p, &dev, &i).apply, Apply::Wait);
        let i = InputV2 { wait_min: Some(30), manual: true, chain_usd: 20.0, ..input(None, "") };
        assert_eq!(decide_v2(&p, &dev, &i).apply, Apply::Wait);
        // 2. Over the hard budget, not shadow: no new run, --model too.
        for manual in [false, true] {
            let i = InputV2 { manual, prev: prev(2, 0), chain_usd: 15.0, ..input(None, "") };
            let d = decide_v2(&p, &dev, &i);
            assert_eq!((d.apply, d.budget.state), (Apply::Block, "hard"));
            assert_eq!(over_hard(7, &d.budget), "Chain #7 is over its hard budget ($15.00 of $15.00): the user must allow it");
        }
        // The user allowed more: it runs.
        let i = InputV2 { prev: prev(2, 0), chain_usd: 15.0, allowed_usd: Some(25.0), ..input(None, "") };
        assert_eq!(decide_v2(&p, &dev, &i).apply, Apply::Route);
        // 3. --model: manual, with what v2 would have picked.
        let d = decide_v2(&p, &dev, &InputV2 { manual: true, ..input(Some("security"), "") });
        assert_eq!(short(&d), (Apply::Manual, cl, "high", "opus", "kind"));
        // 4. Not in bots, or off.
        assert_eq!(decide_v2(&p, &bot("Ben", "claude"), &input(None, "")).apply, Apply::Off);
        assert_eq!(decide_v2(&policy(&[("enabled = true", "enabled = false")]), &dev, &input(None, "")).apply, Apply::Off);
        // 5. Shadow: the Bot's model runs; the decision is logged, the hard budget only noted.
        let sh = policy(&[("shadow_mode = false", "shadow_mode = true")]);
        let d = decide_v2(&sh, &dev, &InputV2 { prev: prev(1, 0), chain_usd: 30.0, ..input(None, "") });
        assert_eq!((d.apply, d.budget.state), (Apply::Shadow, "hard"));
        // 6. v1 is router::decide, untouched (its own tests).
        // 7. A new chain: kind, words, the Bot's start, the global start; clamped and capped.
        assert_eq!(short(&decide_v2(&p, &dev, &input(Some("security"), ""))), (Apply::Route, cl, "high", "opus", "kind"));
        assert_eq!(short(&decide_v2(&p, &dev, &input(None, "Fix the Race Condition in the queue"))), (Apply::Route, cl, "high", "opus", "words"));
        assert_eq!(short(&decide_v2(&p, &bot("Arc", "claude"), &input(None, "Plan it"))), (Apply::Route, cl, "high", "opus", "bot"));
        assert_eq!(short(&decide_v2(&p, &dev, &input(None, "Plan it"))), (Apply::Route, cl, "mid", "sonnet", "start"));
        assert_eq!(short(&decide_v2(&p, &bot("Rev", "claude"), &input(Some("mechanical"), ""))).2, "mid", "min_level");
        // 8. A continue with a met trigger: one up.
        let d = decide_v2(&p, &dev, &InputV2 { prev: prev(1, 0), signals: sig(&["explicit_request"]), ..input(None, "") });
        assert_eq!(short(&d), (Apply::Route, cl, "high", "opus", "escalate:explicit_bot_request"));
        assert_eq!((d.step, d.ctx_mode), (1, Some("resume")));
        // 9. A continue without a trigger: the chain's level, whatever its words say.
        let d = decide_v2(&p, &dev, &InputV2 { prev: prev(1, 0), ..input(None, "a deadlock now") });
        assert_eq!(short(&d), (Apply::Route, cl, "mid", "sonnet", "kind"));
        // 10. Paused longer than min_wait, fallback on: the same level on the other harness, with a handoff.
        let d = decide_v2(&p, &dev, &InputV2 { wait_min: Some(300), ..input(Some("security"), "") });
        assert_eq!(short(&d), (Apply::Route, "codex", "high", "gpt-6.3-astra", "fallback_switch"));
        assert_eq!((d.switched_from.as_deref(), d.ctx_mode), (Some("claude"), Some("handoff")));
    }

    #[test]
    fn fallback_never_for_manual_excluded_review_switched_or_shadow() {
        let p = policy(&[]);
        let long = |i: InputV2<'static>| InputV2 { wait_min: Some(300), ..i };
        let cases = [
            ("manual", bot("Dev", "claude"), long(InputV2 { manual: true, ..input(None, "") })),
            ("excluded", bot("Rev", "claude"), long(input(None, ""))),
            ("review", bot("Dev", "claude"), long(input(Some("review"), ""))),
            ("switched", bot("Dev", "claude"), long(InputV2 { switched: true, ..input(None, "") })),
            ("not free", bot("Dev", "claude"), long(InputV2 { free: vec![], ..input(None, "") })),
        ];
        for (what, b, i) in cases {
            assert_eq!(decide_v2(&p, &b, &i).apply, Apply::Wait, "{what}");
        }
        let sh = policy(&[("shadow_mode = false", "shadow_mode = true")]);
        let d = decide_v2(&sh, &bot("Dev", "claude"), &long(input(None, "")));
        assert_eq!((d.apply, d.switched_from.as_deref()), (Apply::Wait, Some("claude")), "logged only");
        let off = policy(&[("enabled = true\nmin_wait", "enabled = false\nmin_wait")]);
        assert_eq!(decide_v2(&off, &bot("Dev", "claude"), &long(input(None, ""))).apply, Apply::Wait);
        // Unavailable harness.
        let d = decide_v2(&p, &bot("Dev", "claude"), &InputV2 { down: true, ..input(None, "") });
        assert_eq!(d.harness, "codex");
    }

    /// AC7: caps by window, with the age of the reading; each harness reads its own.
    #[test]
    fn caps_lower_by_window_and_age() {
        let p = policy(&[]);
        let dev = bot("Dev", "claude");
        let sec = |caps: ReadingV2| decide_v2(&p, &dev, &InputV2 { caps, ..input(Some("security"), "") });
        let d = sec(ReadingV2 { five_hour: win(0.83, 3), ..calm() });
        assert_eq!((d.level_name(), caps_of(&d)), ("mid", vec!["claude 5h 0.83"]));
        assert_eq!((d.caps[0].age_min, d.cap.as_deref()), (Some(3), Some("claude 5h 0.83")));
        assert_eq!(sec(calm()).cap, None);
        assert!(d.reason.contains("claude 5h 0.83 > 0.80 → max mid"), "{}", d.reason);
        let d = sec(ReadingV2 { five_hour: win(0.10, 31), ..calm() });
        assert_eq!((d.level_name(), caps_of(&d)), ("mid", vec!["unknown claude 5h"]));
        let d = sec(ReadingV2 { week: None, ..calm() });
        assert_eq!((d.level_name(), caps_of(&d)), ("mid", vec!["unknown claude week"]));
        let d = sec(ReadingV2 { week: Some(Window { used: 0.2, seen_at: NOW, rejected: true }), ..calm() });
        assert_eq!(caps_of(&d), ["claude week 0.20"]);
        assert_eq!(sec(calm()).level_name(), "high");
        // No Codex reading: a Codex Bot stays at mid. Claude's windows never reach it.
        let ops = bot("Ops", "codex");
        let d = decide_v2(&p, &ops, &InputV2 { caps: ReadingV2 { now: NOW, ..Default::default() }, ..input(Some("security"), "") });
        assert_eq!((d.level_name(), caps_of(&d)), ("mid", vec!["unknown codex 5h", "unknown codex week"]));
        assert_eq!(decide_v2(&p, &ops, &input(Some("security"), "")).level_name(), "high");
        // Budgets, and caps beat min_level.
        let d = sec(ReadingV2 { over_budget: true, ..calm() });
        assert_eq!(caps_of(&d), ["budget"]);
        let d = sec(ReadingV2 { over_group: Some("dev".into()), ..calm() });
        assert_eq!((d.level_name(), caps_of(&d)), ("mid", vec!["group dev"]));
    }

    /// Review 38 R6 and B2: a reading dated in the future, and a harness without windows, are unknown, never fresh or free.
    #[test]
    fn a_future_reading_and_a_harness_without_windows_are_unknown() {
        let p = policy(&[("[[rule]]\nkind = [\"mechanical\"]", "[levels.pi]\nmid = { model = \"m\" }\nhigh = { model = \"h\" }\n[[rule]]\nkind = [\"mechanical\"]"), ("\"Ops\"]", "\"Ops\", \"Pia\"]")]);
        let sec = |b: &Bot, caps| decide_v2(&p, b, &InputV2 { caps, ..input(Some("security"), "") });
        let d = sec(&bot("Dev", "claude"), ReadingV2 { five_hour: win(0.1, -6), ..calm() });
        assert_eq!((d.level_name(), caps_of(&d), d.caps[0].age_min), ("mid", vec!["unknown claude 5h"], None));
        assert_eq!(sec(&bot("Dev", "claude"), ReadingV2 { five_hour: win(0.1, -4), ..calm() }).level_name(), "high", "clocks a little apart");
        let d = sec(&bot("Pia", "pi"), ReadingV2 { now: NOW, ..Default::default() });
        assert_eq!((d.level_name(), caps_of(&d)), ("mid", vec!["unknown pi usage"]));
    }

    /// Review 38 R3 and 39.2: a switch keeps level and steps and takes none, in shadow too; the signal stays for later.
    #[test]
    fn a_harness_switch_neither_takes_nor_loses_an_escalation() {
        let dev = bot("Dev", "claude");
        for (shadow, apply) in [(false, Apply::Route), (true, Apply::Wait)] {
            let p = policy(if shadow { &[("shadow_mode = false", "shadow_mode = true")] } else { &[] });
            let go = |prev| decide_v2(&p, &dev, &InputV2 { wait_min: Some(300), prev, signals: sig(&["explicit_request"]), ..input(None, "") });
            let d = go(prev(1, 0));
            assert_eq!((d.apply, d.harness.as_str(), d.level_name(), d.step, d.escalated), (apply, "codex", "mid", 0, false));
            assert_eq!((d.source.as_str(), d.ctx_mode, d.cap), ("fallback_switch", Some("handoff"), None));
            let d = go(prev(2, 1));
            assert_eq!((d.level_name(), d.step), ("high", 1));
        }
    }

    /// Review 38 B3: a --model or a fallback in between doesn't start `max_steps` again.
    #[test]
    fn steps_are_the_chains() {
        let (p, dev) = (policy(&[]), bot("Dev", "claude"));
        let d = decide_v2(&p, &dev, &InputV2 { prev: prev(1, 0), steps: 2, signals: sig(&["explicit_request"]), ..input(None, "") });
        assert_eq!((d.level_name(), d.step, d.escalated, d.cap.as_deref()), ("mid", 2, false, Some("max steps")));
        assert_eq!(decide_v2(&p, &dev, &InputV2 { steps: 2, ..input(None, "") }).step, 2);
    }

    #[test]
    fn caps_below_min_level_win_and_say_so() {
        let p = policy(&[("[caps.groups]", "[caps]\nunknown_usage_max_level = \"low\"\n[caps.groups]")]);
        let d = decide_v2(&p, &bot("Rev", "claude"), &InputV2 { caps: ReadingV2 { week: None, ..calm() }, ..input(None, "") });
        assert_eq!((d.level_name(), caps_of(&d)), ("low", vec!["unknown claude week", "cap below min"]));
    }

    /// AC8: escalation only on signals, within max_steps, max_level, caps and the soft budget.
    #[test]
    fn escalation_needs_a_signal_and_stops_at_its_limits() {
        let p = policy(&[]);
        let dev = bot("Dev", "claude");
        let go = |prev: Option<PrevV2>, signals: &[&str], f: &dyn Fn(InputV2<'static>) -> InputV2<'static>| decide_v2(&p, &dev, &f(InputV2 { prev, signals: sig(signals), ..input(None, "") }));
        let same = |i| i;
        // No signal: never up, whatever the round.
        assert_eq!(go(prev(1, 0), &[], &same).level_name(), "mid");
        // One review rejection isn't enough, two are; one test failure neither, two yes.
        assert_eq!(go(prev(1, 0), &["review_rejected"], &same).level_name(), "mid");
        assert_eq!(go(prev(1, 0), &["review_rejected", "review_rejected"], &same).source, "escalate:repeated_review_rejection");
        assert_eq!(go(prev(1, 0), &["tests_failed"], &same).level_name(), "mid");
        assert_eq!(go(prev(1, 0), &["tests_failed", "tests_failed"], &same).level_name(), "high");
        assert_eq!(go(prev(1, 0), &["no_progress"], &same).level_name(), "high");
        // Ignored errors never escalate.
        assert_eq!(go(prev(1, 0), &IGNORED, &same).level_name(), "mid");
        // max_steps, max_level.
        assert!(go(prev(2, 2), &["explicit_request"], &same).reason.contains("no escalation (max steps)"));
        assert_eq!(go(prev(3, 1), &["explicit_request"], &same).level_name(), "critical");
        let ops = decide_v2(&p, &bot("Rev", "claude"), &InputV2 { prev: prev(3, 1), signals: sig(&["explicit_request"]), ..input(None, "") });
        assert_eq!((ops.level_name(), ops.step), ("critical", 1));
        let arc = policy(&[("[bot_policy.Rev]\nmin_level = \"mid\"\nmax_level = \"critical\"", "[bot_policy.Rev]\nmin_level = \"mid\"\nmax_level = \"high\"")]);
        let d = decide_v2(&arc, &bot("Rev", "claude"), &InputV2 { prev: prev(2, 0), signals: sig(&["explicit_request"]), ..input(None, "") });
        assert!(d.reason.contains("(max level)"), "{}", d.reason);
        // Soft budget: no escalation, with its cap.
        let d = go(prev(1, 0), &["explicit_request"], &|i| InputV2 { chain_usd: 5.0, ..i });
        assert_eq!((d.level_name(), caps_of(&d)), ("mid", vec!["task soft"]));
        // A window over its "all" mark stops escalation; over "high" it stops it past mid.
        let d = go(prev(0, 0), &["explicit_request"], &|i| InputV2 { caps: ReadingV2 { five_hour: win(0.97, 1), ..calm() }, ..i });
        assert_eq!(d.level_name(), "low");
        let d = go(prev(0, 0), &["explicit_request"], &|i| InputV2 { caps: ReadingV2 { five_hour: win(0.85, 1), ..calm() }, ..i });
        assert_eq!(d.level_name(), "mid");
        let d = go(prev(1, 0), &["explicit_request"], &|i| InputV2 { caps: ReadingV2 { five_hour: win(0.85, 1), ..calm() }, ..i });
        assert_eq!((d.level_name(), d.step), ("mid", 0));
        // Off, or not for this Bot.
        let off = policy(&[("[escalation]\n", "[escalation]\nenabled = false\n")]);
        assert_eq!(decide_v2(&off, &dev, &InputV2 { prev: prev(1, 0), signals: sig(&["explicit_request"]), ..input(None, "") }).level_name(), "mid");
        let no = policy(&[("[bot_policy.Dev]\n", "[bot_policy.Dev]\nauto_escalate = false\n")]);
        assert_eq!(decide_v2(&no, &dev, &InputV2 { prev: prev(1, 0), signals: sig(&["explicit_request"]), ..input(None, "") }).level_name(), "mid");
        // A trigger the policy doesn't list.
        let few = policy(&[("[escalation]\n", "[escalation]\ntriggers = [\"repeated_test_failure\"]\n")]);
        assert_eq!(decide_v2(&few, &dev, &InputV2 { prev: prev(1, 0), signals: sig(&["explicit_request"]), ..input(None, "") }).level_name(), "mid");
    }

    #[test]
    fn a_resumed_session_never_goes_down_a_handoff_may() {
        let p = policy(&[]);
        let dev = bot("Dev", "claude");
        let hot = ReadingV2 { five_hour: win(0.85, 1), ..calm() };
        // Resume: stays high despite the cap.
        let d = decide_v2(&p, &dev, &InputV2 { prev: prev(2, 0), caps: hot.clone(), ..input(None, "") });
        assert_eq!((d.level_name(), d.ctx_mode, d.cap), ("high", Some("resume"), None), "a cap that lowered nothing isn't one");
        // Escalation over the soft context: a handoff (or /compact on Claude when asked for).
        let up = |p: &PolicyV2, ctx| decide_v2(p, &dev, &InputV2 { prev: prev(1, 0), signals: sig(&["explicit_request"]), ctx_last: Some(ctx), ..input(None, "") }).ctx_mode;
        assert_eq!(up(&p, 90_000), Some("resume"));
        assert_eq!(up(&p, 150_000), Some("handoff"));
        let native = policy(&[("[caps.groups]", "[context]\ncompact = \"native\"\n[caps.groups]")]);
        assert_eq!((up(&native, 150_000), up(&native, 250_000)), (Some("native"), Some("handoff")));
        // In a handoff caps may lower the level (fallback is one).
        let d = decide_v2(&p, &dev, &InputV2 { wait_min: Some(300), prev: prev(2, 0), ..input(None, "") });
        assert_eq!((d.ctx_mode, d.harness.as_str()), (Some("handoff"), "codex"));
    }

    #[test]
    fn words_are_whole_phrases_in_the_start_of_the_text() {
        let p = policy(&[]);
        let dev = bot("Dev", "claude");
        assert_eq!(decide_v2(&p, &dev, &input(None, "race-condition here")).source, "words");
        assert_eq!(decide_v2(&p, &dev, &input(None, "a race, then a condition")).source, "start");
        assert_eq!(decide_v2(&p, &dev, &input(None, "deadlocks")).source, "start");
        let late = format!("{} deadlock", "x ".repeat(1100));
        assert_eq!(decide_v2(&p, &dev, &input(None, &late)).source, "start");
        // A kind given: words don't count.
        assert_eq!(decide_v2(&p, &dev, &input(Some("mechanical"), "deadlock")).level_name(), "low");
    }

    /// AC11: the token estimate with the built-in prices matches what Claude Code reported, within 2% (real runs, 20/12/2026;
    /// 390 of the last 400 runs over 5 cents were within 2%).
    #[test]
    fn the_estimate_matches_reported_costs() {
        let p = policy(&[]);
        let runs = [
            ("claude-opus-5-5", 4_945_567, 4_794_182, 151_301, 57_175, 3.31308),
            ("claude-opus-5-5", 7_692_302, 7_435_986, 256_218, 70_602, 4.949373),
            ("claude-sonnet-5-5", 2_980_353, 2_973_602, 6_731, 3_311, 0.357434),
            ("claude-sonnet-5-5", 4_648_901, 4_630_452, 18_415, 5_938, 0.596153),
            ("claude-sonnet-5-5", 5_692_119, 5_561_310, 130_689, 44_743, 1.526557),
        ];
        for (model, input, cached, write, output, reported) in runs {
            let r = CostRow { harness: "claude".into(), model: Some(model.into()), cost_run: None, input, cached, cache_create: Some(write), output };
            let e = estimate(&p.price(model).unwrap(), &r);
            assert!((e / reported - 1.0).abs() < 0.02, "{model}: {e} vs {reported}");
        }
        // Codex reports no cache writes: input less cached at the input price.
        let r = CostRow { harness: "codex".into(), model: Some("gpt-6.3-astra".into()), input: 100_000, cached: 40_000, output: 2_500, ..Default::default() };
        assert!((estimate(&p.price("gpt-6.3-astra").unwrap(), &r) - (0.48 + 0.016 + 0.1)).abs() < 1e-9);
    }

    #[test]
    fn fable_counts_as_unknown() {
        let p = policy(&[("high     = { model = \"opus\",   effort = \"medium\" }", "high     = { model = \"fable\",   effort = \"medium\" }")]);
        let d = decide_v2(&p, &bot("Dev", "claude"), &input(Some("security"), ""));
        assert_eq!((d.level_name(), caps_of(&d)), ("mid", vec!["unknown fable week"]));
    }
}
