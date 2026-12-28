//! Whether the machine has room for one more task: memory and pressure from /proc, the memory each
//! run uses, and, with SHARE_DIR, what the other botd on this machine run (ADR 0018). It only
//! decides starts: nothing running is ever stopped.

use crate::db::now;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// What one run is expected to grow to. Measured: a session 0.28 GiB, with a light browser 0.57.
pub const WEIGHT: u64 = 768 << 20;
/// Memory left free for everything else.
pub const MARGIN: u64 = 1536 << 20;
/// Above these percentages of stalled time (/proc/pressure, "some") only the kept place starts.
pub const MEM_PRESSURE: f64 = 10.0; // over 10 s
pub const CPU_PRESSURE: f64 = 50.0; // over 60 s
/// Another instance waits for its turn only while its numbers are this recent (ms).
const FRESH: i64 = 30_000;
/// How long to try for a lock: a stopped instance must not hold up this one.
const LOCK_WAIT: Duration = Duration::from_millis(50);
/// No extra places in a folder younger than this: longer than a round of the runner.
const SETTLE: Duration = Duration::from_secs(30);
/// The format in SHARE_DIR. Instances may run different versions: an unknown one means no room.
const VERSION: u32 = 1;

/// SHARE_DIR is set but something in it can't be read, written or locked, for /api/health.
pub static SHARE_DOWN: AtomicBool = AtomicBool::new(false);

/// What an instance runs, as the others see it. Numbers only: never a title, a text, or a path.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Work {
    /// Running tasks, without those another task waits for.
    pub tasks: u64,
    /// Bytes its runs may still take: `WEIGHT` each, less what they already use.
    pub committed: u64,
    /// A task of its waits for room.
    pub waiting: bool,
}

#[derive(Serialize, Deserialize)]
struct Shared {
    v: u32,
    at: i64,
    #[serde(flatten)]
    work: Work,
}

/// What one instance uses, for the System page of the admin's: `<port>.use`, a file of its own so that older
/// versions never read it. The admin's instance doesn't write one: the others don't see its Bots.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Shown {
    pub v: u32,
    pub at: i64,
    /// USER_NAME.
    pub name: Option<String>,
    pub tasks: u64,
    pub chats: u64,
    #[serde(flatten)]
    pub all: Took,
    pub bots: Vec<BotUse>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct BotUse {
    pub id: String,
    pub name: String,
    /// It has work running.
    pub busy: bool,
    /// Its browser included.
    #[serde(flatten)]
    pub all: Took,
    pub browser: Option<Took>,
}

/// Memory in bytes, without the files the system can drop from it, and the part of the machine's CPU, 0 to 1.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Took {
    pub mem: u64,
    pub cpu: f64,
}

impl Took {
    pub fn add(&mut self, o: Took) {
        self.mem = self.mem.saturating_add(o.mem);
        self.cpu += o.cpu;
    }

    pub fn less(self, o: Took) -> Took {
        Took { mem: self.mem.saturating_sub(o.mem), cpu: (self.cpu - o.cpu).max(0.0) }
    }

    /// Written by another instance: within what a machine can be.
    fn sane(&mut self, total: u64) {
        *self = Took { mem: self.mem.min(total), cpu: self.cpu.clamp(0.0, 1.0) };
    }
}

/// What the rule sees now, for the System page: the numbers `refusal` goes by, without taking a place.
pub struct Room {
    /// The other living instances, by port. None: they can't be read, so nothing beyond the kept place starts.
    pub others: Option<Vec<(String, Work)>>,
    /// How many more tasks would start now.
    pub places: u64,
    /// Why no more than the kept place: "memory", "cpu", "turn", or "first" while that place is free.
    pub why: Option<&'static str>,
    /// Whose turn it is.
    pub turn: Option<String>,
    pub available: Option<u64>,
    /// Of all the instances.
    pub committed: u64,
    /// The instances a place is kept for.
    pub kept: Vec<String>,
}

/// Percentages of stalled time; None where the kernel doesn't say.
pub struct Pressure {
    pub memory: Option<f64>,
    pub cpu: Option<f64>,
    /// Everything stalled for memory, not only something.
    pub full: Option<f64>,
}

struct Reading {
    available: Option<u64>,
    memory: f64,
    cpu: f64,
}

pub struct Load {
    /// Where meminfo and pressure/ are: /proc, or a folder of the tests.
    proc: PathBuf,
    share: Option<PathBuf>,
    /// This instance's files in SHARE_DIR. Its port: unique on a machine.
    name: String,
    /// Our `<name>.lock`, locked as long as botd lives: the kernel lets it go when it dies.
    seat: Mutex<Seat>,
    /// Its user may see what everyone on the machine uses: SHARE_ADMIN, or nobody else is there.
    pub admin: bool,
}

