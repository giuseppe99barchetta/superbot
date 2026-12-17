//! Runs the real `botd` and `botctl` against a fake `claude`: a shell script that runs
//! `<bot id>.sh` from the test folder. No network, no quota. Scripts and tests signal
//! each other through files, so nothing depends on fixed sleeps.

use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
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
}

impl Server {
    fn start() -> Server {
        let dir = new_dir();
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let mut s = Server { child: spawn(&dir, port), dir, port };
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

fn new_dir() -> PathBuf {
    static N: AtomicU32 = AtomicU32::new(0);
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    std::fs::create_dir_all(dir.join("bin")).unwrap();
    let claude = dir.join("bin/claude");
    std::fs::write(&claude, FAKE_CLAUDE).unwrap();
    assert!(Command::new("chmod").arg("+x").arg(&claude).status().unwrap().success());
    dir
}

fn spawn(dir: &Path, port: u16) -> Child {
    let botd = Path::new(env!("CARGO_BIN_EXE_botd"));
    let path = format!("{}:/usr/bin:/bin:{}", dir.join("bin").display(), botd.parent().unwrap().display());
    Command::new(botd)
        .env_clear()
        .envs([("PATH", path.as_str()), ("PORT", &port.to_string()), ("SCREENS", "off"), ("AUTH_PASSWORD", "")])
        .envs([("HOME", dir), ("FAKE_DIR", dir), ("DATA_DIR", &dir.join("data")), ("WORKSPACE_DIR", &dir.join("workspace"))])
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
