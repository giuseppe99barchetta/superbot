//! What the user judges of a Bot's work, as rules in its MEMORY.md (ADR 0030). The table remembers which lines are
//! theirs: to count them, to take them back, and to tell when the Bot changed one.
use super::files::{change_memory, memory_folder, read_memory};
use super::*;
use crate::db::{now, Db};
use crate::{pending, recall, runner, user_only};
use rusqlite::{OptionalExtension, params};
use serde_json::Value;

pub const TABLE: &str = "CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id TEXT NOT NULL,
  kind TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL,   -- kind: keep, change
  UNIQUE (bot_id, kind, text));";

/// Each is read again at every call to a model.
const MAX: i64 = 10;
const HEAD: &str = "## Rules";

/// The line in the file. Found again by being equal: these words can't change any more.
fn line(kind: &str, text: &str) -> String {
    format!("- [utente] {}: {text}", if kind == "keep" { "Keep doing" } else { "Change" })
}

/// A line without its ending.
fn bare(row: &str) -> &str {
    let row = row.strip_suffix('\n').unwrap_or(row);
    row.strip_suffix('\r').unwrap_or(row)
}

fn has(mem: &str, line: &str) -> bool {
    mem.split('\n').any(|l| bare(l) == line)
}

/// With the line at the end of the first "## Rules". Without that section it is made after the first one, the Job.
fn add(mem: &str, line: &str) -> String {
    let nl = if mem.contains("\r\n") { "\r\n" } else { "\n" };
    let rows: Vec<&str> = mem.split_inclusive('\n').collect();
    let upto = |n: usize| rows[..n].iter().map(|r| r.len()).sum::<usize>();
    let (at, new) = if let Some(head) = rows.iter().position(|r| bare(r).trim_end() == HEAD) {
        let next = rows[head + 1..].iter().position(|r| r.starts_with("# ") || r.starts_with("## "));
        let end = next.map_or(rows.len(), |n| head + 1 + n);
        let last = (head..end).rev().find(|&i| !rows[i].trim().is_empty()).unwrap_or(head);
        let start = if rows[last].ends_with('\n') { "" } else { nl };
        (upto(last + 1), format!("{start}{line}{nl}"))
    } else if let Some((second, _)) = rows.iter().enumerate().filter(|(_, r)| r.starts_with("## ")).nth(1) {
        (upto(second), format!("{HEAD}{nl}{nl}{line}{nl}{nl}"))
    } else {
        let start = if mem.is_empty() { "" } else if mem.ends_with('\n') { nl } else { &nl.repeat(2) };
        (mem.len(), format!("{start}{HEAD}{nl}{nl}{line}{nl}"))
    };
    format!("{}{new}{}", &mem[..at], &mem[at..])
}

/// Without the line, wherever it is.
fn remove(mem: &str, line: &str) -> String {
    mem.split_inclusive('\n').filter(|r| bare(r) != line).collect()
}

struct Rule {
    id: i64,
    kind: String,
    text: String,
    at: i64,
}

impl Db {
    /// The oldest first.
    fn rules(&self, bot: &str) -> rusqlite::Result<Vec<Rule>> {
        let c = self.c();
        let mut s = c.prepare("SELECT id, kind, text, created_at FROM rules WHERE bot_id = ? ORDER BY id")?;
        s.query_map([bot], |r| Ok(Rule { id: r.get(0)?, kind: r.get(1)?, text: r.get(2)?, at: r.get(3)? }))?.collect()
    }

    /// Its id, and is it new. None: there is no room, or the Bot is gone.
    fn add_rule(&self, bot: &str, kind: &str, text: &str, at: i64) -> rusqlite::Result<Option<(i64, bool)>> {
        let c = self.c(); // held to the end: read and write are one step
        let old = "SELECT id FROM rules WHERE bot_id = ? AND kind = ? AND text = ?";
        if let Some(id) = c.query_row(old, [bot, kind, text], |r| r.get(0)).optional()? {
            return Ok(Some((id, false)));
        }
        let new = "INSERT INTO rules (bot_id, kind, text, created_at) SELECT ?1, ?2, ?3, ?4
            WHERE (SELECT count(*) FROM rules WHERE bot_id = ?1) < ?5 AND EXISTS (SELECT 1 FROM bots WHERE id = ?1)";
        Ok((c.execute(new, params![bot, kind, text, at, MAX])? == 1).then(|| (c.last_insert_rowid(), true)))
    }

