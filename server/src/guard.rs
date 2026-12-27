//! The actions of a Bot that leave this machine or change it, as `guard_mode` watches them (ADR 0040). Told from the tool and the
//! whole command, but only fixed words, the name of a connector's tool and a project's id are ever kept: never a command, an
//! argument, a path, an address or a hash of one. It only looks: nothing here can hold up or stop a run.
//! It guards against mistakes. A script, a program or a command in a variable goes unseen.

use crate::activity::{base, wraps};
use crate::adapters::RunInput;
use crate::db::{now, Db};
use crate::runner::{git, own_repo, App};
use crate::{bad, not_found, user_only, ApiError, AppState, Res, User};
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::StatusCode;
use axum::{Extension, Json};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// A table of its own: a version before it ignores it. `card`: the approval's, for when it asks.
pub const TABLE: &str = "
    CREATE TABLE IF NOT EXISTS actions (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, bot_id TEXT NOT NULL, run INTEGER NOT NULL, harness TEXT NOT NULL,
      kind TEXT NOT NULL, what TEXT NOT NULL, project TEXT, call TEXT, decision TEXT NOT NULL, card TEXT, UNIQUE (run, call));
    CREATE INDEX IF NOT EXISTS actions_time ON actions(at);";

/// How deep scripts inside a command are read.
const DEEP: usize = 8;

/// One action, as the server hears of it. No `Debug`: `push` is a path, and stays in memory.
pub struct Act {
    kind: &'static str,
    what: String,
    /// The harness's id of the call, so one told twice is one row. None: it gave none.
    pub call: Option<String>,
    /// A plain `git push` to `origin` from this folder for certain: free if its project's pushes are.
    push: Option<PathBuf>,
}

/// What watches one process of a harness.
pub struct Guard {
    cwd: PathBuf,
    tmp: Option<PathBuf>,
    /// Its commands may start in another folder than `cwd`.
    away: bool,
}

type Told = (&'static str, String, Option<PathBuf>);

impl Guard {
    /// None: this run isn't watched. `away`: the harness doesn't say in which folder a command starts.
    pub fn new(input: &RunInput, away: bool) -> Option<Guard> {
        input.watch.then(|| Guard { cwd: input.cwd.clone(), tmp: input.env.get("TMPDIR").map(PathBuf::from), away })
    }

    /// `command`: the whole one, for a tool that runs one. None: nothing to keep.
    pub fn see(&mut self, tool: &str, command: &str, call: &str) -> Option<Act> {
        // A bug in here must not end the run.
        let told = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.tell(tool, command)));
        let (kind, what, push) = told.ok()??;
        Some(Act { kind, what, call: Some(plain(call)).filter(|c| !c.is_empty()), push })
    }

    fn tell(&mut self, tool: &str, command: &str) -> Option<Told> {
        if let Some(name) = tool.strip_prefix("mcp__") {
            let (server, own) = name.rsplit_once("__").unwrap_or(("", name));
            return (!reads(own) && !reads(past_server(server, own))).then(|| ("connector", plain(tool), None));
        }
        if !matches!(tool, "Bash" | "Monitor" | "shell") {
            return None;
        }
        let mut cmds = Vec::new();
        commands(command, 0, false, false, &mut cmds);
        // The folder it pushes from is certain only without a `cd`, or with one: the first command, to a path written in full.
        let moves = cmds.iter().filter(|c| matches!(c.words[0].text.as_str(), "cd" | "pushd" | "popd")).count();
        let folder = match (moves, cmds.first()) {
            (0, _) if !self.away => Some(self.cwd.clone()),
            (1, Some(Cmd { words, nested: false, .. })) if words.len() == 2 && words[0].text == "cd" => full(&words[1]),
            _ => None,
        };
        self.away |= moves > 0; // Claude Code goes on from there with its next command
        let found: Vec<Told> = cmds.iter().filter_map(|c| {
            let (kind, what) = self.act(&c.words)?;
            Some((kind, what.to_string(), if what == "git push" { pushes_from(c, folder.as_deref()) } else { None }))
        }).collect();
        // One row for a call: what would ask, else its pushes, else what it deletes.
        let first = found.iter().find(|f| f.0 != "delete" && f.2.is_none()).or(found.iter().find(|f| f.0 != "delete")).or(found.first())?;
        let (kind, what, push) = first.clone();
        let one = found.iter().all(|f| f.0 == "delete" || f.2 == push); // two pushes from two folders: not certain
        Some((kind, what, push.filter(|_| one)))
    }

    /// What a simple command does, in our words.
    fn act(&self, words: &[Word]) -> Option<(&'static str, &'static str)> {
        let w: Vec<&str> = words.iter().map(|w| w.text.as_str()).collect();
        let has = |flags: &[&str]| w.iter().any(|a| flags.contains(a));
        if has(&["--help"]) {
            return None;
        }
        let b = base(w[0]);
        let args = &w[1..];
        match b {
            "sudo" => Some(("root", "sudo")),
            "su" => Some(("root", "su")),
            "pkexec" => Some(("root", "pkexec")),
            "ssh" => args.iter().any(|a| !a.starts_with('-')).then_some(("remote", "ssh")),
            "scp" => args.iter().any(|a| on_a_host(a)).then_some(("remote", "scp")),
            "rsync" => args.iter().any(|a| on_a_host(a)).then_some(("remote", "rsync")),
            "crontab" => (!has(&["-l", "-V", "-h"])).then_some(("system", "crontab")),
            "systemctl" => {
                let takes = ["-n", "--lines", "-p", "--property", "-P", "-t", "--type", "-H", "--host", "-M", "--machine", "-o", "--output", "-s", "--signal", "--state", "--root", "--job-mode", "--kill-whom"];
                let verb = *positional(args, &takes).first()?;
                let looks = matches!(verb, "status" | "show" | "cat" | "help" | "get-default" | "show-environment") || verb.starts_with("is-") || verb.starts_with("list-");
                (!looks).then_some(("system", "systemctl"))
            }
            "docker" | "podman" | "docker-compose" => docker(b, args),
            "git" => {
                let at = git_verb(&w);
                (w.get(at) == Some(&"push") && !has(&["--dry-run", "-n"])).then_some(("publish", "git push"))
            }
            "gh" => gh(&words[1..], args),
            "npm" | "pnpm" | "yarn" | "bun" => {
                let to = positional(args, &["--prefix", "-C", "--dir", "--cwd", "-w", "--workspace", "--filter", "-F"]);
                (matches!(to[..], ["publish", ..] | ["npm", "publish", ..]) && !has(&["--dry-run"])).then_some(("publish", "npm publish"))
            }
            "cargo" => {
                let verb = positional(args, &["--config", "-Z", "-C"]).into_iter().find(|a| !a.starts_with('+'));
                (verb == Some("publish") && !has(&["--dry-run", "-n"])).then_some(("publish", "cargo publish"))
            }
            "rm" => {
                let all = args.iter().any(|a| *a == "--recursive" || a.starts_with('-') && !a.starts_with("--") && a.contains(['r', 'R']));
                (all && args.iter().any(|a| self.outside(a))).then_some(("delete", "rm -r"))
            }
            _ => None,
        }
    }

    /// A whole path neither in the run's folder nor in a temporary one.
    fn outside(&self, path: &str) -> bool {
        if path.starts_with('~') || path.starts_with("$HOME") {
            return true;
        }
        let p = Path::new(path);
        let mine = [Some(self.cwd.as_path()), self.tmp.as_deref(), Some(Path::new("/tmp")), Some(Path::new("/var/tmp")), Some(Path::new("/dev/shm"))];
        p.is_absolute() && (path.split('/').any(|c| c == "..") || !mine.into_iter().flatten().any(|m| p.starts_with(m)))
    }
}

