//! Routines scheduler. Standard 5-field cron: minute hour day-of-month month day-of-week.
//! Supports *, numbers, lists (1,2), ranges (1-5), and steps (*/15, 1-10/2).
//! Uses the server's local time (set TZ).

use crate::db::{Routine, Start};
use crate::runner::App;
use crate::{bad, ApiError};
use axum::http::StatusCode;
use chrono::{Datelike, Local, LocalResult, NaiveDateTime, TimeZone, Timelike};
use serde_json::{json, Value};
use std::sync::Arc;

const RANGES: [(u32, u32); 5] = [(0, 59), (0, 23), (1, 31), (1, 12), (0, 7)];

pub fn parse(expr: &str) -> Result<[Vec<bool>; 5], String> {
    let fields: Vec<&str> = expr.split_whitespace().collect();
    if fields.len() != 5 {
        return Err("Cron needs 5 fields: minute hour day month weekday".into());
    }
    let mut out: [Vec<bool>; 5] = Default::default();
    for (i, f) in fields.iter().enumerate() {
        let (lo, hi) = RANGES[i];
        let mut set = vec![false; hi as usize + 1];
        for part in f.split(',') {
            let bad = || format!("Bad cron field \"{f}\"");
            let (range, step) = match part.split_once('/') {
                Some((r, s)) => (r, s.parse::<u32>().map_err(|_| bad())?),
                None => (part, 1),
            };
            let (start, end) = if range == "*" {
                (lo, hi)
            } else if let Some((a, b)) = range.split_once('-') {
                (a.parse().map_err(|_| bad())?, b.parse().map_err(|_| bad())?)
            } else {
                let v: u32 = range.parse().map_err(|_| bad())?;
                (v, if part.contains('/') { hi } else { v })
            };
            if start < lo || end > hi || start > end || step == 0 {
                return Err(format!("Cron value out of range in \"{f}\""));
            }
            for v in (start..=end).step_by(step as usize) {
                set[if i == 4 && v == 7 { 0 } else { v as usize }] = true;
            }
        }
        out[i] = set;
    }
    Ok(out)
}

pub fn matches(expr: &str, t: &chrono::DateTime<Local>) -> bool {
    let Ok(schedule) = parse(expr) else { return false };
    let f: Vec<&str> = expr.split_whitespace().collect();
    matches_schedule(&schedule, f[2] == "*" || f[4] == "*", t)
}

fn matches_schedule([min, hour, dom, mon, dow]: &[Vec<bool>; 5], unrestricted_day: bool, t: &chrono::DateTime<Local>) -> bool {
    let (d, w) = (dom[t.day() as usize], dow[t.weekday().num_days_from_sunday() as usize]);
    // Classic cron: if both day fields are restricted, either one may match.
    let day_ok = if unrestricted_day { d && w } else { d || w };
    min[t.minute() as usize] && hour[t.hour() as usize] && mon[t.month() as usize] && day_ok && !(hour.contains(&false) && repeated(t))
}

/// The second time the clock shows this minute, after it went back: a routine of certain hours ran at the first.
fn repeated(t: &chrono::DateTime<Local>) -> bool {
    // The later of the two, in whatever order the library gives them.
    matches!(Local.from_local_datetime(&t.naive_local()), LocalResult::Ambiguous(a, b) if *t == a.max(b))
}

/// The next `n` matching minutes within a year, using the scheduler's own local timezone.
pub fn next_runs(expr: &str, n: usize) -> Result<Vec<i64>, String> {
    let schedule = parse(expr)?;
    let f: Vec<&str> = expr.split_whitespace().collect();
    let unrestricted = f[2] == "*" || f[4] == "*";
    let now = Local::now();
    let mut t = chrono::DateTime::from_timestamp(now.timestamp().div_euclid(60) * 60 + 60, 0).unwrap().with_timezone(&Local);
    let until = t + chrono::Duration::days(366);
    let mut runs = Vec::new();
    while t < until && runs.len() < n {
        if matches_schedule(&schedule, unrestricted, &t) {
            runs.push(t.timestamp_millis());
        }
        t += chrono::Duration::minutes(1);
    }
    Ok(runs)
}

