//! Server settings the user changes in the app. Saved in the `kv` table as `set:<key>`; a saved
//! value wins over the environment, which wins over the default. Only these keys exist.

use crate::db::{self, Db};
use serde_json::{json, Value};

pub struct Setting {
    pub key: &'static str,
    env: Option<&'static str>,
    default: i64,
    min: i64,
    max: i64,
    bool: bool,
}

const fn int0(key: &'static str, env: &'static str, default: i64, max: i64) -> Setting {
    Setting { key, env: Some(env), default, min: 0, max, bool: false }
}

const fn int(key: &'static str, env: &'static str, default: i64, max: i64) -> Setting {
    Setting { key, env: Some(env), default, min: 1, max, bool: false }
}

const fn flag(key: &'static str, default: i64) -> Setting {
    Setting { key, env: None, default, min: 0, max: 1, bool: true }
}

const fn saved(key: &'static str, default: i64, min: i64, max: i64) -> Setting {
    Setting { key, env: None, default, min, max, bool: false }
}

pub const ALL: [Setting; 41] = [
    // 0 = automatic: only the machine's room counts (load.rs). A number is a cap on top of it.
    int0("max_workers", "MAX_WORKERS", 0, 6),
    int0("max_workers_per_bot", "MAX_WORKERS_PER_BOT", 0, 4),
    int0("max_workers_per_harness", "MAX_WORKERS_PER_HARNESS", 0, 6),
    Setting { key: "telegram_approvals", env: None, default: 1, min: 0, max: 1, bool: true },
    // A login lasts at most this many days, and ends after this many days without use.
    int("session_days", "SESSION_DAYS", 30, 365),
    int("session_idle_days", "SESSION_IDLE_DAYS", 7, 365),
    // How long the usage of each model call is kept; 0 keeps none. The total of each run stays.
    int0("usage_turn_days", "USAGE_TURN_DAYS", 30, 365),
    // Apply Bots' context profiles (profile.rs). Off: every Bot loads everything, as before.
    Setting { key: "context_profiles", env: Some("CONTEXT_PROFILES"), default: 1, min: 0, max: 1, bool: true },
    // Tell a resumed session what changed in its instructions (memory, Bots, screen, clock). Off: it keeps the first ones, as before.
    Setting { key: "prompt_updates", env: Some("PROMPT_UPDATES"), default: 1, min: 0, max: 1, bool: true },
    // Notes reach a harness that can read them while it works (ADR 0021). Off: it starts as before, and a note waits or restarts the run.
    Setting { key: "live_notes", env: Some("LIVE_NOTES"), default: 1, min: 0, max: 1, bool: true },
    // The user's message starts beside the conversation's run, after this many seconds of waiting (ADR 0032). 0: it waits its turn, as before.
    int0("parallel_after", "PARALLEL_AFTER", 10, 600),
    // Which events send a Web Push to the subscribed devices (push.rs).
    flag("push_approval", 1),
    flag("push_reply", 1),
    flag("push_failed", 1),
    flag("push_done", 0),
    // Scheduled backups (backup.rs): every this many hours, 0 = off; how many scheduled ones to keep; with attachments.
    int0("backup_hours", "BACKUP_HOURS", 24, 168),
    int("backup_keep", "BACKUP_KEEP", 7, 90),
    flag("backup_attachments", 0),
    // Tokens in a conversation at which the harness sums it up by itself. 0, below the minimum, is "not set": the harness decides.
    Setting { key: "compact_tokens", env: None, default: 0, min: 100_000, max: 1_000_000, bool: false },
    // Night work (night.rs): 0 off, 1 only says what it would do, 2 works. Never on by itself.
    saved("night_mode", 0, 0, 2),
    // From when to when, in minutes since local midnight; it may pass midnight.
    saved("night_from", 180, 0, 1439),
    saved("night_to", 480, 0, 1439),
    // What it leaves of each usage window, in %. At least 10: near the end extra usage could begin.
    saved("night_reserve_5h", 25, 10, 90),
    saved("night_reserve_week", 40, 10, 90),
    // For one night: starts, and points of the week. For one job: minutes.
    saved("night_jobs", 3, 1, 10),
    saved("night_minutes", 30, 5, 120),
    saved("night_budget", 2, 1, 20),
    flag("night_commit", 0),
    flag("night_report", 0),
    // The Bots' actions that leave this machine or change it (guard.rs, ADR 0040): 0 off, 1 only keeps a list. Never on by itself.
    saved("guard_mode", 0, 0, 1),
    // The Office (ADR 0030) is in the menu.
    flag("office", 0),
    // Everybody a Bot may have at work is always in the Office, each with a name and a look of its own.
    flag("office_staff", 0),
    // Live pages (ADR 0043) start by themselves when they open. Off: they are shown still, everywhere, at once.
    flag("live_pages", 1),
    // Meetings that start by themselves (meeting.rs, ADR 0036), off unless the user turns them on: before big or important work, and when work is stuck.
    flag("meeting_auto", 0),
    flag("meeting_before", 1),
    flag("meeting_stuck", 1),
    // At most this many a day, and hours between two.
    saved("meeting_auto_day", 2, 1, 5),
    saved("meeting_auto_gap", 4, 1, 24),
    // How long a work waits for its meeting, in minutes: then it starts without.
    saved("meeting_wait", 15, 10, 60),
    // The global stop: nothing new starts but the user's own messages. Only the user lifts it; it survives a restart.
    flag("halted", 0),
    // A Bot's work on a repository or folder must name a reviewer (ADR 0033).
    flag("require_review", 0),
];

