//! Threads after the fact (ADR 0024): the user or, for a new request, its Bot moves a turn to another thread; a local model names them.

use crate::db::{self, Db, Message, OPEN_CARD};
use crate::projects::Fail;
use crate::runner::App;
use crate::{recall, ApiError, AppState, NoSecrets, Res, User};
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::{Extension, Json};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior::Immediate};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// A new request hears of this many threads, active in the last days.
const RECENT: i64 = 5;
const RECENT_DAYS: i64 = 7;

#[derive(Debug)]
pub struct Moved {
    /// Where it is now.
    pub thread: i64,
    /// Every message that changed thread, with its new one.
    pub map: BTreeMap<i64, i64>,
    bots: BTreeSet<String>,
    /// The `to` that takes it back exactly, if one does.
    undo: Option<Option<i64>>,
    /// Questions this closed: the user had written after them in what is now their thread.
    closed: i64,
}

/// A message of a thread, with the turn it is in.
struct Part {
    id: i64,
    bot: String,
    root: i64,
}

/// The messages of a thread, oldest first, each with the turn it is in: the user's message it comes from. What says no
/// better (its parent was deleted, a retry) goes with the turn before it. Only inside the thread, so a part already moved stays put.
fn turns(c: &Connection, thread: i64) -> rusqlite::Result<Vec<Part>> {
    let rows: Vec<(i64, String, String, Option<i64>)> = c
        .prepare(
            "SELECT m.id, m.bot_id, m.role, CAST(CASE WHEN m.role = 'peer' THEN t.origin_id WHEN m.role IN ('bot', 'reply') THEN m.reply_to
                WHEN m.role = 'user' THEN coalesce(m.reply_to, (SELECT run_id FROM notes WHERE next_id = m.id LIMIT 1)) END AS INTEGER)
              FROM messages m LEFT JOIN tasks t ON t.id = m.id WHERE m.thread_id = ? ORDER BY m.id",
        )?
        .query_map([thread], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let (mut roots, mut last) = (HashMap::new(), None);
    let mut out = Vec::new();
    for (id, bot, role, parent) in rows {
        let above = parent.and_then(|p| roots.get(&p).copied());
        // An answer to a card from before it was linked is a turn of its own: its words alone could be another message's.
        let root = if role == "user" { above.unwrap_or(id) } else { above.or(last).unwrap_or(id) };
        if role == "user" && root == id {
            last = Some(root);
        }
        roots.insert(id, root);
        out.push(Part { id, bot, root });
    }
    Ok(out)
}

/// The threads of its own chat that the new request `m` may go on with, the last active first; `only`: that one, however old.
/// A request the user put in a project only sees that project's.
fn recent(c: &Connection, m: &Message, only: Option<i64>) -> rusqlite::Result<Vec<Message>> {
    c.prepare(
        "SELECT o.* FROM (SELECT thread_id AS id, max(id) AS last FROM messages WHERE ?3 IS NOT NULL OR created_at >= ?4 GROUP BY thread_id) l
          JOIN messages o ON o.id = l.id
          WHERE o.bot_id = ?1 AND o.id < ?2 AND o.role = 'user' AND o.thread_id = o.id AND (?3 IS NULL OR o.id = ?3)
            AND NOT EXISTS (SELECT 1 FROM thread_project p WHERE p.thread_id = ?2 AND p.project_id IS NOT NULL
              AND p.project_id IS NOT (SELECT project_id FROM thread_project WHERE thread_id = o.id))
          ORDER BY l.last DESC LIMIT ?5",
    )?
    .query_map(params![m.bot_id, m.id, only, db::now() - RECENT_DAYS * 86_400_000, RECENT], db::message_row)?
    .collect()
}

/// May this text hold a secret? Then no other request's prompt, nor the command for titles, gets any of it. Stricter than
/// `has_secret`: a title can do without, and a short or unmarked password follows words like these.
pub fn sensitive(text: &str, exact: &[String]) -> bool {
    let lower = text.to_lowercase();
    let words = ["password", "passwd", "passphrase", "passcode", "pwd", "psw", "credenzial", "credential", "segreto", "api key", "api_key", "api-key", "apikey", "chiave api", "private key"];
    words.iter().any(|w| lower.contains(w)) || told(&lower) || recall::has_secret(text, exact)
}

