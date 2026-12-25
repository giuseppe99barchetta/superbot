//! Keys the user saves in the app: each goes from the page to a file of its own, never through the chat, the database, the
//! live events or the logs. A Bot gets the name, and uses it with `botctl secret run`, which doesn't show the value.
//! It guards against mistakes, not against a hostile Bot: they all run as one system user. See docs/adr/0027-secrets.md.

use crate::{backup, bad, db, need_bot, not_found, user_only, ApiError, AppState, User};
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde_json::{json, Value};
use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::PathBuf;
use std::sync::OnceLock;
use std::{fs, io};

const MAX_CHARS: usize = 4096;
/// The first line of every file written here, and the end of its name. Without both it is someone else's, and is never listed, changed or deleted.
const MARK: &str = "superbot-secret 1\n";
const EXT: &str = ".superbot-secret";
/// While it is written: this and 16 hex digits.
const TMP: &str = ".superbot-secret-";

/// SECRETS_DIR. Not set: secrets are off.
static DIR: OnceLock<PathBuf> = OnceLock::new();

/// Can the user save secrets here? Only a logged-in user may, so not without a password.
pub fn on() -> bool {
    DIR.get().is_some() && crate::PASSWORD.get().is_some_and(|p| !p.is_empty())
}

/// At start. `shown`: folders whose files the app or the Bots' work show. A folder that won't do turns secrets off, never botd.
pub fn init(dir: PathBuf, shown: &[PathBuf]) {
    match prepare(&dir, shown) {
        Ok(dir) => DIR.set(dir).unwrap(),
        Err(e) => eprintln!("secrets: off, SECRETS_DIR can't be used: {e}"),
    }
}

fn prepare(dir: &std::path::Path, shown: &[PathBuf]) -> io::Result<PathBuf> {
    if !dir.is_absolute() {
        return Err(io::Error::other("not an absolute path"));
    }
    let real = |p: &std::path::Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let apart = |d: PathBuf| if shown.iter().any(|s| d.starts_with(real(s))) { Err(io::Error::other("inside a folder the app shows")) } else { Ok(d) };
    apart(real(dir))?;
    fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    let dir = apart(dir.canonicalize()?)?;
    if fs::metadata(&dir)?.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::other("others can open the folder: make it 0700, or name one that doesn't exist yet")); // it may be someone else's: not ours to change
    }
    for e in fs::read_dir(&dir)?.flatten() {
        let name = e.file_name();
        let made_here = name.to_str().and_then(|n| n.strip_prefix(TMP)).is_some_and(|r| r.len() == 16 && r.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        if made_here && text(&e.path()).is_some() {
            let _ = fs::remove_file(e.path()); // a crash while saving
        }
    }
    Ok(dir)
}

fn name_ok(n: &str) -> Result<(), &'static str> {
    let shape = (2..=64).contains(&n.len()) && n.starts_with(|c: char| c.is_ascii_uppercase()) && n.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_');
    if !shape {
        return Err("The name has 2 to 64 capitals, digits and _, and starts with a letter");
    }
    if ["PATH", "HOME"].contains(&n) || n.starts_with("LD_") || n.starts_with("BOT_") {
        return Err("This name is reserved");
    }
    Ok(())
}

fn value_ok(v: &str) -> Result<(), &'static str> {
    if v.trim().is_empty() || v.chars().count() > MAX_CHARS || v.chars().any(char::is_control) {
        return Err("The value must be one line of 1 to 4096 characters, not only spaces, without control characters");
    }
    Ok(())
}

struct Secret {
    bots: Vec<String>,
    value: String,
}

fn path(dir: &std::path::Path, name: &str) -> PathBuf {
    dir.join(format!("{name}{EXT}"))
}

/// What a file of ours holds after its first line; None if it isn't one. Never through a link put in its place.
fn text(path: &std::path::Path) -> Option<String> {
    let file = fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut text = String::new();
    file.take(256 * 1024).read_to_string(&mut text).ok()?;
    text.strip_prefix(MARK).map(String::from)
}

fn read(dir: &std::path::Path, name: &str) -> Option<Secret> {
    let v: Value = serde_json::from_str(&text(&path(dir, name))?).ok()?;
    let bots = v["bots"].as_array()?.iter().filter_map(|b| b.as_str().map(String::from)).collect();
    Some(Secret { bots, value: v["value"].as_str()?.into() })
}

