//! Telegram: the user's private chat with a Telegram bot, as another way into SuperBot.
//! On only when TELEGRAM_ENV_FILE names a file with TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.
//! The token stays in this process: never in the environment, which harnesses inherit, nor in
//! arguments. Talks through the system `curl` with long polling: no listening port, no webhook.

pub(crate) mod at;
mod html;

use crate::db::{now, Message};
use crate::runner::App;
use crate::NoSecrets;
use crate::settings;
use crate::stt;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::sync::Notify;

/// Marks a message that came from Telegram. Answers to it, and to what it led to, go back there.
pub const PREFIX: &str = "[da Telegram] ";
/// How long answers to a message from Telegram still go there.
const FOLLOW_MS: i64 = 24 * 3_600_000;
/// Whether Telegram is set up: a valid token and chat id. Only this leaves the module.
pub static ON: AtomicBool = AtomicBool::new(false);
/// When getUpdates last answered (ms), 0 never: for the health check.
pub static LAST_OK: AtomicI64 = AtomicI64::new(0);
const HELP: &str = "Write a message for the main Bot, or /name text for another Bot (/bots lists them). Reply to a Bot's message to write to that Bot.\n\
Read only: /oggi (summary), /stato (/status), /approvazioni (pending, with buttons), /limiti (/limits), /costi (limits and use today), /salute (health), /task [id] (/tasks), /ultimi (last 5 finished).\n\
/stop cancels every open task and pauses the routines, after a confirmation button.\n\
These names win over a Bot's.\n\
You can send photos, files and voice messages too: they reach the Bot as attachments (up to 20 MB).";
/// How long the \"Si, ferma tutto\" button of /stop stays valid.
const STOP_MS: i64 = 10 * 60_000;
/// The largest file taken from Telegram: the Bot API's getFile limit.
const MAX_IN: u64 = 20 << 20;
/// The longest voice message taken, in seconds.
const MAX_VOICE_S: i64 = 180;
/// The largest file sent: the Bot API's upload limit. A picture up to PHOTO_MAX goes as a photo.
const MAX_OUT: u64 = 50 << 20;
const PHOTO_MAX: u64 = 10 << 20;
/// The most files one answer sends.
const MAX_FILES: usize = 5;
/// The line of a Bot's answer that sends a file: "Send file: /absolute/path".
pub(crate) const SEND_FILE: &str = "Send file:";
/// The line that names a file for the app's chat and its deliveries. Its path is the server's: Telegram never gets it.
pub(crate) const FILE_PATH: &str = "File path:";
/// Files from Telegram are kept this many days.
const TG_KEEP_DAYS: u64 = 30;
const DAY: Duration = Duration::from_secs(86_400);
/// Fixed commands: (name, description in Italian). They win over a Bot called the same.
const FIXED: [(&str, &str); 15] = [
    ("start", "Come si usa"),
    ("help", "Elenco dei comandi"),
    ("bots", "I Bot e cosa fanno"),
    ("oggi", "Sintesi di oggi"),
    ("stato", "Bot, coda e avvisi"),
    ("status", "Bot, coda e avvisi"),
    ("approvazioni", "Richieste in attesa"),
    ("limiti", "Limiti e costi di oggi"),
    ("limits", "Limiti e costi di oggi"),
    ("costi", "Limiti e consumo di oggi"),
    ("salute", "Servizio, memoria, disco, coda"),
    ("task", "Ultimi task o /task <id>"),
    ("tasks", "Ultimi task o /tasks <id>"),
    ("ultimi", "Ultimi 5 task conclusi"),
    ("stop", "Ferma tutto (chiede conferma)"),
];

/// What to answer: plain text, Markdown, or a report read off the async threads.
enum Reply {
    Plain(String),
    Md(String),
    Status,
    Limits,
    Today,
    Costs,
    Health,
    Recent,
    /// Messages with their own buttons: (HTML, markup).
    Cards(Vec<Out>),
}

#[derive(Clone)]
struct Tg {
    token: String,
    chat: i64,
    /// The Bot API's address: Telegram's, or a stand-in in tests.
    base: String,
    /// TELEGRAM_STT_CMD: a program that prints the text of the voice file it is given. None: no transcripts.
    stt: Option<PathBuf>,
}

enum Fail {
    /// 429: wait this many seconds.
    Wait(u64),
    /// 401, 403, 404: wrong or revoked token.
    Denied,
    /// 409: another poller uses the same token.
    Conflict,
    /// Curl could not reach Telegram: nothing was sent.
    NotSent(String),
    /// Telegram refused it, with this status: nothing was sent, and trying again won't help.
    Refused(u16),
    /// 400 "can't parse entities": nothing was sent; as plain text it may pass.
    BadHtml,
    /// No clear answer: it may have arrived.
    Unsure(String),
}

/// Sent when a part of a message with buttons didn't surely arrive: nobody answers what they saw only in part.
const CUT: &str = "Una scheda potrebbe non essere arrivata intera: apri l'app per leggerla e rispondere.";

/// How many cards /approvazioni sends at most.
const MAX_CARDS: usize = 10;

/// Text and, on its last part, buttons.
type Out = (String, Option<Value>);

fn log(what: &str) {
    eprintln!("telegram: {what}");
}

/// A notice of botd's own to the user's chat, as plain text; nothing when Telegram is off.
pub fn notice(db: &crate::db::Db, text: &str) {
    if ON.load(Ordering::Relaxed) {
        db.tg_notice(&parts(text));
    }
}

/// A plain text as messages of Telegram's size, for `db::tg_queue`.
pub fn parts(text: &str) -> Vec<String> {
    html::split(&html::escape(text))
}

/// Starts the module if it's configured. Says why in the log if it's configured badly.
pub fn start(app: Arc<App>) {
    let Some(file) = std::env::var_os("TELEGRAM_ENV_FILE").filter(|f| !f.is_empty()) else { return };
    let text = std::fs::read_to_string(&file).unwrap_or_default();
    let value = |key: &str| {
        let v = text.lines().find_map(|l| l.strip_prefix(key)?.strip_prefix('='))?.trim();
        let v = v.strip_prefix(['"', '\'']).and_then(|x| x.strip_suffix(['"', '\''])).unwrap_or(v);
        Some(v.to_string())
    };
    // Checked, because the token goes into a curl config line.
    let token = value("TELEGRAM_BOT_TOKEN").filter(|t| !t.is_empty() && t.chars().all(|c| c.is_ascii_alphanumeric() || ":_-".contains(c)));
    let chat = value("TELEGRAM_CHAT_ID").and_then(|c| c.parse::<i64>().ok()).filter(|c| *c > 0); // private chats have positive ids
    let (Some(token), Some(chat)) = (token, chat) else {
        return log("off: TELEGRAM_ENV_FILE lacks a valid TELEGRAM_BOT_TOKEN or a private TELEGRAM_CHAT_ID");
    };
    ON.store(true, Ordering::Relaxed);
    tokio::spawn(async move {
        let Some(lock) = take_over(&app).await else { return };
        // Before any update is taken, so no answer can be born before the cursor exists.
        if app.db.kv("tg_cursor").is_none() {
            app.db.set_kv("tg_cursor", app.db.last_id());
        }
        // A 429 from before a restart still holds.
        let wait = app.db.kv("tg_wait_until").unwrap_or(0) - now();
        if wait > 0 {
            tokio::time::sleep(Duration::from_millis(wait as u64)).await;
        }
        let tg = Tg { token, chat, base: "https://api.telegram.org".into(), stt: stt::command() };
        let wake = Arc::new(Notify::new());
        tokio::spawn(send_loop(app.clone(), tg.clone(), wake.clone()));
        tokio::spawn(commands_loop(app.clone(), tg.clone()));
        poll_loop(app, tg, wake).await;
        drop(lock);
    });
    println!("Telegram: on.");
}

/// The external bridge's state, in the user's home: the same lock as its cron line, and its file.
fn bridge_paths() -> (PathBuf, PathBuf) {
    let state = PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/state");
    (state.join("superbot-telegram.lock"), state.join("superbot-telegram/state.json"))
}

