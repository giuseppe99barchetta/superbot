//! Claude Code CLI: `claude -p --output-format stream-json`.
//! The message goes on stdin and the system prompt in a file, so neither shows in `ps`. With notes (ADR 0021) stdin takes JSON lines and stays open. Resumes with `--resume <session id>`. The system prompt is recorded when the session starts, not applied on resume.

use super::{describe, does, new_uuid, num, read_capped, run_limited, str_of, tool_list, CONFIG_MAX, INSTRUCTIONS_DIR, Adapter, AgentEvent, Launch, ModelOption, RunInput, Retry, Turn, UsageDetail};
use crate::NoSecrets;
use serde_json::{json, Value};

/// Most model calls kept per run. A longer run still counts in the totals, but its later calls have no row.
const MAX_TURNS: usize = 2000;

#[derive(Default)]
pub struct Claude {
    id: String,
    saw_turn: bool,
    /// The API refused the last call and no answer came since.
    retrying: bool,
    /// What the stream showed so far, kept apart from `result`: a run that is killed never sends one.
    seen: UsageDetail,
    /// How many of `seen.turns` a `result` has counted. One process may send several: a note, or a command it left in the background, starts another turn.
    counted: usize,
    /// Model call (message id) -> its place in `seen.turns`. Claude writes one `assistant` event per content block, all with the same usage.
    calls: std::collections::HashMap<String, usize>,
    /// The call being streamed, for `message_delta`.
    current: Option<usize>,
    /// Tool call id -> tool name, to say whose result it is.
    tool_names: std::collections::HashMap<String, String>,
    /// Commands it runs in the background now.
    background: usize,
    /// It answered while some were running (`AgentEvent::Parked`), and the model hasn't gone on since.
    parked: bool,
    /// `RunInput::talk`: Claude Code has yet to say that it started with no tools.
    talk: bool,
    unproven: bool,
    guard: Option<crate::guard::Guard>,
}

impl Claude {
    /// A run with no tools, no MCP, no CLAUDE.md, no hooks, no session. Never with `--dangerously-skip-permissions`.
    fn launch_talk(&mut self, input: &RunInput, max: u64) -> Launch {
        (self.talk, self.unproven, self.id) = (true, true, new_uuid());
        let file = input.state_dir.join(INSTRUCTIONS_DIR).join(new_uuid());
        let mut a: Vec<String> = [
            "-p", "--output-format", "stream-json", "--verbose", "--tools", "", "--strict-mcp-config", "--safe-mode", "--no-session-persistence",
            "--system-prompt-file", &file.display().to_string(),
        ]
        .map(String::from)
        .into();
        for (flag, value) in [("--model", &input.model), ("--effort", &input.effort)] {
            a.extend(value.iter().flat_map(|v| [flag.to_string(), v.clone()]));
        }
        // Little is read twice: writing it to the cache would cost more than it saves.
        let env = vec![("CLAUDE_CODE_MAX_OUTPUT_TOKENS", max.to_string()), ("DISABLE_PROMPT_CACHING", "1".into())];
        Launch { args: a, stdin: Some(input.prompt.clone()), file: Some((file, input.system.clone())), env }
    }

    /// The call `id` is in `seen.turns`, added if new. None beyond `MAX_TURNS`.
    fn call(&mut self, id: &str, usage: &Value, model: &str) -> Option<usize> {
        let at = match self.calls.get(id) {
            Some(&i) => i,
            None if self.seen.turns.len() >= MAX_TURNS => return None,
            None => {
                self.seen.turns.push(Turn::default());
                self.calls.insert(id.into(), self.seen.turns.len() - 1);
                if !model.is_empty() && !self.seen.models.iter().any(|m| m == model) {
                    self.seen.models.push(model.into());
                }
                self.seen.turns.len() - 1
            }
        };
        let t = self.seen.turns.get_mut(at)?;
        // Later events of one call only add to what they said before (the output grows while it streams).
        let (create, read) = (num(usage, "cache_creation_input_tokens"), num(usage, "cache_read_input_tokens"));
        t.create = t.create.max(create);
        t.read = t.read.max(read);
        t.ctx = t.ctx.max(num(usage, "input_tokens") + create + read);
        t.output = t.output.max(num(usage, "output_tokens"));
        Some(at)
    }
}

