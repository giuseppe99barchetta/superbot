//! What is left for the user without being a card: to start now, or put off to a day (ADR 0026). Bots fill the list with
//! `botctl pending`; the user answers on the Bridge.

use crate::db::{self, now, Db};
use crate::frontend::projects::allowed;
use crate::projects::Fail;
use crate::{bad, need_bot, not_found, recall, threads, user_view, ApiError, AppState, Res, User};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::{Extension, Json};
use chrono::{Local, NaiveDate, TimeZone};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::{json, Value};

pub const TABLE: &str = "CREATE TABLE IF NOT EXISTS pending (
  id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id TEXT NOT NULL,
  origin_id INTEGER,            -- the message it came from; its thread is read from there
  title TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open',   -- open, doing, done, dropped
  until INTEGER,                -- ms; open and in the future = put off
  message_id INTEGER,           -- the message 'do' sent
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);";

/// How long what is closed stays in the list.
const CLOSED_DAYS: i64 = 14;
const TITLE: usize = 300;

#[derive(Clone, Copy, Debug)]
pub enum Act<'a> {
    Later(i64),
    Done,
    /// By the Bot the user chose; None: the one that wrote it, or the primary one if that is gone.
    Do(Option<&'a str>),
    Drop,
    /// Back to what waits: something closed (with its day, if it had one), started, or put off.
    Reopen,
}

/// The day's first moment on this server, in ms. Err: not a day, or one that is over.
fn day(s: &str) -> Result<i64, &'static str> {
    let day = NaiveDate::parse_from_str(s, "%Y-%m-%d").ok().filter(|_| s.len() == 10).ok_or("Give the day as YYYY-MM-DD")?;
    if day < Local::now().date_naive() {
        return Err("That day is over");
    }
    // Where the clock skips midnight, the day starts later.
    let at = (0..4).find_map(|h| Local.from_local_datetime(&day.and_hms_opt(h, 0, 0)?).earliest());
    at.map(|t| t.timestamp_millis()).ok_or("Give the day as YYYY-MM-DD")
}

/// Line breaks, and marks that change the direction of the text or don't show.
pub(crate) fn odd(c: char) -> bool {
    c.is_control() || matches!(c, '\u{61c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}' | '\u{ad}' | '\u{180e}' | '\u{2800}' | '\u{3164}' | '\u{e0000}'..='\u{e007f}')
}

/// The title as it is kept. "Do" sends it as the user's words, so it must be all there to see.
pub(crate) fn title<'a>(text: &'a str, secrets: &[String]) -> Result<&'a str, &'static str> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > TITLE || text.chars().any(odd) {
        return Err("Say it in one line of 1 to 300 characters");
    }
    if threads::sensitive(text, secrets) {
        return Err("That may hold a secret: say it without passwords, keys or tokens");
    }
    Ok(text)
}

/// Two titles are the same whatever their capitals and spaces.
fn same(a: &str, b: &str) -> bool {
    let key = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    key(a) == key(b)
}

/// `all`: with the title of the request it came from, which is the user's, and the chat it was written in.
fn view(c: &Connection, r: &Row, all: bool) -> rusqlite::Result<Value> {
    let message = |id: Option<i64>| id.map_or(Ok(None), |id| db::get_message(c, id).optional());
    let thread = db::thread_of(c, r.get("origin_id")?)?;
    let until: Option<i64> = r.get("until")?;
    let mut v = json!({
        "id": r.get::<_, i64>("id")?, "botId": r.get::<_, String>("bot_id")?, "title": r.get::<_, String>("title")?, "state": r.get::<_, String>("state")?,
        "until": until, "day": until.and_then(|t| Local.timestamp_millis_opt(t).single()).map(|t| t.format("%Y-%m-%d").to_string()),
        "thread": thread, "createdAt": r.get::<_, i64>("created_at")?, "updatedAt": r.get::<_, i64>("updated_at")?,
        // Where "do" sent it.
        "chat": message(r.get("message_id")?)?.map(|m| json!({ "botId": m.bot_id, "messageId": m.id })),
    });
    if all {
        v["about"] = message(thread)?.filter(|m| m.role == "user").map(|m| json!({ "botId": m.bot_id, "title": db::thread_title(&m) })).into();
    }
    Ok(v)
}

fn item(c: &Connection, id: i64, all: bool) -> rusqlite::Result<Value> {
    c.query_row("SELECT * FROM pending WHERE id = ?", [id], |r| view(c, r, all))
}