/// Whole or not at all: the one before stays as it was if anything fails. AlreadyExists when the name is taken, unless by one of ours and with `replace`.
/// shortcut: a file put there between the look and the rename is lost, renameat2 if others ever write names like ours.
fn write(dir: &std::path::Path, name: &str, s: &Secret, replace: bool) -> io::Result<()> {
    let tmp = dir.join(format!("{TMP}{}", crate::random_hex(8)));
    let put = || {
        let mut f = backup::new_file(&tmp)?;
        f.write_all(format!("{MARK}{}", json!({ "bots": s.bots, "value": s.value })).as_bytes())?;
        f.sync_all()?;
        if replace && text(&path(dir, name)).is_some() {
            fs::rename(&tmp, path(dir, name))?;
        } else {
            fs::hard_link(&tmp, path(dir, name))?;
        }
        let _ = fs::File::open(dir).and_then(|d| d.sync_all()); // it is saved already: no reason to say it failed
        Ok(())
    };
    let done = put();
    let _ = fs::remove_file(&tmp);
    done
}

/// The names of ours, in order.
fn names(dir: &std::path::Path) -> Vec<String> {
    let mut all: Vec<String> = fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| e.file_name().to_str()?.strip_suffix(EXT).map(String::from)).filter(|n| name_ok(n).is_ok() && text(&path(dir, n)).is_some()).collect();
    all.sort();
    all
}

/// For the filters that keep secrets out of prompts and of the index.
pub fn values() -> Vec<String> {
    let Some(dir) = DIR.get() else { return Vec::new() };
    names(dir).iter().filter_map(|n| read(dir, n)).map(|s| s.value).collect()
}

fn dir() -> Result<&'static PathBuf, ApiError> {
    DIR.get().ok_or_else(|| ApiError(StatusCode::SERVICE_UNAVAILABLE, "Secrets are off on this server: its log says why".into()))
}

/// Only what kind of error: nothing of the request.
fn storage(e: io::Error) -> ApiError {
    eprintln!("secrets: {}", e.kind());
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't change the secret on the server's disk. Nothing was changed.".into())
}

/// Read by hand: the extractor's own errors could repeat what was sent.
fn body(data: &Bytes) -> Result<Value, ApiError> {
    serde_json::from_slice(data).map_err(|_| bad("The request isn't valid JSON"))
}

fn private(r: impl IntoResponse) -> Response {
    ([(header::CACHE_CONTROL, "no-store")], r).into_response()
}

/// `[{name, bots, savedAt}]`, never a value.
pub async fn list(Extension(user): Extension<User>) -> Result<Response, ApiError> {
    user_only(user)?;
    let dir = dir()?;
    let saved = |n: &str| fs::symlink_metadata(path(dir, n)).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64);
    let all: Vec<Value> = names(dir).iter().map(|n| json!({ "name": n, "bots": read(dir, n).map(|s| s.bots).unwrap_or_default(), "savedAt": saved(n) })).collect();
    Ok(private(Json(all)))
}

/// `{value, bots, replace?}`. 409 if the name is taken and `replace` isn't true.
pub async fn put(State(app): State<AppState>, Path(name): Path<String>, Extension(user): Extension<User>, data: Bytes) -> Result<Response, ApiError> {
    user_only(user)?;
    let dir = dir()?;
    name_ok(&name).map_err(bad)?;
    let v = body(&data)?;
    let value = v["value"].as_str().unwrap_or_default();
    value_ok(value).map_err(bad)?;
    let mut bots: Vec<String> = Vec::new();
    for b in v["bots"].as_array().into_iter().flatten() {
        let id = need_bot(&app, b.as_str().unwrap_or_default())?.id;
        if !bots.contains(&id) {
            bots.push(id);
        }
    }
    if bots.is_empty() {
        return Err(bad("Pick at least one Bot"));
    }
    write(dir, &name, &Secret { bots: bots.clone(), value: value.into() }, v["replace"] == true).map_err(|e| match e.kind() {
        ErrorKind::AlreadyExists => ApiError(StatusCode::CONFLICT, match text(&path(dir, &name)) {
            Some(_) => "There is a secret with this name already".into(),
            None => "A file that isn't SuperBot's has this name in the secrets folder: use another name".into(),
        }),
        _ => storage(e),
    })?;
    eprintln!("secrets: {name} saved");
    // The Bots that asked for it and may now use it hear it. One the user unticked keeps its card.
    for bot in &bots {
        for card in asked(&app, bot, &name) {
            let _ = crate::answer_card(&app, bot, card, 0, None); // answered meanwhile: nothing to say
        }
    }
    Ok(private(StatusCode::NO_CONTENT))
}