impl Adapter for Claude {
    fn bin(&self) -> &'static str {
        "claude"
    }

    /// Checked on 2.1.351: the system prompt is recorded when the session starts (`--system-prompt-snapshot`, on by default) and a
    /// resume sends that record, whatever the launch passes. A compaction records the next one.
    fn applies_system_on_resume(&self) -> bool {
        false
    }

    fn launch(&mut self, input: &RunInput, _out: &mut Vec<AgentEvent>) -> Launch {
        if let Some(max) = input.talk {
            return self.launch_talk(input, max);
        }
        self.guard = crate::guard::Guard::new(input, false);
        self.id = input.fork_to.clone().or(input.session_id.clone()).unwrap_or_else(new_uuid);
        let file = input.state_dir.join(INSTRUCTIONS_DIR).join(new_uuid()); // a Bot may have several runs at once
        let mut a: Vec<String> = [
            "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
            "--dangerously-skip-permissions", "--append-system-prompt-file", &file.display().to_string(),
        ]
        .map(String::from)
        .into();
        match (&input.session_id, &input.fork_to) {
            (Some(from), Some(to)) => a.extend(["--resume", from, "--fork-session", "--session-id", to].map(String::from)),
            (from, _) => a.extend([if from.is_some() { "--resume" } else { "--session-id" }.into(), self.id.clone()]),
        }
        if let Some(m) = &input.model {
            a.extend(["--model".into(), m.clone()]);
        }
        if let Some(e) = &input.effort {
            a.extend(["--effort".into(), e.clone()]);
        }
        if input.notes.is_some() {
            a.extend(["--input-format", "stream-json", "--replay-user-messages"].map(String::from));
        }
        // A context profile: what is not loaded is not re-read on every call. Limited tools always come with no MCP (see profile.rs).
        let p = input.profile.as_ref();
        if let Some(t) = p.and_then(|p| p.tools.as_ref()) {
            a.extend(["--tools".into(), t.join(",")]);
        }
        if !input.connectors || p.is_some_and(|p| p.tools.is_some() || !p.mcp) {
            a.push("--strict-mcp-config".into());
        }
        if p.is_some_and(|p| !p.skills) {
            a.push("--disable-slash-commands".into());
        }
        let stdin = if input.notes.is_some() { line(&input.prompt, None) } else { input.prompt.clone() };
        // The variable, not `--autocompact`: it is the one that wins over the user's own settings and environment.
        let env = input.compact_at.map(|n| ("CLAUDE_CODE_AUTO_COMPACT_WINDOW", n.to_string())).into_iter().collect();
        Launch { args: a, stdin: Some(stdin), file: Some((file, input.system.clone())), env }
    }

    fn steers(&self) -> bool {
        true
    }

    /// Checked on 2.1.354: the copy starts from what the session holds, and the run at work in it goes on undisturbed.
    fn forks(&self) -> bool {
        true
    }

    fn talks(&self) -> bool {
        true
    }

    /// Checked on 2.1.354: read when the tool in use ends, in the same turn; one that comes during the last answer starts another turn.
    fn note_line(&self, id: &str, text: &str) -> String {
        line(text, Some(id))
    }

    fn on_event(&mut self, e: &Value, out: &mut Vec<AgentEvent>) {
        // A sub-agent's calls and Claude Code's own synthetic messages are not the main thread: they stay out of its calls.
        let counted = e["parent_tool_use_id"].is_null() && str_of(&e["message"], "model") != "<synthetic>";
        if self.retrying && matches!(str_of(e, "type"), "stream_event" | "assistant" | "result") {
            self.retrying = false;
            out.push(AgentEvent::Retrying(None));
        }
        if self.parked && matches!(str_of(e, "type"), "stream_event" | "assistant") && e["parent_tool_use_id"].is_null() {
            self.parked = false;
            out.push(AgentEvent::Retrying(None)); // the model goes on
        }
        match str_of(e, "type") {
            "stream_event" => {
                let ev = &e["event"];
                match str_of(ev, "type") {
                    "message_start" if counted && str_of(&ev["message"], "model") != "<synthetic>" => {
                        let m = &ev["message"];
                        self.current = self.call(str_of(m, "id"), &m["usage"], str_of(m, "model"));
                    }
                    "message_delta" => {
                        if let Some(t) = self.current.and_then(|i| self.seen.turns.get_mut(i)) {
                            t.output = t.output.max(num(&ev["usage"], "output_tokens"));
                        }
                    }
                    "content_block_delta" if str_of(&ev["delta"], "type") == "text_delta" => {
                        out.push(AgentEvent::TextDelta(str_of(&ev["delta"], "text").into()))
                    }
                    "content_block_start" if !is_text(str_of(&ev["content_block"], "type")) => out.push(AgentEvent::Activity),
                    "message_stop" | "content_block_start" | "content_block_delta" | "content_block_stop" | "ping" => {}
                    _ => out.push(AgentEvent::Activity),
                }
            }
            "assistant" => {
                // Save the session only once it really exists.
                if !self.saw_turn {
                    self.saw_turn = true;
                    out.push(AgentEvent::Session(self.id.clone()));
                }
                let m = &e["message"];
                if counted {
                    self.current = self.call(str_of(m, "id"), &m["usage"], str_of(m, "model"));
                }
                // An API error, e.g. "You've hit your 5-hour limit · resets 7:40pm", comes as a message of Claude Code's own.
                let error = e["error"].is_string();
                for c in e["message"]["content"].as_array().into_iter().flatten() {
                    match str_of(c, "type") {
                        "text" if error => out.push(AgentEvent::Error(str_of(c, "text").into())),
                        "text" if !str_of(c, "text").trim().is_empty() => out.push(AgentEvent::Text(str_of(c, "text").into())),
                        "tool_use" => {
                            self.tool_names.insert(str_of(c, "id").into(), str_of(c, "name").into());
                            let act = self.guard.as_mut().and_then(|g| g.see(str_of(c, "name"), str_of(&c["input"], "command"), str_of(c, "id")));
                            out.push(AgentEvent::Tool { name: str_of(c, "name").into(), detail: describe(&c["input"]), does: does(str_of(c, "name"), &c["input"]), act })
                        }
                        t if is_text(t) => {}
                        t if self.talk && t.ends_with("tool_use") => out.push(AgentEvent::Tool { name: t.into(), detail: String::new(), does: "tool", act: None }),
                        _ => out.push(AgentEvent::Activity),
                    }
                }
            }
            // A copy of a session starts by reading that its commands ended (they didn't: they are the other run's). Not a turn.
            "result" if e["num_turns"] == 0 && e["origin"]["kind"] == "task-notification" => {}
            "result" => {
                if e["is_error"].as_bool() == Some(true) {
                    // A lost session, e.g., has no `result`, only `errors`.
                    let errors: Vec<&str> = e["errors"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                    let msg = e["result"].as_str().map(String::from).or((!errors.is_empty()).then(|| errors.join("\n")));
                    out.push(AgentEvent::Error(msg.unwrap_or("Claude Code failed".into())));
                }
                // The run's totals, final. Claude counts cache writes and reads apart from the rest of the input.
                let u = &e["usage"];
                if u.is_object() {
                    let cached = num(u, "cache_read_input_tokens");
                    let create = num(u, "cache_creation_input_tokens");
                    let input = num(u, "input_tokens") + create + cached;
                    // `total_cost_usd` and `modelUsage` count the whole session, not this run: the server takes the difference.
                    // Here only what this result adds to the one before, so that their sum is still the session's.
                    let cum = e["total_cost_usd"].as_f64();
                    let cost_usd = cum.map(|c| (c - self.seen.cost_cum.unwrap_or(0.0)).max(0.0));
                    out.push(AgentEvent::Usage { input, output: num(u, "output_tokens"), cached, cost_usd });
                    self.current = None;
                    self.counted = self.seen.turns.len();
                    let d = &mut self.seen;
                    if d.models.is_empty() {
                        d.models = e["modelUsage"].as_object().into_iter().flat_map(|m| m.keys().cloned()).collect();
                    }
                    d.complete = true;
                    d.cache_create = Some(d.cache_create.unwrap_or(0) + create);
                    d.cost_cum = cum.or(d.cost_cum);
                    out.push(AgentEvent::Detail(Box::new(d.clone())));
                }
                self.parked = self.background > 0;
                out.push(if self.parked { AgentEvent::Parked } else { AgentEvent::Answered { stuck: false } });
            }
            "rate_limit_event" => {
                // Native: every run says how much of the 5 hour and 7 day windows is used. Costs nothing, so it is kept as history.
                let extra = e["rate_limit_info"]["isUsingOverage"] == true;
                for (window, w) in e["rate_limit_info"]["unifiedWindows"].as_object().into_iter().flatten() {
                    if let (Some(utilization), Some(resets_at)) = (w["utilization"].as_f64(), w["resetsAt"].as_i64()) {
                        out.push(AgentEvent::RateLimit { window: window.clone(), utilization, resets_at, status: str_of(w, "status").into(), extra });
                    }
                }
            }
            "system" if self.talk && str_of(e, "subtype") == "init" => {
                let none = |k: &str| e[k].as_array().is_some_and(Vec::is_empty);
                self.unproven = !(none("tools") && none("mcp_servers"));
                if self.unproven {
                    out.push(unproven());
                }
            }
            "system" if str_of(e, "subtype") == "init" => {}
            // Checked on 2.1.354: the whole list, at every start and end. Once empty after an answer nothing holds it but stdin,
            // which must close: a command that was killed may start no other turn.
            "system" if str_of(e, "subtype") == "background_tasks_changed" => {
                self.background = e["tasks"].as_array().map_or(0, Vec::len);
                out.push(AgentEvent::Activity);
                if self.background == 0 && std::mem::take(&mut self.parked) {
                    out.push(AgentEvent::Retrying(None));
                    out.push(AgentEvent::Answered { stuck: false });
                }
            }
            // Only its numbers: the error stays out.
            "system" if str_of(e, "subtype") == "api_retry" => {
                self.retrying = true;
                let n = |k: &str| e[k].as_u64();
                out.push(AgentEvent::Retrying(Some(Retry { attempt: n("attempt"), max: n("max_retries"), wait_ms: n("retry_delay_ms") })));
            }
            "system" if str_of(e, "subtype") == "compact_boundary" => {
                self.seen.compactions += 1;
                out.push(AgentEvent::Activity);
                out.push(AgentEvent::Compacted);
            }
            // The harness took in a message of ours, the first one or a note: it only read it.
            "user" if e["isReplay"].as_bool() == Some(true) => out.push(AgentEvent::NoteRead(str_of(e, "uuid").into())),
            // Where our messages are in its queue.
            "command_lifecycle" => {}
            // Checked on 2.1.354: at the output limit it tells itself to go on, before it calls the model again.
            "user" if self.talk => out.push(AgentEvent::Error(super::TOO_LONG.into())),
            "user" => {
                if counted {
                    self.tool_results(&e["message"]["content"]);
                }
                let ended = e["message"]["content"].as_array().into_iter().flatten().filter(|c| str_of(c, "type") == "tool_result");
                out.extend(ended.map(|_| AgentEvent::ToolDone)); // a sub-agent's too: its calls are told above
                out.push(AgentEvent::Activity);
            }
            // Tool results ("user"), hooks, and anything unknown: something may have run.
            _ => out.push(AgentEvent::Activity),
        }
    }

    /// A turn cut short sends no `result`: what the stream showed is a lower bound, and it says so.
    fn finish(&mut self, out: &mut Vec<AgentEvent>) {
        if self.unproven {
            out.push(unproven());
        }
        let rest = &self.seen.turns[self.counted..];
        if rest.is_empty() {
            return;
        }
        let sum = |f: fn(&Turn) -> u64| rest.iter().map(f).sum::<u64>();
        out.push(AgentEvent::Usage { input: sum(|t| t.ctx), output: sum(|t| t.output), cached: sum(|t| t.read), cost_usd: None });
        self.seen.cache_create = Some(self.seen.cache_create.unwrap_or(0) + sum(|t| t.create));
        self.seen.complete = false;
        self.counted = self.seen.turns.len();
        out.push(AgentEvent::Detail(Box::new(self.seen.clone())));
    }

    /// Claude Code has no command to list models, so this is the current lineup.
    /// Update it when Anthropic ships new models.
    fn models(&self) -> Vec<ModelOption> {
        let efforts: Vec<String> = ["low", "medium", "high", "xhigh", "max"].map(String::from).into();
        [
            ("claude-fable-5-2", "Fable 5.2", "fable"),
            ("claude-opus-5-6", "Opus 5.6", "opus"),
            ("claude-sonnet-5-6", "Sonnet 5.6", "sonnet"),
            ("claude-haiku-5-5", "Haiku 5.5", "haiku"),
        ]
        .map(|(id, label, alias)| ModelOption { id: id.into(), label: label.into(), efforts: efforts.clone(), aliases: vec![alias.into()] })
        .into()
    }

    /// Skills in ~/.claude/skills, MCP servers from `mcpServers` in ~/.claude.json.
    fn tools(&self) -> Value {
        let home = std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
        let cfg: Value = read_capped(&home.join(".claude.json"), CONFIG_MAX, false, None).and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default();
        let mcp = cfg["mcpServers"].as_object().into_iter().flatten().map(|(name, v)| (name.clone(), v.get("url").is_some())).collect();
        tool_list(&home.join(".claude/skills"), mcp)
    }

    fn limits_age(&self) -> Option<i64> {
        Some(15)
    }

    /// A key kept elsewhere (its own settings) makes `/usage` tell no percentages: then the limits are unknown.
    fn paid(&self) -> Option<String> {
        super::paid_key(&["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"])
    }

    /// `claude -p /usage` uses no tokens. `timeout` stops its whole process group after 40 s.
    fn limits(&self) -> Option<Value> {
        let mut cmd = std::process::Command::new("claude");
        cmd.args(["-p", "/usage", "--output-format", "json", "--no-session-persistence"]).no_secrets().current_dir(std::env::temp_dir());
        let out = run_limited(cmd, std::time::Duration::from_secs(40))?;
        let v: Value = serde_json::from_slice(&out).ok()?;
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

impl Claude {
    /// The size of what the tools answered, kept per tool and on the call before it.
    fn tool_results(&mut self, content: &Value) {
        for c in content.as_array().into_iter().flatten().filter(|c| str_of(c, "type") == "tool_result") {
            let bytes = match &c["content"] {
                Value::String(s) => s.len(),
                Value::Array(a) => a.iter().map(|b| str_of(b, "text").len()).sum(),
                _ => 0,
            } as u64;
            let name = self.tool_names.get(str_of(c, "tool_use_id")).cloned().unwrap_or_else(|| "?".into());
            let t = self.seen.tools.entry(name).or_default();
            (t.0, t.1) = (t.0 + 1, t.1 + bytes);
            if let Some(turn) = self.current.and_then(|i| self.seen.turns.get_mut(i)) {
                turn.tool_bytes += bytes;
            }
        }
    }
}

/// A message as `--input-format stream-json` takes it. Some JSON line readers also split on U+2028 and U+2029.
fn line(text: &str, uuid: Option<&str>) -> String {
    let mut v = json!({ "type": "user", "message": { "role": "user", "content": text }, "parent_tool_use_id": null });
    if let Some(id) = uuid {
        v["uuid"] = json!(id);
    }
    v.to_string().replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029") + "\n"
}

/// A `talk` run that may have tools counts as one that used them.
fn unproven() -> AgentEvent {
    AgentEvent::Tool { name: "a start with tools or MCP servers, or that didn't say".into(), detail: String::new(), does: "tool", act: None }
}

fn is_text(kind: &str) -> bool {
    matches!(kind, "text" | "thinking" | "redacted_thinking")
}

#[cfg(test)]
mod tests {
    use super::*;


    // Lines as Claude Code 2.1 wrote them in real runs (ids, names, and text replaced; token counts and field names as they were).
    const START1: &str = r#"{"type":"stream_event","event":{"type":"message_start","message":{"id":"m1","model":"claude-haiku-5-5","usage":{"input_tokens":2,"cache_creation_input_tokens":59226,"cache_read_input_tokens":0,"output_tokens":1}}}}"#;
    const THINK1: &str = r#"{"type":"assistant","message":{"id":"m1","model":"claude-haiku-5-5","content":[{"type":"thinking","thinking":"x"}],"usage":{"input_tokens":2,"cache_creation_input_tokens":59226,"cache_read_input_tokens":0,"output_tokens":8}}}"#;
    const TOOL1: &str = r#"{"type":"assistant","message":{"id":"m1","model":"claude-haiku-5-5","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"echo hi"}}],"usage":{"input_tokens":2,"cache_creation_input_tokens":59226,"cache_read_input_tokens":0,"output_tokens":8}}}"#;
    const RESULT1: &str = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"hi\nthere\n"}]}}"#;
    const START2: &str = r#"{"type":"stream_event","event":{"type":"message_start","message":{"id":"m2","model":"claude-haiku-5-5","usage":{"input_tokens":2,"cache_creation_input_tokens":329,"cache_read_input_tokens":59226,"output_tokens":1}}}}"#;
    const TEXT2: &str = r#"{"type":"assistant","message":{"id":"m2","model":"claude-haiku-5-5","content":[{"type":"text","text":"done"}],"usage":{"input_tokens":2,"cache_creation_input_tokens":329,"cache_read_input_tokens":59226,"output_tokens":3}}}"#;
    const FINAL: &str = r#"{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"s1","total_cost_usd":0.5,"usage":{"input_tokens":4,"cache_creation_input_tokens":59555,"cache_read_input_tokens":59226,"output_tokens":249},"modelUsage":{"claude-haiku-5-5":{"inputTokens":1193},"claude-sonnet-5-5":{"inputTokens":2}}}"#;

    fn feed(c: &mut Claude, lines: &[&str]) -> Vec<AgentEvent> {
        let mut out = Vec::new();
        for l in lines {
            c.on_event(&serde_json::from_str(l).unwrap(), &mut out);
        }
        out
    }

    /// The fields as the docs of `claude -p --output-format stream-json` give them. The error never leaves the adapter.
    #[test]
    fn an_api_retry_is_told_until_the_model_answers() {
        const RETRY: &str = r#"{"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":8123,"error_status":529,"error":"overloaded","session_id":"x","uuid":"u"}"#;
        let told = |lines: &[&str]| -> Vec<Option<Retry>> {
            feed(&mut Claude::default(), lines).into_iter().filter_map(|e| if let AgentEvent::Retrying(r) = e { Some(r) } else { None }).collect()
        };
        let two = Some(Retry { attempt: Some(2), max: Some(10), wait_ms: Some(8123) });
        assert_eq!(told(&[RETRY, RETRY, r#"{"type":"rate_limit_event"}"#, START1, THINK1]), [two.clone(), two.clone(), None], "it ends once, with the answer");
        assert_eq!(told(&[RETRY, r#"{"type":"result","is_error":true,"result":"overloaded"}"#]), [two, None], "or with the last error");
        assert_eq!(told(&[r#"{"type":"system","subtype":"api_retry","attempt":"x","retry_delay_ms":-1}"#]), [Some(Retry::default())]);
        assert!(told(&[START1, THINK1]).is_empty());
    }

    type Usage = (u64, u64, u64, Option<f64>);

    fn usage_of(out: &[AgentEvent]) -> (Vec<Usage>, Vec<UsageDetail>) {
        let u = out.iter().filter_map(|e| if let AgentEvent::Usage { input, output, cached, cost_usd } = e { Some((*input, *output, *cached, *cost_usd)) } else { None }).collect();
        let d = out.iter().filter_map(|e| if let AgentEvent::Detail(d) = e { Some((**d).clone()) } else { None }).collect();
        (u, d)
    }

    #[test]
    fn a_call_counts_once_and_the_result_is_the_total() {
        let mut c = Claude::default();
        let mut out = feed(&mut c, &[START1, THINK1, TOOL1, RESULT1, START2, TEXT2, FINAL]);
        c.finish(&mut out);
        let (u, d) = usage_of(&out);
        // The totals are the result's; the per-call rows are the stream's: three assistant events, two calls. Sent once, also after `finish`.
        assert_eq!(u, [(4 + 59555 + 59226, 249, 59226, Some(0.5))]);
        let d = &d[0];
        assert!(d.complete && d.cache_create == Some(59555) && d.cost_cum == Some(0.5));
        assert_eq!(d.models, ["claude-haiku-5-5"], "who answered; the side model of modelUsage is not the answerer");
        assert_eq!(d.turns, [Turn { ctx: 59228, create: 59226, read: 0, output: 8, tool_bytes: 9 }, Turn { ctx: 59557, create: 329, read: 59226, output: 3, tool_bytes: 0 }]);
        assert_eq!(d.tools.get("Bash"), Some(&(1, 9)));
    }

    #[test]
    fn a_run_cut_short_keeps_what_the_stream_showed() {
        let mut c = Claude::default();
        let delta = r#"{"type":"stream_event","event":{"type":"message_delta","delta":{"stop_reason":null},"usage":{"output_tokens":40}}}"#;
        let mut out = feed(&mut c, &[START1, delta, THINK1, TOOL1, RESULT1, START2]);
        assert!(usage_of(&out).0.is_empty(), "nothing before the end");
        c.finish(&mut out);
        let (u, d) = usage_of(&out);
        // Two calls started; the first said 8 output tokens in its blocks and 40 in its delta. The cost is not known.
        assert_eq!(u, [(59228 + 59557, 40 + 1, 59226, None)]);
        assert!(!d[0].complete && d[0].cost_cum.is_none() && d[0].turns.len() == 2 && d[0].cache_create == Some(59555));
        let mut nothing = Vec::new();
        Claude::default().finish(&mut nothing);
        assert!(nothing.is_empty(), "no call, nothing to tell");
    }


    #[test]
    fn events_after_the_result_or_from_a_sub_agent_change_nothing() {
        let mut c = Claude::default();
        let side = r#"{"type":"assistant","parent_tool_use_id":"t9","message":{"id":"x","model":"claude-haiku-5-5","content":[{"type":"text","text":"y"}],"usage":{"input_tokens":1,"cache_creation_input_tokens":0,"cache_read_input_tokens":900,"output_tokens":1}}}"#;
        let synthetic = r#"{"type":"assistant","message":{"id":"z","model":"<synthetic>","content":[{"type":"text","text":"limit"}],"usage":{"input_tokens":0,"output_tokens":0}}}"#;
        let late = r#"{"type":"stream_event","event":{"type":"message_delta","usage":{"output_tokens":99}}}"#;
        let mut out = feed(&mut c, &[START1, side, synthetic, TOOL1, FINAL, late, START2, TEXT2, FINAL]);
        c.finish(&mut out);
        let (u, d) = usage_of(&out);
        assert_eq!(d[0].turns.len(), 1, "no sub-agent call, no synthetic one");
        assert_eq!(d[0].turns[0].output, 8, "nothing late");
        assert_eq!((u.len(), d.len()), (2, 2), "a second result counts its tokens, and `finish` adds nothing");
    }

    /// A note that comes with the last answer starts a second turn: its tokens are its own, its cost counts from the start.
    #[test]
    fn a_second_result_adds_its_tokens_and_only_its_own_cost() {
        let second = FINAL.replace(r#""total_cost_usd":0.5"#, r#""total_cost_usd":0.7"#).replace(r#""output_tokens":249"#, r#""output_tokens":10"#);
        let mut c = Claude::default();
        let mut out = feed(&mut c, &[START1, TOOL1, RESULT1, FINAL, START2, TEXT2, &second]);
        c.finish(&mut out);
        let (u, d) = usage_of(&out);
        assert_eq!((u.len(), u[0].1, u[1].1, u[0].3), (2, 249, 10, Some(0.5)));
        assert!((u[1].3.unwrap() - 0.2).abs() < 1e-9, "{u:?}");
        let d = d.last().unwrap();
        assert!(d.complete && d.turns.len() == 2 && d.cost_cum == Some(0.7) && d.cache_create == Some(2 * 59555));
        assert_eq!(out.iter().filter(|e| matches!(e, AgentEvent::Answered { stuck: false })).count(), 2);

        // Cut short in its second turn: the first one's totals, and what the stream showed of the second.
        let mut c = Claude::default();
        let mut out = feed(&mut c, &[START1, TOOL1, RESULT1, FINAL, START2, TEXT2]);
        c.finish(&mut out);
        let (u, d) = usage_of(&out);
        assert_eq!(u[1], (59557, 3, 59226, None));
        let d = d.last().unwrap();
        assert!(!d.complete && d.turns.len() == 2 && d.cost_cum == Some(0.5));
    }

    #[test]
    fn each_tool_says_when_it_ends() {
        let two = r#"{"type":"assistant","message":{"id":"m","content":[{"type":"tool_use","id":"a","name":"Bash","input":{"command":"cargo test"}},{"type":"tool_use","id":"b","name":"Read","input":{"file_path":"/x"}}]}}"#;
        let end = |id: &str| format!(r#"{{"type":"user","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"{id}","content":"ok"}}]}}}}"#);
        let told = |out: Vec<AgentEvent>| -> Vec<&'static str> { out.iter().filter_map(|e| match e { AgentEvent::Tool { does, .. } => Some(*does), AgentEvent::ToolDone => Some("end"), _ => None }).collect() };
        assert_eq!(told(feed(&mut Claude::default(), &[two, &end("a"), &end("b")])), ["testing", "reading", "end", "end"]);
    }

    #[test]
    fn a_message_read_back_is_no_activity_and_a_lost_session_says_so() {
        let mut c = Claude::default();
        let out = feed(&mut c, &[
            r#"{"type":"command_lifecycle","command_uuid":"n1","state":"queued"}"#,
            r#"{"type":"user","message":{"role":"user","content":"hi"},"uuid":"n1","isReplay":true}"#,
        ]);
        assert!(matches!(&out[..], [AgentEvent::NoteRead(id)] if id == "n1"));
        let lost = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["No conversation found with session ID: x"]}"#;
        let out = feed(&mut c, &[lost]);
        assert!(matches!(&out[..], [AgentEvent::Error(e), AgentEvent::Answered { .. }] if e.starts_with("No conversation found")));
    }

    // Lines of Claude Code 2.1.354, with a command in the background that ended (`BG_NONE` comes the same way when it is killed).
    const BG_ONE: &str = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"b1","run_id":"r1","task_type":"local_bash","description":"x","start_time":1798142289144}],"uuid":"u","session_id":"s"}"#;
    const BG_NONE: &str = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[],"uuid":"u","session_id":"s"}"#;

    fn ends(lines: &[&str]) -> Vec<&'static str> {
        feed(&mut Claude::default(), lines).iter().filter_map(|e| match e {
            AgentEvent::Parked => Some("parked"),
            AgentEvent::Answered { stuck: false } => Some("answered"),
            AgentEvent::Retrying(None) => Some("goes on"),
            _ => None,
        }).collect()
    }

    #[test]
    fn an_answer_with_commands_in_the_background_only_parks_it() {
        assert_eq!(ends(&[TOOL1, BG_ONE, RESULT1, FINAL]), ["parked"], "its stdin stays open for notes");
        assert_eq!(ends(&[BG_ONE, FINAL, BG_NONE]), ["parked", "goes on", "answered"], "killed: no turn may follow, and stdin must close");
        assert_eq!(ends(&[BG_ONE, FINAL, BG_NONE, START2, TEXT2, FINAL]), ["parked", "goes on", "answered", "answered"], "the turn that hears of its end");
        assert_eq!(ends(&[BG_ONE, FINAL, START2, TEXT2, FINAL]), ["parked", "goes on", "parked"], "a note while it waits");
        assert_eq!(ends(&[BG_ONE, BG_NONE, FINAL]), ["answered"], "it ended before the answer");
        let side = r#"{"type":"assistant","parent_tool_use_id":"t9","message":{"id":"x","content":[]}}"#;
        assert_eq!(ends(&[BG_ONE, FINAL, side]), ["parked"], "a sub-agent at work isn't the model going on");
    }

    #[test]
    fn a_copy_of_a_session() {
        let input = |from: Option<&str>, to: Option<&str>| RunInput {
            prompt: "go".into(), system: String::new(), session_id: from.map(String::from), fork_to: to.map(String::from), cwd: ".".into(), model: None, effort: None, profile: None,
            connectors: true, env: Default::default(), state_dir: ".".into(), notes: None, compact_at: None, talk: None, watch: false,
        };
        let mut c = Claude::default();
        let args = c.launch(&input(Some("old"), Some("new")), &mut Vec::new()).args.join(" ");
        assert!(args.ends_with("--resume old --fork-session --session-id new"), "{args}");
        assert!(matches!(&feed(&mut c, &[TEXT2])[..], [AgentEvent::Session(s), ..] if s == "new"));
        let args = Claude::default().launch(&input(Some("old"), None), &mut Vec::new()).args.join(" ");
        assert!(args.ends_with("--resume old"), "{args}");
        // What a copy says before its first turn: a result of its own, which must not close stdin.
        let first = r#"{"type":"result","subtype":"success","is_error":false,"num_turns":0,"origin":{"kind":"task-notification"},"total_cost_usd":0,"result":"","usage":{"input_tokens":0,"output_tokens":0}}"#;
        assert!(feed(&mut Claude::default(), &[first]).is_empty());
    }

    const CLEAN: &str = r#"{"type":"system","subtype":"init","session_id":"x","tools":[],"mcp_servers":[],"model":"claude-haiku-5-5"}"#;

    /// Claude started to only talk, after these lines; `end`: and the stream ended.
    fn talked(lines: &[&str], end: bool) -> Vec<AgentEvent> {
        let mut c = Claude { talk: true, unproven: true, ..Default::default() };
        let mut out = feed(&mut c, lines);
        if end {
            c.finish(&mut out);
        }
        out
    }

    #[test]
    fn a_run_that_only_talks_must_prove_it_has_no_tools() {
        let tools = |lines: &[&str], end| talked(lines, end).iter().filter(|e| matches!(e, AgentEvent::Tool { .. })).count();
        let thinking = r#"{"type":"system","subtype":"thinking_tokens","estimated_tokens":50,"estimated_tokens_delta":50}"#;
        assert_eq!(tools(&[CLEAN, thinking, TEXT2, FINAL], true), 0);
        for bad in [CLEAN.replace(r#""tools":[]"#, r#""tools":["Bash"]"#), CLEAN.replace(r#""mcp_servers":[]"#, r#""mcp_servers":[{"name":"x"}]"#), CLEAN.replace(r#""tools":[],"#, "")] {
            assert_eq!(tools(&[&bad], false), 1, "at once: {bad}");
        }
        assert_eq!((tools(&[TEXT2, FINAL], false), tools(&[TEXT2, FINAL], true)), (0, 1), "it never said");
        assert_eq!(tools(&[CLEAN, TOOL1], false), 1);
        assert_eq!(tools(&[CLEAN, r#"{"type":"assistant","message":{"content":[{"type":"server_tool_use","name":"web_search"}]}}"#], false), 1);
        assert!(feed(&mut Claude::default(), &[&CLEAN.replace(r#""tools":[]"#, r#""tools":["Bash"]"#)]).is_empty(), "a normal run has tools");
    }

    #[test]
    fn a_run_that_only_talks_says_when_it_goes_past_its_limit() {
        let more = r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"Output token limit hit. Resume directly."}]},"isSynthetic":true}"#;
        let out = talked(&[CLEAN, TEXT2, more], false);
        assert!(matches!(&out[..], [AgentEvent::Session(_), AgentEvent::Text(t), AgentEvent::Error(e)] if t == "done" && e == super::super::TOO_LONG));
        assert!(matches!(&feed(&mut Claude::default(), &[more])[..], [AgentEvent::Activity]), "a normal run goes on");
    }

    /// The command lines of the runs there were before `talk`, word for word, and the one of a run that only talks.
    #[test]
    fn only_a_talk_changes_the_command_line() {
        let input = |talk| RunInput {
            prompt: "go".into(), system: "sys".into(), session_id: Some("old".into()), fork_to: None, cwd: ".".into(), model: Some("opus".into()), effort: Some("high".into()), profile: None,
            connectors: true, env: Default::default(), state_dir: "/s".into(), notes: None, compact_at: Some(9), talk, watch: false,
        };
        let l = Claude::default().launch(&input(None), &mut Vec::new());
        let watched = Claude::default().launch(&RunInput { watch: true, ..input(None) }, &mut Vec::new());
        assert_eq!((watched.args.len(), watched.stdin.is_some(), watched.env), (l.args.len(), l.stdin.is_some(), l.env.clone()), "watching changes nothing");
        let file = l.file.unwrap().0.display().to_string();
        assert_eq!(l.args.join(" "), format!("-p --output-format stream-json --verbose --include-partial-messages --dangerously-skip-permissions --append-system-prompt-file {file} --resume old --model opus --effort high"));
        assert_eq!(l.env, [("CLAUDE_CODE_AUTO_COMPACT_WINDOW", "9".to_string())]);

        let l = Claude::default().launch(&input(Some(4000)), &mut Vec::new());
        let (file, sys) = l.file.unwrap();
        assert_eq!(l.args.join("|"), format!("-p|--output-format|stream-json|--verbose|--tools||--strict-mcp-config|--safe-mode|--no-session-persistence|--system-prompt-file|{}|--model|opus|--effort|high", file.display()));
        assert_eq!((sys.as_str(), l.stdin.as_deref()), ("sys", Some("go")));
        assert_eq!(l.env, [("CLAUDE_CODE_MAX_OUTPUT_TOKENS", "4000".to_string()), ("DISABLE_PROMPT_CACHING", "1".to_string())]);
    }

    #[test]
    fn a_line_is_one_line_whatever_the_text() {
        let l = c_line("a\nb \u{2028}\"c\u{2029}");
        assert!(l.ends_with("}\n") && l.matches(['\n', '\u{2028}', '\u{2029}']).count() == 1);
        assert_eq!(serde_json::from_str::<Value>(&l).unwrap()["message"]["content"], "a\nb \u{2028}\"c\u{2029}");
    }

    fn c_line(text: &str) -> String {
        Claude::default().note_line("n1", text)
    }

    #[test]
    fn a_profile_limits_tools_mcp_and_skills() {
        let input = |profile, connectors| RunInput {
            prompt: "go".into(), system: String::new(), session_id: None, fork_to: None, cwd: ".".into(), model: None, effort: None, profile, connectors,
            env: Default::default(), state_dir: ".".into(), notes: None, compact_at: None, talk: None, watch: false,
        };
        let args = |p| Claude::default().launch(&input(p, true), &mut Vec::new()).args.join(" ");
        assert!(!args(None).contains("--tools") && !args(None).contains("--strict-mcp-config"));
        let chat = args(crate::profile::get("chat"));
        assert!(chat.ends_with("--tools Bash,Read,WebFetch,WebSearch --strict-mcp-config --disable-slash-commands"), "{chat}");
        assert!(!args(crate::profile::get("developer")).contains("--disable-slash-commands"));
        // Connectors off: only MCP goes, and the switch is there once.
        let off = |p| Claude::default().launch(&input(p, false), &mut Vec::new()).args.join(" ");
        assert!(off(None).ends_with(" --strict-mcp-config") && !off(None).contains("--tools"), "{}", off(None));
        assert_eq!(off(crate::profile::get("chat")).matches("--strict-mcp-config").count(), 1);
    }

    #[test]
    fn compactions_are_counted_and_still_activity() {
        let mut c = Claude::default();
        let out = feed(&mut c, &[r#"{"type":"system","subtype":"compact_boundary","compact_metadata":{"trigger":"auto","pre_tokens":60860,"post_tokens":16700}}"#, START1, FINAL]);
        assert!(matches!(out[0], AgentEvent::Activity));
        assert_eq!(usage_of(&out).1[0].compactions, 1);
    }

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
