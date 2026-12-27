//! The Bots' pages (ADR 0042): HTML with a name of its own that a Bot writes again and again, with its last versions.
//! The Bot is the run that proves it is its own, and gets only its pages; the user reads and deletes them all.
use super::*;
use crate::db::{self, Db};
use rusqlite::{OptionalExtension, params};
use std::io::Read;

/// New tables only: a version before them ignores them. AUTOINCREMENT: a page deleted and written again is another one.
pub const TABLES: &str = "
    CREATE TABLE IF NOT EXISTS pages (id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      name TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE (bot_id, name));
    CREATE TABLE IF NOT EXISTS page_versions (page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE, n INTEGER NOT NULL,
      html BLOB NOT NULL, bytes INTEGER NOT NULL, at INTEGER NOT NULL, run INTEGER, PRIMARY KEY (page_id, n));";

const MAX_HTML: usize = 512 * 1024;
const MAX_NAME: usize = 64;
const MAX_PAGES: i64 = 20;
const VERSIONS: i64 = 10;

/// What a `put` did: the page, its newest version, and whether that is new. `at` of the page is the last `put`, of a version its change.
#[derive(Debug, PartialEq)]
struct Put {
    id: i64,
    n: i64,
    new: bool,
}

fn pack(html: &str) -> std::io::Result<Vec<u8>> {
    let mut out = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    out.write_all(html.as_bytes())?;
    out.finish()
}

fn unpack(gz: &[u8]) -> rusqlite::Result<String> {
    let mut html = String::new();
    flate2::read::GzDecoder::new(gz).read_to_string(&mut html).map_err(|e| rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Blob, e.into()))?;
    Ok(html)
}

impl Db {
    /// None: the Bot has all the pages it may have.
    fn put_page(&self, bot: &str, name: &str, html: &str, run: Option<i64>, now: i64) -> rusqlite::Result<Option<Put>> {
        let gz = pack(html).map_err(|e| rusqlite::Error::ToSqlConversionFailure(e.into()))?;
        let mut c = self.c();
        let t = c.transaction()?;
        let id: Option<i64> = t.query_row("SELECT id FROM pages WHERE bot_id = ? AND name = ?", [bot, name], |r| r.get(0)).optional()?;
        let id = match id {
            Some(id) => id,
            None if t.query_row("SELECT count(*) FROM pages WHERE bot_id = ?", [bot], |r| r.get::<_, i64>(0))? >= MAX_PAGES => return Ok(None),
            None => {
                t.execute("INSERT INTO pages (bot_id, name, at) VALUES (?, ?, ?)", params![bot, name, now])?;
                t.last_insert_rowid()
            }
        };
        let last: Option<(i64, Vec<u8>)> = t.query_row("SELECT n, html FROM page_versions WHERE page_id = ? ORDER BY n DESC LIMIT 1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        let put = match last {
            // One that can't be read is not the same.
            Some((n, old)) if unpack(&old).is_ok_and(|old| old == html) => Put { id, n, new: false },
            last => {
                let n = last.map_or(1, |(n, _)| n + 1);
                t.execute("INSERT INTO page_versions (page_id, n, html, bytes, at, run) VALUES (?, ?, ?, ?, ?, ?)", params![id, n, gz, html.len() as i64, now, run])?;
                t.execute("DELETE FROM page_versions WHERE page_id = ? AND n <= ?", [id, n - VERSIONS])?;
                Put { id, n, new: true }
            }
        };
        t.execute("UPDATE pages SET at = ? WHERE id = ?", [now, id])?;
        t.commit()?;
        Ok(Some(put))
    }