#[derive(Default)]
enum Seat {
    /// No SHARE_DIR, or one that can't be used.
    #[default]
    Alone,
    /// The folder works but a lock in it was taken: others are there, and we don't see them yet.
    Busy,
    In(File),
}

impl Load {
    pub fn new(proc: PathBuf, share: Option<PathBuf>, name: String) -> Load {
        Load { proc, admin: share.is_none(), share, name, seat: Mutex::default() }
    }

    /// Takes our place in SHARE_DIR, or takes it again if the folder was made anew, saying at once what
    /// this instance runs: under the runner's state lock, like `publish`. If the folder can't be used
    /// this instance only looks at itself, and /api/health says so.
    pub fn join(&self, mine: &Work) {
        let Some(dir) = &self.share else { return };
        let mut seat = self.seat();
        let path = dir.join(format!("{}.lock", self.name));
        let ours = |f: &File| Some(f.metadata().ok()?.ino() == fs::metadata(&path).ok()?.ino());
        if matches!(&*seat, Seat::In(f) if ours(f) == Some(true)) {
            return;
        }
        *seat = Seat::Alone; // lets go of a file that is no longer in the folder
        report(self.sit(dir, &path, mine).map(|f| *seat = Seat::In(f)).inspect_err(|e| {
            if e.kind() == io::ErrorKind::WouldBlock {
                *seat = Seat::Busy;
            }
        }));
    }

    /// Under admission.lock: nobody sees us in the folder before our numbers are there.
    fn sit(&self, dir: &Path, path: &Path, mine: &Work) -> io::Result<File> {
        fs::read_dir(dir)?;
        let busy = || io::Error::new(io::ErrorKind::WouldBlock, "a lock in it is busy");
        let lock = lock_file(&dir.join("admission.lock"))?;
        if !within(|| lock.try_lock().is_ok()) {
            return Err(busy());
        }
        let r = lock_file(path).and_then(|f| if within(|| f.try_lock().is_ok()) { self.write(dir, mine).map(|_| f) } else { Err(busy()) });
        let _ = lock.unlock();
        r
    }

