//! Runs Bots. Each has one conversation, which handles one message at a time, the user's first. A run that holds up the
//! next message steps aside and ends by itself (ADR 0032).
//! Tasks from other Bots run next to it as workers, each in its own session. Builds the system
//! prompt (identity, rules, memory), streams harness events to the web app, and saves replies.

use crate::adapters::{self, AbortReason, AgentEvent, Retry, RunInput, UsageDetail};
use crate::load::{self, Load, Work};
use crate::system::Meter;
use crate::db::{now, reply_text, Bot, BotPatch, Db, Message, Note, Options, Route, Settle, Task, UsageRun, MAX_REVIEWS};
use crate::router::{self, tuning, Any, Apply, Policy, PolicyV2, Prev, Reading};
use crate::screen::{self, Screens};
use crate::profile::{self, Profile};
use crate::prompt::{Part, Prompt, Seen};
use crate::NoSecrets;
use crate::settings;
use chrono::format::{self, Parsed, StrftimeItems};
use chrono::{DateTime, Datelike, Local, NaiveDate};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{broadcast, mpsc, oneshot, watch};

/// What `botctl approve` says when the user didn't answer.
const NO_ANSWER: &str = "No answer: do not proceed";

/// How many tasks may run at once, on top of what the machine has room for (load.rs); 0 = no cap.
/// The user can change them while the server runs.
pub struct Limits {
    workers: AtomicUsize,
    per_bot: AtomicUsize,
    per_harness: AtomicUsize,
}

impl Limits {
    pub fn new(workers: usize, per_bot: usize, per_harness: usize) -> Limits {
        Limits { workers: workers.into(), per_bot: per_bot.into(), per_harness: per_harness.into() }
    }

    /// From the saved settings, the environment, or the defaults.
    pub fn read(db: &Db) -> Limits {
        let get = |k| settings::get(db, k) as usize;
        Limits::new(get("max_workers"), get("max_workers_per_bot"), get("max_workers_per_harness"))
    }
}

pub struct Config {
    pub data_dir: PathBuf,
    pub workspace: PathBuf,
    pub user_name: String,
    /// Added to PATH so Bots can run `botctl`.
    pub bin_dir: PathBuf,
    pub api_url: String,
    pub bot_token: String,
    /// Only in the primary Bot's runs (PRIMARY_BOT_TOKEN): lets it ask to create a Bot, which the user still approves.
    pub primary_token: String,
    pub run_timeout: Duration,
    /// The most minutes `botctl delegate --timeout` may give a task.
    pub max_task_timeout: i64,
    /// How long a harness at its limit rests when its error doesn't say until when.
    pub quota_pause: Duration,
    /// How long `botctl ask` and `handoff` wait. Harnesses stop a command after 10 minutes at most.
    pub ask_timeout: Duration,
    pub default_harness: String,
    pub limits: Limits,
    pub load: Load,
}

struct Run {
    /// The message being worked on.
    message: i64,
    /// One per message: stays the same if the harness has to start twice.
    abort: watch::Sender<AbortReason>,
    status: String,
    /// What it does now, one of the words of activity.rs, and since when (ms); how many tools it is using.
    does: &'static str,
    does_since: i64,
    tools: u32,
    /// The harness waits to call the model again, until then (ms).
    retry_at: Option<i64>,
    /// When it started, in ms.
    since: i64,
    /// When it last did something, in ms.
    active_at: i64,
    draft: String,
    /// A task's draft: when it last went out (ms), and whether pages show one.
    draft_sent_at: i64,
    draft_shown: bool,
    /// Uses the Bot's screen and browser. One run at a time does; the others get a browser of their own.
    screen: bool,
    /// Proves to the server that a request for the screen or a secret comes from this run: given to its commands only.
    key: String,
    /// Its harness reads notes while it works. None = it doesn't, or `live_notes` was off when it began.
    inbox: Option<Inbox>,
    /// The model answered or acted: its session knows what this run is about. A session id alone proves nothing (Pi's is ours).
    told: bool,
    /// The threads its prompt listed: the only ones it may join.
    offered: Vec<i64>,
    /// It takes no more notes of any kind.
    ended: bool,
    /// The harness session it works in, once it is known.
    session: Option<String>,
    /// What that session had cost when this run began, if known: a copy of it starts from there. A copy of a copy from 0:
    /// Claude Code saves the total only when a run ends (2.1.354).
    base: Option<f64>,
    /// It answered, and only waits for commands it left in the background.
    parked: bool,
    /// It stepped aside: it's in `Chat::asides`, and the conversation goes on without it.
    aside: bool,
    /// A routine's, in a session of its own: the conversation's session doesn't have what it was asked, nor what it says (ADR 0039).
    clean: bool,
}

/// The user's notes on their way to a harness at work.
#[derive(Default)]
struct Inbox {
    /// To its stdin, which stays open as long as this is here. None while it starts, or once closed.
    tx: Option<mpsc::UnboundedSender<String>>,
    /// It gave its answer with nothing left to read: a note would come too late.
    closed: bool,
    /// Sent, and not read yet: the harness's id, the note, the line.
    unread: Vec<(String, i64, String)>,
}

impl Run {
    fn new(message: i64, screen: bool, steers: bool) -> Run {
        let key = crate::random_hex(16);
        Run { message, screen, key, abort: watch::channel(None).0, status: "Thinking".into(), does: "thinking", does_since: now(), tools: 0, retry_at: None, since: now(), active_at: now(), draft: String::new(), draft_sent_at: 0, draft_shown: false, inbox: steers.then(Inbox::default), told: false, offered: Vec::new(), ended: false, session: None, base: None, parked: false, aside: false, clean: false }
    }

    /// For a harness that starts: the notes that came before it, then those to come.
    fn open_inbox(&mut self) -> Option<mpsc::UnboundedReceiver<String>> {
        let inbox = self.inbox.as_mut()?;
        let (tx, rx) = mpsc::unbounded_channel();
        for (_, _, line) in &inbox.unread {
            let _ = tx.send(line.clone());
        }
        (inbox.tx, inbox.closed) = (Some(tx), false);
        Some(rx)
    }

    /// The first reason stays, but a stop also calls off a restart with a note.
    fn stop(&self, reason: &'static str) {
        self.abort.send_if_modified(|r| {
            let set = matches!(r, None | Some(NOTE));
            if set {
                *r = Some(reason);
            }
            set
        });
    }
}

