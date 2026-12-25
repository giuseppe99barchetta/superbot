//! Model router: picks a task's model and effort from a policy the user writes, by kind, words, and the task's chain.
//! Never asks a model. `decide` is pure: the caller reads the policy, the chain, and the caps. See docs/adr/0015.

use crate::adapters::{self, ModelOption};
use crate::db::Bot;
use serde::Deserialize;
use std::collections::BTreeMap;

mod decide2;
pub mod handoff;
pub mod tuning;
mod v2;
pub use decide2::*;
pub use v2::*;

/// What `delegate --kind` accepts.
pub const KINDS: [&str; 14] =
    ["security", "concurrency", "migration", "protocol", "feature", "bugfix", "ui", "docs", "test", "report", "deploy", "review", "research", "mechanical"];
/// Levels, weakest first. Rules name these; each harness maps them to its models.
pub const LEVELS: [&str; 4] = ["low", "mid", "high", "max"];
const MID: usize = 1;
const HIGH: usize = 2;
pub const DEFAULT: &str = include_str!("router_default.toml");
pub const MAX_TEXT: usize = 16 * 1024;
/// The start of a task's text that `words` rules read.
const WORDS_IN: usize = 2000;

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Target {
    pub model: String,
    pub effort: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    #[serde(default)]
    pub kind: Vec<String>,
    #[serde(default)]
    pub words: Vec<String>,
    pub level: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Group {
    pub bots: Vec<String>,
    pub day_usd: f64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Caps {
    pub claude_week_high: f64,
    pub claude_week_all: f64,
    pub bot_day_budget: bool,
    pub groups: BTreeMap<String, Group>,
}

impl Default for Caps {
    fn default() -> Caps {
        Caps { claude_week_high: 0.8, claude_week_all: 0.95, bot_day_budget: true, groups: BTreeMap::new() }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Policy {
    pub enabled: bool,
    pub bots: Vec<String>,
    pub start: String,
    pub max_steps: i64,
    pub escalate_after_rounds: i64,
    pub auto_escalate: bool,
    pub levels: BTreeMap<String, BTreeMap<String, Target>>,
    #[serde(rename = "rule")]
    pub rules: Vec<Rule>,
    pub caps: Caps,
    pub price: BTreeMap<String, f64>,
}

impl Default for Policy {
    fn default() -> Policy {
        Policy {
            enabled: false,
            bots: Vec::new(),
            start: "mid".into(),
            max_steps: 1,
            escalate_after_rounds: 2,
            auto_escalate: true,
            levels: BTreeMap::new(),
            rules: Vec::new(),
            caps: Caps::default(),
            price: BTreeMap::new(),
        }
    }
}

/// What is wrong with a policy, and on which line if known.
#[derive(Debug, PartialEq)]
pub struct Error {
    pub line: Option<usize>,
    pub message: String,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self.line {
            Some(n) => write!(f, "line {n}: {}", self.message),
            None => f.write_str(&self.message),
        }
    }
}

fn level_of(name: &str) -> Option<usize> {
    LEVELS.iter().position(|l| *l == name)
}

/// The first line that holds `needle` as a TOML string or key.
// shortcut: finds the first mention, not the exact one; enough to point at the line in an editor.
fn line_of(text: &str, needle: &str) -> Option<usize> {
    let quoted = format!("\"{needle}\"");
    text.lines().position(|l| l.contains(&quoted)).or_else(|| text.lines().position(|l| l.contains(needle))).map(|n| n + 1)
}

/// Is `who` (a name or an id) this Bot?
pub fn names(who: &str, bot: &Bot) -> bool {
    who == bot.id || who.eq_ignore_ascii_case(&bot.name)
}

impl Policy {
    /// Reads a policy and checks what needs no outside state: sizes, names, ranges.
    pub fn parse(text: &str) -> Result<Policy, Error> {
        if text.len() > MAX_TEXT {
            return Err(Error { line: None, message: format!("The policy is over {} KB", MAX_TEXT / 1024) });
        }
        let p: Policy = toml::from_str(text).map_err(|e| v2_hint(text).unwrap_or_else(|| toml_error(text, &e)))?;
        let err = |needle: &str, message: String| Err(Error { line: line_of(text, needle), message });
        for (h, map) in &p.levels {
            if !adapters::NAMES.contains(&h.as_str()) {
                return err(h, format!("Unknown harness \"{h}\". Known: {}", adapters::NAMES.join(", ")));
            }
            if let Some(l) = map.keys().find(|l| level_of(l).is_none()) {
                return err(l, format!("Unknown level \"{l}\" in levels.{h}. Levels: {}", LEVELS.join(", ")));
            }
        }
        if level_of(&p.start).is_none() {
            return err("start", format!("Unknown level \"{}\" for start. Levels: {}", p.start, LEVELS.join(", ")));
        }
        for r in &p.rules {
            if level_of(&r.level).is_none() {
                return err(&r.level, format!("Unknown level \"{}\" in a rule. Levels: {}", r.level, LEVELS.join(", ")));
            }
            if r.kind.is_empty() == r.words.is_empty() {
                return err("[[rule]]", "Each rule needs either kind or words".into());
            }
            if let Some(k) = r.kind.iter().find(|k| !KINDS.contains(&k.as_str())) {
                return err(k, format!("Unknown kind \"{k}\". Kinds: {}", KINDS.join(", ")));
            }
            if r.words.len() > 100 {
                return err("words", "At most 100 words in a rule".into());
            }
            if let Some(w) = r.words.iter().find(|w| w.is_empty() || w.chars().count() > 40 || !w.chars().all(char::is_alphanumeric)) {
                return err(w, format!("\"{w}\" must be one word of 1 to 40 letters or digits"));
            }
        }
        if !(0..=2).contains(&p.max_steps) {
            return err("max_steps", "max_steps must be 0 to 2".into());
        }
        if !(1..=5).contains(&p.escalate_after_rounds) {
            return err("escalate_after_rounds", "escalate_after_rounds must be 1 to 5".into());
        }
        let c = &p.caps;
        if c.claude_week_high.is_nan() || c.claude_week_all.is_nan() || c.claude_week_high <= 0.0 || c.claude_week_high > c.claude_week_all || c.claude_week_all > 1.0 {
            return err("claude_week_high", "Caps must be 0 < claude_week_high <= claude_week_all <= 1".into());
        }
        if let Some((g, _)) = c.groups.iter().find(|(_, g)| g.day_usd.is_nan() || g.day_usd < 0.0) {
            return err(g, format!("day_usd of group {g} must be 0 or more"));
        }
        if let Some((m, _)) = p.price.iter().find(|(_, v)| v.is_nan() || **v <= 0.0) {
            return err(m, format!("The price of {m} must be over 0"));
        }
        Ok(p)
    }

    /// Checks the policy against the Bots and the models each harness lists. `strict` (when saving) refuses
    /// a Bot that doesn't exist; otherwise it's ignored with a warning. Returns the warnings.
    pub fn validate(&self, text: &str, bots: &[Bot], models: &dyn Fn(&str) -> Vec<ModelOption>, strict: bool) -> Result<Vec<String>, Error> {
        let err = |needle: &str, message: String| Err(Error { line: line_of(text, needle), message });
        let mut warnings = Vec::new();
        // A group may name a Bot that comes later: only a warning.
        let groups = self.caps.groups.values().flat_map(|g| &g.bots).map(|w| (w, false));
        for (who, routed) in self.bots.iter().map(|w| (w, true)).chain(groups) {
            if !bots.iter().any(|b| names(who, b)) {
                if strict && routed {
                    return err(who, format!("No Bot named \"{who}\""));
                }
                warnings.push(format!("No Bot named \"{who}\": ignored"));
            }
        }
        check_levels(text, &self.levels, models)?;
        for b in bots.iter().filter(|b| self.bots.iter().any(|w| names(w, b))) {
            let map = self.levels.get(&b.harness);
            for need in ["mid", self.start.as_str()] {
                if !map.is_some_and(|m| m.contains_key(need)) {
                    return err(&format!("levels.{}", b.harness), format!("{} uses {}: levels.{} needs \"{need}\"", b.name, b.harness, b.harness));
                }
            }
        }
        Ok(warnings)
    }

    pub fn routes(&self, bot: &Bot) -> bool {
        self.enabled && self.bots.iter().any(|w| names(w, bot))
    }

    /// The relative price of a model: its own key, or a key its name holds ("claude-opus-5-5" has "opus").
    pub fn price_of(&self, model: &str) -> Option<f64> {
        self.price.get(model).or_else(|| self.price.iter().find(|(k, _)| model.contains(k.as_str())).map(|(_, v)| v)).copied()
    }
}

/// Each harness's models and efforts exist: a list that can't be read now is refused, not skipped.
fn check_levels(text: &str, levels: &BTreeMap<String, BTreeMap<String, Target>>, models: &dyn Fn(&str) -> Vec<ModelOption>) -> Result<Vec<String>, Error> {
    let err = |needle: &str, message: String| Err(Error { line: line_of(text, needle), message });
    for (h, map) in levels {
        let list = models(h);
        if list.is_empty() {
            return err(h, format!("Can't check the models of {h} now (is it installed and logged in?)"));
        }
        for (level, t) in map {
            let Some(m) = find(&list, &t.model) else {
                return err(&t.model, format!("{h} has no model {} (levels.{h}.{level})", t.model));
            };
            if let Some(e) = t.effort.as_ref().filter(|e| !m.efforts.contains(e)) {
                return err(e, format!("{} takes no effort \"{e}\". Efforts: {}", t.model, m.efforts.join(", ")));
            }
        }
    }
    Ok(Vec::new())
}

fn toml_error(text: &str, e: &toml::de::Error) -> Error {
    Error { line: e.span().map(|s| text[..s.start.min(text.len())].matches('\n').count() + 1), message: e.message().trim().to_string() }
}

/// Keys only a v2 policy has, at the top and in [caps].
const V2_KEYS: [&str; 9] = ["shadow_mode", "bot_policy", "escalation", "context", "task_budget", "fallback", "telemetry", "tuning", "prices"];
const V2_CAPS: [&str; 9] =
    ["claude_5h_high", "claude_5h_all", "codex_week_high", "codex_week_all", "codex_5h_high", "codex_5h_all", "max_age_5h_minutes", "max_age_week_minutes", "unknown_usage_max_level"];

/// A v1 text with a v2 key: say how to fix it rather than "unknown field".
fn v2_hint(text: &str) -> Option<Error> {
    let t: toml::Table = toml::from_str(text).ok()?;
    let caps = t.get("caps").and_then(|c| c.as_table());
    let key = V2_KEYS.iter().find(|k| t.contains_key(**k)).or_else(|| V2_CAPS.iter().find(|k| caps.is_some_and(|c| c.contains_key(**k))))?;
    Some(Error { line: line_of(text, key), message: format!("{key} is a v2 key: add version = 2 at the top") })
}

/// A policy of either version: without `version` it's v1 and reads exactly as before.
#[derive(Debug)]
pub enum Any {
    V1(Policy),
    V2(Box<PolicyV2>),
}

/// Reads a policy of either version.
pub fn parse(text: &str) -> Result<Any, Error> {
    if text.len() > MAX_TEXT {
        return Err(Error { line: None, message: format!("The policy is over {} KB", MAX_TEXT / 1024) });
    }
    let t: toml::Table = toml::from_str(text).map_err(|e| toml_error(text, &e))?;
    match t.get("version") {
        None => Policy::parse(text).map(Any::V1),
        Some(_) => PolicyV2::parse(text).map(|p| Any::V2(Box::new(p))),
    }
}

impl Any {
    pub fn validate(&self, text: &str, bots: &[Bot], models: &dyn Fn(&str) -> Vec<ModelOption>, strict: bool) -> Result<Vec<String>, Error> {
        match self {
            Any::V1(p) => p.validate(text, bots, models, strict),
            Any::V2(p) => p.validate(text, bots, models, strict),
        }
    }

    pub fn enabled(&self) -> bool {
        match self {
            Any::V1(p) => p.enabled,
            Any::V2(p) => p.enabled,
        }
    }

    pub fn routes(&self, bot: &Bot) -> bool {
        match self {
            Any::V1(p) => p.routes(bot),
            Any::V2(p) => p.routes(bot),
        }
    }

    /// May the Bot ask for a stronger model on its own?
    pub fn auto_escalate(&self, bot: &Bot) -> bool {
        match self {
            Any::V1(p) => p.auto_escalate,
            Any::V2(p) => !p.shadow_mode && p.escalation.enabled && p.bot_policy(bot).and_then(|b| b.auto_escalate).unwrap_or(p.escalation.auto_escalate),
        }
    }

    pub fn levels(&self) -> &BTreeMap<String, BTreeMap<String, Target>> {
        match self {
            Any::V1(p) => &p.levels,
            Any::V2(p) => &p.levels,
        }
    }
}

/// The built-in policy: v2 in shadow mode on a new install, v1 off on one from before v2 (spec 31 §4.10).
pub fn default_text(db: &crate::db::Db) -> &'static str {
    if db.kv("router:fresh").is_some() { DEFAULT_V2 } else { DEFAULT }
}

/// The policy in force: the user's, or the built-in one.
pub fn load(db: &crate::db::Db) -> Result<Any, Error> {
    parse(&db.router_text().unwrap_or_else(|| default_text(db).to_string()))
}

pub fn find<'a>(list: &'a [ModelOption], model: &str) -> Option<&'a ModelOption> {
    list.iter().find(|o| o.id == model || o.aliases.iter().any(|a| a == model))
}

