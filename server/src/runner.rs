//! Runs Bots: one message at a time per Bot, the user's first. Builds the system prompt
//! (identity, rules, memory), streams harness events to the web app, and saves replies.

use crate::adapters::{self, AbortReason, AgentEvent, RunInput};
use crate::db::{Bot, BotPatch, Db, Message, Task};
use crate::screen::{self, Screens};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{broadcast, oneshot, watch};

pub struct Config {
    pub data_dir: PathBuf,
    pub workspace: PathBuf,
    pub user_name: String,
    /// Added to PATH so Bots can run `botctl`.
    pub bin_dir: PathBuf,
    pub api_url: String,
    pub bot_token: String,
    pub run_timeout: Duration,
    pub default_harness: String,
}

struct Run {
    /// The message being worked on.
    message: i64,
    role: String,
    /// One per message: stays the same if the harness has to start twice.
    abort: watch::Sender<AbortReason>,
    status: String,
    draft: String,
}

/// How a message ended: a task status and, unless "done", why.
type End = (&'static str, Option<String>);

const DELETED: &str = "The Bot was deleted.";
const ARRIVES: &str = "Finish your turn now: don't wait or check on it. The result will arrive as a new message.";

#[derive(Default)]
struct BotState {
    queue: VecDeque<Message>,
    draining: bool,
    run: Option<Run>,
}

pub struct App {
    pub db: Db,
    pub cfg: Config,
    /// Every live update for the web app, as JSON text.
    pub tx: broadcast::Sender<String>,
    /// Each Bot's screen. None when this server has no display tools.
    pub screens: Option<Screens>,
    bots: Mutex<HashMap<String, BotState>>,
    /// Bots waiting on `botctl ask` or `botctl handoff`, by the message's id.
    waiters: Mutex<HashMap<i64, oneshot::Sender<String>>>,
    closing: AtomicBool,
}

impl App {
    pub fn new(db: Db, cfg: Config, screens: Option<Screens>) -> Arc<App> {
        Arc::new(App { db, cfg, tx: broadcast::channel(1024).0, screens, bots: Mutex::default(), waiters: Mutex::default(), closing: AtomicBool::new(false) })
    }

    pub fn is_running(&self, bot_id: &str) -> bool {
        self.state().get(bot_id).is_some_and(|s| s.run.is_some())
    }

    pub fn send(&self, v: Value) {
        let _ = self.tx.send(v.to_string());
    }

    fn state(&self) -> std::sync::MutexGuard<'_, HashMap<String, BotState>> {
        self.bots.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What the web app sees for a Bot.
    pub fn bot_view(&self, b: &Bot) -> Value {
        let preview = self.db.last_message(&b.id).map(|m| {
            let t: String = m.text.chars().filter(|c| !"#*_`>[]".contains(*c)).collect();
            let t = adapters::short(&t);
            if t.is_empty() { m.question.and_then(|q| q["title"].as_str().map(String::from)).unwrap_or_default() } else { t }
        });
        let mut v = json!({
            "id": b.id, "name": b.name, "color": b.color, "shape": b.shape, "harness": b.harness, "model": b.model, "effort": b.effort,
            "primary": b.primary, "hidden": b.hidden, "unread": b.unread, "preview": preview.unwrap_or_default(), "working": false,
        });
        if let Some(run) = self.state().get(&b.id).and_then(|s| s.run.as_ref()) {
            v["working"] = json!(true);
            v["status"] = json!(run.status);
            v["draft"] = json!(run.draft);
        }
        v
    }

    pub fn push_bot(&self, id: &str) {
        if let Some(b) = self.db.bot(id) {
            self.send(json!({ "type": "bot", "bot": self.bot_view(&b) }));
        }
    }

    pub fn push_message(&self, m: &Message) {
        let bot = self.db.bot(&m.bot_id).map(|b| self.bot_view(&b));
        self.send(json!({ "type": "message", "message": m, "bot": bot }));
    }

    pub fn bot_dir(&self, id: &str) -> PathBuf {
        self.cfg.data_dir.join("bots").join(id)
    }
    fn memory_file(&self, id: &str) -> PathBuf {
        self.bot_dir(id).join("MEMORY.md")
    }
    fn user_file(&self) -> PathBuf {
        self.cfg.data_dir.join("USER.md")
    }

    pub fn init_bot_files(&self, bot: &Bot) {
        let _ = std::fs::create_dir_all(self.bot_dir(&bot.id));
        let mem = self.memory_file(&bot.id);
        if !mem.exists() {
            let _ = std::fs::write(&mem, format!("# {}\n\n## Job\n\nNot set yet. Ask the user.\n\n## Rules\n\n## Work log\n", bot.name));
        }
        let user = self.user_file();
        if !user.exists() {
            let _ = std::fs::write(&user, format!("# About the user\n\n- Name: {}\n", self.cfg.user_name));
        }
    }

    pub fn enqueue(self: &Arc<Self>, msg: Message) {
        let bot_id = msg.bot_id.clone();
        let mut st = self.state();
        let s = st.entry(bot_id.clone()).or_default();
        insert(&mut s.queue, msg);
        if !s.draining {
            s.draining = true;
            tokio::spawn(self.clone().drain(bot_id));
        }
    }

    async fn drain(self: Arc<Self>, bot_id: String) {
        loop {
            // The previous run ends and the next one begins under one lock: nothing is dropped,
            // and whoever looks for a message finds it either queued or running.
            let (msg, abort) = {
                let mut st = self.state();
                let Some(s) = st.get_mut(&bot_id) else { return };
                s.run = None;
                if self.closing.load(Ordering::SeqCst) {
                    return; // left as is: the next start picks it up
                }
                let Some(msg) = s.queue.pop_front() else {
                    st.remove(&bot_id);
                    self.send(json!({ "type": "status", "botId": bot_id, "working": false }));
                    return;
                };
                let abort = watch::channel(None).0;
                s.run = Some(Run { message: msg.id, role: msg.role.clone(), abort: abort.clone(), status: "Thinking".into(), draft: String::new() });
                self.send(json!({ "type": "status", "botId": bot_id, "working": true, "status": "Thinking" }));
                (msg, abort)
            };
            let timeout = self.cfg.run_timeout;
            let timer = tokio::spawn({
                let abort = abort.clone();
                async move {
                    tokio::time::sleep(timeout).await;
                    abort.send_if_modified(|r| r.get_or_insert("timeout") == &"timeout");
                }
            });
            let mut end: End = ("failed", Some(DELETED.into()));
            if let Some(bot) = self.db.bot(&bot_id) {
                end = self.run_one(bot, &msg, abort.subscribe()).await;
            }
            timer.abort();
            if self.closing.load(Ordering::SeqCst) {
                continue; // left "running": the next start reports it
            }
            if msg.role == "peer" {
                self.finish_task(msg.id, end);
            } else {
                self.db.set_status(msg.id, "done");
            }
        }
    }

    async fn run_one(self: &Arc<Self>, mut bot: Bot, msg: &Message, abort: watch::Receiver<AbortReason>) -> End {
        self.db.start(msg.id).unwrap();
        if adapters::get(&bot.harness).is_none() {
            return self.fail(&bot.id, msg.id, "failed", format!("Unknown harness \"{}\".", bot.harness));
        }
        self.init_bot_files(&bot);
        let from = || msg.from_bot.as_deref().and_then(|id| self.db.bot(id)).map(|b| format!("{} (id {})", b.name, b.id)).unwrap_or("another Bot".into());
        let prompt = match msg.role.as_str() {
            "routine" => format!("(Scheduled routine) {}", msg.text),
            "peer" => format!("(Task #{} from {}, another Bot. Your reply goes back to them, not the user.)\n\n{}", msg.id, from(), msg.text),
            "reply" => format!("{}\n\n{}", self.result_header(msg, &from()), msg.text),
            _ => msg.text.clone(),
        };

        for attempt in 0..2 {
            let mut env = HashMap::from([
                ("BOT_ID".to_string(), bot.id.clone()),
                ("BOT_API".to_string(), self.cfg.api_url.clone()),
                ("BOT_TOKEN".to_string(), self.cfg.bot_token.clone()),
            ]);
            let path = std::env::var("PATH").unwrap_or_default();
            env.insert("PATH".into(), format!("{}:{path}", self.cfg.bin_dir.display()));
            if let Some(screens) = &self.screens
                && let Some(info) = screens.ensure(&bot.id, |id| self.is_running(id)).await
            {
                env.extend(screen::bot_env(&info, &bot.id, &self.bot_dir(&bot.id)));
            }
            let input = RunInput {
                prompt: prompt.clone(),
                system: self.system_prompt(&bot),
                session_id: bot.session_id.clone(),
                cwd: self.cfg.workspace.clone(),
                model: bot.model.clone(),
                effort: bot.effort.clone(),
                env,
                state_dir: self.bot_dir(&bot.id),
            };

            let mut errors: Vec<String> = Vec::new();
            let mut replies = 0;
            let id = bot.id.clone();
            adapters::run(adapters::get(&bot.harness).unwrap(), input, abort.clone(), |e| match e {
                AgentEvent::Session(s) => {
                    if self.db.bot(&id).and_then(|b| b.session_id).as_deref() != Some(&s) {
                        self.db.update_bot(&id, BotPatch { session_id: Some(Some(s)), ..Default::default() });
                    }
                }
                AgentEvent::TextDelta(t) => {
                    let draft = self.with_run(&id, |r| { r.draft.push_str(&t); r.draft.clone() });
                    self.send(json!({ "type": "draft", "botId": id, "text": draft }));
                }
                AgentEvent::Text(t) => {
                    self.with_run(&id, |r| r.draft.clear());
                    replies += 1;
                    self.say(&id, msg.id, &t, false);
                }
                AgentEvent::Tool { name, detail } => {
                    let status = tool_label(&name, &detail);
                    self.with_run(&id, |r| r.status = status.clone());
                    self.send(json!({ "type": "status", "botId": id, "working": true, "status": status }));
                }
                AgentEvent::Error(m) => errors.push(m),
                AgentEvent::Recovered => errors.clear(),
            })
            .await;
            // The stream may have ended without a final block: keep what was streamed.
            let draft = self.with_run(&id, |r| std::mem::take(&mut r.draft));
            if !draft.trim().is_empty() {
                replies += 1;
                self.say(&id, msg.id, &draft, false);
            }

            // The harness lost its session (e.g. its files were wiped): start fresh once.
            let lost = errors.iter().any(|m| {
                let m = m.to_lowercase();
                m.contains("no conversation found")
                    || ((m.contains("session") || m.contains("conversation"))
                        && (m.contains("not found") || m.contains("no such") || m.contains("does not exist")))
            });
            if lost && bot.session_id.is_some() && replies == 0 && attempt == 0 {
                self.db.update_bot(&id, BotPatch { session_id: Some(None), ..Default::default() });
                bot.session_id = None;
                continue;
            }

            return match *abort.borrow() {
                Some("shutdown") => ("interrupted", None),
                Some("deleted") => ("failed", Some(DELETED.into())),
                Some("stopped") => self.fail(&id, msg.id, "cancelled", "Stopped.".into()),
                Some("timeout") => {
                    let mins = self.cfg.run_timeout.as_secs() / 60;
                    self.fail(&id, msg.id, "failed", format!("I hit the {mins} minute limit for one task and stopped."))
                }
                _ if !errors.is_empty() => self.fail(&id, msg.id, "failed", errors.join("\n\n")),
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

    fn fail(&self, bot_id: &str, message: i64, status: &'static str, why: String) -> End {
        self.say(bot_id, message, &why, true);
        (status, Some(why))
    }

    /// Tells the asker what this result is about: their question, and the request it serves.
    fn result_header(&self, msg: &Message, from: &str) -> String {
        let Some(task) = msg.reply_to.and_then(|id| self.db.task(id)) else {
            return format!("(Reply from {from} to what you asked earlier. Tell the user what matters.)");
        };
        let quote = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(300).collect::<String>();
        let asked = task.text.map(|t| format!(" You asked: \"{}\".", quote(&t))).unwrap_or_default();
        let request = self.db.request(task.origin_id).map(|m| format!(" It belongs to this request: \"{}\".", quote(&m.text)));
        format!(
            "(Result of task #{} from {from}: {}.{asked}{} Tell the user what matters, or delegate the next step.)",
            task.id,
            task.status,
            request.unwrap_or_default()
        )
    }

    fn with_run<T: Default>(&self, bot_id: &str, f: impl FnOnce(&mut Run) -> T) -> T {
        self.state().get_mut(bot_id).and_then(|s| s.run.as_mut()).map(f).unwrap_or_default()
    }

    /// Is this Bot working on a task for another Bot?
    pub fn on_task(&self, bot_id: &str) -> bool {
        self.state().get(bot_id).and_then(|s| s.run.as_ref()).is_some_and(|r| r.role == "peer")
    }

    /// Queues a task. If the same one is still open, its outcome goes where it was going:
    /// then the second value says where, and `waiter` is dropped.
    fn add_task(self: &Arc<Self>, from: &Bot, to: &Bot, text: &str, waiter: Option<oneshot::Sender<String>>) -> Result<(Message, Option<String>), String> {
        let origin = self.state().get(&from.id).and_then(|s| s.run.as_ref()).map(|r| r.message);
        // Held until the waiter is in, so the task can't end in between. See `finish_task`.
        let mut waiters = self.waiters.lock().unwrap();
        let (msg, new) = self.db.add_task(&to.id, &from.id, text, origin).map_err(|e| e.to_string())?;
        if !new {
            let already = format!("Task #{} is already with {}.", msg.id, to.name);
            match waiters.get(&msg.id) {
                Some(tx) if !tx.is_closed() => {
                    let there = "Another command is waiting for it and will print the result. It comes as a new message only if that command stops waiting.";
                    return Ok((msg, Some(format!("{already} {there}"))));
                }
                Some(_) if waiter.is_some() => {} // that client hung up with no promise made: take its place
                _ => {
                    waiters.remove(&msg.id); // from here on a message is promised
                    return Ok((msg, Some(format!("{already} {ARRIVES}"))));
                }
            }
        }
        if let Some(tx) = waiter {
            waiters.insert(msg.id, tx);
        }
        drop(waiters);
        if new {
            self.push_message(&msg);
            self.enqueue(msg.clone());
        }
        Ok((msg, None))
    }

    /// Hands a task to another Bot without waiting. Returns what to tell the asker.
    pub fn delegate(self: &Arc<Self>, from: &Bot, to: &Bot, text: &str) -> Result<String, String> {
        let busy = self.is_running(&to.id);
        let (msg, joined) = self.add_task(from, to, text, None)?;
        let queued = if busy { " They're busy, so it's in their queue." } else { "" };
        Ok(joined.unwrap_or_else(|| format!("Task #{} is with {}.{queued} {ARRIVES}", msg.id, to.name)))
    }

    /// Another Bot asks this one something. Resolves with the reply, or None if it
    /// takes longer than `wait`; then the reply is delivered to the asker later.
    /// If the same task is already open and its result goes elsewhere, says so at once.
    pub async fn ask(self: &Arc<Self>, from: &Bot, to: &Bot, text: &str, wait: Duration) -> Result<Option<String>, String> {
        let (tx, mut rx) = oneshot::channel();
        let (msg, joined) = self.add_task(from, to, text, Some(tx))?;
        if joined.is_some() {
            return Ok(joined);
        }
        if let Ok(reply) = tokio::time::timeout(wait, &mut rx).await {
            return Ok(reply.ok());
        }
        self.waiters.lock().unwrap().remove(&msg.id);
        rx.close();
        Ok(rx.try_recv().ok()) // the answer may have come at the very last moment
    }

    /// The Bot needs the user on its screen (a login, 2FA, a CAPTCHA). Posts a card
    /// with "Done" and waits for the answer, or None after `wait`; then the answer
    /// reaches the Bot later as a normal message.
    pub async fn handoff(&self, bot: &Bot, text: &str, wait: Duration) -> Option<String> {
        let q = json!({ "title": text, "options": ["Done", "I can't right now"], "handoff": true });
        let running = self.state().get(&bot.id).and_then(|s| s.run.as_ref()).map(|r| r.message);
        let m = self.db.add_bubble(&bot.id, running, "", Some(&q), false)?;
        self.db.update_bot(&bot.id, BotPatch { unread: Some(true), ..Default::default() });
        let (tx, rx) = oneshot::channel();
        self.waiters.lock().unwrap().insert(m.id, tx);
        self.push_message(&m);
        let answer = tokio::time::timeout(wait, rx).await.ok().and_then(Result::ok);
        if answer.is_none() {
            self.waiters.lock().unwrap().remove(&m.id);
        }
        answer
    }

    /// Takes the waiter for a handoff card, if its Bot is still waiting.
    pub fn take_handoff(&self, message_id: i64) -> Option<oneshot::Sender<String>> {
        let is_handoff = self.db.message(message_id).and_then(|m| m.question).is_some_and(|q| q["handoff"] == json!(true));
        if is_handoff { self.waiters.lock().unwrap().remove(&message_id) } else { None }
    }

    /// Ends a task and hands its outcome to whoever asked: the waiting `botctl ask`,
    /// or, if nobody is waiting, as a new message in the asker's queue.
    fn finish_task(self: &Arc<Self>, id: i64, (status, error): End) {
        // Held until the task has ended, so nobody joins it once its waiter is taken.
        let mut waiters = self.waiters.lock().unwrap();
        let waiter = waiters.remove(&id).filter(|tx| !tx.is_closed());
        let Some((text, reply)) = self.db.finish_task(id, status, error.as_deref(), waiter.is_none()).unwrap() else { return };
        let reply = match waiter.map(|tx| tx.send(text)) {
            Some(Err(unsent)) => self.db.add_reply(id, &unsent).unwrap(),
            _ => reply,
        };
        drop(waiters);
        if let Some(m) = reply {
            self.push_message(&m);
            self.enqueue(m);
        }
    }

    /// Saves one Bot chat bubble. A trailing ```question block becomes a choice card.
    pub fn say(&self, bot_id: &str, reply_to: i64, text: &str, error: bool) {
        let (text, question) = split_question(text);
        let Some(m) = self.db.add_bubble(bot_id, Some(reply_to), text.trim(), question.as_ref(), error) else { return };
        self.db.update_bot(bot_id, BotPatch { unread: Some(true), ..Default::default() });
        self.push_message(&m);
    }

    /// Stops the current work and drops what is queued. Results of delegated tasks stay queued,
    /// and whoever asked for a dropped task is told.
    pub fn stop(self: &Arc<Self>, bot_id: &str) {
        self.clear(bot_id, "stopped", |m| m.role != "reply", ("cancelled", Some("Stopped before it started.".into())));
    }

    /// Deletes the Bot, then ends its work: once it's gone, nothing new can be queued for it.
    pub fn delete_bot(self: &Arc<Self>, bot_id: &str) {
        self.db.delete_bot(bot_id);
        self.clear(bot_id, "deleted", |_| true, ("failed", Some(DELETED.into())));
    }

    /// Cancels an open task. If it's running, its outcome is delivered once the harness has exited.
    pub fn cancel(self: &Arc<Self>, task: &Task) -> Result<(), String> {
        {
            let mut st = self.state();
            let s = st.get_mut(&task.bot_id).ok_or("Task already finished")?;
            if let Some(r) = s.run.as_ref().filter(|r| r.message == task.id) {
                r.abort.send_if_modified(|v| v.get_or_insert("stopped") == &"stopped");
                return Ok(());
            }
            let at = s.queue.iter().position(|m| m.id == task.id).ok_or("Task already finished")?;
            s.queue.remove(at);
        }
        self.finish_task(task.id, ("cancelled", Some("Cancelled before it started.".into())));
        Ok(())
    }

    fn clear(self: &Arc<Self>, bot_id: &str, reason: &'static str, drop: impl Fn(&Message) -> bool, end: End) {
        let dropped = {
            let mut st = self.state();
            let Some(s) = st.get_mut(bot_id) else { return };
            if let Some(r) = &s.run {
                r.abort.send_if_modified(|v| v.get_or_insert(reason) == &reason);
            }
            let (dropped, kept): (VecDeque<_>, VecDeque<_>) = std::mem::take(&mut s.queue).into_iter().partition(drop);
            s.queue = kept;
            dropped
        };
        for m in dropped {
            if m.role == "peer" {
                self.finish_task(m.id, end.clone());
            } else {
                self.db.set_status(m.id, "done");
            }
        }
    }

    /// Kills running agents. Queued messages run after the restart.
    pub fn shutdown(&self) {
        self.closing.store(true, Ordering::SeqCst);
        for s in self.state().values() {
            if let Some(r) = &s.run {
                r.abort.send_if_modified(|v| v.get_or_insert("shutdown") == &"shutdown");
            }
        }
    }

    pub fn is_idle(&self) -> bool {
        self.state().values().all(|s| s.run.is_none())
    }

    /// After a restart: queued messages run. Interrupted ones are reported, not
    /// re-run, because re-running could repeat actions like sending an email.
    pub fn recover(self: &Arc<Self>) {
        let mut pending = self.db.pending(); // before anything below queues more
        pending.sort_by_key(rank); // the first one queued starts right away
        for id in self.db.lost_tasks() {
            self.finish_task(id, ("failed", Some(DELETED.into())));
        }
        for m in pending {
            if m.status.as_deref() != Some("running") {
                self.enqueue(m);
            } else if m.role == "peer" {
                let why = "A server restart interrupted this task. Part of it may already be done: check the real state before asking again.";
                let end = self.fail(&m.bot_id, m.id, "interrupted", why.into());
                self.finish_task(m.id, end);
            } else {
                self.db.set_status(m.id, "done");
                let text = match m.reply_to {
                    Some(task) => format!("A server restart interrupted me while I was handling the result of task #{task}. The result is saved: `botctl task {task}`."),
                    None => "A server restart interrupted me before I finished. Send it again if you still need it.".into(),
                };
                self.say(&m.bot_id, m.id, &text, true);
            }
        }
    }

    fn system_prompt(&self, bot: &Bot) -> String {
        let read = |p: PathBuf| std::fs::read_to_string(p).unwrap_or_default().trim().to_string();
        let others: Vec<String> =
            self.db.bots().iter().filter(|b| b.id != bot.id).map(|b| format!("- {} (id {})", b.name, b.id)).collect();
        let primary = if bot.primary {
            " You are their primary Bot: their main point of contact. You help them decide which Bot should own which job."
        } else {
            ""
        };
        format!(
            r#"You are {name}, an AI teammate of {user}.{primary}
They talk to you in a chat app, like messaging a coworker. Finish work end to end.

## Your computer
- You run on a Linux computer shared with the user's other Bots. Your working folder is {ws}.
- Files, browser sign-ins, and credentials on it are shared by all Bots. Keep durable work in clear project folders.

## Memory
- Your memory file: {mem_path}. It holds your job, the user's rules and preferences for you, and a short dated log of important work.
- Shared facts about the user, used by every Bot: {user_path}. Name, time zone, and similar.
- Update these files yourself when you learn something lasting, without asking. Keep them short. Never store passwords, keys, or card numbers.
- Current contents:
<memory>
{mem}
</memory>
<user>
{user_facts}
</user>

## Routines
- For recurring or scheduled work, use `{botctl}`. Run `{botctl} help` to see how.
{screen}
## Style
- Reply like a teammate in chat: short, plain English. Markdown is fine.
- Each separate text block you write is shown as its own chat bubble. Before long work, send a one-line heads-up.
- Ask before anything you can't undo: sending messages, publishing, deleting, paying.
- To ask a multiple-choice question, end your reply with this block, and nothing after it:
```question
{{"title": "Your question?", "options": ["First", "Second", "Third"]}}
```

## Other Bots
{others}
- To hand another Bot a task, run: {botctl} delegate "<Bot name or id>" "<task>". It returns at once. Then finish your turn: the result arrives later as a new message.{delegate}
- Never wait for a task or check on it in a loop. `{botctl} tasks` lists what you handed out, `{botctl} task <id>` shows one in full, `{botctl} cancel <id>` stops it.
- Only for a quick question you need answered right now, or while you work on a task for another Bot: {botctl} ask --wait "<Bot name or id>" "<message>". It prints their reply. Give the command a long timeout (10 minutes). If they take longer, their reply arrives later as a new message.
- Only loop in another Bot when the user asks or it clearly helps. Never ask the Bot that is asking you.

Current time: {now}."#,
            name = bot.name,
            // Full path: some harnesses run commands in a login shell that resets PATH.
            botctl = self.cfg.bin_dir.join("botctl").display(),
            screen = if self.screens.is_some() { screen_prompt(&self.cfg.bin_dir.join("botctl").display().to_string()) } else { String::new() },
            user = self.cfg.user_name,
            ws = self.cfg.workspace.display(),
            mem_path = self.memory_file(&bot.id).display(),
            user_path = self.user_file().display(),
            mem = read(self.memory_file(&bot.id)),
            user_facts = read(self.user_file()),
            delegate = if bot.primary { " Delegate long work, so you stay free for the user." } else { "" },
            others = if others.is_empty() { "None yet.".into() } else { others.join("\n") },
            now = chrono::Local::now().format("%A, %B %-d, %Y, %H:%M (UTC%:z)"),
        )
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

/// How to use the Bot's screen. Tools are plain CLIs, so this works on every harness.
fn screen_prompt(botctl: &str) -> String {
    format!(
        r#"
## Your screen
- You have your own screen with a browser. The user can watch it live and take over.
- Prefer APIs and command-line tools. Use the browser for sites that have no API.
- Websites: `agent-browser`. Before your first use in a task, run `agent-browser skills get core` and follow it, with one exception: your session and browser profile are already set for you, so never pass `--session`, `--profile`, or `--headed`, and never create other sessions. Your sign-ins persist between tasks.
- Desktop apps: `agent-desktop`. Before your first use, run `agent-desktop skills get desktop`.
- When you need the user on your screen (a login, 2FA code, CAPTCHA, or payment check), run: {botctl} handoff "<what you need, in one line>". It waits until they finish, so give the command a 10 minute timeout. Never ask for passwords in chat.
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queue_order() {
        let msg = |id, role: &str| Message {
            id, bot_id: "a".into(), role: role.into(), text: String::new(), question: None, error: false,
            status: None, from_bot: None, reply_to: None, created_at: 0,
        };
        let mut q = VecDeque::new();
        for (id, role) in [(1, "routine"), (2, "reply"), (3, "user"), (4, "peer"), (5, "routine"), (6, "user"), (7, "reply")] {
            insert(&mut q, msg(id, role));
        }
        assert_eq!(q.iter().map(|m| m.id).collect::<Vec<_>>(), [3, 6, 2, 4, 7, 1, 5]);
    }
}
