//! The check of a routine (ADR 0039): a command the user approved, which the server runs on the routine's schedule without a
//! Bot. The Bot starts only when its output changes, and gets the output as untrusted data. The command and its output never
//! go in an event or in the log.

use crate::db::{Checked, Routine};
use crate::runner::App;
use crate::NoSecrets;
use std::collections::HashSet;
use std::process::Stdio;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Command;
use tokio::sync::Semaphore;

const MAX_OUTPUT: usize = 64 * 1024;
/// Of what it wrote on stderr, in characters.
const MAX_WHY: usize = 500;
/// The command gets 60 seconds from `timeout`, which leaves these to a child that keeps its output open.
const LIMIT: Duration = Duration::from_secs(70);

/// The routines whose command runs or waits for its place.
static AT_WORK: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);
static PLACES: Semaphore = Semaphore::const_new(2);

/// Runs the routine's command beside the scheduler, unless it already runs. `at`: when its time came (ms).
pub fn start(app: &Arc<App>, r: &Routine, at: i64) {
    if r.check_cmd.is_none() || !AT_WORK.lock().unwrap().insert(r.id.clone()) {
        return;
    }
    let (app, id) = (app.clone(), r.id.clone());
    tokio::spawn(async move {
        let look = tokio::spawn(look(app, id.clone(), at));
        if look.await.is_err() {
            eprintln!("check: that of routine {id} stopped on an internal error");
        }
        AT_WORK.lock().unwrap().remove(&id);
    });
}

async fn look(app: Arc<App>, id: String, at: i64) {
    let _place = PLACES.acquire().await;
    // Read now: it may have waited. With a run of its own waiting or at work the change is left for the next time.
    let Some(r) = app.db.routine(&id).filter(|r| r.enabled && r.condition == "check") else { return };
    let Some(cmd) = r.check_cmd.clone().filter(|_| !app.db.routine_busy(&id)) else { return };
    let out = run(&cmd, &app.cfg.workspace).await;
    match app.db.checked(&r, out.as_deref().map_err(String::as_str), at) {
        Checked::Nothing => return,
        Checked::Noted => {}
        Checked::Failed(msg, bubble) => {
            app.push_message(&msg);
            app.push_message(&bubble);
        }
        Checked::Changed(msg) => {
            app.push_message(&msg);
            app.enqueue(*msg);
        }
    }
    app.push_routine(&r.bot_id, &id);
}

/// Ends every process of the command's group.
fn end(group: Option<u32>) {
    if let Some(id) = group {
        // SAFETY: a plain signal to the group the command leads.
        unsafe { libc::kill(-(id as i32), libc::SIGKILL) };
    }
}

/// What the command writes, without the spaces around it, or why it didn't work. Only the variables a shell needs: no token,
/// no key. Whatever it leaves in its process group goes with it.
async fn run(cmd: &str, dir: &std::path::Path) -> Result<String, String> {
    let mut c = Command::new("timeout");
    c.args(["-k", "5", "60", "sh", "-c", cmd]).env_clear().no_secrets().current_dir(dir);
    c.envs(["PATH", "HOME", "USER", "LANG", "LC_ALL", "TZ"].into_iter().filter_map(|k| Some((k, std::env::var_os(k)?))));
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).process_group(0).kill_on_drop(true);
    let mut child = c.spawn().map_err(|e| format!("The command didn't start: {e}"))?;
    let (group, out, err) = (child.id(), child.stdout.take(), child.stderr.take());
    let output = async {
        let mut buf = Vec::new();
        if let Some(out) = out {
            let _ = out.take(MAX_OUTPUT as u64 + 1).read_to_end(&mut buf).await;
        }
        if buf.len() > MAX_OUTPUT {
            end(group);
        }
        buf
    };
    let ended = async {
        let status = child.wait().await;
        end(group); // what it left in the background holds the output open
        status
    };
    let all = tokio::time::timeout(LIMIT, async { tokio::join!(output, last(err), ended) }).await;
    let Ok((out, err, status)) = all else {
        end(group);
        return Err("The command left its output open for over a minute".into());
    };
    let why = match status {
        _ if out.len() > MAX_OUTPUT => "The command wrote more than 64 KiB".to_string(),
        Ok(s) if s.success() => return Ok(String::from_utf8_lossy(&out).trim().into()),
        Ok(s) => match s.code() {
            Some(124 | 137) => "The command took over a minute".into(),
            Some(n) => format!("The command ended with code {n}"),
            None => "The command was killed".into(),
        },
        Err(e) => format!("The command was lost: {e}"),
    };
    let err: String = String::from_utf8_lossy(&err).chars().filter(|c| *c != '`' && (!c.is_control() || *c == '\n')).collect();
    let err: String = err.trim().chars().skip(err.trim().chars().count().saturating_sub(MAX_WHY)).collect();
    Err(if err.is_empty() { why } else { format!("{why}:\n{err}") })
}

/// The end of what comes, however long.
async fn last(from: Option<impl AsyncRead + Unpin>) -> Vec<u8> {
    let (mut tail, mut buf) = (Vec::new(), [0u8; 4096]);
    let Some(mut from) = from else { return tail };
    while let Ok(n @ 1..) = from.read(&mut buf).await {
        tail.extend_from_slice(&buf[..n]);
        tail.drain(..tail.len().saturating_sub(MAX_WHY * 4)); // a character is at most 4 bytes
    }
    tail
}
