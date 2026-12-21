//! The running version, and updates from the product: botd checks `origin/main` in the source checkout,
//! then runs `deploy/update/prepare.sh --expect <sha>` (build, tests, artifacts) and, if it passes,
//! `deploy.sh`, which arms the swap. The swap itself, the checks and the rollback stay in `deploy.py`.
//! Configured by UPDATE_DIR (the folder with those scripts) and the same update.conf they read.

use crate::db::now;
use crate::NoSecrets;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// Set at build time by prepare.sh; a build by hand is "dev".
pub fn commit() -> &'static str {
    valid(option_env!("SUPERBOT_COMMIT"))
}

fn valid(c: Option<&str>) -> &str {
    c.filter(|c| is_sha(c, 7)).unwrap_or("dev")
}

/// Lowercase hex, `min` to 40 characters.
pub fn is_sha(s: &str, min: usize) -> bool {
    (min..=40).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub struct Updater {
    dir: PathBuf,
    src: PathBuf,
    state: PathBuf,
    /// The last check and when it ran: at most one an hour.
    check: tokio::sync::Mutex<Option<(i64, Value)>>,
    job: Mutex<Job>,
}

enum Job {
    /// Nothing started since botd started: the phase comes from deploy.py's run.json.
    Idle,
    Preparing(String),
    Failed(String, &'static str),
    UpToDate(String),
    /// deploy.sh exited 0: run.json now says how it goes, if it is about this commit.
    Armed(String),
}

static UPDATER: OnceLock<Option<Updater>> = OnceLock::new();

const BUSY_PHASES: [&str; 4] = ["preparing", "armed", "installing", "rolling_back"];

/// Someone holds a flock on `path` (a missing file: no). Tries a shared lock and lets it go at once.
fn locked(path: &Path) -> bool {
    use std::os::fd::AsRawFd;
    let Ok(f) = std::fs::File::open(path) else { return false };
    // SAFETY: a valid open fd; closing it releases the lock.
    unsafe { libc::flock(f.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) != 0 }
}

/// None when updates are off: no UPDATE_DIR, or no readable update.conf with STATE and SRC.
pub fn get() -> Option<&'static Updater> {
    UPDATER.get_or_init(|| {
        let dir = std::env::var("UPDATE_DIR").ok().filter(|d| Path::new(d).is_absolute())?;
        let home = std::env::var("HOME").ok().filter(|h| Path::new(h).is_absolute())?;
        let conf = std::fs::read_to_string(Path::new(&home).join(".config/superbot/update.conf")).ok()?;
        let (state, src) = (conf_value(&conf, &home, "STATE")?, conf_value(&conf, &home, "SRC")?);
        Some(Updater { dir: dir.into(), src, state, check: Default::default(), job: Mutex::new(Job::Idle) })
    })
    .as_ref()
}

/// A path from update.conf, parsed like deploy.py does: KEY=VALUE, `#` comments, `$HOME` replaced.
fn conf_value(conf: &str, home: &str, key: &str) -> Option<PathBuf> {
    let v = conf.lines().filter_map(|l| l.split('#').next()?.split_once('=')).find(|(k, _)| k.trim() == key)?.1.trim();
    Some(PathBuf::from(v.replace("$HOME", home))).filter(|p| p.is_absolute())
}

/// deploy.py's run.json as a phase for the app.
fn from_run(run: &Value) -> &'static str {
    match run["phase"].as_str().unwrap_or("") {
        "" => "idle",
        "wait" | "prepared" => "armed",
        "finishing" | "done" if run.get("why").is_some() => "rolled_back",
        "finishing" | "done" => "done",
        p if p.starts_with("rb") => "rolling_back",
        _ => "installing",
    }
}

/// run.json is about `sha`: deploy.py writes the commit as 7 characters.
fn about(run: &Value, sha: &str) -> bool {
    run["commit"].as_str().is_some_and(|c| is_sha(c, 7) && sha.starts_with(c))
}