/// "2026-12-29T18:06" on the server's clock, in ms: after this minute and within a year. Of a time that comes twice, the first.
pub fn at(text: &str, now: i64) -> Result<i64, String> {
    at_in(text, now, |t| Local.from_local_datetime(t).map(|t| t.timestamp_millis()))
}

fn at_in(text: &str, now: i64, local: impl Fn(&NaiveDateTime) -> LocalResult<i64>) -> Result<i64, String> {
    let t = NaiveDateTime::parse_from_str(&text.trim().replacen(' ', "T", 1), "%Y-%m-%dT%H:%M").map_err(|_| "Write the time as YYYY-MM-DD HH:MM")?;
    let ms = match local(&t) {
        LocalResult::Single(ms) => ms,
        LocalResult::Ambiguous(a, b) => a.min(b), // `Local` gives the later one first
        LocalResult::None => return Err("That time doesn't exist: the clocks go forward then".into()),
    };
    match ms {
        _ if ms / 60_000 <= now / 60_000 => Err("That time has passed".into()),
        _ if ms > now + 365 * 86_400_000 => Err("At most a year ahead".into()),
        _ => Ok(ms),
    }
}

/// Three-way, field by field. `was`: the routine as the editor opened it. What the user left as it was stays as it is
/// now; what both changed, each another way, is a conflict. Without `was` (botctl, older pages) the body is as it came.
pub fn unchanged_kept(cur: &Routine, v: &Value) -> Result<Value, ApiError> {
    let (mut v, was) = (v.clone(), v["was"].clone());
    let trim = |x: &Value| x.as_str().map_or_else(|| x.clone(), |s| s.trim().into());
    let now = [
        ("name", "name", json!(cur.name)), ("instruction", "instruction", json!(cur.instruction)), ("cron", "cron", json!(cur.cron)),
        ("once", "once", json!(cur.once)), ("quiet", "quiet", json!(cur.quiet)), ("clean", "clean", json!(cur.clean)),
        ("catch_up", "catch_up", json!(cur.catch_up)), ("condition", "condition", json!(cur.condition)), ("check", "check_cmd", json!(cur.check_cmd)),
    ];
    let Some(body) = v.as_object_mut().filter(|_| was.is_object()) else { return Ok(v) };
    let mut lost = Vec::new();
    // A new time has no old value of its own: it replaces the schedule.
    if body.contains_key("at") && was["cron"] != json!(cur.cron) {
        lost.push("time");
    }
    for (key, field, cur) in now {
        let Some(new) = body.get(key).map(trim) else { continue };
        let was = trim(&was[field]);
        if new == was {
            // `edit` gives a switch that isn't sent a value of its own when the time changes: send it as it is now.
            match cur.is_boolean() {
                true => body.insert(key.into(), cur),
                false => body.remove(key),
            };
        } else if trim(&cur) != was && trim(&cur) != new {
            lost.push(key);
        }
    }
    match lost.is_empty() {
        true => Ok(v),
        false => Err(ApiError(StatusCode::CONFLICT, format!("Changed elsewhere while you were editing: {}. Nothing was saved.", lost.join(", ")))),
    }
}