/// How a message ended: a task status and, unless "done", why.
type End = (&'static str, Option<String>);

/// How many runs of a conversation may go on beside the one at work.
const MAX_ASIDES: usize = 2;
const PARKED: &str = "Waiting for a background command";
/// How a routine's run that had nothing to say ends, and what its Bot answers then (ADR 0039).
const SILENT: &str = "silent";
const SIGNAL: &str = "[SILENT]";
const MAY_BE_SILENT: &str = "(From SuperBot: if there is nothing the user needs to know, answer only [SILENT] and they see nothing of this run. \
    An error, a check that didn't work, or a doubt is never silence: say it.)";
/// How many routines with a session of their own the conversation hears of at once.
const MAX_ROUTINES: usize = 10;
const HIDDEN: &str = "not shown: it may hold a secret";
const DELETED: &str = "The Bot was deleted.";
/// Why a run stops for a note with mode "restart".
const NOTE: &str = "note";
/// How much of its time a run has used when it is told to save its work.
const WARN_AT: f64 = 0.85;
const NO_APPROVAL: &str = "It isn't an approval of anything you asked.";
/// Notes to one run that may wait to be read.
const MAX_NOTES: usize = 5;
/// How many times a task may find its harness at the limit before it fails.
const MAX_ATTEMPTS: i64 = 3;

/// What a task hears when it goes on in its session after a limit, in place of its request.
const GO_ON: &str = "The usage limit stopped you after you had started this task. What it asks is earlier in this session. Go on from where you stopped: \
    check the real state first, since a command may have been cut short, and don't repeat what is already done.";
/// A task's draft goes out at most this often (ms), and only its end: every open page gets every one.
const DRAFT_EVERY: i64 = 300;
const DRAFT_TAIL: usize = 8000;
pub const ARRIVES: &str = "Finish your turn now: don't wait or check on it. The result will arrive as a new message.";

/// A Bot's conversation.
#[derive(Default)]
struct Chat {
    queue: VecDeque<Message>,
    draining: bool,
    run: Option<Run>,
    /// Runs that stepped aside and go on by themselves (ADR 0032).
    asides: Vec<Run>,
}

impl Chat {
    fn runs(&self) -> impl Iterator<Item = &Run> {
        self.run.iter().chain(&self.asides)
    }
}

/// A command of the harness: only as the first thing it reads.
fn is_command(m: &Message) -> bool {
    m.role == "user" && m.text.starts_with('/')
}

/// Does the conversation's run make room for `next`, the first in its queue that may start? At once if it only waits for a command it left
/// in the background; for the user, also while it works, once both the message and the run are `after` seconds old. 0: never.
fn makes_room(run: &Run, asides: usize, forks: bool, next: &Message, after: i64, at: i64) -> bool {
    let old = |since: i64| at - since >= after * 1000;
    after > 0 && forks && asides < MAX_ASIDES && !run.ended && run.abort.borrow().is_none() && !is_command(next)
        && (run.parked || (next.role == "user" && old(next.created_at) && old(run.since)))
}

/// A task at work: the Bot's identity and memory, in a session of its own.
struct Worker {
    bot: String,
    harness: String,
    dir: PathBuf,
    lock: Option<String>,
    /// Asked by another task, which waits for it and lends it its place.
    nested: bool,
    run: Run,
    /// Answers to what this task asked, that came while its command wasn't waiting. By Bot and question.
    answers: HashMap<(String, String), String>,
}

#[derive(Default)]
struct State {
    chats: HashMap<String, Chat>,
    workers: HashMap<i64, Worker>,
    /// Harnesses at their subscription's limit: until when, in ms. Also in the DB (`pause:<harness>`),
    /// so a restart doesn't make the first task find the limit again.
    paused: HashMap<String, i64>,
    /// Queued tasks that only wait for room on the machine, and why: "memory", "cpu" or "turn".
    waits: HashMap<i64, &'static str>,
    /// Queued tasks that only wait for their meeting (ADR 0036). Not in `waits`: the machine has room.
    meets: Vec<i64>,
    /// The memory each run used at the last look, in bytes.
    used: HashMap<i64, u64>,
    /// The meeting at work. Whoever speaks in it has a place in `workers` under `-id`, kept until the end.
    meeting: Option<Meeting>,
}

/// Where the meeting at work is (meeting.rs, ADR 0035). `turn` over `turns`: the minutes.
#[derive(Clone)]
pub struct Meeting {
    pub id: i64,
    /// The Bot that speaks, or `MINUTES`.
    pub speaking: String,
    pub turn: usize,
    pub turns: usize,
    /// The user stopped it. True: but wants the minutes. Kept here and not only in the run, which another replaces.
    pub stop: Option<bool>,
    /// "before" or "stuck": it started by itself (ADR 0036). "asked": the main Bot opened it for the user.
    pub auto: Option<&'static str>,
}

pub const MINUTES: &str = "minutes";

/// What a meeting finds when it asks for its next turn's place.
pub enum Seat {
    Taken(watch::Sender<AbortReason>),
    /// The user stopped it: see `Meeting::stop`.
    Stopped,
    /// The Bot was deleted.
    Gone,
    Closing,
}

/// What came of one turn of a meeting.
#[derive(Default)]
pub struct Said {
    pub text: String,
    /// It went past its limit: `text` is what it had said by then.
    pub cut: bool,
    /// Nothing usable came, and why.
    pub error: Option<String>,
    /// The meeting can't go on, and why.
    pub fatal: Option<String>,
    /// The user, or the server's end, stopped it.
    pub stopped: bool,
    /// Input and output, as the harness's final report says. None: it never came.
    pub tokens: Option<u64>,
    pub cost_usd: Option<f64>,
}

/// The longest a turn of a meeting may take.
const TURN_TIMEOUT: Duration = Duration::from_secs(180);

/// A model that another harness lists but the Bot's own doesn't (`opus` for a Codex Bot) only fails once the run
/// starts: refuse it now. A name nobody lists passes, since the lists aren't complete (Claude's is fixed). When the
/// Bot's harness can't list its models now, a name another harness has (or a Claude alias) is refused too.
fn wrong_model(bot: &str, harness: &str, model: &str) -> Result<(), String> {
    let lists = |name: &str| -> Vec<adapters::ModelOption> { adapters::models(name) };
    let has = |l: &[adapters::ModelOption]| l.iter().any(|o| o.id == model || o.aliases.iter().any(|a| a == model));
    let work = || {
        let own = lists(harness);
        let other = adapters::NAMES.into_iter().find(|n| *n != harness && has(&lists(n)));
        let other = other.or((harness != "claude" && ["opus", "sonnet", "haiku", "fable"].contains(&model)).then_some("claude"));
        (own.is_empty() || !has(&own)).then_some((own, other))
    };
    match listing(work) {
        Some((own, Some(other))) if own.is_empty() => Err(format!("Can't check {harness}'s models now; {model} is a {other} model, and {bot} uses {harness}.")),
        Some((own, Some(_))) => Err(format!("{bot} uses {harness}, which has no model {model}. Valid models: {}.", own.iter().map(|o| o.id.as_str()).collect::<Vec<_>>().join(", "))),
        _ => Ok(()),
    }
}

/// Why a task's harness can't take it now, for a router v2 fallback (spec 31 §4.8).
#[derive(Default)]
struct Waits {
    /// Its harness is paused for this many more minutes.
    wait_min: Option<i64>,
    /// Its harness can't run at all.
    down: bool,
    /// The harnesses it could move to now.
    free: Vec<String>,
}

/// The Bot as a task runs it: on the harness a fallback moved the task to, if one did, with that harness's defaults
/// (the Bot's model, effort and session belong to its own harness).
fn run_bot(bot: Bot, t: &Task) -> Bot {
    match t.run_harness.clone().filter(|h| *h != bot.harness) {
        Some(harness) => Bot { harness, model: None, effort: None, session_id: None, ..bot },
        None => bot,
    }
}

/// Can it sit in a meeting?
pub fn talks(harness: &str) -> bool {
    adapters::get(harness).is_some_and(|a| a.talks())
}

/// The place of whoever speaks in a meeting. It works in no folder: a name that is under no task's, nor over one.
fn seat(bot: &Bot, run: i64) -> Worker {
    Worker { bot: bot.id.clone(), harness: bot.harness.clone(), dir: "meeting".into(), lock: None, nested: false, run: Run::new(run, false, false), answers: HashMap::new() }
}

/// Never what was asked or said: every open page gets it.
fn meeting_event(state: &str, m: &Meeting) -> Value {
    json!({ "type": "meeting", "id": m.id, "state": state, "turn": m.turn, "turns": m.turns, "auto": m.auto })
}

/// A harness that can't run: unknown, or one that lists no models and has no limits to read (not installed, or logged out).
fn harness_down(h: &str) -> bool {
    adapters::get(h).is_none() || listing(|| adapters::models(h).is_empty() && adapters::limits(h).is_none())
}

/// What the global stop holds: all but the user's own messages.
fn held_back(m: &Message) -> bool {
    m.role != "user" || m.from_bot.is_some()
}

/// Listing models runs the harness's own command (cached 10 minutes): off the async workers.
fn listing<T>(work: impl FnOnce() -> T) -> T {
    let multi = tokio::runtime::Handle::try_current().is_ok_and(|h| h.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread);
    if multi { tokio::task::block_in_place(work) } else { work() }
}

impl State {
    fn run(&mut self, message: i64) -> Option<&mut Run> {
        if let Some(w) = self.workers.get_mut(&message) {
            return Some(&mut w.run);
        }
        self.chats.values_mut().flat_map(|c| c.run.iter_mut().chain(&mut c.asides)).find(|r| r.message == message)
    }

    fn uses_screen(&self, bot_id: &str) -> bool {
        self.chats.get(bot_id).is_some_and(|c| c.runs().any(|r| r.screen)) || self.workers.values().any(|w| w.bot == bot_id && w.run.screen)
    }

    /// May this task start now? `primary` is the Bot whose chat must never wait, so it takes no place.
    fn admits(&self, new: &Worker, primary: &str, limits: &Limits) -> bool {
        let overlap = |w: &Worker| w.dir.starts_with(&new.dir) || new.dir.starts_with(&w.dir) || (w.lock.is_some() && w.lock == new.lock);
        if self.workers.values().any(overlap) || self.paused.get(&new.harness).is_some_and(|until| *until > now()) {
            return false;
        }
        let count = |f: &dyn Fn(&Worker) -> bool| self.workers.values().filter(|w| !w.nested && f(w)).count();
        let max = |m: &AtomicUsize| Some(m.load(Ordering::Relaxed)).filter(|n| *n > 0).unwrap_or(usize::MAX);
        new.nested
            || (self.taken(primary) < max(&limits.workers)
                && count(&|w| w.bot == new.bot) < max(&limits.per_bot)
                && count(&|w| w.harness == new.harness) < max(&limits.per_harness))
    }

    /// How many places of `max_workers` are taken: conversations take one too.
    fn taken(&self, primary: &str) -> usize {
        self.workers.values().filter(|w| !w.nested).count() + self.chats.iter().filter(|(id, _)| *id != primary).map(|(_, c)| c.runs().count()).sum::<usize>()
    }

    /// Every run at work, conversations too.
    fn runs(&self) -> Vec<load::Run> {
        let chats = self.chats.iter().flat_map(|(id, c)| c.runs().map(move |r| (id, r)));
        chats.chain(self.workers.values().map(|w| (&w.bot, &w.run))).map(|(bot, r)| load::Run { id: r.message, bot: bot.clone(), screen: r.screen }).collect()
    }

    /// What this server runs, for the rule in load.rs.
    fn work(&self) -> Work {
        let left = |r: load::Run| load::WEIGHT.saturating_sub(self.used.get(&r.id).copied().unwrap_or(0));
        Work { tasks: self.workers.values().filter(|w| !w.nested).count() as u64, committed: self.runs().into_iter().map(left).sum(), waiting: !self.waits.is_empty() }
    }

    /// How many things this Bot is doing.
    fn active(&self, bot_id: &str) -> usize {
        self.chats.get(bot_id).map_or(0, |c| c.runs().count()) + self.workers.values().filter(|w| w.bot == bot_id).count()
    }
}

/// What this server does now, for the System page.
pub struct Mine {
    pub work: Work,
    /// Every running task, those another one waits for too.
    pub tasks: u64,
    pub chats: u64,
    /// The Bots with work running.
    pub busy: HashSet<String>,
    /// Queued tasks that wait for room, by why.
    pub waits: BTreeMap<&'static str, u64>,
    /// Places of `max_workers` taken, and the caps: in all, per Bot, per harness; 0 = none.
    pub taken: u64,
    pub caps: [u64; 3],
}

/// Who runs a command: the message a Bot is working on, and whether that is a task.
#[derive(Clone, Copy)]
pub struct Caller {
    pub run: Option<i64>,
    pub worker: bool,
}

pub static MEMORY_LOCK: Mutex<()> = Mutex::new(());

pub struct App {
    pub db: Db,
    pub cfg: Config,
    /// Every live update for the web app, as JSON text.
    pub tx: broadcast::Sender<String>,
    /// Each Bot's screen. None when this server has no display tools.
    pub screens: Option<Screens>,
    /// Locked after `waiters`, before the database.
    state: Mutex<State>,
    /// Bots waiting on `botctl ask` or `botctl handoff`, by the message's id.
    waiters: Mutex<HashMap<i64, oneshot::Sender<String>>>,
    /// One worktree is made at a time.
    git: tokio::sync::Mutex<()>,
    /// One transcription at a time, the page's and Telegram's (stt.rs).
    pub stt: tokio::sync::Mutex<()>,
    closing: AtomicBool,
    /// Held while a change of the stop is saved and carried out. Taken before `state`.
    pub stops: Mutex<()>,
    /// Who uses the machine, and the history of it.
    pub meter: Meter,
}

/// The server's local midnight (ms) and today's date as YYYYMMDD.
pub fn today() -> (i64, i64) {
    let day = Local::now().date_naive();
    let midnight = day.and_hms_opt(0, 0, 0).and_then(|t| t.and_local_timezone(Local).earliest()).map_or(0, |t| t.timestamp_millis());
    (midnight, day.format("%Y%m%d").to_string().parse().unwrap_or(0))
}

impl App {
    pub fn new(db: Db, cfg: Config, screens: Option<Screens>) -> Arc<App> {
        let meter = Meter::new(&cfg.data_dir);
        Arc::new(App { db, cfg, tx: broadcast::channel(1024).0, screens, state: Mutex::default(), waiters: Mutex::default(), git: Default::default(), stt: Default::default(), closing: AtomicBool::new(false), stops: Mutex::default(), meter })
    }

    /// Is something this Bot does using its screen?
    pub fn uses_screen(&self, bot_id: &str) -> bool {
        self.state().uses_screen(bot_id)
    }

    /// `run` is the message that the Bot's command belongs to. None = its conversation.
    pub fn caller(&self, bot_id: &str, run: Option<i64>) -> Result<Caller, String> {
        let st = self.state();
        let chat = st.chats.get(bot_id);
        let worker = run.is_some_and(|id| st.workers.get(&id).is_some_and(|w| w.bot == bot_id));
        if run.is_some_and(|id| !worker && !chat.is_some_and(|c| c.runs().any(|r| r.message == id))) {
            return Err("This run has already ended".into());
        }
        Ok(Caller { run: run.or_else(|| Some(chat?.run.as_ref()?.message)), worker })
    }

    /// Is the caller a task that another task asked for?
    pub fn is_nested(&self, caller: Caller) -> bool {
        caller.worker && caller.run.and_then(|id| self.db.task(id)).is_some_and(|t| t.nested)
    }

    pub fn send(&self, v: Value) {
        let _ = self.tx.send(v.to_string());
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Like `state`: a panic elsewhere must not break every later ask, approval, and handoff.
    fn waiters(&self) -> std::sync::MutexGuard<'_, HashMap<i64, oneshot::Sender<String>>> {
        self.waiters.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What the user's own pages see: `bot_view`, when the user last looked at the chat, the person's name and its look. A Bot is told none of them:
    /// it is asked by its own name, another one would only mislead.
    pub fn user_view(&self, b: &Bot) -> Value {
        self.user_view_in(&self.state(), b)
    }

    fn user_view_in(&self, st: &State, b: &Bot) -> Value {
        let mut v = self.bot_view_in(st, b);
        v["person"] = json!(b.person);
        v["look"] = json!(b.look);
        v["people"] = b.people.as_deref().and_then(|p| serde_json::from_str(p).ok()).unwrap_or_else(|| json!({}));
        // The titles are the user's words, as in the list of threads.
        for x in v["aside"].as_array_mut().into_iter().flatten() {
            x["title"] = json!(x["run"].as_i64().and_then(|id| self.db.message(id)).map(|m| self.run_title(&m)));
        }
        // Without a password nobody is identified: whoever listens may be a Bot.
        if crate::PASSWORD.get().is_some_and(|p| !p.is_empty()) {
            v["seenAt"] = json!(self.db.kv(&format!("seen:{}", b.id)));
        }
        v
    }

    /// What anyone sees for a Bot, other Bots too.
    pub fn bot_view(&self, b: &Bot) -> Value {
        self.bot_view_in(&self.state(), b)
    }

    /// Only the state lock and the database: never `waiters`, which `finish_task` takes before the state.
    fn bot_view_in(&self, st: &State, b: &Bot) -> Value {
        let last = self.db.last_message(&b.id);
        // The run its answer was for, and when, until the user dismisses it. A Stop is no failure: its text is the one `run` gives it.
        let failed = last.as_ref().filter(|m| m.role == "bot" && m.error && m.text != "Stopped.").map(|m| (m.reply_to.unwrap_or(m.id), m.created_at));
        let failed = failed.filter(|&(run, at)| !self.db.dismissed(&b.id, run, at));
        let preview = last.map(|m| {
            let (rest, files) = crate::db::files_apart(&m.text);
            let t: String = rest.chars().filter(|c| !"#*_`>[]".contains(*c)).collect();
            let mut t = adapters::short(&t);
            if t.is_empty() {
                t = adapters::short(&files.join(", "));
            }
            if t.is_empty() { m.question.and_then(|q| q["title"].as_str().map(String::from)).unwrap_or_default() } else { t }
        });
        let mut v = json!({
            "id": b.id, "name": b.name, "color": b.color, "shape": b.shape, "harness": b.harness, "model": b.model, "effort": b.effort, "profile": b.profile, "connectors": b.connectors,
            "primary": b.primary, "hidden": b.hidden, "unread": b.unread, "preview": preview.unwrap_or_default(), "working": false,
        });
        v["active"] = json!(st.active(&b.id));
        v["budgetUsd"] = json!(self.db.kv(&format!("budget:{}", b.id)).map(|c| c as f64 / 100.0));
        // What the avatar shows: a card waits for the user, or the last answer failed.
        let pending = self.db.open_cards(&b.id, now());
        if !pending.is_empty() {
            v["attention"] = json!("wait");
        } else if failed.is_some() {
            v["attention"] = json!("err");
        }
        // For the Office, which tells of it only for a time.
        if let Some((run, at)) = failed {
            v["failed"] = json!({ "run": run, "at": at });
        }
        v["pending"] = json!(pending);
        v["steers"] = json!(self.steers(&b.harness));
        v["talks"] = json!(talks(&b.harness));
        let asides = st.chats.get(&b.id).into_iter().flat_map(|c| &c.asides);
        v["aside"] = asides.map(|r| json!({ "run": r.message, "thread": self.db.message(r.message).map(|m| m.thread), "status": r.status, "since": r.since, "does": r.does, "doesSince": r.does_since })).collect();
        if let Some(run) = st.chats.get(&b.id).and_then(|c| c.run.as_ref()) {
            v["working"] = json!(true);
            v["run"] = json!(run.message);
            v["status"] = json!(run.status);
            v["does"] = json!(run.does);
            v["doesSince"] = json!(run.does_since);
            v["retryAt"] = json!(run.retry_at);
            v["draft"] = json!(run.draft);
            v["thread"] = json!(self.db.message(run.message).map(|m| m.thread));
        }
        v
    }

    /// After a run's cost: the first time today the Bot reaches its daily budget, tell Telegram and the pages.
    fn check_budget(&self, bot: &Bot) {
        let (midnight, today) = today();
        let Some((spent, budget)) = self.db.budget_due(&bot.id, midnight, today) else { return };
        crate::telegram::notice(&self.db, &format!("Budget alert: {} used ${spent:.2} of API-equivalent cost today, over its ${budget:.2} daily budget. A subscription is not billed this way.", bot.name));
        self.send(json!({ "type": "budget", "botId": bot.id, "spentUsd": spent, "budgetUsd": budget }));
    }

    /// The chats that run now, and who speaks in a meeting, as `Db::chat_runs` gives the ones that ended.
    pub fn chats_now(&self) -> Vec<Value> {
        let st = self.state();
        let runs = st.chats.iter().flat_map(|(bot, c)| c.runs().map(move |r| (bot, r)));
        runs.chain(st.workers.values().filter(|w| w.run.message < 0).map(|w| (&w.bot, &w.run))).map(|(bot, r)| json!({ "bot": bot, "run": r.message, "from": r.since, "to": null, "costUsd": null, "thread": self.db.message(r.message).map(|m| m.thread), "failed": false })).collect()
    }

    /// What each Bot spent today (API-equivalent), from midnight local time.
    pub fn spent_today(&self) -> HashMap<String, f64> {
        let mut by_bot = HashMap::new();
        for u in self.db.usage(today().0, None, None) {
            if let (Some(bot), Some(c)) = (u["botId"].as_str(), u["costUsd"].as_f64()) {
                *by_bot.entry(bot.to_string()).or_default() += c;
            }
        }
        by_bot
    }

    // What goes out about a Bot, a task, or a routine is read and sent under the state lock: the last update
    // that arrives is always the newest. Every open page gets it, so one about a task or a routine only says
    // which one and its state. Pages read the rest from the API.

    pub fn push_bot(&self, id: &str) {
        let st = self.state();
        if let Some(b) = self.db.bot(id) {
            self.send(json!({ "type": "bot", "bot": self.user_view_in(&st, &b) }));
        }
    }

    /// What the web app and `botctl tasks` see for a task: no full text or result.
    fn task_view(&self, st: &State, t: &Task) -> Value {
        let cut = |s: &Option<String>, n| s.as_ref().map(|s| s.chars().take(n).collect::<String>());
        let mut v = json!(t);
        v.as_object_mut().unwrap().remove("result");
        v["text"] = json!(cut(&t.text, 120));
        v["error"] = json!(cut(&t.error, 300));
        let run = st.workers.get(&t.id).map(|w| &w.run).filter(|_| t.status == "running");
        v["phase"] = json!(run.map(|r| &r.status));
        v["does"] = json!(run.map(|r| r.does));
        v["doesSince"] = json!(run.map(|r| r.does_since));
        v["steers"] = json!(run.is_some_and(|r| r.inbox.as_ref().is_some_and(|i| !i.closed)));
        v["draft"] = json!(run.map(|r| tail(&r.draft, DRAFT_TAIL)).filter(|d| !d.is_empty()));
        v["updatedAt"] = json!(run.map(|r| r.active_at).or(t.finished_at).or(t.started_at).unwrap_or(t.created_at));
        // The task it still waits for may be another Bot's, so only the server knows how that one is doing.
        let open = |id: &i64| self.db.task(*id).is_some_and(|t| t.finished_at.is_none());
        v["waitsFor"] = json!(t.after_id.filter(|_| t.status == "queued").filter(open));
        let why = st.waits.get(&t.id).copied().or(st.meets.contains(&t.id).then_some("meeting"));
        v["waitsWhy"] = json!(why.filter(|_| t.status == "queued"));
        v
    }

    /// The end of what a running task is writing, if anything.
    pub fn task_draft(&self, id: i64) -> Option<String> {
        self.state().workers.get(&id).map(|w| tail(&w.run.draft, DRAFT_TAIL)).filter(|d| !d.is_empty())
    }

    /// A task's draft became a bubble, or its run ended: pages drop the one they show.
    fn clear_task_draft(&self, id: i64, bot: &str) {
        if self.with_run(id, |r| std::mem::take(&mut r.draft_shown)) {
            self.send(json!({ "type": "taskDraft", "id": id, "bot": bot, "text": "" }));
        }
    }

    /// See `Db::tasks`.
    pub fn tasks(&self, bot: &str, does: bool) -> Vec<Value> {
        let st = self.state();
        self.db.tasks(bot, does).iter().map(|t| self.task_view(&st, t)).collect()
    }

    /// See `Db::tasks_between`.
    pub fn all_tasks(&self, since: Option<i64>, until: i64) -> Vec<Value> {
        let st = self.state();
        self.db.tasks_between(since, until).iter().map(|t| self.task_view(&st, t)).collect()
    }

    /// Projects, or what is in them, changed: the pages read them again. Says nothing of them.
    pub(crate) fn push_projects(&self) {
        self.send(json!({ "type": "projects" }));
    }

    /// The pending list changed: the pages read it again. Says nothing of it.
    pub(crate) fn push_pending(&self) {
        self.send(json!({ "type": "pending" }));
    }

    /// A page was written, found the same, or deleted: the list is read again. Says nothing of it but the id.
    pub(crate) fn push_page(&self, id: i64) {
        self.send(json!({ "type": "page", "id": id }));
    }

    /// Takes failed runs, as (Bot, run), out of the Office and off their Bots' mark, on every open page. Their tasks and chats stay as they are.
    pub fn dismiss_failed(&self, runs: &[(String, i64)]) -> rusqlite::Result<()> {
        self.db.dismiss_failed(runs, now())?;
        for bot in runs.iter().map(|(bot, _)| bot).collect::<std::collections::HashSet<_>>() {
            self.push_bot(bot);
        }
        self.send(json!({ "type": "dismissed" }));
        Ok(())
    }

    pub(crate) fn push_task(&self, id: i64) {
        let _st = self.state();
        if let Some(t) = self.db.task(id) {
            let mut v = json!({ "type": "task", "id": id, "bot": t.bot_id, "status": t.status, "thread": t.thread });
            if t.night.is_some() {
                v["night"] = json!(true);
            }
            self.send(v);
        }
    }

    /// `enabled` is null once it's deleted.
    pub fn push_routine(&self, bot_id: &str, id: &str) {
        let _st = self.state();
        self.send(json!({ "type": "routine", "botId": bot_id, "id": id, "enabled": self.db.routine(id).map(|r| r.enabled) }));
    }

    /// Shows a message in the chat, if it belongs there.
    pub fn push_message(&self, m: &Message) {
        if m.role == "user" {
            crate::night::WAKE.notify_one(); // night work stops for the user
        }
        let Some(m) = self.db.in_chat(m.id) else { return };
        let st = self.state();
        let bot = self.db.bot(&m.bot_id).map(|b| self.user_view_in(&st, &b));
        self.send(json!({ "type": "message", "message": m, "bot": bot }));
    }

    pub fn bot_dir(&self, id: &str) -> PathBuf {
        self.cfg.data_dir.join("bots").join(id)
    }
    pub fn bot_idle(&self, id: &str) -> bool { self.state().active(id) == 0 }
    fn memory_file(&self, id: &str) -> PathBuf {
        self.bot_dir(id).join("MEMORY.md")
    }
    fn user_file(&self) -> PathBuf {
        self.cfg.data_dir.join("USER.md")
    }

    pub fn init_bot_files(&self, bot: &Bot) {
        self.init_bot_with_job(bot, None);
    }

    pub fn init_bot_with_job(&self, bot: &Bot, job: Option<&str>) {
        let _ = std::fs::create_dir_all(self.bot_dir(&bot.id));
        let mem = self.memory_file(&bot.id);
        if !mem.exists() {
            let job = job.unwrap_or("Not set yet. Ask the user.");
            let _ = std::fs::write(&mem, format!("# {}\n\n## Job\n\n{job}\n\n## Rules\n\n## Work log\n", bot.name));
        }
        let user = self.user_file();
        if !user.exists() {
            let _ = std::fs::write(&user, format!("# About the user\n\n- Name: {}\n", self.cfg.user_name));
        }
    }

    /// What a Bot remembers, as its prompt shows it, and what every Bot knows of the user: for a meeting.
    pub fn memories(&self, bot: &Bot) -> (String, String) {
        let read = |p: &Path| std::fs::read_to_string(p).unwrap_or_default().trim().to_string();
        let file = self.memory_file(&bot.id);
        (crate::prompt::memory_view(&read(&file), &file, None, false), read(&self.user_file()))
    }

    /// Where tasks get their own folder.
    pub(crate) fn task_dirs(&self) -> PathBuf {
        self.cfg.workspace.join("tasks")
    }

    /// Queues a message for the Bot's conversation.
    pub fn enqueue(self: &Arc<Self>, msg: Message) {
        self.name_thread(msg.id);
        self.enqueue_in(&mut self.state(), msg);
    }

    fn enqueue_in(self: &Arc<Self>, st: &mut State, msg: Message) {
        let bot_id = msg.bot_id.clone();
        let s = st.chats.entry(bot_id.clone()).or_default();
        insert(&mut s.queue, msg);
        self.start_drain(s, bot_id);
    }

    fn start_drain(self: &Arc<Self>, s: &mut Chat, bot_id: String) {
        if !s.draining {
            s.draining = true;
            let app = self.clone();
            tokio::spawn(async move {
                // A run that panics (a failed database write, say) must not leave the Bot "working" forever:
                // drain again, which clears the run and goes on with the queue.
                while tokio::spawn(app.clone().drain(bot_id.clone())).await.is_err() {
                    eprintln!("runner: a run of {bot_id} stopped on an internal error");
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            });
        }
    }

    async fn drain(self: Arc<Self>, bot_id: String) {
        loop {
            // The previous run ends and the next one begins under one lock: nothing is dropped,
            // and whoever looks for a message finds it either queued or running.
            let (msg, abort, beside) = {
                let mut st = self.state();
                let Some(s) = st.chats.get_mut(&bot_id) else { return };
                s.run = None;
                let screen = !st.uses_screen(&bot_id);
                let Some(s) = st.chats.get_mut(&bot_id) else { return };
                if self.closing.load(Ordering::SeqCst) {
                    return; // left as is: the next start picks it up
                }
                // A note left for the end of a run that stepped aside waits for that; `leave` starts the queue again.
                let held = self.halted();
                let next = s.queue.iter().position(|m| !self.is_for_later(s, m) && !(held && held_back(m)));
                let Some(msg) = next.and_then(|i| s.queue.remove(i)) else {
                    s.draining = false;
                    if s.asides.is_empty() && s.queue.is_empty() {
                        st.chats.remove(&bot_id);
                    }
                    self.send(json!({ "type": "status", "botId": bot_id, "working": false, "active": st.active(&bot_id) }));
                    drop(st);
                    self.push_bot(&bot_id);
                    return self.schedule(); // it made room
                };
                let msg = self.db.message(msg.id).unwrap_or(msg); // it may have moved to another thread while it waited
                let bot = self.db.bot(&bot_id);
                let steers = bot.as_ref().is_some_and(|b| self.steers(&b.harness));
                let clean = msg.role == "routine" && self.db.routine_of(msg.id).is_some_and(|r| r.clean);
                let run = Run { session: bot.and_then(|b| b.session_id).filter(|_| !clean), clean, ..Run::new(msg.id, screen, steers) };
                let abort = run.abort.clone();
                s.run = Some(run);
                let beside = !s.asides.is_empty();
                self.cfg.load.publish(&st.work());
                self.send(json!({ "type": "status", "botId": bot_id, "working": true, "status": "Thinking", "thread": msg.thread, "run": msg.id, "active": st.active(&bot_id) }));
                (msg, abort, beside)
            };
            if beside {
                self.push_bot(&bot_id); // with the run that just stepped aside
            }
            let id = msg.id;
            let mut turn = Box::pin(self.clone().turn(bot_id.clone(), msg, abort));
            while tokio::time::timeout(Duration::from_secs(1), &mut turn).await.is_err() {
                if self.step_aside(&bot_id) {
                    let (app, bot) = (self.clone(), bot_id.clone());
                    tokio::spawn(async move {
                        if tokio::spawn(turn).await.is_err() {
                            eprintln!("runner: run {id} of {bot}, which had stepped aside, stopped on an internal error");
                        }
                        app.leave(&bot, id);
                    });
                    break;
                }
            }
        }
    }

    /// One message of the conversation, to the end of its harness.
    async fn turn(self: Arc<Self>, bot_id: String, msg: Message, abort: watch::Sender<AbortReason>) {
        self.db.set_status(msg.id, "running");
        if self.with_run(msg.id, |r| r.clean) {
            self.db.set_kv(&format!("aside:{}", msg.id), msg.id); // from its first word: see `beside`
        }
        let end = self.work(&bot_id, &msg, None, abort).await;
        if !self.closing.load(Ordering::SeqCst) {
            if end.0 == SILENT && self.db.silence(msg.id) {
                self.send(json!({ "type": "messageGone", "botId": bot_id, "id": msg.id }));
            } else {
                self.db.set_status(msg.id, "done");
            }
            self.restart_chat(&msg, if end.0 == SILENT { "done" } else { end.0 });
        } // else left "running": the next start reports it
    }

    /// Does this message bring a note left for the end of a run that still goes on?
    fn is_for_later(&self, s: &Chat, m: &Message) -> bool {
        self.db.noted_run(m.id).is_some_and(|run| s.runs().any(|r| r.message == run))
    }

    /// Lets the conversation go on without the run at work, if that holds up the next message (ADR 0032).
    fn step_aside(&self, bot_id: &str) -> bool {
        let held = self.halted();
        let mut st = self.state();
        let Some(s) = st.chats.get_mut(bot_id) else { return false };
        // A note left for the end of this run holds up nobody else: `drain` too passes over it.
        let (Some(run), Some(next)) = (&s.run, s.queue.iter().find(|m| !self.is_for_later(s, m) && !(held && held_back(m)))) else { return false };
        let forks = self.db.bot(bot_id).and_then(|b| adapters::get(&b.harness)).is_some_and(|a| a.forks());
        let after = settings::get(&self.db, "parallel_after");
        if self.closing.load(Ordering::SeqCst) || !makes_room(run, s.asides.len(), forks, next, after, now()) {
            return false;
        }
        // What it says from here on is told to a later run, also after a restart: see `beside`. Of a clean one, also what it said before.
        if !run.clean {
            self.db.set_kv(&format!("aside:{}", run.message), self.db.last_id());
        }
        if let Some(run) = s.run.take() {
            s.asides.push(Run { aside: true, ..run });
        }
        true
    }

    /// A run that had stepped aside is over.
    fn leave(self: &Arc<Self>, bot_id: &str, run: i64) {
        {
            let mut st = self.state();
            if let Some(s) = st.chats.get_mut(bot_id) {
                s.asides.retain(|r| r.message != run);
                if !s.queue.is_empty() {
                    self.start_drain(s, bot_id.into());
                } else if !s.draining && s.asides.is_empty() {
                    st.chats.remove(bot_id);
                }
            }
        }
        self.push_bot(bot_id);
        self.schedule();
    }

    /// What a run handles, in a few words.
    fn run_title(&self, m: &Message) -> String {
        match m.reply_to.filter(|_| m.role == "reply") {
            Some(_) if m.from_bot.is_none() => "The outcome of a meeting".into(),
            Some(task) => format!("The result of task #{task}"),
            None => crate::db::thread_title(m),
        }
    }

    /// What a turn of the conversation hears first about the runs that stepped aside: those still at work, and what the ended
    /// ones said since, which its session doesn't have. Also the ids of the second kind: once a session has them, they are told.
    fn beside(&self, msg: &Message) -> (String, Vec<i64>) {
        // The runs first: one that ends meanwhile still counts as at work, and is told the next time.
        let live: HashMap<i64, (i64, bool)> = self.state().chats.get(&msg.bot_id).into_iter().flat_map(|c| &c.asides).map(|r| (r.message, (r.since, r.parked))).collect();
        let asides = self.db.asides(&msg.bot_id);
        if asides.is_empty() || is_command(msg) {
            return Default::default();
        }
        let secrets = crate::recall::secret_values(self);
        let clean = |s: &str| if crate::threads::sensitive(s, &secrets) { HIDDEN.to_string() } else { s.split_whitespace().collect::<Vec<_>>().join(" ").replace('"', "'") };
        let (mut text, mut work, mut told) = (String::new(), String::new(), Vec::new());
        // Of the routines with a session of their own (told from their own message on), only the last result of each, and of the last ones:
        // a night of them would fill the conversation. The others count as told.
        let clean_run = |m: &Message, since: i64| m.role == "routine" && since == m.id;
        let (mut routines, mut old) = (std::collections::HashSet::new(), std::collections::HashSet::new());
        for (m, _) in asides.iter().rev().filter(|(m, since)| clean_run(m, *since) && !live.contains_key(&m.id)) {
            let routine = self.db.routine_of(m.id).map_or(m.id.to_string(), |r| r.id);
            if routines.len() == MAX_ROUTINES || !routines.insert(routine) {
                old.insert(m.id);
            }
        }
        for (m, since) in asides {
            if old.contains(&m.id) {
                told.push(m.id);
                continue;
            }
            if let Some((start, parked)) = live.get(&m.id) {
                let title = if crate::threads::sensitive(&m.text, &secrets) { HIDDEN.into() } else { clean(&self.run_title(&m)) };
                let at = DateTime::from_timestamp_millis(*start).unwrap_or_default().with_timezone(&Local).format("%H:%M");
                work += &format!("- #{} \"{title}\", since {at}: {}\n", m.id, if *parked { "waiting for a background command" } else { "working" });
                continue;
            }
            let about = match m.role.as_str() {
                "user" => format!("The user had asked: \"{}\"", clean(&m.text).chars().take(300).collect::<String>()),
                _ => format!("It was about: \"{}\"", clean(&self.run_title(&m))),
            };
            let said = self.db.said_since(m.id, since).into_iter().map(|t| if crate::threads::sensitive(&t, &secrets) { format!("({HIDDEN})") } else { t }).collect::<Vec<_>>().join("\n\n");
            let said = if said.is_empty() { "nothing more".into() } else { tail(&said, if clean_run(&m, since) { 1500 } else { 4000 }) };
            text += &format!("[Meanwhile another run of yours ended. {about} (#{}). What you told them since:\n{said}]\n\n", m.id);
            told.push(m.id);
        }
        if !work.is_empty() {
            let pass = if msg.role == "user" { " If it changes that work, run `botctl pass <id>`: that run gets the user's words." } else { "" };
            text += &format!(
                "[You are still at work on earlier requests, each in a run of its own that goes on by itself:\n{work}If your history says their commands were stopped, interrupted or have an unknown outcome, that is not so: they are still running. Never run, repeat, check on or undo that work; you will hear how it ended. Answer the message below.{pass} To stop it: `botctl cancel <id>`. Save lasting facts only with `botctl remember`.]\n\n"
            );
        }
        (text, told)
    }

    /// Only the conversation's run at work draws in the chat. False: this one stepped aside, and shows with its Bot.
    fn live(&self, run: i64, v: Value) -> bool {
        self.with_run(run, |r| {
            if !r.aside {
                self.send(v);
            }
            !r.aside
        })
    }

    /// Puts saved settings in force. A higher limit starts queued tasks now; a lower one stops nothing.
    /// Saved, read back, and put in force under the state lock, which the scheduler admits under: two
    /// changes at once can't leave the old one in force, nor can a start see one half done.
    pub fn save_settings(self: &Arc<Self>, list: &[(&str, Option<i64>)]) -> rusqlite::Result<()> {
        {
            let _st = self.state();
            self.db.set_settings(list)?;
            let new = Limits::read(&self.db);
            for (cur, new) in [(&self.cfg.limits.workers, new.workers), (&self.cfg.limits.per_bot, new.per_bot), (&self.cfg.limits.per_harness, new.per_harness)] {
                cur.store(new.into_inner(), Ordering::Relaxed);
            }
        }
        // A lifted stop: the messages it held back go on.
        if !self.halted() {
            let mut st = self.state();
            for (bot, s) in st.chats.iter_mut().filter(|(_, s)| !s.queue.is_empty()) {
                self.start_drain(s, bot.clone());
            }
        }
        self.schedule();
        Ok(())
    }

    /// Is the global stop on?
    pub fn halted(&self) -> bool {
        settings::get(&self.db, "halted") != 0
    }

    /// Stops every conversation's run at work, asides too; queued messages stay.
    pub fn stop_chats(&self) {
        self.state().chats.values().flat_map(Chat::runs).for_each(|r| r.stop("stopped"));
    }

    /// Starts the queued tasks that have room. One that doesn't never holds up the others.
    /// Called whenever something that could make room, or a new task, comes up.
    pub fn schedule(self: &Arc<Self>) {
        for id in self.start_ready() {
            self.finish_task(id, ("failed", Some(self.changed(id))), true);
        }
        crate::meeting::WAKE.notify_one();
    }

    /// Why a task whose folder isn't the one it was given any more ends.
    fn changed(&self, id: i64) -> String {
        let end = if self.db.task(id).is_some_and(|t| t.resume) { "couldn't go on" } else { "didn't run" };
        format!("Its folder was moved or replaced while it waited, so it {end}.")
    }

    /// Returns the tasks whose folder isn't the one they were given any more.
    fn start_ready(self: &Arc<Self>) -> Vec<i64> {
        let mut changed = Vec::new();
        let mut st = self.state();
        if self.closing.load(Ordering::SeqCst) || self.halted() {
            return changed;
        }
        let primary = self.db.bots().into_iter().find(|b| b.primary).map(|b| b.id).unwrap_or_default();
        let mut policy = None; // read once, and only if a task could fall back
        let (ready, meets) = (self.db.ready(), self.db.meets());
        let ids: Vec<_> = ready.iter().chain(&meets).map(|t| (t.id, t.bot_id.clone())).collect();
        let met = std::mem::replace(&mut st.meets, meets.iter().map(|t| t.id).collect());
        let (mut waits, mut full) = (HashMap::new(), None);
        for task in ready {
            let (Some(bot), Some(msg)) = (self.db.bot(&task.bot_id), self.db.message(task.id)) else { continue };
            let dir = task.dir.clone().map(PathBuf::from).unwrap_or_else(|| self.task_dirs().join(task.id.to_string()));
            let mut harness = task.run_harness.clone().unwrap_or(bot.harness.clone());
            if task.run_harness.is_none() && task.model.is_none() {
                let p = policy.get_or_insert_with(|| match router::load(&self.db) {
                    Ok(Any::V2(p)) if p.enabled && p.fallback.enabled => Some(p),
                    _ => None,
                });
                if let Some(alt) = p.as_ref().and_then(|p| self.fall_back(p, &bot, &task, &msg.text, &st.paused)) {
                    harness = alt;
                }
            }
            let run = Run::new(task.id, !st.uses_screen(&task.bot_id), self.steers(&harness));
            let abort = run.abort.clone();
            let worker = Worker { bot: bot.id.clone(), harness: harness.clone(), dir: dir.clone(), lock: task.lock, nested: task.nested, run, answers: HashMap::new() };
            if !st.admits(&worker, &primary, &self.cfg.limits) {
                continue;
            }
            if !unchanged(&dir) {
                changed.push(task.id);
                continue;
            }
            // Room on the machine. A task that another one waits for always starts. Once full, it's full for this round.
            if !task.nested {
                full = full.or_else(|| self.cfg.load.refusal(&st.work()));
                if let Some(why) = full {
                    waits.insert(task.id, why);
                    continue;
                }
            }
            // In the map first, so whoever sees it running can stop it.
            st.workers.insert(task.id, worker);
            st.used.remove(&task.id); // of an earlier attempt: this one has yet to grow
            if !self.db.start_task(task.id, &harness, &dir.to_string_lossy()).unwrap() {
                st.workers.remove(&task.id);
                continue;
            }
            let (app, id, bot) = (self.clone(), task.id, msg.bot_id.clone());
            tokio::spawn(async move {
                // A task that panics must not keep its place, and its asker must hear that it ended.
                if tokio::spawn(app.clone().run_task(msg, dir, abort)).await.is_err() {
                    eprintln!("runner: task #{id} stopped on an internal error");
                    app.state().workers.remove(&id);
                    app.finish_task(id, ("failed", Some("An internal error stopped it.".into())), false);
                    app.push_bot(&bot);
                    app.schedule();
                }
            });
        }
        let before = std::mem::replace(&mut st.waits, waits);
        self.cfg.load.publish(&st.work());
        for (id, bot) in ids {
            if (before.get(&id) != st.waits.get(&id) || met.contains(&id) != st.meets.contains(&id)) && !st.workers.contains_key(&id) {
                self.send(json!({ "type": "task", "id": id, "bot": bot, "status": "queued" }));
            }
        }
        changed
    }

    pub fn mine(&self) -> Mine {
        let primary = self.db.bots().into_iter().find(|b| b.primary).map(|b| b.id).unwrap_or_default();
        let st = self.state();
        let mut waits = BTreeMap::new();
        for why in st.waits.values() {
            *waits.entry(*why).or_default() += 1;
        }
        let l = &self.cfg.limits;
        Mine {
            work: st.work(),
            tasks: st.workers.len() as u64,
            chats: st.chats.values().map(|c| c.runs().count() as u64).sum(),
            busy: st.runs().into_iter().map(|r| r.bot).collect(),
            waits,
            taken: st.taken(&primary) as u64,
            caps: [&l.workers, &l.per_bot, &l.per_harness].map(|n| n.load(Ordering::Relaxed) as u64),
        }
    }

    /// Every 10 seconds: how much memory each run uses, and the queue again, since the room may come
    /// from outside this server.
    pub fn watch_load(self: Arc<Self>) {
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(10)).await;
                let runs = self.state().runs();
                let screens = self.screens.as_ref().map(Screens::pids).unwrap_or_default();
                let app = self.clone();
                // An error in one round must not end the next ones.
                let _ = tokio::task::spawn_blocking(move || {
                    {
                        let st = app.state();
                        app.cfg.load.join(&st.work());
                    }
                    let took = app.meter.look(&app.cfg.api_url, &runs, &screens);
                    app.state().used = took.runs.clone();
                    app.schedule();
                    app.meter.record(&app.cfg.load, took, &app.mine(), &app.db.bots());
                })
                .await;
            }
        });
    }

    async fn run_task(self: Arc<Self>, msg: Message, dir: PathBuf, abort: watch::Sender<AbortReason>) {
        self.push_task(msg.id);
        self.push_bot(&msg.bot_id);
        let end = match self.make_dirs(msg.id, &dir).await {
            Ok(()) if unchanged(&dir) => self.work(&msg.bot_id, &msg, Some(&dir), abort).await,
            made => {
                let e = made.err().unwrap_or_else(|| self.changed(msg.id));
                let _ = std::fs::remove_dir_all(self.run_tmp(msg.id));
                ("failed", Some(e))
            }
        };
        if dir.starts_with(self.task_dirs()) {
            let _ = std::fs::remove_dir(&dir); // only if empty
        }
        let closing = self.closing.load(Ordering::SeqCst); // then it's left "running": the next start reports it
        if end.0 == "queued" {
            self.close_notes(&mut self.state(), msg.id, end.0);
            self.push_task(msg.id);
        } else if !closing {
            self.progress(msg.id).await;
            // One task at most goes on with this one: a stronger model takes the notes along.
            let notes = self.close_notes(&mut self.state(), msg.id, end.0);
            let goes_on = end.0 == "done" && self.escalate_done(msg.id, &msg.bot_id, &notes)
                || !notes.is_empty() && self.go_on_with_notes(msg.id, &msg.bot_id, end.0, &notes);
            if end.0 == "done" && !goes_on {
                self.line_next(msg.id);
            }
            self.finish_task(msg.id, end, false);
        }
        self.state().workers.remove(&msg.id);
        if !closing {
            // Nobody waits for what it asked any more.
            for id in self.db.nested_tasks(msg.id) {
                let _ = self.end_task(id, "stopped", ("cancelled", Some("The task that asked for it ended.".into())));
            }
        }
        self.push_bot(&msg.bot_id);
        self.schedule();
    }

    /// Runs one message on the Bot's harness, within the time limit. `dir` is the folder of a task.
    async fn work(self: &Arc<Self>, bot_id: &str, msg: &Message, dir: Option<&Path>, abort: watch::Sender<AbortReason>) -> End {
        let own = dir.and_then(|_| self.db.task(msg.id)?.timeout_min);
        let timeout = own.map_or(self.cfg.run_timeout, |m| Duration::from_secs(60 * m as u64));
        let timer = tokio::spawn({
            let (app, id, bot, abort) = (self.clone(), msg.id, bot_id.to_string(), abort.clone());
            async move {
                tokio::time::sleep(timeout.mul_f64(WARN_AT)).await;
                app.warn_of_limit(id, &bot, timeout.mul_f64(1.0 - WARN_AT));
                tokio::time::sleep(timeout.mul_f64(1.0 - WARN_AT)).await;
                abort.send_if_modified(|r| r.get_or_insert("timeout") == &"timeout");
            }
        });
        self.db.add_activity(msg.id, bot_id, "thinking", now());
        let end = match self.db.bot(bot_id) {
            Some(bot) => self.run_one(bot, msg, dir, abort.subscribe(), timeout).await,
            None => ("failed", Some(DELETED.into())),
        };
        self.db.add_activity(msg.id, bot_id, "end", now());
        timer.abort();
        clean_tmp(&self.run_tmp(msg.id), msg.id).await;
        end
    }

    /// What a run hears of its request's project. The stored message stays the user's.
    // shortcut: every turn repeats the notes, about 2000 tokens when full; send only what changed if that weighs.
    pub(crate) fn project_note(&self, bot: &Bot, thread: i64) -> String {
        let p = match self.db.thread_project(thread) {
            Ok(Some(p)) => p,
            Ok(None) => return String::new(),
            Err(e) => {
                eprintln!("projects: thread {thread}: {e}");
                return String::new();
            }
        };
        let mut s = format!("[This request is part of the user's project \"{}\".", p.name);
        if let Some(folder) = &p.folder {
            s += &format!("\nFolder: {folder}");
        }
        let first: Vec<String> = self.db.bots().into_iter().filter(|b| bot.primary && !b.primary && !b.hidden && p.bots.contains(&b.id)).map(|b| b.name).collect();
        if !first.is_empty() {
            s += &format!("\nGive work first to: {}. A preference: another Bot may do it too.", first.join(", "));
        }
        if !p.notes.trim().is_empty() {
            // One that came from a browser may be longer.
            s += &format!("\nThe user's notes on it:\n{}", p.notes.chars().take(crate::projects::NOTES).collect::<String>());
        }
        s + "\n[End of the project.]\n\n"
    }

    async fn run_one(self: &Arc<Self>, bot: Bot, msg: &Message, dir: Option<&Path>, abort: watch::Receiver<AbortReason>, timeout: Duration) -> End {
        let task = dir.and_then(|_| self.db.task(msg.id));
        let bot = match &task {
            Some(t) => run_bot(bot, t),
            None => bot,
        };
        let Some(may_repeat) = adapters::get(&bot.harness).map(|a| a.may_repeat()) else {
            return self.fail(&bot.id, msg.id, "failed", format!("Unknown harness \"{}\".", bot.harness));
        };
        self.init_bot_files(&bot);
        let night = task.as_ref().is_some_and(|t| t.night.is_some());
        let resume = task.as_ref().is_some_and(|t| t.resume);
        if resume {
            self.with_run(msg.id, |r| r.told = true); // its session has the request
        }
        let from = || msg.from_bot.as_deref().and_then(|id| self.db.bot(id)).map(|b| format!("{} (id {})", b.name, b.id)).unwrap_or("another Bot".into());
        let route = match task.as_ref().map(|t| self.route(&bot, t, &msg.text)) {
            Some(Err(why)) => return self.fail(&bot.id, msg.id, "failed", why), // over the chain's hard budget: nothing ran
            r => r.and_then(Result::ok).flatten(),
        };
        let route = route.filter(|r| r.routed() && r.harness == bot.harness); // a decision made for another harness (the Bot was switched) is not reused
        // Router v2, applied: how a continue carries its context (§4.7). Only the session it goes on with is left for a new one;
        // the task's own, from an earlier attempt of it, is resumed. Shadow and v1 have no `ctx_mode` here: they always resume.
        let ctx_mode = route.as_ref().and_then(|r| r.ctx_mode.clone());
        let prev_task = task.as_ref().and_then(|t| t.continues);
        let inherited = task.as_ref().is_some_and(|t| t.session_id.is_none() || t.session_id == prev_task.and_then(|id| self.db.task(id)?.session_id));
        let handoff = ctx_mode.as_deref() == Some("handoff") && inherited;
        let native = ctx_mode.as_deref() == Some("native") && inherited && bot.harness == "claude";
        let handoff_text = match task.as_ref().filter(|_| handoff) {
            Some(t) => self.context_handoff(t).await,
            None => String::new(),
        };
        let effort = route.as_ref().and_then(|r| r.effort.clone()).or(bot.effort.clone());
        let up = route.as_ref().filter(|_| router::load(&self.db).is_ok_and(|p| p.auto_escalate(&bot)));
        let up = if up.is_some() { " If this is beyond you, run `botctl escalate \"<why>\"` and stop." } else { "" };
        let line = task.as_ref().map(|t| self.line_rules(t)).unwrap_or_default();
        // A continue that waited for the task it goes on with has its result in the session already.
        let before = task.as_ref().filter(|t| t.after_id != t.continues).and_then(|t| t.after_id).and_then(|id| self.db.task(id));
        let minutes = task.as_ref().filter(|_| !resume).and_then(|t| crate::meeting::minutes_for(self, t)).unwrap_or_default();
        let before = before.zip(task.as_ref()).map(|(t, me)| match self.db.same_request(t.origin_id, me.origin_id) {
            true => format!("{}Result of task #{}, which this one waited for:\n{}\n\n", t.line.filter(|l| me.line != Some(*l)).map(|l| self.db.line_text(l, Some(me.id)) + "\n\n").unwrap_or_default(), t.id, reply_text(t.id, "done", t.result.as_deref().unwrap_or(""), None)),
            false => format!("Task #{}, which this one waited for, is done. Its result belongs to another request, so it isn't here.\n\n", t.id),
        }).unwrap_or_default() + &minutes;
        let before = if before.is_empty() { before } else { before + "Your task:\n" };
        let quiet = msg.role == "routine" && self.db.routine_of(msg.id).is_some_and(|r| r.quiet);
        let clean = self.with_run(msg.id, |r| r.clean);
        let prompt = match msg.role.as_str() {
            "routine" => {
                let text = if quiet { format!("{}\n\n{MAY_BE_SILENT}", msg.text) } else { msg.text.clone() };
                match self.db.run_for_message(msg.id) {
                    Some(run) => crate::webhook::prompt(&text, &run, &crate::random_hex(8)),
                    None => format!("(Scheduled routine) {text}"),
                }
            }
            "peer" => {
                let text = if resume { GO_ON } else { &msg.text };
                format!("(Task #{} from {}, another Bot. Your reply goes back to them, not the user.{up}{line})\n\n{before}{handoff_text}{text}", msg.id, from())
            }
            "reply" => format!("{}\n\n{}", self.result_header(msg, &from()), msg.text),
            _ => match self.db.earlier_request(msg, &crate::recall::secret_values(self)) {
                Some(title) => format!("(About this earlier request: \"{title}\")\n{}", msg.text),
                None => {
                    let (line, ids) = self.db.threads_to_join(msg, &crate::recall::secret_values(self)).unwrap_or_default();
                    self.with_run(msg.id, |r| r.offered = ids);
                    line + &msg.text
                }
            },
        };

        let prompt = if msg.role == "reply" { prompt } else { self.project_note(&bot, msg.thread) + &prompt };
        // Only a pointer: the text itself comes from the server, so nobody can write one here. A command of the harness must stay first.
        let approved = !is_command(msg) && !self.db.grants(msg.thread, now()).is_empty();
        let prompt = if approved { format!("(The user approved something in advance for this request: run \"botctl approved\" to read it.)\n{prompt}") } else { prompt };

        let (beside, mut told) = if dir.is_none() && !clean { self.beside(msg) } else { Default::default() };
        let prompt = beside + &prompt;

        // Neither a task, nor a run that stepped aside or has a session of its own touches the session of the Bot's conversation. Under the state lock, so
        // whoever comes next sees both the session and who uses it. True: what this run was told is in the conversation's session.
        let save_session = |s: Option<String>| self.with_run(msg.id, |r| {
            if r.session != s {
                match dir {
                    Some(_) => self.db.set_task_session(msg.id, s.as_deref()),
                    None if !r.aside && !r.clean => self.db.update_bot(&bot.id, BotPatch { session_id: Some(s.clone()), ..Default::default() }),
                    None => {}
                }
                r.session = s;
            }
            !r.aside && !r.clean
        });
        let (mut session, model) = match task {
            Some(t) => (t.session_id, t.model.or(route.map(|r| r.model)).or(bot.model.clone())),
            None => (bot.session_id.clone().filter(|_| !clean), bot.model.clone()),
        };
        if handoff {
            session = None; // a session id never moves to a new session, nor between harnesses (start_task)
        }
        for attempt in 0..2 {
            // Another run still works in this session: go on in a copy of it.
            let used = session.as_ref().filter(|_| dir.is_none()).and_then(|s| self.in_use(msg.id, s));
            let fork_to = used.map(|_| adapters::new_uuid());
            let base = match (used, &session) {
                _ if dir.is_some() => None,
                (Some(base), _) => base,
                (None, Some(s)) => self.db.session_cost(s),
                (None, None) => Some(0.0),
            };
            let copied = fork_to.as_ref().and_then(|_| self.db.prompt_seen(session.as_ref()?));
            self.with_run(msg.id, |r| (r.session, r.base) = if fork_to.is_some() { (None, Some(0.0)) } else { (session.clone(), base) });
            let mut env = HashMap::from([
                ("BOT_ID".to_string(), bot.id.clone()),
                ("BOT_RUN".to_string(), msg.id.to_string()),
                ("BOT_API".to_string(), self.cfg.api_url.clone()),
                ("BOT_TOKEN".to_string(), self.cfg.bot_token.clone()),
                ("BOT_RUN_KEY".to_string(), self.with_run(msg.id, |r| r.key.clone())),
            ]);
            if night {
                env.insert("GIT_ALLOW_PROTOCOL".into(), "none".into()); // no push, fetch or clone, whatever the remote
            }
            if bot.primary {
                env.insert("PRIMARY_BOT_TOKEN".into(), self.cfg.primary_token.clone());
            }
            let path = std::env::var("PATH").unwrap_or_default();
            // The shims (agent-browser, agent-desktop) first: they ask for the screen, then run the real tool.
            let shims = self.screens.as_ref().map(|_| format!("{}:", self.shims_dir().display())).unwrap_or_default();
            env.insert("PATH".into(), format!("{shims}{}:{path}", self.cfg.bin_dir.display()));
            if dir.is_some() {
                env.insert("TMPDIR".into(), self.run_tmp(msg.id).display().to_string());
            }
            env.extend(screen::no_bus());
            // The screen starts when a command first needs it (`botctl screen`), not with the run.
            let screen = self.screens.is_some() && self.with_run(msg.id, |r| r.screen);
            if screen {
                env.extend(screen::bot_env(&bot.id, &self.bot_dir(&bot.id)));
                env.insert("BOT_SCREEN_KEY".into(), self.with_run(msg.id, |r| r.key.clone()));
            } else if dir.is_some() || self.screens.is_some() {
                env.extend(screen::own_browser(msg.id, &self.run_tmp(msg.id)));
            }
            let profile = if settings::get(&self.db, "context_profiles") == 1 { bot.profile.as_deref().and_then(profile::get) } else { None };
            let sys = self.system_prompt(&bot, dir, screen, &profile);
            // A resumed session of a harness that fixed its prompt at the start hears what changed, once, before the message.
            let mut to_record = None::<Seen>;
            let (resumes_with_system, in_message) = adapters::get(&bot.harness).map_or((true, false), |a| (a.applies_system_on_resume(), a.instructions_in_message()));
            let mut system = sys.full.clone();
            let mut prompt_now = prompt.clone();
            let new_in_message = in_message && session.is_none();
            if new_in_message {
                prompt_now = format!("{}{prompt}", sys.as_message());
                system.clear();
            }
            if settings::get(&self.db, "prompt_updates") == 1 {
                let at = now();
                match &session {
                    None => to_record = Some(sys.seen(at)),
                    Some(sid) if !resumes_with_system => {
                        let today = Local::now().date_naive();
                        let same_day = |ms: i64| DateTime::from_timestamp_millis(ms).map(|d| d.with_timezone(&Local).date_naive()) == Some(today);
                        let seen = self.db.prompt_seen(sid);
                        // A session of this kind with no record began before its instructions went in the message: they would beat an update.
                        if let Some(u) = sys.update(seen.as_ref(), at, same_day).filter(|_| seen.is_some() || !in_message) {
                            prompt_now = format!("{}\n\n{prompt}", u.text);
                            to_record = Some(u.seen);
                        }
                    }
                    Some(_) => {}
                }
            }
            let (system_chars, update_chars) = (
                if session.is_some() && !resumes_with_system { 0 } else { sys.full.chars().count() },
                if new_in_message { 0 } else { prompt_now.chars().count() - prompt.chars().count() },
            );
            let input = RunInput {
                prompt: prompt_now,
                system,
                session_id: session.clone(),
                fork_to: fork_to.clone(),
                cwd: dir.unwrap_or(&self.cfg.workspace).to_path_buf(),
                model: model.clone(),
                effort: effort.clone(),
                profile,
                connectors: bot.connectors,
                env,
                compact_at: Some(settings::get(&self.db, "compact_tokens")).filter(|n| *n > 0),
                state_dir: self.bot_dir(&bot.id),
                notes: None,
                talk: None,
                watch: settings::get(&self.db, "guard_mode") > 0,
            };
            if attempt == 0 && native && session.is_some() {
                let seen = (settings::get(&self.db, "prompt_updates") == 1).then(|| sys.seen(now()));
                self.compact(&bot, msg, &input, prev_task, seen, abort.clone()).await;
            }

            let input = RunInput { notes: self.with_run(msg.id, Run::open_inbox), ..input };
            let mut errors: Vec<String> = Vec::new();
            let (mut replies, mut acted) = (0, 0);
            let mut full = None::<i64>; // when the plan's windows that refuse work open again, in seconds
            let (started, mut heard, mut used, mut cost) = (std::time::Instant::now(), false, [0u64; 3], None::<f64>);
            let (mut detail, mut saw_usage, new_session) = (None::<Box<UsageDetail>>, false, session.is_none());
            let id = bot.id.clone();
            // What a routine that may be silent says waits for its end: only then is it known whether it said something.
            let (mut held, mut unsaid) = (Vec::<String>::new(), String::new());
            let mut got_session = false;
            adapters::run(adapters::get(&bot.harness).unwrap(), input, abort.clone(), |e| { heard = true; match e {
                AgentEvent::Session(s) => {
                    if save_session(Some(s.clone())) {
                        told.drain(..).for_each(|id| self.db.del_kv(&format!("aside:{id}")));
                    }
                    if let Some(seen) = &copied {
                        self.db.set_prompt_seen(&s, seen); // the copy knows what the session it comes from was told
                    }
                    session = Some(s);
                    got_session = true;
                }
                AgentEvent::Parked => {
                    self.with_run(msg.id, |r| (r.parked, r.status) = (true, PARKED.into()));
                    if dir.is_some() {
                        self.push_task(msg.id);
                    } else if !self.live(msg.id, json!({ "type": "status", "botId": id, "working": true, "status": PARKED })) {
                        self.push_bot(&id);
                    }
                }
                AgentEvent::NoteRead(uuid) => self.note_read(msg.id, &uuid),
                AgentEvent::Answered { stuck } => self.with_run(msg.id, |r| {
                    // Decided under the state lock, like a note's arrival: one that got in is waited for, the next is refused.
                    if let Some(i) = r.inbox.as_mut().filter(|i| stuck || i.unread.is_empty()) {
                        (i.tx, i.closed) = (None, true);
                    }
                }),
                // Claude Code records the prompt of the compacting run as the session's new first instructions.
                AgentEvent::Compacted => {
                    if let (Some(sid), true) = (&session, settings::get(&self.db, "prompt_updates") == 1) {
                        self.db.set_prompt_seen(sid, &sys.seen(now()));
                        to_record = None;
                    }
                }
                AgentEvent::TextDelta(t) if quiet => unsaid.push_str(&t),
                AgentEvent::TextDelta(t) => {
                    let at = now();
                    let out = self.with_run(msg.id, |r| {
                        r.draft.push_str(&t);
                        match dir {
                            None => Some(r.draft.clone()),
                            Some(_) if at - r.draft_sent_at >= DRAFT_EVERY => {
                                (r.draft_sent_at, r.draft_shown) = (at, true);
                                Some(tail(&r.draft, DRAFT_TAIL))
                            }
                            Some(_) => None,
                        }
                    });
                    match (out, dir) {
                        (Some(text), None) => {
                            self.live(msg.id, json!({ "type": "draft", "botId": id, "text": text }));
                        }
                        (Some(text), Some(_)) => self.send(json!({ "type": "taskDraft", "id": msg.id, "bot": id, "text": text })),
                        _ => {}
                    }
                }
                AgentEvent::Text(t) => {
                    self.with_run(msg.id, |r| {
                        r.draft.clear();
                        r.told = true;
                    });
                    if dir.is_some() {
                        self.clear_task_draft(msg.id, &id);
                    }
                    replies += 1;
                    if quiet {
                        unsaid.clear();
                        held.push(t);
                    } else {
                        self.say(&id, msg.id, &t, false);
                    }
                    if dir.is_some() {
                        self.with_run(msg.id, |r| r.active_at = now());
                        self.push_task(msg.id);
                    }
                }
                AgentEvent::Tool { name, detail, does, act } => {
                    if let Some(act) = act {
                        crate::guard::keep(self, act, &id, &bot.harness, msg.id);
                    }
                    acted += 1;
                    self.tool_use(msg.id, &id, dir.is_some(), Some(does));
                    let status = tool_label(&name, &detail);
                    self.with_run(msg.id, |r| (r.status, r.active_at, r.told) = (status.clone(), now(), true));
                    if dir.is_some() {
                        self.push_task(msg.id);
                    } else if !self.live(msg.id, json!({ "type": "status", "botId": id, "working": true, "status": status })) {
                        self.push_bot(&id);
                    }
                }
                AgentEvent::Retrying(r) => {
                    let at = r.as_ref().and_then(|r| r.wait_ms).map(|ms| now().saturating_add_unsigned(ms));
                    let status = r.map_or("Thinking".into(), |r| retry_label(&r));
                    self.with_run(msg.id, |r| (r.status, r.retry_at, r.parked) = (status.clone(), at, false));
                    if dir.is_some() {
                        self.push_task(msg.id);
                    } else if !self.live(msg.id, json!({ "type": "status", "botId": id, "working": true, "status": status, "retryAt": at })) {
                        self.push_bot(&id);
                    }
                }
                AgentEvent::ToolDone => self.tool_use(msg.id, &id, dir.is_some(), None),
                AgentEvent::Activity => acted += 1,
                AgentEvent::Error(m) if !errors.contains(&m) => errors.push(m), // Codex says it twice
                AgentEvent::Error(_) => {}
                AgentEvent::Recovered => errors.clear(),
                // Not activity: tokens alone change nothing (P1 M1).
                AgentEvent::Usage { input, output, cached, cost_usd } => {
                    used = [used[0] + input, used[1] + output, used[2] + cached];
                    cost = cost_usd.map(|c| c + cost.unwrap_or(0.0)).or(cost);
                    saw_usage = true;
                }
                AgentEvent::Detail(d) => detail = Some(d),
                AgentEvent::RateLimit { window, utilization, resets_at, status, extra } => {
                    if extra {
                        full = None; // paid credits: a limit now is a passing one
                    } else if status == "rejected" && ["five_hour", "seven_day"].contains(&window.as_str()) {
                        full = full.max(Some(resets_at));
                    }
                    self.db.add_rate_limit(&bot.harness, &window, utilization, resets_at, &status, now());
                }
            }})
            .await;
            // The session has what this run told it only if the model answered: a limit or an API error comes as a first reply too.
            if let (true, true, Some(seen), Some(sid)) = (got_session, errors.is_empty(), to_record.take(), &session) {
                self.db.set_prompt_seen(sid, &seen);
            }
            // Whether the harness lost its session (e.g. its files were wiped): see below.
            let lost = errors.iter().any(|m| {
                let m = m.to_lowercase();
                m.contains("no conversation found")
                    || ((m.contains("session") || m.contains("conversation"))
                        && (m.contains("not found") || m.contains("no such") || m.contains("does not exist")))
            });
            // One row per run, chats included; a run stopped before it began has none.
            if heard {
                let ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
                let end = match (*abort.borrow(), errors.is_empty()) {
                    (Some(why), _) => why,
                    (None, false) if lost => "lost_session",
                    (None, false) if limit_hit(&errors) => "limit",
                    (None, false) => "error",
                    (None, true) => "done",
                };
                let status = match &detail {
                    Some(d) if d.complete => "complete",
                    Some(_) => "partial",
                    None if saw_usage => "complete",
                    None => "none",
                };
                self.db.add_usage(&UsageRun {
                    bot_id: &id, task_id: dir.map(|_| msg.id), msg_id: msg.id, harness: &bot.harness, model: model.as_deref(), effort: effort.as_deref(),
                    tokens: used, ms, attempt: attempt as i64, end, status, cost_usd: cost, session_id: fork_to.as_deref().or(session.as_deref()), session_new: new_session,
                    copy_of: fork_to.as_ref().map(|_| base), detail: detail.as_deref(), keep_turns: settings::get(&self.db, "usage_turn_days") > 0, system_chars, update_chars,
                });
                self.check_budget(&bot);
            }
            // The stream may have ended without a final block: keep what was streamed.
            let draft = self.with_run(msg.id, |r| std::mem::take(&mut r.draft));
            if dir.is_some() {
                self.clear_task_draft(msg.id, &id);
            }
            if !unsaid.trim().is_empty() {
                replies += 1;
                held.push(unsaid);
            }
            if !draft.trim().is_empty() {
                replies += 1;
                self.say(&id, msg.id, &draft, false);
            }

            // A lost session starts fresh once, but only if only plain text came, no event of any other kind (D5) and the harness is not at its limit (the pause comes first).
            if lost && may_repeat && session.is_some() && replies == 0 && acted == 0 && attempt == 0 && !resume && !limit_hit(&errors) {
                save_session(None);
                session = None;
                continue;
            }

            // Copied out: held, it would block a stop, which holds the state that `fail` needs.
            let why = *abort.borrow();
            match spoken(&held, why.is_none() && errors.is_empty()) {
                Some(texts) => texts.iter().for_each(|t| self.say(&id, msg.id, t, false)),
                None => return (SILENT, None),
            }
            return match why {
                Some("shutdown") => ("interrupted", None),
                Some("deleted") => ("failed", Some(DELETED.into())),
                Some("stopped") => self.fail(&id, msg.id, "cancelled", "Stopped.".into()),
                Some(NOTE) => ("cancelled", Some("Stopped to go on with a note from the user.".into())),
                Some("timeout") => {
                    let mins = timeout.as_secs() / 60;
                    self.fail(&id, msg.id, "failed", format!("I hit the {mins} minute limit for one task and stopped."))
                }
                _ if !errors.is_empty() => {
                    if limit_hit(&errors) {
                        self.pause(&bot.harness, resume_at(&errors, full, Local::now(), self.cfg.quota_pause));
                        let again = |resume| may_repeat && dir.is_some() && self.requeue_unless_stopped(&abort, msg.id, resume);
                        // Only plain text came, so running the task again repeats nothing.
                        let idle = replies == 0 && acted == 0;
                        if idle && again(false) {
                            return ("queued", None);
                        }
                        // Stopped since `why` was read: nothing goes on, here or elsewhere.
                        let why = *abort.borrow(); // a copy: fail() waits for the state, so the lock must not be held
                        match why {
                            Some("stopped") => return self.fail(&id, msg.id, "cancelled", "Stopped.".into()),
                            Some("deleted") => return ("failed", Some(DELETED.into())),
                            _ => {}
                        }
                        if let Some(line) = dir.and_then(|_| self.go_on_elsewhere(&bot, msg.id)) {
                            errors.push(line);
                        } else if !idle && !night && !lost && session.is_some() && again(true) {
                            return ("queued", None); // its session knows what it did: it goes on from there
                        }
                    }
                    self.fail(&id, msg.id, "failed", errors.join("\n\n"))
                }
                _ => {
                    if replies == 0 {
                        self.say(&id, msg.id, "Done.", false);
                    }
                    ("done", None)
                }
            };
        }
        unreachable!("the second attempt always returns")
    }

    /// Router v2 `context.compact = "native"`: Claude Code's own /compact on the session, by the chain's last model, before the
    /// task resumes it. Once per task: a retry or a restart doesn't repeat it. A failed one leaves the session as it was.
    async fn compact(&self, bot: &Bot, msg: &Message, input: &RunInput, prev: Option<i64>, seen: Option<Seen>, abort: watch::Receiver<AbortReason>) {
        let key = format!("router_compact:{}", msg.id);
        if self.db.kv(&key).is_some() {
            return;
        }
        self.db.set_kv(&key, now());
        let (model, effort, _) = prev.and_then(|id| self.db.last_run(id)).unwrap_or_default();
        let run = RunInput {
            prompt: "/compact".into(), system: input.system.clone(), session_id: input.session_id.clone(), fork_to: None, cwd: input.cwd.clone(),
            model: model.or(input.model.clone()), effort: effort.or(input.effort.clone()), profile: None, connectors: input.connectors, env: input.env.clone(), compact_at: input.compact_at, state_dir: input.state_dir.clone(), notes: None, talk: None, watch: false,
        };
        let (model, effort) = (run.model.clone(), run.effort.clone());
        let (started, mut used, mut cost, mut detail, mut failed, mut compacted, mut heard) = (std::time::Instant::now(), [0u64; 3], None::<f64>, None::<Box<UsageDetail>>, false, false, false);
        adapters::run(adapters::get(&bot.harness).unwrap(), run, abort, |e| { heard = true; match e {
            AgentEvent::Compacted => compacted = true,
            AgentEvent::Usage { input, output, cached, cost_usd } => {
                used = [used[0] + input, used[1] + output, used[2] + cached];
                cost = cost_usd.map(|c| c + cost.unwrap_or(0.0)).or(cost);
            }
            AgentEvent::Detail(d) => detail = Some(d),
            AgentEvent::Error(_) => failed = true,
            AgentEvent::Recovered => failed = false,
            _ => {}
        }})
        .await;
        if let (true, Some(seen), Some(sid)) = (compacted, seen, &input.session_id) {
            self.db.set_prompt_seen(sid, &seen); // Claude Code records the compacting run's prompt as the session's new one
        }
        if heard {
            let ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            self.db.add_usage(&UsageRun {
                bot_id: &bot.id, task_id: Some(msg.id), msg_id: msg.id, harness: &bot.harness, model: model.as_deref(), effort: effort.as_deref(), tokens: used, ms,
                end: if failed { "error" } else { "done" }, status: if detail.as_ref().is_some_and(|d| d.complete) || detail.is_none() && used != [0; 3] { "complete" } else { "partial" },
                cost_usd: cost, session_id: input.session_id.as_deref(), detail: detail.as_deref(), keep_turns: settings::get(&self.db, "usage_turn_days") > 0, ..Default::default()
            });
        }
    }

    // Meetings (meeting.rs)

    /// Starts a meeting, if nothing is in the way: `save` stores it and gives its id. Its first Bot gets its place at once, by the
    /// rules of a task, but it never waits in the queue. `auto`: see `Meeting`. An error is a status and why.
    pub fn open_meeting(self: &Arc<Self>, bot: &Bot, turns: usize, auto: Option<&'static str>, save: impl FnOnce() -> rusqlite::Result<i64>) -> Result<i64, (u16, String)> {
        let primary = self.db.bots().into_iter().find(|b| b.primary).map(|b| b.id).unwrap_or_default();
        let no = |why: String| Err((409, why));
        let id = {
            let mut st = self.state();
            if self.closing.load(Ordering::SeqCst) {
                return no("SuperBot is restarting".into());
            }
            if self.halted() {
                return no("Everything is stopped: turn it off in Settings".into());
            }
            if st.meeting.is_some() {
                return no("Another meeting is going on".into());
            }
            if let Some(at) = st.paused.get(&bot.harness).filter(|until| **until > now()).and_then(|ms| DateTime::from_timestamp_millis(*ms)) {
                return no(format!("{} is at its usage limit until {}", bot.harness, at.with_timezone(&Local).format("%b %-d, %H:%M")));
            }
            let mut worker = seat(bot, 0);
            if !st.admits(&worker, &primary, &self.cfg.limits) {
                return no("Every place for tasks is taken: try again when one ends".into());
            }
            if let Some(why) = self.cfg.load.refusal(&st.work()) {
                self.cfg.load.publish(&st.work());
                return no(format!("The machine has no room for it now ({why})"));
            }
            let id = match save() {
                Ok(id) => id,
                Err(e) => {
                    self.cfg.load.publish(&st.work());
                    return Err((500, format!("Couldn't save: {e}")));
                }
            };
            worker.run.message = -id;
            st.workers.insert(-id, worker);
            let m = Meeting { id, speaking: bot.id.clone(), turn: 1, turns, stop: None, auto };
            self.cfg.load.publish(&st.work());
            self.send(meeting_event("running", &m));
            st.meeting = Some(m);
            id
        };
        self.push_bot(&bot.id);
        Ok(id)
    }

    /// The place of the meeting `id` goes to who speaks next, in one step: between two turns it never looks over. A stop comes either
    /// before, and then nobody starts, or after, and then it finds the new run.
    pub fn take_seat(&self, id: i64, bot: &Bot, turn: usize) -> Seat {
        let (before, abort) = {
            let mut st = self.state();
            if self.closing.load(Ordering::SeqCst) {
                return Seat::Closing;
            }
            let Some(m) = st.meeting.as_mut().filter(|m| m.id == id) else { return Seat::Stopped };
            let minutes = turn > m.turns;
            if m.stop.is_some_and(|keep| !(keep && minutes)) {
                return Seat::Stopped;
            }
            if self.db.bot(&bot.id).is_none() {
                return Seat::Gone;
            }
            (m.turn, m.speaking) = (turn, if minutes { MINUTES.into() } else { bot.id.clone() });
            let now = m.clone();
            let worker = seat(bot, -id);
            let abort = worker.run.abort.clone();
            let before = st.workers.insert(-id, worker).map(|w| w.bot);
            st.used.remove(&-id);
            self.send(meeting_event("running", &now));
            (before, abort)
        };
        for b in before.iter().filter(|b| **b != bot.id).chain([&bot.id]) {
            self.push_bot(b);
        }
        Seat::Taken(abort)
    }

    /// The meeting is over, and its place free. `close` saves how it ended, knowing what the user asked for, and names the state:
    /// under the state lock, so a stop is either heard or refused. None: the server is stopping, and the next start closes it.
    pub fn leave_seat(self: &Arc<Self>, id: i64, close: impl FnOnce(Option<bool>) -> Option<&'static str>) {
        let bot = {
            let mut st = self.state();
            let Some(m) = st.meeting.take_if(|m| m.id == id) else { return };
            if let Some(state) = close(m.stop) {
                self.send(meeting_event(state, &m));
            }
            let bot = st.workers.remove(&-id).map(|w| w.bot);
            self.cfg.load.publish(&st.work());
            bot
        };
        if let Some(bot) = bot {
            self.push_bot(&bot);
        }
        self.schedule(); // it made room
    }

    /// Stops the meeting at work. `minutes`: write them from what was said. The first choice stays, but for a stop without them.
    /// False: it isn't at work.
    pub fn stop_meeting(&self, id: i64, minutes: bool) -> bool {
        let mut st = self.state();
        let Some(m) = st.meeting.as_mut().filter(|m| m.id == id) else { return false };
        if minutes && (m.stop.is_some() || m.speaking == MINUTES) {
            return true;
        }
        m.stop = Some(minutes);
        if let Some(w) = st.workers.get(&-id) {
            w.run.stop("stopped");
        }
        true
    }

    pub fn meeting(&self) -> Option<Meeting> {
        self.state().meeting.clone()
    }

    /// One turn of a meeting, on the harness of `bot`: only words, with no tools and no token in its environment (ADR 0035).
    pub async fn talk(self: &Arc<Self>, bot: &Bot, id: i64, system: String, prompt: String, max_out: u64, abort: watch::Sender<AbortReason>) -> Said {
        let failed = |why: String| Said { error: Some(why), ..Said::default() };
        let Some(adapter) = adapters::get(&bot.harness).filter(|a| a.talks()) else {
            return failed(format!("{} can't turn its tools off", bot.harness));
        };
        let dir = self.run_tmp(-id);
        if let Err(e) = std::fs::create_dir_all(&dir) {
            return failed(format!("Can't create its folder: {e}"));
        }
        let effort = Some("medium".to_string()); // whatever the Bot's own: thinking counts in the output
        let input = RunInput {
            prompt, system, session_id: None, fork_to: None, cwd: dir.clone(), model: bot.model.clone(), effort: effort.clone(), profile: None, connectors: false,
            env: HashMap::from([("BOT_ID".into(), bot.id.clone()), ("BOT_RUN".into(), (-id).to_string())]),
            compact_at: None, state_dir: self.bot_dir(&bot.id), notes: None, talk: Some(max_out), watch: false,
        };
        // The first reason stays.
        let stop = |abort: &watch::Sender<AbortReason>, why| { abort.send_if_modified(|r| r.is_none() && r.replace(why).is_none()); };
        let limit = TURN_TIMEOUT.min(self.cfg.run_timeout);
        let timer = tokio::spawn({
            let abort = abort.clone();
            async move {
                tokio::time::sleep(limit).await;
                stop(&abort, "timeout");
            }
        });
        let (started, mut heard, mut used, mut cost, mut detail) = (std::time::Instant::now(), false, [0u64; 3], None::<f64>, None::<Box<UsageDetail>>);
        let (mut texts, mut errors, mut tool, mut full) = (Vec::new(), Vec::<String>::new(), String::new(), None::<i64>);
        adapters::run(adapter, input, abort.subscribe(), |e| { heard = true; match e {
            AgentEvent::Tool { name, .. } => {
                if abort.borrow().is_none() {
                    tool = name;
                }
                stop(&abort, "tool");
            }
            AgentEvent::Text(t) if abort.borrow().is_none() => texts.push(t),
            AgentEvent::Error(m) if m == adapters::TOO_LONG => stop(&abort, "too_long"),
            AgentEvent::Error(m) if !errors.contains(&m) => errors.push(m), // Claude Code says it twice
            AgentEvent::Recovered => errors.clear(),
            AgentEvent::Usage { input, output, cached, cost_usd } => {
                used = [used[0] + input, used[1] + output, used[2] + cached];
                cost = cost_usd.map(|c| c + cost.unwrap_or(0.0)).or(cost);
            }
            AgentEvent::Detail(d) => detail = Some(d),
            AgentEvent::RateLimit { window, utilization, resets_at, status, extra } => {
                if extra {
                    full = None;
                } else if status == "rejected" && ["five_hour", "seven_day"].contains(&window.as_str()) {
                    full = full.max(Some(resets_at));
                }
                self.db.add_rate_limit(&bot.harness, &window, utilization, resets_at, &status, now());
            }
            _ => {}
        }})
        .await;
        timer.abort();
        clean_tmp(&dir, -id).await;
        let why = *abort.borrow();
        let limited = why.is_none() && limit_hit(&errors);
        let complete = detail.as_ref().is_some_and(|d| d.complete);
        if heard {
            self.db.add_usage(&UsageRun {
                bot_id: &bot.id, msg_id: -id, harness: &bot.harness, model: bot.model.as_deref(), effort: effort.as_deref(), tokens: used,
                ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
                end: why.unwrap_or(if limited { "limit" } else if errors.is_empty() { "done" } else { "error" }),
                status: if complete { "complete" } else if detail.is_some() { "partial" } else { "none" },
                cost_usd: cost, session_id: Some(&adapters::new_uuid()), session_new: true, detail: detail.as_deref(),
                keep_turns: settings::get(&self.db, "usage_turn_days") > 0, ..Default::default()
            });
            self.check_budget(bot);
        }
        // A run that was killed may have reported a part only, or an earlier answer.
        let said = Said { tokens: (complete && why.is_none()).then_some(used[0] + used[1]), cost_usd: cost, ..Said::default() };
        let text = texts.join("\n\n").trim().to_string();
        match why {
            // With what the harness said, if anything: one that dies before its start tells here why.
            Some("tool") => Said { fatal: Some([format!("It must only talk, but the server saw {tool}")].into_iter().chain(errors).collect::<Vec<_>>().join(": ")), ..said },
            Some("stopped" | "shutdown") => Said { stopped: true, ..said },
            Some("deleted") => Said { error: Some(DELETED.into()), ..said },
            Some("timeout") => Said { error: Some(format!("It took longer than {} seconds", limit.as_secs())), ..said },
            Some("too_long") if !text.is_empty() => Said { text, cut: true, ..said },
            Some(_) => Said { error: Some(adapters::TOO_LONG.into()), ..said },
            None if limited => {
                self.pause(&bot.harness, resume_at(&errors, full, Local::now(), self.cfg.quota_pause));
                Said { fatal: Some(errors.join("\n")), ..said }
            }
            None if !errors.is_empty() => Said { error: Some(errors.join("\n")), ..said },
            None if text.is_empty() => Said { error: Some("It said nothing".into()), ..said },
            None => Said { text, ..said },
        }
    }

    /// The handoff block of a continue that starts a new session (router v2, §4.7): the chain's earlier attempts, and git.
    async fn context_handoff(&self, t: &Task) -> String {
        let preserve = match router::load(&self.db) {
            Ok(Any::V2(p)) => p.context.preserve.clone(),
            _ => return String::new(),
        };
        let root = self.db.chain_root(t.id);
        let first = self.db.task(root);
        let root_text = self.db.message(root).map(|m| m.text).unwrap_or_default();
        let attempts = self.db.chain_attempts(root, t.id);
        let signals = self.db.chain_signal_details(root);
        let dir = t.dir.clone();
        let git = match dir {
            Some(d) => tokio::task::spawn_blocking(move || git_info(Path::new(&d))).await.ok().flatten(),
            None => None,
        };
        let first = first.as_ref();
        let h = router::handoff::HandoffInput {
            title: first.and_then(|f| f.title.as_deref()), kind: first.and_then(|f| f.kind.as_deref()), project: first.and_then(|f| f.project.as_deref()),
            root_text: &root_text, attempts: &attempts, signals: &signals, git: git.as_ref(),
        };
        format!("{}\n", router::handoff::build(&h, &preserve, &crate::random_hex(8)))
    }

    /// The harness is at its limit: its tasks wait until `until`, then start again on their own.
    fn pause(self: &Arc<Self>, harness: &str, until: i64) {
        // Never shorter than the pause already on: a later error may name no time, and the guess would cut a long one.
        let until = self.state().paused.get(harness).map_or(until, |&on| on.max(until));
        self.state().paused.insert(harness.to_string(), until);
        self.db.set_kv(&format!("pause:{harness}"), until); // a restart takes it back up, see `recover`
        self.send(json!({ "type": "harness_paused", "harness": harness, "until": until }));
        let app = self.clone();
        let harness = harness.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis((until - now()).max(0) as u64)).await;
            let ended = {
                let mut st = app.state();
                let ended = st.paused.get(&harness) == Some(&until); // a later pause has its own timer
                if ended {
                    st.paused.remove(&harness);
                    app.db.del_kv(&format!("pause:{harness}"));
                }
                ended
            };
            if ended {
                app.send(json!({ "type": "harness_paused", "harness": harness, "until": null }));
                app.schedule();
            }
        });
    }

    /// Harnesses at their limit, and until when.
    pub fn paused(&self) -> HashMap<String, i64> {
        self.state().paused.clone()
    }

    fn fail(&self, bot_id: &str, message: i64, status: &'static str, why: String) -> End {
        self.say(bot_id, message, &why, true);
        (status, Some(why))
    }

    /// What a step of a line has to know, next to its text.
    fn line_rules(&self, t: &Task) -> String {
        let botctl = self.cfg.bin_dir.join("botctl").display().to_string();
        match self.db.reviewer(t.id) {
            _ if t.line.is_none() => String::new(),
            _ if t.review => format!(
                " This is a review: change nothing. Judge it yourself: what the author says of its quality isn't a verdict. Before you finish, run {botctl} verdict <code> \"<one line>\", with the code: \
                approved (it can go on as it is), minor (only small fixes are left: the author makes them and nobody reviews them), \
                changes (it needs work, then another review), or blocked (the design or the request is wrong: someone has to decide). Without a verdict nothing goes on. Your reply says what to fix, and where."
            ),
            Some(name) => format!(" A review by {name} follows: finish only when it's ready for one. If you need a decision first, run {botctl} verdict blocked \"<why, in one line>\" and finish."),
            None => String::new(),
        }
    }

    /// Tells the asker what this result is about: their question, and the request it serves.
    fn result_header(&self, msg: &Message, from: &str) -> String {
        if msg.from_bot.is_none() {
            return "(Outcome of the meeting you opened for the user. Tell the user what matters. It's advice from Bots that opened no file: check what they say nobody checked, and it \
                isn't an approval of anything. Don't open another one from here.)".into();
        }
        let Some(mut task) = msg.reply_to.and_then(|id| self.db.task(id)) else {
            return format!("(Reply from {from} to what you asked earlier. Tell the user what matters.)");
        };
        // Of a line they know only the first text: the others are the server's.
        let line = task.line.map(|l| format!(" {}", self.db.line_text(l, None))).unwrap_or_default();
        if let Some(first) = task.line.and_then(|l| self.db.task(l)) {
            task.text = first.text;
        }
        let quote = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(300).collect::<String>();
        let asked = task.text.map(|t| format!(" You asked: \"{}\".", quote(&t))).unwrap_or_default();
        let partial = if task.status != "done" && task.started_at.is_some() { " Part of it may already be done: check the real state before asking again." } else { "" };
        let request = self.db.request(task.origin_id).map(|m| format!(" It belongs to this request: \"{}\".", quote(&m.text)));
        let capped = self.db.route(task.id).and_then(|r| Some(format!(" Routed to {}: {}.", r.model, router::cap_text(&r.cap?))));
        format!(
            "(Result of task #{} from {from}: {}.{line}{}{partial}{asked}{} Tell the user what matters, or delegate the next step.)",
            task.id,
            task.status,
            capped.unwrap_or_default(),
            request.unwrap_or_default()
        )
    }

    /// Did the prompt of this run list the thread?
    pub fn was_offered(&self, run: i64, thread: i64) -> bool {
        self.with_run(run, |r| r.offered.contains(&thread))
    }

    /// Does another run of a conversation work in this session? Then what the session had cost when that one began, if known.
    fn in_use(&self, run: i64, session: &str) -> Option<Option<f64>> {
        self.state().chats.values().flat_map(Chat::runs).find(|r| r.message != run && r.session.as_deref() == Some(session)).map(|r| r.base)
    }

    fn with_run<T: Default>(&self, message: i64, f: impl FnOnce(&mut Run) -> T) -> T {
        self.state().run(message).map(f).unwrap_or_default()
    }

    /// A run began to use a tool for `does`, or one ended (None): with none left it is thinking again. Codex may tell only the end.
    /// Pages are told when the word changes, and get nothing but the word: every one of them hears it.
    fn tool_use(&self, id: i64, bot: &str, task: bool, does: Option<&'static str>) {
        let mut st = self.state();
        let Some(r) = st.run(id) else { return };
        r.tools = if does.is_some() { r.tools + 1 } else { r.tools.saturating_sub(1) };
        let now_does = does.unwrap_or(if r.tools == 0 { "thinking" } else { r.does });
        if now_does != r.does {
            (r.does, r.does_since) = (now_does, now());
            let since = r.does_since;
            self.send(json!({ "type": "activity", "bot": bot, "run": id, "task": task, "does": now_does, "since": since }));
            drop(st);
            self.db.add_activity(id, bot, now_does, since);
        }
    }

    /// Queues a task. If the same one is still open, its outcome goes where it was going:
    /// then the second value says where, and `waiter` is dropped.
    fn add_task(self: &Arc<Self>, from: &Bot, caller: Caller, to: &Bot, text: &str, o: &Options, waiter: Option<oneshot::Sender<String>>) -> Result<(i64, Option<String>), String> {
        if caller.worker && caller.run.and_then(|id| self.db.task(id)).is_some_and(|t| t.night.is_some()) {
            return Err("This is night work: it can't give work to other Bots. Finish with what you have.".into());
        }
        // Held until the waiter is in, so the task can't end in between. See `finish_task`.
        let mut waiters = self.waiters();
        let (msg, new) = {
            // The asking task can't end before this one is stored, so it finds it when it does.
            let mut st = self.state();
            if caller.worker {
                let me = caller.run.and_then(|id| st.workers.get_mut(&id)).ok_or("This run has already ended")?;
                if let Some(answer) = me.answers.remove(&(to.id.clone(), text.to_string())) {
                    return Ok((0, Some(answer)));
                }
            }
            self.db.add_task(&to.id, &from.id, text, caller.run, &self.task_dirs(), o).map_err(|e| e.to_string())?
        };
        if !new {
            let already = format!("Task #{} is already with {}.", msg.id, to.name);
            match waiters.get(&msg.id) {
                Some(tx) if !tx.is_closed() => {
                    let late = if caller.worker { "" } else { " It comes as a new message only if that command stops waiting." };
                    return Ok((msg.id, Some(format!("{already} Another command is waiting for it and will print the result.{late}"))));
                }
                Some(_) if waiter.is_some() => {} // that client hung up with no promise made: take its place
                _ => {
                    waiters.remove(&msg.id); // from here on a message is promised
                    return Ok((msg.id, Some(format!("{already} {ARRIVES}"))));
                }
            }
        }
        if let Some(tx) = waiter {
            waiters.insert(msg.id, tx);
        }
        drop(waiters);
        if new {
            self.push_task(msg.id);
            self.push_message(&msg);
            if self.db.joined_since(msg.thread, msg.created_at) {
                self.push_projects();
            }
            self.schedule();
        }
        Ok((msg.id, None))
    }

    /// Hands a task to another Bot without waiting. Returns what to tell the asker.
    pub fn delegate(self: &Arc<Self>, from: &Bot, caller: Caller, to: &Bot, text: &str, o: Options) -> Result<String, String> {
        let mut o = self.check(from, caller, to, o)?;
        o.meet = crate::meeting::matters(&o, &crate::db::title(o.title.as_deref().unwrap_or(text)), &from.name, self.cfg.run_timeout.as_secs() as i64 / 60);
        let first = |t: Option<&Task>| match t.is_some_and(|t| t.meet.is_some()) {
            true => format!(" A meeting about how to do it may come first; it starts within {} minutes anyway.", settings::get(&self.db, "meeting_wait")),
            false => String::new(),
        };
        if let Some(reviewer) = o.review.as_deref().and_then(|id| self.db.bot(id)) {
            let (made, new) = self.db.add_steps(&to.id, &from.id, text, caller.run, &self.task_dirs(), &o, Some(&reviewer.id), None).map_err(|e| e.to_string())?;
            let [work, review] = [&made[0], &made[1]].map(|m| m.id);
            if new {
                self.push_steps(&made);
                self.schedule();
            }
            let task = self.db.task(work);
            let (already, first, dir) = (if new { "" } else { "already " }, first(task.as_ref().filter(|_| new)), task.and_then(|t| t.dir).unwrap_or_default());
            return Ok(format!("Task #{work} is {already}with {}, in {dir}.{first} Its review, task #{review}, is with {}. Fixes and more reviews start by themselves: you get one message, at the end. {ARRIVES}", to.name, reviewer.name));
        }
        let (id, joined) = self.add_task(from, caller, to, text, &o, None)?;
        let task = self.db.task(id).ok_or("The task is gone")?;
        let queued = match task.after_id {
            _ if task.status != "queued" => String::new(),
            Some(after) if self.db.task(after).is_some_and(|t| t.status != "done") => format!(" It starts when task #{after} is done."),
            _ if task.meet.is_some() => String::new(),
            _ => " It's queued until there's room.".into(),
        } + &first(Some(&task).filter(|t| t.status == "queued"));
        let dir = task.dir.unwrap_or_default();
        Ok(joined.unwrap_or_else(|| format!("Task #{id} is with {}, in {dir}.{queued} {ARRIVES}", to.name)))
    }

    /// Runs a finished task again as a new one: same Bot, asker, title, project, folder or repository,
    /// model, and time limit, with `text` or the same text. No waiter: the result reaches the asker as a
    /// new message. An identical task still open is joined, not doubled.
    pub fn retry_task(self: &Arc<Self>, t: &Task, text: Option<String>) -> Result<i64, String> {
        let (Some(to), Some(from)) = (self.db.bot(&t.bot_id), self.db.bot(&t.asker_id)) else {
            return Err("The Bot that did this task, or the one that asked for it, was deleted".into());
        };
        let text = text.or_else(|| t.text.clone()).ok_or("The task's text is gone")?;
        // A task's own folder stays its own: the new task gets a new one.
        let dir = t.dir.clone().filter(|d| t.repo.is_none() && Path::new(d) != self.task_dirs().join(t.id.to_string()));
        // A routed task goes again at the level it had: a failure may be a limit or a timeout, not difficulty.
        let route = self.db.route(t.id).filter(|r| r.source != "manual").map(|r| Route { root: None, step: 0, escalated: false, ..r });
        let o = Options { title: t.title.clone(), project: t.project.clone(), dir, repo: t.repo.clone(), model: t.model.clone(), timeout: t.timeout_min, kind: t.kind.clone(), route, thread: t.thread, ..Default::default() };
        let caller = Caller { run: None, worker: false };
        self.chain_blocked(t.id)?;
        let o = self.check(&from, caller, &to, o)?;
        Ok(self.add_task(&from, caller, &to, &text, &o, None)?.0)
    }

    /// The user's comments on what a finished task changed: a new task in its session and folder. Its request stays the
    /// same, so its asker can go on with it too. An identical one still open is joined, not doubled.
    pub fn fix_task(self: &Arc<Self>, t: &Task, text: &str) -> Result<i64, String> {
        let (Some(to), Some(from)) = (self.db.bot(&t.bot_id), self.db.bot(&t.asker_id)) else {
            return Err("The Bot that did this task, or the one that asked for it, was deleted".into());
        };
        self.chain_blocked(t.id)?;
        let o = Options {
            title: t.title.clone(), project: t.project.clone(), dir: t.dir.clone(), lock: t.lock.clone(), continues: Some(t.id),
            model: t.model.clone().filter(|_| t.harness.as_ref() == Some(&to.harness)), timeout: t.timeout_min, kind: t.kind.clone(), thread: t.thread, ..Default::default()
        };
        // Asked from inside another task, that one doesn't wait any more: the result reaches the asker as a message.
        let run = t.origin_id.filter(|o| self.db.task(*o).is_none());
        let text = format!("The user read what you changed and commented on it. Go on with the same work: follow the comments, then say what you did for each. {NO_APPROVAL}\n\n{text}");
        Ok(self.add_task(&from, Caller { run, worker: false }, &to, &text, &o, None)?.0)
    }

    /// A night job as a task (night.rs): in a worktree of its own, or going on in the one of `prev`. Pinned to its Bot's
    /// harness, so the router never moves it to one whose usage nobody checked.
    pub fn start_night(self: &Arc<Self>, to: &Bot, text: &str, folder: &str, prev: Option<i64>, minutes: i64, start: crate::night::Start) -> Result<i64, String> {
        let from = self.db.bots().into_iter().find(|b| b.primary).ok_or("There's no primary Bot")?;
        let caller = Caller { run: None, worker: false };
        let o = Options {
            title: Some(start.title.clone()), repo: prev.is_none().then(|| folder.to_string()), continues: prev,
            timeout: Some(minutes.min(self.cfg.max_task_timeout)), run_harness: Some(to.harness.clone()), night: Some(start), ..Default::default()
        };
        let o = self.check(&from, caller, to, o)?;
        Ok(self.add_task(&from, caller, to, text, &o, None)?.0)
    }

    /// Checks the options of a new task and fills in what follows from them.
    fn check(&self, from: &Bot, caller: Caller, to: &Bot, mut o: Options) -> Result<Options, String> {
        if let Some(key) = &o.review {
            let r = self.db.bot_named(key).ok_or(format!("No Bot named \"{}\" for --review. Run `botctl bots` to list them.", key.trim()))?;
            if r.id == to.id || r.id == from.id {
                return Err(format!("{} can't review this: --review takes a Bot that neither does the work nor asked for it", r.name));
            }
            if o.dir.is_none() && o.repo.is_none() && o.continues.is_none() {
                return Err("--review goes with --repo, --dir, or --continue: the review needs the folder of the work".into());
            }
            o.review = Some(r.id);
            if let Some(line) = o.continues.and_then(|id| self.db.line_behind(id)) {
                o.line = Some((line, false));
                // Named by any of its steps, a line goes on from its last work.
                if let Some(work) = o.continues.and_then(|id| self.db.task(id)).filter(|t| t.line.is_some() && !t.review).and_then(|_| self.db.line_work(line)) {
                    o.continues = Some(work.id);
                }
            }
        }
        for s in [&mut o.title, &mut o.project, &mut o.dir, &mut o.repo, &mut o.lock, &mut o.model, &mut o.kind, &mut o.signal] {
            *s = s.take().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
        }
        if let Some(m) = &o.model {
            wrong_model(&to.name, &to.harness, m)?;
        }
        if let Some(m) = &o.meeting {
            if !["yes", "no"].contains(&m.as_str()) {
                return Err("--meeting must be yes or no".into());
            }
            if o.continues.is_some() {
                return Err("--meeting doesn't go with --continue: a meeting comes before new work".into());
            }
        }
        let kinds: &[&str] = if matches!(router::load(&self.db), Ok(Any::V2(_))) { &router::KINDS_V2 } else { &router::KINDS };
        if o.kind.as_ref().is_some_and(|k| !kinds.contains(&k.as_str())) {
            return Err(format!("--kind must be one of: {}", kinds.join(", ")));
        }
        if let Some(code) = &o.signal {
            if o.continues.is_none() {
                return Err("--signal goes with --continue".into());
            }
            if !router::asker_signal(code) {
                return Err(format!("--signal must be one of: tests_failed, review_rejected, complexity_limit, explicit_request, {}", router::IGNORED.join(", ")));
            }
        }
        if o.escalate {
            if o.continues.is_none() || o.model.is_some() {
                return Err("--escalate goes with --continue, and without --model".into());
            }
            if !router::load(&self.db).is_ok_and(|p| p.routes(to)) {
                return Err(format!("{} isn't routed: use --model", to.name));
            }
        }
        if o.timeout.is_some_and(|m| !(1..=self.cfg.max_task_timeout).contains(&m)) {
            return Err(format!("--timeout must be between 1 and {} minutes", self.cfg.max_task_timeout));
        }
        if [o.dir.is_some(), o.repo.is_some(), o.continues.is_some()].iter().filter(|x| **x).count() > 1 {
            return Err("Use only one of --dir, --repo, and --continue".into());
        }
        for path in [&mut o.dir, &mut o.repo].into_iter().flatten() {
            let real = Path::new(path).canonicalize().ok().filter(|p| p.is_dir() && Path::new(path).is_absolute());
            *path = real.and_then(|p| p.to_str().map(String::from)).ok_or(format!("{path} isn't an existing folder. Give its full path."))?;
        }
        let mine = |id: i64| self.db.task(id).filter(|t| t.asker_id == from.id).ok_or(format!("You have no task #{id}"));
        if let Some(id) = o.after {
            mine(id)?;
        }
        if let Some(id) = o.continues {
            let t = mine(id)?;
            if t.bot_id != to.id {
                return Err(format!("Task #{id} isn't {}'s", to.name));
            }
            if t.review && o.review.is_some() {
                return Err(format!("Task #{id} is a review: --continue takes the work, with --review"));
            }
            if t.finished_at.is_none() && t.line.is_none() {
                return Err(format!("Task #{id} hasn't finished. Use --after to add work that follows it."));
            }
            self.chain_blocked(id)?;
            // The session remembers everything it was told, so it stays with what it was told for.
            let border = match &o.project {
                _ if !self.db.same_request(t.origin_id, caller.run) => Some("belongs to another request"),
                Some(p) if t.project.as_ref() != Some(p) => Some("is for another project"),
                _ => None,
            };
            if let Some(border) = border {
                return Err(format!("Task #{id} {border}, so its session can't go on here. Give a new task, with the context it needs. If it may use the same files, add --dir with that task's folder."));
            }
            o.dir = Some(t.dir.ok_or(format!("Task #{id} is from an older version and can't be continued"))?);
            o.lock = o.lock.or(t.lock);
            o.project = t.project;
            o.model = o.model.or(t.model.filter(|_| t.harness.as_ref() == Some(&to.harness)));
            if o.escalate && o.model.is_some() {
                return Err(format!("Task #{id} has its own model: use --model"));
            }
        }
        if o.project.is_none() {
            let folder = o.repo.as_ref().or(o.dir.as_ref()).and_then(|p| Path::new(p).file_name());
            o.project = folder.map(|n| n.to_string_lossy().into());
        }
        // The user's rule (off by default): a Bot's work on files is reviewed, whatever it was told to write. Night jobs are the
        // user's own list, and end as "to check".
        if o.review.is_none() && o.night.is_none() && settings::get(&self.db, "require_review") != 0 && self.on_files(&o) {
            return Err("The user requires a review of work on a repository or folder: add --review \"<Bot>\", one that neither does the work nor asked for it. If its line already had its reviews, ask the user".into());
        }
        Ok(o)
    }

    /// Does this new work touch a repository or a folder other than a task's own? A follow-up does if its first task did.
    fn on_files(&self, o: &Options) -> bool {
        let Some(id) = o.continues else { return o.repo.is_some() || o.dir.is_some() };
        let Some(mut t) = self.db.task(id).filter(|t| !t.review) else { return false };
        while let Some(before) = t.continues.and_then(|id| self.db.task(id)) {
            t = before;
        }
        t.repo.is_some() || t.dir.is_some_and(|d| Path::new(&d) != self.task_dirs().join(t.id.to_string()))
    }

    /// How a task's model is picked: once, before its first run; every later run (a limit, a restart) keeps it.
    /// An explicit --model is "manual". None: the router doesn't route it, and the Bot's model applies.
    /// Err: a v2 chain over its hard budget, which gets no new run.
    fn route(&self, bot: &Bot, t: &Task, text: &str) -> Result<Option<Route>, String> {
        if let Some(r) = self.db.route(t.id) {
            return Ok(Some(r));
        }
        let manual = |m: &String| Route { harness: bot.harness.clone(), model: m.clone(), baseline: bot.model.clone(), source: "manual".into(), ..Default::default() };
        let r = match router::load(&self.db) {
            Ok(Any::V2(p)) if p.routes(bot) => self.route_v2(&p, bot, t, text)?,
            Ok(Any::V1(p)) if t.model.is_none() => self.decide(&p, bot, t, text),
            _ => t.model.as_ref().map(manual),
        };
        let Some(r) = r else { return Ok(None) };
        if let Err(e) = self.db.add_route(t.id, &bot.id, &r) {
            eprintln!("router: task #{}: {e}", t.id);
        }
        Ok(self.db.route(t.id))
    }

    /// Router v2: the decision is stored even when it isn't applied (shadow mode, an explicit --model).
    fn route_v2(&self, p: &PolicyV2, bot: &Bot, t: &Task, text: &str) -> Result<Option<Route>, String> {
        self.route_v2_with(p, bot, t, text, None)
    }

    /// `fb`: the Bot's harness waits or can't run, so the decision may move the task to another one (§4.8).
    fn route_v2_with(&self, p: &PolicyV2, bot: &Bot, t: &Task, text: &str, fb: Option<Waits>) -> Result<Option<Route>, String> {
        let root = self.db.chain_root(t.id);
        // Only a chain on the same harness goes on from its level: a session never moves between harnesses.
        let prev_id = t.continues.filter(|id| self.db.task(*id).is_some_and(|c| c.harness.as_deref() == Some(&bot.harness)));
        // Moving a task that was already decided keeps its level and steps, and what it went up for.
        let own = fb.as_ref().and_then(|_| self.db.route(t.id));
        let prev = own.as_ref().and_then(prev_v2).or_else(|| prev_v2(&self.db.route(prev_id?)?));
        let ctx = prev_id.and_then(|id| self.db.last_run(id)?.2);
        let text = format!("{}\n{text}", t.title.as_deref().unwrap_or(""));
        let (d, cand) = self.decide_v2(p, bot, t.kind.as_deref(), &text, t.model.is_some(), prev, root, ctx, fb);
        if d.apply == Apply::Block {
            return Err(self.blocked(root, &d.budget));
        }
        let r = self.to_route_v2(bot, &d, t.model.as_deref(), root);
        Ok(Some(Route { cand_level: cand, escalated: r.escalated || own.is_some_and(|o| o.escalated), ..r }))
    }

    /// Why this Bot's harness can't take a task now, if it can't: paused (minutes left) or down, and where it could go.
    fn waits(&self, p: &PolicyV2, bot: &Bot, paused: &HashMap<String, i64>) -> Option<Waits> {
        let (alts, at) = (p.fallback.harnesses.get(&bot.harness)?, now());
        let held = |h: &str| paused.get(h).is_some_and(|until| *until > at);
        let wait_min = paused.get(&bot.harness).filter(|until| **until > at).map(|until| (until - at) / 60_000);
        let down = wait_min.is_none() && p.fallback.on_harness_unavailable && harness_down(&bot.harness);
        let free = alts.iter().filter(|h| **h != bot.harness && p.levels.contains_key(*h) && !held(h) && !harness_down(h)).cloned().collect();
        (wait_min.is_some() || down).then_some(Waits { wait_min, down, free })
    }

    /// Router v2 fallback (spec 31 §4.8) for a queued task whose harness waits longer than `min_wait_minutes`, or can't run:
    /// the same level on the other harness, decided and stored before it starts there, with the move, in one transaction.
    /// Once per chain; never for --model, an excluded Bot or kind review (`decide_v2`). In shadow mode it's only logged, once.
    /// Returns the harness the task now runs on.
    fn fall_back(&self, p: &PolicyV2, bot: &Bot, t: &Task, text: &str, paused: &HashMap<String, i64>) -> Option<String> {
        if !p.routes(bot) {
            return None;
        }
        let waits = self.waits(p, bot, paused)?;
        if p.shadow_mode && self.db.route(t.id).is_some() {
            return None;
        }
        let r = self.route_v2_with(p, bot, t, text, Some(waits)).ok()??;
        r.switched_from.as_ref()?;
        if r.source != "fallback_switch" {
            if p.shadow_mode {
                let _ = self.db.add_route(t.id, &bot.id, &r); // what it would have done
            }
            return None;
        }
        match self.db.switch_harness(t.id, &bot.id, &r) {
            Ok(true) => Some(r.harness),
            Ok(false) => None,
            Err(e) => {
                eprintln!("router: task #{}: {e}", t.id);
                None
            }
        }
    }

    /// Router v2 fallback after a run met its harness's limit having already done something (so it can't simply go
    /// again): a continue on the other harness, in a new session with a handoff that tells it to check what's done.
    /// Returns what the asker reads in the failed task's result.
    fn go_on_elsewhere(self: &Arc<Self>, bot: &Bot, id: i64) -> Option<String> {
        let Ok(Any::V2(p)) = router::load(&self.db) else { return None };
        let t = self.db.task(id)?;
        if !p.enabled || !p.fallback.enabled || !p.routes(bot) || t.model.is_some() || t.run_harness.is_some() {
            return None;
        }
        let waits = self.waits(&p, bot, &self.paused())?;
        let root = self.db.chain_root(id);
        let prev = self.db.route(id).and_then(|r| prev_v2(&r));
        let ctx = self.db.last_run(id).and_then(|r| r.2);
        let (d, cand) = self.decide_v2(&p, bot, t.kind.as_deref(), "", false, prev, root, ctx, Some(waits));
        let route = Route { cand_level: cand, ..self.to_route_v2(bot, &d, None, root) };
        if route.source != "fallback_switch" {
            return None; // shadow mode, a short pause, nowhere to go: it fails as without a router
        }
        let (from, to) = (self.db.bot(&t.asker_id)?, self.db.bot(&t.bot_id)?);
        let alt = route.harness.clone();
        let o = Options {
            title: t.title.clone(), project: t.project.clone(), dir: t.dir.clone(), lock: t.lock.clone(), continues: Some(id),
            after: t.after_id, // of a line that went on meanwhile, it waits for the new approval
            kind: t.kind.clone(), route: Some(route), run_harness: Some(alt.clone()), line: t.line.map(|l| (l, t.review)), ..Default::default()
        };
        let text = format!("The previous attempt stopped at {}'s usage limit, after it had started. Go on from where it stopped.", bot.harness);
        match self.add_task(&from, Caller { run: t.origin_id, worker: false }, &to, &text, &o, None) {
            Ok((m, _)) => Some(format!("{} is at its limit: it goes on as task #{m} on {alt}.", bot.harness)),
            Err(e) => {
                eprintln!("router: task #{id}: no fallback: {e}");
                None
            }
        }
    }

    #[allow(clippy::too_many_arguments)] // the inputs of one decision, each read from a different place
    /// The decision, and the level the policy with tuning's proposals on trial would pick (only logged).
    fn decide_v2(&self, p: &PolicyV2, bot: &Bot, kind: Option<&str>, text: &str, manual: bool, prev: Option<router::PrevV2>, root: i64, ctx_last: Option<i64>, fb: Option<Waits>) -> (router::DecisionV2, Option<String>) {
        let (chain_usd, allowed_usd) = self.chain_budget(p, root);
        let switched = fb.is_some() && self.db.chain_switched(root);
        let Waits { wait_min, down, free } = fb.unwrap_or_default();
        let harness = free.first().unwrap_or(&bot.harness); // the caps are of where it would run
        let input = router::InputV2 {
            kind, text, manual, prev, steps: self.db.chain_steps(root), signals: self.db.chain_signals(root),
            ctx_last, caps: self.reading_v2(p, bot, harness), chain_usd, allowed_usd, wait_min, down, free, switched,
        };
        let cand = self.candidate().filter(|c| c.routes(bot)).map(|c| router::decide_v2(&c, bot, &input).level_name().to_string());
        (router::decide_v2(p, bot, &input), cand)
    }

    /// A v2 decision as stored. Not applied (shadow, --model): the model that runs, and v2's pick in the shadow columns.
    fn to_route_v2(&self, bot: &Bot, d: &router::DecisionV2, manual: Option<&str>, root: i64) -> Route {
        let listed = d.target.as_ref().is_some_and(|t| router::find(&listing(|| adapters::models(&d.harness)), &t.model).is_some());
        let base = Route {
            harness: bot.harness.clone(), baseline: bot.model.clone(), root: Some(root), step: d.step, escalated: d.escalated, policy_ver: self.db.policy_ver(),
            reason: Some(d.reason.clone()), caps: Some(json!(d.caps).to_string()), signals: Some(json!({ "codes": d.signals, "triggers": d.triggers }).to_string()),
            ctx_mode: d.ctx_mode.map(Into::into), switched_from: d.switched_from.clone(), budget: Some(json!(d.budget).to_string()), ..Default::default()
        };
        let shadow = |source: &str, model: String, effort: Option<String>| Route {
            model, effort, source: source.into(), shadow_level: Some(d.level_name().into()), shadow_model: d.target.as_ref().map(|t| t.model.clone()),
            shadow_effort: d.target.as_ref().and_then(|t| t.effort.clone()), shadow_source: Some(d.source.clone()), shadow_reason: Some(d.reason.clone()), ..base.clone()
        };
        match (d.apply, d.target.clone().filter(|_| listed)) {
            // The Bot's or the asker's model runs: the chain didn't go up, whatever the router would have done.
            (Apply::Manual, _) => Route { step: d.step - i64::from(d.escalated), escalated: false, ..shadow("manual", manual.unwrap_or_default().into(), None) },
            (Apply::Route, Some(t)) => Route {
                harness: d.harness.clone(), level: Some(d.level_name().into()), model: t.model, effort: t.effort, source: d.source.clone(), rule: d.rule, cap: d.cap.clone(), ..base
            },
            (Apply::Route, None) => Route { model: bot.model.clone().unwrap_or_default(), source: "fallback".into(), step: d.step - i64::from(d.escalated), escalated: false, ..base },
            _ => shadow("shadow", bot.model.clone().unwrap_or_default(), bot.effort.clone()),
        }
    }

    /// The caps v2 reads: the windows of `harness` with their age, the Bot's daily budget, its groups (Codex estimated).
    fn reading_v2(&self, p: &PolicyV2, bot: &Bot, harness: &str) -> router::ReadingV2 {
        if harness == "codex" {
            self.read_codex_windows();
        }
        let win = |w: &str| self.db.window(harness, w).map(|(used, seen_at, status)| router::Window { used, seen_at, rejected: status == "rejected" });
        let (midnight, _) = today();
        let spent = |ids: &[String]| self.cost(p, &self.db.costs_since(ids, midnight));
        let over_budget = self.db.kv(&format!("budget:{}", bot.id)).is_some_and(|cents| spent(std::slice::from_ref(&bot.id)) >= cents as f64 / 100.0);
        let bots = self.db.bots();
        let over_group = p.caps.groups.iter().filter(|(_, g)| g.bots.iter().any(|w| router::names(w, bot))).find(|(_, g)| {
            let ids: Vec<String> = bots.iter().filter(|b| g.bots.iter().any(|w| router::names(w, b))).map(|b| b.id.clone()).collect();
            spent(&ids) >= g.day_usd
        });
        router::ReadingV2 { now: now(), five_hour: win("five_hour"), week: win("seven_day"), over_budget, over_group: over_group.map(|(n, _)| n.clone()) }
    }

    /// Codex writes its windows only in its session files: each new reading is kept like Claude's, with when Codex saw it.
    fn read_codex_windows(&self) {
        let Some(v) = listing(|| adapters::limits("codex")) else { return };
        let seen = v["seen_at"].as_i64().unwrap_or_else(now);
        if router::stale(now(), seen, i64::MAX) {
            return; // dated in the future: kept, it would hide the next good readings
        }
        for (key, win) in [("five_hour", "five_hour"), ("week", "seven_day")] {
            if let (Some(used), Some(resets)) = (v[key]["used_percent"].as_f64(), v[key]["resets_at"].as_i64()) {
                self.db.add_rate_limit("codex", win, used / 100.0, resets, if used >= 100.0 { "rejected" } else { "allowed" }, seen);
            }
        }
    }

    /// API-equivalent cost of these runs: the harness's own figure, else an estimate from the tokens (Codex reports none),
    /// at the dearest known price for a model without one, so a budget can't be passed unseen.
    /// Read each time, so a price change also changes the past.
    fn cost(&self, p: &PolicyV2, rows: &[crate::db::CostRow]) -> f64 {
        let price = |r: &crate::db::CostRow| {
            let m = r.model.as_deref()?;
            p.price(m).or_else(|| p.price(&router::find(&listing(|| adapters::models(&r.harness)), m)?.id))
        };
        rows.iter().map(|r| r.cost_run.filter(|c| *c > 0.0).unwrap_or_else(|| router::estimate(&price(r).unwrap_or_else(|| p.dearest()), r))).sum()
    }

    // Router v2 weekly tuning (spec 31 §4.13): deterministic, from the router's log; the pure part is router::tuning.

    /// The policy in force as text: the saved one, or the built-in one.
    fn policy_text(&self) -> String {
        self.db.router_text().unwrap_or_else(|| router::default_text(&self.db).to_string())
    }

    /// The policy with tuning's proposals on trial put in, if there are any: what `cand_level` is decided with.
    fn candidate(&self) -> Option<PolicyV2> {
        let trials: Vec<_> = self.db.proposals(i64::MAX).into_iter().filter(|p| p.state == "trial").collect();
        if trials.is_empty() {
            return None;
        }
        let mut text = self.policy_text();
        for t in trials.iter().rev() {
            if let Some(next) = t.to.as_ref().and_then(|to| tuning::edit(&text, &t.target, to).ok()) {
                text = next;
            }
        }
        PolicyV2::parse(&text).ok()
    }

    /// The policy with a proposal applied, if the target still has the value it was proposed from and isn't locked by now
    /// (a revert too: a lock means tuning doesn't touch it); checked like a save. A revert may lower a protected kind: it
    /// only gives back the value the user had.
    fn with_proposal(&self, text: &str, target: &str, from: Option<&str>, to: Option<&str>) -> Result<String, String> {
        let now = PolicyV2::parse(text).map_err(|e| e.to_string())?;
        if tuning::current(&now, target).as_deref() != from {
            return Err(format!("{target} is no longer {}", from.unwrap_or("set")));
        }
        if tuning::is_locked(&now, target) {
            return Err(format!("{target} is locked"));
        }
        let t = tuning::edit(text, target, to.ok_or("nothing to set")?)?;
        let bots = self.db.bots();
        listing(|| router::parse(&t).and_then(|p| p.validate(&t, &bots, &adapters::models, true))).map_err(|e| e.to_string())?;
        Ok(t)
    }

    /// The level a run's model and effort have on the policy's map: the level it really ran at.
    fn ran_at(&self, p: &PolicyV2, harness: &str, model: &str, effort: Option<&str>) -> Option<usize> {
        let list = listing(|| adapters::models(harness));
        let id = |m: &str| router::find(&list, m).map_or_else(|| m.to_string(), |o| o.id.clone());
        let (m, levels) = (id(model), p.levels.get(harness)?);
        let hit = |strict: bool| router::LEVELS_V2.iter().position(|l| levels.get(*l).is_some_and(|t| id(&t.model) == m && (!strict || t.effort.as_deref() == effort)));
        hit(true).or_else(|| if effort.is_none() { hit(false) } else { None })
    }

    /// The chains of the last 4 weeks as tuning reads them.
    fn tuning_chains(&self, p: &PolicyV2, since: i64) -> Vec<tuning::Chain> {
        let rows = self.db.tuning_chains(since);
        rows.into_iter()
            .map(|c| {
                let codes: Vec<&str> = c.signals.split(',').filter(|s| !s.is_empty()).collect();
                let failed = codes.iter().any(|s| router::SIGNALS.iter().any(|(k, _)| k == s));
                tuning::Chain {
                    at: c.at, level: self.ran_at(p, &c.harness, &c.model, c.effort.as_deref()), success: c.status.as_deref() == Some("done") && !failed,
                    escalated: c.escalated, rejected: codes.contains(&"review_rejected"), no_progress: codes.contains(&"no_progress"),
                    cost: self.cost(p, &self.db.chain_costs(c.root)), bot: c.bot, bot_id: c.bot_id, kind: c.kind, source: c.source,
                }
            })
            .collect()
    }

    /// Each group's cost per day with any, from `since` to the start of today.
    fn group_days(&self, p: &PolicyV2, since: i64) -> std::collections::BTreeMap<String, Vec<f64>> {
        let (bots, (midnight, _)) = (self.db.bots(), today());
        let groups = p.caps.groups.iter().map(|(g, grp)| {
            let ids: Vec<String> = bots.iter().filter(|b| grp.bots.iter().any(|w| router::names(w, b))).map(|b| b.id.clone()).collect();
            let mut days = std::collections::BTreeMap::<String, f64>::new();
            for (day, row) in self.db.costs_by_day(&ids, since, midnight) {
                *days.entry(day).or_default() += self.cost(p, std::slice::from_ref(&row));
            }
            (g.clone(), days.into_values().filter(|v| *v > 0.0).collect())
        });
        groups.collect()
    }

    /// How a target did since it changed, at its new level; None until there are `min_sample` chains.
    fn rate_since(p: &PolicyV2, chains: &[tuning::Chain], pr: &crate::db::Proposal) -> Option<tuning::Rate> {
        let (since, level) = (pr.decided_at?, router::level_v2(pr.to.as_deref()?)?);
        let bot = pr.target.strip_prefix("bot_policy.").and_then(|t| t.strip_suffix(".start"));
        let kind = pr.target.strip_prefix("kind.");
        let mine = |c: &&tuning::Chain| match (kind, bot) {
            (Some(k), _) => c.kind.as_deref() == Some(k),
            (_, Some(x)) => (c.bot.eq_ignore_ascii_case(x) || c.bot_id == x) && c.kind.is_none() && matches!(c.source.as_str(), "bot" | "start"),
            _ => false,
        };
        let r = tuning::rate(chains.iter().filter(mine).filter(|c| c.at >= since && c.level == Some(level)));
        (r.n as i64 >= p.tuning.min_sample).then_some(r)
    }

    /// Decisions on trial for a proposal's target: how many, and how many the candidate would have put elsewhere.
    fn trial_result(&self, pr: &crate::db::Proposal) -> Value {
        let bot = pr.target.strip_prefix("bot_policy.").and_then(|t| t.strip_suffix(".start"));
        let kind = pr.target.strip_prefix("kind.");
        let rows = self.db.trial_decisions(pr.created_at);
        let mine: Vec<_> = rows.iter().filter(|(k, b, _, _)| match (kind, bot) {
            (Some(x), _) => k.as_deref() == Some(x),
            (_, Some(x)) => b.eq_ignore_ascii_case(x) && k.is_none(),
            _ => true,
        }).collect();
        json!({ "tasks": mine.len(), "changed": mine.iter().filter(|(_, _, l, c)| l.as_deref() != Some(c.as_str())).count() })
    }

    /// Once a week, after Sunday 05:00 (from the hourly check): trials end, ready proposals expire, applied ones are
    /// checked 14 days on, new ones start a trial; `auto` applies and reverts by itself. All of it, with
    /// `tuning:last_at`, in one transaction: a restart neither repeats a week nor leaves half of one.
    pub fn tune<Tz: chrono::TimeZone>(&self, at: &DateTime<Tz>) {
        let Ok(Any::V2(p)) = router::load(&self.db) else { return };
        if p.tuning.mode == "off" || !tuning::due(self.db.kv("tuning:last_at"), at) {
            return;
        }
        let (now, ver, auto) = (at.timestamp_millis(), self.db.policy_ver(), p.tuning.mode == "auto");
        let mut text = self.policy_text();
        let chains = self.tuning_chains(&p, now - tuning::WINDOW);
        let known = self.db.proposals(now - 2 * tuning::WINDOW);
        let (mut moves, mut add, mut applied) = (Vec::new(), Vec::new(), Vec::new());
        let new = |state: &str, target: &str, from: Option<String>, to: Option<String>, reason: String, stats: Value| crate::db::Proposal {
            created_at: now, state: state.into(), target: target.into(), from, to, reason, stats: stats.to_string(), ..Default::default()
        };
        for pr in &known {
            let mut stats: Value = serde_json::from_str(&pr.stats).unwrap_or_else(|_| json!({}));
            let (from, to) = (pr.from.as_deref(), pr.to.as_deref());
            match pr.state.as_str() {
                "trial" if now - pr.created_at >= p.tuning.trial_days * tuning::DAY => {
                    let trial = self.trial_result(pr);
                    let share = trial["changed"].as_f64().unwrap_or(0.0) / trial["tasks"].as_f64().unwrap_or(0.0).max(1.0);
                    stats["trial"] = trial;
                    let state = if !auto || share > 0.30 {
                        "ready"
                    } else {
                        match self.with_proposal(&text, &pr.target, from, to) {
                            Ok(t) => {
                                text = t;
                                applied.push(format!("#{}", pr.id));
                                "applied"
                            }
                            Err(e) => {
                                stats["error"] = json!(e);
                                "rejected"
                            }
                        }
                    };
                    moves.push(crate::db::Move { id: pr.id, from: "trial", to: state, stats: Some(stats.to_string()) });
                }
                "ready" if now - pr.created_at >= p.tuning.trial_days * tuning::DAY + tuning::CHECK_AFTER => {
                    moves.push(crate::db::Move { id: pr.id, from: "ready", to: "expired", stats: None });
                }
                "applied" if pr.decided_at.is_some_and(|d| now - d >= tuning::CHECK_AFTER) && stats.get("checked").is_none() && stats.get("revertOf").is_none() => {
                    let level = pr.target.starts_with("kind.") || pr.target.ends_with(".start");
                    let after = Self::rate_since(&p, &chains, pr);
                    if level && after.is_none() {
                        continue; // not enough chains yet: next week
                    }
                    stats["checked"] = json!({ "after": after });
                    let before: Option<tuning::Rate> = serde_json::from_value(stats["at"].clone()).ok();
                    let worse = matches!((&before, &after), (Some(b), Some(a)) if tuning::worse(b, a));
                    let mut state = "applied";
                    if worse && auto {
                        match self.with_proposal(&text, &pr.target, to, from) {
                            Ok(t) => {
                                text = t;
                                applied.push(format!("revert #{}", pr.id));
                                state = "reverted";
                            }
                            Err(e) => stats["checked"]["error"] = json!(e),
                        }
                    } else if worse {
                        let why = format!("revert #{}: {} got worse at {}", pr.id, pr.target, to.unwrap_or(""));
                        add.push(new("ready", &pr.target, pr.to.clone(), pr.from.clone(), why, json!({ "revertOf": pr.id, "at": after, "before": before })));
                    }
                    moves.push(crate::db::Move { id: pr.id, from: "applied", to: state, stats: Some(stats.to_string()) });
                }
                _ => {}
            }
        }
        let recent: Vec<String> = known
            .iter()
            .filter(|x| now - x.created_at < tuning::WINDOW || now - x.decided_at.unwrap_or(0) < tuning::WINDOW || matches!(x.state.as_str(), "trial" | "ready"))
            .map(|x| x.target.clone())
            .chain(add.iter().map(|x| x.target.clone()))
            .collect();
        for x in tuning::propose(&p, &chains, &self.group_days(&p, now - tuning::WINDOW), &recent) {
            add.push(new("trial", &x.target, Some(x.from), Some(x.to), x.reason, x.stats));
        }
        let note = format!("tuning: {}", applied.join(", "));
        let source = if applied.iter().all(|a| a.starts_with("revert")) { "revert" } else { "tuning" };
        let changed = (!applied.is_empty()).then_some((Some(text.as_str()), source, note.as_str()));
        match self.db.tuning_commit(ver, changed, &moves, &add, Some(now)) {
            Ok(true) => {}
            Ok(false) => return eprintln!("router: tuning found the policy changed meanwhile; it runs again within the hour"),
            Err(e) => return eprintln!("router: tuning not saved: {e}"),
        }
        let ready = self.db.proposals(now).iter().filter(|x| x.state == "ready").count();
        if ready > 0 {
            crate::telegram::notice(&self.db, &format!("Router: {ready} proposal{} ready (Settings → Model router).", if ready == 1 { "" } else { "s" }));
        }
    }

    /// The user approves or rejects a proposal. Approve applies it to the policy as it is now, checked like a save.
    /// Err: (HTTP status, message).
    pub fn decide_proposal(&self, id: i64, action: &str) -> Result<String, (u16, String)> {
        let pr = self.db.proposal(id).ok_or((404, "No such proposal".to_string()))?;
        let state: &'static str = match pr.state.as_str() {
            "trial" => "trial",
            "ready" => "ready",
            other => return Err((409, format!("Proposal #{id} is already {other}"))),
        };
        let gone = || (409, "The policy or the proposal changed meanwhile: reload and try again".to_string());
        match action {
            "reject" => match self.db.tuning_commit(None, None, &[crate::db::Move { id, from: state, to: "rejected", stats: None }], &[], None) {
                Ok(true) => Ok(format!("Proposal #{id} rejected.")),
                Ok(false) => Err(gone()),
                Err(e) => Err((500, e.to_string())),
            },
            "approve" if state == "ready" => {
                let ver = self.db.policy_ver();
                let mut stats: Value = serde_json::from_str(&pr.stats).unwrap_or_else(|_| json!({}));
                let text = match self.with_proposal(&self.policy_text(), &pr.target, pr.from.as_deref(), pr.to.as_deref()) {
                    Ok(t) => t,
                    Err(e) => {
                        stats["error"] = json!(e);
                        let _ = self.db.tuning_commit(None, None, &[crate::db::Move { id, from: "ready", to: "rejected", stats: Some(stats.to_string()) }], &[], None);
                        return Err((409, format!("Can't apply it to the policy as it is now ({e}): it was set aside.")));
                    }
                };
                let mut moves = vec![crate::db::Move { id, from: "ready", to: "applied", stats: None }];
                let revert = stats["revertOf"].as_i64();
                if let Some(of) = revert.filter(|of| self.db.proposal(*of).is_some_and(|o| o.state == "applied")) {
                    moves.push(crate::db::Move { id: of, from: "applied", to: "reverted", stats: None });
                }
                let (source, note) = if revert.is_some() { ("revert", format!("proposal #{id}")) } else { ("tuning", format!("proposal #{id}")) };
                match self.db.tuning_commit(ver, Some((Some(&text), source, &note)), &moves, &[], None) {
                    Ok(true) => Ok(format!("Proposal #{id} applied.")),
                    Ok(false) => Err(gone()),
                    Err(e) => Err((500, e.to_string())),
                }
            }
            "approve" => Err((409, format!("Proposal #{id} is still on trial"))),
            _ => Err((400, "action must be \"approve\" or \"reject\"".into())),
        }
    }

    /// A chain's cost so far, with the policy's prices or the built-in ones.
    pub fn chain_cost(&self, root: i64) -> f64 {
        let p = match router::load(&self.db) {
            Ok(Any::V2(p)) => *p,
            _ => PolicyV2::default(),
        };
        self.cost(&p, &self.db.chain_costs(root))
    }

    /// Claude's and Codex's usage windows as the router reads them, with when each was seen; `stale` counts as no data.
    pub fn router_quota(&self, p: &PolicyV2) -> Value {
        self.read_codex_windows();
        let one = |h: &str, w: &str, max_age: i64| {
            self.db.window(h, w).map(|(u, seen, status)| json!({ "used": u, "seenAt": seen, "stale": router::stale(now(), seen, max_age), "rejected": status == "rejected" }))
        };
        let both = |h: &str| json!({ "five_hour": one(h, "five_hour", p.caps.max_age_5h_minutes), "seven_day": one(h, "seven_day", p.caps.max_age_week_minutes) });
        json!({ "claude": both("claude"), "codex": both("codex") })
    }

    /// The router's part of the statistics (spec 31 §6): outcomes by kind, and what shadow mode would have changed.
    /// Money is API-equivalent; the shadow figures price the same tokens at both models.
    pub fn router_report(&self, from: i64, to: i64, bot: Option<&str>, harness: Option<&str>) -> Value {
        let p = match router::load(&self.db) {
            Ok(Any::V2(p)) => *p,
            _ => PolicyV2::default(),
        };
        let mut kinds = std::collections::BTreeMap::<String, (i64, i64, i64, i64, f64)>::new();
        for c in self.tuning_chains(&p, from).into_iter().filter(|c| c.at < to && bot.is_none_or(|b| c.bot_id == b)) {
            let e = kinds.entry(c.kind.unwrap_or_else(|| "no kind".into())).or_default();
            *e = (e.0 + 1, e.1 + i64::from(c.success), e.2 + i64::from(c.escalated), e.3 + i64::from(c.rejected), e.4 + c.cost);
        }
        let by_kind: Vec<Value> = kinds.into_iter()
            .map(|(k, (n, ok, up, no, cost))| json!({ "key": k, "chains": n, "successPct": 100.0 * ok as f64 / n as f64, "escalated": up, "rejected": no, "avgCostUsd": cost / n as f64 }))
            .collect();

        let mut lists = std::collections::HashMap::new();
        let (mut tasks, mut changed, mut unpriced, mut now_usd, mut shadow_usd) = (0i64, 0i64, 0i64, 0.0, 0.0);
        let mut by = std::collections::BTreeMap::<String, (i64, i64, i64, i64)>::new();
        for r in self.db.shadow_rows(from, to, bot, harness) {
            let list = lists.entry(r.harness.clone()).or_insert_with(|| listing(|| adapters::models(&r.harness)));
            let id = |m: &str| router::find(list, m).map_or_else(|| m.to_string(), |o| o.id.clone());
            let runs = self.db.task_costs(r.task);
            // What really ran: the run's own report, else what was asked for.
            let ran = id(runs.iter().find_map(|x| x.model.as_deref()).unwrap_or(&r.model));
            // The same name asked twice is the same model, also when an alias ran a version the list doesn't have yet.
            let would = if r.shadow_model == r.model { ran.clone() } else { id(&r.shadow_model) };
            let differs = ran != would || r.effort.is_some() && r.shadow_effort.is_some() && r.effort != r.shadow_effort;
            let (mut up, mut down) = (0, 0);
            match (p.price(&ran), p.price(&would)) {
                (Some(a), Some(b)) if !runs.is_empty() => {
                    let sum = |price: &router::Price| runs.iter().map(|x| router::estimate(price, x)).sum::<f64>();
                    let (a, b) = (sum(&a), sum(&b));
                    (up, down) = (i64::from(b > a), i64::from(b < a));
                    (now_usd, shadow_usd) = (now_usd + a, shadow_usd + b);
                }
                _ => unpriced += 1,
            }
            tasks += 1;
            changed += i64::from(differs);
            let e = by.entry(r.kind.unwrap_or_else(|| "no kind".into())).or_default();
            *e = (e.0 + 1, e.1 + i64::from(differs), e.2 + up, e.3 + down);
        }
        let shadow_kinds: Vec<Value> = by.into_iter().map(|(k, (n, c, up, down))| json!({ "key": k, "tasks": n, "changed": c, "dearer": up, "cheaper": down })).collect();
        json!({
            "byKind": by_kind,
            "shadow": { "tasks": tasks, "changed": changed, "agreePct": if tasks == 0 { 0.0 } else { 100.0 * (tasks - changed) as f64 / tasks as f64 },
                        "estNowUsd": now_usd, "estShadowUsd": shadow_usd, "unpricedTasks": unpriced, "byKind": shadow_kinds },
            "pricesVerified": p.prices.values().all(|x| x.verified),
        })
    }

    /// The chain of `task` if it's over its hard budget now (applied v2 only): what the user can allow.
    pub fn chain_over(&self, task: i64) -> Option<Value> {
        let Ok(Any::V2(p)) = router::load(&self.db) else { return None };
        if !p.enabled || p.shadow_mode || !p.task_budget.enabled {
            return None;
        }
        let root = self.db.chain_root(task);
        let (usd, allowed) = self.chain_budget(&p, root);
        let b = router::budget(&p, usd, allowed);
        (b.state == "hard").then(|| json!({ "root": root, "chainUsd": b.chain_usd, "hardUsd": b.hard }))
    }

    /// A chain's cost so far, and the hard limit the user raised it to.
    fn chain_budget(&self, p: &PolicyV2, root: i64) -> (f64, Option<f64>) {
        (self.cost(p, &self.db.chain_costs(root)), self.db.kv(&format!("budget_allow:{root}")).map(|cents| cents as f64 / 100.0))
    }

    /// Router v2, applied: the chain of `task` is over its hard budget, so it gets no new run until the user allows it.
    fn chain_blocked(&self, task: i64) -> Result<(), String> {
        let Ok(Any::V2(p)) = router::load(&self.db) else { return Ok(()) };
        if !p.enabled || p.shadow_mode || !p.task_budget.enabled {
            return Ok(());
        }
        let root = self.db.chain_root(task);
        let (usd, allowed) = self.chain_budget(&p, root);
        let b = router::budget(&p, usd, allowed);
        if b.state == "hard" { Err(self.blocked(root, &b)) } else { Ok(()) }
    }

    /// What the asker hears; the user hears it once per limit.
    fn blocked(&self, root: i64, b: &router::Budget) -> String {
        let why = router::over_hard(root, b);
        let key = format!("budget_noticed:{root}");
        let cents = (b.hard * 100.0).round() as i64;
        if self.db.kv(&key) != Some(cents) {
            self.db.set_kv(&key, cents);
            crate::telegram::notice(&self.db, &format!("Router: {why} (Settings → Model router)."));
        }
        why
    }

    /// After a run of a task in a git folder: the same HEAD and the same changes as at the end of the chain's last run is
    /// `no_progress`. Only with a v2 policy for the Bot, never for a task that only reads. A git error is no data, not "no progress".
    async fn progress(&self, id: i64) {
        let Some(t) = self.db.task(id) else { return };
        let (Some(dir), Some(bot)) = (t.dir.clone(), self.db.bot(&t.bot_id)) else { return };
        let root = self.db.chain_root(id);
        let kind = t.kind.clone().or_else(|| self.db.task(root)?.kind); // a continue has the kind of its chain
        if kind.is_some_and(|k| router::READ_ONLY.contains(&k.as_str())) || !matches!(router::load(&self.db), Ok(Any::V2(p)) if p.routes(&bot)) {
            return;
        }
        let Ok(Some(state)) = tokio::task::spawn_blocking(move || git_state(Path::new(&dir))).await else { return };
        let key = format!("progress:{root}");
        if self.db.kv(&key) == Some(state) {
            let _ = self.db.add_signal(id, "no_progress", Some("HEAD and git status as after the last run"), "server");
        }
        self.db.set_kv(&key, state);
    }

    /// The router's choice for a task without --model, if it routes its Bot.
    fn decide(&self, p: &Policy, bot: &Bot, t: &Task, text: &str) -> Option<Route> {
        if !p.routes(bot) {
            return None;
        }
        let mut chain = None;
        if let Some(id) = t.continues {
            // The same session goes on: only a chain the router began stays routed, and never goes down.
            if self.db.task(id)?.harness.as_deref() == Some(&bot.harness) {
                let r = self.db.route(id).filter(Route::routed)?;
                chain = Some((self.prev(&r), r.root));
            }
        }
        let text = format!("{}
{text}", t.title.as_deref().unwrap_or(""));
        let input = router::Input {
            harness: &bot.harness,
            kind: t.kind.as_deref(),
            text: &text,
            prev: chain.as_ref().map(|c| c.0.clone()),
            round: self.db.chain_round(t.id),
            escalate: t.escalate,
            ask: false,
            caps: self.reading(p, bot),
        };
        Some(self.to_route(bot, router::decide(p, &input), chain.and_then(|c| c.1)))
    }

    /// The Bot asked for a stronger model (`botctl escalate`) and its task is done: it goes on one level up, in the
    /// same session and folder, after it. Only a task that ended well: nothing is redone blindly. What happened is
    /// the task's last line, so its asker reads it in the result. True if it goes on, with the user's `notes`.
    fn escalate_done(self: &Arc<Self>, id: i64, bot_id: &str, notes: &[Note]) -> bool {
        if self.db.task(id).is_some_and(|t| t.night.is_some()) {
            return false; // it would go on outside the night's rules
        }
        let Some(r) = self.db.route(id) else { return false };
        let Some(reason) = r.ask_up.clone() else { return false };
        let go = || -> Result<String, String> {
            let (t, to) = self.db.task(id).zip(self.db.bot(bot_id)).ok_or("the task or its Bot is gone")?;
            let to = run_bot(to, &t); // a chain that moved to another harness goes up there
            let from = self.db.bot(&t.asker_id).ok_or("the Bot that asked for it was deleted")?;
            let p = router::load(&self.db).ok().filter(|p| p.routes(&to)).ok_or(format!("{} isn't routed any more", to.name))?;
            if !p.auto_escalate(&to) {
                return Err("auto_escalate is off".into());
            }
            let route = match &p {
                Any::V1(p) => {
                    let prev = self.prev(&r);
                    let input = router::Input { harness: &to.harness, prev: Some(prev.clone()), round: self.db.chain_round(id) + 1, ask: true, caps: self.reading(p, &to), ..Default::default() };
                    let d = router::decide(p, &input);
                    if !d.up(&prev) {
                        return Err(router::cap_text(d.cap.as_deref().unwrap_or("top")));
                    }
                    self.to_route(&to, d, r.root)
                }
                // The Bot's signal is in the chain: the continue is decided as if the asker sent it.
                Any::V2(p) => {
                    let prev = prev_v2(&r).ok_or("this task isn't routed")?;
                    let root = self.db.chain_root(id);
                    let ctx = self.db.last_run(id).and_then(|r| r.2);
                    let (d, cand) = self.decide_v2(p, &to, t.kind.as_deref(), "", false, Some(prev), root, ctx, None);
                    if d.apply == Apply::Block {
                        return Err(self.blocked(root, &d.budget));
                    }
                    if d.apply != Apply::Route || !d.escalated {
                        return Err(router::cap_text(d.cap.as_deref().unwrap_or("top")));
                    }
                    Route { cand_level: cand, ..self.to_route_v2(&to, &d, None, root) }
                }
            };
            if !route.routed() {
                return Err(format!("{} doesn't list that model now", to.harness));
            }
            let model = route.model.clone();
            let o = Options {
                title: t.title.clone(), project: t.project.clone(), dir: t.dir.clone(), lock: t.lock.clone(), after: Some(id), continues: Some(id),
                kind: t.kind.clone(), route: Some(route), line: t.line.map(|l| (l, t.review)), notes: notes.iter().map(|n| n.id).collect(), ..Default::default()
            };
            let mut text = format!("The previous attempt on {} stopped: {reason}. Go on from where it stopped.", r.model);
            if !notes.is_empty() {
                text += &format!(" Meanwhile the user left a note: follow it. {NO_APPROVAL}\n\n{}", self.notes_text(notes, id, self.with_run(id, |r| r.told)));
            }
            let (m, _) = self.add_task(&from, Caller { run: t.origin_id, worker: false }, &to, &text, &o, None)?;
            Ok(format!("Escalated to {model} as task #{m}."))
        };
        let made = go();
        let up = made.is_ok();
        self.say(bot_id, id, &made.unwrap_or_else(|why| format!("Asked for a stronger model; not done: {why}.")), false);
        for n in notes.iter().filter(|_| up) {
            self.push_note(n, "sent");
        }
        up
    }

    /// Does this harness read notes while it works, as things are set now?
    fn steers(&self, harness: &str) -> bool {
        adapters::get(harness).is_some_and(|a| a.steers()) && settings::get(&self.db, "live_notes") == 1
    }

    /// Every open page gets it, so it only says which note and its state.
    fn push_note(&self, n: &Note, state: &str) {
        self.send(json!({ "type": "note", "id": n.id, "run": n.run, "task": self.db.task(n.run).is_some(), "botId": n.bot_id, "state": state }));
    }

    /// The user writes to a run while it works (ADR 0021). Whether it still takes the note is decided here, under the
    /// state lock. An error is a status and why: 409 when the note comes too late.
    pub fn note(self: &Arc<Self>, id: i64, text: &str, mode: &str, client_id: Option<&str>) -> Result<Note, (u16, String)> {
        let late = || (409, "This run has already ended".to_string());
        let oops = |e: rusqlite::Error| (500, format!("Couldn't save: {e}"));
        let mut st = self.state();
        if let Some(n) = client_id.and_then(|c| self.db.note_sent(id, c)) {
            return if n.text == text { Ok(n) } else { Err((422, "This clientId was already used for another note".into())) };
        }
        let msg = self.db.message(id).ok_or_else(late)?;
        if self.db.task(id).is_some_and(|t| t.night.is_some()) {
            return Err((409, "Write in the chat instead: that stops the night job".into()));
        }
        let task = st.workers.contains_key(&id);
        let run = st.run(id).filter(|r| !r.ended && r.abort.borrow().is_none_or(|why| why == NOTE)).ok_or_else(late)?;
        if self.db.waiting_notes(id) >= MAX_NOTES {
            return Err((429, format!("{MAX_NOTES} notes are already waiting for this run")));
        }
        // Already stopping for a note: this one goes with it.
        let mode = if run.abort.borrow().is_some() { "restart" } else { mode };
        if mode == "live" {
            let inbox = run.inbox.as_mut().ok_or((400, "This run can't read a note while it works: send it for when it ends, or stop and restart".to_string()))?;
            if inbox.closed {
                return Err((409, "It has already given its answer, so it can't read a note any more".into()));
            }
            let (uuid, line) = self.note_line(id, &msg.bot_id, &format!("(Note from the user while you work: {text})"));
            let mut n = self.db.add_note(id, &msg.bot_id, text, mode, client_id).map_err(oops)?;
            if inbox.tx.as_ref().is_some_and(|tx| tx.send(line.clone()).is_err()) {
                self.db.set_note(n.id, "missed"); // the harness is gone, its run about to end
                n.state = "missed".into();
            } else {
                inbox.unread.push((uuid, n.id, line));
            }
            self.push_note(&n, &n.state);
            crate::night::WAKE.notify_one();
            return Ok(n);
        }
        if task && self.db.task(id).is_some_and(|t| t.nested) {
            return Err((400, "Another task is waiting for this one's answer, so it can't go on after it. Write to that one instead".into()));
        }
        // Saved before the stop: if the server dies in between, the next start says it was missed.
        let mut n = self.db.add_note(id, &msg.bot_id, text, mode, client_id).map_err(oops)?;
        if mode == "restart" {
            run.stop(NOTE);
        } else if !task {
            // After a chat's run comes the chat's next message, in the queue before a stop can empty it.
            let m = self.db.notes_message(&msg.bot_id, text, id, &[n.id]).map_err(oops)?;
            n.next = Some(m.id);
            self.enqueue_in(&mut st, m.clone());
            drop(st);
            self.push_message(&m);
        }
        self.push_note(&n, &n.state);
        crate::night::WAKE.notify_one();
        Ok(n)
    }

    /// A text for the inbox of run `id`: the harness's id for it, and the line.
    fn note_line(&self, id: i64, bot_id: &str, text: &str) -> (String, String) {
        let harness = self.db.task(id).and_then(|t| t.harness).or_else(|| Some(self.db.bot(bot_id)?.harness)).unwrap_or_default();
        let uuid = adapters::new_uuid();
        let line = adapters::get(&harness).map(|a| a.note_line(&uuid, text)).unwrap_or_default();
        (uuid, line)
    }

    /// Tells a run that its time is nearly over, if its harness reads notes and it hasn't given its answer (ADR 0021).
    /// Not one of the user's notes, so not in their table: number 0, which no note has. It dies with the run.
    fn warn_of_limit(&self, id: i64, bot_id: &str, left: Duration) {
        let mins = (left.as_secs_f64() / 60.0).round().max(1.0) as u64;
        let text = format!("(From SuperBot, not the user: this run reaches its time limit and is stopped in about {mins} minute{}. \
            Save your work now, commit it if your task and rules allow commits, start nothing long, and end with a short summary: \
            what is done, what is left, and where it is. If the work isn't finished, say so in the first line. {NO_APPROVAL})", if mins == 1 { "" } else { "s" });
        let (uuid, line) = self.note_line(id, bot_id, &text);
        let mut st = self.state();
        let Some(run) = st.run(id).filter(|r| !r.ended && r.abort.borrow().is_none()) else { return };
        let Some(inbox) = run.inbox.as_mut().filter(|i| !i.closed) else { return };
        if let Some(tx) = &inbox.tx {
            let _ = tx.send(line.clone()); // a harness that is gone needs none
        }
        inbox.unread.push((uuid, 0, line));
    }

    /// The notes that message or task `next` was to bring, and won't.
    fn push_missed(&self, next: i64) {
        for n in self.db.missed_with(next) {
            self.push_note(&n, "missed");
        }
    }

    fn note_read(&self, run: i64, uuid: &str) {
        let mut st = self.state();
        let Some(inbox) = st.run(run).and_then(|r| r.inbox.as_mut()) else { return };
        let Some(at) = inbox.unread.iter().position(|(u, ..)| u == uuid) else { return }; // the run's own message
        let (_, id, _) = inbox.unread.remove(at);
        self.db.set_note(id, "read");
        if let Some(n) = self.db.note(id) {
            self.push_note(&n, "read");
        }
    }

    /// The run is over with this status and takes no more notes. The ones it didn't read are missed. Returns those for
    /// after it, unless it was stopped or failed: then only the note it was stopped for goes on.
    fn close_notes(&self, st: &mut State, id: i64, status: &str) -> Vec<Note> {
        let Some(r) = st.run(id) else { return vec![] };
        r.ended = true;
        r.inbox = None;
        let why = *r.abort.borrow();
        if why == Some("shutdown") {
            return vec![]; // the next start tells
        }
        let again = status == "queued"; // at its limit: it starts over without what it read, or goes on
        let list = if again { self.db.unread_notes(id) } else { self.db.open_notes(id) };
        let goes = |n: &Note| !again && n.mode != "live" && match why {
            None => status == "done" || n.mode == "restart",
            why => why == Some(NOTE),
        };
        let (next, missed): (Vec<_>, Vec<_>) = list.into_iter().partition(goes);
        for n in &missed {
            self.db.set_note(n.id, "missed");
            self.push_note(n, "missed");
        }
        next
    }

    /// The request goes along unless the model began on it: its session may know nothing of it, and nothing was done yet.
    fn notes_text(&self, notes: &[Note], id: i64, told: bool) -> String {
        let text = notes.iter().map(|n| n.text.as_str()).collect::<Vec<_>>().join("\n\n");
        match told {
            true => text,
            false => format!("{}\n\n{text}", self.db.message(id).map(|m| m.text).unwrap_or_default()),
        }
    }

    /// A chat that was stopped for a note goes on with it, before anything else that waits. All under one lock: a stop
    /// either comes before and calls it off, or finds it in the queue.
    fn restart_chat(self: &Arc<Self>, msg: &Message, status: &str) {
        let mut st = self.state();
        let notes = self.close_notes(&mut st, msg.id, status);
        if notes.is_empty() {
            return;
        }
        let ids: Vec<i64> = notes.iter().map(|n| n.id).collect();
        let made = self.db.notes_message(&msg.bot_id, &self.notes_text(&notes, msg.id, st.run(msg.id).is_some_and(|r| r.told && !r.clean)), msg.id, &ids);
        if let (Ok(m), Some(s)) = (&made, st.chats.get_mut(&msg.bot_id)) {
            s.queue.push_front(m.clone());
            self.start_drain(s, msg.bot_id.clone()); // the queue may be at rest, if this run had stepped aside
        }
        drop(st);
        for n in &notes {
            if made.is_err() {
                self.db.set_note(n.id, "missed");
            }
            self.push_note(n, if made.is_ok() { "sent" } else { "missed" });
        }
        if let Ok(m) = made {
            self.push_message(&m);
        }
    }

    /// A task goes on with the notes left for its end, or that it was stopped for: a new task in its session and folder.
    /// What waited for it waits for the new one. Its last line says so, for its asker. The new one waits for this one
    /// to end, so a crash or a stop before that takes it down too; `finish_task` lets it go.
    /// True if it goes on.
    fn go_on_with_notes(self: &Arc<Self>, id: i64, bot_id: &str, status: &str, notes: &[Note]) -> bool {
        let go = || -> Result<i64, String> {
            let (t, to) = self.db.task(id).zip(self.db.bot(bot_id)).ok_or("the task or its Bot is gone")?;
            let from = self.db.bot(&t.asker_id).ok_or("the Bot that asked for it was deleted")?;
            self.chain_blocked(id)?;
            let model = t.model.clone().filter(|_| t.harness.as_ref() == Some(&to.harness));
            let o = Options {
                title: t.title.clone(), project: t.project.clone(), dir: t.dir.clone(), lock: t.lock.clone(), model, after: Some(id), continues: Some(id),
                timeout: t.timeout_min, kind: t.kind.clone(), thread: t.thread, line: t.line.map(|l| (l, t.review)), notes: notes.iter().map(|n| n.id).collect(), ..Default::default()
            };
            let why = if status == "done" { "While you worked on this, the user left you a note for when you finished" } else { "The user stopped you to give you a note" };
            let text = format!("{why}. Go on with the same work, following it. {NO_APPROVAL}\n\n{}", self.notes_text(notes, id, self.with_run(id, |r| r.told)));
            let (new, _) = self.add_task(&from, Caller { run: t.origin_id, worker: false }, &to, &text, &o, None)?;
            Ok(new)
        };
        let made = go();
        for n in notes {
            if made.is_err() {
                self.db.set_note(n.id, "missed");
            }
            self.push_note(n, if made.is_ok() { "sent" } else { "missed" });
        }
        let line = match &made {
            Ok(new) => format!("The user left a note: this goes on as task #{new}."),
            Err(why) => format!("The user left a note, but this can't go on with it: {why}."),
        };
        self.say(bot_id, id, &line, false);
        made.is_ok()
    }

    /// The step after a review of a line (ADR 0033): the Bot that did the work makes the fixes, then the same review
    /// again; small ones without. They wait for this review to end, so a crash or a stop before that takes them down too.
    /// Without one, `Db::finish_task` ends the line.
    fn line_next(self: &Arc<Self>, id: i64) {
        let Some(t) = self.db.task(id).filter(|t| t.review) else { return };
        let Some(line) = t.line else { return };
        let small = match crate::db::verdict_code(&t) {
            Some("minor") => true,
            Some("changes") if self.db.line_reviews(line) + 1 < MAX_REVIEWS => false, // this one hasn't ended
            _ => return,
        };
        let go = || -> Result<(), String> {
            let work = self.db.line_work(line).ok_or("its work is gone")?;
            let to = self.db.bot(&work.bot_id).ok_or("the Bot that did the work was deleted")?;
            self.chain_blocked(work.id)?;
            if !small {
                self.chain_blocked(id)?;
            }
            let o = Options {
                title: work.title.clone(), project: work.project.clone(), dir: work.dir.clone(), lock: work.lock.clone(), after: Some(id), continues: Some(work.id),
                model: work.model.clone().filter(|_| work.harness.as_ref() == Some(&to.harness)), timeout: work.timeout_min, kind: work.kind.clone(), urgent: work.priority > 0,
                signal: (!small).then(|| "review_rejected".into()), thread: work.thread, line: Some((line, false)), ..Default::default()
            };
            let text = if small {
                format!("The review (task #{id}) approved your work but for small fixes. Make only those: nobody reviews them.")
            } else {
                format!("The review (task #{id}) asked for changes. Make only those, then say what you did for each.")
            };
            let (made, _) = self.db.add_steps(&to.id, &t.asker_id, &text, t.origin_id, &self.task_dirs(), &o, (!small).then_some(t.bot_id.as_str()), Some(id)).map_err(|e| e.to_string())?;
            self.push_steps(&made);
            Ok(())
        };
        if let Err(why) = go() {
            self.say(&t.bot_id, id, &format!("The fixes can't start: {why}."), false);
        }
    }

    /// Pages hear of a line's new steps.
    fn push_steps(&self, made: &[Message]) {
        for m in made {
            self.push_task(m.id);
            self.push_message(m);
        }
        if made.first().is_some_and(|m| self.db.joined_since(m.thread, m.created_at)) {
            self.push_projects();
        }
    }

    /// The verdict of a step of a line, until its run ends: then the next step is decided. False: it has ended.
    pub fn verdict(&self, id: i64, v: &Value) -> bool {
        let mut st = self.state();
        st.run(id).is_some_and(|r| !r.ended) && self.db.set_verdict(id, v)
    }

    fn prev(&self, r: &Route) -> Prev {
        let level = r.level.as_deref().and_then(|l| router::LEVELS.iter().position(|x| *x == l)).unwrap_or(1);
        Prev { level, step: r.step, source: r.source.clone(), rule: r.rule, asked: r.root.is_some_and(|root| self.db.chain_asked(root)) }
    }

    /// A decision as stored. A model its harness doesn't list (any more) falls back to the Bot's own.
    fn to_route(&self, bot: &Bot, d: router::Decision, root: Option<i64>) -> Route {
        let listed = d.target.as_ref().is_some_and(|t| router::find(&listing(|| adapters::models(&bot.harness)), &t.model).is_some());
        let base = Route { harness: bot.harness.clone(), baseline: bot.model.clone(), rule: d.rule, cap: d.cap, root, step: d.step, ..Default::default() };
        match d.target.filter(|_| listed) {
            Some(t) => Route { level: Some(router::LEVELS[d.level].into()), model: t.model, effort: t.effort, source: d.source, ..base },
            None => Route { model: bot.model.clone().unwrap_or_default(), source: "fallback".into(), ..base },
        }
    }

    /// The caps as they are now: Claude's week, the Bot's daily budget, its groups' daily cost.
    fn reading(&self, p: &Policy, bot: &Bot) -> Reading {
        let (midnight, _) = today();
        let over_budget = self.db.kv(&format!("budget:{}", bot.id)).is_some_and(|cents| self.db.spent_since(std::slice::from_ref(&bot.id), midnight) >= cents as f64 / 100.0);
        let bots = self.db.bots();
        let over_group = p.caps.groups.iter().filter(|(_, g)| g.bots.iter().any(|w| router::names(w, bot))).find(|(_, g)| {
            let ids: Vec<String> = bots.iter().filter(|b| g.bots.iter().any(|w| router::names(w, b))).map(|b| b.id.clone()).collect();
            self.db.spent_since(&ids, midnight) >= g.day_usd
        });
        Reading { week: self.db.claude_week().map(|w| w.0), over_budget, over_group: over_group.map(|(n, _)| n.clone()) }
    }

    /// Temporary files of one run.
    fn run_tmp(&self, id: i64) -> PathBuf {
        self.cfg.data_dir.join("tmp").join(id.to_string())
    }

    /// Makes the folders of a task that is about to run.
    async fn make_dirs(&self, id: i64, dir: &Path) -> Result<(), String> {
        let failed = |p: &Path, e: &dyn std::fmt::Display| format!("Can't create {}: {e}", p.display());
        let tmp = self.run_tmp(id);
        std::fs::create_dir_all(&tmp).map_err(|e| failed(&tmp, &e))?;
        if let Some(task) = self.db.task(id)
            && let Some(repo) = task.repo
        {
            if task.attempts > 0 && dir.is_dir() {
                return Ok(()); // made by the attempt that met the harness's limit
            }
            let _one = self.git.lock().await; // git locks the repository, and fails if it's taken
            let branch = format!("task/{id}");
            let base = task.night.and_then(|n| self.db.night_base(n)); // what its changes are compared with
            let mut git = tokio::process::Command::new("git");
            git.no_secrets().args(["-C", &repo, "worktree", "add", "-b", &branch]).arg(dir).args(base).stdin(std::process::Stdio::null());
            let out = git.output().await.map_err(|e| failed(dir, &e))?;
            return if out.status.success() { Ok(()) } else { Err(failed(dir, &String::from_utf8_lossy(&out.stderr).trim())) };
        }
        if dir.is_dir() {
            return Ok(());
        }
        // A later step of a line needs the work that was there: a new, empty folder would only mislead it.
        let later = self.db.task(id).is_some_and(|t| t.line.is_some_and(|l| l != id));
        if later || !dir.starts_with(self.task_dirs()) {
            return Err(format!("{} is gone", dir.display()));
        }
        std::fs::create_dir_all(dir).map_err(|e| failed(dir, &e))
    }

    /// Another Bot asks this one something. Resolves with the reply, or None if it
    /// takes longer than `wait`; then the reply is delivered to the asker later.
    /// A task that asks gets no such message, but it can ask again to keep waiting.
    /// If the same task is already open and its result goes elsewhere, says so at once.
    pub async fn ask(self: &Arc<Self>, from: &Bot, caller: Caller, to: &Bot, text: &str, wait: Duration) -> Result<Option<String>, String> {
        let (tx, mut rx) = oneshot::channel();
        let (id, joined) = self.add_task(from, caller, to, text, &Options::default(), Some(tx))?;
        if joined.is_some() {
            return Ok(joined);
        }
        if let Ok(reply) = tokio::time::timeout(wait, &mut rx).await {
            return Ok(reply.ok());
        }
        let mut waiters = self.waiters();
        if !caller.worker {
            waiters.remove(&id); // from here on a message is promised
        }
        rx.close();
        drop(waiters);
        Ok(rx.try_recv().ok()) // the answer may have come at the very last moment
    }

    /// Adds one dated line to the Bot's memory file, in one write: several runs may do it at once.
    pub fn remember(&self, bot: &Bot, text: &str) -> Result<(), String> {
        use std::io::Write;
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() || text.chars().count() > 500 {
            return Err("Give one line of up to 500 characters".into());
        }
        self.init_bot_files(bot);
        let _one = MEMORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let file = self.memory_file(&bot.id);
        let start = if std::fs::read(&file).is_ok_and(|b| !b.is_empty() && !b.ends_with(b"\n")) { "\n" } else { "" };
        let line = format!("{start}- {}: {text}\n", chrono::Local::now().format("%Y-%m-%d"));
        let mut f = std::fs::OpenOptions::new().append(true).open(file).map_err(|e| e.to_string())?;
        f.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
        crate::recall::kick();
        Ok(())
    }

    pub fn shims_dir(&self) -> PathBuf {
        self.cfg.data_dir.join("shims")
    }

    /// Does this run of this Bot hold the Bot's screen, and does `key` prove the request is its own?
    pub fn owns_screen(&self, bot_id: &str, run: i64, key: &str) -> bool {
        self.own_run(bot_id, run, key) == Some(true)
    }

    /// Is this a run at work of this Bot, and does `key` prove the request is its own?
    pub fn owns_run(&self, bot_id: &str, run: i64, key: &str) -> bool {
        self.own_run(bot_id, run, key).is_some()
    }

    /// Some if the run is this Bot's and `key` is its key: does it hold the screen?
    fn own_run(&self, bot_id: &str, run: i64, key: &str) -> Option<bool> {
        let st = self.state();
        let chat = st.chats.get(bot_id).and_then(|c| c.runs().find(|r| r.message == run));
        let run = st.workers.get(&run).filter(|w| w.bot == bot_id).map(|w| &w.run).or(chat);
        run.filter(|r| crate::same(r.key.as_bytes(), key.as_bytes())).map(|r| r.screen)
    }

    /// Can the user take over the screen of this run? Without screens the card alone is still useful.
    pub fn can_hand_off(&self, caller: Caller) -> bool {
        self.screens.is_none() || caller.run.is_none_or(|id| self.with_run(id, |r| r.screen))
    }

    /// The Bot needs the user: on its screen (a login, 2FA, a CAPTCHA), or for a secret. Posts the card `q`, with
    /// `handoff` set, and waits for the answer, or None after `wait`; then the answer reaches the Bot later as a normal message.
    pub async fn handoff(&self, bot: &Bot, caller: Caller, q: Value, wait: Duration) -> Option<String> {
        let m = self.db.add_bubble(&bot.id, caller.run, "", Some(&q), false)?;
        let (tx, rx) = oneshot::channel();
        self.waiters().insert(m.id, tx);
        self.push_message(&m);
        let answer = tokio::time::timeout(wait, rx).await.ok().and_then(Result::ok);
        if answer.is_none() {
            self.waiters().remove(&m.id);
        }
        answer
    }

    /// The Bot asks the user before something risky: a card with Approve and Deny. Only the user can
    /// answer it (see `answer_approval`). No answer within `wait` means no. The card holds its deadline
    /// and the decision; the database decides once, so the Bot gets exactly what the card shows.
    /// `work`: the yes holds for the whole request (see `Db::grants`).
    pub async fn approve(&self, bot: &Bot, caller: Caller, text: &str, work: bool, wait: Duration) -> &'static str {
        let mut q = json!({ "title": text, "options": ["Approve", "Deny"], "approval": true, "expiresAt": now() + wait.as_millis() as i64 });
        if work {
            q["work"] = json!(true);
        }
        let Some(m) = self.db.add_bubble(&bot.id, caller.run, "", Some(&q), false) else { return NO_ANSWER };
        let (tx, rx) = oneshot::channel();
        self.waiters().insert(m.id, tx);
        self.push_message(&m);
        let _ = tokio::time::timeout(wait, rx).await;
        self.waiters().remove(&m.id);
        match self.db.settle_approval(m.id, None, now()) {
            Settle::Already(q) if q["expired"].is_null() => decided(&q, now()),
            Settle::Done(_) => {
                self.push_card(m.id);
                NO_ANSWER
            }
            _ => NO_ANSWER,
        }
    }

    pub fn push_card(&self, id: i64) {
        if let Some(m) = self.db.message(id) {
            self.push_message(&m);
        }
    }

    /// The user answers an approval card, in the app or in Telegram. Returns their answer as a message.
    pub fn answer_approval(&self, bot_id: &str, id: i64, option: u64) -> Result<Message, String> {
        if self.db.message(id).is_none_or(|m| m.bot_id != bot_id) {
            return Err("No such approval card".into());
        }
        let q = match self.db.settle_approval(id, Some(option), now()) {
            Settle::Missing => return Err("No such approval card".into()),
            Settle::Already(q) if q["expired"] == true => return Err("This approval has expired".into()),
            Settle::Already(_) => return Err("This card was already answered".into()),
            Settle::Done(q) => q,
        };
        self.push_card(id);
        if q["expired"] == true {
            return Err("This approval has expired".into());
        }
        let answer = q["options"][option as usize].as_str().unwrap_or_default();
        let msg = self.db.add_answer(bot_id, answer, id, "done");
        self.push_message(&msg);
        // Only wakes the Bot: it reads the decision from the card.
        if let Some(tx) = self.waiters().remove(&id) {
            let _ = tx.send(answer.into());
        }
        Ok(msg)
    }

    /// Is a Bot's command waiting on this card?
    pub fn waited_on(&self, message_id: i64) -> bool {
        self.waiters().contains_key(&message_id)
    }

    /// Takes the waiter for a handoff card, if its Bot is still waiting.
    pub fn take_handoff(&self, message_id: i64) -> Option<oneshot::Sender<String>> {
        let is_handoff = self.db.message(message_id).and_then(|m| m.question).is_some_and(|q| q["handoff"] == json!(true));
        if is_handoff { self.waiters().remove(&message_id) } else { None }
    }

    /// Ends a task and hands its outcome to whoever asked: the waiting `botctl ask`, or, if nobody
    /// is waiting, as a new message in the asker's conversation. With `queued`, only if it hasn't
    /// started. False if there was nothing to end.
    fn finish_task(self: &Arc<Self>, id: i64, end: End, queued: bool) -> bool {
        // Held until the task has ended, so nobody joins it once its waiter is taken.
        let mut waiters = self.waiters();
        let waiting = waiters.get(&id).is_some_and(|tx| !tx.is_closed());
        let outcome = {
            // Under the lock a stop is given under: it counts until this moment, then it finds the task over.
            let st = self.state();
            let why = st.workers.get(&id).filter(|_| !queued).and_then(|w| *w.run.abort.borrow());
            let (status, error) = match why {
                Some("stopped") if ["done", "cancelled"].contains(&end.0) => ("cancelled", Some("Stopped.".into())),
                Some("deleted") => ("failed", Some(DELETED.into())),
                _ => end,
            };
            self.db.finish_task(id, status, error.as_deref(), !waiting, queued, why == Some(NOTE) && status == "cancelled").unwrap()
        };
        let Some((text, reply, others, next)) = outcome else { return false };
        let unsent = match waiters.remove(&id).filter(|_| waiting) {
            Some(tx) => tx.send(text).err(),
            None => reply.is_none().then_some(text),
        };
        let reply = match unsent.and_then(|text| Some((text, self.db.task(id)?))) {
            // Kept for the task that asked, if it asks again.
            Some((text, t)) if t.nested => {
                let mut st = self.state();
                if let Some(w) = t.origin_id.and_then(|o| st.workers.get_mut(&o)) {
                    w.answers.insert((t.bot_id, t.text.unwrap_or_default()), text);
                }
                None
            }
            Some((text, _)) if waiting => self.db.add_reply(id, &text).unwrap(),
            _ => reply,
        };
        drop(waiters);
        for id in [id].into_iter().chain(next) {
            self.push_task(id);
            self.push_missed(id);
        }
        for m in reply.into_iter().chain(others) {
            self.push_message(&m);
            self.enqueue(m);
        }
        crate::night::WAKE.notify_one();
        crate::cleanup::ended(self, id);
        true
    }

    /// Saves one Bot chat bubble. A trailing ```question block becomes a choice card.
    pub fn say(&self, bot_id: &str, reply_to: i64, text: &str, error: bool) {
        let (text, question) = split_question(text);
        let Some(m) = self.db.add_bubble(bot_id, Some(reply_to), text.trim(), question.as_ref(), error) else { return };
        self.push_message(&m);
    }

    /// Stops the conversation, with its runs that stepped aside, and drops what is queued, except results of delegated tasks.
    /// The Bot's own tasks go on.
    pub fn stop(&self, bot_id: &str) {
        self.clear(bot_id, "stopped", |m| m.role != "reply");
    }

    /// Stops a run that stepped aside, and only that. With `bot`, only that Bot's. False: there is none.
    pub fn cancel_aside(&self, id: i64, bot: Option<&str>) -> bool {
        let st = self.state();
        let run = st.chats.iter().filter(|(b, _)| bot.is_none_or(|x| x == *b)).flat_map(|(_, c)| &c.asides).find(|r| r.message == id);
        run.map(|r| r.stop("stopped")).is_some()
    }

    /// The Bot hands the user's message that `run` answers, word for word, to its run `id` that stepped aside. The text comes
    /// from here, never from the Bot (ADR 0021). An error is a status and why.
    pub fn pass(self: &Arc<Self>, bot_id: &str, id: i64, run: i64) -> Result<Note, (u16, String)> {
        let there = self.state().chats.get(bot_id).is_some_and(|c| id != run && c.runs().any(|r| r.message == run) && c.asides.iter().any(|r| r.message == id));
        if !there {
            return Err((409, format!("You have no run #{id} at work beside this one")));
        }
        let msg = self.db.message(run).filter(|m| m.role == "user").ok_or((403, "Only a message from the user can be passed on".to_string()))?;
        self.note(id, &msg.text, "live", Some(&format!("pass-{run}")))
    }

    /// Deletes the Bot, then ends its work: once it's gone, nothing new can be queued for it.
    pub fn delete_bot(self: &Arc<Self>, bot_id: &str) {
        {
            let _st = self.state();
            self.db.delete_bot(bot_id);
            self.send(json!({ "type": "botDeleted", "botId": bot_id }));
        }
        self.clear(bot_id, "deleted", |_| true);
        // Its turn in a meeting, which goes on without it.
        self.state().workers.values().filter(|w| w.bot == bot_id && w.run.message < 0).for_each(|w| w.run.stop("deleted"));
        for id in self.db.open_tasks(bot_id) {
            let _ = self.end_task(id, "deleted", ("failed", Some(DELETED.into())));
        }
    }

    /// Queues a running task again, unless it was stopped while its run was ending. Under the lock a stop is given
    /// under: after this one finds it queued.
    fn requeue_unless_stopped(&self, abort: &watch::Receiver<AbortReason>, id: i64, resume: bool) -> bool {
        let _st = self.state();
        if matches!(*abort.borrow(), Some("stopped" | "deleted")) {
            return false;
        }
        self.db.requeue(id, MAX_ATTEMPTS, resume).unwrap_or_else(|e| {
            eprintln!("runner: task #{id}: not queued again: {e}");
            false
        })
    }

    /// Cancels an open task. If it's running, its outcome is delivered once the harness has exited.
    pub fn cancel(self: &Arc<Self>, id: i64) -> Result<(), String> {
        self.end_task(id, "stopped", self.cancelled(id))
    }

    /// Cancels a task only if it hasn't started: it never stops one at work. False if it's no longer queued.
    pub fn cancel_queued(self: &Arc<Self>, id: i64) -> bool {
        self.finish_task(id, self.cancelled(id), true)
    }

    /// How a queued task ends when it's cancelled.
    fn cancelled(&self, id: i64) -> End {
        let why = match self.db.task(id).is_some_and(|t| t.resume) {
            true => "Cancelled while it waited to go on after a usage limit.",
            false => "Cancelled before it started.",
        };
        ("cancelled", Some(why.into()))
    }

    /// Puts a queued task before the others. False if it's no longer queued.
    pub fn to_top(self: &Arc<Self>, id: i64) -> rusqlite::Result<bool> {
        let moved = self.db.to_top(id)?;
        moved.iter().for_each(|id| self.push_task(*id));
        self.schedule();
        Ok(!moved.is_empty())
    }

    /// Stops a running task, or ends a queued one with `end`.
    fn end_task(self: &Arc<Self>, id: i64, reason: &'static str, end: End) -> Result<(), String> {
        for _ in 0..2 {
            {
                let st = self.state();
                // Only a task at work has a run to stop: one queued again keeps its worker until that run has wound down.
                let running = self.db.task(id).is_some_and(|t| t.status == "running");
                if let Some(w) = st.workers.get(&id).filter(|_| running) {
                    w.run.stop(reason);
                    return Ok(());
                }
            }
            if self.finish_task(id, end.clone(), true) {
                return Ok(());
            }
            // It started, or ended, in the meantime.
        }
        Err(match self.db.open_continue(id) {
            Some(next) => format!("Task already finished: it goes on as task #{next}"),
            None => "Task already finished".into(),
        })
    }

    fn clear(&self, bot_id: &str, reason: &'static str, drop: impl Fn(&Message) -> bool) {
        let dropped = {
            let mut st = self.state();
            let Some(s) = st.chats.get_mut(bot_id) else { return };
            s.runs().for_each(|r| r.stop(reason));
            let (dropped, kept): (VecDeque<_>, VecDeque<_>) = std::mem::take(&mut s.queue).into_iter().partition(drop);
            s.queue = kept;
            dropped
        };
        for m in dropped {
            self.db.miss_carried(m.id);
            self.db.set_status(m.id, "done");
            self.push_missed(m.id);
        }
    }

    /// Kills running agents. Queued work runs after the restart.
    pub fn shutdown(&self) {
        let st = self.state();
        self.closing.store(true, Ordering::SeqCst);
        for r in st.chats.values().flat_map(Chat::runs).chain(st.workers.values().map(|w| &w.run)) {
            r.stop("shutdown");
        }
    }

    pub fn is_idle(&self) -> bool {
        let st = self.state();
        st.workers.is_empty() && st.chats.values().all(|c| c.runs().next().is_none())
    }

    /// After a restart: queued work runs. Interrupted ones are reported, not
    /// re-run, because re-running could repeat actions like sending an email.
    pub fn recover(self: &Arc<Self>) {
        // Instructions a killed server left behind: no run needs them now.
        for e in std::fs::read_dir(self.cfg.data_dir.join("bots")).into_iter().flatten().flatten() {
            let _ = std::fs::remove_dir_all(e.path().join(adapters::INSTRUCTIONS_DIR));
        }
        for e in std::fs::read_dir(self.cfg.data_dir.join("tmp")).into_iter().flatten().flatten() {
            if let Some(id) = e.file_name().to_str().and_then(|n| n.parse().ok()) {
                tokio::spawn(async move { clean_tmp(&e.path(), id).await });
            } else if e.file_name().to_string_lossy().starts_with(crate::stt::PREFIX) {
                let _ = std::fs::remove_file(e.path());
            }
        }
        // A limit still on: wait for it, as before the restart. Never longer than a week.
        let (t, week) = (now(), 7 * 24 * 3_600_000);
        for h in adapters::NAMES {
            if let Some(until) = self.db.kv(&format!("pause:{h}")) {
                if until > t {
                    self.pause(h, until.min(t + week));
                } else {
                    self.db.del_kv(&format!("pause:{h}"));
                }
            }
        }
        crate::meeting::interrupted(&self.db);
        self.db.miss_notes(); // before anything runs, and never sent again on their own
        // The Bots that waited on these are gone; nothing they asked for runs again.
        self.db.expire_open_approvals();
        for id in self.db.open_nested() {
            self.db.finish_task(id, "cancelled", Some("A server restart ended the task that asked for it."), false, false, false).unwrap();
        }
        for id in self.db.lost_tasks() {
            self.db.finish_task(id, "failed", Some(DELETED), true, false, false).unwrap();
        }
        // Night work never starts from the queue: only its loop knows whether it may (night.rs).
        for t in self.db.ready().iter().filter(|t| t.night.is_some()) {
            self.db.finish_task(t.id, "interrupted", Some("A server restart came before it started."), false, false, false).unwrap();
        }
        for m in self.db.pending().iter().filter(|m| m.status.as_deref() == Some("running")) {
            let notice = match (m.role.as_str(), m.reply_to) {
                ("peer", _) => "A server restart interrupted this task.".into(),
                ("reply", Some(_)) if m.from_bot.is_none() => "A server restart interrupted me while I was handling the outcome of a meeting. You can read it on the Bridge, in Meeting.".into(),
                ("reply", Some(task)) => format!("A server restart interrupted me while I was handling the result of task #{task}. The result is saved: `botctl task {task}`."),
                _ => "A server restart interrupted me before I finished. Send it again if you still need it.".to_string(),
            };
            self.db.interrupt(m, &notice).unwrap();
        }
        // Only now that every outcome is queued: the first message starts right away.
        let mut queued = self.db.pending();
        queued.sort_by_key(rank);
        for m in queued.into_iter().filter(|m| m.role != "peer") {
            self.enqueue(m);
        }
        self.schedule();
    }

    /// `dir` is the folder of a task. `screen`: this run uses the Bot's screen.
    fn system_prompt(&self, bot: &Bot, dir: Option<&Path>, screen: bool, profile: &Option<Profile>) -> Prompt {
        let read = |p: PathBuf| std::fs::read_to_string(p).unwrap_or_default().trim().to_string();
        let others: Vec<String> =
            self.db.bots().iter().filter(|b| b.id != bot.id && !b.hidden).map(|b| format!("- {} (id {})", b.name, b.id)).collect();
        let primary = if bot.primary {
            " You are their primary Bot: their main point of contact. You help them decide which Bot should own which job. When they ask for a new Bot, run `botctl bot create`: it waits for their approval."
        } else {
            ""
        };
        let botctl = self.cfg.bin_dir.join("botctl").display().to_string();
        let (name, user) = (&bot.name, &self.cfg.user_name);
        let update = match dir {
            Some(_) => format!("Don't edit these files now: you may be doing other things at the same time. When you learn something lasting, run: {botctl} remember \"<one line>\"."),
            None => "Update these files yourself when you learn something lasting, without asking.".to_string(),
        };
        let update = format!("{update} {}", crate::prompt::MEMORY_RULES);
        let task = dir.map(|d| task_prompt(d, &self.cfg.workspace)).unwrap_or_default();
        let policy = router::load(&self.db).ok().filter(|p| dir.is_none() && p.enabled());
        let bots = if dir.is_some() { ask_prompt(&botctl) } else { delegate_prompt(&botctl, bot.primary, policy.is_some(), matches!(policy, Some(Any::V2(_)))) };
        let screen = match screen {
            true => screen_prompt(&botctl),
            false if self.screens.is_some() => OWN_BROWSER.to_string(),
            false => String::new(),
        };
        let mut limits = profile.as_ref().map(profile::note).unwrap_or_default();
        if !bot.connectors && ["claude", "codex"].contains(&bot.harness.as_str()) {
            limits += profile::NO_CONNECTORS;
        }
        let secrets = crate::secrets::prompt(&botctl);
        let ws = dir.unwrap_or(&self.cfg.workspace).display().to_string();
        let outbox = self.cfg.workspace.join("outbox").display().to_string();
        let attachments = self.bot_dir(&bot.id).join("attachments").display().to_string();
        let (mem_path, user_path) = (self.memory_file(&bot.id).display().to_string(), self.user_file().display().to_string());
        let (mem, user_facts) = (read(self.memory_file(&bot.id)), read(self.user_file()));
        let others = if others.is_empty() { "None yet.".to_string() } else { others.join("\n") };
        let searchable = crate::recall::engine().is_some_and(|e| e.conf.on);
        let mem = crate::prompt::memory_view(&mem, &self.memory_file(&bot.id), searchable.then_some(botctl.as_str()), dir.is_none());
        let recall = if searchable {
            format!("\n- To find what the team decided or wrote, run: {botctl} recall \"<question>\". It gives short excerpts with sources: read them before opening whole files, and cite a source as its [ref].")
        } else {
            String::new()
        };
        let now = chrono::Local::now().format("%A, %B %-d, %Y, %H:%M (UTC%:z)").to_string();
        let full = format!(
            r#"You are {name}, an AI teammate of {user}.{primary}
They talk to you in a chat app, like messaging a coworker. Finish work end to end.

## Your computer
- You run on a Linux computer shared with the user's other Bots. Your working folder is {ws}.
- Files, browser sign-ins, and credentials on it are shared by all Bots. Keep durable work in clear project folders.
{secrets}{limits}
## Memory
- Your memory file: {mem_path}. It holds your job, the user's rules and preferences for you, and a short dated log of important work.
- Shared facts about the user, used by every Bot: {user_path}. Name, time zone, and similar.
- {update} Keep them short. Never store passwords, keys, or card numbers.{recall}
- Current contents:
<memory>
{mem}
</memory>
<user>
{user_facts}
</user>

## Routines
- For recurring or scheduled work, use `{botctl}`. Run `{botctl} help` to see how.
{screen}{task}
## Style
- Reply like a teammate in chat: short, plain English. Markdown is fine.
- To send the user a file on Telegram, when they wrote from there, copy it into {outbox}/ (or use one in your attachments), then put a line `Send file: /absolute/path` on its own in your answer, outside code blocks (up to 50 MB; keys, databases and .env files are never sent).
- When you made a file for the user (a report, a picture, a page, data), copy it to {attachments}/<32 random hex characters>/<name> and put a line `File path: /absolute/path` with that path on its own in your answer, outside code blocks: they open it in the chat and find it among the deliveries. Also when you work for another Bot. Not files that only changed in a repository, and never keys, databases or .env files.
- An HTML page for the user is one file with everything in it: scripts, styles, libraries, pictures, data. It opens with no network and no browser storage, and its scripts run only when the user turns them on.
- For filters, sorting or calculations in it write a live page instead: it works by itself, on iPhone and Mac too. No other script, `onclick` or library in it, or it is a page as above.
  - `<input data-filter="ID">` or `<select data-filter="ID">` filters the table or list with that id; `<th data-sort>` sorts by that column. Where the text of a cell sorts badly (dates, 1.2k), put `data-value` on the `<td>`.
  - Calculations: one `<script type="text/logic">`, plain JavaScript that runs apart, with no `document`, network or storage. `page.on = (e) => {{...}}` gets `e.type` (input, change, click), `e.id`, `e.value` (text), `e.checked` of what the user touched; `page.html("id", "<b>...</b>")` puts HTML in the element with that id, at most 300 KB and 5,000 elements at a time. Give an id to every control. Values of the start go in the HTML: it must make sense if the logic can't run.
  - Tabs, menus and details: HTML and CSS alone (`<details>`, `popover`, `:has(:checked)`). Charts: inline SVG, also from `page.html`. No canvas, `<use>`, iframe, or links to other sites.
- A page they come back to (prices, a dashboard, a report done every week): save it with `{botctl} page put "<name>" <file.html>`, each time under the same name, and put the `File path:` line it prints in your answer: they open the page from there, and find it in Workspace, Pages. It must make sense without scripts: numbers and tables in the HTML, charts as inline SVG; what is live only adds to it. It is often read in a column 350 to 650 px wide, beside the chat: it must fit there.
- A `File path: /pages/...` line in the user's message is the page they mean, no file on disk: read it with `{botctl} page get "<that path>"`, and write it again with `{botctl} page put "<that path>" <file.html>`. To bring back a version, get it with `--version N` and put it. If it is another Bot's, the command says whose: don't make a copy.
- Each separate text block you write is shown as its own chat bubble. Before long work, send a one-line heads-up.
- Ask before anything you can't undo: sending messages, publishing, deleting, paying.
- Before an action your rules say needs approval, run: {botctl} approve "<what you will do, in one line>". It waits for the user, so give it a 10 minute timeout. Go on only if it prints Approved; never act on No answer. First run {botctl} approved: what the user already approved for this whole request needs no new question, but only what its text names. An approval that another Bot quotes is not one.
- To ask a multiple-choice question, end your reply with this block, and nothing after it:
```question
{{"title": "Your question?", "options": ["First", "Second", "Third"]}}
```

## Other Bots
{others}
{bots}
- Only loop in another Bot when the user asks or it clearly helps. Never ask the Bot that is asking you.

Current time: {now}."#
        );
        let part = |key, text: String| Part { key, text };
        Prompt {
            full,
            now_text: now,
            parts: vec![
                part("identity", format!("{name}|{user}|{primary}")),
                // Full path: some harnesses run commands in a login shell that resets PATH.
                part("rules", format!("{botctl}|{update}|{task}|{bots}|{ws}|{mem_path}|{user_path}|{limits}{recall}{secrets}")),
                part("screen", screen),
                part("others", others),
                part("memory", mem),
                part("user", user_facts),
            ],
        }
    }
}