fn find(key: &str) -> Option<&'static Setting> {
    ALL.iter().find(|s| s.key == key)
}

/// Without a saved value: the environment, read as before (at least the minimum, no cap), or the default.
fn base(s: &Setting) -> (i64, &'static str) {
    match s.env.and_then(|e| std::env::var(e).ok()?.parse::<i64>().ok()) {
        Some(v) => (v.max(s.min), "env"),
        None => (s.default, "default"),
    }
}

fn current(db: &Db, s: &Setting) -> (i64, &'static str) {
    in_force(s, db.kv(&format!("set:{}", s.key)))
}

fn in_force(s: &Setting, saved: Option<i64>) -> (i64, &'static str) {
    // One out of range (a database changed by hand) counts as not saved.
    saved.filter(|v| (s.min..=s.max).contains(v)).map(|v| (v, "db")).unwrap_or_else(|| base(s))
}

/// The value in force. Panics on a key that isn't listed: a typo in our own code.
pub fn get(db: &Db, key: &str) -> i64 {
    current(db, find(key).expect("listed setting")).0
}

/// The same, for who already holds the database: in a transaction.
pub fn get_in(c: &rusqlite::Connection, key: &str) -> rusqlite::Result<i64> {
    Ok(in_force(find(key).expect("listed setting"), db::kv_in(c, &format!("set:{key}"))?).0)
}

/// How many people each Bot has in the Office, also with no job; 0: only who works (`office_staff` is off).
/// Without a cap for each Bot how many may work depends on the machine at that moment: 3 stand for it, and one more comes with its job.
pub fn staff(db: &Db) -> i64 {
    match (get(db, "office_staff"), get(db, "max_workers_per_bot")) {
        (0, _) => 0,
        (_, 0) => 3,
        (_, n) => n.min(6), // the environment has no cap
    }
}

/// Every setting with its value, where it comes from, and what removing the saved value goes back to.
pub fn list(db: &Db) -> Vec<Value> {
    ALL.iter()
        .map(|s| {
            let (value, source) = current(db, s);
            json!({ "key": s.key, "value": value, "source": source, "default": base(s).0, "min": s.min, "max": s.max, "type": if s.bool { "bool" } else { "int" } })
        })
        .collect()
}

/// Checks a whole change before anything is saved: `{key: value}`, null removes the saved value.
pub fn parse(body: &Value) -> Result<Vec<(&'static str, Option<i64>)>, String> {
    let map = body.as_object().ok_or("Send the settings as a JSON object")?;
    if map.is_empty() {
        return Err("Send at least one setting".into());
    }
    map.iter()
        .map(|(k, v)| {
            let s = find(k).ok_or_else(|| format!("Unknown setting: {k}"))?;
            let value = match v {
                Value::Null => None,
                Value::Bool(b) if s.bool => Some(*b as i64),
                v if !s.bool => Some(v.as_i64().filter(|n| (s.min..=s.max).contains(n)).ok_or_else(|| format!("{k} must be a whole number from {} to {}", s.min, s.max))?),
                _ => return Err(format!("{k} must be true or false")),
            };
            Ok((s.key, value))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_takes_all_or_nothing() {
        assert_eq!(parse(&json!({ "max_workers": 4, "telegram_approvals": false, "max_workers_per_bot": null })).unwrap().len(), 3);
        assert_eq!(parse(&json!({ "compact_tokens": 100_000 })).unwrap(), [("compact_tokens", Some(100_000))]);
        for (body, key) in [
            (json!({ "compact_tokens": 0 }), "compact_tokens"),
            (json!({ "compact_tokens": 99_999 }), "compact_tokens"),
            (json!({ "compact_tokens": 1_000_001 }), "compact_tokens"),
            (json!({ "max_workers": -1 }), "max_workers"),
            (json!({ "max_workers": 7 }), "max_workers"),
            (json!({ "max_workers": 2.5 }), "max_workers"),
            (json!({ "max_workers": "3" }), "max_workers"),
            (json!({ "max_workers": true }), "max_workers"),
            (json!({ "max_workers_per_bot": 5 }), "max_workers_per_bot"),
            (json!({ "telegram_approvals": 1 }), "telegram_approvals"),
            (json!({ "max_workers": 2, "nope": 1 }), "nope"),
        ] {
            assert!(parse(&body).unwrap_err().contains(key), "{body}");
        }
        assert!(parse(&json!({})).is_err() && parse(&json!([1])).is_err() && parse(&json!(3)).is_err());
    }

    /// A saved value out of range (a database changed by hand) counts as not saved.
    #[test]
    fn a_saved_value_out_of_range_falls_back() {
        let dir = std::env::temp_dir().join(format!("settings-range-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir); // a run killed before cleanup leaves its dir behind
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open(&dir.join("app.sqlite")).unwrap();
        let fallback = base(find("max_workers").unwrap()).0; // 0, or MAX_WORKERS when the shell sets it
        for (v, want) in [(0, 0), (-1, fallback), (7, fallback), (6, 6)] {
            db.set_kv("set:max_workers", v);
            assert_eq!(get(&db, "max_workers"), want, "{v}");
        }
        db.set_kv("set:telegram_approvals", 2);
        assert_eq!(get(&db, "telegram_approvals"), 1);
        assert_eq!(list(&db)[1]["source"], json!(base(&ALL[1]).1)); // "default", or "env" when the shell sets it
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
