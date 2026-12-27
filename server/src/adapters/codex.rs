//! Codex CLI: `codex exec --json`. Resumes with `codex exec resume <thread id>`. The message goes on stdin, so it doesn't show in `ps`.
//! The first message of a session holds the instructions (`instructions_in_message`): what changed since travels with the next message (see `prompt.rs`).

use super::{new_uuid, output, read_capped, short, str_of, tool_list, CONFIG_MAX, MAX_ENTRIES, Adapter, AgentEvent, Launch, ModelOption, RunInput};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// Input, cached input, and output tokens.
type Totals = [u64; 3];

#[derive(Default)]
pub struct Codex {
    /// The thread's running token totals so far: Codex reports them, not each run's own.
    seen: Totals,
    /// A resumed thread whose totals so far could not be read: its next totals are not this run's own.
    unknown: bool,
    guard: Option<crate::guard::Guard>,
    /// This process: its item ids start again from 0 in the next one, also of the same run.
    process: String,
}

impl Adapter for Codex {
    fn bin(&self) -> &'static str {
        "codex"
    }

    fn instructions_in_message(&self) -> bool {
        true
    }

    /// Checked: `codex exec resume` with other `developer_instructions` still answers from the first ones.
    fn applies_system_on_resume(&self) -> bool {
        false
    }

    fn launch(&mut self, input: &RunInput, _out: &mut Vec<AgentEvent>) -> Launch {
        if let Some(id) = &input.session_id {
            let home = input.env.get("CODEX_HOME").cloned().or(std::env::var("CODEX_HOME").ok()).map(PathBuf::from);
            let home = home.or(std::env::var("HOME").ok().map(|h| Path::new(&h).join(".codex")));
            let last = home.and_then(|h| last_totals(&h, id));
            (self.seen, self.unknown) = (last.unwrap_or_default(), last.is_none());
        }
        self.guard = crate::guard::Guard::new(input, true); // an event doesn't tell the folder of its command
        self.process = new_uuid();
        let mut a: Vec<String> = vec!["exec".into()];
        if input.session_id.is_some() {
            a.push("resume".into());
        }
        a.extend(["--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox"].map(String::from));
        if !input.connectors {
            a.extend(["--disable", "apps"].map(String::from)); // checked on 0.179: no tool of codex_apps is left
        }
        if let Some(m) = &input.model {
            a.extend(["-m".into(), m.clone()]);
        }
        if let Some(e) = &input.effort {
            a.extend(["-c".into(), format!("model_reasoning_effort={}", Value::String(e.clone()))]);
        }
        if let Some(n) = input.compact_at {
            a.extend(["-c".into(), format!("model_auto_compact_token_limit={n}")]);
        }
        a.push("--".into());
        if let Some(id) = &input.session_id {
            a.push(id.clone());
        }
        a.push("-".into()); // the message is on stdin
        Launch { args: a, stdin: Some(input.prompt.clone()), ..Default::default() }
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
                let cmd = unwrap(str_of(item, "command"));
                out.push(AgentEvent::Tool { name: "shell".into(), detail: short(cmd), does: crate::activity::of("shell", cmd), act: self.act("shell", str_of(item, "command"), item) })
            }
            "item.started" if !kind.is_empty() => {
                let detail = match (item["server"].as_str(), item["tool"].as_str()) {
                    (Some(s), Some(t)) => format!("{s}.{t}"),
                    _ => str_of(item, "query").into(),
                };
                let files: Vec<&str> = item["changes"].as_array().into_iter().flatten().map(|c| str_of(c, "path")).collect();
                let does = if item["server"].is_string() { "tool" } else { crate::activity::of(kind, &files.join("\n")) };
                let act = match (item["server"].as_str(), item["tool"].as_str()) {
                    (Some(s), Some(t)) => self.act(&format!("mcp__{s}__{t}"), "", item),
                    _ => None,
                };
                out.push(AgentEvent::Tool { name: kind.into(), detail, does, act });
                if kind == "todo_list" {
                    out.push(AgentEvent::ToolDone); // the list stays open for the whole turn, the writing of it doesn't
                }
            }
            "item.completed" if !kind.is_empty() && kind != "todo_list" => out.extend([AgentEvent::ToolDone, AgentEvent::Activity]),
            "turn.started" => {}
            "turn.completed" => {
                // Running totals of the whole thread, resumed runs included: count only what is new, per counter.
                // All below the last ones (unknown thread start) are taken as this run's own; a single one
                // going down or missing is unknown and counts 0. With no base, nothing is certain: no usage.
                let now = ["input_tokens", "cached_input_tokens", "output_tokens"].map(|k| e["usage"][k].as_u64());
                let reset = !self.unknown && now.iter().zip(self.seen).all(|(n, s)| n.is_some_and(|n| n < s));
                let mut new = [0; 3];
                for i in 0..3 {
                    if let Some(n) = now[i] {
                        new[i] = if reset { n } else { n.saturating_sub(self.seen[i]) };
                        self.seen[i] = n;
                    }
                }
                let certain = !self.unknown;
                self.unknown &= now.contains(&None);
                if certain {
                    out.push(AgentEvent::Usage { input: new[0], cached: new[1].min(new[0]), output: new[2], cost_usd: None });
                }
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

    fn limits(&self) -> Option<Value> {
        last_limits(&home()?, crate::db::now())
    }

    /// It's written only while Codex works.
    fn limits_age(&self) -> Option<i64> {
        Some(120)
    }

    fn paid(&self) -> Option<String> {
        super::paid_key(&["OPENAI_API_KEY", "CODEX_API_KEY"]).or_else(|| paid(&home().unwrap_or_default()))
    }

    /// Skills in $CODEX_HOME/skills, MCP servers from config.toml.
    fn tools(&self) -> Value {
        let home = home().unwrap_or_default();
        let config = read_capped(&home.join("config.toml"), CONFIG_MAX, false, None).unwrap_or_default();
        tool_list(&home.join("skills"), mcp_servers(&String::from_utf8_lossy(&config)))
    }
}