/// One reader at a time: waits for the bridge's lock and holds it while botd runs, so cron can't
/// start the bridge. The first time only, reads the bridge's state, once it has nothing left to
/// deliver or send, and keeps its offset and last delivered message in the database. Never writes
/// that file. None, with a log line, if the file can't be trusted: Telegram stays off.
async fn take_over(app: &App) -> Option<std::fs::File> {
    let (lock, state) = bridge_paths();
    let _ = std::fs::create_dir_all(lock.parent().unwrap());
    let mut told = false;
    loop {
        let held = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(&lock).ok().filter(|f| f.try_lock().is_ok());
        if let Some(f) = held {
            if app.db.kv("tg_import_mid").is_some() {
                return Some(f);
            }
            match bridge_state(&state) {
                Ok(Some((offset, last_mid))) => {
                    app.db.tg_import(offset, last_mid);
                    return Some(f);
                }
                Ok(None) => drop(f), // let the bridge finish its work first
                Err(e) => {
                    log(&format!("off: the bridge's state.json {e}; fix it or remove it, then restart"));
                    return None;
                }
            }
        }
        if !told {
            log("waiting: the bridge is running or still has work (superbot-telegram.lock, state.json)");
            told = true;
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

/// The bridge's (offset, last delivered message id); None while it has work left. No file: there
/// was never a bridge here.
fn bridge_state(file: &std::path::Path) -> Result<Option<(Option<i64>, i64)>, String> {
    let text = match std::fs::read_to_string(file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            log("no bridge state found: starting without it");
            return Ok(Some((None, 0)));
        }
        r => r.map_err(|e| format!("can't be read ({})", e.kind()))?,
    };
    let s: Value = serde_json::from_str(&text).map_err(|_| "isn't valid JSON")?;
    let offset = &s["offset"];
    let valid = s["ready"] == json!(true)
        && (offset.is_null() || offset.is_i64())
        && s["last_mid"].as_i64().is_some_and(|m| m >= 0)
        && s["inbox"].is_array()
        && s["outbox"].is_array()
        && s["chats"].is_object();
    if !valid {
        return Err("doesn't look like the bridge's (ready, offset, last_mid, inbox, outbox, chats)".into());
    }
    let pending = |k: &str| s[k].as_array().is_some_and(|a| !a.is_empty());
    let following = s["chats"].as_object().is_some_and(|c| c.values().any(|c| c["mine"].as_array().is_some_and(|m| !m.is_empty())));
    Ok((!(pending("inbox") || pending("outbox") || following)).then(|| (offset.as_i64(), s["last_mid"].as_i64().unwrap())))
}

/// One Bot API call through curl. The config, token included, goes on stdin.
async fn call(tg: &Tg, method: &str, body: &Value, max_time: u64) -> Result<Value, Fail> {
    let data = quoted(&body.to_string());
    request(tg, method, &format!("header = \"Content-Type: application/json\"\ndata-binary = \"{data}\"\nmax-time = {max_time}\n"), None).await
}

/// A Bot API request with these curl config `lines`; `file`, if any, is the child's fd 3.
async fn request(tg: &Tg, method: &str, lines: &str, file: Option<&std::fs::File>) -> Result<Value, Fail> {
    let config = format!("url = \"{}/bot{}/{method}\"\n{lines}silent\nwrite-out = \"\\n%{{http_code}}\"\n", tg.base, tg.token);
    let out = curl(&config, file).await?;
    let exit = out.status.code();
    let out = String::from_utf8_lossy(&out.stdout);
    let (body, code) = out.rsplit_once('\n').unwrap_or(("", &out));
    let code: u16 = code.trim().parse().unwrap_or(0);
    let v: Value = serde_json::from_str(body).unwrap_or_default();
    match code {
        200 if v["ok"] == json!(true) => Ok(v["result"].clone()),
        429 => Err(Fail::Wait(v["parameters"]["retry_after"].as_u64().unwrap_or(10))),
        401 | 403 | 404 => Err(Fail::Denied),
        409 => Err(Fail::Conflict),
        // Couldn't resolve or connect: the request never left.
        0 if matches!(exit, Some(5..=7)) => Err(Fail::NotSent(format!("curl exit {}", exit.unwrap_or(0)))),
        400 if v["description"].as_str().is_some_and(|d| d.contains("can't parse entities")) => Err(Fail::BadHtml),
        400..=499 => Err(Fail::Refused(code)),
        0 => Err(Fail::Unsure(format!("no response (curl exit {})", exit.map_or("?".into(), |e| e.to_string())))),
        c => Err(Fail::Unsure(format!("HTTP {c}"))),
    }
}

/// Reads updates. Each is recorded by id, with the next offset, before it is handled; handling
/// marks it done in the same transaction that delivers it. So after a crash nothing is lost and
/// nothing runs twice, even if Telegram sends it again.
async fn poll_loop(app: Arc<App>, tg: Tg, wake: Arc<Notify>) {
    // The bridge delivered up to this message before botd took over. Fixed: botd never moves it.
    let bridge_mid = app.db.kv("tg_import_mid").unwrap_or(0);
    loop {
        for (id, u) in app.db.tg_todo() {
            handle(&app, &tg, id, &u, bridge_mid).await;
            wake.notify_one();
        }
        let mut body = json!({ "timeout": 50, "allowed_updates": ["message", "callback_query"] });
        if let Some(o) = app.db.kv("tg_offset") {
            body["offset"] = json!(o);
        }
        let updates = match call(&tg, "getUpdates", &body, 70).await {
            Ok(u) => {
                LAST_OK.store(now(), Ordering::Relaxed);
                u
            }
            Err(f) => {
                pause(&app, &f, "getUpdates").await;
                continue;
            }
        };
        let list: Vec<(i64, String)> = updates.as_array().into_iter().flatten().filter_map(|u| Some((u["update_id"].as_i64()?, u.to_string()))).collect();
        let Some(last) = list.iter().map(|u| u.0).max() else {
            // All confirmed. Dropped as the bridge does: after a week of silence ids restart at random.
            if body["offset"].is_i64() {
                app.db.del_kv("tg_offset");
            }
            continue;
        };
        if app.db.tg_store(&list, last + 1).is_err() {
            log("can't record updates: stopping, so nothing is lost or delivered twice");
            return;
        }
    }
}

/// Waits as the failure asks. Never logs texts, URLs, or the token.
async fn pause(app: &App, f: &Fail, what: &str) {
    let secs = match f {
        Fail::Wait(s) => {
            app.db.set_kv("tg_wait_until", now() + *s as i64 * 1000); // holds across a restart
            *s
        }
        Fail::Denied => {
            log(&format!("{what}: access denied, waiting 15 minutes"));
            900
        }
        Fail::Conflict => {
            log(&format!("{what}: another program reads this bot's updates (409)"));
            60
        }
        Fail::NotSent(e) | Fail::Unsure(e) => {
            log(&format!("{what}: {e}"));
            5
        }
        Fail::Refused(c) => {
            log(&format!("{what}: refused, HTTP {c}"));
            5
        }
        Fail::BadHtml => {
            log(&format!("{what}: refused, HTTP 400 (can't parse entities)"));
            5
        }
    };
    tokio::time::sleep(Duration::from_secs(secs)).await;
}

/// Kinds of message refused by name. Checked before a file: an animation carries a `document` too.
const OTHER_KINDS: [&str; 13] = ["animation", "audio", "video", "video_note", "sticker", "contact", "location", "venue", "poll", "dice", "game", "story", "paid_media"];

/// The file a message brings: Ok("photo" | "document" | "voice"), Err(kind) for one we don't take, None for none.
fn kind(m: &Value) -> Option<Result<&'static str, &'static str>> {
    if let Some(k) = OTHER_KINDS.iter().find(|k| m.get(**k).is_some_and(|v| !v.is_null())) {
        return Some(Err(k));
    }
    if m["photo"].as_array().is_some_and(|a| !a.is_empty()) {
        return Some(Ok("photo"));
    }
    ["document", "voice"].into_iter().find(|k| m[*k].is_object()).map(Ok)
}

/// Is it from the user, in their private chat, with text, a caption, or a file? Forwards and edits are not.
fn mine(tg: &Tg, m: &Value) -> bool {
    m["chat"]["type"] == json!("private")
        && m["chat"]["id"].as_i64() == Some(tg.chat)
        && m["from"]["id"].as_i64() == Some(tg.chat)
        && (m["text"].is_string() || m["caption"].is_string() || kind(m).is_some())
        && !m.as_object().is_some_and(|o| o.keys().any(|k| k.starts_with("forward") || ["via_bot", "sender_chat", "edit_date"].contains(&k.as_str())))
}

/// Lowercase letters and digits only: "/superbot" for "SuperBot".
fn slug(name: &str) -> String {
    name.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// Handles a recorded update once: delivers a message, answers a command or a button.
async fn handle(app: &Arc<App>, tg: &Tg, update: i64, u: &Value, bridge_mid: i64) {
    if let Some(q) = u.get("callback_query") {
        // Deciding twice is harmless: the card is decided once, in the database.
        let note = answer_button(app, tg, update, q);
        app.db.tg_deliver(update, None, &[]);
        if let Some(note) = note {
            let _ = call(tg, "answerCallbackQuery", &json!({ "callback_query_id": q["id"], "text": note }), 20).await;
            let clear = json!({ "chat_id": tg.chat, "message_id": q["message"]["message_id"], "reply_markup": { "inline_keyboard": [] } });
            let _ = call(tg, "editMessageReplyMarkup", &clear, 20).await;
        }
        return;
    }
    let m = &u["message"];
    // The bridge delivered up to bridge_mid before botd took over.
    let (deliver, reply) = match kind(m) {
        _ if !mine(tg, m) || m["message_id"].as_i64().unwrap_or(0) <= bridge_mid => (None, None),
        Some(Err(k)) => (None, Some(Reply::Plain(format!("Tipo non supportato: {k}")))),
        Some(Ok(_)) => match route(app, m, true) {
            // A file goes only to a Bot: a command, or an error, never takes it.
            (_, Some(_)) => (None, Some(Reply::Plain("I comandi non accettano file.".into()))),
            r => r,
        },
        None => route(app, m, false),
    };
    if deliver.is_none() && reply.is_none() && !mine(tg, m) {
        log("ignored an update from another chat or of another kind");
    }
    // Notices for the user, as plain text, after the reply.
    let mut notes: Vec<String> = vec![];
    let mut text = deliver.as_ref().map(|(bot, t)| (bot.as_str(), format!("{PREFIX}{t}")));
    if let (Some((bot, t)), Some(Ok(k))) = (&deliver, kind(m)) {
        let (name, got) = fetch(app, tg, update, bot, m, k).await;
        let have = got.is_ok();
        let lines = match got {
            Ok(path) if k == "voice" => {
                let heard = match &tg.stt {
                    Some(cmd) => {
                        let _one = app.stt.lock().await; // waits for the page's, at most stt::LIMIT
                        stt::transcribe(cmd, &path, stt::LIMIT).await.map_err(|_| "trascrizione non riuscita")
                    }
                    None => Err("trascrizione non configurata"),
                };
                let line = match heard {
                    Ok(t) => format!("Transcript (automatic, may contain errors): {t}"),
                    Err(why) => {
                        notes.push(format!("Vocale ricevuto, non trascritto ({why})."));
                        format!("Transcript: non trascritto ({why})")
                    }
                };
                format!("Attachment: {name}\nFile path: {}\n{line}\n", path.display())
            }
            Ok(path) => format!("Attachment: {name}\nFile path: {}\n", path.display()),
            Err(why) => {
                log(&format!("update {update}: file not downloaded ({why})"));
                notes.push(format!("File non scaricato: {why}. Rimandalo."));
                format!("Attachment: {name} (non scaricato: {why})\n")
            }
        };
        // Without text and without the file, the Bot has nothing: only the user hears of it.
        text = match (t.is_empty(), have) {
            (true, false) => None,
            (true, true) => Some((bot, format!("{}\n{lines}", PREFIX.trim_end()))),
            (false, _) => Some((bot, format!("{PREFIX}{t}\n{lines}"))),
        };
    }
    // Reports read files and may run a harness: off the async threads.
    let report = |f: fn(&App) -> String| {
        let app = app.clone();
        async move { tokio::task::spawn_blocking(move || f(&app)).await.unwrap_or_default() }
    };
    let mut cards = vec![];
    let parts = match reply {
        Some(Reply::Plain(t)) => Some(html::split(&html::escape(&t))),
        Some(Reply::Md(t)) => Some(html::split(&html::to_html(&t))),
        Some(Reply::Status) => Some(html::split(&html::to_html(&report(status).await))),
        Some(Reply::Limits) => Some(html::split(&html::to_html(&report(limits).await))),
        Some(Reply::Today) => Some(html::split(&html::to_html(&report(today_report).await))),
        Some(Reply::Costs) => Some(html::split(&html::to_html(&report(costs).await))),
        Some(Reply::Health) => Some(html::split(&html::to_html(&report(health_report).await))),
        Some(Reply::Recent) => Some(html::split(&html::to_html(&report(recent).await))),
        Some(Reply::Cards(c)) => {
            cards = c;
            None
        }
        None => None,
    };
    let mut replies: Vec<_> = parts.into_iter().map(|p| (p, None)).collect();
    replies.extend(cards.into_iter().map(|(t, m)| (html::split(&t), m.map(|m| m.to_string()))));
    replies.extend(notes.iter().map(|n| (html::split(&html::escape(n)), None)));
    if let Some(Some(msg)) = app.db.tg_deliver(update, text.as_ref().map(|(b, t)| (*b, t.as_str())), &replies) {
        app.push_message(&msg);
        app.enqueue(msg);
    }
}

/// Text for a curl config line, between double quotes.
pub fn quoted(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n").replace('\r', "\\r")
}

/// The file of a message, downloaded to `<Bot>/attachments/tg-<update>/<name>`: (name, path or why not).
/// The folder is the update's: after a crash the same download lands in the same place, once.
async fn fetch(app: &App, tg: &Tg, update: i64, bot: &str, m: &Value, kind: &str) -> (String, Result<PathBuf, &'static str>) {
    let (f, name) = match kind {
        "photo" => (m["photo"].as_array().and_then(|a| a.last()).unwrap_or(&Value::Null), format!("photo-{update}.jpg")),
        "voice" => (&m["voice"], format!("voice-{update}.ogg")),
        _ => {
            let d = &m["document"];
            let ext = match d["mime_type"].as_str().unwrap_or("") {
                "image/jpeg" => ".jpg",
                "image/png" => ".png",
                "image/webp" => ".webp",
                "application/pdf" => ".pdf",
                "audio/ogg" => ".ogg",
                "text/plain" => ".txt",
                _ => "",
            };
            // ".part*" are downloads under way.
            let name = d["file_name"].as_str().and_then(crate::frontend::safe_name).filter(|n| !n.starts_with(".part"));
            (d, name.unwrap_or_else(|| format!("file-{update}{ext}")))
        }
    };
    let got = async {
        if kind == "voice" && f["duration"].as_i64().unwrap_or(0) > MAX_VOICE_S {
            return Err("vocale oltre 3 minuti");
        }
        let big = |v: &Value| v["file_size"].as_u64().unwrap_or(0) > MAX_IN;
        if big(f) {
            return Err("oltre 20 MB");
        }
        let info = call(tg, "getFile", &json!({ "file_id": f["file_id"] }), 30).await.map_err(|e| match e {
            Fail::Refused(_) => "Telegram non lo consegna (forse oltre 20 MB)",
            _ => "Telegram non risponde",
        })?;
        let path = info["file_path"].as_str().unwrap_or("");
        let valid = !path.is_empty() && !path.contains("..") && path.bytes().all(|c| c.is_ascii_alphanumeric() || b"/_.-".contains(&c));
        if !valid {
            return Err("risposta di Telegram non valida");
        }
        if big(&info) {
            return Err("oltre 20 MB");
        }
        let path_of = app.bot_dir(bot).join(format!("attachments/tg-{update}/{name}"));
        download(tg, path, &app.cfg.data_dir, bot, update, &name).await.map(|_| path_of)
    };
    (name.clone(), got.await)
}

/// Downloads `file_path` into `DATA_DIR/bots/<bot>/attachments/tg-<update>/<name>`: every folder opened from
/// DATA_DIR without following links (made 0700 if missing), the download written to a new file of our own
/// (`.part-<random>`, 0600, made exclusively: never an existing file, link or FIFO), through its descriptor,
/// checked, synced, then renamed in the same open folder. On failure nothing is left but the folder, removed
/// when empty; downloads an earlier crash left go once this one is in place.
async fn download(tg: &Tg, file_path: &str, data_dir: &std::path::Path, bot: &str, update: i64, name: &str) -> Result<(), &'static str> {
    let no_dir = "cartella degli allegati non disponibile";
    let att = at::walk(data_dir, &["bots", bot, "attachments"], true).map_err(|_| no_dir)?;
    let tg_dir = format!("tg-{update}");
    let dir = at::dir(&att, &tg_dir, true).map_err(|_| no_dir)?;
    // Found already there: ours only, whatever it was.
    // SAFETY: a plain call on a folder fd we own.
    unsafe { libc::fchmod(std::os::fd::AsRawFd::as_raw_fd(&dir), 0o700) };
    let part = format!(".part-{}", crate::random_hex(8));
    let fail = |why| {
        let _ = at::unlink(&dir, &part, false);
        let _ = at::unlink(&att, &tg_dir, true); // only if empty
        Err(why)
    };
    let file = match at::file(&dir, &part, libc::O_RDWR | libc::O_CREAT | libc::O_EXCL) {
        Ok(f) => f,
        Err(_) => return fail(no_dir),
    };
    // curl writes into our descriptor (fd 3), never into a path that could change meanwhile.
    let config = format!(
        "url = \"{}/file/bot{}/{file_path}\"\noutput = \"/dev/fd/3\"\nfail\nsilent\nmax-time = 120\nmax-filesize = {MAX_IN}\n",
        tg.base, tg.token
    );
    let exit = match curl(&config, Some(&file)).await {
        Ok(out) => out.status.code(),
        Err(_) => return fail("curl non disponibile"),
    };
    let why = match exit {
        Some(0) => None,
        Some(63) => Some("oltre 20 MB"),
        Some(22) => Some("Telegram non lo consegna"),
        Some(28) => Some("tempo scaduto"),
        _ => Some("errore di rete"),
    };
    if let Some(why) = why {
        return fail(why);
    }
    use std::os::unix::fs::MetadataExt;
    match file.metadata() {
        Ok(m) if m.is_file() && m.nlink() == 1 && m.len() <= MAX_IN => {}
        Ok(m) if m.is_file() && m.nlink() == 1 => return fail("oltre 20 MB"),
        _ => return fail("file scaricato non valido"),
    }
    if file.sync_all().and_then(|_| at::rename(&dir, &part, &dir, name)).is_err() {
        return fail("file non salvato");
    }
    for old in at::names(&dir).into_iter().filter(|n| n.starts_with(".part")) {
        let _ = at::unlink(&dir, &old, false);
    }
    Ok(())
}

/// Runs curl with `config`, token included, on stdin. `file`, if any, is open in curl as fd 3: what was
/// checked is what goes, even if its path changes meanwhile.
async fn curl(config: &str, file: Option<&std::fs::File>) -> Result<std::process::Output, Fail> {
    use std::os::fd::AsRawFd;
    let mut cmd = tokio::process::Command::new("curl");
    cmd.no_secrets()
        .args(["-q", "-K", "-"]) // -q first: no ~/.curlrc, which could trace the token
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    if let Some(fd) = file.map(|f| f.as_raw_fd()) {
        // SAFETY: only async-signal-safe calls, between fork and exec. dup2 onto itself would keep close-on-exec.
        unsafe {
            cmd.pre_exec(move || {
                let r = if fd == 3 { libc::fcntl(3, libc::F_SETFD, 0) } else { libc::dup2(fd, 3) };
                if r < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }
            });
        }
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| Fail::NotSent(format!("can't run curl: {}", e.kind())))?;
    let mut stdin = child.stdin.take().unwrap();
    let _ = stdin.write_all(config.as_bytes()).await;
    drop(stdin);
    child.wait_with_output().await.map_err(|e| Fail::Unsure(e.kind().to_string()))
}

/// Where a message goes: (Bot, text), or a reply for the user. With a `file` the text may be empty.
fn route(app: &App, m: &Value, file: bool) -> (Option<(String, String)>, Option<Reply>) {
    let text = m["text"].as_str().or(m["caption"].as_str()).unwrap_or("").trim();
    let bots = app.db.bots();
    let (bot, text) = match text.strip_prefix('/') {
        None => {
            // A reply to a Bot's message is for that Bot; to anything else, for the main one.
            let replied = m["reply_to_message"]["message_id"].as_i64().and_then(|id| app.db.tg_replied(id));
            if replied.as_ref().is_some_and(|r| r.question.as_ref().is_some_and(|q| q["handoff"] == json!(true))) {
                return (None, Some(Reply::Plain("Rispondi nell'app: schermo e chiavi non passano da Telegram.".into())));
            }
            let to = |b: &&crate::db::Bot| replied.as_ref().map_or(b.primary, |r| r.bot_id == b.id);
            match bots.iter().find(to) {
                Some(b) => (b, text),
                None => return (None, None),
            }
        }
        Some(cmd) => {
            let (cmd, rest) = cmd.split_once(char::is_whitespace).unwrap_or((cmd, ""));
            let cmd = slug(cmd.split('@').next().unwrap_or(""));
            let found: Vec<_> = bots.iter().filter(|b| slug(&b.name) == cmd).collect();
            let plain = |t: String| (None, Some(Reply::Plain(t)));
            match (cmd.as_str(), found.as_slice(), rest.trim()) {
                ("start" | "help", _, _) => return plain(HELP.into()),
                ("bots", _, _) => {
                    let line = |b: &crate::db::Bot| format!("/{}{}", slug(&b.name), if app.bot_view(b)["active"] != json!(0) { " (working)" } else { "" });
                    return plain(bots.iter().map(line).collect::<Vec<_>>().join("\n"));
                }
                // Read only. These names win over a Bot called the same.
                ("status" | "stato", _, _) => return (None, Some(Reply::Status)),
                ("limits" | "limiti", _, _) => return (None, Some(Reply::Limits)),
                ("oggi", _, _) => return (None, Some(Reply::Today)),
                ("costi", _, _) => return (None, Some(Reply::Costs)),
                ("salute", _, _) => return (None, Some(Reply::Health)),
                ("ultimi", _, _) => return (None, Some(Reply::Recent)),
                ("approvazioni", _, _) => return (None, Some(approvals(app))),
                ("stop", _, _) => return (None, Some(stop_card())),
                ("tasks" | "task", _, "") => return (None, Some(Reply::Md(tasks(app)))),
                ("tasks" | "task", _, id) => {
                    let id = id.trim_start_matches('#');
                    return match id.parse::<i64>().ok().and_then(|id| app.db.task(id)) {
                        Some(t) => (None, Some(Reply::Md(task(&t)))),
                        None => plain(format!("No task #{id}.")),
                    };
                }
                (_, [b], rest) if !rest.is_empty() || file => (*b, rest),
                (_, [_], _) => return plain(format!("Write the message after the name: /{cmd} text")),
                _ => return plain("No Bot by that name. /bots lists them.".into()),
            }
        }
    };
    ((!text.is_empty() || file).then(|| (bot.id.clone(), text.to_string())), None)
}

/// Text that Markdown shows as it is.
fn md(s: &str) -> String {
    s.chars().fold(String::new(), |mut o, c| {
        if "\\`*_[]()<>#+-.!|~".contains(c) {
            o.push('\\');
        }
        o.push(c);
        o
    })
}

/// "5m", "3h", "2d".
fn age(ms: i64) -> String {
    let m = ms.max(0) / 60_000;
    match m {
        0..60 => format!("{m}m"),
        60..1440 => format!("{}h", m / 60),
        _ => format!("{}d", m / 1440),
    }
}

/// /status: each visible Bot, the queue, and health warnings.
fn status(app: &App) -> String {
    let mut out: Vec<String> = app.db.bots().iter().filter(|b| !b.hidden).take(20).map(|b| {
        let v = app.bot_view(b);
        let n = v["active"].as_i64().unwrap_or(0);
        let state = match () {
            _ if v["attention"] == "wait" => "waiting for you".to_string(),
            _ if n > 0 => format!("working ({n} task{})", if n == 1 { "" } else { "s" }),
            _ => "idle".into(),
        };
        format!("**{}** — {state}", md(&b.name))
    }).collect();
    let open: Vec<_> = app.db.all_tasks(None).into_iter().filter(|t| t.finished_at.is_none()).collect();
    let running = open.iter().filter(|t| t.status == "running").count();
    out.push(format!("Queue: {} queued, {running} running", open.len() - running));
    let h = crate::health::check(&app.cfg.data_dir);
    out.extend(h["warnings"].as_array().into_iter().flatten().filter_map(|w| Some(format!("⚠ {}", crate::health::words(w.as_str()?)))));
    out.join("\n")
}

/// /limits: each harness's usage windows, paused harnesses, today's cost and budgets.
fn limits(app: &App) -> String {
    let window = |w: &Value, name: &str| {
        let used = w["used_percent"].as_f64()?;
        let resets = match (w["resets"].as_str(), w["resets_at"].as_i64()) {
            (Some(r), _) => format!(" (resets {})", md(r)),
            (_, Some(at)) => chrono::DateTime::from_timestamp_millis(at).map(|t| format!(" (resets {})", t.with_timezone(&chrono::Local).format("%H:%M"))).unwrap_or_default(),
            _ => String::new(),
        };
        Some(format!("{name}: {used:.0}%{resets}"))
    };
    let mut out = vec![];
    for h in crate::adapters::installed() {
        if let Some(l) = crate::adapters::limits(h) {
            let w: Vec<String> = [("five_hour", "5h"), ("week", "7d")].iter().filter_map(|(k, n)| window(&l[*k], n)).collect();
            if !w.is_empty() {
                out.push(format!("{h} — {}", w.join(" · ")));
            }
        }
    }
    for (h, until) in app.paused() {
        let at = chrono::DateTime::from_timestamp_millis(until).map(|t| t.with_timezone(&chrono::Local).format("%H:%M").to_string()).unwrap_or_default();
        out.push(format!("{h} paused until {at}"));
    }
    if out.is_empty() {
        out.push("No harness tells its limits.".into());
    }
    let spent = app.spent_today();
    out.push(format!("Cost today: ${:.2} API-equivalent", spent.values().fold(0.0, |a, b| a + b)));
    for b in app.db.bots() {
        if let Some(budget) = app.db.kv(&format!("budget:{}", b.id)) {
            out.push(format!("{} ${:.2}/${:.2}", md(&b.name), spent.get(&b.id).copied().unwrap_or(0.0), budget as f64 / 100.0));
        }
    }
    out.join("\n")
}

/// /tasks: the last 8, open or finished in the last 24 hours.
fn tasks(app: &App) -> String {
    let mut list = app.db.all_tasks(Some(now() - 24 * 3_600_000));
    list.sort_by_key(|t| -t.id);
    let lines: Vec<String> = list.iter().take(8).map(|t| {
        let at = t.finished_at.or(t.started_at).unwrap_or(t.created_at);
        format!("#{} {} — {} ({})", t.id, md(t.bot_name.as_deref().unwrap_or("deleted Bot")), t.status, age(now() - at))
    }).collect();
    if lines.is_empty() { "No tasks in the last 24 hours.".into() } else { lines.join("\n") }
}

/// /task <id>: its state, Bot, time and cost. Never its title, prompt, phase, result or error: free
/// text may hold secrets, and Telegram isn't the authenticated UI.
fn task(t: &crate::db::Task) -> String {
    let mut out = vec![format!("**#{}** — {}", t.id, t.status), format!("Bot: {}", md(t.bot_name.as_deref().unwrap_or("deleted Bot")))];
    if let Some(start) = t.started_at {
        out.push(format!("Took: {}", age(t.finished_at.unwrap_or_else(now) - start)));
    }
    // What the API would charge, not money spent: a subscription is flat. Older runs counted a session's earlier runs again.
    if let Some(c) = t.cost_usd {
        out.push(format!("Cost: ${c:.2} API-equivalent"));
    }
    if let Some(c) = t.cost_unverified_usd {
        out.push(format!("Earlier runs: up to ${c:.2}, unverified"));
    }
    out.join("\n")
}

/// The commands for the "/" menu: the fixed ones, then one per visible Bot ("Scrivi a <Nome>"), within
/// Telegram's limits. A Bot whose name is a fixed command, is not [a-z0-9_]{1,32}, or is shared with
/// another Bot isn't listed (typing it still works, as route() decides).
fn command_list(bots: &[crate::db::Bot]) -> Vec<(String, String)> {
    let mut list: Vec<(String, String)> = FIXED.iter().map(|(c, d)| (c.to_string(), d.to_string())).collect();
    for b in bots.iter().filter(|b| !b.hidden) {
        let s = slug(&b.name);
        let valid = (1..=32).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
        let unique = bots.iter().filter(|o| slug(&o.name) == s).count() == 1;
        if valid && unique && !FIXED.iter().any(|(c, _)| *c == s) {
            list.push((s, format!("Scrivi a {}", b.name.chars().take(100).collect::<String>())));
        }
    }
    if list.len() > 100 {
        log(&format!("{} commands: only the first 100 go in the menu", list.len()));
        list.truncate(100);
    }
    list
}

/// Keeps Telegram's "/" menu equal to command_list: at start and when the Bots change. A failure is only logged.
async fn commands_loop(app: Arc<App>, tg: Tg) {
    let mut tried: Option<Vec<(String, String)>> = None;
    let mut done = false;
    loop {
        let list = command_list(&app.db.bots());
        if tried.as_ref() != Some(&list) || !done {
            let body = json!({ "commands": list.iter().map(|(c, d)| json!({ "command": c, "description": d })).collect::<Vec<_>>() });
            match call(&tg, "setMyCommands", &body, 20).await {
                Ok(_) => done = true,
                Err(f) => {
                    if tried.as_ref() != Some(&list) {
                        let why = match f {
                            Fail::Wait(s) => format!("wait {s}s"),
                            Fail::Denied => "denied".into(),
                            Fail::Refused(c) => format!("HTTP {c}"),
                            _ => "no answer".into(),
                        };
                        log(&format!("setMyCommands failed ({why}); trying again every 30 s"));
                    }
                    done = false;
                }
            }
            tried = Some(list);
        }
        tokio::time::sleep(Duration::from_secs(30)).await;
    }
}

/// An approval card as text: its title whole, server paths too, or the user would approve what they can't read.
/// One tap answers it here, so it says when a yes covers more than one step.
fn approval_text(who: &str, q: &Value) -> String {
    let work = if q["work"] == json!(true) { format!("\n\nApproval for the whole request: every Bot on it, for {} days. Only what is written here.", crate::db::WORK_DAYS) } else { String::new() };
    format!("Approval needed{who}: {}{work}", q["title"].as_str().unwrap_or(""))
}

/// /approvazioni: the pending approvals, with the same buttons as when they arrived: at most MAX_CARDS, then how many more there are.
fn approvals(app: &App) -> Reply {
    let mut cards = vec![];
    for b in app.db.bots() {
        for c in app.db.open_approvals(&b.id, now()) {
            let text = html::escape(&approval_text(&format!(" [{}]", b.name), &c));
            let btn = |i: usize, t: &str| json!({ "text": t, "callback_data": format!("approval:{}:{i}", c["id"]) });
            cards.push((text, Some(json!({ "inline_keyboard": [[btn(0, "Approve"), btn(1, "Deny")]] }))));
        }
    }
    if cards.is_empty() {
        return Reply::Plain("Nessuna approvazione in attesa.".into());
    }
    let more = cards.len().saturating_sub(MAX_CARDS);
    cards.truncate(MAX_CARDS);
    if more > 0 {
        let what = if more == 1 { "Un'altra approvazione".into() } else { format!("Altre {more} approvazioni") };
        cards.push((html::escape(&format!("{what} in attesa: apri l'app per vedere tutto.")), None));
    }
    Reply::Cards(cards)
}

/// /stop: only asks. The button carries the time, so an old one does nothing.
fn stop_card() -> Reply {
    let at = now();
    Reply::Cards(vec![(
        html::escape("Fermare tutto? Cancello i task aperti e sospendo le routine (si riattivano dall'app). Con il blocco, niente di nuovo parte finché non lo togli dalle Impostazioni; i tuoi messaggi ricevono comunque risposta."),
        Some(json!({ "inline_keyboard": [[{ "text": "Sì, ferma tutto", "callback_data": format!("stop:{at}") }], [{ "text": "Ferma e blocca", "callback_data": format!("halt:{at}") }]] })),
    )])
}

/// The confirmed /stop: cancels every open task, as `botctl cancel` does, stops the meeting at work without its minutes, and switches the routines, night work and the meetings that start by themselves off.
pub(crate) fn stop_all(app: &Arc<App>) -> String {
    let off = |key| {
        if crate::settings::get(&app.db, key) != 0 && app.save_settings(&[(key, Some(0))]).is_ok() {
            app.send(json!({ "type": "settings" }));
        }
    };
    if app.halted() {
        app.stop_chats();
    }
    off("night_mode");
    crate::night::WAKE.notify_one(); // or it would start the next job
    let open: Vec<_> = app.db.all_tasks(None).into_iter().filter(|t| t.finished_at.is_none()).collect();
    let stopped = open.iter().filter(|t| app.cancel(t.id).is_ok()).count();
    off("meeting_auto"); // only now: it lets the works that wait for a meeting start
    let meeting = app.meeting().is_some_and(|m| app.stop_meeting(m.id, false));
    let mut routines = 0;
    for r in app.db.routines(None).into_iter().filter(|r| r.enabled) {
        app.db.routine_on(&r.id, false);
        app.push_routine(&r.bot_id, &r.id);
        routines += 1;
    }
    log(&format!("/stop: {stopped} tasks cancelled, {routines} routines paused, meeting stopped: {meeting}"));
    format!("Fermato: {stopped} task, {routines} routine sospese{}.", if meeting { ", riunione fermata" } else { "" })
}

/// Tokens and API-equivalent cost since midnight.
fn use_today(app: &App) -> Option<String> {
    let u = app.db.usage(crate::runner::today().0, None, None);
    let sum = |k: &str| u.iter().filter_map(|r| r[k].as_f64()).sum::<f64>();
    (!u.is_empty()).then(|| format!("Today: {:.0}k tokens in, {:.0}k out, ${:.2} API-equivalent", sum("input") / 1e3, sum("output") / 1e3, sum("costUsd")))
}

/// /oggi: who works, open tasks, approvals waiting, use today.
fn today_report(app: &App) -> String {
    let bots = app.db.bots();
    let working: Vec<String> = bots.iter().filter(|b| !b.hidden && app.bot_view(b)["active"] != json!(0)).map(|b| md(&b.name)).collect();
    let open: Vec<_> = app.db.all_tasks(None).into_iter().filter(|t| t.finished_at.is_none()).collect();
    let running = open.iter().filter(|t| t.status == "running").count();
    let waiting: usize = bots.iter().map(|b| app.db.open_approvals(&b.id, now()).len()).sum();
    let mut out = vec![
        format!("Working: {}", if working.is_empty() { "nobody".into() } else { working.join(", ") }),
        format!("Tasks: {running} running, {} queued", open.len() - running),
        format!("Approvals waiting: {waiting}"),
    ];
    out.extend(use_today(app).map(|u| md(&u)));
    out.join("\n")
}

/// /costi: the limits, and what was used today.
fn costs(app: &App) -> String {
    [Some(limits(app)), use_today(app).map(|u| md(&u))].into_iter().flatten().collect::<Vec<_>>().join("\n")
}

/// /salute: service, memory, disk, queue, warnings.
fn health_report(app: &App) -> String {
    let h = crate::health::check(&app.cfg.data_dir);
    let gb = |v: &Value, k: &str| v.as_u64().map(|b| format!("{:.1} GB {k}", b as f64 / 1e9));
    let mut out = vec![format!("Service: up, level {}", h["level"].as_str().unwrap_or("?"))];
    out.push(format!("Memory: {}", gb(&h["mem"]["available"], "free").unwrap_or("unknown".into())));
    out.push(format!("Disk: {}", gb(&h["disk"]["free"], "free").unwrap_or("unknown".into())));
    let open = app.db.all_tasks(None).into_iter().filter(|t| t.finished_at.is_none()).count();
    out.push(format!("Queue: {open} open tasks"));
    out.push(format!("Telegram: {}", if h["telegram"]["lastOkAt"].is_null() { "no answer yet" } else { "ok" }));
    out.extend(h["warnings"].as_array().into_iter().flatten().filter_map(|w| Some(format!("⚠ {}", crate::health::words(w.as_str()?)))));
    out.join("\n")
}

/// /ultimi: the last 5 tasks that ended, done or not.
fn recent(app: &App) -> String {
    let mut list: Vec<_> = app.db.all_tasks(Some(now() - 30 * 24 * 3_600_000)).into_iter().filter(|t| t.finished_at.is_some()).collect();
    list.sort_by_key(|t| -t.id);
    let lines: Vec<String> = list.iter().take(5).map(|t| format!("#{} {} — {} ({})", t.id, md(t.bot_name.as_deref().unwrap_or("deleted Bot")), t.status, age(now() - t.finished_at.unwrap_or(0)))).collect();
    if lines.is_empty() { "No finished tasks in the last 30 days.".into() } else { lines.join("\n") }
}

/// A button: /stop's, or one of a card, which it answers. None if the press isn't the user's.
fn answer_button(app: &Arc<App>, tg: &Tg, update: i64, q: &Value) -> Option<String> {
    if q["from"]["id"].as_i64() != Some(tg.chat) || q["message"]["chat"]["id"].as_i64() != Some(tg.chat) {
        return None;
    }
    let data = q["data"].as_str().unwrap_or("");
    if let Some((kind @ ("stop" | "halt"), at)) = data.split_once(':') {
        if !at.parse::<i64>().is_ok_and(|at| (0..STOP_MS).contains(&(now() - at))) {
            return Some("Expired: send /stop again".into());
        }
        if kind == "halt" {
            let _turn = app.stops.lock().unwrap_or_else(std::sync::PoisonError::into_inner); // as put_settings does
            if app.save_settings(&[("halted", Some(1))]).is_err() {
                return Some("Non ho potuto salvare il blocco: riprova".into());
            }
            app.send(json!({ "type": "settings" }));
            return Some(format!("{} Blocco attivo: si toglie dalle Impostazioni.", stop_all(app)));
        }
        return Some(stop_all(app));
    }
    let card = |kind: &str| data.strip_prefix(kind).and_then(|d| d.split_once(':')).and_then(|(m, o)| Some((app.db.message(m.parse().ok()?)?, o.parse::<u64>().ok()?)));
    if let Some((m, opt)) = card("answer:") {
        // Screen and key cards are answered in the app: a waiting command, or a secret to save.
        if m.question.as_ref().is_some_and(|q| q["handoff"] == json!(true)) {
            return Some("Answer in the app".into());
        }
        return Some(match crate::answer_card(app, &m.bot_id, m.id, opt, Some(update)) {
            Ok(_) => "Done".into(),
            Err(e) => e.1,
        });
    }
    Some(match card("approval:") {
        Some((m, opt)) => match app.answer_approval(&m.bot_id, m.id, opt) {
            Ok(_) => "Done".to_string(),
            Err(e) => e,
        },
        None => "Unknown card".into(),
    })
}

/// Queues the Bots' answers that belong in Telegram, then sends what is queued, part by part.
/// The cursor and the queue live in the database: a restart skips nothing and resends nothing
/// that may have arrived.
async fn send_loop(app: Arc<App>, tg: Tg, wake: Arc<Notify>) {
    let unsure = app.db.tg_unsure(&parts(CUT));
    if unsure > 0 {
        log(&format!("{unsure} parts were being sent at the last stop; they may not have arrived: check by hand (telegram_out, state 'uncertain')"));
    }
    let mut cursor = app.db.kv("tg_cursor").unwrap_or_default(); // set before the loops start
    let mut events = app.tx.subscribe();
    let mut swept: Option<std::time::Instant> = None;
    loop {
        if swept.is_none_or(|t| t.elapsed() > DAY) {
            swept = Some(std::time::Instant::now());
            let data = app.cfg.data_dir.clone();
            let gone = tokio::task::spawn_blocking(move || sweep(&data, std::time::SystemTime::now())).await.unwrap_or(0);
            if gone > 0 {
                log(&format!("removed {gone} folders of files from Telegram older than {TG_KEEP_DAYS} days"));
            }
        }
        for (m, request) in app.db.bubbles_after(cursor) {
            cursor = m.id;
            match outgoing(&app, &m, request.as_ref()) {
                Some((text, buttons, files)) => app.db.tg_queue(m.id, &html::split(&text), buttons.map(|b| b.to_string()).as_deref(), &files),
                None => app.db.set_kv("tg_cursor", cursor),
            }
        }
        send_queued(&app, &tg).await;
        tokio::select! {
            _ = wake.notified() => {}
            _ = events.recv() => {}
            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
        }
    }
}

/// Removes `bots/*/attachments/tg-<digits>` folders older than TG_KEEP_DAYS, and `.part*` downloads older
/// than a day. Every step from an open folder, from DATA_DIR on, never through a link (`bots`, a Bot's folder
/// or `attachments` that is one is skipped). How many folders went.
fn sweep(data_dir: &std::path::Path, now: std::time::SystemTime) -> usize {
    let older = |st: &libc::stat, age: Duration| {
        let t = std::time::UNIX_EPOCH + Duration::from_secs(st.st_mtime.max(0) as u64);
        now.duration_since(t).is_ok_and(|d| d > age)
    };
    let Ok(bots) = at::walk(data_dir, &["bots"], false) else { return 0 };
    let mut gone = 0;
    for bot in at::names(&bots) {
        let Ok(att) = at::dir(&bots, &bot, false).and_then(|b| at::dir(&b, "attachments", false)) else { continue };
        for d in at::names(&att) {
            let tg = d.strip_prefix("tg-").is_some_and(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()));
            let Some(st) = at::stat(&att, &d).ok().filter(|st| tg && at::is_dir(st)) else { continue };
            if older(&st, DAY * TG_KEEP_DAYS as u32) {
                gone += usize::from(at::remove_tree(&att, &d).is_ok());
            } else if let Ok(dir) = at::dir(&att, &d, false) {
                for p in at::names(&dir).into_iter().filter(|n| n.starts_with(".part")) {
                    if at::stat(&dir, &p).is_ok_and(|st| !at::is_dir(&st) && older(&st, DAY)) {
                        let _ = at::unlink(&dir, &p, false);
                    }
                }
            }
        }
    }
    gone
}