    fn seat(&self) -> std::sync::MutexGuard<'_, Seat> {
        self.seat.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Why one more task can't start now ("memory", "cpu", "turn"), or None: it can, and the others
    /// already see it counted. The first task of an instance always starts, and needs no lock: the
    /// others keep a place for it. Call it, and `publish`, under the runner's state lock.
    pub fn refusal(&self, mine: &Work) -> Option<&'static str> {
        if mine.tasks == 0 {
            return None;
        }
        let seat = self.seat();
        let dir = match (&*seat, &self.share) {
            (Seat::In(_), Some(dir)) => dir,
            (Seat::Busy, _) => return Some("memory"),
            _ => return decide(mine, &[], &self.reading()),
        };
        let Ok(lock) = lock_file(&dir.join("admission.lock")) else { return Some("memory") };
        if !within(|| lock.try_lock().is_ok()) {
            return Some("memory"); // can't tell what is free: the next round tries again
        }
        let why = match self.others(dir).filter(|_| !anew(&lock)) {
            Some(others) => decide(mine, &others, &self.reading()),
            None => Some("memory"),
        };
        let with_it = Work { tasks: mine.tasks + 1, committed: mine.committed + WEIGHT, waiting: mine.waiting };
        let why = why.or_else(|| self.write(dir, &with_it).is_err().then_some("memory")); // they wouldn't count it
        let _ = lock.unlock(); // not only closed: a child being started may hold a copy for a moment
        why
    }

    /// Tells the other instances what this one runs now.
    pub fn publish(&self, mine: &Work) {
        let seat = self.seat();
        if let (Seat::In(_), Some(dir)) = (&*seat, &self.share) {
            let seen = || self.others(dir).map(|_| ()).ok_or(io::Error::other("another instance's file can't be read"));
            report(self.write(dir, mine).and_then(|_| lock_file(&dir.join("admission.lock"))).and_then(|_| seen()));
        }
    }

    /// What `refusal` would say, for as many tasks as would start, one after the other.
    pub fn room(&self, mine: &Work) -> Room {
        let seat = self.seat();
        let others = match (&*seat, &self.share) {
            (Seat::In(_), Some(dir)) => self.living(dir).filter(|_| open(&dir.join("admission.lock")).is_ok_and(|l| !anew(&l))),
            (Seat::Busy, _) => None,
            _ => Some(Vec::new()),
        };
        drop(seat);
        let r = self.reading();
        let works: Vec<_> = others.iter().flatten().map(|(_, at, w)| (*at, w.clone())).collect();
        let ask = |n: u64| {
            let with = Work { tasks: mine.tasks + n, committed: mine.committed + n * WEIGHT, waiting: mine.waiting };
            if others.is_none() { Some("memory") } else { decide(&with, &works, &r) }
        };
        let (free, why) = ((0..99).take_while(|n| ask(*n).is_none()).count() as u64, ask(0));
        let first = mine.tasks == 0;
        let named = |f: &dyn Fn(i64, &Work) -> bool| others.iter().flatten().filter(|(_, at, w)| f(*at, w)).map(|(n, ..)| n.clone()).collect::<Vec<_>>();
        Room {
            places: if first { free.max(1) } else { free },
            turn: named(&|at, w| before(mine, at, w)).into_iter().next().filter(|_| why == Some("turn")),
            why: if first && why.is_some() { Some("first") } else { why },
            available: r.available,
            committed: works.iter().fold(mine.committed, |sum, (_, w)| sum.saturating_add(w.committed)),
            kept: named(&|_, w| w.tasks == 0),
            others: others.map(|l| l.into_iter().map(|(n, _, w)| (n, w)).collect()),
        }
    }

    /// Why not even the first task has room here, by this machine's numbers alone: `refusal` always lets that one start.
    pub fn tight(&self, mine: &Work) -> Option<&'static str> {
        decide(mine, &[], &self.reading())
    }

    /// (available, total) bytes of the machine.
    pub fn mem(&self) -> Option<(u64, u64)> {
        crate::health::meminfo(&fs::read_to_string(self.proc.join("meminfo")).ok()?)
    }

    pub fn pressure(&self) -> Pressure {
        let read = |f: &str| fs::read_to_string(self.proc.join("pressure").join(f)).unwrap_or_default();
        let mem = read("memory");
        Pressure { memory: stalled(&mem, "some ", "avg10="), cpu: stalled(&read("cpu"), "some ", "avg60="), full: stalled(&mem, "full ", "avg10=") }
    }

    /// Shows the admin's instance what this one uses.
    pub fn show(&self, mut mine: Shown) {
        let seat = self.seat();
        if let (Seat::In(_), Some(dir)) = (&*seat, &self.share) {
            let file = format!("{}.use", self.name);
            if self.admin {
                let _ = fs::remove_file(dir.join(file)); // from before it was the admin's
            } else {
                mine.v = VERSION;
                let _ = serde_json::to_vec(&mine).map_err(io::Error::other).and_then(|t| self.put(dir, &file, &t)); // `publish` reports a broken folder
            }
        }
    }

    /// What this living instance showed in the last minute, `total` being the machine's memory. None: an older
    /// version, or nothing that makes sense.
    pub fn shown(&self, name: &str, total: u64) -> Option<Shown> {
        let mut text = String::new();
        open(&self.share.as_ref()?.join(format!("{name}.use"))).ok()?.take(64 << 10).read_to_string(&mut text).ok()?;
        let mut s: Shown = serde_json::from_str(&text).ok()?;
        if s.v != VERSION || (now() - s.at).abs() > 60_000 {
            return None;
        }
        let cut = |t: &mut String| *t = t.chars().filter(|c| !c.is_control()).take(60).collect();
        s.name.iter_mut().for_each(cut);
        s.name = s.name.filter(|n| !n.trim().is_empty());
        s.all.sane(total);
        s.bots.truncate(100);
        for b in &mut s.bots {
            cut(&mut b.id);
            cut(&mut b.name);
            b.all.sane(total);
            b.browser.iter_mut().for_each(|t| t.sane(total));
        }
        Some(s)
    }

    fn write(&self, dir: &Path, work: &Work) -> io::Result<()> {
        self.put(dir, &format!("{}.json", self.name), &serde_json::to_vec(&Shared { v: VERSION, at: now(), work: work.clone() })?)
    }

    fn put(&self, dir: &Path, name: &str, text: &[u8]) -> io::Result<()> {
        let tmp = dir.join(format!("{}.tmp", self.name));
        let mut f = OpenOptions::new().write(true).create(true).truncate(true).mode(0o640).custom_flags(libc::O_NOFOLLOW).open(&tmp)?;
        f.set_permissions(fs::Permissions::from_mode(0o640))?; // whatever the umask: the group reads it
        f.write_all(text)?;
        fs::rename(&tmp, dir.join(name))
    }

    /// What the other living instances run, and when they said so. None if one can't be read.
    fn others(&self, dir: &Path) -> Option<Vec<(i64, Work)>> {
        Some(self.living(dir)?.into_iter().map(|(_, at, w)| (at, w)).collect())
    }

    /// The same, with their names.
    fn living(&self, dir: &Path) -> Option<Vec<(String, i64, Work)>> {
        let mut out = Vec::new();
        for e in fs::read_dir(dir).ok()? {
            let path = e.ok()?.path();
            let name = path.file_stem()?.to_str()?;
            if path.extension().is_none_or(|x| x != "lock") || name == "admission" || name == self.name {
                continue;
            }
            let lock = open(&path).ok()?;
            if lock.try_lock_shared().is_ok() {
                let _ = lock.unlock();
                continue; // nobody holds it: that botd is gone
            }
            let mut text = String::new();
            open(&path.with_extension("json")).ok()?.take(4096).read_to_string(&mut text).ok()?;
            let s: Shared = serde_json::from_str(&text).ok()?;
            if s.v != VERSION {
                return None;
            }
            out.push((name.to_string(), s.at, s.work));
        }
        Some(out)
    }

    fn reading(&self) -> Reading {
        // A kernel without pressure numbers: memory alone decides.
        let p = self.pressure();
        Reading { available: self.mem().map(|m| m.0), memory: p.memory.unwrap_or(0.0), cpu: p.cpu.unwrap_or(0.0) }
    }
}