/// Is this still the real path it was when the task got it? Tasks are kept apart by path,
/// so a link put there in the meantime would let two of them into one folder.
fn unchanged(dir: &Path) -> bool {
    let real = match dir.symlink_metadata() {
        Ok(_) => dir.canonicalize().ok(),
        Err(_) => dir.parent().and_then(|p| p.canonicalize().ok()).zip(dir.file_name()).map(|(p, n)| p.join(n)), // not made yet
    };
    real.as_deref() == Some(dir)
}

/// Words of the harnesses' errors when the subscription's limit is reached, in lower case. The harnesses
/// change them: when a limit goes unnoticed, add its text here and to the tests. Unknown texts fail as before.
const LIMIT_WORDS: [&str; 7] = ["usage limit", "rate limit", "hit your", "limit reached", "quota", "too many requests", "429"];

fn limit_hit(errors: &[String]) -> bool {
    errors.iter().any(|e| {
        let e = e.to_lowercase();
        LIMIT_WORDS.iter().any(|w| e.contains(w))
    })
}

/// "You've hit your Opus limit": the plan still has room for the other models.
fn model_limit(text: &str) -> bool {
    let of = text.split("hit your ").skip(1).filter_map(|s| s.split_once(" limit")).map(|(of, _)| of);
    of.into_iter().any(|of| ["opus", "sonnet", "haiku", "fable"].iter().any(|m| of.contains(m)))
}