impl Db {
    /// What isn't closed, or was in the last days, the oldest first.
    pub fn pending_list(&self, at: i64, all: bool) -> rusqlite::Result<Vec<Value>> {
        let c = self.c();
        let mut s = c.prepare("SELECT * FROM pending WHERE state IN ('open', 'doing') OR updated_at >= ? ORDER BY id")?;
        s.query_map([at - CLOSED_DAYS * 86_400_000], |r| view(&c, r, all))?.collect()
    }

    /// Adds it, or gives the one not closed yet with the same title: (id, is it new).
    pub fn add_pending(&self, bot: &str, origin: Option<i64>, title: &str, until: Option<i64>, at: i64) -> rusqlite::Result<(i64, bool)> {
        let c = self.c(); // held to the end: read and write are one step
        let open: Vec<(i64, String)> =
            c.prepare("SELECT id, title FROM pending WHERE state IN ('open', 'doing') ORDER BY id")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        if let Some((id, _)) = open.iter().find(|(_, t)| same(t, title)) {
            return Ok((*id, false));
        }
        c.execute("INSERT INTO pending (bot_id, origin_id, title, until, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)", params![bot, origin, title, until, at])?;
        Ok((c.last_insert_rowid(), true))
    }

    /// Changes one, once: `Taken` if it isn't in a state this goes from, or not as the page showed it (`seen`, its
    /// `updated_at`; None from a Bot). `Do` gives the message to run, saved in the same
    /// transaction, always in a thread of its own: in the old one it would close the questions still open there.
    /// With it, the item as this very change left it (`all` as in `view`): read later, it could be the next one's, and an Undo would take that back.
    pub fn act_pending(&self, id: i64, act: Act<'_>, seen: Option<i64>, at: i64, all: bool) -> Result<(Value, Option<db::Message>), Fail> {
        let mut c = self.c();
        let tx = c.transaction()?;
        let row = "SELECT bot_id, origin_id, title, state, until, updated_at FROM pending WHERE id = ?";
        let (bot, origin, title, state, until, updated): (String, Option<i64>, String, String, Option<i64>, i64) =
            tx.query_row(row, [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))).optional()?.ok_or(Fail::Missing)?;
        let open = state == "open";
        let (can, state, until) = match act {
            // Not once it is being done: it would be to do again, and start twice.
            Act::Later(t) => (open, "open", Some(t)),
            Act::Drop => (open, "dropped", until),
            Act::Done => (open || state == "doing", "done", until),
            Act::Do(_) => (open, "doing", None),
            Act::Reopen => (!open || until > Some(at), "open", until.filter(|_| !open)),
        };
        if !can || seen.is_some_and(|v| v != updated) {
            return Err(Fail::Taken("It has changed meanwhile: read the list again".into()));
        }
        // Always a later one, also within the same millisecond: pages tell by it what they saw.
        tx.execute("UPDATE pending SET state = ?, until = ?, updated_at = ? WHERE id = ?", params![state, until, at.max(updated + 1), id])?;
        let mut sent = None;
        if let Act::Do(to) = act {
            // The one the user chose, or nobody: never another in its place.
            let (sql, bot, none) = match to {
                Some(to) => ("SELECT id FROM bots WHERE id = ?1", to, "That Bot is gone: choose another one"),
                None => ("SELECT id FROM bots WHERE id = ?1 OR primary_bot ORDER BY id = ?1 DESC LIMIT 1", bot.as_str(), "There is no Bot to send it to"),
            };
            let to: String = tx.query_row(sql, [bot], |r| r.get(0)).optional()?.ok_or(Fail::Bad(none))?;
            let m = db::add_request(&tx, &to, &format!("Do this now, from the pending list (#{id}): {title}"))?;
            // It goes on with work of a project: there it stays.
            let project = "SELECT project_id FROM thread_project WHERE thread_id = ? AND project_id IS NOT NULL";
            if let Some(thread) = db::thread_of(&tx, origin)?
                && let Some(p) = tx.query_row(project, [thread], |r| r.get::<_, String>(0)).optional()?
                && crate::projects::active(&tx, &p)?
            {
                crate::projects::join(&tx, m.id, &p, at)?;
            }
            tx.execute("UPDATE pending SET message_id = ? WHERE id = ?", [m.id, id])?;
            sent = Some(m);
        }
        let item = item(&tx, id, all)?;
        tx.commit()?;
        Ok((item, sent))
    }
}

fn storage(e: rusqlite::Error) -> ApiError {
    eprintln!("pending: {e}");
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, "The pending list is unavailable".into())
}