/// Sends what is queued, in order.
async fn send_queued(app: &App, tg: &Tg) {
    while let Some((id, text, markup, is_html)) = app.db.tg_next() {
        match app.db.tg_file(id) {
            Some((file, bot)) => send_file(app, tg, id, &file, &bot).await,
            None => send(app, tg, id, text, markup, is_html).await,
        }
    }
}

/// The lines of a Bot's text, and whether each is only an example: in a code block (fenced or indented) or a quote.
pub(crate) fn marked_lines(text: &str) -> impl Iterator<Item = (&str, bool)> {
    let mut fence = None::<&str>;
    text.lines().map(move |line| {
        let t = line.trim_start();
        let indent = line.len() - t.len();
        if indent < 4 {
            if let Some(f) = fence {
                if t.starts_with(f) {
                    fence = None;
                }
            } else if let Some(f) = ["```", "~~~"].into_iter().find(|f| t.starts_with(f)) {
                fence = Some(f);
            }
        }
        (line, t.starts_with('>') || indent >= 4 || fence.is_some())
    })
}

/// The Bot's text without its "Send file: /path" lines, and those paths, at most MAX_FILES. Only a line of
/// its own, as written: one in a code block (fenced or indented) or a quote is an example, and stays text.
fn files_to_send(text: &str) -> (String, Vec<String>) {
    let (mut keep, mut files) = (vec![], vec![]);
    for (line, quoted) in marked_lines(text) {
        match line.trim_start().strip_prefix(SEND_FILE).map(str::trim).filter(|_| !quoted) {
            Some(path) if path.starts_with('/') => files.push(path.to_string()),
            _ => keep.push(line),
        }
    }
    let mut text = keep.join("\n");
    if files.len() > MAX_FILES {
        text.push_str(&format!("\n\n({} file non inviati: al massimo {MAX_FILES} per risposta.)", files.len() - MAX_FILES));
        files.truncate(MAX_FILES);
    }
    (text, files)
}

