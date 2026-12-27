//! The only contract between the server and a harness (Claude Code, Codex, Pi).
//! Each adapter builds a command line and maps the harness's JSON lines to `AgentEvent`s.
//! Spawning, streaming, stopping, and exit handling are shared here.

mod claude;
mod codex;
mod pi;

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use crate::NoSecrets;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, watch};
use tokio::time::{Duration, Instant};

/// Bytes of a harness's stderr kept for its error message.
const STDERR_TAIL: usize = 4096;
/// With a note still unread after an answer, how long the harness may say nothing before its stdin closes anyway.
const NOTE_WAIT: Duration = if cfg!(test) { Duration::from_millis(300) } else { Duration::from_secs(60) };

pub enum AgentEvent {
    /// Harness session to resume next time.
    Session(String),
    /// Streaming piece of the current text block.
    TextDelta(String),
    /// A finished text block: one chat bubble.
    Text(String),
    /// The agent started using a tool.
    /// `does`: what it is for, see `activity.rs`. `act`: what `guard.rs` keeps of it, with `RunInput::watch`.
    Tool { name: String, detail: String, does: &'static str, act: Option<crate::guard::Act> },
    /// A tool ended. Comes with `Activity`, which is what counts for never repeating a run.
    ToolDone,
    /// Anything else besides text, including events this adapter doesn't know: the run may have changed something.
    Activity,
    Error(String),
    /// The harness got past its earlier errors, e.g. by retrying: they no longer count.
    Recovered,
    /// The model's service refused a call and the harness will try again: which try of how many, and in how many ms.
    /// None: the model answers again. Not activity: nothing ran.
    Retrying(Option<Retry>),
    /// How much of a usage window is used, as the harness reports it with a run. `utilization` is 0 to 1, `resets_at` seconds.
    /// `extra`: the plan is used up, but the run goes on with paid credits.
    RateLimit { window: String, utilization: f64, resets_at: i64, status: String, extra: bool },
    /// The harness compacted the conversation. Claude Code then records the system prompt of this run as its new one.
    Compacted,
    /// Tokens this run used: `input` counts every input token, `cached` the part of it read from cache.
    /// `cost_usd` is what the API would charge, not what a subscription pays. Not activity: nothing ran.
    Usage { input: u64, output: u64, cached: u64, cost_usd: Option<f64> },
    /// More about the run's usage so far, for harnesses that tell it. Sent with `Usage`; the last one counts.
    Detail(Box<UsageDetail>),
    /// The harness read the note with this id (see `Adapter::note_line`). Not activity: it only read.
    NoteRead(String),
    /// It gave its answer, and goes on only for a note it hasn't read yet. `stuck`: there was one, and it stays silent.
    /// Whoever holds the other end of `RunInput::notes` drops it when no more come: the harness then ends.
    Answered { stuck: bool },
    /// It gave its answer, and lives on only for commands it left in the background. It still reads notes.
    /// `Retrying(None)` when the model goes on, `Answered` when no command is left.
    Parked,
}

/// What a harness doesn't tell is None.
#[derive(Default, Clone, Debug, PartialEq)]
pub struct Retry {
    pub attempt: Option<u64>,
    pub max: Option<u64>,
    pub wait_ms: Option<u64>,
}

/// What only some harnesses tell about a run's usage. None or empty means unknown, never a guess.
#[derive(Default, Clone, Debug, PartialEq)]
pub struct UsageDetail {
    /// The totals come from the harness's final report. Otherwise they are a lower bound: the run was cut short.
    pub complete: bool,
    /// Input tokens written to the cache (also part of `Usage.input`).
    pub cache_create: Option<u64>,
    /// A cost that counts every run of the session so far, not only this one (Claude Code's). A harness that reports the cost of one
    /// run needs a field of its own: the server takes the step from the last value.
    pub cost_cum: Option<f64>,
    /// Models that answered, as the harness names them (not the one the Bot is set to).
    pub models: Vec<String>,
    /// One per model call, in order.
    pub turns: Vec<Turn>,
    /// Per tool: results seen and their size in bytes.
    pub tools: std::collections::BTreeMap<String, (u64, u64)>,
    pub compactions: u32,
}

/// One model call: the context it read, and what the tools answered after it.
#[derive(Default, Clone, Debug, PartialEq)]
pub struct Turn {
    pub ctx: u64,
    pub create: u64,
    pub read: u64,
    pub output: u64,
    pub tool_bytes: u64,
}

pub struct RunInput {
    pub prompt: String,
    /// Bot identity, rules, and memory. Rebuilt every run.
    pub system: String,
    /// None = start a new harness session.
    pub session_id: Option<String>,
    /// Go on in a copy of `session_id` with this new id, since another run is at work in that one (`Adapter::forks`).
    pub fork_to: Option<String>,
    pub cwd: PathBuf,
    pub model: Option<String>,
    /// Reasoning effort, in the harness's own words (e.g. "high").
    pub effort: Option<String>,
    /// What to load on top of the instructions; None = everything. Only some harnesses can apply it.
    pub profile: Option<crate::profile::Profile>,
    /// The connectors of the user's AI account. Without them Claude Code loads no MCP server at all.
    pub connectors: bool,
    pub env: HashMap<String, String>,
    /// Tokens in the conversation at which the harness compacts it (`compact_tokens`). None: as the harness does by itself.
    pub compact_at: Option<i64>,
    /// A private folder for this Bot's harness files.
    pub state_dir: PathBuf,
    /// Lines for a harness that reads notes while it works (`Adapter::steers`): its stdin stays open until the sender is gone.
    pub notes: Option<mpsc::UnboundedReceiver<String>>,
    /// Only talk, in at most this many output tokens (`Adapter::talks`, ADR 0035). A `Tool` event then means that it could do
    /// more than that, and `TOO_LONG` that it goes on past them: whoever runs it stops it at either. None: a normal run.
    pub talk: Option<u64>,
    /// Tell which tools are actions (`guard_mode`). Changes nothing of how the harness starts.
    pub watch: bool,
}

/// The error of a `RunInput::talk` run that reached its limit and calls the model again.
pub const TOO_LONG: &str = "The answer was too long";

/// How to start a harness. Everyone on the machine can read `args` (`ps`): the message and the instructions go in the other two.
#[derive(Default)]
pub struct Launch {
    pub args: Vec<String>,
    /// Written to stdin, which is then closed, unless `RunInput::notes` follow. None = no stdin.
    pub stdin: Option<String>,
    /// A private file that `args` names: where, and its text. Gone when the run ends.
    pub file: Option<(PathBuf, String)>,
    /// Variables of the harness's own, on top of `RunInput::env`.
    pub env: Vec<(&'static str, String)>,
}

/// Where a Bot's instructions are while a run needs them, in its `state_dir`.
pub const INSTRUCTIONS_DIR: &str = "instructions";

/// A file only this user can read, in a folder only this user can open; deleted on drop.
struct PrivateFile(PathBuf);

impl PrivateFile {
    fn new(path: PathBuf, text: &str) -> std::io::Result<PrivateFile> {
        use std::io::Write;
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
        if let Some(dir) = path.parent() {
            std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
        }
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path)?;
        let file = PrivateFile(path); // from here a failed write deletes it too
        f.write_all(text.as_bytes())?;
        Ok(file)
    }
}

impl Drop for PrivateFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub trait Adapter: Send {
    fn bin(&self) -> &'static str;
    /// The command line and what goes with it. May emit events up front (e.g. a session id it chose).
    fn launch(&mut self, input: &RunInput, out: &mut Vec<AgentEvent>) -> Launch;
    /// Map one JSON line from the harness to zero or more events.
    fn on_event(&mut self, e: &Value, out: &mut Vec<AgentEvent>);
    /// Does a system prompt given on resume reach the session? Claude Code and Codex fix it when the session starts, so what
    /// changed travels with the next message (see `prompt.rs`). True for a harness not checked yet, so nothing is injected twice.
    fn applies_system_on_resume(&self) -> bool {
        true
    }
    /// Must the instructions of a new session go in its first message, not the system prompt? Checked on Codex: instructions in the
    /// system prompt beat any later update in a message, even one that says it is newer. In the first message they are equals,
    /// and an update replaces them (checked: memory and a full replacement both followed). Such an adapter ignores `RunInput::system`.
    fn instructions_in_message(&self) -> bool {
        false
    }
    /// Can it read a note from the user while it works?
    fn steers(&self) -> bool {
        false
    }
    /// A note as its stdin wants it, for one that `steers`. `id` comes back in `NoteRead`.
    fn note_line(&self, _id: &str, _text: &str) -> String {
        String::new()
    }
    /// Can it go on in a copy of a session that another run still uses (`RunInput::fork_to`)?
    fn forks(&self) -> bool {
        false
    }
    /// Can it run with no tool at all, and prove it (`RunInput::talk`)?
    fn talks(&self) -> bool {
        false
    }
    /// The stream ended: what is still owed, e.g. the usage of a run that was cut short.
    fn finish(&mut self, _out: &mut Vec<AgentEvent>) {}
    /// Models this harness can run here, with their reasoning efforts. Blocking.
    fn models(&self) -> Vec<ModelOption>;
    /// Whether a run that only wrote text may run again (at the limit, or with its session lost).
    fn may_repeat(&self) -> bool {
        true
    }
    /// How much of the subscription's usage windows is used: `{five_hour?, week?, seen_at}`, each
    /// window `{used_percent, resets?|resets_at?}`. None if the harness can't tell. Blocking.
    fn limits(&self) -> Option<Value> {
        None
    }
    /// For how many minutes `limits` tells enough to work alone at night. None: never.
    fn limits_age(&self) -> Option<i64> {
        None
    }
    /// Why its work might be charged on top of a subscription, or None if it looks covered: night work starts only then. Blocking.
    fn paid(&self) -> Option<String> {
        Some("can't tell that it runs on a plan".into())
    }
    /// Skills and MCP servers set up for this harness on this server: `{skills: [{name, description}],
    /// mcp: [{name, kind: url|command}]}`. Never their config values. Blocking.
    fn tools(&self) -> Value {
        tool_list(Path::new(""), vec![])
    }
}

/// The skills in `dir` (each folder with a SKILL.md, links followed) and the MCP servers
/// (name, has a URL), both by name.
pub fn tool_list(dir: &Path, mut mcp: Vec<(String, bool)>) -> Value {
    let mut skills: Vec<(String, String)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .take(MAX_ENTRIES)
        .flatten()
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .filter_map(|e| {
            // The front matter is at the top: 64 KB is plenty.
            let text = String::from_utf8_lossy(&read_capped(&e.path().join("SKILL.md"), 64 << 10, false, None)?).into_owned();
            let name = front_matter(&text, "name").unwrap_or_else(|| e.file_name().to_string_lossy().into());
            Some((name, front_matter(&text, "description").unwrap_or_default().chars().take(300).collect()))
        })
        .collect();
    skills.sort();
    mcp.sort();
    let skills: Vec<Value> = skills.into_iter().map(|(name, description)| json!({ "name": name, "description": description })).collect();
    let mcp: Vec<Value> = mcp.into_iter().map(|(name, url)| json!({ "name": name, "kind": if url { "url" } else { "command" } })).collect();
    json!({ "skills": skills, "mcp": mcp })
}

/// The most entries read from one folder of skills or sessions.
pub const MAX_ENTRIES: usize = 5000;

/// The most bytes of a harness config read; one cut short fails to parse and lists nothing.
pub const CONFIG_MAX: u64 = 8 << 20;

/// At most `max` bytes of a regular file: its start, or with `tail` its end. Never through a link
/// as the file itself, never waiting on a FIFO, never reading a device. With `root`, only a file whose
/// real path, as opened, is under `root` opened as a folder, not a link: a folder on the way, or
/// `root` itself, swapped for a link leads nowhere.
pub fn read_capped(path: &Path, max: u64, tail: bool, root: Option<&Path>) -> Option<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    use std::os::unix::fs::OpenOptionsExt;
    use std::os::fd::AsRawFd;
    let mut f = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path).ok()?;
    if let Some(root) = root {
        // The open file's own path and root's: no window between the check and the read.
        let fd_path = |f: &std::fs::File| std::fs::read_link(format!("/proc/self/fd/{}", f.as_raw_fd())).ok();
        let dir = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY).open(root).ok()?;
        fd_path(&f)?.starts_with(fd_path(&dir)?).then_some(())?;
    }
    let len = f.metadata().ok().filter(|m| m.is_file())?.len();
    if tail {
        f.seek(SeekFrom::Start(len.saturating_sub(max))).ok()?;
    }
    let mut buf = Vec::new();
    f.take(max).read_to_end(&mut buf).ok()?;
    Some(buf)
}

