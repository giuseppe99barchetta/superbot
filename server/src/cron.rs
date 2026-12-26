//! Routines scheduler. Standard 5-field cron: minute hour day-of-month month day-of-week.
//! Supports *, numbers, lists (1,2), ranges (1-5), and steps (*/15, 1-10/2).
//! Uses the server's local time (set TZ).

use crate::db::Start;
use crate::runner::App;
use chrono::{Datelike, Local, Timelike};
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
    min[t.minute() as usize] && hour[t.hour() as usize] && mon[t.month() as usize] && day_ok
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

/// How long after its time a missed run still starts by itself.
const CATCH_UP: i64 = 6 * 60;

/// The last minute after `from` and before `now` (minutes) when `r` should have run and didn't: the server was off.
fn missed(r: &crate::db::Routine, from: i64, now: i64) -> Option<i64> {
    let schedule = parse(&r.cron).ok().filter(|_| r.enabled)?;
    let f: Vec<&str> = r.cron.split_whitespace().collect();
    // Not what it ran under a version that doesn't note its minutes. A year at most, like `next_runs`.
    let from = from.max(r.last_run_at.unwrap_or(0) / 60_000).max(now - 366 * 24 * 60);
    let at = |m: &i64| chrono::DateTime::from_timestamp(m * 60, 0).is_some_and(|t| matches_schedule(&schedule, f[2] == "*" || f[4] == "*", &t.with_timezone(&Local)));
    (from + 1..now).rev().find(at)
}

/// The minutes nobody looked at since the last check: each routine that was due is noted as skipped, once. One with
/// `catch_up` also runs, once, unless it is late or due right now anyway.
fn catch_up(app: &Arc<App>, routines: &[crate::db::Routine], from: i64, now: &chrono::DateTime<Local>) {
    let minute = now.timestamp() / 60;
    let late: Vec<_> = routines.iter().filter_map(|r| Some((r, missed(r, from, minute)?))).collect();
    app.db.skip_runs(&late.iter().map(|(r, m)| (r.id.as_str(), m * 60_000)).collect::<Vec<_>>(), minute - 1);
    for (r, m) in late {
        if minute - m <= CATCH_UP && !matches(&r.cron, now) {
            fire(app, r, now, Start::CatchUp);
        }
        app.push_routine(&r.bot_id, &r.id);
    }
}

/// Runs a routine, unless its condition says to skip this one. True if it started.
fn fire(app: &Arc<App>, r: &crate::db::Routine, now: &chrono::DateTime<Local>, start: Start) -> bool {
    let ready = match r.condition.as_str() {
        "always" => true,
        "idle" => app.bot_idle(&r.bot_id),
        "clear" => app.db.open_cards(&r.bot_id, now.timestamp_millis()).is_empty(),
        _ => false,
    };
    ready && run(app, r, start, Some(now.timestamp_millis()))
}

/// Starts a routine as its schedule does; `at`: the check that found its time had come. False: the skipped run it was for is gone (see `Db::start_run`).
pub fn run(app: &Arc<App>, r: &crate::db::Routine, start: Start, at: Option<i64>) -> bool {
    let is_report = r.instruction == "/superbot usage-report";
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
    use chrono::TimeZone;

    #[test]
    fn next_runs_gives_as_many_as_asked() {
        let one = next_runs("0 9 * * *", 1).unwrap();
        assert_eq!((one.len(), &next_runs("0 9 * * *", 3).unwrap()[..1]), (1, &one[..]));
        assert!(one[0] > crate::db::now() && next_runs("0 0 30 2 *", 1).unwrap().is_empty());
    }

    #[test]
    fn missed_is_the_last_time_nobody_looked() {
        let at = |d, h, mi| Local.with_ymd_and_hms(2026, 11, d, h, mi, 0).unwrap().timestamp() / 60;
        let r = |cron: &str, enabled, ran: Option<i64>| crate::db::Routine {
            condition: "always".into(), id: "r".into(), bot_id: "b".into(), name: "n".into(), cron: cron.into(), instruction: "i".into(),
            enabled, last_run_at: ran.map(|m| m * 60_000 + 7), created_at: 0, catch_up: false,
        };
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