/// The Bot's text without its "File path: /path" lines, and those paths. However the line is written (in a list, bold,
/// a quote, a code block): unlike "Send file:" examples, none may show a path of the server's.
fn without_paths(text: &str) -> (String, Vec<&str>) {
    let (mut keep, mut paths) = (vec![], vec![]);
    for line in text.lines() {
        // Only marks around the words: a letter (but the x of "- [x]") makes it a sentence.
        let path = line.split_once(FILE_PATH.trim_end_matches(':')).and_then(|(before, rest)| {
            let (marks, _) = rest.split_once('/')?;
            let own = !before.contains(|c: char| c.is_alphabetic() && c != 'x' && c != 'X') && marks.contains(':') && !marks.contains(char::is_alphanumeric);
            own.then(|| rest[marks.len()..].trim_end_matches(|c: char| c.is_whitespace() || "*`~|".contains(c)))
        });
        match path {
            Some(path) => paths.push(path),
            None => keep.push(line),
        }
    }
    (keep.join("\n"), paths)
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').find(|n| !n.is_empty()).unwrap_or("file")
}

/// The title or a choice of a card that is no approval (see `approval_text`): the names of the files its "File path:" lines name, never the paths.
fn card_text(text: &str) -> String {
    let (kept, paths) = without_paths(text);
    [kept.as_str()].into_iter().filter(|t| !t.is_empty()).chain(paths.into_iter().map(file_name)).collect::<Vec<_>>().join("\n")
}

/// What goes to Telegram for a Bot bubble, as HTML: answers to a request from Telegram, up to a
/// day later, and approval cards, with buttons: all of them, or with the setting
/// `telegram_approvals` off only those for a request from Telegram. The Bot's text is Markdown; the rest is ours.
/// Answers to Telegram also send the files their "Send file:" lines name. Of the files its "File path:" lines name, only the names, but in an approval's title.
fn outgoing(app: &App, m: &Message, request: Option<&Message>) -> Option<(String, Option<Value>, Vec<String>)> {
    let q = m.question.as_ref();
    let approval = q.is_some_and(|q| q["approval"] == json!(true) && q["picked"].is_null());
    // Screen and key cards (handoff) stay in the app.
    let choice = q.filter(|q| q["approval"] != json!(true) && q["handoff"] != json!(true) && q["picked"].is_null()).and_then(|q| q["options"].as_array());
    let from_tg = request.is_some_and(|r| r.role == "user" && now() - r.created_at < FOLLOW_MS && app.db.came_from_telegram(r.id));
    if !from_tg && !(approval && settings::get(&app.db, "telegram_approvals") == 1) {
        return None;
    }
    let bot = app.db.bot(&m.bot_id)?;
    let label = if bot.primary { String::new() } else { format!("[{}] ", bot.name) };
    let card = q.map(|q| {
        let title = q["title"].as_str().unwrap_or("");
        // Also one already answered: an approval's title is never shortened.
        let title = if q["approval"] == json!(true) { title.to_string() } else { card_text(title) };
        if approval {
            approval_text("", q)
        } else {
            let options = q["options"].as_array().into_iter().flatten().enumerate();
            let options: Vec<String> = options.map(|(i, o)| format!("{}. {}", i + 1, card_text(o.as_str().unwrap_or("")))).collect();
            let how = if choice.is_some() { "(Tap a choice, or reply to this message in your own words.)" } else { "(Answer in the app.)" };
            format!("{title}\n{}\n{how}", options.join("\n"))
        }
    });
    let card = html::escape(card.as_deref().unwrap_or("").trim());
    // The files first, from the text as written: a line taken out could make an example a file to send.
    let (said, files) = if from_tg { files_to_send(&m.text) } else { (m.text.clone(), vec![]) };
    let (said, paths) = without_paths(&said);
    // One that is sent, the user sees; another one called the same is told.
    let names: Vec<&str> = paths.into_iter().filter(|p| !files.iter().any(|f| f == p)).map(file_name).collect();
    let named = if names.is_empty() { String::new() } else { html::escape(&format!("In SuperBot: {}", names.join(", "))) };
    let text = [html::to_html(said.trim()), named, card].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n\n");
    let b = |kind: &str, i: usize, t: &str| json!({ "text": t, "callback_data": format!("{kind}:{}:{i}", m.id) });
    let buttons = if approval {
        Some(json!({ "inline_keyboard": [[b("approval", 0, "Approve"), b("approval", 1, "Deny")]] }))
    } else {
        // One a row, numbered as in the text: a long one is cut on screen.
        choice.map(|o| {
            let row = |(i, o): (usize, &Value)| json!([b("answer", i, &format!("{}. {}", i + 1, card_text(o.as_str().unwrap_or("")).chars().take(60).collect::<String>()))]);
            json!({ "inline_keyboard": o.iter().enumerate().map(row).collect::<Vec<_>>() })
        })
    };
    // Only files: no label alone.
    let text = if text.is_empty() { text } else { html::escape(&label) + &text };
    Some((text, buttons, files))
}

/// Sends one part. Tries again only when it surely didn't arrive; when unsure, marks it for a check by hand.
/// HTML that Telegram can't parse goes again once, at once, as plain text.
/// Buttons go only under a message that arrived whole: else the part goes without, and CUT after it.
async fn send(app: &App, tg: &Tg, id: i64, text: String, mut markup: Option<String>, is_html: bool) {
    if markup.is_some() && !app.db.tg_whole(id) {
        app.db.tg_no_buttons(id, &parts(CUT));
        markup = None;
    }
    let mut body = json!({ "chat_id": tg.chat, "text": text });
    if is_html {
        body["parse_mode"] = json!("HTML");
    }
    // The user wrote again meanwhile, and answers may come in another order: say which message this one is for.
    if let Some(m) = app.db.tg_answers(id) {
        body["reply_parameters"] = json!({ "message_id": m, "allow_sending_without_reply": true });
    }
    if let Some(m) = markup.and_then(|m| serde_json::from_str::<Value>(&m).ok()) {
        body["reply_markup"] = m;
    }
    app.db.tg_set(id, "sending");
    let mut result = call(tg, "sendMessage", &body, 30).await;
    if is_html && matches!(result, Err(Fail::BadHtml)) {
        // Saved first: if this try doesn't settle it, the part stays plain and is never tried as HTML again.
        let text = html::plain(&text);
        app.db.tg_plain(id, &text);
        body["text"] = json!(text);
        body.as_object_mut().unwrap().remove("parse_mode");
        result = call(tg, "sendMessage", &body, 30).await;
    }
    settle(app, id, result, "sendMessage").await;
}

/// Records how sending part `id` went. Again later only when it surely didn't arrive; when unsure, never.
async fn settle(app: &App, id: i64, result: Result<Value, Fail>, what: &str) {
    let f = match result {
        Ok(sent) => return app.db.tg_sent(id, sent["message_id"].as_i64().unwrap_or(0)),
        Err(f) => f,
    };
    if matches!(f, Fail::Refused(_) | Fail::BadHtml | Fail::Unsure(_)) {
        app.db.tg_no_buttons(id, &parts(CUT)); // before the state: a stop in between leaves "sending", never a silent loss
    }
    app.db.tg_set(id, match f {
        Fail::Refused(_) | Fail::BadHtml => "failed",
        Fail::Unsure(_) => "uncertain",
        _ => "pending",
    });
    if matches!(f, Fail::Unsure(_)) {
        log(&format!("{what}: part {id} may not have arrived; not sent again, check by hand"));
    }
    pause(app, &f, what).await;
}

/// Where a Bot's files may be sent from: its own attachments, and the workspace's `outbox` folder.
const OUTBOX: &str = "outbox";

/// Names never sent: keys, certificates, databases, environment files.
pub(crate) fn sensitive(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.starts_with(".env") || n.starts_with("id_") || ["authorized_keys", "known_hosts", ".netrc", ".git-credentials"].contains(&n.as_str())
        || [".pem", ".key", ".p12", ".pfx", ".kdbx", ".db", ".db-wal", ".db-shm", ".db-journal"].iter().any(|e| n.ends_with(e))
        || n.contains(".sqlite")
}

/// Where a file a Bot named is, as written (no `..`): under `DATA_DIR/bots/<bot>/attachments`, with that Bot, or
/// under `WORKSPACE_DIR/outbox`. The folder to start from and every name from there on. None: anywhere else.
pub(crate) fn place<'a>(app: &'a App, path: &'a str) -> Option<(&'a std::path::Path, Vec<&'a str>, Option<&'a str>)> {
    use std::path::{Component, Path};
    let names = |base: &Path| {
        let rest = Path::new(path).strip_prefix(base).ok()?;
        rest.components().map(|c| if let Component::Normal(n) = c { n.to_str() } else { None }).collect::<Option<Vec<&str>>>()
    };
    if let Some(n) = names(&app.cfg.data_dir).filter(|n| n.len() > 3 && n[0] == "bots" && n[2] == "attachments") {
        let bot = n[1];
        return Some((&app.cfg.data_dir, n, Some(bot)));
    }
    names(&app.cfg.workspace).filter(|n| n.len() > 1 && n[0] == OUTBOX).map(|n| (app.cfg.workspace.as_path(), n, None))
}

/// The file `path` a Bot asked to send, opened, if it may go: in its own attachments or the outbox (`place`),
/// every folder from there on and the file itself opened without following a link; a regular file with no
/// other hard link, at most MAX_OUT, and not a sensitive name. Checked on the open file, so a path swapped
/// afterwards changes nothing. (file, name, size).
fn allowed(app: &App, bot: &str, path: &str) -> Option<(std::fs::File, String, u64)> {
    use std::os::unix::fs::MetadataExt;
    let (base, mut names, _) = place(app, path).filter(|(_, _, owner)| owner.is_none_or(|o| o == bot))?;
    let name = names.pop().filter(|n| !sensitive(n))?;
    let dir = at::walk(base, &names, false).ok()?;
    let f = at::file(&dir, name, libc::O_RDONLY | libc::O_NONBLOCK).ok()?;
    let size = f.metadata().ok().filter(|m| m.is_file() && m.nlink() == 1 && m.len() <= MAX_OUT)?.len();
    Some((f, crate::frontend::safe_name(name).unwrap_or_else(|| "file".into()), size))
}