/// Only what a name or an id is made of, cut short.
fn plain(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-')).take(100).collect()
}

/// Does the name of a connector's tool begin with a word for reading? `get_user`, `getUser`; not `getaway`.
fn reads(name: &str) -> bool {
    let mut c = name.chars();
    let verb: String = c.next().map(|x| x.to_ascii_lowercase()).into_iter().chain(c.take_while(char::is_ascii_lowercase)).collect();
    matches!(verb.as_str(), "get" | "list" | "read" | "search" | "find" | "fetch" | "view" | "show" | "describe" | "count" | "lookup")
}

/// A connector's tool without the name of its server in front, whole or as its initials: `search` for `notion-search` of Notion and
/// `ha_search` of Home Assistant. Only the first word: `send_search` sends.
fn past_server<'a>(server: &str, tool: &'a str) -> &'a str {
    let Some((first, rest)) = tool.split_once(['_', '-']) else { return tool };
    let (first, server) = (first.to_lowercase(), server.to_lowercase());
    let words = || server.split(['_', '-']);
    let initials: String = words().filter_map(|w| w.chars().next()).collect();
    if words().any(|w| w == first) || first.chars().count() >= 2 && initials.ends_with(&first) { rest } else { tool }
}

/// The arguments that are no flag, nor the value of one that `takes` one.
fn positional<'a>(args: &[&'a str], takes: &[&str]) -> Vec<&'a str> {
    let mut rest = args.iter();
    let mut out = Vec::new();
    while let Some(a) = rest.next() {
        if takes.contains(a) {
            rest.next();
        } else if !a.starts_with('-') {
            out.push(*a);
        }
    }
    out
}

/// `host:path` or an `rsync://` address.
fn on_a_host(a: &str) -> bool {
    !a.starts_with('-') && (a.starts_with("rsync://") || a.split('/').next().is_some_and(|h| h.contains(':')))
}