    /// Every page, or one Bot's, each with its versions from the newest.
    fn pages(&self, bot: Option<&str>) -> rusqlite::Result<Vec<serde_json::Value>> {
        let c = self.c();
        let mut versions = c.prepare("SELECT n, at, bytes FROM page_versions WHERE page_id = ? ORDER BY n DESC")?;
        c.prepare("SELECT id, bot_id, name, at FROM pages WHERE ?1 IS NULL OR bot_id = ?1 ORDER BY name, id")?
            .query_map([bot], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?)))?
            .map(|page| {
                let (id, bot, name, at) = page?;
                let row = |r: &rusqlite::Row| Ok(json!({ "n": r.get::<_, i64>(0)?, "at": r.get::<_, i64>(1)?, "bytes": r.get::<_, i64>(2)? }));
                let versions = versions.query_map([id], row)?.collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(json!({ "id": id, "bot": bot, "name": name, "at": at, "versions": versions }))
            })
            .collect()
    }

    /// The Bot's page that `said` names: by its name, or by the path of a "File path:" line (`link`), which tells apart two Bots' pages with one name.
    /// If only other Bots have it, whose it is.
    fn page_said(&self, bot: &str, said: &str) -> rusqlite::Result<Option<Result<(i64, String), String>>> {
        let id = said.strip_prefix("/pages/").map(|p| p.split('/').next().and_then(|id| id.parse::<i64>().ok()).unwrap_or(0));
        let c = self.c();
        let mut all = c.prepare("SELECT p.id, p.name, b.id, b.name FROM pages p JOIN bots b ON b.id = p.bot_id WHERE CASE WHEN ?1 IS NULL THEN p.name = ?2 ELSE p.id = ?1 END ORDER BY b.id != ?3, p.id")?;
        let mut rows = all.query(params![id, said, bot])?;
        while let Some(r) = rows.next()? {
            let (page, name, owner): (i64, String, String) = (r.get(0)?, r.get(1)?, r.get(2)?);
            if id.is_none() || link(page, &name) == said {
                return Ok(Some(if owner == bot { Ok((page, name)) } else { Err(r.get(3)?) }));
            }
        }
        Ok(None)
    }

    /// The version `n`, or the newest.
    fn page_html(&self, id: i64, n: Option<i64>) -> rusqlite::Result<Option<String>> {
        let gz: Option<Vec<u8>> = self.c().query_row("SELECT html FROM page_versions WHERE page_id = ?1 AND (?2 IS NULL OR n = ?2) ORDER BY n DESC LIMIT 1", params![id, n], |r| r.get(0)).optional()?;
        gz.map(|gz| unpack(&gz)).transpose()
    }

    fn delete_page(&self, id: i64) -> rusqlite::Result<bool> {
        Ok(self.c().execute("DELETE FROM pages WHERE id = ?", [id])? > 0)
    }
}

/// The error goes in the log: it never has the page in it.
fn failed(e: rusqlite::Error) -> ApiError {
    eprintln!("pages: {e}");
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't read or save the pages".into())
}

/// The name as it is kept, if the page can be. No reason repeats what is in it.
fn fit<'a>(name: &'a str, html: &str, secrets: &[String]) -> Result<&'a str, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME || name.chars().any(char::is_control) {
        return Err(format!("A page needs a name of 1 to {MAX_NAME} characters, on one line"));
    }
    if html.trim().is_empty() {
        return Err("The page is empty".into());
    }
    if html.len() > MAX_HTML {
        return Err(format!("The page is too big: at most {} KB, with all that is in it", MAX_HTML / 1024));
    }
    if [name, html].iter().any(|t| crate::recall::has_value(t, secrets)) {
        return Err("There is a password or a key in the page. Take it out and try again".into());
    }
    Ok(name)
}

/// A page as a "File path:" line names it: no file, but the chat opens it as one (`saved` in web/src/lib/workspace.ts) and Telegram gets only the name.
fn link(id: i64, name: &str) -> String {
    format!("/pages/{id}/{}.html", name.replace('/', "-"))
}

/// The Bot's own page that `said` names. Another's is refused with whose it is, or the Bot that was asked for a change would write a second page.
fn own(app: &crate::App, bot: &str, said: &str) -> Result<(i64, String), ApiError> {
    let page = app.db.page_said(bot, said).map_err(failed)?.ok_or_else(|| not_found("Page"))?;
    page.map_err(|owner| ApiError(StatusCode::CONFLICT, format!("This page is {owner}'s, not yours: only {owner} can read and write it. Don't write a page of your own in its place. Pass the request on to {owner}, or tell the user")))
}

fn text<'a>(v: &'a serde_json::Value, key: &str) -> Result<&'a str, ApiError> {
    v[key].as_str().ok_or_else(|| bad(format!("{key} is missing")))
}

