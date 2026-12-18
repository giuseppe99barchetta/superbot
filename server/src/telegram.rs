//! Telegram: the user's private chat with a Telegram bot, as another way into SuperBot.
//! On only when TELEGRAM_ENV_FILE names a file with TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.
//! The token stays in this process: never in the environment, which harnesses inherit, nor in
//! arguments. Talks through the system `curl` with long polling: no listening port, no webhook.

use crate::db::{now, Message};
use crate::runner::App;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::sync::Notify;

/// Marks a message that came from Telegram. Answers to it, and to what it led to, go back there.
pub const PREFIX: &str = "[da Telegram] ";
/// Telegram's limit, in UTF-16 units.
const MAX_LEN: usize = 4096;
/// How long answers to a message from Telegram still go there.
const FOLLOW_MS: i64 = 24 * 3_600_000;
const HELP: &str = "Write a message for the main Bot, or /name text for another Bot. /bots lists them.";

#[derive(Clone)]
struct Tg {
    token: String,
    chat: i64,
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
    /// No clear answer: it may have arrived.
    Unsure(String),
}

/// Text and, on its last part, buttons.
type Out = (String, Option<Value>);

fn log(what: &str) {
    eprintln!("telegram: {what}");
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
        let tg = Tg { token, chat };
        let wake = Arc::new(Notify::new());
        tokio::spawn(send_loop(app.clone(), tg.clone(), wake.clone()));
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
    let data = body.to_string().replace('\\', "\\\\").replace('"', "\\\"");
    let config = format!(
        "url = \"https://api.telegram.org/bot{}/{method}\"\nheader = \"Content-Type: application/json\"\ndata-binary = \"{data}\"\nsilent\nmax-time = {max_time}\nwrite-out = \"\\n%{{http_code}}\"\n",
        tg.token
    );
    let mut child = tokio::process::Command::new("curl")
        .args(["-q", "-K", "-"]) // -q first: no ~/.curlrc, which could trace the token
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| Fail::NotSent(format!("can't run curl: {}", e.kind())))?;
    let mut stdin = child.stdin.take().unwrap();
    let _ = stdin.write_all(config.as_bytes()).await;
    drop(stdin);
    let out = child.wait_with_output().await.map_err(|e| Fail::Unsure(e.kind().to_string()))?;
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
            Ok(u) => u,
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
    };
    tokio::time::sleep(Duration::from_secs(secs)).await;
}

/// Is it from the user, in their private chat? Forwards, edits, and other kinds are not.
fn mine(tg: &Tg, m: &Value) -> bool {
    m["chat"]["type"] == json!("private")
        && m["chat"]["id"].as_i64() == Some(tg.chat)
        && m["from"]["id"].as_i64() == Some(tg.chat)
        && m["text"].is_string()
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
        let note = answer_button(app, tg, q);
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
    let (deliver, reply) = if mine(tg, m) && m["message_id"].as_i64().unwrap_or(0) > bridge_mid { route(app, m) } else { (None, None) };
    if deliver.is_none() && reply.is_none() && !mine(tg, m) {
        log("ignored an update from another chat or of another kind");
    }
    let text = deliver.as_ref().map(|(bot, t)| (bot.as_str(), format!("{PREFIX}{t}")));
    let replies: Vec<_> = reply.into_iter().map(|r| (split(&r), None)).collect();
    if let Some(Some(msg)) = app.db.tg_deliver(update, text.as_ref().map(|(b, t)| (*b, t.as_str())), &replies) {
        app.push_message(&msg);
        app.enqueue(msg);
    }
}

/// Where a message goes: (Bot, text), or a reply for the user.
fn route(app: &App, m: &Value) -> (Option<(String, String)>, Option<String>) {
    let text = m["text"].as_str().unwrap_or("").trim();
    let bots = app.db.bots();
    let (bot, text) = match text.strip_prefix('/') {
        None => match bots.iter().find(|b| b.primary) {
            Some(b) => (b, text),
            None => return (None, None),
        },
        Some(cmd) => {
            let (cmd, rest) = cmd.split_once(char::is_whitespace).unwrap_or((cmd, ""));
            let cmd = slug(cmd.split('@').next().unwrap_or(""));
            let found: Vec<_> = bots.iter().filter(|b| slug(&b.name) == cmd).collect();
            match (cmd.as_str(), found.as_slice(), rest.trim()) {
                ("start" | "help", _, _) => return (None, Some(HELP.into())),
                ("bots", _, _) => {
                    let line = |b: &crate::db::Bot| format!("/{}{}", slug(&b.name), if app.bot_view(b)["active"] != json!(0) { " (working)" } else { "" });
                    return (None, Some(bots.iter().map(line).collect::<Vec<_>>().join("\n")));
                }
                (_, [b], rest) if !rest.is_empty() => (*b, rest),
                (_, [_], _) => return (None, Some(format!("Write the message after the name: /{cmd} text"))),
                _ => return (None, Some("No Bot by that name. /bots lists them.".into())),
            }
        }
    };
    ((!text.is_empty()).then(|| (bot.id.clone(), text.to_string())), None)
}