fn docker(b: &str, args: &[&str]) -> Option<(&'static str, &'static str)> {
    const TAKES: [&str; 18] = [
        "-H", "--host", "-c", "--context", "--config", "-l", "--log-level", "-f", "--file", "-p", "--project-name", "--profile", "--env-file", "--project-directory", "--ansi", "--progress", "--parallel", "--builder",
    ];
    let mut verbs = positional(args, &TAKES);
    if b == "docker-compose" {
        verbs.insert(0, "compose");
    }
    let verb = match verbs[..] {
        ["compose" | "container" | "volume" | "network" | "image" | "system" | "stack" | "service" | "builder" | "buildx" | "manifest", v, ..] => v,
        [v, ..] => v,
        [] => return None,
    };
    match verb {
        "push" => Some(("publish", "docker push")),
        "build" if args.contains(&"--push") => Some(("publish", "docker push")),
        "run" | "create" | "start" | "stop" | "restart" | "kill" | "rm" | "rmi" | "pause" | "unpause" | "prune" | "remove" | "up" | "down" | "deploy" | "update" | "rename" => Some(("system", "docker")),
        _ => None,
    }
}

fn gh(words: &[Word], args: &[&str]) -> Option<(&'static str, &'static str)> {
    let pos = positional(args, &["-R", "--repo", "--hostname"]);
    let what = match *pos.first()? {
        "pr" => "gh pr",
        "release" => "gh release",
        "repo" => "gh repo",
        "issue" => "gh issue",
        "api" => return api_writes(words, pos.contains(&"graphql")).then_some(("publish", "gh api")),
        _ => return None,
    };
    let looks = matches!(*pos.get(1)?, "list" | "ls" | "view" | "status" | "diff" | "checks" | "checkout" | "co" | "download" | "clone" | "verify" | "verify-asset" | "set-default" | "gitignore" | "license");
    (!looks).then_some(("publish", what))
}

/// GitHub's API reads with GET; a field makes it a POST. GraphQL always posts: there a mutation writes, or what can't be read here.
fn api_writes(words: &[Word], graphql: bool) -> bool {
    let mut method = None;
    let mut fields = false;
    for (i, w) in words.iter().enumerate() {
        let t = w.text.as_str();
        if matches!(t, "-X" | "--method") {
            method = words.get(i + 1).map(|v| v.text.as_str());
        } else if let Some(m) = t.strip_prefix("--method=").or(t.strip_prefix("-X")) {
            method = Some(m);
        }
        fields |= ["-f", "-F", "--field", "--raw-field", "--input"].iter().any(|f| t.starts_with(f));
        if graphql && (t.contains("mutation") || t.starts_with("query=") && (w.unsure || t.starts_with("query=@")) || t.starts_with("--input")) {
            return true;
        }
    }
    !graphql && method.map_or(fields, |m| !["GET", "HEAD"].iter().any(|r| r.eq_ignore_ascii_case(m)))
}

/// Where git's own command is, past `-C <folder>` and its flags.
fn git_verb(w: &[&str]) -> usize {
    let mut i = 1;
    while let Some(a) = w.get(i).filter(|a| a.starts_with('-')) {
        i += if matches!(*a, "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace" | "--config-env") { 2 } else { 1 };
    }
    i
}

/// An absolute path with nothing left to guess.
fn full(w: &Word) -> Option<PathBuf> {
    Some(PathBuf::from(&w.text)).filter(|p| !w.unsure && p.is_absolute())
}

/// The folder of a push that is plain for certain: every word written out, to `origin` or no remote, nothing forced or deleted.
/// Flags are those known to be harmless: any other is a doubt.
fn pushes_from(c: &Cmd, folder: Option<&Path>) -> Option<PathBuf> {
    let w: Vec<&str> = c.words.iter().map(|w| w.text.as_str()).collect();
    if c.odd || c.words.iter().any(|w| w.unsure) {
        return None;
    }
    let at = git_verb(&w);
    let from = match w[1..at] {
        [] => folder?.to_path_buf(),
        ["-C", _] => full(&c.words[2])?,
        _ => return None,
    };
    let (flags, to): (Vec<&str>, Vec<&str>) = w[at + 1..].iter().partition(|a| a.starts_with('-'));
    let known = ["-u", "--set-upstream", "--tags", "--follow-tags", "-q", "--quiet", "-v", "--verbose", "--progress", "--porcelain", "--no-verify", "--atomic"];
    let fine = flags.iter().all(|f| known.contains(f)) && to.first().is_none_or(|r| *r == "origin") && to.iter().skip(1).all(|r| !r.starts_with(['+', ':']));
    fine.then_some(from)
}

// Reading a command. `activity.rs` guesses a word to show and may be wrong; here quotes, variables and what runs inside a
// command decide what is kept.

#[derive(Default, Clone)]
struct Word {
    text: String,
    /// The shell puts something else in its place: a variable, a pattern, the output of a command.
    unsure: bool,
}

/// A simple command, without what only wraps it. Never empty.
struct Cmd {
    words: Vec<Word>,
    /// In a `( )`, a `$( )` or a script inside another: a `cd` there says nothing of what follows.
    nested: bool,
    /// Something around it can send a push elsewhere.
    odd: bool,
}