/// The caps as read when the task starts.
#[derive(Clone, Debug, Default)]
pub struct Reading {
    /// Claude's 7-day window, 0..1. None = no reading.
    pub week: Option<f64>,
    pub over_budget: bool,
    /// The first group of the Bot over its daily cost.
    pub over_group: Option<String>,
}

/// The task before this one in its `--continue` chain, as it was routed.
#[derive(Clone, Debug)]
pub struct Prev {
    pub level: usize,
    pub step: i64,
    pub source: String,
    pub rule: Option<i64>,
    /// The chain already went up once because its Bot asked.
    pub asked: bool,
}

#[derive(Debug, Default)]
pub struct Input<'a> {
    pub harness: &'a str,
    pub kind: Option<&'a str>,
    /// Title and text.
    pub text: &'a str,
    pub prev: Option<Prev>,
    /// Which `--continue` of its chain this is: 0 for the first task.
    pub round: i64,
    /// `--escalate`.
    pub escalate: bool,
    /// The Bot ran `botctl escalate`.
    pub ask: bool,
    pub caps: Reading,
}

#[derive(Debug, PartialEq)]
pub struct Decision {
    pub level: usize,
    /// None: the harness has no levels.
    pub target: Option<Target>,
    pub source: String,
    pub rule: Option<i64>,
    /// What kept it lower: "week 0.86", "budget", "group dev", "max steps", "top", "asked".
    pub cap: Option<String>,
    pub step: i64,
}

