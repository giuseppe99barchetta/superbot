//! Runs the real `botd` and `botctl` against a fake `claude`: a shell script that runs
//! `<bot id>.sh` from the test folder. No network, no quota. Scripts and tests signal
//! each other through files, so nothing depends on fixed sleeps.

use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

const FAKE_CLAUDE: &str = r#"#!/bin/sh
for PROMPT; do :; done
echo "$BOT_ID $(printf %s "$PROMPT" | tr '\n' ' ')" >> "$FAKE_DIR/runs"
say() { printf '{"type":"assistant","message":{"content":[{"type":"text","text":"%s"}]}}\n' "$1"; }
mark() { : > "$FAKE_DIR/$1"; }
await() { n=0; while [ ! -e "$FAKE_DIR/$1" ] && [ $n -lt 1000 ]; do sleep 0.02; n=$((n+1)); done; }
echo $$ >> "$FAKE_DIR/pids"
if [ -e "$FAKE_DIR/$BOT_ID.sh" ]; then . "$FAKE_DIR/$BOT_ID.sh"; else say ok; fi
"#;

struct Server {
    dir: PathBuf,
    port: u16,
    child: Child,
    envs: Vec<(&'static str, &'static str)>,
}

impl Server {
    fn start() -> Server {
        Server::with(new_dir(), &[])
    }

    fn with(dir: PathBuf, envs: &[(&'static str, &'static str)]) -> Server {
        let port = free_port();
        let mut s = Server { child: spawn(&dir, port, envs), dir, port, envs: envs.to_vec() };
        s.wait_up();
        s
    }

