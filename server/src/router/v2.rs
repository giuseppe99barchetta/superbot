//! Router policy v2 (spec 31): four levels, a policy per Bot, quota caps with the age of the reading, failure signals,
//! context handoff, budgets, shadow mode, harness fallback, weekly tuning. Here: reading, checking, converting a v1 policy.
//! A key the request asked for but v2 fixes in code is refused with why, not ignored.

// Wired into the runner by decide_v2 and the migrations (spec 31 T2-T3): until then parts are only read by tests.
#![allow(dead_code)]

use super::{check_levels, find, line_of, names, toml_error, Error, Policy, Rule, Target};
use crate::adapters::ModelOption;
use crate::db::Bot;
use serde::{Deserialize, Deserializer};
use std::collections::{BTreeMap, HashSet};

/// Levels, weakest first. `critical` is reached only by escalation.
pub const LEVELS_V2: [&str; 4] = ["low", "mid", "high", "critical"];
const MID: usize = 1;
const CRITICAL: usize = 3;
pub const DEFAULT_V2: &str = include_str!("../router_default_v2.toml");
/// What `delegate --kind` accepts with v2: every kind of the requested policy.
pub const KINDS_V2: [&str; 38] = [
    "mechanical", "format", "translation", "summary", "rename", "changelog", "extraction", "classification",
    "docs", "ui", "ux", "design", "test", "report", "deploy", "review", "research", "feature", "bugfix", "refactor",
    "automation", "configuration", "diagnostics", "integration", "planning", "analysis", "business",
    "security", "concurrency", "migration", "protocol", "architecture", "performance", "regression", "data-integrity",
    "database-migration", "incident", "recovery",
];
pub const TRIGGERS: [&str; 5] = ["repeated_test_failure", "repeated_review_rejection", "no_verifiable_progress", "complexity_limit", "explicit_bot_request"];
/// The sections of a handoff, in this order.
pub const SECTIONS: [&str; 8] =
    ["user_requirements", "acceptance_criteria", "repository_state", "modified_files", "technical_decisions", "failed_attempts", "test_results", "remaining_work"];

/// Why each refused key is refused (spec 31 §5).
const REFUSED: [&str; 19] = [
    "max_steps lives in [escalation] in a v2 policy",
    "auto_escalate lives in [escalation] (the default) or in [bot_policy.<Bot>]",
    "escalate_after_rounds is gone: v2 never escalates on the number of rounds, only on failure signals",
    "level_order is fixed: low, mid, high, critical",
    "[price] weights are gone: use [prices.\"<model>\"] with input, output, cache_read, cache_write in USD per million tokens",
    "only a failure signal escalates in v2: the key can't change that",
    "a reason is always required",
    "always: every new task starts from the rules",
    "compact_before_escalation lives in [context]",
    "the ignored errors are fixed in code: a stronger model doesn't fix network, quota, permission or credential errors",
    "a harness switch always uses a handoff: sessions never move between harnesses",
    "a temporary rate limit waits for its reset; a full quota is on_quota_exhausted",
    "fixed at one switch per chain",
    "a harness switch always carries a handoff",
    "an explicit --model is always respected, and binds the task to its harness (there is no --harness)",
    "replaced by min_wait_minutes: the pause already waits for the provider's reset",
    "fixed: over the soft limit, no automatic escalation",
    "fixed: over the hard limit, no new run of the chain until the user allows it",
    "telemetry is always on: a decision costs one row, and tuning needs it. Only retention_days can be set",
];

/// A key v2 refuses on purpose: reading it fails with `REFUSED[M]`, on its line.
#[derive(Debug)]
pub struct No<const M: usize>;

impl<'de, const M: usize> Deserialize<'de> for No<M> {
    fn deserialize<D: Deserializer<'de>>(_: D) -> Result<Self, D::Error> {
        Err(serde::de::Error::custom(REFUSED[M]))
    }
}

type Levels = BTreeMap<String, BTreeMap<String, Target>>;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct PolicyV2 {
    pub version: i64,
    pub enabled: bool,
    pub shadow_mode: bool,
    pub bots: Vec<String>,
    pub start: String,
    pub levels: Levels,
    #[serde(rename = "rule")]
    pub rules: Vec<Rule>,
    pub bot_policy: BTreeMap<String, BotPolicy>,
    pub escalation: Escalation,
    pub context: Context,
    pub caps: CapsV2,
    pub task_budget: TaskBudget,
    pub fallback: Fallback,
    pub telemetry: Telemetry,
    pub tuning: Tuning,
    pub prices: BTreeMap<String, Price>,
    #[serde(rename = "max_steps")]
    _max_steps: Option<No<0>>,
    #[serde(rename = "auto_escalate")]
    _auto_escalate: Option<No<1>>,
    #[serde(rename = "escalate_after_rounds")]
    _escalate_after_rounds: Option<No<2>>,
    #[serde(rename = "level_order")]
    _level_order: Option<No<3>>,
    #[serde(rename = "price")]
    _price: Option<No<4>>,
}

impl Default for PolicyV2 {
    fn default() -> PolicyV2 {
        PolicyV2 {
            version: 0,
            enabled: false,
            // Left out = the safe side: log only.
            shadow_mode: true,
            bots: Vec::new(),
            start: "mid".into(),
            levels: Levels::new(),
            rules: Vec::new(),
            bot_policy: BTreeMap::new(),
            escalation: Escalation::default(),
            context: Context::default(),
            caps: CapsV2::default(),
            task_budget: TaskBudget::default(),
            fallback: Fallback::default(),
            telemetry: Telemetry::default(),
            tuning: Tuning::default(),
            prices: BTreeMap::new(),
            _max_steps: None,
            _auto_escalate: None,
            _escalate_after_rounds: None,
            _level_order: None,
            _price: None,
        }
    }
}

/// Left out: `start` = the global one, `min_level` = low, `max_level` = high (critical only when allowed),
/// `auto_escalate` = `escalation.auto_escalate`.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BotPolicy {
    pub start: Option<String>,
    pub min_level: Option<String>,
    pub max_level: Option<String>,
    pub auto_escalate: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Escalation {
    pub enabled: bool,
    pub auto_escalate: bool,
    pub max_steps: i64,
    pub max_same_failure: i64,
    pub max_review_rejections: i64,
    pub triggers: Vec<String>,
    #[serde(rename = "require_failure_signal")]
    _require_failure_signal: Option<No<5>>,
    #[serde(rename = "rounds_alone")]
    _rounds_alone: Option<No<5>>,
    #[serde(rename = "require_reason")]
    _require_reason: Option<No<6>>,
    #[serde(rename = "reset_on_new_task")]
    _reset_on_new_task: Option<No<7>>,
    #[serde(rename = "compact_before_escalation")]
    _compact_before_escalation: Option<No<8>>,
    #[serde(rename = "ignore")]
    _ignore: Option<No<9>>,
}

