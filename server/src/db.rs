//! SQLite storage: Bots, messages, routines. One connection behind a mutex;
//! every call is short.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use crate::adapters::UsageDetail;
use crate::prompt::Seen;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Mutex;

#[derive(Clone, Default, Serialize)]
pub struct Bot {
    pub id: String,
    pub name: String,
    pub color: String,
    pub shape: String,
    pub harness: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// Context profile (see profile.rs); None = full.
    pub profile: Option<String>,
    /// A person's name for the Office only (ADR 0030): Bots and memory know a Bot by `name`.
    pub person: Option<String>,
    /// The names the user gave to the others of its staff (ADR 0030): `{"2": name}`, by place.
    pub people: Option<String>,
    /// How its person looks in the Office (ADR 0030): `gem.3`, a haircut and a pair of skin and hair colour; None = automatic.
    pub look: Option<String>,
    /// May use the connectors of the user's AI account (mail, calendar, home).
    pub connectors: bool,
    #[serde(skip)]
    pub session_id: Option<String>,
    pub primary: bool,
    pub hidden: bool,
    pub unread: bool,
    pub created_at: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Message {
    pub id: i64,
    #[serde(rename = "botId")]
    pub bot_id: String,
    /// "user", "bot", or "routine"
    pub role: String,
    pub text: String,
    /// { title, options, picked? }
    pub question: Option<Value>,
    pub error: bool,
    /// "queued" | "running" | "done" for user and routine messages
    #[serde(skip)]
    pub status: Option<String>,
    /// For "peer" and "reply" messages: the other Bot's id.
    #[serde(rename = "fromBot")]
    pub from_bot: Option<String>,
    /// For "bot": the message it answers. For "reply": the "peer" message that asked, or the user's that a meeting was for. For "user": the card it answers.
    #[serde(rename = "replyTo")]
    pub reply_to: Option<i64>,
    /// The request it belongs to: the id of the message that opened it, maybe its own (ADR 0020).
    pub thread: i64,
    /// The name a local model gave the thread it opened (ADR 0024).
    #[serde(skip)]
    pub thread_title: Option<String>,
    /// A task's progress bubble (`reply_to` is the task): shown in the chat as work in progress.
    /// Only set by the queries that ask for it.
    pub progress: bool,
    #[serde(rename = "at")]
    pub created_at: i64,
}

/// A Web Push subscription. The endpoint is a capability URL: never logged, never returned.
pub struct PushSub {
    pub id: i64,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    pub origin: String,
}

/// How one push went (see `Db::push_outcome`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Delivery {
    Ok,
    Gone,
    Failed,
    /// Not tried: the push service asked us to wait.
    Skipped,
}

/// Work one Bot handed to another. Its id is the id of the "peer" message that carries it.
#[derive(Clone, Serialize)]
pub struct Task {
    pub id: i64,
    /// Who does it.
    #[serde(rename = "bot")]
    pub bot_id: String,
    /// None once the Bot is deleted.
    #[serde(rename = "botName")]
    pub bot_name: Option<String>,
    /// Who gets the result.
    #[serde(rename = "asker")]
    pub asker_id: String,
    /// The message the asker was working on.
    #[serde(rename = "origin")]
    pub origin_id: Option<i64>,
    /// The request it belongs to, as in `Message`. None once every message that tells is deleted.
    pub thread: Option<i64>,
    /// "queued" | "running" | "done" | "failed" | "cancelled" | "interrupted"
    pub status: String,
    /// None once the Bot, and its messages, are deleted.
    pub text: Option<String>,
    /// What the Bot answered, also partially.
    pub result: Option<String>,
    pub error: Option<String>,
    /// First line of the text, unless the asker gave one.
    pub title: Option<String>,
    pub project: Option<String>,
    /// Where it runs. None = a task from before workers, which ran in the Bot's chat.
    pub dir: Option<String>,
    /// The repository its folder is a worktree of.
    pub repo: Option<String>,
    /// An outside resource that only one task may use at a time.
    pub lock: Option<String>,
    /// None = the Bot's model.
    pub model: Option<String>,
    pub harness: Option<String>,
    /// Router v2 fallback: the harness it runs on instead of its Bot's (spec 31 §4.8). None = the Bot's.
    #[serde(rename = "runHarness")]
    pub run_harness: Option<String>,
    #[serde(rename = "session")]
    pub session_id: Option<String>,
    /// Starts once that task is done.
    #[serde(rename = "after")]
    pub after_id: Option<i64>,
    /// The finished task whose session it resumes.
    pub continues: Option<i64>,
    pub priority: i64,
    /// The user put it first: the highest starts before the others, whatever their priority. 0 = never moved.
    pub top: i64,
    /// Minutes it may run. None = RUN_TIMEOUT_MINUTES.
    #[serde(rename = "timeout")]
    pub timeout_min: Option<i64>,
    /// Times it went back to the queue because its harness was at its limit.
    pub attempts: i64,
    /// It met a limit after it had started: it goes on in its session, and its request isn't sent again.
    #[serde(skip)]
    pub resume: bool,
    /// Asked from inside another task, which waits for it.
    pub nested: bool,
    #[serde(rename = "createdAt")]
    pub created_at: i64,
    #[serde(rename = "startedAt")]
    pub started_at: Option<i64>,
    #[serde(rename = "finishedAt")]
    pub finished_at: Option<i64>,
    /// API-equivalent cost of all its runs since the cost was verified; None without such runs or a harness that tells.
    #[serde(rename = "costUsd")]
    pub cost_usd: Option<f64>,
    /// What older runs reported, which counted a session's earlier runs again: only an upper bound.
    #[serde(rename = "costUnverifiedUsd")]
    pub cost_unverified_usd: Option<f64>,
    /// What the asker said it is (`--kind`), for the router.
    pub kind: Option<String>,
    /// `--escalate`: this continue goes one level up.
    pub escalate: bool,
    /// The night job it does (night.rs). None = any other task.
    pub night: Option<i64>,
    /// The line it is a step of: the id of its first work (ADR 0033). None = any other task.
    pub line: Option<i64>,
    /// In a line: does it review, or do the work?
    pub review: bool,
    /// It failed, and the user took that out of the Office (`dismiss_failed`).
    pub dismissed: bool,
    /// What `botctl verdict` said while it ran: {code, note, head, dirty, at}.
    pub verdict: Option<Value>,
    /// Why it has a meeting first (ADR 0036). None: none was asked for.
    pub meet: Option<String>,
    /// What came of that: "minutes", or why it started without. None: still to be known.
    #[serde(rename = "meetEnd")]
    pub meet_end: Option<String>,
    /// How the router picked its model: {level, model, effort, source, cap, step}. None before it starts, or not routed.
    pub route: Option<Value>,
}

/// How a task's model was picked: a row of `route_log`.
#[derive(Clone, Debug, Default)]
pub struct Route {
    pub harness: String,
    pub level: Option<String>,
    pub model: String,
    pub effort: Option<String>,
    /// The Bot's model when it started: what it would have used without the router.
    pub baseline: Option<String>,
    /// manual | kind | words | start | escalate | ask | rounds | fallback
    pub source: String,
    pub rule: Option<i64>,
    pub cap: Option<String>,
    /// The first task of its chain. None when stored: the task itself.
    pub root: Option<i64>,
    pub step: i64,
    pub ask_up: Option<String>,
    /// Policy v2 only (spec 31 §4.11); None on v1 rows. JSON for caps, signals and budget.
    pub policy_ver: Option<i64>,
    pub reason: Option<String>,
    pub caps: Option<String>,
    pub signals: Option<String>,
    /// What v2 would have picked, when it didn't apply it (shadow mode, or an explicit --model).
    pub shadow_level: Option<String>,
    pub shadow_model: Option<String>,
    pub shadow_effort: Option<String>,
    pub shadow_source: Option<String>,
    pub shadow_reason: Option<String>,
    pub ctx_mode: Option<String>,
    pub switched_from: Option<String>,
    pub budget: Option<String>,
    /// v2 went a level up with this very decision. Its own column: `source` is also the chain's, or `fallback_switch`.
    pub escalated: bool,
    /// The level the policy with tuning's proposals on trial would pick (spec 31 §4.13); never applied.
    pub cand_level: Option<String>,
}

impl Route {
    /// Did the router pick the model? Not for an explicit --model, nor when it fell back to the Bot's, nor in shadow mode.
    pub fn routed(&self) -> bool {
        !matches!(self.source.as_str(), "manual" | "fallback" | "shadow")
    }
}

/// A decision only logged: what ran and what the router would have picked.
pub struct ShadowRow {
    pub task: i64,
    pub kind: Option<String>,
    pub harness: String,
    pub model: String,
    pub effort: Option<String>,
    pub shadow_model: String,
    pub shadow_effort: Option<String>,
}

/// One run's tokens and cost, for a cost estimate.
#[derive(Debug, Default)]
pub struct CostRow {
    pub harness: String,
    pub model: Option<String>,
    pub cost_run: Option<f64>,
    pub input: i64,
    pub cached: i64,
    pub cache_create: Option<i64>,
    pub output: i64,
}

/// A proposal of the router's weekly tuning. States: trial → ready → applied | rejected | reverted | expired.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Proposal {
    pub id: i64,
    #[serde(rename = "createdAt")]
    pub created_at: i64,
    pub state: String,
    pub target: String,
    pub from: Option<String>,
    pub to: Option<String>,
    pub reason: String,
    /// JSON: the numbers behind it, the trial, the check after.
    pub stats: String,
    #[serde(rename = "baseVer")]
    pub base_ver: Option<i64>,
    #[serde(rename = "appliedVer")]
    pub applied_ver: Option<i64>,
    #[serde(rename = "decidedAt")]
    pub decided_at: Option<i64>,
}

/// A state change of a proposal, from the state it was read in.
#[derive(Debug)]
pub struct Move {
    pub id: i64,
    pub from: &'static str,
    pub to: &'static str,
    pub stats: Option<String>,
}

/// A chain whose first task the router logged, as tuning reads it.
#[derive(Debug)]
pub struct TuningChain {
    pub root: i64,
    pub at: i64,
    pub bot_id: String,
    pub bot: String,
    pub harness: String,
    pub kind: Option<String>,
    pub model: String,
    pub effort: Option<String>,
    /// How v2 picked the level, applied or not.
    pub source: String,
    /// The status of the chain's last task.
    pub status: Option<String>,
    pub escalated: bool,
    /// Signal codes, comma-separated.
    pub signals: String,
}

fn save_policy(tx: &Connection, text: Option<&str>, source: &str, note: Option<&str>) -> rusqlite::Result<i64> {
    match text {
        Some(t) => tx.execute(
            "INSERT INTO router_policy (id, text, updated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at",
            params![t, now()],
        ),
        None => tx.execute("DELETE FROM router_policy", []),
    }?;
    // Every version is kept (the last 100), so a decision says which one made it.
    tx.execute("INSERT INTO router_policy_history (text, source, note, created_at) VALUES (?, ?, ?, ?)", params![text, source, note, now()])?;
    let ver = tx.last_insert_rowid();
    tx.execute("DELETE FROM router_policy_history WHERE id <= ? - 100", [ver])?;
    Ok(ver)
}

/// The first task of a task's `--continue` chain, however long: a continue always has a higher id than what it continues.
const CHAIN_ROOT: &str = "WITH RECURSIVE up(id) AS (SELECT ?1 UNION SELECT t.continues FROM tasks t JOIN up ON t.id = up.id
    WHERE t.continues IS NOT NULL) SELECT min(id) FROM up";

/// Does the task wait for its meeting (ADR 0036)? ?1: how long it may, in ms, 0 for not at all; ?2: now. From the end of what it
/// came after. Never for longer, whatever happens to the meeting or to the clock.
pub const MEETS: &str = "(t.meet IS NOT NULL AND t.meet_end IS NULL AND t.started_at IS NULL AND ?1 > 0
    AND max(t.created_at, coalesce((SELECT a.finished_at FROM tasks a WHERE a.id = t.after_id), 0)) + ?1 - ?2 BETWEEN 1 AND ?1 + 60000)";

/// How a task runs, as `botctl delegate` says it.
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Options {
    pub title: Option<String>,
    pub project: Option<String>,
    pub dir: Option<String>,
    pub repo: Option<String>,
    pub lock: Option<String>,
    pub model: Option<String>,
    pub after: Option<i64>,
    #[serde(rename = "continue")]
    pub continues: Option<i64>,
    pub urgent: bool,
    /// Minutes it may run. None = RUN_TIMEOUT_MINUTES.
    pub timeout: Option<i64>,
    /// One of `router::KINDS`.
    pub kind: Option<String>,
    /// With `continue`: one level up.
    pub escalate: bool,
    /// With `continue`: why the last attempt failed (router v2 signal code).
    pub signal: Option<String>,
    /// Already decided (a retry, or a continue the Bot asked for or on another harness): stored with the task, in its transaction.
    #[serde(skip)]
    pub route: Option<Route>,
    /// Router v2 fallback: set by the server only, never by the asker.
    #[serde(skip)]
    pub run_harness: Option<String>,
    /// A retry stays in its task's thread: set by the server only.
    #[serde(skip)]
    pub thread: Option<i64>,
    /// With `continue`: the user's notes to that task, which this one carries. Set by the server only.
    #[serde(skip)]
    pub notes: Vec<i64>,
    /// The night job it does: set by the server only.
    #[serde(skip)]
    pub night: Option<crate::night::Start>,
    /// The Bot that reviews the work: a line (ADR 0033).
    pub review: Option<String>,
    /// The line it is a step of, and whether it reviews: set by the server only.
    #[serde(skip)]
    pub line: Option<(i64, bool)>,
    /// "yes" or "no": a meeting about how to do it first, whatever the rule says (ADR 0036).
    pub meeting: Option<String>,
    /// Why it has a meeting first: set by the server only.
    #[serde(skip)]
    pub meet: Option<String>,
}

/// A task's outcome: what to tell the asker, the "reply" message if one was queued, those of
/// the tasks that went down with it but belong to other requests, and every task that waited for it.
pub type Outcome = (String, Option<Message>, Vec<Message>, Vec<i64>);

/// How `settle_approval` went: decided now, decided before, or no such card or option.
pub enum Settle {
    Done(Value),
    Already(Value),
    Missing,
}

/// Prompts are one process argument, which Linux limits to 128 KB.
const MAX_REPLY: usize = 20_000;
/// Characters of a line's work in its last message, which is the review's.
const MAX_WORK: usize = 4_000;
/// Reviews of a line. After them the user decides.
pub const MAX_REVIEWS: i64 = 3;

#[derive(Clone, Serialize)]
pub struct Routine {
    pub condition: String,
    pub id: String,
    pub bot_id: String,
    pub name: String,
    pub cron: String,
    pub instruction: String,
    pub enabled: bool,
    pub last_run_at: Option<i64>,
    pub created_at: i64,
    /// Missed while the server was off: runs once when it is back, if that is within `cron::CATCH_UP`.
    pub catch_up: bool,
    /// Turns itself off when it starts (ADR 0039).
    pub once: bool,
    /// The minute it runs, in ms: then `cron` only says the same to people, and to a version before this.
    pub once_at: Option<i64>,
    /// May have nothing to say: then nothing stays in the chat.
    pub quiet: bool,
    /// Runs in a session of its own, not in the chat's.
    pub clean: bool,
    /// With the condition "check": the command the user approved, and why it doesn't work, if so.
    pub check_cmd: Option<String>,
    pub check_error: Option<String>,
    /// SHA-256 of its last output.
    #[serde(skip)]
    pub check_hash: Option<String>,
}

impl Routine {
    /// Of the Bot, with nothing chosen yet.
    pub fn new(bot_id: &str) -> Routine {
        Routine {
            condition: "always".into(), id: crate::short_id(), bot_id: bot_id.into(), name: String::new(), cron: String::new(), instruction: String::new(), enabled: true,
            last_run_at: None, created_at: now(), catch_up: false, once: false, once_at: None, quiet: false, clean: false, check_cmd: None, check_error: None, check_hash: None,
        }
    }
}

#[derive(Default)]
pub struct BotPatch {
    pub name: Option<String>,
    pub color: Option<String>,
    pub shape: Option<String>,
    pub harness: Option<String>,
    pub model: Option<Option<String>>,
    pub effort: Option<Option<String>>,
    pub profile: Option<Option<String>>,
    pub person: Option<Option<String>>,
    /// (place, name) of one of its staff.
    pub mate: Option<(i64, Option<String>)>,
    pub look: Option<Option<String>>,
    pub connectors: Option<bool>,
    pub session_id: Option<Option<String>>,
    pub hidden: Option<bool>,
    pub unread: Option<bool>,
}

pub struct Db(Mutex<Connection>);

pub fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn bot_row(r: &Row) -> rusqlite::Result<Bot> {
    Ok(Bot {
        id: r.get("id")?,
        name: r.get("name")?,
        color: r.get("color")?,
        shape: r.get("shape")?,
        harness: r.get("harness")?,
        model: r.get("model")?,
        effort: r.get("effort")?,
        profile: r.get("profile")?,
        person: r.get("person")?,
        people: r.get("people")?,
        look: r.get("look")?,
        connectors: r.get("connectors")?,
        session_id: r.get("session_id")?,
        primary: r.get("primary_bot")?,
        hidden: r.get("hidden")?,
        unread: r.get("unread")?,
        created_at: r.get("created_at")?,
    })
}

pub(crate) fn message_row(r: &Row) -> rusqlite::Result<Message> {
    let q: Option<String> = r.get("question")?;
    Ok(Message {
        id: r.get("id")?,
        bot_id: r.get("bot_id")?,
        role: r.get("role")?,
        text: r.get("text")?,
        question: q.and_then(|s| serde_json::from_str(&s).ok()),
        error: r.get("error")?,
        status: r.get("status")?,
        from_bot: r.get("from_bot")?,
        reply_to: r.get("reply_to")?,
        // NULL only on a row another program wrote since the start: `fill_threads` repairs it at the next one.
        thread: r.get::<_, Option<i64>>("thread_id")?.unwrap_or(r.get("id")?),
        thread_title: r.get("thread_title")?,
        progress: r.get("progress").unwrap_or(false),
        created_at: r.get("created_at")?,
    })
}

fn task_row(r: &Row) -> rusqlite::Result<Task> {
    Ok(Task {
        id: r.get("id")?,
        bot_id: r.get("bot_id")?,
        bot_name: r.get("bot_name")?,
        asker_id: r.get("asker_id")?,
        origin_id: r.get("origin_id")?,
        thread: r.get("thread_id")?,
        status: r.get("status")?,
        text: r.get("text")?,
        result: r.get("result")?,
        error: r.get("error")?,
        title: r.get("title")?,
        project: r.get("project")?,
        dir: r.get("dir")?,
        repo: r.get("repo")?,
        lock: r.get("lock")?,
        model: r.get("model")?,
        harness: r.get("harness")?,
        run_harness: r.get("run_harness")?,
        session_id: r.get("session_id")?,
        after_id: r.get("after_id")?,
        continues: r.get("continues")?,
        priority: r.get("priority")?,
        top: r.get("top")?,
        attempts: r.get("attempts")?,
        resume: r.get("resume")?,
        timeout_min: r.get("timeout_min")?,
        nested: r.get("nested")?,
        created_at: r.get("created_at")?,
        started_at: r.get("started_at")?,
        finished_at: r.get("finished_at")?,
        cost_usd: r.get("cost_usd")?,
        cost_unverified_usd: r.get("cost_unverified_usd")?,
        kind: r.get("kind")?,
        escalate: r.get("escalate")?,
        night: r.get("night")?,
        line: r.get("line")?,
        review: r.get("review")?,
        dismissed: r.get("dismissed")?,
        meet: r.get("meet")?,
        meet_end: r.get("meet_end")?,
        verdict: r.get::<_, Option<String>>("verdict")?.and_then(|j| serde_json::from_str(&j).ok()),
        route: r.get::<_, Option<String>>("route")?.and_then(|j| serde_json::from_str(&j).ok()),
    })
}

fn routine_row(r: &Row) -> rusqlite::Result<Routine> {
    Ok(Routine {
        condition: r.get("run_condition")?,
        id: r.get("id")?,
        bot_id: r.get("bot_id")?,
        name: r.get("name")?,
        cron: r.get("cron")?,
        instruction: r.get("instruction")?,
        enabled: r.get("enabled")?,
        last_run_at: r.get("last_run_at")?,
        created_at: r.get("created_at")?,
        catch_up: r.get("catch_up")?,
        once: r.get("once")?,
        once_at: r.get("once_at")?,
        quiet: r.get("quiet")?,
        clean: r.get("clean")?,
        check_cmd: r.get("check_cmd")?,
        check_error: r.get("check_error")?,
        check_hash: r.get("check_hash")?,
    })
}

/// Payloads of the last 20 runs only, per webhook (tests and checks: per routine).
fn drop_payloads(c: &Connection, routine: &str, webhook: Option<&str>) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE routine_runs SET payload = NULL WHERE payload IS NOT NULL AND routine_id = ?1 AND webhook_id IS ?2 AND origin != 'cron'
          AND id NOT IN (SELECT id FROM routine_runs WHERE routine_id = ?1 AND webhook_id IS ?2 AND origin != 'cron' ORDER BY id DESC LIMIT ?3)",
        params![routine, webhook, PAYLOADS_KEPT],
    )
    .map(|_| ())
}

/// Does a run of this routine wait or work?
fn routine_busy(c: &Connection, id: &str) -> rusqlite::Result<bool> {
    c.query_row("SELECT EXISTS (SELECT 1 FROM routine_runs r JOIN messages m ON m.id = r.message_id WHERE r.routine_id = ? AND m.status IN ('queued', 'running'))", [id], |r| r.get(0))
}

/// What the user or a Bot chooses of a routine, in one step. Not when it last ran: only its runs write that.
fn save_routine(c: &Connection, r: &Routine) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE routines SET name = ?, cron = ?, instruction = ?, enabled = ?, run_condition = ?, catch_up = ?, once = ?, once_at = ?, quiet = ?, clean = ?,
           check_cmd = ?, check_hash = ?, check_error = ? WHERE id = ?",
        params![r.name, r.cron, r.instruction, r.enabled, r.condition, r.catch_up, r.once, r.once_at, r.quiet, r.clean, r.check_cmd, r.check_hash, r.check_error, r.id],
    )
    .map(|_| ())
}

const HOUR: i64 = 3_600_000;
/// Accepted runs per webhook in an hour, runs of one routine waiting to start, webhooks per routine,
/// runs per webhook whose payload is kept.
pub const HOOK_RUNS_PER_HOUR: i64 = 30;
pub const RUNS_WAITING: i64 = 3;
pub const MAX_WEBHOOKS: i64 = 5;
const PAYLOADS_KEPT: i64 = 20;

pub fn token_hash(token: &str) -> String {
    crate::login::hex(&crate::login::sha256(token.as_bytes()))
}

pub struct Hook {
    pub id: String,
    pub routine_id: String,
    pub secret: Option<String>,
}

/// What a webhook or test run brings: the payload is UTF-8, possibly empty.
pub struct NewRun<'a> {
    pub delivery: Option<&'a str>,
    pub signed: bool,
    pub content_type: Option<&'a str>,
    pub event: Option<&'a str>,
    pub payload: &'a str,
}

/// Why a routine starts: its time has come, or it takes the run that was skipped, asked by the user or by itself.
#[derive(Clone, Copy, PartialEq)]
pub enum Start {
    Due,
    RunNow,
    CatchUp,
}

#[derive(Debug)]
pub enum Accept {
    Queued(i64, Box<Message>),
    Duplicate(i64),
    /// Seconds until the webhook may run again.
    Hourly(i64),
    Waiting,
    Paused,
}

/// What a routine's check led to (see `Db::checked`).
pub enum Checked {
    /// Nothing new, or the routine isn't the one it was for any more.
    Nothing,
    /// The first output, an empty one, or one that works again.
    Noted,
    /// It stopped working: the routine's line and why, for the chat.
    Failed(Box<Message>, Box<Message>),
    /// The Bot starts, with this message.
    Changed(Box<Message>),
}

pub struct RunInfo {
    pub origin: String,
    pub label: String,
    pub payload: Option<String>,
    pub bytes: i64,
    pub content_type: Option<String>,
    pub event: Option<String>,
    pub signed: bool,
}

fn webhook_json(r: &Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>("id")?, "routineId": r.get::<_, String>("routine_id")?, "label": r.get::<_, String>("label")?,
        "hint": r.get::<_, String>("hint")?, "signed": r.get::<_, Option<String>>("secret")?.is_some(), "createdAt": r.get::<_, i64>("created_at")?,
        "lastUsedAt": r.get::<_, Option<i64>>("last_used_at")?, "lastStatus": r.get::<_, Option<String>>("last_status")?,
    }))
}

pub(crate) fn get_message(c: &Connection, id: i64) -> rusqlite::Result<Message> {
    c.query_row("SELECT * FROM messages WHERE id = ?", [id], message_row)
}

const GET_TASK: &str = "SELECT t.*, m.text, coalesce(m.thread_id, (SELECT o.thread_id FROM messages o WHERE o.id = t.origin_id)) AS thread_id, b.name AS bot_name, t.origin_id IS NOT NULL AND t.origin_id IN (SELECT id FROM tasks) AS nested,
    (SELECT SUM(u.cost_run) FROM usage u WHERE u.task_id = t.id) AS cost_usd,
    (SELECT SUM(u.cost_usd) FROM usage u WHERE u.task_id = t.id AND u.cost_basis IS NULL) AS cost_unverified_usd,
    EXISTS (SELECT 1 FROM dismissed d WHERE d.bot_id = t.bot_id AND d.run_id = t.id AND d.at >= t.finished_at) AS dismissed,
    (SELECT json_object('harness', r.harness, 'level', r.level, 'model', r.model, 'effort', r.effort, 'source', r.source, 'cap', r.cap, 'step', r.step,
      'reason', r.reason, 'caps', json(r.caps), 'signals', json(r.signals), 'ctxMode', r.ctx_mode, 'switchedFrom', r.switched_from, 'budget', json(r.budget),
      'shadow', CASE WHEN r.shadow_source IS NULL THEN NULL ELSE json_object('level', r.shadow_level, 'model', r.shadow_model, 'effort', r.shadow_effort,
        'source', r.shadow_source, 'reason', r.shadow_reason) END)
      FROM route_log r WHERE r.task_id = t.id) AS route
    FROM tasks t LEFT JOIN messages m ON m.id = t.id LEFT JOIN bots b ON b.id = t.bot_id";

/// Messages the user sees in a Bot's chat. A task's own messages stay out of it, except the
/// cards that need the user. So does a routine that had nothing to say (see `Db::silence`).
const IN_CHAT: &str = "(status IS NOT 'silent' AND (role NOT IN ('peer', 'bot') OR coalesce(json_extract(question, '$.handoff'), 0) OR coalesce(json_extract(question, '$.approval'), 0)
    OR coalesce(CASE role WHEN 'peer' THEN id ELSE reply_to END, 0) NOT IN (SELECT id FROM tasks WHERE dir IS NOT NULL)))";

/// Where a search snippet's highlight starts and ends: private-use characters, never shown.
pub const MARKS: [char; 2] = ['\u{E000}', '\u{E001}'];

/// The user's words as an FTS5 query that is never FTS5 syntax: each word quoted (quotes doubled), all required,
/// the last as a prefix. None when no word has a letter or digit.
fn fts_query(q: &str) -> Option<String> {
    let words: Vec<String> = q.split_whitespace().filter(|w| w.chars().any(char::is_alphanumeric)).take(8)
        .map(|w| format!("\"{}\"", w.replace('"', "\"\""))).collect();
    (!words.is_empty()).then(|| format!("{}*", words.join(" ")))
}

/// `snippet`, unless `text` holds lines of saved files: then one cut from the words, so no path shows.
pub(crate) fn without_files(text: &str, snippet: String, word: &str) -> String {
    if files_apart(text).1.is_empty() { snippet } else { snip(&readable(text), word) }
}

/// About 60 characters each side of the first match of `q` in `text` (ASCII case-insensitive, like SQLite's lower()), marked.
pub fn snip(text: &str, q: &str) -> String {
    let text: String = text.split_whitespace().collect::<Vec<_>>().join(" ").replace(MARKS, "");
    let Some(at) = (!q.is_empty()).then(|| text.to_ascii_lowercase().find(&q.to_ascii_lowercase())).flatten() else {
        return text.chars().take(120).collect();
    };
    let end = at + q.len();
    let before: String = text[..at].chars().rev().take(60).collect::<Vec<_>>().into_iter().rev().collect();
    let after: String = text[end..].chars().take(60).collect();
    let (pre, post) = (if before.len() < at { "…" } else { "" }, if after.len() < text.len() - end { "…" } else { "" });
    format!("{pre}{before}{}{}{}{after}{post}", MARKS[0], &text[at..end], MARKS[1])
}

/// A message that names a file, with the task it answers (its title only if it has one).
pub struct Named {
    pub id: i64,
    pub bot: String,
    pub by_bot: bool,
    pub text: String,
    pub at: i64,
    pub thread: i64,
    pub task: Option<i64>,
    pub title: Option<String>,
}

const NAMED: &str = "SELECT m.id, m.bot_id, m.role, m.text, m.created_at, coalesce(m.thread_id, m.id), t.id, t.title
    FROM messages_fts CROSS JOIN messages m ON m.id = messages_fts.rowid LEFT JOIN tasks t ON t.id = m.reply_to AND m.role = 'bot'";

fn named(r: &rusqlite::Row) -> rusqlite::Result<Named> {
    Ok(Named { id: r.get(0)?, bot: r.get(1)?, by_bot: r.get::<_, String>(2)? == "bot", text: r.get(3)?, at: r.get(4)?, thread: r.get(5)?, task: r.get(6)?, title: r.get(7)? })
}

/// A task's progress bubble: it shows in the chat but is never new (no unread, no last message, no card).
const PROGRESS: &str = "(role = 'bot' AND question IS NULL AND reply_to IN (SELECT id FROM tasks WHERE dir IS NOT NULL))";

/// A row to add to `messages`.
#[derive(Default)]
struct New<'a> {
    bot: &'a str,
    role: &'a str,
    text: &'a str,
    question: Option<&'a Value>,
    error: bool,
    status: Option<&'a str>,
    from_bot: Option<&'a str>,
    reply_to: Option<i64>,
    /// None: it opens a thread of its own.
    thread: Option<i64>,
}

/// The only way into `messages`: every row gets its thread, in the same statement (a crash can't leave one without).
fn insert_message(c: &Connection, m: &New) -> rusqlite::Result<Message> {
    // Its own id, when it opens a thread: AUTOINCREMENT gives the one after the highest ever used.
    c.execute(
        "INSERT INTO messages (bot_id, role, text, question, error, status, from_bot, reply_to, created_at, thread_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?,
           coalesce(?, 1 + max(coalesce((SELECT seq FROM sqlite_sequence WHERE name = 'messages'), 0), coalesce((SELECT max(id) FROM messages), 0))))",
        params![m.bot, m.role, m.text, m.question.map(|q| q.to_string()), m.error, m.status, m.from_bot, m.reply_to, now(), m.thread],
    )?;
    get_message(c, c.last_insert_rowid())
}

/// A request of the user, queued, in a thread of its own.
pub(crate) fn add_request(c: &Connection, bot: &str, text: &str) -> rusqlite::Result<Message> {
    insert_message(c, &New { bot, role: "user", text, status: Some("queued"), ..Default::default() })
}

/// The thread of message `id`. If it's gone with its Bot but was a task, that of what the task came from.
pub(crate) fn thread_of(c: &Connection, id: Option<i64>) -> rusqlite::Result<Option<i64>> {
    let mut up = id;
    while let Some(id) = up {
        let thread = c.prepare_cached("SELECT thread_id FROM messages WHERE id = ?")?.query_row([id], |r| r.get::<_, Option<i64>>(0)).optional()?.flatten();
        if thread.is_some() {
            return Ok(thread);
        }
        // Only to an older one, so this ends whatever the data says.
        up = c.prepare_cached("SELECT CAST(origin_id AS INTEGER) FROM tasks WHERE id = ?1 AND CAST(origin_id AS INTEGER) < ?1")?.query_row([id], |r| r.get(0)).optional()?;
    }
    Ok(None)
}

/// Gives a thread to the messages without one: all of them the first time, later those an older version wrote after a
/// rollback. In order of id, so what a message answers has its own already. No parent, or a wrong one: its own thread.
fn fill_threads(c: &Connection) -> rusqlite::Result<()> {
    let tx = rusqlite::Transaction::new_unchecked(c, rusqlite::TransactionBehavior::Immediate)?;
    // Cards up to here close as they did before threads (see `OPEN_CARD`): the messages after them had no thread to choose.
    // shortcut: after a rollback that also covers the cards this version made before it; ADR 0020 says why that's fine.
    tx.execute(
        "INSERT INTO kv (key, value) VALUES ('threads_since', coalesce((SELECT max(id) FROM messages WHERE thread_id IS NULL), 0))
          ON CONFLICT (key) DO UPDATE SET value = max(value, excluded.value)",
        [],
    )?;
    let rows: Vec<(i64, Option<i64>)> = tx
        .prepare(
            "SELECT m.id, CAST(CASE WHEN m.role = 'peer' THEN t.origin_id WHEN m.role IN ('bot', 'reply') THEN m.reply_to END AS INTEGER)
              FROM messages m LEFT JOIN tasks t ON t.id = m.id WHERE m.thread_id IS NULL ORDER BY m.id",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, parent) in rows {
        let thread = thread_of(&tx, parent)?.unwrap_or(id);
        tx.prepare_cached("UPDATE messages SET thread_id = ? WHERE id = ?")?.execute([thread, id])?;
    }
    tx.commit()
}

/// The lines the user wrote: without the Telegram mark, quotes, and attachments.
pub(crate) fn own_lines(m: &Message) -> impl Iterator<Item = &str> {
    lines(m).filter(|l| ![">", "Attachment: ", "File path: "].iter().any(|p| l.starts_with(p)))
}

fn lines(m: &Message) -> impl Iterator<Item = &str> {
    text_lines(&m.text)
}

fn text_lines(text: &str) -> impl Iterator<Item = &str> {
    text.strip_prefix(crate::telegram::PREFIX.trim_end()).unwrap_or(text).lines().map(str::trim).filter(|l| !l.is_empty())
}

/// The name in a line the app wrote for a file it saved: "File path: .../attachments/<32 hex>/<name>". Or for a Bot's page: "File path: /pages/<id>/<name>.html".
fn saved_file(line: &str) -> Option<&str> {
    let (dir, name) = line.strip_prefix("File path: ")?.rsplit_once('/')?;
    if let Some(id) = dir.strip_prefix("/pages/") {
        return (!id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) && name.len() > 5 && name.ends_with(".html")).then_some(name);
    }
    let (root, id) = dir.rsplit_once('/')?;
    let ours = root.ends_with("/attachments") && id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    (ours && !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))).then_some(name)
}

/// The text without the lines of saved files (outside fenced code), and those files' names. As `fileBlocks` in the web app.
pub(crate) fn files_apart(text: &str) -> (String, Vec<&str>) {
    let (mut rest, mut names, mut fence) = (String::new(), Vec::new(), "");
    let mut all: Vec<&str> = text.split_inclusive('\n').collect();
    // What the app added at the end is its own, also after a fence nobody closed.
    let mut tail = Vec::new();
    loop {
        let end = all.iter().rposition(|l| !l.trim().is_empty()).map_or(0, |i| i + 1);
        let pair = all[..end].last_chunk::<2>().and_then(|[a, b]| {
            let file = saved_file(b.trim_end_matches(['\r', '\n']))?;
            let name = a.strip_prefix("Attachment: ")?.trim();
            Some(if name.is_empty() { file } else { name })
        });
        let Some(name) = pair else { break };
        tail.push(name);
        all.truncate(end - 2);
    }
    let mut lines = all.into_iter().peekable();
    while let Some(line) = lines.next() {
        let bare = line.trim_end_matches(['\r', '\n']);
        let mark = ["```", "~~~"].into_iter().find(|m| bare.trim_start_matches(' ').starts_with(m));
        if let Some(mark) = mark {
            fence = if fence.is_empty() { mark } else if fence == mark { "" } else { fence };
        } else if fence.is_empty() {
            if let Some(file) = saved_file(bare) {
                names.push(file);
                continue;
            }
            let next = lines.peek().and_then(|n| saved_file(n.trim_end_matches(['\r', '\n'])));
            if let (Some(name), Some(file)) = (bare.strip_prefix("Attachment: "), next) {
                names.push(if name.trim().is_empty() { file } else { name.trim() });
                lines.next();
                continue;
            }
        }
        rest.push_str(line);
    }
    names.extend(tail.into_iter().rev());
    // Only the mark Telegram puts in front is left: no words.
    if !names.is_empty() && rest.trim() == crate::telegram::PREFIX.trim_end() {
        rest.clear();
    }
    (rest, names)
}

/// What a title, a preview or a search shows of a text: the words, or the files' names when there are none.
pub(crate) fn readable(text: &str) -> String {
    let (rest, names) = files_apart(text);
    match (names.is_empty(), rest.trim()) {
        (true, _) => text.into(),
        (false, "") => names.join(", "),
        (false, words) => words.into(),
    }
}

/// A thread's title: the one a local model gave it, or the first line of its opening message.
pub(crate) fn thread_title(m: &Message) -> String {
    if let Some(t) = &m.thread_title {
        return t.clone();
    }
    // Nothing but quotes and attachments: the first of them says more than no title.
    let text = readable(&m.text);
    let line = own_lines(m).next().or_else(|| text_lines(&text).next());
    title(line.or(m.question.as_ref().and_then(|q| q["title"].as_str())).unwrap_or(""))
}

/// `messages m`, with the time as ?1: a card still waiting for the user. An approval before its deadline; a question or
/// handoff the user hasn't answered, dismissed, or written after in its thread, or from Telegram without replying to a
/// Bot's message, where no thread is chosen. A card from before threads: written after at all. A handoff whose run still goes on stays open whatever they
/// wrote: its Bot may be waiting on it. The same rule lists the cards and decides whether one can still be answered.
/// CROSS JOIN: few rows come from Telegram, many messages follow an old card. Use it before `IN_CHAT`, which reads every row.
pub(crate) const OPEN_CARD: &str = "m.role = 'bot' AND m.question IS NOT NULL AND json_extract(m.question, '$.picked') IS NULL
    AND CASE WHEN coalesce(json_extract(m.question, '$.approval'), 0) THEN coalesce(json_extract(m.question, '$.expiresAt'), 0) > ?1
      WHEN json_extract(m.question, '$.handoff') AND EXISTS (SELECT 1 FROM messages r WHERE r.id = m.reply_to AND r.status = 'running') THEN 1
      WHEN m.id <= coalesce((SELECT value FROM kv WHERE key = 'threads_since'), 0)
        THEN NOT EXISTS (SELECT 1 FROM messages u WHERE u.bot_id = m.bot_id AND u.role = 'user' AND u.id > m.id)
      ELSE NOT EXISTS (SELECT 1 FROM messages u WHERE u.thread_id = m.thread_id AND u.id > m.id AND u.role = 'user' AND u.bot_id = m.bot_id)
        AND NOT EXISTS (SELECT 1 FROM telegram_in t CROSS JOIN messages u ON u.id = t.message_id WHERE t.message_id > m.id AND u.bot_id = m.bot_id AND u.reply_to IS NULL) END";

/// How long an approval for a whole request lasts. The web says it too (`WORK` in confirm.svelte.ts).
pub const WORK_DAYS: i64 = 3;