fn commands(text: &str, depth: usize, nested: bool, odd: bool, out: &mut Vec<Cmd>) {
    let mut lexer = Lexer { c: text.chars().collect(), i: 0, out: vec![] };
    lexer.run(None, 0);
    let odd = odd || lexer.out.iter().flat_map(|c| &c.0).any(|w| w.text.starts_with("GIT_") && w.text.contains('='));
    let alone = lexer.out.len() == 1;
    for (mut words, inner) in lexer.out {
        let mut odd = odd;
        loop {
            let w: Vec<&str> = words.iter().map(|w| w.text.as_str()).collect();
            let n = match w[..] {
                [b, "secret", "run", ..] if base(b) == "botctl" => w.iter().position(|a| *a == "--").map_or(w.len(), |i| i + 1),
                [b, "screen", ..] if base(b) == "botctl" => 2,
                _ => wraps(&w, false),
            };
            if n == 0 {
                break;
            }
            odd |= w[..n].iter().any(|a| base(a) == "xargs" || a.starts_with("-C") || a.starts_with("--chdir"));
            words.drain(..n);
        }
        if words.is_empty() {
            continue;
        }
        let nested = nested || inner;
        match script(&words) {
            Some(s) if depth < DEEP => commands(&s.text, depth + 1, nested || !alone, odd || s.unsure, out),
            _ => out.push(Cmd { words, nested, odd }),
        }
    }
}

/// The text a shell is given to run: `bash -lc "…"`, `eval …`.
fn script(w: &[Word]) -> Option<Word> {
    match base(&w[0].text) {
        "eval" => Some(Word { text: w[1..].iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" "), unsure: w.iter().any(|w| w.unsure) }),
        "bash" | "sh" | "zsh" | "dash" => {
            let c = w.iter().position(|a| a.text.starts_with('-') && !a.text.starts_with("--") && a.text.contains('c'))?;
            w[c + 1..].iter().find(|a| !a.text.starts_with('-')).cloned()
        }
        _ => None,
    }
}

/// What the next word is.
#[derive(Default)]
enum To {
    #[default]
    Word,
    /// Where a redirection goes.
    File,
    /// The end of a heredoc.
    Doc,
}

#[derive(Default)]
struct Line {
    words: Vec<Word>,
    word: Option<Word>,
    to: To,
    docs: Vec<String>,
}

impl Line {
    fn word(&mut self) -> &mut Word {
        self.word.get_or_insert_default()
    }

    fn add(&mut self, x: char) {
        self.word().text.push(x);
    }

    fn unsure(&mut self) {
        self.word().unsure = true;
    }

    fn end_word(&mut self) {
        let Some(w) = self.word.take() else { return };
        match std::mem::take(&mut self.to) {
            To::Word if self.words.is_empty() && matches!(w.text.as_str(), "{" | "}") => {}
            To::Word => self.words.push(w),
            To::File => {}
            To::Doc => self.docs.push(w.text),
        }
    }
}

struct Lexer {
    c: Vec<char>,
    i: usize,
    /// The words of each simple command, and whether it is inside another.
    out: Vec<(Vec<Word>, bool)>,
}

impl Lexer {
    fn at(&self, n: usize) -> Option<char> {
        self.c.get(self.i + n).copied()
    }

    fn end(&mut self, l: &mut Line, nested: bool) {
        l.end_word();
        l.to = To::Word;
        if !l.words.is_empty() {
            self.out.push((std::mem::take(&mut l.words), nested));
        }
    }

    /// Reads commands up to `until`, or to the end.
    fn run(&mut self, until: Option<char>, depth: usize) {
        let mut l = Line::default();
        let mut open = 0usize; // ( still to close
        while let Some(x) = self.at(0) {
            self.i += 1;
            let nested = depth > 0 || open > 0;
            match x {
                _ if open == 0 && Some(x) == until => break,
                '\n' => {
                    self.end(&mut l, nested);
                    for doc in l.docs.drain(..) {
                        self.skip_doc(&doc);
                    }
                }
                x if x.is_whitespace() => l.end_word(),
                '#' if l.word.is_none() => {
                    while self.at(0).is_some_and(|x| x != '\n') {
                        self.i += 1;
                    }
                }
                '&' if self.at(0) == Some('>') => l.end_word(),
                ';' | '|' | '&' => self.end(&mut l, nested),
                '(' => {
                    self.end(&mut l, nested);
                    open += 1;
                }
                ')' => {
                    self.end(&mut l, nested);
                    open = open.saturating_sub(1);
                }
                '<' | '>' => self.redirect(x, &mut l, depth),
                '\\' => {
                    if let Some(y) = self.at(0) {
                        self.i += 1;
                        if y != '\n' {
                            l.add(y);
                        }
                    }
                }
                '\'' => {
                    l.word();
                    while let Some(y) = self.at(0) {
                        self.i += 1;
                        if y == '\'' {
                            break;
                        }
                        l.add(y);
                    }
                }
                '"' => self.quoted(&mut l, depth),
                '$' => self.dollar(&mut l, depth),
                '`' => {
                    l.unsure();
                    self.inside('`', depth);
                }
                _ => {
                    if matches!(x, '*' | '?' | '[' | '{') || x == '~' && l.word.is_none() {
                        l.unsure();
                    }
                    l.add(x);
                }
            }
        }
        self.end(&mut l, depth > 0 || open > 0);
    }

