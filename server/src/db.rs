//! SQLite storage: Bots, messages, routines. One connection behind a mutex;
//! every call is short.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;

#[derive(Clone, Serialize)]
pub struct Bot {
    pub id: String,
    pub name: String,
    pub color: String,
    pub shape: String,
    pub harness: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    #[serde(skip)]
    pub session_id: Option<String>,
    pub primary: bool,
    pub hidden: bool,
    pub unread: bool,
    pub created_at: i64,
}

#[derive(Clone, Serialize)]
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
    /// For "bot": the message it answers. For "reply": the "peer" message that asked.
    #[serde(rename = "replyTo")]
    pub reply_to: Option<i64>,
    #[serde(rename = "at")]
    pub created_at: i64,
}

/// Work one Bot handed to another. Its id is the id of the "peer" message that carries it.
#[derive(Clone, Serialize)]
pub struct Task {
    pub id: i64,
    /// Who does it.
    #[serde(rename = "bot")]
    pub bot_id: String,
    /// Who gets the result.
    #[serde(rename = "asker")]
    pub asker_id: String,
    /// The message the asker was working on.
    #[serde(rename = "origin")]
    pub origin_id: Option<i64>,
    /// "queued" | "running" | "done" | "failed" | "cancelled" | "interrupted"
    pub status: String,
    /// None once the Bot, and its messages, are deleted.
    pub text: Option<String>,
    /// What the Bot answered, also partially.
    pub result: Option<String>,
    pub error: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: i64,
    #[serde(rename = "startedAt")]
    pub started_at: Option<i64>,
    #[serde(rename = "finishedAt")]
    pub finished_at: Option<i64>,
}

/// A task's outcome: what to tell the asker, and the "reply" message if one was queued.
pub type Outcome = (String, Option<Message>);

/// Prompts are one process argument, which Linux limits to 128 KB.
const MAX_REPLY: usize = 20_000;

#[derive(Clone, Serialize)]
pub struct Routine {
    pub id: String,
    pub bot_id: String,
    pub name: String,
    pub cron: String,
    pub instruction: String,
    pub enabled: bool,
    pub last_run_at: Option<i64>,
    pub created_at: i64,
}

#[derive(Default)]
pub struct BotPatch {
    pub name: Option<String>,
    pub color: Option<String>,
    pub shape: Option<String>,
    pub harness: Option<String>,
    pub model: Option<Option<String>>,
    pub effort: Option<Option<String>>,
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
        session_id: r.get("session_id")?,
        primary: r.get("primary_bot")?,
        hidden: r.get("hidden")?,
        unread: r.get("unread")?,
        created_at: r.get("created_at")?,
    })
}

fn message_row(r: &Row) -> rusqlite::Result<Message> {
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
        created_at: r.get("created_at")?,
    })
}

fn task_row(r: &Row) -> rusqlite::Result<Task> {
    Ok(Task {
        id: r.get("id")?,
        bot_id: r.get("bot_id")?,
        asker_id: r.get("asker_id")?,
        origin_id: r.get("origin_id")?,
        status: r.get("status")?,
        text: r.get("text")?,
        result: r.get("result")?,
        error: r.get("error")?,
        created_at: r.get("created_at")?,
        started_at: r.get("started_at")?,
        finished_at: r.get("finished_at")?,
    })
}

fn routine_row(r: &Row) -> rusqlite::Result<Routine> {
    Ok(Routine {
        id: r.get("id")?,
        bot_id: r.get("bot_id")?,
        name: r.get("name")?,
        cron: r.get("cron")?,
        instruction: r.get("instruction")?,
        enabled: r.get("enabled")?,
        last_run_at: r.get("last_run_at")?,
        created_at: r.get("created_at")?,
    })
}

fn get_message(c: &Connection, id: i64) -> rusqlite::Result<Message> {
    c.query_row("SELECT * FROM messages WHERE id = ?", [id], message_row)
}

const GET_TASK: &str = "SELECT t.*, m.text FROM tasks t LEFT JOIN messages m ON m.id = t.id";