/// One key of a SKILL.md's front matter: its line, or with `>` or `|` the indented lines after it.
fn front_matter(text: &str, key: &str) -> Option<String> {
    let mut lines = text.lines();
    (lines.next()?.trim() == "---").then_some(())?;
    let lines: Vec<&str> = lines.take_while(|l| l.trim() != "---").collect();
    let i = lines.iter().position(|l| l.strip_prefix(key).is_some_and(|r| r.starts_with(':')))?;
    let v = lines[i][key.len() + 1..].trim();
    if v.starts_with(['>', '|']) {
        let block = lines[i + 1..].iter().take_while(|l| l.starts_with([' ', '\t']) || l.trim().is_empty());
        return Some(block.map(|l| l.trim()).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" "));
    }
    let unquoted = ['"', '\''].iter().find_map(|q| v.strip_prefix(*q)?.strip_suffix(*q));
    Some(unquoted.unwrap_or(v).to_string())
}

#[derive(Clone, serde::Serialize)]
pub struct ModelOption {
    pub id: String,
    pub label: String,
    /// Efforts this model accepts. Empty = no effort setting.
    pub efforts: Vec<String>,
    /// Other names the harness accepts for this model (e.g. "opus").
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
}

/// Model lists, cached for 10 minutes per harness (listing can take a second).
pub fn models(name: &str) -> Vec<ModelOption> {
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    type Cache = HashMap<String, (Instant, Vec<ModelOption>)>;
    static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
    if let Some((at, list)) = CACHE.lock().unwrap().get_or_insert_default().get(name)
        && at.elapsed() < Duration::from_secs(600)
        && !list.is_empty()
    {
        return list.clone();
    }
    let list = get(name).map(|a| a.models()).unwrap_or_default();
    CACHE.lock().unwrap().get_or_insert_default().insert(name.into(), (Instant::now(), list.clone()));
    list
}

