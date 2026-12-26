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
    check: tokio::sync::Mutex<Option<Check>>,
    job: Mutex<Job>,
}

/// The last check. Its fetch is good for an hour, its answer only while `installed` is what installed.json says:
/// a new botd answers before deploy.py writes there.
struct Check {
    at: i64,
    fetched: Result<(), &'static str>,
    installed: Option<String>,
    answer: Value,
}

enum Job {
    /// Nothing started since botd started: the phase comes from deploy.py's run.json.
    Idle,
    Preparing(String),
    Failed(String, String),
    UpToDate(String),
    /// deploy.sh exited 0: run.json now says how it goes, if it is about this commit.
    Armed(String),
}

static UPDATER: OnceLock<Option<Updater>> = OnceLock::new();

/// Logs kept, the last one included, and how many of its lines the app shows.
const LOGS: usize = 5;
const LOG_LINES: usize = 40;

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
        // Went back, and checked. Older deploy.py: no `failed`, and `why` for any rollback.
        "finishing" | "done" if run["rolled_back"] == true || (run.get("failed").is_none() && run.get("why").is_some()) => "rolled_back",
        // Cancelled, stopped, or a rollback that didn't finish.
        "finishing" | "done" if run["failed"] == true => "failed",
        "finishing" | "done" => "done",
        p if p.starts_with("rb") => "rolling_back",
        _ => "installing",
    }
}

/// run.json is about `sha`: deploy.py writes the commit as 7 characters.
fn about(run: &Value, sha: &str) -> bool {
    run["commit"].as_str().is_some_and(|c| is_sha(c, 7) && sha.starts_with(c))
}

/// The part of prepare.sh that `log` got to, in words: the steps of `progress`.
fn step(log: &str) -> &'static str {
    match progress(log, usize::MAX) {
        97 => "arming the new version",
        60.. => "the tests",
        20.. => "the server build",
        5.. => "the web build",
        _ => "the first checks",
    }
}

/// A line with a header that logs someone in, however it is written: `Cookie: a=b`, `"authorization": "Basic x"`, or just
/// `Bearer x`. Some(true): its value goes on in the next line.
fn login_header(line: &str) -> Option<bool> {
    const SCHEMES: [&str; 4] = ["basic", "bearer", "digest", "negotiate"];
    let lower = line.to_ascii_lowercase();
    let mut found = None;
    for name in ["authorization", "cookie"] {
        for (i, _) in lower.match_indices(name) {
            let rest = lower[i + name.len()..].trim_start_matches(|c: char| c.is_whitespace() || "s\"'\\])".contains(c));
            // Not a path of the code, like `login::cookie::test`.
            if rest.starts_with([':', '=', ',']) && !rest.starts_with("::") {
                let v = rest[1..].trim_matches(|c: char| c.is_whitespace() || "\"'[{(>|".contains(c));
                found = Some(found == Some(true) || v.is_empty() || v.ends_with([';', '\\']) || SCHEMES.contains(&v));
            }
        }
    }
    let words: Vec<&str> = line.split(|c: char| c.is_whitespace() || "\"'`,:".contains(c)).filter(|w| !w.is_empty()).collect();
    let token = |w: &str| w.len() >= 8 && w.contains(|c: char| c.is_ascii_digit() || c.is_ascii_uppercase() || c == '=');
    found.or_else(|| words.windows(2).any(|w| SCHEMES.contains(&w[0].to_ascii_lowercase().as_str()) && token(w[1])).then_some(false))
}