impl Decision {
    /// Did it go one level up from the task before?
    pub fn up(&self, prev: &Prev) -> bool {
        self.step > prev.step
    }
}

/// Whole words, lowercase.
pub(crate) fn words(text: &str) -> std::collections::HashSet<String> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect()
}

/// The rule for a new chain: the kind if given, else the words, else `start`.
fn first(p: &Policy, i: &Input) -> (usize, &'static str, Option<i64>) {
    let rule = match i.kind {
        Some(k) => p.rules.iter().position(|r| r.kind.iter().any(|x| x == k)).map(|n| (n, "kind")),
        None => {
            let text: String = i.text.chars().take(WORDS_IN).collect();
            let seen = words(&text);
            p.rules.iter().position(|r| r.words.iter().any(|w| seen.contains(&w.to_lowercase()))).map(|n| (n, "words"))
        }
    };
    match rule {
        Some((n, source)) => (level_of(&p.rules[n].level).unwrap_or(MID), source, Some(n as i64)),
        None => (level_of(&p.start).unwrap_or(MID), "start", None),
    }
}

/// The level and model of a task. Within a chain it never goes down, and up by one at most.
pub fn decide(p: &Policy, i: &Input) -> Decision {
    let week = i.caps.week.filter(|_| i.harness == "claude");
    let week_cap = || format!("week {:.2}", week.unwrap_or(0.0));
    // Why the router may not pick "high" on its own now, if it may not.
    let no_high = if week.is_some_and(|w| w > p.caps.claude_week_high) {
        Some(week_cap())
    } else if i.caps.over_budget && p.caps.bot_day_budget {
        Some("budget".to_string())
    } else {
        i.caps.over_group.as_ref().map(|g| format!("group {g}"))
    };
    let (mut level, source, rule, mut cap, mut step);
    match &i.prev {
        None => {
            let (l, s, r) = first(p, i);
            (level, source, rule, cap, step) = (l, s.to_string(), r, None, 0);
            if level >= HIGH && no_high.is_some() {
                (level, cap) = (MID, no_high);
            }
        }
        Some(prev) => {
            (level, step, rule, cap) = (prev.level, prev.step, prev.rule, None);
            let trigger = if i.escalate {
                Some("escalate")
            } else if i.ask {
                Some("ask")
            } else {
                (i.round == p.escalate_after_rounds).then_some("rounds")
            };
            source = trigger.unwrap_or(&prev.source).to_string();
            if trigger.is_some() {
                cap = if step >= p.max_steps {
                    Some("max steps".into())
                } else if i.ask && prev.asked {
                    Some("asked".into())
                } else if level >= HIGH {
                    Some("top".into())
                } else if week.is_some_and(|w| w > p.caps.claude_week_all) {
                    Some(week_cap())
                } else if level + 1 >= HIGH {
                    no_high
                } else {
                    None
                };
                if cap.is_none() {
                    (level, step) = (level + 1, step + 1);
                }
            }
        }
    }
    // A level the harness doesn't map: the nearest one below, else above.
    let map = p.levels.get(i.harness);
    let pick = map.and_then(|m| (0..=level).rev().chain(level + 1..LEVELS.len()).find_map(|l| m.get(LEVELS[l]).map(|t| (l, t.clone()))));
    let (level, target) = match pick {
        Some((l, t)) => (l, Some(t)),
        None => (level, None),
    };
    Decision { level, target, source, rule, cap, step }
}