/// `question`, with the time as ?1: an approval for the whole request that still holds. An expired card has `picked` 0 too.
pub(crate) const GRANT: &str = "CASE WHEN json_valid(question) THEN json_extract(question, '$.approval') = 1 AND json_extract(question, '$.work') = 1
    AND json_extract(question, '$.picked') = 0 AND json_extract(question, '$.expired') IS NULL AND json_extract(question, '$.revokedAt') IS NULL
    AND json_extract(question, '$.until') > ?1 ELSE 0 END";

/// The message that carries a task to the Bot that does it.
fn add_peer(c: &Connection, bot_id: &str, text: &str, from_bot: &str, thread: Option<i64>) -> rusqlite::Result<Message> {
    insert_message(c, &New { bot: bot_id, role: "peer", text, status: Some("queued"), from_bot: Some(from_bot), thread, ..Default::default() })
}

/// The outcome of task `id`, for its asker: an error if the task failed (not if it was cancelled).
fn add_reply(c: &Connection, id: i64, text: &str) -> rusqlite::Result<Option<Message>> {
    let of = "SELECT t.asker_id, t.bot_id, t.status IN ('failed', 'interrupted') FROM tasks t JOIN bots b ON b.id = t.asker_id WHERE t.id = ?";
    let of: Option<(String, String, bool)> = c.query_row(of, [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
    let Some((asker, bot, error)) = of else { return Ok(None) };
    let thread = thread_of(c, Some(id))?;
    insert_message(c, &New { bot: &asker, role: "reply", text, error, status: Some("queued"), from_bot: Some(&bot), reply_to: Some(id), thread, ..Default::default() }).map(Some)
}

/// How the meeting that the user's message `asked` for ended (meeting.rs), for the Bot that opened it. None: the message is gone.
pub(crate) fn add_outcome(c: &Connection, asked: i64, text: &str, error: bool) -> rusqlite::Result<Option<Message>> {
    let bot: Option<String> = c.query_row("SELECT m.bot_id FROM messages m JOIN bots b ON b.id = m.bot_id WHERE m.id = ?", [asked], |r| r.get(0)).optional()?;
    let Some(bot) = bot else { return Ok(None) };
    let thread = thread_of(c, Some(asked))?;
    insert_message(c, &New { bot: &bot, role: "reply", text, error, status: Some("queued"), reply_to: Some(asked), thread, ..Default::default() }).map(Some)
}

fn insert_route(c: &Connection, task: i64, bot: &str, r: &Route) -> rusqlite::Result<()> {
    c.execute(
        "INSERT OR IGNORE INTO route_log (task_id, bot_id, harness, level, model, effort, baseline, source, rule, cap, root, step, ask_up, created_at,
           policy_ver, reason, caps, signals, shadow_level, shadow_model, shadow_effort, shadow_source, shadow_reason, ctx_mode, switched_from, budget, cand_level, escalated)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params![
            task, bot, r.harness, r.level, r.model, r.effort, r.baseline, r.source, r.rule, r.cap, r.root.unwrap_or(task), r.step, now(),
            r.policy_ver, r.reason, r.caps, r.signals, r.shadow_level, r.shadow_model, r.shadow_effort, r.shadow_source, r.shadow_reason, r.ctx_mode, r.switched_from, r.budget, r.cand_level, r.escalated.then_some(1)
        ],
    )
    .map(|_| ())
}

fn add_signal(c: &Connection, task: i64, code: &str, detail: Option<&str>, by: &str) -> rusqlite::Result<()> {
    let root: i64 = c.query_row(CHAIN_ROOT, [task], |r| r.get(0))?;
    c.execute("INSERT INTO route_signal (task_id, root, code, detail, by, created_at) VALUES (?, ?, ?, ?, ?, ?)", params![task, root, code, detail, by, now()])?;
    Ok(())
}

pub(crate) fn tg_queue(c: &Connection, source: Option<i64>, parts: &[String], markup: Option<&str>) -> rusqlite::Result<()> {
    for (i, text) in parts.iter().enumerate() {
        let m = markup.filter(|_| i + 1 == parts.len());
        // Every part is HTML now; rows from before have html = 0 and go as plain text.
        c.execute("INSERT OR IGNORE INTO telegram_out (source, part, text, markup, html) VALUES (?, ?, ?, ?, 1)", params![source, i as i64, text, m])?;
    }
    Ok(())
}

/// A chat bubble of the Bot. If it shows in the chat, the user hasn't read it yet.
pub(crate) fn add_bubble(c: &Connection, bot_id: &str, reply_to: Option<i64>, text: &str, question: Option<&Value>, error: bool) -> rusqlite::Result<Message> {
    let m = insert_message(c, &New { bot: bot_id, role: "bot", text, question, error, reply_to, thread: thread_of(c, reply_to)?, ..Default::default() })?;
    c.execute(&format!("UPDATE bots SET unread = 1 WHERE id = ? AND (SELECT {IN_CHAT} FROM messages WHERE id = ?)"), params![bot_id, m.id])?;
    Ok(m)
}

/// Ends a task, once: None if it had already ended. With `reply`, queues the outcome for the asker,
/// unless the asker is itself a task: that one only gets it while it runs. `go_on`: it was stopped for the user's note,
/// and the task that carries the note no longer waits for this one.
fn finish_task(c: &Connection, id: i64, status: &str, error: Option<&str>, reply: bool, go_on: bool) -> rusqlite::Result<Option<Outcome>> {
    let open = format!("{GET_TASK} WHERE t.id = ? AND t.status IN ('queued', 'running')");
    let Some(task) = c.query_row(&open, [id], task_row).optional()? else { return Ok(None) };
    let result = {
        let bubbles = "SELECT text FROM messages WHERE bot_id = ? AND id > ?2 AND reply_to = ?2 AND role = 'bot' AND NOT error AND text != '' ORDER BY id";
        let mut s = c.prepare(bubbles)?;
        s.query_map(params![task.bot_id, id], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?.join("\n\n")
    };
    c.execute("UPDATE tasks SET status = ?, result = ?, error = ?, finished_at = ? WHERE id = ?", params![status, result, error, now(), id])?;
    crate::recall::kick();
    c.execute("UPDATE messages SET status = 'done' WHERE id = ?", [id])?;
    let mut text = reply_text(id, status, &result, error);
    if go_on {
        c.execute("UPDATE tasks SET after_id = NULL WHERE after_id = ?1 AND continues = ?1 AND id IN (SELECT next_id FROM notes WHERE run_id = ?1)", [id])?;
    } else if task.started_at.is_none() {
        miss_carried(c, id)?;
    }
    // A review called off while its work goes on: what waited for the line's approval hears at the line's end.
    if status != "done" && let Some(line) = task.line && let Some(open) = line_open(c, line, None)? {
        c.execute("UPDATE tasks SET after_id = ? WHERE after_id = ? AND status = 'queued' AND line IS NOT ?", params![open, id, line])?;
    }
    // The tasks that wait for this one start, or go down with it. In a line, done isn't approved.
    let stopped = match task.line {
        Some(line) if status == "done" => !line_goes_on(c, &task)? && !line_end(c, line, None)?.0,
        _ => false,
    };
    let done = status == "done" && !stopped;
    let next = "WITH RECURSIVE next(id) AS (SELECT id FROM tasks WHERE after_id = ?1 AND status = 'queued'
          UNION SELECT t.id FROM tasks t JOIN next ON t.after_id = next.id WHERE t.status = 'queued' AND NOT ?2)
        SELECT t.id, t.title, b.name, t.origin_id FROM tasks t JOIN next USING (id) LEFT JOIN bots b ON b.id = t.bot_id ORDER BY t.id";
    let next: Vec<(i64, String, Option<String>, Option<i64>)> =
        c.prepare(next)?.query_map(params![id, done], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<rusqlite::Result<_>>()?;
    let request = root(c, task.origin_id);
    let waited = next.iter().map(|n| n.0).collect();
    let (mut list, mut others) = (String::new(), Vec::new());
    for (n, title, bot, origin) in next {
        let same = root(c, origin) == request;
        if same {
            list += &format!("\n- Task #{n} ({}): {title}", bot.as_deref().unwrap_or("deleted Bot"));
        }
        if !done {
            let why = match task.line {
                Some(line) if stopped => format!("Line #{line}, which it was waiting for, stopped without an approval."),
                _ => format!("Task #{id}, which it was waiting for, is {status}."),
            };
            c.execute("UPDATE tasks SET status = 'cancelled', error = ?, finished_at = ? WHERE id = ?", params![why, now(), n])?;
            c.execute("UPDATE messages SET status = 'done' WHERE id = ?", [n])?;
            miss_carried(c, n)?;
            if !same {
                others.extend(add_reply(c, n, &reply_text(n, "cancelled", "", Some(&why)))?); // this reply isn't theirs
            }
        }
    }
    if !list.is_empty() {
        text += if done { "\n\nNow it can start:" } else { "\n\nCancelled, because they were waiting for it:" };
        text += &list;
    }
    // The asker of a line hears its end only, with the work next to what the review said of it.
    let silent = match task.line {
        Some(line) => line_open(c, line, None)?.is_some(),
        None => false,
    };
    if task.review && !silent {
        let work = "SELECT id, result FROM tasks WHERE line = ? AND NOT review AND status = 'done' ORDER BY id DESC LIMIT 1";
        if let Some((work, result)) = c.query_row(work, [task.line], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))).optional()? {
            text += &format!("\n\nResult of the work (task #{work}):\n{}", result.chars().take(MAX_WORK).collect::<String>());
            if result.chars().nth(MAX_WORK).is_some() {
                text += &format!("\n\n[Cut. Full result: botctl task {work}]");
            }
        }
    }
    // A night job's end is read in its report: a message would start the asker, at night.
    let reply = if reply && !silent && !task.nested && task.night.is_none() { add_reply(c, id, &text)? } else { None };
    Ok(Some((text, reply, others, waited)))
}

/// The line this task is a step of.
fn line_of(c: &Connection, id: i64) -> rusqlite::Result<Option<i64>> {
    Ok(c.query_row("SELECT line FROM tasks WHERE id = ?", [id], |r| r.get(0)).optional()?.flatten())
}

/// The open step of a line that no other one waits for, so its last so far. None: the line is over. `not`: as if that one weren't there.
fn line_open(c: &Connection, line: i64, not: Option<i64>) -> rusqlite::Result<Option<i64>> {
    let sql = "SELECT id FROM tasks t WHERE line = ?1 AND status IN ('queued', 'running') AND id IS NOT ?2
        ORDER BY EXISTS (SELECT 1 FROM tasks n WHERE n.line = ?1 AND n.status = 'queued' AND n.after_id = t.id), status = 'running', id DESC LIMIT 1";
    c.query_row(sql, params![line, not], |r| r.get(0)).optional()
}

/// The task ?1 and those it waits for, however far up.
const WAITS_FOR: &str = "WITH RECURSIVE up(id) AS (SELECT ?1 UNION SELECT t.after_id FROM tasks t JOIN up USING (id) WHERE t.after_id IS NOT NULL) SELECT id FROM up";

/// `line_open` as task `me` sees it: a round that waits for `me` is work for later, and to wait for each other would be for ever.
fn line_open_for(c: &Connection, line: i64, me: Option<i64>) -> rusqlite::Result<Option<i64>> {
    let Some(open) = line_open(c, line, None)? else { return Ok(None) };
    let later = me.map(|me| c.query_row(&format!("SELECT ?2 IN ({WAITS_FOR})"), [open, me], |r| r.get(0))).transpose()?.unwrap_or(false);
    Ok((!later).then_some(open))
}

/// What to wait for, to start after a line: its last step so far, or the one it ended with. None: it ended without an approval.
fn line_last(c: &Connection, line: i64, me: Option<i64>) -> rusqlite::Result<Option<i64>> {
    match line_open_for(c, line, me)? {
        Some(id) => Ok(Some(id)),
        None if line_end(c, line, me)?.0 => c.query_row("SELECT id FROM tasks WHERE line = ? AND status = 'done' ORDER BY finished_at DESC, id DESC LIMIT 1", [line], |r| r.get(0)),
        None => Ok(None),
    }
}

/// Reviews of a line that ended with a verdict.
fn line_reviews(c: &Connection, line: i64) -> rusqlite::Result<i64> {
    c.query_row("SELECT count(*) FROM tasks WHERE line = ? AND review AND status = 'done' AND verdict IS NOT NULL", [line], |r| r.get(0))
}

/// Does the line go on after this step, which is done? Another one waits for it; for a work that is blocked, only a work counts.
fn line_goes_on(c: &Connection, t: &Task) -> rusqlite::Result<bool> {
    let blocked = !t.review && verdict_code(t) == Some("blocked");
    c.query_row("SELECT EXISTS (SELECT 1 FROM tasks WHERE line = ? AND status = 'queued' AND after_id = ? AND NOT (review AND ?))", params![t.line, t.id, blocked], |r| r.get(0))
}

pub fn verdict_code(t: &Task) -> Option<&str> {
    t.verdict.as_ref()?["code"].as_str()
}

/// How a line stands: is it over and approved, and the words for whoever waited for it. For task `me`, without the round that waits for it.
fn line_end(c: &Connection, line: i64, me: Option<i64>) -> rusqlite::Result<(bool, String)> {
    if let Some(open) = line_open_for(c, line, me)? {
        return Ok((false, format!("Line #{line} is still at work, on task #{open}.")));
    }
    // Its steps from the last one: what ran, and a review that never started.
    let steps: Vec<Task> = c.prepare(&format!("{GET_TASK} WHERE t.line = ? AND t.status != 'queued' ORDER BY t.id DESC"))?.query_map([line], task_row)?.collect::<rusqlite::Result<_>>()?;
    let Some(last) = steps.iter().filter(|t| t.started_at.is_some()).max_by_key(|t| (t.finished_at, t.id)) else {
        return Ok((false, format!("Line #{line}: it never started.")));
    };
    let of = |t: &Task, k: &str| t.verdict.as_ref().and_then(|v| v[k].as_str()).unwrap_or_default().to_string();
    let (dir, note) = (last.dir.clone().unwrap_or_default(), of(last, "note"));
    let n = line_reviews(c, line)?;
    let reviews = format!("{n} review{}", if n == 1 { "" } else { "s" });
    let step = if last.review { "review" } else { "work" };
    let stop = |why: String| Ok((false, format!("Line #{line}: {}. It's in {dir}.", why.trim_end_matches('.'))));
    if last.status != "done" {
        return stop(format!("stopped, not approved: the {step} (task #{}) is {}", last.id, last.status));
    }
    let head = |t: &Task| of(t, "head").chars().take(7).collect::<String>();
    match (last.review, verdict_code(last)) {
        (true, Some("approved")) => {
            let at = match head(last) {
                h if h.is_empty() => String::new(),
                h => format!(", at commit {h}"),
            };
            let dirty = if last.verdict.as_ref().is_some_and(|v| v["dirty"] == true) { " The folder also has changes that aren't committed." } else { "" };
            Ok((true, format!("Line #{line}: approved after {reviews}{at}, in {dir}.{dirty} Nothing was published by the line.")))
        }
        (_, Some("blocked")) => stop(format!("stopped, not approved: the {step} (task #{}) needs a decision first: {note}", last.id)),
        (true, None) => stop(format!("stopped, not approved: the review (task #{}) gave no verdict. Read what it says", last.id)),
        (true, Some("minor")) => stop(format!("the review (task #{}) approved it but for small fixes, which weren't made", last.id)),
        (true, _) if n >= MAX_REVIEWS => stop(format!("stopped after {reviews}. Don't start another round: ask the user")),
        (true, _) => stop(format!("stopped, not approved: the review (task #{}) asked for changes, which weren't made", last.id)),
        // Only small fixes follow a "minor" with no review of their own.
        (false, _) => match steps.iter().find(|t| t.review).filter(|r| r.status == "done" && verdict_code(r) == Some("minor")) {
            Some(r) => {
                let read = match head(r) {
                    h if h.is_empty() => String::new(),
                    h => format!(": read git -C {dir} diff {h}"),
                };
                Ok((true, format!("Line #{line}: approved after {reviews}, then small fixes nobody reviewed{read}. It's in {dir}. Nothing was published by the line.")))
            }
            None => stop("the work is done, but nobody reviewed it".into()),
        },
    }
}

/// Queues a task for Bot `to`, by default in its own folder under `dirs`. If the same one is still
/// open, returns that and `false`: a command repeated after a timeout must not repeat the work.
/// The same text for another project or folder is another task. From another request it's refused:
/// the result goes to the first one only, and doing it twice must be a choice.
/// What tasks ask each other is their own business: only the same asking task can repeat it,
/// and it has one open question at a time, since that runs in its place.
/// Fails if `to` was deleted, or if the task to wait for can't end well any more.
fn add_task(tx: &Connection, to: &str, from: &str, text: &str, origin: Option<i64>, dirs: &Path, o: &Options) -> Result<(Message, bool), Box<dyn std::error::Error>> {
    // What waits for a line waits for its approval, so for its last step.
    let mut after = o.after;
    // The server makes this work go on (the user's notes, a stronger model, the other harness).
    let old = o.continues.filter(|_| o.route.is_some() || !o.notes.is_empty());
    if let Some(line) = o.after.map(|id| line_of(tx, id)).transpose()?.flatten().filter(|l| o.line.is_none_or(|(mine, _)| mine != *l)) {
        after = line_last(tx, line, old)?;
        if after.is_none() {
            return Err(format!("Line #{line} ended without an approval, so nothing can start after it").into());
        }
    }
    let open = "SELECT m.*, t.origin_id FROM tasks t JOIN messages m ON m.id = t.id
                WHERE t.status IN ('queued', 'running') AND t.bot_id = ?1 AND t.asker_id = ?2 AND m.text = ?3
                AND (CASE WHEN ?4 IN (SELECT id FROM tasks) THEN t.origin_id = ?4
                     ELSE t.origin_id IS NULL OR t.origin_id NOT IN (SELECT id FROM tasks) END)
                AND (CASE WHEN ?5 IS NULL THEN coalesce(t.dir, (?12 || t.id)) = (?12 || t.id) ELSE t.dir = ?5 AND t.dir != (?12 || t.id) END)
                AND t.repo IS ?6 AND t.lock IS ?7 AND t.model IS ?8 AND t.after_id IS ?9 AND t.continues IS ?10 AND t.project IS ?11";
    let own = format!("{}/", dirs.display()); // plus the id: the folder of a task that named none
    let same = params![to, from, text, origin, o.dir, o.repo, o.lock, o.model, after, o.continues, o.project, own];
    let same: Vec<(Message, Option<i64>)> = tx.prepare(open)?.query_map(same, |r| Ok((message_row(r)?, r.get("origin_id")?)))?.collect::<rusqlite::Result<_>>()?;
    if let (Some(_), Some((m, _))) = (&o.night, same.first()) {
        return Err(format!("Task #{} is doing exactly this", m.id).into()); // joined, the job would follow a task that isn't its own
    }
    let mine = root(tx, origin);
    if let Some((m, _)) = same.iter().find(|(_, o)| root(tx, *o) == mine) {
        return Ok((m.clone(), false));
    }
    if let Some((m, _)) = same.first() {
        return Err(format!("Task #{} is doing exactly this for another request, and its result won't come to this one. Say so, or word the task differently to have it done twice", m.id).into());
    }
    if let (Some(id), None) = (o.continues, o.line)
        && let Some(line) = line_of(tx, id)?
        && let Some(open) = line_open(tx, line, None)?
    {
        return Err(format!("Line #{line} is still at work, on task #{open}: its end comes as a message").into());
    }
    let question = "SELECT t.id, b.name FROM tasks t JOIN tasks me ON me.id = t.origin_id LEFT JOIN bots b ON b.id = t.bot_id
                    WHERE t.origin_id = ? AND t.status IN ('queued', 'running')";
    if let Some((id, bot)) = tx.query_row(question, [origin], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))).optional()? {
        let bot = bot.unwrap_or("a deleted Bot".into());
        return Err(format!("Your question #{id} to {bot} is still open. Repeat that command to keep waiting, or drop it with: botctl cancel {id}").into());
    }
    if let Some(after) = after {
        let status: String = tx.query_row("SELECT status FROM tasks WHERE id = ?", [after], |r| r.get(0))?;
        if !["queued", "running", "done"].contains(&status.as_str()) {
            return Err(format!("Task #{after} is {status}, so nothing can start after it").into());
        }
    }
    let m = add_peer(tx, to, text, from, o.thread.or(thread_of(tx, origin)?))?;
    let dir = o.dir.clone().unwrap_or_else(|| dirs.join(m.id.to_string()).to_string_lossy().into());
    // What a routine asks for can wait.
    let routine = request(tx, origin).is_some_and(|m| m.role == "routine");
    let meet = if crate::meeting::wait(tx)? > 0 { o.meet.as_ref() } else { None };
    let priority = if o.urgent { 1 } else if o.night.is_some() { -2 } else { -i64::from(routine) };
    tx.execute(
        "INSERT INTO tasks (id, bot_id, asker_id, origin_id, status, title, project, dir, repo, lock, model, after_id, continues, priority, timeout_min, created_at, kind, escalate, run_harness, line, review, meet)
          VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params![m.id, to, from, origin, title(o.title.as_deref().unwrap_or(text)), o.project, dir, o.repo, o.lock, o.model, after, o.continues, priority, o.timeout, m.created_at, o.kind, o.escalate, o.run_harness, o.line.map(|l| l.0), o.line.is_some_and(|l| l.1), meet],
    )?;
    if let Some(n) = &o.night {
        crate::night::started(tx, n, m.id, m.created_at)?;
    }
    crate::projects::join_by_folder(tx, m.thread, m.id, o.repo.as_deref(), o.dir.as_deref(), dirs, m.created_at)?;
    if let Some(r) = &o.route {
        insert_route(tx, m.id, to, r)?;
    }
    if let Some(id) = o.continues {
        tx.execute("UPDATE tasks SET (session_id, harness) = (SELECT session_id, harness FROM tasks WHERE id = ?) WHERE id = ?", [id, m.id])?;
        // A chain that moved to another harness goes on there, in its session; an explicit --model runs on the Bot's own.
        if o.model.is_none() {
            tx.execute("UPDATE tasks SET run_harness = coalesce(run_harness, (SELECT run_harness FROM tasks WHERE id = ?)) WHERE id = ?", [id, m.id])?;
        }
        // The asker says why the last attempt failed: it counts for this continue's level (router v2).
        let code = o.signal.as_deref().or(o.escalate.then_some("explicit_request"));
        if let Some(code) = code {
            tx.execute("UPDATE tasks SET signal = ? WHERE id = ?", params![code, m.id])?;
            add_signal(tx, m.id, code, Some(&text.chars().take(300).collect::<String>()), "asker")?;
        }
    }
    // What waits for that work waits for this one now.
    if let Some(old) = old {
        tx.execute("UPDATE tasks SET after_id = ?1 WHERE after_id = ?2 AND status = 'queued' AND id != ?1", [m.id, old])?;
        tx.execute("UPDATE tasks SET verdict = NULL WHERE id = ?", [old])?; // of a step that isn't over
        carry_notes(tx, &o.notes, m.id)?;
    }
    Ok((m, true))
}

/// Message `next` brings these notes to the Bot.
fn carry_notes(c: &Connection, notes: &[i64], next: i64) -> rusqlite::Result<()> {
    for id in notes {
        c.execute("UPDATE notes SET next_id = ? WHERE id = ?", [next, *id])?;
    }
    Ok(())
}

/// `next` won't run, so its notes don't reach the Bot.
fn miss_carried(c: &Connection, next: i64) -> rusqlite::Result<()> {
    c.execute("UPDATE notes SET state = 'missed' WHERE next_id = ? AND state = 'sent'", [next]).map(|_| ())
}

fn request(c: &Connection, origin: Option<i64>) -> Option<Message> {
    get_message(c, root(c, origin)?).ok().filter(|m| m.role != "reply")
}

/// The id of the message that started it all: the request. It's the border between tasks. Results,
/// sessions, and repeated commands stay within one, because requests may come from different places
/// and their answers go back there.
/// If the way up is broken, the last message found: then it counts as a request of its own.
fn root(c: &Connection, origin: Option<i64>) -> Option<i64> {
    // The outcome of a meeting (meeting.rs) answers the user's own message, not a task.
    let up = "SELECT coalesce(t.origin_id, u.id) FROM messages m LEFT JOIN tasks t ON t.id = m.reply_to LEFT JOIN messages u ON u.id = m.reply_to AND u.role = 'user'
        WHERE m.id = ? AND m.role = 'reply'";
    let mut id = origin?;
    while let Ok(Some(above)) = c.query_row(up, [id], |r| r.get::<_, Option<i64>>(0)) {
        id = above; // always an older message, so this ends
    }
    Some(id)
}

/// The first line; a long one ends at a word, with "…".
pub(crate) fn title(text: &str) -> String {
    let text = readable(text);
    let line = text.trim().lines().next().unwrap_or("");
    if line.chars().nth(80).is_none() {
        return line.into();
    }
    let cut = line.char_indices().nth(79).map_or(0, |c| c.0);
    // A word that would take half the title with it (a long address) is cut through.
    let space = |c: char| c.is_whitespace();
    let end = if line[cut..].starts_with(space) { cut } else { line[..cut].rfind(space).filter(|&i| i > cut / 2).unwrap_or(cut) };
    format!("{}…", line[..end].trim_end())
}

/// What the asker reads: the result, or how the task ended and what it had produced.
pub fn reply_text(id: i64, status: &str, result: &str, error: Option<&str>) -> String {
    let text = match (status, result) {
        ("done", "") => "(No reply.)".into(),
        ("done", r) => r.to_string(),
        (s, r) => {
            let partial = if r.is_empty() { String::new() } else { format!("\n\nPartial result:\n{r}") };
            format!("Task {s}: {}{partial}", error.unwrap_or("no details."))
        }
    };
    match text.char_indices().nth(MAX_REPLY) {
        Some((end, _)) => format!("{}\n\n[Cut. Full result: botctl task {id}]", &text[..end]),
        None => text,
    }
}

/// A note of the user to a run, while it works (ADR 0021).
#[derive(Clone, Debug, Serialize)]
pub struct Note {
    pub id: i64,
    /// The message the run works on; for a task, its id.
    pub run: i64,
    #[serde(rename = "botId")]
    pub bot_id: String,
    pub text: String,
    /// "live": into the run; "after": when it ends; "restart": stop it now and go on with the note.
    pub mode: String,
    /// "sent", "read" (the harness said so), or "missed" (it never reached the Bot).
    pub state: String,
    /// The message or task that carries it, for "after" and "restart".
    pub next: Option<i64>,
    pub at: i64,
    #[serde(rename = "readAt")]
    pub read_at: Option<i64>,
}

fn note_row(r: &Row) -> rusqlite::Result<Note> {
    Ok(Note {
        id: r.get("id")?, run: r.get("run_id")?, bot_id: r.get("bot_id")?, text: r.get("text")?, mode: r.get("mode")?, state: r.get("state")?,
        next: r.get("next_id")?, at: r.get("created_at")?, read_at: r.get("read_at")?,
    })
}

/// A harness run, to save: what it used, how it ended, and what its harness told about it.
#[derive(Default)]
pub struct UsageRun<'a> {
    pub bot_id: &'a str,
    pub task_id: Option<i64>,
    /// The message it worked on.
    pub msg_id: i64,
    pub harness: &'a str,
    /// The model the Bot is set to, not the one that answered (see `detail.models`).
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    /// Input, output, cached. A lower bound when `status` is "partial".
    pub tokens: [u64; 3],
    pub ms: u64,
    /// 0 for the first try of the message, 1 after a lost session.
    pub attempt: i64,
    /// "done", "error", "limit", or why it was stopped: "timeout", "stopped", "shutdown", "deleted", "note".
    pub end: &'a str,
    /// "complete", "partial" (cut short: what the stream showed), or "none" (the harness told nothing).
    pub status: &'a str,
    /// What the harness reported as cost, as it did before this column set: kept for a rollback, not used.
    pub cost_usd: Option<f64>,
    pub session_id: Option<&'a str>,
    /// This run made the session.
    pub session_new: bool,
    /// It made the session as a copy of another, which had cost this much by then, if known.
    pub copy_of: Option<Option<f64>>,
    pub detail: Option<&'a UsageDetail>,
    pub keep_turns: bool,
    /// Size of the system prompt SuperBot built for this run, and of the update put before the message (characters).
    pub system_chars: usize,
    pub update_chars: usize,
}

const TOTALS: &str = "'runs', COUNT(*), 'input', SUM(u.input), 'output', SUM(u.output), 'cached', SUM(u.cached),
  'costUsd', SUM(u.cost_run), 'ms', SUM(u.ms),
  'costUnverifiedUsd', SUM(CASE WHEN u.cost_basis IS NULL THEN u.cost_usd END),
  'costUnknownRuns', coalesce(SUM(u.cost_basis = 'unknown_baseline'), 0), 'partialRuns', coalesce(SUM(u.usage_status = 'partial'), 0),
  'cacheCreate', SUM(u.cache_create), 'compactions', SUM(u.compactions)";

/// How long a message's client id is remembered.
const CLIENT_ID_DAYS: i64 = 7;

pub fn kv_in(c: &Connection, key: &str) -> rusqlite::Result<Option<i64>> {
    c.query_row("SELECT value FROM kv WHERE key = ?", [key], |r| r.get(0)).optional()
}