pub async fn delete(Path(name): Path<String>, Extension(user): Extension<User>) -> Result<Response, ApiError> {
    user_only(user)?;
    let dir = dir()?;
    name_ok(&name).map_err(bad)?;
    if text(&path(dir, &name)).is_none() {
        return Err(not_found("Secret"));
    }
    fs::remove_file(path(dir, &name)).map_err(|e| if e.kind() == ErrorKind::NotFound { not_found("Secret") } else { storage(e) })?;
    let _ = fs::File::open(dir).and_then(|d| d.sync_all());
    eprintln!("secrets: {name} deleted");
    Ok(private(StatusCode::NO_CONTENT))
}

/// `{from, run, key}` from `botctl secret run`: the value as text, for a run at work of a Bot the user picked.
pub async fn give(State(app): State<AppState>, Path(name): Path<String>, data: Bytes) -> Result<Response, ApiError> {
    let v = body(&data)?;
    let (bot, run) = (v["from"].as_str().unwrap_or_default(), v["run"].as_i64().unwrap_or(0));
    let no = |why: String| ApiError(StatusCode::FORBIDDEN, why);
    if !app.owns_run(bot, run, v["key"].as_str().unwrap_or_default()) {
        return Err(no("Only the Bot's own run can use a secret, while it works".into()));
    }
    let dir = dir()?;
    let may = |n: &str| read(dir, n).filter(|s| s.bots.iter().any(|b| b == bot));
    let Some(s) = name_ok(&name).ok().and_then(|_| may(&name)) else {
        let mine: Vec<String> = names(dir).into_iter().filter(|n| may(n).is_some()).collect();
        let mine = if mine.is_empty() { "none".into() } else { mine.join(", ") };
        return Err(no(format!("No such secret for this Bot. It can use: {mine}. Ask the user for one with botctl secret ask NAME \"<what it is for>\"")));
    };
    eprintln!("secrets: {name} used by {bot}, run {run}");
    Ok(private(s.value))
}

/// The cards of this Bot that still wait for this secret.
/// shortcut: only among its 20 oldest open cards, as `open_cards` gives them; a query of its own if Bots ever leave more.
fn asked(app: &AppState, bot: &str, name: &str) -> Vec<i64> {
    app.db.open_cards(bot, db::now()).iter().filter(|c| c["secret"] == name).filter_map(|c| c["id"].as_i64()).collect()
}

/// `{from, run, key, text}` from `botctl secret ask`: a card in the chat, whose button opens the field, and the wait for it.
/// Only a run at work may, with its key: the card offers to give the secret to the Bot it names.
pub async fn ask(State(app): State<AppState>, Path(name): Path<String>, data: Bytes) -> Result<String, ApiError> {
    let v = body(&data)?;
    let (bot, run) = (need_bot(&app, v["from"].as_str().unwrap_or_default())?, v["run"].as_i64().unwrap_or(0));
    if !app.owns_run(&bot.id, run, v["key"].as_str().unwrap_or_default()) {
        return Err(ApiError(StatusCode::FORBIDDEN, "Only the Bot's own run can ask for a secret, while it works".into()));
    }
    if !on() {
        return Err(ApiError(StatusCode::SERVICE_UNAVAILABLE, "The user can't save secrets on this server: tell them what you need in your answer".into()));
    }
    name_ok(&name).map_err(bad)?;
    let text = v["text"].as_str().map(str::trim).filter(|t| !t.is_empty()).ok_or_else(|| bad("Say what it is for"))?;
    let text: String = text.chars().take(300).collect();
    let caller = app.caller(&bot.id, Some(run)).map_err(bad)?;
    // Asked again after a wait that ran out: this card takes the place of the one before, so one save gives one answer.
    for card in asked(&app, &bot.id, &name) {
        if !app.waited_on(card) && matches!(app.db.dismiss_question(&bot.id, card, db::now()), db::Settle::Done(_)) {
            app.push_card(card);
        }
    }
    let q = json!({ "title": text, "options": [format!("Saved {name}"), "Not now"], "handoff": true, "secret": name });
    Ok(crate::answered(app.handoff(&bot, caller, q, app.cfg.ask_timeout).await, caller.worker))
}