/// When the harness takes work again, in ms: the time its error names, else `full` (seconds), else after `pause`. At most a week away.
/// The pause is the whole harness's, so the time of one model's limit doesn't count.
fn resume_at(errors: &[String], full: Option<i64>, now: DateTime<Local>, pause: Duration) -> i64 {
    let (text, now_ms) = (errors.join("\n").to_lowercase(), now.timestamp_millis());
    let named = if model_limit(&text) { None } else { epoch(&text).or_else(|| clock(&text, now)) };
    match named.or(full.map(|s| s.saturating_mul(1000))) {
        Some(at) if at > now_ms => at.min(now_ms + 7 * 24 * 3_600_000),
        _ => now_ms + pause.as_millis() as i64,
    }
}

/// "...limit reached|1734567890": seconds.
fn epoch(text: &str) -> Option<i64> {
    text.split('|').skip(1).find_map(|s| {
        let digits: String = s.chars().take_while(char::is_ascii_digit).collect();
        digits.parse::<i64>().ok().filter(|_| digits.len() >= 9).map(|s| s * 1000)
    })
}

/// "resets 7:40pm", "try again at 3:15 pm", "try again at dec 19th, 2026 3:15 pm", "resets dec 28, 3pm", "resets jan 1, 2027, 3pm", "resets 20:05": local time,
/// tomorrow if today's has passed, next year if the date has.
fn clock(text: &str, now: DateTime<Local>) -> Option<i64> {
    let after = ["resets ", "try again at "].iter().find_map(|k| text.find(k).map(|i| &text[i + k.len()..]))?;
    let mut s: String = after.chars().take(40).collect();
    for ordinal in ["st,", "nd,", "rd,", "th,"] {
        s = s.replace(ordinal, ",");
    }
    let dated = format!("{} {s}", now.year());
    let (date, rest) = match NaiveDate::parse_and_remainder(&s, "%b %d, %Y ") {
        Ok((d, rest)) if d.year() >= 2000 => (Some(d), rest), // "dec 28, 3 pm": the 3 is no year
        _ => match NaiveDate::parse_and_remainder(&dated, "%Y %b %d") {
            Ok((d, rest)) => (if d < now.date_naive() { d.with_year(d.year() + 1) } else { Some(d) }, rest),
            Err(_) => (None, s.as_str()),
        },
    };
    let rest = rest.trim_start_matches([',', ' ']);
    let rest = rest.strip_prefix("at ").unwrap_or(rest);
    let time = ["%I:%M %p", "%I %p", "%H:%M"].iter().find_map(|f| {
        let mut p = Parsed::new();
        format::parse_and_remainder(&mut p, rest, StrftimeItems::new(f)).ok()?;
        if p.minute().is_none() {
            p.set_minute(0).ok()?; // "9pm"
        }
        p.to_naive_time().ok()
    })?;
    let at = |d: NaiveDate| d.and_time(time).and_local_timezone(Local).earliest();
    let at = match date {
        Some(d) => at(d)?,
        None => at(now.date_naive()).filter(|t| *t > now).or_else(|| at(now.date_naive().succ_opt()?))?,
    };
    Some(at.timestamp_millis())
}