impl Db {
    pub fn open(path: &std::path::Path) -> rusqlite::Result<Db> {
        let c = Connection::open(path)?;
        // A database without Bots yet is a new install: its router starts in v2 shadow mode (spec 31 §4.10). Bots is the first table.
        let fresh: bool = c.query_row("SELECT count(*) = 0 FROM sqlite_master WHERE name = 'bots'", [], |r| r.get(0))?;
        c.execute_batch(
            "PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            CREATE TABLE IF NOT EXISTS bots (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              color TEXT NOT NULL,
              shape TEXT NOT NULL,
              harness TEXT NOT NULL,
              model TEXT,
              session_id TEXT,
              primary_bot INTEGER NOT NULL DEFAULT 0,
              hidden INTEGER NOT NULL DEFAULT 0,
              unread INTEGER NOT NULL DEFAULT 0,
              created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS messages (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
              role TEXT NOT NULL,
              text TEXT NOT NULL,
              question TEXT,
              error INTEGER NOT NULL DEFAULT 0,
              status TEXT,
              created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS messages_bot ON messages(bot_id, id);
            CREATE TABLE IF NOT EXISTS routines (
              id TEXT PRIMARY KEY,
              bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
              name TEXT NOT NULL,
              cron TEXT NOT NULL,
              instruction TEXT NOT NULL,
              enabled INTEGER NOT NULL DEFAULT 1,
              last_run_at INTEGER,
              created_at INTEGER NOT NULL
            );
            -- No foreign keys: the history outlives a deleted Bot.
            CREATE TABLE IF NOT EXISTS tasks (
              id INTEGER PRIMARY KEY,
              bot_id TEXT NOT NULL,
              asker_id TEXT NOT NULL,
              origin_id INTEGER,
              status TEXT NOT NULL,
              result TEXT,
              error TEXT,
              created_at INTEGER NOT NULL,
              started_at INTEGER,
              finished_at INTEGER
            );",
        )?;
        // Added after the first release; fails harmlessly if it already exists.
        let _ = c.execute("ALTER TABLE routines ADD COLUMN run_condition TEXT NOT NULL DEFAULT 'always'", []);
        // Off for the routines that were there, and for one an older version makes.
        let _ = c.execute("ALTER TABLE routines ADD COLUMN catch_up INTEGER NOT NULL DEFAULT 0", []);
        c.prepare("SELECT catch_up FROM routines LIMIT 0")?;
        // ADR 0039: all off for the routines that were there. A rollback ignores them, and never starts a routine with the condition "check".
        for col in ["once INTEGER NOT NULL DEFAULT 0", "once_at INTEGER", "quiet INTEGER NOT NULL DEFAULT 0", "clean INTEGER NOT NULL DEFAULT 0", "check_cmd TEXT", "check_hash TEXT", "check_error TEXT"] {
            if let Err(e) = c.execute(&format!("ALTER TABLE routines ADD COLUMN {col}"), [])
                && !e.to_string().contains("duplicate column")
            {
                return Err(e);
            }
        }
        let _ = c.execute("ALTER TABLE messages ADD COLUMN from_bot TEXT", []);
        let _ = c.execute("ALTER TABLE bots ADD COLUMN effort TEXT", []);
        let _ = c.execute("ALTER TABLE bots ADD COLUMN profile TEXT", []);
        let _ = c.execute("ALTER TABLE bots ADD COLUMN person TEXT", []); // an older version doesn't look at it
        let _ = c.execute("ALTER TABLE bots ADD COLUMN people TEXT", []); // nor at this
        let _ = c.execute("ALTER TABLE bots ADD COLUMN look TEXT", []); // nor at this
        c.prepare("SELECT person, people, look FROM bots LIMIT 0")?;
        // On for the Bots that were there, and for one an older version makes: they had them. `create_bot` turns it off.
        let _ = c.execute("ALTER TABLE bots ADD COLUMN connectors INTEGER NOT NULL DEFAULT 1", []);
        c.prepare("SELECT connectors FROM bots LIMIT 0")?;
        let _ = c.execute("ALTER TABLE messages ADD COLUMN reply_to INTEGER", []);
        for col in [
            "title TEXT", "project TEXT", "dir TEXT", "repo TEXT", "lock TEXT", "model TEXT", "harness TEXT", "session_id TEXT",
            "after_id INTEGER", "continues INTEGER", "priority INTEGER NOT NULL DEFAULT 0", "attempts INTEGER NOT NULL DEFAULT 0", "timeout_min INTEGER",
            "kind TEXT", "escalate INTEGER NOT NULL DEFAULT 0",
            // Lines (ADR 0033). A version before them ignores these: an open line would go on as a plain chain.
            "line INTEGER", "review INTEGER NOT NULL DEFAULT 0", "verdict TEXT",
        ] {
            let _ = c.execute(&format!("ALTER TABLE tasks ADD COLUMN {col}"), []);
        }
        // Telegram: updates by id until handled, what goes out by message and part, and cursors.
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS telegram_in (update_id INTEGER PRIMARY KEY, body TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, message_id INTEGER);
            CREATE TABLE IF NOT EXISTS telegram_out (id INTEGER PRIMARY KEY AUTOINCREMENT, source INTEGER, part INTEGER NOT NULL, text TEXT NOT NULL,
              markup TEXT, state TEXT NOT NULL DEFAULT 'pending', UNIQUE (source, part));
            CREATE TABLE IF NOT EXISTS shared_projects (
                name TEXT PRIMARY KEY, revision TEXT NOT NULL, updated INTEGER NOT NULL, project TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS workflow_runs (
                client_id TEXT PRIMARY KEY, tasks TEXT NOT NULL, created_at INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value INTEGER NOT NULL);",
        )?;
        let _ = c.execute("ALTER TABLE telegram_out ADD COLUMN html INTEGER NOT NULL DEFAULT 0", []);
        c.prepare("SELECT html FROM telegram_out LIMIT 0")?;
        // A file to send instead of the text; NULL on every older row, which stays text. A rollback ignores it.
        let _ = c.execute("ALTER TABLE telegram_out ADD COLUMN file TEXT", []);
        c.prepare("SELECT file FROM telegram_out LIMIT 0")?;
        // Telegram's id of a sent part, to know what a reply is to. A rollback ignores it.
        let _ = c.execute("ALTER TABLE telegram_out ADD COLUMN mid INTEGER", []);
        c.prepare("SELECT mid FROM telegram_out LIMIT 0")?;
        // Tokens used, one row per harness run (chats too). No foreign keys: it outlives a deleted Bot.
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id TEXT NOT NULL, task_id INTEGER, harness TEXT NOT NULL,
              model TEXT, input INTEGER NOT NULL, output INTEGER NOT NULL, cached INTEGER NOT NULL, cost_usd REAL, ms INTEGER NOT NULL, created_at INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS usage_time ON usage(created_at);
            CREATE INDEX IF NOT EXISTS usage_task ON usage(task_id) WHERE task_id IS NOT NULL;",
        )?;
        // Added later, all empty on older rows: an older row has no verified cost and no detail. A rollback ignores them.
        for col in [
            "msg_id INTEGER", "session_id TEXT", "session_new INTEGER", "attempt INTEGER", "effort TEXT", "end_reason TEXT", "usage_status TEXT",
            "cache_create INTEGER", "cost_cum REAL", "cost_run REAL", "cost_basis TEXT", "model_used TEXT", "turns INTEGER", "ctx_first INTEGER",
            "ctx_last INTEGER", "tool_results INTEGER", "tool_bytes INTEGER", "tools TEXT", "compactions INTEGER", "system_chars INTEGER", "update_chars INTEGER",
        ] {
            // Only "already there" is fine: anything else would leave the INSERT below without its column.
            if let Err(e) = c.execute(&format!("ALTER TABLE usage ADD COLUMN {col}"), [])
                && !e.to_string().contains("duplicate column")
            {
                return Err(e);
            }
        }
        c.execute_batch(
            "CREATE INDEX IF NOT EXISTS usage_session ON usage(session_id) WHERE session_id IS NOT NULL;
            -- One row per model call of a run, for the runs of the last `usage_turn_days` days.
            CREATE TABLE IF NOT EXISTS usage_turn (usage_id INTEGER NOT NULL, n INTEGER NOT NULL, ctx INTEGER NOT NULL, cache_create INTEGER NOT NULL,
              cache_read INTEGER NOT NULL, output INTEGER NOT NULL, tool_bytes INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (usage_id, n));
            CREATE INDEX IF NOT EXISTS usage_turn_time ON usage_turn(created_at);
            -- How much of a usage window was used, as the harness reported it; a row only when the value moved.
            CREATE TABLE IF NOT EXISTS rate_limit (created_at INTEGER NOT NULL, harness TEXT NOT NULL, win TEXT NOT NULL, utilization REAL NOT NULL, resets_at INTEGER NOT NULL, status TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS rate_limit_time ON rate_limit(created_at);
            -- What each session of a harness that fixes its system prompt was last told, as a hash per part (see prompt.rs).
            CREATE TABLE IF NOT EXISTS session_prompt (session_id TEXT PRIMARY KEY, hashes TEXT NOT NULL, time_ms INTEGER NOT NULL, updated_at INTEGER NOT NULL);",
        )?;
        // What each run did and when (ms): a row at its start, one when the word of activity.rs changes, and "end".
        // `run_id` is its message, or its task. No "end" if botd was killed: then the notice of the next start says it.
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS activity (run_id INTEGER NOT NULL, bot_id TEXT NOT NULL, does TEXT NOT NULL, at INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS activity_time ON activity(at);",
        )?;
        // The failures the user took out of the Office, and when (ms): the same run failing later shows again. `run_id` as in
        // `activity`; the history of the task or the chat stays as it is. Its own table: a rollback ignores it.
        c.execute_batch("CREATE TABLE IF NOT EXISTS dismissed (bot_id TEXT NOT NULL, run_id INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (bot_id, run_id));")?;
        // The id the browser gives a message, so a repeated post makes no second one. Its own table: a rollback ignores it.
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS client_ids (bot_id TEXT NOT NULL, client_id TEXT NOT NULL,
              message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, PRIMARY KEY (bot_id, client_id));
            CREATE INDEX IF NOT EXISTS client_ids_message ON client_ids(message_id);
            CREATE INDEX IF NOT EXISTS client_ids_time ON client_ids(created_at);",
        )?;
        // Webhooks of the routines (only the token's SHA-256 is kept) and the history of every routine run, its
        // payload for the last ones. New tables only: a version before them ignores them.
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS webhooks (id TEXT PRIMARY KEY, routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
              label TEXT NOT NULL DEFAULT '', token_hash TEXT NOT NULL UNIQUE, hint TEXT NOT NULL, secret TEXT,
              created_at INTEGER NOT NULL, last_used_at INTEGER, last_status TEXT);
            CREATE TABLE IF NOT EXISTS routine_runs (id INTEGER PRIMARY KEY, routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
              webhook_id TEXT, origin TEXT NOT NULL, message_id INTEGER, delivery TEXT, signed INTEGER NOT NULL DEFAULT 0,
              bytes INTEGER NOT NULL DEFAULT 0, content_type TEXT, event TEXT, payload TEXT, at INTEGER NOT NULL);
            CREATE UNIQUE INDEX IF NOT EXISTS routine_runs_delivery ON routine_runs(webhook_id, delivery) WHERE delivery IS NOT NULL;
            CREATE INDEX IF NOT EXISTS routine_runs_routine ON routine_runs(routine_id, at);
            CREATE INDEX IF NOT EXISTS routine_runs_message ON routine_runs(message_id);",
        )?;
        // The feeder of the Office's cats (ADR 0030): one row at most, with the token's SHA-256 and when it last told a meal (ms). Its own table: a rollback ignores it.
        c.execute_batch("CREATE TABLE IF NOT EXISTS feeder (id INTEGER PRIMARY KEY CHECK (id = 1), token_hash TEXT NOT NULL, fed_at INTEGER);")?;
        // The company on the Office's sign (ADR 0030): one row at most, once the user changed it; an empty name is the first one. Its own table: a rollback ignores it.
        c.execute_batch("CREATE TABLE IF NOT EXISTS company (id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL, symbol TEXT NOT NULL);")?;
        // Login sessions: the key is a hash of the cookie's token, never the token. A version before it ignores the table.
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS sessions (key TEXT PRIMARY KEY, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);",
        )?;
        // Web Push subscriptions, tied to the login session: logout or expiry removes them (cascade).
        // The endpoint is a capability URL: never logged, never returned. Its own table: a rollback ignores it.
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS push_subs (id INTEGER PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE,
              p256dh TEXT NOT NULL, auth TEXT NOT NULL,
              session_key TEXT REFERENCES sessions(key) ON DELETE CASCADE,
              origin TEXT NOT NULL, created_at INTEGER NOT NULL, last_ok INTEGER, fails INTEGER NOT NULL DEFAULT 0);",
        )?;
        // Notes to a run while it works. Its own table: a rollback ignores it.
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, bot_id TEXT NOT NULL, text TEXT NOT NULL,
              mode TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'sent', next_id INTEGER, client_id TEXT, created_at INTEGER NOT NULL, read_at INTEGER);
            CREATE UNIQUE INDEX IF NOT EXISTS notes_client ON notes(run_id, client_id) WHERE client_id IS NOT NULL;
            CREATE INDEX IF NOT EXISTS notes_bot ON notes(bot_id, id);",
        )?;
        // Saved prompts, per Bot. Its own table: a rollback ignores it.
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS prompts (id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL,
              created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            CREATE UNIQUE INDEX IF NOT EXISTS prompts_name ON prompts(bot_id, name COLLATE NOCASE);",
        )?;
        // Full-text index of the messages for /api/search, kept by triggers. A version before it ignores the table and
        // its SQLite (bundled with FTS5) keeps running the triggers, so the index stays whole. Filled once, in one go.
        // To undo: DROP TRIGGER messages_fts_ai; DROP TRIGGER messages_fts_ad; DROP TRIGGER messages_fts_au;
        // DROP TABLE messages_fts; DELETE FROM kv WHERE key = 'fts_built'.
        c.execute_batch(
            "BEGIN IMMEDIATE;
            CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
            CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
              INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
            CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
              INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
            CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF text ON messages BEGIN
              INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
              INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
            INSERT INTO messages_fts(messages_fts) SELECT 'rebuild' WHERE NOT EXISTS (SELECT 1 FROM kv WHERE key = 'fts_built');
            INSERT OR IGNORE INTO kv (key, value) VALUES ('fts_built', 1);
            COMMIT;",
        ).inspect_err(|_| { let _ = c.execute_batch("ROLLBACK"); })?;
        c.prepare("SELECT reply_to FROM messages LIMIT 0")?;
        c.prepare("SELECT title, project, dir, repo, lock, model, harness, session_id, after_id, continues, priority, attempts, timeout_min, kind, escalate, line, review, verdict FROM tasks LIMIT 0")?;
        // The model router: the user's policy (one row; none = the built-in one, off) and how each task's model was picked.
        // New tables only: a version before them ignores them, and so does a task row without one.
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS router_policy (id INTEGER PRIMARY KEY CHECK (id = 1), text TEXT NOT NULL, updated_at INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS route_log (task_id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, harness TEXT NOT NULL,
              level TEXT, model TEXT NOT NULL, effort TEXT, baseline TEXT, source TEXT NOT NULL, rule INTEGER, cap TEXT,
              root INTEGER NOT NULL, step INTEGER NOT NULL DEFAULT 0, ask_up TEXT, created_at INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS route_log_root ON route_log(root);
            CREATE INDEX IF NOT EXISTS route_log_time ON route_log(created_at);",
        )?; // a failed migration must stop the start
        // Router v2 (spec 31 §6): added columns, NULL on older rows (read as v1), and new tables. A version before them ignores them.
        for col in [
            "policy_ver INTEGER", "reason TEXT", "caps TEXT", "signals TEXT", "shadow_level TEXT", "shadow_model TEXT", "shadow_effort TEXT",
            "shadow_source TEXT", "shadow_reason TEXT", "cand_level TEXT", "ctx_mode TEXT", "switched_from TEXT", "budget TEXT", "escalated INTEGER",
        ] {
            if let Err(e) = c.execute(&format!("ALTER TABLE route_log ADD COLUMN {col}"), [])
                && !e.to_string().contains("duplicate column")
            {
                return Err(e);
            }
        }
        for col in ["signal TEXT", "run_harness TEXT", "night INTEGER", "resume INTEGER NOT NULL DEFAULT 0", "meet TEXT", "meet_end TEXT", "top INTEGER NOT NULL DEFAULT 0"] {
            if let Err(e) = c.execute(&format!("ALTER TABLE tasks ADD COLUMN {col}"), [])
                && !e.to_string().contains("duplicate column")
            {
                return Err(e);
            }
        }
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS route_signal (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, root INTEGER NOT NULL,
              code TEXT NOT NULL, detail TEXT, by TEXT NOT NULL, created_at INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS route_signal_root ON route_signal(root);
            CREATE TABLE IF NOT EXISTS router_policy_history (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT, source TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS router_proposal (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, state TEXT NOT NULL,
              target TEXT NOT NULL, from_value TEXT, to_value TEXT, reason TEXT NOT NULL, stats TEXT NOT NULL, base_ver INTEGER, applied_ver INTEGER, decided_at INTEGER);",
        )?;
        c.prepare("SELECT policy_ver, reason, caps, signals, shadow_level, shadow_model, shadow_effort, shadow_source, shadow_reason, cand_level, ctx_mode, switched_from, budget, escalated FROM route_log LIMIT 0")?;
        c.prepare("SELECT signal, night, meet, meet_end FROM tasks LIMIT 0")?;
        if fresh {
            c.execute("INSERT OR IGNORE INTO kv (key, value) VALUES ('router:fresh', 1)", [])?;
        }
        // One primary Bot: the oldest stays.
        c.execute_batch(
            "UPDATE bots SET primary_bot = 0 WHERE primary_bot = 1
              AND id != (SELECT id FROM bots WHERE primary_bot = 1 ORDER BY created_at, rowid LIMIT 1);
            CREATE UNIQUE INDEX IF NOT EXISTS one_primary_bot ON bots(primary_bot) WHERE primary_bot = 1;",
        )?;
        // Once: what was saved with Opus or Sonnet 5.5 moves to 5.6. A 5.5 picked by hand later stays.
        c.execute_batch(
            "BEGIN IMMEDIATE;
            UPDATE bots SET model = replace(model, '-5-5', '-5-6') WHERE model IN ('claude-opus-5-5', 'claude-sonnet-5-5')
              AND NOT EXISTS (SELECT 1 FROM kv WHERE key = 'migrated:claude-5.6');
            UPDATE tasks SET model = replace(model, '-5-5', '-5-6') WHERE model IN ('claude-opus-5-5', 'claude-sonnet-5-5')
              AND NOT EXISTS (SELECT 1 FROM kv WHERE key = 'migrated:claude-5.6');
            INSERT OR IGNORE INTO kv (key, value) VALUES ('migrated:claude-5.6', 1);
            COMMIT;",
        ).inspect_err(|_| { let _ = c.execute_batch("ROLLBACK"); })?;
        // Once: exact ids of the current Claude models become the alias, which follows the latest version after a
        // Claude Code update. A version pinned by hand later stays.
        c.execute_batch(
            "BEGIN IMMEDIATE;
            UPDATE bots SET model = CASE model WHEN 'claude-opus-5-6' THEN 'opus' WHEN 'claude-sonnet-5-6' THEN 'sonnet'
                WHEN 'claude-haiku-5-5' THEN 'haiku' ELSE 'fable' END
              WHERE model IN ('claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2')
              AND NOT EXISTS (SELECT 1 FROM kv WHERE key = 'migrated:claude-alias');
            UPDATE tasks SET model = CASE model WHEN 'claude-opus-5-6' THEN 'opus' WHEN 'claude-sonnet-5-6' THEN 'sonnet'
                WHEN 'claude-haiku-5-5' THEN 'haiku' ELSE 'fable' END
              WHERE model IN ('claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2')
              AND NOT EXISTS (SELECT 1 FROM kv WHERE key = 'migrated:claude-alias');
            INSERT OR IGNORE INTO kv (key, value) VALUES ('migrated:claude-alias', 1);
            COMMIT;",
        ).inspect_err(|_| { let _ = c.execute_batch("ROLLBACK"); })?;
        // Work that a version without tasks left open, or closed on its own after a rollback.
        c.execute_batch(
            "INSERT INTO tasks (id, bot_id, asker_id, status, created_at)
              SELECT id, bot_id, from_bot, status, created_at FROM messages
              WHERE role = 'peer' AND status IN ('queued', 'running') AND from_bot IS NOT NULL AND id NOT IN (SELECT id FROM tasks);
            UPDATE tasks SET status = 'interrupted', error = 'Finished by a version that does not track tasks.', finished_at = 1000 * strftime('%s', 'now')
              WHERE status IN ('queued', 'running') AND id IN (SELECT id FROM messages WHERE status = 'done');",
        )?;
        // Threads (ADR 0020, 0024): columns a version before them ignores. Last: they need the tasks added just above.
        for column in ["thread_id INTEGER", "thread_title TEXT"] {
            if let Err(e) = c.execute(&format!("ALTER TABLE messages ADD COLUMN {column}"), [])
                && !e.to_string().contains("duplicate column")
            {
                return Err(e);
            }
        }
        c.execute_batch(
            "CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_id, id);
            CREATE INDEX IF NOT EXISTS telegram_in_message ON telegram_in(message_id) WHERE message_id IS NOT NULL;
            CREATE INDEX IF NOT EXISTS usage_msg ON usage(msg_id);",
        )?;
        fill_threads(&c)?;
        // Projects (ADR 0023). After the threads: the old copies bring theirs.
        c.execute_batch(crate::projects::TABLES)?;
        // The user lets the Bots push its repository (guard.rs). An older version doesn't look at it.
        if let Err(e) = c.execute("ALTER TABLE projects ADD COLUMN push_free INTEGER NOT NULL DEFAULT 0", [])
            && !e.to_string().contains("duplicate column")
        {
            return Err(e);
        }
        c.execute_batch(crate::guard::TABLE)?;
        c.execute_batch(crate::frontend::pages::TABLES)?;
        crate::projects::import_copies(&c)?;
        c.execute_batch(crate::pending::TABLE)?;
        c.execute_batch(crate::frontend::rules::TABLE)?;
        c.execute_batch(crate::night::TABLES)?;
        crate::meeting::migrate(&c)?;
        Ok(Db(Mutex::new(c)))
    }

    pub(crate) fn c(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    // Bots

    pub fn bots(&self) -> Vec<Bot> {
        let c = self.c();
        let mut s = c.prepare("SELECT * FROM bots ORDER BY primary_bot DESC, created_at").unwrap();
        s.query_map([], bot_row).unwrap().filter_map(Result::ok).collect()
    }

    pub fn bot(&self, id: &str) -> Option<Bot> {
        self.c().query_row("SELECT * FROM bots WHERE id = ?", [id], bot_row).optional().ok().flatten()
    }

    /// By id, or by name.
    pub fn bot_named(&self, key: &str) -> Option<Bot> {
        let (key, mut bots) = (key.trim(), self.bots());
        let at = bots.iter().position(|b| b.id == key).or_else(|| bots.iter().position(|b| b.name.eq_ignore_ascii_case(key)))?;
        Some(bots.swap_remove(at))
    }

    pub fn create_bot(&self, name: &str, color: &str, shape: &str, harness: &str, model: Option<&str>, primary: bool) -> Bot {
        let id = crate::short_id();
        self.c()
            .execute(
                "INSERT INTO bots (id, name, color, shape, harness, model, primary_bot, connectors, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)",
                params![id, name, color, shape, harness, model, primary, now()],
            )
            .unwrap();
        self.bot(&id).unwrap()
    }

    pub fn update_bot(&self, id: &str, p: BotPatch) {
        let c = self.c();
        let set = |col: &str, v: &dyn rusqlite::ToSql| {
            c.execute(&format!("UPDATE bots SET {col} = ? WHERE id = ?"), params![v, id]).unwrap();
        };
        if let Some(v) = p.name { set("name", &v) }
        if let Some(v) = p.color { set("color", &v) }
        if let Some(v) = p.shape { set("shape", &v) }
        if let Some(v) = p.harness { set("harness", &v) }
        if let Some(v) = p.model { set("model", &v) }
        if let Some(v) = p.effort { set("effort", &v) }
        if let Some(v) = p.profile { set("profile", &v) }
        if let Some(v) = p.person { set("person", &v) }
        // In one statement: two names given at the same time both stay.
        if let Some((n, name)) = p.mate {
            let at = format!("$.\"{n}\"");
            match name {
                Some(v) => c.execute("UPDATE bots SET people = json_set(COALESCE(people, '{}'), ?, ?) WHERE id = ?", params![at, v, id]),
                None => c.execute("UPDATE bots SET people = json_remove(people, ?) WHERE id = ?", params![at, id]),
            }
            .unwrap();
        }
        if let Some(v) = p.look { set("look", &v) }
        if let Some(v) = p.connectors { set("connectors", &v) }
        if let Some(v) = p.session_id { set("session_id", &v) }
        if let Some(v) = p.hidden { set("hidden", &v) }
        if let Some(v) = p.unread { set("unread", &v) }
    }

    pub fn delete_bot(&self, id: &str) {
        let c = self.c();
        c.execute("DELETE FROM bots WHERE id = ?", [id]).unwrap();
        c.execute("DELETE FROM prompts WHERE bot_id = ?", [id]).unwrap();
        c.execute("DELETE FROM notes WHERE bot_id = ?", [id]).unwrap();
        c.execute("DELETE FROM rules WHERE bot_id = ?", [id]).unwrap();
        c.execute("DELETE FROM kv WHERE key GLOB 'aside:*' AND CAST(substr(key, 7) AS INTEGER) IN (SELECT id FROM messages WHERE bot_id = ?)", [id]).unwrap();
        c.execute("DELETE FROM kv WHERE key IN ('seen:' || ?1, 'budget:' || ?1, 'budget_sent:' || ?1)", [id]).unwrap();
    }

    // Messages

    pub fn messages(&self, bot_id: &str, limit: i64) -> Vec<Message> {
        self.chat("bot_id = ?1 AND ?2 IS NULL", bot_id, None, limit)
    }

    /// A page of what the Bot's chat shows before a message.
    pub fn messages_before(&self, bot_id: &str, id: i64, limit: i64) -> Vec<Message> {
        self.chat("bot_id = ?1 AND id < ?2", bot_id, Some(id), limit)
    }

    /// What the Bot's chat shows of one thread, the last 500.
    pub fn thread_messages(&self, bot_id: &str, thread: i64) -> Vec<Message> {
        self.chat("bot_id = ?1 AND thread_id = ?2", bot_id, Some(thread), 500)
    }

    fn chat(&self, filter: &str, bot_id: &str, id: Option<i64>, limit: i64) -> Vec<Message> {
        let c = self.c();
        let mut s = c
            .prepare(&format!("SELECT * FROM (SELECT *, {PROGRESS} AS progress FROM messages WHERE {filter} AND ({IN_CHAT} OR {PROGRESS}) ORDER BY id DESC LIMIT ?3) ORDER BY id"))
            .unwrap();
        s.query_map(params![bot_id, id, limit], message_row).unwrap().filter_map(Result::ok).collect()
    }

    /// Does the Bot's chat show anything of this thread? Only then can the user go on with it there. Of one that
    /// joined another (its first message moved), a page not updated yet still gives the id: it means that other one.
    pub fn has_thread(&self, bot_id: &str, thread: i64) -> bool {
        let q = format!("SELECT 1 FROM messages WHERE thread_id = coalesce((SELECT o.thread_id FROM messages o WHERE o.id = ?1), ?1) AND bot_id = ?2 AND ({IN_CHAT} OR {PROGRESS}) LIMIT 1");
        self.c().query_row(&q, params![thread, bot_id], |_| Ok(())).is_ok()
    }

    /// The threads the user opened, the last active first, at most 100: with `bot` those its chat shows
    /// something of (see `has_thread`), with `since` (ms) those active since then, with `project` those in it, whoever opened them.
    pub fn threads(&self, bot: Option<&str>, project: Option<&str>, since: i64, at: i64) -> rusqlite::Result<Vec<Value>> {
        use crate::projects::USAGE_OF_M;
        let c = self.c();
        let mut s = c.prepare(&format!(
            "WITH last AS (SELECT thread_id AS id, max(id) AS last FROM messages GROUP BY thread_id),
             top AS MATERIALIZED (SELECT o.*, l.id AS last_id, l.created_at AS last_at FROM last JOIN messages o ON o.id = last.id JOIN messages l ON l.id = last.last
               WHERE (o.role = 'user' OR ?4 IS NOT NULL) AND o.thread_id = o.id AND l.created_at >= ?2
                 AND (?4 IS NULL OR o.id IN (SELECT thread_id FROM thread_project WHERE project_id = ?4))
                 AND (?3 IS NULL OR o.id IN (SELECT thread_id FROM messages WHERE bot_id = ?3 AND ({IN_CHAT} OR {PROGRESS}))) ORDER BY l.id DESC LIMIT 100)
             SELECT top.*,
               (SELECT count(*) FROM messages x JOIN tasks t ON t.id = x.id WHERE x.thread_id = top.id AND t.status IN ('queued', 'running')) AS open_tasks,
               (SELECT count(*) FROM messages x JOIN tasks t ON t.id = x.id WHERE x.thread_id = top.id) AS tasks,
               (SELECT count(*) FROM messages m WHERE m.thread_id = top.id AND {OPEN_CARD} AND {IN_CHAT}) AS cards,
               EXISTS (SELECT 1 FROM messages x WHERE x.thread_id = top.id AND x.status IN ('queued', 'running')) AS busy,
               (SELECT json_group_array(b) FROM (SELECT x.bot_id AS b FROM messages x WHERE x.thread_id = top.id GROUP BY x.bot_id ORDER BY min(x.id))) AS bots,
               (SELECT sum(u.cost_run) FROM messages m JOIN usage u ON {USAGE_OF_M} WHERE m.thread_id = top.id) AS cost
             FROM top ORDER BY last_id DESC"
        ))?;
        s.query_map(params![at, since, bot, project], |r| {
            let m = message_row(r)?;
            let (tasks, cards): (i64, i64) = (r.get("open_tasks")?, r.get("cards")?);
            let state = if cards > 0 { "waits" } else if tasks > 0 || r.get("busy")? { "running" } else { "closed" };
            let bots: Value = serde_json::from_str(&r.get::<_, String>("bots")?).unwrap_or_default();
            Ok(json!({ "id": m.id, "botId": m.bot_id, "title": thread_title(&m), "at": m.created_at, "lastAt": r.get::<_, i64>("last_at")?,
                "state": state, "tasks": r.get::<_, i64>("tasks")?, "openTasks": tasks, "cards": cards, "bots": bots, "costUsd": r.get::<_, Option<f64>>("cost")? }))
        })?
        .collect()
    }

    /// The title of the user's request, when `m` goes on with one that isn't the last the Bot's chat was about: the Bot
    /// has one session for all of them, and can't tell what a short answer is about.
    pub fn earlier_request(&self, m: &Message, secrets: &[String]) -> Option<String> {
        if m.thread == m.id {
            return None;
        }
        let c = self.c();
        // What the Bot last said in its chat (a task's own words are another session), and the last it was told.
        let last = "SELECT * FROM (SELECT thread_id FROM messages WHERE bot_id = ?1 AND role = 'bot'
                AND coalesce(reply_to, 0) NOT IN (SELECT id FROM tasks WHERE dir IS NOT NULL) ORDER BY id DESC LIMIT 1)
              UNION SELECT * FROM (SELECT thread_id FROM messages WHERE bot_id = ?1 AND id < ?2 AND role IN ('user', 'reply', 'routine') AND status = 'done' ORDER BY id DESC LIMIT 1)";
        let last: Vec<Option<i64>> = c.prepare(last).ok()?.query_map(params![m.bot_id, m.id], |r| r.get(0)).ok()?.filter_map(Result::ok).collect();
        if last == [Some(m.thread)] {
            return None;
        }
        get_message(&c, m.thread).ok().map(|o| if crate::threads::sensitive(&o.text, secrets) { "not shown: it may hold a secret".into() } else { thread_title(&o) }).filter(|t| !t.is_empty())
    }

    pub fn message_context(&self, bot_id: &str, mid: i64) -> Vec<Message> {
        let c = self.c();
        let mut s = c.prepare(&format!(
            "SELECT * FROM (SELECT * FROM messages WHERE bot_id = ?1 AND id < ?2 AND {IN_CHAT} ORDER BY id DESC LIMIT 10)
             UNION ALL
             SELECT * FROM (SELECT * FROM messages WHERE bot_id = ?1 AND id >= ?2 AND {IN_CHAT} ORDER BY id LIMIT 11)
             ORDER BY id"
        )).unwrap();
        let rows: Vec<_> = s.query_map(params![bot_id, mid], message_row).unwrap().filter_map(Result::ok).collect();
        if rows.iter().any(|m| m.id == mid) { rows } else { Vec::new() }
    }

    pub fn search_messages(&self, query: &str, bot_id: Option<&str>, before: i64) -> Vec<Message> {
        let c = self.c();
        let mut s = c.prepare(&format!(
            "SELECT messages.* FROM messages
             WHERE (?2 IS NULL OR messages.bot_id = ?2) AND messages.id < ?3 AND {IN_CHAT}
             AND EXISTS (SELECT 1 FROM bots WHERE bots.id = messages.bot_id)
             AND instr(lower(messages.text), lower(?1)) > 0 ORDER BY messages.id DESC LIMIT 50"
        )).unwrap();
        s.query_map(params![query, bot_id, before], message_row).unwrap().filter_map(Result::ok).collect()
    }

    /// The Bots' answers that name a file, newest first: `limit` of them before the message `before`, and if there are more.
    /// `maker`: only those that may name one this Bot made, in its own folder (its id is in the path) or, by itself, in the outbox.
    pub fn answers_with_files(&self, before: i64, limit: usize, maker: Option<&str>) -> rusqlite::Result<(Vec<Named>, bool)> {
        let c = self.c();
        // CROSS JOIN: from the index, which has few of them, in its own order.
        let mut s = c.prepare_cached(&format!("{NAMED} WHERE messages_fts MATCH '\"file path\" OR \"send file\"' AND messages_fts.rowid < ?1 AND m.role = 'bot'
             AND (?3 IS NULL OR instr(m.text, ?3) > 0 OR (m.bot_id = ?3 AND instr(m.text, 'outbox/') > 0))
             ORDER BY messages_fts.rowid DESC LIMIT ?2"))?;
        let mut all: Vec<Named> = s.query_map(params![before, limit as i64 + 1, maker], named)?.collect::<rusqlite::Result<_>>()?;
        let more = all.len() > limit;
        all.truncate(limit);
        Ok((all, more))
    }

    /// The messages of the user and of the Bots with these words of a path, oldest first.
    pub fn naming(&self, words: &str) -> rusqlite::Result<Vec<Named>> {
        let c = self.c();
        let mut s = c.prepare_cached(&format!("{NAMED} WHERE messages_fts MATCH ?1 AND m.role IN ('user', 'bot') ORDER BY messages_fts.rowid"))?;
        s.query_map([format!("\"{}\"", words.replace('"', "\"\""))], named)?.collect()
    }

    /// The user's notes with a file: when, and the text.
    pub fn notes_with_files(&self) -> rusqlite::Result<Vec<(i64, String)>> {
        let c = self.c();
        c.prepare_cached("SELECT created_at, text FROM notes WHERE instr(text, 'File path:') > 0")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
    }

    /// The palette's search: chat messages by the full-text index (best first) and tasks by substring, under one lock.
    pub fn search_all(&self, query: &str) -> rusqlite::Result<(Vec<Value>, Vec<Value>)> {
        let c = self.c();
        let query = &query.replace('\0', " "); // NUL breaks the FTS5 parser and 500s; it is just a separator
        let mut messages = Vec::new();
        if let Some(fts) = fts_query(query) {
            // shortcut: bm25 ranks only the newest 2000 matches (all of them took ~170 ms at 200k rows); raise it if
            // older best matches get missed.
            let mut s = c.prepare(&format!(
                "SELECT m.id, m.bot_id, m.created_at, m.role, snippet(messages_fts, 0, char(57344), char(57345), '…', 12),
                   instr(m.text, char(57344)) + instr(m.text, char(57345)) > 0, m.text
                 FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
                 WHERE messages_fts MATCH ?1 AND messages_fts.rowid >= coalesce((SELECT rowid FROM messages_fts
                   WHERE messages_fts MATCH ?1 ORDER BY rowid DESC LIMIT 1 OFFSET 1999), 0) AND {IN_CHAT} AND EXISTS (SELECT 1 FROM bots WHERE bots.id = m.bot_id)
                 ORDER BY bm25(messages_fts), m.id DESC LIMIT 8"
            ))?;
            messages = s.query_map([fts], |r| {
                let mut snippet: String = r.get(4)?;
                // shortcut: a text that holds the markers itself loses its highlight rather than faking one; rare.
                if r.get(5)? {
                    snippet.retain(|ch| !MARKS.contains(&ch));
                }
                let snippet = without_files(&r.get::<_, String>(6)?, snippet, query.split_whitespace().next().unwrap_or(""));
                Ok(json!({ "id": r.get::<_, i64>(0)?, "botId": r.get::<_, String>(1)?, "at": r.get::<_, i64>(2)?,
                    "role": r.get::<_, String>(3)?, "snippet": snippet }))
            })?.collect::<rusqlite::Result<_>>()?;
        }
        let mut s = c.prepare(
            "SELECT id, bot_id, status, title, hay FROM (SELECT t.id, t.bot_id, t.status, t.title,
               coalesce(t.title, '') || char(10) || coalesce(t.result, '') || char(10) || coalesce(t.error, '') || char(10) || coalesce(m.text, '') AS hay
               FROM tasks t LEFT JOIN messages m ON m.id = t.id)
             WHERE instr(lower(hay), lower(?1)) > 0 OR id = ?2 ORDER BY id DESC LIMIT 5",
        )?;
        let tasks = s.query_map(params![query, query.parse::<i64>().ok()], |r| {
            Ok(json!({ "id": r.get::<_, i64>(0)?, "bot": r.get::<_, String>(1)?, "status": r.get::<_, String>(2)?,
                "title": r.get::<_, Option<String>>(3)?, "snippet": snip(&readable(&r.get::<_, String>(4)?), query) }))
        })?.collect::<rusqlite::Result<_>>()?;
        Ok((messages, tasks))
    }

    /// recall: chat messages matching `fts` (built by recall, never the user's syntax), best first. `bot` None: every
    /// Bot's chat (the user); Some: only that Bot's. The filter is inside the query, the 2000-match window too.
    /// Rows: id, bot, created_at, role, marked snippet, plain excerpt, text length.
    #[allow(clippy::type_complexity)]
    pub fn recall_chat(&self, fts: &str, bot: Option<&str>, since: i64, limit: usize) -> rusqlite::Result<Vec<(i64, String, i64, String, String, String, i64)>> {
        let c = self.c();
        let mut s = c.prepare_cached(&format!(
            "SELECT m.id, m.bot_id, m.created_at, m.role, snippet(messages_fts, 0, char(57344), char(57345), '…', 16),
               snippet(messages_fts, 0, '', '', '…', 64), length(m.text)
             FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
             WHERE messages_fts MATCH ?1 AND (?2 IS NULL OR m.bot_id = ?2) AND m.created_at >= ?3 AND {IN_CHAT}
               AND EXISTS (SELECT 1 FROM bots WHERE bots.id = m.bot_id)
               AND messages_fts.rowid >= coalesce((SELECT messages_fts.rowid FROM messages_fts JOIN messages x ON x.id = messages_fts.rowid
                 WHERE messages_fts MATCH ?1 AND (?2 IS NULL OR x.bot_id = ?2) ORDER BY messages_fts.rowid DESC LIMIT 1 OFFSET 1999), 0)
             ORDER BY bm25(messages_fts), m.id DESC LIMIT ?4"
        ))?;
        s.query_map(params![fts, bot, since, limit as i64], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)))?
            .collect()
    }

    /// recall: one chat message the caller may see (`bot` None: the user), with the ids of the chat's messages
    /// around it. (bot, created_at, text, previous id, next id).
    #[allow(clippy::type_complexity)]
    pub fn recall_message(&self, id: i64, bot: Option<&str>) -> Option<(String, i64, String, Option<i64>, Option<i64>)> {
        let c = self.c();
        let (b, at, text): (String, i64, String) = c
            .query_row(&format!("SELECT bot_id, created_at, text FROM messages WHERE id = ?1 AND (?2 IS NULL OR bot_id = ?2) AND {IN_CHAT}"), params![id, bot], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()
            .ok()??;
        let near = |cmp: &str, ord: &str| {
            c.query_row(&format!("SELECT id FROM messages WHERE bot_id = ?1 AND id {cmp} ?2 AND {IN_CHAT} ORDER BY id {ord} LIMIT 1"), params![b, id], |r| r.get(0))
                .optional()
                .ok()
                .flatten()
        };
        let (prev, next) = (near("<", "DESC"), near(">", "ASC"));
        Some((b, at, text, prev, next))
    }

    pub fn last_message(&self, bot_id: &str) -> Option<Message> {
        self.c()
            .query_row(
                &format!("SELECT * FROM messages WHERE bot_id = ? AND role != 'routine' AND {IN_CHAT} ORDER BY id DESC LIMIT 1"),
                [bot_id],
                message_row,
            )
            .optional()
            .ok()
            .flatten()
    }

    /// Cards in the Bot's chat still waiting for the user (see `OPEN_CARD`), the oldest first.
    /// shortcut: scans the Bot's rows with json_extract; if /api/state passes ~50 ms on real history,
    /// add a partial index on (bot_id) WHERE question IS NOT NULL.
    pub fn open_cards(&self, bot_id: &str, at: i64) -> Vec<Value> {
        self.cards(bot_id, at, "", 20)
    }

    /// The approvals among them, all: `open_cards` stops at 20 cards of any kind.
    pub fn open_approvals(&self, bot_id: &str, at: i64) -> Vec<Value> {
        self.cards(bot_id, at, "AND json_extract(m.question, '$.approval') = 1", -1)
    }

    /// The cards that wait for this secret, however many older ones are open.
    pub fn open_secret_cards(&self, bot_id: &str, name: &str, at: i64) -> Vec<i64> {
        let cards = self.cards(bot_id, at, "AND json_extract(m.question, '$.secret') IS NOT NULL", -1);
        cards.iter().filter(|c| c["secret"] == name).filter_map(|c| c["id"].as_i64()).collect()
    }

    fn cards(&self, bot_id: &str, at: i64, only: &str, limit: i64) -> Vec<Value> {
        let c = self.c();
        let mut s = c
            .prepare(&format!("SELECT id, question, coalesce(thread_id, id) FROM messages m WHERE bot_id = ?2 {only} AND {OPEN_CARD} AND {IN_CHAT} ORDER BY id LIMIT {limit}"))
            .unwrap();
        let row = |r: &Row| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?));
        s.query_map(params![at, bot_id], row)
            .unwrap()
            .filter_map(Result::ok)
            .map(|(id, q, thread)| {
                let q: Value = serde_json::from_str(&q).unwrap_or_default();
                let mut v = serde_json::json!({ "id": id, "thread": thread, "title": q["title"], "options": q["options"] });
                for k in ["approval", "work", "handoff", "secret", "expiresAt"] {
                    if !q[k].is_null() {
                        v[k] = q[k].clone();
                    }
                }
                v
            })
            .collect()
    }

    pub fn message(&self, id: i64) -> Option<Message> {
        get_message(&self.c(), id).ok()
    }

    /// The message as the Bot's chat shows it, if it shows there.
    pub fn in_chat(&self, id: i64) -> Option<Message> {
        let q = format!("SELECT *, {PROGRESS} AS progress FROM messages WHERE id = ? AND ({IN_CHAT} OR {PROGRESS})");
        self.c().query_row(&q, [id], message_row).optional().ok().flatten()
    }

    /// A task's progress bubbles, the last `limit`, oldest first.
    pub fn task_messages(&self, task: i64, limit: i64) -> Vec<Message> {
        let c = self.c();
        let q = format!("SELECT * FROM (SELECT *, 1 AS progress FROM messages WHERE reply_to = ? AND {PROGRESS} ORDER BY id DESC LIMIT ?) ORDER BY id");
        let mut s = c.prepare(&q).unwrap();
        s.query_map(params![task, limit], message_row).unwrap().filter_map(Result::ok).collect()
    }

    #[cfg(test)]
    pub fn add_message(&self, bot_id: &str, role: &str, text: &str, question: Option<&Value>, error: bool, status: Option<&str>) -> Message {
        insert_message(&self.c(), &New { bot: bot_id, role, text, question, error, status, ..Default::default() }).unwrap()
    }

    /// The user's answer to a card, in the thread the card is in now. `status`: "done" if its Bot is still waiting for it
    /// (nothing to run), else "queued".
    pub fn add_answer(&self, bot_id: &str, text: &str, card: i64, status: &str) -> Message {
        let c = self.c();
        let thread = thread_of(&c, Some(card)).unwrap();
        insert_message(&c, &New { bot: bot_id, role: "user", text, status: Some(status), reply_to: Some(card), thread, ..Default::default() }).unwrap()
    }

    /// A message of the user, queued. With `client_id`, once per Bot: the same id again gives the first
    /// message and `false`, also after a restart, for a week. `thread`: the one it goes on with (see `has_thread`).
    /// `project`: of the thread it opens; `QueryReturnedNoRows`, and nothing saved, if it isn't an active one.
    pub fn add_user_message(&self, bot_id: &str, text: &str, client_id: Option<&str>, thread: Option<i64>, project: Option<&str>) -> rusqlite::Result<(Message, bool)> {
        let mut c = self.c();
        // On its own: a repeated id, that commits nothing, still clears the expired ones.
        c.execute("DELETE FROM client_ids WHERE created_at < ?", [now() - CLIENT_ID_DAYS * 86_400_000])?;
        let tx = c.transaction()?;
        let first = "SELECT message_id FROM client_ids WHERE bot_id = ? AND client_id = ?";
        if let Some(id) = tx.query_row(first, params![bot_id, client_id], |r| r.get(0)).optional()? {
            return Ok((get_message(&tx, id)?, false));
        }
        let thread = thread_of(&tx, thread)?.or(thread); // as `has_thread`, and it may have moved since
        let m = insert_message(&tx, &New { bot: bot_id, role: "user", text, status: Some("queued"), thread, ..Default::default() })?;
        if let Some(p) = project {
            if !crate::projects::active(&tx, p)? {
                return Err(rusqlite::Error::QueryReturnedNoRows);
            }
            crate::projects::join(&tx, m.id, p, m.created_at)?;
        }
        if let Some(k) = client_id {
            tx.execute("INSERT INTO client_ids (bot_id, client_id, message_id, created_at) VALUES (?, ?, ?, ?)", params![bot_id, k, m.id, m.created_at])?;
        }
        tx.commit()?;
        Ok((m, true))
    }

    /// Saves a chat bubble of the Bot. None if the Bot no longer exists.
    pub fn add_bubble(&self, bot_id: &str, reply_to: Option<i64>, text: &str, question: Option<&Value>, error: bool) -> Option<Message> {
        add_bubble(&self.c(), bot_id, reply_to, text, question, error).ok()
    }

    // Notes to a run (ADR 0021)

    /// The note this browser already sent with this id.
    pub fn note_sent(&self, run: i64, client_id: &str) -> Option<Note> {
        self.c().query_row("SELECT * FROM notes WHERE run_id = ? AND client_id = ?", params![run, client_id], note_row).optional().unwrap()
    }

    pub fn add_note(&self, run: i64, bot_id: &str, text: &str, mode: &str, client_id: Option<&str>) -> rusqlite::Result<Note> {
        let c = self.c();
        c.execute("INSERT INTO notes (run_id, bot_id, text, mode, client_id, created_at) VALUES (?, ?, ?, ?, ?, ?)", params![run, bot_id, text, mode, client_id, now()])?;
        c.query_row("SELECT * FROM notes WHERE id = ?", [c.last_insert_rowid()], note_row)
    }

    /// A chat's notes become the user's next message, in the thread of the run they were for.
    pub fn notes_message(&self, bot_id: &str, text: &str, run: i64, notes: &[i64]) -> rusqlite::Result<Message> {
        let mut c = self.c();
        let tx = c.transaction()?;
        let thread = thread_of(&tx, Some(run))?;
        let m = insert_message(&tx, &New { bot: bot_id, role: "user", text, status: Some("queued"), thread, ..Default::default() })?;
        carry_notes(&tx, notes, m.id)?;
        tx.commit()?;
        Ok(m)
    }

    /// The run whose end this message waited for: it brings a note left for then.
    pub fn noted_run(&self, message: i64) -> Option<i64> {
        self.c().query_row("SELECT run_id FROM notes WHERE next_id = ? AND mode = 'after' LIMIT 1", [message], |r| r.get(0)).optional().unwrap()
    }

    // Runs that stepped aside (ADR 0032): `aside:<message>` in kv is the last message when it did, until a later run was told how it ended.

    /// The messages of this Bot whose runs stepped aside, oldest first, each with the last message there was then.
    pub fn asides(&self, bot: &str) -> Vec<(Message, i64)> {
        let c = self.c();
        let mut s = c.prepare("SELECT m.*, k.value AS since FROM kv k JOIN messages m ON m.id = CAST(substr(k.key, 7) AS INTEGER) WHERE k.key GLOB 'aside:*' AND m.bot_id = ? ORDER BY m.id").unwrap();
        s.query_map([bot], |r| Ok((message_row(r)?, r.get("since")?))).unwrap().map(Result::unwrap).collect()
    }

    /// What the run of this message told the user after message `since`; of a card, its title.
    pub fn said_since(&self, run: i64, since: i64) -> Vec<String> {
        let c = self.c();
        let mut s = c.prepare("SELECT * FROM messages WHERE reply_to = ? AND id > ? AND role = 'bot' ORDER BY id").unwrap();
        let text = |m: Message| [Some(m.text), m.question.and_then(|q| q["title"].as_str().map(String::from))].into_iter().flatten().filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n");
        s.query_map([run, since], message_row).unwrap().map(Result::unwrap).map(text).filter(|t| !t.is_empty()).collect()
    }

    /// The notes that still have to reach the Bot.
    pub fn open_notes(&self, run: i64) -> Vec<Note> {
        self.notes_where("run_id = ? AND state = 'sent' AND next_id IS NULL ORDER BY id", [run])
    }

    /// How many notes to this run are on their way: also those already in a message that waits in the chat's queue.
    pub fn waiting_notes(&self, run: i64) -> usize {
        self.notes_where("run_id = ? AND state = 'sent' AND (next_id IS NULL OR next_id IN (SELECT id FROM messages WHERE status = 'queued'))", [run]).len()
    }

    pub fn miss_carried(&self, next: i64) {
        miss_carried(&self.c(), next).unwrap();
    }

    pub fn missed_with(&self, next: i64) -> Vec<Note> {
        self.notes_where("next_id = ? AND state = 'missed'", [next])
    }

    pub fn note(&self, id: i64) -> Option<Note> {
        self.notes_where("id = ?", [id]).pop()
    }

    /// The last notes to a Bot's runs, oldest first.
    pub fn notes(&self, bot_id: &str) -> Vec<Note> {
        let mut list = self.notes_where("bot_id = ? ORDER BY id DESC LIMIT 100", [bot_id]);
        list.reverse();
        list
    }

    fn notes_where(&self, filter: &str, p: impl rusqlite::Params) -> Vec<Note> {
        self.c().prepare_cached(&format!("SELECT * FROM notes WHERE {filter}")).unwrap().query_map(p, note_row).unwrap().map(Result::unwrap).collect()
    }

    /// "read" or "missed".
    pub fn set_note(&self, id: i64, state: &str) {
        self.c().execute("UPDATE notes SET state = ?1, read_at = CASE ?1 WHEN 'read' THEN ?2 END WHERE id = ?3", params![state, now(), id]).unwrap();
    }

    /// The notes that lose their place when the task goes back to the queue: what this run read is lost with it, unless it goes on in its session.
    pub fn unread_notes(&self, run: i64) -> Vec<Note> {
        self.notes_where("run_id = ?1 AND mode = 'live' AND (state = 'sent' OR state = 'read' AND NOT (SELECT resume FROM tasks WHERE id = ?1))", [run])
    }

    /// At a start: the notes to runs that a restart cut off never arrived. The ones to a task that waits in the queue still can.
    pub fn miss_notes(&self) {
        let sql = "UPDATE notes SET state = 'missed' WHERE state = 'sent' AND next_id IS NULL AND run_id NOT IN (SELECT id FROM tasks WHERE status = 'queued')";
        self.c().execute(sql, []).unwrap();
    }

    // Tasks

    /// Runs `f` if every task in this folder of `dirs`, or in one inside it, has ended, and no open one works in a folder
    /// around it or came after one of them (`--after`), however far down; None if not, or if no task is known there.
    /// No task can be added, continued or started meanwhile: each needs the database first.
    pub fn if_over<T>(&self, dirs: &Path, folder: &str, f: impl FnOnce() -> T) -> Option<T> {
        let c = self.c();
        let own = format!("{}/", dirs.display());
        let sql = "WITH RECURSIVE needed(id, after_id) AS (SELECT id, after_id FROM tasks WHERE status IN ('queued', 'running')
              UNION SELECT t.id, t.after_id FROM tasks t JOIN needed n ON t.id = n.after_id),
            at(id, d) AS (SELECT id, coalesce(dir, ?1 || id) || '/' FROM tasks)
            SELECT EXISTS (SELECT 1 FROM at WHERE substr(d, 1, length(?2)) = ?2)
              AND NOT EXISTS (SELECT 1 FROM needed JOIN at USING (id) WHERE substr(d, 1, length(?2)) = ?2)
              AND NOT EXISTS (SELECT 1 FROM tasks JOIN at USING (id) WHERE status IN ('queued', 'running') AND substr(?2, 1, length(d)) = d)";
        let over = c.query_row(sql, params![own, format!("{own}{folder}/")], |r| r.get(0)).unwrap_or(false);
        over.then(f)
    }

    /// Queues a task: see `add_task` below.
    pub fn add_task(&self, to: &str, from: &str, text: &str, origin: Option<i64>, dirs: &Path, o: &Options) -> Result<(Message, bool), Box<dyn std::error::Error>> {
        let mut c = self.c();
        let tx = c.transaction()?;
        let made = add_task(&tx, to, from, text, origin, dirs, o)?;
        tx.commit()?;
        Ok(made)
    }

    /// The next steps of a line, all or none: a work, and its review by `reviewer`; without one, only the work.
    /// What waits for the line waits for the last of these. `after`: the review of the line that asked for it. None: the
    /// asker did, and `o.line` says which line goes on; none opens one. The same work, still open, is returned with `false`.
    #[allow(clippy::too_many_arguments)] // `add_task`, and what a line adds
    pub fn add_steps(&self, to: &str, from: &str, text: &str, origin: Option<i64>, dirs: &Path, o: &Options, reviewer: Option<&str>, after: Option<i64>) -> Result<(Vec<Message>, bool), Box<dyn std::error::Error>> {
        let mut c = self.c();
        let tx = c.transaction()?;
        let (work, new) = add_task(&tx, to, from, text, origin, dirs, o)?;
        if !new {
            let review = "SELECT m.* FROM tasks w JOIN tasks r ON r.line = w.line AND r.review AND r.status = 'queued' JOIN messages m ON m.id = r.id WHERE w.id = ? AND r.bot_id IS ?";
            return match tx.query_row(review, params![work.id, reviewer], message_row).optional()? {
                Some(review) => Ok((vec![work, review], false)),
                None => Err(format!("Task #{} is already doing exactly this, without that review. Wait for it, or cancel it first", work.id).into()),
            };
        }
        let line = o.line.map_or(work.id, |l| l.0);
        if after.is_none() && o.line.is_some() {
            if let Some(open) = line_open(&tx, line, Some(work.id))? {
                return Err(format!("Line #{line} is still at work, on task #{open}: its end comes as a message").into());
            }
            if line_reviews(&tx, line)? >= MAX_REVIEWS {
                return Err(format!("Line #{line} already had {MAX_REVIEWS} reviews. Ask the user. If they want more, go on by hand, without --review").into());
            }
        }
        tx.execute("UPDATE tasks SET line = ? WHERE id = ?", [line, work.id])?;
        let mut made = vec![work];
        if let Some(reviewer) = reviewer {
            let work = tx.query_row(&format!("{GET_TASK} WHERE t.id = ?"), [made[0].id], task_row)?;
            let name = |t: &Task| t.bot_name.clone().unwrap_or("another Bot".into());
            let dir = work.dir.clone().unwrap_or_default();
            // It goes on in the session of its last review, which knows the rest.
            let before: Option<i64> = tx.query_row("SELECT max(id) FROM tasks WHERE line = ? AND review AND status IN ('done', 'running') AND bot_id = ?", params![line, reviewer], |r| r.get(0))?;
            let asked = match before {
                _ if after.is_some() => format!("Review the corrections {} made in task #{}, in {dir}. Check only what you asked for and what the fixes touch.", name(&work), work.id),
                Some(_) => format!("Review what {} did in task #{}, in {dir}. Check only what you asked for and what the fixes touch. It was asked for:\n\n{text}", name(&work), work.id),
                None => {
                    let first = if line == work.id { None } else { get_message(&tx, line).ok().map(|m| m.text) };
                    format!("Review what {} did in task #{}, in {dir}. It was asked for:\n\n{}{text}", name(&work), work.id, first.map(|f| f + "\n\nThen:\n\n").unwrap_or_default())
                }
            };
            let r = Options {
                title: Some(format!("Review: {}", work.title.as_deref().unwrap_or_default())), project: work.project, dir: Some(dir), after: Some(work.id), continues: before,
                urgent: o.urgent, kind: Some("review".into()), line: Some((line, true)), thread: o.thread, ..Default::default()
            };
            made.push(add_task(&tx, reviewer, from, &asked, origin, dirs, &r)?.0);
        }
        // Also what waited for an approval the line already had, and hasn't started: this work isn't in it. Not what this work waits for.
        if let Some(last) = made.last() {
            let sql = format!("UPDATE tasks SET after_id = ?1 WHERE status = 'queued' AND line IS NOT ?2 AND after_id IN (SELECT id FROM tasks WHERE line = ?2) AND id NOT IN ({WAITS_FOR})");
            tx.execute(&sql, [last.id, line])?;
        }
        tx.commit()?;
        Ok((made, true))
    }

    /// The Bot that reviews this task when it's done.
    pub fn reviewer(&self, id: i64) -> Option<String> {
        self.c().query_row("SELECT b.name FROM tasks t JOIN bots b ON b.id = t.bot_id WHERE t.after_id = ? AND t.review AND t.status = 'queued'", [id], |r| r.get(0)).optional().unwrap()
    }

    /// The line a task goes on with, also through work done by hand after it: its reviews still count.
    pub fn line_behind(&self, id: i64) -> Option<i64> {
        let up = "WITH RECURSIVE up(id) AS (SELECT ?1 UNION SELECT t.continues FROM tasks t JOIN up ON t.id = up.id WHERE t.continues IS NOT NULL)
            SELECT line FROM tasks JOIN up USING (id) WHERE line IS NOT NULL ORDER BY id DESC LIMIT 1";
        self.c().query_row(up, [id], |r| r.get(0)).optional().unwrap()
    }

    /// The last work of a line that ran and ended.
    pub fn line_work(&self, line: i64) -> Option<Task> {
        self.c().query_row(&format!("{GET_TASK} WHERE t.line = ? AND NOT t.review AND t.started_at IS NOT NULL AND t.finished_at IS NOT NULL ORDER BY t.id DESC LIMIT 1"), [line], task_row).optional().unwrap()
    }

    /// Reviews of a line that ended with a verdict.
    pub fn line_reviews(&self, line: i64) -> i64 {
        line_reviews(&self.c(), line).unwrap()
    }

    /// How a line stands, for whoever asked for it or waited for it.
    pub fn line_text(&self, line: i64, me: Option<i64>) -> String {
        line_end(&self.c(), line, me).unwrap().1
    }

    /// Keeps the verdict of a running step of a line; the last one counts. False if it ran no more.
    pub fn set_verdict(&self, id: i64, v: &Value) -> bool {
        self.c().execute("UPDATE tasks SET verdict = ? WHERE id = ? AND status = 'running' AND line IS NOT NULL", params![v.to_string(), id]).unwrap() == 1
    }

    /// Queue the entire graph before a worker can observe any of it. Earlier indices only.
    pub fn workflow(&self, client: &str, lead: &str, project: &crate::projects::Project, dirs: &Path,
        steps: &[(String, String, Option<usize>)]) -> rusqlite::Result<(Vec<i64>, bool)> {
        let mut c = self.c();
        let tx = c.transaction()?;
        let prior: Option<String> = tx.query_row("SELECT tasks FROM workflow_runs WHERE client_id=?", [client], |r| r.get(0)).optional()?;
        if let Some(ids) = prior {
            return Ok((serde_json::from_str(&ids).map_err(|_| rusqlite::Error::InvalidQuery)?, false));
        }
        let mut ids = Vec::new();
        for (bot, instruction, dep) in steps {
            let after = match dep {
                Some(i) => Some(*ids.get(*i).ok_or(rusqlite::Error::InvalidQuery)?),
                None => None,
            };
            let m = add_peer(&tx, bot, instruction, lead, None)?;
            let dir = dirs.join(m.id.to_string()).to_string_lossy().into_owned();
            tx.execute("INSERT INTO tasks (id,bot_id,asker_id,status,title,project,dir,after_id,created_at)
                VALUES (?,?,?,'queued',?,?,?,?,?)", params![m.id,bot,lead,title(instruction),project.name,dir,after,m.created_at])?;
            crate::projects::join(&tx, m.thread, &project.id, m.created_at)?;
            ids.push(m.id);
        }
        tx.execute("DELETE FROM workflow_runs WHERE created_at < ?", [now() - CLIENT_ID_DAYS * 86_400_000])?;
        tx.execute("INSERT INTO workflow_runs VALUES (?,?,?)", params![client,json!(ids).to_string(),now()])?;
        tx.commit()?;
        Ok((ids, true))
    }

    pub fn task(&self, id: i64) -> Option<Task> {
        self.c().query_row(&format!("{GET_TASK} WHERE t.id = ?"), [id], task_row).optional().ok().flatten()
    }

    /// What a Bot handed out, or with `does` what it was given: everything still open and the last 20 finished.
    pub fn tasks(&self, bot: &str, does: bool) -> Vec<Task> {
        let c = self.c();
        let who = if does { "bot_id" } else { "asker_id" };
        let sql = format!(
            "{GET_TASK} WHERE t.{who} = ?1 AND (t.finished_at IS NULL OR t.id IN
              (SELECT id FROM tasks WHERE {who} = ?1 AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 20)) ORDER BY t.id"
        );
        let mut s = c.prepare(&sql).unwrap();
        s.query_map([bot], task_row).unwrap().filter_map(Result::ok).collect()
    }

    /// How many tasks a Bot finished and failed since `since` (ms), by the Bridge's rule: one that was cancelled is neither.
    pub fn ended_since(&self, bot: &str, since: i64) -> rusqlite::Result<(i64, i64)> {
        self.c().query_row(
            "SELECT coalesce(SUM(status = 'done'), 0), coalesce(SUM(status IN ('failed', 'interrupted')), 0) FROM tasks WHERE bot_id = ? AND finished_at >= ?",
            params![bot, since],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
    }

    /// When each task ended since `since` (ms), and whether it was done or failed: the same rule, for all the Bots.
    pub fn ends_since(&self, since: i64) -> rusqlite::Result<Vec<(i64, bool)>> {
        let c = self.c();
        let mut s = c.prepare("SELECT finished_at, status = 'done' FROM tasks WHERE finished_at >= ? AND status IN ('done', 'failed', 'interrupted')")?;
        s.query_map([since], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
    }

    /// Every open task, the oldest first, then the finished ones, the newest first: the last 50, or
    /// with `since` (ms) those finished since then, at most 1000.
    pub fn all_tasks(&self, since: Option<i64>) -> Vec<Task> {
        self.tasks_between(since, i64::MAX)
    }

    /// The same, without those made after `until` (ms): a past day has its own 1000.
    pub fn tasks_between(&self, since: Option<i64>, until: i64) -> Vec<Task> {
        let c = self.c();
        let sql = format!(
            "{GET_TASK} WHERE t.created_at <= ?2 AND t.finished_at IS NULL OR t.id IN
              (SELECT id FROM tasks WHERE finished_at >= coalesce(?1, 0) AND created_at <= ?2 ORDER BY finished_at DESC, id DESC LIMIT CASE WHEN ?1 IS NULL THEN 50 ELSE 1000 END)
              ORDER BY t.finished_at IS NOT NULL, t.finished_at DESC, CASE WHEN t.finished_at IS NULL THEN t.id ELSE -t.id END"
        );
        let mut s = c.prepare(&sql).unwrap();
        s.query_map(params![since, until], task_row).unwrap().filter_map(Result::ok).collect()
    }

    /// Open tasks of a Bot.
    pub fn open_tasks(&self, bot_id: &str) -> Vec<i64> {
        self.ids("SELECT id FROM tasks WHERE status IN ('queued', 'running') AND bot_id = ?", params![bot_id])
    }

    /// Open tasks that this one asked for while working.
    pub fn nested_tasks(&self, id: i64) -> Vec<i64> {
        self.ids("SELECT id FROM tasks WHERE status IN ('queued', 'running') AND origin_id = ?", params![id])
    }

    /// Tasks running right now: what a restart would interrupt.
    pub fn running_tasks(&self) -> i64 {
        self.c().query_row("SELECT COUNT(*) FROM tasks WHERE status = 'running'", [], |r| r.get(0)).unwrap()
    }

    /// The open task that goes on with this one, or with its line.
    pub fn open_continue(&self, id: i64) -> Option<i64> {
        self.ids("SELECT id FROM tasks WHERE status IN ('queued', 'running') AND id != ?1 AND (continues = ?1 OR line = (SELECT line FROM tasks WHERE id = ?1)) ORDER BY id DESC", params![id]).pop()
    }

    /// Open tasks that another task asked for.
    pub fn open_nested(&self) -> Vec<i64> {
        self.ids("SELECT id FROM tasks WHERE status IN ('queued', 'running') AND origin_id IN (SELECT id FROM tasks)", [])
    }

    fn ids(&self, sql: &str, params: impl rusqlite::Params) -> Vec<i64> {
        let c = self.c();
        let mut s = c.prepare(sql).unwrap();
        s.query_map(params, |r| r.get(0)).unwrap().filter_map(Result::ok).collect()
    }

    /// Queued tasks that may start, the next one first.
    pub fn ready(&self) -> Vec<Task> {
        self.free(&format!("NOT {MEETS}"))
    }

    /// Those that would, but for the meeting they wait for.
    pub fn meets(&self) -> Vec<Task> {
        self.free(MEETS)
    }

    /// The queued tasks nothing else has to end before, the next one first.
    fn free(&self, and: &str) -> Vec<Task> {
        let c = self.c();
        let mut s = c.prepare(&format!("{GET_TASK} WHERE t.status = 'queued' AND m.id IS NOT NULL
            AND (t.after_id IS NULL OR t.after_id IN (SELECT id FROM tasks WHERE status = 'done')) AND {and} ORDER BY t.top DESC, t.priority DESC, t.id")).unwrap();
        s.query_map([crate::meeting::wait(&c).unwrap_or(0), now()], task_row).unwrap().filter_map(Result::ok).collect()
    }

    /// Puts a queued task before all the others, with the queued ones it waits for: nobody comes before those.
    /// Its priority stays: it also says who asked (night.rs) and how urgent its line is. Returns what moved; empty if it's no longer queued.
    pub fn to_top(&self, id: i64) -> rusqlite::Result<Vec<i64>> {
        let sql = "WITH RECURSIVE up(id) AS (SELECT id FROM tasks WHERE id = ? AND status = 'queued'
              UNION SELECT a.id FROM up JOIN tasks t ON t.id = up.id JOIN tasks a ON a.id = t.after_id WHERE a.status = 'queued')
            UPDATE tasks SET top = 1 + (SELECT coalesce(max(top), 0) FROM tasks WHERE status = 'queued' AND id NOT IN (SELECT id FROM up))
            WHERE id IN (SELECT id FROM up) RETURNING id";
        self.c().prepare(sql)?.query_map([id], |r| r.get(0))?.collect()
    }

    /// Open tasks whose message went away with its Bot.
    pub fn lost_tasks(&self) -> Vec<i64> {
        self.ids("SELECT id FROM tasks WHERE status IN ('queued', 'running') AND id NOT IN (SELECT id FROM messages)", [])
    }

    /// Marks a queued task, and its message, as running. False if it's no longer queued.
    pub fn start_task(&self, id: i64, harness: &str, dir: &str) -> rusqlite::Result<bool> {
        let mut c = self.c();
        let tx = c.transaction()?;
        // One that waited for a meeting, and has no word on it, went on without: from here on the minutes come too late.
        let sql = "UPDATE tasks SET status = 'running', started_at = ?, dir = ?, harness = ?3,
                     meet_end = CASE WHEN meet IS NOT NULL THEN coalesce(meet_end, 'It had waited long enough, or such meetings were turned off') END,
                     session_id = CASE WHEN harness = ?3 THEN session_id END WHERE id = ?4 AND status = 'queued'";
        if tx.execute(sql, params![now(), dir, harness, id])? == 0 {
            return Ok(false);
        }
        tx.execute("UPDATE messages SET status = 'running' WHERE id = ?", [id])?;
        tx.commit()?;
        Ok(true)
    }

    /// Puts a running task back in the queue, as it was, unless it was put back `max` times already.
    /// `resume`: it had already started, so it goes on in its session, which only the harness it ran on has.
    pub fn requeue(&self, id: i64, max: i64, resume: bool) -> rusqlite::Result<bool> {
        let mut c = self.c();
        let tx = c.transaction()?;
        let sql = "UPDATE tasks SET status = 'queued', attempts = attempts + 1, resume = resume OR ?3, run_harness = CASE WHEN ?3 THEN harness ELSE run_harness END
                   WHERE id = ?1 AND status = 'running' AND attempts < ?2";
        if tx.execute(sql, params![id, max, resume])? == 0 {
            return Ok(false);
        }
        // The line it came after may have gone on since: the approval it started with doesn't cover the new work.
        let line = "SELECT a.line FROM tasks t JOIN tasks a ON a.id = t.after_id WHERE t.id = ? AND a.line IS NOT NULL AND a.line IS NOT t.line";
        if let Some(line) = tx.query_row(line, [id], |r| r.get(0)).optional()? {
            let Some(last) = line_last(&tx, line, Some(id))? else { return Ok(false) };
            tx.execute("UPDATE tasks SET after_id = ? WHERE id = ?", [last, id])?;
        }
        tx.execute("UPDATE messages SET status = 'queued' WHERE id = ?", [id])?;
        tx.commit()?;
        Ok(true)
    }

    pub fn set_task_session(&self, id: i64, session: Option<&str>) {
        self.c().execute("UPDATE tasks SET session_id = ? WHERE id = ?", params![session, id]).unwrap();
    }

    /// Ends a task, once: None if it had already ended. With `reply`, the outcome is queued for
    /// the asker in the same transaction, so it can't get lost. With `queued`, only if it hasn't started.
    pub fn finish_task(&self, id: i64, status: &str, error: Option<&str>, reply: bool, queued: bool, go_on: bool) -> rusqlite::Result<Option<Outcome>> {
        let mut c = self.c();
        let tx = c.transaction()?;
        if queued && !tx.query_row("SELECT status = 'queued' FROM tasks WHERE id = ?", [id], |r| r.get::<_, bool>(0))? {
            return Ok(None);
        }
        let outcome = finish_task(&tx, id, status, error, reply, go_on)?;
        tx.commit()?;
        Ok(outcome)
    }

    /// Ends a message that a restart cut off: the notice in the chat, its end, and the outcome
    /// of the task it carries, all or nothing.
    pub fn interrupt(&self, m: &Message, notice: &str) -> rusqlite::Result<()> {
        let mut c = self.c();
        let tx = c.transaction()?;
        add_bubble(&tx, &m.bot_id, Some(m.id), notice, None, true)?;
        finish_task(&tx, m.id, "interrupted", Some(notice), true, false)?;
        tx.execute("UPDATE messages SET status = 'done' WHERE id = ?", [m.id])?;
        tx.commit()
    }

    /// Queues the outcome of a task for its asker. None if the asker was deleted.
    pub fn add_reply(&self, id: i64, text: &str) -> rusqlite::Result<Option<Message>> {
        add_reply(&self.c(), id, text)
    }

    // Model router

    /// The user's router policy, if one was saved.
    pub fn router_text(&self) -> Option<String> {
        self.c().query_row("SELECT text FROM router_policy WHERE id = 1", [], |r| r.get(0)).optional().unwrap()
    }

    /// Saves the policy, or with None goes back to the built-in one, all or nothing; `source`: user | restore | tuning | revert.
    /// The id of the new version in the history.
    pub fn set_router_text(&self, text: Option<&str>, source: &str, note: Option<&str>) -> rusqlite::Result<i64> {
        let mut c = self.c();
        let tx = c.transaction()?;
        let ver = save_policy(&tx, text, source, note)?;
        tx.commit()?;
        Ok(ver)
    }

    /// A version of the policy in the history: its text (None = the built-in one).
    pub fn policy_version(&self, id: i64) -> Option<Option<String>> {
        self.c().query_row("SELECT text FROM router_policy_history WHERE id = ?", [id], |r| r.get(0)).optional().unwrap()
    }

    /// The last versions of the policy, newest first: (id, source, note, created_at).
    pub fn policy_history(&self, n: i64) -> Vec<(i64, String, Option<String>, i64)> {
        let sql = "SELECT id, source, note, created_at FROM router_policy_history ORDER BY id DESC LIMIT ?";
        self.c().prepare(sql).unwrap().query_map([n], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap().map(Result::unwrap).collect()
    }

    /// Tuning's proposals made since `since` or still open, newest first.
    pub fn proposals(&self, since: i64) -> Vec<Proposal> {
        self.proposals_where("created_at >= ?1 OR state IN ('trial', 'ready')", since)
    }

    pub fn proposal(&self, id: i64) -> Option<Proposal> {
        self.proposals_where("id = ?1", id).pop()
    }

    fn proposals_where(&self, filter: &str, arg: i64) -> Vec<Proposal> {
        let sql = format!("SELECT id, created_at, state, target, from_value, to_value, reason, stats, base_ver, applied_ver, decided_at FROM router_proposal
                   WHERE {filter} ORDER BY id DESC LIMIT 200");
        let row = |r: &rusqlite::Row| {
            Ok(Proposal {
                id: r.get(0)?, created_at: r.get(1)?, state: r.get(2)?, target: r.get(3)?, from: r.get(4)?, to: r.get(5)?, reason: r.get(6)?,
                stats: r.get(7)?, base_ver: r.get(8)?, applied_ver: r.get(9)?, decided_at: r.get(10)?,
            })
        };
        self.c().prepare(&sql).unwrap().query_map([arg], row).unwrap().map(Result::unwrap).collect()
    }

    /// Tuning's changes in one transaction: a new policy text if `text` (only while the version in force is still
    /// `ver`), state changes (each only from the state it was read in), new proposals, and `tuning:last_at` if
    /// `ran_at`. False, and nothing written, if something changed meanwhile.
    pub fn tuning_commit(&self, ver: Option<i64>, text: Option<(Option<&str>, &str, &str)>, moves: &[Move], add: &[Proposal], ran_at: Option<i64>) -> rusqlite::Result<bool> {
        let mut c = self.c();
        let tx = c.transaction()?;
        let mut applied = None;
        if let Some((t, source, note)) = text {
            let now_ver: Option<i64> = tx.query_row("SELECT max(id) FROM router_policy_history", [], |r| r.get(0))?;
            if now_ver != ver {
                return Ok(false);
            }
            applied = Some(save_policy(&tx, t, source, Some(note))?);
        }
        for m in moves {
            let sql = "UPDATE router_proposal SET state = ?, stats = coalesce(?, stats), decided_at = CASE WHEN ? THEN ? ELSE decided_at END,
                         applied_ver = coalesce(CASE WHEN ? = 'applied' THEN ? END, applied_ver) WHERE id = ? AND state = ?";
            let decided = !matches!(m.to, "trial" | "ready") && m.from != m.to;
            if tx.execute(sql, params![m.to, m.stats, decided, now(), m.to, applied, m.id, m.from])? != 1 {
                return Ok(false);
            }
        }
        for p in add {
            tx.execute(
                "INSERT INTO router_proposal (created_at, state, target, from_value, to_value, reason, stats, base_ver) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                params![p.created_at, p.state, p.target, p.from, p.to, p.reason, p.stats, ver],
            )?;
        }
        if let Some(at) = ran_at {
            tx.execute("INSERT INTO kv (key, value) VALUES ('tuning:last_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [at])?;
        }
        tx.commit()?;
        Ok(true)
    }

    /// The chains whose first task the router logged since `since`, with how they went. Their cost is the caller's.
    pub fn tuning_chains(&self, since: i64) -> Vec<TuningChain> {
        let sql = "WITH roots AS (SELECT * FROM route_log WHERE task_id = root AND created_at >= ?1),
                   chain AS (SELECT r.task_id AS root, t.id FROM roots r JOIN tasks t ON t.id = r.task_id
                     UNION SELECT chain.root, t.id FROM tasks t JOIN chain ON t.continues = chain.id)
                   SELECT r.task_id, r.created_at, r.bot_id, coalesce(b.name, r.bot_id), r.harness, t.kind, r.model, r.effort,
                     CASE WHEN r.source IN ('shadow', 'manual', 'fallback') THEN coalesce(r.shadow_source, r.source) ELSE r.source END,
                     (SELECT s.status FROM tasks s JOIN chain c ON c.id = s.id WHERE c.root = r.task_id ORDER BY s.id DESC LIMIT 1),
                     EXISTS (SELECT 1 FROM route_log e WHERE e.root = r.task_id AND e.escalated = 1),
                     (SELECT group_concat(code) FROM route_signal WHERE root = r.task_id)
                   FROM roots r JOIN tasks t ON t.id = r.task_id LEFT JOIN bots b ON b.id = r.bot_id ORDER BY r.task_id";
        let row = |r: &rusqlite::Row| {
            Ok(TuningChain {
                root: r.get(0)?, at: r.get(1)?, bot_id: r.get(2)?, bot: r.get(3)?, harness: r.get(4)?, kind: r.get(5)?, model: r.get(6)?, effort: r.get(7)?,
                source: r.get(8)?, status: r.get(9)?, escalated: r.get(10)?, signals: r.get::<_, Option<String>>(11)?.unwrap_or_default(),
            })
        };
        self.c().prepare(sql).unwrap().query_map([since], row).unwrap().map(Result::unwrap).collect()
    }

    /// Decisions since `since` made while a proposal was on trial: (kind, bot name, level v2 picked, level the candidate picked).
    pub fn trial_decisions(&self, since: i64) -> Vec<(Option<String>, String, Option<String>, String)> {
        let sql = "SELECT t.kind, coalesce(b.name, r.bot_id), coalesce(r.level, r.shadow_level), r.cand_level FROM route_log r
                   JOIN tasks t ON t.id = r.task_id LEFT JOIN bots b ON b.id = r.bot_id WHERE r.created_at >= ? AND r.cand_level IS NOT NULL";
        self.c().prepare(sql).unwrap().query_map([since], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap().map(Result::unwrap).collect()
    }

    /// Runs of these Bots from `since` to `until` with their local day (YYYY-MM-DD), for daily costs.
    pub fn costs_by_day(&self, bots: &[String], since: i64, until: i64) -> Vec<(String, CostRow)> {
        let sql = "SELECT date(created_at / 1000, 'unixepoch', 'localtime'), harness, coalesce(model_used, model), cost_run, input, cached, cache_create, output
                   FROM usage WHERE created_at >= ?1 AND created_at < ?3 AND bot_id IN (SELECT value FROM json_each(?2))";
        let row = |r: &rusqlite::Row| {
            Ok((r.get(0)?, CostRow { harness: r.get(1)?, model: r.get(2)?, cost_run: r.get(3)?, input: r.get(4)?, cached: r.get(5)?, cache_create: r.get(6)?, output: r.get(7)? }))
        };
        self.c().prepare(sql).unwrap().query_map(params![since, serde_json::to_string(bots).unwrap(), until], row).unwrap().map(Result::unwrap).collect()
    }

    /// Shadow decisions from `from` to `to` (ms) of tasks that ran: (task, root, kind, harness, model logged, effort, shadow model, shadow effort).
    pub fn shadow_rows(&self, from: i64, to: i64, bot: Option<&str>, harness: Option<&str>) -> Vec<ShadowRow> {
        let sql = "SELECT r.task_id, t.kind, r.harness, r.model, r.effort, r.shadow_model, r.shadow_effort FROM route_log r JOIN tasks t ON t.id = r.task_id
                   WHERE r.source = 'shadow' AND r.shadow_model IS NOT NULL AND r.created_at >= ?1 AND r.created_at < ?2
                     AND (?3 IS NULL OR r.bot_id = ?3) AND (?4 IS NULL OR r.harness = ?4) ORDER BY r.created_at DESC LIMIT 5000";
        let row = |r: &rusqlite::Row| {
            Ok(ShadowRow { task: r.get(0)?, kind: r.get(1)?, harness: r.get(2)?, model: r.get(3)?, effort: r.get(4)?, shadow_model: r.get(5)?, shadow_effort: r.get(6)? })
        };
        self.c().prepare(sql).unwrap().query_map(params![from, to, bot, harness], row).unwrap().map(Result::unwrap).collect()
    }

    /// Runs of one task, for its cost.
    pub fn task_costs(&self, task: i64) -> Vec<CostRow> {
        self.cost_rows("task_id = ?1", params![task])
    }

    pub fn route(&self, task: i64) -> Option<Route> {
        let sql = "SELECT harness, level, model, effort, baseline, source, rule, cap, root, step, ask_up, shadow_level, shadow_source, ctx_mode, coalesce(escalated, 0) FROM route_log WHERE task_id = ?";
        self.c()
            .query_row(sql, [task], |r| {
                Ok(Route {
                    harness: r.get(0)?, level: r.get(1)?, model: r.get(2)?, effort: r.get(3)?, baseline: r.get(4)?, source: r.get(5)?,
                    rule: r.get(6)?, cap: r.get(7)?, root: r.get(8)?, step: r.get(9)?, ask_up: r.get(10)?, shadow_level: r.get(11)?,
                    shadow_source: r.get(12)?, ctx_mode: r.get(13)?, escalated: r.get(14)?, ..Default::default()
                })
            })
            .optional()
            .unwrap()
    }

    /// Router v2 fallback (§4.8): a queued task moves to another harness, once, with the decision made for it there
    /// (it replaces one made for its own harness before a limit sent it back to the queue). One transaction.
    pub fn switch_harness(&self, task: i64, bot: &str, r: &Route) -> rusqlite::Result<bool> {
        let mut c = self.c();
        let tx = c.transaction()?;
        if tx.execute("UPDATE tasks SET run_harness = ? WHERE id = ? AND status = 'queued' AND run_harness IS NULL", params![r.harness, task])? == 0 {
            return Ok(false);
        }
        tx.execute("DELETE FROM route_log WHERE task_id = ?", [task])?;
        insert_route(&tx, task, bot, r)?;
        tx.commit()?;
        Ok(true)
    }

    /// Did a task of this chain already move to another harness? At most one switch per chain.
    pub fn chain_switched(&self, root: i64) -> bool {
        let sql = "SELECT EXISTS (SELECT 1 FROM route_log WHERE root = ? AND switched_from IS NOT NULL AND source = 'fallback_switch')";
        self.c().query_row(sql, [root], |r| r.get(0)).unwrap()
    }

    /// Stores how a task's model was picked, unless it already was: the first decision stays.
    pub fn add_route(&self, task: i64, bot: &str, r: &Route) -> rusqlite::Result<()> {
        insert_route(&self.c(), task, bot, r)
    }

    /// Which `--continue` of its chain a task is: 0 for the first. At most 50 back.
    pub fn chain_round(&self, task: i64) -> i64 {
        let sql = "WITH RECURSIVE up(id, n) AS (SELECT continues, 0 FROM tasks WHERE id = ?1
                     UNION ALL SELECT t.continues, up.n + 1 FROM tasks t JOIN up ON t.id = up.id WHERE up.n < 50)
                   SELECT COUNT(*) FROM up WHERE id IS NOT NULL";
        self.c().query_row(sql, [task], |r| r.get(0)).unwrap()
    }

    /// Did a task of this chain already go up because its Bot asked?
    pub fn chain_asked(&self, root: i64) -> bool {
        self.c().query_row("SELECT EXISTS (SELECT 1 FROM route_log WHERE root = ? AND source = 'ask' AND step > 0)", [root], |r| r.get(0)).unwrap()
    }

    /// The Bot asks, once, for a stronger model for the task it runs. False if it already did, or it isn't routed.
    pub fn ask_up(&self, task: i64, reason: &str) -> bool {
        let sql = "UPDATE route_log SET ask_up = ? WHERE task_id = ? AND ask_up IS NULL AND source NOT IN ('manual', 'fallback', 'shadow')";
        self.c().execute(sql, params![reason, task]).unwrap() == 1
    }

    /// v2: the Bot asks for a stronger model, once per task, with the signal that says why; one transaction.
    pub fn ask_up_signal(&self, task: i64, code: &str, reason: &str) -> bool {
        let mut c = self.c();
        let tx = c.transaction().unwrap();
        let sql = "UPDATE route_log SET ask_up = ? WHERE task_id = ? AND ask_up IS NULL AND source NOT IN ('manual', 'fallback', 'shadow')";
        let done = tx.execute(sql, params![reason, task]).unwrap() == 1 && add_signal(&tx, task, code, Some(reason), "bot").is_ok();
        if done {
            tx.commit().unwrap();
        }
        done
    }

    pub fn chain_root(&self, task: i64) -> i64 {
        self.c().query_row(CHAIN_ROOT, [task], |r| r.get(0)).unwrap()
    }

    /// The newest task that goes on with this one, however far down; itself if none does.
    pub fn chain_last(&self, task: i64) -> i64 {
        let sql = "WITH RECURSIVE down(id) AS (SELECT ?1 UNION SELECT t.id FROM tasks t JOIN down ON t.continues = down.id) SELECT max(id) FROM down";
        self.c().query_row(sql, [task], |r| r.get(0)).unwrap()
    }

    /// Records a failure signal of a task, in its chain.
    pub fn add_signal(&self, task: i64, code: &str, detail: Option<&str>, by: &str) -> rusqlite::Result<()> {
        add_signal(&self.c(), task, code, detail, by)
    }

    /// The signal codes of a chain since its last escalation (applied or shadow), oldest first. The escalated task's own
    /// asker signal went into it; what its Bot or the server reported during its run counts for the next one.
    /// A Bot counts once per task, and never for a rejected review: it must not send itself up by repeating a signal.
    /// A request for a stronger model comes before a test failure, which alone may not be enough.
    pub fn chain_signals(&self, root: i64) -> Vec<String> {
        let sql = "SELECT code FROM route_signal s WHERE root = ?1 AND NOT EXISTS (SELECT 1 FROM route_log r WHERE r.root = ?1
                     AND r.escalated = 1 AND (s.task_id < r.task_id OR (s.task_id = r.task_id AND s.by = 'asker')))
                     AND (s.by != 'bot' OR s.id = (SELECT b.id FROM route_signal b WHERE b.task_id = s.task_id AND b.by = 'bot'
                       AND b.code IN ('explicit_request', 'complexity_limit', 'tests_failed') ORDER BY b.code = 'tests_failed', b.id LIMIT 1))
                   ORDER BY id";
        self.c().prepare(sql).unwrap().query_map([root], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
    }

    /// How many levels a chain went up so far.
    pub fn chain_steps(&self, root: i64) -> i64 {
        self.c().query_row("SELECT coalesce(max(step), 0) FROM route_log WHERE root = ?", [root], |r| r.get(0)).unwrap()
    }

    /// The model, effort and last context size of a task's latest run.
    pub fn last_run(&self, task: i64) -> Option<(Option<String>, Option<String>, Option<i64>)> {
        let sql = "SELECT coalesce(model_used, model), effort, ctx_last FROM usage WHERE task_id = ? ORDER BY id DESC LIMIT 1";
        self.c().query_row(sql, [task], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional().unwrap()
    }

    /// The tasks of a chain before `before`, oldest first, with how each was routed and how its last run ended: for a handoff.
    pub fn chain_attempts(&self, root: i64, before: i64) -> Vec<crate::router::handoff::Attempt> {
        let sql = "WITH RECURSIVE down(id) AS (SELECT ?1 UNION SELECT t.id FROM tasks t JOIN down ON t.continues = down.id)
                   SELECT t.id, t.status, r.level, coalesce(r.model, (SELECT coalesce(model_used, model) FROM usage WHERE task_id = t.id ORDER BY id DESC LIMIT 1)),
                     (SELECT end_reason FROM usage WHERE task_id = t.id ORDER BY id DESC LIMIT 1), t.result
                   FROM tasks t JOIN down ON t.id = down.id LEFT JOIN route_log r ON r.task_id = t.id WHERE t.id < ?2 ORDER BY t.id";
        let row = |r: &rusqlite::Row| {
            Ok(crate::router::handoff::Attempt { id: r.get(0)?, status: r.get(1)?, level: r.get(2)?, model: r.get(3)?, end: r.get(4)?, result: r.get(5)? })
        };
        self.c().prepare(sql).unwrap().query_map([root, before], row).unwrap().map(Result::unwrap).collect()
    }

    /// Every signal of a chain with its detail, oldest first: (task, code, detail).
    pub fn chain_signal_details(&self, root: i64) -> Vec<(i64, String, Option<String>)> {
        let sql = "SELECT task_id, code, detail FROM route_signal WHERE root = ? ORDER BY id";
        self.c().prepare(sql).unwrap().query_map([root], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(Result::unwrap).collect()
    }

    /// Runs of a chain, for its cost.
    pub fn chain_costs(&self, root: i64) -> Vec<CostRow> {
        self.cost_rows("task_id IN (WITH RECURSIVE down(id) AS (SELECT ?1 UNION SELECT t.id FROM tasks t JOIN down ON t.continues = down.id) SELECT id FROM down)", params![root])
    }

    /// Runs of these Bots since `since` (ms), chats included.
    pub fn costs_since(&self, bots: &[String], since: i64) -> Vec<CostRow> {
        self.cost_rows("created_at >= ?1 AND bot_id IN (SELECT value FROM json_each(?2))", params![since, serde_json::to_string(bots).unwrap()])
    }

    fn cost_rows(&self, filter: &str, p: impl rusqlite::Params) -> Vec<CostRow> {
        let sql = format!("SELECT harness, coalesce(model_used, model), cost_run, input, cached, cache_create, output FROM usage WHERE {filter}");
        let row = |r: &rusqlite::Row| Ok(CostRow { harness: r.get(0)?, model: r.get(1)?, cost_run: r.get(2)?, input: r.get(3)?, cached: r.get(4)?, cache_create: r.get(5)?, output: r.get(6)? });
        self.c().prepare(&sql).unwrap().query_map(p, row).unwrap().map(Result::unwrap).collect()
    }

    /// The id of the policy in force in the history; None before the first save.
    pub fn policy_ver(&self) -> Option<i64> {
        self.c().query_row("SELECT max(id) FROM router_policy_history", [], |r| r.get(0)).unwrap()
    }

    /// Drops router rows older than `before` (ms), with the chain state they leave behind.
    pub fn prune_routes(&self, before: i64) {
        let c = self.c();
        c.execute("DELETE FROM route_log WHERE created_at < ?", [before]).unwrap();
        c.execute("DELETE FROM route_signal WHERE created_at < ?", [before]).unwrap();
        c.execute("DELETE FROM router_proposal WHERE created_at < ? AND state NOT IN ('trial', 'ready')", [before]).unwrap();
        c.execute("DELETE FROM kv WHERE (key LIKE 'progress:%' OR key LIKE 'budget_allow:%') AND CAST(substr(key, instr(key, ':') + 1) AS INTEGER) NOT IN (SELECT root FROM route_log)", []).unwrap();
    }

    /// The last reading of a usage window that hasn't reset: (used 0..1, when it was last seen in ms, status).
    pub fn window(&self, harness: &str, win: &str) -> Option<(f64, i64, String)> {
        // Claude reports seconds; a value already in ms is taken as it is.
        let sql = "SELECT utilization, created_at, status FROM (SELECT utilization, created_at, status, CASE WHEN resets_at < 100000000000 THEN resets_at * 1000 ELSE resets_at END AS resets_at
                     FROM rate_limit WHERE harness = ? AND win = ? ORDER BY rowid DESC LIMIT 1) WHERE resets_at > ?";
        let last: Option<(f64, i64, String)> = self.c().query_row(sql, params![harness, win, now()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional().unwrap();
        let seen = self.kv(&format!("rate_seen:{harness}:{win}"));
        last.map(|(u, at, s)| (u, seen.map_or(at, |seen| seen.max(at)), s))
    }

    /// Claude's 7-day window (0..1) and when it resets (ms), from its last reading if that hasn't reset yet.
    pub fn claude_week(&self) -> Option<(f64, i64)> {
        // Claude reports seconds; a value already in ms is taken as it is.
        let sql = "SELECT utilization, resets_at FROM (SELECT utilization, CASE WHEN resets_at < 100000000000 THEN resets_at * 1000 ELSE resets_at END AS resets_at
                     FROM rate_limit WHERE harness = 'claude' AND win = 'seven_day' ORDER BY rowid DESC LIMIT 1) WHERE resets_at > ?";
        self.c().query_row(sql, [now()], |r| Ok((r.get(0)?, r.get(1)?))).optional().unwrap()
    }

    /// The kept readings of a usage window since `since` (ms), oldest first.
    pub fn readings(&self, harness: &str, win: &str, since: i64) -> Vec<crate::forecast::Reading> {
        // Claude reports seconds; a value already in ms is taken as it is.
        let sql = "SELECT created_at, utilization * 100, CASE WHEN resets_at < 100000000000 THEN resets_at * 1000 ELSE resets_at END
                     FROM rate_limit WHERE created_at >= ? AND harness = ? AND win = ? ORDER BY created_at, rowid";
        let c = self.c();
        let mut s = c.prepare(sql).unwrap();
        s.query_map(params![since, harness, win], |r| Ok(crate::forecast::Reading { at: r.get(0)?, used: r.get(1)?, resets: r.get(2)? })).unwrap().flatten().collect()
    }

    /// API-equivalent cost of these Bots since `since` (ms).
    pub fn spent_since(&self, bots: &[String], since: i64) -> f64 {
        let ids = serde_json::to_string(bots).unwrap();
        let sql = "SELECT coalesce(SUM(cost_run), 0) FROM usage WHERE created_at >= ? AND bot_id IN (SELECT value FROM json_each(?))";
        self.c().query_row(sql, params![since, ids], |r| r.get(0)).unwrap()
    }

    /// Do two origins go back to the same request?
    pub fn same_request(&self, a: Option<i64>, b: Option<i64>) -> bool {
        let c = self.c();
        root(&c, a) == root(&c, b)
    }

    /// The message that started it all: up from `id` through the results in between.
    pub fn request(&self, id: Option<i64>) -> Option<Message> {
        request(&self.c(), id)
    }

    /// Bot bubbles after `after`, oldest first, each with the request it answers.
    pub fn bubbles_after(&self, after: i64) -> Vec<(Message, Option<Message>)> {
        let c = self.c();
        let mut s = c.prepare(&format!("SELECT * FROM messages WHERE id > ? AND role = 'bot' AND {IN_CHAT} ORDER BY id")).unwrap();
        let list: Vec<Message> = s.query_map([after], message_row).unwrap().filter_map(Result::ok).collect();
        list.into_iter().map(|m| { let r = request(&c, m.reply_to); (m, r) }).collect()
    }

    pub fn last_id(&self) -> i64 {
        self.c().query_row("SELECT coalesce(max(id), 0) FROM messages", [], |r| r.get(0)).unwrap_or(0)
    }

    pub fn set_status(&self, id: i64, status: &str) {
        self.c().execute("UPDATE messages SET status = ? WHERE id = ?", params![status, id]).unwrap();
    }

    // Approvals

    /// Decides an approval card once, atomically: `Some(option)` before its deadline picks it,
    /// anything else ends it as expired. Later calls get what was decided.
    pub fn settle_approval(&self, id: i64, option: Option<u64>, at: i64) -> Settle {
        let c = self.c();
        let Some(mut q) = get_message(&c, id).ok().and_then(|m| m.question).filter(|q| q["approval"] == true) else { return Settle::Missing };
        if !q["picked"].is_null() {
            return Settle::Already(q);
        }
        let valid = option.filter(|o| (*o as usize) < q["options"].as_array().map_or(0, Vec::len));
        if option.is_some() && valid.is_none() {
            return Settle::Missing;
        }
        match valid.filter(|_| at < q["expiresAt"].as_i64().unwrap_or(i64::MAX)) {
            Some(o) => {
                q["picked"] = o.into();
                q["answeredAt"] = at.into();
                if q["work"] == true && o == 0 {
                    q["until"] = (at + WORK_DAYS * 86_400_000).into();
                }
            }
            None => {
                q["options"] = serde_json::json!(["Expired, not approved"]);
                q["picked"] = 0.into();
                q["expired"] = true.into();
                q["expiredAt"] = at.into();
            }
        }
        // Under the connection's lock, read and write are one step.
        c.execute("UPDATE messages SET question = ? WHERE id = ?", params![q.to_string(), id]).unwrap();
        Settle::Done(q)
    }

    /// What the user approved for the whole of this thread and still holds, the oldest first (ADR 0025).
    pub fn grants(&self, thread: i64, at: i64) -> Vec<Message> {
        let c = self.c();
        let mut s = c.prepare(&format!("SELECT * FROM messages WHERE thread_id = ?2 AND {GRANT} ORDER BY id")).unwrap();
        s.query_map(params![at, thread], message_row).unwrap().filter_map(Result::ok).collect()
    }

    /// The same for every thread.
    pub fn all_grants(&self, at: i64) -> rusqlite::Result<Vec<Message>> {
        let c = self.c();
        c.prepare(&format!("SELECT * FROM messages WHERE question IS NOT NULL AND {GRANT} ORDER BY id"))?.query_map([at], message_row)?.collect()
    }

    /// The user takes back an approval for a whole request. False: it isn't one that holds.
    pub fn withdraw(&self, id: i64, at: i64) -> bool {
        let q = format!("UPDATE messages SET question = json_set(question, '$.revokedAt', ?1) WHERE id = ?2 AND {GRANT}");
        self.c().execute(&q, params![at, id]).unwrap() > 0
    }

    /// Does this run answer the user, in the chat that got their request? A result counts if what it was asked for does.
    /// Never a task, a routine or a webhook.
    pub fn asked_by_user(&self, run: i64) -> bool {
        let mut up = self.message(run);
        while let Some(m) = up {
            match m.role.as_str() {
                "user" => return true,
                // Only to an older one, so this ends whatever the data says.
                "reply" => up = m.reply_to.and_then(|t| self.task(t).map_or(Some(t), |t| t.origin_id)).filter(|o| *o < m.id).and_then(|o| self.message(o)),
                _ => return false,
            }
        }
        false
    }

    /// The question of a Bot's choice or handoff card, never an approval. The error: no such card, or one already
    /// answered, dismissed, or closed by what the user wrote.
    fn open_question(c: &Connection, bot_id: &str, id: i64) -> Result<Value, Settle> {
        let q = get_message(c, id).ok().filter(|m| m.bot_id == bot_id).and_then(|m| m.question).filter(|q| q["approval"] != true).ok_or(Settle::Missing)?;
        match c.query_row(&format!("SELECT 1 FROM messages m WHERE m.id = ?2 AND {OPEN_CARD}"), params![now(), id], |_| Ok(())) {
            Ok(()) => Ok(q),
            Err(_) => Err(Settle::Already(q)),
        }
    }

    /// Picks an option of a Bot's choice or handoff card, once, atomically (approvals: `settle_approval`).
    /// Missing: no such card for this Bot, or no such option.
    pub fn pick_question(&self, bot_id: &str, id: i64, option: u64) -> Settle {
        let c = self.c();
        let mut q = match Self::open_question(&c, bot_id, id) {
            Ok(q) => q,
            Err(e) => return e,
        };
        if q["options"].get(option as usize).and_then(Value::as_str).is_none() {
            return Settle::Missing;
        }
        q["picked"] = option.into();
        q["answeredAt"] = now().into();
        c.execute("UPDATE messages SET question = ? WHERE id = ?", params![q.to_string(), id]).unwrap();
        Settle::Done(q)
    }

    /// The user drops a choice or handoff card: it ends unanswered, as an expired approval does. Never an approval.
    pub fn dismiss_question(&self, bot_id: &str, id: i64, at: i64) -> Settle {
        let c = self.c();
        let mut q = match Self::open_question(&c, bot_id, id) {
            Ok(q) => q,
            Err(e) => return e,
        };
        q["options"] = json!(["Dismissed"]);
        q["picked"] = 0.into();
        q["expired"] = true.into();
        q["expiredAt"] = at.into();
        c.execute("UPDATE messages SET question = ? WHERE id = ?", params![q.to_string(), id]).unwrap();
        Settle::Done(q)
    }

    /// At start: nobody waits for the cards still open. They end, and nothing runs again.
    pub fn expire_open_approvals(&self) -> Vec<i64> {
        let ids: Vec<i64> = {
            let c = self.c();
            let mut s = c.prepare("SELECT id FROM messages WHERE json_extract(question, '$.approval') AND json_extract(question, '$.picked') IS NULL").unwrap();
            s.query_map([], |r| r.get(0)).unwrap().filter_map(Result::ok).collect()
        };
        ids.into_iter().filter(|id| matches!(self.settle_approval(*id, None, now()), Settle::Done(_))).collect()
    }

    // Usage

    /// Saves one run. The cost the harness reports may count the whole session (Claude Code does), so the cost of this run
    /// is that minus the session's last one, and only when the session's earlier cost is known: else it stays empty.
    pub fn add_usage(&self, r: &UsageRun) {
        let n = |x: u64| i64::try_from(x).unwrap_or(i64::MAX);
        let mut c = self.c();
        let cum = r.detail.and_then(|d| d.cost_cum);
        let (basis, cost_run) = match (cum, r.session_id) {
            (Some(cum), _) if r.copy_of.is_some() => match r.copy_of.flatten().filter(|base| cum + 1e-9 >= *base) {
                Some(base) => ("delta", Some((cum - base).max(0.0))),
                None => ("unknown_baseline", None),
            },
            (Some(cum), Some(sid)) => {
                let prev: Option<f64> = c
                    .query_row("SELECT cost_cum FROM usage WHERE session_id = ? AND cost_cum IS NOT NULL ORDER BY id DESC LIMIT 1", [sid], |r| r.get(0))
                    .optional()
                    .unwrap();
                // A session made by this server has no earlier cost it doesn't know.
                let own = r.session_new || c.query_row("SELECT EXISTS (SELECT 1 FROM usage WHERE session_id = ? AND session_new = 1)", [sid], |r| r.get::<_, bool>(0)).unwrap();
                match prev {
                    Some(p) if cum + 1e-9 < p => ("unknown_baseline", None), // went back: the session was restored or replaced
                    Some(p) => ("delta", Some((cum - p).max(0.0))),
                    None if own => ("exact", Some(cum)),
                    None => ("unknown_baseline", None),
                }
            }
            (Some(_), None) => ("unknown_baseline", None),
            _ => ("none", None),
        };
        let d = r.detail;
        let ctx = |first: bool| d.and_then(|d| if first { d.turns.first() } else { d.turns.last() }).map(|t| n(t.ctx));
        let tools: Option<String> = d.filter(|d| !d.tools.is_empty()).map(|d| json!(d.tools.iter().map(|(k, v)| (k, [v.0, v.1])).collect::<std::collections::BTreeMap<_, _>>()).to_string());
        let tx = c.transaction().unwrap();
        tx.execute(
            "INSERT INTO usage (bot_id, task_id, harness, model, input, output, cached, cost_usd, ms, created_at, msg_id, session_id, session_new, attempt, effort, end_reason,
               usage_status, cache_create, cost_cum, cost_run, cost_basis, model_used, turns, ctx_first, ctx_last, tool_results, tool_bytes, tools, compactions, system_chars, update_chars)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                r.bot_id, r.task_id, r.harness, r.model, n(r.tokens[0]), n(r.tokens[1]), n(r.tokens[2]), r.cost_usd, n(r.ms), now(), r.msg_id, r.session_id, r.session_new, r.attempt,
                r.effort, r.end, r.status, d.and_then(|d| d.cache_create).map(n), cum, cost_run, basis,
                d.filter(|d| !d.models.is_empty()).map(|d| d.models.join(",")), d.map(|d| d.turns.len() as i64), ctx(true), ctx(false),
                d.map(|d| d.tools.values().map(|v| v.0).sum::<u64>()).map(n), d.map(|d| d.tools.values().map(|v| v.1).sum::<u64>()).map(n), tools, d.map(|d| d.compactions), n(r.system_chars as u64), n(r.update_chars as u64)
            ],
        )
        .unwrap();
        if let (true, Some(d)) = (r.keep_turns, d) {
            let id = tx.last_insert_rowid();
            let mut s = tx.prepare("INSERT INTO usage_turn VALUES (?, ?, ?, ?, ?, ?, ?, ?)").unwrap();
            for (i, t) in d.turns.iter().enumerate() {
                s.execute(params![id, i as i64, n(t.ctx), n(t.create), n(t.read), n(t.output), n(t.tool_bytes), now()]).unwrap();
            }
        }
        tx.commit().unwrap();
    }

    /// Keeps a reading of a usage window unless it says what the last one did; either way it was seen at `seen_at` (ms).
    /// When is in kv, not a column: a version before it inserts rows without naming columns.
    pub fn add_rate_limit(&self, harness: &str, win: &str, utilization: f64, resets_at: i64, status: &str, seen_at: i64) {
        let c = self.c();
        let last: Option<(f64, i64, String)> = c
            .query_row("SELECT utilization, resets_at, status FROM rate_limit WHERE harness = ? AND win = ? ORDER BY rowid DESC LIMIT 1", params![harness, win], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()
            .unwrap();
        let key = format!("rate_seen:{harness}:{win}");
        if last.is_some_and(|(u, r, s)| r == resets_at && s == status && (u - utilization).abs() < 0.01) {
            c.execute("INSERT INTO kv (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = max(value, ?2)", params![key, seen_at]).unwrap();
            return;
        }
        c.execute("INSERT INTO rate_limit VALUES (?, ?, ?, ?, ?, ?)", params![seen_at, harness, win, utilization, resets_at, status]).unwrap();
        c.execute("INSERT INTO kv (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2", params![key, seen_at]).unwrap();
    }

    /// What the session has cost so far, if known: a run that goes on in it, or a copy of it, starts from there.
    pub fn session_cost(&self, session: &str) -> Option<f64> {
        let sql = "SELECT coalesce((SELECT cost_cum FROM usage WHERE session_id = ?1 AND cost_cum IS NOT NULL ORDER BY id DESC LIMIT 1),
            (SELECT 0.0 FROM usage WHERE session_id = ?1 AND session_new = 1 LIMIT 1))";
        self.c().query_row(sql, [session], |r| r.get(0)).unwrap()
    }

    /// What the session was last told, if known.
    pub fn prompt_seen(&self, session: &str) -> Option<Seen> {
        self.c()
            .query_row("SELECT hashes, time_ms FROM session_prompt WHERE session_id = ?", [session], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
            .optional()
            .unwrap()
            .and_then(|(h, time_ms)| Some(Seen { hashes: serde_json::from_str(&h).ok()?, time_ms }))
    }

    pub fn set_prompt_seen(&self, session: &str, s: &Seen) {
        self.c()
            .execute(
                "INSERT INTO session_prompt (session_id, hashes, time_ms, updated_at) VALUES (?, ?, ?, ?)
                 ON CONFLICT (session_id) DO UPDATE SET hashes = excluded.hashes, time_ms = excluded.time_ms, updated_at = excluded.updated_at",
                params![session, json!(s.hashes).to_string(), s.time_ms, now()],
            )
            .unwrap();
    }

    /// Forgets sessions not used since `before` (ms): one that comes back is sent what it may have missed, once.
    pub fn prune_prompt_seen(&self, before: i64) {
        self.c().execute("DELETE FROM session_prompt WHERE updated_at < ?", [before]).unwrap();
    }

    /// Keeps what a run does from `at` (ms) on. History only: a failed write must not stop the run.
    pub fn add_activity(&self, run: i64, bot: &str, does: &'static str, at: i64) {
        if let Err(e) = self.c().execute("INSERT INTO activity (run_id, bot_id, does, at) VALUES (?, ?, ?, ?)", params![run, bot, does, at]) {
            eprintln!("runner: the activity of run {run} wasn't kept: {e}");
        }
    }

    /// The words of the runs in `since`..`until` (ms), the last 20,000, oldest first, as [run, word, time]. A run that was already
    /// going at `since` also has the word it had then.
    pub fn activity(&self, since: i64, until: i64) -> rusqlite::Result<Vec<Value>> {
        let c = self.c();
        let mut s = c.prepare(
            "SELECT run_id, does, at FROM (SELECT run_id, does, at, 0 AS n FROM activity WHERE rowid IN (SELECT max(rowid) FROM activity WHERE at < ?1 AND at >= ?1 - 86400000 GROUP BY run_id)
               UNION ALL SELECT * FROM (SELECT run_id, does, at, rowid AS n FROM activity WHERE at >= ?1 AND at <= ?2 ORDER BY at DESC, n DESC LIMIT 20000))
             WHERE n > 0 OR does <> 'end' ORDER BY at, n",
        )?;
        s.query_map([since, until], |r| Ok(json!([r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?])))?.collect()
    }

    /// Also what was dismissed: the Office shows a failure for a day, its replay for a week. Not the one a Bot's chat still ends
    /// with (`last_message`): its mark would come back.
    pub fn prune_activity(&self, before: i64) {
        let c = self.c();
        c.execute("DELETE FROM activity WHERE at < ?", [before]).unwrap();
        let last = format!("SELECT max(id) FROM messages WHERE role != 'routine' AND {IN_CHAT} GROUP BY bot_id");
        c.execute(&format!("DELETE FROM dismissed WHERE at < ? AND run_id NOT IN (SELECT coalesce(reply_to, id) FROM messages WHERE id IN ({last}))"), [before]).unwrap();
    }

    /// When each job that was done ended, and each review that approved, but for small fixes too: oldest first.
    pub fn ended_well(&self) -> rusqlite::Result<(Vec<i64>, Vec<i64>)> {
        let c = self.c();
        let ends = |only: &str| -> rusqlite::Result<Vec<i64>> {
            c.prepare(&format!("SELECT finished_at FROM tasks WHERE status = 'done' AND finished_at IS NOT NULL {only} ORDER BY finished_at"))?.query_map([], |r| r.get(0))?.collect()
        };
        Ok((ends("")?, ends("AND review AND json_extract(verdict, '$.code') IN ('approved', 'minor')")?))
    }

    /// Takes these failed runs, as (Bot, run), out of the Office: all or none.
    pub fn dismiss_failed(&self, runs: &[(String, i64)], at: i64) -> rusqlite::Result<()> {
        let mut c = self.c();
        let tx = c.transaction()?;
        for (bot, run) in runs {
            tx.execute("INSERT INTO dismissed (bot_id, run_id, at) VALUES (?1, ?2, ?3) ON CONFLICT (bot_id, run_id) DO UPDATE SET at = max(at, ?3)", params![bot, run, at])?;
        }
        tx.commit()
    }

    /// Was the failure of this run at `at` (ms) dismissed?
    pub fn dismissed(&self, bot: &str, run: i64, at: i64) -> bool {
        self.c().query_row("SELECT EXISTS (SELECT 1 FROM dismissed WHERE bot_id = ? AND run_id = ? AND at >= ?)", params![bot, run, at], |r| r.get(0)).unwrap()
    }

    /// Drops the per-call rows older than `before` (ms). The run rows stay.
    pub fn prune_usage_turns(&self, before: i64) {
        self.c().execute("DELETE FROM rate_limit WHERE created_at < ?", [before]).unwrap();
        self.c().execute("DELETE FROM usage_turn WHERE created_at < ?", [before]).unwrap();
    }

    /// Totals per Bot and harness since `since` (ms), the biggest first. `project`: only the runs of this one, or with
    /// `none` those of no active project, so that with the active ones they make the total.
    pub fn usage(&self, since: i64, bot: Option<&str>, project: Option<&str>) -> Vec<Value> {
        let c = self.c();
        let project_of = crate::projects::OF_USAGE;
        let mut s = c
            .prepare(&format!(
                "SELECT json_object('botId', u.bot_id, 'botName', b.name, 'harness', u.harness, {TOTALS},
                   'ctxLast', (SELECT x.ctx_last FROM usage x WHERE x.bot_id = u.bot_id AND x.harness = u.harness AND x.ctx_last IS NOT NULL ORDER BY x.id DESC LIMIT 1)) FROM usage u LEFT JOIN bots b ON b.id = u.bot_id
                  WHERE u.created_at >= ?1 AND (?2 IS NULL OR u.bot_id = ?2) AND (?3 IS NULL OR CASE ?3 WHEN 'none'
                    THEN NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = {project_of} AND p.archived_at IS NULL) ELSE {project_of} IS ?3 END)
                  GROUP BY u.bot_id, u.harness
                  ORDER BY SUM(u.input) + SUM(u.output) DESC, u.bot_id, u.harness"
            ))
            .unwrap();
        s.query_map(params![since, bot, project], |r| r.get::<_, String>(0)).unwrap().filter_map(|j| serde_json::from_str(&j.ok()?).ok()).collect()
    }

    /// The chat runs (no tasks) that overlap `since`..`until` (ms), the last 1000, oldest first. A run's row is written when it ends.
    pub fn chat_runs(&self, since: i64, until: i64) -> rusqlite::Result<Vec<Value>> {
        let c = self.c();
        let mut s = c.prepare(
            "SELECT * FROM (SELECT u.id, u.bot_id, u.created_at - u.ms AS start, u.created_at, u.cost_run, m.thread_id, coalesce(u.end_reason IN ('error', 'timeout', 'lost_session'), 0) AS failed, u.msg_id,
               EXISTS (SELECT 1 FROM dismissed d WHERE d.bot_id = u.bot_id AND d.run_id = u.msg_id AND d.at >= u.created_at) AS dismissed
               FROM usage u LEFT JOIN messages m ON m.id = u.msg_id
               WHERE u.task_id IS NULL AND u.created_at >= ?1 AND u.created_at - u.ms <= ?2 ORDER BY u.id DESC LIMIT 1000) ORDER BY id",
        )?;
        s.query_map([since, until], |r| {
            Ok(json!({ "bot": r.get::<_, String>(1)?, "run": r.get::<_, Option<i64>>(7)?, "from": r.get::<_, i64>(2)?, "to": r.get::<_, i64>(3)?, "costUsd": r.get::<_, Option<f64>>(4)?,
                "thread": r.get::<_, Option<i64>>(5)?, "failed": r.get::<_, bool>(6)?, "dismissed": r.get::<_, bool>(8)? }))
        })?
        .collect()
    }

    /// The cards shown to the user before `until` (ms) and not over by `since`, the last 1000, oldest first. One still open
    /// at `at` has no end; one with none saved (from before `answeredAt`, or closed by writing) ends with what the user wrote after it.
    pub fn day_cards(&self, since: i64, until: i64, at: i64) -> rusqlite::Result<Vec<Value>> {
        let c = self.c();
        let mut s = c.prepare(&format!(
            "WITH card AS (SELECT m.*, coalesce(json_extract(m.question, '$.answeredAt'), json_extract(m.question, '$.expiredAt')) AS over, {OPEN_CARD} AS open
               FROM messages m WHERE m.role = 'bot' AND m.question IS NOT NULL AND m.created_at <= ?3),
             done AS (SELECT *, CASE WHEN over IS NULL AND NOT open THEN coalesce((SELECT u.created_at FROM messages u WHERE u.bot_id = card.bot_id AND u.role = 'user' AND u.id > card.id
                 AND (u.thread_id = card.thread_id OR card.id <= coalesce((SELECT value FROM kv WHERE key = 'threads_since'), 0) OR (u.reply_to IS NULL AND u.id IN (SELECT message_id FROM telegram_in))) ORDER BY u.id LIMIT 1),
                 created_at) END AS closed FROM card)
             SELECT * FROM (SELECT id, bot_id, question, created_at, thread_id, closed FROM done WHERE coalesce(over, closed, ?2) >= ?2 AND {IN_CHAT} ORDER BY id DESC LIMIT 1000) ORDER BY id"
        ))?;
        s.query_map([at, since, until], |r| {
            let (id, q): (i64, String) = (r.get(0)?, r.get(2)?);
            let q: Value = serde_json::from_str(&q).unwrap_or_default();
            let kind = if q["approval"] == true { "approval" } else if q["handoff"] == true { "handoff" } else { "question" };
            let mut v = json!({ "id": id, "bot": r.get::<_, String>(1)?, "kind": kind, "title": q["title"], "at": r.get::<_, i64>(3)?, "thread": r.get::<_, Option<i64>>(4)?,
                "answer": q["picked"].as_u64().map(|k| &q["options"][k as usize]) });
            for (k, x) in [("answeredAt", &q["answeredAt"]), ("expiredAt", &q["expiredAt"]), ("closedAt", &json!(r.get::<_, Option<i64>>(5)?))] {
                if !x.is_null() {
                    v[k] = x.clone();
                }
            }
            Ok(v)
        })?
        .collect()
    }

    /// A task's totals over all its runs, or None before its first run.
    pub fn task_usage(&self, id: i64) -> Option<Value> {
        let sql = format!("SELECT json_object({TOTALS}) FROM usage u WHERE u.task_id = ?");
        let v: Value = serde_json::from_str(&self.c().query_row(&sql, [id], |r| r.get::<_, String>(0)).unwrap()).unwrap();
        (v["runs"] != 0).then_some(v)
    }

    /// What happened in a Bot since `since` (ms): its finished tasks, expired approvals, errors,
    /// new chat messages, and cost. None when there is nothing to tell.
    pub fn away(&self, bot: &str, since: i64) -> Option<Value> {
        let c = self.c();
        let one = |sql: &str| c.query_row(sql, params![bot, since], |r| r.get::<_, i64>(0)).unwrap();
        let ended = "FROM tasks WHERE bot_id = ?1 AND finished_at >= ?2";
        let count = |st: &str| one(&format!("SELECT COUNT(*) {ended} AND status IN ({st})"));
        let (done, failed, cancelled) = (count("'done'"), count("'failed', 'interrupted'"), count("'cancelled'"));
        let expired = one("SELECT COUNT(*) FROM messages WHERE bot_id = ?1 AND coalesce(json_extract(question, '$.approval'), 0)
            AND coalesce(json_extract(question, '$.expired'), 0) AND coalesce(json_extract(question, '$.expiredAt'), created_at) >= ?2");
        let errors = one("SELECT COUNT(*) FROM messages WHERE bot_id = ?1 AND role = 'bot' AND error = 1 AND created_at >= ?2");
        let new = one(&format!("SELECT COUNT(*) FROM messages WHERE bot_id = ?1 AND role = 'bot' AND {IN_CHAT} AND created_at >= ?2"));
        let cost: Option<f64> = c.query_row("SELECT SUM(cost_run) FROM usage WHERE bot_id = ?1 AND created_at >= ?2", params![bot, since], |r| r.get(0)).unwrap();
        if done + failed + cancelled + expired + errors + new == 0 && cost.unwrap_or(0.0) == 0.0 {
            return None;
        }
        let mut s = c.prepare(&format!("SELECT json_object('id', id, 'title', title, 'status', status) {ended} ORDER BY finished_at DESC, id DESC LIMIT 5")).unwrap();
        let items: Vec<Value> = s.query_map(params![bot, since], |r| r.get::<_, String>(0)).unwrap().filter_map(|j| serde_json::from_str(&j.ok()?).ok()).collect();
        Some(serde_json::json!({
            "since": since,
            "tasks": { "done": done, "failed": failed, "cancelled": cancelled, "items": items },
            "approvalsExpired": expired, "errors": errors, "newMessages": new, "costUsd": cost,
        }))
    }

    /// A Bot's daily budget over the line, once a day: `(spent, budget)` in USD the first time its cost
    /// since `midnight` reaches its budget on `today` (YYYYMMDD), and marks the day as told. Under one lock.
    pub fn budget_due(&self, bot: &str, midnight: i64, today: i64) -> Option<(f64, f64)> {
        let c = self.c();
        let get = |k: String| c.query_row("SELECT value FROM kv WHERE key = ?", [k], |r| r.get::<_, i64>(0)).optional().unwrap();
        let budget = get(format!("budget:{bot}"))? as f64 / 100.0;
        if get(format!("budget_sent:{bot}")) == Some(today) {
            return None;
        }
        let spent: f64 = c.query_row("SELECT coalesce(SUM(cost_run), 0) FROM usage WHERE bot_id = ? AND created_at >= ?", params![bot, midnight], |r| r.get(0)).unwrap();
        if spent < budget {
            return None;
        }
        c.execute("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params![format!("budget_sent:{bot}"), today]).unwrap();
        Some((spent, budget))
    }

    // Telegram

    pub fn kv(&self, key: &str) -> Option<i64> {
        kv_in(&self.c(), key).unwrap()
    }

    pub fn set_kv(&self, key: &str, value: i64) {
        self.c().execute("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params![key, value]).unwrap();
    }

    pub fn del_kv(&self, key: &str) {
        self.c().execute("DELETE FROM kv WHERE key = ?", [key]).unwrap();
    }

    // Login sessions

    pub fn add_session(&self, key: &str, now: i64, expires_at: i64) {
        self.c().execute("INSERT INTO sessions (key, created_at, used_at, expires_at) VALUES (?, ?, ?, ?)", params![key, now, now, expires_at]).unwrap();
    }

    /// (created, last used, expires) in ms.
    pub fn session(&self, key: &str) -> Option<(i64, i64, i64)> {
        self.c().query_row("SELECT created_at, used_at, expires_at FROM sessions WHERE key = ?", [key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional().unwrap()
    }

    pub fn touch_session(&self, key: &str, now: i64) {
        self.c().execute("UPDATE sessions SET used_at = ? WHERE key = ?", params![now, key]).unwrap();
    }

    pub fn delete_session(&self, key: &str) {
        self.c().execute("DELETE FROM sessions WHERE key = ?", [key]).unwrap();
    }

    /// Adds or updates the subscription of `endpoint`, tied to `session`. Err(true): already `max` other rows.
    pub fn put_push_sub(&self, endpoint: &str, p256dh: &str, auth: &str, session: Option<&str>, origin: &str, max: i64) -> Result<(), bool> {
        let mut c = self.c();
        let t = c.transaction().map_err(|_| false)?;
        let others: i64 = t.query_row("SELECT count(*) FROM push_subs WHERE endpoint != ?", [endpoint], |r| r.get(0)).map_err(|_| false)?;
        if others >= max {
            return Err(true);
        }
        // A session that ended meanwhile fails the foreign key: nothing is saved.
        t.execute(
            "INSERT INTO push_subs (endpoint, p256dh, auth, session_key, origin, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(endpoint) DO UPDATE SET p256dh = ?2, auth = ?3, session_key = ?4, origin = ?5, fails = 0",
            params![endpoint, p256dh, auth, session, origin, now()],
        )
        .map_err(|_| false)?;
        t.commit().map_err(|_| false)
    }

    pub fn delete_push_sub(&self, endpoint: &str) {
        self.c().execute("DELETE FROM push_subs WHERE endpoint = ?", [endpoint]).unwrap();
    }

    /// All subscriptions, or with `only` those of this session (`Some(None)`: the ones without a session).
    pub fn push_subs(&self, only: Option<Option<&str>>) -> Vec<PushSub> {
        let c = self.c();
        let mut s = c.prepare("SELECT id, endpoint, p256dh, auth, origin FROM push_subs WHERE ?1 OR session_key IS ?2 ORDER BY id").unwrap();
        let row = |r: &Row| Ok(PushSub { id: r.get(0)?, endpoint: r.get(1)?, p256dh: r.get(2)?, auth: r.get(3)?, origin: r.get(4)? });
        s.query_map(params![only.is_none(), only.flatten()], row).unwrap().filter_map(Result::ok).collect()
    }

    /// After a push: delivered (fails back to 0), gone (row removed), or failed (counted; removed at `max`).
    pub fn push_outcome(&self, id: i64, outcome: Delivery, max: i64) {
        let c = self.c();
        match outcome {
            Delivery::Ok => c.execute("UPDATE push_subs SET last_ok = ?2, fails = 0 WHERE id = ?1", params![id, now()]),
            Delivery::Gone => c.execute("DELETE FROM push_subs WHERE id = ?", [id]),
            Delivery::Failed => c
                .execute("UPDATE push_subs SET fails = fails + 1 WHERE id = ?", [id])
                .and_then(|_| c.execute("DELETE FROM push_subs WHERE id = ?1 AND fails >= ?2", params![id, max])),
            Delivery::Skipped => Ok(0),
        }
        .unwrap();
    }

    /// Removes the sessions that are over: past their end, or older or idle longer than the limits (ms) now in force.
    pub fn prune_sessions(&self, now: i64, max_age: i64, max_idle: i64) -> usize {
        self.c()
            .execute("DELETE FROM sessions WHERE expires_at <= ?1 OR created_at <= ?1 - ?2 OR used_at <= ?1 - ?3", params![now, max_age, max_idle])
            .unwrap()
    }

    /// Saves settings as `set:<key>`, all or none; None removes the saved value.
    pub fn set_settings(&self, list: &[(&str, Option<i64>)]) -> rusqlite::Result<()> {
        let mut c = self.c();
        let tx = c.transaction()?;
        for (key, value) in list {
            let key = format!("set:{key}");
            match value {
                Some(v) => tx.execute("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params![key, v])?,
                None => tx.execute("DELETE FROM kv WHERE key = ?", [key])?,
            };
        }
        tx.commit()
    }

    /// Takes the bridge's offset and last delivered message, once, together.
    pub fn tg_import(&self, offset: Option<i64>, last_mid: i64) {
        let mut c = self.c();
        let t = c.transaction().unwrap();
        t.execute("INSERT INTO kv (key, value) VALUES ('tg_import_mid', ?)", [last_mid]).unwrap();
        if let Some(o) = offset {
            t.execute("INSERT INTO kv (key, value) VALUES ('tg_offset', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [o]).unwrap();
        }
        t.commit().unwrap();
    }

    /// Records a batch of updates, each once, with the offset that follows it.
    pub fn tg_store(&self, updates: &[(i64, String)], offset: i64) -> rusqlite::Result<()> {
        let mut c = self.c();
        let t = c.transaction()?;
        for (id, body) in updates {
            t.execute("INSERT OR IGNORE INTO telegram_in (update_id, body) VALUES (?, ?)", params![id, body])?;
        }
        t.execute("INSERT INTO kv (key, value) VALUES ('tg_offset', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [offset])?;
        t.commit()
    }

    /// Updates not handled yet, oldest first.
    pub fn tg_todo(&self) -> Vec<(i64, Value)> {
        let c = self.c();
        let mut s = c.prepare("SELECT update_id, body FROM telegram_in WHERE done = 0 ORDER BY update_id").unwrap();
        s.query_map([], |r| Ok((r.get(0)?, r.get::<_, String>(1)?))).unwrap().filter_map(Result::ok).map(|(i, b)| (i, serde_json::from_str(&b).unwrap_or_default())).collect()
    }

    /// Handles an update once: in one transaction marks it done, saves the user's message, if any,
    /// and queues the replies. None if it was handled already.
    pub fn tg_deliver(&self, update: i64, msg: Option<(&str, &str)>, replies: &[(Vec<String>, Option<String>)]) -> Option<Option<Message>> {
        let mut c = self.c();
        let t = c.transaction().unwrap();
        if t.execute("UPDATE telegram_in SET done = 1 WHERE update_id = ? AND done = 0", [update]).unwrap() == 0 {
            return None;
        }
        let msg = msg.map(|(bot, text)| {
            // A reply to a message of this Bot goes on in its thread.
            let sql = "SELECT m.id FROM telegram_in i JOIN telegram_out o ON o.mid = json_extract(i.body, '$.message.reply_to_message.message_id')
                JOIN messages m ON m.id = o.source WHERE i.update_id = ? AND m.bot_id = ? ORDER BY o.id DESC LIMIT 1";
            let reply_to: Option<i64> = t.query_row(sql, params![update, bot], |r| r.get(0)).optional().unwrap();
            let thread = thread_of(&t, reply_to).unwrap();
            let m = insert_message(&t, &New { bot, role: "user", text, status: Some("queued"), reply_to, thread, ..Default::default() }).unwrap();
            t.execute("UPDATE telegram_in SET message_id = ? WHERE update_id = ?", params![m.id, update]).unwrap();
            m
        });
        for (parts, markup) in replies {
            tg_queue(&t, None, parts, markup.as_deref()).unwrap();
        }
        t.commit().unwrap();
        Some(msg)
    }

    /// The message `id` is the user's, from this update: what follows from it goes back to Telegram.
    pub fn tg_came(&self, update: i64, id: i64) {
        self.c().execute("UPDATE telegram_in SET message_id = ? WHERE update_id = ?", params![id, update]).unwrap();
    }

    /// The Bot's message that Telegram's message `mid` shows. The newest: with another bot's token, ids start again from 1.
    pub fn tg_replied(&self, mid: i64) -> Option<Message> {
        let c = self.c();
        let id = c.query_row("SELECT source FROM telegram_out WHERE mid = ? AND source IS NOT NULL ORDER BY id DESC LIMIT 1", [mid], |r| r.get(0)).optional().unwrap()?;
        get_message(&c, id).ok()
    }

    /// Did this message come from Telegram?
    pub fn came_from_telegram(&self, id: i64) -> bool {
        self.c().query_row("SELECT 1 FROM telegram_in WHERE message_id = ?", [id], |_| Ok(())).is_ok()
    }

    /// Queues the parts of a bubble for Telegram, then the files it sends, once, and moves the cursor past it.
    pub fn tg_queue(&self, source: i64, parts: &[String], markup: Option<&str>, files: &[String]) {
        let mut c = self.c();
        let t = c.transaction().unwrap();
        tg_queue(&t, Some(source), parts, markup).unwrap();
        for (i, f) in files.iter().enumerate() {
            let part = (parts.len() + i) as i64;
            t.execute("INSERT OR IGNORE INTO telegram_out (source, part, text, file) VALUES (?, ?, '', ?)", params![source, part, f]).unwrap();
        }
        t.execute("INSERT INTO kv (key, value) VALUES ('tg_cursor', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [source]).unwrap();
        t.commit().unwrap();
    }

    /// Queues a notice of botd's own, not a bubble: no source, and the cursor stays.
    pub fn tg_notice(&self, parts: &[String]) {
        tg_queue(&self.c(), None, parts, None).unwrap();
    }

    /// The next part to send: id, text, buttons, and whether the text is HTML.
    pub fn tg_next(&self) -> Option<(i64, String, Option<String>, bool)> {
        let sql = "SELECT id, text, markup, html FROM telegram_out WHERE state = 'pending' ORDER BY id LIMIT 1";
        self.c().query_row(sql, [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).optional().unwrap()
    }

    /// The file a part sends, and the Bot that sends it; None for a text part.
    pub fn tg_file(&self, id: i64) -> Option<(String, String)> {
        let sql = "SELECT o.file, m.bot_id FROM telegram_out o JOIN messages m ON m.id = o.source WHERE o.id = ? AND o.file IS NOT NULL";
        self.c().query_row(sql, [id], |r| Ok((r.get(0)?, r.get(1)?))).optional().unwrap()
    }

    /// The Telegram message that part `id` answers, if it's an answer's first part and could be taken for another's: the user
    /// wrote again after that message, or an earlier one still waits for its answer.
    pub fn tg_answers(&self, id: i64) -> Option<i64> {
        let c = self.c();
        let origin = c.query_row("SELECT m.reply_to FROM telegram_out o JOIN messages m ON m.id = o.source WHERE o.id = ? AND o.part = 0", [id], |r| r.get(0)).optional().unwrap_or_default().flatten();
        // The request itself, also for a task's result. Never the thread: it may have been opened days ago.
        let sql = "SELECT json_extract(i.body, '$.message.message_id') FROM telegram_in i WHERE i.message_id = ?
            AND EXISTS (SELECT 1 FROM telegram_in l JOIN messages x ON x.id = l.message_id WHERE x.id > i.message_id OR (x.id < i.message_id AND x.status IN ('queued', 'running')))";
        c.query_row(sql, [root(&c, origin)?], |r| r.get(0)).optional().unwrap_or_default().flatten()
    }

    /// Telegram couldn't parse the part's HTML: from now on it is this plain text.
    pub fn tg_plain(&self, id: i64, text: &str) {
        self.c().execute("UPDATE telegram_out SET text = ?, html = 0 WHERE id = ?", params![text, id]).unwrap();
    }

    /// "sending", "sent", "uncertain" (may have arrived: check by hand), "failed" (refused), or back to "pending".
    pub fn tg_set(&self, id: i64, state: &str) {
        self.c().execute("UPDATE telegram_out SET state = ? WHERE id = ?", params![state, id]).unwrap();
    }

    /// Part `id` arrived, as Telegram's message `mid`.
    pub fn tg_sent(&self, id: i64, mid: i64) {
        self.c().execute("UPDATE telegram_out SET state = 'sent', mid = ? WHERE id = ?", params![mid, id]).unwrap();
    }

    /// Did every part before `id` of the same message arrive? They were queued together, so their ids are the ones just before it.
    pub fn tg_whole(&self, id: i64) -> bool {
        let sql = "SELECT o.part = (SELECT count(*) FROM telegram_out p WHERE p.id BETWEEN o.id - o.part AND o.id - 1 AND p.state = 'sent') FROM telegram_out o WHERE o.id = ?";
        self.c().query_row(sql, [id], |r| r.get(0)).unwrap()
    }

    /// Takes the buttons off part `id` and queues `notice` in their place, once. A part without buttons: nothing.
    pub fn tg_no_buttons(&self, id: i64, notice: &[String]) {
        let mut c = self.c();
        let t = c.transaction().unwrap();
        if t.execute("UPDATE telegram_out SET markup = NULL WHERE id = ? AND markup IS NOT NULL", [id]).unwrap() > 0 {
            tg_queue(&t, None, notice, None).unwrap();
        }
        t.commit().unwrap();
    }

    /// At start: a part being sent when botd stopped may have arrived. Never sent again; if it had buttons, `notice` is queued.
    pub fn tg_unsure(&self, notice: &[String]) -> usize {
        let mut c = self.c();
        let t = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).unwrap(); // it reads first: a deferred one fails at once if another connection is writing
        if t.query_row("SELECT EXISTS (SELECT 1 FROM telegram_out WHERE state = 'sending' AND markup IS NOT NULL)", [], |r| r.get(0)).unwrap() {
            tg_queue(&t, None, notice, None).unwrap();
        }
        let n = t.execute("UPDATE telegram_out SET state = 'uncertain' WHERE state = 'sending'", []).unwrap();
        t.commit().unwrap();
        n
    }

    pub fn pending(&self) -> Vec<Message> {
        let c = self.c();
        let mut s = c.prepare("SELECT * FROM messages WHERE status IN ('queued', 'running') ORDER BY id").unwrap();
        s.query_map([], message_row).unwrap().filter_map(Result::ok).collect()
    }

    // Routines

    pub fn routines(&self, bot_id: Option<&str>) -> Vec<Routine> {
        let c = self.c();
        let mut s = c
            .prepare("SELECT * FROM routines WHERE ?1 IS NULL OR bot_id = ?1 ORDER BY created_at")
            .unwrap();
        s.query_map([bot_id], routine_row).unwrap().filter_map(Result::ok).collect()
    }

    pub fn routine(&self, id: &str) -> Option<Routine> {
        self.c().query_row("SELECT * FROM routines WHERE id = ?", [id], routine_row).optional().ok().flatten()
    }

    pub fn add_routine(&self, r: &Routine) -> rusqlite::Result<()> {
        let c = self.c();
        let t = c.unchecked_transaction()?;
        t.execute("INSERT INTO routines (id, bot_id, name, cron, instruction, created_at) VALUES (?, ?, '', '', '', ?)", params![r.id, r.bot_id, r.created_at])?;
        save_routine(&t, r)?;
        t.commit()
    }

    /// Changes a routine to what `f` makes of it, read and written in one step: one that started meanwhile, or that the
    /// user changed, isn't put back as it was. None: it's gone. An error of `f` changes nothing.
    pub fn edit_routine<E>(&self, id: &str, f: impl FnOnce(&Routine) -> Result<Routine, E>) -> Option<Result<Routine, E>> {
        let c = self.c();
        let cur = c.query_row("SELECT * FROM routines WHERE id = ?", [id], routine_row).optional().unwrap()?;
        Some(f(&cur).inspect(|new| save_routine(&c, new).unwrap()))
    }

    #[cfg(test)]
    pub fn test_routine(&self, bot_id: &str, name: &str, cron: &str, instruction: &str, condition: &str) -> Routine {
        let r = Routine { name: name.into(), cron: cron.into(), instruction: instruction.into(), condition: condition.into(), ..Routine::new(bot_id) };
        self.add_routine(&r).unwrap();
        r
    }

    #[cfg(test)]
    pub fn set_catch_up(&self, id: &str, on: bool) {
        self.c().execute("UPDATE routines SET catch_up = ? WHERE id = ?", params![on, id]).unwrap();
    }

    pub fn routine_on(&self, id: &str, on: bool) {
        self.c().execute("UPDATE routines SET enabled = ? WHERE id = ?", params![on, id]).unwrap();
    }

    /// The routine a run's message is of.
    pub fn routine_of(&self, message: i64) -> Option<Routine> {
        let q = "SELECT * FROM routines WHERE id = (SELECT routine_id FROM routine_runs WHERE message_id = ? LIMIT 1)";
        self.c().query_row(q, [message], routine_row).optional().ok().flatten()
    }

    /// Takes the message of a routine's run that had nothing to say out of the chat, and from what the conversation is told
    /// next. False: it stays, since something hangs on it: a card, a task, a note of the user.
    pub fn silence(&self, id: i64) -> bool {
        let c = self.c();
        let q = "UPDATE messages SET status = 'silent' WHERE id = ?1 AND role = 'routine' AND NOT EXISTS (SELECT 1 FROM messages o WHERE o.id != ?1 AND (o.thread_id = ?1 OR o.reply_to = ?1))
            AND NOT EXISTS (SELECT 1 FROM tasks WHERE origin_id = ?1) AND NOT EXISTS (SELECT 1 FROM notes WHERE run_id = ?1)";
        let gone = c.execute(q, [id]).unwrap() > 0;
        if gone {
            c.execute("DELETE FROM kv WHERE key = 'aside:' || ?", [id]).unwrap();
        }
        gone
    }

    pub fn routine_ran(&self, id: &str, at: i64) {
        self.c().execute("UPDATE routines SET last_run_at = ? WHERE id = ?", params![at, id]).unwrap();
    }

    pub fn delete_routine(&self, id: &str) {
        self.c().execute("DELETE FROM routines WHERE id = ?", [id]).unwrap();
    }

    /// A scheduled run: its message and its line in the history, together. For a skipped one, whoever comes first takes it:
    /// the routine and its last line are read again here, not from the caller's copy. None: there was nothing to run.
    /// `at` is noted as its last run and `answer`, one that needs no harness, is given in the same step: stopped halfway, it
    /// would count as run without having been.
    pub fn start_run(&self, r: &Routine, text: &str, status: &str, answer: Option<&str>, start: Start, at: Option<i64>) -> Option<(Message, Option<Message>)> {
        let mut c = self.c();
        let t = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).unwrap();
        // One that has spent its only time is off, and can still be run by hand.
        let waits = "SELECT 1 FROM routines WHERE id = ?1 AND (enabled OR (?2 AND once_at IS NOT NULL)) AND (catch_up OR ?2)
            AND (SELECT origin FROM routine_runs WHERE routine_id = ?1 ORDER BY id DESC LIMIT 1) = 'skipped'";
        if start != Start::Due && !t.prepare(waits).unwrap().exists(params![r.id, start == Start::RunNow]).unwrap() {
            return None;
        }
        // Off in the step that starts it: stopped anywhere after, it doesn't start again. "Run now" takes a run of before, not the next.
        let spend = "UPDATE routines SET enabled = 0 WHERE id = ? AND enabled AND once_at IS ?";
        if start == Start::Due && r.once && t.execute(spend, params![r.id, r.once_at]).unwrap() == 0 {
            return None;
        }
        let msg = insert_message(&t, &New { bot: &r.bot_id, role: "routine", text, status: Some(status), ..Default::default() }).unwrap();
        t.execute("INSERT INTO routine_runs (routine_id, origin, message_id, at) VALUES (?, 'cron', ?, ?)", params![r.id, msg.id, now()]).unwrap();
        if let Some(at) = at {
            t.execute("UPDATE routines SET last_run_at = ? WHERE id = ?", params![at, r.id]).unwrap();
        }
        let answer = answer.map(|a| add_bubble(&t, &r.bot_id, Some(msg.id), a, None, false).unwrap());
        t.commit().unwrap();
        Some((msg, answer))
    }

    /// The runs (routine, time in ms) that came while the server was off, and up to which minute that has been looked at:
    /// together, so none is noted twice.
    pub fn skip_runs(&self, missed: &[(&str, i64)], minute: i64) {
        let mut c = self.c();
        let t = c.transaction().unwrap();
        for (routine, at) in missed {
            t.execute("INSERT INTO routine_runs (routine_id, origin, at) VALUES (?, 'skipped', ?)", params![routine, at]).unwrap();
        }
        t.execute("INSERT INTO kv (key, value) VALUES ('cron_minute', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [minute]).unwrap();
        t.commit().unwrap();
    }

    /// The only time of a routine passed with the server off, too long ago to run by itself: off, with the run noted as skipped,
    /// together. Not if it ran under a version that knows only its cron.
    pub fn skip_once(&self, r: &Routine) {
        let mut c = self.c();
        let t = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).unwrap();
        let off = t.execute("UPDATE routines SET enabled = 0 WHERE id = ? AND enabled AND once_at IS ?", params![r.id, r.once_at]).unwrap() > 0;
        if off && r.last_run_at < r.once_at {
            t.execute("INSERT INTO routine_runs (routine_id, origin, at) VALUES (?, 'skipped', ?)", params![r.id, r.once_at]).unwrap();
        }
        t.commit().unwrap();
    }

    pub fn routine_busy(&self, id: &str) -> bool {
        routine_busy(&self.c(), id).unwrap()
    }

    /// How the command of `r` went, at `at` (ms), and what follows, in one transaction. The routine is read again: paused, or
    /// with another command or condition, or with a run of its own meanwhile, this counts for nothing.
    pub fn checked(&self, r: &Routine, out: Result<&str, &str>, at: i64) -> Checked {
        let mut c = self.c();
        let t = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).unwrap();
        let cur = t.query_row("SELECT * FROM routines WHERE id = ?", [&r.id], routine_row).optional().unwrap();
        let same = |x: &Routine| x.enabled && x.condition == "check" && x.check_cmd == r.check_cmd;
        let Some(cur) = cur.filter(same).filter(|x| !routine_busy(&t, &x.id).unwrap()) else { return Checked::Nothing };
        let text = format!("{}: {}", cur.name, cur.instruction);
        let line = |status| insert_message(&t, &New { bot: &cur.bot_id, role: "routine", text: &text, status: Some(status), ..Default::default() }).unwrap();
        let done = match out {
            Err(why) => {
                t.execute("UPDATE routines SET check_error = ? WHERE id = ?", params![why, r.id]).unwrap();
                match &cur.check_error {
                    Some(old) if old == why => return Checked::Nothing,
                    Some(_) => Checked::Noted, // the chat knows already
                    None => {
                        let msg = line("done");
                        t.execute("INSERT INTO routine_runs (routine_id, origin, message_id, at) VALUES (?, 'check', ?, ?)", params![r.id, msg.id, now()]).unwrap();
                        let said = match why.split_once('\n') {
                            Some((why, err)) => format!("The check of this routine doesn't work, so it isn't watching. {why}\n```\n{err}\n```"),
                            None => format!("The check of this routine doesn't work, so it isn't watching. {why}."),
                        };
                        let bubble = add_bubble(&t, &cur.bot_id, Some(msg.id), &said, None, true).unwrap();
                        Checked::Failed(Box::new(msg), Box::new(bubble))
                    }
                }
            }
            Ok(out) => {
                let hash = token_hash(out);
                if cur.check_hash.as_ref() == Some(&hash) && cur.check_error.is_none() {
                    return Checked::Nothing;
                }
                t.execute("UPDATE routines SET check_hash = ?, check_error = NULL WHERE id = ?", params![hash, r.id]).unwrap();
                if out.is_empty() || cur.check_hash.is_none() || cur.check_hash == Some(hash) {
                    Checked::Noted
                } else {
                    let msg = line("queued");
                    t.execute("INSERT INTO routine_runs (routine_id, origin, message_id, bytes, payload, at) VALUES (?, 'check', ?, ?, ?, ?)", params![r.id, msg.id, out.len() as i64, out, now()]).unwrap();
                    drop_payloads(&t, &r.id, None).unwrap();
                    t.execute("UPDATE routines SET last_run_at = ?, enabled = enabled AND NOT once WHERE id = ?", params![at, r.id]).unwrap();
                    Checked::Changed(Box::new(msg))
                }
            }
        };
        t.commit().unwrap();
        done
    }

    /// A webhook or test run, decided in one transaction: a repeated delivery id gives the first run, then the
    /// hourly limit of the webhook, the runs of the routine still waiting, and the routine read again.
    pub fn accept_run(&self, routine: &str, webhook: Option<&str>, r: &NewRun) -> rusqlite::Result<Accept> {
        let mut c = self.c();
        let t = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if let (Some(w), Some(d)) = (webhook, r.delivery) {
            let first = "SELECT id FROM routine_runs WHERE webhook_id = ? AND delivery = ?";
            if let Some(id) = t.query_row(first, params![w, d], |r| r.get(0)).optional()? {
                return Ok(Accept::Duplicate(id));
            }
        }
        let now = now();
        if let Some(w) = webhook {
            let (n, oldest): (i64, Option<i64>) = t.query_row(
                "SELECT count(*), min(at) FROM routine_runs WHERE webhook_id = ? AND at > ?",
                params![w, now - HOUR],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            if n >= HOOK_RUNS_PER_HOUR {
                return Ok(Accept::Hourly((oldest.unwrap_or(now) + HOUR - now + 999) / 1000));
            }
        }
        let waiting: i64 = t.query_row(
            "SELECT count(*) FROM routine_runs r JOIN messages m ON m.id = r.message_id WHERE r.routine_id = ? AND m.status = 'queued'",
            [routine],
            |r| r.get(0),
        )?;
        if waiting >= RUNS_WAITING {
            return Ok(Accept::Waiting);
        }
        let row = "SELECT bot_id, name || ': ' || instruction, enabled FROM routines WHERE id = ?";
        let Some((bot, text, true)) = t.query_row(row, [routine], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, bool>(2)?))).optional()? else {
            return Ok(Accept::Paused);
        };
        let msg = insert_message(&t, &New { bot: &bot, role: "routine", text: &text, status: Some("queued"), ..Default::default() })?;
        t.execute(
            "INSERT INTO routine_runs (routine_id, webhook_id, origin, message_id, delivery, signed, bytes, content_type, event, payload, at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![routine, webhook, if webhook.is_some() { "webhook" } else { "test" }, msg.id, r.delivery, r.signed, r.payload.len() as i64, r.content_type, r.event, Some(r.payload).filter(|p| !p.is_empty()), now],
        )?;
        let run = t.last_insert_rowid();
        if webhook.is_some() {
            t.execute("UPDATE routines SET enabled = 0 WHERE id = ? AND once", [routine])?;
        }
        drop_payloads(&t, routine, webhook)?;
        t.commit()?;
        Ok(Accept::Queued(run, Box::new(msg)))
    }

    /// The webhook or test run behind a routine's message: what the Bot's prompt needs.
    pub fn run_for_message(&self, message: i64) -> Option<RunInfo> {
        let q = "SELECT r.origin, coalesce(w.label, ''), r.payload, r.bytes, r.content_type, r.event, r.signed FROM routine_runs r
                 LEFT JOIN webhooks w ON w.id = r.webhook_id WHERE r.message_id = ? AND r.origin != 'cron'";
        let row = |r: &Row| Ok(RunInfo { origin: r.get(0)?, label: r.get(1)?, payload: r.get(2)?, bytes: r.get(3)?, content_type: r.get(4)?, event: r.get(5)?, signed: r.get(6)? });
        self.c().query_row(q, [message], row).optional().ok().flatten()
    }

    /// A routine's last runs, newest first, never their payload. A chat message ends "done" however its run went: how it
    /// went is in the usage, or, for a run that never got to have any, in its last bubble. "unknown": nothing tells.
    pub fn routine_runs(&self, routine: &str, limit: i64) -> Vec<Value> {
        let c = self.c();
        let q = "SELECT r.id, r.origin, r.webhook_id, CASE WHEN r.origin = 'skipped' THEN 'skipped' WHEN m.status = 'done' THEN coalesce(
                    (SELECT CASE WHEN end_reason = 'done' THEN 'done' WHEN end_reason IN ('stopped', 'note') THEN 'stopped' WHEN end_reason = 'shutdown' THEN 'interrupted' ELSE 'failed' END
                       FROM usage WHERE msg_id = m.id AND end_reason IS NOT NULL ORDER BY id DESC LIMIT 1),
                    (SELECT CASE WHEN NOT error THEN 'done' WHEN text = 'Stopped.' THEN 'stopped' ELSE 'failed' END
                       FROM messages WHERE bot_id = m.bot_id AND id > m.id AND reply_to = m.id AND role = 'bot' ORDER BY id DESC LIMIT 1),
                    'unknown') ELSE coalesce(m.status, 'gone') END, r.at, r.bytes, r.signed, r.delivery
                 FROM routine_runs r LEFT JOIN messages m ON m.id = r.message_id WHERE r.routine_id = ? ORDER BY r.id DESC LIMIT ?";
        let mut s = c.prepare(q).unwrap();
        let row = |r: &Row| {
            Ok(json!({ "id": r.get::<_, i64>(0)?, "origin": r.get::<_, String>(1)?, "webhookId": r.get::<_, Option<String>>(2)?, "status": r.get::<_, String>(3)?,
                "at": r.get::<_, i64>(4)?, "bytes": r.get::<_, i64>(5)?, "signed": r.get::<_, bool>(6)?, "delivery": r.get::<_, Option<String>>(7)? }))
        };
        s.query_map(params![routine, limit], row).unwrap().filter_map(Result::ok).collect()
    }

    /// Runs older than `before` go, delivery ids with them.
    pub fn prune_runs(&self, before: i64) {
        let _ = self.c().execute("DELETE FROM routine_runs WHERE at < ?", [before]);
    }

    // Webhooks: only the token's SHA-256 is stored; the token (and the secret of a signed one) shows once.

    /// A new webhook, or None with MAX_WEBHOOKS already on the routine. Returns it with its token and secret.
    pub fn add_webhook(&self, routine: &str, label: &str, signed: bool) -> rusqlite::Result<Option<(Value, String, Option<String>)>> {
        let mut c = self.c();
        let t = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if t.query_row("SELECT count(*) FROM webhooks WHERE routine_id = ?", [routine], |r| r.get::<_, i64>(0))? >= MAX_WEBHOOKS {
            return Ok(None);
        }
        let (id, token, secret) = (crate::short_id(), crate::random_hex(32), signed.then(|| crate::random_hex(32)));
        t.execute(
            "INSERT INTO webhooks (id, routine_id, label, token_hash, hint, secret, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![id, routine, label, token_hash(&token), &token[60..], secret, now()],
        )?;
        let w = t.query_row("SELECT * FROM webhooks WHERE id = ?", [&id], webhook_json)?;
        t.commit()?;
        Ok(Some((w, token, secret)))
    }

    /// A new token, and a new secret if it is signed, in one update: the old ones stop at once.
    pub fn rotate_webhook(&self, id: &str) -> Option<(Value, String, Option<String>)> {
        let c = self.c();
        let (token, secret) = (crate::random_hex(32), crate::random_hex(32));
        let n = c
            .execute(
                "UPDATE webhooks SET token_hash = ?, hint = ?, secret = CASE WHEN secret IS NULL THEN NULL ELSE ? END WHERE id = ?",
                params![token_hash(&token), &token[60..], secret, id],
            )
            .unwrap();
        (n == 1).then(|| {
            let w = c.query_row("SELECT * FROM webhooks WHERE id = ?", [id], webhook_json).unwrap();
            let signed = w["signed"] == true;
            (w, token, signed.then_some(secret))
        })
    }

    pub fn delete_webhook(&self, id: &str) -> bool {
        self.c().execute("DELETE FROM webhooks WHERE id = ?", [id]).unwrap() == 1
    }

    /// The webhooks of a routine, for the user: never the token's hash nor the secret.
    pub fn webhooks(&self, routine: &str) -> Vec<Value> {
        let c = self.c();
        let mut s = c.prepare("SELECT * FROM webhooks WHERE routine_id = ? ORDER BY created_at, id").unwrap();
        s.query_map([routine], webhook_json).unwrap().filter_map(Result::ok).collect()
    }

    pub fn webhook(&self, id: &str) -> Option<Value> {
        self.c().query_row("SELECT * FROM webhooks WHERE id = ?", [id], webhook_json).optional().ok().flatten()
    }

    /// The webhook of a token, by its hash.
    pub fn webhook_by_token(&self, token: &str) -> Option<Hook> {
        let q = "SELECT id, routine_id, secret FROM webhooks WHERE token_hash = ?";
        let row = |r: &Row| Ok(Hook { id: r.get(0)?, routine_id: r.get(1)?, secret: r.get(2)? });
        self.c().query_row(q, [token_hash(token)], row).optional().ok().flatten()
    }

    pub fn webhook_used(&self, id: &str, status: &str) {
        let _ = self.c().execute("UPDATE webhooks SET last_used_at = ?, last_status = ? WHERE id = ?", params![now(), status, id]);
    }

    // The feeder of the Office's cats

    /// `{at}`: its last meal, null if it told none yet. None: no feeder is connected.
    pub fn feeder(&self) -> Option<Value> {
        self.c().query_row("SELECT fed_at FROM feeder", [], |r| Ok(json!({ "at": r.get::<_, Option<i64>>(0)? }))).optional().unwrap()
    }

    /// A new token, shown once; the old one stops at once.
    pub fn new_feeder(&self) -> rusqlite::Result<String> {
        let token = crate::random_hex(32);
        self.c().execute("INSERT INTO feeder (id, token_hash) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET token_hash = excluded.token_hash", [token_hash(&token)])?;
        Ok(token)
    }

    pub fn delete_feeder(&self) -> rusqlite::Result<usize> {
        self.c().execute("DELETE FROM feeder", [])
    }

    /// A meal at `at`, if `token` is the feeder's.
    pub fn fed(&self, token: &str, at: i64) -> rusqlite::Result<bool> {
        Ok(self.c().execute("UPDATE feeder SET fed_at = ? WHERE token_hash = ?", params![at, token_hash(token)])? == 1)
    }

    /// The company on the Office's sign, `{name, symbol}`. None: the user never changed it.
    pub fn company(&self) -> Option<Value> {
        self.c().query_row("SELECT name, symbol FROM company", [], |r| Ok(json!({ "name": r.get::<_, String>(0)?, "symbol": r.get::<_, String>(1)? }))).optional().unwrap()
    }

    pub fn set_company(&self, name: &str, symbol: &str) -> rusqlite::Result<usize> {
        self.c().execute("INSERT INTO company (id, name, symbol) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, symbol = excluded.symbol", [name, symbol])
    }

    // Prompts

    /// A Bot's prompts by name.
    pub fn prompts(&self, bot: &str) -> Vec<Value> {
        let c = self.c();
        let mut s = c.prepare(&format!("SELECT {PROMPT} FROM prompts WHERE bot_id = ? ORDER BY name COLLATE NOCASE, id")).unwrap();
        s.query_map([bot], |r| r.get::<_, String>(0)).unwrap().filter_map(|j| serde_json::from_str(&j.ok()?).ok()).collect()
    }

    pub fn prompt(&self, id: i64) -> Option<Value> {
        let j: Option<String> = self.c().query_row(&format!("SELECT {PROMPT} FROM prompts WHERE id = ?"), [id], |r| r.get(0)).optional().unwrap();
        j.and_then(|j| serde_json::from_str(&j).ok())
    }

    /// Saves a prompt. None if the Bot has `max` already; a name it has (in any case) is a constraint error.
    pub fn add_prompt(&self, bot: &str, name: &str, text: &str, max: i64) -> rusqlite::Result<Option<Value>> {
        let id = {
            let c = self.c();
            if c.query_row("SELECT COUNT(*) FROM prompts WHERE bot_id = ?", [bot], |r| r.get::<_, i64>(0))? >= max {
                return Ok(None);
            }
            c.execute("INSERT INTO prompts (bot_id, name, text, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)", params![bot, name, text, now()])?;
            c.last_insert_rowid()
        };
        Ok(self.prompt(id))
    }

    /// Renames it or changes its text. None if it doesn't exist.
    /// `was_*`: what the editor started from. A field it changes that is no longer so (and not already as wanted) stops
    /// the save: None, as for a prompt that isn't there.
    pub fn update_prompt(&self, id: i64, name: Option<&str>, text: Option<&str>, was_name: Option<&str>, was_text: Option<&str>) -> rusqlite::Result<Option<Value>> {
        let sql = "UPDATE prompts SET name = coalesce(?2, name), text = coalesce(?3, text), updated_at = ?4 WHERE id = ?1
            AND (?2 IS NULL OR ?5 IS NULL OR name IN (?5, ?2)) AND (?3 IS NULL OR ?6 IS NULL OR text IN (?6, ?3))";
        if self.c().execute(sql, params![id, name, text, now(), was_name, was_text])? == 0 {
            return Ok(None);
        }
        Ok(self.prompt(id))
    }

    pub fn delete_prompt(&self, id: i64) -> bool {
        self.c().execute("DELETE FROM prompts WHERE id = ?", [id]).unwrap() > 0
    }
}

const PROMPT: &str = "json_object('id', id, 'botId', bot_id, 'name', name, 'text', text, 'updatedAt', updated_at)";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::Turn;
    use std::sync::Arc;

    fn file(name: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("botd-{}-{name}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    /// A Claude run that made its own session and cost `usd` (None: the harness told no cost).
    fn paid(db: &Db, bot: &str, task: Option<i64>, tokens: [u64; 3], usd: Option<f64>) {
        static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let sid = format!("session-{}", N.fetch_add(1, std::sync::atomic::Ordering::SeqCst));
        let detail = UsageDetail { complete: true, cost_cum: usd, ..Default::default() };
        db.add_usage(&UsageRun { bot_id: bot, task_id: task, harness: "claude", tokens, ms: 1, status: "complete", session_id: Some(&sid), session_new: true, detail: Some(&detail), ..Default::default() });
    }

    /// (id, status, bot, asker) of every task.
    fn tasks(path: &std::path::Path) -> Vec<(i64, String, String, String)> {
        let c = Connection::open(path).unwrap();
        let mut s = c.prepare("SELECT id, status, bot_id, asker_id FROM tasks ORDER BY id").unwrap();
        s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap().map(Result::unwrap).collect()
    }

    fn two_bots(db: &Db) -> (String, String) {
        let bot = |name| db.create_bot(name, "#f5f5f5", "drop", "claude", None, false).id;
        (bot("Ann"), bot("Ben"))
    }

    #[test]
    fn saved_file_lines_are_left_out_of_what_is_shown() {
        let p = "File path: /d/attachments/0123456789abcdef0123456789abcdef";
        assert_eq!(readable(&format!("look\n\nAttachment: a.png\n{p}/a.png\n")), "look");
        assert_eq!(readable(&format!("Attachment: My photo.png\n{p}/My_photo.png\n\n\n{p}/b.pdf")), "My photo.png, b.pdf");
        assert_eq!(readable(&format!("see\n```\n\nAttachment: a.png\n{p}/a.png\n\n\nAttachment: b.pdf\n{p}/b.pdf")), "see\n```");
        let page = "File path: /pages/12/Prezzi più bassi.html"; // as `botctl page put` prints it
        assert_eq!((readable(&format!("Ecco\n{page}")), readable(page)), ("Ecco".into(), "Prezzi più bassi.html".into()));
        // Code, quotes and other paths stay.
        for own in [format!("```\n{p}/a.png\n```"), format!("> {p}/a.png"), "File path: /etc/hosts".into(), "File path: /pages/x/a.html".into(), "File path: /pages/12/.html".into(), "Attachment: x (non scaricato: oltre 20 MB)".into()] {
            assert_eq!(readable(&own), own);
        }
        assert_eq!(without_files("plain", "as found".into(), "plain"), "as found");
        assert!(!without_files(&format!("plain\n{p}/a.png"), "File path".into(), "plain").contains("File path"));
    }

    #[test]
    fn push_subs_end_with_their_session_and_stop_at_the_cap() {
        let db = Db::open(&file("push")).unwrap();
        let n = |db: &Db| db.c().query_row("SELECT count(*) FROM push_subs", [], |r| r.get::<_, i64>(0)).unwrap();
        db.add_session("s1", 0, 100);
        db.add_session("s2", 50, 1000);
        db.put_push_sub("https://a", "p", "x", Some("s1"), "https://o", 3).unwrap();
        db.put_push_sub("https://b", "p", "x", Some("s2"), "https://o", 3).unwrap();
        db.put_push_sub("https://c", "p", "x", None, "https://o", 3).unwrap();
        // At the cap a new endpoint is refused, a known one is still updated (and moves to its session).
        assert_eq!(db.put_push_sub("https://d", "p", "x", Some("s1"), "https://o", 3), Err(true));
        db.put_push_sub("https://c", "p2", "y", Some("s1"), "https://o", 3).unwrap();
        // A session that is gone: nothing saved.
        assert_eq!(db.put_push_sub("https://e", "p", "x", Some("gone"), "https://o", 9), Err(false));
        assert_eq!(n(&db), 3);
        // Expiry removes the rows of s1 (a and c); logout those of s2.
        assert_eq!(db.prune_sessions(100, i64::MAX / 2, i64::MAX / 2), 1);
        assert_eq!(n(&db), 1);
        db.delete_session("s2");
        assert_eq!(n(&db), 0);
    }

    #[test]
    fn an_approval_is_decided_once_and_never_after_its_deadline() {
        let db = Db::open(&file("approval")).unwrap();
        let (a, _) = two_bots(&db);
        let card = |at: i64| {
            let q = serde_json::json!({ "title": "t", "options": ["Approve", "Deny"], "approval": true, "expiresAt": at });
            db.add_bubble(&a, None, "", Some(&q), false).unwrap().id
        };
        let picked = |s: Settle| match s { Settle::Done(q) => (q["picked"].clone(), q["expired"] == true), _ => panic!("not decided now") };
        // A click just before the deadline wins; at the deadline it's expired.
        let id = card(1000);
        assert_eq!(picked(db.settle_approval(id, Some(0), 999)), (0.into(), false));
        assert!(matches!(db.settle_approval(id, None, 2000), Settle::Already(q) if q["picked"] == 0 && q["expired"].is_null()), "the waiter sees the click");
        let id = card(1000);
        assert_eq!(picked(db.settle_approval(id, Some(0), 1000)), (0.into(), true));
        assert!(matches!(db.settle_approval(id, Some(0), 1), Settle::Already(_)));
        let open = card(1000);
        assert!(matches!(db.settle_approval(open, Some(7), 1), Settle::Missing), "no such option");
        // A restart ends open cards, and only those.
        assert_eq!(db.expire_open_approvals(), [open]);
        assert!(db.expire_open_approvals().is_empty());
    }

    #[test]
    fn only_a_yes_for_the_whole_request_that_still_holds_is_a_grant() {
        let db = Db::open(&file("grants")).unwrap();
        let (a, _) = two_bots(&db);
        let ask = db.add_message(&a, "user", "ship it", None, false, None);
        let day = 86_400_000;
        let card = |work: bool, option: Option<u64>| {
            let mut q = serde_json::json!({ "title": "Push main", "options": ["Approve", "Deny"], "approval": true, "expiresAt": 1000 });
            if work {
                q["work"] = true.into();
            }
            let id = db.add_bubble(&a, Some(ask.id), "", Some(&q), false).unwrap().id;
            assert!(matches!(db.settle_approval(id, option, 500), Settle::Done(_)));
            id
        };
        let live = |at: i64| db.grants(ask.thread, at).iter().map(|m| m.id).collect::<Vec<_>>();
        let normal = card(false, Some(0));
        let (denied, expired) = (card(true, Some(1)), card(true, None));
        assert!(live(600).is_empty(), "a normal yes, a no, no answer");
        let (one, two) = (card(true, Some(0)), card(true, Some(0)));
        assert_eq!(live(600), [one, two]);
        assert_eq!(live(500 + WORK_DAYS * day - 1), [one, two]);
        assert!(live(500 + WORK_DAYS * day).is_empty(), "over");
        assert!(db.grants(ask.thread + 1000, 600).is_empty(), "another thread");
        for id in [normal, denied, expired, ask.id, 9999] {
            assert!(!db.withdraw(id, 600), "nothing to withdraw");
        }
        assert!(db.withdraw(one, 600) && !db.withdraw(one, 601), "once");
        assert_eq!(live(700), [two]);
        assert_eq!(db.message(one).unwrap().question.unwrap()["revokedAt"], 600);
    }

    #[test]
    fn telegram_updates_are_handled_once_even_after_a_crash() {
        let path = file("tg");
        let db = Db::open(&path).unwrap();
        let (a, _) = two_bots(&db);
        let up = |id: i64| (id, format!("{{\"update_id\":{id}}}"));
        db.tg_store(&[up(1), up(2), up(3)], 4).unwrap();
        assert!(db.tg_deliver(1, Some((&a, "one")), &[]).unwrap().is_some());
        assert!(db.tg_deliver(1, Some((&a, "one")), &[]).is_none(), "twice");
        drop(db); // crash halfway through the batch
        let db = Db::open(&path).unwrap();
        db.tg_store(&[up(2), up(3)], 4).unwrap(); // Telegram sends them again
        assert_eq!(db.tg_todo().iter().map(|u| u.0).collect::<Vec<_>>(), [2, 3]);
        assert_eq!(db.kv("tg_offset"), Some(4));
        let m = db.tg_deliver(2, Some((&a, "two")), &[(vec!["p1".into(), "p2".into()], Some("{}".into()))]).unwrap().unwrap();
        assert!(db.came_from_telegram(m.id));
        assert_eq!(db.messages(&a, 9).len(), 2);
        // Parts go out in order; one being sent at a crash is never sent again.
        let (p1, t, markup, html) = db.tg_next().unwrap();
        assert_eq!((t.as_str(), markup, html), ("p1", None, true));
        db.tg_set(p1, "sending");
        assert_eq!(db.tg_unsure(&["cut".into()]), 1, "no buttons on it: no notice");
        assert_eq!(db.tg_next().map(|n| (n.1, n.2)), Some(("p2".into(), Some("{}".into()))));
        db.tg_queue(m.id, &["x".into()], None, &["/f".into()]);
        db.tg_queue(m.id, &["x".into()], None, &["/f".into()]);
        assert_eq!(db.kv("tg_cursor"), Some(m.id));
        assert_eq!(Connection::open(&path).unwrap().query_row("SELECT count(*) FROM telegram_out WHERE source = ?", [m.id], |r| r.get::<_, i64>(0)).unwrap(), 2);
        let file: i64 = Connection::open(&path).unwrap().query_row("SELECT id FROM telegram_out WHERE source = ? AND part = 1", [m.id], |r| r.get(0)).unwrap();
        assert_eq!(db.tg_file(file), Some(("/f".into(), a.clone())));
        assert_eq!(db.tg_file(p1), None);
        // A part Telegram couldn't parse becomes plain text, for good.
        let (p2, ..) = db.tg_next().unwrap();
        db.tg_plain(p2, "plain");
        assert_eq!(db.tg_next().map(|n| (n.0, n.1, n.3)), Some((p2, "plain".into(), false)));
        // Stopped while sending the part with the buttons: the user hears of it, once.
        db.tg_set(p2, "sending");
        assert_eq!((db.tg_unsure(&["cut".into()]), db.tg_unsure(&["cut".into()])), (1, 0));
        let c = Connection::open(&path).unwrap();
        assert_eq!(c.query_row("SELECT count(*) FROM telegram_out WHERE text = 'cut' AND state = 'pending'", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    }

    #[test]
    fn the_start_waits_for_another_writer() {
        let path = std::env::temp_dir().join(format!("sb-tg-busy-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let db = Db::open(&path).unwrap();
        db.tg_queue(1, &["x".into()], Some("{}"), &[]);
        db.tg_set(1, "sending");
        let c = Connection::open(&path).unwrap();
        c.execute_batch("BEGIN IMMEDIATE; INSERT INTO kv (key, value) VALUES ('x', 1)").unwrap();
        let other = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(200));
            c.execute_batch("COMMIT").unwrap();
        });
        assert_eq!(db.tg_unsure(&["cut".into()]), 1);
        other.join().unwrap();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn telegram_parts_queued_before_html_stay_plain() {
        let path = file("tg-old");
        Connection::open(&path).unwrap().execute_batch(
            "CREATE TABLE telegram_out (id INTEGER PRIMARY KEY AUTOINCREMENT, source INTEGER, part INTEGER NOT NULL, text TEXT NOT NULL,
              markup TEXT, state TEXT NOT NULL DEFAULT 'pending', UNIQUE (source, part));
            INSERT INTO telegram_out (source, part, text) VALUES (1, 0, 'a <b> & **c**');",
        ).unwrap();
        for _ in 0..2 {
            let db = Db::open(&path).unwrap();
            assert_eq!(db.tg_next().map(|n| (n.1, n.3)), Some(("a <b> & **c**".into(), false)));
            assert_eq!(db.tg_file(1), None, "an older row is text");
        }
    }

    #[test]
    fn router_v2_state() {
        let path = file("router-v2");
        let db = Db::open(&path).unwrap();
        assert_eq!(db.kv("router:fresh"), Some(1), "a new install");
        drop(db);
        let db = Db::open(&path).unwrap();
        assert_eq!(db.kv("router:fresh"), Some(1), "and it stays one");
        // A reading that doesn't change only moves when it was seen: no new row.
        let resets = now() + 3_600_000;
        db.add_rate_limit("codex", "five_hour", 0.5, resets, "allowed", now() - 600_000);
        db.add_rate_limit("codex", "five_hour", 0.504, resets, "allowed", now() - 60_000);
        let rows: i64 = db.c().query_row("SELECT count(*) FROM rate_limit", [], |r| r.get(0)).unwrap();
        let (used, seen, _) = db.window("codex", "five_hour").unwrap();
        assert_eq!((rows, used), (1, 0.5));
        assert!((now() - seen - 60_000).abs() < 5_000, "{}", now() - seen);
        assert_eq!(db.window("codex", "seven_day"), None);
        db.add_rate_limit("codex", "seven_day", 0.2, now() - 1, "allowed", now());
        assert_eq!(db.window("codex", "seven_day"), None, "already reset");
        // Signals count in their chain since its last escalation.
        let (a, b) = two_bots(&db);
        let dirs = std::env::temp_dir();
        let root = db.add_task(&b, &a, "one", None, &dirs, &Options::default()).unwrap().0.id;
        db.c().execute("UPDATE tasks SET status = 'done' WHERE id = ?", [root]).unwrap();
        let o = Options { continues: Some(root), signal: Some("review_rejected".into()), ..Default::default() };
        let next = db.add_task(&b, &a, "two", None, &dirs, &o).unwrap().0.id;
        assert_eq!((db.chain_root(next), db.chain_root(root)), (root, root));
        db.add_signal(root, "tests_failed", Some("x"), "bot").unwrap();
        assert_eq!(db.chain_signals(root), ["review_rejected", "tests_failed"]);
        db.add_route(next, &b, &Route { harness: "claude".into(), model: "opus".into(), source: "escalate:repeated_review_rejection".into(), root: Some(root), step: 1, escalated: true, ..Default::default() }).unwrap();
        assert!(db.chain_signals(root).is_empty(), "used by the escalation");
        db.add_signal(next, "no_progress", None, "server").unwrap();
        assert_eq!(db.chain_signals(root), ["no_progress"], "reported during the escalated run");
        // A continue that only keeps its chain's source isn't an escalation: what came before it still counts (review 39.1).
        db.c().execute("UPDATE tasks SET status = 'done' WHERE id = ?", [next]).unwrap();
        let third = db.add_task(&b, &a, "three", None, &dirs, &Options { continues: Some(next), ..Default::default() }).unwrap().0.id;
        db.add_route(third, &b, &Route { harness: "claude".into(), model: "opus".into(), source: "escalate:repeated_review_rejection".into(), root: Some(root), step: 1, ..Default::default() }).unwrap();
        assert_eq!((db.chain_signals(root), db.chain_steps(root)), (vec!["no_progress".to_string()], 1));
        // A Bot counts once per task, whatever it repeats, and never for a review (review 38 R2).
        for code in ["review_rejected", "review_rejected", "tests_failed", "tests_failed", "explicit_request", "complexity_limit"] {
            db.add_signal(third, code, None, "bot").unwrap();
        }
        assert_eq!(db.chain_signals(root), ["no_progress", "explicit_request"]);
        // However long the chain, its root is the first task (review 38 B1).
        let mut last = third;
        for i in 0..60 {
            db.c().execute("UPDATE tasks SET status = 'done' WHERE id = ?", [last]).unwrap();
            last = db.add_task(&b, &a, &format!("go on {i}"), None, &dirs, &Options { continues: Some(last), ..Default::default() }).unwrap().0.id;
        }
        assert_eq!(db.chain_root(last), root);
        // Shadow decisions are never routed, and a Bot can't ask up on them.
        db.add_route(root, &b, &Route { harness: "claude".into(), model: "sonnet".into(), source: "shadow".into(), ..Default::default() }).unwrap();
        assert!(!db.route(root).unwrap().routed() && !db.ask_up(root, "x") && !db.ask_up_signal(root, "explicit_request", "x"));
        // Each saved policy is a version.
        assert_eq!(db.policy_ver(), None);
        db.set_router_text(Some("enabled = false"), "user", None).unwrap();
        db.set_router_text(None, "user", None).unwrap();
        assert_eq!((db.policy_ver(), db.router_text()), (Some(2), None));
    }

    #[test]
    fn moves_claude_5_5_to_5_6_once() {
        let dir = std::env::temp_dir().join(format!("superbot-56-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("app.sqlite");
        let db = Db::open(&path).unwrap();
        let bot = |m| db.create_bot(m, "c", "s", "claude", Some(m), false).id;
        let ids = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "opus"].map(bot);
        db.del_kv("migrated:claude-5.6"); // as a database of the version before
        drop(db);
        let db = Db::open(&path).unwrap();
        let models = ids.map(|id| db.bot(&id).unwrap().model.unwrap());
        assert_eq!(models, ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "opus"]);
        let picked = db.create_bot("by hand", "c", "s", "claude", Some("claude-opus-5-5"), false).id;
        drop(db);
        assert_eq!(Db::open(&path).unwrap().bot(&picked).unwrap().model.as_deref(), Some("claude-opus-5-5"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn moves_current_claude_ids_to_aliases_once() {
        let dir = std::env::temp_dir().join(format!("superbot-alias-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("app.sqlite");
        let db = Db::open(&path).unwrap();
        let bot = |m| db.create_bot(m, "c", "s", "claude", Some(m), false).id;
        // 5.5 goes through both moves; an older or unknown id stays.
        let old = ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "claude-fable-5-2", "claude-opus-5-5", "claude-opus-5-7", "gpt-6.3-astra"];
        let ids = old.map(bot);
        db.c().execute("INSERT INTO tasks (bot_id, asker_id, status, created_at, model) VALUES (?1, ?1, 'queued', 0, 'claude-sonnet-5-6')", [&ids[0]]).unwrap();
        db.del_kv("migrated:claude-5.6"); // as a database of two versions before
        db.del_kv("migrated:claude-alias");
        drop(db);
        let db = Db::open(&path).unwrap();
        let models = ids.map(|id| db.bot(&id).unwrap().model.unwrap());
        assert_eq!(models, ["opus", "sonnet", "haiku", "fable", "opus", "claude-opus-5-7", "gpt-6.3-astra"]);
        let task: String = db.c().query_row("SELECT model FROM tasks WHERE model IS NOT NULL", [], |r| r.get(0)).unwrap();
        assert_eq!(task, "sonnet");
        let pinned = db.create_bot("pinned", "c", "s", "claude", Some("claude-opus-5-6"), false).id;
        drop(db);
        assert_eq!(Db::open(&path).unwrap().bot(&pinned).unwrap().model.as_deref(), Some("claude-opus-5-6"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn migrates_old_data_once() {
        let path = file("migrate");
        Connection::open(&path).unwrap().execute_batch(include_str!("../tests/old_schema.sql")).unwrap();
        let row = |id, status: &str| (id, status.to_string(), "bbbb".to_string(), "aaaa".to_string());
        for _ in 0..3 {
            let db = Db::open(&path).unwrap();
            assert_eq!((db.bots().len(), db.messages("aaaa", 9).len(), db.messages("bbbb", 9).len()), (2, 1, 2));
            assert_eq!(tasks(&path), [row(2, "running"), row(3, "queued")]);
            assert_eq!(db.kv("router:fresh"), None, "an install from before router v2 keeps its router off");
        }
        // Rolled back: the old version finished one, and a new one came in.
        Connection::open(&path).unwrap().execute_batch(
            "UPDATE messages SET status = 'done' WHERE id = 2;
            INSERT INTO messages (id, bot_id, role, text, status, from_bot, created_at) VALUES (4, 'bbbb', 'peer', 'new', 'queued', 'aaaa', 4);",
        ).unwrap();
        for _ in 0..2 {
            let db = Db::open(&path).unwrap();
            assert_eq!(tasks(&path), [row(2, "interrupted"), row(3, "queued"), row(4, "queued")]);
            assert!(db.messages("aaaa", 9).iter().all(|m| m.role != "reply"));
        }
        let _ = std::fs::remove_file(&path);
    }

    fn thread_ids(db: &Db) -> Vec<(i64, Option<i64>)> {
        let c = db.c();
        let mut s = c.prepare("SELECT id, thread_id FROM messages ORDER BY id").unwrap();
        s.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
    }

    #[test]
    fn old_messages_get_their_thread_whatever_the_data_says() {
        let path = file("threads");
        let db = Db::open(&path).unwrap();
        let c = |sql: &str| db.c().execute_batch(sql).unwrap();
        // As a version before threads left it, with rows that make no sense.
        c("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES ('a', 'Ann', '', '', 'claude', 1), ('b', 'Ben', '', '', 'claude', 1);
            INSERT INTO messages (id, bot_id, role, text, reply_to, created_at) VALUES
              (10, 'a', 'user', 'one', NULL, 1), (11, 'a', 'user', 'two', NULL, 1), (12, 'b', 'peer', 'task of one', NULL, 1), (13, 'b', 'bot', 'doing', 12, 1),
              (14, 'a', 'reply', 'result', 12, 1), (15, 'a', 'bot', 'told', 14, 1), (16, 'a', 'routine', 'daily', NULL, 1),
              (20, 'a', 'bot', 'parent gone', 5, 1), (21, 'a', 'bot', 'its own parent', 21, 1), (22, 'a', 'bot', 'answers a later one', 23, 1), (23, 'a', 'user', 'later', NULL, 1),
              (24, 'a', 'reply', 'its task went with its Bot', 6, 1), (25, 'a', 'reply', 'tasks in a circle', 7, 1), (26, 'a', 'bot', 'not a number', 'x', 1),
              (27, 'b', 'peer', 'a peer without a task', NULL, 1), (28, 'a', 'odd', 'unknown role', 10, 1);
            INSERT INTO tasks (id, bot_id, asker_id, origin_id, status, created_at) VALUES (12, 'b', 'a', 10, 'done', 1), (6, 'gone', 'a', 5, 'done', 1),
              (5, 'gone', 'a', 3, 'done', 1), (7, 'gone', 'a', 8, 'done', 1), (8, 'gone', 'a', 7, 'done', 1);
            UPDATE messages SET thread_id = NULL; DELETE FROM kv WHERE key = 'threads_since';");
        drop(db);
        let want = [(10, 10), (11, 11), (12, 10), (13, 10), (14, 10), (15, 10), (16, 16), (20, 20), (21, 21), (22, 22), (23, 23), (24, 24), (25, 25), (26, 26), (27, 27), (28, 28)]
            .map(|(id, t)| (id, Some(t))).to_vec();
        for _ in 0..2 {
            let db = Db::open(&path).unwrap();
            assert_eq!(thread_ids(&db), want);
            assert_eq!(db.kv("threads_since"), Some(28));
        }

        // New rows: their own thread is their id, also after the last ones were deleted.
        let db = Db::open(&path).unwrap();
        let m = db.add_message("a", "user", "new", None, false, None);
        assert_eq!((m.id, m.thread), (29, 29));
        db.c().execute("DELETE FROM messages WHERE id IN (28, 29)", []).unwrap();
        let m = db.add_message("a", "user", "new", None, false, None);
        assert_eq!((m.id, m.thread), (30, 30));
        assert_eq!(db.add_bubble("a", Some(15), "x", None, false).unwrap().thread, 10);
        assert_eq!(db.kv("threads_since"), Some(28));

        // After a rollback the old version wrote on: repaired, and its cards close by its own rule.
        db.c().execute_batch("INSERT INTO messages (id, bot_id, role, text, question, reply_to, created_at) VALUES
            (40, 'a', 'bot', '', '{\"title\":\"Which?\",\"options\":[\"A\"]}', 30, 1), (41, 'a', 'user', 'A', NULL, NULL, 1)").unwrap();
        drop(db);
        let db = Db::open(&path).unwrap();
        assert_eq!(thread_ids(&db)[thread_ids(&db).len() - 2..], [(40, Some(30)), (41, Some(41))]);
        assert_eq!((db.kv("threads_since"), db.open_cards("a", 0).len()), (Some(41), 0));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_card_closes_in_its_thread_or_from_telegram() {
        let path = file("thread-cards");
        let db = Db::open(&path).unwrap();
        let (a, b) = two_bots(&db);
        let q = json!({ "title": "Which?", "options": ["A", "B"] });
        let say = |bot: &str, thread: Option<i64>| db.add_user_message(bot, "text", None, thread, None).unwrap().0.id;
        let ask = |to: i64| db.add_bubble(&a, Some(to), "", Some(&q), false).unwrap().id;
        let open = || db.open_cards(&a, 0).iter().map(|c| c["id"].as_i64().unwrap()).collect::<Vec<_>>();
        let (one, two) = (say(&a, None), say(&a, None));
        let (first, second) = (ask(one), ask(two));
        say(&a, None);
        say(&b, None);
        assert_eq!(open(), [first, second], "another request leaves both");
        say(&a, Some(one));
        assert_eq!(open(), [second]);
        db.tg_store(&[(1, "{}".into()), (2, "{}".into())], 3).unwrap();
        db.tg_deliver(1, Some((&b, "hi")), &[]);
        assert_eq!(open(), [second], "to another Bot");
        db.tg_deliver(2, Some((&a, "B")), &[]);
        assert_eq!(open(), Vec::<i64>::new(), "from Telegram: no thread to choose");

        // A card from before threads closes as it did then.
        let old = ask(two);
        db.set_kv("threads_since", old);
        assert_eq!(open(), [old]);
        say(&a, None);
        assert_eq!(open(), Vec::<i64>::new());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_prompt_changed_meanwhile_is_not_overwritten() {
        let path = file("prompt-conflict");
        let db = Db::open(&path).unwrap();
        let (a, _) = two_bots(&db);
        let id = db.add_prompt(&a, "one", "first", 10).unwrap().unwrap()["id"].as_i64().unwrap();
        let save = |name: Option<&str>, text: Option<&str>, was_name: Option<&str>, was_text: Option<&str>| db.update_prompt(id, name, text, was_name, was_text).unwrap().is_some();
        assert!(save(None, Some("theirs"), None, Some("first")));
        assert!(!save(None, Some("mine"), None, Some("first")));
        assert!(save(Some("two"), None, Some("one"), None), "another field");
        assert!(save(None, Some("theirs"), None, Some("first")), "already as wanted");
        assert_eq!(db.prompt(id).unwrap()["text"], "theirs");
        assert!(save(None, Some("old client"), None, None));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_secret_request_is_found_behind_more_cards_than_the_chat_lists() {
        let path = file("secret-cards");
        let db = Db::open(&path).unwrap();
        let (a, b) = two_bots(&db);
        let ask = |q: Value| db.add_bubble(&a, None, "", Some(&q), false).unwrap().id;
        for _ in 0..20 {
            ask(json!({ "title": "Which?", "options": ["A", "B"] }));
        }
        let card = ask(json!({ "title": "For the API", "options": ["Saved KEY_A", "Not now"], "secret": "KEY_A" }));
        assert_eq!(db.open_secret_cards(&a, "KEY_A", 0), [card]);
        assert!(db.open_secret_cards(&a, "KEY_B", 0).is_empty() && db.open_secret_cards(&b, "KEY_A", 0).is_empty());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_thread_is_named_after_its_first_words() {
        let db = Db::open(&file("thread-title")).unwrap();
        let (a, _) = two_bots(&db);
        for (text, want) in [
            ("  Paint it\nin green", "Paint it"), ("> quoted\n>\n> more\n\nmy question", "my question"),
            ("Attachment: a.png\nFile path: /x/a.png\n\nlook", "look"), ("Attachment: a.png\nFile path: /x/a.png\n", "Attachment: a.png"),
            ("[da Telegram] ciao", "ciao"),
            ("Attachment: a.png\nFile path: /d/attachments/0123456789abcdef0123456789abcdef/a.png\n", "a.png"),
            ("[da Telegram]\nAttachment: v.ogg\nFile path: /d/attachments/0123456789abcdef0123456789abcdef/v.ogg\n", "v.ogg"), ("[da Telegram]\nAttachment: v.ogg\nFile path: /x\nsenti", "senti"), ("> only a quote", "> only a quote"),
        ] {
            assert_eq!(thread_title(&db.add_message(&a, "user", text, None, false, None)), want, "{text:?}");
        }
        assert_eq!(thread_title(&db.add_message(&a, "user", &"é".repeat(200), None, false, None)).chars().count(), 80);
        for (text, want) in [("x".repeat(80), "x".repeat(80)), ("word ".repeat(20), format!("{}word…", "word ".repeat(15))), (format!("a {}", "b".repeat(100)), format!("a {}…", "b".repeat(77)))] {
            assert_eq!(title(&text), want.trim_end(), "{text:?}");
        }
    }

    #[test]
    fn a_client_id_makes_one_message_per_bot_even_after_a_restart() {
        let path = file("client-id");
        let db = Db::open(&path).unwrap();
        let (a, b) = two_bots(&db);
        let (m, new) = db.add_user_message(&a, "hi", Some("k1"), None, None).unwrap();
        assert!(new);
        assert_eq!(db.add_user_message(&a, "hi", Some("k1"), None, None).unwrap(), (m.clone(), false));
        assert!(db.add_user_message(&b, "hi", Some("k1"), None, None).unwrap().1, "another Bot, another message");
        assert!(db.add_user_message(&a, "hi", None, None, None).unwrap().1 && db.add_user_message(&a, "hi", None, None, None).unwrap().1, "without an id every post counts");
        drop(db);
        let db = Arc::new(Db::open(&path).unwrap());
        assert_eq!(db.add_user_message(&a, "hi", Some("k1"), None, None).unwrap(), (m, false));
        // Together: one message.
        let all: Vec<_> = (0..8).map(|_| { let (db, a) = (db.clone(), a.clone()); std::thread::spawn(move || db.add_user_message(&a, "x", Some("k2"), None, None).unwrap()) }).collect();
        let all: Vec<_> = all.into_iter().map(|t| t.join().unwrap()).collect();
        assert_eq!(all.iter().filter(|(_, new)| *new).count(), 1);
        assert!(all.iter().all(|(m, _)| m.id == all[0].0.id));
        // Old ids go; a deleted Bot takes its ids along.
        db.c().execute("UPDATE client_ids SET created_at = 0 WHERE client_id = 'k1' AND bot_id = ?", [&a]).unwrap();
        assert!(db.add_user_message(&a, "hi", Some("k3"), None, None).unwrap().1);
        assert!(db.add_user_message(&a, "hi", Some("k1"), None, None).unwrap().1, "expired");
        // A repeated id commits nothing, yet clears the expired ones.
        db.c().execute("UPDATE client_ids SET created_at = 0 WHERE client_id = 'k2'", []).unwrap();
        assert!(!db.add_user_message(&a, "hi", Some("k3"), None, None).unwrap().1);
        assert_eq!(db.c().query_row("SELECT count(*) FROM client_ids WHERE client_id = 'k2'", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        db.delete_bot(&b);
        assert_eq!(db.c().query_row("SELECT count(*) FROM client_ids WHERE bot_id = ?", [&b], |r| r.get::<_, i64>(0)).unwrap(), 0);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn usage_totals() {
        let path = file("usage");
        let db = Db::open(&path).unwrap();
        let ben = db.create_bot("Ben", "#f5f5f5", "drop", "codex", None, false);
        let codex = |task, tokens, ms| db.add_usage(&UsageRun { bot_id: &ben.id, task_id: task, harness: "codex", tokens, ms, status: "complete", ..Default::default() });
        codex(Some(7), [12840, 87, 9472], 1000);
        codex(Some(7), [15220, 8, 12986], 2000);
        paid(&db, &ben.id, None, [40172, 75, 11852], Some(0.25));
        paid(&db, "gone", None, [1, 1, 0], Some(0.5));
        assert_eq!(
            db.task_usage(7).unwrap(),
            serde_json::json!({"runs": 2, "input": 28060, "output": 95, "cached": 22458, "costUsd": null, "ms": 3000, "costUnverifiedUsd": null, "costUnknownRuns": 0, "partialRuns": 0, "cacheCreate": null, "compactions": null})
        );
        assert_eq!(db.task_usage(8), None);
        let all = db.usage(0, None, None);
        let rows: Vec<_> = all.iter().map(|u| (u["botName"].as_str(), u["harness"].as_str().unwrap(), u["runs"].as_i64().unwrap(), u["costUsd"].as_f64())).collect();
        assert_eq!(rows, [(Some("Ben"), "claude", 1, Some(0.25)), (Some("Ben"), "codex", 2, None), (None, "claude", 1, Some(0.5))]);
        assert_eq!(db.usage(0, Some("gone"), None).len(), 1);
        assert!(db.usage(now() + 1000, None, None).is_empty());
        // Opening again keeps the rows: the table is only added once.
        assert_eq!(Db::open(&path).unwrap().usage(0, None, None).len(), 3);
        let _ = std::fs::remove_file(&path);
    }

    /// A copy of a session starts from what that had cost by then, whatever its first run wrote since.
    #[test]
    fn a_copys_cost_starts_from_its_origins() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let run = |sid: &str, cum: f64, copy_of: Option<Option<f64>>| {
            let detail = UsageDetail { complete: true, cost_cum: Some(cum), ..Default::default() };
            db.add_usage(&UsageRun { bot_id: "a", harness: "claude", session_id: Some(sid), session_new: sid == "first" && cum < 0.6, copy_of, detail: Some(&detail), ..Default::default() });
            db.c().query_row("SELECT cost_run, cost_basis FROM usage ORDER BY id DESC LIMIT 1", [], |r| Ok((r.get::<_, Option<f64>>(0)?, r.get::<_, String>(1)?))).unwrap()
        };
        assert_eq!((db.session_cost("first"), run("first", 0.5, None).1), (None, "exact".into()));
        let base = db.session_cost("first");
        assert_eq!(base, Some(0.5));
        run("first", 0.9, None); // the origin ends first, and costs more
        let (cost, basis) = run("copy", 0.7, Some(base));
        assert!((cost.unwrap() - 0.2).abs() < 1e-9 && basis == "delta", "{cost:?}");
        assert!((run("copy", 0.8, None).0.unwrap() - 0.1).abs() < 1e-9, "then it is a session like any other");
        assert_eq!(run("copy2", 0.3, Some(Some(0.0))).0, Some(0.3), "a copy of a session that had ended no run yet");
        assert_eq!(run("copy3", 0.3, Some(None)), (None, "unknown_baseline".into()), "nothing is guessed");
    }

    /// Claude Code's cost counts the whole session. A run's cost is the step from the last one, and only when the start is known.
    #[test]
    fn a_runs_cost_is_the_step_of_its_session() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let ben = db.create_bot("Ben", "#f5f5f5", "drop", "claude", None, false).id;
        let run = |sid: &str, new: bool, cum: Option<f64>, task: Option<i64>| {
            let detail = UsageDetail { complete: true, cost_cum: cum, ..Default::default() };
            db.add_usage(&UsageRun { bot_id: &ben, task_id: task, harness: "claude", status: "complete", session_id: Some(sid), session_new: new, cost_usd: cum, detail: Some(&detail), ..Default::default() });
        };
        let costs = || -> Vec<(Option<f64>, Option<String>)> {
            db.c().prepare("SELECT cost_run, cost_basis FROM usage ORDER BY id").unwrap().query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
        };
        let near = |x: Option<f64>, y: f64| (x.unwrap() - y).abs() < 1e-9;
        // A session this server made: every run is known, also after a restart (the rows are what is left).
        run("mine", true, Some(0.01), None);
        run("mine", false, Some(0.03), None);
        run("mine", false, Some(0.03), None); // a run that cost nothing more
        // One that existed before: the first run only gives the starting point.
        run("old", false, Some(0.5), None);
        run("old", false, Some(0.6), None);
        // The session went back (restored from a copy): unknown again, then known from there.
        run("old", false, Some(0.2), None);
        run("old", false, Some(0.25), None);
        // A run that told no cost (cut short), and a session that started with one: still known.
        run("cut", true, None, None);
        run("cut", false, Some(0.04), None);
        let c = costs();
        assert!(near(c[0].0, 0.01) && c[0].1.as_deref() == Some("exact"));
        assert!(near(c[1].0, 0.02) && c[1].1.as_deref() == Some("delta"));
        assert!(near(c[2].0, 0.0));
        assert_eq!((c[3].0, c[3].1.as_deref()), (None, Some("unknown_baseline")));
        assert!(near(c[4].0, 0.1) && c[4].1.as_deref() == Some("delta"));
        assert_eq!((c[5].0, c[5].1.as_deref()), (None, Some("unknown_baseline")));
        assert!(near(c[6].0, 0.05));
        assert_eq!((c[7].0, c[7].1.as_deref()), (None, Some("none")));
        assert!(near(c[8].0, 0.04) && c[8].1.as_deref() == Some("exact"));
        let t = db.usage(0, None, None).remove(0);
        assert!((t["costUsd"].as_f64().unwrap() - 0.22).abs() < 1e-9, "{t}");
        assert_eq!((t["costUnknownRuns"].clone(), t["costUnverifiedUsd"].clone()), (2.into(), serde_json::Value::Null));
    }

    /// Rows from before the cost was verified stay as they were, and count apart.
    #[test]
    fn older_usage_rows_are_kept_as_unverified() {
        let path = file("usage-old");
        let c = Connection::open(&path).unwrap();
        c.execute_batch(
            "CREATE TABLE usage (id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id TEXT NOT NULL, task_id INTEGER, harness TEXT NOT NULL,
               model TEXT, input INTEGER NOT NULL, output INTEGER NOT NULL, cached INTEGER NOT NULL, cost_usd REAL, ms INTEGER NOT NULL, created_at INTEGER NOT NULL);
             INSERT INTO usage VALUES (1, 'a', NULL, 'claude', NULL, 100, 5, 90, 0.2, 7, 1), (2, 'a', NULL, 'claude', NULL, 100, 5, 90, 0.3, 7, 2);",
        )
        .unwrap();
        drop(c);
        let db = Db::open(&path).unwrap();
        paid(&db, "a", None, [10, 1, 0], Some(0.1));
        let t = db.usage(0, Some("a"), None).remove(0);
        assert_eq!((t["runs"].clone(), t["costUsd"].clone(), t["costUnverifiedUsd"].clone()), (3.into(), 0.1.into(), 0.5.into()));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn calls_are_kept_for_a_while() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let turns = vec![Turn { ctx: 100, create: 100, read: 0, output: 5, tool_bytes: 7 }, Turn { ctx: 130, create: 10, read: 100, output: 6, tool_bytes: 0 }];
        let detail = UsageDetail { complete: true, turns, compactions: 1, ..Default::default() };
        let add = |keep| db.add_usage(&UsageRun { bot_id: "a", harness: "claude", status: "complete", detail: Some(&detail), keep_turns: keep, ..Default::default() });
        add(false);
        add(true);
        let n = |sql: &str| db.c().query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(n("SELECT count(*) FROM usage_turn"), 2);
        assert_eq!(n("SELECT ctx_last - ctx_first FROM usage WHERE id = 1"), 30);
        db.prune_usage_turns(now() - 1000);
        assert_eq!(n("SELECT count(*) FROM usage_turn"), 2, "newer ones stay");
        db.prune_usage_turns(now() + 1000);
        assert_eq!(n("SELECT count(*) FROM usage_turn"), 0);
        assert_eq!(n("SELECT count(*) FROM usage"), 2, "the runs stay");
    }

    #[test]
    fn one_primary_bot() {
        let path = file("primary");
        Db::open(&path).unwrap();
        let c = Connection::open(&path).unwrap();
        c.execute_batch("DROP INDEX one_primary_bot").unwrap(); // as before this version
        let add = "INSERT INTO bots (id, name, color, shape, harness, primary_bot, hidden, created_at)
            VALUES ('new', 'New', '#f5f5f5', 'drop', 'pi', 1, 0, 2), ('old', 'Old', '#e5484d', 'gem', 'codex', 1, 1, 1), ('plain', 'Plain', '#f5f5f5', 'drop', 'claude', 0, 0, 0)";
        c.execute_batch(add).unwrap();
        for _ in 0..2 {
            let db = Db::open(&path).unwrap();
            let bots: Vec<_> = db.bots().into_iter().map(|b| (b.id, b.name, b.harness, b.primary, b.hidden)).collect();
            let row = |id: &str, name: &str, harness: &str, primary, hidden| (id.into(), name.into(), harness.into(), primary, hidden);
            assert_eq!(bots, [row("old", "Old", "codex", true, true), row("plain", "Plain", "claude", false, false), row("new", "New", "pi", false, false)]);
        }
        assert!(c.execute("UPDATE bots SET primary_bot = 1 WHERE id = 'new'", []).is_err());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn failed_migration_stops_the_start() {
        let path = file("broken");
        Connection::open(&path).unwrap().execute_batch("CREATE VIEW messages AS SELECT 1 AS id, 'x' AS bot_id").unwrap();
        assert!(Db::open(&path).is_err());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_task_ends_once() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, ben) = two_bots(&db);
        let (task, new) = db.add_task(&ben, &ann, "tidy", None, Path::new("/t"), &Options::default()).unwrap();
        let (again, new_again) = db.add_task(&ben, &ann, "tidy", None, Path::new("/t"), &Options::default()).unwrap();
        assert_eq!((new, new_again, again.id), (true, false, task.id));
        assert!(db.add_task(&ben, &ann, "other", None, Path::new("/t"), &Options::default()).unwrap().1);
        assert!(db.add_task("gone", &ann, "tidy", None, Path::new("/t"), &Options::default()).is_err());

        db.start_task(task.id, "claude", "/t").unwrap();
        db.add_bubble(&ben, Some(task.id), "one", None, false);
        db.add_bubble(&ben, Some(task.id), "", Some(&serde_json::json!({})), false);
        db.add_bubble(&ben, Some(task.id), "two", None, false);
        db.add_bubble(&ben, Some(task.id), "oops", None, true);
        let (text, reply, ..) = db.finish_task(task.id, "done", None, true, false, false).unwrap().unwrap();
        let reply = reply.unwrap();
        assert_eq!((text.as_str(), reply.bot_id, reply.reply_to), ("one\n\ntwo", ann.clone(), Some(task.id)));
        assert!(db.finish_task(task.id, "failed", Some("late"), true, false, false).unwrap().is_none());
        assert_eq!((db.task(task.id).unwrap().status, db.messages(&ann, 9).len()), ("done".into(), 1));
        assert!(db.add_task(&ben, &ann, "tidy", None, Path::new("/t"), &Options::default()).unwrap().1, "a finished task can be asked again");
    }

    /// Every verdict of each kind of step: does the line go on, stop, or end well, and what is said of it.
    #[test]
    fn a_line_stops_or_goes_on() {
        let steps = |db: &Db, to: &str, from: &str, text: &str, o: Options, reviewer: Option<&str>, after| {
            db.add_steps(to, from, text, None, Path::new("/t"), &o, reviewer, after).map(|(m, _)| m.iter().map(|m| m.id).collect::<Vec<_>>())
        };
        // (the step's a review, its verdict, is another step waiting?) -> do outsiders start, does the asker hear, what
        for (review, code, next, starts, told, says) in [
            (true, Some("approved"), false, true, true, "approved after 1 review, at commit abc1234, in /t/w. The folder also has changes that aren't committed. Nothing was"),
            (true, Some("minor"), true, false, false, "still at work"),
            (true, Some("minor"), false, false, true, "for small fixes, which weren't made"),
            (true, Some("changes"), true, false, false, "still at work"),
            (true, Some("changes"), false, false, true, "asked for changes, which weren't made"),
            (true, Some("blocked"), false, false, true, "needs a decision first: why. It's in /t/w."),
            (true, None, false, false, true, "gave no verdict"),
            (false, None, true, false, false, "still at work"),
            (false, Some("blocked"), true, false, true, "the work (task #1) needs a decision first: why"),
            (false, None, false, false, true, "the work is done, but nobody reviewed it"),
        ] {
            let db = Db::open(Path::new(":memory:")).unwrap();
            let (ann, ben) = two_bots(&db);
            let [rev, cat] = ["Rev", "Cat"].map(|n| db.create_bot(n, "c", "s", "claude", None, false).id);
            let ids = steps(&db, &ben, &ann, "build", Options { dir: Some("/t/w".into()), ..Default::default() }, Some(&rev), None).unwrap();
            let after = db.add_task(&cat, &ann, "publish", None, Path::new("/t"), &Options { after: Some(ids[0]), ..Default::default() }).unwrap().0.id;
            assert_eq!(db.task(after).unwrap().after_id, Some(ids[1]), "it waits for the last step");
            let end = |id: i64, status: &str| db.finish_task(id, status, None, true, false, false).unwrap().unwrap();
            db.start_task(ids[0], "claude", "/t/w").unwrap();
            let step = if review {
                assert!(end(ids[0], "done").1.is_none(), "silent in between");
                db.start_task(ids[1], "claude", "/t/w").unwrap();
                ids[1]
            } else {
                ids[0]
            };
            if let Some(code) = code {
                assert!(db.set_verdict(step, &json!({ "code": code, "note": "why.", "head": "abc1234def", "dirty": true, "at": 1 })));
            }
            if review && next {
                let o = Options { dir: Some("/t/w".into()), continues: Some(ids[0]), after: Some(step), line: Some((ids[0], false)), ..Default::default() };
                steps(&db, &ben, &ann, "fix", o, (code == Some("changes")).then_some(rev.as_str()), Some(step)).unwrap();
            }
            if !review && !next {
                end(ids[1], "cancelled");
            }
            let (_, reply, others, _) = end(step, "done");
            let what = format!("{review} {code:?} {next}");
            let ready = db.ready().iter().any(|t| t.id == after);
            assert_eq!((ready, reply.is_some(), others.len()), (starts, told, 0), "{what}");
            assert_eq!(db.task(after).unwrap().status, if starts || (review && next) || (!review && next && code.is_none()) { "queued" } else { "cancelled" }, "{what}");
            assert!(db.line_text(ids[0], None).contains(says), "{what}: {}", db.line_text(ids[0], None));
            if starts {
                // The asker goes on with the line before that one found a place: the approval it had doesn't cover the new work.
                // Nor one that had started, if a usage limit puts it back in the queue.
                let [back, gone] = ["tag", "tell"].map(|t| {
                    let id = db.add_task(&cat, &ann, t, None, Path::new("/t"), &Options { after: Some(ids[0]), ..Default::default() }).unwrap().0.id;
                    assert!(db.start_task(id, "claude", "/t/x").unwrap());
                    id
                });
                let o = Options { dir: Some("/t/w".into()), continues: Some(ids[0]), line: Some((ids[0], false)), ..Default::default() };
                let more = steps(&db, &ben, &ann, "more", o, Some(&rev), None).unwrap();
                assert_eq!(db.task(after).unwrap().after_id, Some(more[1]));
                assert!(db.requeue(back, 3, false).unwrap());
                assert_eq!((db.task(back).unwrap().after_id, db.ready().iter().any(|t| t.id == back)), (Some(more[1]), false));
                // The line stopped: nothing it was approved for starts again.
                db.start_task(more[0], "claude", "/t/w").unwrap();
                end(more[0], "failed");
                assert!(!db.requeue(gone, 3, false).unwrap());
                assert_eq!([after, back, gone].map(|id| db.task(id).unwrap().status), ["cancelled", "cancelled", "running"]);
            }
        }
    }

    /// The asker wants the line's next round once this is published: a limit, a move to the other harness or the round itself
    /// must not make the two wait for each other.
    #[test]
    fn a_line_that_goes_on_after_a_task_never_holds_it_up() {
        for how in ["limit", "queued", "harness"] {
            let db = Db::open(Path::new(":memory:")).unwrap();
            let (ann, ben) = two_bots(&db);
            let [rev, cat] = ["Rev", "Cat"].map(|n| db.create_bot(n, "c", "s", "claude", None, false).id);
            let steps = |text: &str, o: Options| db.add_steps(&ben, &ann, text, None, Path::new("/t"), &o, Some(&rev), None).unwrap().0.iter().map(|m| m.id).collect::<Vec<_>>();
            let end = |id: i64, status: &str| db.finish_task(id, status, None, true, false, false).unwrap().unwrap();
            let ids = steps("build", Options { dir: Some("/t/w".into()), ..Default::default() });
            for id in &ids {
                db.start_task(*id, "claude", "/t/w").unwrap();
                db.set_verdict(*id, &json!({ "code": if *id == ids[1] { "approved" } else { "" }, "note": "", "at": 1 }));
                end(*id, "done");
            }
            let add = |text: &str, o: Options| db.add_task(&cat, &ann, text, None, Path::new("/t"), &o).unwrap().0.id;
            let mut publish = add("publish", Options { after: Some(ids[1]), ..Default::default() });
            if how != "queued" {
                db.start_task(publish, "claude", "/t/x").unwrap();
            }
            let tell = add("tell", Options { after: Some(publish), ..Default::default() }); // the round waits for it through another task
            let more = steps("next", Options { dir: Some("/t/w".into()), continues: Some(ids[0]), after: Some(tell), line: Some((ids[0], false)), ..Default::default() });
            match how {
                "limit" => assert!(db.requeue(publish, 3, false).unwrap()),
                "harness" => {
                    let o = Options { continues: Some(publish), after: Some(ids[1]), route: Some(Route::default()), ..Default::default() };
                    let old = std::mem::replace(&mut publish, add("go on", o));
                    end(old, "failed");
                }
                _ => {}
            }
            assert_eq!(db.ready().iter().map(|t| t.id).collect::<Vec<_>>(), [publish], "{how}");
            for (id, next) in [(publish, tell), (tell, more[0]), (more[0], more[1])] {
                db.start_task(id, "claude", "/t/x").unwrap();
                end(id, "done");
                assert_eq!(db.ready().iter().map(|t| t.id).collect::<Vec<_>>(), [next], "{how}");
            }
        }
    }

    /// While this was being published the line went on, and that round wasn't approved; the next one waits for it.
    #[test]
    fn a_round_nobody_approved_isnt_published() {
        for approved in [true, false] {
            let db = Db::open(Path::new(":memory:")).unwrap();
            let (ann, ben) = two_bots(&db);
            let [rev, cat] = ["Rev", "Cat"].map(|n| db.create_bot(n, "c", "s", "claude", None, false).id);
            let steps = |text: &str, o: Options| db.add_steps(&ben, &ann, text, None, Path::new("/t"), &o, Some(&rev), None).unwrap().0.iter().map(|m| m.id).collect::<Vec<_>>();
            let run = |id: i64, code: Option<&str>| {
                db.start_task(id, "claude", "/t/w").unwrap();
                if let Some(code) = code { db.set_verdict(id, &json!({ "code": code, "note": "", "at": 1 })); }
                std::thread::sleep(std::time::Duration::from_millis(3));
                db.finish_task(id, "done", None, true, false, false).unwrap().unwrap();
            };
            let ids = steps("build", Options { dir: Some("/t/w".into()), ..Default::default() });
            run(ids[0], None);
            run(ids[1], Some("approved"));
            let publish = db.add_task(&cat, &ann, "publish", None, Path::new("/t"), &Options { after: Some(ids[1]), ..Default::default() }).unwrap().0.id;
            db.start_task(publish, "claude", "/t/x").unwrap();
            let on = |after| Options { dir: Some("/t/w".into()), continues: Some(ids[0]), after, line: Some((ids[0], false)), ..Default::default() };
            let two = steps("two", on(None));
            run(two[0], None);
            run(two[1], Some(if approved { "approved" } else { "blocked" }));
            steps("three", on(Some(publish)));
            assert_eq!(db.requeue(publish, 3, true).unwrap(), approved);
            assert_eq!(db.ready().iter().any(|t| t.id == publish), approved);
            assert_eq!(db.line_text(ids[0], Some(publish)).contains(": approved after"), approved);
        }
    }

    /// AC15: from the last release with a task in every state, nothing is lost, none becomes a step of a line, and what the
    /// version before writes is still read.
    #[test]
    fn an_older_database_has_no_lines() {
        let path = file("lines");
        let c = Connection::open(&path).unwrap();
        c.execute_batch(include_str!("../tests/release_schema.sql")).unwrap();
        c.execute("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES ('b', 'B', '', '', 'claude', 1)", []).unwrap();
        let states = ["queued", "running", "done", "failed", "cancelled", "interrupted"];
        let add = |c: &Connection, id: i64, status: &str| {
            let of = if ["queued", "running"].contains(&status) { status } else { "done" };
            c.execute("INSERT INTO messages (id, bot_id, role, text, status, created_at) VALUES (?, 'b', 'peer', 'x', ?, 1)", params![id, of]).unwrap();
            c.execute("INSERT INTO tasks (id, bot_id, asker_id, status, result, created_at) VALUES (?, 'b', 'b', ?, 'r', 1)", params![id, status]).unwrap();
        };
        for (i, status) in states.iter().enumerate() {
            add(&c, 10 + i as i64, status);
        }
        drop(c);
        for round in 0..2 {
            let db = Db::open(&path).unwrap();
            if round == 0 {
                add(&db.c(), 16, "done"); // as the version before does
            }
            for (i, status) in states.iter().chain(&["done"]).enumerate() {
                let t = db.task(10 + i as i64).unwrap();
                assert_eq!((t.status.as_str(), t.result.as_deref(), t.line, t.review, t.verdict), (*status, Some("r"), None, false, None));
            }
        }
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn only_the_result_of_a_failed_task_is_an_error() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, ben) = two_bots(&db);
        for (status, error) in [("done", false), ("failed", true), ("interrupted", true), ("cancelled", false)] {
            let id = db.add_task(&ben, &ann, status, None, Path::new("/t"), &Options::default()).unwrap().0.id;
            let reply = db.finish_task(id, status, Some("why"), true, false, false).unwrap().unwrap().1.unwrap();
            assert_eq!((reply.role.as_str(), reply.error), ("reply", error), "{status}");
        }
    }

    #[test]
    fn progress_shows_in_the_chat_but_is_never_new() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, ben) = two_bots(&db);
        let (task, _) = db.add_task(&ben, &ann, "tidy", None, Path::new("/t"), &Options::default()).unwrap();
        db.start_task(task.id, "claude", "/t").unwrap();
        let p = db.add_bubble(&ben, Some(task.id), "halfway", None, false).unwrap();
        let card = serde_json::json!({ "title": "t", "options": ["a"] });
        db.add_bubble(&ben, Some(task.id), "", Some(&card), false);
        let shown = db.messages(&ben, 9);
        assert_eq!(shown.iter().map(|m| (m.id, m.progress)).collect::<Vec<_>>(), vec![(p.id, true)], "a task's own card stays out");
        assert!(db.in_chat(p.id).is_some_and(|m| m.progress));
        assert!(db.bot(&ben).is_some_and(|b| !b.unread), "no unread");
        assert!(db.last_message(&ben).is_none() && db.open_cards(&ben, 0).is_empty());
        assert!(db.bubbles_after(0).is_empty(), "nothing for Telegram");
        assert_eq!(db.task_messages(task.id, 200).len(), 1);
        let own = db.add_bubble(&ben, None, "hello", None, false).unwrap();
        assert!(db.bot(&ben).unwrap().unread && !db.in_chat(own.id).unwrap().progress);
    }

    #[test]
    fn an_interruption_is_recorded_whole_or_not_at_all() {
        let db = Db::open(&file("interrupt")).unwrap();
        let (ann, ben) = two_bots(&db);
        let user = db.add_message(&ann, "user", "hi", None, false, Some("running"));
        let (task, _) = db.add_task(&ben, &ann, "dig", None, Path::new("/t"), &Options::default()).unwrap();
        db.start_task(task.id, "claude", "/t").unwrap();
        let count = || db.ids("SELECT id FROM messages", []).len();
        db.c().execute_batch("CREATE TRIGGER crash BEFORE UPDATE OF status ON messages BEGIN SELECT RAISE(ABORT, 'crash'); END").unwrap();
        for m in [&user, &task] {
            assert!(db.interrupt(m, "cut off").is_err());
            assert_eq!(db.message(m.id).unwrap().status.as_deref(), Some("running"));
        }
        assert_eq!((count(), db.task(task.id).unwrap().status.as_str()), (2, "running"));
        db.c().execute_batch("DROP TRIGGER crash").unwrap();
        for m in [&user, &task] {
            db.interrupt(m, "cut off").unwrap();
            assert_eq!(db.message(m.id).unwrap().status.as_deref(), Some("done"));
        }
        assert_eq!((count(), db.task(task.id).unwrap().status.as_str()), (5, "interrupted")); // two notices, one outcome
    }

    #[test]
    fn lists_open_tasks_and_the_last_finished() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, ben) = two_bots(&db);
        let ids: Vec<i64> = (0..25).map(|i| db.add_task(&ben, &ann, &i.to_string(), None, Path::new("/t"), &Options::default()).unwrap().0.id).collect();
        for id in &ids[1..24] {
            db.finish_task(*id, "done", None, false, false, false).unwrap();
        }
        let listed: Vec<i64> = db.tasks(&ann, false).iter().map(|t| t.id).collect();
        assert_eq!(listed, [&ids[..1], &ids[4..]].concat());
        assert!(db.tasks(&ben, false).is_empty());
    }

    #[test]
    fn lists_every_open_task_first_and_the_last_50_finished() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, ben) = two_bots(&db);
        let cat = db.create_bot("Cat", "#000000", "gem", "codex", None, false).id;
        let add = |to: &str, i: usize| db.add_task(to, &ann, &i.to_string(), None, Path::new("/t"), &Options::default()).unwrap().0.id;
        let ids: Vec<i64> = (0..60).map(|i| add(if i % 2 == 0 { &ben } else { &cat }, i)).collect();
        for id in &ids[..55] {
            db.finish_task(*id, "done", None, false, false, false).unwrap();
        }
        let all = db.all_tasks(None);
        let listed: Vec<i64> = all.iter().map(|t| t.id).collect();
        let finished: Vec<i64> = ids[5..55].iter().rev().copied().collect();
        assert_eq!(listed, [&ids[55..], &finished].concat());
        assert_eq!((all[0].bot_name.as_deref(), all[1].bot_name.as_deref()), (Some("Cat"), Some("Ben")));

        // With `since`: the open ones and only those finished since then.
        for (i, id) in ids[..55].iter().enumerate() {
            db.c().execute("UPDATE tasks SET finished_at = ? WHERE id = ?", params![1000 + i as i64, id]).unwrap();
        }
        let listed: Vec<i64> = db.all_tasks(Some(1050)).iter().map(|t| t.id).collect();
        let finished: Vec<i64> = ids[50..55].iter().rev().copied().collect();
        assert_eq!(listed, [&ids[55..], &finished].concat());
        assert_eq!(db.all_tasks(Some(0)).len(), 60, "more than 50 when asked by time");
        let more: Vec<i64> = (100..1100).map(|i| add(&ben, i)).collect(); // texts unlike the open ones, or they would be joined
        for id in &more {
            db.finish_task(*id, "done", None, false, false, false).unwrap();
        }
        let all = db.all_tasks(Some(0));
        assert_eq!((all.len(), all[5].id), (5 + 1000, *more.last().unwrap()), "at most 1000 finished, the newest");

        // With `until`: none made after it, open or finished, so the older ones have room again.
        db.c().execute("UPDATE tasks SET created_at = CASE WHEN id <= ?1 THEN 500 ELSE 2000 END", [ids[57]]).unwrap();
        let listed: Vec<i64> = db.tasks_between(Some(1050), 1999).iter().map(|t| t.id).collect();
        assert_eq!(listed, [&ids[55..58], &finished].concat());
    }

    #[test]
    fn outcome_survives_deleted_bots() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, ben) = two_bots(&db);
        let one = db.add_task(&ben, &ann, "one", None, Path::new("/t"), &Options::default()).unwrap().0.id;
        let two = db.add_task(&ann, &ben, "two", None, Path::new("/t"), &Options::default()).unwrap().0.id;
        db.delete_bot(&ben);
        assert_eq!(db.lost_tasks(), [one]);
        assert!(db.finish_task(one, "failed", Some("gone"), true, false, false).unwrap().unwrap().1.is_some());
        assert!(db.finish_task(two, "done", None, true, false, false).unwrap().unwrap().1.is_none(), "nobody left to tell");
        assert!(db.task(one).unwrap().text.is_none());
    }

    #[test]
    fn request_is_found_through_results() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, ben) = two_bots(&db);
        let user = db.add_message(&ann, "user", "the request", None, false, Some("done")).id;
        let mut origin = user;
        for i in 0..3 {
            let task = db.add_task(&ben, &ann, &i.to_string(), Some(origin), Path::new("/t"), &Options::default()).unwrap().0.id;
            origin = db.finish_task(task, "done", None, true, false, false).unwrap().unwrap().1.unwrap().id;
        }
        assert_eq!(db.request(Some(origin)).unwrap().id, user);
        assert!(db.request(None).is_none());
        let task = db.add_task(&ben, &ann, "from nowhere", None, Path::new("/t"), &Options::default()).unwrap().0.id;
        let reply = db.finish_task(task, "done", None, true, false, false).unwrap().unwrap().1.unwrap().id;
        assert!(db.request(Some(reply)).is_none());
    }

    /// Its answer goes where the request came from, and what it asks for belongs to that request.
    #[test]
    fn a_meetings_outcome_belongs_to_the_users_message() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, _) = two_bots(&db);
        let [user, routine] = ["user", "routine"].map(|role| db.add_message(&ann, role, "hold one", None, false, Some("done")).id);
        let m = add_outcome(&db.c(), user, "minutes", false).unwrap().unwrap();
        assert_eq!((m.bot_id.as_str(), m.role.as_str(), m.status.as_deref(), m.reply_to), (ann.as_str(), "reply", Some("queued"), Some(user)));
        assert_eq!((m.thread, db.request(Some(m.id)).unwrap().id, db.asked_by_user(m.id)), (db.message(user).unwrap().thread, user, true));
        let odd = add_outcome(&db.c(), routine, "minutes", false).unwrap().unwrap().id;
        assert!(db.request(Some(odd)).is_none() && !db.asked_by_user(odd));
        assert!(add_outcome(&db.c(), 999, "minutes", false).unwrap().is_none());
    }

    #[test]
    fn away_tells_what_happened_since_a_time() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, ben) = two_bots(&db);
        let since = 1_000;
        assert!(db.away(&ben, since).is_none(), "nothing yet");
        // Before `since`: left out. Ann's: left out.
        let old = db.add_task(&ben, &ann, "old", None, Path::new("/t"), &Options::default()).unwrap().0.id;
        db.finish_task(old, "done", None, false, false, false).unwrap();
        db.c().execute("UPDATE tasks SET finished_at = 999 WHERE id = ?", [old]).unwrap();
        db.add_bubble(&ann, None, "hers", None, true);
        assert!(db.away(&ben, since).is_none());
        for (text, status) in [("a", "done"), ("b", "done"), ("c", "failed"), ("d", "interrupted"), ("e", "cancelled"), ("f", "done")] {
            let id = db.add_task(&ben, &ann, text, None, Path::new("/t"), &Options::default()).unwrap().0.id;
            db.finish_task(id, status, None, false, false, false).unwrap();
        }
        db.add_task(&ben, &ann, "open", None, Path::new("/t"), &Options::default()).unwrap();
        db.add_bubble(&ben, None, "oops", None, true);
        db.add_bubble(&ben, None, "hi", None, false);
        let q = serde_json::json!({ "title": "t", "options": ["Approve", "Deny"], "approval": true, "expiresAt": 1 });
        let card = db.add_bubble(&ben, None, "", Some(&q), false).unwrap().id;
        db.settle_approval(card, None, now());
        paid(&db, &ben, None, [1, 1, 0], Some(0.25));
        paid(&db, &ben, None, [1, 1, 0], None);
        let a = db.away(&ben, since).unwrap();
        assert_eq!((a["since"].clone(), a["tasks"]["done"].clone(), a["tasks"]["failed"].clone(), a["tasks"]["cancelled"].clone()), (1000.into(), 3.into(), 2.into(), 1.into()));
        let items = a["tasks"]["items"].as_array().unwrap();
        assert_eq!(items.len(), 5, "at most five");
        assert_eq!((items[0]["status"].as_str(), items[0]["title"].clone()), (Some("done"), "f".into()), "newest first");
        assert_eq!((a["approvalsExpired"].clone(), a["errors"].clone(), a["newMessages"].clone(), a["costUsd"].clone()), (1.into(), 1.into(), 3.into(), 0.25.into()));
        assert!(db.away(&ben, now() + 60_000).is_none(), "nothing after");
    }

    /// Only what is on record: a chat message is "done" however its run went.
    #[test]
    fn a_routine_run_tells_how_it_went() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (_, ben) = two_bots(&db);
        let r = db.test_routine(&ben, "n", "0 9 * * *", "i", "always").id;
        let run = |status: &str, ends: &[&str], bubble: Option<(&str, bool)>| {
            let m = db.add_message(&ben, "routine", "n: i", None, false, Some(status)).id;
            db.c().execute("INSERT INTO routine_runs (routine_id, origin, message_id, at) VALUES (?, 'cron', ?, 1)", params![r, m]).unwrap();
            for end in ends {
                db.add_usage(&UsageRun { bot_id: &ben, msg_id: m, harness: "claude", end, status: "complete", ..Default::default() });
            }
            if let Some((text, error)) = bubble {
                db.add_bubble(&ben, Some(m), text, None, error);
            }
            db.routine_runs(&r, 1)[0]["status"].as_str().unwrap().to_string()
        };
        for (want, status, ends, bubble) in [
            ("queued", "queued", &[][..], None),
            ("running", "running", &[], None),
            ("done", "done", &["done"], Some(("hi", false))),
            ("done", "done", &["lost_session", "done"], Some(("hi", false))),
            ("done", "done", &[], Some(("report", false))), // the built-in one has no usage
            ("failed", "done", &["error"], Some(("no credit", true))),
            ("failed", "done", &["timeout"], None),
            ("failed", "done", &["limit"], None),
            ("failed", "done", &[], Some(("no such program", true))),
            ("stopped", "done", &["stopped"], Some(("Stopped.", true))),
            ("stopped", "done", &[], Some(("Stopped.", true))),
            ("interrupted", "done", &["shutdown"], Some(("A server restart", true))),
            ("unknown", "done", &[], None), // dropped from the queue
        ] {
            assert_eq!(run(status, ends, bubble), want, "{status} {ends:?} {bubble:?}");
        }
        assert_eq!(db.routine_runs(&r, 100).len(), 13);
    }

    #[test]
    fn a_budget_alert_comes_once_a_day() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, ben) = two_bots(&db);
        paid(&db, &ann, None, [1, 1, 0], Some(2.0));
        assert_eq!(db.budget_due(&ann, 0, 20261218), None, "no budget");
        db.set_kv(&format!("budget:{ann}"), 300);
        db.set_kv(&format!("budget:{ben}"), 1);
        assert_eq!(db.budget_due(&ann, 0, 20261218), None, "under it");
        assert_eq!(db.budget_due(&ben, 0, 20261218), None, "no cost");
        paid(&db, &ann, None, [1, 1, 0], Some(1.25));
        paid(&db, &ann, None, [1, 1, 0], None);
        assert_eq!(db.budget_due(&ann, now() + 1, 20261218), None, "only since midnight");
        assert_eq!(db.budget_due(&ann, 0, 20261218), Some((3.25, 3.0)));
        assert_eq!(db.budget_due(&ann, 0, 20261218), None, "once that day");
        db.set_kv(&format!("budget:{ann}"), 100);
        assert_eq!(db.budget_due(&ann, 0, 20261218), None, "a new budget the same day too");
        assert_eq!(db.budget_due(&ann, 0, 20261219), Some((3.25, 1.0)), "the next day again");
        db.delete_bot(&ann);
        assert_eq!(db.kv(&format!("budget_sent:{ann}")), None);
    }

    #[test]
    fn an_untrusted_query_is_never_fts_syntax() {
        for (q, fts) in [
            ("deploy", Some(r#""deploy"*"#)),
            ("Deploy  fallito", Some(r#""Deploy" "fallito"*"#)),
            (r#"a"b"#, Some(r#""a""b"*"#)),
            ("NEAR( x", Some(r#""NEAR(" "x"*"#)),
            ("-x", Some(r#""-x"*"#)),
            (r#"" : - * ( ) ^"#, None),
            ("", None),
            ("1 2 3 4 5 6 7 8 9", Some(r#""1" "2" "3" "4" "5" "6" "7" "8"*"#)),
        ] {
            assert_eq!(fts_query(q).as_deref(), fts, "{q}");
        }
        let db = Db::open(&file("nul")).unwrap();
        assert!(db.search_all("a\0b").is_ok(), "NUL in a query is not an error");
        assert_eq!(snip("Il  Deploy\nè fallito", "deploy"), "Il \u{E000}Deploy\u{E001} è fallito");
        assert_eq!(snip(&format!("{}x{}", "a".repeat(70), "b".repeat(70)), "X"), format!("…{}\u{E000}x\u{E001}{}…", "a".repeat(60), "b".repeat(60)));
        assert_eq!(snip("no \u{E000}match", "zz"), "no match");
    }

    fn fts_ok(db: &Db) {
        db.c().execute("INSERT INTO messages_fts(messages_fts) VALUES ('integrity-check')", []).unwrap();
    }

    #[test]
    fn the_search_index_is_built_once_and_kept_by_triggers() {
        let path = file("fts");
        Connection::open(&path).unwrap().execute_batch(include_str!("../tests/old_schema.sql")).unwrap();
        let db = Db::open(&path).unwrap();
        assert_eq!(db.kv("fts_built"), Some(1));
        let n = |db: &Db, q: &str| db.c().query_row("SELECT count(*) FROM messages_fts WHERE messages_fts MATCH ?", [q], |r| r.get::<_, i64>(0)).unwrap();
        let rows: i64 = db.c().query_row("SELECT count(*) FROM messages", [], |r| r.get(0)).unwrap();
        assert_eq!(db.c().query_row("SELECT count(*) FROM messages_fts", [], |r| r.get::<_, i64>(0)).unwrap(), rows);
        fts_ok(&db);
        // Not built again: a row taken out of the index stays out after a restart.
        let (id, text): (i64, String) = db.c().query_row("SELECT id, text FROM messages LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let before = n(&db, &fts_query(&text).unwrap());
        db.c().execute("INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', ?, ?)", params![id, text]).unwrap();
        drop(db);
        let db = Db::open(&path).unwrap();
        assert_eq!(n(&db, &fts_query(&text).unwrap()), before - 1);
        db.c().execute("INSERT INTO messages_fts(messages_fts) VALUES ('rebuild')", []).unwrap();

        let (a, b) = two_bots(&db);
        let (m, _) = db.add_user_message(&a, "Il Deploy è fallito", None, None, None).unwrap();
        db.add_user_message(&b, "deploy on the other Bot", None, None, None).unwrap();
        fts_ok(&db);
        assert_eq!(n(&db, "deploy"), 2);
        db.c().execute("UPDATE messages SET text = 'rollout ok' WHERE id = ?", [m.id]).unwrap();
        fts_ok(&db);
        assert_eq!((n(&db, "deploy"), n(&db, "rollout")), (1, 1));
        db.c().execute("UPDATE messages SET status = 'done' WHERE id = ?", [m.id]).unwrap();
        fts_ok(&db);
        db.delete_bot(&b);
        fts_ok(&db);
        assert_eq!((n(&db, "deploy"), n(&db, "rollout")), (0, 1));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn search_all_finds_words_tasks_and_never_breaks() {
        let db = Db::open(&file("search-all")).unwrap();
        let (a, b) = two_bots(&db);
        for t in ["Il Deploy è fallito", "Perché no?", "routine noise", "a <script>alert(1)</script> deploy"] {
            db.add_user_message(&a, t, None, None, None).unwrap();
        }
        // A task's request: only in the Tasks group, never in Messages.
        db.c().execute_batch(&format!(
            "INSERT INTO messages (id, bot_id, role, text, from_bot, created_at) VALUES (900, '{b}', 'peer', 'secret deploy request', '{a}', 1);
             INSERT INTO tasks (id, bot_id, asker_id, status, title, dir, result, created_at) VALUES (900, '{b}', '{a}', 'done', 'Ship it', '/x', 'all deployed', 1);
             INSERT INTO kv (key, value) VALUES ('deploy', 1);"
        )).unwrap();
        let texts = |q: &str| db.search_all(q).unwrap().0.iter().map(|m| m["snippet"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        let found = texts("deploy");
        assert_eq!(found.len(), 2, "{found:?}");
        assert!(found.contains(&"Il \u{E000}Deploy\u{E001} è fallito".to_string()), "{found:?}");
        assert!(!found.iter().any(|t| t.contains("secret")));
        assert_eq!(texts("perche"), ["\u{E000}Perché\u{E001} no?"]);
        assert_eq!(texts("depl").len(), 2, "prefix");
        for q in ["\"", "a\"b", "NEAR(", "-x", ":", "deploy*", "^x", "x OR y", "(a"] {
            assert!(db.search_all(q).is_ok(), "{q}");
        }
        let (_, tasks) = db.search_all("SECRET deploy").unwrap();
        assert_eq!((tasks.len(), &tasks[0]["id"], &tasks[0]["title"]), (1, &json!(900), &json!("Ship it")));
        assert!(tasks[0]["snippet"].as_str().unwrap().contains("\u{E000}secret deploy\u{E001}"));
        assert_eq!(db.search_all("900").unwrap().1.len(), 1, "by number");
        assert!(db.search_all("nothing here").unwrap().1.is_empty());
    }

    /// AC8: `cargo test -- --ignored search_speed --nocapture`; SEARCH_DB=<neutralized copy> measures that one too.
    #[test]
    #[ignore]
    fn search_speed() {
        let p95 = |db: &Db| {
            let mut ms: Vec<f64> = (0..100).map(|i| {
                let q = ["deploy", "neutral", "message 12", "perche", "zzz", "ok"][i % 6];
                let t = std::time::Instant::now();
                db.search_all(q).unwrap();
                t.elapsed().as_secs_f64() * 1000.0
            }).collect();
            ms.sort_by(f64::total_cmp);
            ms[94]
        };
        if let Ok(src) = std::env::var("SEARCH_DB") {
            let path = file("speed-copy");
            std::fs::copy(src, &path).unwrap();
            let t = std::time::Instant::now();
            let db = Db::open(&path).unwrap();
            println!("copy: open with rebuild {:.0} ms, search p95 {:.2} ms", t.elapsed().as_secs_f64() * 1000.0, p95(&db));
            let t = std::time::Instant::now();
            drop(db);
            let db = Db::open(&path).unwrap();
            println!("copy: second open {:.0} ms", t.elapsed().as_secs_f64() * 1000.0);
            drop(db);
            let _ = std::fs::remove_file(&path);
        }
        let path = file("speed");
        let db = Db::open(&path).unwrap();
        let (a, _) = two_bots(&db);
        let t = std::time::Instant::now();
        {
            let mut c = db.c();
            let tx = c.transaction().unwrap();
            let words = ["deploy", "server", "perché", "build", "test", "fallito", "ok", "review", "task", "memoria"];
            for i in 0..200_000usize {
                let text = format!("message {i} {} {} {} lorem ipsum dolor sit amet", words[i % 10], words[i * 7 % 10], words[i * 3 % 10]);
                tx.execute("INSERT INTO messages (bot_id, role, text, created_at) VALUES (?, 'user', ?, ?)", params![a, text, i as i64]).unwrap();
            }
            tx.commit().unwrap();
        }
        println!("200k: insert with triggers {:.0} ms", t.elapsed().as_secs_f64() * 1000.0);
        db.c().execute("DELETE FROM kv WHERE key = 'fts_built'", []).unwrap();
        drop(db);
        let t = std::time::Instant::now();
        let db = Db::open(&path).unwrap();
        println!("200k: open with rebuild {:.0} ms, search p95 {:.2} ms", t.elapsed().as_secs_f64() * 1000.0, p95(&db));
        let _ = std::fs::remove_file(&path);
    }

    /// From older versions: their routines don't catch up, the next start keeps the choice, and the version before still adds routines.
    #[test]
    fn no_routine_that_was_there_catches_up() {
        let path = std::env::temp_dir().join(format!("botd-catch-up-{}.sqlite", std::process::id()));
        for schema in [include_str!("../tests/old_schema.sql"), include_str!("../tests/release_schema.sql")] {
            let _ = std::fs::remove_file(&path);
            let c = Connection::open(&path).unwrap();
            c.execute_batch(schema).unwrap();
            c.execute("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES ('b', 'B', '', '', 'claude', 1)", []).unwrap();
            let add = "INSERT INTO routines (id, bot_id, name, cron, instruction, created_at) VALUES (?, 'b', 'Same', 'not a cron', 'i', 1)";
            c.execute(add, ["was"]).unwrap();
            c.execute(add, ["on"]).unwrap();
            drop(c);
            let db = Db::open(&path).unwrap();
            assert!(db.routines(Some("b")).iter().all(|r| !r.catch_up));
            db.set_catch_up("on", true);
            db.c().execute(add, ["by-the-old-version"]).unwrap();
            drop(db);
            let db = Db::open(&path).unwrap();
            assert_eq!(["was", "on", "by-the-old-version"].map(|id| db.routine(id).unwrap().catch_up), [false, true, false]);
        }
        std::fs::remove_file(&path).unwrap();
    }

    /// A server killed while a routine starts: it hasn't run, so the next check starts it, in the same minute too.
    #[test]
    fn a_routine_stopped_halfway_has_not_run() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        db.c().execute("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES ('b', 'B', '', '', 'claude', 1)", []).unwrap();
        let r = db.test_routine("b", "n", "* * * * *", "i", "always");
        let start = || db.start_run(&r, "t", "done", Some("report"), Start::Due, Some(7));
        let left = || (db.routine(&r.id).unwrap().last_run_at, db.c().query_row("SELECT count(*) FROM messages", [], |r| r.get::<_, i64>(0)).unwrap());
        db.c().execute_batch("CREATE TRIGGER cut BEFORE INSERT ON messages WHEN NEW.role = 'bot' BEGIN SELECT RAISE(ABORT, 'cut'); END").unwrap();
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(start)).is_err());
        assert_eq!(left(), (None, 0));
        db.c().execute_batch("DROP TRIGGER cut").unwrap();
        let (msg, answer) = start().unwrap();
        assert_eq!((left(), answer.unwrap().reply_to), ((Some(7), 2), Some(msg.id)));
    }

    /// "Run now" and the catch-up take the same skipped run: one of them, in either order.
    #[test]
    fn a_skipped_run_starts_once() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        db.c().execute("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES ('b', 'B', '', '', 'claude', 1)", []).unwrap();
        // `r` is the copy cron read before noting the skipped run.
        let skipped = || {
            let id = db.test_routine("b", "n", "0 8 * * *", "i", "always").id;
            db.set_catch_up(&id, true);
            let r = db.routine(&id).unwrap();
            db.skip_runs(&[(&id, 1)], 1);
            r
        };
        let start = |r: &Routine, how| db.start_run(r, "t", "queued", None, how, None).is_some();
        let r = skipped();
        assert_eq!([Start::RunNow, Start::CatchUp, Start::RunNow].map(|s| start(&r, s)), [true, false, false]);
        let r = skipped();
        assert_eq!([Start::CatchUp, Start::RunNow, Start::CatchUp].map(|s| start(&r, s)), [true, false, false]);
        assert_eq!([Start::Due, Start::Due].map(|s| start(&r, s)), [true, true], "the ordinary ones don't depend on it");
        let r = skipped();
        db.set_catch_up(&r.id, false);
        assert_eq!([Start::CatchUp, Start::RunNow].map(|s| start(&r, s)), [false, true], "unticked meanwhile: only by hand");
        let r = skipped();
        db.c().execute("UPDATE routines SET enabled = 0 WHERE id = ?", [&r.id]).unwrap();
        assert_eq!([Start::CatchUp, Start::RunNow].map(|s| start(&r, s)), [false, false], "paused meanwhile");
        let messages: i64 = db.c().query_row("SELECT count(*) FROM messages", [], |r| r.get(0)).unwrap();
        assert_eq!(messages, 5);
    }

    /// An older database gets the table empty, a second start keeps what is in it, and only what is past its time goes.
    #[test]
    fn the_activity_of_a_day_starts_with_what_was_going_on() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let day = 86_400_000;
        for (run, does, at) in [(1, "coding", 10), (2, "reading", 2 * day - 50), (2, "testing", 2 * day - 40), (3, "coding", 2 * day - 30), (3, "end", 2 * day - 30), (2, "thinking", 2 * day), (4, "thinking", 2 * day + 5), (4, "end", 2 * day + 5), (5, "coding", 2 * day + 11)] {
            db.add_activity(run, "b", does, at);
        }
        // Not the one that was over, nor one with no word for a day (it was cut off).
        assert_eq!(json!(db.activity(2 * day, 2 * day + 10).unwrap()), json!([[2, "testing", 2 * day - 40], [2, "thinking", 2 * day], [4, "thinking", 2 * day + 5], [4, "end", 2 * day + 5]]));
    }

    #[test]
    fn an_older_database_gets_the_activity_history() {
        let path = std::env::temp_dir().join(format!("botd-activity-{}.sqlite", std::process::id()));
        for schema in [include_str!("../tests/old_schema.sql"), include_str!("../tests/release_schema.sql")] {
            let _ = std::fs::remove_file(&path);
            let c = Connection::open(&path).unwrap();
            c.execute_batch(schema).unwrap();
            c.execute("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES ('b', 'B', '', '', 'claude', 1)", []).unwrap();
            c.execute("INSERT INTO messages (id, bot_id, role, text, created_at) VALUES (7, 'b', 'user', 'hi', 1)", []).unwrap();
            drop(c);
            let n = |db: &Db, sql: &str| db.c().query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
            let db = Db::open(&path).unwrap();
            assert_eq!(n(&db, "SELECT count(*) FROM activity"), 0);
            db.add_activity(7, "b", "thinking", 100);
            db.add_activity(7, "b", "end", 200);
            // The same run failing later than it was dismissed shows again.
            db.dismiss_failed(&[("b".into(), 7), ("b".into(), 8)], 150).unwrap();
            db.dismiss_failed(&[("b".into(), 7)], 200).unwrap();
            assert_eq!((db.dismissed("b", 7, 200), db.dismissed("b", 7, 201), db.dismissed("c", 7, 1)), (true, false, false));
            drop(db);
            let db = Db::open(&path).unwrap();
            db.prune_activity(200);
            assert_eq!((db.dismissed("b", 7, 1), db.dismissed("b", 8, 1)), (true, false), "old ones go");
            db.add_bubble("b", Some(7), "nope", None, true).unwrap();
            db.prune_activity(201);
            assert!(db.dismissed("b", 7, 1), "its chat still ends with that failure");
            db.add_bubble("b", Some(9), "fine", None, false).unwrap();
            db.prune_activity(201);
            assert!(!db.dismissed("b", 7, 1), "it went on");
            db.add_activity(7, "b", "end", 200);
            assert_eq!((n(&db, "SELECT count(*) FROM activity"), n(&db, "SELECT at FROM activity"), n(&db, "SELECT count(*) FROM messages WHERE id = 7")), (1, 200, 1));
        }
        std::fs::remove_file(&path).unwrap();
    }

    /// An update never turns night work on, and the version before still adds tasks.
    #[test]
    fn an_older_database_gets_night_work_turned_off() {
        let path = std::env::temp_dir().join(format!("botd-night-{}.sqlite", std::process::id()));
        for schema in [include_str!("../tests/old_schema.sql"), include_str!("../tests/release_schema.sql")] {
            let _ = std::fs::remove_file(&path);
            Connection::open(&path).unwrap().execute_batch(schema).unwrap();
            for _ in 0..2 {
                let db = Db::open(&path).unwrap();
                let n = |sql: &str| db.c().query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
                assert_eq!(n("SELECT count(*) FROM kv WHERE key LIKE '%night%'"), 0);
                assert_eq!(n("SELECT (SELECT count(*) FROM night_jobs) + (SELECT count(*) FROM night_log) + (SELECT count(*) FROM night_weeks) + (SELECT count(*) FROM tasks WHERE night IS NOT NULL)"), 0);
            }
        }
        std::fs::remove_file(&path).unwrap();
    }

    /// From the last release: its Bots keep their connectors, new ones have none, the next start changes nothing,
    /// and the version before still reads and adds Bots.
    #[test]
    fn connectors_stay_on_only_for_the_bots_that_were_there() {
        let path = std::env::temp_dir().join(format!("botd-connectors-{}.sqlite", std::process::id()));
        for schema in [include_str!("../tests/old_schema.sql"), include_str!("../tests/release_schema.sql")] {
            let _ = std::fs::remove_file(&path);
            Connection::open(&path).unwrap().execute_batch(schema).unwrap();
            let add = "INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES (?, 'Same', '', '', 'claude', 1)";
            Connection::open(&path).unwrap().execute(add, ["was"]).unwrap();
            let db = Db::open(&path).unwrap();
            assert!(db.bots().iter().all(|b| b.connectors));
            let new = db.create_bot("New", "c", "s", "claude", None, false).id;
            db.update_bot("was", BotPatch { connectors: Some(false), ..Default::default() });
            db.c().execute(add, ["by-the-old-version"]).unwrap();
            drop(db);
            let db = Db::open(&path).unwrap();
            let on = |id: &str| db.bot(id).unwrap().connectors;
            assert!(!on(&new) && !on("was") && on("by-the-old-version"));
        }
        std::fs::remove_file(&path).unwrap();
    }

    /// A database of a version before `bots.look`, with Bots, names, chats and routines in it: nothing changes but the new column, empty.
    /// The next start changes nothing, and the version before still reads, changes and adds Bots.
    #[test]
    fn a_look_is_added_to_a_full_database_and_nothing_else_changes() {
        let path = std::env::temp_dir().join(format!("botd-look-{}.sqlite", std::process::id()));
        let rows = |c: &Connection, sql: &str| -> Vec<Vec<rusqlite::types::Value>> {
            let mut q = c.prepare(sql).unwrap();
            let n = q.column_count();
            q.query_map([], |r| (0..n).map(|i| r.get(i)).collect()).unwrap().collect::<Result<_, _>>().unwrap()
        };
        const OLD: &str = "id, name, color, shape, harness, model, effort, profile, person, people, connectors, session_id, primary_bot, hidden, unread, created_at";
        for schema in [include_str!("../tests/old_schema.sql"), include_str!("../tests/release_schema.sql")] {
            let _ = std::fs::remove_file(&path);
            Connection::open(&path).unwrap().execute_batch(schema).unwrap();
            // As the version before this left it.
            drop(Db::open(&path).unwrap());
            let c = Connection::open(&path).unwrap();
            c.execute_batch(
                r#"ALTER TABLE bots DROP COLUMN look;
                WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40)
                  INSERT INTO bots (id, name, color, shape, harness, person, people, hidden, connectors, created_at)
                  SELECT 'b' || i, 'Same', '#3b82f6', iif(i % 7, 'gem', 'not-a-shape'), 'claude', iif(i % 3, 'Ada ' || i, NULL), iif(i % 4, '{"2":"Gino"}', NULL), i % 2, i % 2, i FROM n;
                INSERT INTO messages (bot_id, role, text, created_at) SELECT id, 'user', 'hello ' || id, created_at FROM bots;
                INSERT INTO routines (id, bot_id, name, cron, instruction, created_at) SELECT 'r' || id, id, 'x', '0 9 * * *', 'y', 1 FROM bots;"#,
            )
            .unwrap();
            let all = |c: &Connection| [format!("SELECT {OLD} FROM bots ORDER BY id"), "SELECT id, bot_id, role, text, created_at FROM messages ORDER BY id".into(), "SELECT * FROM routines ORDER BY id".into()].map(|q| rows(c, &q));
            let was = all(&c);
            assert!(was[0].len() >= 40 && was[1].len() >= 40);
            drop(c);
            for _ in 0..2 {
                let db = Db::open(&path).unwrap();
                assert_eq!(all(&db.c()), was);
                assert!(db.bots().iter().all(|b| b.look.is_none()));
            }
            let db = Db::open(&path).unwrap();
            db.update_bot("b1", BotPatch { look: Some(Some("gem.3".into())), ..Default::default() });
            // The version before: it names its columns, and doesn't know this one.
            db.c().execute("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES ('old', 'Old', '', '', 'claude', 1)", []).unwrap();
            db.c().execute("UPDATE bots SET person = 'Eve' WHERE id = 'b1'", []).unwrap();
            drop(db);
            let db = Db::open(&path).unwrap();
            let b = db.bot("b1").unwrap();
            assert_eq!((b.look.as_deref(), b.person.as_deref(), b.shape.as_str()), (Some("gem.3"), Some("Eve"), "gem"));
            assert!(db.bot("old").unwrap().look.is_none() && db.bot("b2").unwrap().look.is_none());
        }
        std::fs::remove_file(&path).unwrap();
    }
}