/// What a Bot's instructions say about them, once the user can save some.
pub fn prompt(botctl: &str) -> String {
    if !on() {
        return String::new();
    }
    format!(
        "- Keys the user saved for you: run what needs one as `{botctl} secret run NAME -- sh -c 'curl -H \"Authorization: Bearer $NAME\" ...'`, in single quotes. Never print a key or write it anywhere. If you need another one, run `{botctl} secret ask NAME \"<what it is for, in one line>\"`: the user gets a field for it outside the chat, and the command waits, so give it a 10 minute timeout. Never ask them to paste a key in the chat.\n"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    fn folder(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("botd-secrets-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d.canonicalize().unwrap()
    }

    fn secret(value: &str) -> Secret {
        Secret { bots: vec!["b1".into()], value: value.into() }
    }

    fn mode(p: &std::path::Path) -> u32 {
        fs::symlink_metadata(p).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn names_and_values() {
        for ok in ["AB", "TMDB_KEY", "A1", "PATHS", "HOME_2", &"A".repeat(64)] {
            assert!(name_ok(ok).is_ok(), "{ok}");
        }
        for wrong in ["", "A", "1A", "_A", "tmdb", "A-B", "A B", "A/B", "..", "A\n", "É1", &"A".repeat(65), "PATH", "HOME", "LD_PRELOAD", "BOT_TOKEN"] {
            assert!(name_ok(wrong).is_err(), "{wrong:?}");
        }
        assert!(value_ok("x").is_ok() && value_ok("éé").is_ok() && value_ok(&"é".repeat(4096)).is_ok());
        for wrong in ["", "  ", "abcde\nfghi", "abcde\tfghi", "abcdefgh\0", &"x".repeat(4097)] {
            assert!(value_ok(wrong).is_err());
        }
    }

    #[test]
    fn a_folder_and_files_only_for_us() {
        let root = folder("modes");
        let dir = prepare(&root.join("s"), &[root.join("work")]).unwrap();
        write(&dir, "KEY_A", &secret("one"), false).unwrap();
        assert_eq!((mode(&dir), mode(&path(&dir, "KEY_A"))), (0o700, 0o600));
        let (ours, not) = (dir.join(format!("{TMP}0011223344556677")), dir.join(format!("{TMP}8899aabbccddeeff")));
        fs::write(&ours, format!("{MARK}{{\"bo")).unwrap();
        fs::write(&not, "half").unwrap();
        prepare(&dir, &[]).unwrap();
        assert!(!ours.exists() && not.exists(), "what a crash left goes, if it is ours");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o750)).unwrap();
        assert!(prepare(&dir, &[]).is_err());
        assert_eq!(mode(&dir), 0o750, "not ours to change");
        assert_eq!(names(&dir), ["KEY_A"]);
        fs::create_dir_all(root.join("work")).unwrap();
        symlink(root.join("work"), root.join("away")).unwrap();
        for wrong in [root.join("work"), root.join("work/s"), root.join("away/s"), "s".into()] {
            assert!(prepare(&wrong, &[root.join("work")]).is_err(), "{wrong:?}");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_link_in_its_place_is_never_followed() {
        let dir = folder("links");
        let out = folder("links-out").join("F");
        fs::write(&out, format!(r#"{MARK}{{"bots":["b1"],"value":"other"}}"#)).unwrap();
        symlink(&out, path(&dir, "KEY_A")).unwrap();
        assert!(read(&dir, "KEY_A").is_none());
        for replace in [false, true] {
            assert_eq!(write(&dir, "KEY_A", &secret("new"), replace).unwrap_err().kind(), ErrorKind::AlreadyExists);
        }
        assert!(names(&dir).is_empty());
        assert!(fs::read_to_string(&out).unwrap().contains("other"), "what it pointed to is as it was");
        assert!(fs::symlink_metadata(path(&dir, "KEY_A")).unwrap().is_symlink());
    }

    #[test]
    fn a_save_that_fails_leaves_the_one_before() {
        let dir = folder("fails");
        write(&dir, "KEY_A", &secret("before"), false).unwrap();
        assert_eq!(write(&dir, "KEY_A", &secret("x"), false).unwrap_err().kind(), ErrorKind::AlreadyExists);
        fs::create_dir(path(&dir, "KEY_B")).unwrap(); // the last step fails
        assert!(write(&dir, "KEY_B", &secret("x"), true).is_err());
        assert_eq!(read(&dir, "KEY_A").unwrap().value, "before");
        assert!(fs::read_dir(&dir).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().starts_with('.')), "nothing half done stays");
        fs::remove_dir_all(dir).unwrap();
    }
}