/// Does the lowercase text give a token or a secret: "token = x", "the token for GitHub is x", "il token è x"? The word
/// alone says nothing: tokens are also what a run uses. In doubt, yes.
/// shortcut: a value before the word ("x is the token") passes, a real parser of sentences if that turns out to matter.
fn told(lower: &str) -> bool {
    let spaced = lower.replace("->", "=").replace('→', "=").replace('=', " = ").replace(':', " : ");
    let words: Vec<&str> = spaced.split_whitespace().collect();
    let sign = |w: &str| matches!(w, "=" | ":" | "is" | "are" | "was" | "were" | "è" | "é" | "e'" | "e\u{300}" | "sono" | "era" | "sarà" | "diventa");
    let key = |w: Option<&&str>| w.is_some_and(|w| w.chars().count() >= 8 && w.contains(|c: char| c.is_ascii_digit()) && w.contains(char::is_alphabetic));
    let ends = |w: &str| w.ends_with(['.', ',', ';', '!', '?']);
    words.iter().enumerate().any(|(i, w)| {
        let part = |ends: [&str; 2]| w.split(|c: char| !c.is_alphanumeric()).any(|p| ends.iter().any(|e| p.ends_with(e)));
        let one = part(["token", "secret"]);
        if !(one || part(["tokens", "secrets"])) || ends(w) {
            return false;
        }
        let after = &words[i + 1..];
        // What it is for may come between: "token for the new service is".
        let whose = one && after.first().is_some_and(|w| w.starts_with('(') || matches!(*w, "for" | "of" | "to" | "from" | "per" | "di" | "da" | "del" | "dello" | "della" | "dei" | "delle") || w.starts_with("dell'"));
        let near = after.iter().take(6).position(|w| sign(w) || ends(w)).filter(|&n| sign(after[n]));
        key(after.first()) || near.is_some_and(|n| n == 0 || after[n] == "=" || whose || key(after.get(n + 1)))
    })
}

/// A request nobody chose a thread for: its own.
fn is_new(m: &Message) -> bool {
    m.role == "user" && m.thread == m.id
}

impl Db {
    /// Moves the turn message `id` is in (the user's message, the answers, tasks, results and cards it led to) to the thread
    /// `to` of the same chat, or to one of its own. `all`: everything in its thread. `by_bot`: only a new request, to an earlier thread it may see.
    /// Nothing else is written: cards close and open by the usual rule, which reads the threads.
    pub fn move_turn(&self, id: i64, to: Option<i64>, all: bool, by_bot: bool) -> Result<Moved, Fail> {
        let c = self.c();
        let tx = Transaction::new_unchecked(&c, Immediate)?;
        let message = |id: i64| db::get_message(&tx, id).optional();
        let m = message(id)?.ok_or(Fail::Missing)?;
        let from = m.thread;
        if by_bot && (!is_new(&m) || to.is_none() || recent(&tx, &m, to)?.is_empty()) {
            return Err(Fail::Bad("Only a new request can join a thread, one of those listed with it"));
        }
        // Neither side may have an approval for the whole request, given or still asked: it would cover the other one's work too.
        let held = format!("SELECT 1 FROM messages WHERE thread_id IN (?2, ?3) AND ({} OR CASE WHEN json_valid(question) THEN json_extract(question, '$.work') = 1 AND json_extract(question, '$.picked') IS NULL ELSE 0 END)", db::GRANT);
        if by_bot && tx.prepare(&held)?.exists(params![db::now(), from, to])? {
            return Err(Fail::Taken("The user approved something for one of these requests only: leave this one where it is".into()));
        }
        // A page not updated yet: what it calls a thread is now part of a larger one.
        if all && id != from {
            return Err(Fail::Bad("That thread has joined another one since: look again"));
        }
        let turns = turns(&tx, from)?;
        let root = if all { from } else { turns.iter().find(|p| p.id == id).map_or(id, |p| p.root) };
        let asked = message(root)?.filter(|m| m.role == "user").ok_or(Fail::Bad("Only a request of yours can move"))?;
        // A thread the user opened in this same chat.
        let fits = |t: i64| Ok::<_, rusqlite::Error>(message(t)?.is_some_and(|o| is_new(&o) && o.bot_id == asked.bot_id));
        match to {
            Some(t) if !fits(t)? => return Err(Fail::Bad("No such thread in this chat")),
            None if all => return Err(Fail::Bad("Say which thread it goes to")),
            _ => {}
        }
        let dest = to.unwrap_or(root);
        let (part, rest): (Vec<_>, Vec<_>) = turns.into_iter().partition(|p| all || p.root == root);
        // The message that names the thread leaves it: what stays is named after the next one.
        let left = if root == from { rest.iter().map(|p| p.root).min() } else { None };
        let mut out = Moved { thread: dest, map: BTreeMap::new(), bots: BTreeSet::new(), undo: None, closed: 0 };
        if dest == from && (to.is_some() || left.is_none()) {
            return Ok(out);
        }
        let at = db::now();
        let cards = || {
            let q = format!("SELECT m.id FROM messages m WHERE m.thread_id IN (?2, ?3, ?4) AND {OPEN_CARD}");
            tx.prepare(&q)?.query_map(params![at, from, dest, left], |r| r.get(0))?.collect::<rusqlite::Result<BTreeSet<i64>>>()
        };
        let before = cards();
        for (list, thread) in [(&part, Some(dest)), (&rest, left)] {
            for m in list {
                if let Some(t) = thread.filter(|t| *t != from) {
                    tx.prepare_cached("UPDATE messages SET thread_id = ? WHERE id = ?")?.execute([t, m.id])?;
                    out.map.insert(m.id, t);
                    out.bots.insert(m.bot.clone());
                }
            }
        }
        // Only told to the user: a card that can't be read stops no move.
        if let (Ok(before), Ok(after)) = (before, cards()) {
            out.closed = before.difference(&after).count() as i64;
        }
        // A thread keeps what was decided about its project. A new one starts from where it was, one that takes in
        // all of another takes its project too. The row of a thread that is gone stays, for when it is taken back.
        let gone = dest != from && (all || root == from && left.is_none());
        for (thread, any) in [((to.is_none() || gone).then_some(dest), to.is_none()), (left, true)] {
            tx.execute(
                "INSERT OR IGNORE INTO thread_project (thread_id, project_id, created_at)
                  SELECT ?1, project_id, ?3 FROM thread_project WHERE thread_id = ?2 AND ?1 IS NOT NULL AND (?4 OR project_id IS NOT NULL)",
                params![thread, from, at, any],
            )?;
        }
        out.undo = match () {
            _ if all || left.is_some() => None,
            _ if root == from => Some(None),
            _ => fits(from)?.then_some(Some(from)),
        };
        tx.commit()?;
        Ok(out)
    }