impl Default for Escalation {
    fn default() -> Escalation {
        Escalation {
            enabled: true,
            auto_escalate: true,
            max_steps: 2,
            max_same_failure: 2,
            max_review_rejections: 2,
            triggers: TRIGGERS.map(String::from).into(),
            _require_failure_signal: None,
            _rounds_alone: None,
            _require_reason: None,
            _reset_on_new_task: None,
            _compact_before_escalation: None,
            _ignore: None,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Context {
    pub compact_before_escalation: bool,
    /// "handoff" (deterministic, no tokens) or "native" (Claude's /compact).
    pub compact: String,
    pub soft_limit_tokens: i64,
    pub hard_limit_tokens: i64,
    pub preserve: Vec<String>,
    #[serde(rename = "compact_before_harness_switch")]
    _compact_before_harness_switch: Option<No<10>>,
}

impl Default for Context {
    fn default() -> Context {
        Context {
            compact_before_escalation: true,
            compact: "handoff".into(),
            soft_limit_tokens: 100_000,
            hard_limit_tokens: 200_000,
            preserve: SECTIONS.map(String::from).into(),
            _compact_before_harness_switch: None,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Group {
    pub bots: Vec<String>,
    pub day_usd: f64,
}

/// Fractions of a window already used.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct CapsV2 {
    pub claude_week_high: f64,
    pub claude_week_all: f64,
    pub claude_5h_high: f64,
    pub claude_5h_all: f64,
    pub codex_week_high: f64,
    pub codex_week_all: f64,
    pub codex_5h_high: f64,
    pub codex_5h_all: f64,
    pub max_age_5h_minutes: i64,
    pub max_age_week_minutes: i64,
    pub unknown_usage_max_level: String,
    pub bot_day_budget: bool,
    pub groups: BTreeMap<String, Group>,
}

impl Default for CapsV2 {
    fn default() -> CapsV2 {
        CapsV2 {
            claude_week_high: 0.75,
            claude_week_all: 0.90,
            claude_5h_high: 0.80,
            claude_5h_all: 0.95,
            codex_week_high: 0.75,
            codex_week_all: 0.90,
            codex_5h_high: 0.80,
            codex_5h_all: 0.95,
            max_age_5h_minutes: 30,
            max_age_week_minutes: 360,
            unknown_usage_max_level: "mid".into(),
            bot_day_budget: true,
            groups: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct TaskBudget {
    pub enabled: bool,
    pub soft_limit_usd: f64,
    pub hard_limit_usd: f64,
    #[serde(rename = "on_soft_limit")]
    _on_soft_limit: Option<No<16>>,
    #[serde(rename = "on_hard_limit")]
    _on_hard_limit: Option<No<17>>,
}

impl Default for TaskBudget {
    fn default() -> TaskBudget {
        TaskBudget { enabled: true, soft_limit_usd: 5.0, hard_limit_usd: 15.0, _on_soft_limit: None, _on_hard_limit: None }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Fallback {
    pub enabled: bool,
    pub on_quota_exhausted: bool,
    pub on_harness_unavailable: bool,
    /// Only `false`: `true` is refused.
    pub on_task_failure: bool,
    pub min_wait_minutes: i64,
    pub exclude_bots: Vec<String>,
    pub harnesses: BTreeMap<String, Vec<String>>,
    #[serde(rename = "on_rate_limit")]
    _on_rate_limit: Option<No<11>>,
    #[serde(rename = "max_switches_per_task")]
    _max_switches_per_task: Option<No<12>>,
    #[serde(rename = "preserve_context")]
    _preserve_context: Option<No<13>>,
    #[serde(rename = "compact_context")]
    _compact_context: Option<No<13>>,
    #[serde(rename = "respect_explicit_model")]
    _respect_explicit_model: Option<No<14>>,
    #[serde(rename = "respect_explicit_harness")]
    _respect_explicit_harness: Option<No<14>>,
    #[serde(rename = "rate_limit_wait_seconds")]
    _rate_limit_wait_seconds: Option<No<15>>,
}

impl Default for Fallback {
    fn default() -> Fallback {
        Fallback {
            enabled: false,
            on_quota_exhausted: true,
            on_harness_unavailable: true,
            on_task_failure: false,
            min_wait_minutes: 120,
            exclude_bots: Vec::new(),
            harnesses: BTreeMap::new(),
            _on_rate_limit: None,
            _max_switches_per_task: None,
            _preserve_context: None,
            _compact_context: None,
            _respect_explicit_model: None,
            _respect_explicit_harness: None,
            _rate_limit_wait_seconds: None,
        }
    }
}

/// Only `retention_days`: the switches of the request are refused (`REFUSED[18]`).
#[derive(Debug)]
pub struct Telemetry {
    pub retention_days: i64,
}

impl Default for Telemetry {
    fn default() -> Telemetry {
        Telemetry { retention_days: 90 }
    }
}

impl<'de> Deserialize<'de> for Telemetry {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        // The only key; any other fails while its name is read, so the error points at its line.
        #[derive(PartialEq, Eq, PartialOrd, Ord)]
        struct RetentionDays;
        impl<'de> Deserialize<'de> for RetentionDays {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                let k = String::deserialize(d)?;
                match k.as_str() {
                    "retention_days" => Ok(RetentionDays),
                    _ if k == "enabled" || k.starts_with("log_") || k.starts_with("track_") => Err(serde::de::Error::custom(format!("telemetry.{k}: {}", REFUSED[18]))),
                    _ => Err(serde::de::Error::custom(format!("unknown field `{k}`, expected `retention_days`"))),
                }
            }
        }
        let map = BTreeMap::<RetentionDays, i64>::deserialize(d)?;
        Ok(Telemetry { retention_days: map.get(&RetentionDays).copied().unwrap_or(90) })
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Tuning {
    /// "off", "propose" or "auto".
    pub mode: String,
    pub min_sample: i64,
    pub max_changes_per_week: i64,
    pub trial_days: i64,
    /// What tuning never changes: "rule.<n>" (from 0), "bot_policy.<Bot>.start", "task_budget.soft_limit_usd",
    /// "task_budget.hard_limit_usd", "caps.groups.<group>.day_usd".
    pub locked: Vec<String>,
}

impl Default for Tuning {
    fn default() -> Tuning {
        Tuning { mode: "off".into(), min_sample: 10, max_changes_per_week: 2, trial_days: 7, locked: Vec::new() }
    }
}

/// USD per million tokens. Cache writes are the 1-hour ones (what Claude Code writes, checked on real runs).
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Price {
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write: f64,
    #[serde(default)]
    pub verified: bool,
    #[serde(default)]
    pub source: Option<String>,
}

const PRICE_SOURCE_CLAUDE: &str = "https://platform.claude.com/docs/en/about-claude/pricing (2026-12-20)";
const PRICE_SOURCE_OPENAI: &str = "https://platform.openai.com/docs/pricing (2026-12-20, Standard, short context)";

/// The prices built in, checked on 2026-12-20 (spec 31 §4.12).
// shortcut: Haiku's price over 100k of prompt (5x) is left out; revisit if `low` runs often on big contexts.
pub fn prices_default() -> Vec<(&'static str, Price)> {
    let p = |input, output, cache_read, cache_write, source: &str| Price { input, output, cache_read, cache_write, verified: true, source: Some(source.into()) };
    vec![
        ("claude-fable-5-2", p(8.0, 40.0, 0.20, 16.0, PRICE_SOURCE_CLAUDE)),
        ("claude-opus-5-6", p(4.0, 20.0, 0.20, 8.0, PRICE_SOURCE_CLAUDE)),
        ("claude-sonnet-5-6", p(2.0, 10.0, 0.10, 4.0, PRICE_SOURCE_CLAUDE)),
        // 5.5: no longer listed, still priced for the runs already recorded.
        ("claude-opus-5-5", p(4.0, 20.0, 0.20, 8.0, PRICE_SOURCE_CLAUDE)),
        ("claude-sonnet-5-5", p(2.0, 10.0, 0.10, 4.0, PRICE_SOURCE_CLAUDE)),
        ("claude-haiku-5-5", p(0.10, 0.50, 0.01, 0.20, PRICE_SOURCE_CLAUDE)),
        // Codex doesn't report cache writes: 0, never used.
        ("gpt-6.3-astra", p(8.0, 40.0, 0.40, 0.0, PRICE_SOURCE_OPENAI)),
        ("gpt-6.2-sol", p(2.0, 10.0, 0.10, 0.0, PRICE_SOURCE_OPENAI)),
    ]
}

pub fn level_v2(name: &str) -> Option<usize> {
    LEVELS_V2.iter().position(|l| *l == name)
}

/// Whole words of letters and digits, lowercase: how phrases and texts are compared.
pub fn tokens(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect()
}

impl PolicyV2 {
    /// Reads a v2 policy and checks what needs no outside state (spec 31 §4.4).
    pub fn parse(text: &str) -> Result<PolicyV2, Error> {
        if text.len() > super::MAX_TEXT {
            return Err(Error { line: None, message: format!("The policy is over {} KB", super::MAX_TEXT / 1024) });
        }
        let p: PolicyV2 = toml::from_str(text).map_err(|e| toml_error(text, &e))?;
        let err = |needle: &str, message: String| Err(Error { line: line_of(text, needle), message });
        let levels = LEVELS_V2.join(", ");
        let lvl = |name: &str, what: &str| level_v2(name).ok_or_else(|| Error { line: line_of(text, name), message: format!("Unknown level \"{name}\" for {what}. Levels: {levels}") });
        if p.version != 2 {
            return err("version", format!("Unknown version {}: leave it out for a v1 policy, or write version = 2", p.version));
        }
        for (h, map) in &p.levels {
            if !crate::adapters::NAMES.contains(&h.as_str()) {
                return err(h, format!("Unknown harness \"{h}\". Known: {}", crate::adapters::NAMES.join(", ")));
            }
            if let Some(l) = map.keys().find(|l| level_v2(l).is_none()) {
                return err(l, format!("Unknown level \"{l}\" in levels.{h}. Levels: {levels}"));
            }
        }
        if lvl(&p.start, "start")? == CRITICAL {
            return err("start", "start can't be critical: it's reached only by escalation".into());
        }
        let mut seen = HashSet::new();
        for r in &p.rules {
            if lvl(&r.level, "a rule")? == CRITICAL {
                return err(&r.level, "A rule can't send a task to critical: it's reached only by escalation".into());
            }
            if r.kind.is_empty() == r.words.is_empty() {
                return err("[[rule]]", "Each rule needs either kind or words".into());
            }
            if let Some(k) = r.kind.iter().find(|k| !KINDS_V2.contains(&k.as_str())) {
                return err(k, format!("Unknown kind \"{k}\". Kinds: {}", KINDS_V2.join(", ")));
            }
            if let Some(k) = r.kind.iter().find(|k| !seen.insert(k.as_str())) {
                return err(k, format!("Kind \"{k}\" is in two rules: the second would never match"));
            }
            if r.words.len() > 100 {
                return err("words", "At most 100 phrases in a rule".into());
            }
            let phrase = |w: &str| (1..=60).contains(&w.chars().count()) && w.chars().all(|c| c.is_alphanumeric() || c == ' ' || c == '-') && (1..=4).contains(&tokens(w).len());
            if let Some(w) = r.words.iter().find(|w| !phrase(w)) {
                return err(w, format!("\"{w}\" must be 1 to 4 words (1 to 60 letters, digits, spaces or hyphens)"));
            }
        }
        let routed = |x: &str| p.bots.iter().any(|b| b == "*" || b.eq_ignore_ascii_case(x));
        for (x, bp) in &p.bot_policy {
            if !routed(x) {
                return err(x, format!("[bot_policy.{x}]: {x} isn't in bots"));
            }
            let start = lvl(bp.start.as_deref().unwrap_or(&p.start), &format!("bot_policy.{x}.start"))?;
            let min = lvl(bp.min_level.as_deref().unwrap_or("low"), &format!("bot_policy.{x}.min_level"))?;
            let max = lvl(bp.max_level.as_deref().unwrap_or("high"), &format!("bot_policy.{x}.max_level"))?;
            if start == CRITICAL {
                return err(x, format!("bot_policy.{x}.start can't be critical: it's reached only by escalation"));
            }
            if !(min <= start && start <= max) {
                return err(x, format!("bot_policy.{x} needs min_level <= start <= max_level"));
            }
        }
        let c = &p.caps;
        for (name, high, all) in [
            ("claude_week", c.claude_week_high, c.claude_week_all),
            ("claude_5h", c.claude_5h_high, c.claude_5h_all),
            ("codex_week", c.codex_week_high, c.codex_week_all),
            ("codex_5h", c.codex_5h_high, c.codex_5h_all),
        ] {
            // NaN fails every comparison: `!(..)` refuses it.
            if !(0.0 < high && high <= all && all <= 1.0) {
                return err(&format!("{name}_high"), format!("Caps must be 0 < {name}_high <= {name}_all <= 1"));
            }
        }
        for (key, v) in [("max_age_5h_minutes", c.max_age_5h_minutes), ("max_age_week_minutes", c.max_age_week_minutes)] {
            if !(1..=1440).contains(&v) {
                return err(key, format!("{key} must be 1 to 1440"));
            }
        }
        if lvl(&c.unknown_usage_max_level, "unknown_usage_max_level")? == CRITICAL {
            return err("unknown_usage_max_level", "unknown_usage_max_level can't be critical: missing data is never read as zero usage".into());
        }
        if let Some((g, _)) = c.groups.iter().find(|(_, g)| !(g.day_usd >= 0.0 && g.day_usd.is_finite())) {
            return err(g, format!("day_usd of group {g} must be a number, 0 or more"));
        }
        let e = &p.escalation;
        if !(0..=3).contains(&e.max_steps) {
            return err("max_steps", "max_steps must be 0 to 3".into());
        }
        for (key, v) in [("max_same_failure", e.max_same_failure), ("max_review_rejections", e.max_review_rejections)] {
            if !(1..=5).contains(&v) {
                return err(key, format!("{key} must be 1 to 5"));
            }
        }
        if let Some(t) = subset(&e.triggers, &TRIGGERS) {
            return err(t, format!("\"{t}\" isn't a trigger, or is there twice. Triggers: {}", TRIGGERS.join(", ")));
        }
        let x = &p.context;
        if !(0 < x.soft_limit_tokens && x.soft_limit_tokens <= x.hard_limit_tokens && x.hard_limit_tokens <= 1_000_000) {
            return err("soft_limit_tokens", "Context limits must be 0 < soft_limit_tokens <= hard_limit_tokens <= 1000000".into());
        }
        if let Some(s) = subset(&x.preserve, &SECTIONS) {
            return err(s, format!("\"{s}\" isn't a handoff section, or is there twice. Sections: {}", SECTIONS.join(", ")));
        }
        if !["handoff", "native"].contains(&x.compact.as_str()) {
            return err("compact", "compact must be \"handoff\" or \"native\"".into());
        }
        let b = &p.task_budget;
        if !(0.0 < b.soft_limit_usd && b.soft_limit_usd <= b.hard_limit_usd && b.hard_limit_usd.is_finite()) {
            return err("soft_limit_usd", "Task budget must be 0 < soft_limit_usd <= hard_limit_usd".into());
        }
        let f = &p.fallback;
        if f.on_task_failure {
            return err("on_task_failure", "on_task_failure must be false: a stronger or other model doesn't fix a failure, use signals".into());
        }
        if !(0..=10080).contains(&f.min_wait_minutes) {
            return err("min_wait_minutes", "min_wait_minutes must be 0 to 10080".into());
        }
        let harness = |h: &str| crate::adapters::NAMES.contains(&h);
        for (h, to) in &f.harnesses {
            if let Some(bad) = std::iter::once(h).chain(to).find(|x| !harness(x)) {
                return err(bad, format!("Unknown harness \"{bad}\" in fallback.harnesses. Known: {}", crate::adapters::NAMES.join(", ")));
            }
            if to.contains(h) {
                return err(h, format!("fallback.harnesses.{h} can't fall back to itself"));
            }
        }
        if !(1..=3650).contains(&p.telemetry.retention_days) {
            return err("retention_days", "retention_days must be 1 to 3650".into());
        }
        let t = &p.tuning;
        if !["off", "propose", "auto"].contains(&t.mode.as_str()) {
            return err("mode", "tuning.mode must be \"off\", \"propose\" or \"auto\"".into());
        }
        for (key, v, range) in [("min_sample", t.min_sample, 5..=200), ("max_changes_per_week", t.max_changes_per_week, 0..=5), ("trial_days", t.trial_days, 1..=28)] {
            if !range.contains(&v) {
                return err(key, format!("{key} must be {} to {}", range.start(), range.end()));
            }
        }
        if let Some(l) = t.locked.iter().find(|l| !p.lockable(l)) {
            return err(l, format!("locked \"{l}\" doesn't point at anything tuning can change"));
        }
        for (m, pr) in &p.prices {
            if ![pr.input, pr.output, pr.cache_read, pr.cache_write].iter().all(|v| *v >= 0.0 && v.is_finite()) {
                return err(m, format!("Prices of {m} must be numbers, 0 or more"));
            }
            if pr.source.as_ref().is_some_and(|s| s.chars().count() > 300 || !(s.starts_with("https://") || s == "manual")) {
                return err(m, format!("source of {m} must be an https:// link or \"manual\", at most 300 characters"));
            }
        }
        Ok(p)
    }

    fn lockable(&self, l: &str) -> bool {
        let parts: Vec<&str> = l.split('.').collect();
        match parts[..] {
            ["rule", n] => n.parse::<usize>().is_ok_and(|n| n < self.rules.len()),
            ["bot_policy", x, "start"] => self.bot_policy.keys().any(|k| k.eq_ignore_ascii_case(x)),
            ["task_budget", "soft_limit_usd" | "hard_limit_usd"] => true,
            ["caps", "groups", g, "day_usd"] => self.caps.groups.contains_key(g),
            _ => false,
        }
    }

    /// The policy of this Bot, if it has one.
    pub fn bot_policy(&self, bot: &Bot) -> Option<&BotPolicy> {
        self.bot_policy.iter().find(|(x, _)| names(x, bot)).map(|(_, bp)| bp)
    }

    /// (start, min, max) for this Bot, as level indexes. Parse made sure they exist and are in order.
    pub fn range(&self, bot: &Bot) -> (usize, usize, usize) {
        let bp = self.bot_policy(bot);
        let get = |v: Option<&String>, default: &str| level_v2(v.map_or(default, |s| s.as_str())).unwrap_or(MID);
        (get(bp.and_then(|b| b.start.as_ref()), &self.start), get(bp.and_then(|b| b.min_level.as_ref()), "low"), get(bp.and_then(|b| b.max_level.as_ref()), "high"))
    }

    /// Named in `bots`, or `"*"` and its harness has levels. Ignores `enabled`.
    fn listed(&self, bot: &Bot) -> bool {
        self.bots.iter().any(|w| names(w, bot)) || (self.bots.iter().any(|w| w == "*") && self.levels.contains_key(&bot.harness))
    }

    pub fn routes(&self, bot: &Bot) -> bool {
        self.enabled && self.listed(bot)
    }

    /// The price of a model: the policy's override, else the built-in table.
    pub fn price(&self, model: &str) -> Option<Price> {
        self.prices.get(model).cloned().or_else(|| prices_default().into_iter().find(|(m, _)| *m == model).map(|(_, p)| p))
    }

    /// What budgets count a model without a price at: the dearest known rate for each kind of token. Never 0, which would
    /// switch the budgets off; the user can set its real price, 0 included, in `[prices]`.
    pub fn dearest(&self) -> Price {
        let known = prices_default().into_iter().map(|(_, p)| p).chain(self.prices.values().cloned());
        known.reduce(|a, b| Price { input: a.input.max(b.input), output: a.output.max(b.output), cache_read: a.cache_read.max(b.cache_read), cache_write: a.cache_write.max(b.cache_write), verified: false, source: None }).unwrap()
    }

    /// Checks against the Bots and the models each harness lists now. `strict` (saving) refuses a Bot that doesn't exist.
    pub fn validate(&self, text: &str, bots: &[Bot], models: &dyn Fn(&str) -> Vec<ModelOption>, strict: bool) -> Result<Vec<String>, Error> {
        let err = |needle: &str, message: String| Err(Error { line: line_of(text, needle), message });
        let mut warnings = Vec::new();
        let exists = |who: &str| bots.iter().any(|b| names(who, b));
        let must = self.bots.iter().filter(|w| *w != "*").chain(self.bot_policy.keys());
        let may = self.caps.groups.values().flat_map(|g| &g.bots).chain(&self.fallback.exclude_bots);
        for (who, needed) in must.map(|w| (w, true)).chain(may.map(|w| (w, false))) {
            if !exists(who) {
                if strict && needed {
                    return err(who, format!("No Bot named \"{who}\""));
                }
                warnings.push(format!("No Bot named \"{who}\": ignored"));
            }
        }
        warnings.extend(check_levels(text, &self.levels, models)?);
        for b in bots.iter().filter(|b| self.listed(b)) {
            let (_, min, max) = self.range(b);
            // Caps can push a task below min_level, down to mid or unknown_usage_max_level: those must map too.
            let floor = level_v2(&self.caps.unknown_usage_max_level).unwrap_or(MID).min(MID).min(min);
            let map = self.levels.get(&b.harness);
            if let Some(need) = LEVELS_V2[floor..=max].iter().find(|l| !map.is_some_and(|m| m.contains_key(**l))) {
                return err(&format!("levels.{}", b.harness), format!("{} uses {}: levels.{} needs \"{need}\"", b.name, b.harness, b.harness));
            }
        }
        for (h, map) in &self.levels {
            let list = models(h);
            if map.values().any(|t| find(&list, &t.model).is_some_and(|m| m.id.contains("fable"))) {
                warnings.push(format!("levels.{h} uses Fable: its own weekly window isn't read, so it counts as unknown (at most {})", self.caps.unknown_usage_max_level));
            }
        }
        let used: std::collections::BTreeSet<String> = self.levels.iter().flat_map(|(h, map)| {
            let list = models(h);
            map.values().map(|t| find(&list, &t.model).map_or_else(|| t.model.clone(), |o| o.id.clone())).collect::<Vec<_>>()
        }).collect();
        for m in used.iter().filter(|m| self.price(m).is_none()) {
            warnings.push(format!("{m} has no price: budgets count it at the dearest one. Set [prices.\"{m}\"]"));
        }
        for (m, pr) in &self.prices {
            if !pr.verified {
                warnings.push(format!("The price of {m} isn't verified: its estimates say so"));
            }
        }
        Ok(warnings)
    }
}

/// The first item that isn't in `allowed` or is there twice.
fn subset<'a>(items: &'a [String], allowed: &[&str]) -> Option<&'a str> {
    let mut seen = HashSet::new();
    items.iter().find(|i| !allowed.contains(&i.as_str()) || !seen.insert(i.as_str())).map(|s| s.as_str())
}

/// TOML string: JSON's escapes are valid TOML basic-string escapes.
fn q(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_default()
}

fn list(v: &[String]) -> String {
    format!("[{}]", v.iter().map(|s| q(s)).collect::<Vec<_>>().join(", "))
}

/// A v2 policy from a v1 one, in shadow mode, for the user to read and save. Saves nothing. Returns the text and
/// what didn't carry over.
pub fn convert_v1(text: &str) -> Result<(String, Vec<String>), Error> {
    let p = Policy::parse(text)?;
    let mut warn = Vec::new();
    // v1 "max" is v2 "critical", which no rule and no start may pick.
    let below = |l: &str, what: &str, warn: &mut Vec<String>| {
        if l == "max" {
            warn.push(format!("{what} was \"max\": now \"high\" (critical is reached only by escalation)"));
            "high".to_string()
        } else {
            l.to_string()
        }
    };
    let mut out = String::from("# Converted from a v1 policy. Shadow mode: models don't change until shadow_mode = false.\n");
    out += &format!("version = 2\nenabled = {}\nshadow_mode = true\nbots = {}\nstart = {}\n", p.enabled, list(&p.bots), q(&below(&p.start, "start", &mut warn)));
    for (h, map) in &p.levels {
        out += &format!("\n[levels.{h}]\n");
        for (l, t) in map {
            let l2 = if l == "max" {
                warn.push(format!("levels.{h}.max is now levels.{h}.critical"));
                "critical"
            } else {
                l
            };
            let effort = t.effort.as_ref().map(|e| format!(", effort = {}", q(e))).unwrap_or_default();
            out += &format!("{l2} = {{ model = {}{effort} }}\n", q(&t.model));
        }
    }
    let mut seen = HashSet::new();
    for (n, r) in p.rules.iter().enumerate() {
        let kind: Vec<String> = r.kind.iter().filter(|k| seen.insert(k.as_str())).cloned().collect();
        if kind.len() < r.kind.len() {
            warn.push(format!("rule {n}: kinds already in an earlier rule were dropped (they never matched)"));
        }
        if !r.kind.is_empty() && kind.is_empty() {
            continue;
        }
        let what = if kind.is_empty() { format!("words = {}", list(&r.words)) } else { format!("kind = {}", list(&kind)) };
        out += &format!("\n[[rule]]\n{what}\nlevel = {}\n", q(&below(&r.level, &format!("rule {n}"), &mut warn)));
    }
    out += &format!("\n[escalation]\nauto_escalate = {}\nmax_steps = {}\n", p.auto_escalate, p.max_steps);
    warn.push("escalate_after_rounds is gone: v2 escalates only on failure signals".into());
    let c = &p.caps;
    out += &format!("\n[caps]\nclaude_week_high = {}\nclaude_week_all = {}\nbot_day_budget = {}\n", c.claude_week_high, c.claude_week_all, c.bot_day_budget);
    let groups: Vec<_> = c.groups.iter().filter(|(g, x)| x.day_usd.is_finite() || { warn.push(format!("group {g} had no finite day_usd: dropped")); false }).collect();
    if !groups.is_empty() {
        out += "[caps.groups]\n";
        for (g, x) in groups {
            out += &format!("{} = {{ bots = {}, day_usd = {} }}\n", q(g), list(&x.bots), x.day_usd);
        }
    }
    if !p.price.is_empty() {
        warn.push("[price] weights are gone: estimates use the built-in prices in USD".into());
    }
    Ok((out, warn))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bot(name: &str, harness: &str) -> Bot {
        Bot { id: format!("id-{name}"), name: name.into(), harness: harness.into(), ..Default::default() }
    }

    /// A full policy, as proposed for a real team (high = opus, dev 120 $/day, context 100k/200k).
    const PROPOSED: &str = r#"
version = 2
enabled = true
shadow_mode = true
bots = ["SuperBot","Developer","Architect","Reviewer","Designer","Business","Personal","Domotica","SysAdmin","Research"]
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
kind = ["mechanical","format"]
level = "low"
[[rule]]
kind = ["docs","ui"]
level = "mid"
[[rule]]
kind = ["security","concurrency","migration"]
level = "high"
[[rule]]
words = ["deadlock","race condition","data-loss","corruzione dati"]
level = "high"
[bot_policy.Developer]
start = "mid"
min_level = "low"
max_level = "critical"
[bot_policy.Architect]
start = "high"
min_level = "mid"
max_level = "critical"
auto_escalate = false
[escalation]
enabled = true
auto_escalate = true
max_steps = 2
max_same_failure = 2
max_review_rejections = 2
triggers = ["repeated_test_failure","explicit_bot_request"]
[context]
compact_before_escalation = true
compact = "handoff"
soft_limit_tokens = 100000
hard_limit_tokens = 200000
preserve = ["user_requirements","remaining_work"]
[caps]
claude_5h_high = 0.80
max_age_5h_minutes = 30
unknown_usage_max_level = "mid"
[caps.groups]
dev = { bots = ["Developer","Architect","Reviewer"], day_usd = 120 }
[task_budget]
enabled = true
soft_limit_usd = 5
hard_limit_usd = 15
[fallback]
enabled = true
on_quota_exhausted = true
on_harness_unavailable = true
on_task_failure = false
min_wait_minutes = 120
exclude_bots = ["Reviewer"]
[fallback.harnesses]
claude = ["codex"]
codex = ["claude"]
[telemetry]
retention_days = 90
[tuning]
mode = "propose"
min_sample = 10
max_changes_per_week = 2
trial_days = 7
locked = ["rule.2", "bot_policy.Architect.start", "caps.groups.dev.day_usd"]
[prices."claude-opus-5-5"]
input = 4.0
output = 20.0
cache_read = 0.20
cache_write = 8.0
verified = true
source = "manual"
"#;

    fn lists(h: &str) -> Vec<ModelOption> {
        let m = |id: &str, alias: &str, efforts: &[&str]| ModelOption { id: id.into(), label: String::new(), efforts: efforts.iter().map(|e| e.to_string()).collect(), aliases: vec![alias.into()] };
        let five = ["low", "medium", "high", "xhigh", "max"];
        match h {
            "claude" => vec![m("claude-fable-5-2", "fable", &five), m("claude-opus-5-5", "opus", &five), m("claude-sonnet-5-5", "sonnet", &five), m("claude-haiku-5-5", "haiku", &five)],
            "codex" => vec![m("gpt-6.3-astra", "astra", &["low", "medium", "high", "xhigh", "max", "ultra"])],
            _ => vec![],
        }
    }

    fn team() -> Vec<Bot> {
        let claude = ["SuperBot", "Developer", "Architect", "Designer", "Business", "Personal", "Domotica"].map(|n| bot(n, "claude"));
        claude.into_iter().chain(["Reviewer", "SysAdmin", "Research"].map(|n| bot(n, "codex"))).collect()
    }

    fn refused(text: &str) -> Error {
        PolicyV2::parse(text).unwrap_err()
    }

    #[test]
    fn the_proposed_policy_parses_and_validates() {
        let p = PolicyV2::parse(PROPOSED).unwrap();
        assert!(p.enabled && p.shadow_mode && p.fallback.enabled && p.tuning.mode == "propose");
        assert_eq!(p.validate(PROPOSED, &team(), &lists, true), Ok(vec![]));
        let arch = bot("architect", "claude");
        assert_eq!((p.range(&arch), p.bot_policy(&arch).unwrap().auto_escalate), ((2, 1, 3), Some(false)));
        assert_eq!(p.range(&bot("Designer", "claude")), (1, 0, 2), "no bot_policy: global start, low..high");
        assert!(p.routes(&bot("Research", "codex")) && !p.routes(&bot("Stranger", "claude")));
        assert_eq!(p.caps.claude_5h_all, 0.95, "left out = default");
    }

    #[test]
    fn the_new_install_default_is_v2_shadow_for_every_mapped_bot() {
        let p = PolicyV2::parse(DEFAULT_V2).unwrap();
        assert!(p.enabled && p.shadow_mode && !p.fallback.enabled && p.tuning.mode == "off");
        assert_eq!((p.context.soft_limit_tokens, p.context.hard_limit_tokens), (100_000, 200_000));
        assert_eq!(p.levels["claude"]["high"].model, "opus");
        assert!(p.routes(&bot("Anyone", "claude")) && p.routes(&bot("Rev", "codex")) && !p.routes(&bot("P", "pi")), "pi has no levels");
        assert_eq!(p.validate(DEFAULT_V2, &[bot("Ann", "claude"), bot("P", "pi")], &lists, true), Ok(vec![]));
        let kinds: HashSet<&str> = p.rules.iter().flat_map(|r| r.kind.iter().map(|k| k.as_str())).collect();
        assert_eq!(kinds.len(), KINDS_V2.len(), "the default routes every kind");
        assert!(super::super::KINDS.iter().all(|k| KINDS_V2.contains(k)), "v2 kinds include v1's");
    }

    #[test]
    fn every_refused_key_says_why_on_its_line() {
        let cases = [
            ("", "max_steps = 2", "lives in [escalation]"),
            ("", "auto_escalate = true", "lives in [escalation]"),
            ("", "escalate_after_rounds = 3", "number of rounds"),
            ("", "level_order = [\"low\"]", "fixed: low, mid"),
            ("[price]\n", "haiku = 1", "[prices."),
            ("[escalation]\n", "require_failure_signal = true", "failure signal"),
            ("[escalation]\n", "rounds_alone = false", "failure signal"),
            ("[escalation]\n", "require_reason = true", "reason is always"),
            ("[escalation]\n", "reset_on_new_task = true", "starts from the rules"),
            ("[escalation]\n", "compact_before_escalation = true", "lives in [context]"),
            ("[escalation]\n", "ignore = [\"network_error\"]", "fixed in code"),
            ("[context]\n", "compact_before_harness_switch = true", "handoff"),
            ("[fallback]\n", "on_rate_limit = true", "waits for its reset"),
            ("[fallback]\n", "max_switches_per_task = 1", "one switch"),
            ("[fallback]\n", "preserve_context = true", "handoff"),
            ("[fallback]\n", "compact_context = true", "handoff"),
            ("[fallback]\n", "respect_explicit_model = true", "--model"),
            ("[fallback]\n", "respect_explicit_harness = true", "--model"),
            ("[fallback]\n", "rate_limit_wait_seconds = 120", "min_wait_minutes"),
            ("[fallback]\n", "on_task_failure = true", "use signals"),
            ("[task_budget]\n", "on_soft_limit = \"disable_escalation\"", "no automatic escalation"),
            ("[task_budget]\n", "on_hard_limit = \"pause\"", "user allows"),
            ("[telemetry]\n", "enabled = true", "always on"),
            ("[telemetry]\n", "log_escalations = true", "always on"),
            ("[telemetry]\n", "track_task_duration = true", "always on"),
        ];
        for (section, key, why) in cases {
            let text = format!("version = 2\n\n{section}{key}\n");
            let e = refused(&text);
            // A refused table is pointed at by its header.
            let at = if section == "[price]\n" { "[price]" } else { key };
            let line = text.lines().position(|l| l == at).unwrap() + 1;
            assert!(e.message.contains(why), "{key}: {e:?}");
            assert_eq!(e.line, Some(line), "{key}: {e:?}");
        }
        for unknown in ["foo = 1", "[escalation]\nfoo = 1", "[telemetry]\nfoo = 1", "[bot_policy.X]\nfoo = 1", "[prices.m]\ninput = 1\noutput = 1\ncache_read = 1\ncache_write = 1\nfoo = 1"] {
            assert!(refused(&format!("version = 2\nbots = [\"X\"]\n{unknown}")).message.contains("foo"), "{unknown}");
        }
    }

    #[test]
    fn parse_refuses_what_the_spec_refuses() {
        let bad = |from: &str, to: &str| {
            assert!(PROPOSED.contains(from), "{from}");
            refused(&PROPOSED.replace(from, to)).message
        };
        assert!(bad("version = 2", "version = 3").contains("Unknown version 3"));
        assert!(bad("start = \"mid\"\n[levels", "start = \"critical\"\n[levels").contains("start can't be critical"));
        assert!(bad("level = \"low\"", "level = \"critical\"").contains("can't send a task to critical"));
        assert!(bad("kind = [\"docs\",\"ui\"]", "kind = [\"docs\",\"format\"]").contains("\"format\" is in two rules"));
        assert!(bad("kind = [\"docs\",\"ui\"]", "kind = [\"chores\"]").contains("Unknown kind"));
        assert!(bad("\"deadlock\",", "\"a b c d e\",").contains("1 to 4 words"));
        assert!(bad("\"deadlock\",", "\"dead_lock\",").contains("1 to 4 words"));
        assert!(bad("\"deadlock\",", "\" - \",").contains("1 to 4 words"));
        assert!(bad("[bot_policy.Developer]", "[bot_policy.Nobody]").contains("isn't in bots"));
        assert!(bad("start = \"high\"\nmin_level = \"mid\"", "start = \"low\"\nmin_level = \"mid\"").contains("min_level <= start"));
        assert!(bad("start = \"high\"\nmin_level", "start = \"critical\"\nmin_level").contains("can't be critical"));
        assert!(bad("claude_5h_high = 0.80", "claude_5h_high = 0.99").contains("claude_5h_high <= claude_5h_all"));
        assert!(bad("claude_5h_high = 0.80", "claude_5h_high = nan").contains("Caps"));
        assert!(bad("max_age_5h_minutes = 30", "max_age_5h_minutes = 0").contains("1 to 1440"));
        assert!(bad("unknown_usage_max_level = \"mid\"", "unknown_usage_max_level = \"critical\"").contains("never read as zero"));
        assert!(bad("day_usd = 120", "day_usd = inf").contains("day_usd of group dev"));
        assert!(bad("max_steps = 2", "max_steps = 4").contains("0 to 3"));
        assert!(bad("max_same_failure = 2", "max_same_failure = 0").contains("1 to 5"));
        assert!(bad("\"explicit_bot_request\"]", "\"rounds\"]").contains("isn't a trigger"));
        assert!(bad("\"explicit_bot_request\"]", "\"repeated_test_failure\"]").contains("twice"));
        assert!(bad("hard_limit_tokens = 200000", "hard_limit_tokens = 50000").contains("soft_limit_tokens <= hard"));
        assert!(bad("\"remaining_work\"]", "\"everything\"]").contains("handoff section"));
        assert!(bad("compact = \"handoff\"", "compact = \"llm\"").contains("compact must be"));
        assert!(bad("hard_limit_usd = 15", "hard_limit_usd = 4").contains("Task budget"));
        assert!(bad("codex = [\"claude\"]", "codex = [\"codex\"]").contains("itself"));
        assert!(bad("codex = [\"claude\"]", "codex = [\"other\"]").contains("Unknown harness"));
        assert!(bad("min_wait_minutes = 120", "min_wait_minutes = 20000").contains("0 to 10080"));
        assert!(bad("mode = \"propose\"", "mode = \"yolo\"").contains("tuning.mode"));
        assert!(bad("min_sample = 10", "min_sample = 2").contains("5 to 200"));
        assert!(bad("\"rule.2\"", "\"rule.9\"").contains("locked"));
        assert!(bad("\"rule.2\"", "\"escalation.max_steps\"").contains("locked"));
        assert!(bad("cache_read = 0.20", "cache_read = -1").contains("0 or more"));
        assert!(bad("source = \"manual\"", "source = \"http://x\"").contains("https://"));
        assert!(bad("[levels.codex]", "[levels.other]").contains("Unknown harness"));
        assert!(bad("low      = { model = \"haiku\"", "tiny = { model = \"haiku\"").contains("Unknown level"));
    }

    #[test]
    fn validate_checks_bots_models_and_ranges() {
        let check = |text: &str, bots: &[Bot]| PolicyV2::parse(text).unwrap().validate(text, bots, &lists, true);
        let team = team();
        let msg = |text: String| check(&text, &team).unwrap_err().message;
        // A model the harness doesn't list, an effort the model lacks (sonnet has no "ultra").
        assert!(msg(PROPOSED.replace("model = \"gpt-6.3-astra\", effort = \"low\"", "model = \"opus\", effort = \"low\"")).contains("codex has no model opus"));
        assert!(msg(PROPOSED.replace("model = \"sonnet\", effort = \"medium\"", "model = \"sonnet\", effort = \"ultra\"")).contains("no effort \"ultra\""));
        // A level a routed Bot can reach but its harness doesn't map: Developer goes up to critical.
        assert!(msg(PROPOSED.replace("critical = { model = \"opus\",   effort = \"high\" }", "")).contains("levels.claude needs \"critical\""));
        // Caps can push Architect (min mid) down to mid even though... mid is mapped; with low left out a low-min Bot fails.
        assert!(msg(PROPOSED.replace("low      = { model = \"haiku\",  effort = \"low\" }", "")).contains("needs \"low\""));
        // A deleted Bot: refused on save, a warning on load; a Bot policy for a Bot that is gone too.
        let without_dev: Vec<Bot> = team.iter().filter(|b| b.name != "Developer").cloned().collect();
        assert!(check(PROPOSED, &without_dev).unwrap_err().message.contains("No Bot named \"Developer\""));
        let p = PolicyV2::parse(PROPOSED).unwrap();
        assert_eq!(p.validate(PROPOSED, &without_dev, &lists, false).unwrap().len(), 3, "bots, bot_policy, group dev");
        // An empty model list can't be checked.
        let empty = |h: &str| if h == "codex" { vec![] } else { lists(h) };
        assert!(p.validate(PROPOSED, &team, &empty, true).unwrap_err().message.contains("Can't check the models of codex"));
        // Fable and an unverified price: warnings only.
        let fable = PROPOSED.replace("critical = { model = \"opus\",   effort = \"high\" }", "critical = { model = \"fable\", effort = \"high\" }").replace("verified = true", "verified = false");
        let w = check(&fable, &team).unwrap();
        assert!(w.len() == 2 && w[0].contains("Fable") && w[1].contains("isn't verified"), "{w:?}");
    }

    #[test]
    fn prices_are_the_verified_table_unless_overridden() {
        let p = PolicyV2::parse("version = 2\n[prices.\"claude-opus-5-5\"]\ninput = 5\noutput = 25\ncache_read = 0.5\ncache_write = 10\n").unwrap();
        let opus = p.price("claude-opus-5-5").unwrap();
        assert_eq!((opus.input, opus.verified, opus.source), (5.0, false, None));
        let sonnet = p.price("claude-sonnet-5-5").unwrap();
        assert_eq!((sonnet.input, sonnet.output, sonnet.cache_read, sonnet.cache_write, sonnet.verified), (2.0, 10.0, 0.10, 4.0, true));
        assert!(crate::adapters::models("claude").iter().all(|m| p.price(&m.id).is_some()), "every listed Claude model has a price");
        let list = crate::adapters::models("claude");
        for alias in ["opus", "sonnet", "haiku", "fable"] {
            assert!(p.price(&crate::router::find(&list, alias).expect(alias).id).is_some(), "{alias} is priced");
        }
        assert_eq!(p.price("some-model"), None, "no price is no estimate, never 0");
    }

    /// Review 38 R4: a model without a price counts at the dearest rates, and the user is told.
    #[test]
    fn a_model_without_a_price_is_never_free() {
        let p = PolicyV2::parse("version = 2\n[levels.claude]\nlow = { model = \"new-model\" }\nmid = { model = \"claude-opus-5-5\" }\nhigh = { model = \"claude-opus-5-5\" }").unwrap();
        let d = p.dearest();
        assert!(p.price("new-model").is_none() && prices_default().iter().all(|(_, x)| x.input <= d.input && x.output <= d.output && x.cache_read <= d.cache_read && x.cache_write <= d.cache_write));
        let list = |_: &str| ["new-model", "claude-opus-5-5"].iter().map(|m| ModelOption { id: m.to_string(), label: String::new(), efforts: vec![], aliases: vec![] }).collect();
        let w = p.validate("", &[], &list, true).unwrap();
        assert_eq!(w.iter().filter(|w| w.contains("has no price")).count(), 1, "{w:?}");
    }

    #[test]
    fn convert_v1_gives_a_valid_v2_in_shadow() {
        let (text, warn) = convert_v1(&super::super::DEFAULT.replace("enabled = false", "enabled = true")).unwrap();
        let p = PolicyV2::parse(&text).unwrap_or_else(|e| panic!("{e}\n{text}"));
        assert!(p.enabled && p.shadow_mode && p.rules.len() == 4 && p.escalation.max_steps == 1);
        assert_eq!(p.levels["claude"]["high"].model, "opus");
        assert_eq!(p.caps.groups["dev"].day_usd, 60.0);
        assert_eq!(p.rules[3].words.len(), 11);
        assert!(warn.iter().any(|w| w.contains("rounds")) && warn.iter().any(|w| w.contains("[price]")), "{warn:?}");
        let bots: Vec<Bot> = ["Developer", "Architect", "Designer", "Business", "Personal", "Domotica"].map(|n| bot(n, "claude")).into();
        assert!(p.validate(&text, &[bots, vec![bot("Reviewer", "codex")]].concat(), &lists, true).is_ok());
        // v1 "max" becomes critical in the map, high in rules and start; a kind in two v1 rules stays in the first.
        let v1 = "start = \"max\"\n[levels.claude]\nmid = { model = \"sonnet\" }\nmax = { model = \"opus\" }\n[[rule]]\nkind = [\"security\"]\nlevel = \"max\"\n[[rule]]\nkind = [\"security\", \"docs\"]\nlevel = \"mid\"\n[caps.groups]\nx = { bots = [], day_usd = inf }\n";
        let (text, warn) = convert_v1(v1).unwrap();
        let p = PolicyV2::parse(&text).unwrap_or_else(|e| panic!("{e}\n{text}"));
        assert_eq!((p.start.as_str(), p.levels["claude"]["critical"].model.as_str(), p.rules[0].level.as_str()), ("high", "opus", "high"));
        assert_eq!((p.rules[1].kind.clone(), p.caps.groups.len()), (vec!["docs".to_string()], 0));
        assert_eq!(warn.len(), 6, "{warn:?}");
    }
}
