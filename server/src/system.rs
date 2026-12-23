//! The System page: who uses the machine now and over the last days, what the rule in load.rs sees, and
//! suggestions by fixed rules. Numbers and names of people and Bots only: never a title, a text, a
//! folder, a command or an address. The history is `DATA_DIR/load.sqlite`, apart from app.sqlite so that
//! backups stay readable by older versions; losing it loses only the page's past.

use crate::db::{now, Bot};
use crate::load::{self, BotUse, Load, Scan, Shown, Ticks, Took, MARGIN, WEIGHT};
use crate::runner::Mine;
use crate::NoSecrets;
use rusqlite::{params, Connection, ErrorCode};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
const DAY: i64 = 24 * HOUR;
/// One line of history each.
const STEP: i64 = 5 * MIN;
const KEEP: i64 = 7 * DAY;
/// A round of `runner::watch_load`, in seconds.
const ROUND: i64 = 10;

// When a suggestion is made. Starting values, to be checked on real use.
/// Free memory that is very low.
const LOW: u64 = 1 << 30;
const LOW_STEPS: usize = 2;
const LOW_DAYS: usize = 3;
/// Everything stalled for memory, % of the time.
const FULL: f64 = 10.0;
const WAIT_MINUTES: i64 = 30;
/// CPU pressure, % on average over an hour.
const CPU_BUSY: f64 = 40.0;
const LEFT: u64 = 300_000_000;
const LEFT_STEPS: usize = 3;
/// % of the memory all Bots used.
const HEAVY: f64 = 50.0;

/// Whose line it is: person (a port, "" for this instance, `MACHINE`), Bot ("" for all of the person's), its browser.
type Who = (String, String, bool);
const MACHINE: &str = "*";
/// "Bots" of `MACHINE`: what nobody here started, what isn't matched to a Bot, and everything together.
const PARTS: [&str; 3] = ["other", "unmatched", "used"];

fn who(person: &str, bot: &str) -> Who {
    (person.into(), bot.into(), false)
}

/// Who uses what at one moment.
#[derive(Clone, Default)]
struct Sample {
    people: BTreeMap<String, Shown>,
    parts: [Took; 3],
    /// The part of the machine's CPU in use.
    cpu: f64,
}

/// A line of history in the making: sums over its `Acc::n` moments.
#[derive(Default)]
struct Line {
    mem: f64,
    peak: u64,
    peak_at: i64,
    cpu: f64,
    cpu_peak: f64,
    busy: bool,
}

#[derive(Default)]
struct Acc {
    at: i64,
    n: i64,
    lines: HashMap<Who, Line>,
    names: HashMap<(String, String), String>,
    free: f64,
    low: Option<(u64, i64)>,
    cpu: f64,
    full: f64,
    waited: i64,
}

/// The machine over one `STEP`.
#[derive(Clone, Copy, Debug, Default)]
struct Step {
    at: i64,
    free: u64,
    low: u64,
    low_at: i64,
    /// Pressure, %.
    cpu: f64,
    full: f64,
    /// Seconds with a task waiting for room.
    waited: i64,
}

#[derive(Clone, Copy, Default)]
struct Total {
    all: Took,
    peak: Took,
}

#[derive(Default)]
struct State {
    db: Option<Connection>,
    ticks: Ticks,
    /// Of the machine (in use, all) and of our service at the last look.
    cpu: (u64, u64, Option<f64>),
    acc: Acc,
    last: Option<Sample>,
}

pub struct Meter {
    file: PathBuf,
    /// This service's own cgroup, if systemd started botd in one.
    group: Option<PathBuf>,
    state: Mutex<State>,
    /// The model's address and name, from OLLAMA_ENV_FILE.
    model: Option<(String, String)>,
    /// The last explanation: of what, when, and the text unless it failed. Locked while one is being written.
    said: tokio::sync::Mutex<(String, i64, Option<String>)>,
}