/// A queued message from another Bot: "peer" or "reply".
fn add_queued(c: &Connection, bot_id: &str, role: &str, text: &str, from_bot: &str, reply_to: Option<i64>) -> rusqlite::Result<Message> {
    c.execute(
        "INSERT INTO messages (bot_id, role, text, status, from_bot, reply_to, created_at) VALUES (?, ?, ?, 'queued', ?, ?, ?)",
        params![bot_id, role, text, from_bot, reply_to, now()],
    )?;
    get_message(c, c.last_insert_rowid())
}

fn add_reply(c: &Connection, id: i64, text: &str) -> rusqlite::Result<Option<Message>> {
    let of = "SELECT t.asker_id, t.bot_id FROM tasks t JOIN bots b ON b.id = t.asker_id WHERE t.id = ?";
    let ids: Option<(String, String)> = c.query_row(of, [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    ids.map(|(asker, bot)| add_queued(c, &asker, "reply", text, &bot, Some(id))).transpose()
}

/// A chat bubble of the Bot, which the user hasn't read yet.
fn add_bubble(c: &Connection, bot_id: &str, reply_to: Option<i64>, text: &str, question: Option<&Value>, error: bool) -> rusqlite::Result<Message> {
    c.execute(
        "INSERT INTO messages (bot_id, role, text, question, error, reply_to, created_at) VALUES (?, 'bot', ?, ?, ?, ?, ?)",
        params![bot_id, text, question.map(|q| q.to_string()), error, reply_to, now()],
    )?;
    let id = c.last_insert_rowid();
    c.execute("UPDATE bots SET unread = 1 WHERE id = ?", [bot_id])?;
    get_message(c, id)
}

/// Ends a task, once: None if it had already ended. With `reply`, queues the outcome for the asker.
fn finish_task(c: &Connection, id: i64, status: &str, error: Option<&str>, reply: bool) -> rusqlite::Result<Option<Outcome>> {
    let open = "SELECT bot_id FROM tasks WHERE id = ? AND status IN ('queued', 'running')";
    let Some(bot_id) = c.query_row(open, [id], |r| r.get::<_, String>(0)).optional()? else { return Ok(None) };
    let result = {
        let bubbles = "SELECT text FROM messages WHERE bot_id = ? AND id > ?2 AND reply_to = ?2 AND role = 'bot' AND NOT error AND text != '' ORDER BY id";
        let mut s = c.prepare(bubbles)?;
        s.query_map(params![bot_id, id], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?.join("\n\n")
    };
    c.execute("UPDATE tasks SET status = ?, result = ?, error = ?, finished_at = ? WHERE id = ?", params![status, result, error, now(), id])?;
    c.execute("UPDATE messages SET status = 'done' WHERE id = ?", [id])?;
    let text = reply_text(id, status, &result, error);
    let reply = if reply { add_reply(c, id, &text)? } else { None };
    Ok(Some((text, reply)))
}

/// What the asker reads: the result, or how the task ended and what it had produced.
fn reply_text(id: i64, status: &str, result: &str, error: Option<&str>) -> String {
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

impl Db {
    pub fn open(path: &std::path::Path) -> rusqlite::Result<Db> {
        let c = Connection::open(path)?;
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
        let _ = c.execute("ALTER TABLE messages ADD COLUMN from_bot TEXT", []);
        let _ = c.execute("ALTER TABLE bots ADD COLUMN effort TEXT", []);
        let _ = c.execute("ALTER TABLE messages ADD COLUMN reply_to INTEGER", []);
        c.prepare("SELECT reply_to FROM messages LIMIT 0")?; // a failed migration must stop the start
        // Work that a version without tasks left open, or closed on its own after a rollback.
        c.execute_batch(
            "INSERT INTO tasks (id, bot_id, asker_id, status, created_at)
              SELECT id, bot_id, from_bot, status, created_at FROM messages
              WHERE role = 'peer' AND status IN ('queued', 'running') AND from_bot IS NOT NULL AND id NOT IN (SELECT id FROM tasks);
            UPDATE tasks SET status = 'interrupted', error = 'Finished by a version that does not track tasks.', finished_at = 1000 * strftime('%s', 'now')
              WHERE status IN ('queued', 'running') AND id IN (SELECT id FROM messages WHERE status = 'done');",
        )?;
        Ok(Db(Mutex::new(c)))
    }

    fn c(&self) -> std::sync::MutexGuard<'_, Connection> {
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

    pub fn create_bot(&self, name: &str, color: &str, shape: &str, harness: &str, model: Option<&str>, primary: bool) -> Bot {
        let id = crate::short_id();
        self.c()
            .execute(
                "INSERT INTO bots (id, name, color, shape, harness, model, primary_bot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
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
        if let Some(v) = p.session_id { set("session_id", &v) }
        if let Some(v) = p.hidden { set("hidden", &v) }
        if let Some(v) = p.unread { set("unread", &v) }
    }

    pub fn delete_bot(&self, id: &str) {
        self.c().execute("DELETE FROM bots WHERE id = ?", [id]).unwrap();
    }

    // Messages

    pub fn messages(&self, bot_id: &str, limit: i64) -> Vec<Message> {
        let c = self.c();
        let mut s = c
            .prepare("SELECT * FROM (SELECT * FROM messages WHERE bot_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id")
            .unwrap();
        s.query_map(params![bot_id, limit], message_row).unwrap().filter_map(Result::ok).collect()
    }

    pub fn last_message(&self, bot_id: &str) -> Option<Message> {
        self.c()
            .query_row(
                "SELECT * FROM messages WHERE bot_id = ? AND role != 'routine' ORDER BY id DESC LIMIT 1",
                [bot_id],
                message_row,
            )
            .optional()
            .ok()
            .flatten()
    }

    pub fn message(&self, id: i64) -> Option<Message> {
        get_message(&self.c(), id).ok()
    }

    pub fn add_message(&self, bot_id: &str, role: &str, text: &str, question: Option<&Value>, error: bool, status: Option<&str>) -> Message {
        let c = self.c();
        c.execute(
            "INSERT INTO messages (bot_id, role, text, question, error, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![bot_id, role, text, question.map(|q| q.to_string()), error, status, now()],
        )
        .unwrap();
        get_message(&c, c.last_insert_rowid()).unwrap()
    }

    /// Saves a chat bubble of the Bot. None if the Bot no longer exists.
    pub fn add_bubble(&self, bot_id: &str, reply_to: Option<i64>, text: &str, question: Option<&Value>, error: bool) -> Option<Message> {
        add_bubble(&self.c(), bot_id, reply_to, text, question, error).ok()
    }

    // Tasks

    /// Queues a task for Bot `to`. If the same one is still open, returns that and `false`:
    /// a command repeated after a timeout must not repeat the work. Fails if `to` was deleted.
    pub fn add_task(&self, to: &str, from: &str, text: &str, origin: Option<i64>) -> rusqlite::Result<(Message, bool)> {
        let mut c = self.c();
        let tx = c.transaction()?;
        let open = "SELECT m.* FROM tasks t JOIN messages m ON m.id = t.id
                    WHERE t.status IN ('queued', 'running') AND t.bot_id = ? AND t.asker_id = ? AND m.text = ?";
        if let Some(m) = tx.query_row(open, [to, from, text], message_row).optional()? {
            return Ok((m, false));
        }
        let m = add_queued(&tx, to, "peer", text, from, None)?;
        tx.execute(
            "INSERT INTO tasks (id, bot_id, asker_id, origin_id, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)",
            params![m.id, to, from, origin, m.created_at],
        )?;
        tx.commit()?;
        Ok((m, true))
    }

    pub fn task(&self, id: i64) -> Option<Task> {
        self.c().query_row(&format!("{GET_TASK} WHERE t.id = ?"), [id], task_row).optional().ok().flatten()
    }

    /// What a Bot handed out: everything still open and the last 20 finished.
    pub fn tasks(&self, asker: &str) -> Vec<Task> {
        let c = self.c();
        let sql = format!(
            "{GET_TASK} WHERE t.asker_id = ?1 AND (t.finished_at IS NULL OR t.id IN
              (SELECT id FROM tasks WHERE asker_id = ?1 AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 20)) ORDER BY t.id"
        );
        let mut s = c.prepare(&sql).unwrap();
        s.query_map([asker], task_row).unwrap().filter_map(Result::ok).collect()
    }

    /// Open tasks whose message went away with its Bot.
    pub fn lost_tasks(&self) -> Vec<i64> {
        let c = self.c();
        let mut s = c.prepare("SELECT id FROM tasks WHERE status IN ('queued', 'running') AND id NOT IN (SELECT id FROM messages)").unwrap();
        s.query_map([], |r| r.get(0)).unwrap().filter_map(Result::ok).collect()
    }

    /// Marks a message, and the task it carries, as running.
    pub fn start(&self, id: i64) -> rusqlite::Result<()> {
        let mut c = self.c();
        let tx = c.transaction()?;
        tx.execute("UPDATE messages SET status = 'running' WHERE id = ?", [id])?;
        tx.execute("UPDATE tasks SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'", params![now(), id])?;
        tx.commit()
    }

    /// Ends a task, once: None if it had already ended. With `reply`, the outcome is queued for
    /// the asker in the same transaction, so it can't get lost.
    pub fn finish_task(&self, id: i64, status: &str, error: Option<&str>, reply: bool) -> rusqlite::Result<Option<Outcome>> {
        let mut c = self.c();
        let tx = c.transaction()?;
        let outcome = finish_task(&tx, id, status, error, reply)?;
        tx.commit()?;
        Ok(outcome)
    }

    /// Ends a message that a restart cut off: the notice in the chat, its end, and the outcome
    /// of the task it carries, all or nothing.
    pub fn interrupt(&self, m: &Message, notice: &str) -> rusqlite::Result<()> {
        let mut c = self.c();
        let tx = c.transaction()?;
        add_bubble(&tx, &m.bot_id, Some(m.id), notice, None, true)?;
        finish_task(&tx, m.id, "interrupted", Some(notice), true)?;
        tx.execute("UPDATE messages SET status = 'done' WHERE id = ?", [m.id])?;
        tx.commit()
    }

    /// Queues the outcome of a task for its asker. None if the asker was deleted.
    pub fn add_reply(&self, id: i64, text: &str) -> rusqlite::Result<Option<Message>> {
        add_reply(&self.c(), id, text)
    }

    /// The message that started it all: up from `id` through the results in between.
    pub fn request(&self, mut id: Option<i64>) -> Option<Message> {
        for _ in 0..50 {
            let m = self.message(id?)?;
            if m.role != "reply" {
                return Some(m);
            }
            id = self.task(m.reply_to?)?.origin_id;
        }
        None
    }

    pub fn set_status(&self, id: i64, status: &str) {
        self.c().execute("UPDATE messages SET status = ? WHERE id = ?", params![status, id]).unwrap();
    }

    pub fn set_question(&self, id: i64, q: &Value) {
        self.c().execute("UPDATE messages SET question = ? WHERE id = ?", params![q.to_string(), id]).unwrap();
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

    pub fn add_routine(&self, bot_id: &str, name: &str, cron: &str, instruction: &str) -> Routine {
        let id = crate::short_id();
        self.c()
            .execute(
                "INSERT INTO routines (id, bot_id, name, cron, instruction, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                params![id, bot_id, name, cron, instruction, now()],
            )
            .unwrap();
        self.routine(&id).unwrap()
    }

    pub fn update_routine(&self, id: &str, name: Option<&str>, cron: Option<&str>, instruction: Option<&str>, enabled: Option<bool>) {
        let c = self.c();
        let set = |col: &str, v: &dyn rusqlite::ToSql| {
            c.execute(&format!("UPDATE routines SET {col} = ? WHERE id = ?"), params![v, id]).unwrap();
        };
        if let Some(v) = name { set("name", &v) }
        if let Some(v) = cron { set("cron", &v) }
        if let Some(v) = instruction { set("instruction", &v) }
        if let Some(v) = enabled { set("enabled", &v) }
    }

    pub fn routine_ran(&self, id: &str, at: i64) {
        self.c().execute("UPDATE routines SET last_run_at = ? WHERE id = ?", params![at, id]).unwrap();
    }

    pub fn delete_routine(&self, id: &str) {
        self.c().execute("DELETE FROM routines WHERE id = ?", [id]).unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(name: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("botd-{}-{name}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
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
    fn migrates_old_data_once() {
        let path = file("migrate");
        Connection::open(&path).unwrap().execute_batch(include_str!("../tests/old_schema.sql")).unwrap();
        let row = |id, status: &str| (id, status.to_string(), "bbbb".to_string(), "aaaa".to_string());
        for _ in 0..3 {
            let db = Db::open(&path).unwrap();
            assert_eq!((db.bots().len(), db.messages("aaaa", 9).len(), db.messages("bbbb", 9).len()), (2, 1, 2));
            assert_eq!(tasks(&path), [row(2, "running"), row(3, "queued")]);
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
        let (task, new) = db.add_task(&ben, &ann, "tidy", None).unwrap();
        let (again, new_again) = db.add_task(&ben, &ann, "tidy", None).unwrap();
        assert_eq!((new, new_again, again.id), (true, false, task.id));
        assert!(db.add_task(&ben, &ann, "other", None).unwrap().1);
        assert!(db.add_task("gone", &ann, "tidy", None).is_err());

        db.start(task.id).unwrap();
        db.add_bubble(&ben, Some(task.id), "one", None, false);
        db.add_bubble(&ben, Some(task.id), "", Some(&serde_json::json!({})), false);
        db.add_bubble(&ben, Some(task.id), "two", None, false);
        db.add_bubble(&ben, Some(task.id), "oops", None, true);
        let (text, reply) = db.finish_task(task.id, "done", None, true).unwrap().unwrap();
        let reply = reply.unwrap();
        assert_eq!((text.as_str(), reply.bot_id, reply.reply_to), ("one\n\ntwo", ann.clone(), Some(task.id)));
        assert!(db.finish_task(task.id, "failed", Some("late"), true).unwrap().is_none());
        assert_eq!((db.task(task.id).unwrap().status, db.messages(&ann, 9).len()), ("done".into(), 1));
        assert!(db.add_task(&ben, &ann, "tidy", None).unwrap().1, "a finished task can be asked again");
    }

    #[test]
    fn an_interruption_is_recorded_whole_or_not_at_all() {
        let db = Db::open(&file("interrupt")).unwrap();
        let (ann, ben) = two_bots(&db);
        let user = db.add_message(&ann, "user", "hi", None, false, Some("running"));
        let (task, _) = db.add_task(&ben, &ann, "dig", None).unwrap();
        db.start(task.id).unwrap();
        let count = || db.messages(&ann, 9).len() + db.messages(&ben, 9).len();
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
        let ids: Vec<i64> = (0..25).map(|i| db.add_task(&ben, &ann, &i.to_string(), None).unwrap().0.id).collect();
        for id in &ids[1..24] {
            db.finish_task(*id, "done", None, false).unwrap();
        }
        let listed: Vec<i64> = db.tasks(&ann).iter().map(|t| t.id).collect();
        assert_eq!(listed, [&ids[..1], &ids[4..]].concat());
        assert!(db.tasks(&ben).is_empty());
    }

    #[test]
    fn outcome_survives_deleted_bots() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, ben) = two_bots(&db);
        let one = db.add_task(&ben, &ann, "one", None).unwrap().0.id;
        let two = db.add_task(&ann, &ben, "two", None).unwrap().0.id;
        db.delete_bot(&ben);
        assert_eq!(db.lost_tasks(), [one]);
        assert!(db.finish_task(one, "failed", Some("gone"), true).unwrap().unwrap().1.is_some());
        assert!(db.finish_task(two, "done", None, true).unwrap().unwrap().1.is_none(), "nobody left to tell");
        assert!(db.task(one).unwrap().text.is_none());
    }

    #[test]
    fn request_is_found_through_results() {
        let db = Db::open(std::path::Path::new(":memory:")).unwrap();
        let (ann, ben) = two_bots(&db);
        let user = db.add_message(&ann, "user", "the request", None, false, Some("done")).id;
        let mut origin = user;
        for i in 0..3 {
            let task = db.add_task(&ben, &ann, &i.to_string(), Some(origin)).unwrap().0.id;
            origin = db.finish_task(task, "done", None, true).unwrap().unwrap().1.unwrap().id;
        }
        assert_eq!(db.request(Some(origin)).unwrap().id, user);
        assert!(db.request(None).is_none());
        let task = db.add_task(&ben, &ann, "from nowhere", None).unwrap().0.id;
        let reply = db.finish_task(task, "done", None, true).unwrap().unwrap().1.unwrap().id;
        assert!(db.request(Some(reply)).is_none());
    }
}
