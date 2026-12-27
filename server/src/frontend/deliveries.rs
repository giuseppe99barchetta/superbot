//! The files the Bots delivered (ADR 0038): the ones they named in a line of their own answers, newest first. Nothing is
//! stored and no folder is searched: the messages tell, and the disk says if the file is still there.
use super::*;
use crate::db::Named;
use crate::telegram::{FILE_PATH, SEND_FILE, at, marked_lines, place, sensitive};
use std::collections::HashSet;

/// Answers read for one page, and the files looked at in one of them.
const PAGE: usize = 50;
const PER_ANSWER: usize = 20;

#[derive(Deserialize)]
pub struct Page {
    before: Option<i64>,
    limit: Option<usize>,
    /// Only the files this Bot made.
    bot: Option<String>,
}

/// `{items, next}`: the files named in the `limit` answers before the message `before`, and the `before` of the next page
/// (null: no more). A page may have no files and still have a next one.
pub async fn deliveries(State(app): State<AppState>, Extension(user): Extension<User>, Query(q): Query<Page>) -> Res {
    crate::user_only(user)?;
    let failed = || ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't read the deliveries".into());
    let limit = q.limit.unwrap_or(PAGE).clamp(1, PAGE);
    let v = tokio::task::spawn_blocking(move || shelf(&app, q.before.unwrap_or(i64::MAX), limit, q.bot.as_deref())).await.map_err(|_| failed())?;
    Ok(Json(v.map_err(|_| failed())?))
}

/// Every name of a file's path from its folder on, and the Bot whose attachments it is in: the same for each way to write it.
type Place<'a> = (Vec<&'a str>, Option<&'a str>);

/// The files a text names. In a Bot's own, a line in a code block or a quote is an example.
fn files<'a>(app: &'a AppState, text: &'a str, by_bot: bool) -> impl Iterator<Item = Place<'a>> {
    marked_lines(text)
        .filter(move |(_, example)| !(by_bot && *example))
        .filter_map(|(l, _)| l.trim().strip_prefix(FILE_PATH).or_else(|| l.trim().strip_prefix(SEND_FILE)))
        .filter_map(|path| place(app, path.trim()).map(|(_, names, bot)| (names, bot)))
}

/// May it be on show? Hidden files, and the ones made to hold secrets, are left out without a word.
fn may_show(names: &[&str]) -> bool {
    let name = names.last().unwrap_or(&"");
    names.iter().all(|n| files::visible(n)) && !sensitive(name) && !crate::changes::secret_file(name)
}