/// Usage windows, cached for 5 minutes per harness, also when there are none. One reader at a
/// time: two pages opening together start one `claude`, and the second doesn't wait for it.
pub fn limits(name: &str) -> Option<Value> {
    cached_limits(name, || get(name).and_then(|a| a.limits()))
}

/// The lock is never held while reading: whoever comes during a refresh gets what was there
/// before, or nothing, at once.
fn cached_limits(name: &str, read: impl FnOnce() -> Option<Value>) -> Option<Value> {
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    /// Per harness: when last read, what, and whether a read is going on.
    type Cache = HashMap<String, (Option<Instant>, Option<Value>, bool)>;
    static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
    let lock = || CACHE.lock().unwrap_or_else(|e| e.into_inner());
    // LIMITS_CACHE_SECS is for the tests.
    let keep = Duration::from_secs(std::env::var("LIMITS_CACHE_SECS").ok().and_then(|s| s.parse().ok()).unwrap_or(300));
    {
        let mut cache = lock();
        let entry = cache.get_or_insert_default().entry(name.into()).or_default();
        if entry.2 || entry.0.is_some_and(|at| at.elapsed() < keep) {
            return entry.1.clone();
        }
        entry.2 = true;
    }
    // A panic counts as no data, so the read always ends and the next one may start.
    let v = std::panic::catch_unwind(std::panic::AssertUnwindSafe(read)).ok().flatten();
    lock().get_or_insert_default().insert(name.into(), (Some(Instant::now()), v.clone(), false));
    v
}

/// The stdout of a command that ended within `limit`, at most 1 MB; None otherwise. It runs in a
/// group of its own, killed whole at the end, and stdout is read with the deadline: a child left
/// holding it never keeps us waiting.
pub fn run_limited(mut cmd: std::process::Command, limit: std::time::Duration) -> Option<Vec<u8>> {
    use std::io::Read;
    use std::os::fd::AsRawFd;
    use std::os::unix::process::CommandExt;
    use std::time::{Duration, Instant};
    const MAX: usize = 1 << 20;
    let mut child = cmd.process_group(0).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut out = child.stdout.take()?;
    let deadline = Instant::now() + limit;
    let (mut buf, mut chunk) = (Vec::new(), [0u8; 8192]);
    let done = loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break false;
        }
        let mut p = libc::pollfd { fd: out.as_raw_fd(), events: libc::POLLIN, revents: 0 };
        // SAFETY: one valid pollfd, for the length of the call.
        let ready = unsafe { libc::poll(&mut p, 1, left.min(Duration::from_millis(100)).as_millis() as i32) };
        if ready < 0 {
            continue; // interrupted: poll again, never a read that could block
        }
        if ready == 0 {
            // Nothing to read: if the command has ended, what it wrote is all here.
            match child.try_wait() {
                Ok(Some(_)) => break true,
                Ok(None) => continue,
                Err(_) => break false,
            }
        }
        match out.read(&mut chunk) {
            Ok(0) => break true,
            Ok(n) if buf.len() + n <= MAX => buf.extend_from_slice(&chunk[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            _ => break false,
        }
    };
    // SAFETY: a plain signal to the group the command leads.
    unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL) };
    let _ = child.wait();
    done.then_some(buf)
}

/// Runs a command and returns its stdout, or "" if it fails.
pub fn output(bin: &str, args: &[&str]) -> String {
    std::process::Command::new(bin)
        .no_secrets()
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default()
}

/// The first of these variables that its processes would inherit, as a reason for `Adapter::paid`.
fn paid_key(names: &[&str]) -> Option<String> {
    names.iter().find(|n| crate::inherited(n)).map(|n| format!("{n} is set: add it to CHILD_ENV_DENY"))
}

/// To add a harness: write one adapter file and list it here.
pub const NAMES: [&str; 3] = ["claude", "codex", "pi"];

pub fn get(name: &str) -> Option<Box<dyn Adapter>> {
    match name {
        "claude" => Some(Box::new(claude::Claude::default())),
        "codex" => Some(Box::new(codex::Codex::default())),
        "pi" => Some(Box::new(pi::Pi)),
        _ => None,
    }
}

/// Harnesses whose CLI is on PATH.
pub fn installed() -> Vec<&'static str> {
    NAMES
        .into_iter()
        .filter(|n| {
            let bin = get(n).unwrap().bin();
            std::process::Command::new("sh")
                .no_secrets()
                .args(["-c", &format!("command -v {bin}")])
                .stdout(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        })
        .collect()
}

/// Why a run was cut short.
pub type AbortReason = Option<&'static str>;