/// The routine `r` as the request `v` makes it, if what comes out makes sense as a whole. The command of its check still has to
/// be approved: see `create_routine` and `update_routine`.
pub fn edit(r: &Routine, v: &Value, now: i64) -> Result<Routine, ApiError> {
    let text = |k: &str| match v.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(x) => x.as_str().map(str::trim).filter(|s| !s.is_empty()).map(|s| Some(s.to_string())).ok_or_else(|| bad(format!("{k} can't be empty"))),
    };
    let flag = |k: &str| v.get(k).map(|c| c.as_bool().ok_or_else(|| bad(format!("{k} must be true or false")))).transpose();
    let mut n = r.clone();
    n.name = text("name")?.unwrap_or(n.name);
    n.instruction = text("instruction")?.unwrap_or(n.instruction);
    match (text("at")?, text("cron")?) {
        (Some(_), Some(_)) => return Err(bad("Give a time or a cron, not both")),
        (Some(t), None) => {
            let ms = at(&t, now).map_err(bad)?;
            n.cron = Local.timestamp_millis_opt(ms).unwrap().format("%-M %-H %-d %-m *").to_string();
            (n.once, n.once_at, n.enabled, n.catch_up) = (true, Some(ms), true, true);
        }
        (None, Some(cron)) => {
            parse(&cron).map_err(bad)?;
            n.once &= n.once_at.is_none();
            (n.cron, n.once_at) = (cron, None);
        }
        (None, None) => {}
    }
    n.once = flag("once")?.unwrap_or(n.once);
    n.quiet = flag("quiet")?.unwrap_or(n.quiet);
    n.clean = flag("clean")?.unwrap_or(n.clean);
    n.catch_up = flag("catch_up")?.unwrap_or(n.catch_up);
    n.enabled = v["enabled"].as_bool().unwrap_or(n.enabled);

    let condition = match v.get("condition") {
        None => None,
        Some(c) => Some(c.as_str().filter(|c| ["always", "idle", "clear", "check"].contains(c)).ok_or_else(|| bad("Unknown workflow condition"))?),
    };
    let check = match v.get("check") {
        None | Some(Value::Null) => None,
        Some(c) => Some(c.as_str().map(|c| c.trim_matches(' ')).filter(|c| (1..=500).contains(&c.len()) && c.bytes().all(|b| (0x20..0x7f).contains(&b)))
            .ok_or_else(|| bad("The command is one line of at most 500 characters, all plain ASCII"))?),
    };
    n.condition = condition.or(check.map(|_| "check")).map_or(n.condition, String::from);
    if check.is_some() && n.condition != "check" {
        return Err(bad("A command goes with the condition check"));
    }
    let cmd = check.map(String::from).or(n.check_cmd.take()).filter(|_| n.condition == "check");
    if cmd != r.check_cmd || n.condition != r.condition {
        (n.check_hash, n.check_error) = (None, None);
    }
    n.check_cmd = cmd;
    // One restored from a backup has none, and can still be paused or renamed.
    if n.condition == "check" && n.check_cmd.is_none() && (v.get("check").is_some() || condition.is_some()) {
        return Err(bad("Give the command to check, or another condition"));
    }
    if n.check_cmd.is_some() && (n.instruction == REPORT || n.cron.len() > 200) {
        return Err(bad("A check needs something to do and a short cron"));
    }
    if n.once_at.is_some() && !n.once {
        return Err(bad("To repeat it, give a cron"));
    }
    if n.once_at.is_some() && n.condition != "always" {
        return Err(bad("A routine that runs at one time can't have a condition: it could miss it"));
    }
    if n.once && n.once_at.is_none() && n.condition != "check" {
        return Err(bad("To run once, give the time (at), or a command to check"));
    }
    if n.enabled && !r.enabled && n.once_at.is_some_and(|t| t / 60_000 <= now / 60_000) {
        return Err(ApiError(StatusCode::CONFLICT, "Its time has passed. Set a new time".into()));
    }
    Ok(n)
}

/// The instruction of the built-in report.
const REPORT: &str = "/superbot usage-report";

