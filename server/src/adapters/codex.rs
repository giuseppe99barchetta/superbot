//! Codex CLI: `codex exec --json`. Resumes with `codex exec resume <thread id>`.
//! Limitation: Codex fixes its instructions when a session starts, so later memory
//! changes reach it only through its memory file, not the system prompt.

use super::{num, output, short, str_of, Adapter, AgentEvent, ModelOption, RunInput};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// Input, cached input, and output tokens.
type Totals = [u64; 3];

#[derive(Default)]
pub struct Codex {
    /// The thread's running token totals so far: Codex reports them, not each run's own.
    seen: Totals,
}

impl Adapter for Codex {
    fn bin(&self) -> &'static str {
        "codex"
    }

    fn args(&mut self, input: &RunInput, _out: &mut Vec<AgentEvent>) -> Vec<String> {
        if let Some(id) = &input.session_id {
            let home = input.env.get("CODEX_HOME").cloned().or(std::env::var("CODEX_HOME").ok()).map(PathBuf::from);
            let home = home.or(std::env::var("HOME").ok().map(|h| Path::new(&h).join(".codex")));
            self.seen = home.map(|h| last_totals(&h, id)).unwrap_or_default();
        }
        let mut a: Vec<String> = vec!["exec".into()];
        if input.session_id.is_some() {
            a.push("resume".into());
        }
        a.extend(["--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "-c"].map(String::from));
        a.push(format!("developer_instructions={}", Value::String(input.system.clone())));
        if let Some(m) = &input.model {
            a.extend(["-m".into(), m.clone()]);
        }
        if let Some(e) = &input.effort {
            a.extend(["-c".into(), format!("model_reasoning_effort={}", Value::String(e.clone()))]);
        }
        a.push("--".into());
        if let Some(id) = &input.session_id {
            a.push(id.clone());
        }
        a.push(input.prompt.clone());
        a
    }

    fn on_event(&mut self, e: &Value, out: &mut Vec<AgentEvent>) {
        let item = &e["item"];
        let kind = str_of(item, "type");
        match str_of(e, "type") {
            "thread.started" => out.push(AgentEvent::Session(str_of(e, "thread_id").into())),
            "item.completed" if kind == "agent_message" && !str_of(item, "text").trim().is_empty() => {
                out.push(AgentEvent::Text(str_of(item, "text").into()))
            }
            // Plain text: the answer, its reasoning, a warning.
            "item.started" | "item.updated" | "item.completed" if matches!(kind, "agent_message" | "reasoning" | "error") => {}
            "item.started" if kind == "command_execution" => {
                out.push(AgentEvent::Tool { name: "shell".into(), detail: unwrap(str_of(item, "command")) })
            }
            "item.started" if !kind.is_empty() => {
                let detail = match (item["server"].as_str(), item["tool"].as_str()) {
                    (Some(s), Some(t)) => format!("{s}.{t}"),
                    _ => str_of(item, "query").into(),
                };
                out.push(AgentEvent::Tool { name: kind.into(), detail })
            }
            "turn.started" => {}
            "turn.completed" => {
                // Running totals of the whole thread, resumed runs included: count only what is new.
                // A total below the last one (unknown thread start) is taken as this run's own.
                let now = totals(&e["usage"]);
                let new = match now.iter().zip(self.seen).all(|(n, s)| *n >= s) {
                    true => [now[0] - self.seen[0], now[1] - self.seen[1], now[2] - self.seen[2]],
                    false => now,
                };
                self.seen = now;
                out.push(AgentEvent::Usage { input: new[0], cached: new[1], output: new[2], cost_usd: None });
                out.push(AgentEvent::Recovered)
            }
            // "error" may be temporary ("Reconnecting..."): only a completed turn tells.
            "turn.failed" | "error" => {
                let msg = e["error"]["message"].as_str().or(e["message"].as_str()).unwrap_or("Codex failed");
                out.push(AgentEvent::Error(msg.into()))
            }
            // Any other item, in any phase (a write may come only as completed), or an unknown event.
            _ => out.push(AgentEvent::Activity),
        }
    }

    /// From `codex debug models`: the models this login can use, and their efforts.
    fn models(&self) -> Vec<ModelOption> {
        let v: Value = serde_json::from_str(&output("codex", &["debug", "models"])).unwrap_or_default();
        v["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| str_of(m, "visibility") == "list")
            .map(|m| ModelOption {
                id: str_of(m, "slug").into(),
                label: m["display_name"].as_str().unwrap_or(str_of(m, "slug")).into(),
                efforts: m["supported_reasoning_levels"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|l| l["effort"].as_str().map(String::from))
                    .collect(),
                aliases: vec![],
            })
            .collect()
    }
}

fn totals(u: &Value) -> Totals {
    [num(u, "input_tokens"), num(u, "cached_input_tokens"), num(u, "output_tokens")]
}

/// The last running totals in the thread's session file (sessions/YYYY/MM/DD/rollout-...-<id>.jsonl), or zeros.
/// shortcut: reads the whole file and walks every day's folder on each resume; fine at a few MB and a few hundred files.
fn last_totals(home: &Path, id: &str) -> Totals {
    let suffix = format!("-{id}.jsonl");
    let list = |p: PathBuf| std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path());
    let file = list(home.join("sessions"))
        .flat_map(list)
        .flat_map(list)
        .flat_map(list)
        .find(|f| f.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(&suffix)));
    let text = file.and_then(|f| std::fs::read_to_string(f).ok()).unwrap_or_default();
    text.lines()
        .rev()
        .filter(|l| l.contains("\"token_count\""))
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .find_map(|v| Some(totals(v["payload"]["info"].get("total_token_usage")?)))
        .unwrap_or_default()
}

/// "/bin/bash -lc 'echo hi'" -> "echo hi"
fn unwrap(cmd: &str) -> String {
    let inner = cmd
        .split_once(" -lc '")
        .or_else(|| cmd.split_once(" -c '"))
        .and_then(|(_, rest)| rest.strip_suffix('\''))
        .unwrap_or(cmd);
    short(inner)
}
