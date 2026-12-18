//! Telegram: the user's private chat with a Telegram bot, as another way into SuperBot.
//! On only when TELEGRAM_ENV_FILE names a file with TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.
//! The token stays in this process: never in the environment, which harnesses inherit, nor in
//! arguments. Talks through the system `curl` with long polling: no listening port, no webhook.

mod html;

use crate::db::{now, Message};
use crate::runner::App;
use crate::NoSecrets;
use crate::settings;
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
const HELP: &str = "Write a message for the main Bot, or /name text for another Bot. /bots lists them. /status, /limits, /tasks [id] show how things are (these names win over a Bot's).";

/// What to answer: plain text, Markdown, or a report read off the async threads.
enum Reply {
    Plain(String),
    Md(String),
    Status,
    Limits,
}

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
    /// 400 "can't parse entities": nothing was sent; as plain text it may pass.
    BadHtml,
    /// No clear answer: it may have arrived.
    Unsure(String),
}

/// Text and, on its last part, buttons.
type Out = (String, Option<Value>);

fn log(what: &str) {
    eprintln!("telegram: {what}");
}

/// A notice of botd's own to the user's chat, as plain text; nothing when Telegram is off.
pub fn notice(db: &crate::db::Db, text: &str) {
    if ON.load(Ordering::Relaxed) {
        db.tg_notice(&html::split(&html::escape(text)));
    }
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
        .no_secrets()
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
    // Reports read files and may run a harness: off the async threads.
    let report = |f: fn(&App) -> String| {
        let app = app.clone();
        async move { tokio::task::spawn_blocking(move || f(&app)).await.unwrap_or_default() }
    };
    let parts = match reply {
        Some(Reply::Plain(t)) => Some(html::split(&html::escape(&t))),
        Some(Reply::Md(t)) => Some(html::split(&html::to_html(&t))),
        Some(Reply::Status) => Some(html::split(&html::to_html(&report(status).await))),
        Some(Reply::Limits) => Some(html::split(&html::to_html(&report(limits).await))),
        None => None,
    };
    let replies: Vec<_> = parts.into_iter().map(|p| (p, None)).collect();
    if let Some(Some(msg)) = app.db.tg_deliver(update, text.as_ref().map(|(b, t)| (*b, t.as_str())), &replies) {
        app.push_message(&msg);
        app.enqueue(msg);
    }
}

/// Where a message goes: (Bot, text), or a reply for the user.
fn route(app: &App, m: &Value) -> (Option<(String, String)>, Option<Reply>) {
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
                ("tasks" | "task", _, "") => return (None, Some(Reply::Md(tasks(app)))),
                ("tasks" | "task", _, id) => {
                    let id = id.trim_start_matches('#');
                    return match id.parse::<i64>().ok().and_then(|id| app.db.task(id)) {
                        Some(t) => {
                            let phase = app.all_tasks(None).into_iter().find(|v| v["id"] == t.id).and_then(|v| v["phase"].as_str().map(String::from));
                            (None, Some(Reply::Md(task(&t, phase))))
                        }
                        None => plain(format!("No task #{id}.")),
                    };
                }
                (_, [b], rest) if !rest.is_empty() => (*b, rest),
                (_, [_], _) => return plain(format!("Write the message after the name: /{cmd} text")),
                _ => return plain("No Bot by that name. /bots lists them.".into()),
            }
        }
    };
    ((!text.is_empty()).then(|| (bot.id.clone(), text.to_string())), None)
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
    out.push(format!("Cost today: ${:.2}", spent.values().fold(0.0, |a, b| a + b)));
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
        format!("#{} {} — {} — {} ({})", t.id, md(t.bot_name.as_deref().unwrap_or("deleted Bot")), t.status, md(t.title.as_deref().unwrap_or("")), age(now() - at))
    }).collect();
    if lines.is_empty() { "No tasks in the last 24 hours.".into() } else { lines.join("\n") }
}

/// /task <id>: its state, phase, time, cost, and the start of its result or error.
fn task(t: &crate::db::Task, phase: Option<String>) -> String {
    let mut out = vec![format!("**#{} {}** — {}", t.id, md(t.title.as_deref().unwrap_or("")), t.status), format!("Bot: {}", md(t.bot_name.as_deref().unwrap_or("deleted Bot")))];
    if let Some(p) = phase.filter(|p| !p.is_empty()) {
        out.push(format!("Now: {}", md(&p)));
    }
    if let Some(start) = t.started_at {
        out.push(format!("Took: {}", age(t.finished_at.unwrap_or_else(now) - start)));
    }
    if let Some(c) = t.cost_usd {
        out.push(format!("Cost: ${c:.2}"));
    }
    if let Some(text) = t.error.as_deref().or(t.result.as_deref()).filter(|s| !s.is_empty()) {
        out.push(String::new());
        out.push(md(&text.chars().take(300).collect::<String>()));
    }
    out.join("\n")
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
                Some((text, buttons)) => app.db.tg_queue(m.id, &html::split(&text), buttons.map(|b| b.to_string()).as_deref()),
                None => app.db.set_kv("tg_cursor", cursor),
            }
        }
        while let Some((id, text, markup, is_html)) = app.db.tg_next() {
            send(&app, &tg, id, text, markup, is_html).await;
        }
        tokio::select! {
            _ = wake.notified() => {}
            _ = events.recv() => {}
            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
        }
    }
}

/// What goes to Telegram for a Bot bubble, as HTML: answers to a request from Telegram, up to a
/// day later, and approval cards, with buttons: all of them, or with the setting
/// `telegram_approvals` off only those for a request from Telegram. The Bot's text is Markdown; the rest is ours.
fn outgoing(app: &App, m: &Message, request: Option<&Message>) -> Option<Out> {
    let q = m.question.as_ref();
    let approval = q.is_some_and(|q| q["approval"] == json!(true) && q["picked"].is_null());
    let from_tg = request.is_some_and(|r| r.role == "user" && now() - r.created_at < FOLLOW_MS && app.db.came_from_telegram(r.id));
    if !from_tg && !(approval && settings::get(&app.db, "telegram_approvals") == 1) {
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
    let card = html::escape(card.as_deref().unwrap_or("").trim());
    let text = [html::to_html(m.text.trim()), card].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n\n");
    let buttons = approval.then(|| {
        let b = |i: usize, t: &str| json!({ "text": t, "callback_data": format!("approval:{}:{i}", m.id) });
        json!({ "inline_keyboard": [[b(0, "Approve"), b(1, "Deny")]] })
    });
    Some((html::escape(&label) + &text, buttons))
}

/// Sends one part. Tries again only when it surely didn't arrive; when unsure, marks it for a check by hand.
/// HTML that Telegram can't parse goes again once, at once, as plain text.
async fn send(app: &App, tg: &Tg, id: i64, text: String, markup: Option<String>, is_html: bool) {
    let mut body = json!({ "chat_id": tg.chat, "text": text });
    if is_html {
        body["parse_mode"] = json!("HTML");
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
    let f = match result {
        Ok(_) => return app.db.tg_set(id, "sent"),
        Err(f) => f,
    };
    app.db.tg_set(id, match f {
        Fail::Refused(_) | Fail::BadHtml => "failed",
        Fail::Unsure(_) => "uncertain",
        _ => "pending",
    });
    if matches!(f, Fail::Unsure(_)) {
        log(&format!("sendMessage: part {id} may not have arrived; not sent again, check by hand"));
    }
    pause(app, &f, "sendMessage").await;
}

#[cfg(test)]
mod tests {
    use super::*;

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
