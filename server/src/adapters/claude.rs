//! Claude Code CLI: `claude -p --output-format stream-json`.
//! Resumes with `--resume <session id>`. The system prompt is applied fresh every run.

use super::{describe, new_uuid, num, read_capped, str_of, tool_list, CONFIG_MAX, Adapter, AgentEvent, ModelOption, RunInput};
use crate::NoSecrets;
use serde_json::{json, Value};

#[derive(Default)]
pub struct Claude {
    id: String,
    saw_turn: bool,
}

impl Adapter for Claude {
    fn bin(&self) -> &'static str {
        "claude"
    }

    fn args(&mut self, input: &RunInput, _out: &mut Vec<AgentEvent>) -> Vec<String> {
        self.id = input.session_id.clone().unwrap_or_else(new_uuid);
        let mut a: Vec<String> = [
            "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
            "--dangerously-skip-permissions", "--append-system-prompt", &input.system,
        ]
        .map(String::from)
        .into();
        a.extend([if input.session_id.is_some() { "--resume" } else { "--session-id" }.into(), self.id.clone()]);
        if let Some(m) = &input.model {
            a.extend(["--model".into(), m.clone()]);
        }
        if let Some(e) = &input.effort {
            a.extend(["--effort".into(), e.clone()]);
        }
        a.extend(["--".into(), input.prompt.clone()]);
        a
    }

    fn on_event(&mut self, e: &Value, out: &mut Vec<AgentEvent>) {
        match str_of(e, "type") {
            "stream_event" => {
                let ev = &e["event"];
                match str_of(ev, "type") {
                    "content_block_delta" if str_of(&ev["delta"], "type") == "text_delta" => {
                        out.push(AgentEvent::TextDelta(str_of(&ev["delta"], "text").into()))
                    }
                    "content_block_start" if !is_text(str_of(&ev["content_block"], "type")) => out.push(AgentEvent::Activity),
                    "message_start" | "message_delta" | "message_stop" | "content_block_start" | "content_block_delta"
                    | "content_block_stop" | "ping" => {}
                    _ => out.push(AgentEvent::Activity),
                }
            }
            "assistant" => {
                // Save the session only once it really exists.
                if !self.saw_turn {
                    self.saw_turn = true;
                    out.push(AgentEvent::Session(self.id.clone()));
                }
                // An API error, e.g. "You've hit your 5-hour limit · resets 7:40pm", comes as a message of Claude Code's own.
                let error = e["error"].is_string();
                for c in e["message"]["content"].as_array().into_iter().flatten() {
                    match str_of(c, "type") {
                        "text" if error => out.push(AgentEvent::Error(str_of(c, "text").into())),
                        "text" if !str_of(c, "text").trim().is_empty() => out.push(AgentEvent::Text(str_of(c, "text").into())),
                        "tool_use" => out.push(AgentEvent::Tool { name: str_of(c, "name").into(), detail: describe(&c["input"]) }),
                        t if is_text(t) => {}
                        _ => out.push(AgentEvent::Activity),
                    }
                }
            }
            "result" => {
                if e["is_error"].as_bool() == Some(true) {
                    let msg = e["result"].as_str().unwrap_or("Claude Code failed");
                    out.push(AgentEvent::Error(msg.into()));
                }
                // The run's totals. Claude counts cache writes and reads apart from the rest of the input.
                let u = &e["usage"];
                if u.is_object() {
                    let cached = num(u, "cache_read_input_tokens");
                    let input = num(u, "input_tokens") + num(u, "cache_creation_input_tokens") + cached;
                    out.push(AgentEvent::Usage { input, output: num(u, "output_tokens"), cached, cost_usd: e["total_cost_usd"].as_f64() });
                }
            }
            "rate_limit_event" => {}
            "system" if matches!(str_of(e, "subtype"), "init" | "api_retry") => {}
            // Tool results ("user"), hooks, and anything unknown: something may have run.
            _ => out.push(AgentEvent::Activity),
        }
    }

    /// Claude Code has no command to list models, so this is the current lineup.
    /// Update it when Anthropic ships new models.
    fn models(&self) -> Vec<ModelOption> {
        let efforts: Vec<String> = ["low", "medium", "high", "xhigh", "max"].map(String::from).into();
        [
            ("claude-fable-5-2", "Fable 5.2", "fable"),
            ("claude-opus-5-5", "Opus 5.5", "opus"),
            ("claude-sonnet-5-5", "Sonnet 5.5", "sonnet"),
            ("claude-haiku-5-5", "Haiku 5.5", "haiku"),
        ]
        .map(|(id, label, alias)| ModelOption { id: id.into(), label: label.into(), efforts: efforts.clone(), aliases: vec![alias.into()] })
        .into()
    }

    /// Skills in ~/.claude/skills, MCP servers from `mcpServers` in ~/.claude.json.
    fn tools(&self) -> Value {
        let home = std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
        let cfg: Value = read_capped(&home.join(".claude.json"), CONFIG_MAX, false).and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default();
        let mcp = cfg["mcpServers"].as_object().into_iter().flatten().map(|(name, v)| (name.clone(), v.get("url").is_some())).collect();
        tool_list(&home.join(".claude/skills"), mcp)
    }

    /// `claude -p /usage` uses no tokens. `timeout` stops its whole process group after 40 s.
    fn limits(&self) -> Option<Value> {
        let out = std::process::Command::new("timeout")
            .args(["-k", "5", "40", "claude", "-p", "/usage", "--output-format", "json", "--no-session-persistence"])
            .no_secrets()
            .current_dir(std::env::temp_dir())
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        let v: Value = serde_json::from_slice(&out.stdout).ok()?;
        usage_windows(v["result"].as_str()?, crate::db::now())
    }
}

