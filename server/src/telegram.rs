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
use tokio::sync::mpsc;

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
    Other(String),
}

/// Something to send: text and, on its last part, buttons.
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
    let tg = Tg { token, chat };
    let (out, rx) = mpsc::unbounded_channel();
    tokio::spawn(send_loop(app.clone(), tg.clone(), rx));
    tokio::spawn(poll_loop(app, tg, out));
    println!("Telegram: on.");
}

/// One Bot API call through curl. The config, token included, goes on stdin.
async fn call(tg: &Tg, method: &str, body: &Value, max_time: u64) -> Result<Value, Fail> {
    let data = body.to_string().replace('\\', "\\\\").replace('"', "\\\"");
    let config = format!(
        "url = \"https://api.telegram.org/bot{}/{method}\"\nheader = \"Content-Type: application/json\"\ndata-binary = \"{data}\"\nsilent\nmax-time = {max_time}\nwrite-out = \"\\n%{{http_code}}\"\n",
        tg.token
    );
    let mut child = tokio::process::Command::new("curl")
        .args(["-K", "-"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| Fail::Other(format!("can't run curl: {}", e.kind())))?;
    let mut stdin = child.stdin.take().unwrap();
    let _ = stdin.write_all(config.as_bytes()).await;
    drop(stdin);
    let out = child.wait_with_output().await.map_err(|e| Fail::Other(e.kind().to_string()))?;
    let out = String::from_utf8_lossy(&out.stdout);
    let (body, code) = out.rsplit_once('\n').unwrap_or(("", &out));
    let code: u16 = code.trim().parse().unwrap_or(0);
    let v: Value = serde_json::from_str(body).unwrap_or_default();
    match code {
        200 if v["ok"] == json!(true) => Ok(v["result"].clone()),
        429 => Err(Fail::Wait(v["parameters"]["retry_after"].as_u64().unwrap_or(10))),
        401 | 403 | 404 => Err(Fail::Denied),
        409 => Err(Fail::Conflict),
        0 => Err(Fail::Other("no response".into())),
        c => Err(Fail::Other(format!("HTTP {c}"))),
    }
}

fn offset_file(app: &App) -> PathBuf {
    app.cfg.data_dir.join("telegram-offset")
}

/// Reads updates and hands them on. The offset is saved before anything is delivered, so after a
/// restart no update arrives twice; one that was being delivered may be lost.
async fn poll_loop(app: Arc<App>, tg: Tg, out: mpsc::UnboundedSender<Out>) {
    let file = offset_file(&app);
    let mut offset: Option<i64> = std::fs::read_to_string(&file).ok().and_then(|s| s.trim().parse().ok());
    loop {
        let mut body = json!({ "timeout": 50, "allowed_updates": ["message", "callback_query"] });
        if let Some(o) = offset {
            body["offset"] = json!(o);
        }
        let updates = match call(&tg, "getUpdates", &body, 70).await {
            Ok(u) => u,
            Err(f) => {
                pause(&f, "getUpdates").await;
                continue;
            }
        };
        let list = updates.as_array().cloned().unwrap_or_default();
        let Some(last) = list.iter().filter_map(|u| u["update_id"].as_i64()).max() else { continue };
        offset = Some(last + 1);
        let tmp = file.with_extension("tmp");
        if std::fs::write(&tmp, (last + 1).to_string()).and_then(|_| std::fs::rename(&tmp, &file)).is_err() {
            log("can't save the offset: stopping, so nothing is delivered twice");
            return;
        }
        let ignored = list.iter().filter(|u| !handle(&app, &tg, &out, u)).count();
        for u in &list {
            if let Some(q) = u.get("callback_query") {
                answer_button(&app, &tg, q).await;
            }
        }
        if ignored > 0 {
            log(&format!("ignored {ignored} updates from other chats or of other kinds"));
        }
    }
}

/// Waits as the failure asks. Never logs texts, URLs, or the token.
async fn pause(f: &Fail, what: &str) {
    let secs = match f {
        Fail::Wait(s) => *s,
        Fail::Denied => {
            log(&format!("{what}: access denied, waiting 15 minutes"));
            900
        }
        Fail::Conflict => {
            log(&format!("{what}: another program reads this bot's updates (409)"));
            60
        }
        Fail::Other(e) => {
            log(&format!("{what}: {e}"));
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

/// Delivers a message, or answers a command. False if the update isn't for us.
fn handle(app: &Arc<App>, tg: &Tg, out: &mpsc::UnboundedSender<Out>, u: &Value) -> bool {
    if let Some(q) = u.get("callback_query") {
        return q["from"]["id"].as_i64() == Some(tg.chat) && q["message"]["chat"]["id"].as_i64() == Some(tg.chat);
    }
    let m = &u["message"];
    if !mine(tg, m) {
        return false;
    }
    let text = m["text"].as_str().unwrap_or("").trim();
    let reply = |t: String| {
        let _ = out.send((t, None));
        true
    };
    let bots = app.db.bots();
    let (bot, text) = match text.strip_prefix('/') {
        None => match bots.iter().find(|b| b.primary) {
            Some(b) => (b, text),
            None => return true,
        },
        Some(cmd) => {
            let (cmd, rest) = cmd.split_once(char::is_whitespace).unwrap_or((cmd, ""));
            let cmd = slug(cmd.split('@').next().unwrap_or(""));
            let found: Vec<_> = bots.iter().filter(|b| slug(&b.name) == cmd).collect();
            match (cmd.as_str(), found.as_slice(), rest.trim()) {
                ("start" | "help", _, _) => return reply(HELP.into()),
                ("bots", _, _) => {
                    let line = |b: &crate::db::Bot| format!("/{}{}", slug(&b.name), if app.bot_view(b)["active"] != json!(0) { " (working)" } else { "" });
                    return reply(bots.iter().map(line).collect::<Vec<_>>().join("\n"));
                }
                (_, [b], rest) if !rest.is_empty() => (*b, rest),
                (_, [_], _) => return reply(format!("Write the message after the name: /{cmd} text")),
                _ => return reply("No Bot by that name. /bots lists them.".into()),
            }
        }
    };
    if !text.is_empty() {
        let msg = app.db.add_message(&bot.id, "user", &format!("{PREFIX}{text}"), None, false, Some("queued"));
        app.push_message(&msg);
        app.enqueue(msg);
    }
    true
}

/// A button on an approval card: answers it, then takes the buttons away.
async fn answer_button(app: &Arc<App>, tg: &Tg, q: &Value) {
    if q["from"]["id"].as_i64() != Some(tg.chat) || q["message"]["chat"]["id"].as_i64() != Some(tg.chat) {
        return;
    }
    let data = q["data"].as_str().unwrap_or("");
    let picked = data.strip_prefix("approval:").and_then(|d| d.split_once(':')).and_then(|(m, o)| Some((m.parse::<i64>().ok()?, o.parse::<u64>().ok()?)));
    let note = match picked.and_then(|(mid, opt)| Some((app.db.message(mid)?, opt))) {
        Some((m, opt)) => match app.answer_approval(&m.bot_id, m.id, opt) {
            Ok(_) => "Done".to_string(),
            Err(e) => e,
        },
        None => "Unknown card".into(),
    };
    let _ = call(tg, "answerCallbackQuery", &json!({ "callback_query_id": q["id"], "text": note }), 20).await;
    let clear = json!({ "chat_id": tg.chat, "message_id": q["message"]["message_id"], "reply_markup": { "inline_keyboard": [] } });
    let _ = call(tg, "editMessageReplyMarkup", &clear, 20).await;
}

/// Sends what the poller hands over and the Bots' answers that belong in Telegram.
async fn send_loop(app: Arc<App>, tg: Tg, mut direct: mpsc::UnboundedReceiver<Out>) {
    let mut cursor = app.db.last_id();
    let mut events = app.tx.subscribe();
    loop {
        tokio::select! {
            Some(o) = direct.recv() => send(&tg, o).await,
            _ = events.recv() => {}
            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
        }
        for (m, request) in app.db.bubbles_after(cursor) {
            cursor = m.id;
            if let Some(o) = outgoing(&app, &m, request.as_ref()) {
                send(&tg, o).await;
            }
        }
    }
}

/// What goes to Telegram for a Bot bubble: answers to a request from Telegram, up to a day
/// later, and every approval card, with buttons.
fn outgoing(app: &App, m: &Message, request: Option<&Message>) -> Option<Out> {
    let q = m.question.as_ref();
    let approval = q.is_some_and(|q| q["approval"] == json!(true) && q["picked"].is_null());
    let from_tg = request.is_some_and(|r| r.role == "user" && r.text.starts_with(PREFIX) && now() - r.created_at < FOLLOW_MS);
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

/// Sends one text, in parts that fit. Waits when Telegram asks to; drops a part after 3 failures.
async fn send(tg: &Tg, (text, buttons): Out) {
    let parts = split(&text);
    let n = parts.len();
    for (i, part) in parts.into_iter().enumerate() {
        let mut body = json!({ "chat_id": tg.chat, "text": part });
        if let Some(b) = buttons.as_ref().filter(|_| i + 1 == n) {
            body["reply_markup"] = b.clone();
        }
        let mut failures = 0;
        while let Err(f) = call(tg, "sendMessage", &body, 30).await {
            if !matches!(f, Fail::Wait(_)) {
                failures += 1;
            }
            if failures == 3 {
                log("sendMessage: giving up on one part after 3 failures");
                break;
            }
            pause(&f, "sendMessage").await;
        }
    }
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
