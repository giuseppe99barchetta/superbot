//! Each Bot's screen: a virtual display (Xvfb) with a window manager (Openbox) and
//! its own D-Bus session (agent-desktop reads apps through it), streamed to the web
//! app by voxl. Started on first use, stopped when idle. Off when Xvfb isn't installed.
//! A screen is a work surface, not a security boundary: every Bot runs as one user.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use crate::NoSecrets;
use std::process::Stdio;
use std::sync::{LazyLock, mpsc};
use std::time::{Duration, Instant};
use tokio::process::{Child, Command};
use tokio::sync::{Mutex, oneshot};

pub struct Screens {
    max: u16,
    idle: Duration,
    /// Display numbers are base+slot; voxl ports are 6800+base+slot (6901, 6902, ...).
    base: u16,
    size: String,
    run_dir: PathBuf,
    live: Mutex<HashMap<String, Screen>>,
}

struct Screen {
    slot: u16,
    token: String,
    used: Instant,
    procs: Vec<Child>,
}

/// What a Bot run and the web app need to reach a screen.
pub struct Info {
    pub display: String,
    pub bus: String,
    pub port: u16,
    pub token: String,
}

pub fn on_path(bin: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(bin).is_file()))
}

/// Starts a program that ends with botd, even one that crashes. The kernel sees to it when the *thread*
/// that started the program ends, and tokio's come and go: one thread that never does starts them all.
async fn spawn(cmd: &mut Command) -> std::io::Result<Child> {
    type Job = Box<dyn FnOnce() + Send>;
    static STARTER: LazyLock<mpsc::Sender<Job>> = LazyLock::new(|| {
        let (tx, jobs) = mpsc::channel::<Job>();
        std::thread::spawn(move || jobs.into_iter().for_each(|job| job()));
        tx
    });
    cmd.no_secrets().stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
    let botd = std::process::id() as i32;
    // SAFETY: only async-signal-safe calls between fork and exec.
    unsafe {
        cmd.pre_exec(move || match libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL as libc::c_long) {
            0 if libc::getppid() == botd => Ok(()),
            0 => Err(std::io::ErrorKind::Other.into()), // botd ended just before
            _ => Err(std::io::Error::last_os_error()),
        });
    }
    let mut cmd = std::mem::replace(cmd, Command::new(""));
    let (tx, child) = oneshot::channel();
    let runtime = tokio::runtime::Handle::current();
    let job = move || {
        let _in = runtime.enter();
        let _ = tx.send(cmd.spawn());
    };
    let _ = STARTER.send(Box::new(job)); // refused, it drops `tx`: the next line tells
    child.await.map_err(std::io::Error::other)?
}

/// The agent-browser session that belongs to a Bot.
pub fn browser_session(bot_id: &str) -> String {
    format!("bot-{bot_id}")
}

impl Screens {
    pub fn from_env(run_dir: PathBuf) -> Option<Screens> {
        let num = |k: &str, d: u64| crate::env(k, &d.to_string()).parse::<u64>().unwrap_or(d);
        if crate::env("SCREENS", "on") == "off" || !on_path("Xvfb") || !on_path("openbox") {
            return None;
        }
        std::fs::create_dir_all(&run_dir).ok()?;
        Some(Screens {
            // 0 = automatic: slots 1 to 9, so a second server with SCREEN_BASE 10 higher never shares one.
            max: match num("MAX_SCREENS", 0) {
                0 => 9,
                n => n.min(50) as u16,
            },
            idle: Duration::from_secs(60 * num("SCREEN_IDLE_MINUTES", 10)),
            base: num("SCREEN_BASE", 100).clamp(1, 1000) as u16,
            size: crate::env("SCREEN_SIZE", "1280x800"),
            run_dir,
            live: Mutex::default(),
        })
    }

    fn info(&self, s: &Screen) -> Info {
        let n = self.base + s.slot;
        Info {
            display: format!(":{n}"),
            bus: format!("unix:path={}", self.run_dir.join(format!("bus-{n}")).display()),
            port: 6800 + n,
            token: s.token.clone(),
        }
    }