/// `botctl page put`: `{from, run, key, name, html}`. `name` is the page's, or the path of its "File path:" line.
pub async fn put(State(app): State<AppState>, Json(v): Json<serde_json::Value>) -> Result<String, ApiError> {
    let (bot, caller) = crate::asking(&app, &v)?;
    if crate::PASSWORD.get().unwrap().is_empty() {
        return Err(bad("Pages are only on a server with a password. Give the user the file in your answer instead"));
    }
    let html = text(&v, "html")?;
    let said = text(&v, "name")?.trim();
    let name = if said.starts_with("/pages/") { own(&app, &bot.id, said)?.1 } else { said.to_owned() };
    let name = fit(&name, html, &crate::recall::secret_values(&app)).map_err(bad)?;
    let done = app.db.put_page(&bot.id, name, html, caller.run, db::now()).map_err(failed)?;
    let Put { id, n, new } = done.ok_or_else(|| bad(format!("You have {MAX_PAGES} pages, no more fit: write one of them again, or ask the user to delete one")))?;
    app.push_page(id);
    let said = if new { format!("Saved as version {n} of \"{name}\". The user finds it in Workspace, Pages.") } else { format!("\"{name}\" is the same as its version {n}: marked as checked now.") };
    Ok(format!("{said}\nTo have it open from the chat too, put this line on its own in your answer, as it is, outside code blocks:\n{} {}", crate::telegram::FILE_PATH, link(id, name)))
}

/// `botctl pages` and `botctl page get`: `{from, run, key}` for the list, with `name` and maybe `version` for one page.
pub async fn mine(State(app): State<AppState>, Json(v): Json<serde_json::Value>) -> Result<String, ApiError> {
    let (bot, _) = crate::asking(&app, &v)?;
    if v["name"].is_null() {
        let day = |ms: &serde_json::Value| chrono::DateTime::from_timestamp_millis(ms.as_i64().unwrap_or(0)).unwrap_or_default().with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M").to_string();
        let line = |p: &serde_json::Value| {
            let all: Vec<String> = p["versions"].as_array().into_iter().flatten().map(|v| v["n"].to_string()).collect();
            format!("{}: changed {}, checked {}, versions {}", p["name"].as_str().unwrap_or_default(), day(&p["versions"][0]["at"]), day(&p["at"]), all.join(" "))
        };
        let pages = app.db.pages(Some(&bot.id)).map_err(failed)?;
        return Ok(if pages.is_empty() { "You have no pages.".into() } else { pages.iter().map(line).collect::<Vec<_>>().join("\n") });
    }
    let (id, _) = own(&app, &bot.id, text(&v, "name")?.trim())?;
    app.db.page_html(id, v["version"].as_i64()).map_err(failed)?.ok_or_else(|| not_found("Version"))
}

pub async fn list(State(app): State<AppState>, Extension(user): Extension<User>) -> Res {
    crate::user_only(user)?;
    Ok(Json(json!(app.db.pages(None).map_err(failed)?)))
}

#[derive(Deserialize)]
pub struct Which {
    v: Option<i64>,
}

/// The HTML as a file to save: never a page of the app's own origin.
pub async fn show(State(app): State<AppState>, Extension(user): Extension<User>, Path(id): Path<i64>, Query(q): Query<Which>) -> Res<Response> {
    crate::user_only(user)?;
    let html = app.db.page_html(id, q.v).map_err(failed)?.ok_or_else(|| not_found("Page"))?;
    let head = [
        (header::CONTENT_TYPE, "application/octet-stream"),
        (header::CONTENT_DISPOSITION, "attachment"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::CACHE_CONTROL, "no-store"),
    ];
    Ok((head, html).into_response())
}