/// A built-in report reads recorded counters without starting another paid run.
pub fn report(app: &App, bot: &str, now: i64) -> String {
    let since = now - 86_400_000;
    let rows = app.db.usage(since, Some(bot), None);
    let sum = |key: &str| rows.iter().filter_map(|row| row[key].as_i64()).sum::<i64>();
    let verified = rows.iter().filter_map(|row| row["costUsd"].as_f64()).reduce(|a,b| a+b);
    let cost = verified.map_or_else(|| "Unavailable".to_string(), |usd| format!("USD {usd:.2}"));
    let (done, failed): (i64,i64) = app.db.c().query_row(
        "SELECT count(*) FILTER (WHERE status='done'), count(*) FILTER (WHERE status='failed')
         FROM tasks WHERE bot_id=? AND finished_at>=?", rusqlite::params![bot,since], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
    format!("**Last 24 hours**\n\n- Tasks completed · {done}\n- Tasks failed · {failed}\n- Recorded runs · {}\n- Input tokens · {}\n- Output tokens · {}\n- Verified API-equivalent cost · {cost}\n- Runs with unknown cost · {}",
        sum("runs"),sum("input"),sum("output"),sum("costUnknownRuns"))
}

/// Checks every 15 seconds; each routine fires at most once per matching minute.
pub fn start(app: Arc<App>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(15));
        let mut n = 0u64;
        loop {
            tick.tick().await;
            n += 1;
            // One panic (a failed database write, say) must not stop every routine for good.
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_due(&app, n % 240 == 1))).is_err() {
                eprintln!("cron: a check stopped on an internal error; the next one runs as usual");
            }
        }
    });
}

/// One check: runs the routines due this minute. `prune`: hourly, and at start, also drops logins that are over
/// and addresses whose failures are forgotten.
fn run_due(app: &Arc<App>, prune: bool) {
    if prune {
        let (age, idle) = crate::login::limits(&app.db);
        app.db.prune_sessions(crate::db::now(), age, idle);
        crate::login::LIMITER.lock().unwrap().prune(crate::db::now());
        app.db.prune_prompt_seen(crate::db::now() - 180 * 86_400_000);
        app.db.prune_usage_turns(crate::db::now() - crate::settings::get(&app.db, "usage_turn_days") * 86_400_000);
        app.db.prune_activity(crate::db::now() - 30 * 86_400_000);
        app.db.prune_actions(crate::db::now() - 30 * 86_400_000);
        app.db.prune_runs(crate::db::now() - 90 * 86_400_000);
        app.db.prune_night(crate::db::now() - 90 * 86_400_000);
        if let Ok(crate::router::Any::V2(p)) = crate::router::load(&app.db) {
            app.db.prune_routes(crate::db::now() - p.telemetry.retention_days * 86_400_000);
        }
        app.tune(&Local::now());
    }
    let now = Local::now();
    let minute = now.timestamp() / 60;
    let routines = app.db.routines(None);
    let seen = app.db.kv("cron_minute");
    if let Some(from) = seen.filter(|m| *m < minute - 1) {
        catch_up(app, &routines, from, &now);
    }
    for r in routines {
        if let Some(at) = r.once_at.filter(|_| r.enabled) {
            run_once(app, &r, at, &now);
            continue;
        }
        if !r.enabled || r.last_run_at.is_some_and(|t| t / 60_000 == minute) || !matches(&r.cron, &now) {
            continue;
        }
        if !fire(app, &r, &now, Start::Due) {
            app.db.routine_ran(&r.id, now.timestamp_millis());
        }
        app.push_routine(&r.bot_id, &r.id); // even if it was skipped: its next run is another one now
    }
    if seen != Some(minute) {
        app.db.skip_runs(&[], minute);
    }
}

/// A routine with a time of its own: when that comes, or after it if the server was off then.
fn run_once(app: &Arc<App>, r: &Routine, at: i64, now: &chrono::DateTime<Local>) {
    let late = now.timestamp() / 60 - at / 60_000;
    if late < 0 {
        return;
    }
    let ran = r.last_run_at.is_some_and(|t| t >= at); // under a version that knows only its cron
    if ran || late > if r.catch_up { CATCH_UP } else { 0 } {
        app.db.skip_once(r);
    } else {
        fire(app, r, now, Start::Due);
    }
    app.push_routine(&r.bot_id, &r.id);
}