    /// The Bot's screen, started if needed. When all are in use, the least recently
    /// used screen of a Bot that isn't working is stopped. None if none can be.
    pub async fn ensure(&self, bot_id: &str, busy: impl Fn(&str) -> bool) -> Option<Info> {
        let mut live = self.live.lock().await;
        if let Some(s) = live.get_mut(bot_id) {
            if s.procs.iter_mut().all(|c| matches!(c.try_wait(), Ok(None))) {
                s.used = Instant::now();
                return Some(self.info(s));
            }
            let s = live.remove(bot_id).unwrap(); // something crashed: start over
            stop(bot_id, s).await;
        }
        if live.len() >= self.max as usize {
            let victim = live.iter().filter(|(id, _)| !busy(id)).min_by_key(|(_, s)| s.used).map(|(id, _)| id.clone())?;
            let s = live.remove(&victim).unwrap();
            stop(&victim, s).await;
        }
        let slot = (1..=self.max).find(|n| live.values().all(|s| s.slot != *n))?;
        match self.start(slot).await {
            Ok(s) => {
                let info = self.info(&s);
                live.insert(bot_id.to_string(), s);
                Some(info)
            }
            Err(e) => {
                eprintln!("Screen {slot} failed to start: {e}");
                None
            }
        }
    }