/// For /api/health: a warning from the first failure until something works again.
fn report(r: io::Result<()>) {
    let was = SHARE_DOWN.swap(r.is_err(), Ordering::Relaxed);
    if let (Err(e), false) = (r, was) {
        eprintln!("load: SHARE_DIR doesn't work, so places aren't shared: {e}");
    }
}

/// A folder made anew: those that ran before it are back only at their next round. `lock`: its admission.lock.
fn anew(lock: &File) -> bool {
    lock.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|d| d < SETTLE))
}

/// This other instance, which said so at `at`, waits and runs fewer tasks: the next place is its.
fn before(mine: &Work, at: i64, o: &Work) -> bool {
    o.waiting && o.tasks < mine.tasks && (now() - at).abs() < FRESH
}

/// The rule, for an instance that already runs a task.
fn decide(mine: &Work, others: &[(i64, Work)], r: &Reading) -> Option<&'static str> {
    let kept = others.iter().filter(|(_, o)| o.tasks == 0).count() as u64;
    let need = others.iter().fold(mine.committed, |sum, (_, o)| sum.saturating_add(o.committed)).saturating_add(MARGIN + WEIGHT * (1 + kept));
    if r.memory >= MEM_PRESSURE || r.available.is_none_or(|a| a < need) {
        return Some("memory");
    }
    if r.cpu >= CPU_PRESSURE {
        return Some("cpu");
    }
    // Else the instance with the longer queue would take every place that frees up.
    others.iter().any(|(at, o)| before(mine, *at, o)).then_some("turn")
}

/// A field of a line ("some ", "full ") of a /proc/pressure file.
fn stalled(text: &str, line: &str, key: &str) -> Option<f64> {
    text.lines().find_map(|l| l.strip_prefix(line))?.split(' ').find_map(|p| p.strip_prefix(key)?.parse().ok())
}

fn open(path: &Path) -> io::Result<File> {
    OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)
}

/// Opened for reading, which is enough to lock it, and created only when missing: in a sticky
/// folder the kernel refuses O_CREAT on a file of another user (fs.protected_regular).
fn lock_file(path: &Path) -> io::Result<File> {
    match open(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        r => return r,
    }
    match OpenOptions::new().write(true).create_new(true).mode(0o640).open(path) {
        Ok(f) => {
            f.set_permissions(fs::Permissions::from_mode(0o640))?;
            Ok(f)
        }
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => open(path), // another instance was first
        Err(e) => Err(e),
    }
}