    /// What a new request's Bot reads before it: the recent threads, and how to join one; and their ids. None: nothing to join.
    pub fn threads_to_join(&self, m: &Message, secrets: &[String]) -> Option<(String, Vec<i64>)> {
        // A text that starts with / is a command of the harness only as the first thing.
        if !is_new(m) || m.text.starts_with('/') {
            return None;
        }
        let mut list = recent(&self.c(), m, None).inspect_err(|e| eprintln!("threads: {e}")).ok()?;
        list.retain(|o| !sensitive(&o.text, secrets)); // the whole text: a cut could hide what gives it away
        let ids = list.iter().map(|o| o.id).collect();
        let line = |o: &Message| format!("{} \"{}\"", o.id, db::thread_title(o).chars().filter(|c| *c != '"').take(50).collect::<String>());
        let list: Vec<_> = list.iter().map(line).collect();
        (!list.is_empty()).then(|| (format!("[New request. Only if it clearly goes on with one of these, run `botctl thread <id>` before anything else: {}. Don't mention this.]\n", list.join("; ")), ids))
    }

    /// Names a thread, once.
    fn set_thread_title(&self, id: i64, title: &str) -> rusqlite::Result<bool> {
        Ok(self.c().execute("UPDATE messages SET thread_title = ? WHERE id = ? AND thread_title IS NULL", params![title, id])? > 0)
    }
}

/// `{thread: id | null, all?}` from the user, null for a new thread; `{from, thread}` from a Bot, for the request it is working on (`botctl thread`).
pub async fn move_turn(State(app): State<AppState>, Path(id): Path<i64>, Extension(User(user)): Extension<User>, headers: HeaderMap, Json(v): Json<Value>) -> Res {
    let to = match v.get("thread") {
        Some(Value::Null) => None,
        Some(t) => Some(t.as_i64().ok_or_else(|| crate::bad("thread must be an id, or null for a new one"))?),
        None => return Err(crate::bad("thread is required")),
    };
    let by_user = crate::user_view(user, &headers);
    let bot = if by_user { None } else { Some(crate::need_bot(&app, v["from"].as_str().unwrap_or_default())?) };
    if let Some(bot) = &bot {
        if app.caller(&bot.id, Some(id)).map_err(crate::bad)?.worker {
            return Err(crate::bad("A task stays with the request it came from"));
        }
        if !to.is_some_and(|to| app.was_offered(id, to)) {
            return Err(crate::bad("Only one of the threads listed with the message"));
        }
    }
    let m = app.db.move_turn(id, to, by_user && v["all"] == true, !by_user).map_err(|e| match e {
        Fail::Missing => crate::not_found("Message"),
        Fail::Bad(why) => crate::bad(why),
        Fail::Taken(why) => ApiError(axum::http::StatusCode::CONFLICT, why),
        _ => ApiError(axum::http::StatusCode::INTERNAL_SERVER_ERROR, "Couldn't save".into()),
    })?;
    if !m.map.is_empty() {
        app.send(json!({ "type": "threads", "moved": m.map }));
        m.bots.iter().for_each(|b| app.push_bot(b));
        app.push_projects();
        for t in m.map.values().collect::<BTreeSet<_>>() {
            app.name_thread(*t);
        }
    }
    Ok(Json(match bot {
        // It heard of the thread's project only if the request was in it from the start.
        Some(bot) => json!({ "text": format!("Joined.\n{}", app.project_note(&bot, m.thread)).trim_end() }),
        None => {
            let mut out = json!({ "thread": m.thread, "closed": m.closed });
            if let Some(back) = m.undo {
                out["undo"] = json!({ "thread": back });
            }
            out
        }
    }))
}

