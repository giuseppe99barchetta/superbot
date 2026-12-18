//! The only contract between the server and a harness (Claude Code, Codex, Pi).
//! Each adapter builds a command line and maps the harness's JSON lines to `AgentEvent`s.
//! Spawning, streaming, stopping, and exit handling are shared here.

mod claude;
mod codex;
mod pi;

use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use crate::NoSecrets;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::watch;

pub enum AgentEvent {
    /// Harness session to resume next time.
    Session(String),
    /// Streaming piece of the current text block.
    TextDelta(String),
    /// A finished text block: one chat bubble.
    Text(String),
    /// The agent started using a tool.
    Tool { name: String, detail: String },
    /// Anything else besides text, including events this adapter doesn't know: the run may have changed something.
    Activity,
    Error(String),
    /// The harness got past its earlier errors, e.g. by retrying: they no longer count.
    Recovered,
}

pub struct RunInput {
    pub prompt: String,
    /// Bot identity, rules, and memory. Rebuilt every run.
    pub system: String,
    /// None = start a new harness session.
    pub session_id: Option<String>,
    pub cwd: PathBuf,
    pub model: Option<String>,
    /// Reasoning effort, in the harness's own words (e.g. "high").
    pub effort: Option<String>,
    pub env: HashMap<String, String>,
    /// A private folder for this Bot's harness files.
    pub state_dir: PathBuf,
}

pub trait Adapter: Send {
    fn bin(&self) -> &'static str;
    /// Command-line arguments. May emit events up front (e.g. a session id it chose).
    fn args(&mut self, input: &RunInput, out: &mut Vec<AgentEvent>) -> Vec<String>;
    /// Map one JSON line from the harness to zero or more events.
    fn on_event(&mut self, e: &Value, out: &mut Vec<AgentEvent>);
    /// Models this harness can run here, with their reasoning efforts. Blocking.
    fn models(&self) -> Vec<ModelOption>;
    /// Whether a run that only wrote text may run again (at the limit, or with its session lost).
    fn may_repeat(&self) -> bool {
        true
    }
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

/// To add a harness: write one adapter file and list it here.
pub const NAMES: [&str; 3] = ["claude", "codex", "pi"];

pub fn get(name: &str) -> Option<Box<dyn Adapter>> {
    match name {
        "claude" => Some(Box::new(claude::Claude::default())),
        "codex" => Some(Box::new(codex::Codex)),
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
    input: RunInput,
    mut abort: watch::Receiver<AbortReason>,
    mut emit: impl FnMut(AgentEvent),
) {
    if abort.borrow().is_some() {
        return; // stopped before it began
    }
    let mut out = Vec::new();
    let args = adapter.args(&input, &mut out);
    out.drain(..).for_each(&mut emit);

    let mut child = match Command::new(adapter.bin())
        .no_secrets()
        .args(&args)
        .current_dir(&input.cwd)
        .envs(&input.env)
        .stdin(Stdio::null())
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

    let mut stderr = child.stderr.take().unwrap();
    let stderr_task = tokio::spawn(async move {
        let mut s = String::new();
        let _ = stderr.read_to_string(&mut s).await;
        s
    });

    // JSON lines. Split only on "\n": some harnesses put U+2028 inside JSON strings.
    let mut lines = BufReader::new(child.stdout.take().unwrap()).split(b'\n');
    let mut saw_error = false;
    let mut aborted = false;
    loop {
        tokio::select! {
            line = lines.next_segment() => match line {
                Ok(Some(bytes)) => {
                    let Ok(v) = serde_json::from_slice::<Value>(&bytes) else { continue };
                    adapter.on_event(&v, &mut out);
                    for e in out.drain(..) {
                        match e {
                            AgentEvent::Error(_) => saw_error = true,
                            AgentEvent::Recovered => saw_error = false,
                            _ => {}
                        }
                        emit(e);
                    }
                }
                _ => break,
            },
            _ = abort.wait_for(|r| r.is_some()), if !aborted => {
                aborted = true;
                if let Some(pid) = pid {
                    kill_group(pid, "TERM");
                    tokio::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                        kill_group(pid, "KILL");
                    });
                }
            }
        }
    }
    let status = child.wait().await;
    let stderr = stderr_task.await.unwrap_or_default();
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

pub fn new_uuid() -> String {
    let mut b = crate::random_bytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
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