    fn wait_up(&mut self) {
        let end = Instant::now() + Duration::from_secs(20);
        while TcpStream::connect(("127.0.0.1", self.port)).is_err() {
            assert!(self.child.try_wait().unwrap().is_none(), "botd exited");
            assert!(Instant::now() < end, "botd didn't start");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Stops botd with `signal`, kills what the harness left behind, and starts it again.
    fn restart(&mut self, signal: &str) {
        kill(signal, &self.child.id().to_string());
        self.child.wait().unwrap();
        for pid in self.read("pids").lines() {
            kill("KILL", &format!("-{pid}"));
        }
        self.child = spawn(&self.dir, self.port, &self.envs);
        self.wait_up();
    }

    fn http(&self, method: &str, path: &str, body: Value) -> (u16, String) {
        let body = if body.is_null() { String::new() } else { body.to_string() };
        let mut s = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        write!(s, "{method} {path} HTTP/1.0\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
        let mut res = String::new();
        s.read_to_string(&mut res).unwrap();
        let (head, body) = res.split_once("\r\n\r\n").unwrap();
        (head.split_whitespace().nth(1).unwrap().parse().unwrap(), body.into())
    }

    fn json(&self, method: &str, path: &str, body: Value) -> Value {
        let (code, text) = self.http(method, path, body);
        assert!((200..300).contains(&code), "{method} {path}: {code} {text}");
        serde_json::from_str(&text).unwrap()
    }

    fn bot(&self, name: &str) -> String {
        self.json("POST", "/api/bots", json!({ "name": name, "harness": "claude" }))["id"].as_str().unwrap().into()
    }

    /// What the fake harness does when this Bot runs. `$PROMPT` holds the prompt.
    fn script(&self, bot: &str, sh: &str) {
        std::fs::write(self.dir.join(format!("{bot}.sh")), sh).unwrap();
    }

    fn user(&self, bot: &str, text: &str) -> i64 {
        self.json("POST", &format!("/api/bots/{bot}/messages"), json!({ "text": text }))["id"].as_i64().unwrap()
    }

    fn messages(&self, bot: &str) -> Vec<Value> {
        self.json("GET", &format!("/api/bots/{bot}/messages"), Value::Null).as_array().unwrap().clone()
    }

    fn role(&self, bot: &str, role: &str) -> Vec<Value> {
        self.messages(bot).into_iter().filter(|m| m["role"] == role).collect()
    }

    fn botctl(&self, bot: &str, args: &[&str]) -> Command {
        let mut c = Command::new(env!("CARGO_BIN_EXE_botctl"));
        c.args(args).env_clear().envs([("BOT_ID", bot), ("BOT_TOKEN", "-"), ("BOT_API", &format!("http://127.0.0.1:{}", self.port))]);
        c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        c
    }

    fn ok(&self, bot: &str, args: &[&str]) -> String {
        let o = self.botctl(bot, args).output().unwrap();
        assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
        stdout(&o)
    }

    fn mark(&self, name: &str) {
        std::fs::write(self.dir.join(name), "").unwrap();
    }

    fn await_mark(&self, name: &str) {
        until(name, || self.dir.join(name).exists());
    }

    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.dir.join(name)).unwrap_or_default()
    }

    /// Every harness start of this Bot: its prompts, in order.
    fn runs(&self, bot: &str) -> Vec<String> {
        self.read("runs").lines().filter_map(|l| l.strip_prefix(&format!("{bot} "))).map(String::from).collect()
    }

    fn idle(&self) {
        until("all Bots idle", || {
            let open = "SELECT count(*) FROM messages WHERE status IN ('queued', 'running')";
            self.db().query_row(open, [], |r| r.get::<_, i64>(0)).unwrap() == 0
                && self.json("GET", "/api/bots", Value::Null).as_array().unwrap().iter().all(|b| b["working"] == false)
        });
    }

    fn db(&self) -> rusqlite::Connection {
        rusqlite::Connection::open_with_flags(self.dir.join("data/app.sqlite"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap()
    }

    fn status(&self, message: i64) -> String {
        self.db().query_row("SELECT status FROM messages WHERE id = ?", [message], |r| r.get(0)).unwrap()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        for pid in self.read("pids").lines() {
            kill("KILL", &format!("-{pid}"));
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Below the range the system hands to clients, and never the same one twice: tests run in parallel.
/// Doesn't bind to check: a process started meanwhile by another test would inherit that socket.
fn free_port() -> u16 {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    loop {
        let port = 20_000 + ((std::process::id() * 64 + NEXT.fetch_add(1, Ordering::SeqCst)) % 12_000) as u16;
        if TcpStream::connect(("127.0.0.1", port)).is_err() {
            return port;
        }
    }
}

fn new_dir() -> PathBuf {
    static N: AtomicU32 = AtomicU32::new(0);
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    std::fs::create_dir_all(dir.join("bin")).unwrap();
    let claude = dir.join("bin/claude");
    std::fs::write(&claude, FAKE_CLAUDE).unwrap();
    assert!(Command::new("chmod").arg("+x").arg(&claude).status().unwrap().success());
    dir
}

fn spawn(dir: &Path, port: u16, envs: &[(&str, &str)]) -> Child {
    let botd = Path::new(env!("CARGO_BIN_EXE_botd"));
    let path = format!("{}:/usr/bin:/bin:{}", dir.join("bin").display(), botd.parent().unwrap().display());
    Command::new(botd)
        .env_clear()
        .envs([("PATH", path.as_str()), ("PORT", &port.to_string()), ("SCREENS", "off"), ("AUTH_PASSWORD", "")])
        .envs([("HOME", dir), ("FAKE_DIR", dir), ("DATA_DIR", &dir.join("data")), ("WORKSPACE_DIR", &dir.join("workspace"))])
        .envs(envs.iter().copied())
        .stdout(Stdio::null())
        .spawn()
        .unwrap()
}

fn kill(signal: &str, pid: &str) {
    let _ = Command::new("kill").args([&format!("-{signal}"), "--", pid]).stderr(Stdio::null()).status();
}

fn stdout(o: &Output) -> String {
    String::from_utf8_lossy(&o.stdout).trim().into()
}

#[track_caller]
fn until(what: &str, mut ready: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(20);
    while !ready() {
        assert!(Instant::now() < end, "timed out waiting for: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn ask_waits_and_prints_the_reply() {
    let s = Server::start();
    let (a, b) = (s.bot("Ann"), s.bot("Ben"));
    s.script(&b, "say one; say two");
    assert_eq!(s.ok(&a, &["ask", "ben", "hello"]), "one\n\ntwo");
    s.idle();
    assert!(s.role(&a, "reply").is_empty());
    assert_eq!(s.runs(&b).len(), 1);
    assert!(s.runs(&b)[0].contains("Ann") && s.runs(&b)[0].ends_with("hello"));
}

#[test]
fn bubbles_link_to_the_message_they_answer() {
    let s = Server::start();
    let (a, b) = (s.bot("Ann"), s.bot("Ben"));
    s.script(&a, r#"say "got: $PROMPT""#);
    let (one, two) = (s.user(&a, "first"), s.user(&a, "second"));
    s.idle();
    let links: Vec<_> = s.role(&a, "bot").iter().map(|m| (m["text"].as_str().unwrap().to_string(), m["replyTo"].as_i64())).collect();
    assert_eq!(links, [("got: first".into(), Some(one)), ("got: second".into(), Some(two))]);
    assert_eq!(s.role(&a, "user")[0]["replyTo"], Value::Null);

    // A reply that came too late for `ask` points to the message that asked.
    s.script(&b, "mark started; await go; say late");
    let mut ask = s.botctl(&a, &["ask", "Ben", "slow one"]).spawn().unwrap();
    s.await_mark("started");
    ask.kill().unwrap();
    ask.wait().unwrap();
    s.mark("go");
    until("the reply", || !s.role(&a, "reply").is_empty());
    let (peer, reply) = (&s.role(&b, "peer")[0], &s.role(&a, "reply")[0]);
    assert_eq!((&reply["text"], &reply["replyTo"]), (&json!("late"), &peer["id"]));
}

#[test]
fn handoff_card_links_to_the_running_message() {
    let s = Server::start();
    let a = s.bot("Ann");
    s.script(&a, "mark started; await go; say done");
    let id = s.user(&a, "log in somewhere");
    s.await_mark("started");
    let mut handoff = s.botctl(&a, &["handoff", "Log in"]).spawn().unwrap();
    until("the card", || s.role(&a, "bot").len() == 1);
    assert_eq!(s.role(&a, "bot")[0]["replyTo"], id);
    let _ = handoff.kill();
    let _ = handoff.wait();
}

/// Asks like a client that hangs up: the outcome must come back as a "reply". Returns the task id.
fn ask_and_leave(s: &Server, from: &str, to: &str, text: &str) -> i64 {
    let mut ask = s.botctl(from, &["ask", to, text]).spawn().unwrap();
    let mut id = 0;
    until("the peer message", || {
        id = s.role(to, "peer").iter().find(|m| m["text"] == text).and_then(|m| m["id"].as_i64()).unwrap_or(0);
        id > 0
    });
    ask.kill().unwrap();
    ask.wait().unwrap();
    id
}

impl Server {
    /// (status, result, error)
    fn task(&self, id: i64) -> (String, String, String) {
        let sql = "SELECT status, coalesce(result, ''), coalesce(error, '') FROM tasks WHERE id = ?";
        self.db().query_row(sql, [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap()
    }

    /// Waits for the outcome of a task and checks that it was delivered exactly once.
    #[track_caller]
    fn delivered(&self, asker: &str, id: i64) -> String {
        until("the result", || self.role(asker, "reply").iter().any(|m| m["replyTo"] == id));
        self.idle();
        let replies: Vec<_> = self.role(asker, "reply").into_iter().filter(|m| m["replyTo"] == id).collect();
        assert_eq!(replies.len(), 1);
        assert_eq!(self.runs(asker).iter().filter(|p| p.starts_with(&format!("(Result of task #{id} "))).count(), 1);
        replies[0]["text"].as_str().unwrap().into()
    }
}

#[test]
fn every_outcome_is_delivered_once() {
    let s = Server::start();
    let (a, b) = (s.bot("Ann"), s.bot("Ben"));
    s.script(&b, r#"mark "started-$PROMPT"; case "$PROMPT" in
        *good) await go; say fine;;
        *crash) await go; say half; echo "no credit" >&2; exit 3;;
        *silent) await go;;
    esac"#);
    let ids = ["good", "crash", "silent"].map(|t| ask_and_leave(&s, &a, &b, t));
    s.mark("go");
    assert_eq!(s.delivered(&a, ids[0]), "fine");
    assert_eq!(s.task(ids[0]), ("done".into(), "fine".into(), "".into()));
    assert_eq!(s.delivered(&a, ids[1]), "Task failed: no credit\n\nPartial result:\nhalf");
    assert_eq!(s.task(ids[1]), ("failed".into(), "half".into(), "no credit".into()));
    assert_eq!(s.delivered(&a, ids[2]), "Done.");
    assert_eq!(s.runs(&b).len(), 3);
}

#[test]
fn result_prompt_names_the_task_and_the_request() {
    let s = Server::start();
    let (a, b) = (s.bot("Ann"), s.bot("Ben"));
    s.script(&b, "await go; say tidy");
    s.script(&a, r#"case "$PROMPT" in
        "(Result"*) mark got;;
        *) botctl ask Ben "sort the mail" & say "on it"; await asked; kill $!; mark left;;
    esac"#);
    s.user(&a, "clean   my inbox");
    until("the task", || s.role(&b, "peer").len() == 1);
    s.mark("asked");
    s.await_mark("left");
    s.mark("go");
    s.await_mark("got");
    let id = s.role(&b, "peer")[0]["id"].as_i64().unwrap();
    assert!(s.runs(&b)[0].starts_with(&format!("(Task #{id} from Ann (id {a}), another Bot. Your reply goes back to them, not the user.)")));
    let run = s.runs(&a).pop().unwrap();
    assert!(run.starts_with(&format!(
        "(Result of task #{id} from Ben (id {b}): done. You asked: \"sort the mail\". It belongs to this request: \"clean my inbox\"."
    )), "{run}");
    assert!(run.ends_with("tidy"));
}

#[test]
fn timeout_is_a_failure() {
    let s = Server::with(new_dir(), &[("RUN_TIMEOUT_MINUTES", "0")]);
    let (a, b) = (s.bot("Ann"), s.bot("Ben"));
    s.script(&b, "await never");
    let out = s.ok(&a, &["ask", "Ben", "slow"]);
    assert!(out.starts_with("Task failed: I hit the 0 minute limit"), "{out}");
    let id = s.role(&b, "peer")[0]["id"].as_i64().unwrap();
    assert_eq!(s.task(id).0, "failed");
    assert!(s.role(&a, "reply").is_empty());
}

#[test]
fn long_results_are_cut_in_the_reply_only() {
    let s = Server::start();
    let (a, b) = (s.bot("Ann"), s.bot("Ben"));
    s.script(&b, r#"await go; say "$(head -c 25000 /dev/zero | tr '\0' x)""#);
    let id = ask_and_leave(&s, &a, &b, "a lot");
    s.mark("go");
    let reply = s.delivered(&a, id);
    assert!(reply.starts_with(&"x".repeat(20_000)) && reply.ends_with(&format!("x\n\n[Cut. Full result: botctl task {id}]")));
    assert_eq!(s.task(id).1.len(), 25_000);
}

/// The Telegram-style reader of the database relies on this: a message is "running"
/// before its first bubble and "done" only after the last one.
#[test]
fn message_status_frames_its_bubbles() {
    let s = Server::start();
    let a = s.bot("Ann");
    s.script(&a, "say one; await go; say two");
    let (first, second) = (s.user(&a, "1"), s.user(&a, "2"));
    until("the first bubble", || s.role(&a, "bot").len() == 1);
    assert_eq!((s.status(first), s.status(second)), ("running".into(), "queued".into()));
    s.mark("go");
    until("both done", || {
        let sql = "SELECT (SELECT status FROM messages WHERE id = ?1), (SELECT count(*) FROM messages WHERE reply_to = ?1),
                          (SELECT status FROM messages WHERE id = ?2), (SELECT count(*) FROM messages WHERE reply_to = ?2)";
        let (s1, n1, s2, n2): (String, i64, String, i64) =
            s.db().query_row(sql, [first, second], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap();
        assert!(s1 != "done" || n1 == 2);
        assert!(s2 == "queued" || s1 == "done", "two messages at once");
        assert!(n2 == 0 || s2 != "queued");
        s2 == "done"
    });
}

fn restart_keeps_tasks(signal: &str) {
    let mut s = Server::start();
    let (a, b) = (s.bot("Ann"), s.bot("Ben"));
    s.script(&b, r#"case "$PROMPT" in *first) say half; mark started; await never;; *) say fine;; esac"#);
    let first = ask_and_leave(&s, &a, &b, "first");
    s.await_mark("started");
    let second = ask_and_leave(&s, &a, &b, "second");
    s.restart(signal);
    let reply = s.delivered(&a, first);
    assert!(reply.starts_with("Task interrupted: A server restart interrupted this task."), "{reply}");
    assert!(reply.ends_with("Partial result:\nhalf"));
    assert_eq!(s.delivered(&a, second), "fine");
    assert_eq!(s.runs(&b).len(), 2, "nothing runs twice");
    assert_eq!((s.task(first).0, s.task(second).0), ("interrupted".into(), "done".into()));
    s.restart(signal);
    s.idle();
    assert_eq!((s.runs(&b).len(), s.runs(&a).len()), (2, 2));
}

#[test]
fn restart_after_sigterm() {
    restart_keeps_tasks("TERM");
}

#[test]
fn restart_after_sigkill() {
    restart_keeps_tasks("KILL");
}

#[test]
fn restart_while_reading_a_result_points_to_it() {
    let mut s = Server::start();
    let (a, b) = (s.bot("Ann"), s.bot("Ben"));
    s.script(&a, "mark reading; await never");
    s.script(&b, "await go; say ok");
    let id = ask_and_leave(&s, &a, &b, "hi");
    s.mark("go");
    s.await_mark("reading");
    s.restart("KILL");
    s.idle();
    let last = s.messages(&a).pop().unwrap();
    assert!(last["error"] == true && last["text"].as_str().unwrap().contains(&format!("botctl task {id}")), "{last}");
    assert_eq!(s.runs(&a).len(), 1);
}

#[test]
fn stop_keeps_results_and_tells_askers() {
    let s = Server::start();
    let (a, b, c) = (s.bot("Ann"), s.bot("Ben"), s.bot("Cat"));
    s.script(&b, r#"case "$PROMPT" in "(Result"*) say read;; *) mark "started"; await never;; esac"#);
    let running = ask_and_leave(&s, &a, &b, "one");
    s.await_mark("started");
    let queued = ask_and_leave(&s, &a, &b, "two");
    let user = s.user(&b, "three");
    s.script(&c, "await go; say ok");
    let result = ask_and_leave(&s, &b, &c, "for Ben");
    s.mark("go");
    until("Cat's result", || s.role(&b, "reply").len() == 1);
    s.json("POST", &format!("/api/bots/{b}/stop"), Value::Null);
    assert!(s.delivered(&a, running).starts_with("Task cancelled: "));
    assert!(s.delivered(&a, queued).starts_with("Task cancelled: "));
    assert_eq!((s.task(running).0, s.task(queued).0), ("cancelled".into(), "cancelled".into()));
    assert_eq!(s.delivered(&b, result), "ok");
    assert_eq!(s.status(user), "done");
    assert_eq!(s.runs(&b).len(), 2); // the stopped task and the result
}

#[test]
fn deleting_a_working_bot_tells_the_asker() {
    let s = Server::start();
    let (a, b) = (s.bot("Ann"), s.bot("Ben"));
    s.script(&b, "say half; mark started; trap 'say bye; exit' TERM; await never");
    let running = ask_and_leave(&s, &a, &b, "one");
    s.await_mark("started");
    let queued = ask_and_leave(&s, &a, &b, "two");
    s.json("DELETE", &format!("/api/bots/{b}"), Value::Null);
    for id in [running, queued] {
        assert_eq!(s.delivered(&a, id), "Task failed: The Bot was deleted.");
    }
    assert_eq!(s.runs(&b).len(), 1);
    s.user(&a, "still there?");
    s.idle();
}

#[test]
fn idle_never_overtakes_the_next_start() {
    let s = Server::start();
    let a = s.bot("Ann");
    let mut sse = TcpStream::connect(("127.0.0.1", s.port)).unwrap();
    write!(sse, "GET /api/events HTTP/1.0\r\n\r\n").unwrap();
    sse.set_read_timeout(Some(Duration::from_millis(500))).unwrap();
    for i in 0..30 {
        s.user(&a, &i.to_string());
        until("the bubble", || s.role(&a, "bot").len() > i);
    }
    s.idle();
    let mut raw = Vec::new();
    let _ = sse.read_to_end(&mut raw); // ends with the read timeout
    let mut started = false;
    for line in String::from_utf8(raw).unwrap().lines().filter_map(|l| l.strip_prefix("data: ")) {
        let e: Value = serde_json::from_str(line).unwrap();
        match (e["type"].as_str().unwrap(), e["working"].as_bool()) {
            ("status", Some(true)) => started = true,
            ("status", Some(false)) => assert!(!started, "idle sent after the next start"),
            ("message", _) if e["message"]["role"] == "bot" => started = false,
            _ => {}
        }
    }
    assert!(!started);
}

#[test]
fn work_left_by_the_previous_version_is_delivered() {
    let dir = new_dir();
    std::fs::create_dir_all(dir.join("data")).unwrap();
    let db = rusqlite::Connection::open(dir.join("data/app.sqlite")).unwrap();
    db.execute_batch(include_str!("old_schema.sql")).unwrap();
    drop(db);
    let mut s = Server::with(dir, &[]);
    assert!(s.delivered("aaaa", 2).starts_with("Task interrupted: "));
    assert_eq!(s.delivered("aaaa", 3), "ok");
    assert_eq!(s.runs("bbbb").len(), 1);
    assert_eq!(s.messages("aaaa")[0]["text"], "old chat");
    let before = s.messages("aaaa");
    s.restart("TERM");
    s.idle();
    assert_eq!(s.messages("aaaa"), before);
}

/// A crash right after a Bot was deleted: its task is still open, its message is gone.
#[test]
fn task_of_a_deleted_bot_ends_at_the_next_start() {
    let mut s = Server::start();
    let (a, b) = (s.bot("Ann"), s.bot("Ben"));
    s.script(&b, "mark started; await never");
    let id = ask_and_leave(&s, &a, &b, "one");
    s.await_mark("started");
    kill("KILL", &s.child.id().to_string());
    s.child.wait().unwrap();
    let db = rusqlite::Connection::open(s.dir.join("data/app.sqlite")).unwrap();
    db.execute_batch(&format!("PRAGMA foreign_keys = ON; DELETE FROM bots WHERE id = '{b}'")).unwrap();
    drop(db);
    s.restart("KILL");
    assert_eq!(s.delivered(&a, id), "Task failed: The Bot was deleted.");
    assert_eq!(s.role(&a, "bot").len(), 1);
}

#[test]
fn user_messages_go_before_results_and_routines() {
    let s = Server::start();
    let (a, b) = (s.bot("Ann"), s.bot("Ben"));
    s.script(&a, r#"case "$PROMPT" in first) mark started; await go;; esac; say ok"#);
    s.script(&b, "await ben; say sorted");
    let id = ask_and_leave(&s, &a, &b, "sort");
    s.user(&a, "first");
    s.await_mark("started");
    s.json("POST", &format!("/api/bots/{a}/routines"), json!({ "name": "Daily", "cron": "* * * * *", "instruction": "check" }));
    until("the routine", || !s.role(&a, "routine").is_empty());
    s.mark("ben");
    until("the result", || !s.role(&a, "reply").is_empty());
    s.user(&a, "second");
    s.user(&a, "third");
    s.mark("go");
    s.idle();
    let runs = s.runs(&a);
    assert_eq!(runs[..3], ["first", "second", "third"]);
    assert!(runs[3].starts_with(&format!("(Result of task #{id} ")));
    assert!(runs[4].starts_with("(Scheduled routine) Daily"));
}

/// Same order when the queue is rebuilt from the database.
#[test]
fn restart_keeps_the_order() {
    let dir = new_dir();
    std::fs::create_dir_all(dir.join("data")).unwrap();
    let db = rusqlite::Connection::open(dir.join("data/app.sqlite")).unwrap();
    db.execute_batch(include_str!("old_schema.sql")).unwrap();
    db.execute_batch(
        "INSERT INTO messages (id, bot_id, role, text, status, from_bot, created_at) VALUES
          (4, 'aaaa', 'routine', 'late', 'queued', NULL, 4), (5, 'aaaa', 'reply', 'result', 'queued', 'bbbb', 5), (6, 'aaaa', 'user', 'hi', 'queued', NULL, 6);
        DELETE FROM messages WHERE role = 'peer';",
    ).unwrap();
    drop(db);
    let s = Server::with(dir, &[]);
    s.idle();
    let runs = s.runs("aaaa");
    assert_eq!((runs[0].as_str(), runs[2].as_str()), ("hi", "(Scheduled routine) late"));
    assert!(runs[1].starts_with("(Reply from Ben") && runs[1].ends_with("result"));
}