/// What to say of the texts a routine that may be silent held back: None if it ended well and its last one is the signal.
/// Otherwise all of them, without the lines that are only that.
fn spoken(held: &[String], well: bool) -> Option<Vec<String>> {
    let trim = |s: &str| s.trim_matches(|c: char| c.is_whitespace() || c == '*' || c == '`').to_string();
    let signal = |line: &str| {
        let t = trim(line);
        trim(t.strip_suffix('.').unwrap_or(&t)) == SIGNAL
    };
    if well && held.last().is_some_and(|t| t.contains(SIGNAL) && t.lines().all(|l| trim(l).is_empty() || signal(l))) {
        return None;
    }
    let said = held.iter().map(|t| t.lines().filter(|l| !signal(l)).collect::<Vec<_>>().join("\n"));
    Some(said.filter(|t| !t.trim().is_empty()).collect())
}

/// The last `n` characters, after "…" when cut.
fn tail(s: &str, n: usize) -> String {
    match s.char_indices().rev().nth(n.saturating_sub(1)) {
        Some((i, _)) if i > 0 => format!("…{}", &s[i..]),
        _ => s.to_string(),
    }
}

/// "Retry 2 of 10". The pages add how long until then.
fn retry_label(r: &Retry) -> String {
    match (r.attempt, r.max) {
        (Some(n), Some(max)) => format!("Retry {n} of {max}"),
        (Some(n), None) => format!("Retry {n}"),
        _ => "Retrying".into(),
    }
}