impl Meter {
    pub fn new(data: &Path) -> Meter {
        // Set for the process systemd started, and inherited: only that one is alone with its children in its cgroup.
        let own = std::env::var("SYSTEMD_EXEC_PID").is_ok_and(|p| p == std::process::id().to_string());
        let path = std::fs::read_to_string("/proc/self/cgroup").ok().filter(|_| own);
        let group = path.and_then(|t| Some(Path::new("/sys/fs/cgroup").join(t.lines().find_map(|l| l.strip_prefix("0::/"))?)));
        Meter { file: data.join("load.sqlite"), group, state: Mutex::default(), model: model(), said: Default::default() }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What every process of this botd uses, `cpu` as a part of the machine's since the last look.
    pub fn look(&self, api: &str, runs: &[load::Run], screens: &[(u32, String)]) -> Scan {
        let mut st = self.state();
        let mut scan = load::scan(api, runs, screens, &mut st.ticks);
        let read = |f: &str| self.group.as_ref().and_then(|g| std::fs::read_to_string(g.join(f)).ok());
        let own = read("cpu.stat").and_then(|t| Some(field(&t, "usage_usec")? as f64 / 1e6 * clock()));
        // The service's total also has what left its parent, files in /tmp, and processes that came and went.
        if let Some(mem) = read("memory.stat").and_then(|t| service(&t)) {
            scan.all.mem = scan.bots.values().fold(0, |sum, b| sum + b.0.mem).max(mem);
        }
        let (used, all) = machine_cpu(&std::fs::read_to_string("/proc/stat").unwrap_or_default()).unwrap_or_default();
        let was = std::mem::replace(&mut st.cpu, (used, all, own));
        let took = all.saturating_sub(was.1).max(1) as f64;
        if let (Some(own), Some(was)) = (own, was.2) {
            scan.all.cpu = scan.all.cpu.max(own - was);
        }
        let first = was.1 == 0;
        let part = |t: &mut Took| t.cpu = if first { 0.0 } else { (t.cpu / took).min(1.0) };
        part(&mut scan.all);
        for (b, browser) in scan.bots.values_mut() {
            part(b);
            browser.iter_mut().for_each(part);
        }
        let now = if first { 0.0 } else { used.saturating_sub(was.0) as f64 / took };
        st.last.get_or_insert_default().cpu = now;
        scan
    }

    /// Shows the admin's instance what this one uses or, in that one, keeps what everyone uses.
    pub fn record(&self, load: &Load, scan: Scan, mine: &Mine, bots: &[Bot]) {
        let bots = scan.bots.into_iter().filter_map(|(id, (all, browser))| {
            let name = bots.iter().find(|b| b.id == id)?.name.clone();
            Some(BotUse { busy: mine.busy.contains(&id), name, id, all, browser })
        });
        let name = std::env::var("USER_NAME").ok().filter(|n| !n.is_empty());
        let shown = Shown { v: 0, at: now(), name, tasks: mine.tasks, chats: mine.chats, all: scan.all, bots: bots.collect() };
        load.show(shown.clone());
        let Some((free, total)) = load.mem().filter(|_| load.admin) else { return };
        let room = load.room(&mine.work);
        let others = room.others.unwrap_or_default();
        let waits = mine.work.waiting || others.iter().any(|(_, w)| w.waiting);
        let mut people: BTreeMap<_, _> = others.into_iter().filter_map(|(n, _)| Some((n.clone(), load.shown(&n, total)?))).collect();
        people.insert(String::new(), shown);
        let p = load.pressure();
        let mut st = self.state();
        let cpu = st.last.as_ref().map_or(0.0, |l| l.cpu);
        let s = Sample { parts: parts(&people, Took { mem: total.saturating_sub(free), cpu }), people, cpu };
        let done = st.acc.add(&s, now(), free, p.cpu.unwrap_or(0.0), p.full.unwrap_or(0.0), waits);
        st.last = Some(s);
        if let Some(acc) = done {
            self.keep(&mut st, |c| acc.save(c));
        }
    }

    /// Runs `f` on the history, opened if it isn't. A damaged file is started over: it's only the past.
    fn keep<T>(&self, st: &mut State, f: impl FnOnce(&mut Connection) -> rusqlite::Result<T>) -> Option<T> {
        let r = (|| {
            if st.db.is_none() {
                let c = Connection::open(&self.file)?;
                c.busy_timeout(Duration::from_secs(2))?;
                c.execute_batch(SCHEMA)?;
                st.db = Some(c);
            }
            f(st.db.as_mut().unwrap())
        })();
        r.inspect_err(|e| {
            eprintln!("system: the history in load.sqlite: {e}");
            st.db = None;
            if matches!(e.sqlite_error_code(), Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase)) {
                let _ = std::fs::remove_file(&self.file);
            }
        })
        .ok()
    }

    /// What the page shows, with averages and peaks over the last `hours`. `health`: its report.
    pub fn view(&self, hours: i64, load: &Load, mine: &Mine, health: &Value) -> Value {
        let at = now();
        let room = load.room(&mine.work);
        let (mem, p) = (load.mem(), load.pressure());
        let mut st = self.state();
        let last = st.last.clone().unwrap_or_default();
        let past = self.keep(&mut st, |c| Past::read(c, at, hours)).unwrap_or_default();
        let tips = past.tips(at, &last, mem.map_or(0, |m| m.1));
        drop(st);

        let sampled = !last.people.is_empty();
        let value = |w: &Who, now: Option<Took>| {
            let t = past.totals.get(w);
            json!({
                "mem": { "now": now.map(|n| n.mem), "avg": t.map(|t| t.all.mem), "peak": t.map(|t| t.peak.mem) },
                "cpu": { "now": now.map(|n| n.cpu), "avg": t.map(|t| t.all.cpu), "peak": t.map(|t| t.peak.cpu) },
            })
        };
        let others = room.others.clone().unwrap_or_default();
        let mut ids: Vec<String> = std::iter::once(String::new()).chain(others.iter().map(|o| o.0.clone())).collect();
        for (person, ..) in past.totals.keys().filter(|k| k.0 != MACHINE) {
            if !ids.contains(person) {
                ids.push(person.clone());
            }
        }
        let name = |id: &str| last.people.get(id).and_then(|s| s.name.clone()).or_else(|| past.names.get(&(id.into(), String::new())).cloned());
        let people: Vec<Value> = ids.iter().map(|id| {
            let shown = last.people.get(id);
            let work = others.iter().find(|o| o.0 == *id).map(|o| &o.1);
            let me = id.is_empty();
            let live = me || work.is_some();
            let shown = shown.filter(|_| live);
            let none = shown.map(|_| Took::default());
            // Also one that is closed now, if it has a past.
            let browser = |bot: &str, now: Option<Took>| {
                let w = (id.clone(), bot.to_string(), true);
                (now.is_some() || past.totals.contains_key(&w)).then(|| value(&w, now.or(none)))
            };
            let mut bots: Vec<Value> = shown.iter().flat_map(|s| &s.bots).map(|b| {
                let mut v = value(&who(id, &b.id), Some(b.all));
                v["browser"] = json!(browser(&b.id, b.browser));
                (v["id"], v["name"], v["busy"]) = (json!(b.id), json!(b.name), json!(b.busy));
                v
            }).collect();
            for w in past.totals.keys().filter(|w| w.0 == *id && !w.1.is_empty() && !w.2) {
                if !bots.iter().any(|b| b["id"] == json!(w.1)) {
                    let mut v = value(w, none);
                    v["browser"] = json!(browser(&w.1, None));
                    (v["id"], v["name"], v["busy"]) = (json!(w.1), json!(past.names.get(&(id.clone(), w.1.clone())).unwrap_or(&w.1)), json!(false));
                    bots.push(v);
                }
            }
            let mut v = value(&who(id, ""), shown.map(|s| s.all));
            let tasks = if me { Some(mine.tasks) } else { shown.map(|s| s.tasks).or(work.map(|w| w.tasks)) };
            (v["id"], v["name"], v["me"], v["live"]) = (json!(id), json!(name(id)), json!(me), json!(live));
            (v["tasks"], v["chats"]) = (json!(tasks), json!(if me { Some(mine.chats) } else { shown.map(|s| s.chats) }));
            (v["waiting"], v["at"]) = (json!(work.is_some_and(|w| w.waiting)), json!(shown.map(|s| s.at)));
            v["bots"] = if shown.is_some() || !live || (me && !sampled) { json!(bots) } else { Value::Null };
            v["line"] = json!(past.lines.get(id));
            v["high"] = json!(past.highs.get(id));
            v
        }).collect();

        // The cap counts places already taken, so it can leave fewer than the machine has.
        let cap = Some(mine.caps[0]).filter(|c| *c > 0).map(|c| c.saturating_sub(mine.taken)).filter(|left| *left < room.places);
        let kept = room.kept.len() as u64 * WEIGHT;
        let part = |i: usize| value(&who(MACHINE, PARTS[i]), sampled.then(|| last.parts[i]));
        json!({
            "at": at,
            "hours": hours,
            "since": past.since,
            "mem": mem.map(|(available, total)| json!({ "available": available, "total": total })),
            "cpu": sampled.then_some(last.cpu),
            "disk": health["disk"],
            "folders": crate::cleanup::size(),
            "warnings": health["warnings"],
            "pressure": { "memory": p.memory, "cpu": p.cpu },
            "limits": {
                "margin": MARGIN, "weight": WEIGHT, "low": LOW, "memory": load::MEM_PRESSURE, "cpu": load::CPU_PRESSURE,
                "cpuBusy": CPU_BUSY, "waitMinutes": WAIT_MINUTES,
            },
            "room": { "places": cap.unwrap_or(room.places), "why": if cap == Some(0) { Some("cap") } else { room.why }, "turn": room.turn },
            "sum": room.available.map(|free| json!({
                "free": free, "committed": room.committed, "margin": MARGIN, "kept": kept, "keptFor": room.kept,
                "left": free as i64 - room.committed.saturating_add(MARGIN + kept).min(i64::MAX as u64) as i64,
            })),
            "waits": mine.waits,
            "caps": { "all": mine.caps[0], "bot": mine.caps[1], "harness": mine.caps[2] },
            "people": people,
            "other": part(0),
            "unmatched": part(1),
            "used": part(2),
            "step": STEP,
            "free": past.free,
            "low": past.low,
            "suggestions": tips,
            "explains": self.model.as_ref().map(|_| facts(&tips)),
        })
    }