fn home() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME").map(PathBuf::from).or(std::env::var_os("HOME").map(|h| Path::new(&h).join(".codex")))
}

/// MCP servers in config.toml: name, and whether the server has a `url`. Read with a TOML parser,
/// so comments and strings never pass for names; nothing if the file isn't valid TOML.
fn mcp_servers(text: &str) -> Vec<(String, bool)> {
    let Ok(t) = text.parse::<toml::Table>() else { return vec![] };
    let Some(servers) = t.get("mcp_servers").and_then(|v| v.as_table()) else { return vec![] };
    servers.iter().map(|(name, v)| (name.clone(), v.as_table().is_some_and(|s| s.contains_key("url")))).collect()
}

/// The last running totals in the thread's session file (sessions/YYYY/MM/DD/rollout-...-<id>.jsonl),
/// from the last line that has all three as numbers; none if there is no such file or line.
/// shortcut: walks every day's folder on each resume; fine at a few hundred files.
fn last_totals(home: &Path, id: &str) -> Option<Totals> {
    let suffix = format!("-{id}.jsonl");
    let file = session_files(home).find(|f| f.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(&suffix)))?;
    // Bytes, line by line: a cut first or last line (even mid UTF-8) must not hide the valid ones.
    let bytes = read_capped(&file, SESSION_TAIL, true, Some(&home.join("sessions")))?;
    bytes.split(|b| *b == b'\n').rev().filter_map(|l| serde_json::from_slice::<Value>(l).ok()).find_map(|v| {
        let u = &v["payload"]["info"]["total_token_usage"];
        (v["payload"]["type"] == "token_count").then_some(())?;
        Some([u["input_tokens"].as_u64()?, u["cached_input_tokens"].as_u64()?, u["output_tokens"].as_u64()?])
    })
}

/// How much of the end of a session file is read. Codex writes totals and limits after every turn.
/// shortcut: a turn that wrote more than this since its last totals reads as none; read back by blocks if that turns up.
const SESSION_TAIL: u64 = 4 << 20;

/// The most entries, folders and files, looked at in one scan of the sessions.
const MAX_SCAN: usize = 20_000;

