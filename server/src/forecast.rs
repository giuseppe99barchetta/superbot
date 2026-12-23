//! When a usage window would run out, from the readings already kept (`rate_limit`) and the live one. Nothing is asked to
//! the harness and nothing is made up: with few or old readings it says so.

use serde_json::{json, Value};

const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
const DAY: i64 = 24 * HOUR;
/// How far back the readings go that tell what a full 5-hour window is worth.
pub const HISTORY: i64 = 14 * DAY;
/// Used less than this below the reading before: rounding. More: the window started over.
const NOISE: f64 = 2.0;

/// One reading: when (ms), percent used, when it resets (ms).
#[derive(Clone, Copy, Debug)]
pub struct Reading {
    pub at: i64,
    pub used: f64,
    pub resets: i64,
}

/// The pace is measured over `recent` (or from its first reading, if later), over at least `min`; a reading older than `old` says nothing.
struct Kind {
    recent: i64,
    min: i64,
    old: i64,
}

const FIVE: Kind = Kind { recent: HOUR, min: 15 * MIN, old: HOUR };
/// Days, not hours: nights count too, and a busy hour must not be taken for the week's pace.
const WEEK: Kind = Kind { recent: 3 * DAY, min: DAY, old: 12 * HOUR };

/// Codex's reset time moves by a second or so between readings of one window.
fn same_window(a: i64, b: i64) -> bool {
    (a - b).abs() <= 10 * MIN
}

/// Adds `estimate` to the windows of one harness, as `adapters::limits` gave them, and `resets_at` where only the history knows it (Claude).
/// `used_percent` and `seen_at` of a window become those of the reading the estimate starts from: the live one, or a later one of a run.
pub fn add(limits: &mut Value, five: &[Reading], week: &[Reading], now: i64) {
    let seen = limits["seen_at"].as_i64().unwrap_or(now);
    let mut open = [None, None];
    for (i, (key, rows, kind)) in [("five_hour", five, &FIVE), ("week", week, &WEEK)].into_iter().enumerate() {
        let Some(used) = limits[key]["used_percent"].as_f64() else { continue };
        let w = &mut limits[key];
        let Some((points, resets)) = window(rows, seen, used, w["resets_at"].as_i64(), now) else {
            w["estimate"] = json!({ "state": "few" });
            continue;
        };
        let (at, used) = points[points.len() - 1];
        w["used_percent"] = json!(used);
        w["seen_at"] = json!(at);
        w["resets_at"] = json!(resets);
        w["estimate"] = estimate(&points, resets, kind, now);
        open[i] = Some((used, resets));
    }
    if let (Some(left), Some(full)) = (open[1].filter(|_| limits["week"]["estimate"]["state"] != "old"), full_window(five, week))
        && let Some((percent, windows)) = stranded(full, open[0], left, now)
    {
        limits["week"]["estimate"]["stranded"] = json!({ "percent": percent, "windows": windows });
    }
}

/// The points (when, percent used) of the window now open, oldest first, and when it resets. None: its reset isn't known.
fn window(rows: &[Reading], seen: i64, used: f64, resets: Option<i64>, now: i64) -> Option<(Vec<(i64, f64)>, i64)> {
    let known = resets.or(rows.last().map(|r| r.resets)).filter(|r| *r > now)?;
    let mut points: Vec<(i64, f64)> = rows.iter().filter(|r| r.at <= now && same_window(r.resets, known)).map(|r| (r.at, r.used)).collect();
    // The live reading is cached for some minutes: a run may have said more since.
    if points.last().is_none_or(|(at, _)| *at <= seen) {
        points.push((seen, used));
    }
    match (1..points.len()).rev().find(|i| dropped(points[i - 1].1, points[*i].1)) {
        // Started over since the last kept reading: the reset it told is of the window before.
        Some(i) if resets.is_none() && i + 1 == points.len() && points[i].0 == seen => return None,
        Some(i) => drop(points.drain(..i)),
        None => {}
    }
    Some((points, known))
}

fn dropped(was: f64, is: f64) -> bool {
    is < was - NOISE
}