    async fn start(&self, slot: u16) -> std::io::Result<Screen> {
        let token = crate::random_hex(16);
        let mut s = Screen { slot, token, used: Instant::now(), procs: Vec::new() };
        let Info { display, bus, port, .. } = self.info(&s);
        let n = self.base + slot;

        // Leftovers from a crash would stop Xvfb from starting.
        let sock = PathBuf::from(format!("/tmp/.X11-unix/X{n}"));
        let _ = std::fs::remove_file(format!("/tmp/.X{n}-lock"));
        let _ = std::fs::remove_file(&sock);
        s.procs.push(spawn(Command::new("Xvfb").args([&display, "-screen", "0", &format!("{}x24", self.size), "-nolisten", "tcp"])).await?);
        for _ in 0..50 {
            if sock.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        if !sock.exists() {
            return Err(std::io::Error::other("Xvfb didn't open its display"));
        }

        let bus_path = self.run_dir.join(format!("bus-{n}"));
        let _ = std::fs::remove_file(&bus_path);
        s.procs.push(spawn(Command::new("dbus-daemon").args(["--session", "--nofork", &format!("--address={bus}")])).await?);
        s.procs.push(spawn(Command::new("openbox").env("DISPLAY", &display).env("DBUS_SESSION_BUS_ADDRESS", &bus)).await?);
        if on_path("voxl") {
            // voxl's own token login guards the stream; the proxy in front adds HTTPS.
            s.procs.push(spawn(
                Command::new("voxl")
                    .args(["--addr", "127.0.0.1", "--port", &port.to_string(), "--allowed-hosts", "*"])
                    .args(["--audio-enabled", "false", "--file-transfers", "none", "--enable-clipboard", "true"])
                    .env("DISPLAY", &display)
                    .env("VOXL_PASSWORD", &s.token),
            ).await?);
        }
        Ok(s)
    }

    /// Each screen's own processes, with its Bot. None while a screen starts or stops: they're seen at the next look.
    pub fn pids(&self) -> Vec<(u32, String)> {
        let Ok(live) = self.live.try_lock() else { return Vec::new() };
        live.iter().flat_map(|(id, s)| s.procs.iter().filter_map(|c| Some((c.id()?, id.clone())))).collect()
    }

    /// Stops screens that nobody used for a while.
    pub async fn reap(&self, busy: impl Fn(&str) -> bool) {
        let mut live = self.live.lock().await;
        let idle: Vec<String> =
            live.iter().filter(|(id, s)| !busy(id) && s.used.elapsed() > self.idle).map(|(id, _)| id.clone()).collect();
        for id in idle {
            let s = live.remove(&id).unwrap();
            stop(&id, s).await;
        }
    }

    pub async fn remove(&self, bot_id: &str) {
        let s = self.live.lock().await.remove(bot_id);
        if let Some(s) = s {
            stop(bot_id, s).await;
        }
    }

    /// A preview of an existing display. Never wakes a computer or keeps it alive.
    pub async fn preview(&self, bot_id: &str) -> Option<Vec<u8>> {
        if !on_path("import") { return None; }
        let live = self.live.lock().await;
        let display = self.info(live.get(bot_id)?).display;
        // Keep the slot occupied until capture ends, so it cannot show a different Bot.
        let output = tokio::time::timeout(Duration::from_secs(3),
            Command::new("import").no_secrets().kill_on_drop(true)
                .args(["-display", &display, "-window", "root", "-resize", "480x270", "-quality", "75", "jpeg:-"])
                .stdin(Stdio::null()).output()).await.ok()?.ok()?;
        (output.status.success() && !output.stdout.is_empty()).then_some(output.stdout)
    }
}

/// The agent-browser session of a run that doesn't use its Bot's screen.
pub fn run_session(run: i64) -> String {
    format!("run-{run}")
}

pub async fn close_browser(session: &str) {
    if on_path("agent-browser") {
        let close = Command::new("agent-browser").no_secrets().args(["--session", session, "close"]).stdin(Stdio::null()).output();
        let _ = tokio::time::timeout(Duration::from_secs(10), close).await;
    }
}

/// Environment for such a run: an invisible browser of its own, gone with its temporary files.
pub fn own_browser(run: i64, tmp: &Path) -> HashMap<String, String> {
    HashMap::from([
        ("AGENT_BROWSER_SESSION".into(), run_session(run)),
        ("AGENT_BROWSER_PROFILE".into(), tmp.join("browser").display().to_string()),
    ])
}

/// Closes the Bot's browser cleanly (so its profile saves), then kills the screen.
async fn stop(bot_id: &str, s: Screen) {
    close_browser(&browser_session(bot_id)).await;
    drop(s); // kill_on_drop stops Xvfb, D-Bus, Openbox, and voxl
}

/// Environment for a Bot's harness that needs no screen: its tools keep their own browser
/// profile (sign-ins persist). The display itself comes later, from `Info::env`.
pub fn bot_env(bot_id: &str, bot_dir: &Path) -> HashMap<String, String> {
    HashMap::from([
        ("AGENT_BROWSER_SESSION".into(), browser_session(bot_id)),
        ("AGENT_BROWSER_PROFILE".into(), bot_dir.join("browser").display().to_string()),
        // Lets agent-desktop read GTK, Qt, and Chromium apps on this screen.
        ("QT_ACCESSIBILITY".into(), "1".into()),
        ("ACCESSIBILITY_ENABLED".into(), "1".into()),
    ])
}

/// For a machine without a session bus: a run's programs hear there is none. Not told, `gh` starts
/// one at every call, for its keyring, and nothing ever ends it. On a screen `Info::env` gives the real one.
pub fn no_bus() -> Option<(String, String)> {
    const BUS: &str = "DBUS_SESSION_BUS_ADDRESS";
    // SAFETY: getuid always succeeds.
    let dir = std::env::var_os("XDG_RUNTIME_DIR").map_or_else(|| format!("/run/user/{}", unsafe { libc::getuid() }).into(), PathBuf::from);
    (!crate::inherited(BUS) && !dir.join("bus").exists()).then(|| (BUS.into(), "disabled:".into()))
}

impl Info {
    /// What a command needs to draw on this screen: `botctl screen` sets it, one line each, KEY=value.
    pub fn env(&self) -> String {
        let pairs = [
            ("DISPLAY", &self.display),
            ("DBUS_SESSION_BUS_ADDRESS", &self.bus),
            ("AGENT_BROWSER_HEADED", &"1".to_string()),
            ("AGENT_BROWSER_NO_XVFB", &"1".to_string()),
            ("AGENT_BROWSER_ARGS", &"--start-maximized".to_string()),
        ];
        pairs.iter().map(|(k, v)| format!("{k}={v}\n")).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_program_outlives_the_thread_that_asked_for_it() {
        let on = tokio::runtime::Handle::current();
        let ask = move || on.block_on(spawn(Command::new("sleep").arg("20"))).unwrap();
        let mut child = tokio::task::spawn_blocking(move || std::thread::spawn(ask).join().unwrap()).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(child.try_wait().unwrap().is_none());
    }
}