/// A button on an approval card: answers it. None if the press isn't the user's.
fn answer_button(app: &Arc<App>, tg: &Tg, q: &Value) -> Option<String> {
    if q["from"]["id"].as_i64() != Some(tg.chat) || q["message"]["chat"]["id"].as_i64() != Some(tg.chat) {
        return None;
    }
    let data = q["data"].as_str().unwrap_or("");
    let picked = data.strip_prefix("approval:").and_then(|d| d.split_once(':')).and_then(|(m, o)| Some((m.parse::<i64>().ok()?, o.parse::<u64>().ok()?)));
    Some(match picked.and_then(|(mid, opt)| Some((app.db.message(mid)?, opt))) {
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
    let unsure = app.db.tg_unsure();
    if unsure > 0 {
        log(&format!("{unsure} parts were being sent at the last stop; they may not have arrived: check by hand (telegram_out, state 'uncertain')"));
    }
    let mut cursor = app.db.kv("tg_cursor").unwrap_or_default(); // set before the loops start
    let mut events = app.tx.subscribe();
    loop {
        for (m, request) in app.db.bubbles_after(cursor) {
            cursor = m.id;
            match outgoing(&app, &m, request.as_ref()) {
                Some((text, buttons)) => app.db.tg_queue(m.id, &split(&text), buttons.map(|b| b.to_string()).as_deref()),
                None => app.db.set_kv("tg_cursor", cursor),
            }
        }
        while let Some((id, text, markup)) = app.db.tg_next() {
            send(&app, &tg, id, text, markup).await;
        }
        tokio::select! {
            _ = wake.notified() => {}
            _ = events.recv() => {}
            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
        }
    }
}

/// What goes to Telegram for a Bot bubble: answers to a request from Telegram, up to a day
/// later, and every approval card, with buttons.
fn outgoing(app: &App, m: &Message, request: Option<&Message>) -> Option<Out> {
    let q = m.question.as_ref();
    let approval = q.is_some_and(|q| q["approval"] == json!(true) && q["picked"].is_null());
    let from_tg = request.is_some_and(|r| r.role == "user" && now() - r.created_at < FOLLOW_MS && app.db.came_from_telegram(r.id));
    if !approval && !from_tg {
        return None;
    }
    let bot = app.db.bot(&m.bot_id)?;
    let label = if bot.primary { String::new() } else { format!("[{}] ", bot.name) };
    let card = q.map(|q| {
        let title = q["title"].as_str().unwrap_or("");
        if approval {
            format!("Approval needed: {title}")
        } else {
            let options = q["options"].as_array().into_iter().flatten().enumerate();
            let options: Vec<String> = options.map(|(i, o)| format!("{}. {}", i + 1, o.as_str().unwrap_or(""))).collect();
            format!("{title}\n{}\n(Answer in the app.)", options.join("\n"))
        }
    });
    let text = [m.text.trim(), card.as_deref().unwrap_or("").trim()].iter().filter(|t| !t.is_empty()).copied().collect::<Vec<_>>().join("\n\n");
    let buttons = approval.then(|| {
        let b = |i: usize, t: &str| json!({ "text": t, "callback_data": format!("approval:{}:{i}", m.id) });
        json!({ "inline_keyboard": [[b(0, "Approve"), b(1, "Deny")]] })
    });
    Some((label + &text, buttons))
}

/// Sends one part. Tries again only when it surely didn't arrive; when unsure, marks it for a check by hand.
async fn send(app: &App, tg: &Tg, id: i64, text: String, markup: Option<String>) {
    let mut body = json!({ "chat_id": tg.chat, "text": text });
    if let Some(m) = markup.and_then(|m| serde_json::from_str::<Value>(&m).ok()) {
        body["reply_markup"] = m;
    }
    app.db.tg_set(id, "sending");
    let f = match call(tg, "sendMessage", &body, 30).await {
        Ok(_) => return app.db.tg_set(id, "sent"),
        Err(f) => f,
    };
    app.db.tg_set(id, match f {
        Fail::Refused(_) => "failed",
        Fail::Unsure(_) => "uncertain",
        _ => "pending",
    });
    if matches!(f, Fail::Unsure(_)) {
        log(&format!("sendMessage: part {id} may not have arrived; not sent again, check by hand"));
    }
    pause(app, &f, "sendMessage").await;
}

/// Cuts at MAX_LEN UTF-16 units, at the end of a line or word when there is one in the second half.
pub fn split(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    loop {
        let (mut units, mut end) = (0, rest.len());
        for (i, c) in rest.char_indices() {
            if units + c.len_utf16() > MAX_LEN {
                end = i;
                break;
            }
            units += c.len_utf16();
        }
        if end == rest.len() {
            break;
        }
        let half = rest[..end].char_indices().nth(rest[..end].chars().count() / 2).map_or(0, |(i, _)| i);
        let cut = rest[half..end].rfind(['\n', ' ']).map_or(end, |i| half + i + 1);
        out.push(rest[..cut].to_string());
        rest = &rest[cut..];
    }
    out.push(rest.to_string());
    out.into_iter().filter(|t| !t.trim().is_empty()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_fit_and_keep_everything() {
        let units = |s: &str| s.encode_utf16().count();
        assert_eq!(split("hello"), ["hello"]);
        assert!(split("  ").is_empty());
        let text: String = "x".repeat(10_000);
        let parts = split(&text);
        assert_eq!(parts.iter().map(|p| units(p)).collect::<Vec<_>>(), [4096, 4096, 1808]);
        // Emoji take two units: never cut in half, never over the limit.
        let text = "😀".repeat(3000);
        let parts = split(&text);
        assert!(parts.iter().all(|p| units(p) <= MAX_LEN));
        assert_eq!(parts.concat(), text);
        // At a word end when there is one.
        let text = format!("{} {}", "a".repeat(3000), "b".repeat(3000));
        assert_eq!(split(&text), [format!("{} ", "a".repeat(3000)), "b".repeat(3000)]);
    }

    #[test]
    fn only_the_users_private_texts() {
        let tg = Tg { token: String::new(), chat: 42 };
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
    }
}