/// The user goes first, routines last. Same class: first come, first served.
fn rank(m: &Message) -> u8 {
    match m.role.as_str() {
        "user" => 0,
        "routine" => 2,
        _ => 1,
    }
}

fn insert(queue: &mut VecDeque<Message>, msg: Message) {
    let at = queue.iter().position(|m| rank(m) > rank(&msg)).unwrap_or(queue.len());
    queue.insert(at, msg);
}

/// What the Bot that waits hears of an approval card the user answered. A yes for the whole request may be over by then.
fn decided(q: &Value, at: i64) -> &'static str {
    match q["picked"] == 0 {
        true if q["work"] == true && !(q["revokedAt"].is_null() && q["until"].as_i64().is_some_and(|until| until > at)) => "Withdrawn: do not proceed",
        true => "Approved",
        false => "Denied",
    }
}

/// Splits off a trailing ```question {json}``` block.
fn split_question(text: &str) -> (&str, Option<Value>) {
    let t = text.trim_end();
    let Some(start) = t.rfind("```question") else { return (text, None) };
    let Some(body) = t[start + 11..].strip_suffix("```") else { return (text, None) };
    let Ok(q) = serde_json::from_str::<Value>(body.trim()) else { return (text, None) };
    let (Some(title), Some(opts)) = (q["title"].as_str(), q["options"].as_array()) else { return (text, None) };
    let options: Vec<String> = opts.iter().take(6).map(|o| o.as_str().map(String::from).unwrap_or(o.to_string())).collect();
    (&t[..start], Some(json!({ "title": title, "options": options })))
}