fn estimate(points: &[(i64, f64)], resets: i64, kind: &Kind, now: i64) -> Value {
    let (end, used) = points[points.len() - 1];
    if used >= 100.0 {
        return json!({ "state": "out" });
    }
    if now - end > kind.old {
        return json!({ "state": "old" });
    }
    let since = (end - kind.recent).max(points[0].0);
    let (from, base) = *points.iter().rev().find(|p| p.0 <= since).unwrap_or(&points[0]);
    if end - from < kind.min {
        return json!({ "state": "few" });
    }
    // Under a point is no use seen: readings are kept a point apart.
    if used - base < 0.99 {
        return json!({ "state": "idle", "from": from, "left": (100.0 - used).round() });
    }
    let pace = (used - base) / (end - from) as f64;
    let at = end + ((100.0 - used) / pace) as i64;
    if at >= resets {
        return json!({ "state": "lasts", "from": from, "left": (100.0 - used - pace * (resets - end) as f64).round() });
    }
    if at <= now {
        return json!({ "state": "old" }); // it should be over by now, and no reading says so
    }
    json!({ "state": "ends", "from": from, "at": at })
}

/// How many points of the week a full 5-hour window takes: what both moved by in the same windows. None without at least 3
/// windows, two full ones in all, and 20 points of the week: under that, rounding alone would move the answer too much.
fn full_window(five: &[Reading], week: &[Reading]) -> Option<f64> {
    // Both windows come with the same event, the week's row maybe a moment later. Both lists are by time: one walk.
    let mut next = 0;
    let with_week: Vec<(&Reading, Option<&Reading>)> = five
        .iter()
        .map(|p| {
            while week.get(next).is_some_and(|w| w.at <= p.at + 5_000) {
                next += 1;
            }
            (p, next.checked_sub(1).map(|i| &week[i]))
        })
        .collect();
    let (mut windows, mut last, mut short, mut long) = (0, 0, 0.0, 0.0);
    for p in with_week.windows(2) {
        let ((from, Some(a)), (to, Some(b))) = (p[0], p[1]) else { continue };
        if !same_window(from.resets, to.resets) || dropped(from.used, to.used) || !same_window(a.resets, b.resets) || dropped(a.used, b.used) {
            continue;
        }
        if !same_window(last, to.resets) {
            windows += 1;
            last = to.resets;
        }
        short += to.used - from.used;
        long += b.used - a.used;
    }
    (windows >= 3 && short >= 200.0 && long >= 20.0).then(|| long / short * 100.0)
}