/// What the asker reads about a cap in the result's header.
pub fn cap_text(cap: &str) -> String {
    match cap.split_once(' ') {
        Some(("week", u)) => format!("Claude week at {:.0}%", u.parse::<f64>().unwrap_or(0.0) * 100.0),
        Some(("group", g)) => format!("group {g} over its daily cost"),
        _ if cap == "budget" => "the Bot is over its daily budget".into(),
        _ if cap == "max steps" => "no more escalations in this chain".into(),
        _ if cap == "asked" => "it already asked for a stronger model once".into(),
        _ if cap == "top" => "already on the strongest level".into(),
        _ => cap.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy(extra: &str) -> Policy {
        Policy::parse(&DEFAULT.replace("enabled = false", &format!("enabled = true\n{extra}"))).unwrap()
    }

    fn bot(name: &str, harness: &str) -> Bot {
        Bot { id: format!("id-{name}"), name: name.into(), harness: harness.into(), ..Default::default() }
    }

    fn claude(level: &str) -> Option<Target> {
        let model = match level {
            "low" => "haiku",
            "mid" => "sonnet",
            _ => "opus",
        };
        Some(Target { model: model.into(), effort: None })
    }

    fn prev(level: usize, step: i64) -> Option<Prev> {
        Some(Prev { level, step, source: "start".into(), rule: None, asked: false })
    }

    #[test]
    fn the_default_parses_and_is_off() {
        let p = Policy::parse(DEFAULT).unwrap();
        assert!(!p.enabled && p.rules.len() == 4 && p.price_of("claude-opus-5-5") == Some(5.0));
        assert!(!p.routes(&bot("Developer", "claude")));
        assert!(policy("").routes(&bot("developer", "claude")) && !policy("").routes(&bot("Reviewer", "codex")));
    }

    #[test]
    fn first_task_by_kind_words_start() {
        let p = policy("");
        let d = |kind: Option<&str>, text: &str| {
            let d = decide(&p, &Input { harness: "claude", kind, text, ..Default::default() });
            (LEVELS[d.level], d.target.map(|t| t.model), d.source, d.rule)
        };
        let m = |s: &str| Some(s.to_string());
        assert_eq!(d(Some("security"), "x"), ("high", m("opus"), "kind".into(), Some(0)));
        assert_eq!(d(Some("mechanical"), "x"), ("low", m("haiku"), "kind".into(), Some(1)));
        assert_eq!(d(Some("docs"), "fix the login"), ("mid", m("sonnet"), "kind".into(), Some(2)), "a kind wins over words");
        assert_eq!(d(None, "Fix login token refresh"), ("high", m("opus"), "words".into(), Some(3)));
        assert_eq!(d(None, "Fix LOGIN."), ("high", m("opus"), "words".into(), Some(3)), "case-insensitive");
        assert_eq!(d(None, "Fix the logins page"), ("mid", m("sonnet"), "start".into(), None), "whole words only");
        assert_eq!(d(None, &format!("{} token", "a ".repeat(1000))), ("mid", m("sonnet"), "start".into(), None), "only the first 2000 characters");
    }

    #[test]
    fn caps_lower_only_what_the_router_picks() {
        let p = policy("");
        let d = |caps: Reading, harness: &str| decide(&p, &Input { harness, kind: Some("security"), caps, ..Default::default() });
        let week = |w| Reading { week: Some(w), ..Default::default() };
        let r = d(week(0.86), "claude");
        assert_eq!((LEVELS[r.level], r.cap.as_deref(), r.target), ("mid", Some("week 0.86"), claude("mid")));
        assert_eq!(d(week(0.80), "claude").level, HIGH, "over the cap, not at it");
        assert_eq!(d(week(0.99), "codex").level, HIGH, "the Claude week caps only Claude");
        assert_eq!(d(Reading { over_budget: true, ..Default::default() }, "claude").cap.as_deref(), Some("budget"));
        assert_eq!(d(Reading { over_group: Some("dev".into()), ..Default::default() }, "claude").cap.as_deref(), Some("group dev"));
        let low = decide(&p, &Input { harness: "claude", kind: Some("mechanical"), caps: week(0.99), ..Default::default() });
        assert_eq!((low.level, low.cap), (0, None), "low stays low");
        let off = Policy::parse(&DEFAULT.replace("bot_day_budget   = true", "bot_day_budget = false")).unwrap();
        assert_eq!(decide(&off, &Input { harness: "claude", kind: Some("security"), caps: Reading { over_budget: true, ..Default::default() }, ..Default::default() }).level, HIGH);
    }

    #[test]
    fn chains_go_up_once_and_never_down() {
        let p = policy("");
        let go = |prev: Option<Prev>, round, escalate, ask, caps: Reading| {
            let d = decide(&p, &Input { harness: "claude", kind: Some("mechanical"), text: "token", prev, round, escalate, ask, caps });
            (LEVELS[d.level], d.step, d.source, d.cap)
        };
        let none = Reading::default;
        let s = |x: &str| x.to_string();
        // E1, then the step cap.
        assert_eq!(go(prev(MID, 0), 1, true, false, none()), ("high", 1, s("escalate"), None));
        assert_eq!(go(prev(HIGH, 1), 2, true, false, none()), ("high", 1, s("escalate"), Some(s("max steps"))));
        // A plain continue keeps the level: never back to `low` for its kind, never down for the week.
        assert_eq!(go(prev(MID, 0), 1, false, false, none()), ("mid", 0, s("start"), None));
        assert_eq!(go(prev(HIGH, 1), 3, false, false, Reading { week: Some(0.99), ..Default::default() }), ("high", 1, s("start"), None));
        // E3: the 2nd continue goes up, the 1st doesn't.
        assert_eq!(go(prev(MID, 0), 2, false, false, none()), ("high", 1, s("rounds"), None));
        // E2 once per chain.
        assert_eq!(go(prev(MID, 0), 1, false, true, none()), ("high", 1, s("ask"), None));
        let asked = Some(Prev { asked: true, ..prev(0, 0).unwrap() });
        let p2 = Policy::parse(&DEFAULT.replace("max_steps = 1", "max_steps = 2")).unwrap();
        let d = decide(&p2, &Input { harness: "claude", prev: asked, round: 1, ask: true, ..Default::default() });
        assert_eq!((d.level, d.cap.as_deref()), (0, Some("asked")));
        // Caps: over the high cap no step to high; over the all cap no step at all.
        assert_eq!(go(prev(MID, 0), 1, true, false, Reading { week: Some(0.86), ..Default::default() }), ("mid", 0, s("escalate"), Some(s("week 0.86"))));
        assert_eq!(go(prev(0, 0), 1, true, false, Reading { week: Some(0.86), ..Default::default() }), ("mid", 1, s("escalate"), None));
        assert_eq!(go(prev(0, 0), 1, true, false, Reading { week: Some(0.96), ..Default::default() }), ("low", 0, s("escalate"), Some(s("week 0.96"))));
        // Never past high on its own, even with steps left.
        let d = decide(&p2, &Input { harness: "claude", prev: prev(HIGH, 1), round: 1, escalate: true, ..Default::default() });
        assert_eq!((d.level, d.cap.as_deref()), (HIGH, Some("top")));
    }

    #[test]
    fn a_harness_maps_its_own_levels() {
        let p = policy("");
        let codex = |kind| decide(&p, &Input { harness: "codex", kind: Some(kind), ..Default::default() });
        let high = codex("security");
        assert_eq!(high.target, Some(Target { model: "gpt-6.3-astra".into(), effort: Some("medium".into()) }));
        let low = codex("mechanical");
        assert_eq!((LEVELS[low.level], low.target.unwrap().effort.as_deref()), ("mid", Some("low")), "no low: the nearest one");
        assert_eq!(decide(&p, &Input { harness: "pi", ..Default::default() }).target, None);
    }

    #[test]
    fn parse_errors_say_the_line() {
        let bad = |from: &str, to: &str| Policy::parse(&DEFAULT.replace(from, to)).unwrap_err();
        let line = |needle: &str, to: &str| DEFAULT.replace(needle, to).lines().position(|l| l.contains(to)).unwrap() + 1;
        let e = bad("\"mechanical\"]", "\"chores\"]");
        assert_eq!((e.line, e.message.contains("Unknown kind \"chores\"")), (Some(line("\"mechanical\"]", "\"chores\"]")), true));
        assert!(bad("[levels.codex]", "[levels.other]").message.contains("Unknown harness"));
        assert!(bad("level = \"low\"", "level = \"tiny\"").message.contains("Unknown level"));
        assert!(bad("max_steps = 1", "max_steps = 3").message.contains("max_steps"));
        assert!(bad("escalate_after_rounds = 2", "escalate_after_rounds = 0").message.contains("escalate_after_rounds"));
        assert!(bad("claude_week_high = 0.80", "claude_week_high = 0.99").message.contains("Caps"));
        assert!(bad("\"deadlock\"]", "\"dead lock\"]").message.contains("one word"));
        assert!(bad("start = \"mid\"", "start = \"top\"").message.contains("start"));
        assert!(bad("enabled = false", "enabled = false\nnope = 1").message.contains("nope"), "unknown keys are refused");
        let syntax = bad("max_steps = 1", "max_steps = ");
        assert!(syntax.line == Some(line("max_steps = 1", "max_steps = ")), "{syntax:?}");
        assert!(Policy::parse(&format!("{DEFAULT}\n#{}", "x".repeat(MAX_TEXT))).unwrap_err().message.contains("KB"));
        assert!(Policy::parse("").is_ok(), "an empty policy is the built-in defaults, off");
        for (v2, key, line) in [("shadow_mode = true", "shadow_mode", 2), ("[escalation]\nmax_steps = 1", "escalation", 2), ("[caps]\nclaude_5h_high = 0.8", "claude_5h_high", 3)] {
            let e = Policy::parse(&format!("enabled = false\n{v2}\n")).unwrap_err();
            assert_eq!(e, Error { line: Some(line), message: format!("{key} is a v2 key: add version = 2 at the top") }, "{v2}");
        }
    }

    #[test]
    fn parse_dispatches_on_version() {
        assert!(matches!(parse(DEFAULT), Ok(Any::V1(_))), "no version: v1, as before");
        assert!(matches!(parse(DEFAULT_V2), Ok(Any::V2(_))));
        assert!(parse("version = 1").unwrap_err().message.contains("Unknown version 1"));
        assert!(parse("version = \"2\"").unwrap_err().message.contains("invalid type"));
        assert!(parse("version = 2\nversion = 2").unwrap_err().line == Some(2), "duplicate keys are a syntax error");
        assert!(parse(&format!("{DEFAULT}\n#{}", "x".repeat(MAX_TEXT))).unwrap_err().message.contains("KB"));
        // The router in force stays v1 until v2 is wired into the runner: a saved v2 text turns it off, with the error.
        assert!(Policy::parse(DEFAULT_V2).unwrap_err().message.contains("version"));
    }

    #[test]
    fn validate_checks_bots_and_models() {
        let text = DEFAULT.replace("enabled = false", "enabled = true");
        let p = Policy::parse(&text).unwrap();
        let claude = || vec![ModelOption { id: "claude-opus-5-5".into(), label: String::new(), efforts: vec!["high".into()], aliases: vec!["opus".into()] },
            ModelOption { id: "s".into(), label: String::new(), efforts: vec![], aliases: vec!["sonnet".into()] },
            ModelOption { id: "h".into(), label: String::new(), efforts: vec![], aliases: vec!["haiku".into()] }];
        let codex = || vec![ModelOption { id: "gpt-6.3-astra".into(), label: String::new(), efforts: vec!["low".into(), "medium".into()], aliases: vec![] }];
        let lists = |h: &str| match h { "claude" => claude(), "codex" => codex(), _ => vec![] };
        let bots = ["Developer", "Architect", "Designer", "Business", "Personal", "Domotica"].map(|n| bot(n, "claude"));
        let all: Vec<Bot> = bots.iter().cloned().chain([bot("Reviewer", "codex")]).collect();
        assert_eq!(p.validate(&text, &all, &lists, true), Ok(vec![]));
        // A deleted Bot: refused on save, a warning on load.
        assert!(p.validate(&text, &all[1..], &lists, true).unwrap_err().message.contains("No Bot named \"Developer\""));
        assert_eq!(p.validate(&text, &all[1..], &lists, false).unwrap().len(), 2, "in bots and in group dev");
        // A Claude model for Codex, an empty list, an effort the model lacks.
        let opus = text.replace("high = { model = \"gpt-6.3-astra\", effort = \"medium\" }", "high = { model = \"opus\" }");
        assert!(Policy::parse(&opus).unwrap().validate(&opus, &all, &lists, true).unwrap_err().message.contains("codex has no model opus"));
        let empty = |h: &str| if h == "codex" { vec![] } else { claude() };
        assert!(p.validate(&text, &all, &empty, true).unwrap_err().message.contains("Can't check the models of codex"));
        let effort = text.replace("high = { model = \"opus\" }", "high = { model = \"opus\", effort = \"turbo\" }");
        assert!(Policy::parse(&effort).unwrap().validate(&effort, &all, &lists, true).unwrap_err().message.contains("no effort \"turbo\""));
        // A routed Bot whose harness has no levels.
        let pi = text.replace("\"Domotica\"]", "\"Domotica\", \"Pia\"]");
        let with_pi: Vec<Bot> = all.iter().cloned().chain([bot("Pia", "pi")]).collect();
        let e = Policy::parse(&pi).unwrap().validate(&pi, &with_pi, &lists, true).unwrap_err();
        assert!(e.message.contains("levels.pi needs \"mid\""), "{e:?}");
    }
}