/// Runs the harness, calling `emit` for every event, until it exits or `abort` fires.
pub async fn run(
    mut adapter: Box<dyn Adapter>,
    mut input: RunInput,
    mut abort: watch::Receiver<AbortReason>,
    mut emit: impl FnMut(AgentEvent),
) {
    if abort.borrow().is_some() {
        return; // stopped before it began
    }
    let mut out = Vec::new();
    let Launch { args, stdin, file, env } = adapter.launch(&input, &mut out);
    out.drain(..).for_each(&mut emit);
    let _file = match file.map(|(path, text)| PrivateFile::new(path, &text)).transpose() {
        Ok(f) => f,
        Err(e) => return emit(AgentEvent::Error(format!("Couldn't write the instructions for {}: {e}", adapter.bin()))),
    };

    let mut child = match Command::new(adapter.bin())
        .no_secrets()
        .args(&args)
        .current_dir(&input.cwd)
        .envs(&input.env)
        .envs(env)
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0) // own group, so stop kills the whole tree
        .kill_on_drop(true)
        .spawn()
    {
        Ok(c) => c,
        Err(e) => return emit(AgentEvent::Error(format!("Couldn't start {}: {e}", adapter.bin()))),
    };
    let pid = child.id();
    let notes = input.notes.take();
    let steered = notes.is_some();
    // Apart from the reading below: a message larger than the pipe never holds it up. A harness that ends without reading it tells its own error.
    let stdin_task = child.stdin.take().zip(stdin).map(|(mut pipe, text)| tokio::spawn(async move {
        let mut ok = pipe.write_all(text.as_bytes()).await.is_ok();
        if let Some(mut notes) = notes {
            while let (true, Some(line)) = (ok, notes.recv().await) {
                ok = pipe.write_all(line.as_bytes()).await.is_ok();
            }
        }
    }));

    let mut stderr = child.stderr.take().unwrap();
    // Only the end is shown, so only the end is kept: a chatty run can't fill memory.
    let mut stderr_task = tokio::spawn(async move {
        let (mut tail, mut buf) = (Vec::new(), [0u8; 8192]);
        while let Ok(n @ 1..) = stderr.read(&mut buf).await {
            tail.extend_from_slice(&buf[..n]);
            tail.drain(..tail.len().saturating_sub(STDERR_TAIL));
        }
        String::from_utf8_lossy(&tail).into_owned()
    });

    // JSON lines. Split only on "\n": some harnesses put U+2028 inside JSON strings.
    let mut lines = BufReader::new(child.stdout.take().unwrap()).split(b'\n');
    let mut saw_error = false;
    let mut aborted = false;
    let mut reading = true;
    let mut silent = None::<Instant>; // since an answer, until it reads a note: when to give up on it
    // Until the harness exits, not just until stdout ends: it may close stdout and live on, and a stop must still reach it.
    let status = loop {
        tokio::select! {
            line = lines.next_segment(), if reading => match line {
                Ok(Some(bytes)) => {
                    let Ok(v) = serde_json::from_slice::<Value>(&bytes) else { continue };
                    adapter.on_event(&v, &mut out);
                    silent = silent.map(|_| Instant::now() + NOTE_WAIT);
                    for e in out.drain(..) {
                        match e {
                            AgentEvent::Answered { .. } if steered => silent = Some(Instant::now() + NOTE_WAIT),
                            AgentEvent::NoteRead(_) => silent = None,
                            AgentEvent::Error(_) => saw_error = true,
                            AgentEvent::Recovered => saw_error = false,
                            _ => {}
                        }
                        emit(e);
                    }
                }
                _ => reading = false,
            },
            status = child.wait(), if !reading => break status,
            _ = tokio::time::sleep_until(silent.unwrap_or_else(Instant::now)), if silent.is_some() => {
                silent = None;
                emit(AgentEvent::Answered { stuck: true });
            }
            _ = abort.wait_for(|r| r.is_some()), if !aborted => {
                aborted = true;
                if let Some(pid) = pid {
                    kill_group(pid, "TERM");
                    tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(5)).await;
                        kill_group(pid, "KILL");
                    });
                }
            }
        }
    };
    adapter.finish(&mut out);
    out.drain(..).for_each(&mut emit);
    // A process the harness left behind may hold stdin open without reading it.
    if let Some(t) = stdin_task {
        t.abort();
    }
    // A process the harness left behind may still hold stderr open: don't wait on it past a few seconds.
    let stderr = tokio::time::timeout(Duration::from_secs(5), &mut stderr_task).await.ok().and_then(Result::ok).unwrap_or_default();
    stderr_task.abort();
    let ok = status.as_ref().is_ok_and(|s| s.success());
    if !ok && !saw_error && !aborted {
        let tail: Vec<&str> = stderr.trim().lines().rev().take(3).collect();
        let msg = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
        emit(AgentEvent::Error(if msg.is_empty() {
            format!("{} exited with {}", adapter.bin(), status.map(|s| s.to_string()).unwrap_or_default())
        } else {
            msg
        }));
    }
}

fn kill_group(pid: u32, signal: &str) {
    let _ = std::process::Command::new("kill")
        .no_secrets()
        .args([format!("-{signal}"), "--".into(), format!("-{pid}")])
        .stderr(Stdio::null())
        .status();
}

/// What a tool works on, for `activity::of`: its whole command, or its file.
pub fn does(tool: &str, input: &Value) -> &'static str {
    crate::activity::of(tool, ["command", "cmd", "file_path", "notebook_path", "path"].iter().find_map(|k| input[k].as_str()).unwrap_or(""))
}

/// One short line describing a tool call, for the "working" status.
pub fn describe(input: &Value) -> String {
    let v = ["command", "cmd", "file_path", "path", "url", "query", "pattern", "description"]
        .iter()
        .find_map(|k| input.get(*k));
    let s = match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(" "),
        _ => String::new(),
    };
    short(&s)
}

pub fn short(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(120).collect()
}

pub fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// A token count; missing or odd = 0, so a new harness version never breaks a run.
pub fn num(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_u64).unwrap_or(0)
}