/// What of the week can't be used even with every 5-hour window full until its reset, and how many windows that is.
/// Only when it is clear: `full` is good to about 10%.
fn stranded(full: f64, five: Option<(f64, i64)>, (used, resets): (f64, i64), now: i64) -> Option<(f64, i64)> {
    let (rest, next) = five.map_or((0.0, now), |(used, at)| ((1.0 - used / 100.0).max(0.0), at));
    let more = ((resets - next).max(0) + 5 * HOUR - 1) / (5 * HOUR);
    let (left, most) = (100.0 - used, full * (rest + more as f64));
    let percent = (left - most).round();
    (most * 1.1 < left && percent >= 1.0).then_some((percent, more + i64::from(rest > 0.0)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000;

    fn rows(resets: i64, l: &[(i64, f64)]) -> Vec<Reading> {
        l.iter().map(|&(ago, used)| Reading { at: NOW - ago, used, resets }).collect()
    }
    fn codex(key: &str, used: f64, resets: i64, seen: i64) -> Value {
        json!({ key: { "used_percent": used, "resets_at": resets }, "seen_at": seen })
    }
    fn five(rows: &[Reading], used: f64, resets: i64, seen: i64) -> Value {
        let mut v = codex("five_hour", used, resets, seen);
        add(&mut v, rows, &[], NOW);
        v["five_hour"]["estimate"].clone()
    }
    fn week(rows: &[Reading], used: f64, resets: i64) -> Value {
        let mut v = codex("week", used, resets, NOW);
        add(&mut v, &[], rows, NOW);
        v["week"]["estimate"].clone()
    }

    #[test]
    fn the_last_hour_tells_the_pace() {
        let r = NOW + 2 * HOUR;
        // Slow for two hours, then 30 points in the last one: 40 left are 80 minutes.
        let kept = rows(r, &[(3 * HOUR, 0.0), (2 * HOUR, 25.0), (HOUR, 30.0), (20 * MIN, 50.0)]);
        assert_eq!(five(&kept, 60.0, r, NOW), json!({ "state": "ends", "from": NOW - HOUR, "at": NOW + 80 * MIN }));
        // 10 points an hour: 2 hours later there is still something left.
        assert_eq!(five(&rows(r, &[(HOUR, 30.0)]), 40.0, r, NOW), json!({ "state": "lasts", "from": NOW - HOUR, "left": 40.0 }));
        assert_eq!(five(&kept, 100.0, r, NOW)["state"], "out");
        // A run said more than the cached reading.
        assert_eq!(five(&rows(r, &[(62 * MIN, 30.0), (0, 60.0)]), 50.0, r, NOW - 4 * MIN)["at"], json!(NOW + 62 * MIN * 40 / 30));
    }

    /// Review 1: one reading is no pace, and what the window did before it isn't known.
    #[test]
    fn a_pace_needs_two_real_readings_apart() {
        let r = NOW + 4 * HOUR;
        assert_eq!(five(&[], 50.0, r, NOW)["state"], "few");
        assert_eq!(five(&rows(r, &[(10 * MIN, 30.0)]), 50.0, r, NOW)["state"], "few", "10 minutes are no pace");
        assert_eq!(five(&rows(r, &[(20 * MIN, 40.0)]), 50.0, r, NOW), json!({ "state": "ends", "from": NOW - 20 * MIN, "at": NOW + 100 * MIN }));
        assert_eq!(week(&[], 50.0, NOW + 3 * DAY)["state"], "few");
    }

    /// Review 1: 55% in the cache, 100% in the history: never "55% used" next to "used up".
    #[test]
    fn percent_time_and_estimate_are_of_one_reading() {
        let (r, seen) = (NOW + HOUR, NOW - 4 * MIN);
        let of = |kept: &[Reading]| {
            let mut v = codex("five_hour", 55.0, r, seen);
            add(&mut v, kept, &[], NOW);
            let w = &v["five_hour"];
            (w["used_percent"].as_f64().unwrap(), w["seen_at"].as_i64().unwrap(), w["estimate"]["state"].as_str().unwrap().to_string())
        };
        assert_eq!(of(&rows(r, &[(HOUR, 40.0), (MIN, 100.0)])), (100.0, NOW - MIN, "out".into()));
        assert_eq!(of(&rows(r, &[(HOUR, 56.0)])), (55.0, seen, "idle".into()), "the newer one is the live one");
    }

    #[test]
    fn readings_from_before_a_reset_do_not_count() {
        let r = NOW + 4 * HOUR;
        let mut kept = rows(r - 5 * HOUR, &[(90 * MIN, 80.0), (70 * MIN, 95.0)]);
        assert_eq!(five(&kept, 20.0, r, NOW)["state"], "few");
        kept.extend(rows(r, &[(30 * MIN, 10.0)]));
        assert_eq!(five(&kept, 15.0, r, NOW)["from"], json!(NOW - 30 * MIN));
        // Started over early, same reset time: only what came after, which is too little.
        assert_eq!(five(&rows(r, &[(50 * MIN, 60.0), (5 * MIN, 3.0)]), 4.0, r, NOW)["state"], "few");
        // One second or one point of difference is the same window.
        assert_eq!(five(&rows(r + 1000, &[(HOUR, 30.4)]), 30.0, r, NOW)["state"], "idle");
    }

    #[test]
    fn still_old_or_missing_readings_give_no_time() {
        let r = NOW + HOUR;
        assert_eq!(five(&rows(r, &[(2 * HOUR, 40.0)]), 40.0, r, NOW), json!({ "state": "idle", "from": NOW - 2 * HOUR, "left": 60.0 }));
        assert_eq!(five(&[], 40.0, r, NOW - 61 * MIN)["state"], "old");
        // 98% and fast, read 50 minutes ago: it would be over, and nobody said so.
        assert_eq!(five(&rows(r, &[(110 * MIN, 50.0)]), 98.0, r, NOW - 50 * MIN)["state"], "old");
        assert_eq!(five(&[], 40.0, NOW - 1, NOW)["state"], "few", "that window is over");
        // Claude doesn't tell its reset in a form we can read: the history does, unless the window started over since.
        let claude = |used: f64, kept: &[Reading]| {
            let mut v = json!({ "five_hour": { "used_percent": used, "resets": "6:50pm" }, "seen_at": NOW });
            add(&mut v, kept, &[], NOW);
            v["five_hour"].clone()
        };
        assert_eq!(claude(50.0, &rows(r, &[(HOUR, 40.0)])), json!({ "used_percent": 50.0, "seen_at": NOW, "resets": "6:50pm", "resets_at": r, "estimate": { "state": "lasts", "from": NOW - HOUR, "left": 40.0 } }));
        for kept in [vec![], rows(NOW - 1, &[(HOUR, 40.0)]), rows(r, &[(HOUR, 80.0)])] {
            assert_eq!(claude(50.0, &kept), json!({ "used_percent": 50.0, "resets": "6:50pm", "estimate": { "state": "few" } }));
        }
    }

    #[test]
    fn the_week_is_told_from_days_not_minutes() {
        let r = NOW + 3 * DAY;
        // 20 points in the last ten minutes, 30 in three days: 10 a day.
        assert_eq!(week(&rows(r, &[(3 * DAY, 20.0), (10 * MIN, 30.0)]), 50.0, r), json!({ "state": "lasts", "from": NOW - 3 * DAY, "left": 20.0 }));
        assert_eq!(week(&rows(r, &[(3 * DAY, 20.0)]), 80.0, r), json!({ "state": "ends", "from": NOW - 3 * DAY, "at": NOW + DAY }));
        assert_eq!(week(&[], 15.0, NOW + 6 * DAY + HOUR)["state"], "few", "its first day");
    }

    #[test]
    fn what_the_five_hour_limit_leaves_of_the_week() {
        // Three windows of 80 points each, 8 of the week each: a full one is worth 10.
        let (mut short, mut long) = (Vec::new(), Vec::new());
        let r = NOW + 10 * HOUR;
        for i in 0..3 {
            let (start, resets) = (NOW - (30 - 6 * i) * HOUR, NOW - (25 - 6 * i) * HOUR);
            for (k, used) in [0.0, 40.0, 80.0].into_iter().enumerate() {
                let at = start + k as i64 * HOUR;
                short.push(Reading { at, used, resets });
                long.push(Reading { at: at + 1, used: 10.0 + i as f64 * 8.0 + used / 10.0, resets: r });
            }
        }
        assert!((full_window(&short, &long).unwrap() - 10.0).abs() < 1e-9);
        assert_eq!(full_window(&short[..6], &long), None, "two windows are too few");
        assert_eq!(full_window(&short, &long[..1]), None, "the week didn't move");
        // Half of this window and two more (the last one cut by the reset, still whole): 25 of the 66 left can be used.
        let mut v = json!({ "five_hour": { "used_percent": 50.0, "resets_at": NOW + 2 * HOUR }, "week": { "used_percent": 34.0, "resets_at": r }, "seen_at": NOW });
        add(&mut v, &short, &long, NOW);
        assert_eq!(v["week"]["estimate"]["stranded"], json!({ "percent": 41.0, "windows": 3 }));
        assert_eq!(stranded(10.0, Some((50.0, NOW + 2 * HOUR)), (74.0, r), NOW), None, "25 of 26: too close to say");
        assert_eq!(stranded(10.0, None, (50.0, r), NOW), Some((30.0, 2)));
    }
}