/// `{items, grants?}`. `grants`: what the user approved in advance and still holds, only for them.
pub async fn list(State(app): State<AppState>, Extension(user): Extension<User>, headers: HeaderMap) -> Res {
    let all = allowed(user, &headers, Method::GET).is_ok();
    let mut out = json!({ "items": app.db.pending_list(now(), all).map_err(storage)? });
    if all {
        let grant = |m: db::Message| {
            let q = m.question.unwrap_or_default();
            json!({ "id": m.id, "botId": m.bot_id, "thread": m.thread, "title": q["title"], "until": q["until"] })
        };
        out["grants"] = app.db.all_grants(now()).map_err(storage)?.into_iter().map(grant).collect();
    }
    Ok(Json(out))
}

/// `{from, run, title, until?}` from a Bot, while that run goes on. Answers `{id, new}`.
pub async fn add(State(app): State<AppState>, Json(v): Json<Value>) -> Res {
    let bot = need_bot(&app, v["from"].as_str().unwrap_or_default())?;
    let run = v["run"].as_i64().ok_or_else(|| bad("Only while you work on a message or a task"))?;
    app.caller(&bot.id, Some(run)).map_err(bad)?;
    let title = title(v["title"].as_str().unwrap_or_default(), &recall::secret_values(&app)).map_err(bad)?;
    let until = match &v["until"] {
        Value::Null => None,
        d => Some(day(d.as_str().unwrap_or_default()).map_err(bad)?),
    };
    let (id, new) = app.db.add_pending(&bot.id, Some(run), title, until, now()).map_err(storage)?;
    if new {
        app.push_pending();
    }
    Ok(Json(json!({ "id": id, "new": new })))
}

