//! Pi coding agent CLI: `pi --mode json`. Sessions are files in the Bot's own
//! session dir, addressed by a fixed --session-id, so resuming is the same call.
//! shortcut: the message and the system prompt are arguments, so `ps` shows them. Move them before Pi is used on a machine with other users.

use super::{describe, does, new_uuid, output, str_of, Adapter, AgentEvent, Launch, ModelOption, RunInput};
use serde_json::Value;

pub struct Pi;

impl Adapter for Pi {
    fn bin(&self) -> &'static str {
        "pi"
    }

    fn launch(&mut self, input: &RunInput, out: &mut Vec<AgentEvent>) -> Launch {
        let id = input.session_id.clone().unwrap_or_else(|| format!("s-{}", new_uuid()));
        out.push(AgentEvent::Session(id.clone()));
        let mut a: Vec<String> = vec![
            "--mode".into(), "json".into(),
            "--session-dir".into(), input.state_dir.join("pi-sessions").display().to_string(),
            "--session-id".into(), id,
            "--append-system-prompt".into(), input.system.clone(),
        ];
        if let Some(m) = &input.model {
            a.extend(["--model".into(), m.clone()]);
        }
        if let Some(e) = &input.effort {
            a.extend(["--thinking".into(), e.clone()]);
        }
        // A leading "@" would make pi read a file, so pad it.
        let p = &input.prompt;
        a.extend(["--".into(), if p.starts_with('@') { format!(" {p}") } else { p.clone() }]);
        Launch { args: a, ..Default::default() }
    }

    fn on_event(&mut self, e: &Value, out: &mut Vec<AgentEvent>) {
        let msg = &e["message"];
        match str_of(e, "type") {
            "message_update" => {
                let m = &e["assistantMessageEvent"];
                match str_of(m, "type") {
                    "text_delta" => out.push(AgentEvent::TextDelta(str_of(m, "delta").into())),
                    "start" | "text_start" | "text_end" | "thinking_start" | "thinking_delta" | "thinking_end" | "done" | "error" => {}
                    _ => out.push(AgentEvent::Activity),
                }
            }
            "message_start" | "message_end" if str_of(msg, "role") == "user" => {}
            "message_start" if str_of(msg, "role") == "assistant" && only_text(msg) => {}
            "message_end" if str_of(msg, "role") == "assistant" => {
                for c in msg["content"].as_array().into_iter().flatten() {
                    if str_of(c, "type") == "text" && !str_of(c, "text").trim().is_empty() {
                        out.push(AgentEvent::Text(str_of(c, "text").into()));
                    }
                }
                if !only_text(msg) {
                    out.push(AgentEvent::Activity);
                }
                // Pi retries on its own: only a message that clearly ended well settles the error.
                match str_of(msg, "stopReason") {
                    "error" => out.push(AgentEvent::Error(msg["errorMessage"].as_str().unwrap_or("Pi failed").into())),
                    "stop" | "toolUse" | "length" => out.push(AgentEvent::Recovered),
                    _ => {}
                }
            }
            "tool_execution_start" => {
                out.push(AgentEvent::Tool { name: str_of(e, "toolName").into(), detail: describe(&e["args"]), does: does(str_of(e, "toolName"), &e["args"]), act: None })
            }
            "tool_execution_end" => out.extend([AgentEvent::ToolDone, AgentEvent::Activity]),
            "turn_end" if e["toolResults"].as_array().is_none_or(|r| r.is_empty()) => {}
            // The summary may hold results not told before (review P1-3).
            "agent_end" if e["messages"].as_array().into_iter().flatten().all(|m| match str_of(m, "role") {
                "user" => true,
                "assistant" => only_text(m),
                _ => false,
            }) => {}
            "session" | "agent_start" | "turn_start" | "auto_retry_start" | "auto_retry_end"
            | "auto_compaction_start" | "auto_compaction_end" => {}
            // Tool runs and results, tool calls, and anything unknown: something may have run.
            _ => out.push(AgentEvent::Activity),
        }
    }

    /// From `pi --list-models`: models with credentials set up. Columns:
    /// provider, model, context, max-out, thinking (yes/no), images.
    fn models(&self) -> Vec<ModelOption> {
        let efforts: Vec<String> = ["off", "minimal", "low", "medium", "high", "xhigh", "max"].map(String::from).into();
        output("pi", &["--list-models"])
            .lines()
            .skip(1)
            .filter_map(|l| {
                let c: Vec<&str> = l.split_whitespace().collect();
                let id = format!("{}/{}", c.first()?, c.get(1)?);
                let thinks = c.get(4) == Some(&"yes");
                Some(ModelOption { label: id.clone(), id, efforts: if thinks { efforts.clone() } else { vec![] }, aliases: vec![] })
            })
            .collect()
    }

    /// Its events are not proven complete (review P1-3) and no Bot here uses it: never run twice.
    fn may_repeat(&self) -> bool {
        false
    }
}

/// A message with only text or thinking in it.
fn only_text(msg: &Value) -> bool {
    msg["content"].as_array().into_iter().flatten().all(|c| matches!(str_of(c, "type"), "text" | "thinking"))
}