/// Which lines of `text` may hold a secret.
pub(crate) fn secret_lines(text: &str, secrets: &[String]) -> Vec<bool> {
    use crate::recall::has_secret;
    let lines: Vec<&str> = text.lines().collect();
    let mut hide = vec![false; lines.len()];
    // The values we know, in the whole text and without its spaces: one may be on several lines.
    let (mut flat, mut from) = (String::new(), Vec::new()); // for each byte: its line and its place in `text`
    let mut n = 0;
    for (at, c) in text.char_indices() {
        if !c.is_whitespace() {
            flat.push(c);
            from.extend((at..at + c.len_utf8()).map(|at| (n, at)));
        }
        n += usize::from(c == '\n');
    }
    let word = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    for value in secrets {
        let v: String = value.split_whitespace().collect();
        let (first, last) = (word(v.chars().next()), word(v.chars().next_back()));
        // Not match_indices: it skips one that begins inside another.
        for (at, _) in flat.char_indices().filter(|(at, _)| !v.is_empty() && flat[*at..].starts_with(&v)) {
            let ((l1, start), (l2, end)) = (from[at], from[at + v.len() - 1]);
            let (before, found, after) = (&text[..start], &text[start..=end], &text[end + 1..]);
            // Like has_secret: from 8 bytes on anywhere, under that as whole words. The spaces of a value count if they are there.
            if v.len() >= 8
                || (value.trim().len() >= 8 && found.split_whitespace().eq(value.split_whitespace()))
                || !(first && word(before.chars().next_back()) || last && word(after.chars().next()))
            {
                hide[l1..=l2].fill(true);
            }
        }
    }
    let (mut key, mut before) = (false, false);
    let mut header = None; // its indent, and whether its value is still to come
    for (i, l) in lines.iter().enumerate() {
        key |= l.contains("-----BEGIN"); // a key or certificate: to its end, or to the end of the log
        let alone = has_secret(l, secrets);
        // With the line before too: a value may be on the line after its name.
        if !alone && !before && i > 0 && has_secret(&lines[i - 1..=i].join("\n"), secrets) {
            (hide[i - 1], hide[i]) = (true, true);
        }
        let indent = l.len() - l.trim_start().len();
        let goes_on = header.is_some_and(|(at, open)| open || (indent > at && indent < l.len()));
        header = match (login_header(l), header) {
            (Some(open), _) => Some((indent, open)),
            (None, Some((at, open))) if goes_on => Some((at, open && indent == l.len())),
            _ => None,
        };
        hide[i] |= key || alone || header.is_some();
        key &= !l.contains("-----END");
        before = alone;
    }
    hide
}