/// From the text of `claude -p /usage`: the 5-hour session and the week for all models. The reset
/// time stays as Claude Code wrote it (with its time zone): chrono has no IANA zones to convert it.
fn usage_windows(text: &str, now: i64) -> Option<Value> {
    let window = |prefix: &str| {
        let line = text.lines().find_map(|l| l.trim().strip_prefix(prefix))?;
        let used: f64 = line.split_once("% used")?.0.trim().parse().ok()?;
        let mut w = json!({ "used_percent": used });
        if let Some((_, r)) = line.split_once("resets ") {
            w["resets"] = json!(r.trim().chars().take(40).collect::<String>());
        }
        Some(w)
    };
    let mut v = json!({});
    for (key, prefix) in [("five_hour", "Current session:"), ("week", "Current week (all models):")] {
        if let Some(w) = window(prefix) {
            v[key] = w;
        }
    }
    (!v.as_object()?.is_empty()).then(|| {
        v["seen_at"] = json!(now);
        v
    })
}

fn is_text(kind: &str) -> bool {
    matches!(kind, "text" | "thinking" | "redacted_thinking")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usage_windows_from_the_usage_text() {
        let text = "You are currently using your subscription\n\nCurrent session: 55% used · 2h 56m of 5h · resets Dec 18, 6:50pm (Europe/Rome)\n\
            Current week (all models): 76% used · day 6 of 7 · resets Dec 19, 10pm (Europe/Rome)\nCurrent week (Fable): 0% used · resets Dec 19, 10pm (Europe/Rome)\n";
        assert_eq!(
            usage_windows(text, 7).unwrap(),
            json!({ "five_hour": { "used_percent": 55.0, "resets": "Dec 18, 6:50pm (Europe/Rome)" }, "week": { "used_percent": 76.0, "resets": "Dec 19, 10pm (Europe/Rome)" }, "seen_at": 7 })
        );
        assert_eq!(usage_windows("Current session: 5% used", 7).unwrap(), json!({ "five_hour": { "used_percent": 5.0 }, "seen_at": 7 }));
        for other in ["", "Unknown command: /usage", "Current session: lots used", "Current week (Fable): 3% used"] {
            assert_eq!(usage_windows(other, 7), None, "{other}");
        }
    }
}