/// `{action, until?, to?, seen?}`, `to` the Bot that does it (only with `do`; without, the one that wrote it), `seen` the `updatedAt` a page shows, which it must give. `later` (with `until`, a day) and `done` from anyone, `do`, `drop` and `reopen` only from the user.
pub async fn act(State(app): State<AppState>, Path(id): Path<i64>, Extension(user): Extension<User>, headers: HeaderMap, Json(v): Json<Value>) -> Res {
    let by_bot = !user_view(user.0, &headers);
    let to = match &v["to"] {
        Value::Null => None,
        Value::String(to) if v["action"] == "do" => Some(to.as_str()),
        _ => return Err(bad("to is the id of a Bot, and goes only with do")),
    };
    let act = match v["action"].as_str().unwrap_or_default() {
        "later" => Act::Later(day(v["until"].as_str().unwrap_or_default()).map_err(bad)?),
        "done" => Act::Done,
        "do" => Act::Do(to),
        "drop" => Act::Drop,
        "reopen" => Act::Reopen,
        _ => return Err(bad("action must be do, later, drop, done or reopen")),
    };
    if !(by_bot && matches!(act, Act::Later(_) | Act::Done)) {
        allowed(user, &headers, Method::PATCH)?;
    }
    let seen = v["seen"].as_i64();
    if !by_bot && seen.is_none() {
        return Err(bad("seen is required: the updatedAt of the item as the page shows it"));
    }
    let (item, sent) = app.db.act_pending(id, act, seen, now(), !by_bot).map_err(|e| match e {
        Fail::Missing => not_found("Pending item"),
        Fail::Bad(why) => bad(why),
        Fail::Taken(why) => ApiError(StatusCode::CONFLICT, why),
        Fail::Db(e) => storage(e),
        Fail::Stale(_) => unreachable!("only projects have revisions"),
    })?;
    app.push_pending();
    if let Some(m) = sent {
        app.push_message(&m);
        app.push_projects();
        app.enqueue(m);
    }
    Ok(Json(item))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db(name: &str) -> (std::path::PathBuf, Db) {
        let path = std::env::temp_dir().join(format!("botd-pending-{}-{name}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let db = Db::open(&path).unwrap();
        (path, db)
    }

    fn at(db: &Db, id: i64) -> (String, Option<i64>) {
        let v = item(&db.c(), id, true).unwrap();
        (v["state"].as_str().unwrap().into(), v["until"].as_i64())
    }

    #[test]
    fn a_day_starts_at_local_midnight_and_is_not_over() {
        let on = |n| (Local::now() + chrono::Duration::days(n)).format("%Y-%m-%d").to_string();
        let t = Local.timestamp_millis_opt(day(&on(12)).unwrap()).unwrap();
        assert_eq!(t.format("%Y-%m-%d %H:%M").to_string(), format!("{} 00:00", on(12)));
        assert!(day(&on(0)).unwrap() <= now(), "today: it waits already");
        for wrong in [&on(-1), "2020-01-01", "", "tomorrow", "2099-02-30", "2099-1-4", "+12099-01-01", "2099-01-01 10:00"] {
            assert!(day(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn a_title_is_one_visible_line_without_secrets() {
        assert_eq!(title("  Renew the backup key ", &[]), Ok("Renew the backup key"));
        assert!(title(&"è".repeat(300), &[]).is_ok() && title(&"è".repeat(301), &[]).is_err());
        for wrong in ["", " ", "two\nlines", "a\u{1b}[2J", "a\u{202e}b", "a\u{2066}b", "a\u{200b}b", "a\u{2028}b", "a\u{ad}b", "a\u{180e}b", "a\u{2800}b", "a\u{3164}b", "a\u{e0041}b"] {
            assert!(title(wrong, &[]).is_err(), "{wrong:?}");
        }
        assert!(title("The router password is hunter2", &[]).unwrap_err().contains("secret"));
        assert!(title("Use abc-exact-value there", &["abc-exact-value".into()]).is_err());
    }

    #[test]
    fn each_change_goes_once_and_only_from_where_it_can() {
        let (path, db) = db("states");
        let bot = db.create_bot("Ann", "c", "s", "claude", None, true).id;
        let add = |t: &str, until| db.add_pending(&bot, None, t, until, 100).unwrap().0;
        let act = |id, a, at| {
            let done = db.act_pending(id, a, None, at, true)?;
            assert_eq!(done.0, item(&db.c(), id, true).unwrap(), "{a:?} answers with what it wrote");
            Ok(done)
        };
        let taken = |r: Result<(Value, Option<db::Message>), Fail>| matches!(r, Err(Fail::Taken(_)));

        let a = add("One", None);
        assert!(taken(act(a, Act::Reopen, 200)), "it waits already");
        act(a, Act::Later(1000), 200).unwrap();
        assert_eq!(at(&db, a), ("open".into(), Some(1000)));
        assert!(taken(act(a, Act::Reopen, 1000)), "the day came: it waits by itself");
        act(a, Act::Reopen, 999).unwrap(); // "Now"
        assert_eq!(at(&db, a), ("open".into(), None));
        act(a, Act::Later(1000), 200).unwrap();
        act(a, Act::Drop, 300).unwrap();
        for x in [Act::Drop, Act::Done, Act::Do(None), Act::Later(5000)] {
            assert!(taken(act(a, x, 301)), "{x:?} on a dropped one");
        }
        act(a, Act::Reopen, 302).unwrap();
        assert_eq!(at(&db, a), ("open".into(), Some(1000)), "undone exactly");

        let m = act(a, Act::Do(None), 400).unwrap().1.unwrap();
        assert_eq!((m.role.as_str(), m.thread, m.status.as_deref()), ("user", m.id, Some("queued")));
        assert_eq!(m.text, format!("Do this now, from the pending list (#{a}): One"));
        assert_eq!(at(&db, a), ("doing".into(), None));
        for x in [Act::Do(None), Act::Later(5000), Act::Drop] {
            assert!(taken(act(a, x, 401)), "{x:?} while it is being done");
        }
        let version = || item(&db.c(), a, true).unwrap()["updatedAt"].as_i64().unwrap();
        let old = version();
        db.act_pending(a, Act::Reopen, Some(old), old, true).unwrap();
        db.act_pending(a, Act::Do(None), Some(version()), old, true).unwrap();
        assert!(version() == old + 2 && taken(db.act_pending(a, Act::Reopen, Some(old), old, true)), "the same millisecond, another version");
        act(a, Act::Reopen, 402).unwrap();
        assert_eq!(at(&db, a), ("open".into(), None));
        act(a, Act::Done, 403).unwrap();
        assert!(matches!(act(a + 99, Act::Done, 1), Err(Fail::Missing)));

        // Closed: two weeks more. Then only what is open.
        let b = add("Two", None);
        let ids = |t| db.pending_list(t, true).unwrap().iter().map(|v| v["id"].as_i64().unwrap()).collect::<Vec<_>>();
        assert_eq!(ids(version() + CLOSED_DAYS * 86_400_000), [a, b]);
        assert_eq!(ids(version() + 1 + CLOSED_DAYS * 86_400_000), [b]);
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn the_same_title_is_there_once_until_it_is_closed() {
        let (path, db) = db("same");
        let bot = db.create_bot("Ann", "c", "s", "claude", None, true).id;
        let (a, _) = db.add_pending(&bot, None, "Renew  the È key", None, 1).unwrap();
        assert_eq!(db.add_pending("other", None, "renew the è KEY", Some(9), 2).unwrap(), (a, false));
        assert_eq!(at(&db, a), ("open".into(), None), "nothing changed");
        db.act_pending(a, Act::Do(None), None, 3, true).unwrap();
        assert!(!db.add_pending(&bot, None, "renew the è key", None, 4).unwrap().1, "being done");
        db.act_pending(a, Act::Done, None, 5, true).unwrap();
        assert!(db.add_pending(&bot, None, "renew the è key", None, 6).unwrap().1);
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn given_to_a_bot_it_goes_to_that_one_or_to_nobody() {
        let (path, db) = db("give");
        let lead = db.create_bot("Lead", "c", "s", "claude", None, true).id;
        let ben = db.create_bot("Ben", "c", "s", "claude", None, false).id;
        let p = db.create_project("Demo").unwrap()["id"].as_str().unwrap().to_string();
        let ask = db.add_user_message(&lead, "Look into it", None, None, Some(&p)).unwrap().0;
        let (a, _) = db.add_pending(&lead, Some(ask.id), "Ship it", None, 1).unwrap();
        let give = |to| db.act_pending(a, Act::Do(Some(to)), Some(1), 2, true);
        assert!(matches!(give("gone"), Err(Fail::Bad(_))));
        assert_eq!((at(&db, a).0, db.pending().len()), ("open".into(), 1), "nothing was saved nor sent, not even to the primary one");
        let (v, m) = give(&ben).unwrap();
        let m = m.unwrap();
        assert_eq!((&m.bot_id, m.thread, m.text), (&ben, m.id, format!("Do this now, from the pending list (#{a}): Ship it")));
        assert_eq!((&v["botId"], &v["chat"]), (&json!(lead), &json!({ "botId": ben, "messageId": m.id })), "who wrote it stays");
        assert!(db.joined_since(m.id, 0), "in the project it came from");
        assert!(matches!(give(&lead), Err(Fail::Taken(_))), "and it goes once");
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn do_goes_to_the_bot_or_the_primary_one_and_stays_in_the_project() {
        let (path, db) = db("do");
        assert!(matches!(db.add_pending("gone", None, "Nobody", None, 1).map(|(id, _)| db.act_pending(id, Act::Do(None), None, 2, true)), Ok(Err(Fail::Bad(_)))));
        assert_eq!(at(&db, 1).0, "open", "nothing was saved");
        let lead = db.create_bot("Lead", "c", "s", "claude", None, true).id;
        let ben = db.create_bot("Ben", "c", "s", "claude", None, false).id;
        let p = db.create_project("Demo").unwrap()["id"].as_str().unwrap().to_string();
        let ask = db.add_user_message(&ben, "Look into it", None, None, Some(&p)).unwrap().0;
        let (a, _) = db.add_pending(&ben, Some(ask.id), "Ship it", None, 1).unwrap();
        let v = item(&db.c(), a, true).unwrap();
        assert_eq!((v["thread"].as_i64(), &v["about"], &v["chat"]), (Some(ask.id), &json!({ "botId": ben, "title": "Look into it" }), &Value::Null));
        // Added by another Bot in a task of that request: the chat is still the one it was written in.
        let task = db.add_task(&lead, &ben, "Do a part", Some(ask.id), &std::env::temp_dir(), &Default::default()).unwrap().0;
        let (t, _) = db.add_pending(&lead, Some(task.id), "From a task", None, 1).unwrap();
        assert_eq!(item(&db.c(), t, true).unwrap()["about"], v["about"]);
        assert!(db.pending_list(1, false).unwrap()[1].get("about").is_none(), "a Bot doesn't read the user's requests here");
        let m = db.act_pending(a, Act::Do(None), None, 2, true).unwrap().1.unwrap();
        assert_eq!((&m.bot_id, m.thread), (&ben, m.id));
        assert!(db.joined_since(m.id, 0));
        assert_eq!(item(&db.c(), a, true).unwrap()["chat"], json!({ "botId": ben, "messageId": m.id }));
        let (b, _) = db.add_pending(&ben, Some(ask.id), "Then this", None, 1).unwrap();
        db.delete_bot(&ben);
        assert_eq!(db.act_pending(b, Act::Do(None), None, 3, true).unwrap().1.unwrap().bot_id, lead);
        assert_eq!(item(&db.c(), a, true).unwrap()["chat"], Value::Null);
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