pub async fn delete(State(app): State<AppState>, Extension(user): Extension<User>, Path(id): Path<i64>) -> Result<StatusCode, ApiError> {
    crate::user_only(user)?;
    if !app.db.delete_page(id).map_err(failed)? {
        return Err(not_found("Page"));
    }
    app.push_page(id);
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db(name: &str) -> (Db, std::path::PathBuf, String) {
        let dir = crate::backup::tests::tmp(name);
        let db = Db::open(&dir.join("app.sqlite")).unwrap();
        let bot = db.create_bot("Ann", "#111", "round", "claude", None, false).id;
        (db, dir, bot)
    }

    fn versions(db: &Db, i: usize) -> Vec<i64> {
        db.pages(None).unwrap()[i]["versions"].as_array().unwrap().iter().map(|v| v["n"].as_i64().unwrap()).collect()
    }

    #[test]
    fn a_page_keeps_its_id_and_its_last_ten_versions() {
        let (db, dir, ann) = db("pages");
        let put = |html: &str, now: i64| db.put_page(&ann, "Prices", html, Some(7), now).unwrap().unwrap();
        let Put { id, .. } = put("a", 10);
        assert_eq!((put("b", 20), put("b", 30)), (Put { id, n: 2, new: true }, Put { id, n: 2, new: false }));
        let page = |v: &serde_json::Value| (v["at"].as_i64(), v["versions"][0]["at"].as_i64(), v["versions"][0]["bytes"].as_i64());
        assert_eq!((versions(&db, 0), page(&db.pages(None).unwrap()[0])), (vec![2, 1], (Some(30), Some(20), Some(1))), "checked at 30, changed at 20");
        // What it said before comes back as a new version: only the newest counts.
        assert_eq!(put("a", 40).n, 3);
        for n in 4..=11 {
            put(&format!("è {n}"), 50);
        }
        assert_eq!(versions(&db, 0), (2..=11).rev().collect::<Vec<_>>(), "ten are left");
        assert_eq!((db.page_html(id, None).unwrap().as_deref(), db.page_html(id, Some(2)).unwrap().as_deref(), db.page_html(id, Some(1)).unwrap()), (Some("è 11"), Some("b"), None));
        // Deleted and written again: another page.
        assert!(db.delete_page(id).unwrap() && !db.delete_page(id).unwrap());
        assert_eq!(db.c().query_row("SELECT count(*) FROM page_versions", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        let again = put("a", 60);
        assert!(again.id > id && again.n == 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn each_bot_has_its_own_twenty_and_takes_them_along() {
        let (db, dir, ann) = db("pages-bots");
        let ben = db.create_bot("Ben", "#222", "round", "claude", None, false).id;
        for i in 0..MAX_PAGES {
            assert!(db.put_page(&ann, &format!("p{i:02}"), "x", None, 1).unwrap().is_some());
        }
        assert_eq!(db.put_page(&ann, "more", "x", None, 1).unwrap(), None);
        assert!(db.put_page(&ann, "p00", "y", None, 2).unwrap().unwrap().new, "the ones it has go on");
        let other = db.put_page(&ben, "p00", "Ben's", None, 1).unwrap().unwrap().id;
        // Its own comes first; one that only Ann has says so. The path tells the two apart, and has to be the whole of it.
        let said = |bot: &str, s: &str| db.page_said(bot, s).unwrap();
        assert_eq!((said(&ben, "p00"), said(&ben, "p01"), said(&ben, "p99")), (Some(Ok((other, "p00".into()))), Some(Err("Ann".into())), None));
        assert_eq!((said(&ben, &link(other, "p00")), said(&ann, &link(other, "p00"))), (Some(Ok((other, "p00".into()))), Some(Err("Ben".into()))));
        for no in [link(other, "p01"), link(999, "p00"), "/pages/x/p00.html".into(), "/pages/".into(), format!("/pages/{other}")] {
            assert_eq!(said(&ben, &no), None, "{no}");
        }
        let slash = db.put_page(&ben, "a / b", "x", None, 1).unwrap().unwrap().id;
        assert_eq!(said(&ben, &link(slash, "a / b")), Some(Ok((slash, "a / b".into()))));
        assert!(db.delete_page(slash).unwrap());
        assert_eq!((db.pages(Some(&ben)).unwrap().len(), db.pages(None).unwrap().len()), (1, 21));
        db.delete_bot(&ann);
        assert_eq!(db.pages(None).unwrap().len(), 1);
        assert_eq!(db.c().query_row("SELECT count(*) FROM page_versions", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_page_named_in_an_answer_has_one_name_after_its_id() {
        assert_eq!(link(12, "Prezzi più bassi"), "/pages/12/Prezzi più bassi.html");
        assert_eq!(link(3, "energy / today"), "/pages/3/energy - today.html");
    }

    #[test]
    fn what_can_be_a_page() {
        let secrets = ["k3y-value-long".to_string(), "pin7".into()];
        let no = |name: &str, html: &str| fit(name, html, &secrets).unwrap_err();
        assert_eq!(fit("  Prezzi più bassi ", "<p>x", &secrets), Ok("Prezzi più bassi"));
        assert!(fit(&"è".repeat(MAX_NAME), &"x".repeat(MAX_HTML), &secrets).is_ok());
        for name in ["", "  ", "a\nb", "a\0b", &"è".repeat(MAX_NAME + 1)] {
            assert!(no(name, "x").contains("name"), "{name:?}");
        }
        assert!(no("a", " \n").contains("empty") && no("a", &"x".repeat(MAX_HTML + 1)).contains("512 KB"));
        for (name, html) in [("a", "<b>k3y-value-long</b>"), ("a", "x pin7."), ("k3y-value-long", "x")] {
            let e = no(name, html);
            assert!(e.contains("password or a key") && !secrets.iter().any(|s| e.contains(s.as_str())), "{e}");
        }
        // Only the values: a page that speaks of tokens is one.
        assert!(fit("a", "<script>const token = 'not-a-saved-one'</script> spin77", &secrets).is_ok());
    }
}