/// How far prepare.sh is, 0-100, from what update.log shows so far: rough, by step (fetch, web build, cargo build
/// counted in crates of `crates`, tests counted in test binaries, then the dry run before "ready:").
fn progress(log: &str, crates: usize) -> u8 {
    let (build, test) = log.split_once("Finished `release`").unwrap_or((log, ""));
    let p = if log.lines().any(|l| l.starts_with("ready: ")) {
        97
    } else if log.contains("Finished `release`") {
        60 + (test.matches("test result:").count() * 7).min(35)
    } else if build.contains("Compiling ") {
        20 + 40 * build.matches("Compiling ").count().min(crates.max(1)) / crates.max(1)
    } else if log.contains("built in") {
        20
    } else if log.contains("Preparing worktree") {
        5
    } else {
        1
    };
    p as u8
}

/// The phase for the app: botd's own job first, then deploy.py's run.json.
fn view(job: &Job, run: &Value) -> Value {
    match job {
        Job::Preparing(c) => json!({ "phase": "preparing", "commit": c }),
        Job::Failed(c, why) => json!({ "phase": "failed", "commit": c, "error": why }),
        Job::UpToDate(c) => json!({ "phase": "up_to_date", "commit": c }),
        // Another deploy going on (armed from the terminal) is shown as it is.
        Job::Armed(c) if !about(run, c) && !BUSY_PHASES.contains(&from_run(run)) => json!({ "phase": "failed", "commit": c, "error": "deploy.sh did not arm it: see update.log in the update state folder" }),
        Job::Armed(_) | Job::Idle => json!({ "phase": from_run(run), "commit": run["commit"] }),
    }
}

impl Updater {
    async fn git(&self, args: &[&str]) -> Result<String, ()> {
        let mut c = tokio::process::Command::new("git");
        c.arg("-C").arg(&self.src).args(args).env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true).no_secrets();
        let out = tokio::time::timeout(Duration::from_secs(120), c.output()).await.map_err(|_| ())?.map_err(|_| ())?;
        if !out.status.success() {
            return Err(());
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    }

    /// `{available, tip, count, commits: [{sha, subject}], checked_at, error}`. Fetches at most once an hour.
    pub async fn check(&self) -> Value {
        let mut last = self.check.lock().await;
        if let Some((at, v)) = &*last
            && now() - at < 3_600_000
        {
            return v.clone();
        }
        let mut v = self.fetch().await.unwrap_or_else(|e| json!({ "available": false, "error": e }));
        v["checked_at"] = json!(now());
        *last = Some((now(), v.clone()));
        v
    }