fn within(mut take: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + LOCK_WAIT;
    loop {
        if take() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// A run at work.
pub struct Run {
    pub id: i64,
    pub bot: String,
    /// It holds its Bot's screen.
    pub screen: bool,
}

/// What the processes of this botd use.
#[derive(Default)]
pub struct Scan {
    /// The memory of each run (PSS), for the rule.
    pub runs: HashMap<i64, u64>,
    /// Each Bot, also without a run, and the part of it that is its browser.
    pub bots: HashMap<String, (Took, Option<Took>)>,
    /// All of them, botd too.
    pub all: Took,
}

/// CPU ticks of each process (id, start) at the last look. None before the first.
pub type Ticks = Option<HashMap<(u32, u64), u64>>;

/// Looks at every process: whose it is, by the BOT_ID and BOT_RUN it inherited, also when it left its
/// parent. One without them (Chromium clears its own) counts with its parent; what outlived its run, and
/// the Bot's screen (`screens`: process, Bot), with the Bot's run that uses the screen. `cpu` is in ticks
/// since the last look. shortcut: a process that started and ended between two looks isn't seen, only its
/// service's total has it. Reads all of /proc: call it off the async threads.
pub fn scan(api: &str, runs: &[Run], screens: &[(u32, String)], ticks: &mut Ticks) -> Scan {
    let mut out = Scan::default();
    let mut procs = HashMap::new();
    let mut owner: HashMap<u32, (Option<String>, Option<i64>)> = HashMap::from([(std::process::id(), (None, None))]);
    let of = |bot: String, run: Option<i64>| {
        let run = runs.iter().find(|r| r.bot == bot && Some(r.id) == run).or_else(|| runs.iter().find(|r| r.bot == bot && r.screen));
        let id = run.map(|r| r.id);
        (Some(bot), id)
    };
    for pid in fs::read_dir("/proc").into_iter().flatten().flatten().filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok()) {
        let Some(p) = fs::read_to_string(format!("/proc/{pid}/stat")).ok().and_then(|s| Stat::of(&s)) else { continue };
        procs.insert(pid, p);
        let env = fs::read(format!("/proc/{pid}/environ")).unwrap_or_default(); // not ours: unreadable
        if let Some((bot, run)) = tags(&env, api) {
            owner.insert(pid, of(bot, run));
        }
    }
    for (pid, bot) in screens {
        owner.insert(*pid, of(bot.clone(), None));
    }
    let mut seen = HashMap::new();
    for (pid, p) in &procs {
        let mut at = *pid;
        // Up to the nearest process that says whose it is. The bound: a pid used again could close a loop.
        for _ in 0..64 {
            if let Some((bot, run)) = owner.get(&at) {
                let key = (*pid, p.start);
                let new = ticks.as_ref().map_or(0, |t| p.ticks.saturating_sub(t.get(&key).copied().unwrap_or(0)));
                seen.insert(key, p.ticks);
                let (pss, own) = memory(*pid);
                let took = Took { mem: own, cpu: new as f64 };
                out.all.add(took);
                if let Some(id) = run {
                    *out.runs.entry(*id).or_default() += pss;
                }
                if let Some(bot) = bot {
                    let b = out.bots.entry(bot.clone()).or_default();
                    b.0.add(took);
                    if p.browser {
                        b.1.get_or_insert_default().add(took);
                    }
                }
                break;
            }
            match procs.get(&at) {
                Some(up) => at = up.parent,
                None => break,
            }
        }
    }
    *ticks = Some(seen);
    out
}

/// From /proc/<pid>/stat.
struct Stat {
    parent: u32,
    /// CPU used since it started.
    ticks: u64,
    start: u64,
    browser: bool,
}

impl Stat {
    fn of(stat: &str) -> Option<Stat> {
        // The name in the brackets may hold anything, also ")".
        let (head, rest) = stat.rsplit_once(") ")?;
        let name = head.split_once('(')?.1;
        let f: Vec<&str> = rest.split(' ').collect();
        let n = |i: usize| f.get(i)?.parse::<u64>().ok();
        let browser = ["chrom", "headless_shell", "agent-browser"].iter().any(|b| name.starts_with(b));
        Some(Stat { parent: n(1)? as u32, ticks: n(11)? + n(12)?, start: n(19)?, browser })
    }
}

/// (Bot, run) of a process started by this botd: run ids of two instances may be the same.
fn tags(env: &[u8], api: &str) -> Option<(String, Option<i64>)> {
    let get = |key: &str| env.split(|b| *b == 0).find_map(|v| std::str::from_utf8(v.strip_prefix(key.as_bytes())?).ok());
    (get("BOT_API=")? == api).then_some(())?;
    Some((get("BOT_ID=")?.into(), get("BOT_RUN=").and_then(|r| r.parse().ok())))
}

/// A process's share of memory (PSS: the resident size would count shared pages once per process), and the
/// part of it that isn't files, which the system can drop. Without them (Chromium's sandboxed processes):
/// the resident pages that aren't shared, for both.
fn memory(pid: u32) -> (u64, u64) {
    let text = fs::read_to_string(format!("/proc/{pid}/smaps_rollup")).unwrap_or_default();
    let kb = |key: &str| text.lines().find_map(|l| l.strip_prefix(key)?.trim().strip_suffix(" kB")?.parse::<u64>().ok());
    if let Some(pss) = kb("Pss:") {
        return (pss * 1024, (kb("Pss_Anon:").unwrap_or(pss) + kb("Pss_Shmem:").unwrap_or(0)) * 1024);
    }
    let t = fs::read_to_string(format!("/proc/{pid}/statm")).unwrap_or_default();
    let mut n = t.split(' ').skip(1).filter_map(|v| v.parse::<u64>().ok());
    let (resident, shared) = (n.next().unwrap_or(0), n.next().unwrap_or(0));
    // SAFETY: reads a constant of the system.
    let own = resident.saturating_sub(shared) * unsafe { libc::sysconf(libc::_SC_PAGESIZE) }.max(0) as u64;
    (own, own)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: f64 = (1u64 << 30) as f64;

    fn room(gib: f64) -> Reading {
        Reading { available: Some((gib * GIB) as u64), memory: 0.0, cpu: 0.0 }
    }

    fn work(tasks: u64, waiting: bool) -> Work {
        Work { tasks, committed: tasks * WEIGHT, waiting }
    }

    /// How many tasks an instance reaches, starting from its kept place, with memory that stays the same.
    fn seats(r: &Reading, others: &[(i64, Work)]) -> u64 {
        (1..100).find(|n| decide(&work(*n, false), others, r).is_some()).unwrap()
    }

    #[test]
    fn the_places_follow_the_memory() {
        assert_eq!(seats(&room(7.1), &[]), 7);
        assert_eq!(seats(&room(7.1), &[(now(), work(0, false))]), 6, "one kept for the other");
        assert_eq!(seats(&room(7.1), &[(now(), work(3, false))]), 4, "7 in all");
        assert_eq!(seats(&room(2.0), &[]), 1);
        assert_eq!(decide(&work(1, false), &[], &Reading { available: None, ..room(0.0) }), Some("memory"));
        // A run that already uses its weight is in the available memory, not counted again.
        assert_eq!(decide(&Work { tasks: 9, committed: 0, waiting: false }, &[], &room(2.3)), None);
        // Numbers made up by another instance can't overflow.
        assert_eq!(decide(&work(1, false), &[(now(), Work { tasks: 1, committed: u64::MAX, waiting: false })], &room(7.0)), Some("memory"));
    }

    #[test]
    fn pressure_and_turns_hold_a_start() {
        let one = work(1, false);
        assert_eq!(decide(&one, &[], &Reading { memory: 9.9, cpu: 49.9, ..room(9.0) }), None);
        assert_eq!(decide(&one, &[], &Reading { memory: 10.0, ..room(9.0) }), Some("memory"));
        assert_eq!(decide(&one, &[], &Reading { cpu: 50.0, ..room(9.0) }), Some("cpu"));
        let turn = |mine, at, other| decide(&work(mine, true), &[(at, other)], &room(90.0));
        assert_eq!(turn(3, now(), work(2, true)), Some("turn"));
        assert_eq!(turn(2, now(), work(2, true)), None, "as many: whoever comes first");
        assert_eq!(turn(3, now(), work(2, false)), None, "it doesn't wait");
        assert_eq!(turn(3, now() - FRESH, work(2, true)), None, "it stopped saying so");
    }

    #[test]
    fn the_page_says_what_the_rule_does() {
        let dir = std::env::temp_dir().join(format!("botd-load-room-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (share, proc) = (dir.join("share"), dir.join("proc"));
        fs::create_dir_all(&share).unwrap();
        fs::create_dir_all(proc.join("pressure")).unwrap();
        settled(&share);
        let set = |gib: f64, cpu: f64| {
            fs::write(proc.join("meminfo"), format!("MemTotal: 99999999 kB\nMemAvailable: {} kB\n", (gib * GIB / 1024.0) as u64)).unwrap();
            fs::write(proc.join("pressure/cpu"), format!("some avg10=0 avg60={cpu} avg300=0 total=0\n")).unwrap();
        };
        let load = |name: &str| Load::new(proc.clone(), Some(share.clone()), name.into());
        let (a, b) = (load("1"), load("2"));
        a.join(&Work::default());
        // As many as start one after the other, by the rule itself.
        let same = |mine: Work| {
            let (room, mut w) = (a.room(&mine), mine);
            let mut n = 0;
            while a.refusal(&w).is_none() {
                (w, n) = (Work { tasks: w.tasks + 1, committed: w.committed + WEIGHT, ..w }, n + 1);
            }
            assert_eq!(room.places, n, "{room:?}", room = (room.places, room.why));
            room
        };
        set(7.1, 0.0);
        assert_eq!(same(work(3, false)).places, 4);
        b.join(&Work::default());
        let r = same(work(1, false));
        assert_eq!((r.places, r.why, r.kept, r.committed), (5, None, vec!["2".to_string()], WEIGHT));
        b.publish(&work(2, true));
        let r = same(work(3, true));
        assert_eq!((r.places, r.why, r.turn.as_deref(), r.committed), (0, Some("turn"), Some("2"), 5 * WEIGHT));
        assert_eq!(same(work(2, false)).places, 1, "then it's the other's turn");
        set(1.0, 0.0);
        assert_eq!(same(work(1, false)).why, Some("memory"));
        let r = same(work(0, false));
        assert_eq!((r.places, r.why), (1, Some("first")));
        set(50.0, 60.0);
        assert_eq!(same(work(1, false)).why, Some("cpu"));
        fs::write(share.join("2.json"), "{").unwrap();
        assert!(same(work(1, false)).others.is_none());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_the_admin_reads_what_the_others_use() {
        let share = std::env::temp_dir().join(format!("botd-load-use-{}", std::process::id()));
        let _ = fs::remove_dir_all(&share);
        fs::create_dir_all(&share).unwrap();
        let load = |name: &str| Load::new("/proc".into(), Some(share.clone()), name.into());
        let (mut a, b) = (load("1"), load("2"));
        assert!(!a.admin && Load::new("/proc".into(), None, "1".into()).admin);
        a.join(&Work::default());
        b.join(&Work::default());
        let took = |mem| Took { mem, cpu: 0.5 };
        let bot = BotUse { id: "x".into(), name: "Zoe\n".into(), busy: true, all: took(9_000), browser: Some(Took { mem: 1, cpu: 7.0 }) };
        let mine = Shown { at: now(), name: Some("Anna".into()), tasks: 1, all: took(500), bots: vec![bot; 150], ..Shown::default() };
        a.show(mine.clone());
        assert!(share.join("1.use").exists());
        a.admin = true;
        a.show(mine.clone());
        assert!(!share.join("1.use").exists(), "the others don't see the admin's Bots");
        b.show(mine.clone());
        let seen = a.shown("2", 1_000).unwrap();
        assert_eq!((seen.name.as_deref(), seen.all.mem, seen.bots.len()), (Some("Anna"), 500, 100));
        assert_eq!((seen.bots[0].name.as_str(), seen.bots[0].all.mem, seen.bots[0].browser.unwrap().cpu), ("Zoe", 1_000, 1.0), "within reason");
        b.show(Shown { at: now() - 61_000, ..mine });
        assert!(a.shown("2", 1_000).is_none() && a.shown("3", 1_000).is_none(), "old, or never written");
        fs::remove_dir_all(&share).unwrap();
    }

    #[test]
    fn proc_files_are_read() {
        let t = "some avg10=1.50 avg60=22.25 avg300=0.16 total=71378802\nfull avg10=9.00 avg60=9.00 avg300=0.00 total=0\n";
        assert_eq!((stalled(t, "some ", "avg10="), stalled(t, "full ", "avg60="), stalled("", "some ", "avg10=")), (Some(1.5), Some(9.0), None));
        let s = Stat::of("42 (a) b (c)) S 7 42 42 0 -1 4194560 1 2 3 4 30 12 1 1 20 0 1 0 5555 1 1").unwrap();
        assert_eq!((s.parent, s.ticks, s.start, s.browser), (7, 42, 5555, false));
        assert!(Stat::of("42 (chromium) S 7 42 42 0 -1 4194560 1 2 3 4 30 12 1 1 20 0 1 0 5555 1 1").unwrap().browser);
        let env = b"PATH=/bin\0BOT_ID=ann\0BOT_RUN=5\0BOT_API=http://127.0.0.1:1\0";
        assert_eq!(tags(env, "http://127.0.0.1:1"), Some(("ann".into(), Some(5))));
        assert_eq!(tags(env, "http://127.0.0.1:2"), None, "another instance's");
    }

    #[test]
    fn memory_goes_to_the_run_that_started_it() {
        use std::process::{Command, Stdio};
        let api = format!("test-{}", std::process::id());
        // A child that cleared its environment, like Chromium, and one that outlived the run it came from.
        let start = |run: &str, sh: &str| {
            let mut c = Command::new("sh");
            c.args(["-c", sh]).envs([("BOT_API", api.as_str()), ("BOT_ID", "ann"), ("BOT_RUN", run)]).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap()
        };
        let mut kids = [start("1", "env -i sh -c 'echo up; read x'; :"), start("9", "echo up; read x")];
        for k in &mut kids {
            k.stdout.as_mut().unwrap().read_exact(&mut [0; 3]).unwrap();
        }
        let runs = |screen| [Run { id: 1, bot: "ann".into(), screen: false }, Run { id: 2, bot: "ann".into(), screen }, Run { id: 3, bot: "ben".into(), screen: true }];
        let look = |runs: &[Run]| scan(&api, runs, &[], &mut None);
        let (alone, with, none) = (look(&runs(false)).runs, look(&runs(true)).runs, look(&[]));
        let own = memory(kids[0].id()).0;
        for k in &mut kids {
            drop(k.stdin.take());
            k.wait().unwrap();
        }
        assert!(own > 0 && alone[&1] > own, "with its child: {alone:?}");
        assert_eq!(alone.len(), 1, "nobody to give the leftover to");
        assert!(with[&2] > 0 && with.len() == 2, "to the run with the screen: {with:?}");
        // Without a run they still are their Bot's (AC16), for the System page.
        assert!(none.runs.is_empty() && none.bots.len() == 1, "{:?}", none.bots);
        assert!(none.bots["ann"].0.mem > 0 && none.bots["ann"].1.is_none() && none.all.mem > none.bots["ann"].0.mem, "botd's own too");
    }

    /// As if the folder had been there for a while.
    fn settled(share: &Path) {
        File::create(share.join("admission.lock")).unwrap().set_modified(std::time::SystemTime::now() - SETTLE).unwrap();
    }

    #[test]
    fn a_folder_made_anew_never_shows_running_work_as_none() {
        let dir = std::env::temp_dir().join(format!("botd-load-anew-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (share, proc) = (dir.join("share"), dir.join("proc"));
        fs::create_dir_all(&proc).unwrap();
        fs::write(proc.join("meminfo"), "MemTotal: 99999999 kB\nMemAvailable: 7444889 kB\n").unwrap(); // 7.1 GiB
        let load = |name: &str| Load::new(proc.clone(), Some(share.clone()), name.into());
        let (a, b) = (load("1"), load("2"));
        fs::create_dir(&share).unwrap();
        settled(&share);
        a.join(&Work::default());
        b.join(&Work::default());
        fs::remove_dir_all(&share).unwrap();
        fs::create_dir(&share).unwrap();
        // Before the other is back, and with nobody there to see: not free, just new.
        assert_eq!(b.refusal(&work(2, false)), Some("memory"), "not back itself");
        b.join(&work(2, false));
        assert_eq!(b.refusal(&work(2, false)), Some("memory"), "the other isn't back");
        settled(&share);
        a.join(&work(5, false));
        assert_eq!(b.others(&share).unwrap()[0].1, work(5, false), "with its numbers from the first moment");
        assert_eq!(b.refusal(&work(2, false)), Some("memory"), "7 of 7");

        // The lock is taken while one comes back: it neither shows up nor believes to be alone.
        let c = load("3");
        let lock = lock_file(&share.join("admission.lock")).unwrap();
        lock.lock().unwrap();
        c.join(&work(1, false));
        assert!(!share.join("3.lock").exists());
        assert_eq!((c.refusal(&work(1, false)), c.refusal(&work(0, false))), (Some("memory"), None));
        lock.unlock().unwrap();
        c.join(&work(1, false));
        assert_eq!(b.others(&share).unwrap().len(), 2);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn instances_see_each_other_in_the_folder() {
        let dir = std::env::temp_dir().join(format!("botd-load-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (share, proc) = (dir.join("share"), dir.join("proc"));
        fs::create_dir_all(&share).unwrap();
        fs::create_dir_all(&proc).unwrap();
        fs::write(proc.join("meminfo"), format!("MemTotal: 99999999 kB\nMemAvailable: {} kB\n", (7.1 * GIB / 1024.0) as u64)).unwrap();
        let load = |name: &str| Load::new(proc.clone(), Some(share.clone()), name.into());
        let (a, b) = (load("1"), load("2"));
        settled(&share);
        a.join(&Work::default());
        b.join(&Work::default());
        b.publish(&work(5, false));
        assert_eq!(a.refusal(&work(1, true)), None, "6 of 7");
        assert_eq!(b.others(&share).unwrap()[0].1, work(2, true), "counted before it starts");
        assert_eq!(b.refusal(&work(5, false)), Some("memory"), "7 of 7");
        assert_eq!(b.refusal(&work(0, false)), None, "its own place");

        // Held by an instance that is stopped: only the kept place, and no long wait.
        let lock = lock_file(&share.join("admission.lock")).unwrap();
        lock.lock().unwrap();
        let t = Instant::now();
        assert_eq!((a.refusal(&work(1, false)), a.refusal(&work(0, false))), (Some("memory"), None));
        assert!(t.elapsed() < Duration::from_secs(1));
        lock.unlock().unwrap();

        // An unknown version, or a file that makes no sense: no room beyond the kept place.
        b.publish(&work(1, false));
        assert_eq!(a.refusal(&work(1, false)), None);
        for text in [r#"{"v":2,"at":0,"tasks":1,"committed":0,"waiting":false}"#, "{", ""] {
            fs::write(share.join("2.json"), text).unwrap();
            assert_eq!(a.refusal(&work(1, false)), Some("memory"), "{text}");
        }
        // Its botd is gone: its numbers don't count any more. Unlocked first: a child another test is starting may hold a copy.
        if let Seat::In(lock) = &*b.seat() {
            lock.unlock().unwrap();
        }
        drop(b);
        assert_eq!(a.refusal(&work(1, false)), None);
        fs::remove_dir_all(&dir).unwrap();
    }
}