fn shelf(app: &AppState, before: i64, limit: usize, only: Option<&str>) -> rusqlite::Result<serde_json::Value> {
    let (answers, more) = app.db.answers_with_files(before, limit, only)?;
    let last = answers.last().map_or(0, |m| m.id);
    let notes = app.db.notes_with_files()?;
    let (mut seen, mut items) = (HashSet::new(), Vec::new());
    for file in answers.iter().flat_map(|m| files(app, &m.text, true).take(PER_ANSWER)) {
        if !may_show(&file.0) || !seen.insert(file.clone()) {
            continue;
        }
        let all: Vec<Named> = app.db.naming(&file.0[file.0.len() - 2..].join(" "))?.into_iter().filter(|m| files(app, &m.text, m.by_bot).any(|f| f == file)).collect();
        // The user's own, sent to a Bot that then named it.
        let Some(first) = all.first().filter(|m| m.by_bot) else { continue };
        if notes.iter().any(|(at, text)| *at <= first.at && files(app, text, false).any(|f| f == file)) {
            continue;
        }
        // One row for each file: the last time the Bot that made it gave it, not who passed it on. In the outbox the path
        // doesn't tell whose it is: the first that named it in the last request it is in.
        let by_bots = || all.iter().filter(|m| m.by_bot);
        let maker = file.1.or_else(|| by_bots().find(|m| Some(m.thread) == by_bots().next_back().map(|l| l.thread)).map(|m| m.bot.as_str()));
        let Some(m) = by_bots().rfind(|m| Some(m.bot.as_str()) == maker).or_else(|| by_bots().next_back()) else { continue };
        let bot = maker.unwrap_or(&m.bot);
        if m.id >= before || m.id < last || only.is_some_and(|o| o != bot) || app.db.bot(bot).is_none() {
            continue; // on another page, or another Bot's
        }
        let (name, dirs) = file.0.split_last().unwrap();
        let base = if file.1.is_some() { &app.cfg.data_dir } else { &app.cfg.workspace };
        let (state, size) = match at::walk(base, dirs, false).and_then(|d| at::stat(&d, name)) {
            Ok(st) if st.st_mode & libc::S_IFMT == libc::S_IFREG && st.st_nlink == 1 => (if st.st_size as u64 > files::MAX_FILE { "big" } else { "ok" }, Some(st.st_size)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => ("gone", None),
            _ => continue, // a link, a folder
        };
        let (area, path) = if file.1.is_some() { ("attachments", file.0[3..].join("/")) } else { ("workspace", file.0.join("/")) };
        let task = m.task.map(|id| json!({ "id": id, "title": m.title }));
        items.push((m.id, json!({ "id": m.id, "at": m.at, "bot": bot, "chat": m.bot, "thread": m.thread, "task": task, "name": name, "area": area, "path": path, "size": size, "state": state })));
    }
    items.sort_by_key(|(id, _)| std::cmp::Reverse(*id));
    Ok(json!({ "items": items.into_iter().map(|(_, v)| v).collect::<Vec<_>>(), "next": more.then_some(last) }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telegram::tests::app;
    use std::sync::Arc;

    const HEX: &str = "0123456789abcdef0123456789abcdef";

    struct Shelf {
        app: Arc<crate::App>,
        ann: String,
        ben: String,
    }

    impl Shelf {
        fn new(name: &str) -> Shelf {
            let app = app(name);
            let bot = |n: &str| app.db.create_bot(n, "#111", "round", "claude", None, false).id;
            let (ann, ben) = (bot("Ann"), bot("Ben"));
            Shelf { app, ann, ben }
        }
        /// A file in the attachments of `bot`: its path.
        fn file(&self, bot: &str, n: u8, name: &str) -> String {
            let dir = self.app.bot_dir(bot).join(format!("attachments/{n:02x}{}", &HEX[2..]));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(name), "12345").unwrap();
            dir.join(name).display().to_string()
        }
        fn say(&self, bot: &str, role: &str, text: &str) -> i64 {
            self.app.db.add_message(bot, role, text, None, false, None).id
        }
        fn page(&self, before: i64, limit: usize) -> (Vec<serde_json::Value>, Option<i64>) {
            self.page_of(None, before, limit)
        }
        fn page_of(&self, only: Option<&str>, before: i64, limit: usize) -> (Vec<serde_json::Value>, Option<i64>) {
            let v = shelf(&self.app, before, limit, only).unwrap();
            (v["items"].as_array().unwrap().clone(), v["next"].as_i64())
        }
        fn names(&self) -> Vec<String> {
            self.page(i64::MAX, 50).0.iter().map(|i| i["name"].as_str().unwrap().to_string()).collect()
        }
    }

    #[test]
    fn a_file_is_there_once_with_the_bot_that_made_it() {
        let s = Shelf::new("shelf-once");
        let (png, md) = (s.file(&s.ben, 1, "a.png"), s.file(&s.ben, 2, "b c.md"));
        s.say(&s.ben, "bot", &format!("Old\nFile path: {png}"));
        let made = s.say(&s.ben, "bot", &format!("Done\nFile path: {png}\n  Send file: {md}\nFile path: {md}"));
        // Passed on, and as the message that brings it to who asked.
        s.say(&s.ann, "reply", &format!("File path: {png}"));
        s.say(&s.ann, "bot", &format!("Here it is\nFile path: {png}"));
        let (items, next) = s.page(i64::MAX, 50);
        assert_eq!(next, None);
        let got: Vec<_> = items.iter().map(|i| (i["name"].as_str().unwrap(), i["bot"].as_str().unwrap(), i["id"].as_i64().unwrap(), i["state"].as_str().unwrap(), i["size"].as_i64())).collect();
        assert_eq!(got, [("a.png", s.ben.as_str(), made, "ok", Some(5)), ("b c.md", s.ben.as_str(), made, "ok", Some(5))]);
        assert_eq!((items[0]["area"].as_str(), items[0]["path"].as_str()), (Some("attachments"), Some(format!("01{}/a.png", &HEX[2..]).as_str())));
        assert!(items[0]["task"].is_null());
        // Page by page: the same rows, each once, also when a page has none.
        let (mut before, mut all, mut pages) = (i64::MAX, vec![], 0);
        loop {
            let (i, next) = s.page(before, 1);
            all.extend(i);
            pages += 1;
            match next { Some(n) => before = n, None => break }
        }
        assert_eq!((all, pages), (items, 3));
        // A Bot that is gone takes its files along, also the ones another named.
        s.app.db.delete_bot(&s.ben);
        assert!(s.names().is_empty());
    }

    #[test]
    fn the_outbox_is_of_who_first_named_it() {
        let s = Shelf::new("shelf-outbox");
        let out = s.app.cfg.workspace.join("outbox");
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(out.join("r.pdf"), "1").unwrap();
        let line = format!("Send file: {}", out.join("r.pdf").display());
        let asked = s.say(&s.ann, "user", "make it");
        s.app.db.add_bubble(&s.ben, Some(asked), &line, None, false).unwrap();
        s.app.db.add_bubble(&s.ann, Some(asked), &line, None, false).unwrap();
        let (items, _) = s.page(i64::MAX, 50);
        assert_eq!(items.len(), 1);
        assert_eq!((items[0]["bot"].as_str(), items[0]["area"].as_str(), items[0]["path"].as_str(), items[0]["thread"].as_i64()), (Some(s.ben.as_str()), Some("workspace"), Some("outbox/r.pdf"), Some(asked)));
    }

    #[test]
    fn what_is_no_delivery_stays_out() {
        let s = Shelf::new("shelf-out");
        let say = |t: &str| s.say(&s.ann, "bot", t);
        let good = s.file(&s.ann, 1, "good.md");
        // The user's: in a message, or in a note to a job.
        let (mine, noted) = (s.file(&s.ann, 2, "mine.md"), s.file(&s.ann, 3, "noted.md"));
        let run = s.say(&s.ann, "user", &format!("Attachment: mine.md\nFile path: {mine}\nlook"));
        rusqlite::Connection::open(s.app.cfg.data_dir.join("app.sqlite")).unwrap()
            .execute("INSERT INTO notes (run_id, bot_id, text, mode, created_at) VALUES (?, ?, ?, 'next', 1)", rusqlite::params![run, s.ann, format!("Attachment: n\nFile path: {noted}")]).unwrap();
        say(&format!("File path: {mine}\nFile path: {noted}"));
        // Examples.
        let ex = s.file(&s.ann, 4, "example.md");
        say(&format!("```\nFile path: {ex}\n```\n> File path: {ex}\n    File path: {ex}\nIt is File path: {ex}"));
        // Secrets, by the rules of the changes and by Telegram's.
        for (i, n) in [".env", "prod.env", "server.pem", "id_rsa", "credentials.json", "app.sqlite", "x.db", ".hidden"].into_iter().enumerate() {
            say(&format!("File path: {}", s.file(&s.ann, 10 + i as u8, n)));
        }
        // Elsewhere, `..`, a link to a file or a folder, a second name of a file, a folder.
        let dir = std::path::Path::new(&good).parent().unwrap().to_path_buf();
        std::os::unix::fs::symlink(&good, dir.join("link.md")).unwrap();
        std::os::unix::fs::symlink(&dir, dir.parent().unwrap().join("way")).unwrap();
        let hard = s.file(&s.ann, 5, "hard.md");
        std::fs::hard_link(&hard, dir.join("hard2.md")).unwrap();
        std::fs::create_dir(dir.join("folder")).unwrap();
        for p in [
            "/etc/hostname".into(), "relative/a.md".into(), format!("{}/x/../good.md", dir.display()), format!("{}/link.md", dir.display()),
            format!("{}/way/good.md", dir.parent().unwrap().display()), hard, format!("{}/folder", dir.display()),
            s.app.bot_dir(&s.ann).join("MEMORY.md").display().to_string(), s.app.cfg.workspace.join("notes.md").display().to_string(),
        ] {
            say(&format!("File path: {p}"));
        }
        assert!(s.names().is_empty(), "{:?}", s.names());
        // Gone, and too big for the browser: there, and told.
        let (gone, big) = (s.file(&s.ann, 6, "gone.zip"), s.file(&s.ann, 7, "big.zip"));
        std::fs::remove_dir_all(std::path::Path::new(&gone).parent().unwrap()).unwrap();
        std::fs::File::create(&big).unwrap().set_len(files::MAX_FILE + 1).unwrap();
        say(&format!("File path: {good}\nFile path: {gone}\nFile path: {big}"));
        let states: Vec<_> = s.page(i64::MAX, 50).0.iter().map(|i| (i["name"].as_str().unwrap().to_string(), i["state"].as_str().unwrap().to_string())).collect();
        assert_eq!(states, [("good.md", "ok"), ("gone.zip", "gone"), ("big.zip", "big")].map(|(a, b)| (a.to_string(), b.to_string())));
    }

    #[tokio::test]
    async fn a_bots_token_is_refused() {
        let s = Shelf::new("shelf-403");
        for bot in [None, Some(s.ann.clone())] {
            let ask = |user| deliveries(State(s.app.clone()), Extension(User(user)), Query(Page { before: None, limit: None, bot: bot.clone() }));
            assert_eq!(ask(false).await.err().unwrap().0, StatusCode::FORBIDDEN);
            assert!(ask(true).await.is_ok());
        }
    }

    #[test]
    fn the_files_of_one_bot() {
        let s = Shelf::new("shelf-one");
        let out = s.app.cfg.workspace.join("outbox");
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(out.join("r.pdf"), "1").unwrap();
        // Ben's: one he named, one only Ann named, one in the outbox. Ann's: one, which Ben passed on. And a secret of his.
        let (own, told, anns, key) = (s.file(&s.ben, 1, "own.md"), s.file(&s.ben, 2, "told.md"), s.file(&s.ann, 3, "anns.md"), s.file(&s.ben, 4, "prod.env"));
        s.say(&s.ben, "bot", &format!("File path: {own}\nFile path: {key}"));
        s.say(&s.ann, "bot", &format!("File path: {told}"));
        s.say(&s.ben, "bot", &format!("Send file: {}", out.join("r.pdf").display()));
        s.say(&s.ann, "bot", &format!("File path: {anns}"));
        s.say(&s.ben, "bot", &format!("File path: {anns}"));
        let names = |only: &str, before, limit| {
            let (items, next) = s.page_of(Some(only), before, limit);
            (items.iter().map(|i| i["name"].as_str().unwrap().to_string()).collect::<Vec<_>>(), next)
        };
        assert_eq!(names(&s.ben, i64::MAX, 50), (vec!["r.pdf".into(), "told.md".into(), "own.md".into()], None));
        assert_eq!(names(&s.ann, i64::MAX, 50), (vec!["anns.md".into()], None));
        // The answers of the others, or that only pass a file on, take no room on his pages.
        let (first, next) = names(&s.ben, i64::MAX, 1);
        assert_eq!(first, ["r.pdf"]);
        assert_eq!(names(&s.ben, next.unwrap(), 1).0, ["told.md"]);
        // Who isn't there has none, whatever it is called.
        for no in ["", "%", "nobody", "bots"] {
            assert!(names(no, i64::MAX, 50).0.is_empty(), "{no}");
        }
    }
}