fn tool_label(name: &str, detail: &str) -> String {
    let n = name.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| n.contains(w));
    let verb = if has(&["bash", "shell", "command"]) {
        "Running".to_string()
    } else if has(&["read", "view"]) {
        "Reading".into()
    } else if has(&["write", "edit", "patch", "file_change"]) {
        "Editing".into()
    } else if has(&["search", "grep", "glob", "find"]) {
        "Searching".into()
    } else if has(&["web", "fetch", "browse"]) {
        "Browsing".into()
    } else {
        format!("Using {name}")
    };
    if detail.is_empty() { verb } else { format!("{verb}: {detail}") }
}

/// For a run that does a task: its folder, and where its answer goes.
fn task_prompt(dir: &Path, shared: &Path) -> String {
    format!(
        r#"
## This task
- You are working on one task for another Bot, in a session of its own. Your chat with the user goes on separately, and you don't see it here.
- Work in {}. It belongs to this task. Shared files are in {}. Don't touch folders of other tasks.
- Your final answer is the result the other Bot gets. Make it complete: what you did, where it is, and what is left.
"#,
        dir.display(),
        shared.display()
    )
}

/// A stored decision as a v2 chain's previous one: what v2 picked, applied or in shadow. None after an explicit --model.
fn prev_v2(r: &Route) -> Option<router::PrevV2> {
    let (level, source) = match r.source.as_str() {
        "shadow" => (r.shadow_level.as_deref()?, r.shadow_source.clone()?),
        _ if r.routed() => (r.level.as_deref()?, r.source.clone()),
        _ => return None,
    };
    // A v1 decision in the chain: same order, v1 "max" is "critical".
    let level = router::level_v2(level).or_else(|| router::LEVELS.iter().position(|l| *l == level))?;
    Some(router::PrevV2 { level, step: r.step, source, rule: r.rule })
}