pub fn new_uuid() -> String {
    let mut b = crate::random_bytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h = crate::login::hex(&b);
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whether these JSON lines tell that the harness did something besides writing text.
    fn acted(harness: &str, lines: &[&str]) -> bool {
        let mut a = get(harness).unwrap();
        let mut out = Vec::new();
        for l in lines {
            a.on_event(&serde_json::from_str(l).unwrap(), &mut out);
        }
        out.iter().any(|e| matches!(e, AgentEvent::Tool { .. } | AgentEvent::Activity))
    }

    #[test]
    fn front_matter_keys() {
        let text = "---\nname: alpha\ndescription: >\n  Does one thing\n  and another.\nother: \"q\"\n---\nname: not this\n";
        assert_eq!(front_matter(text, "name").as_deref(), Some("alpha"));
        assert_eq!(front_matter(text, "description").as_deref(), Some("Does one thing and another."));
        assert_eq!(front_matter(text, "other").as_deref(), Some("q"));
        assert_eq!(front_matter(text, "nam"), None);
        assert_eq!(front_matter("no front matter\nname: x", "name"), None);
    }

    #[test]
    fn only_plain_text_means_nothing_ran() {
        let text = [
            ("codex", r#"{"type":"thread.started","thread_id":"abc"}"#),
            ("codex", r#"{"type":"turn.started"}"#),
            ("codex", r#"{"type":"item.started","item":{"type":"reasoning","text":""}}"#),
            ("codex", r#"{"type":"item.completed","item":{"type":"reasoning","text":"hm"}}"#),
            ("codex", r#"{"type":"item.completed","item":{"type":"agent_message","text":"hi"}}"#),
            ("codex", r#"{"type":"item.completed","item":{"type":"error","message":"warning"}}"#),
            ("codex", r#"{"type":"turn.completed","usage":{}}"#),
            ("codex", r#"{"type":"turn.failed","error":{"message":"rate limit reached"}}"#),
            ("codex", r#"{"type":"error","message":"Reconnecting... 1/5"}"#),
            ("claude", r#"{"type":"system","subtype":"init","session_id":"x"}"#),
            ("claude", r#"{"type":"system","subtype":"api_retry","attempt":1}"#),
            ("claude", r#"{"type":"rate_limit_event","rate_limit_info":{}}"#),
            ("claude", r#"{"type":"stream_event","event":{"type":"message_start","message":{}}}"#),
            ("claude", r#"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"thinking"}}}"#),
            ("claude", r#"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"text"}}}"#),
            ("claude", r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"h"}}}"#),
            ("claude", r#"{"type":"stream_event","event":{"type":"content_block_stop"}}"#),
            ("claude", r#"{"type":"stream_event","event":{"type":"message_delta","delta":{}}}"#),
            ("claude", r#"{"type":"stream_event","event":{"type":"message_stop"}}"#),
            ("claude", r#"{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"hm"},{"type":"text","text":"hi"}]}}"#),
            ("claude", r#"{"type":"result","is_error":true,"result":"rate limit reached"}"#),
            ("claude", r#"{"type":"result","is_error":false,"result":"hi"}"#),
            ("claude", CLAUDE_RESULT),
            ("codex", CODEX_TURN),
            ("pi", r#"{"type":"session","id":"s"}"#),
            ("pi", r#"{"type":"agent_start"}"#),
            ("pi", r#"{"type":"turn_start"}"#),
            ("pi", r#"{"type":"message_start","message":{"role":"user","content":[{"type":"text","text":"go"}]}}"#),
            ("pi", r#"{"type":"message_end","message":{"role":"user","content":[{"type":"text","text":"go"}]}}"#),
            ("pi", r#"{"type":"message_start","message":{"role":"assistant","content":[]}}"#),
            ("pi", r#"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"h"}}"#),
            ("pi", r#"{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"h"}}"#),
            ("pi", r#"{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"hi"}],"stopReason":"stop"}}"#),
            ("pi", r#"{"type":"message_end","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"rate limit"}}"#),
            ("pi", r#"{"type":"turn_end","message":{},"toolResults":[]}"#),
            ("pi", r#"{"type":"auto_retry_start","attempt":1}"#),
            ("pi", r#"{"type":"agent_end","messages":[]}"#),
            ("pi", r#"{"type":"agent_end","messages":[{"role":"user","content":[{"type":"text","text":"go"}]},{"role":"assistant","content":[{"type":"text","text":"hi"}]}]}"#),
        ];
        for (h, l) in text {
            assert!(!acted(h, &[l]), "{h}: {l}");
        }
    }

    // Usage as Claude Code 2.1 and Codex 0.178 wrote it in real sessions here (values and keys
    // copied; the result line around it follows the stream-json format, see 02-implementazione-P4-C1.md).
    const CLAUDE_RESULT: &str = r#"{"type":"result","subtype":"success","is_error":false,"duration_ms":4210,"num_turns":1,"result":"hi","session_id":"x","total_cost_usd":0.1834,"usage":{"input_tokens":2,"cache_creation_input_tokens":28318,"cache_read_input_tokens":11852,"output_tokens":75,"output_tokens_details":{"thinking_tokens":21},"server_tool_use":{"web_search_requests":0,"web_fetch_requests":0},"service_tier":"standard","cache_creation":{"ephemeral_1h_input_tokens":28318,"ephemeral_5m_input_tokens":0}}}"#;
    const CODEX_TURN: &str = r#"{"type":"turn.completed","usage":{"input_tokens":12840,"cached_input_tokens":9472,"output_tokens":87}}"#;

    fn usage(a: &mut Box<dyn Adapter>, line: &str) -> Vec<(u64, u64, u64, Option<f64>)> {
        let mut out = Vec::new();
        a.on_event(&serde_json::from_str(line).unwrap(), &mut out);
        out.into_iter()
            .filter_map(|e| match e {
                AgentEvent::Usage { input, output, cached, cost_usd } => Some((input, output, cached, cost_usd)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn usage_from_real_lines() {
        let mut claude = get("claude").unwrap();
        assert_eq!(usage(&mut claude, CLAUDE_RESULT), [(2 + 28318 + 11852, 75, 11852, Some(0.1834))]);
        // An error result still used tokens; a result without usage tells nothing.
        let failed = CLAUDE_RESULT.replace(r#""is_error":false"#, r#""is_error":true"#);
        assert_eq!(usage(&mut claude, &failed).len(), 1);
        assert!(usage(&mut claude, r#"{"type":"result","is_error":false}"#).is_empty());

        let mut codex = get("codex").unwrap();
        assert_eq!(usage(&mut codex, CODEX_TURN), [(12840, 87, 9472, None)]);
        assert_eq!(usage(&mut codex, r#"{"type":"turn.completed","usage":{}}"#), [(0, 0, 0, None)]);
    }

    /// A resumed Codex thread reports its running totals: a run counts only what it added.
    /// The session file holds the real token_count lines of the thread's first run.
    #[test]
    fn resumed_codex_counts_only_its_own_tokens() {
        let home = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/codex-home");
        let input = |session: Option<&str>| RunInput {
            prompt: "go".into(),
            system: String::new(),
            session_id: session.map(String::from), fork_to: None,
            cwd: home.clone(),
            model: None,
            effort: None,
            profile: None,
            connectors: true,
            env: HashMap::from([("CODEX_HOME".to_string(), home.display().to_string())]),
            state_dir: home.clone(),
            notes: None,
            compact_at: None,
            talk: None,
            watch: false,
        };
        let mut codex = get("codex").unwrap();
        codex.launch(&input(Some("01a283a4-53ad-7391-ae66-8081678542a8")), &mut Vec::new());
        // The next run's real totals, then a second turn in the same run.
        let turn = |i: u64, c: u64, o: u64| format!(r#"{{"type":"turn.completed","usage":{{"input_tokens":{i},"cached_input_tokens":{c},"output_tokens":{o}}}}}"#);
        assert_eq!(usage(&mut codex, &turn(41049, 35295, 131)), [(41049 - 25829, 131 - 123, 35295 - 22309, None)]);
        assert_eq!(usage(&mut codex, &turn(56431, 40000, 140)), [(56431 - 41049, 9, 40000 - 35295, None)]);
        // A thread with no session file here: its totals so far are unknown, so its first turn counts nothing.
        let mut codex = get("codex").unwrap();
        codex.launch(&input(Some("no-such-thread")), &mut Vec::new());
        assert!(usage(&mut codex, &turn(100, 50, 5)).is_empty());
        assert_eq!(usage(&mut codex, &turn(130, 60, 9)), [(30, 4, 10, None)]);
        // Connectors off: also when a thread goes on.
        let args = codex.launch(&RunInput { connectors: false, ..input(Some("t")) }, &mut Vec::new()).args.join(" ");
        assert!(args.starts_with("exec resume ") && args.ends_with(" --disable apps -- t -"), "{args}");
        let args = codex.launch(&RunInput { compact_at: Some(150_000), ..input(None) }, &mut Vec::new()).args.join(" ");
        assert!(args.ends_with(" -c model_auto_compact_token_limit=150000 -- -"), "{args}");
    }

    // The Reviewer's cases (03-review-C1.md): base (100,50,10) in the session file, then the run's totals.
    const BASE: &str = r#"{"input_tokens":100,"cached_input_tokens":50,"output_tokens":10}"#;

    fn token_count(t: &str) -> String {
        format!(r#"{{"type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{t}}}}}}}"#) + "\n"
    }

    /// Usage of one resumed Codex turn, with this session file.
    fn codex_resumed(case: &str, file: &[u8], i: u64, c: u64, o: u64) -> Vec<(u64, u64, u64, Option<f64>)> {
        let home = std::env::temp_dir().join(format!("superbot-codex-{}-{case}", std::process::id()));
        let dir = home.join("sessions/2026/12/18");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("rollout-x-t.jsonl"), file).unwrap();
        let input = RunInput {
            prompt: "go".into(),
            system: String::new(),
            session_id: Some("t".into()),
            fork_to: None,
            cwd: home.clone(),
            model: None,
            effort: None,
            profile: None,
            connectors: true,
            env: HashMap::from([("CODEX_HOME".to_string(), home.display().to_string())]),
            state_dir: home.clone(),
            notes: None,
            compact_at: None,
            talk: None,
            watch: false,
        };
        let mut codex = get("codex").unwrap();
        codex.launch(&input, &mut Vec::new());
        let got = usage(&mut codex, &format!(r#"{{"type":"turn.completed","usage":{{"input_tokens":{i},"cached_input_tokens":{c},"output_tokens":{o}}}}}"#));
        std::fs::remove_dir_all(&home).unwrap();
        got
    }

    #[test]
    fn codex_base_survives_a_later_null_total() {
        let file = token_count(BASE) + &token_count("null");
        assert_eq!(codex_resumed("null", file.as_bytes(), 120, 60, 15), [(20, 5, 10, None)]);
    }

    #[test]
    fn codex_base_survives_a_cut_utf8_tail() {
        let mut file = token_count(BASE).into_bytes();
        file.extend_from_slice(&[b'{', b'"', 0xe2, 0x82]);
        assert_eq!(codex_resumed("utf8", &file, 120, 60, 15), [(20, 5, 10, None)]);
    }

    #[test]
    fn codex_one_counter_down_keeps_the_others_deltas() {
        // Only cached went down: it is unknown (0), input and output keep their deltas.
        assert_eq!(codex_resumed("partial", token_count(BASE).as_bytes(), 120, 40, 15), [(20, 5, 0, None)]);
        // All went down: a new thread start, its totals are its own.
        assert_eq!(codex_resumed("reset", token_count(BASE).as_bytes(), 30, 20, 4), [(30, 4, 20, None)]);
    }

    #[test]
    fn codex_without_a_valid_base_counts_nothing() {
        assert!(codex_resumed("nobase", token_count("null").as_bytes(), 120, 60, 15).is_empty());
        assert!(codex_resumed("corrupt", b"{\"type\":\"event_msg\",\"payl", 120, 60, 15).is_empty());
    }

    #[test]
    fn anything_else_means_something_ran() {
        let ran = [
            ("codex", r#"{"type":"item.started","item":{"type":"command_execution","command":"ls"}}"#),
            ("codex", r#"{"type":"item.completed","item":{"type":"command_execution","command":"ls","status":"completed"}}"#),
            ("codex", r#"{"type":"item.completed","item":{"type":"file_change","changes":[],"status":"completed"}}"#),
            ("codex", r#"{"type":"item.updated","item":{"type":"mcp_tool_call","server":"s","tool":"t"}}"#),
            ("codex", r#"{"type":"item.completed","item":{"type":"web_search","query":"q"}}"#),
            ("codex", r#"{"type":"item.completed","item":{"type":"todo_list","items":[]}}"#),
            ("codex", r#"{"type":"item.completed","item":{"type":"brand_new"}}"#),
            ("codex", r#"{"type":"item.completed","item":{}}"#),
            ("codex", r#"{"type":"something.new"}"#),
            ("codex", r#"{}"#),
            ("claude", r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{}}]}}"#),
            ("claude", r#"{"type":"assistant","message":{"content":[{"type":"server_tool_use","name":"web_search"}]}}"#),
            ("claude", r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}}"#),
            ("claude", r#"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"tool_use"}}}"#),
            ("claude", r#"{"type":"stream_event","event":{"type":"something_new"}}"#),
            ("claude", r#"{"type":"system","subtype":"hook_response"}"#),
            ("claude", r#"{"type":"something_new"}"#),
            ("pi", r#"{"type":"tool_execution_start","toolName":"bash","args":{}}"#),
            ("pi", r#"{"type":"tool_execution_update","toolName":"bash"}"#),
            ("pi", r#"{"type":"tool_execution_end","toolName":"bash","result":{}}"#),
            ("pi", r#"{"type":"message_update","assistantMessageEvent":{"type":"toolcall_end"}}"#),
            ("pi", r#"{"type":"message_end","message":{"role":"assistant","content":[{"type":"toolCall","name":"bash"}],"stopReason":"toolUse"}}"#),
            ("pi", r#"{"type":"message_end","message":{"role":"toolResult","content":[]}}"#),
            ("pi", r#"{"type":"turn_end","message":{},"toolResults":[{}]}"#),
            ("pi", r#"{"type":"something_new"}"#),
            ("pi", r#"{"type":"agent_end","messages":[{"role":"toolResult","toolName":"bash","content":[]}]}"#),
            ("pi", r#"{"type":"agent_end","messages":[{"role":"assistant","content":[{"type":"toolCall","name":"bash"}]}]}"#),
        ];
        for (h, l) in ran {
            assert!(acted(h, &[l]), "{h}: {l}");
        }
    }
}

#[cfg(test)]
mod bounded_reads {
    use super::*;

    /// A FIFO, a link to /dev/zero, and a huge sparse SKILL.md are never waited on nor read whole.
    #[test]
    fn special_and_huge_skill_files_are_skipped_or_cut() {
        let dir = std::env::temp_dir().join(format!("skills-special-{}", std::process::id()));
        for d in ["fifo", "zero", "big", "ok"] {
            std::fs::create_dir_all(dir.join(d)).unwrap();
        }
        assert!(std::process::Command::new("mkfifo").arg(dir.join("fifo/SKILL.md")).status().unwrap().success());
        std::os::unix::fs::symlink("/dev/zero", dir.join("zero/SKILL.md")).unwrap();
        let big = std::fs::File::create(dir.join("big/SKILL.md")).unwrap();
        std::os::unix::fs::FileExt::write_at(&big, b"---\nname: big\ndescription: d\n---\n", 0).unwrap();
        big.set_len(8 << 30).unwrap();
        std::fs::write(dir.join("ok/SKILL.md"), "---\nname: ok\ndescription: fine\n---\n").unwrap();
        let started = std::time::Instant::now();
        let names: Vec<Value> = tool_list(&dir, vec![])["skills"].as_array().unwrap().iter().map(|s| s["name"].clone()).collect();
        assert_eq!(names, [json!("big"), json!("ok")]);
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Reviewer's case: the command leaves a child holding its stdout. What it wrote comes back
    /// at once; one that outlives the limit comes back empty within it, its whole group gone.
    #[test]
    fn a_limited_run_never_waits_for_a_child_holding_stdout() {
        let sh = |script: &str| {
            let mut c = std::process::Command::new("sh");
            c.args(["-c", script]);
            c
        };
        let started = std::time::Instant::now();
        let out = run_limited(sh("echo done; sleep 1 &"), std::time::Duration::from_secs(5));
        assert_eq!(out.as_deref(), Some(&b"done\n"[..]));
        assert!(started.elapsed() < std::time::Duration::from_millis(800), "{:?}", started.elapsed());

        let pid_file = std::env::temp_dir().join(format!("limited-{}", std::process::id()));
        let started = std::time::Instant::now();
        let script = format!("sleep 3 & echo $! > {}; echo partial; wait", pid_file.display());
        assert_eq!(run_limited(sh(&script), std::time::Duration::from_millis(200)), None);
        assert!(started.elapsed() < std::time::Duration::from_millis(800), "{:?}", started.elapsed());
        let pid = std::fs::read_to_string(&pid_file).unwrap();
        std::fs::remove_file(&pid_file).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(200));
        let state = std::fs::read_to_string(format!("/proc/{}/stat", pid.trim())).unwrap_or_default();
        assert!(state.is_empty() || state.contains(") Z"), "the child is gone: {state}");
    }

    /// A refresh that takes long holds up nobody: others get what was there before, or nothing.
    #[test]
    fn a_slow_refresh_blocks_no_one() {
        let slow = std::thread::spawn(|| cached_limits("slow-test", || {
            std::thread::sleep(std::time::Duration::from_millis(600));
            Some(json!(1))
        }));
        std::thread::sleep(std::time::Duration::from_millis(100));
        let started = std::time::Instant::now();
        assert_eq!(cached_limits("slow-test", || Some(json!(2))), None);
        assert!(started.elapsed() < std::time::Duration::from_millis(200), "{:?}", started.elapsed());
        assert_eq!(slow.join().unwrap(), Some(json!(1)));
        assert_eq!(cached_limits("slow-test", || Some(json!(3))), Some(json!(1)), "then the cache");
    }
}

/// What a harness is given, and where: other users of the machine read arguments with `ps`.
#[cfg(test)]
mod launching {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// Saves its arguments, stdin and instructions file (with the modes of the file and its folder).
    const SAVE: &str = r#"tr '\0' '\n' < /proc/$$/cmdline > args; cat > stdin
for a; do [ "$last" = --append-system-prompt-file ] && { cat "$a" > system; stat -c %a "$a" "${a%/*}" > modes; }; last=$a; done"#;

    /// A folder with a fake `claude` and `codex` that run `script` in it.
    fn fake(case: &str, script: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("superbot-launch-{}-{case}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["claude", "codex"] {
            std::fs::write(dir.join(name), format!("#!/bin/sh\n{script}\n")).unwrap();
            std::fs::set_permissions(dir.join(name), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        dir
    }

    fn input(dir: &Path, prompt: &str, session: Option<&str>) -> RunInput {
        let path = format!("{}:{}", dir.display(), std::env::var("PATH").unwrap());
        RunInput {
            prompt: prompt.into(), system: "SECRET-system\nline two".into(), session_id: session.map(String::from), fork_to: None, cwd: dir.into(),
            model: Some("m1".into()), effort: Some("high".into()), profile: None, connectors: true,
            env: HashMap::from([("PATH".into(), path), ("CODEX_HOME".into(), dir.display().to_string())]), state_dir: dir.join("bot"), notes: None, compact_at: None, talk: None, watch: false,
        }
    }

    /// Runs to the end, never longer than 10 s; the errors it told.
    async fn go(harness: &str, input: RunInput, abort: watch::Receiver<AbortReason>) -> Vec<String> {
        let mut errors = Vec::new();
        let run = run(get(harness).unwrap(), input, abort, |e| if let AgentEvent::Error(e) = e { errors.push(e) });
        tokio::time::timeout(Duration::from_secs(10), run).await.expect("the run is stuck");
        errors
    }

    /// Instructions files there now.
    fn left(dir: &Path) -> usize {
        std::fs::read_dir(dir.join("bot").join(INSTRUCTIONS_DIR)).map_or(0, Iterator::count)
    }

    #[tokio::test]
    async fn the_message_and_the_instructions_never_are_arguments() {
        let dir = fake("args", SAVE);
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap();
        let big = "SECRET è ".repeat(100_000); // over 1 MB, more than one argument may be
        for harness in ["claude", "codex"] {
            for session in [None, Some("s-1")] {
                for prompt in ["SECRET hi\n", "-SECRET", "--SECRET", "-", "@SECRET", big.as_str()] {
                    let (_stop, abort) = watch::channel(None);
                    assert!(go(harness, input(&dir, prompt, session), abort).await.is_empty());
                    assert!(read("stdin") == prompt, "{harness}: the message arrives whole");
                    let args = read("args");
                    assert!(!args.contains("SECRET"), "{harness}: {args}");
                    assert_eq!(session.is_some(), args.contains("\ns-1\n"), "{harness}: {args}");
                    if harness == "claude" {
                        assert_eq!((read("system").as_str(), read("modes").as_str()), ("SECRET-system\nline two", "600\n700\n"));
                    } else {
                        assert!(args.ends_with("\n-\n"), "{args}");
                    }
                    assert_eq!(left(&dir), 0);
                }
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn stdin_never_holds_up_a_run() {
        let big = "x".repeat(1 << 20);
        for (case, script, errors) in [
            ("unread", "echo 'no credit' >&2; exit 3", vec!["no credit"]),
            ("held", "sleep 20 <&0 >/dev/null 2>&1 &", vec![]),
            // Fills stdout before it reads: both sides must move at once.
            ("both", "head -c 1000000 /dev/zero | tr '\\0' 'y'; echo; cat > stdin", vec![]),
        ] {
            let dir = fake(case, script);
            for harness in ["claude", "codex"] {
                let (_stop, abort) = watch::channel(None);
                let started = Instant::now();
                assert_eq!(go(harness, input(&dir, &big, None), abort).await, errors, "{harness} {case}");
                assert!(started.elapsed() < Duration::from_secs(9), "{harness} {case}");
                assert_eq!(left(&dir), 0);
            }
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    /// Runs `script`, which says it is `ready` and stays there without reading its 1 MB message, and cuts it short.
    async fn cut_short(case: &str, script: &str) {
        let dir = fake(case, script);
        for harness in ["claude", "codex"] {
            for why in ["stopped", "timeout"] {
                let _ = std::fs::remove_file(dir.join("ready"));
                let (stop, abort) = watch::channel(None);
                let stopper = async {
                    while !dir.join("ready").exists() {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await; // whatever it closed, `run` has seen it
                    assert_eq!(left(&dir), usize::from(harness == "claude"));
                    stop.send_replace(Some(why));
                    Instant::now()
                };
                let (errors, stopped) = tokio::join!(go(harness, input(&dir, &"x".repeat(1 << 20), None), abort), stopper);
                assert!(errors.is_empty() && stopped.elapsed() < Duration::from_secs(3), "{harness} {why}: {errors:?} {:?}", stopped.elapsed());
                assert_eq!(left(&dir), 0);
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn the_instructions_are_gone_after_a_stop() {
        cut_short("stop", ": > ready; sleep 20").await;
    }

    /// The end of stdout is not the end of the run: a stop and the time limit still reach it.
    #[tokio::test]
    async fn a_harness_that_closed_stdout_can_still_be_stopped() {
        cut_short("eof", "exec 1>&-; : > ready; sleep 20").await;
    }

    /// With notes to come its stdin stays open until the sender is gone; a note it never reads is given up on.
    #[tokio::test]
    async fn stdin_stays_open_for_notes_and_then_ends() {
        let read = r#"IFS= read -r a; echo "$a" >> got; echo '{"type":"system","subtype":"init"}'; IFS= read -r b; echo "$b" >> got; echo '{"type":"result"}'; read -r c || echo end >> got"#;
        for (case, script, stuck) in [("read", read, false), ("deaf", r#"echo '{"type":"result"}'; cat > /dev/null; echo end >> got"#, true)] {
            let dir = fake(case, script);
            let (_stop, abort) = watch::channel(None);
            let (tx, rx) = mpsc::unbounded_channel();
            tx.send(get("claude").unwrap().note_line("n1", "blue")).unwrap();
            let mut tx = Some(tx);
            let mut answers = Vec::new();
            let run = run(get("claude").unwrap(), RunInput { notes: Some(rx), ..input(&dir, "hi", None) }, abort, |e| if let AgentEvent::Answered { stuck: s } = e {
                answers.push(s);
                if s == stuck {
                    tx = None;
                }
            });
            tokio::time::timeout(Duration::from_secs(10), run).await.expect("the run is stuck");
            assert_eq!(answers, if stuck { vec![false, true] } else { vec![false] }, "{case}");
            let got = std::fs::read_to_string(dir.join("got")).unwrap();
            assert!(got.ends_with("end\n") && (stuck || got.contains(r#""content":"hi""#) && got.contains(r#""content":"blue""#)), "{case}: {got}");
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[tokio::test]
    async fn without_its_instructions_a_harness_does_not_start() {
        let dir = fake("nofile", ": > started");
        std::fs::write(dir.join("bot"), "not a folder").unwrap();
        let (_stop, abort) = watch::channel(None);
        let errors = go("claude", input(&dir, "hi", None), abort).await;
        assert!(errors.len() == 1 && errors[0].starts_with("Couldn't write the instructions for claude"), "{errors:?}");
        assert!(!dir.join("started").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