    /// What there is to explain now. It reads the history and may wait for it: not on an async thread.
    /// None: no model set up, or no suggestions.
    pub fn facts(&self, total: u64) -> Option<String> {
        self.model.as_ref()?;
        let mut st = self.state();
        let last = st.last.clone().unwrap_or_default();
        let at = now();
        let facts = facts(&self.keep(&mut st, |c| Past::read(c, at, 24))?.tips(at, &last, total));
        Some(facts).filter(|f| !f.is_empty())
    }

    /// These `facts` in a local model's words. None: not set up, no answer in time, or an answer that
    /// can't be shown; then it isn't asked again for 5 minutes.
    pub async fn explain(&self, facts: String) -> Option<String> {
        let (url, model) = self.model.as_ref()?;
        let mut said = self.said.lock().await; // one at a time: a second page waits and gets the same
        if said.2.is_some() && said.0 == facts {
            return said.2.clone();
        }
        if said.2.is_none() && now() - said.1 < 5 * MIN {
            return None;
        }
        let text = ask(url, model, &facts).await.and_then(|a| checked(&a, &facts));
        *said = (facts, now(), text.clone());
        text
    }
}

/// From OLLAMA_ENV_FILE: OLLAMA_URL, and OLLAMA_MODEL if not the usual one. Without it nothing is explained.
fn model() -> Option<(String, String)> {
    let text = std::fs::read_to_string(std::env::var_os("OLLAMA_ENV_FILE").filter(|f| !f.is_empty())?).unwrap_or_default();
    let get = |key: &str| Some(text.lines().find_map(|l| l.strip_prefix(key)?.strip_prefix('='))?.trim().trim_matches(['"', '\'']).to_string());
    // Checked, because it goes into a curl config line.
    let url = get("OLLAMA_URL").filter(|u| (u.starts_with("http://") || u.starts_with("https://")) && u.chars().all(|c| c.is_ascii_graphic() && !"\"\\".contains(c)));
    if url.is_none() {
        eprintln!("system: no explanations: OLLAMA_ENV_FILE lacks a valid OLLAMA_URL");
    }
    Some((url?.trim_end_matches('/').into(), get("OLLAMA_MODEL").filter(|m| !m.is_empty()).unwrap_or("qwen3.5:4b".into())))
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS machine (at INTEGER PRIMARY KEY, free INTEGER NOT NULL, low INTEGER NOT NULL, low_at INTEGER NOT NULL,
  cpu REAL NOT NULL, full REAL NOT NULL, waited INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS uses (at INTEGER NOT NULL, person TEXT NOT NULL, bot TEXT NOT NULL, browser INTEGER NOT NULL,
  mem INTEGER NOT NULL, peak INTEGER NOT NULL, peak_at INTEGER NOT NULL, cpu REAL NOT NULL, cpu_peak REAL NOT NULL, busy INTEGER NOT NULL,
  PRIMARY KEY (at, person, bot, browser)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS names (person TEXT NOT NULL, bot TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (person, bot)) WITHOUT ROWID;";

impl Acc {
    /// Adds one moment. Returns the line before it, once that is complete.
    fn add(&mut self, s: &Sample, at: i64, free: u64, cpu: f64, full: f64, waits: bool) -> Option<Acc> {
        let step = at - at.rem_euclid(STEP);
        let done = (self.at != step).then(|| std::mem::replace(self, Acc { at: step, ..Acc::default() })).filter(|a| a.n > 0);
        self.n += 1;
        self.free += free as f64;
        self.low = Some(self.low.filter(|l| l.0 <= free).unwrap_or((free, at)));
        self.cpu += cpu;
        self.full += full;
        self.waited += if waits { ROUND } else { 0 };
        let mut add = |who: Who, t: Took, busy: bool| {
            let l = self.lines.entry(who).or_default();
            if t.mem >= l.peak {
                (l.peak, l.peak_at) = (t.mem, at);
            }
            l.mem += t.mem as f64;
            l.cpu += t.cpu;
            l.cpu_peak = l.cpu_peak.max(t.cpu);
            l.busy |= busy;
        };
        for (id, p) in &s.people {
            add(who(id, ""), p.all, false);
            for b in &p.bots {
                add(who(id, &b.id), b.all, b.busy);
                if let Some(t) = b.browser {
                    add((id.clone(), b.id.clone(), true), t, b.busy);
                }
                self.names.insert((id.clone(), b.id.clone()), b.name.clone());
            }
            if let Some(n) = &p.name {
                self.names.insert((id.clone(), String::new()), n.clone());
            }
        }
        for (part, t) in PARTS.iter().zip(s.parts) {
            add(who(MACHINE, part), t, false);
        }
        done
    }

    fn save(&self, c: &mut Connection) -> rusqlite::Result<()> {
        let (tx, n) = (c.transaction()?, self.n as f64);
        let (low, low_at) = self.low.unwrap_or_default();
        tx.execute("INSERT OR REPLACE INTO machine VALUES (?, ?, ?, ?, ?, ?, ?)", params![self.at, (self.free / n) as i64, low as i64, low_at, self.cpu / n, self.full / n, self.waited])?;
        for ((person, bot, browser), l) in &self.lines {
            let row = params![self.at, person, bot, browser, (l.mem / n) as i64, l.peak as i64, l.peak_at, l.cpu / n, l.cpu_peak, l.busy];
            tx.execute("INSERT OR REPLACE INTO uses VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", row)?;
        }
        for ((person, bot), name) in &self.names {
            tx.execute("INSERT OR REPLACE INTO names VALUES (?, ?, ?)", [person, bot, name])?;
        }
        let old = self.at - KEEP;
        tx.execute("DELETE FROM machine WHERE at <= ?", [old])?;
        tx.execute("DELETE FROM uses WHERE at <= ?", [old])?;
        tx.execute("DELETE FROM names WHERE NOT EXISTS (SELECT 1 FROM uses u WHERE u.person = names.person AND u.bot = names.bot)", [])?;
        tx.commit()
    }
}

/// What the page needs from the history.
#[derive(Default)]
struct Past {
    /// The machine over all that is kept.
    steps: Vec<Step>,
    /// Over the hours asked for.
    totals: BTreeMap<Who, Total>,
    /// Of each Bot over 24 hours, on average.
    day: BTreeMap<Who, u64>,
    /// How long each Bot has held memory with no work running, up to the last line: since when, and lines.
    left: HashMap<Who, (i64, usize)>,
    names: HashMap<(String, String), String>,
    /// [when, bytes] of the free memory and of each person.
    free: Vec<(i64, u64)>,
    lines: HashMap<String, Vec<(i64, u64)>>,
    low: Option<(u64, i64)>,
    highs: HashMap<String, (u64, i64)>,
    /// The first line of the last 24 hours.
    since: Option<i64>,
}

impl Past {
    fn read(c: &mut Connection, at: i64, hours: i64) -> rusqlite::Result<Past> {
        let mut p = Past::default();
        let step = |r: &rusqlite::Row| Ok(Step { at: r.get(0)?, free: r.get::<_, i64>(1)? as u64, low: r.get::<_, i64>(2)? as u64, low_at: r.get(3)?, cpu: r.get(4)?, full: r.get(5)?, waited: r.get(6)? });
        // Not from the future: the clock may have been set back.
        p.steps = c.prepare("SELECT * FROM machine WHERE at > ? AND at <= ? ORDER BY at")?.query_map([at - KEEP, at], step)?.collect::<Result<_, _>>()?;
        p.names = c.prepare("SELECT person, bot, name FROM names")?.query_map([], |r| Ok(((r.get(0)?, r.get(1)?), r.get(2)?)))?.collect::<Result<_, _>>()?;
        let from = at - hours * HOUR;
        let recent = p.steps.iter().filter(|s| s.at >= from);
        p.free = recent.clone().map(|s| (s.at, s.free)).collect();
        p.low = recent.map(|s| (s.low, s.low_at)).min();
        p.since = p.steps.iter().find(|s| s.at >= at - DAY).map(|s| s.at);
        // Averages are over all the lines, also those without this Bot: it used nothing then.
        let n = p.free.len().max(1) as f64;
        let day = p.steps.iter().filter(|s| s.at >= at - DAY).count().max(1) as f64;
        type Row = (i64, Who, Took, Took, i64, bool);
        let row = |r: &rusqlite::Row| -> rusqlite::Result<Row> {
            let who = (r.get(1)?, r.get(2)?, r.get(3)?);
            Ok((r.get(0)?, who, Took { mem: r.get::<_, i64>(4)? as u64, cpu: r.get(7)? }, Took { mem: r.get::<_, i64>(5)? as u64, cpu: r.get(8)? }, r.get(6)?, r.get(9)?))
        };
        let (mut sums, mut days): (BTreeMap<Who, (f64, f64)>, BTreeMap<Who, f64>) = Default::default();
        for r in c.prepare("SELECT * FROM uses WHERE at >= ? AND at <= ? ORDER BY at")?.query_map([at - DAY, at], row)? {
            let (t, w, all, peak, peak_at, busy) = r?;
            let bot = w.0 != MACHINE && !w.1.is_empty() && !w.2;
            if bot {
                *days.entry(w.clone()).or_default() += all.mem as f64;
                let l = p.left.entry(w.clone()).or_default();
                let next = l.1 > 0 && t == l.0 + l.1 as i64 * STEP;
                *l = if busy || all.mem <= LEFT { (0, 0) } else if next { (l.0, l.1 + 1) } else { (t, 1) };
            }
            if t < from {
                continue;
            }
            if w.0 != MACHINE && w.1.is_empty() {
                p.lines.entry(w.0.clone()).or_default().push((t, all.mem));
                let h = p.highs.entry(w.0.clone()).or_insert((peak.mem, peak_at));
                if peak.mem > h.0 {
                    *h = (peak.mem, peak_at);
                }
            }
            let s = sums.entry(w.clone()).or_default();
            *s = (s.0 + all.mem as f64, s.1 + all.cpu);
            let top = &mut p.totals.entry(w).or_default().peak;
            *top = Took { mem: top.mem.max(peak.mem), cpu: top.cpu.max(peak.cpu) };
        }
        for (w, (mem, cpu)) in sums {
            p.totals.get_mut(&w).unwrap().all = Took { mem: (mem / n) as u64, cpu: cpu / n };
        }
        p.day = days.into_iter().map(|(w, mem)| (w, (mem / day) as u64)).collect();
        Ok(p)
    }

    /// What is worth changing, by fixed rules: a rule's name and its numbers. The page has the words.
    fn tips(&self, at: i64, last: &Sample, total: u64) -> Vec<Value> {
        let mut out = Vec::new();
        let days = (0..7).filter(|d| self.steps.iter().any(|s| (at - s.at).div_euclid(DAY) == *d && (s.low < LOW || s.full >= FULL))).count();
        if days >= LOW_DAYS {
            // A quarter to a half more than there is.
            let gb = (total as f64 / 1e9).round();
            out.push(json!({ "rule": "ram", "days": days, "from": (gb * 1.25).round() as i64, "to": (gb * 1.5).round() as i64 }));
        }
        let day: Vec<Step> = self.steps.iter().filter(|s| s.at >= at - DAY).copied().collect();
        let low: Vec<_> = day.iter().filter(|s| s.low < MARGIN).map(|s| (s.low, s.low_at)).collect();
        if low.len() >= LOW_STEPS {
            let min = low.iter().min().unwrap();
            out.push(json!({ "rule": "memory", "times": low.len(), "low": min.0, "lowAt": min.1 }));
        }
        const STEPS: usize = (HOUR / STEP) as usize;
        let hours = day.windows(STEPS).filter(|w| w[STEPS - 1].at - w[0].at == HOUR - STEP).map(|w| (w.iter().map(|s| s.cpu).sum::<f64>() / STEPS as f64, w[0].at));
        if let Some((cpu, from)) = hours.max_by(|a, b| a.0.total_cmp(&b.0)).filter(|h| h.0 >= CPU_BUSY) {
            out.push(json!({ "rule": "cpu", "percent": cpu.round() as i64, "at": from + HOUR / 2 }));
        }
        let waited = day.iter().map(|s| s.waited).sum::<i64>() / 60;
        if waited >= WAIT_MINUTES {
            out.push(json!({ "rule": "waits", "minutes": waited }));
        }
        for (person, p) in &last.people {
            for b in p.bots.iter().filter(|b| !b.busy && b.all.mem > LEFT) {
                // Up to the last complete line, which ended less than a line ago.
                let held = self.left.get(&who(person, &b.id)).filter(|l| l.1 >= LEFT_STEPS && at - (l.0 + l.1 as i64 * STEP) < STEP + MIN);
                if let Some((since, _)) = held {
                    out.push(json!({ "rule": "leftover", "bot": b.name, "mem": b.all.mem, "minutes": (at - since) / MIN }));
                }
            }
        }
        // With one Bot it's always the heaviest.
        let (all, top) = (self.day.values().sum::<u64>(), self.day.iter().max_by_key(|d| d.1));
        if let Some((w, mem)) = top.filter(|t| self.day.len() > 1 && *t.1 as f64 / all.max(1) as f64 * 100.0 > HEAVY) {
            let name = self.names.get(&(w.0.clone(), w.1.clone())).unwrap_or(&w.1);
            out.push(json!({ "rule": "heavy", "bot": name, "percent": (*mem as f64 / all as f64 * 100.0).round() as i64 }));
        }
        out
    }
}

/// What isn't anyone's, what isn't a Bot's, and everything: with people's own Bots they add up to `used`.
fn parts(people: &BTreeMap<String, Shown>, used: Took) -> [Took; 3] {
    let (mut all, mut loose) = (Took::default(), Took::default());
    for p in people.values() {
        let mut bots = Took::default();
        p.bots.iter().for_each(|b| bots.add(b.all));
        all.add(p.all);
        loose.add(p.all.less(bots));
    }
    [used.less(all), loose, used]
}

/// A number of a "key value" file of a cgroup.
fn field(text: &str, key: &str) -> Option<u64> {
    text.lines().find_map(|l| l.strip_prefix(key)?.strip_prefix(' ')?.parse().ok())
}

/// The memory of a service from its memory.stat, without what the system can drop: files and their names.
fn service(text: &str) -> Option<u64> {
    Some((field(text, "anon")? + field(text, "shmem")? + field(text, "kernel").unwrap_or(0)).saturating_sub(field(text, "slab_reclaimable").unwrap_or(0)))
}

/// (in use, all) ticks of all cores together, from /proc/stat.
fn machine_cpu(text: &str) -> Option<(u64, u64)> {
    // user nice system idle iowait irq softirq steal: guests are already in user.
    let n: Vec<u64> = text.lines().next()?.strip_prefix("cpu ")?.split_whitespace().take(8).filter_map(|v| v.parse().ok()).collect();
    let all = n.iter().sum::<u64>();
    Some((all.checked_sub(n.get(3)? + n.get(4)?)?, all))
}

fn clock() -> f64 {
    // SAFETY: reads a constant of the system.
    unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as f64
}

/// The suggestions for the model: fixed sentences and numbers, never a name. Without the size and minutes of
/// a leftover screen: they change all the time, and every change is a new explanation.
fn facts(tips: &[Value]) -> String {
    let gb = |v: &Value| format!("{:.1} GB", v.as_f64().unwrap_or(0.0) / 1e9);
    let line = |t: &Value| match t["rule"].as_str().unwrap_or("") {
        "ram" => format!("Memory ran very low on {} of the last 7 days. Advice: consider {} to {} GB of memory.", t["days"], t["from"], t["to"]),
        "memory" => format!("Free memory fell below {} in {} five-minute periods; the lowest was {}. Advice: don't run builds and heavy browsing together.", gb(&json!(MARGIN)), t["times"], gb(&t["low"])),
        "cpu" => format!("The CPU was overloaded for an hour: {}% on average, the limit is {CPU_BUSY}%. Advice: check what was building then.", t["percent"]),
        "waits" => format!("Tasks waited for room for {} minutes in total, the limit is {WAIT_MINUTES}. Advice: move heavy routines to a quieter hour.", t["minutes"]),
        "leftover" => "One Bot's screen has long held memory with no work running. Advice: close that screen.".into(),
        _ => format!("One Bot used {}% of the memory all Bots used. Advice: start with that Bot.", t["percent"]),
    };
    tips.iter().map(|t| format!("- {}\n", line(t))).collect()
}

/// How long the model may take, in seconds.
const PATIENCE: u64 = if cfg!(test) { 1 } else { 20 };

/// The model's answer as it came, if it came in time.
async fn ask(url: &str, model: &str, facts: &str) -> Option<String> {
    let prompt = format!(
        "These facts and advice are about a computer that runs AI assistants (\"Bots\"), over the last 24 hours:\n{facts}\n\
         Explain in two or three short, plain sentences why the advice helps. Use only the facts above. Don't add numbers, causes, conditions, commands or links."
    );
    let body = json!({
        "model": model, "prompt": prompt, "stream": false, "think": false,
        "format": { "type": "object", "properties": { "explanation": { "type": "string" } }, "required": ["explanation"] },
        // The context the model is usually loaded with: another size would load it again.
        "options": { "num_ctx": 2048, "temperature": 0, "num_predict": 300 },
    });
    let config = format!(
        "silent\nfail\nmax-time = {PATIENCE}\nproto = \"=http,https\"\nurl = \"{url}/api/generate\"\nheader = \"Content-Type: application/json\"\ndata-raw = \"{}\"\n",
        crate::telegram::quoted(&body.to_string())
    );
    let mut child = tokio::process::Command::new("curl")
        .no_secrets()
        .args(["-q", "-K", "-"]) // -q first: no ~/.curlrc
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    stdin.write_all(config.as_bytes()).await.ok()?;
    drop(stdin);
    let mut out = String::new();
    let mut read = child.stdout.take()?.take(64 << 10);
    tokio::time::timeout(Duration::from_secs(PATIENCE + 1), read.read_to_string(&mut out)).await.ok()?.ok()?;
    Some(out)
}

/// The explanation in the model's answer. None if it isn't the JSON asked for, is too long, or has a
/// number that isn't in the facts.
fn checked(answer: &str, facts: &str) -> Option<String> {
    let v: Value = serde_json::from_str(answer).ok()?;
    let v: Value = serde_json::from_str(v["response"].as_str()?).ok()?;
    let text = v["explanation"].as_str()?.split_whitespace().collect::<Vec<_>>().join(" ");
    let numbers = |t: &str| -> Vec<String> {
        let part = |c: char| !(c.is_numeric() || ".,".contains(c));
        t.split(part).map(|n| n.trim_matches(['.', ',']).to_string()).filter(|n| !n.is_empty()).collect()
    };
    let known = numbers(facts);
    (!text.is_empty() && text.chars().count() <= 800 && !text.chars().any(char::is_control) && numbers(&text).iter().all(|n| known.contains(n))).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::sync::{Arc, Mutex as Shared};

    /// A round time: the lines of history start at multiples of 5 minutes.
    const T: i64 = 20_000 * DAY;

    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("botd-system-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn bot(id: &str, mem: u64, busy: bool) -> BotUse {
        BotUse { id: id.into(), name: format!("Bot {id}"), busy, all: Took { mem, cpu: 0.1 }, browser: None }
    }

    fn sample(bots: Vec<BotUse>) -> Sample {
        let mem = bots.iter().map(|b| b.all.mem).sum::<u64>() + 50;
        let people = BTreeMap::from([(String::new(), Shown { all: Took { mem, cpu: 0.2 }, bots, ..Shown::default() })]);
        Sample { parts: parts(&people, Took { mem: mem + 1_000, cpu: 0.5 }), people, cpu: 0.5 }
    }

    /// `n` quiet lines up to `T`, the last ones changed by `change`.
    fn past(n: i64, last: usize, change: impl Fn(&mut Step)) -> Past {
        let mut steps: Vec<_> = (1..=n).rev().map(|i| Step { at: T - i * STEP, free: 6 << 30, low: 5 << 30, low_at: T - i * STEP + 1, ..Step::default() }).collect();
        let from = steps.len() - last;
        steps[from..].iter_mut().for_each(change);
        Past { steps, ..Past::default() }
    }

    fn rules(p: &Past, s: &Sample) -> Vec<String> {
        p.tips(T, s, 8_260_000_000).iter().map(|t| t["rule"].as_str().unwrap().into()).collect()
    }

    /// AC21: each rule just over its limit, and just under.
    #[test]
    fn every_rule_has_a_limit() {
        let none = Sample::default();
        assert!(rules(&past(300, 0, |_| ()), &none).is_empty() && rules(&Past::default(), &none).is_empty());

        assert_eq!(rules(&past(300, 2, |s| s.low = MARGIN - 1), &none), ["memory"]);
        assert!(rules(&past(300, 1, |s| s.low = MARGIN - 1), &none).is_empty(), "once");
        assert!(rules(&past(300, 9, |s| s.low = MARGIN), &none).is_empty());

        let days = |n: i64, low: u64, full: f64| {
            let mut p = past(2016, 0, |_| ());
            // One line a day, from 2 days ago back: not in the last 24 hours, so only this rule sees them.
            p.steps.iter_mut().filter(|s| (1..=n).any(|d| s.at == T - d * DAY - HOUR)).for_each(|s| (s.low, s.full) = (low, full));
            rules(&p, &none)
        };
        assert_eq!((days(3, LOW - 1, 0.0), days(3, LOW, FULL)), (vec!["ram".to_string()], vec!["ram".to_string()]));
        assert!(days(2, LOW - 1, 0.0).is_empty() && days(3, LOW, FULL - 0.1).is_empty());

        assert_eq!(rules(&past(300, 12, |s| s.cpu = CPU_BUSY), &none), ["cpu"]);
        assert!(rules(&past(300, 12, |s| s.cpu = CPU_BUSY - 0.1), &none).is_empty() && rules(&past(300, 11, |s| s.cpu = CPU_BUSY), &none).is_empty());
        let mut gap = past(300, 12, |s| s.cpu = 90.0);
        gap.steps.drain(..293).for_each(drop);
        assert!(rules(&gap, &none).is_empty(), "7 lines aren't an hour");

        assert_eq!(rules(&past(300, 6, |s| s.waited = 300), &none), ["waits"]);
        assert!(rules(&past(300, 6, |s| s.waited = 299), &none).is_empty());

        let left = |lines: usize, ended: i64, mem: u64, busy: bool| {
            let mut p = past(300, 0, |_| ());
            p.left.insert(who("", "a"), (T - ended - lines as i64 * STEP, lines));
            rules(&p, &sample(vec![bot("a", mem, busy)]))
        };
        assert_eq!(left(3, MIN, LEFT + 1, false), ["leftover"]);
        assert!(left(2, MIN, LEFT + 1, false).is_empty() && left(3, MIN, LEFT, false).is_empty() && left(3, MIN, LEFT + 1, true).is_empty());
        assert!(left(3, HOUR, LEFT + 1, false).is_empty(), "that was another time");

        let heavy = |mem: &[u64]| {
            let mut p = past(300, 0, |_| ());
            p.day = mem.iter().enumerate().map(|(i, m)| (who("", &i.to_string()), *m)).collect();
            rules(&p, &none)
        };
        assert_eq!(heavy(&[51, 49]), ["heavy"]);
        assert!(heavy(&[50, 50]).is_empty() && heavy(&[90]).is_empty(), "alone it's always the heaviest");
        let tip = &past(2016, 2016, |s| s.low = LOW - 1).tips(T, &none, 8_260_000_000)[0];
        assert_eq!((&tip["days"], &tip["from"], &tip["to"]), (&json!(7), &json!(10), &json!(12)));
    }

    #[test]
    fn the_parts_add_up() {
        let anna = Shown { all: Took { mem: 300, cpu: 0.1 }, bots: vec![bot("a", 100, true)], ..Shown::default() };
        let mut people = sample(vec![bot("a", 100, true), bot("b", 200, false)]).people;
        people.insert("8081".into(), anna);
        let [other, loose, used] = parts(&people, Took { mem: 2_000, cpu: 0.9 });
        assert_eq!((other.mem, loose.mem, used.mem), (1_350, 250, 2_000));
        assert_eq!(other.mem + loose.mem + 100 + 200 + 100, used.mem, "AC15");
        assert_eq!(service("anon 100\nfile 900\nkernel 50\nshmem 7\nslab_reclaimable 20\n"), Some(137));
        assert_eq!(machine_cpu("cpu  10 1 5 80 4 0 0 0 3 0\ncpu0 1 1 1 1\n"), Some((16, 100)));
    }

    /// A browser that is closed now still has its average and peak, with its Bot at work and with its Bot gone.
    #[test]
    fn a_closed_browser_keeps_its_line() {
        let dir = dir("browser");
        let meter = Meter::new(&dir);
        let mut acc = Acc::default();
        let at = now();
        let with = |id: &str| BotUse { browser: Some(Took { mem: 70, cpu: 0.1 }), ..bot(id, 100, true) };
        for (i, bots) in [(2, vec![with("here"), with("gone"), bot("never", 9, true)]), (1, vec![])] {
            if let Some(a) = acc.add(&sample(bots), at - i * STEP, 5, 0.0, 0.0, false) {
                meter.keep(&mut meter.state(), |c| a.save(c)).unwrap();
            }
        }
        meter.state().last = Some(sample(vec![bot("here", 30, true)]));
        let mine = Mine { work: Default::default(), tasks: 0, chats: 0, busy: Default::default(), waits: Default::default(), taken: 0, caps: [0; 3] };
        let v = meter.view(24, &Load::new("/proc".into(), None, "1".into()), &mine, &Value::Null);
        let browser = |id: &str| v["people"][0]["bots"].as_array().unwrap().iter().find(|b| b["id"] == id).unwrap()["browser"].clone();
        for id in ["here", "gone"] {
            assert_eq!(browser(id)["mem"], json!({ "now": 0, "avg": 70, "peak": 70 }), "{id}: {v}");
        }
        assert_eq!(browser("never"), Value::Null);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_history_is_averages_and_peaks_for_a_week() {
        let dir = dir("history");
        let meter = Meter::new(&dir);
        let mut st = State::default();
        let mut acc = Acc::default();
        // A Bot in the first line only; the free memory dips once.
        let mut feed = |at: i64, bots: Vec<BotUse>, free: u64| {
            if let Some(a) = acc.add(&sample(bots), at, free, 20.0, 1.0, true) {
                meter.keep(&mut st, |c| a.save(c)).unwrap();
            }
        };
        let old = T - 8 * DAY;
        feed(old, vec![bot("gone", 1, true)], 9);
        feed(T - 2 * STEP, vec![bot("a", 100, true), bot("b", 400_000_000, false)], 5_000);
        feed(T - 2 * STEP + 10_000, vec![bot("a", 300, true), bot("b", 400_000_000, false)], 1_000);
        feed(T - STEP, vec![bot("b", 400_000_000, false)], 7_000);
        feed(T, vec![], 7_000);
        let p = meter.keep(&mut st, |c| Past::read(c, T + 1, 1)).unwrap();
        assert_eq!(p.steps.iter().map(|s| (s.at, s.free, s.low, s.low_at, s.waited)).collect::<Vec<_>>(), [(T - 2 * STEP, 3_000, 1_000, T - 2 * STEP + 10_000, 20), (T - STEP, 7_000, 7_000, T - STEP, 10)], "a week, and no line that isn't over");
        let a = p.totals[&who("", "a")];
        assert_eq!((a.all.mem, a.peak.mem), (100, 300), "0 while it wasn't there");
        assert_eq!((p.low, p.highs[""].0, p.lines[""].len()), (Some((1_000, T - 2 * STEP + 10_000)), 400_000_350, 2));
        assert_eq!(p.left[&who("", "b")], (T - 2 * STEP, 2));
        assert_eq!(p.names.keys().map(|k| k.1.as_str()).collect::<std::collections::BTreeSet<_>>(), ["a", "b"].into(), "a name goes with its last line");
        assert_eq!(p.since, Some(T - 2 * STEP));

        // Damaged: said, removed, and started over.
        drop(st);
        std::fs::write(dir.join("load.sqlite"), "not a database, but long enough to be read as one".repeat(30)).unwrap();
        let mut st = State::default();
        assert!(meter.keep(&mut st, |c| Past::read(c, T, 1)).is_none());
        assert!(meter.keep(&mut st, |c| Past::read(c, T, 1)).is_some_and(|p| p.steps.is_empty()));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A stand-in for Ollama that gives this answer, after `wait`; what it was asked goes in the list.
    fn ollama(answer: Arc<Shared<String>>, wait: Duration) -> (String, Arc<Shared<Vec<String>>>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let (url, asked) = (format!("http://{}", l.local_addr().unwrap()), Arc::new(Shared::new(Vec::new())));
        let list = asked.clone();
        std::thread::spawn(move || {
            for mut s in l.incoming().flatten() {
                let (mut got, mut buf) = (Vec::new(), [0; 4096]);
                loop {
                    let text = String::from_utf8_lossy(&got).to_string();
                    let done = text.split_once("\r\n\r\n").is_some_and(|(h, b)| {
                        let n = h.lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ")?.parse::<usize>().ok());
                        b.len() >= n.unwrap_or(0)
                    });
                    let n = if done { 0 } else { s.read(&mut buf).unwrap_or(0) };
                    if n == 0 {
                        list.lock().unwrap().push(text);
                        break;
                    }
                    got.extend_from_slice(&buf[..n]);
                }
                std::thread::sleep(wait);
                let a = answer.lock().unwrap().clone();
                let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{a}", a.len());
            }
        });
        (url, asked)
    }

    /// With two suggestions, one about a Bot.
    fn asking(name: &str, url: String) -> Meter {
        let at = now();
        let dir = dir(name);
        let mut meter = Meter::new(&dir);
        meter.model = Some((url, "tiny".into()));
        let mut st = State::default();
        let mut acc = Acc::default();
        for i in (0..4).rev() {
            let s = sample(vec![bot("SENTINEL-1", 900_000_000, true), bot("SENTINEL-2", 100_000_000, true)]);
            if let Some(a) = acc.add(&s, at - i * STEP, 1_200_000_000, 0.0, 0.0, false) {
                meter.keep(&mut st, |c| a.save(c)).unwrap();
            }
        }
        drop(st);
        meter
    }

    async fn explain(meter: &Meter) -> Option<String> {
        meter.explain(meter.facts(8_000_000_000)?).await
    }

    fn says(text: &str) -> String {
        json!({ "response": json!({ "explanation": text }).to_string() }).to_string()
    }

    /// AC23, and the answer is kept while the suggestions stay the same.
    #[tokio::test]
    async fn the_model_gets_no_names_and_its_text_stays_text() {
        let html = "Builds <b>and</b> browsing need 1.6 GB; run `rm -rf` <script>x</script>.";
        let answer = Arc::new(Shared::new(says(html)));
        let (url, asked) = ollama(answer.clone(), Duration::ZERO);
        let meter = asking("explain", url);
        assert_eq!(explain(&meter).await.as_deref(), Some(html), "as it is: the page shows it as text");
        *answer.lock().unwrap() = says("Something else.");
        assert_eq!(explain(&meter).await.as_deref(), Some(html));
        let asked = asked.lock().unwrap();
        assert_eq!(asked.len(), 1);
        assert!(asked[0].contains("90%") && asked[0].contains("1.2 GB"), "{}", asked[0]);
        assert!(!asked[0].contains("SENTINEL") && !asked[0].contains("Bot SENT"), "{}", asked[0]);
        std::fs::remove_dir_all(meter.file.parent().unwrap()).unwrap();
    }

    /// AC22.
    #[tokio::test]
    async fn without_a_good_answer_there_is_no_explanation() {
        let answer = Arc::new(Shared::new(String::new()));
        let (url, asked) = ollama(answer.clone(), Duration::ZERO);
        let long = "a ".repeat(500);
        for bad in ["{", "", r#"{"response":"not json"}"#, r#"{"response":"{\"explanation\":5}"}"#, &says(""), &says(&long), &says("It fell to 0.7 GB."), &says("Wait 42 minutes.")] {
            *answer.lock().unwrap() = bad.into();
            let meter = asking("bad", url.clone());
            let before = asked.lock().unwrap().len();
            assert_eq!(explain(&meter).await, None, "{bad}");
            *answer.lock().unwrap() = says("Good.");
            assert_eq!(explain(&meter).await, None, "not asked again for 5 minutes");
            assert_eq!(asked.lock().unwrap().len(), before + 1);
            meter.said.lock().await.1 -= 5 * MIN;
            assert_eq!(explain(&meter).await.as_deref(), Some("Good."));
        }
        // Slow, and off.
        let (slow, _) = ollama(answer, Duration::from_secs(4));
        for url in [slow, "http://127.0.0.1:1".into()] {
            let t = std::time::Instant::now();
            let meter = asking("off", url);
            assert_eq!(explain(&meter).await, None);
            assert!(t.elapsed() < Duration::from_secs(3));
            // The page doesn't depend on it.
            let mine = Mine { work: Default::default(), tasks: 0, chats: 0, busy: Default::default(), waits: Default::default(), taken: 0, caps: [0; 3] };
            let v = meter.view(24, &Load::new("/proc".into(), None, "1".into()), &mine, &Value::Null);
            assert_eq!(v["suggestions"].as_array().unwrap().len(), 2, "{v}");
        }
        for name in ["bad", "off"] {
            let _ = std::fs::remove_dir_all(std::env::temp_dir().join(format!("botd-system-{name}-{}", std::process::id())));
        }
    }
}