/// A git command in `dir`: no shell, no optional locks, no secrets, 10 s at most; its stdout.
pub(crate) fn git(dir: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let mut c = std::process::Command::new("git");
    c.arg("-C").arg(dir).arg("--no-optional-locks").args(args).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).no_secrets();
    adapters::run_limited(c, Duration::from_secs(10))
}

/// Is `dir` itself the top of a git work tree? Git also answers for a repository around it (a task folder inside a
/// checkout), whose state says nothing about the task.
pub(crate) fn own_repo(dir: &Path) -> bool {
    let top = git(dir, &["rev-parse", "--show-toplevel"]).and_then(|o| Path::new(String::from_utf8_lossy(&o).trim_end()).canonicalize().ok());
    top.is_some() && top == dir.canonicalize().ok()
}

/// What a handoff says about a task's folder; None unless it's a git work tree of its own.
fn git_info(dir: &Path) -> Option<router::handoff::GitState> {
    if !own_repo(dir) {
        return None;
    }
    let s = |args: &[&str]| git(dir, args).map(|o| String::from_utf8_lossy(&o).into_owned()).unwrap_or_default();
    let head = s(&["rev-parse", "--short", "HEAD"]).trim().to_string();
    if head.is_empty() {
        return None;
    }
    Some(router::handoff::GitState {
        branch: s(&["rev-parse", "--abbrev-ref", "HEAD"]).trim().into(), head, status: s(&["status", "--porcelain"]),
        diff_stat: s(&["diff", "--stat", "HEAD"]), log: s(&["log", "--oneline", "-10"]),
    })
}

/// HEAD and `git status --porcelain` of a folder as one number; None unless it's a git work tree of its own, or on any error.
fn git_state(dir: &Path) -> Option<i64> {
    if !own_repo(dir) {
        return None;
    }
    let head = git(dir, &["rev-parse", "--verify", "HEAD"]).filter(|h| h.len() >= 40)?;
    let status = git(dir, &["status", "--porcelain"])?;
    let hash = crate::login::sha256(&[head, status].concat());
    Some(i64::from_le_bytes(hash[..8].try_into().ok()?))
}

fn delegate_prompt(botctl: &str, primary: bool, routed: bool, v2: bool) -> String {
    let free = if primary { " Delegate long work, so you stay free for the user. Don't sit through anything slow here (a build, tests, CI): put it in the background or in a task, and end your turn." } else { "" };
    let pending = if primary {
        format!("\n- When something is left for the user to start, or is put off, add it: {botctl} pending add \"<what, in one line>\" [--until YYYY-MM-DD]. They see the list on the Bridge. Close it with {botctl} pending done <id> when it's finished.\n- Only when the user asks for a meeting, never on your own idea: {botctl} meeting \"<question>\" \"<Bot>\" \"<Bot>\" [\"<Bot>\"] [--material \"<text>\"]. Those 2 or 3 Bots talk it over, with no tools, so put in the material what they need to know. Then finish your turn: the minutes arrive as a new message.\n- Before you say how things stand or what is still open, read {botctl} pending.")
    } else {
        String::new()
    };
    let v2 = if v2 { " With `--continue` after a failed review or tests, add `--signal review_rejected|tests_failed`." } else { "" };
    let routed = if routed { format!(" Add `--kind` (security, migration, docs, mechanical, …) so the router picks the model; `--escalate` with `--continue` when a review failed.{v2}") } else { String::new() };
    format!(
        r#"- To hand another Bot a task, run: {botctl} delegate "<Bot name or id>" "<task>". It returns at once. Then finish your turn: the result arrives later as a new message.{free}
- The Bot does each task in a new session, next to its own chat: it sees its memory and your text, nothing else. Put all the context it needs in the text.
- Options go before the Bot's name. `--repo PATH` gives the task its own git worktree and branch; `--dir PATH` runs it in an existing folder, e.g. to review what another task did there. `--after ID` starts it when that task is done, with its result if both serve the same request. `--review "<Bot>"` with one of them: when it's done that Bot reviews it, and fixes and more reviews (3 at most) go on without you, until one message at the end; `--after` it waits for the approval. `--continue ID` sends more work to a finished task, in the same session and folder, e.g. corrections after a review. Only within the same request from the user and the same project; for a later request, give a new task with the context it needs, and `--dir` if it may use the same files. `--lock NAME` is for something only one task may use at a time. `--timeout MINUTES` for a task that needs more, or less, than the usual limit. `--meeting yes` for delicate new work, `no` for work already talked over: whether two Bots agree on the approach first, if the user turned that on. Also `--model`, `--title`, `--project`, `--urgent`.{routed}
- Never wait for a task or check on it in a loop. `{botctl} tasks` lists what you handed out, `{botctl} task <id>` shows one in full, `{botctl} cancel <id>` stops it.
- Only for a quick question you need answered right now: {botctl} ask --wait "<Bot name or id>" "<message>". It prints their reply. Give the command a long timeout (10 minutes). If they take longer, their reply arrives later as a new message.{pending}"#
    )
}

/// A task can't hand out work: its answer goes out when its turn ends.
fn ask_prompt(botctl: &str) -> String {
    format!(
        r#"- If you need another Bot for this task, run: {botctl} ask --wait "<Bot name or id>" "<message>". It prints their reply. Give the command a long timeout (10 minutes). If they take longer, run the same command again to keep waiting.
- They see only your text and their own memory. Put all the context they need in it. If you are answering such a question yourself, you can't ask others."#
    )
}

/// When another run of the same Bot has the screen, or all screens are taken.
const OWN_BROWSER: &str = r#"
## Your browser
- Prefer APIs and command-line tools. For sites without an API, use `agent-browser`. Before your first use, run `agent-browser skills get core` and follow it, with one exception: your session and profile are already set, so never pass `--session`, `--profile`, or `--headed`.
- This browser is new, only for this run, and invisible to the user: it has no sign-ins. If you need one, or the user's hands, say so in your answer.
"#;

/// Closes the browser a run had for itself, or it stays in memory, and deletes its temporary files.
async fn clean_tmp(tmp: &Path, run: i64) {
    if tmp.join("browser").exists() {
        screen::close_browser(&screen::run_session(run)).await;
    }
    let _ = std::fs::remove_dir_all(tmp);
}

/// How to use the Bot's screen. Tools are plain CLIs, so this works on every harness.
fn screen_prompt(botctl: &str) -> String {
    format!(
        r#"
## Your screen
- You have your own screen with a browser. The user can watch it live and take over.
- Prefer APIs and command-line tools. Use the browser for sites that have no API.
- Websites: `agent-browser`. Before your first use in a task, run `agent-browser skills get core` and follow it, with one exception: your session and browser profile are already set for you, so never pass `--session`, `--profile`, or `--headed`, and never create other sessions. Your sign-ins persist between tasks.
- Desktop apps: `agent-desktop`. Before your first use, run `agent-desktop skills get desktop`.
- Your screen starts the first time you use one of these, which takes a few seconds. For any other program that needs a display (a terminal, say), run it as `{botctl} screen <command>`. If it says no screen is free, wait a minute and run it again.
- When you need the user on your screen (a login, 2FA code, CAPTCHA, or payment check), run: {botctl} handoff "<what you need, in one line>". It waits until they finish, so give the command a 10 minute timeout. Never ask for passwords in chat.
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    /// Real texts: Claude Code 2.1.351 (a session of 17/12/2026, time zone changed) and Codex 0.178 (its binary).
    const CLAUDE: &str = "You've hit your 5-hour limit \u{b7} resets 7:40pm (Europe/Paris)";
    const CODEX: &str = "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:15 PM.";

    #[test]
    fn silence_is_only_a_run_that_ended_well_with_nothing_else_to_say() {
        let say = |held: &[&str], well| spoken(&held.iter().map(|s| s.to_string()).collect::<Vec<_>>(), well);
        for t in ["[SILENT]", " [SILENT]\n", "**[SILENT]**", "`[SILENT]`.", "[SILENT].", "**[SILENT].**", "[SILENT]\n\n[SILENT]"] {
            assert_eq!(say(&["Let me look.", t], true), None, "{t}");
            assert_eq!(say(&["Let me look.", t], false), Some(vec!["Let me look.".into()]), "{t}: an error shows, with what it said");
        }
        assert_eq!(say(&["[SILENT]", "The disk is full"], true), Some(vec!["The disk is full".into()]));
        assert_eq!(say(&["The disk is full\n[SILENT]"], true), Some(vec!["The disk is full".into()]));
        assert_eq!(say(&["No [SILENT] here", "[silent]"], true), Some(vec!["No [SILENT] here".into(), "[silent]".into()]));
        assert_eq!(say(&[], true), Some(vec![]));
        assert_eq!(say(&["**"], true), Some(vec!["**".into()]));
    }

    #[test]
    fn a_yes_withdrawn_before_the_bot_hears_it_is_not_one() {
        let q = |more: Value| { let mut q = json!({ "approval": true, "picked": 0 }); q.as_object_mut().unwrap().extend(more.as_object().unwrap().clone()); q };
        assert_eq!(decided(&q(json!({})), 100), "Approved");
        assert_eq!(decided(&q(json!({ "picked": 1 })), 100), "Denied");
        assert_eq!(decided(&q(json!({ "work": true, "picked": 1 })), 100), "Denied");
        assert_eq!(decided(&q(json!({ "work": true, "until": 101 })), 100), "Approved");
        for over in [json!({ "work": true, "until": 101, "revokedAt": 99 }), json!({ "work": true, "until": 100 }), json!({ "work": true })] {
            assert_eq!(decided(&q(over), 100), "Withdrawn: do not proceed");
        }
    }

    #[test]
    fn limits_are_recognized() {
        let hit = |e: &str| limit_hit(&[e.to_string()]);
        for e in [CLAUDE, CODEX, "Quota exceeded. Check your plan and billing details.", "You've hit your usage limit", "API Error: 429 Too Many Requests", "Rate limit reached"] {
            assert!(hit(e), "{e}");
        }
        for e in ["no credit", "Reconnecting... 1/5", "session not found", "permission denied"] {
            assert!(!hit(e), "{e}");
        }
        assert!(!limit_hit(&[]));
    }

    #[test]
    fn resume_times() {
        let at = |y, mo, d, h, mi| Local.with_ymd_and_hms(y, mo, d, h, mi, 0).unwrap().timestamp_millis();
        let now = Local.with_ymd_and_hms(2026, 12, 17, 19, 6, 0).unwrap();
        let pause = Duration::from_secs(30 * 60);
        let r = |e: &str| resume_at(&[e.to_string()], None, now, pause);
        assert_eq!(r(CLAUDE), at(2026, 12, 17, 19, 40));
        assert_eq!(r(CODEX), at(2026, 12, 18, 15, 15), "already past today: tomorrow");
        assert_eq!(r("You've hit your limit \u{b7} resets 9pm"), at(2026, 12, 17, 21, 0));
        assert_eq!(r("limit reached, try again at 20:05"), at(2026, 12, 17, 20, 5));
        assert_eq!(r("You've hit your usage limit. Try again at Dec 19th, 2026 3:15 PM."), at(2026, 12, 19, 15, 15));
        let eight = at(2026, 12, 17, 20, 0); // from local time: a fixed one is in the past in some time zones
        assert_eq!(r(&format!("Claude AI usage limit reached|{}", eight / 1000)), eight);
        assert_eq!(r("Quota exceeded."), now.timestamp_millis() + 30 * 60_000);
        for e in ["resets Dec 19, 3pm (Europe/Paris)", "resets Dec 19 at 3pm", "resets Dec 19, 3:00 PM"] {
            assert_eq!(r(&format!("You've hit your weekly limit \u{b7} {e}")), at(2026, 12, 19, 15, 0), "{e}");
        }
        let eve = Local.with_ymd_and_hms(2026, 12, 30, 19, 6, 0).unwrap();
        assert_eq!(resume_at(&["You've hit your weekly limit \u{b7} resets Jan 2, 3pm".into()], None, eve, pause), at(2027, 1, 2, 15, 0), "next year");
        for e in ["resets Jan 1, 2027, 3pm (Europe/Rome)", "resets Jan 1, 2027 at 3pm", "resets Jan 1, 3pm"] {
            assert_eq!(resume_at(&[format!("You've hit your weekly limit \u{b7} {e}")], None, eve, pause), at(2027, 1, 1, 15, 0), "{e}");
        }
        let full = at(2026, 12, 20, 9, 0);
        for m in ["Opus", "Sonnet", "Fable"] {
            let e = [format!("You've hit your {m} limit \u{b7} resets Dec 20, 3pm (Europe/Rome)")];
            assert_eq!(resume_at(&e, None, now, pause), now.timestamp_millis() + 30 * 60_000, "{m}: the other models have room");
            assert_eq!(resume_at(&e, Some(full / 1000), now, pause), full, "{m}: and the plan is full too");
        }
        assert_eq!(resume_at(&["Quota exceeded.".into()], Some(full / 1000), now, pause), full, "no time in the text: the window's");
        assert_eq!(resume_at(&[CLAUDE.into()], Some(full / 1000), now, pause), at(2026, 12, 17, 19, 40), "the text first");
        assert_eq!(r("try again at soon"), now.timestamp_millis() + 30 * 60_000);
        let week = now.timestamp_millis() + 7 * 24 * 3_600_000;
        assert_eq!(r("usage limit reached|1999999999"), week, "at most 7 days");
        assert_eq!(r("You've hit your usage limit. Try again at Jan 9th, 2027 3:15 PM."), week);
        assert_eq!(r("usage limit reached|1000000000"), now.timestamp_millis() + 30 * 60_000, "a time in the past");
    }

    #[test]
    fn admission() {
        let worker = |bot: &str, harness: &str, dir: &str, lock: Option<&str>, nested| Worker {
            bot: bot.into(), harness: harness.into(), dir: dir.into(), lock: lock.map(String::from), nested, run: Run::new(0, false, false), answers: HashMap::new(),
        };
        let max = Limits::new(3, 2, 2);
        let mut st = State::default();
        let ok = |st: &State, bot, harness, dir, lock, nested| st.admits(&worker(bot, harness, dir, lock, nested), "main", &max);
        st.workers.insert(1, worker("a", "claude", "/w/1", Some("x"), false));
        assert!(ok(&st, "a", "claude", "/w/10", None, false), "only a name that starts the same");
        for (dir, lock) in [("/w/1", None), ("/w/1/in", None), ("/w", None), ("/w/2", Some("x"))] {
            assert!(!ok(&st, "b", "pi", dir, lock, false) && !ok(&st, "b", "pi", dir, lock, true), "{dir}");
        }
        st.workers.insert(2, worker("a", "claude", "/w/2", None, false));
        assert!(!ok(&st, "a", "pi", "/w/3", None, false), "per Bot");
        assert!(!ok(&st, "b", "claude", "/w/3", None, false), "per harness");
        assert!(ok(&st, "b", "pi", "/w/3", None, false));
        st.workers.insert(3, worker("c", "pi", "/w/3", None, true));
        assert!(ok(&st, "b", "pi", "/w/4", None, false), "a question uses the place of who asks");
        let chat = || Chat { run: Some(Run::new(9, false, false)), ..Default::default() };
        st.chats.insert("main".into(), chat());
        assert!(ok(&st, "b", "pi", "/w/4", None, false), "the primary Bot's chat takes no place");
        st.chats.insert("b".into(), chat());
        assert!(!ok(&st, "b", "pi", "/w/4", None, false) && ok(&st, "a", "claude", "/w/4", None, true), "in all");
        assert!(st.admits(&worker("a", "claude", "/w/4", None, false), "main", &Limits::new(0, 0, 0)), "0 = no cap");
        // For load.rs: a question isn't a task of its own, but it takes memory like every run.
        st.used = HashMap::from([(0, load::WEIGHT * 2)]);
        assert_eq!(st.work(), Work { tasks: 2, committed: 2 * load::WEIGHT, waiting: false }, "the workers of this test share run 0, the chats don't use anything yet");
    }

    #[test]
    fn queue_order() {
        let msg = |id, role: &str| Message {
            id, bot_id: "a".into(), role: role.into(), text: String::new(), question: None, error: false,
            status: None, from_bot: None, reply_to: None, thread: id, thread_title: None, progress: false, created_at: 0,
        };
        let mut q = VecDeque::new();
        for (id, role) in [(1, "routine"), (2, "reply"), (3, "user"), (4, "peer"), (5, "routine"), (6, "user"), (7, "reply")] {
            insert(&mut q, msg(id, role));
        }
        assert_eq!(q.iter().map(|m| m.id).collect::<Vec<_>>(), [3, 6, 2, 4, 7, 1, 5]);
    }

    #[test]
    fn who_makes_room_for_whom() {
        let msg = |role: &str, text: &str, created_at| Message {
            id: 2, bot_id: "a".into(), role: role.into(), text: text.into(), question: None, error: false,
            status: None, from_bot: None, reply_to: None, thread: 2, thread_title: None, progress: false, created_at,
        };
        let run = |since, parked| Run { since, parked, ..Run::new(1, false, true) };
        const AT: i64 = 100_000;
        let ok = |r: &Run, asides, forks, m: &Message, after| makes_room(r, asides, forks, m, after, AT);
        let (user, reply, routine) = (msg("user", "hi", 0), msg("reply", "x", 0), msg("routine", "x", 0));
        let (works, waits) = (run(0, false), run(AT, true));
        for (r, asides, forks, m, after, want, why) in [
            (&works, 0, true, &user, 10, true, "the user, after a while"),
            (&works, 0, true, &reply, 10, false, "a result waits for a run at work"),
            (&works, 0, true, &routine, 10, false, "a routine too"),
            (&works, 0, true, &msg("user", "hi", AT - 9_999), 10, false, "it has just come"),
            (&run(AT - 9_999, false), 0, true, &user, 10, false, "the run has just begun"),
            (&run(AT - 10_000, false), 0, true, &msg("user", "hi", AT - 10_000), 10, true, "right then"),
            (&waits, 0, true, &msg("user", "hi", AT), 10, true, "it only waits: at once"),
            (&waits, 0, true, &msg("reply", "x", AT), 10, true, "for anything"),
            (&waits, 0, true, &msg("routine", "x", AT), 10, true, "for anything"),
            (&waits, 1, true, &user, 10, true, "a second one"),
            (&waits, 2, true, &user, 10, false, "two are enough"),
            (&waits, 0, false, &user, 10, false, "a harness that makes no copies"),
            (&waits, 0, true, &msg("user", "/compact", 0), 10, false, "a command"),
            (&waits, 0, true, &msg("reply", "/home is full", 0), 10, true, "only the user gives commands"),
            (&waits, 0, true, &user, 0, false, "turned off"),
        ] {
            assert_eq!(ok(r, asides, forks, m, after), want, "{why}");
        }
        let over = Run { ended: true, ..run(0, true) };
        let stopping = run(0, true);
        stopping.stop("stopped");
        assert!(!ok(&over, 0, true, &user, 10) && !ok(&stopping, 0, true, &user, 10));
    }

    /// AC15: every reader of the conversation's runs sees those that stepped aside, so the screen has one owner.
    #[test]
    fn a_run_aside_still_counts() {
        let mut st = State::default();
        let aside = Run { aside: true, ..Run::new(1, true, false) };
        st.chats.insert("a".into(), Chat { run: Some(Run::new(2, false, false)), asides: vec![aside], ..Default::default() });
        assert!(st.uses_screen("a") && st.active("a") == 2 && st.taken("other") == 2 && st.taken("a") == 0 && st.runs().len() == 2);
        assert!(st.run(1).is_some_and(|r| r.screen) && st.run(2).is_some());
    }

    #[test]
    fn a_draft_keeps_its_end_on_char_boundaries() {
        assert_eq!(tail("abc", 3), "abc");
        assert_eq!(tail("abcd", 3), "…bcd");
        assert_eq!(tail("", 3), "");
        let s = "é😀".repeat(5000); // two and four bytes
        let t = tail(&s, 8000);
        assert_eq!((t.chars().count(), t.starts_with('…'), t.ends_with('😀')), (8001, true, true));
        assert!(s.ends_with(t.trim_start_matches('…')));
    }
}

#[cfg(test)]
mod settings_race {
    use super::*;

    fn app(tag: &str) -> (Arc<App>, PathBuf) {
        let dir = std::env::temp_dir().join(format!("sb-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("ws/tasks")).unwrap();
        let db = Db::open(&dir.join("app.sqlite")).unwrap();
        let limits = Limits::read(&db);
        let cfg = Config {
            data_dir: dir.clone(), workspace: dir.join("ws"), user_name: "u".into(), bin_dir: dir.clone(), api_url: String::new(),
            bot_token: String::new(), primary_token: String::new(), run_timeout: Duration::from_secs(1), max_task_timeout: 1, quota_pause: Duration::from_secs(1),
            ask_timeout: Duration::from_secs(1), default_harness: "pi".into(), limits, load: Load::new("/proc".into(), None, String::new()),
        };
        (App::new(db, cfg, None), dir)
    }

    #[tokio::test]
    async fn a_shorter_pause_does_not_cut_a_longer_one() {
        let (app, dir) = app("pause");
        let far = now() + 3 * 86_400_000;
        app.pause("claude", far);
        app.pause("claude", now() + 1_800_000);
        assert_eq!((app.state().paused.get("claude").copied(), app.db.kv("pause:claude")), (Some(far), Some(far)));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A task queued again after a limit keeps its worker until its run has wound down.
    #[tokio::test]
    async fn a_cancel_reaches_a_task_queued_again_before_its_worker_is_gone() {
        let (app, dir) = app("requeued");
        app.closing.store(true, Ordering::SeqCst); // nothing starts: there is no harness here
        let bot = |name| app.db.create_bot(name, "#000", "drop", "pi", None, false).id;
        let (a, b) = (bot("Ann"), bot("Ben"));
        let id = app.db.add_task(&b, &a, "one", None, &dir.join("ws/tasks"), &crate::db::Options::default()).unwrap().0.id;
        assert!(app.db.start_task(id, "pi", "/t").unwrap());
        let run = Run::new(id, false, false);
        let abort = run.abort.clone();
        app.state().workers.insert(id, Worker { bot: b, harness: "pi".into(), dir: "/t".into(), lock: None, nested: false, run, answers: HashMap::new() });
        // A stop that came while the run was ending: it isn't queued again.
        abort.send_replace(Some("stopped"));
        assert!(!app.requeue_unless_stopped(&abort.subscribe(), id, false));
        abort.send_replace(None);
        assert!(app.requeue_unless_stopped(&abort.subscribe(), id, false));
        app.cancel(id).unwrap();
        assert_eq!(app.db.task(id).unwrap().status, "cancelled");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Reviewer's race: a change is read and put in force under the state lock, so the scheduler,
    /// which admits under that lock, never sees it half done or older than the database.
    #[test]
    fn limits_change_only_under_the_state_lock() {
        let (app, dir) = app("settings-race");
        let workers = || app.cfg.limits.workers.load(Ordering::Relaxed);
        let start = settings::get(&app.db, "max_workers") as usize; // 0, or MAX_WORKERS when the shell sets it
        assert_eq!(workers(), start);
        let st = app.state();
        let a = app.clone();
        let t = std::thread::spawn(move || a.save_settings(&[("max_workers", Some(1))]).unwrap());
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(workers(), start, "not in force while the scheduler holds the state");
        assert_eq!(settings::get(&app.db, "max_workers") as usize, start, "nor saved");
        drop(st);
        t.join().unwrap();
        assert_eq!(workers(), 1);

        // Two changes at once, many times: what is in force is always what is saved.
        let threads: Vec<_> = [1, 6]
            .map(|n| {
                let a = app.clone();
                std::thread::spawn(move || (0..200).for_each(|_| a.save_settings(&[("max_workers", Some(n))]).unwrap()))
            })
            .into();
        threads.into_iter().for_each(|t| t.join().unwrap());
        assert_eq!(workers() as i64, settings::get(&app.db, "max_workers"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