    /// Too deep, what is inside reads as words of this one: seen or not, never certain.
    fn inside(&mut self, until: char, depth: usize) {
        if depth < DEEP {
            self.run(Some(until), depth + 1);
        }
    }

    fn redirect(&mut self, x: char, l: &mut Line, depth: usize) {
        if l.word.as_ref().is_some_and(|w| !w.text.is_empty() && w.text.chars().all(|c| c.is_ascii_digit())) {
            l.word = None; // the 2 of `2>`
        }
        l.end_word();
        match (x, self.at(0), self.at(1)) {
            (_, Some('('), _) => {
                self.i += 1;
                l.unsure();
                return self.inside(')', depth);
            }
            ('<', Some('<'), Some('<')) => self.i += 2,
            ('<', Some('<'), y) => {
                self.i += 1 + usize::from(y == Some('-'));
                l.to = To::Doc;
                return;
            }
            _ => {
                while self.at(0).is_some_and(|x| matches!(x, '>' | '|' | '&')) {
                    self.i += 1;
                }
            }
        }
        l.to = To::File;
    }

    fn skip_doc(&mut self, end: &str) {
        while self.i < self.c.len() {
            let to = self.c[self.i..].iter().position(|x| *x == '\n').map_or(self.c.len(), |n| self.i + n);
            let line: String = self.c[self.i..to].iter().collect();
            self.i = to + 1;
            if line.trim() == end {
                break;
            }
        }
    }

    fn quoted(&mut self, l: &mut Line, depth: usize) {
        l.word();
        while let Some(x) = self.at(0) {
            self.i += 1;
            match (x, self.at(0)) {
                ('"', _) => break,
                ('\\', Some(y)) if matches!(y, '"' | '\\' | '$' | '`' | '\n') => {
                    self.i += 1;
                    if y != '\n' {
                        l.add(y);
                    }
                }
                ('$', _) => self.dollar(l, depth),
                ('`', _) => {
                    l.unsure();
                    self.inside('`', depth);
                }
                _ => l.add(x),
            }
        }
    }

    /// After a `$`.
    fn dollar(&mut self, l: &mut Line, depth: usize) {
        l.unsure();
        match self.at(0) {
            Some('(') if self.at(1) == Some('(') => {
                let end = self.c[self.i..].windows(2).position(|w| w == [')', ')']);
                self.i = end.map_or(self.c.len(), |n| self.i + n + 2);
            }
            Some('(') => {
                self.i += 1;
                self.inside(')', depth);
            }
            Some('{') => {
                l.add('$');
                while let Some(x) = self.at(0) {
                    self.i += 1;
                    l.add(x);
                    if x == '}' {
                        break;
                    }
                }
            }
            _ => l.add('$'),
        }
    }
}

// The register.

/// Keeps an action, off the run's way: whatever goes wrong here, the run never hears. The switch is read again, so off is off at once.
pub fn keep(app: &Arc<App>, act: Act, bot: &str, harness: &str, run: i64) {
    let (app, bot, harness, at) = (app.clone(), bot.to_string(), harness.to_string(), now());
    tokio::task::spawn_blocking(move || {
        if crate::settings::get(&app.db, "guard_mode") > 0
            && let Err(e) = app.db.add_action(&act, &bot, &harness, run, at)
        {
            eprintln!("guard: an action of run {run} wasn't kept: {e}");
        }
    });
}

