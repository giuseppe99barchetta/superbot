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
const MARGIN: u64 = 1536 << 20;
/// Above these percentages of stalled time (/proc/pressure, "some") only the kept place starts.
const MEM_PRESSURE: f64 = 10.0; // over 10 s
const CPU_PRESSURE: f64 = 50.0; // over 60 s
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
        Load { proc, share, name, seat: Mutex::default() }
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
        // A folder made anew: those that ran before it are back only at their next round.
        let new = lock.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|d| d < SETTLE));
        let why = match self.others(dir).filter(|_| !new) {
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

    fn write(&self, dir: &Path, work: &Work) -> io::Result<()> {
        let tmp = dir.join(format!("{}.tmp", self.name));
        let mut f = OpenOptions::new().write(true).create(true).truncate(true).mode(0o640).custom_flags(libc::O_NOFOLLOW).open(&tmp)?;
        f.set_permissions(fs::Permissions::from_mode(0o640))?; // whatever the umask: the group reads it
        f.write_all(&serde_json::to_vec(&Shared { v: VERSION, at: now(), work: work.clone() })?)?;
        fs::rename(&tmp, dir.join(format!("{}.json", self.name)))
    }

    /// What the other living instances run, and when they said so. None if one can't be read.
    fn others(&self, dir: &Path) -> Option<Vec<(i64, Work)>> {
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
            out.push((s.at, s.work));
        }
        Some(out)
    }

    fn reading(&self) -> Reading {
        let read = |f: &str| fs::read_to_string(self.proc.join(f)).unwrap_or_default();
        // A kernel without pressure numbers: memory alone decides.
        let some = |f: &str, key: &str| pressure(&read(f), key).unwrap_or(0.0);
        Reading {
            available: crate::health::meminfo(&read("meminfo")).map(|m| m.0),
            memory: some("pressure/memory", "avg10="),
            cpu: some("pressure/cpu", "avg60="),
        }
    }
}

/// For /api/health: a warning from the first failure until something works again.
fn report(r: io::Result<()>) {
    let was = SHARE_DOWN.swap(r.is_err(), Ordering::Relaxed);
    if let (Err(e), false) = (r, was) {
        eprintln!("load: SHARE_DIR doesn't work, so places aren't shared: {e}");
    }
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
    let turn = others.iter().any(|(at, o)| o.waiting && o.tasks < mine.tasks && (now() - at).abs() < FRESH);
    turn.then_some("turn")
}

/// A field of the "some" line of a /proc/pressure file.
fn pressure(text: &str, key: &str) -> Option<f64> {
    text.lines().find_map(|l| l.strip_prefix("some "))?.split(' ').find_map(|p| p.strip_prefix(key)?.parse().ok())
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

/// The memory each run uses, in bytes, over all the processes it started: found by the BOT_RUN they
/// inherit, also when they left their parent. One without it (Chromium clears its own) counts with
/// its parent; what outlived its run, and the Bot's screen (`screens`: process, Bot), with the
/// Bot's run that uses the screen. Reads all of /proc: call it off the async threads.
pub fn used(api: &str, runs: &[Run], screens: &[(u32, String)]) -> HashMap<i64, u64> {
    let mut used = HashMap::new();
    if runs.is_empty() {
        return used;
    }
    let mut parent = HashMap::new();
    let mut owner: HashMap<u32, Option<i64>> = HashMap::new();
    let of = |bot: &str, run: Option<i64>| {
        let run = runs.iter().find(|r| r.bot == bot && Some(r.id) == run).or_else(|| runs.iter().find(|r| r.bot == bot && r.screen));
        run.map(|r| r.id)
    };
    for pid in fs::read_dir("/proc").into_iter().flatten().flatten().filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok()) {
        let Some(up) = fs::read_to_string(format!("/proc/{pid}/stat")).ok().and_then(|s| parent_of(&s)) else { continue };
        parent.insert(pid, up);
        let env = fs::read(format!("/proc/{pid}/environ")).unwrap_or_default(); // not ours: unreadable
        if let Some((bot, run)) = tags(&env, api) {
            owner.insert(pid, of(&bot, run));
        }
    }
    for (pid, bot) in screens {
        owner.insert(*pid, of(bot, None));
    }
    for pid in parent.keys() {
        let mut at = *pid;
        // Up to the nearest process that says whose it is. The bound: a pid used again could close a loop.
        for _ in 0..64 {
            if let Some(o) = owner.get(&at) {
                if let Some(id) = o {
                    *used.entry(*id).or_default() += memory(*pid);
                }
                break;
            }
            match parent.get(&at) {
                Some(up) => at = *up,
                None => break,
            }
        }
    }
    used
}

/// The parent in /proc/<pid>/stat. The name before it may hold anything, also ")".
fn parent_of(stat: &str) -> Option<u32> {
    stat.rsplit_once(") ")?.1.split(' ').nth(1)?.parse().ok()
}

/// (Bot, run) of a process started by this botd: run ids of two instances may be the same.
fn tags(env: &[u8], api: &str) -> Option<(String, Option<i64>)> {
    let get = |key: &str| env.split(|b| *b == 0).find_map(|v| std::str::from_utf8(v.strip_prefix(key.as_bytes())?).ok());
    (get("BOT_API=")? == api).then_some(())?;
    Some((get("BOT_ID=")?.into(), get("BOT_RUN=").and_then(|r| r.parse().ok())))
}

/// A process's share of memory (PSS): the resident size would count shared pages once per process.
/// Without it (Chromium's sandboxed processes): the resident pages that aren't shared.
fn memory(pid: u32) -> u64 {
    let pss = fs::read_to_string(format!("/proc/{pid}/smaps_rollup")).ok();
    let pss = pss.and_then(|t| t.lines().find_map(|l| l.strip_prefix("Pss:")?.trim().strip_suffix(" kB")?.parse::<u64>().ok()));
    pss.map(|kb| kb * 1024).unwrap_or_else(|| {
        let t = fs::read_to_string(format!("/proc/{pid}/statm")).unwrap_or_default();
        let mut n = t.split(' ').skip(1).filter_map(|v| v.parse::<u64>().ok());
        let (resident, shared) = (n.next().unwrap_or(0), n.next().unwrap_or(0));
        // SAFETY: reads a constant of the system.
        resident.saturating_sub(shared) * unsafe { libc::sysconf(libc::_SC_PAGESIZE) }.max(0) as u64
    })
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
    fn proc_files_are_read() {
        let t = "some avg10=1.50 avg60=22.25 avg300=0.16 total=71378802\nfull avg10=9.00 avg60=9.00 avg300=0.00 total=0\n";
        assert_eq!((pressure(t, "avg10="), pressure(t, "avg60="), pressure("", "avg10=")), (Some(1.5), Some(22.25), None));
        assert_eq!(parent_of("42 (a) b (c)) S 7 42 42 0"), Some(7));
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
        let (alone, with) = (used(&api, &runs(false), &[]), used(&api, &runs(true), &[]));
        let own = memory(kids[0].id());
        for k in &mut kids {
            drop(k.stdin.take());
            k.wait().unwrap();
        }
        assert!(own > 0 && alone[&1] > own, "with its child: {alone:?}");
        assert_eq!(alone.len(), 1, "nobody to give the leftover to");
        assert!(with[&2] > 0 && with.len() == 2, "to the run with the screen: {with:?}");
        assert!(used(&api, &[], &[]).is_empty());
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
        // Its botd is gone: its numbers don't count any more.
        drop(b);
        assert_eq!(a.refusal(&work(1, false)), None);
        fs::remove_dir_all(&dir).unwrap();
    }
}