    async fn fetch(&self) -> Result<Value, &'static str> {
        self.git(&["fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main"]).await.map_err(|_| "Couldn't fetch origin/main")?;
        let tip = self.git(&["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"]).await.map_err(|_| "No origin/main")?;
        let inst = std::fs::read_to_string(self.state.join("installed.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
        let inst = inst.as_ref().and_then(|v| v["commit"].as_str()).filter(|c| is_sha(c, 7)).ok_or("No installed version recorded (installed.json)")?;
        let inst = self.git(&["rev-parse", "--verify", &format!("{inst}^{{commit}}")]).await.map_err(|_| "The installed commit is not in the source checkout")?;
        self.git(&["merge-base", "--is-ancestor", &inst, &tip]).await.map_err(|_| "origin/main does not descend from the installed commit")?;
        let range = format!("{inst}..{tip}");
        let count: u64 = self.git(&["rev-list", "--count", &range]).await.ok().and_then(|n| n.parse().ok()).ok_or("Couldn't count the commits")?;
        let log = self.git(&["log", "-n", "50", "--format=%H%x09%s", &range]).await.map_err(|_| "Couldn't list the commits")?;
        let commits: Vec<Value> = log.lines().filter_map(|l| l.split_once('\t')).map(|(sha, subject)| json!({ "sha": sha, "subject": subject })).collect();
        Ok(json!({ "available": count > 0, "installed": inst, "tip": tip, "count": count, "commits": commits }))
    }

    /// The update state folder (deploy.py's STATE): its pre-deploy copies tell the last backup.
    pub fn state_dir(&self) -> &Path {
        &self.state
    }

    /// `{phase, commit, error?}`: preparing, failed, up_to_date, then deploy.py's phases (armed, installing, done,
    /// rolling_back, rolled_back), or idle.
    pub fn state(&self) -> Value {
        let mut v = view(&self.job.lock().unwrap(), &self.run_json());
        if v["phase"] == "preparing" {
            let log = std::fs::read_to_string(self.state.join("update.log")).unwrap_or_default();
            let crates = std::fs::read_to_string(self.src.join("Cargo.lock")).map_or(0, |l| l.matches("\nname = ").count());
            v["progress"] = json!(progress(&log, crates));
        }
        v
    }

    /// An update is being prepared, armed, installed or rolled back, or deploy.py holds its lock.
    pub fn deploying(&self) -> bool {
        // run.json on its own too: when replacing an armed deploy fails, the older one is still armed.
        matches!(*self.job.lock().unwrap(), Job::Preparing(_)) || BUSY_PHASES.contains(&from_run(&self.run_json())) || locked(&self.state.join("deploy.lock"))
    }

    fn run_json(&self) -> Value {
        std::fs::read_to_string(self.state.join("run.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }

    /// Prepares and arms `sha`, in the background. One at a time; prepare.sh's lock also keeps deploy steps out.
    pub fn start(&'static self, sha: &str) -> Result<(), &'static str> {
        if !is_sha(sha, 40) {
            return Err("expect must be the full sha of origin/main");
        }
        {
            let mut job = self.job.lock().unwrap();
            // Never over one in progress: prepare.sh would refuse it and the phase would read "failed".
            // An armed one that still waits can be replaced by another commit: prepare.sh withdraws it when the new build is ready.
            let run = self.run_json();
            let phase = from_run(&run);
            if matches!(*job, Job::Preparing(_)) || (BUSY_PHASES.contains(&phase) && (phase != "armed" || about(&run, sha))) {
                return Err("An update is already being prepared or installing, or this version is already armed: wait until it is done");
            }
            *job = Job::Preparing(sha.into());
        }
        let sha = sha.to_string();
        tokio::spawn(async move {
            let job = self.run(&sha).await;
            eprintln!("update {sha}: {}", match &job { Job::Armed(_) => "armed", Job::UpToDate(_) => "already up to date", Job::Failed(_, why) => why, _ => "" });
            *self.job.lock().unwrap() = job;
            // The next check sees the new state of origin/main.
            *self.check.lock().await = None;
        });
        Ok(())
    }

    async fn run(&self, sha: &str) -> Job {
        let failed = |why| Job::Failed(sha.into(), why);
        let path = self.state.join("update.log");
        use std::os::unix::fs::OpenOptionsExt;
        // A fresh log per update, only for this user: unlink whatever is there (a link is removed, never followed),
        // then create it exclusively. Output goes to this one file, never to a pipe a leftover test process could keep open.
        let _ = std::fs::remove_file(&path);
        let Ok(log) = std::fs::OpenOptions::new().create_new(true).append(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&path) else {
            return failed("Couldn't write update.log in the update state folder");
        };
        let ok = |script: &str, args: &[&str]| {
            let child = log.try_clone().and_then(|f| Ok((f.try_clone()?, f))).and_then(|(g, f)| {
                tokio::process::Command::new(self.dir.join(script)).args(args).current_dir("/").stdin(Stdio::null()).stdout(f).stderr(g).no_secrets().spawn()
            });
            async move {
                match child {
                    Ok(mut c) => c.wait().await.is_ok_and(|s| s.success()),
                    Err(_) => false,
                }
            }
        };
        if !ok("prepare.sh", &["--expect", sha]).await {
            return failed("Preparing failed: see update.log in the update state folder");
        }
        if std::fs::read_to_string(&path).unwrap_or_default().lines().any(|l| l.starts_with("already up to date")) {
            return Job::UpToDate(sha.into());
        }
        if !ok("deploy.sh", &[]).await {
            return failed("Arming failed: see update.log in the update state folder");
        }
        Job::Armed(sha.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_is_a_sha_or_dev() {
        let sha = "0123456789abcdef0123456789abcdef01234567";
        assert_eq!(valid(Some(sha)), sha);
        assert_eq!(valid(Some("c81d3c1")), "c81d3c1");
        for bad in [None, Some(""), Some("abc"), Some("C81D3C1"), Some("c81d3c1 /tmp/x"), Some(&format!("{sha}0"))] {
            assert_eq!(valid(bad), "dev", "{bad:?}");
        }
    }

    #[test]
    fn phases_from_run_json() {
        let p = |v: Value| from_run(&v);
        assert_eq!(p(Value::Null), "idle");
        assert_eq!(p(json!({ "phase": "wait" })), "armed");
        assert_eq!(p(json!({ "phase": "prepared" })), "armed");
        assert_eq!(p(json!({ "phase": "swapping" })), "installing");
        assert_eq!(p(json!({ "phase": "signaled" })), "installing");
        assert_eq!(p(json!({ "phase": "rb", "why": "x" })), "rolling_back");
        assert_eq!(p(json!({ "phase": "rb-signaled", "why": "x" })), "rolling_back");
        assert_eq!(p(json!({ "phase": "done" })), "done");
        assert_eq!(p(json!({ "phase": "done", "why": "verifica fallita" })), "rolled_back");
    }

    #[test]
    fn armed_by_the_app_with_the_short_commit() {
        let sha = "0123456789abcdef0123456789abcdef01234567";
        let p = |run: Value| view(&Job::Armed(sha.into()), &run)["phase"].clone();
        assert_eq!(p(json!({ "phase": "wait", "commit": &sha[..7] })), "armed");
        assert_eq!(p(json!({ "phase": "done", "commit": &sha[..7] })), "done");
        assert_eq!(p(json!({ "phase": "wait", "commit": "fffffff" })), "armed", "another one, armed from the terminal");
        for run in [Value::Null, json!({ "phase": "done", "commit": "fffffff" }), json!({ "phase": "done", "commit": "" })] {
            assert_eq!(p(run), "failed");
        }
    }

    #[test]
    fn progress_by_step() {
        assert_eq!(progress("", 100), 1);
        assert_eq!(progress("Preparing worktree (detached HEAD abc)\n", 100), 5);
        assert_eq!(progress("x\n✓ built in 2.1s\n", 100), 20);
        assert_eq!(progress("built in 2s\n   Compiling a v1\n   Compiling b v1\n", 4), 40);
        assert_eq!(progress("   Compiling a v1\n".repeat(9).as_str(), 4), 60, "more crates than the lock says: capped");
        assert_eq!(progress("   Compiling a\n    Finished `release` profile\n   Compiling a\ntest result: ok\n", 0), 67);
        assert_eq!(progress(&("Finished `release`\n".to_owned() + &"test result: ok\n".repeat(9)), 0), 95);
        assert_eq!(progress("Finished `release`\nready: 3 new commits\n", 0), 97);
    }

    #[test]
    fn conf_like_deploy_py() {
        let conf = "# c\nSTATE = $HOME/.local/state/x # note\nSRC=relative\nNEW_DIR=$HOME/n\n";
        assert_eq!(conf_value(conf, "/h", "STATE"), Some("/h/.local/state/x".into()));
        assert_eq!(conf_value(conf, "/h", "SRC"), None, "relative paths are refused");
        assert_eq!(conf_value(conf, "/h", "TAG"), None);
    }
}