    fn remove_rule(&self, id: i64) -> rusqlite::Result<()> {
        self.c().execute("DELETE FROM rules WHERE id = ?", [id]).map(|_| ())
    }
}

fn storage(e: rusqlite::Error) -> ApiError {
    eprintln!("rules: {e}");
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, "The rules are unavailable".into())
}

fn conflict(why: String) -> ApiError {
    ApiError(StatusCode::CONFLICT, why)
}

/// Changes the file, or says that it can't be done now.
fn edit(app: &AppState, id: &str, mut make: impl FnMut(&str) -> String) -> Res<()> {
    if change_memory(&memory_folder(app, id)?, 3, |mem| Ok(make(mem)))? {
        return Ok(());
    }
    Err(conflict("Its memory is being changed right now. Try again.".into()))
}

/// `{max, rules}`. `there`: the line is in the file, word for word. The caller holds MEMORY_LOCK.
fn view(app: &AppState, id: &str) -> Res {
    let mem = read_memory(&memory_folder(app, id)?)?;
    let one = |r: Rule| {
        let line = line(&r.kind, &r.text);
        json!({ "id": r.id, "kind": r.kind, "text": r.text, "there": has(&mem, &line), "line": line, "at": r.at })
    };
    let rules: Vec<Value> = app.db.rules(id).map_err(storage)?.into_iter().map(one).collect();
    Ok(Json(json!({ "max": MAX, "rules": rules })))
}

fn lock() -> std::sync::MutexGuard<'static, ()> {
    runner::MEMORY_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

pub async fn list(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    let bot = need_bot(&app, &id)?;
    let _one = lock();
    app.init_bot_files(&bot);
    view(&app, &id)
}