// Titles

const WORDS: usize = 5;
const ASK: &str = "Give the user's message a title of 2 to 5 words that says what it is about, in the same language as the message. Answer with the title alone: no quotes, no final period, no comments.";
/// How long the command may take, in seconds.
const PATIENCE: u64 = if cfg!(test) { 1 } else { 60 }; // a model that isn't loaded yet needs half a minute
static ONE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

impl App {
    /// Asks THREAD_TITLE_CMD for the title of a thread that has none, without waiting. No command, no answer or a bad one: it keeps its first words.
    pub fn name_thread(self: &Arc<Self>, id: i64) {
        let Some(cmd) = std::env::var("THREAD_TITLE_CMD").ok().filter(|c| !c.trim().is_empty()) else { return };
        let Some(m) = self.db.message(id).filter(|m| is_new(m) && m.thread_title.is_none()) else { return };
        let text: String = db::own_lines(&m).collect::<Vec<_>>().join("\n").chars().take(2000).collect();
        // Few words are a title already. A secret never leaves, whatever the command filters.
        if text.split_whitespace().count() <= WORDS || sensitive(&m.text, &recall::secret_values(self)) {
            return;
        }
        let app = self.clone();
        tokio::spawn(async move {
            let _one = ONE.acquire().await;
            let Some(title) = ask(&cmd, &text).await.and_then(|t| clean(&t)) else {
                eprintln!("threads: no title for thread {id}, it keeps its first words");
                return;
            };
            if app.db.set_thread_title(id, &title).is_ok_and(|new| new) {
                app.send(json!({ "type": "threads", "moved": {} }));
            }
        });
    }
}

/// Runs `cmd "<what to do>"` with the text on stdin. No shell: the text is only ever data.
async fn ask(cmd: &str, text: &str) -> Option<String> {
    let mut words = cmd.split_whitespace();
    let mut child = tokio::process::Command::new(words.next()?)
        .no_secrets()
        .args(words)
        .arg(ASK)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let (mut stdin, stdout) = (child.stdin.take()?, child.stdout.take()?);
    let mut out = Vec::new();
    let talk = async {
        let _ = stdin.write_all(text.as_bytes()).await; // it may answer without reading
        drop(stdin);
        stdout.take(4096).read_to_end(&mut out).await.ok()?;
        child.wait().await.ok().filter(|s| s.success())
    };
    tokio::time::timeout(Duration::from_secs(PATIENCE), talk).await.ok()??;
    String::from_utf8(out).ok()
}