/// Every session file: sessions/YYYY/MM/DD/*.jsonl, real folders and files only, never through a
/// link, sessions itself included. At most MAX_SCAN entries in all.
fn session_files(home: &Path) -> impl Iterator<Item = PathBuf> {
    let root = home.join("sessions");
    let real_root = std::fs::symlink_metadata(&root).is_ok_and(|m| m.is_dir());
    let left = std::rc::Rc::new(std::cell::Cell::new(if real_root { MAX_SCAN } else { 0 }));
    let list = move |dirs: bool| {
        let left = left.clone();
        move |p: PathBuf| {
            let left = left.clone();
            let room = move |_: &_| left.replace(left.get().saturating_sub(1)) > 0;
            let real = move |e: &std::fs::DirEntry| e.file_type().is_ok_and(|t| if dirs { t.is_dir() } else { t.is_file() && e.path().extension().is_some_and(|x| x == "jsonl") });
            std::fs::read_dir(p).into_iter().flatten().take(MAX_ENTRIES).take_while(room).flatten().filter(real).map(|e| e.path())
        }
    };
    list(true)(root).flat_map(list(true)).flat_map(list(true)).flat_map(list(false))
}

/// Does this login pay by use? With a ChatGPT login `OPENAI_API_KEY` in auth.json is null, and the last `rate_limits` tell
/// whether the account has credits. What can't be read counts as a yes.
fn paid(home: &Path) -> Option<String> {
    let auth: Option<Value> = read_capped(&home.join("auth.json"), CONFIG_MAX, false, None).and_then(|t| serde_json::from_slice(&t).ok());
    let Some(auth) = auth.filter(Value::is_object) else { return Some("can't read its login".into()) };
    if !auth["OPENAI_API_KEY"].is_null() {
        return Some("it's logged in with an API key".into());
    }
    let credits = last_line(home).map(|(_, l)| l["payload"]["rate_limits"]["credits"].clone()).unwrap_or_default();
    match (credits["has_credits"].as_bool(), credits["unlimited"].as_bool()) {
        (Some(false), Some(false)) => None,
        (None, _) | (_, None) => Some("can't tell whether the account has credits".into()),
        _ => Some("the account has credits, which it could spend".into()),
    }
}

/// The usage windows in that line. Codex writes them only while it works, so `seen_at` says how old they are.
fn last_limits(home: &Path, now: i64) -> Option<Value> {
    let (mtime, line) = last_line(home)?;
    windows(&line, mtime, now)
}

/// The last line with `rate_limits` of the newest of the last 20 session files that has one, and the file's time.
fn last_line(home: &Path) -> Option<(i64, Value)> {
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = session_files(home).filter_map(|f| Some((f.metadata().ok()?.modified().ok()?, f))).collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    files.into_iter().take(20).find_map(|(mtime, f)| {
        let bytes = read_capped(&f, SESSION_TAIL, true, Some(&home.join("sessions")))?;
        let line = bytes.split(|b| *b == b'\n').rev().filter_map(|l| serde_json::from_slice::<Value>(l).ok()).find(|v| v["payload"]["rate_limits"].is_object())?;
        let mtime = mtime.duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
        Some((mtime, line))
    })
}

/// The 5-hour and weekly windows of one line, by their length. One already reset is left out:
/// its percentage no longer holds.
fn windows(line: &Value, mtime: i64, now: i64) -> Option<Value> {
    let mut v = json!({});
    for w in ["primary", "secondary"].map(|k| &line["payload"]["rate_limits"][k]) {
        let key = match w["window_minutes"].as_i64() {
            Some(300) => "five_hour",
            Some(10080) => "week",
            _ => continue,
        };
        let (Some(used), Some(resets)) = (w["used_percent"].as_f64(), w["resets_at"].as_i64().and_then(|s| s.checked_mul(1000))) else { continue };
        if resets > now {
            v[key] = json!({ "used_percent": used, "resets_at": resets });
        }
    }
    (!v.as_object()?.is_empty()).then(|| {
        let at = line["timestamp"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok());
        v["seen_at"] = json!(at.map_or(mtime, |t| t.timestamp_millis()));
        v
    })
}

impl Codex {
    fn act(&mut self, tool: &str, command: &str, item: &Value) -> Option<crate::guard::Act> {
        let call = item["id"].as_str().map(|id| format!("{}-{id}", self.process)).unwrap_or_default();
        self.guard.as_mut()?.see(tool, command, &call)
    }
}