/// The end of a log for the app: the last `LOG_LINES` lines, without those that may hold a secret.
fn tail(log: &str, secrets: &[String]) -> String {
    let hide = secret_lines(log, secrets);
    let line = |(l, h): (&str, bool)| if h { "[hidden: it may hold a secret]".into() } else { l.chars().take(500).collect::<String>() };
    log.lines().zip(hide.iter().copied()).skip(hide.len().saturating_sub(LOG_LINES)).map(line).collect::<Vec<_>>().join("\n")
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
        Job::Armed(c) if !about(run, c) && !BUSY_PHASES.contains(&from_run(run)) => json!({ "phase": "failed", "commit": c, "error": "deploy.sh did not arm it" }),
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
        let installed = self.recorded();
        let (at, fetched) = match &*last {
            Some(c) if now() - c.at < 3_600_000 && c.installed == installed => return c.answer.clone(),
            Some(c) if now() - c.at < 3_600_000 => (c.at, c.fetched),
            _ => {
                let fetched = self.git(&["fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main"]).await;
                (now(), fetched.map(drop).map_err(|_| "Couldn't fetch origin/main"))
            }
        };
        let answer = match fetched {
            Ok(()) => self.compare().await,
            Err(e) => Err(e),
        };
        let mut answer = answer.unwrap_or_else(|e| json!({ "available": false, "error": e }));
        answer["checked_at"] = json!(at);
        *last = Some(Check { at, fetched, installed, answer: answer.clone() });
        answer
    }

    /// The installed commit against origin/main as last fetched.
    async fn compare(&self) -> Result<Value, &'static str> {
        let tip = self.git(&["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"]).await.map_err(|_| "No origin/main")?;
        let inst = self.installed().await?;
        self.git(&["merge-base", "--is-ancestor", &inst, &tip]).await.map_err(|_| "origin/main does not descend from the installed commit")?;
        let (count, commits) = self.commits(&inst, &tip).await?;
        Ok(json!({ "available": count > 0, "installed": inst, "tip": tip, "count": count, "commits": commits }))
    }

    /// The commit in installed.json, as deploy.py wrote it.
    fn recorded(&self) -> Option<String> {
        let inst: Value = serde_json::from_str(&std::fs::read_to_string(self.state.join("installed.json")).ok()?).ok()?;
        inst["commit"].as_str().filter(|c| is_sha(c, 7)).map(String::from)
    }

    /// The full sha of the installed commit.
    async fn installed(&self) -> Result<String, &'static str> {
        let inst = self.recorded().ok_or("No installed version recorded (installed.json)")?;
        self.git(&["rev-parse", "--verify", &format!("{inst}^{{commit}}")]).await.map_err(|_| "The installed commit is not in the source checkout")
    }

    /// What `to` has and `from` hasn't: how many commits, and the newest 50.
    async fn commits(&self, from: &str, to: &str) -> Result<(u64, Vec<Value>), &'static str> {
        let range = format!("{from}..{to}");
        let count: u64 = self.git(&["rev-list", "--count", &range]).await.ok().and_then(|n| n.parse().ok()).ok_or("Couldn't count the commits")?;
        let log = self.git(&["log", "-n", "50", "--format=%H%x09%s", &range]).await.map_err(|_| "Couldn't list the commits")?;
        let commits = log.lines().filter_map(|l| l.split_once('\t')).map(|(sha, subject)| json!({ "sha": sha, "subject": subject })).collect();
        Ok((count, commits))
    }

    /// The update that is armed, whatever the phase: while a newer one is prepared, or when that failed, the older one still installs.
    /// `{commit, count, commits}`, what it brings as git tells it here (nothing is fetched), or just `{commit}`.
    pub async fn armed(&self) -> Option<Value> {
        let run = self.run_json();
        if from_run(&run) != "armed" {
            return None;
        }
        let commit = &run["commit"];
        if let Some(sha) = commit.as_str().filter(|c| is_sha(c, 7))
            && let Ok(inst) = self.installed().await
            && let Ok((count, commits)) = self.commits(&inst, sha).await
        {
            return Some(json!({ "commit": commit, "count": count, "commits": commits }));
        }
        Some(json!({ "commit": commit }))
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

    /// Adds why it failed: `error` is what deploy.py said when it closed, `log` the end of the log when botd's own part failed.
    pub fn add_reason(&self, v: &mut Value, secrets: &[String]) {
        if v["phase"] == "failed" && v["error"].is_string() {
            use std::io::{Read, Seek, SeekFrom};
            let mut log = Vec::new();
            if let Ok(mut f) = std::fs::File::open(self.state.join("update.log")) {
                // The end is enough, and a key cut in two here is far above the lines shown.
                let _ = f.seek(SeekFrom::End(-(256 << 10))); // shorter than that: it stays at the start
                let _ = f.read_to_end(&mut log);
            }
            v["log"] = json!(tail(&String::from_utf8_lossy(&log), secrets));
        } else if v["phase"] == "failed" || v["phase"] == "rolled_back" {
            let run = self.run_json();
            let why = run["message"].as_str().unwrap_or_default();
            if !why.is_empty() && !secret_lines(why, secrets).contains(&true) {
                v["error"] = json!(why.trim_start_matches("SuperBot: "));
            }
        }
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
            eprintln!("update {sha}: {}", match &job { Job::Armed(_) => "armed", Job::UpToDate(_) => "already up to date", Job::Failed(_, why) => why.as_str(), _ => "" });
            *self.job.lock().unwrap() = job;
            // The next check sees the new state of origin/main.
            *self.check.lock().await = None;
        });
        Ok(())
    }

    async fn run(&self, sha: &str) -> Job {
        let failed = |why: String| Job::Failed(sha.into(), why);
        let path = self.state.join("update.log");
        use std::os::unix::fs::OpenOptionsExt;
        // A fresh log per update, only for this user; the ones before become update.log.1, .2 and so on. A link in its place
        // is removed, never followed, then the log is created exclusively. Output goes to this one file, never to a pipe a leftover test process could keep open.
        let old = |n: usize| self.state.join(format!("update.log.{n}"));
        for n in (1..LOGS - 1).rev() {
            let _ = std::fs::rename(old(n), old(n + 1));
        }
        if std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) {
            let _ = std::fs::rename(&path, old(1));
        }
        let _ = std::fs::remove_file(&path);
        let Ok(log) = std::fs::OpenOptions::new().create_new(true).append(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&path) else {
            return failed("couldn't write update.log in the update state folder".into());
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
        let read = || String::from_utf8_lossy(&std::fs::read(&path).unwrap_or_default()).into_owned();
        if !ok("prepare.sh", &["--expect", sha]).await {
            return failed(format!("it failed during {}, nothing was installed", step(&read())));
        }
        if read().lines().any(|l| l.starts_with("already up to date")) {
            return Job::UpToDate(sha.into());
        }
        if !ok("deploy.sh", &[]).await {
            return failed("it failed while arming the new version, nothing was installed".into());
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
        assert_eq!(p(json!({ "phase": "done", "why": "checks failed", "failed": true, "rolled_back": true })), "rolled_back");
        assert_eq!(p(json!({ "phase": "done", "why": "checks failed", "failed": true })), "failed", "the rollback was blocked");
        assert_eq!(p(json!({ "phase": "done", "why": "checks failed" })), "rolled_back", "an older deploy.py");
        assert_eq!(p(json!({ "phase": "finishing", "failed": true })), "failed");
        assert_eq!(p(json!({ "phase": "done", "failed": false })), "done");
    }

    #[test]
    fn armed_by_the_app_with_the_short_commit() {
        let sha = "0123456789abcdef0123456789abcdef01234567";
        let p = |run: Value| view(&Job::Armed(sha.into()), &run)["phase"].clone();
        assert_eq!(p(json!({ "phase": "wait", "commit": &sha[..7] })), "armed");
        assert_eq!(p(json!({ "phase": "done", "commit": &sha[..7] })), "done");
        assert_eq!(p(json!({ "phase": "wait", "commit": "fffffff" })), "armed", "another one, armed from the terminal");
        assert_eq!(p(json!({ "phase": "done", "commit": &sha[..7], "failed": true, "message": "cancelled" })), "failed", "closed without installing");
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
    fn a_failure_names_its_step() {
        assert_eq!(step(""), "the first checks");
        assert_eq!(step("Preparing worktree\nerror TS2322\n"), "the web build");
        assert_eq!(step("built in 2s\n   Compiling a v1\nerror[E0308]\n"), "the server build");
        assert_eq!(step("Finished `release`\ntest result: FAILED\n"), "the tests");
        assert_eq!(step("Finished `release`\nready: 3 new commits\n"), "arming the new version");
    }

    #[test]
    fn the_end_of_the_log_has_no_secrets() {
        let t = |log: &str| tail(log, &["hunter2hunter2".into()]);
        const H: &str = "[hidden: it may hold a secret]";
        assert_eq!(t("a\ntest result: FAILED\n"), "a\ntest result: FAILED");
        assert_eq!(t("a\nit is hunter2hunter2\nb"), format!("a\n{H}\nb"), "a value we know");
        assert_eq!(t("a\nGITHUB_TOKEN=abcdefgh12345\nb"), format!("a\n{H}\nb"));
        assert_eq!(t("a\npassword:\n  abcdefgh12345\nb"), format!("a\n{H}\n{H}\nb"), "on the next line");
        assert_eq!(t("a\n-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\nb"), format!("a\n{H}\n{H}\n{H}\nb"));
        assert_eq!(t(&format!("-----BEGIN PRIVATE KEY-----\n{}", "MIIB\n".repeat(60))), [H; LOG_LINES].join("\n"), "it began above the lines shown");
        let long = (0..99).map(|i| format!("line {i}\n")).collect::<String>() + &"è".repeat(900);
        assert_eq!((t(&long).lines().count(), t(&long).lines().last().unwrap().chars().count()), (LOG_LINES, 500));
    }

    #[test]
    fn the_log_shows_no_login_header_or_known_value() {
        const H: &str = "[hidden: it may hold a secret]";
        let known = ["first-part\nsecond\nlast-part".to_string(), "abcdefghijklmnop".into()];
        let t = |log: &str| tail(log, &known);
        for l in ["Authorization: Basic dTpw", "> proxy-authorization: basic dTpw", "Cookie: session=abc", "set-cookie: s=1; HttpOnly",
            r#"{"headers":{"Authorization":"Digest x"}}"#, r#"{\"cookie\":\"s=1\"}"#, "('Cookie', 's=1')", r#"h["Cookie"] = "s=1""#, "Cookies: {'s': '1'}", "sent Basic dXNlcjpwYXNz to it"] {
            assert_eq!(t(&format!("a\n{l}\nb")), format!("a\n{H}\nb"), "{l}");
            assert!(secret_lines(&format!("SuperBot: check failed ({l})."), &known).contains(&true), "the reason of deploy.py too: {l}");
        }
        for l in ["test login::cookie::is_strict ... FAILED", "test cookie_is_strict ... ok", "authorization failed", "basic checks passed", "Compiling cookie v0.18.1"] {
            assert_eq!(t(l), l);
        }
        // The value on the next lines.
        for l in ["Cookie:\ns=1", "Authorization: Basic\ndTpw", "Cookie: a=1;\nb=2", "Cookie: a=1\n  b=2", "\"cookie\": [\n  \"s=1\""] {
            assert_eq!(t(&format!("a\n{l}\nb")), format!("a\n{H}\n{H}\nb"), "{l}");
        }
        // A value we know, over three lines: as it is, indented, or one line cut by the terminal.
        for l in ["first-part\nsecond\nlast-part", "  first-part\r\n  second\r\n  last-part", "abcde\nfghij\nklmnop"] {
            assert_eq!(t(&format!("a\n{l}\nb")), format!("a\n{H}\n{H}\n{H}\nb"), "{l}");
            assert!(secret_lines(l, &known).contains(&true));
        }
        // It began above the lines shown.
        let rest = "x\n".repeat(LOG_LINES - 1);
        for l in ["first-part\nsecond\nlast-part", "Cookie: a=1\n  b=2", "Cookie:\ns=1"] {
            assert_eq!(t(&format!("{l}\n{rest}")), format!("{H}\n{}", rest.trim_end()), "{l}");
        }
    }

    /// Of any length, cut anywhere. Under 8 bytes only as whole words, like `has_secret`.
    #[test]
    fn a_known_value_of_any_length_is_found_across_lines() {
        const H: &str = "[hidden: it may hold a secret]";
        let rest = "-\n".repeat(LOG_LINES - 1);
        for (value, cut) in [
            ("abc1234", "ab\nc1\n234"), ("ab cd ef", "ab\ncd\nef"), ("ab cd ef", "xab\ncd\nefx"), ("ab cd e", "ab\ncd\ne"), ("abc", "a\nb\nc"),
            ("éàè", "é\n  à\r\n  è"), ("abcd1234", "xab\ncd\n1234x"), ("abcde1234", "ab\ncde\n1234"), ("a-b", "set a\n-\nb."),
        ] {
            let known = [value.to_string()];
            let n = cut.lines().count();
            assert_eq!(tail(&format!("-\n{cut}\n-"), &known), format!("-\n{}-", format!("{H}\n").repeat(n)), "{value} in {cut:?}");
            assert_eq!(tail(&format!("{cut}\n{rest}"), &known), format!("{H}\n{}", rest.trim_end()), "{value}: begins above the lines shown");
        }
        assert_eq!(tail("ab1\nab1\nab1\na", &["ab1ab1a".into()]), format!("ab1\n{H}\n{H}\n{H}"), "it begins inside one that is no whole word");
        for (value, log) in [("abc1234", "xab\nc1\n234"), ("abc1234", "ab\nc1\n2345"), ("ab cd e", "ab\ncd\nef"), ("x", "ax\nxb"), ("  ", "a\nb"), ("", "a\nb")] {
            assert_eq!(tail(log, &[value.to_string()]), log, "{value:?}: part of other words");
        }
    }

    /// The new botd answers before deploy.py writes installed.json: what was compared by then is compared again, without a new fetch.
    #[tokio::test]
    async fn a_new_installed_version_is_compared_again_without_a_fetch() {
        let top = std::env::temp_dir().join(format!("botd-update-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&top);
        let (origin, src) = (top.join("origin"), top.join("src"));
        std::fs::create_dir_all(&origin).unwrap();
        let git = |dir: &Path, args: &[&str]| {
            let out = std::process::Command::new("git").arg("-C").arg(dir).args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        };
        let commit = |name: &str| {
            git(&origin, &["commit", "-q", "--allow-empty", "-m", name]);
            git(&origin, &["rev-parse", "HEAD"])
        };
        git(&origin, &["init", "-q", "-b", "main"]);
        let [one, two, three] = ["one", "two", "three"].map(commit);
        git(&top, &["clone", "-q", "origin", "src"]);
        let install = |sha: &str| std::fs::write(top.join("installed.json"), json!({ "commit": &sha[..7] }).to_string()).unwrap();
        let up = Updater { dir: top.clone(), src, state: top.clone(), check: Default::default(), job: Mutex::new(Job::Idle) };
        let is = |v: &Value, inst: &str, count: u64| assert_eq!((&v["available"], &v["installed"], &v["tip"], &v["count"]), (&json!(count > 0), &json!(inst), &json!(three), &json!(count)), "{v}");

        install(&one);
        let first = up.check().await;
        is(&first, &one, 2);
        commit("four"); // not seen before the next fetch, an hour later
        assert_eq!(up.check().await, first);
        install(&two);
        let later = up.check().await;
        is(&later, &two, 1);
        assert_eq!((&later["commits"][0]["subject"], &later["checked_at"]), (&json!("three"), &first["checked_at"]));
        install(&three);
        is(&up.check().await, &three, 0);

        // A fetch that failed isn't tried again either, and still says so.
        *up.check.lock().await = None;
        std::fs::rename(&origin, top.join("away")).unwrap();
        let lost = up.check().await;
        assert_eq!(lost["error"], "Couldn't fetch origin/main");
        std::fs::rename(top.join("away"), &origin).unwrap();
        install(&two);
        assert_eq!(up.check().await, lost);
        // An hour later it is fetched.
        up.check.lock().await.as_mut().unwrap().at -= 3_600_000;
        assert_eq!(up.check().await["count"], 2);
        let _ = std::fs::remove_dir_all(&top);
    }

    #[test]
    fn conf_like_deploy_py() {
        let conf = "# c\nSTATE = $HOME/.local/state/x # note\nSRC=relative\nNEW_DIR=$HOME/n\n";
        assert_eq!(conf_value(conf, "/h", "STATE"), Some("/h/.local/state/x".into()));
        assert_eq!(conf_value(conf, "/h", "SRC"), None, "relative paths are refused");
        assert_eq!(conf_value(conf, "/h", "TAG"), None);
    }
}