/// How long after its time a missed run still starts by itself.
const CATCH_UP: i64 = 6 * 60;

/// The last minute after `from` and before `now` (minutes) when `r` should have run and didn't: the server was off.
fn missed(r: &Routine, from: i64, now: i64) -> Option<i64> {
    let schedule = parse(&r.cron).ok().filter(|_| r.enabled && r.once_at.is_none())?;
    let f: Vec<&str> = r.cron.split_whitespace().collect();
    // Not what it ran under a version that doesn't note its minutes. A year at most, like `next_runs`.
    let from = from.max(r.last_run_at.unwrap_or(0) / 60_000).max(now - 366 * 24 * 60);
    let at = |m: &i64| chrono::DateTime::from_timestamp(m * 60, 0).is_some_and(|t| matches_schedule(&schedule, f[2] == "*" || f[4] == "*", &t.with_timezone(&Local)));
    (from + 1..now).rev().find(at)
}

/// The minutes nobody looked at since the last check: each routine that was due is noted as skipped, once. One with
/// `catch_up` also runs, once, unless it is late or due right now anyway.
fn catch_up(app: &Arc<App>, routines: &[Routine], from: i64, now: &chrono::DateTime<Local>) {
    let minute = now.timestamp() / 60;
    let late: Vec<_> = routines.iter().filter_map(|r| Some((r, missed(r, from, minute)?))).collect();
    // A check misses nothing: the next one sees what changed meanwhile.
    app.db.skip_runs(&late.iter().filter(|(r, _)| r.condition != "check").map(|(r, m)| (r.id.as_str(), m * 60_000)).collect::<Vec<_>>(), minute - 1);
    for (r, m) in late {
        if minute - m <= CATCH_UP && !matches(&r.cron, now) && (r.catch_up || r.condition != "check") {
            fire(app, r, now, Start::CatchUp);
        }
        app.push_routine(&r.bot_id, &r.id);
    }
}

/// Runs a routine, unless its condition says to skip this one. True if it started.
fn fire(app: &Arc<App>, r: &Routine, now: &chrono::DateTime<Local>, start: Start) -> bool {
    if app.halted() {
        return false;
    }
    let ready = match r.condition.as_str() {
        "always" => true,
        "idle" => app.bot_idle(&r.bot_id),
        "clear" => app.db.open_cards(&r.bot_id, now.timestamp_millis()).is_empty(),
        "check" => {
            crate::check::start(app, r, now.timestamp_millis()); // it starts the Bot, if its output changed
            false
        }
        _ => false,
    };
    ready && run(app, r, start, Some(now.timestamp_millis()))
}