/// The git folder that a work tree shares with the others of its repository.
fn repo_of(dir: &Path) -> Option<PathBuf> {
    let out = git(dir, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
    Path::new(String::from_utf8_lossy(&out).trim_end()).canonicalize().ok()
}

impl Db {
    fn add_action(&self, act: &Act, bot: &str, harness: &str, run: i64, at: i64) -> rusqlite::Result<()> {
        let (project, decision) = match &act.push {
            Some(dir) => match self.project_of_repo(dir)? {
                Some((id, true)) => (Some(id), "free"),
                other => (other.map(|p| p.0), "would_ask"),
            },
            None => {
                let sql = "SELECT tp.project_id FROM messages m JOIN thread_project tp ON tp.thread_id = m.thread_id WHERE m.id = ?";
                let project: Option<Option<String>> = self.c().query_row(sql, [run], |r| r.get(0)).optional()?;
                (project.flatten(), if act.kind == "delete" { "seen" } else { "would_ask" })
            }
        };
        self.c().execute(
            "INSERT OR IGNORE INTO actions (at, bot_id, run, harness, kind, what, project, call, decision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![at, bot, run, harness, act.kind, act.what, project, act.call, decision],
        )?;
        Ok(())
    }

    /// The active project whose folder is a work tree of the same repository as `dir`, and whether its pushes are free. One that is goes first.
    fn project_of_repo(&self, dir: &Path) -> rusqlite::Result<Option<(String, bool)>> {
        let all: Vec<(String, PathBuf, bool)> = self
            .c()
            .prepare("SELECT id, folder, push_free FROM projects WHERE archived_at IS NULL AND folder IS NOT NULL ORDER BY push_free DESC, id")?
            .query_map([], |r| Ok((r.get(0)?, r.get::<_, String>(1)?.into(), r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        // From here without the database: git may take its time.
        let Some(repo) = repo_of(dir) else { return Ok(None) };
        Ok(all.into_iter().find(|(_, f, _)| own_repo(f) && repo_of(f).as_ref() == Some(&repo)).map(|(id, _, free)| (id, free)))
    }

    pub fn prune_actions(&self, before: i64) {
        if let Err(e) = self.c().execute("DELETE FROM actions WHERE at < ?", [before]) {
            eprintln!("guard: old actions weren't dropped: {e}");
        }
    }

    /// The last 50 before this id, and how many of each kind since `since`.
    fn actions(&self, before: i64, since: i64) -> rusqlite::Result<Value> {
        let c = self.c();
        let list: Vec<Value> = c
            .prepare("SELECT * FROM actions WHERE id < ? ORDER BY id DESC LIMIT 50")?
            .query_map([before], |r| {
                let s = |k: &str| r.get::<_, Option<String>>(k);
                Ok(json!({ "id": r.get::<_, i64>("id")?, "at": r.get::<_, i64>("at")?, "botId": s("bot_id")?, "run": r.get::<_, i64>("run")?, "harness": s("harness")?,
                    "kind": s("kind")?, "what": s("what")?, "project": s("project")?, "decision": s("decision")? }))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let week: Vec<Value> = c
            .prepare("SELECT kind, count(*), sum(decision = 'would_ask'), sum(decision = 'free') FROM actions WHERE at >= ? GROUP BY kind ORDER BY 2 DESC, 1")?
            .query_map([since], |r| Ok(json!({ "kind": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)?, "wouldAsk": r.get::<_, i64>(2)?, "free": r.get::<_, i64>(3)? })))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(json!({ "week": week, "actions": list }))
    }
}

fn storage(e: rusqlite::Error) -> ApiError {
    eprintln!("guard: {e}");
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, "The actions can't be read or saved now".into())
}

#[derive(serde::Deserialize)]
pub struct Page {
    before: Option<i64>,
}

/// Only the user: it tells what every Bot does.
pub async fn list(State(app): State<AppState>, Extension(user): Extension<User>, Query(q): Query<Page>) -> Res {
    user_only(user)?;
    app.db.actions(q.before.unwrap_or(i64::MAX), now() - 7 * 86_400_000).map(Json).map_err(storage)
}

/// `{free}`: the plain pushes of this project's repository don't count as something to ask. Only the user.
pub async fn free(State(app): State<AppState>, Extension(user): Extension<User>, UrlPath(id): UrlPath<String>, Json(v): Json<Value>) -> Res {
    user_only(user)?;
    let on = v["free"].as_bool().ok_or_else(|| bad("free must be true or false"))?;
    crate::night::apart(move || {
        let p = app.db.project(&id).map_err(storage)?.ok_or_else(|| not_found("Project"))?;
        if on && !p.folder.as_deref().is_some_and(|f| own_repo(Path::new(f))) {
            return Err(bad("This project's folder isn't a git repository"));
        }
        // Of the folder the user saw: it may have changed since.
        let done = app.db.c().execute("UPDATE projects SET push_free = ? WHERE id = ? AND folder IS ?", params![on, id, p.folder]).map_err(storage)?;
        if done == 0 {
            return Err(ApiError(StatusCode::CONFLICT, "The project was changed elsewhere".into()));
        }
        app.push_projects();
        Ok(Json(json!({ "free": on })))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn guard(away: bool) -> Guard {
        Guard { cwd: "/srv/app".into(), tmp: Some("/run/bot/tmp".into()), away }
    }

    fn tell(cmd: &str) -> Option<Told> {
        guard(false).tell("Bash", cmd)
    }

    /// "kind what", "" for nothing.
    fn said(cmd: &str) -> String {
        tell(cmd).map(|(k, w, _)| format!("{k} {w}")).unwrap_or_default()
    }

    #[test]
    fn an_action_is_seen_however_it_is_written() {
        for cmd in [
            "git push", "cd x && git push", "git -C x push", "FOO=1 git push", "timeout 60 git push", "bash -c \"git push\"", "bash -lc 'cd x; git push origin main'", "git commit -m x\ngit push",
            "cat <<'EOF' > notes\nit's (a $( text\nEOF\ngit push", "git commit -m \"$(cat <<'EOF'\nit's done\nEOF\n)\" && git push", "out=$(git push 2>&1); echo $out", "echo \"$(git push)\"", "echo `git push`",
            "(cd x; git push)", "{ git push; }", "if git push; then echo ok; fi", "for i in 1 2; do git push && break; done", "git \\\n  push", "g\"i\"t push", "/usr/bin/git push", "eval \"git push\"",
            "flock -w 60 /tmp/l git push", "botctl secret run KEY -- sh -c 'git push'", "x=$((1<<2)); git push", "git push 2>&1 | tail -3", "git push>/dev/null", "git -c a.b=c push -q", "echo a # b\ngit push", "sleep 1 & git push",
        ] {
            assert_eq!(said(cmd), "publish git push", "{cmd}");
        }
        for (cmd, want) in [
            ("sudo -u x git push", "root sudo"), ("FOO=1 sudo ls", "root sudo"), ("su - x -c ls", "root su"), ("pkexec ls", "root pkexec"), ("ls | xargs sudo rm", "root sudo"),
            ("ssh host 'git push'", "remote ssh"), ("scp a host:/b", "remote scp"), ("rsync -a a/ u@host:b/", "remote rsync"), ("rsync rsync://host/a b", "remote rsync"),
            ("systemctl --user restart x", "system systemctl"), ("systemctl daemon-reload", "system systemctl"), ("crontab new.txt", "system crontab"), ("echo x | crontab -", "system crontab"), ("crontab -r", "system crontab"),
            ("docker compose -f a.yml up -d", "system docker"), ("docker-compose down", "system docker"), ("docker rm -f x", "system docker"), ("docker volume prune", "system docker"),
            ("docker push x/y", "publish docker push"), ("docker buildx build --push .", "publish docker push"), ("npm publish", "publish npm publish"), ("npm --prefix web publish", "publish npm publish"), ("cargo publish", "publish cargo publish"),
            ("gh pr create --title x", "publish gh pr"), ("gh -R a/b release upload v1 f", "publish gh release"), ("gh repo delete a/b", "publish gh repo"), ("gh issue comment 1 -b x", "publish gh issue"),
            ("gh api -X DELETE repos/a/b", "publish gh api"), ("gh api repos/a/b/issues -f title=x", "publish gh api"), ("gh api --method=PATCH x", "publish gh api"), ("gh api graphql -f query='mutation { x }'", "publish gh api"), ("gh api graphql -f query=\"$Q\"", "publish gh api"),
            ("rm -rf /srv/other", "delete rm -r"), ("rm -r ~/x", "delete rm -r"), ("rm -fr \"$HOME/x\"", "delete rm -r"), ("rm --recursive /srv/app/../x", "delete rm -r"), ("rm -r /srv/application", "delete rm -r"),
            ("rm -rf /srv/other && ssh host ls", "remote ssh"),
        ] {
            assert_eq!(said(cmd), want, "{cmd}");
        }
    }

    #[test]
    fn what_only_reads_or_names_an_action_is_not_one() {
        for cmd in [
            "echo \"git push\"", "git push --dry-run", "git push -n", "git stash push", "grep \"git push\" f", "git commit -m 'git push; sudo x'", "# git push", "echo x # git push", "cat <<EOF\ngit push\nEOF", "echo git push", "git push --help",
            "git log --grep push", "git remote show origin", "gh pr view 1", "gh pr list", "gh run watch", "gh api repos/a/b", "gh api -X GET search/issues -f q=x", "gh api graphql -f query='query($a: Int) { x }'", "gh pr", "gh",
            "systemctl status x", "systemctl --user is-active x", "systemctl list-units", "systemctl -n 20 status x", "systemctl", "crontab -l", "crontab -u x -l", "docker ps", "docker logs -f x", "docker exec x rm -r /y", "docker compose logs", "docker",
            "npm run publish", "npm test", "cargo publish --dry-run", "cargo test", "scp a b", "rsync -a a/ b/", "ssh -V", "ssh-keygen -l", "sudoku",
            "rm -rf x", "rm -rf /srv/app/x", "rm -rf /tmp/x", "rm -r $TMPDIR/x", "rm -rf /run/bot/tmp/x", "rm /srv/other/file", "", ";", "'", "\"$(", "$((", "<<", "<<EOF", "cd", "bash -c", "botctl secret run K", "bash x.sh",
        ] {
            assert_eq!(said(cmd), "", "{cmd}");
        }
        assert!(guard(false).tell("Write", "git push").is_none());
    }

    #[test]
    fn a_connector_is_an_action_unless_its_name_reads() {
        for (tool, want) in [
            ("mcp__mail__send_message", true), ("mcp__a_b__delete-event", true), ("mcp__x__getaway", true), ("mcp__x__", true), ("mcp__x__send_search", true), ("mcp__x__x", true),
            ("mcp__claude_ai_Home_Assistant__ha_call_service", true), ("mcp__claude_ai_Home_Assistant__ha_config_set_automation", true), ("mcp__claude_ai_Home_Assistant__a_get", true),
            ("mcp__claude_ai_Home_Assistant__ha_search", false), ("mcp__claude_ai_Home_Assistant__ha_get_state", false), ("mcp__Notion__notion-search", false),
            ("mcp__mail__search_threads", false), ("mcp__x__getUser", false), ("mcp__x__ListFiles", false), ("mcp__x__get", false),
        ] {
            assert_eq!(guard(false).tell(tool, "").map(|t| (t.0, t.1)), want.then(|| ("connector", tool.to_string())), "{tool}");
        }
        let act = guard(false).see(&format!("mcp__x__send /home/me?k=1{}", "a".repeat(200)), "", "id/../1").unwrap();
        assert!(act.what.starts_with("mcp__x__sendhomemek1a") && act.what.len() == 100 && act.call.as_deref() == Some("id1"));
    }

    /// Where a push is free if the project is: only what is certain.
    #[test]
    fn a_push_is_plain_only_when_all_is_certain() {
        for (cmd, from) in [
            ("git push", "/srv/app"), ("git push -u origin main 2>&1 | tail -3", "/srv/app"), ("git push origin HEAD:refs/heads/main", "/srv/app"), ("cd /srv/b && git push origin main", "/srv/b"),
            ("cd '/srv/b c' && git commit -m x && git push", "/srv/b c"), ("git -C /srv/b push", "/srv/b"), ("x=1; cd /srv/b; git push", "/srv/b"), ("cd /srv/b && git -C /srv/c push", "/srv/c"), ("git push && git push --tags", "/srv/app"), ("bash -lc 'git push'", "/srv/app"),
            ("out=$(git push 2>&1)", "/srv/app"), ("rm -rf /srv/x; git push", "/srv/app"),
        ] {
            assert_eq!(tell(cmd).unwrap().2, Some(PathBuf::from(from)), "{cmd}");
        }
        for cmd in [
            "cd $X && git push", "cd \"$X\" && git push", "git -C \"$X\" push", "git -C x push", "cd x && git push", "cd ~/x && git push", "cd /srv/* && git push", "cd /a; cd /b; git push", "ls; cd /a; git push", "(cd /a); git push", "cd; git push",
            "git push https://host/x", "git push upstream", "git push upstream main", "git push origin +main", "git push origin :main", "git push --force", "git push -f", "git push -fu origin x", "git push --force-with-lease", "git push --forc", "git push --delete origin x",
            "git push --mirror", "git push --repo=x", "git push --receive-pack=x", "git push -o x", "git push origin $B", "git push origin \"$(cat b)\"", "git push $R", "git push origin `cat b`",
            "git push && git -C /srv/b push", "git push && git push upstream", "git push; sudo ls", "git push & gh pr create", "GIT_DIR=/x git push", "export GIT_DIR=/x; git push", "git --git-dir=/x push", "git -c remote.origin.url=x push",
            "env -C /x git push", "GIT_DIR=/x bash -c 'git push'", "bash -c \"git push $(cat r)\"", "eval git push $R", "ls | xargs sh -c 'git push'", "echo x | xargs git push", "gh pr create", "npm publish",
        ] {
            let (kind, what, from) = tell(cmd).unwrap_or_else(|| panic!("{cmd}"));
            assert!(from.is_none(), "{cmd}: {kind} {what}");
        }
        // The folder stays where a command before left it, and Codex doesn't say where it is.
        let mut g = guard(false);
        assert!(g.tell("Bash", "cd lib && ls").is_none() && g.tell("Bash", "git push").unwrap().2.is_none() && g.tell("Bash", "cd /srv/b && git push").unwrap().2.is_some());
        assert!(guard(true).tell("shell", "git push").unwrap().2.is_none() && guard(true).tell("shell", "/bin/bash -lc 'cd /srv/b && git push'").unwrap().2.is_some());
    }

    /// Whatever the text, it ends and says something or nothing.
    #[test]
    fn any_text_can_be_read() {
        let bits = ["$(", "`", "(", ")", "\"", "'", "<<", "<<<", "EOF", "\n", " ", "\\", "$((", "${", "}", ">", "&", "|", ";", "git", "push", "bash -c ", "eval ", "é", "#", "2", "cd /x", "sudo", "--", "botctl secret run "];
        let mut seed = 7u64;
        for _ in 0..20_000 {
            let mut text = String::new();
            for _ in 0..12 {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                text += bits[(seed >> 33) as usize % bits.len()];
            }
            tell(&text);
        }
        for deep in ["$(", "`(", "\"$(", "(", "eval ", "bash -c '", "<("] {
            tell(&deep.repeat(100_000));
        }
        let started = std::time::Instant::now();
        tell(&"echo \"$(cat x)\" 'y' && git status; ".repeat(30_000)); // 1 MB
        assert!(started.elapsed().as_secs() < 5);
    }
}