/// "/bin/bash -lc 'echo hi'" -> "echo hi"
fn unwrap(cmd: &str) -> &str {
    cmd.split_once(" -lc '")
        .or_else(|| cmd.split_once(" -c '"))
        .and_then(|(_, rest)| rest.strip_suffix('\''))
        .unwrap_or(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINE: &str = r#"{"timestamp":"2026-12-18T15:57:22.550Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"limit_id":"codex","primary":{"used_percent":28.0,"window_minutes":300,"resets_at":1797617593},"secondary":{"used_percent":18.0,"window_minutes":10080,"resets_at":1798157787},"credits":{"has_credits":false}}}}"#;

    #[test]
    fn each_tool_says_when_it_ends() {
        let mut out = Vec::new();
        for l in [
            r#"{"type":"item.started","item":{"type":"command_execution","command":"/bin/bash -lc 'cargo test'"}}"#,
            r#"{"type":"item.completed","item":{"type":"command_execution","command":"/bin/bash -lc 'cargo test'"}}"#,
            r#"{"type":"item.started","item":{"type":"todo_list","items":[]}}"#,
            r#"{"type":"item.completed","item":{"type":"todo_list","items":[]}}"#,
            r#"{"type":"item.started","item":{"type":"file_change","changes":[{"path":"/x/notes.md","kind":"add"}]}}"#,
            r#"{"type":"item.completed","item":{"type":"file_change","changes":[{"path":"/x/notes.md","kind":"add"}]}}"#,
            r#"{"type":"item.completed","item":{"type":"agent_message","text":"done"}}"#,
        ] {
            Codex::default().on_event(&serde_json::from_str(l).unwrap(), &mut out);
        }
        let told: Vec<_> = out.iter().filter_map(|e| match e { AgentEvent::Tool { does, .. } => Some(*does), AgentEvent::ToolDone => Some("end"), _ => None }).collect();
        assert_eq!(told, ["testing", "end", "planning", "end", "writing", "end"], "the list stays open all turn: writing it ends at once");
    }

    /// Item ids start from 0 in each process: two of one run are two calls, one told twice is one. Off, no call is told.
    #[test]
    fn a_watched_call_has_an_id_of_its_process() {
        let input = |watch| RunInput {
            prompt: "go".into(), system: String::new(), session_id: None, fork_to: None, cwd: "/srv/app".into(), model: None, effort: None, profile: None, connectors: true,
            env: Default::default(), state_dir: ".".into(), notes: None, compact_at: None, talk: None, watch,
        };
        let line: Value = serde_json::from_str(r#"{"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/bash -lc 'git push'"}}"#).unwrap();
        let calls = |watch| {
            let (mut c, mut out) = (Codex::default(), Vec::new());
            c.launch(&input(watch), &mut out);
            c.on_event(&line, &mut out);
            c.on_event(&line, &mut out);
            out.into_iter().filter_map(|e| match e { AgentEvent::Tool { act, .. } => Some(act.and_then(|a| a.call)), _ => None }).collect::<Vec<_>>()
        };
        let (one, two) = (calls(true), calls(true));
        assert!(one[0].as_ref().unwrap().ends_with("-item_0") && one[0] == one[1] && one[0] != two[0]);
        assert_eq!(calls(false), [None, None]);
    }

    #[test]
    fn usage_windows_from_a_session_line() {
        let line: Value = serde_json::from_str(LINE).unwrap();
        let seen = 1797609442550i64;
        assert_eq!(
            windows(&line, 1, 1797600000000).unwrap(),
            json!({ "five_hour": { "used_percent": 28.0, "resets_at": 1797617593000i64 }, "week": { "used_percent": 18.0, "resets_at": 1798157787000i64 }, "seen_at": seen })
        );
        // The 5-hour window has reset: only the week is left. Both reset: nothing.
        assert_eq!(windows(&line, 1, 1797617593000).unwrap(), json!({ "week": { "used_percent": 18.0, "resets_at": 1798157787000i64 }, "seen_at": seen }));
        assert_eq!(windows(&line, 1, 1798157787000), None);
        // No timestamp: the file's time.
        let mut bare = line.clone();
        bare.as_object_mut().unwrap().remove("timestamp");
        assert_eq!(windows(&bare, 5, 0).unwrap()["seen_at"], json!(5));
        // A reset time too big for milliseconds is left out, not wrapped around.
        let huge: Value = serde_json::from_str(&LINE.replace("1797617593", &i64::MAX.to_string())).unwrap();
        assert_eq!(windows(&huge, 1, 0).unwrap()["five_hour"], Value::Null);
    }

    #[test]
    fn a_login_that_may_pay_by_use() {
        let home = std::env::temp_dir().join(format!("codex-paid-{}", std::process::id()));
        let day = home.join("sessions/2026/12/18");
        std::fs::create_dir_all(&day).unwrap();
        let ask = |auth: &str, credits: &str| {
            std::fs::write(home.join("auth.json"), auth).unwrap();
            std::fs::write(day.join("rollout-a.jsonl"), LINE.replace(r#"{"has_credits":false}"#, credits)).unwrap();
            paid(&home)
        };
        let (plan, none) = (r#"{"auth_mode":"chatgpt","OPENAI_API_KEY":null,"tokens":{}}"#, r#"{"has_credits":false,"unlimited":false,"balance":"0"}"#);
        assert_eq!(ask(plan, none), None);
        assert!(ask(r#"{"OPENAI_API_KEY":"made-up"}"#, none).unwrap().contains("API key"));
        assert!(ask("", none).is_some(), "no login to read");
        for c in [r#"{"has_credits":true,"unlimited":false}"#, r#"{"has_credits":false,"unlimited":true}"#, r#"{"has_credits":false}"#, "null"] {
            assert!(ask(plan, c).is_some(), "{c}");
        }
        std::fs::remove_dir_all(&home).unwrap();
        assert!(paid(&home).is_some());
    }

    #[test]
    fn mcp_servers_by_name_and_kind() {
        let toml = "model = \"x\"\n[mcp_servers.files]\ncommand = \"npx\"\n[mcp_servers.files.env]\nurl = \"not the server's\"\n\
            [mcp_servers.\"web.site\"]\nurl = \"https://example.test/mcp\"\n[mcp_servers.only.env]\nTOKEN = \"s\"\n[profiles.mcp_servers.x]\nurl = \"y\"\n";
        assert_eq!(mcp_servers(toml), [("files".into(), false), ("only".into(), false), ("web.site".into(), true)]);
        assert!(mcp_servers("").is_empty());
    }

    /// Reviewer's cases: comments and lines of multiline strings never reach the answer.
    #[test]
    fn mcp_servers_never_show_comments_or_string_lines() {
        assert_eq!(mcp_servers("[mcp_servers.demo] # SENTINEL\ncommand = \"x\"\n"), [("demo".into(), false)]);
        let toml = "[mcp_servers.real]\ncommand = \"x\"\nnote = \"\"\"\n[mcp_servers.SENTINEL]\nurl = \"u\"\n\"\"\"\n";
        assert_eq!(mcp_servers(toml), [("real".into(), false)]);
        let toml = "[mcp_servers.real]\nnote = \'\'\'\n[mcp_servers.SENTINEL]\n\'\'\'\n";
        assert_eq!(mcp_servers(toml), [("real".into(), false)]);
        // Written inline or with dotted keys, as TOML allows.
        let toml = "mcp_servers.dotted.url = \"u\"\n[mcp_servers.inline]\ncommand = \"x\"\n";
        assert_eq!(mcp_servers(toml), [("dotted".into(), true), ("inline".into(), false)]);
        // Not valid TOML: nothing, rather than a guess.
        assert!(mcp_servers("[mcp_servers.a]\ncommand = \"x\n").is_empty());
    }

    /// Reviewer's case: a FIFO, a link to /dev/zero, and a huge sparse file among the sessions are
    /// never waited on nor read whole; the valid line at the end of the huge one still counts.
    #[test]
    fn special_and_huge_session_files_are_skipped_or_read_at_the_tail() {
        let home = std::env::temp_dir().join(format!("codex-special-{}", std::process::id()));
        let day = home.join("sessions/2026/12/18");
        std::fs::create_dir_all(&day).unwrap();
        let fifo = day.join("rollout-fifo-t1.jsonl");
        assert!(std::process::Command::new("mkfifo").arg(&fifo).status().unwrap().success());
        std::os::unix::fs::symlink("/dev/zero", day.join("rollout-zero-t2.jsonl")).unwrap();
        std::os::unix::fs::symlink("/dev/zero", home.join("sessions/2026/12/17")).unwrap();
        let big = std::fs::File::create(day.join("rollout-big-t3.jsonl")).unwrap();
        big.set_len(8 << 30).unwrap();
        let tail = format!("\n{LINE}\n{{\"payload\":{{\"type\":\"token_count\",\"info\":{{\"total_token_usage\":{{\"input_tokens\":5,\"cached_input_tokens\":1,\"output_tokens\":2}}}}}}}}\n");
        std::os::unix::fs::FileExt::write_at(&big, tail.as_bytes(), 8 << 30).unwrap();
        let started = std::time::Instant::now();
        assert_eq!(last_limits(&home, 0).unwrap()["five_hour"]["used_percent"], json!(28.0));
        assert_eq!(last_totals(&home, "t3"), Some([5, 1, 2]));
        assert_eq!((last_totals(&home, "t1"), last_totals(&home, "t2")), (None, None));
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        std::fs::remove_dir_all(&home).unwrap();
    }

    /// A folder of the session path swapped for a link after the listing: the file it leads to, outside
    /// the sessions, is never read.
    #[test]
    fn a_session_file_is_read_only_under_the_sessions_root() {
        let home = std::env::temp_dir().join(format!("codex-root-{}", std::process::id()));
        let outside = home.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(home.join("sessions/2026/12")).unwrap();
        std::fs::write(outside.join("rollout-x-t9.jsonl"), "secret\n").unwrap();
        std::os::unix::fs::symlink(&outside, home.join("sessions/2026/12/18")).unwrap();
        let root = home.join("sessions");
        let file = root.join("2026/12/18/rollout-x-t9.jsonl");
        assert_eq!(read_capped(&file, 99, true, None).as_deref(), Some(&b"secret\n"[..]), "the link works");
        assert_eq!(read_capped(&file, 99, true, Some(&root)), None);
        std::fs::remove_file(home.join("sessions/2026/12/18")).unwrap();
        std::fs::create_dir(home.join("sessions/2026/12/18")).unwrap();
        std::fs::write(&file, "mine\n").unwrap();
        assert_eq!(read_capped(&file, 99, true, Some(&root)).as_deref(), Some(&b"mine\n"[..]));
        std::fs::remove_dir_all(&home).unwrap();
    }

    /// Reviewer's cases: sessions itself a link is never followed, and a scan stops at MAX_SCAN entries.
    #[test]
    fn the_sessions_root_is_no_link_and_a_scan_is_capped() {
        let home = std::env::temp_dir().join(format!("codex-root-link-{}", std::process::id()));
        let day = home.join("outside/2026/12/18");
        std::fs::create_dir_all(&day).unwrap();
        std::fs::write(day.join("rollout-x-t8.jsonl"), format!("{LINE}\n")).unwrap();
        std::os::unix::fs::symlink(home.join("outside"), home.join("sessions")).unwrap();
        assert_eq!(session_files(&home).count(), 0);
        assert_eq!(last_limits(&home, 0), None);
        let root = home.join("sessions");
        assert_eq!(read_capped(&root.join("2026/12/18/rollout-x-t8.jsonl"), 9999, true, Some(&root)), None);
        std::fs::remove_file(&root).unwrap();
        for d in 0..5 {
            let day = home.join(format!("sessions/2026/12/{d:02}"));
            std::fs::create_dir_all(&day).unwrap();
            for i in 0..4100 {
                std::fs::File::create(day.join(format!("{i}.jsonl"))).unwrap();
            }
        }
        // 20 500 files under 2 + 5 folders: the folders count too.
        assert_eq!(session_files(&home).count(), MAX_SCAN - 7);
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn usage_windows_from_the_newest_file_that_has_them() {
        let home = std::env::temp_dir().join(format!("codex-limits-{}", std::process::id()));
        assert_eq!(last_limits(&home, 0), None, "no sessions");
        let day = home.join("sessions/2026/12/18");
        std::fs::create_dir_all(&day).unwrap();
        std::fs::write(day.join("rollout-a.jsonl"), format!("{LINE}\n{{\"payload\":{{\"type\":\"token_count\",\"rate_limits\":null}}}}\n")).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(day.join("rollout-b.jsonl"), "{\"payload\":{\"type\":\"other\"}}\n").unwrap();
        assert_eq!(last_limits(&home, 0).unwrap()["five_hour"]["used_percent"], json!(28.0), "the newest file has none: the one before");
        assert_eq!(last_limits(&home, 1798157787000), None, "the newest data is all past its reset");
        std::fs::remove_dir_all(&home).unwrap();
    }
}