/// Starts a routine as its schedule does; `at`: the check that found its time had come. False: the skipped run it was for is gone (see `Db::start_run`).
pub fn run(app: &Arc<App>, r: &Routine, start: Start, at: Option<i64>) -> bool {
    let is_report = r.instruction == REPORT;
    let (text, status) = if is_report { (r.name.clone(), "done") } else { (format!("{}: {}", r.name, r.instruction), "queued") };
    let answer = is_report.then(|| report(app, &r.bot_id, crate::db::now()));
    let Some((msg, answer)) = app.db.start_run(r, &text, status, answer.as_deref(), start, at) else { return false };
    app.push_message(&msg);
    if let Some(m) = answer {
        app.push_message(&m);
    } else {
        app.enqueue(msg);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// `edit` gives `once` and `catch_up` a value of its own when the time changes: what the form sends, changed or not, wins.
    #[test]
    fn a_save_keeps_the_switches_the_form_sends() {
        let now = Local.with_ymd_and_hms(2026, 12, 30, 12, 0, 0).unwrap().timestamp_millis();
        let save = |cur: &Routine, body: Value| edit(cur, &unchanged_kept(cur, &body).ok().unwrap(), now).ok().unwrap();
        let was = |cron: &str, once: bool| json!({ "name": "n", "cron": cron, "instruction": "i", "once": once, "quiet": false, "clean": false, "catch_up": false, "condition": "always", "check_cmd": null });
        let base = Routine { name: "n".into(), cron: "0 9 * * *".into(), instruction: "i".into(), condition: "always".into(), ..Routine::new("b") };
        // Once, at a time, to a command that stops after the first change: `once` was on and stays on.
        let timed = Routine { once: true, once_at: Some(now + 86_400_000), cron: "0 12 31 12 *".into(), ..base.clone() };
        let n = save(&timed, json!({ "cron": "0 9 * * *", "once": true, "condition": "check", "check": "true", "catch_up": false, "was": was("0 12 31 12 *", true) }));
        assert!(n.once && n.once_at.is_none());
        // Daily to once, with catch up off: it stays off.
        let n = save(&base, json!({ "at": "2027-01-01 09:00", "condition": "always", "catch_up": false, "was": was("0 9 * * *", false) }));
        assert!(n.once && !n.catch_up);
    }

    #[test]
    fn a_time_the_clock_shows_twice_runs_once() {
        // In a process of its own: the zone is read from TZ, and other tests read the clock.
        if std::env::var_os("BOTD_DST").is_none() {
            let me = "cron::tests::a_time_the_clock_shows_twice_runs_once";
            let mut child = std::process::Command::new(std::env::current_exe().unwrap());
            let status = child.args(["--exact", me]).env("TZ", "Europe/Rome").env("BOTD_DST", "1").output().unwrap();
            assert!(status.status.success() && String::from_utf8_lossy(&status.stdout).contains("1 passed"), "{}", String::from_utf8_lossy(&status.stdout));
            return;
        }
        // 2026-10-25, 02:30 in Rome: at 00:30 and again at 01:30 UTC.
        let at = |h| chrono::DateTime::parse_from_rfc3339(&format!("2026-10-25T0{h}:30:00Z")).unwrap().with_timezone(&Local);
        assert_eq!((at(0).hour(), at(1).hour()), (2, 2), "the zone isn't there");
        assert!(matches("30 2 * * *", &at(0)) && !matches("30 2 * * *", &at(1)));
        assert!(matches("30 * * * *", &at(0)) && matches("30 * * * *", &at(1)), "every hour is every hour");
    }

    #[test]
    fn a_save_over_a_change_made_meanwhile_is_a_conflict() {
        let was = json!({ "name": "n", "cron": "0 9 * * *", "instruction": "i", "once": false, "quiet": false, "clean": false, "catch_up": false, "condition": "always", "check_cmd": null });
        let form = |name: &str, instruction: &str| json!({ "name": name, "instruction": instruction, "cron": "0 9 * * *", "once": false, "condition": "always", "was": was });
        let base = Routine { name: "n".into(), cron: "0 9 * * *".into(), instruction: "i".into(), condition: "always".into(), ..Routine::new("b") };
        let theirs = Routine { instruction: "theirs".into(), ..base.clone() };
        // The user changed the name only: their instruction stays.
        let kept = unchanged_kept(&theirs, &form("mine", "i")).ok().unwrap();
        assert_eq!((kept.get("instruction"), kept.get("cron"), &kept["name"]), (None, None, &json!("mine")));
        let e = unchanged_kept(&theirs, &form("n", "mine")).err().unwrap();
        assert!(e.0 == StatusCode::CONFLICT && e.1.contains("instruction"), "{}", e.1);
        assert!(unchanged_kept(&theirs, &form("n", "theirs")).is_ok(), "both wrote the same");
        assert!(unchanged_kept(&Routine { cron: "0 8 * * *".into(), ..base.clone() }, &json!({ "at": "2027-01-01 09:00", "was": was })).is_err());
        assert!(unchanged_kept(&theirs, &json!({ "instruction": "mine" })).is_ok(), "no `was`: as before");
    }

    #[test]
    fn next_runs_gives_as_many_as_asked() {
        let one = next_runs("0 9 * * *", 1).unwrap();
        assert_eq!((one.len(), &next_runs("0 9 * * *", 3).unwrap()[..1]), (1, &one[..]));
        assert!(one[0] > crate::db::now() && next_runs("0 0 30 2 *", 1).unwrap().is_empty());
    }

    #[test]
    fn a_time_of_its_own() {
        const DAY: i64 = 86_400_000;
        let utc = |t: &NaiveDateTime| LocalResult::Single(t.and_utc().timestamp_millis());
        let now = utc(&"2027-02-27T10:00:30".parse().unwrap()).unwrap();
        let ok = |t: &str| at_in(t, now, utc);
        assert_eq!(ok("2027-02-27T10:01"), Ok(now + 30_000));
        assert_eq!(ok("2027-02-27 10:01"), Ok(now + 30_000));
        for (t, why) in [("2027-02-27T10:00", "passed"), ("2026-12-29T18:06", "passed"), ("2028-02-28T10:00", "year"), ("2027-02-29T10:00", "YYYY"), ("tomorrow", "YYYY"), ("", "YYYY")] {
            assert!(ok(t).unwrap_err().contains(why), "{t}");
        }
        let leap = utc(&"2027-12-01T00:00:00".parse().unwrap()).unwrap();
        assert!(at_in("2028-02-29T10:00", leap, utc).is_ok());
        assert!(at_in("2027-03-28T02:30", now, |_| LocalResult::None).unwrap_err().contains("doesn't exist"));
        assert_eq!(at_in("2027-10-31T02:30", now, |_| LocalResult::Ambiguous(now + DAY + 3_600_000, now + DAY)), Ok(now + DAY));
    }

    /// What comes out is checked, not only what is asked.
    #[test]
    fn an_edit_makes_sense_as_a_whole() {
        let now = crate::db::now();
        let soon = (Local::now() + chrono::Duration::days(2)).format("%Y-%m-%dT%H:%M").to_string();
        let base = Routine { name: "n".into(), cron: "0 9 * * *".into(), instruction: "i".into(), ..Routine::new("b") };
        let make = |r: &Routine, v: Value| edit(r, &v, now).unwrap_or_else(|e| panic!("{v}: {}", e.1));
        let code = |r: &Routine, v: Value| edit(r, &v, now).err().map_or(200, |e| e.0.as_u16());

        let once = make(&base, json!({ "at": soon }));
        assert!(once.once && once.catch_up && once.once_at > Some(now) && once.cron.ends_with(" *") && once.cron != base.cron);
        assert!(!make(&base, json!({ "at": soon, "catch_up": false })).catch_up);
        for v in [json!({ "at": soon, "cron": "0 9 * * *" }), json!({ "at": "2020-01-01T10:00" }), json!({ "once": true }), json!({ "quiet": "yes" }), json!({ "clean": 1 }),
            json!({ "at": soon, "condition": "idle" }), json!({ "at": soon, "check": "date" }), json!({ "condition": "check" }), json!({ "condition": "idle", "check": "date" }),
            json!({ "check": "" }), json!({ "check": "a\nb" }), json!({ "check": "echo \u{202e}x" }), json!({ "check": "è" }), json!({ "check": "x".repeat(501) }), json!({ "check": 1 }),
            json!({ "check": "date", "instruction": REPORT }), json!({ "name": " " }), json!({ "condition": "unknown" })] {
            assert_eq!(code(&base, v.clone()), 400, "{v}");
        }
        assert_eq!(code(&once, json!({ "condition": "clear" })), 400);
        assert_eq!(code(&once, json!({ "once": false })), 400);
        let daily = make(&once, json!({ "cron": "0 8 * * *" }));
        assert_eq!((daily.once, daily.once_at), (false, None));

        // Spent: it needs a new time.
        let spent = Routine { enabled: false, once_at: Some(now - 60_000), ..once.clone() };
        assert_eq!(code(&spent, json!({ "enabled": true })), 409);
        assert!(!make(&spent, json!({ "name": "other" })).enabled);
        assert!(make(&spent, json!({ "at": soon })).enabled);
        assert!(!make(&spent, json!({ "at": soon, "enabled": false })).enabled);

        let check = Routine { check_hash: Some("h".into()), check_error: Some("e".into()), ..make(&base, json!({ "check": " df -h ", "once": true })) };
        assert_eq!((check.condition.as_str(), check.check_cmd.as_deref(), check.once), ("check", Some("df -h"), true));
        let same = make(&check, json!({ "check": "df -h", "cron": "* * * * *" }));
        assert_eq!((same.check_hash.as_deref(), same.check_error.as_deref(), same.once), (Some("h"), Some("e"), true));
        assert_eq!(make(&check, json!({ "check": "df" })).check_hash, None);
        assert_eq!(code(&check, json!({ "check": null, "condition": "check" })), 200, "it keeps its own");
        assert_eq!(code(&check, json!({ "condition": "idle" })), 400, "once needs the check");
        let gone = make(&check, json!({ "condition": "idle", "once": false }));
        assert_eq!((gone.check_cmd, gone.check_hash, gone.check_error), (None, None, None));
        // From a backup: no command, and why.
        let restored = Routine { check_cmd: None, check_hash: None, ..check };
        let paused = make(&restored, json!({ "enabled": false }));
        assert_eq!((paused.condition.as_str(), paused.check_error.as_deref()), ("check", Some("e")));
        assert_eq!(code(&restored, json!({ "condition": "check" })), 400);
    }

    #[test]
    fn missed_is_the_last_time_nobody_looked() {
        let at = |d, h, mi| Local.with_ymd_and_hms(2026, 11, d, h, mi, 0).unwrap().timestamp() / 60;
        let r = |cron: &str, enabled, ran: Option<i64>| Routine { cron: cron.into(), enabled, last_run_at: ran.map(|m| m * 60_000 + 7), ..Routine::new("b") };
        let (off, on) = (at(14, 7, 0), at(16, 9, 0));
        let daily = r("30 8 * * *", true, None);
        assert_eq!(missed(&daily, off, on), Some(at(16, 8, 30)), "the last of three");
        assert_eq!(missed(&daily, at(16, 8, 30), on), None, "that minute was looked at");
        assert_eq!(missed(&daily, off, at(14, 8, 30)), None, "due now: it runs as usual");
        assert_eq!(missed(&r("30 8 * * *", true, Some(at(16, 8, 30))), off, on), None, "it ran, under a version that doesn't note its minutes");
        assert_eq!(missed(&r("30 8 * * *", false, None), off, on), None, "paused");
        assert_eq!(missed(&r("bad", true, None), off, on), None);
        assert_eq!(missed(&r("0 7 1 1 *", true, None), 0, on), Some(Local.with_ymd_and_hms(2026, 1, 1, 7, 0, 0).unwrap().timestamp() / 60), "a clock that was wrong: a year at most");
    }

    #[test]
    fn cron() {
        let t = Local.with_ymd_and_hms(2026, 11, 16, 7, 30, 0).unwrap(); // a Monday
        assert!(matches("30 7 * * *", &t));
        assert!(matches("*/15 * * * *", &t));
        assert!(matches("30 7 * * 1-5", &t));
        assert!(!matches("30 7 * * 0,6", &t));
        assert!(matches("30 7 1 * 1", &t)); // day-of-month OR weekday
        assert!(!matches("0 8 * * *", &t));
        assert!(parse("61 * * * *").is_err());
        assert!(parse("* * *").is_err());
    }
}