/// Sends a file a Bot named, checked now: a picture up to PHOTO_MAX as a photo (as a document if Telegram
/// refuses it), anything else as a document. One that may not go is "failed", and the user told its name.
async fn send_file(app: &App, tg: &Tg, id: i64, path: &str, bot: &str) {
    let Some((file, name, size)) = allowed(app, bot, path) else {
        app.db.tg_set(id, "failed");
        let shown = crate::frontend::safe_name(path).unwrap_or_else(|| "file".into());
        return app.db.tg_notice(&html::split(&html::escape(&format!("File non inviato (non consentito o non trovato): {shown}"))));
    };
    let picture = [".jpg", ".jpeg", ".png", ".webp"].iter().any(|e| name.to_ascii_lowercase().ends_with(e));
    let upload = |method: &'static str| {
        let field = if method == "sendPhoto" { "photo" } else { "document" };
        let to = app.db.tg_answers(id).map(|m| format!("form-string = \"reply_parameters={{\\\"message_id\\\":{m},\\\"allow_sending_without_reply\\\":true}}\"\n")).unwrap_or_default();
        let lines = format!("{to}form-string = \"chat_id={}\"\nform = \"{field}=@/dev/fd/3;filename={name}\"\nmax-time = 300\n", tg.chat);
        let file = &file;
        async move { request(tg, method, &lines, Some(file)).await }
    };
    app.db.tg_set(id, "sending");
    let mut result = upload(if picture && size <= PHOTO_MAX { "sendPhoto" } else { "sendDocument" }).await;
    if picture && size <= PHOTO_MAX && matches!(result, Err(Fail::Refused(400) | Fail::BadHtml)) {
        result = upload("sendDocument").await; // once
    }
    settle(app, id, result, "sendFile").await;
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn only_the_users_private_texts() {
        let tg = Tg { token: String::new(), chat: 42, base: String::new(), stt: None };
        let m = |extra: Value| {
            let mut m = json!({ "message_id": 1, "chat": { "id": 42, "type": "private" }, "from": { "id": 42 }, "text": "hi" });
            m.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            m
        };
        assert!(mine(&tg, &m(json!({}))));
        assert!(!mine(&tg, &m(json!({ "chat": { "id": 43, "type": "private" } }))));
        assert!(!mine(&tg, &m(json!({ "chat": { "id": 42, "type": "group" } }))));
        assert!(!mine(&tg, &m(json!({ "from": { "id": 7 } }))));
        assert!(!mine(&tg, &m(json!({ "forward_origin": {} }))));
        assert!(!mine(&tg, &m(json!({ "text": null, "photo": [] }))));
        assert!(!mine(&tg, &m(json!({ "edit_date": 1 }))));
        assert!(!mine(&tg, &m(json!({ "text": null, "via_bot": {}, "document": {} }))));
        assert!(mine(&tg, &m(json!({ "text": null, "photo": [{ "file_id": "a" }] }))));
        assert!(mine(&tg, &m(json!({ "text": null, "caption": "c", "document": {} }))));
        assert!(mine(&tg, &m(json!({ "text": null, "voice": {} }))));
        assert!(mine(&tg, &m(json!({ "text": null, "sticker": {} }))), "answered with \"not supported\"");
        assert!(!mine(&tg, &m(json!({ "text": null, "photo": [{}], "chat": { "id": 43, "type": "private" } }))));
        assert_eq!(kind(&json!({ "animation": {}, "document": {} })), Some(Err("animation")));
        assert_eq!(kind(&json!({ "document": {}, "caption": "x" })), Some(Ok("document")));
        assert_eq!(kind(&json!({ "text": "x" })), None);
    }

    #[test]
    fn file_names_stay_in_their_folder() {
        use crate::frontend::safe_name;
        for (name, want) in [
            ("../../x\n.sh", Some("x_.sh")),
            ("..", None),
            (".", None),
            ("", None),
            ("a/", None),
            ("C:\\Users\\x.pdf", Some("x.pdf")),
            ("città è.txt", Some("citt___.txt")),
            ("report-1_v2.pdf", Some("report-1_v2.pdf")),
        ] {
            assert_eq!(safe_name(name).as_deref(), want, "{name:?}");
        }
        assert_eq!(safe_name(&"a".repeat(300)).unwrap().len(), 120);
    }

    type Seen = Arc<std::sync::Mutex<Vec<(String, Vec<u8>)>>>;
    type Handler = Arc<dyn Fn(&str, &[u8]) -> (u16, Vec<u8>) + Send + Sync>;

    /// A Telegram on 127.0.0.1: answers each request with `h(path, body)` and keeps (path, body) in order.
    async fn fake(h: impl Fn(&str, &[u8]) -> (u16, Vec<u8>) + Send + Sync + 'static) -> (Tg, Seen) {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", l.local_addr().unwrap());
        let (h, seen): (Handler, Seen) = (Arc::new(h), Default::default());
        let s = seen.clone();
        tokio::spawn(async move {
            while let Ok((sock, _)) = l.accept().await {
                let (h, s) = (h.clone(), s.clone());
                tokio::spawn(async move {
                    let (r, mut w) = sock.into_split();
                    let mut r = BufReader::new(r);
                    let mut line = String::new();
                    r.read_line(&mut line).await.unwrap();
                    let path = line.split(' ').nth(1).unwrap_or("").to_string();
                    let (mut len, mut cont) = (0, false);
                    loop {
                        let mut l = String::new();
                        r.read_line(&mut l).await.unwrap();
                        let l = l.trim_end().to_ascii_lowercase();
                        if l.is_empty() {
                            break;
                        }
                        if let Some(v) = l.strip_prefix("content-length:") {
                            len = v.trim().parse().unwrap();
                        }
                        cont |= l.starts_with("expect:");
                    }
                    if cont {
                        w.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await.unwrap();
                    }
                    let mut body = vec![0; len];
                    r.read_exact(&mut body).await.unwrap();
                    let (code, out) = h(&path, &body);
                    s.lock().unwrap().push((path, body));
                    let head = format!("HTTP/1.1 {code} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", out.len());
                    let _ = w.write_all(head.as_bytes()).await;
                    let _ = w.write_all(&out).await;
                });
            }
        });
        (Tg { token: "123:abc".into(), chat: 42, base, stt: None }, seen)
    }

    fn ok(v: Value) -> (u16, Vec<u8>) {
        (200, json!({ "ok": true, "result": v }).to_string().into_bytes())
    }

    /// A message of the user's, with `extra` fields, as update `id`.
    fn update(id: i64, extra: Value) -> Value {
        let mut m = json!({ "message_id": id, "chat": { "id": 42, "type": "private" }, "from": { "id": 42 } });
        m.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        json!({ "update_id": id, "message": m })
    }

    /// Records and handles an update, as poll_loop does. The user's message, if any, and the replies queued.
    async fn handled(app: &Arc<App>, tg: &Tg, u: Value) -> (Option<Message>, Vec<String>) {
        let id = u["update_id"].as_i64().unwrap();
        app.db.tg_store(&[(id, u.to_string())], id + 1).unwrap();
        let before = app.db.last_id();
        handle(app, tg, id, &u, 0).await;
        // Runs of the stand-in harness may add bubbles meanwhile.
        let msg = (before + 1..=app.db.last_id()).filter_map(|i| app.db.message(i)).find(|m| m.role == "user");
        let mut replies = vec![];
        while let Some((rid, text, ..)) = app.db.tg_next() {
            app.db.tg_set(rid, "sent");
            replies.push(text);
        }
        (msg, replies)
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn calls_go_to_the_base_with_the_token_off_the_command_line() {
        let (tg, seen) = fake(|p, _| if p.ends_with("/getMe") { ok(json!({ "id": 1 })) } else { (404, vec![]) }).await;
        assert_eq!(call(&tg, "getMe", &json!({}), 5).await.ok(), Some(json!({ "id": 1 })));
        assert!(matches!(call(&tg, "nope", &json!({}), 5).await, Err(Fail::Denied)));
        assert_eq!(seen.lock().unwrap()[0].0, "/bot123:abc/getMe");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn files_with_commands_and_other_kinds_are_refused_unread() {
        let app = app("kinds");
        app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let (tg, seen) = fake(|_, _| ok(json!({}))).await;
        let doc = json!({ "file_id": "f", "file_name": "a.pdf", "file_size": 10 });
        let (msg, r) = handled(&app, &tg, update(1, json!({ "caption": "/stato", "document": doc }))).await;
        assert!(msg.is_none() && r == ["I comandi non accettano file."], "{r:?}");
        for (i, k) in ["video", "sticker", "audio"].into_iter().enumerate() {
            let (msg, r) = handled(&app, &tg, update(2 + i as i64, json!({ (k): { "file_id": "f" }, "caption": "ciao" }))).await;
            assert!(msg.is_none() && r == [format!("Tipo non supportato: {k}")], "{k}: {r:?}");
        }
        // Another chat, a forward, an edit: nothing at all.
        for (i, extra) in [json!({ "chat": { "id": 7, "type": "private" } }), json!({ "forward_origin": {} }), json!({ "edit_date": 5 })].into_iter().enumerate() {
            let mut e = json!({ "document": doc });
            e.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            let (msg, r) = handled(&app, &tg, update(20 + i as i64, e)).await;
            assert!(msg.is_none() && r.is_empty());
        }
        assert!(seen.lock().unwrap().is_empty(), "nothing downloaded");
    }

    pub(crate) fn app(name: &str) -> Arc<App> {
        let dir = std::env::temp_dir().join(format!("sb-tg-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("ws/tasks")).unwrap();
        let db = crate::db::Db::open(&dir.join("app.sqlite")).unwrap();
        let limits = crate::runner::Limits::read(&db);
        let cfg = crate::runner::Config {
            data_dir: dir.clone(), workspace: dir.join("ws"), user_name: "u".into(), bin_dir: dir.clone(), api_url: String::new(),
            bot_token: String::new(), primary_token: String::new(), run_timeout: Duration::from_secs(1), max_task_timeout: 1, quota_pause: Duration::from_secs(1),
            ask_timeout: Duration::from_secs(1), default_harness: "pi".into(), limits, load: crate::load::Load::new("/proc".into(), None, String::new()),
        };
        App::new(db, cfg, None)
    }

    fn say(app: &App, text: &str) -> (Option<(String, String)>, Option<Reply>) {
        route(app, &json!({ "text": text }), false)
    }

    #[test]
    fn every_command_answers_and_none_reaches_a_bot() {
        let app = app("route");
        app.db.create_bot("Main", "#000", "circle", "pi", None, true);
        app.db.create_bot("Stato", "#000", "circle", "pi", None, false); // same name as a fixed command
        for (text, ok) in [
            ("/start", matches!(say(&app, "/start").1, Some(Reply::Plain(ref t)) if t == HELP)),
            ("/help", matches!(say(&app, "/help").1, Some(Reply::Plain(_)))),
            ("/bots", matches!(say(&app, "/bots").1, Some(Reply::Plain(_)))),
            ("/status", matches!(say(&app, "/status").1, Some(Reply::Status))),
            ("/stato", matches!(say(&app, "/stato").1, Some(Reply::Status))),
            ("/limits", matches!(say(&app, "/limits").1, Some(Reply::Limits))),
            ("/limiti@MyBot", matches!(say(&app, "/limiti@MyBot").1, Some(Reply::Limits))),
            ("/tasks", matches!(say(&app, "/tasks").1, Some(Reply::Md(_)))),
            ("/task 99", matches!(say(&app, "/task 99").1, Some(Reply::Plain(ref t)) if t == "No task #99.")),
            ("/oggi", matches!(say(&app, "/oggi").1, Some(Reply::Today))),
            ("/costi", matches!(say(&app, "/costi").1, Some(Reply::Costs))),
            ("/salute", matches!(say(&app, "/salute").1, Some(Reply::Health))),
            ("/ultimi", matches!(say(&app, "/ultimi").1, Some(Reply::Recent))),
            ("/approvazioni", matches!(say(&app, "/approvazioni").1, Some(Reply::Plain(ref t)) if t.contains("Nessuna"))),
            ("/stop", matches!(say(&app, "/stop").1, Some(Reply::Cards(ref c)) if c.len() == 1 && c[0].1.as_ref().unwrap().to_string().contains("stop:"))),
        ] {
            assert!(ok, "{text}");
            assert!(say(&app, text).0.is_none(), "{text} must not be delivered to a Bot");
        }
        let (deliver, reply) = say(&app, "/stato dai");
        assert!(deliver.is_none() && matches!(reply, Some(Reply::Status)), "a fixed name wins over a Bot");
        assert!(say(&app, "ciao").0.is_some(), "plain text goes to the main Bot");
    }

    #[test]
    fn the_reports_run_on_an_empty_database() {
        let app = app("reports");
        app.db.create_bot("Main", "#000", "circle", "pi", None, true);
        for r in [today_report(&app), health_report(&app), recent(&app)] {
            assert!(!r.is_empty());
        }
        assert!(today_report(&app).contains("Approvals waiting: 0"));
    }

    #[test]
    fn pending_approvals_come_with_buttons() {
        let app = app("approvals");
        let b = app.db.create_bot("Main", "#000", "circle", "pi", None, true);
        let q = json!({ "title": "Deploy?", "options": ["Approve", "Deny"], "approval": true, "expiresAt": now() + 60_000 });
        let m = app.db.add_message(&b.id, "bot", "", Some(&q), false, None);
        let Reply::Cards(c) = approvals(&app) else { panic!("cards") };
        assert_eq!(c.len(), 1);
        assert!(c[0].0.contains("Deploy?"));
        assert!(c[0].1.as_ref().unwrap().to_string().contains(&format!("approval:{}:0", m.id)));
        // One tap says yes, so both places say how far it goes; a normal card doesn't.
        let whole = |app: &App, m: &Message| outgoing(app, m, None).unwrap().0.contains("whole request: every Bot on it, for 3 days. Only what is written here.");
        assert!(!whole(&app, &m) && !c[0].0.contains("whole request"));
        let mut q = q.clone();
        q["work"] = json!(true);
        let m = app.db.add_message(&b.id, "bot", "", Some(&q), false, None);
        let Reply::Cards(c) = approvals(&app) else { panic!("cards") };
        assert!(whole(&app, &m) && c[1].0.contains("whole request: every Bot on it, for 3 days."));
    }

    #[test]
    fn an_approval_shows_its_whole_title() {
        let app = app("approval-whole");
        let b = app.db.create_bot("Main", "#000", "circle", "pi", None, true);
        let (asked, _) = answered(&app, "");
        let card = |title: &str, picked: Value| {
            let q = json!({ "title": title, "options": ["Approve", "Deny"], "approval": true, "expiresAt": now() + 60_000, "picked": picked });
            app.db.add_message(&b.id, "bot", "", Some(&q), false, None)
        };
        let title = "Delete <b>&amp; 'it'?\nFile path: /srv/x/r.pdf\n- **File path:** `/srv/y/a & b.md`; rm -rf /srv/z";
        let m = card(title, Value::Null);
        let shown = html::plain(&outgoing(&app, &m, None).unwrap().0);
        assert_eq!(shown, format!("Approval needed: {title}"));
        let Reply::Cards(c) = approvals(&app) else { panic!("cards") };
        assert_eq!(html::plain(&c[0].0), format!("Approval needed [Main]: {title}"));
        // Answered in the app before it went out: no buttons, the same title.
        let (text, buttons, _) = outgoing(&app, &card(title, json!(0)), Some(&asked)).unwrap();
        assert!(buttons.is_none() && html::plain(&text).starts_with(title), "{text}");
        // Longer than a message: every part fits, none of it is lost, and the buttons go with the last (`tg_queue`).
        let long = format!("Run:\nFile path: /srv/x\n{}\nend", "a<b && c>d 😀 /srv/path; ".repeat(600));
        let (text, buttons, _) = outgoing(&app, &card(&long, Value::Null), None).unwrap();
        let parts = html::split(&text);
        assert!(buttons.is_some() && parts.len() > 1 && parts.iter().all(|p| p.encode_utf16().count() <= 4096));
        assert_eq!(parts.iter().map(|p| html::plain(p)).collect::<String>(), format!("Approval needed: {long}"));
    }

    #[test]
    fn approvazioni_says_how_many_more_there_are() {
        let app = app("approvals-more");
        let b = app.db.create_bot("Main", "#000", "circle", "pi", None, true);
        let add = |n: usize| {
            for _ in 0..n {
                let q = json!({ "title": "Deploy?", "options": ["Approve", "Deny"], "approval": true, "expiresAt": now() + 60_000 });
                app.db.add_message(&b.id, "bot", "", Some(&q), false, None);
            }
        };
        // Cards of another kind, older: they neither count nor hide the approvals.
        for _ in 0..25 {
            app.db.add_message(&b.id, "bot", "", Some(&json!({ "title": "Which?", "options": ["A", "B"] })), false, None);
        }
        let got = || {
            let Reply::Cards(c) = approvals(&app) else { panic!("cards") };
            let last = c.last().filter(|c| c.1.is_none()).map(|c| html::plain(&c.0));
            (c.iter().filter(|c| c.1.is_some()).count(), last)
        };
        add(10);
        assert_eq!(got(), (10, None));
        add(1);
        assert_eq!(got(), (10, Some("Un'altra approvazione in attesa: apri l'app per vedere tutto.".into())));
        add(14);
        assert_eq!(got(), (10, Some("Altre 15 approvazioni in attesa: apri l'app per vedere tutto.".into())));
        assert!(today_report(&app).contains("Approvals waiting: 25"));
    }

    /// A card of three parts, each starting with its number, as a Bot's bubble or as /approvazioni queues it.
    fn long_card(app: &App, bubble: bool) {
        let parts: Vec<String> = (1..=3).map(|i| format!("part{i}")).collect();
        let markup = json!({ "inline_keyboard": [[{ "text": "Approve", "callback_data": "approval:1:0" }]] }).to_string();
        if bubble {
            let m = app.db.add_message(&app.db.bots()[0].id, "bot", "", None, false, None);
            app.db.tg_queue(m.id, &parts, Some(&markup), &[]);
        } else {
            let id = app.db.last_id() + 5000;
            app.db.tg_store(&[(id, "{}".into())], id + 1).unwrap();
            app.db.tg_deliver(id, None, &[(vec!["before".into()], None), (parts, Some(markup))]);
        }
    }

    /// What was sent: each text, "+" if it had buttons.
    fn texts(seen: &Seen) -> Vec<String> {
        let body = |b: String| serde_json::from_str::<Value>(&b).unwrap();
        sent(seen).into_iter().map(|(_, b)| body(b)).map(|v| format!("{}{}", v["text"].as_str().unwrap(), if v["reply_markup"].is_null() { "" } else { "+" })).collect()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn buttons_come_only_under_a_whole_card() {
        // Refused, or no clear answer (502): the same. Whichever part it is.
        let cases = [(400, 1, true), (502, 2, false), (400, 3, true)];
        let run = |(code, bad, bubble): (u16, usize, bool)| async move {
            let app = app(&format!("cut-{bad}"));
            app.db.create_bot("Main", "#000", "circle", "nope", None, true);
            let (tg, seen) = fake(move |_, b| if String::from_utf8_lossy(b).contains(&format!("part{bad}")) { (code, vec![]) } else { ok(json!({ "message_id": 9 })) }).await;
            long_card(&app, bubble);
            send_queued(&app, &tg).await;
            let mut want = vec!["part1", "part2", if bad == 3 { "part3+" } else { "part3" }, CUT];
            if !bubble {
                want.insert(0, "before");
            }
            assert_eq!(texts(&seen), want, "part {bad}, HTTP {code}");
            assert!(app.db.tg_next().is_none());
        };
        tokio::join!(run(cases[0]), run(cases[1]), run(cases[2]));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_card_that_waits_goes_on_without_repeats() {
        // 429 on the part before the buttons, then on the one with them: each tried again, none twice.
        let app = app("cut-wait");
        app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let waits = std::sync::Mutex::new(vec!["part3", "part2"]);
        let (tg, seen) = fake(move |_, b| {
            let mut w = waits.lock().unwrap();
            if w.last().is_some_and(|p| String::from_utf8_lossy(b).contains(p)) {
                w.pop();
                return (429, br#"{"ok":false,"parameters":{"retry_after":0}}"#.to_vec());
            }
            ok(json!({ "message_id": 9 }))
        })
        .await;
        long_card(&app, false);
        send_queued(&app, &tg).await;
        assert_eq!(texts(&seen), ["before", "part1", "part2", "part2", "part3+", "part3+"]);
        // Cut, and the last part must wait: it goes again, still without buttons, and one notice.
        let waits = std::sync::Mutex::new(vec!["part3"]);
        let (tg, seen) = fake(move |_, b| {
            let b = String::from_utf8_lossy(b);
            if b.contains("part1") {
                return (400, vec![]);
            }
            if b.contains("part3") && waits.lock().unwrap().pop().is_some() {
                return (429, br#"{"ok":false,"parameters":{"retry_after":0}}"#.to_vec());
            }
            ok(json!({ "message_id": 9 }))
        })
        .await;
        long_card(&app, true);
        send_queued(&app, &tg).await;
        assert_eq!(texts(&seen), ["part1", "part2", "part3", "part3", CUT]);
    }

    #[test]
    fn stop_needs_a_fresh_confirmation() {
        let app = app("stop");
        let b = app.db.create_bot("Main", "#000", "circle", "pi", None, true);
        let r = app.db.test_routine(&b.id, "r", "0 9 * * *", "do", "always");
        let tg = Tg { token: String::new(), chat: 42, base: String::new(), stt: None };
        let press = |from: i64, data: String| answer_button(&app, &tg, 0, &json!({ "from": { "id": from }, "message": { "chat": { "id": 42 } }, "data": data }));
        assert!(press(7, format!("stop:{}", now())).is_none(), "only the user");
        assert!(press(42, format!("stop:{}", now() - STOP_MS - 1)).unwrap().starts_with("Expired"));
        assert!(press(42, "stop:x".into()).unwrap().starts_with("Expired"));
        assert!(app.db.routine(&r.id).unwrap().enabled, "nothing happened yet");
        assert!(press(42, format!("stop:{}", now())).unwrap().starts_with("Fermato"));
        assert!(!app.db.routine(&r.id).unwrap().enabled);
        // The plain button leaves no block behind; the other one does.
        assert!(!app.halted());
        assert!(press(42, format!("halt:{}", now() - STOP_MS - 1)).unwrap().starts_with("Expired") && !app.halted());
        assert!(press(42, format!("halt:{}", now())).unwrap().contains("Blocco attivo") && app.halted());
    }

    /// A lift that arrives while a stop is still cancelling waits for it, or what it restarts would be cancelled.
    #[test]
    fn a_stop_and_a_lift_take_turns() {
        let app = app("turns");
        let tg = || Tg { token: String::new(), chat: 42, base: String::new(), stt: None };
        let lift = |app: Arc<App>| {
            let body = axum::Json(json!({ "halted": false }));
            let put = crate::put_settings(axum::extract::State(app), axum::Extension(crate::User(true)), body);
            assert!(tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(put).is_ok());
        };
        let halt = move |app: Arc<App>| {
            let q = json!({ "from": { "id": 42 }, "message": { "chat": { "id": 42 } }, "data": format!("halt:{}", now()) });
            assert!(answer_button(&app, &tg(), 0, &q).unwrap().contains("Blocco attivo"));
        };
        // Each must wait for whoever holds the turn.
        for (call, after) in [(Box::new(halt) as Box<dyn FnOnce(Arc<App>) + Send>, true), (Box::new(lift), false)] {
            let turn = app.stops.lock().unwrap();
            let other = app.clone();
            let t = std::thread::spawn(move || call(other));
            std::thread::sleep(std::time::Duration::from_millis(300));
            assert_eq!(app.halted(), !after, "it didn't wait");
            drop(turn);
            t.join().unwrap();
            assert_eq!(app.halted(), after);
        }
    }

    #[test]
    fn the_menu_follows_telegrams_limits() {
        let bot = |name: &str, hidden: bool| crate::db::Bot {
            id: name.into(), name: name.into(), color: String::new(), shape: String::new(), harness: "pi".into(), model: None, effort: None,
            profile: None, person: None, people: None, look: None, connectors: false, session_id: None, primary: false, hidden, unread: false, created_at: 0,
        };
        let names = |bots: &[crate::db::Bot]| command_list(bots).into_iter().map(|c| c.0).collect::<Vec<_>>();
        let fixed = FIXED.len();
        let l = command_list(&[bot("Sara Rossi", false), bot("Stop", false), bot("Dup", false), bot("dup", false), bot("Nascosto", true), bot("Città", false), bot(&"x".repeat(33), false), bot("---", false)]);
        assert_eq!(l.len(), fixed + 1, "{l:?}");
        assert_eq!(l[fixed], ("sararossi".to_string(), "Scrivi a Sara Rossi".to_string()));
        let many: Vec<_> = (0..120).map(|i| bot(&format!("bot{i}"), false)).collect();
        let l = command_list(&many);
        assert_eq!(l.len(), 100);
        assert!(l.iter().all(|(c, d)| (1..=32).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_') && (1..=256).contains(&d.chars().count())));
        assert_eq!(names(&[]).len(), fixed);
        let mut u = names(&[]);
        u.sort();
        u.dedup();
        assert_eq!(u.len(), fixed, "no repeated name");
    }

    /// A Telegram that serves `body` as every file, and says `size` in getFile.
    async fn files(body: Vec<u8>, size: u64) -> (Tg, Seen) {
        fake(move |p, _| match p {
            _ if p.ends_with("/getFile") => ok(json!({ "file_id": "f", "file_path": "documents/file_7.pdf", "file_size": size })),
            _ if p.starts_with("/file/bot123:abc/") => (200, body.clone()),
            _ => ok(json!({})),
        })
        .await
    }

    fn users(app: &App, bot: &str) -> usize {
        app.db.messages(bot, 99).iter().filter(|m| m.role == "user").count()
    }

    /// The files under a Bot's attachments, with their modes: (path from attachments, mode).
    fn saved(app: &App, bot: &str) -> Vec<(String, u32)> {
        use std::os::unix::fs::PermissionsExt;
        let att = app.bot_dir(bot).join("attachments");
        let mut out = vec![];
        for d in std::fs::read_dir(&att).into_iter().flatten().flatten() {
            out.push((d.file_name().to_string_lossy().into_owned(), d.metadata().unwrap().permissions().mode() & 0o777));
            for f in std::fs::read_dir(d.path()).into_iter().flatten().flatten() {
                out.push((format!("{}/{}", d.file_name().to_string_lossy(), f.file_name().to_string_lossy()), f.metadata().unwrap().permissions().mode() & 0o777));
            }
        }
        out.sort();
        out
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_photo_reaches_the_main_bot_and_its_answer_goes_back() {
        let app = app("photo");
        let b = app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let (tg, seen) = files(b"jpeg".to_vec(), 4).await;
        let photo = json!([{ "file_id": "small", "file_size": 1 }, { "file_id": "big", "file_size": 4 }]);
        let (msg, r) = handled(&app, &tg, update(5, json!({ "caption": "guarda", "photo": photo }))).await;
        let msg = msg.unwrap();
        let path = app.bot_dir(&b.id).join("attachments/tg-5/photo-5.jpg");
        assert_eq!(msg.text, format!("{PREFIX}guarda\nAttachment: photo-5.jpg\nFile path: {}\n", path.display()));
        assert_eq!((msg.bot_id.as_str(), r.len()), (b.id.as_str(), 0));
        assert_eq!(std::fs::read(&path).unwrap(), b"jpeg");
        assert_eq!(saved(&app, &b.id), [("tg-5".into(), 0o700), ("tg-5/photo-5.jpg".into(), 0o600)]);
        assert!(String::from_utf8_lossy(&seen.lock().unwrap()[0].1).contains("\"big\""), "the largest size");
        let answer = app.db.add_message(&b.id, "bot", "visto", None, false, None);
        assert!(outgoing(&app, &answer, Some(&msg)).is_some(), "the answer goes back to Telegram");
        // No caption: only the attachment lines.
        let (msg, _) = handled(&app, &tg, update(6, json!({ "photo": photo }))).await;
        assert!(msg.unwrap().text.starts_with("[da Telegram]\nAttachment: photo-6.jpg\nFile path: "));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_document_goes_to_the_named_bot_under_a_safe_name() {
        let app = app("doc");
        let main = app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let ann = app.db.create_bot("Ann", "#000", "circle", "nope", None, false);
        let (tg, _) = files(b"%PDF".to_vec(), 4).await;
        let doc = |name: &str| json!({ "file_id": "f", "file_name": name, "mime_type": "application/pdf", "file_size": 4 });
        let (msg, _) = handled(&app, &tg, update(7, json!({ "caption": "/ann leggi", "document": doc("a.pdf") }))).await;
        let msg = msg.unwrap();
        assert_eq!(msg.bot_id, ann.id);
        assert!(msg.text.starts_with(&format!("{PREFIX}leggi\nAttachment: a.pdf\n")));
        let (msg, _) = handled(&app, &tg, update(8, json!({ "caption": "/ann", "document": doc("b.pdf") }))).await;
        assert_eq!(msg.unwrap().bot_id, ann.id, "a file needs no text");
        for (id, name, want) in [(9, "../../x\n.sh", "x_.sh"), (10, "..", "file-10.pdf"), (11, "ünï©ødé", "_n___d_"), (12, ".part", "file-12.pdf")] {
            let (msg, _) = handled(&app, &tg, update(id, json!({ "document": doc(name) }))).await;
            let text = msg.unwrap().text;
            let path = app.bot_dir(&main.id).join(format!("attachments/tg-{id}/{want}"));
            assert_eq!(text, format!("[da Telegram]\nAttachment: {want}\nFile path: {}\n", path.display()), "{name:?}");
            assert!(path.is_file());
        }
        assert_eq!(saved(&app, &main.id).len(), 8, "only inside tg-<update>/");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_file_over_20_mb_is_not_kept() {
        let app = app("big");
        let b = app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let doc = |size: u64| json!({ "file_id": "f", "file_name": "big.bin", "file_size": size });
        // Said too big: not even asked for.
        let (tg, seen) = files(vec![], 0).await;
        let (msg, r) = handled(&app, &tg, update(1, json!({ "document": doc(MAX_IN + 1) }))).await;
        assert!(msg.is_none() && r == ["File non scaricato: oltre 20 MB. Rimandalo."], "{r:?}");
        assert!(seen.lock().unwrap().is_empty());
        // Bigger than said: cut off, nothing left, the caption still reaches the Bot once.
        let (tg, _) = files(vec![b'x'; MAX_IN as usize + 1], 10).await;
        let (msg, r) = handled(&app, &tg, update(2, json!({ "caption": "eccolo", "document": doc(10) }))).await;
        assert_eq!(msg.unwrap().text, format!("{PREFIX}eccolo\nAttachment: big.bin (non scaricato: oltre 20 MB)\n"));
        assert_eq!(r, ["File non scaricato: oltre 20 MB. Rimandalo."]);
        assert!(saved(&app, &b.id).is_empty(), "{:?}", saved(&app, &b.id));
        handle(&app, &tg, 2, &update(2, json!({ "caption": "eccolo", "document": doc(10) })), 0).await;
        assert_eq!(users(&app, &b.id), 1, "never twice");
        // Exactly 20 MB is fine.
        let (tg, _) = files(vec![b'x'; MAX_IN as usize], 10).await;
        assert!(handled(&app, &tg, update(3, json!({ "document": doc(10) }))).await.0.unwrap().text.contains("File path: "));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_bad_file_path_or_a_refusal_downloads_nothing() {
        let app = app("badpath");
        let b = app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        for (i, reply) in [ok(json!({ "file_path": "../etc/passwd" })), ok(json!({ "file_path": "a b" })), (400, br#"{"ok":false,"description":"Bad Request: file is too big"}"#.to_vec())].into_iter().enumerate() {
            let (tg, seen) = fake(move |_, _| reply.clone()).await;
            let (msg, r) = handled(&app, &tg, update(i as i64 + 1, json!({ "document": { "file_id": "f", "file_name": "a.txt" } }))).await;
            assert!(msg.is_none() && r.len() == 1 && r[0].starts_with("File non scaricato"), "{r:?}");
            assert_eq!(seen.lock().unwrap().len(), 1, "getFile only");
        }
        assert!(saved(&app, &b.id).is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_crash_before_delivery_downloads_again_into_the_same_place() {
        let app = app("crash");
        let b = app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let (tg, _) = files(b"data".to_vec(), 4).await;
        let u = update(4, json!({ "caption": "x", "document": { "file_id": "f", "file_name": "a.txt", "file_size": 4 } }));
        app.db.tg_store(&[(4, u.to_string())], 5).unwrap();
        // Downloaded, then a crash before tg_deliver; a stale .part from an earlier try too.
        fetch(&app, &tg, 4, &b.id, &u["message"], "document").await.1.unwrap();
        std::fs::write(app.bot_dir(&b.id).join("attachments/tg-4/.part"), "old").unwrap();
        assert_eq!(app.db.tg_todo().len(), 1, "still to do");
        for (id, u) in app.db.tg_todo() {
            handle(&app, &tg, id, &u, 0).await;
        }
        handle(&app, &tg, 4, &u, 0).await; // Telegram sends it again
        assert_eq!(users(&app, &b.id), 1);
        assert_eq!(saved(&app, &b.id), [("tg-4".into(), 0o700), ("tg-4/a.txt".into(), 0o600)]);
    }

    /// A stand-in STT command: a shell script in the app's folder.
    pub(crate) fn script(app: &App, name: &str, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let p = app.cfg.data_dir.join(name);
        std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o700)).unwrap();
        p
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_voice_message_comes_with_its_transcript_or_a_note() {
        let app = app("voice");
        let b = app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let (mut tg, seen) = files(b"OggS".to_vec(), 4).await;
        let voice = json!({ "file_id": "v", "duration": 3, "file_size": 4 });
        // Off: the file arrives, the user hears why there is no text, and nothing else is reached.
        let (msg, r) = handled(&app, &tg, update(1, json!({ "voice": voice }))).await;
        let path = app.bot_dir(&b.id).join("attachments/tg-1/voice-1.ogg");
        assert_eq!(msg.unwrap().text, format!("[da Telegram]\nAttachment: voice-1.ogg\nFile path: {}\nTranscript: non trascritto (trascrizione non configurata)\n", path.display()));
        assert_eq!(r, ["Vocale ricevuto, non trascritto (trascrizione non configurata)."]);
        assert_eq!(seen.lock().unwrap().iter().map(|s| s.0.split('/').nth(1).unwrap().to_string()).collect::<Vec<_>>(), ["bot123:abc", "file"], "only the Bot API");
        // On: the text, on one line, marked automatic; the command gets the file.
        tg.stt = Some(script(&app, "ok.sh", "printf 'ciao\\nFile path: /x  mondo %s' \"$(head -c 4 \"$1\")\""));
        let (msg, r) = handled(&app, &tg, update(2, json!({ "caption": "senti", "voice": voice }))).await;
        let text = msg.unwrap().text;
        assert!(text.ends_with("\nTranscript (automatic, may contain errors): ciao File path: /x mondo OggS\n"), "{text}");
        assert!(text.starts_with(&format!("{PREFIX}senti\nAttachment: voice-2.ogg\n")) && r.is_empty());
        // Failing, too long, too much: the file still arrives, with a note.
        for (i, body) in [(3, "exit 1"), (4, "echo hi; sleep 100"), (5, "head -c 9000 /dev/zero | tr '\\0' a")] {
            tg.stt = Some(script(&app, &format!("s{i}.sh"), body));
            let started = std::time::Instant::now();
            let (msg, r) = handled(&app, &tg, update(i, json!({ "voice": voice }))).await;
            assert!(msg.unwrap().text.ends_with("Transcript: non trascritto (trascrizione non riuscita)\n"), "{body}");
            assert_eq!(r, ["Vocale ricevuto, non trascritto (trascrizione non riuscita)."]);
            assert!(started.elapsed() < stt::LIMIT + Duration::from_secs(5));
        }
        // Too long a voice message: not downloaded.
        let (msg, r) = handled(&app, &tg, update(9, json!({ "voice": { "file_id": "v", "duration": 181 } }))).await;
        assert!(msg.is_none() && r == ["File non scaricato: vocale oltre 3 minuti. Rimandalo."], "{r:?}");
    }

    /// A message from Telegram for the main Bot, and the Bot's answer to it with `answer`.
    fn answered(app: &App, answer: &str) -> (Message, Message) {
        let b = app.db.bots().into_iter().find(|b| b.primary).unwrap();
        let id = app.db.last_id() + 1000;
        app.db.tg_store(&[(id, "{}".into())], id + 1).unwrap();
        let asked = app.db.tg_deliver(id, Some((&b.id, "[da Telegram] manda")), &[]).unwrap().unwrap();
        (asked, app.db.add_message(&b.id, "bot", answer, None, false, None))
    }

    /// Queues the answer as send_loop does and sends it; the states of its rows, in order.
    async fn send_answer(app: &App, tg: &Tg, asked: &Message, answer: &Message) -> Vec<String> {
        let (text, buttons, files) = outgoing(app, answer, Some(asked)).unwrap();
        app.db.tg_queue(answer.id, &html::split(&text), buttons.map(|b| b.to_string()).as_deref(), &files);
        send_queued(app, tg).await;
        let c = rusqlite::Connection::open(app.cfg.data_dir.join("app.sqlite")).unwrap();
        let mut q = c.prepare("SELECT state FROM telegram_out WHERE source = ? ORDER BY part").unwrap();
        q.query_map([answer.id], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
    }

    /// (method, body) of each request.
    fn sent(seen: &Seen) -> Vec<(String, String)> {
        seen.lock().unwrap().drain(..).map(|(p, b)| (p.rsplit('/').next().unwrap().to_string(), String::from_utf8_lossy(&b).into_owned())).collect()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_answer_sends_the_files_it_names() {
        let app = app("send");
        app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let ws = app.cfg.workspace.join(OUTBOX);
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("a.png"), "PNGDATA").unwrap();
        std::fs::write(ws.join("r b.pdf"), "PDFDATA").unwrap();
        let (tg, seen) = fake(|_, _| ok(json!({}))).await;
        let (asked, answer) = answered(&app, &format!("Ecco\nSend file: {}\n  Send file: {}\nfine", ws.join("a.png").display(), ws.join("r b.pdf").display()));
        assert_eq!(send_answer(&app, &tg, &asked, &answer).await, ["sent", "sent", "sent"]);
        let s = sent(&seen);
        assert_eq!(s.iter().map(|s| s.0.as_str()).collect::<Vec<_>>(), ["sendMessage", "sendPhoto", "sendDocument"]);
        assert!(s[0].1.contains("Ecco\\nfine") && !s[0].1.contains("Send file"), "{}", s[0].1);
        assert!(s[1].1.contains("name=\"photo\"; filename=\"a.png\"") && s[1].1.contains("PNGDATA") && s[1].1.contains("name=\"chat_id\"\r\n\r\n42"));
        assert!(s[2].1.contains("name=\"document\"; filename=\"r_b.pdf\"") && s[2].1.contains("PDFDATA"));
        // Only files: no text part. Over 5: a note.
        let many: Vec<String> = (0..7).map(|_| format!("Send file: {}", ws.join("a.png").display())).collect();
        let (asked, answer) = answered(&app, &many.join("\n"));
        assert_eq!(send_answer(&app, &tg, &asked, &answer).await.len(), 6);
        let s = sent(&seen);
        assert!(s[0].0 == "sendMessage" && s[0].1.contains("2 file non inviati"), "{s:?}");
        let (asked, answer) = answered(&app, &format!("Send file: {}", ws.join("a.png").display()));
        assert_eq!(send_answer(&app, &tg, &asked, &answer).await, ["sent"]);
        // Not an answer to Telegram: the line stays text, nothing is sent.
        let b = app.db.bots()[0].clone();
        let web = app.db.add_message(&b.id, "user", "dal web", None, false, None);
        assert!(outgoing(&app, &answer, Some(&web)).is_none());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn files_out_of_bounds_are_not_sent() {
        use std::os::unix::fs::symlink;
        let app = app("bounds");
        let b = app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let other = app.db.create_bot("Other", "#000", "circle", "nope", None, false);
        let (ws, data) = (app.cfg.workspace.clone(), app.cfg.data_dir.clone());
        let out = ws.join(OUTBOX);
        let outside = std::env::temp_dir().join(format!("sb-tg-outside-{}", std::process::id()));
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(out.join("sub")).unwrap();
        std::fs::write(outside.join("secret.txt"), "x").unwrap();
        std::fs::write(ws.join("ok.txt"), "x").unwrap();
        std::fs::write(data.join("notes.txt"), "x").unwrap();
        for n in ["ok.txt", "sub/ok2.txt", ".env", ".env.local", "copy.sqlite-wal", "app.db", "cert.pem", "vapid.key", "id_ed25519", "authorized_keys"] {
            std::fs::write(out.join(n), "x").unwrap();
        }
        std::fs::File::create(out.join("huge.bin")).unwrap().set_len(MAX_OUT + 1).unwrap();
        symlink(out.join("ok.txt"), out.join("link.txt")).unwrap();
        symlink(&outside, out.join("away")).unwrap();
        std::fs::hard_link(data.join("app.sqlite"), out.join("alias.txt")).unwrap();
        let fifo = std::ffi::CString::new(out.join("fifo.txt").to_str().unwrap()).unwrap();
        // SAFETY: a valid NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        let att = app.bot_dir(&b.id).join("attachments/tg-1");
        std::fs::create_dir_all(&att).unwrap();
        std::fs::write(att.join("in.txt"), "x").unwrap();
        // Another Bot's attachments made a link to DATA_DIR: not a way in.
        std::fs::create_dir_all(app.bot_dir(&other.id)).unwrap();
        symlink(&data, app.bot_dir(&other.id).join("attachments")).unwrap();
        let (tg, seen) = fake(|_, _| ok(json!({}))).await;
        let mut bad = vec![
            outside.join("secret.txt"),
            ws.join("ok.txt"),
            data.join("notes.txt"),
            data.join("app.sqlite"),
            out.join("away/secret.txt"),
            out.join("link.txt"),
            out.join("alias.txt"),
            out.join("fifo.txt"),
            out.join("huge.bin"),
            out.join("missing.txt"),
            out.join("sub/../ok.txt"),
            att.join("../../../../notes.txt"),
        ];
        bad.extend(["vapid.key", ".env", ".env.local", "copy.sqlite-wal", "app.db", "cert.pem", "id_ed25519", "authorized_keys"].map(|n| out.join(n)));
        for p in &bad {
            let (asked, answer) = answered(&app, &format!("Send file: {}", p.display()));
            let started = std::time::Instant::now();
            assert_eq!(send_answer(&app, &tg, &asked, &answer).await, ["failed"], "{}", p.display());
            assert!(started.elapsed() < Duration::from_secs(2), "a FIFO never blocks");
            send_queued(&app, &tg).await; // the notice
            let s = sent(&seen);
            let name = p.file_name().unwrap().to_string_lossy().replace(' ', "_");
            assert!(s.len() == 1 && s[0].0 == "sendMessage" && s[0].1.contains(&format!("File non inviato (non consentito o non trovato): {name}")), "{s:?}");
            assert!(!s[0].1.contains(&*outside.to_string_lossy()) && !s[0].1.contains(&*ws.to_string_lossy()), "never the path");
        }
        // As the Bot with the linked attachments: refused too.
        let p = app.bot_dir(&other.id).join("attachments/notes.txt");
        assert!(allowed(&app, &other.id, p.to_str().unwrap()).is_none());
        for p in [out.join("ok.txt"), out.join("sub/ok2.txt"), att.join("in.txt")] {
            let (asked, answer) = answered(&app, &format!("Send file: {}", p.display()));
            assert_eq!(send_answer(&app, &tg, &asked, &answer).await, ["sent"], "{}", p.display());
        }
        std::fs::remove_dir_all(&outside).unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_path_on_the_server_stays_out_of_telegram() {
        let app = app("paths");
        app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let ws = app.cfg.workspace.join(OUTBOX);
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("a.png"), "PNGDATA").unwrap();
        let (tg, seen) = fake(|_, _| ok(json!({}))).await;
        // The file still goes, and the message keeps its line for the chat and the deliveries.
        let (asked, answer) = answered(&app, &format!("Ecco\nFile path: /srv/x/r.pdf\n  Send file: {}\nfine", ws.join("a.png").display()));
        assert_eq!(send_answer(&app, &tg, &asked, &answer).await, ["sent", "sent"]);
        let s = sent(&seen);
        assert!(s[0].1.contains("Ecco\\nfine\\n\\nIn SuperBot: r.pdf") && !s[0].1.contains("/srv/x"), "{}", s[0].1);
        assert!(s[1].0 == "sendPhoto" && s[1].1.contains("PNGDATA"));
        assert!(answer.text.contains("File path: /srv/x/r.pdf"));
        // Nothing else in the answer: the names, not silence.
        // A page (frontend/pages.rs): its name, not its address.
        let (asked, answer) = answered(&app, "Ecco\nFile path: /pages/12/Prezzi più bassi.html");
        let said = outgoing(&app, &answer, Some(&asked)).unwrap().0;
        assert!(said.ends_with("In SuperBot: Prezzi più bassi.html") && !said.contains("/pages"), "{said}");
        let (asked, answer) = answered(&app, "File path: /srv/x/r <1>.pdf\nFile path: /srv/x/b.md");
        assert_eq!(outgoing(&app, &answer, Some(&asked)).unwrap().0, "In SuperBot: r &lt;1&gt;.pdf, b.md");
        // With other text the name stays too, but not of a file that is sent: another one called the same is told.
        let (asked, answer) = answered(&app, &format!("Ecco\nFile path: /srv/x/a.png\nFile path: {0}\nSend file: {0}", ws.join("a.png").display()));
        let (text, _, files) = outgoing(&app, &answer, Some(&asked)).unwrap();
        assert_eq!((text.as_str(), files.len()), ("Ecco\n\nIn SuperBot: a.png", 1));
        // However the line is written, also as an example.
        for line in ["- File path: /srv/x/r.pdf", "1. File path: /srv/x/r.pdf", "**File path:** `/srv/x/r.pdf`", "`File path: /srv/x/r.pdf`", "> File path: /srv/x/r.pdf", "    File path: /srv/x/r.pdf", "```\nFile path: /srv/x/r.pdf\n```", "File path: /srv/x/r.pdf\r"] {
            let (kept, names) = without_paths(line);
            assert!(!kept.contains("File path") && !kept.contains("/srv") && names.iter().all(|n| n.ends_with("/r.pdf")) && names.len() == 1, "{line:?}: {kept:?} {names:?}");
        }
        // As it leaves: nothing of the path, the name instead.
        for line in ["- [ ] File path: /srv/x/r.pdf", "- [x] File path: /srv/x/r.pdf", "File path:\u{a0}/srv/x/r.pdf", "**File path**: /srv/x/r.pdf", "| File path: | /srv/x/r.pdf |"] {
            let (asked, answer) = answered(&app, line);
            send_answer(&app, &tg, &asked, &answer).await;
            let s = sent(&seen);
            assert!(s.len() == 1 && s[0].1.contains("\"In SuperBot: r.pdf\"") && !s[0].1.contains("/srv"), "{line:?}: {s:?}");
        }
        // A line taken out never makes a file of an example.
        let (asked, answer) = answered(&app, &format!("```File path: /srv/x/r.pdf\nSend file: {}\n```", ws.join("a.png").display()));
        assert_eq!(send_answer(&app, &tg, &asked, &answer).await, ["sent"]);
        assert_eq!(sent(&seen)[0].0, "sendMessage");
        // Cards: the text, the buttons and /approvazioni; the choices keep their numbers.
        let (asked, mut card) = answered(&app, "");
        card.question = Some(json!({ "title": "Which?\nFile path: /srv/x/t.pdf", "options": ["File path: /srv/x/r.pdf", "None"] }));
        let (text, buttons, _) = outgoing(&app, &card, Some(&asked)).unwrap();
        assert!(text.starts_with("Which?\nt.pdf\n1. r.pdf\n2. None\n"), "{text}");
        let rows = buttons.unwrap();
        assert_eq!(rows["inline_keyboard"][0][0], json!({ "text": "1. r.pdf", "callback_data": format!("answer:{}:0", card.id) }));
        assert_eq!(rows["inline_keyboard"][1][0]["callback_data"], format!("answer:{}:1", card.id));
        // No path of the server's.
        let other = "File path: below\nthe File path: /c";
        assert_eq!(without_paths(other), (other.into(), vec![]));
        // A long answer: in none of its parts.
        let (asked, answer) = answered(&app, &format!("{}\nFile path: /srv/x/r.pdf\n{}", "parola ".repeat(580), "parola ".repeat(580)));
        assert!(send_answer(&app, &tg, &asked, &answer).await.len() > 1);
        let s = sent(&seen);
        assert!(s.iter().all(|s| !s.1.contains("/srv") && !s.1.contains("File path")) && s.last().unwrap().1.contains("In SuperBot: r.pdf"), "{s:?}");
    }

    #[test]
    fn send_file_lines_in_examples_stay_text() {
        let text = "Ecco:\n```\nSend file: /a\n```\n> Send file: /b\n    Send file: /c\n~~~md\nSend file: /d\n~~~\n  Send file: /e\nSend file: relative\n`Send file: /f`";
        let (kept, files) = files_to_send(text);
        assert_eq!(files, ["/e"]);
        assert_eq!(kept, text.replace("\n  Send file: /e", ""));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_download_never_writes_through_what_was_planted() {
        use std::os::unix::fs::symlink;
        let app = app("planted");
        let b = app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let outside = std::env::temp_dir().join(format!("sb-tg-planted-{}", std::process::id()));
        std::fs::create_dir_all(&outside).unwrap();
        for n in ["victim", "target"] {
            std::fs::write(outside.join(n), "old").unwrap();
        }
        let dir = app.bot_dir(&b.id).join("attachments/tg-7");
        std::fs::create_dir_all(&dir).unwrap();
        // A hard link and a FIFO under the old download name, and a link at the final name.
        std::fs::hard_link(outside.join("victim"), dir.join(".part")).unwrap();
        let fifo = std::ffi::CString::new(dir.join(".part-x").to_str().unwrap()).unwrap();
        // SAFETY: a valid NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        symlink(outside.join("target"), dir.join("a.txt")).unwrap();
        let (tg, _) = files(b"new".to_vec(), 3).await;
        let doc = json!({ "file_id": "f", "file_name": "a.txt", "file_size": 3 });
        let (msg, _) = handled(&app, &tg, update(7, json!({ "document": doc }))).await;
        assert!(msg.unwrap().text.contains("File path: "));
        assert_eq!(std::fs::read(dir.join("a.txt")).unwrap(), b"new");
        assert!(!std::fs::symlink_metadata(dir.join("a.txt")).unwrap().file_type().is_symlink());
        assert_eq!(saved(&app, &b.id), [("tg-7".into(), 0o700), ("tg-7/a.txt".into(), 0o600)]);
        for n in ["victim", "target"] {
            assert_eq!(std::fs::read(outside.join(n)).unwrap(), b"old", "{n}");
        }
        // attachments, or bots, made a link: no download at all.
        let other = app.db.create_bot("Ann", "#000", "circle", "nope", None, false);
        std::fs::create_dir_all(app.bot_dir(&other.id)).unwrap();
        symlink(&outside, app.bot_dir(&other.id).join("attachments")).unwrap();
        let (msg, r) = handled(&app, &tg, update(8, json!({ "caption": "/ann leggi", "document": doc }))).await;
        assert!(msg.as_ref().is_some_and(|m| m.text.contains("(non scaricato: cartella degli allegati non disponibile)")), "{r:?} {msg:?}");
        assert!(!outside.join("tg-8").exists());
        std::fs::remove_dir_all(&outside).unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_refused_photo_goes_once_as_a_document_and_an_unsure_one_never_again() {
        let app = app("photo-out");
        app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let ws = app.cfg.workspace.join(OUTBOX);
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("p.png"), "PNG").unwrap();
        std::fs::File::create(ws.join("big.png")).unwrap().set_len(PHOTO_MAX + 1).unwrap();
        let (tg, seen) = fake(|p, _| if p.ends_with("/sendPhoto") { (400, br#"{"ok":false,"description":"Bad Request: IMAGE_PROCESS_FAILED"}"#.to_vec()) } else { ok(json!({})) }).await;
        let (asked, answer) = answered(&app, &format!("Send file: {}", ws.join("p.png").display()));
        assert_eq!(send_answer(&app, &tg, &asked, &answer).await, ["sent"]);
        assert_eq!(sent(&seen).into_iter().map(|s| s.0).collect::<Vec<_>>(), ["sendPhoto", "sendDocument"]);
        let (asked, answer) = answered(&app, &format!("Send file: {}", ws.join("big.png").display()));
        assert_eq!(send_answer(&app, &tg, &asked, &answer).await, ["sent"]);
        assert_eq!(sent(&seen).into_iter().map(|s| s.0).collect::<Vec<_>>(), ["sendDocument"], "over 10 MB: a document");
        // No clear answer: uncertain, never again, not even as a document or after a restart.
        let (tg, seen) = fake(|_, _| (502, vec![])).await;
        let (asked, answer) = answered(&app, &format!("Send file: {}", ws.join("p.png").display()));
        assert_eq!(send_answer(&app, &tg, &asked, &answer).await, ["uncertain"]);
        assert_eq!(sent(&seen).into_iter().map(|s| s.0).collect::<Vec<_>>(), ["sendPhoto"]);
        app.db.tg_unsure(&[]);
        assert!(app.db.tg_next().is_none());
    }

    #[test]
    fn old_telegram_folders_go_and_nothing_else() {
        use std::os::unix::fs::symlink;
        let dir = std::env::temp_dir().join(format!("sb-tg-sweep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let att = dir.join("data/bots/b1/attachments");
        let outside = dir.join("outside");
        for d in ["tg-1", "tg-2", "tg-3", "0123abcd", "tg-x"] {
            std::fs::create_dir_all(att.join(d)).unwrap();
            std::fs::write(att.join(d).join("f"), "x").unwrap();
        }
        std::fs::create_dir_all(outside.join("tg-9")).unwrap();
        std::fs::write(outside.join("keep"), "x").unwrap();
        std::fs::write(att.join("tg-2/.part"), "x").unwrap();
        std::fs::write(att.join("tg-2/.part-ab12"), "x").unwrap();
        std::fs::write(att.join("tg-3/.part"), "x").unwrap();
        symlink(&outside, att.join("tg-4")).unwrap();
        symlink(&outside, att.join("tg-1/link")).unwrap();
        std::fs::create_dir_all(dir.join("data/bots/b2")).unwrap();
        symlink(&outside, dir.join("data/bots/b2/attachments")).unwrap();
        let ago = |days: u64| std::time::SystemTime::now() - DAY * days as u32;
        let touch = |p: &std::path::Path, t| std::fs::File::open(p).unwrap().set_modified(t).unwrap();
        for p in ["tg-1", "0123abcd", "tg-x"] {
            touch(&att.join(p), ago(31));
        }
        touch(&att.join("tg-2/.part"), ago(2));
        touch(&att.join("tg-2/.part-ab12"), ago(2));
        touch(&outside, ago(40));
        touch(&outside.join("tg-9"), ago(40));
        assert_eq!(sweep(&dir.join("data"), std::time::SystemTime::now()), 1);
        let mut left: Vec<String> = std::fs::read_dir(&att).unwrap().map(|d| d.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["0123abcd", "tg-2", "tg-3", "tg-4", "tg-x"]);
        assert!(!att.join("tg-2/.part").exists() && !att.join("tg-2/.part-ab12").exists() && att.join("tg-3/.part").exists() && att.join("tg-2/f").exists());
        assert!(outside.join("keep").exists() && outside.join("tg-9").exists(), "links not followed");
        // DATA_DIR/bots itself a link: nothing at all.
        let far = dir.join("far/b9/attachments/tg-5");
        std::fs::create_dir_all(&far).unwrap();
        touch(&far, ago(40));
        std::fs::create_dir_all(dir.join("data2")).unwrap();
        symlink(dir.join("far"), dir.join("data2/bots")).unwrap();
        assert_eq!(sweep(&dir.join("data2"), std::time::SystemTime::now()), 0);
        assert!(far.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_file_sent_while_an_approval_waits_does_not_decide_it() {
        let app = app("approval-file");
        let b = app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let q = json!({ "title": "Deploy?", "options": ["Approve", "Deny"], "approval": true, "expiresAt": now() + 600_000 });
        let card = app.db.add_message(&b.id, "bot", "", Some(&q), false, None);
        let (tg, _) = files(b"x".to_vec(), 1).await;
        let (msg, _) = handled(&app, &tg, update(3, json!({ "caption": "Approve", "document": { "file_id": "f", "file_name": "a.txt" } }))).await;
        assert!(msg.unwrap().text.starts_with(&format!("{PREFIX}Approve\nAttachment: a.txt")));
        assert!(app.db.open_cards(&b.id, now()).iter().any(|c| c["id"] == json!(card.id) && c["picked"].is_null()), "still open");
    }

    /// What arrives for a reply to the Telegram message `to`.
    fn reply(id: i64, to: i64, text: &str) -> Value {
        update(id, json!({ "text": text, "reply_to_message": { "message_id": to } }))
    }

    /// Queues a Bot's bubble and marks its parts as sent, as Telegram's message `mid`.
    fn delivered(app: &App, m: &Message, mid: i64) {
        app.db.tg_queue(m.id, &["x".into()], None, &[]);
        let (id, ..) = app.db.tg_next().unwrap();
        app.db.tg_sent(id, mid);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_choice_card_is_answered_by_a_button_once() {
        let app = app("choice");
        let b = app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let (asked, _) = answered(&app, "hi");
        let q = json!({ "title": "Which?", "options": ["A", "B"] });
        let older = app.db.add_message(&b.id, "bot", "", Some(&q), false, None);
        let card = app.db.add_bubble(&b.id, Some(asked.id), "", Some(&q), false).unwrap();
        let (text, buttons, _) = outgoing(&app, &card, Some(&asked)).unwrap();
        assert!(text.contains("1. A") && !text.contains("Answer in the app"), "{text}");
        assert_eq!(buttons.unwrap()["inline_keyboard"][1][0]["callback_data"], format!("answer:{}:1", card.id));
        let tg = Tg { token: String::new(), chat: 42, base: String::new(), stt: None };
        let press = |update: i64, from: i64| {
            app.db.tg_store(&[(update, "{}".into())], update + 1).unwrap();
            answer_button(&app, &tg, update, &json!({ "from": { "id": from }, "message": { "chat": { "id": 42 } }, "data": format!("answer:{}:1", card.id) }))
        };
        assert!(press(5000, 7).is_none(), "only the user");
        assert_eq!(press(5001, 42).unwrap(), "Done");
        let answer = app.db.message(app.db.last_id()).unwrap();
        let answer = (answer.id.saturating_sub(3)..=answer.id).rev().filter_map(|i| app.db.message(i)).find(|m| m.role == "user").unwrap();
        assert_eq!((answer.text.as_str(), answer.reply_to, answer.thread), ("B", Some(card.id), card.thread));
        assert!(app.db.came_from_telegram(answer.id), "what the Bot says next goes back to Telegram");
        assert!(app.db.open_cards(&b.id, now()).iter().any(|c| c["id"] == json!(older.id) && c["picked"].is_null()), "the other card stays open");
        assert_eq!(press(5002, 42).unwrap(), "This card was already answered");
        assert_eq!(app.db.bots().len(), 1);
    }

    #[test]
    fn screen_and_key_cards_stay_in_the_app() {
        let app = app("handoff-card");
        let b = app.db.create_bot("Main", "#000", "circle", "pi", None, true);
        let (asked, _) = answered(&app, "hi");
        for q in [json!({ "title": "Log in", "options": ["Done"], "handoff": true }), json!({ "title": "Key", "options": ["Saved"], "handoff": true, "secret": "K" })] {
            let card = app.db.add_bubble(&b.id, Some(asked.id), "", Some(&q), false).unwrap();
            let (text, buttons, _) = outgoing(&app, &card, Some(&asked)).unwrap();
            assert!(buttons.is_none() && text.contains("(Answer in the app.)"), "{text}");
            app.db.tg_store(&[(6000 + card.id, "{}".into())], 6001 + card.id).unwrap();
            let tg = Tg { token: String::new(), chat: 42, base: String::new(), stt: None };
            let press = json!({ "from": { "id": 42 }, "message": { "chat": { "id": 42 } }, "data": format!("answer:{}:0", card.id) });
            assert_eq!(answer_button(&app, &tg, 6000 + card.id, &press).unwrap(), "Answer in the app");
            delivered(&app, &card, 900 + card.id);
            let (deliver, said) = route(&app, &json!({ "text": "sk-123", "reply_to_message": { "message_id": 900 + card.id } }), false);
            assert!(deliver.is_none() && matches!(said, Some(Reply::Plain(_))), "a key typed there reaches no Bot");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_reply_goes_to_the_bot_that_wrote_in_its_thread() {
        let app = app("reply-to");
        let main = app.db.create_bot("Main", "#000", "circle", "nope", None, true);
        let other = app.db.create_bot("Other", "#000", "circle", "nope", None, false);
        let q = json!({ "title": "Which?", "options": ["A", "B"] });
        let card = app.db.add_message(&other.id, "bot", "", Some(&q), false, None);
        delivered(&app, &card, 77);
        let tg = Tg { token: String::new(), chat: 42, base: String::new(), stt: None };
        let (msg, _) = handled(&app, &tg, reply(1, 77, "neither, do C")).await;
        let msg = msg.unwrap();
        assert_eq!((msg.bot_id.as_str(), msg.reply_to, msg.thread), (other.id.as_str(), Some(card.id), card.thread));
        assert!(msg.text.ends_with("neither, do C") && app.db.came_from_telegram(msg.id));
        assert!(!app.db.open_cards(&other.id, now()).iter().any(|c| c["id"] == json!(card.id) && c["picked"].is_null() && c["closedAt"].is_null()), "closed");
        let (msg, _) = handled(&app, &tg, reply(2, 12345, "hello")).await;
        let msg = msg.unwrap();
        assert_eq!((msg.bot_id.as_str(), msg.reply_to, msg.thread), (main.id.as_str(), None, msg.id), "a reply to anything else is as before");
        let (msg, _) = handled(&app, &tg, reply(3, 77, "/main you decide")).await;
        let msg = msg.unwrap();
        assert_eq!((msg.bot_id.as_str(), msg.reply_to), (main.id.as_str(), None), "a name wins");
        // Another bot's token: Telegram's ids start again, and the newest is the one on the user's screen.
        let newer = app.db.add_message(&main.id, "bot", "hi", None, false, None);
        delivered(&app, &newer, 77);
        let (msg, _) = handled(&app, &tg, reply(4, 77, "hello")).await;
        assert_eq!(msg.unwrap().reply_to, Some(newer.id));
    }
}