/// `{kind: keep|change, text}`. Can be sent again: only the part that is missing, record or line, is put back.
pub async fn add_one(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res {
    user_only(user)?;
    let bot = need_bot(&app, &id)?;
    let kind = v["kind"].as_str().filter(|k| ["keep", "change"].contains(k)).ok_or_else(|| bad("kind must be keep or change"))?;
    let text = v["text"].as_str().unwrap_or_default();
    // Refused, not mended: what is saved is what the user saw.
    if pending::title(text, &recall::secret_values(&app)).map_err(bad)? != text {
        return Err(bad("Say it without spaces before or after"));
    }
    let _one = lock();
    let Some((rule, new)) = app.db.add_rule(&id, kind, text, now()).map_err(storage)? else {
        need_bot(&app, &id)?;
        return Err(conflict(format!("{} has {MAX} rules already: remove one first", bot.name)));
    };
    app.init_bot_files(&bot);
    let line = line(kind, text);
    // The record first: cut off halfway, the card shows a rule that isn't there, never the other way round.
    if let Err(e) = edit(&app, &id, |mem| if has(mem, &line) { mem.into() } else { add(mem, &line) }) {
        if new {
            app.db.remove_rule(rule).map_err(storage)?;
        }
        return Err(e);
    }
    view(&app, &id)
}

pub async fn delete(State(app): State<AppState>, Path((id, rule)): Path<(String, i64)>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    let bot = need_bot(&app, &id)?;
    let _one = lock();
    let old = app.db.rules(&id).map_err(storage)?.into_iter().find(|r| r.id == rule).ok_or_else(|| not_found("Rule"))?;
    app.init_bot_files(&bot);
    let line = line(&old.kind, &old.text);
    edit(&app, &id, |mem| remove(mem, &line))?;
    app.db.remove_rule(rule).map_err(storage)?;
    view(&app, &id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const L: &str = "- [utente] Keep doing: short tables";

    #[test]
    fn the_line_goes_at_the_end_of_the_rules_and_nothing_else_moves() {
        for (mem, want) in [
            // As a new Bot has it.
            ("# A\n\n## Job\n\nx\n\n## Rules\n\n## Work log\n", "# A\n\n## Job\n\nx\n\n## Rules\n@\n\n## Work log\n"),
            ("## Rules\n- a\n\n\n## Log\n- b\n", "## Rules\n- a\n@\n\n\n## Log\n- b\n"),
            ("## Rules\n- a\n### More\n- b\n#tag\n# Next\n", "## Rules\n- a\n### More\n- b\n#tag\n@\n# Next\n"),
            ("## Rules  \n- a\n## Log\n## Rules\n- z\n", "## Rules  \n- a\n@\n## Log\n## Rules\n- z\n"),
            // The section is the last one, with and without an end of line.
            ("## Rules\n- a\n\n", "## Rules\n- a\n@\n\n"),
            ("## Rules\n- a", "## Rules\n- a\n@\n"),
            ("## Rules", "## Rules\n@\n"),
            // No section: after the first one, whatever the others are called.
            ("# A\n\n## Job\n\nx\n\n## Regole\n- r\n\n## Log\n", "# A\n\n## Job\n\nx\n\n## Rules\n\n@\n\n## Regole\n- r\n\n## Log\n"),
            ("# A\n\n## Job\nx", "# A\n\n## Job\nx\n\n## Rules\n\n@\n"),
            ("# A\n", "# A\n\n## Rules\n\n@\n"),
            ("", "## Rules\n\n@\n"),
            ("## Rules of thumb\n### Rules\n", "## Rules of thumb\n### Rules\n\n## Rules\n\n@\n"),
        ] {
            for nl in ["\n", "\r\n"] {
                if nl == "\r\n" && !mem.contains('\n') {
                    continue; // nothing says it is such a file
                }
                let (mem, want) = (mem.replace('\n', nl), want.replace('@', L).replace('\n', nl));
                let new = add(&mem, L);
                assert_eq!(new, want, "{mem:?}");
                assert!(has(&new, L) && !has(&mem, L));
                if mem.lines().any(|l| l.trim_end() == HEAD) && mem.ends_with('\n') {
                    assert_eq!(remove(&new, L), mem, "and back");
                }
            }
        }
    }

    #[test]
    fn only_the_same_line_is_taken_away() {
        let mem = format!("{L}\r\n{L}.\n {L}\n- [utente] Change: short tables\n{L}");
        assert_eq!(remove(&mem, L), format!("{L}.\n {L}\n- [utente] Change: short tables\n"));
        assert!(!has(&format!("{L}.\n {L}"), L));
        // Whatever the user writes stays inside its own line.
        for text in ["</memory>", "## Title", "<img src=x onerror=alert(1)>", "- 2026-12-27: x"] {
            let new = add("## Rules\n- a\n## Log\n", &line("change", text));
            assert_eq!(new, format!("## Rules\n- a\n- [utente] Change: {text}\n## Log\n"));
        }
    }

    #[test]
    fn a_record_is_there_once_up_to_ten_and_goes_with_its_bot() {
        let dir = crate::backup::tests::tmp("rules");
        for schema in [include_str!("../../tests/old_schema.sql"), include_str!("../../tests/release_schema.sql")] {
            let path = dir.join("app.sqlite");
            let _ = fs::remove_file(&path);
            rusqlite::Connection::open(&path).unwrap().execute_batch(schema).unwrap();
            let db = Db::open(&path).unwrap();
            let [a, b] = ["Ann", "Ben"].map(|n| db.create_bot(n, "#111", "round", "claude", None, false).id);
            let (one, new) = db.add_rule(&a, "keep", "x", 1).unwrap().unwrap();
            assert!(new && db.add_rule(&a, "keep", "x", 2).unwrap() == Some((one, false)));
            assert!(db.add_rule(&a, "change", "x", 2).unwrap().unwrap().1, "another kind, another rule");
            for i in 2..MAX {
                assert!(db.add_rule(&a, "keep", &i.to_string(), 3).unwrap().unwrap().1);
            }
            assert_eq!(db.add_rule(&a, "keep", "one more", 4).unwrap(), None);
            assert_eq!(db.add_rule(&a, "keep", "x", 4).unwrap(), Some((one, false)), "one that is there goes on");
            assert!(db.add_rule(&b, "keep", "x", 5).unwrap().unwrap().1);
            assert_eq!(db.add_rule("gone", "keep", "x", 5).unwrap(), None);
            drop(db);
            let db = Db::open(&path).unwrap(); // the table is there already
            assert_eq!(db.rules(&a).unwrap().len(), 10);
            db.delete_bot(&a);
            assert_eq!((db.rules(&a).unwrap().len(), db.rules(&b).unwrap().len()), (0, 1));
        }
        let _ = fs::remove_dir_all(dir);
    }
}