/// The title in a model's answer: its first line, without decoration, at most `WORDS` words and 60 characters.
fn clean(answer: &str) -> Option<String> {
    let line = answer.lines().map(str::trim).find(|l| !l.is_empty())?;
    let line = ["Titolo:", "Title:"].iter().find_map(|p| line.trim_start_matches(['*', '#', ' ']).strip_prefix(p)).unwrap_or(line);
    let odd = |c: char| c.is_whitespace() || "\"'`*#_“”«».,:;".contains(c);
    // Brackets are how filters mark what they took out, and never in a title.
    let line: String = line.chars().filter(|c| !c.is_control()).collect();
    let title: String = line.split_whitespace().take(WORDS).collect::<Vec<_>>().join(" ").chars().take(60).collect();
    let title = title.trim_matches(odd);
    (title.chars().any(char::is_alphanumeric) && !title.contains(['[', ']', '<', '>', '{', '}']) && !sensitive(title, &[])).then(|| title.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open(name: &str) -> (Db, String, String, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("botd-threads-{}-{name}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let db = Db::open(&path).unwrap();
        let bot = |name| db.create_bot(name, "#f5f5f5", "drop", "claude", None, false).id;
        let (a, b) = (bot("Ann"), bot("Ben"));
        (db, a, b, path)
    }

    fn say(db: &Db, bot: &str, text: &str, thread: Option<i64>) -> i64 {
        db.add_user_message(bot, text, None, thread, None).unwrap().0.id
    }

    fn row(db: &Db, sql: &str) -> i64 {
        db.c().execute_batch(sql).unwrap();
        db.c().last_insert_rowid()
    }

    /// A task `bot` got from the run on message `origin`, its progress, its result, and what the asker said of it.
    fn work(db: &Db, asker: &str, bot: &str, origin: i64, thread: i64) -> Vec<i64> {
        let t = row(db, &format!("INSERT INTO messages (bot_id, role, text, status, from_bot, created_at, thread_id) VALUES ('{bot}', 'peer', 'do', 'done', '{asker}', 1, {thread})"));
        db.c().execute_batch(&format!("INSERT INTO tasks (id, bot_id, asker_id, origin_id, status, dir, created_at) VALUES ({t}, '{bot}', '{asker}', {origin}, 'done', '/x', 1)")).unwrap();
        let p = db.add_bubble(bot, Some(t), "doing", None, false).unwrap().id;
        let r = row(db, &format!("INSERT INTO messages (bot_id, role, text, reply_to, created_at, thread_id) VALUES ('{asker}', 'reply', 'done', {t}, 1, {thread})"));
        vec![t, p, r, db.add_bubble(asker, Some(r), "it is done", None, false).unwrap().id]
    }

    fn all_threads(db: &Db) -> Vec<(i64, i64)> {
        db.c().prepare("SELECT id, thread_id FROM messages ORDER BY id").unwrap().query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
    }

    fn ids(m: &Moved) -> Vec<i64> {
        m.map.keys().copied().collect()
    }

    #[test]
    fn a_turn_moves_with_all_it_led_to_and_comes_back() {
        let (db, a, b, path) = open("turn");
        let q = json!({ "title": "Which?", "options": ["A", "B"] });
        let one = say(&db, &a, "one", None);
        let two = say(&db, &a, "two", None);
        let mut part = vec![two, db.add_bubble(&a, Some(two), "on it", None, false).unwrap().id];
        part.extend(work(&db, &a, &b, two, two));
        // A question asked over the result, and its answer.
        let card = db.add_bubble(&a, part.last().copied(), "", Some(&q), false).unwrap().id;
        assert!(matches!(db.pick_question(&a, card, 1), db::Settle::Done(_)));
        let answer = db.add_answer(&a, "B", card, "queued").id;
        part.extend([card, answer, db.add_bubble(&a, Some(answer), "B it is", None, false).unwrap().id]);
        // A second turn of the same thread, that happens to say the same word.
        let later = say(&db, &a, "B", Some(two));
        let later_says = db.add_bubble(&a, Some(later), "again?", None, false).unwrap().id;
        let before = all_threads(&db);

        // Any message of the turn stands for it; what stays is named after the next turn.
        for id in [two, *part.last().unwrap(), part[3]] {
            let m = db.move_turn(id, Some(one), false, false).unwrap();
            assert_eq!((m.thread, &m.bots), (one, &BTreeSet::from([a.clone(), b.clone()])));
            assert!(part.iter().all(|p| m.map[p] == one), "{m:?}");
            assert_eq!((m.map[&later], m.map[&later_says], m.map.len(), m.undo), (later, later, part.len() + 2, None));
            db.move_turn(two, None, false, false).unwrap();
            db.move_turn(later, Some(two), true, false).unwrap();
            assert_eq!(all_threads(&db), before);
        }
        // The other turn alone: nothing else moves, and it goes back with one step.
        let m = db.move_turn(later_says, None, false, false).unwrap();
        assert_eq!((ids(&m), m.thread, m.undo), (vec![later, later_says], later, Some(Some(two))));
        assert_eq!(ids(&db.move_turn(later, Some(two), false, false).unwrap()), [later, later_says]);
        assert_eq!(all_threads(&db), before);
        // Nowhere to go: nothing changes.
        for (id, to) in [(two, Some(two)), (one, None), (one, Some(one))] {
            assert!(db.move_turn(id, to, false, false).unwrap().map.is_empty());
        }
        // A thread that joined another as a whole.
        let m = db.move_turn(two, Some(one), true, false).unwrap();
        assert_eq!(m.map.len(), part.len() + 2);
        assert_eq!(db.threads(Some(&a), None, 0, 0).unwrap().len(), 1);
        // A page that still has the old id means the new one.
        assert!(db.has_thread(&a, two));
        assert_eq!(db.add_user_message(&a, "more", None, Some(two), None).unwrap().0.thread, one);
        drop(db);
        let was = all_threads(&Db::open(&path).unwrap());
        assert!(was.iter().all(|(_, t)| *t == one), "a start changes nothing: {was:?}");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn only_threads_the_user_opened_in_the_same_chat() {
        let (db, a, b, path) = open("where");
        let (one, other) = (say(&db, &a, "one", None), say(&db, &b, "in another chat", None));
        let routine = db.add_message(&a, "routine", "daily", None, false, None).id;
        let of_routine = db.add_bubble(&a, Some(routine), "nothing new", None, false).unwrap().id;
        let bubble = db.add_bubble(&a, Some(one), "ok", None, false).unwrap().id;
        for to in [other, routine, bubble, 0, -1, 999] {
            assert!(matches!(db.move_turn(one, Some(to), false, false), Err(Fail::Bad(_))), "{to}");
        }
        assert!(matches!(db.move_turn(of_routine, Some(one), false, false), Err(Fail::Bad(_))));
        assert!(matches!(db.move_turn(999, Some(one), false, false), Err(Fail::Missing)));
        assert!(matches!(db.move_turn(one, None, true, false), Err(Fail::Bad(_))));
        // What the user wrote under a routine is theirs, and leaves alone.
        let mine = say(&db, &a, "why?", Some(routine));
        assert_eq!(ids(&db.move_turn(mine, Some(one), false, false).unwrap()), [mine]);
        assert_eq!(db.message(of_routine).unwrap().thread, routine);
        let _ = std::fs::remove_file(&path);
    }

    /// The rule of ADR 0020 stays: a card closes when the user writes after it in its thread, so a move counts as if it was written there.
    #[test]
    fn cards_follow_the_threads() {
        let (db, a, _, path) = open("cards");
        let q = json!({ "title": "Which?", "options": ["A", "B"] });
        let open = || db.open_cards(&a, 0).iter().map(|c| c["id"].as_i64().unwrap()).collect::<Vec<_>>();
        let one = say(&db, &a, "one", None);
        let card = db.add_bubble(&a, Some(one), "", Some(&q), false).unwrap().id;
        let two = say(&db, &a, "neither", None);
        assert_eq!(open(), [card], "another request leaves it");
        let m = db.move_turn(two, Some(one), false, true).unwrap();
        assert_eq!((open(), m.closed, m.undo), (vec![], 1, Some(None)));
        assert_eq!(db.move_turn(two, None, false, false).unwrap().closed, 0);
        assert_eq!(open(), [card], "taken back: it waits again");
        // An older turn joins: written before the question, it says nothing about it.
        let three = say(&db, &a, "three", None);
        let late = db.add_bubble(&a, Some(three), "", Some(&q), false).unwrap().id;
        assert_eq!(db.move_turn(two, Some(three), false, false).unwrap().closed, 0);
        assert_eq!(open(), [card, late]);
        // An approval only closes with its answer, wherever it is.
        let risky = json!({ "title": "Go?", "options": ["Approve", "Deny"], "approval": true, "expiresAt": i64::MAX });
        let gate = db.add_bubble(&a, Some(one), "", Some(&risky), false).unwrap().id;
        let four = say(&db, &a, "four", None);
        db.move_turn(four, Some(one), false, false).unwrap();
        assert_eq!(open(), [late, gate]);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_bot_only_places_a_new_request_in_a_thread_it_was_shown() {
        let (db, a, b, path) = open("bot");
        let first = say(&db, &a, "say \"hi\" to all\nand more", None);
        assert_eq!(db.threads_to_join(&db.message(first).unwrap(), &[]), None, "nothing to join");
        say(&db, &b, "another chat", None);
        let second = say(&db, &a, "second", None);
        let new = say(&db, &a, "go on", None);
        let later = say(&db, &a, "written while the other waited", None);
        let hint = |id| db.threads_to_join(&db.message(id).unwrap(), &[]).map(|h| h.0);
        let h = hint(new).unwrap();
        assert!(h.contains(&format!("{second} \"second\"; {first} \"say hi to all\".")) && h.lines().count() == 1, "{h}");
        assert_eq!(hint(say(&db, &a, "/compact", None)), None);
        let bot = |id, to| db.move_turn(id, to, false, true);
        for to in [None, Some(later), Some(new), Some(999)] {
            assert!(bot(new, to).is_err(), "{to:?}");
        }
        bot(new, Some(first)).unwrap();
        assert!(bot(new, Some(second)).is_err(), "decided");
        assert_eq!(hint(new), None);
        let chosen = say(&db, &a, "chosen", Some(second));
        assert!(bot(chosen, Some(first)).is_err(), "the user chose");
        // Old ones are left out, and so are those outside the project the user gave it.
        db.c().execute("UPDATE messages SET created_at = 1 WHERE thread_id = ?", [first]).unwrap();
        assert!(!hint(later).unwrap().contains(&format!("{first} ")));
        db.c().execute_batch(&format!("INSERT INTO thread_project VALUES ({later}, 'p', 1), ({first}, 'q', 1)")).unwrap();
        assert_eq!(hint(later), None);
        assert!(bot(later, Some(second)).is_err() && bot(later, Some(first)).is_err());
        db.c().execute_batch(&format!("INSERT INTO thread_project VALUES ({second}, 'p', 1)")).unwrap();
        bot(later, Some(second)).unwrap();
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn the_project_goes_with_a_whole_thread_and_is_kept_by_the_others() {
        let (db, a, _, path) = open("project");
        let project = |t: i64| db.c().query_row("SELECT project_id FROM thread_project WHERE thread_id = ?", [t], |r| r.get::<_, Option<String>>(0)).optional().unwrap().flatten();
        let (one, two) = (say(&db, &a, "one", None), say(&db, &a, "two", None));
        let more = say(&db, &a, "more", Some(two));
        db.c().execute_batch(&format!("INSERT INTO thread_project VALUES ({two}, 'p', 1)")).unwrap();
        db.move_turn(two, Some(one), false, false).unwrap();
        assert_eq!((project(one), project(more)), (None, Some("p".into())), "one turn: the thread it joins stays where it was, what is left too");
        db.move_turn(more, Some(one), false, false).unwrap();
        assert_eq!(project(one), Some("p".into()));
        db.c().execute("UPDATE thread_project SET project_id = 'q' WHERE thread_id = ?", [one]).unwrap();
        db.move_turn(two, None, false, false).unwrap();
        assert_eq!(project(two), Some("p".into()), "taken back, with its own");
        let new = say(&db, &a, "new", Some(one));
        db.move_turn(new, None, false, false).unwrap();
        assert_eq!(project(new), Some("q".into()));
        let _ = std::fs::remove_file(&path);
    }

    /// Rows that make no sense never stop a move, nor leave a message without a thread.
    #[test]
    fn odd_rows_go_with_the_turn_before_them() {
        let (db, a, _, path) = open("odd");
        let (one, two) = (say(&db, &a, "one", None), say(&db, &a, "two", None));
        db.c().execute_batch(&format!(
            "INSERT INTO messages (id, bot_id, role, text, question, reply_to, created_at, thread_id) VALUES
              (90, '{a}', 'bot', 'parent gone', NULL, 77, 1, {two}), (91, '{a}', 'bot', 'its own parent', NULL, 91, 1, {two}), (92, '{a}', 'reply', 'not a number', NULL, 'x', 1, {two}),
              (93, '{a}', 'bot', 'broken card', '{{\"picked\":7,\"options\":3}}', {two}, 1, {two}), (94, '{a}', 'bot', 'not json', '{{', {two}, 1, {two}),
              (95, '{a}', 'peer', 'a retry', NULL, NULL, 1, {two}), (96, '{a}', 'odd', 'role', NULL, NULL, 1, {two})"
        )).unwrap();
        assert_eq!(ids(&db.move_turn(two, Some(one), false, false).unwrap()), [two, 90, 91, 92, 93, 94, 95, 96]);
        let _ = std::fs::remove_file(&path);
    }

    /// Review 1: a second page still shows as a thread what has joined another one.
    #[test]
    fn an_old_page_merges_no_more_than_it_shows() {
        let (db, a, _, path) = open("stale");
        let (x, y, z) = (say(&db, &a, "x", None), say(&db, &a, "y", None), say(&db, &a, "z", None));
        db.move_turn(z, Some(y), true, false).unwrap();
        let before = all_threads(&db);
        assert!(matches!(db.move_turn(z, Some(x), true, false), Err(Fail::Bad(_))));
        assert_eq!(all_threads(&db), before);
        assert_eq!(ids(&db.move_turn(y, Some(x), true, false).unwrap()), [y, z], "seen as it is, it goes");
        let _ = std::fs::remove_file(&path);
    }

    /// Review 1: the same words written freely before the choice are another message.
    #[test]
    fn an_answer_goes_with_its_card_and_no_look_alike_does() {
        let (db, a, _, path) = open("answer");
        let (one, two) = (say(&db, &a, "one", None), say(&db, &a, "two", None));
        let risky = json!({ "title": "Go?", "options": ["Approve", "Deny"], "approval": true, "expiresAt": i64::MAX });
        let gate = db.add_bubble(&a, Some(two), "", Some(&risky), false).unwrap().id;
        let free = say(&db, &a, "Approve", Some(two));
        assert!(matches!(db.settle_approval(gate, Some(0), 1), db::Settle::Done(_)));
        // The turn moves between the decision and the message that says it: it is where the card is.
        db.move_turn(two, Some(one), false, false).unwrap();
        let answer = db.add_answer(&a, "Approve", gate, "done");
        assert_eq!((answer.thread, answer.reply_to), (one, Some(gate)));
        assert_eq!(ids(&db.move_turn(gate, None, false, false).unwrap()), [two, gate, answer.id]);
        assert_eq!(db.message(free).unwrap().thread, free);
        let _ = std::fs::remove_file(&path);
    }

    /// Review 1: one question opens again while another closes, and the user hears of the second.
    #[test]
    fn a_closed_question_is_told_even_if_another_opens() {
        let (db, a, _, path) = open("swap");
        let q = json!({ "title": "Which?", "options": ["A", "B"] });
        let (one, two) = (say(&db, &a, "one", None), say(&db, &a, "two", None));
        let ask = |to| db.add_bubble(&a, Some(to), "", Some(&q), false).unwrap().id;
        let (first, second) = (ask(one), ask(two));
        let wrote = say(&db, &a, "neither", Some(one));
        let open = || db.open_cards(&a, 0).iter().map(|c| c["id"].as_i64().unwrap()).collect::<Vec<_>>();
        assert_eq!(open(), [second]);
        assert_eq!(db.move_turn(wrote, Some(two), false, false).unwrap().closed, 1);
        assert_eq!(open(), [first]);
        let _ = std::fs::remove_file(&path);
    }

    /// Review 1: a first line that may hold a secret goes in no other request's prompt, whole or cut.
    #[test]
    fn a_secret_in_a_title_reaches_no_prompt() {
        let (db, a, _, path) = open("secret");
        let own = ["exact-value-of-ours".to_string()];
        let long = format!("{} password=marker", "x".repeat(70)); // the title would end before the value
        for text in ["password=marker", "la password è marker", "TOKEN: marker-marker", "token = marker", "il token è marker123456 per il servizio", "use exact-value-of-ours marker", "ghp_markermarkermarkermarker", &long, "marker\nand the PIN\npsw marker"] {
            let id = say(&db, &a, text, None); // one by one: only the last few are listed
            let new = db.message(say(&db, &a, "new", None)).unwrap();
            assert!(db.threads_to_join(&new, &own).is_none_or(|(line, ids)| !ids.contains(&id) && !line.contains("marker") && !line.contains("xxx")), "{text}");
            let title = db.earlier_request(&db.message(say(&db, &a, "go on", Some(id))).unwrap(), &own).unwrap();
            assert!(!title.contains("marker") && !title.contains("xxx"), "{title}");
        }
        let fine = say(&db, &a, "less tokens per run", None);
        let new = db.message(say(&db, &a, "new", None)).unwrap();
        let (line, ids) = db.threads_to_join(&new, &own).unwrap();
        assert!(ids.contains(&fine) && !line.contains("marker") && !line.contains("xxx"), "{line}");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_token_told_is_not_a_token_counted() {
        for t in ["token = x1", "token : x", "GITHUB_TOKEN = x", "access-token=x", "\"token\" : \"x\"", "**Token**: x", "token -> x", "secret = x", "client_secret: x",
            "the token is x", "The secret is x", "il token è x", "Il token E' x", "IL TOKEN È X", "i token sono x e y", "the token for the service is x", "il token del nuovo servizio è x", "token per GitHub: x",
            "token (GitHub): x", "token github = x", "il token github è marker123456", "usa il token marker123456", "token:\nx", "la chiave API è x", "my API key is x"] {
            assert!(sensitive(t, &[]), "{t}");
        }
        for t in ["less tokens per run", "less tokens per run: how?", "meno token per ogni giro", "why is token usage so high?", "token usage is high", "il consumo di token resta alto", "quanti token usa Ben e perché?",
            "count the tokens, then tell me: is it a lot?", "tokenizer: which one?", "ask the secretary: is it open?", "the token expired", "rinnova il token e riprova"] {
            assert!(!sensitive(t, &[]), "{t}");
        }
    }

    #[test]
    fn a_title_is_five_plain_words_or_nothing() {
        for (answer, want) in [
            ("Backup lento su Proxmox", "Backup lento su Proxmox"), ("\n  \"Backup lento.\"  \nPerché...", "Backup lento"), ("**Titolo: Errore 500 nel login utente admin**", "Errore 500 nel login utente"),
            ("Title: Router drops", "Router drops"), ("# Caffè\u{7} e tè", "Caffè e tè"),
        ] {
            assert_eq!(clean(answer).as_deref(), Some(want), "{answer:?}");
        }
        for bad in ["", " \n", "...", "[REDATTO]", "Nuova [REDATTO] chiave", "<script>alert(1)</script>", "password=hunter2secret99"] {
            assert_eq!(clean(bad), None, "{bad:?}");
        }
        assert_eq!(clean(&"x".repeat(500)).unwrap().len(), 60);
    }

    #[tokio::test]
    async fn the_command_gets_the_text_as_data_and_may_fail() {
        let dir = std::env::temp_dir().join(format!("botd-titler-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let text = "`touch pwned`; $(touch pwned) \"quoted\"";
        let run = async |name: &str, sh: &str| {
            use std::os::unix::fs::PermissionsExt;
            let f = dir.join(name);
            std::fs::write(&f, format!("#!/bin/sh\n{sh}\n")).unwrap();
            std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o755)).unwrap();
            ask(&format!("{} --fast", f.display()), text).await
        };
        assert_eq!(run("echo", "echo \"$1 $#\"; cat").await.as_deref(), Some(format!("--fast 2\n{text}").as_str()));
        assert_eq!(run("deaf", "echo ok").await.as_deref(), Some("ok\n"));
        assert_eq!(run("fails", "echo half; exit 5").await, None);
        assert_eq!(run("slow", "exec sleep 5").await, None);
        assert_eq!(ask("/nowhere/titler", text).await, None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
