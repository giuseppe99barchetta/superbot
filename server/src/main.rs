//! botd: the server. Owns Bots, chats, memory files, and routines; runs each Bot
//! on its harness (Claude Code, Codex, or Pi); serves the web app and its API.

mod activity;
mod adapters;
mod backup;
mod changes;
mod check;
mod cleanup;
mod cron;
mod db;
mod forecast;
mod load;
mod login;
mod meeting;
mod night;
mod pending;
mod health;
mod guard;
mod gzip;
mod frontend;
mod profile;
mod projects;
mod prompt;
mod push;
mod recall;
mod stats;
mod system;
mod runner;
mod screen;
mod secrets;
mod router;
mod settings;
mod stt;
mod telegram;
mod threads;
mod tts;
mod update;
mod webhook;

use axum::extract::{ConnectInfo, Path, Query, Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{AppendHeaders, IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Extension, Json, Router};
use db::{BotPatch, Db, Settle};
use runner::{App, Config, Limits};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;

type AppState = Arc<App>;

static PASSWORD: OnceLock<String> = OnceLock::new();
/// Host headers botd answers to, lowercase.
static HOSTS: OnceLock<Vec<String>> = OnceLock::new();
/// Variables no process botd starts inherits: AUTH_PASSWORD and the names in CHILD_ENV_DENY.
static SECRETS: OnceLock<Vec<String>> = OnceLock::new();

/// Every command botd runs goes through this. botd never edits its own environment: that isn't
/// safe once the runtime's threads run.
pub trait NoSecrets {
    fn no_secrets(&mut self) -> &mut Self;
}

macro_rules! no_secrets {
    ($($t:ty),*) => {$(
        impl NoSecrets for $t {
            fn no_secrets(&mut self) -> &mut Self {
                for k in SECRETS.get_or_init(|| vec!["AUTH_PASSWORD".into()]) {
                    self.env_remove(k);
                }
                self
            }
        }
    )*};
}
no_secrets!(std::process::Command, tokio::process::Command);

/// Would a process botd starts find this variable set?
pub fn inherited(name: &str) -> bool {
    std::env::var_os(name).is_some_and(|v| !v.is_empty()) && !SECRETS.get().is_some_and(|s| s.iter().any(|k| k == name))
}
static WEB_DIR: OnceLock<Option<PathBuf>> = OnceLock::new();

const COLORS: [&str; 11] = ["#f5f5f5", "#9a6b3f", "#e5484d", "#e8702e", "#e9a23b", "#4cc06a", "#4fb5a5", "#3b82f6", "#8b5cf6", "#e64a9c", "#7a7a7a"];
const SHAPES: [&str; 12] = ["waddle", "drop", "cloud", "bean", "onigiri", "peanut", "pebble", "square", "jelly", "gem", "gear", "heart"];
/// How many pairs of skin and hair colour the Office draws: `TONES` in web/src/lib/officeart.ts, which only grows at its end.
const TONES: usize = 12;

fn env(key: &str, default: &str) -> String {
    std::env::var(key).ok().filter(|v| !v.is_empty()).unwrap_or_else(|| default.into())
}

pub fn random_bytes(n: usize) -> Vec<u8> {
    use std::io::Read;
    let mut b = vec![0u8; n];
    std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).expect("read /dev/urandom");
    b
}

/// `n` random bytes as hex.
pub fn random_hex(n: usize) -> String {
    login::hex(&random_bytes(n))
}

pub fn short_id() -> String {
    random_hex(4)
}

fn pick<'a>(a: &[&'a str]) -> &'a str {
    a[random_bytes(1)[0] as usize % a.len()]
}

#[tokio::main]
async fn main() {
    // Ignored, an option like --version would start a second server on the same data.
    if let Some(arg) = std::env::args_os().nth(1) {
        eprintln!("botd takes no options ({arg:?}): it is set up with environment variables, see .env.example.");
        std::process::exit(1);
    }
    // Bots run as the same system user: without this they could read AUTH_PASSWORD and the other
    // secrets from /proc/<botd>/environ or /proc/<botd>/mem. Not inherited past exec, so harnesses are unaffected.
    if unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0) } != 0 {
        eprintln!("Can't make botd non-dumpable: {}", std::io::Error::last_os_error());
        std::process::exit(1);
    }
    health::STARTED.store(db::now(), std::sync::atomic::Ordering::Relaxed);
    let port: u16 = env("PORT", "3000").parse().expect("PORT must be a number");
    let host = env("HOST", "127.0.0.1");
    let password = env("AUTH_PASSWORD", "");
    // The processes botd starts, harnesses and so Bots too, must not get the password, or a Bot
    // could log in as the user, nor the names in CHILD_ENV_DENY. shortcut: Bots run as the same
    // system user and can still read the file they came from (.env, systemd unit); real isolation
    // needs another user for the Bots.
    let deny_list = env("CHILD_ENV_DENY", "");
    let Some((deny, kept)) = child_env_deny(&deny_list) else {
        eprintln!("CHILD_ENV_DENY must be variable names separated by commas.");
        std::process::exit(1);
    };
    for k in kept {
        eprintln!("CHILD_ENV_DENY: keeping {k}, the harnesses need it.");
    }
    SECRETS.set(std::iter::once("AUTH_PASSWORD").chain(deny).map(String::from).collect()).unwrap();
    let default_harness = env("DEFAULT_HARNESS", "claude");
    if password.is_empty() && !["127.0.0.1", "localhost", "::1"].contains(&host.as_str()) {
        eprintln!("Refusing to listen on a public address without AUTH_PASSWORD.");
        std::process::exit(1);
    }
    if adapters::get(&default_harness).is_none() {
        eprintln!("DEFAULT_HARNESS must be one of: {}", adapters::NAMES.join(", "));
        std::process::exit(1);
    }
    PASSWORD.set(password).unwrap();
    HOSTS.set(allowed_hosts(&host, port, &env("ALLOWED_HOSTS", ""))).unwrap();
    WEB_DIR.set(std::env::var("WEB_DIR").ok().map(PathBuf::from)).unwrap();

    let abs = |p: String| std::path::absolute(p).expect("bad path");
    let data_dir = abs(env("DATA_DIR", "data"));
    let workspace = abs(env("WORKSPACE_DIR", "workspace"));
    std::fs::create_dir_all(&data_dir).expect("create DATA_DIR");
    // A restore from the app: applied (or rolled back) before anything opens the database.
    let restored = backup::apply_pending(&data_dir);
    let backup_dir = match std::env::var("BACKUP_DIR").ok().filter(|d| !d.is_empty()) {
        Some(d) if std::path::Path::new(&d).is_absolute() => PathBuf::from(d),
        Some(_) => {
            eprintln!("BACKUP_DIR must be an absolute path.");
            std::process::exit(1);
        }
        None => data_dir.join("backups"),
    };
    backup::init(&backup_dir).expect("create BACKUP_DIR");
    backup::DIR.set(backup_dir).unwrap();
    push::init(&data_dir).expect("load DATA_DIR/vapid.key");
    // Tasks are kept apart by the real path of their folders.
    std::fs::create_dir_all(workspace.join("tasks")).expect("create WORKSPACE_DIR");
    let workspace = workspace.canonicalize().expect("resolve WORKSPACE_DIR");
    let secrets_dir = std::env::var("SECRETS_DIR").ok().filter(|d| !d.is_empty()).map_or_else(|| data_dir.join("secrets"), PathBuf::from);
    secrets::init(secrets_dir, &[workspace.clone(), data_dir.join("bots")]);
    let db = Db::open(&data_dir.join("app.sqlite")).expect("open database");

    let screens = screen::Screens::from_env(data_dir.join("screens"));
    let limits = Limits::read(&db);
    let share = std::env::var("SHARE_DIR").ok().filter(|d| !d.is_empty()).map(abs);
    let mut load = load::Load::new(env("LOAD_PROC_DIR", "/proc").into(), share, port.to_string());
    load.admin |= env("SHARE_ADMIN", "") == "1";
    load.join(&load::Work::default());
    let app = App::new(db, Config {
        data_dir,
        workspace,
        user_name: env("USER_NAME", "the user"),
        // `botctl` ships next to `botd`.
        bin_dir: std::env::current_exe().unwrap().parent().unwrap().to_path_buf(),
        api_url: format!("http://127.0.0.1:{port}"),
        bot_token: random_hex(24),
        // Like BOT_TOKEN: only in memory and in the primary Bot's environment, new at each start.
        primary_token: random_hex(24),
        run_timeout: Duration::from_secs(60 * env("RUN_TIMEOUT_MINUTES", "60").parse::<u64>().unwrap_or(60)),
        max_task_timeout: env("MAX_TASK_TIMEOUT_MINUTES", "240").parse().unwrap_or(240),
        quota_pause: Duration::from_secs(60 * env("QUOTA_PAUSE_MINUTES", "30").parse::<u64>().unwrap_or(30)),
        ask_timeout: Duration::from_secs(env("ASK_TIMEOUT_SECONDS", "540").parse().unwrap_or(540)),
        default_harness,
        limits,
        load,
    }, screens);

    // After a restore: the folders and memories of restored Bots that aren't on disk.
    if restored {
        // The id is a folder name: a restore checked it, this is the last guard.
        for bot in app.db.bots() {
            if backup::valid_id(&bot.id) {
                app.init_bot_files(&bot);
            } else {
                eprintln!("backup: Bot with an invalid id left without files");
            }
        }
    }
    // First start: create the primary Bot.
    if app.db.bots().is_empty() {
        let name = env("PRIMARY_BOT_NAME", "Assistant");
        let bot = app.db.create_bot(&name, "#f5f5f5", "waddle", &app.cfg.default_harness, None, true);
        app.init_bot_files(&bot);
    }

    let api = Router::new()
        .route("/state", get(state))
        .route("/events", get(events))
        .route("/harnesses/{name}/models", get(list_models))
        .route("/bots", get(list_bots).post(create_bot))
        .route("/bots/{id}", patch(update_bot).delete(delete_bot))
        .route("/bots/{id}/messages", get(list_messages).post(send_message))
        .route("/messages/search", get(frontend::search))
        .route("/search", get(frontend::search_all))
        .route("/deliveries", get(frontend::deliveries))
        .route("/pages", get(frontend::pages::list).post(frontend::pages::put))
        .route("/pages/mine", post(frontend::pages::mine))
        .route("/pages/{id}", get(frontend::pages::show).delete(frontend::pages::delete))
        .route("/recall", get(recall::search))
        .route("/recall/open", get(recall::open))
        .route("/recall/status", get(recall::status))
        .route("/recall/reindex", post(recall::reindex))
        .route("/projects", get(frontend::projects::list).post(frontend::projects::create))
        .route("/projects/import", post(frontend::projects::import))
        .route("/projects/{id}", patch(frontend::projects::edit))
        .route("/projects/{id}/adopt", post(frontend::projects::adopt))
        .route("/threads/{id}/project", axum::routing::put(frontend::projects::set_thread))
        .route("/folders", get(frontend::projects::folders))
        .route("/workflows/run", post(frontend::workflow::run))
        .route("/bots/{id}/attachments", post(frontend::upload).layer(axum::extract::DefaultBodyLimit::max(10 * 1024 * 1024)))
        .route("/transcribe", post(stt::hear).layer(axum::extract::DefaultBodyLimit::max(stt::MAX_AUDIO)))
        .route("/voices", get(tts::list).put(tts::choose))
        .route("/voices/{id}/sample", get(tts::sample))
        .route("/bots/{id}/memory", post(remember).get(frontend::memory).put(frontend::edit_memory))
        .route("/bots/{id}/rules", get(frontend::rules::list).post(frontend::rules::add_one))
        .route("/bots/{id}/rules/{rule}", axum::routing::delete(frontend::rules::delete))
        .route("/bots/{id}/files", get(frontend::files))
        .route("/bots/{id}/read", post(mark_read))
        .route("/bots/{id}/away", get(away))
        .route("/bots/{id}/week", get(week))
        .route("/bots/{id}/budget", axum::routing::put(put_budget))
        .route("/bots/{id}/stop", post(stop_bot))
        .route("/bots/{id}/routines", get(list_routines).post(create_routine))
        .route("/routines/{id}", patch(update_routine).delete(delete_routine))
        .route("/routines/preview", get(frontend::routine_preview))
        .route("/routines/{id}/webhooks", get(list_webhooks).post(create_webhook))
        .route("/routines/{id}/test", post(test_routine))
        .route("/routines/{id}/run", post(run_skipped))
        .route("/routines/{id}/runs", get(routine_runs))
        .route("/webhooks/{id}", axum::routing::delete(delete_webhook))
        .route("/webhooks/{id}/rotate", post(rotate_webhook))
        .route("/bots/{id}/prompts", get(list_prompts).post(create_prompt))
        .route("/prompts/{id}", patch(update_prompt).delete(delete_prompt))
        .route("/bots/{id}/screen", get(screen_info))
        .route("/bots/{id}/screen/preview", get(frontend::preview))
        .route("/ask", post(ask))
        .route("/threads", get(list_threads))
        .route("/messages/{id}/thread", axum::routing::put(threads::move_turn))
        .route("/messages/{id}/withdraw", post(withdraw))
        .route("/runs/{id}/notes", post(add_note))
        .route("/runs/{id}/pass", post(pass_on))
        .route("/bots/{id}/notes", get(list_notes))
        .route("/day", get(show_day))
        .route("/tasks", get(list_tasks))
        .route("/tasks/{id}", get(show_task))
        .route("/tasks/{id}/messages", get(task_messages))
        .route("/tasks/{id}/cancel", post(cancel_task))
        .route("/tasks/{id}/top", post(top_task))
        .route("/tasks/{id}/retry", post(retry_task))
        .route("/failed/dismiss", post(dismiss_failed))
        .route("/milestones", get(milestones))
        .route("/ended", get(ended))
        .route("/tasks/{id}/changes", get(changes::show))
        .route("/tasks/{id}/changes/file", get(changes::file))
        .route("/tasks/{id}/fix", post(changes::fix))
        .route("/tasks/{id}/escalate", post(escalate_task))
        .route("/tasks/{id}/signal", post(signal_task))
        .route("/tasks/{id}/verdict", post(give_verdict))
        .route("/tasks/{id}/budget", post(allow_budget))
        .route("/usage", get(usage))
        .route("/limits", get(usage_limits))
        .route("/stats", get(show_stats))
        .route("/tools", get(tools))
        .route("/health", get(health))
        .route("/load", get(show_load))
        .route("/load/explain", get(explain_load))
        .route("/settings", get(get_settings).put(put_settings))
        .route("/actions", get(guard::list))
        .route("/actions/projects/{id}", axum::routing::put(guard::free))
        .route("/night", get(night::show))
        .route("/night/jobs", post(night::add))
        .route("/night/jobs/{id}", axum::routing::delete(night::remove))
        .route("/night/projects/{id}", axum::routing::put(night::allow))
        .route("/meetings", get(meeting::list).post(meeting::open))
        .route("/meetings/plan", get(meeting::plan))
        .route("/meetings/ask", post(meeting::ask))
        .route("/meetings/{id}", get(meeting::show))
        .route("/meetings/{id}/stop", post(meeting::stop))
        .route("/router", get(get_router).put(put_router))
        .route("/router/convert", post(convert_router))
        .route("/router/history/{id}/restore", post(restore_router))
        .route("/router/proposals/{id}", post(decide_proposal))
        .route("/push/key", get(push::key))
        .route("/push/subscription", axum::routing::put(push::subscribe).delete(push::unsubscribe))
        .route("/push/test", post(push::test))
        .route("/presence", post(push::presence))
        .route("/screen", post(screen_env))
        .route("/handoff", post(handoff))
        .route("/pending", get(pending::list).post(pending::add))
        .route("/pending/{id}", patch(pending::act))
        .route("/secrets", get(secrets::list))
        .route("/secrets/{name}", axum::routing::put(secrets::put).delete(secrets::delete))
        .route("/secrets/{name}/use", post(secrets::give))
        .route("/secrets/{name}/ask", post(secrets::ask))
        .route("/approve", post(approve))
        .route("/approved", get(approved))
        .route("/office/feeder", post(new_feeder).delete(delete_feeder))
        .route("/office/company", axum::routing::put(set_company))
        .route("/version", get(version))
        .route("/update", get(update_state).post(update_start))
        .route("/update/ask", post(update_ask))
        .route("/backups", get(backup::list_backups).post(backup::create_backup))
        .route("/backups/upload", post(backup::upload))
        .route("/backups/{name}", axum::routing::delete(backup::delete_backup))
        .route("/backups/{name}/download", post(backup::download))
        .route("/backups/{name}/check", post(backup::check_backup))
        .route("/backups/{name}/restore", post(backup::restore))
        // Before the login: the middleware lets these through.
        .route("/login", post(login::login))
        .route("/logout", post(login::logout))
        .route("/session", get(login::state));
    let router = Router::new()
        .nest("/api", api)
        // Webhooks: behind the Host check, outside the login (not under /api/): the token is the credential.
        .route("/hooks", post(webhook::by_bearer))
        .route("/hooks/meal", post(webhook::meal))
        .route("/hooks/{token}", post(webhook::by_path))
        .fallback(get(web))
        .layer(middleware::from_fn_with_state(app.clone(), auth))
        .route("/healthz", get(healthz))
        // Outside the login: the browser and home screens fetch them without credentials, and they hold nothing private.
        .route("/manifest.webmanifest", get(web))
        .route("/icon-192.png", get(web))
        .route("/icon-512.png", get(web))
        .route("/icon-maskable-512.png", get(web))
        .route("/apple-touch-icon.png", get(web))
        .layer(middleware::from_fn(gzip::gzip))
        .with_state(app.clone());

    app.recover();
    app.clone().watch_load();
    cron::start(app.clone());
    telegram::start(app.clone());
    push::start(app.clone());
    backup::start(app.clone());
    recall::start(app.clone(), restored);
    cleanup::start(app.clone());
    night::start(app.clone());
    meeting::start(app.clone());
    if app.screens.is_some() {
        // agent-browser and agent-desktop in a Bot's PATH are botctl: it gets the screen, then runs the real tool.
        let shims = app.shims_dir();
        let _ = std::fs::create_dir_all(&shims);
        for name in ["agent-browser", "agent-desktop"] {
            let link = shims.join(name);
            let _ = std::fs::remove_file(&link);
            if let Err(e) = std::os::unix::fs::symlink(app.cfg.bin_dir.join("botctl"), &link) {
                eprintln!("Can't link {name}: {e}");
            }
        }
        let app = app.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(60)).await;
                app.screens.as_ref().unwrap().reap(|id| app.uses_screen(id)).await;
            }
        });
    }

    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await.expect("bind");
    println!("Listening on http://{host}:{port}");
    println!("Harnesses on PATH: {}. Default: {}.", adapters::installed().join(", "), app.cfg.default_harness);
    println!("Screens: {}.", if app.screens.is_some() { "on" } else { "off (install Xvfb and openbox to turn them on)" });

    // On SIGTERM/SIGINT: stop agents (queued work runs after restart), then exit.
    let shutdown_app = app.clone();
    tokio::spawn(async move {
        use tokio::signal::unix::{signal, SignalKind};
        let (mut term, mut int) = (signal(SignalKind::terminate()).unwrap(), signal(SignalKind::interrupt()).unwrap());
        tokio::select! { _ = term.recv() => {}, _ = int.recv() => {} }
        stop_and_exit(&shutdown_app).await;
    });

    axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>()).await.unwrap();
}

/// Stops the agents, waits up to 6 s for them, and exits 0: the service manager starts botd again.
async fn stop_and_exit(app: &App) -> ! {
    app.shutdown();
    for _ in 0..60 {
        if app.is_idle() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    std::process::exit(0);
}

// Errors

struct ApiError(StatusCode, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

fn bad(msg: impl Into<String>) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg.into())
}

fn not_found(what: &str) -> ApiError {
    ApiError(StatusCode::NOT_FOUND, format!("{what} not found"))
}

type Res<T = Json<Value>> = Result<T, ApiError>;

// Auth: the app's login (see login.rs), Basic with AUTH_PASSWORD (any username), or the Bots' token for `botctl`.

/// CHILD_ENV_DENY (comma separated) split into the names to keep from the children and those
/// the harnesses need (HOME, PATH, BOT_*, AGENT_BROWSER_*). None if an entry isn't a name: it
/// could be a value, so it isn't printed.
fn child_env_deny(list: &str) -> Option<(Vec<&str>, Vec<&str>)> {
    let names: Vec<&str> = list.split(',').map(str::trim).filter(|k| !k.is_empty()).collect();
    if !names.iter().all(|k| k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')) {
        return None;
    }
    let needed = |k: &str| ["HOME", "PATH"].contains(&k) || k.starts_with("BOT_") || k.starts_with("AGENT_BROWSER_");
    Some(names.into_iter().partition(|k| !needed(k)))
}

/// `host:port`, with brackets for IPv6.
fn host_port(host: &str, port: u16) -> String {
    if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") }
}

/// The server's own address and the loopback names on its port, plus ALLOWED_HOSTS (comma
/// separated, e.g. the name a proxy forwards). From upstream PR #8.
fn allowed_hosts(host: &str, port: u16, extra: &str) -> Vec<String> {
    let names = [host, "localhost", "127.0.0.1", "::1"];
    let mut own: Vec<String> = names.map(|h| host_port(h, port)).into();
    if port == 80 {
        own.extend(names.map(|h| if h.contains(':') { format!("[{h}]") } else { h.to_owned() }));
    }
    let extra = extra.split(',').map(str::trim).filter(|h| !h.is_empty()).map(String::from);
    own.into_iter().chain(extra).map(|h| h.to_ascii_lowercase()).collect()
}

/// Set by `auth` on every API request: did the user log in (password or session)? Without
/// AUTH_PASSWORD nobody is identified: any local process, a Bot too, could post.
#[derive(Clone, Copy)]
struct User(bool);

/// The session behind a request that came with the login cookie: the live stream ends with it.
#[derive(Clone)]
struct Session(String);

/// Paths under /api that answer before the login.
const PUBLIC: [&str; 3] = ["/api/login", "/api/logout", "/api/session"];

async fn auth(State(app): State<AppState>, mut req: Request, next: Next) -> Response {
    // Only answer to our own names, so a web page can't reach us through DNS rebinding.
    // Exactly one Host: with two, a proxy and botd could read different ones.
    let mut all = req.headers().get_all(header::HOST).iter();
    let host = match (all.next(), all.next()) {
        (Some(h), None) => h.to_str().unwrap_or(""),
        _ => "",
    };
    if !HOSTS.get().unwrap().iter().any(|h| h.eq_ignore_ascii_case(host)) {
        return (StatusCode::FORBIDDEN, "Unknown Host. Add it to ALLOWED_HOSTS.").into_response();
    }
    // The app's files are public, so the login page can load; the API isn't.
    let path = req.uri().path();
    if !path.starts_with("/api/") || PUBLIC.contains(&path) {
        return next.run(req).await;
    }
    let password = PASSWORD.get().unwrap();
    if password.is_empty() {
        if login::foreign(req.method(), req.headers()) {
            return ApiError(StatusCode::FORBIDDEN, "Cross-site request refused.".into()).into_response();
        }
        req.extensions_mut().insert(User(false));
        return next.run(req).await;
    }
    let peer = req.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip()).unwrap_or([127, 0, 0, 1].into());
    let headers = req.headers();
    let h = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
    let user = if bearer(h, &app.cfg.bot_token) || bearer(h, &app.cfg.primary_token) {
        false
    } else if let Some(creds) = credentials(h, "Basic").filter(|_| !login::browser(headers)) {
        match login::basic(peer, headers, creds) {
            Ok(true) => true,
            Ok(false) => return login_required(),
            Err(secs) => return login::too_many(secs),
        }
    } else {
        let secure = login::secure(headers, peer);
        if !login::has_cookie(headers, secure) {
            return login_required();
        }
        if !login::same_origin(req.method(), headers) {
            return ApiError(StatusCode::FORBIDDEN, "Cross-site request refused.".into()).into_response();
        }
        let Some(key) = login::session(&app.db, headers, secure, true) else { return login_required() };
        req.extensions_mut().insert(Session(key));
        true
    };
    req.extensions_mut().insert(User(user));
    next.run(req).await
}

/// No WWW-Authenticate: the browser shows our login page, never its own popup. `botctl` and other
/// clients send their Bearer token or Basic up front.
fn login_required() -> Response {
    ApiError(StatusCode::UNAUTHORIZED, "Login required".into()).into_response()
}

/// The credentials of an Authorization header in this scheme; schemes are case-insensitive.
pub fn credentials<'a>(header: &'a str, scheme: &str) -> Option<&'a str> {
    let (s, rest) = header.split_once(' ')?;
    s.eq_ignore_ascii_case(scheme).then(|| rest.trim_start())
}

/// Does this Authorization header carry `token` as Bearer? Never for an empty token.
fn bearer(header: &str, token: &str) -> bool {
    !token.is_empty() && credentials(header, "Bearer").is_some_and(|t| same(t.as_bytes(), token.as_bytes()))
}

/// Constant-time comparison.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |acc, (x, y)| acc | (x ^ y)) == 0
}

// Web app: web/dist (built by `npm --prefix web run build`), embedded in the binary. Set WEB_DIR to serve from disk while editing it.

const FRAME_POLICY: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts";
/// The policy written in live.html, with the hash of its one script, and what a page can't say of itself. Change that script: the web tests give the new hash.
const LIVE_POLICY: &str = "default-src 'none'; script-src 'sha256-uhHq+czcvzTLBnH01wZG6v8UgDh3QhlV2pxz+TUu4qI='; worker-src blob:; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts";

async fn web(uri: axum::http::Uri, headers: axum::http::HeaderMap) -> Response {
    let (file, body): (&str, &'static [u8]) = match uri.path() {
        "/" | "/index.html" => ("index.html", include_bytes!("../../web/dist/index.html")),
        "/app.js" => ("app.js", include_bytes!("../../web/dist/app.js")),
        "/styles.css" => ("styles.css", include_bytes!("../../web/dist/styles.css")),
        "/sw.js" => ("sw.js", include_bytes!("../../web/dist/sw.js")),
        "/manifest.webmanifest" => ("manifest.webmanifest", include_bytes!("../../web/dist/manifest.webmanifest")),
        "/icon-192.png" => ("icon-192.png", include_bytes!("../../web/dist/icon-192.png")),
        "/icon-512.png" => ("icon-512.png", include_bytes!("../../web/dist/icon-512.png")),
        "/icon-maskable-512.png" => ("icon-maskable-512.png", include_bytes!("../../web/dist/icon-maskable-512.png")),
        "/apple-touch-icon.png" => ("apple-touch-icon.png", include_bytes!("../../web/dist/apple-touch-icon.png")),
        "/font.woff2" => ("font.woff2", include_bytes!("../../web/dist/font.woff2")),
        "/frame.html" => ("frame.html", include_bytes!("../../web/dist/frame.html")),
        "/live.html" => ("live.html", include_bytes!("../../web/dist/live.html")),
        "/lab" => ("lab.html", include_bytes!("../../web/dist/lab.html")), // viewport test page, see web/public/lab.html
        _ => return (StatusCode::NOT_FOUND, "Not found").into_response(),
    };
    let kind = match file.rsplit('.').next() {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("webmanifest") => "application/manifest+json",
        Some("woff2") => "font/woff2",
        _ => "image/png",
    };
    let body = match WEB_DIR.get().unwrap() {
        Some(dir) => std::fs::read(dir.join(file)).unwrap_or_default(),
        None => body.to_vec(),
    };
    // Fixed names (no hash in them): the browser asks again every time and gets a 304 while the file is the same (weak: gzipped or not).
    let tag = format!("\"{:016x}\"", body.iter().fold(0xcbf29ce484222325u64, |h, b| (h ^ *b as u64).wrapping_mul(0x100000001b3))); // FNV-1a
    let same = headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(',').any(|t| t.trim().ends_with(&tag)));
    let head = [(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "no-cache"), (header::ETAG, &format!("W/{tag}"))];
    let more: &[(&str, &str)] = match file {
        // The worker controls the whole origin (its path is the root already; said out loud so a proxy prefix can't narrow it silently).
        "sw.js" => &[("service-worker-allowed", "/")],
        // Runs a Bot's page: no network, no origin (ADR 0041). On the 304 too.
        "frame.html" => &[("content-security-policy", FRAME_POLICY), ("connection-allowlist", "()")],
        // Shows a Bot's live page: only our script, and no network (ADR 0043).
        "live.html" => &[("content-security-policy", LIVE_POLICY), ("connection-allowlist", "()")],
        _ => &[],
    };
    let more = AppendHeaders(more.to_vec());
    if same {
        return (StatusCode::NOT_MODIFIED, head, more).into_response();
    }
    (head, more, body).into_response()
}

// Live updates: one Server-Sent Events stream with everything.

async fn events(State(app): State<AppState>, Extension(User(user)): Extension<User>, headers: header::HeaderMap, session: Option<Extension<Session>>) -> Res<impl IntoResponse> {
    if !user_view(user, &headers) {
        return Err(forbidden());
    }
    // A slow client that missed events is told to reload its state.
    let events = BroadcastStream::new(app.tx.subscribe()).map(|r| Some(r.unwrap_or_else(|_| r#"{"type":"resync"}"#.into())));
    // With the login cookie, the stream ends with the session: checked every 30 s and on a logout, without counting as use.
    let ticks = tokio_stream::wrappers::IntervalStream::new(tokio::time::interval(Duration::from_secs(30))).map(|_| None);
    let stream = events
        .merge(ticks)
        .take_while(move |e: &Option<String>| match &session {
            Some(Extension(Session(key))) if e.as_ref().is_none_or(|e| e.starts_with(r#"{"type":"session""#)) => login::alive(&app.db, key, db::now(), None),
            _ => true,
        })
        // The tick goes out too: the page can't see the keep-alive comments, and takes a long silence for a lost connection.
        .map(|e| Ok::<_, Infallible>(Event::default().data(e.unwrap_or_else(|| r#"{"type":"ping"}"#.into()))));
    Ok(([("x-accel-buffering", "no")], Sse::new(stream).keep_alive(KeepAlive::default())))
}

// Bots

async fn state(State(app): State<AppState>, Extension(User(user)): Extension<User>) -> Json<Value> {
    let bots: Vec<Value> = app.db.bots().iter().map(|b| if user { app.user_view(b) } else { app.bot_view(b) }).collect();
    Json(json!({
        "me": { "name": env("USER_NAME", "You") },
        "harnesses": adapters::installed(),
        "defaultHarness": app.cfg.default_harness,
        "bots": bots,
        "paused": app.paused(),
        "halted": app.halted(),
        "meeting": app.meeting().filter(|_| user).map(|m| json!({ "id": m.id, "turn": m.turn, "turns": m.turns, "auto": m.auto })),
        "office": settings::get(&app.db, "office") == 1,
        "staff": settings::staff(&app.db),
        "livePages": settings::get(&app.db, "live_pages") == 1,
        "feeder": app.db.feeder().filter(|_| user),
        "company": app.db.company().filter(|_| user),
        "voice": user && stt::command().is_some(),
        "tts": user && tts::command().is_some(),
    }))
}

/// Models and reasoning efforts the harness offers on this server.
async fn list_models(Path(name): Path<String>) -> Res {
    if adapters::get(&name).is_none() {
        return Err(not_found("Harness"));
    }
    let list = tokio::task::spawn_blocking(move || adapters::models(&name)).await.unwrap_or_default();
    Ok(Json(json!(list)))
}

async fn list_bots(State(app): State<AppState>, Extension(User(user)): Extension<User>) -> Json<Value> {
    Json(app.db.bots().iter().map(|b| if user { app.user_view(b) } else { app.bot_view(b) }).collect())
}

fn need_bot(app: &App, id: &str) -> Res<db::Bot> {
    app.db.bot(id).ok_or_else(|| not_found("Bot"))
}

fn bot_patch(v: &Value) -> Res<BotPatch> {
    let mut p = BotPatch::default();
    if let Some(n) = v["name"].as_str().map(str::trim).filter(|n| !n.is_empty()) {
        p.name = Some(n.chars().take(60).collect());
    }
    if let Some(c) = v["color"].as_str().filter(|c| c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit())) {
        p.color = Some(c.into());
    }
    if let Some(s) = v["shape"].as_str().filter(|s| SHAPES.contains(s)) {
        p.shape = Some(s.into());
    }
    if let Some(h) = v["hidden"].as_bool() {
        p.hidden = Some(h);
    }
    match &v["model"] {
        Value::Null if v.get("model").is_some() => p.model = Some(None),
        Value::String(m) => p.model = Some(Some(m.trim().to_string()).filter(|m| !m.is_empty())),
        _ => {}
    }
    // Effort words like "high" or "xhigh". Null = the harness default.
    match &v["effort"] {
        Value::Null if v.get("effort").is_some() => p.effort = Some(None),
        Value::String(e) if e.is_empty() => p.effort = Some(None),
        Value::String(e) if e.len() <= 20 && e.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') => {
            p.effort = Some(Some(e.clone()))
        }
        Value::String(_) => return Err(bad("Invalid effort")),
        _ => {}
    }
    match &v["connectors"] {
        Value::Null => {}
        Value::Bool(on) => p.connectors = Some(*on),
        _ => return Err(bad("connectors must be true or false")),
    }
    match &v["profile"] {
        Value::Null if v.get("profile").is_some() => p.profile = Some(None),
        Value::String(n) if n.is_empty() || n == "full" => p.profile = Some(None),
        Value::String(n) if profile::NAMES.contains(&n.as_str()) => p.profile = Some(Some(n.clone())),
        Value::String(_) => return Err(bad(format!("Profile must be one of: {}", profile::NAMES.join(", ")))),
        _ => {}
    }
    match &v["person"] {
        Value::Null if v.get("person").is_some() => p.person = Some(None),
        Value::Null => {}
        Value::String(n) if n.chars().count() <= 40 && !n.chars().any(char::is_control) => p.person = Some(Some(n.trim().to_string()).filter(|n| !n.is_empty())),
        _ => return Err(bad("A person's name is up to 40 characters on one line")),
    }
    // `gem.3`, written in one way only: a haircut, the avatars' list, and the place of a pair in the page's.
    match &v["look"] {
        Value::Null if v.get("look").is_some() => p.look = Some(None),
        Value::Null => {}
        Value::String(l) if l.is_empty() => p.look = Some(None),
        Value::String(l) if l.split_once('.').is_some_and(|(cut, tone)| SHAPES.contains(&cut) && (0..TONES).any(|n| tone == n.to_string())) => p.look = Some(Some(l.clone())),
        _ => return Err(bad("Unknown look")),
    }
    // With a place the name is of one more of its staff: the Bot itself has the first.
    if let Some(n) = v.get("place") {
        let n = n.as_i64().filter(|n| (2..=99).contains(n)).ok_or_else(|| bad("place is a whole number from 2 to 99"))?;
        p.mate = Some((n, p.person.take().ok_or_else(|| bad("place needs a person"))?));
    }
    if let Some(h) = v.get("harness") {
        let h = h.as_str().filter(|h| adapters::get(h).is_some());
        let h = h.ok_or_else(|| bad(format!("Harness must be one of: {}", adapters::NAMES.join(", "))))?;
        p.harness = Some(h.into());
    }
    Ok(p)
}

/// Creating and deleting Bots is the user's, logged in with AUTH_PASSWORD: without a password any
/// local process, a Bot too, could delete a Bot and its history.
fn bots_by_user(User(user): User) -> Result<(), ApiError> {
    match user {
        true => Ok(()),
        false => Err(ApiError(StatusCode::FORBIDDEN, "Only the user, logged in with AUTH_PASSWORD, can create or delete Bots.".into())),
    }
}

/// With PRIMARY_BOT_TOKEN, which only the primary Bot's runs have.
fn by_primary(app: &App, user: &User, headers: &header::HeaderMap) -> bool {
    let auth = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
    !user.0 && bearer(auth, &app.cfg.primary_token)
}

/// The user creates a Bot right away. The primary Bot, with PRIMARY_BOT_TOKEN, only asks: the user
/// approves each one, seeing every field it will have (ADR 0012). Other Bots can't.
async fn create_bot(State(app): State<AppState>, Extension(user): Extension<User>, headers: header::HeaderMap, Json(v): Json<Value>) -> Res<(StatusCode, Json<Value>)> {
    let by_primary = by_primary(&app, &user, &headers);
    if !by_primary {
        bots_by_user(user)?;
    }
    let job = v["job"].as_str().map(str::trim).filter(|s| !s.is_empty());
    if job.is_some_and(|s| s.chars().count() > 2000) { return Err(bad("Job exceeds 2000 characters")); }
    let p = bot_patch(&v)?;
    let name = p.name.ok_or_else(|| bad("Name is required"))?;
    let harness = p.harness.unwrap_or_else(|| app.cfg.default_harness.clone());
    let model = p.model.flatten();
    // Picked now, so the approval card shows what will be created.
    let (color, shape) = (p.color.unwrap_or_else(|| pick(&COLORS).into()), p.shape.unwrap_or_else(|| pick(&SHAPES).into()));
    let new = |app: &App| app.db.create_bot(&name, &color, &shape, &harness, model.as_deref(), false);
    let bot = if by_primary {
        let audit = |outcome: &str| eprintln!("bots: the primary Bot asked to create {name:?}: {outcome}");
        let r = match primary_fields(&v) {
            Ok(()) => {
                let fields = format!("name {name:?}; harness {harness}; model {}; color {color}; shape {shape}; job: {}", model.as_deref().unwrap_or("default"), job.unwrap_or("none"));
                primary_creates(&app, &name, &fields, v["run"].as_i64(), new).await
            }
            Err(e) => Err(e),
        };
        audit(&r.as_ref().map_or_else(|e| e.1.clone(), |b| format!("approved, created {}", b.id)));
        r?
    } else {
        let bot = new(&app);
        eprintln!("bots: the user created {name:?} ({})", bot.id);
        bot
    };
    app.init_bot_with_job(&bot, job);
    app.push_bot(&bot.id);
    Ok((StatusCode::CREATED, Json(app.bot_view(&bot))))
}

/// Stricter than for the user: what the card shows is exactly what is sent, nothing dropped or cut.
fn primary_fields(v: &Value) -> Result<(), ApiError> {
    let name = v["name"].as_str().unwrap_or("").trim();
    if name.chars().count() > 40 || !name.chars().all(|c| c.is_ascii_alphanumeric() || " -_".contains(c)) {
        return Err(bad("Name: up to 40 ASCII letters, digits, spaces, - or _"));
    }
    let model = v["model"].as_str().unwrap_or("").trim();
    if model.len() > 60 || !model.chars().all(|c| c.is_ascii_alphanumeric() || ".-_:/[]".contains(c)) {
        return Err(bad("Model: up to 60 ASCII letters, digits, or . - _ : / [ ]"));
    }
    if v["job"].as_str().is_some_and(|j| j.chars().any(|c| c.is_control() && c != '\n')) {
        return Err(bad("Job: no control characters but new lines"));
    }
    for (k, ok) in [("color", bot_patch(&json!({ "color": v["color"] })).ok().and_then(|p| p.color).is_some()), ("shape", SHAPES.contains(&v["shape"].as_str().unwrap_or("")))] {
        if !v[k].is_null() && !ok {
            return Err(bad(format!("Invalid {k}")));
        }
    }
    Ok(())
}

const PRIMARY_CREATES_PER_DAY: i64 = 3;
/// Approval cards a day, denied and unanswered too, so the user isn't flooded.
const PRIMARY_ASKS_PER_DAY: i64 = 6;

/// Checks, asks the user with an approval card written here, then checks again and creates.
async fn primary_creates(app: &App, name: &str, fields: &str, run: Option<i64>, new: impl FnOnce(&App) -> db::Bot) -> Result<db::Bot, ApiError> {
    // One check-and-create at a time, so two approved requests can't both pass the name or the limit.
    static CREATING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    // One request waits for the user at a time.
    static ASKING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    struct Asking;
    impl Drop for Asking {
        fn drop(&mut self) {
            ASKING.store(false, std::sync::atomic::Ordering::SeqCst);
        }
    }
    let key = |what: &str| format!("primary_{what}:{}", chrono::Utc::now().format("%Y%m%d"));
    let check = |app: &App| {
        if app.db.bots().iter().any(|b| b.name.trim().to_lowercase() == name.trim().to_lowercase()) {
            return Err(ApiError(StatusCode::CONFLICT, format!("A Bot named {name:?} already exists")));
        }
        if app.db.kv(&key("creates")).unwrap_or(0) >= PRIMARY_CREATES_PER_DAY {
            return Err(ApiError(StatusCode::TOO_MANY_REQUESTS, format!("The primary Bot may create at most {PRIMARY_CREATES_PER_DAY} Bots a day (UTC); the user can create more in the app")));
        }
        Ok(())
    };
    check(app)?;
    let primary = app.db.bots().into_iter().find(|b| b.primary).ok_or_else(|| ApiError(StatusCode::CONFLICT, "No primary Bot".into()))?;
    let caller = app.caller(&primary.id, run).map_err(bad)?;
    if ASKING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err(ApiError(StatusCode::TOO_MANY_REQUESTS, "Another Bot creation is already waiting for the user".into()));
    }
    let _asking = Asking;
    {
        let _one = CREATING.lock().unwrap_or_else(|e| e.into_inner());
        let asks = app.db.kv(&key("asks")).unwrap_or(0);
        if asks >= PRIMARY_ASKS_PER_DAY {
            return Err(ApiError(StatusCode::TOO_MANY_REQUESTS, format!("The primary Bot may ask to create Bots at most {PRIMARY_ASKS_PER_DAY} times a day (UTC)")));
        }
        app.db.set_kv(&key("asks"), asks + 1);
    }
    let origin = match caller.run.and_then(|id| app.db.message(id)) {
        Some(m) if m.role == "user" => "in the user's chat".to_string(),
        Some(m) if m.role == "routine" => "in a routine".into(),
        Some(m) if m.role == "peer" => {
            let from = m.from_bot.and_then(|id| app.db.bot(&id)).map_or("a deleted Bot".into(), |b| b.name);
            format!("in task #{} from {from}", m.id)
        }
        Some(m) => format!("in message #{}", m.id),
        None => "outside any run".into(),
    };
    let text = format!("{} asks, {origin}, to create a Bot: {fields}", primary.name);
    match app.approve(&primary, caller, &text, false, app.cfg.ask_timeout).await {
        "Approved" => {}
        "Denied" => return Err(ApiError(StatusCode::FORBIDDEN, "The user denied it: no Bot created".into())),
        _ => return Err(ApiError(StatusCode::REQUEST_TIMEOUT, "The user didn't answer: no Bot created".into())),
    }
    let _one = CREATING.lock().unwrap_or_else(|e| e.into_inner());
    check(app)?;
    app.db.set_kv(&key("creates"), app.db.kv(&key("creates")).unwrap_or(0) + 1);
    Ok(new(app))
}

async fn update_bot(State(app): State<AppState>, Path(id): Path<String>, Extension(User(user)): Extension<User>, Json(v): Json<Value>) -> Res {
    // A Bot must not change itself (its harness, model, or effort) with its token.
    if !user {
        return Err(ApiError(StatusCode::FORBIDDEN, "Only the user, logged in with AUTH_PASSWORD, can change a Bot.".into()));
    }
    let bot = need_bot(&app, &id)?;
    let mut p = bot_patch(&v)?;
    if p.harness.as_ref().is_some_and(|h| *h != bot.harness) {
        p.session_id = Some(None); // sessions don't carry across harnesses
    }
    let (place, name) = p.mate.as_ref().map_or((1, p.person.as_ref()), |(n, name)| (*n, Some(name)));
    if let Some(Some(n)) = name {
        let of = |b: &db::Bot| -> Vec<(i64, String)> {
            let more: std::collections::HashMap<i64, String> = b.people.as_deref().and_then(|p| serde_json::from_str(p).ok()).unwrap_or_default();
            b.person.iter().map(|o| (1, o.clone())).chain(more).collect()
        };
        let same = |b: &db::Bot| of(b).iter().any(|(at, o)| (b.id != id || *at != place) && o.to_lowercase() == n.to_lowercase());
        if let Some(b) = app.db.bots().iter().find(|b| same(b)) {
            return Err(ApiError(StatusCode::CONFLICT, format!("{} already has this name", b.name)));
        }
    }
    app.db.update_bot(&id, p);
    app.push_bot(&id);
    Ok(Json(app.bot_view(&need_bot(&app, &id)?)))
}

async fn delete_bot(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>) -> Res {
    bots_by_user(user)?;
    if need_bot(&app, &id)?.primary {
        return Err(bad("The primary Bot can't be deleted"));
    }
    app.delete_bot(&id);
    if let Some(screens) = &app.screens {
        screens.remove(&id).await;
    }
    Ok(Json(json!({ "ok": true })))
}

async fn remember(State(app): State<AppState>, Path(id): Path<String>, Json(v): Json<Value>) -> Res {
    app.remember(&need_bot(&app, &id)?, v["text"].as_str().unwrap_or("")).map_err(bad)?;
    Ok(Json(json!({ "ok": true })))
}

async fn mark_read(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>) -> Res {
    need_bot(&app, &id)?;
    // The user's visit, for "while you were away"; a Bot reading doesn't move it.
    if user.0 {
        app.db.set_kv(&format!("seen:{id}"), db::now());
    }
    app.db.update_bot(&id, BotPatch { unread: Some(false), ..Default::default() });
    app.push_bot(&id);
    Ok(Json(json!({ "ok": true })))
}

/// What happened since the user's last visit, if that was 30 minutes ago or more; else null.
async fn away(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    need_bot(&app, &id)?;
    let since = app.db.kv(&format!("seen:{id}")).filter(|s| db::now() - s >= 30 * 60_000);
    Ok(Json(json!(since.and_then(|s| app.db.away(&id, s)))))
}

/// `{usd}`: the Bot's daily budget, 0.01 to 10000 with at most 2 decimals; null removes it. Only the user.
async fn put_budget(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res {
    user_only(user)?;
    let bot = need_bot(&app, &id)?;
    match v.get("usd").and_then(budget_cents).ok_or_else(|| bad("usd must be a number from 0.01 to 10000 with at most 2 decimals, or null"))? {
        Some(c) => app.db.set_kv(&format!("budget:{id}"), c),
        None => app.db.del_kv(&format!("budget:{id}")),
    }
    app.push_bot(&id);
    Ok(Json(app.bot_view(&bot)))
}

/// Cents of a budget: `Some(None)` for null, None if it isn't a valid amount.
fn budget_cents(v: &Value) -> Option<Option<i64>> {
    if v.is_null() {
        return Some(None);
    }
    let usd = v.as_f64()?;
    let cents = (usd * 100.0).round();
    ((1.0..=1_000_000.0).contains(&cents) && (usd * 100.0 - cents).abs() < 1e-6).then_some(Some(cents as i64))
}

async fn stop_bot(State(app): State<AppState>, Path(id): Path<String>) -> Res {
    need_bot(&app, &id)?;
    app.stop(&id);
    Ok(Json(json!({ "ok": true })))
}

// Messages

#[derive(serde::Deserialize)]
struct MessagePage {
    around: Option<i64>,
    thread: Option<i64>,
    before: Option<i64>,
}

/// The web app's PAGE (store.svelte.ts): a shorter page is the last one.
const MESSAGE_PAGE: i64 = 200;

async fn list_messages(State(app): State<AppState>, Path(id): Path<String>, Query(page): Query<MessagePage>) -> Res {
    need_bot(&app, &id)?;
    if let Some(mid) = page.around {
        return Ok(Json(json!(app.db.message_context(&id, mid))));
    }
    if let Some(thread) = page.thread {
        return Ok(Json(json!(app.db.thread_messages(&id, thread))));
    }
    if let Some(mid) = page.before {
        return Ok(Json(json!(app.db.messages_before(&id, mid, MESSAGE_PAGE))));
    }
    Ok(Json(json!(app.db.messages(&id, MESSAGE_PAGE))))
}

/// The user's requests, each with what belongs to it (ADR 0020). For the user's pages: the titles are their words.
async fn list_threads(State(app): State<AppState>, Extension(User(user)): Extension<User>, headers: header::HeaderMap, Query(q): Query<HashMap<String, String>>) -> Res {
    if !user_view(user, &headers) {
        return Err(forbidden());
    }
    let since = q.get("since").map(|s| s.parse().map_err(|_| bad("since must be a time in milliseconds"))).transpose()?;
    let bot = q.get("bot").map(|id| need_bot(&app, id)).transpose()?.map(|b| b.id);
    let list = app.db.threads(bot.as_deref(), q.get("project").map(String::as_str), since.unwrap_or(0), db::now());
    Ok(Json(json!(list.map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't read: {e}")))?)))
}

/// What happened besides the tasks between `since` and `until` (ms; default the last 24 hours), for the Bridge: chat runs and cards.
/// With `activity` also what each run did, for the Office's replay (ADR 0034).
async fn show_day(State(app): State<AppState>, Extension(User(user)): Extension<User>, headers: header::HeaderMap, Query(q): Query<HashMap<String, String>>) -> Res {
    if !user_view(user, &headers) {
        return Err(forbidden());
    }
    let now = db::now();
    let time = |k: &str, or: i64| q.get(k).map_or(Ok(or), |s| s.parse::<i64>().ok().filter(|t| *t >= 0).ok_or_else(|| bad("since and until must be times in milliseconds")));
    let until = time("until", now)?;
    let since = time("since", (until - 24 * 3_600_000).max(0))?;
    if since > until || until - since > 7 * 24 * 3_600_000 {
        return Err(bad("since must come before until, at most 7 days"));
    }
    // The running ones first: one that ends meanwhile is then in both, never in neither.
    let mut live = app.chats_now();
    live.retain(|r| r["from"].as_i64() <= Some(until));
    let read = |e: rusqlite::Error| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't read: {e}"));
    let mut runs = app.db.chat_runs(since, until).map_err(read)?;
    live.retain(|l| !runs.iter().any(|r| r["run"] == l["run"] && r["to"].as_i64() >= Some(now)));
    // At most 1000 in all, and the ones going on are always there.
    let over = (runs.len() + live.len()).saturating_sub(1000).min(runs.len());
    runs.drain(..over);
    runs.append(&mut live);
    let mut day = json!({ "runs": runs, "cards": app.db.day_cards(since, until, now).map_err(read)? });
    if q.contains_key("activity") {
        day["activity"] = json!(app.db.activity(since, until).map_err(read)?);
    }
    Ok(Json(day))
}

fn card_closed(q: &Value) -> ApiError {
    ApiError(StatusCode::CONFLICT, if q["picked"].is_null() { "This question is closed: you wrote in the chat instead" } else { "This card was already answered" }.into())
}

/// Answers a choice or handoff card for the user: straight to the Bot that waits on it, else as a new message.
/// `update`: the Telegram button press that answers.
fn answer_card(app: &AppState, bot: &str, mid: i64, option: u64, update: Option<i64>) -> Result<db::Message, ApiError> {
    let q = match app.db.pick_question(bot, mid, option) {
        Settle::Missing => return Err(bad("No such card or option")),
        Settle::Already(q) => return Err(card_closed(&q)),
        Settle::Done(q) => q,
    };
    app.push_card(mid);
    let text = q["options"][option as usize].as_str().unwrap_or_default().to_string();
    let waiter = app.take_handoff(mid);
    let msg = app.db.add_answer(bot, &text, mid, if waiter.is_some() { "done" } else { "queued" });
    // Before the Bot starts, so that what it says goes back there.
    if let Some(u) = update {
        app.db.tg_came(u, msg.id);
    }
    app.push_message(&msg);
    match waiter {
        Some(tx) => drop(tx.send(text)),
        None => app.enqueue(msg.clone()),
    }
    Ok(msg)
}

async fn send_message(State(app): State<AppState>, Path(id): Path<String>, Extension(User(user)): Extension<User>, headers: header::HeaderMap, Json(v): Json<Value>) -> Res<(StatusCode, Json<Value>)> {
    need_bot(&app, &id)?;
    // Going on with a request, or answering what it asks, speaks for the user: a Bot could slip work into what they approved (ADR 0025).
    if !(v["thread"].is_null() && v["answer"].is_null()) && !user_view(user, &headers) {
        return Err(forbidden());
    }
    // First of all, so a refused message answers no card.
    let project = match &v["project"] {
        Value::Null => None,
        p => {
            frontend::projects::allowed(User(user), &headers, axum::http::Method::POST)?;
            if !v["thread"].is_null() || !v["answer"].is_null() {
                return Err(bad("Only a new request can choose its project"));
            }
            Some(p.as_str().ok_or_else(|| bad("project must be an id"))?)
        }
    };
    // Approval cards: only the user answers them, never a Bot with its token.
    let mid = v["answer"]["messageId"].as_i64();
    // Dropping a card that is no longer needed: nothing is sent to the Bot, unless it's waiting on it right now.
    if v["answer"]["dismiss"] == json!(true) {
        let mid = mid.ok_or_else(|| bad("messageId is required"))?;
        match app.db.dismiss_question(&id, mid, db::now()) {
            Settle::Missing => return Err(bad("No such question or handoff card")),
            Settle::Already(q) => return Err(card_closed(&q)),
            Settle::Done(_) => {}
        }
        app.push_card(mid);
        if let Some(tx) = app.take_handoff(mid) {
            let _ = tx.send("Dismissed".into());
        }
        return Ok((StatusCode::ACCEPTED, Json(json!(app.db.message(mid)))));
    }
    if let Some(q) = mid.and_then(|mid| app.db.message(mid)).and_then(|m| m.question).filter(|q| q["approval"] == json!(true)) {
        if !user {
            return Err(ApiError(StatusCode::FORBIDDEN, "Only the user, logged in with AUTH_PASSWORD, can answer an approval here. Without a password, answer in Telegram.".into()));
        }
        let option = v["answer"]["option"].as_u64().ok_or_else(|| bad("option is required"))?;
        // A page left open since before these cards asks with the ordinary confirm: its yes doesn't know how far it goes.
        if q["work"] == json!(true) && q["picked"].is_null() && option == 0 && v["answer"]["workDays"] != json!(db::WORK_DAYS) {
            let why = format!("This approval is for the whole request: every Bot on it, for {} days. Reload the app to see that before you approve.", db::WORK_DAYS);
            return Err(ApiError(StatusCode::CONFLICT, why));
        }
        let msg = app.answer_approval(&id, mid.unwrap(), option).map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
        return Ok((StatusCode::ACCEPTED, Json(json!(msg))));
    }
    // Answering a choice or handoff card: decided once, and the answer is the option's own text.
    if let Some(mid) = mid {
        let option = v["answer"]["option"].as_u64().ok_or_else(|| bad("option is required"))?;
        if option == 0 && app.db.message(mid).and_then(|m| m.question).is_some_and(|q| q["secret"].is_string()) {
            return Err(bad("Save the secret in the app: that answers this card"));
        }
        return Ok((StatusCode::ACCEPTED, Json(json!(answer_card(&app, &id, mid, option, None)?))));
    }
    let text = v["text"].as_str().map(str::trim).filter(|t| !t.is_empty()).ok_or_else(|| bad("Text is required"))?;
    let text: String = text.chars().take(100_000).collect();
    let client_id = client_id(&v)?;
    let thread = match &v["thread"] {
        Value::Null => None,
        t => Some(t.as_i64().filter(|t| app.db.has_thread(&id, *t)).ok_or_else(|| bad("No such thread in this chat"))?),
    };
    let (msg, new) = app.db.add_user_message(&id, &text, client_id, thread, project).map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows if project.is_some() => bad("That project is archived or no longer there"),
        e => ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't save: {e}")),
    })?;
    if !new {
        // Its Bot may have put it in another thread meanwhile, and the one it was sent to may have joined another.
        if msg.text != text || thread.is_some_and(|t| app.db.message(t).map_or(t, |m| m.thread) != msg.thread) {
            return Err(ApiError(StatusCode::CONFLICT, "This clientId was already used for another message".into()));
        }
        return Ok((StatusCode::ACCEPTED, Json(json!(msg))));
    }
    app.push_message(&msg);
    if project.is_some() {
        app.push_projects();
    }
    app.enqueue(msg.clone());
    Ok((StatusCode::ACCEPTED, Json(json!(msg))))
}

/// A note to a run while it works (ADR 0021): `{text, mode: live|after|restart, clientId?}`. It speaks for the user, so never a Bot.
async fn add_note(State(app): State<AppState>, Path(id): Path<i64>, Extension(User(user)): Extension<User>, headers: header::HeaderMap, Json(v): Json<Value>) -> Res<(StatusCode, Json<Value>)> {
    if !user_view(user, &headers) {
        return Err(forbidden());
    }
    let text = v["text"].as_str().map(str::trim).filter(|t| (1..=4000).contains(&t.chars().count())).ok_or_else(|| bad("text must be 1 to 4000 characters"))?;
    let mode = v["mode"].as_str().filter(|m| ["live", "after", "restart"].contains(m)).ok_or_else(|| bad("mode must be live, after or restart"))?;
    let n = app.note(id, text, mode, client_id(&v)?).map_err(|(code, why)| ApiError(StatusCode::from_u16(code).unwrap(), why))?;
    Ok((StatusCode::CREATED, Json(json!(n))))
}

/// `botctl pass <id>`: a Bot gives the user's message it is answering to its run `id` that stepped aside, as a note:
/// `{from, run, key}`. The words are the stored ones: a Bot can't write a note of its own.
async fn pass_on(State(app): State<AppState>, Path(id): Path<i64>, Json(v): Json<Value>) -> Result<String, ApiError> {
    let (bot, run) = (v["from"].as_str().unwrap_or_default(), v["run"].as_i64().unwrap_or(0));
    if !app.owns_run(bot, run, v["key"].as_str().unwrap_or_default()) {
        return Err(forbidden());
    }
    app.pass(bot, id, run).map_err(|(code, why)| ApiError(StatusCode::from_u16(code).unwrap(), why))?;
    Ok(format!("Run #{id} gets the user's message, word for word."))
}

/// The last 100 notes to a Bot's runs. The user's words: never for a Bot.
async fn list_notes(State(app): State<AppState>, Path(id): Path<String>, Extension(User(user)): Extension<User>, headers: header::HeaderMap) -> Res {
    if !user_view(user, &headers) {
        return Err(forbidden());
    }
    need_bot(&app, &id)?;
    Ok(Json(json!(app.db.notes(&id))))
}

/// The browser's own id for what it sends: posting it again, after an answer that never came, makes no second one.
fn client_id(v: &Value) -> Res<Option<&str>> {
    match v.get("clientId") {
        None | Some(Value::Null) => Ok(None),
        Some(k) => Ok(Some(k.as_str().filter(|k| (1..=64).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')).ok_or_else(|| bad("clientId must be 1-64 letters, digits, - or _"))?)),
    }
}

/// Options of `botctl delegate`, see `db::Options`.
const OPTIONS: [&str; 15] = ["title", "project", "dir", "repo", "lock", "model", "after", "continue", "urgent", "timeout", "kind", "escalate", "signal", "review", "meeting"];

// Bot to Bot: `botctl delegate` and `botctl ask`. Answers in plain text. With `wait`, the text is
// the reply. Without it, only the primary Bot doesn't wait: it has to stay free for the user.

async fn ask(State(app): State<AppState>, Json(v): Json<Value>) -> Result<String, ApiError> {
    let from = v["from"].as_str().and_then(|id| app.db.bot(id)).ok_or_else(|| bad("Unknown asking Bot (BOT_ID)"))?;
    let to_key = v["to"].as_str().map(str::trim).unwrap_or("");
    let to = &app.db.bot_named(to_key).ok_or_else(|| bad(format!("No Bot named \"{to_key}\". Run `botctl bots` to list them.")))?;
    if to.id == from.id {
        return Err(bad("You can't ask yourself"));
    }
    let text = v["text"].as_str().map(str::trim).filter(|t| !t.is_empty()).ok_or_else(|| bad("Message is required"))?;
    let caller = app.caller(&from.id, v["run"].as_i64()).map_err(bad)?;
    if app.is_nested(caller) {
        return Err(bad("You're answering a question from another task, so you can't ask other Bots. Answer with what you have."));
    }
    if !v["wait"].as_bool().unwrap_or(!from.primary || caller.worker) {
        let options = db::Options::deserialize(&v).map_err(|e| bad(format!("Bad option: {e}")))?;
        if caller.worker {
            return Err(bad("You're working on a task for another Bot, and your answer goes out when you finish. Use botctl ask --wait."));
        }
        let said = app.delegate(&from, caller, to, text, options).map_err(bad)?;
        return Ok(if app.halted() { format!("{said} The user has stopped everything: it starts only when they lift the stop.") } else { said });
    }
    if OPTIONS.iter().any(|o| v.get(*o).is_some()) {
        return Err(bad("Task options only work with botctl delegate"));
    }
    Ok(match app.ask(&from, caller, to, text, app.cfg.ask_timeout).await.map_err(bad)? {
        Some(reply) => reply,
        None if caller.worker => "Still working. Run the same command again to keep waiting.".into(),
        None => format!("{} is still working on it. Their reply will arrive later as a new message.", to.name),
    })
}

// Tasks: what Bots handed to each other.

async fn list_tasks(State(app): State<AppState>, Extension(User(user)): Extension<User>, headers: header::HeaderMap, Query(q): Query<HashMap<String, String>>) -> Res {
    let mut list = if q.contains_key("all") {
        let time = |k: &str| q.get(k).map(|s| s.parse().map_err(|_| bad("since and until must be times in milliseconds"))).transpose();
        app.all_tasks(time("since")?, time("until")?.unwrap_or(i64::MAX))
    } else {
        let (bot, does) = match (q.get("from"), q.get("bot")) {
            (Some(from), _) => (from, false),
            (_, Some(bot)) => (bot, true),
            _ => return Err(bad("from, bot, or all is required")),
        };
        app.tasks(bot, does)
    };
    if !user_view(user, &headers) {
        list.iter_mut().filter_map(Value::as_object_mut).for_each(|t| _ = t.remove("draft"));
    }
    Ok(Json(json!(list)))
}

async fn show_task(State(app): State<AppState>, Extension(User(user)): Extension<User>, headers: header::HeaderMap, Path(id): Path<i64>) -> Res {
    let mut v = json!(app.db.task(id).ok_or_else(|| not_found("Task"))?);
    v["usage"] = json!(app.db.task_usage(id));
    if user {
        v["changes"] = json!(changes::folder(&app, id).is_some());
        v["meetingId"] = json!(meeting::before(&app.db, id));
    }
    if user_view(user, &headers) {
        v["draft"] = json!(app.task_draft(id));
        v["chainOver"] = json!(app.chain_over(id));
    }
    Ok(Json(v))
}

/// What the task's Bot said while it worked, the last 200. The user's only, as the live stream is.
async fn task_messages(State(app): State<AppState>, Path(id): Path<i64>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    app.db.task(id).ok_or_else(|| not_found("Task"))?;
    Ok(Json(json!(app.db.task_messages(id, 200))))
}

/// Tokens used per Bot and harness since `since` (ms; default: the last 24 hours), optionally for one `bot` or `project` (its id, or `none`).
async fn usage(State(app): State<AppState>, Query(q): Query<HashMap<String, String>>) -> Res {
    let since = match q.get("since") {
        Some(s) => s.parse().map_err(|_| bad("since must be a time in milliseconds"))?,
        None => db::now() - 24 * 3_600_000,
    };
    Ok(Json(json!(app.db.usage(since, q.get("bot").map(String::as_str), q.get("project").map(String::as_str)))))
}

/// The last 7 days of one Bot, for its card in the Office (ADR 0030): `{done, failed, usage}`, its tasks that ended and the rows of
/// `/usage`. Only the user.
async fn week(State(app): State<AppState>, Extension(user): Extension<User>, Path(id): Path<String>) -> Res {
    user_only(user)?;
    app.db.bot(&id).ok_or_else(|| not_found("Bot"))?;
    let since = db::now() - 7 * 24 * 3_600_000;
    let (done, failed) = app.db.ended_since(&id, since).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't read the week: {e}")))?;
    Ok(Json(json!({ "done": done, "failed": failed, "usage": app.db.usage(since, Some(&id), None) })))
}

/// Numbers for the Statistics page, `?days=N` (1 to 365) and optional `bot`, `harness`, `model`, `effort`, `project`. Only the user.
async fn show_stats(State(app): State<AppState>, Extension(user): Extension<User>, Query(q): Query<HashMap<String, String>>) -> Res {
    user_only(user)?;
    let days: i64 = q.get("days").map_or(Ok(7), |d| d.parse()).map_err(|_| bad("days must be a number"))?;
    if !(1..=365).contains(&days) {
        return Err(bad("days must be 1 to 365"));
    }
    let pick = |k: &str| q.get(k).filter(|v| !v.is_empty()).cloned();
    let f = stats::Filter { bot: pick("bot"), harness: pick("harness"), model: pick("model"), effort: pick("effort"), project: pick("project") };
    let to = db::now();
    let from = to - days * 86_400_000;
    let all = tokio::task::spawn_blocking(move || {
        let mut v = stats::stats(&app.db, from, to, &f);
        let report = app.router_report(from, to, f.bot.as_deref(), f.harness.as_deref());
        if let (Some(router), Value::Object(report)) = (v["router"].as_object_mut(), report) {
            router.extend(report);
        }
        v
    });
    Ok(Json(all.await.unwrap_or_default()))
}

/// How much of each harness's usage windows is used, and for the user when they would run out: what the
/// history tells is not for a Bot, nor for anyone without a password. Harnesses that can't tell are left out.
async fn usage_limits(State(app): State<AppState>, Extension(User(user)): Extension<User>) -> Json<Value> {
    let v = tokio::task::spawn_blocking(move || {
        let list = adapters::installed().into_iter().filter_map(|h| {
            let (mut v, now) = (adapters::limits(h)?, db::now());
            if user {
                let rows = |win| app.db.readings(h, win, now - forecast::HISTORY);
                forecast::add(&mut v, &rows("five_hour"), &rows("seven_day"), now);
            }
            Some((h.to_string(), v))
        });
        Value::Object(list.collect())
    });
    Json(v.await.unwrap_or_default())
}

/// Disk, memory, last backup, Telegram: `health::check`. Only the user.
async fn health(State(app): State<AppState>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    let dir = app.cfg.data_dir.clone();
    let mut v = tokio::task::spawn_blocking(move || health::check(&dir)).await.unwrap_or_default();
    v["router"] = json!({ "error": router::load(&app.db).err().map(|e| e.to_string()) });
    v["system"] = json!(app.cfg.load.admin); // whether the System page is there
    Ok(Json(v))
}

/// The System page: for the user, never a Bot, and only of the instance that may see the whole machine.
fn system_page(app: &App, user: User) -> Result<(), ApiError> {
    user_only(user)?;
    if app.cfg.load.admin { Ok(()) } else { Err(not_found("Page")) }
}

/// Who uses the machine, `?hours=1|6|24` for averages and peaks (system.rs).
async fn show_load(State(app): State<AppState>, Extension(user): Extension<User>, Query(q): Query<HashMap<String, String>>) -> Res {
    system_page(&app, user)?;
    let hours = match q.get("hours").map_or("24", String::as_str) {
        "1" => 1,
        "6" => 6,
        "24" => 24,
        _ => return Err(bad("hours must be 1, 6 or 24")),
    };
    let v = tokio::task::spawn_blocking(move || app.meter.view(hours, &app.cfg.load, &app.mine(), &health::check(&app.cfg.data_dir)));
    Ok(Json(v.await.map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't read what the machine is doing".into()))?))
}

/// `{text}`: the suggestions explained by a local model, or null.
async fn explain_load(State(app): State<AppState>, Extension(user): Extension<User>) -> Res {
    system_page(&app, user)?;
    let a = app.clone();
    let facts = tokio::task::spawn_blocking(move || a.meter.facts(a.cfg.load.mem().map_or(0, |m| m.1))).await.ok().flatten();
    Ok(Json(json!({ "text": match facts { Some(f) => app.meter.explain(f).await, None => None } })))
}

// The model router's policy: only the user reads or changes it. A Bot must not send itself to a stronger model.

async fn get_router(State(app): State<AppState>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    let saved = app.db.router_text();
    let default = router::default_text(&app.db);
    let text = saved.clone().unwrap_or_else(|| default.to_string());
    let bots = app.db.bots();
    let shown = text.clone();
    let v = tokio::task::spawn_blocking(move || {
        let (policy, error, warnings) = match router::parse(&text) {
            Ok(p) => match p.validate(&text, &bots, &adapters::models, false) {
                Ok(w) => (Some(p), None, w),
                Err(e) => (Some(p), Some(e), vec![]),
            },
            Err(e) => (None, Some(e), vec![]),
        };
        let list: Vec<Value> = bots.iter().map(|b| {
            let levels = policy.as_ref().and_then(|p| p.levels().get(&b.harness));
            let levels: serde_json::Map<String, Value> = levels.into_iter().flatten().map(|(l, t)| (l.clone(), json!({ "model": t.model, "effort": t.effort }))).collect();
            json!({ "id": b.id, "name": b.name, "harness": b.harness, "routed": policy.as_ref().is_some_and(|p| p.routes(b)), "levels": levels })
        }).collect();
        json!({
            "text": text, "saved": saved.is_some(), "enabled": policy.as_ref().is_some_and(|p| p.enabled()), "valid": error.is_none(),
            "error": error.as_ref().map(|e| e.message.clone()), "line": error.as_ref().and_then(|e| e.line), "warnings": warnings,
            "defaults": default, "bots": list,
        })
    });
    let mut v = v.await.map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't read the policy".into()))?;
    // Version, mode, quota readings and prices: from the v2 policy, or its defaults where there is none.
    let v2 = match router::parse(&shown) {
        Ok(router::Any::V2(p)) => Some(*p),
        _ => None,
    };
    v["version"] = json!(if v2.is_some() { 2 } else { 1 });
    v["shadow"] = json!(v2.as_ref().is_some_and(|p| p.shadow_mode));
    let p = v2.unwrap_or_default();
    v["quota"] = app.router_quota(&p);
    let mut prices: std::collections::BTreeMap<String, router::Price> = router::prices_default().into_iter().map(|(m, p)| (m.to_string(), p)).collect();
    prices.extend(p.prices.clone());
    v["prices"] = json!(prices.into_iter().map(|(m, x)| json!({
        "model": m, "input": x.input, "output": x.output, "cacheRead": x.cache_read, "cacheWrite": x.cache_write,
        "verified": x.verified, "source": x.source, "override": p.prices.contains_key(&m),
    })).collect::<Vec<_>>());
    v["week"] = json!(app.db.claude_week().map(|(u, at)| json!({ "utilization": u, "resetsAt": at })));
    let proposals: Vec<Value> = app.db.proposals(db::now() - router::tuning::WINDOW).into_iter().map(|p| {
        let mut v = json!(p);
        v["stats"] = serde_json::from_str(&p.stats).unwrap_or(Value::Null);
        v
    }).collect();
    v["proposals"] = json!(proposals);
    v["history"] = json!(app.db.policy_history(20).into_iter().map(|(id, source, note, at)| json!({ "id": id, "source": source, "note": note, "createdAt": at })).collect::<Vec<_>>());
    Ok(Json(v))
}

/// `{text}` saves a policy, all or nothing, after checking it against the Bots and the models each harness lists now;
/// `{text: null}` goes back to the built-in one (off). 400 says what is wrong and on which line.
async fn put_router(State(app): State<AppState>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let fail = |e: ApiError| (e.0, Json(json!({ "error": e.1 })));
    user_only(user).map_err(fail)?;
    let text = match &v["text"] {
        Value::Null => None,
        Value::String(t) => Some(t.clone()),
        _ => return Err(fail(bad("text must be the policy as TOML, or null for the default"))),
    };
    if let Some(text) = &text {
        let bots = app.db.bots();
        let t = text.clone();
        let checked = tokio::task::spawn_blocking(move || router::parse(&t).and_then(|p| p.validate(&t, &bots, &adapters::models, true)));
        if let Err(e) = checked.await.map_err(|_| fail(bad("Couldn't check the policy")))? {
            return Err((StatusCode::BAD_REQUEST, Json(json!({ "error": e.to_string(), "line": e.line }))));
        }
    }
    app.db.set_router_text(text.as_deref(), "user", None).map_err(|e| fail(ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't save: {e}"))))?;
    get_router(State(app), Extension(user)).await.map_err(fail)
}

/// The v1 policy in force (or `{text}`) written as a v2 one in shadow mode, for the user to read and save. Saves nothing.
async fn convert_router(State(app): State<AppState>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res {
    user_only(user)?;
    let text = match &v["text"] {
        Value::String(t) if t.len() <= router::MAX_TEXT => t.clone(),
        Value::Null => app.db.router_text().unwrap_or_else(|| router::default_text(&app.db).to_string()),
        _ => return Err(bad("text must be a v1 policy")),
    };
    if !matches!(router::parse(&text), Ok(router::Any::V1(_))) {
        return Err(bad("Only a valid v1 policy can be converted"));
    }
    let (text, warnings) = router::convert_v1(&text).map_err(|e| bad(e.to_string()))?;
    Ok(Json(json!({ "text": text, "warnings": warnings })))
}

/// Puts a version from the history back in force, checked like a save (the Bots or the models may have changed since).
async fn restore_router(State(app): State<AppState>, Extension(user): Extension<User>, Path(id): Path<i64>) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let fail = |e: ApiError| (e.0, Json(json!({ "error": e.1 })));
    user_only(user).map_err(fail)?;
    let text = app.db.policy_version(id).ok_or_else(|| fail(not_found("Version")))?;
    if let Some(t) = text.clone() {
        let bots = app.db.bots();
        let checked = tokio::task::spawn_blocking(move || router::parse(&t).and_then(|p| p.validate(&t, &bots, &adapters::models, true)));
        if let Err(e) = checked.await.map_err(|_| fail(bad("Couldn't check the policy")))? {
            return Err((StatusCode::CONFLICT, Json(json!({ "error": format!("Version #{id} isn't valid now: {e}"), "line": e.line }))));
        }
    }
    let note = format!("version #{id}");
    app.db.set_router_text(text.as_deref(), "restore", Some(&note)).map_err(|e| fail(ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't save: {e}"))))?;
    get_router(State(app), Extension(user)).await.map_err(fail)
}

/// `{action: "approve" | "reject"}` on one of tuning's proposals. Approve applies it to the policy as it is now.
async fn decide_proposal(State(app): State<AppState>, Extension(user): Extension<User>, Path(id): Path<i64>, Json(v): Json<Value>) -> Res {
    user_only(user)?;
    let action = v["action"].as_str().unwrap_or_default().to_string();
    let done = tokio::task::spawn_blocking(move || app.decide_proposal(id, &action)).await;
    match done.map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't decide".into()))? {
        Ok(message) => Ok(Json(json!({ "message": message }))),
        Err((code, e)) => Err(ApiError(StatusCode::from_u16(code).unwrap_or(StatusCode::CONFLICT), e)),
    }
}

/// Skills and MCP servers of a harness, `?harness=<name>`: names only, never their config.
async fn tools(Query(q): Query<HashMap<String, String>>) -> Res {
    let adapter = q.get("harness").and_then(|h| adapters::get(h)).ok_or_else(|| not_found("Harness"))?;
    Ok(Json(tokio::task::spawn_blocking(move || adapter.tools()).await.unwrap_or_default()))
}

// Settings: only the user, never a Bot with its token, reads or changes them.

fn user_only(User(user): User) -> Result<(), ApiError> {
    if user { Ok(()) } else { Err(forbidden()) }
}

fn forbidden() -> ApiError {
    ApiError(StatusCode::FORBIDDEN, "Only the user, logged in with AUTH_PASSWORD, can do this.".into())
}

/// The live stream and drafts: the user's pages, never a Bot's token. Without AUTH_PASSWORD nobody
/// is identified (the page sends nothing), so only a request with a Bearer token is refused.
fn user_view(user: bool, headers: &header::HeaderMap) -> bool {
    let bearer = || headers.get(header::AUTHORIZATION).and_then(|h| h.to_str().ok()).and_then(|h| credentials(h, "Bearer")).is_some();
    user || (PASSWORD.get().unwrap().is_empty() && !bearer())
}

fn settings_view(app: &App) -> Json<Value> {
    Json(json!({ "settings": settings::list(&app.db), "telegram": { "on": telegram::ON.load(std::sync::atomic::Ordering::Relaxed) } }))
}

async fn get_settings(State(app): State<AppState>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    Ok(settings_view(&app))
}

/// `{key: value}`, null removes the saved value. All of it is checked before anything is saved.
async fn put_settings(State(app): State<AppState>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res {
    user_only(user)?;
    let list = settings::parse(&v).map_err(bad)?;
    // A stop and what it cancels are one step: no lift comes between them.
    let _turn = app.stops.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let before: Vec<i64> = list.iter().map(|(k, _)| settings::get(&app.db, k)).collect();
    app.save_settings(&list).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't save: {e}")))?;
    for ((key, _), old) in list.iter().zip(&before) {
        eprintln!("settings: {key} {old} -> {}", settings::get(&app.db, key));
    }
    // Turned on, the stop also ends what is open, as Telegram's /stop does.
    if list.iter().zip(&before).any(|((k, _), old)| *k == "halted" && *old == 0) && app.halted() {
        telegram::stop_all(&app);
    }
    if list.iter().any(|(k, _)| k.starts_with("night_")) {
        night::WAKE.notify_one();
    }
    app.send(json!({ "type": "settings" }));
    Ok(settings_view(&app))
}

/// Also a chat's run that stepped aside: by its Bot, or by the user.
async fn cancel_task(State(app): State<AppState>, Path(id): Path<i64>, Extension(User(user)): Extension<User>, headers: header::HeaderMap, body: Option<Json<Value>>) -> Res {
    let from = body.as_ref().and_then(|Json(v)| v["from"].as_str());
    let Some(task) = app.db.task(id) else {
        if from.is_none() && !user_view(user, &headers) {
            return Err(forbidden());
        }
        return if app.cancel_aside(id, from) { Ok(Json(json!({ "ok": true, "aside": true }))) } else { Err(not_found("Task")) };
    };
    if from.is_some_and(|from| from != task.asker_id) {
        return Err(bad("Only the Bot that asked for this task can cancel it"));
    }
    if body.as_ref().is_some_and(|Json(v)| v["queued"] == true) {
        return if app.cancel_queued(id) { Ok(Json(json!({ "ok": true }))) } else { Err(not_queued()) };
    }
    app.cancel(id).map_err(bad)?;
    Ok(Json(json!({ "ok": true })))
}

/// A queued task goes before the others. Only the user.
async fn top_task(State(app): State<AppState>, Path(id): Path<i64>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    app.db.task(id).ok_or_else(|| not_found("Task"))?;
    let moved = app.to_top(id).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't move it: {e}")))?;
    if moved { Ok(Json(json!({ "ok": true }))) } else { Err(not_queued()) }
}

fn not_queued() -> ApiError {
    ApiError(StatusCode::CONFLICT, "It isn't in the queue any more".into())
}

/// A finished task again, as a new task: `{text?}` replaces its text. Only the user.
async fn retry_task(State(app): State<AppState>, Path(id): Path<i64>, Extension(user): Extension<User>, body: axum::body::Bytes) -> Res<(StatusCode, Json<Value>)> {
    user_only(user)?;
    // Read here, after the check: no body, `{}`, or `{text}`.
    let body: Value = if body.is_empty() { Value::Null } else { serde_json::from_slice(&body).map_err(|_| bad("Body must be JSON"))? };
    let task = app.db.task(id).ok_or_else(|| not_found("Task"))?;
    if task.finished_at.is_none() {
        return Err(ApiError(StatusCode::CONFLICT, "Task is still open".into()));
    }
    let text = match &body["text"] {
        Value::Null => None,
        Value::String(t) if (1..=100_000).contains(&t.trim().chars().count()) => Some(t.trim().to_string()),
        _ => return Err(bad("text must be 1 to 100000 characters")),
    };
    let new = app.retry_task(&task, text).map_err(bad)?;
    Ok((StatusCode::CREATED, Json(json!({ "id": new }))))
}

/// Takes failures out of the Office: `{runs: [{bot, run}]}`, `run` a task or the message a chat answered. Only the user.
async fn dismiss_failed(State(app): State<AppState>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res {
    user_only(user)?;
    let runs: Option<Vec<_>> = v["runs"].as_array().filter(|l| (1..=1000).contains(&l.len())).and_then(|l| l.iter().map(|x| Some((x["bot"].as_str()?.to_string(), x["run"].as_i64()?))).collect());
    let runs = runs.ok_or_else(|| bad("runs must be 1 to 1000 of {bot, run}"))?;
    if let Some((bot, _)) = runs.iter().find(|(bot, _)| app.db.bot(bot).is_none()) {
        return Err(not_found(&format!("Bot {bot}")));
    }
    app.dismiss_failed(&runs).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't save: {e}")))?;
    Ok(Json(json!({ "ok": true })))
}

/// The milestones of the Office's bookcase (ADR 0030): `{jobs, reviews}`, each `{count, marks: [{n, at}]}`. `at`: when the
/// n-th one ended, null before that. Counted from the tasks at each call: none is ever deleted, so a date stays.
async fn milestones(State(app): State<AppState>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    let (jobs, reviews) = app.db.ended_well().map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't read the milestones: {e}")))?;
    let of = |ends: Vec<i64>, marks: &[usize]| json!({ "count": ends.len(), "marks": marks.iter().map(|n| json!({ "n": n, "at": ends.get(n - 1) })).collect::<Vec<_>>() });
    Ok(Json(json!({ "jobs": of(jobs, &[100, 500, 1000, 2500, 5000, 10_000]), "reviews": of(reviews, &[10, 50, 100]) })))
}

/// The screen in the Office's Business room (ADR 0030): how many tasks were finished and failed in each day, `[{from, done, failed}]`.
/// `?from=<ms>,<ms>,…`: when each day begins, the oldest first, 31 at most. The page says it, as its midnight isn't the server's.
/// The last one has no end. Numbers only, and only for the user.
async fn ended(State(app): State<AppState>, Extension(user): Extension<User>, Query(q): Query<HashMap<String, String>>) -> Res {
    user_only(user)?;
    let days: Vec<i64> = q.get("from").and_then(|v| v.split(',').take(32).map(|x| x.parse().ok()).collect()).unwrap_or_default();
    if days.is_empty() || days.len() > 31 || !days.is_sorted_by(|a, b| a < b) {
        return Err(bad("from must be 1 to 31 times in milliseconds, the oldest first"));
    }
    let mut sums = vec![(0, 0); days.len()];
    for (at, done) in app.db.ends_since(days[0]).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't read the days: {e}")))? {
        let day = &mut sums[days.partition_point(|from| *from <= at) - 1];
        *(if done { &mut day.0 } else { &mut day.1 }) += 1;
    }
    Ok(Json(json!(days.iter().zip(sums).map(|(from, (done, failed))| json!({ "from": from, "done": done, "failed": failed })).collect::<Vec<_>>())))
}

/// The Bot running a routed task asks for a stronger model: `botctl escalate`. Once per task; the task goes on one
/// level up when it's done, if the policy and its caps allow. `{from, reason}`.
/// With a v2 policy `{signal}` says why: `explicit_request` (default) or `complexity_limit`; an error a stronger model
/// doesn't fix is 422. In shadow mode the signal is only recorded.
async fn escalate_task(State(app): State<AppState>, Path(id): Path<i64>, Json(v): Json<Value>) -> Result<String, ApiError> {
    let (_, reason) = running_task(&app, id, &v, "reason")?;
    let code = v["signal"].as_str().unwrap_or("explicit_request");
    if router::IGNORED.contains(&code) {
        return Err(ApiError(StatusCode::UNPROCESSABLE_ENTITY, "Not a reason for a stronger model: retry, or report it".into()));
    }
    if !["explicit_request", "complexity_limit"].contains(&code) {
        return Err(bad("signal must be explicit_request or complexity_limit"));
    }
    let conflict = |m: &str| ApiError(StatusCode::CONFLICT, m.into());
    let route = app.db.route(id);
    if let Ok(router::Any::V2(p)) = router::load(&app.db) {
        if route.as_ref().is_some_and(|r| r.source == "shadow") {
            app.db.add_signal(id, code, Some(&reason), "bot").map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            return Ok("Noted (shadow: the model won't change). Go on with the task.".into());
        }
        if !route.is_some_and(|r| r.routed()) || !p.enabled {
            return Err(conflict("This task isn't routed: its model was set by hand or by the Bot"));
        }
        if !app.db.ask_up_signal(id, code, &reason) {
            return Err(conflict("Already asked for this task"));
        }
        return Ok("Noted. Finish your turn now and say where you stopped: the task goes on with a stronger model if the router allows it.".into());
    }
    if !route.is_some_and(|r| r.routed()) {
        return Err(conflict("This task isn't routed: its model was set by hand or by the Bot"));
    }
    if !app.db.ask_up(id, &reason) {
        return Err(conflict("Already asked for this task"));
    }
    Ok("Noted. Finish your turn now and say where you stopped: the task goes on with a stronger model if the router allows it.".into())
}

/// The task, if it's running and the asking Bot (`from`) runs it, and the text of `field`: 1 to 300 characters, plain.
fn running_task(app: &AppState, id: i64, v: &Value, field: &str) -> Result<(db::Task, String), ApiError> {
    let text = v[field].as_str().map(|r| r.split_whitespace().collect::<Vec<_>>().join(" ")).unwrap_or_default();
    if !(1..=300).contains(&text.chars().count()) || text.chars().any(char::is_control) {
        return Err(bad("Say why in 1 to 300 characters of plain text"));
    }
    let task = app.db.task(id).ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Only inside a task: this run isn't one".into()))?;
    if v["from"].as_str() != Some(task.bot_id.as_str()) {
        return Err(ApiError(StatusCode::FORBIDDEN, format!("Task #{id} isn't yours")));
    }
    if task.status != "running" {
        return Err(ApiError(StatusCode::CONFLICT, "Only while the task runs".into()));
    }
    Ok((task, text))
}

/// The Bot running a task reports a failure (`botctl signal`): `{from, code, detail}`. Only recorded: it counts when the
/// asker sends the next `--continue` (router v2, spec 31 §4.6). Never escalates by itself.
async fn signal_task(State(app): State<AppState>, Path(id): Path<i64>, Json(v): Json<Value>) -> Result<String, ApiError> {
    let (_, detail) = running_task(&app, id, &v, "detail")?;
    let code = v["code"].as_str().unwrap_or("");
    // `review_rejected` is the asker's: a Bot doesn't judge its own work.
    if code != "tests_failed" && !router::IGNORED.contains(&code) {
        return Err(bad(format!("code must be one of: tests_failed, {}", router::IGNORED.join(", "))));
    }
    app.db.add_signal(id, code, Some(&detail), "bot").map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok("Noted.".into())
}

/// What a step of a line says of the work (`botctl verdict`, ADR 0033): `{from, key, code, note}`. A review says one of the
/// four codes, a work only `blocked`. The last one before the run ends counts, if it ends well.
async fn give_verdict(State(app): State<AppState>, Path(id): Path<i64>, Json(v): Json<Value>) -> Result<String, ApiError> {
    let (task, note) = running_task(&app, id, &v, "note")?;
    if !app.owns_run(&task.bot_id, id, v["key"].as_str().unwrap_or_default()) {
        return Err(ApiError(StatusCode::FORBIDDEN, "Only the run that does this task can say it".into()));
    }
    let conflict = |m: &str| ApiError(StatusCode::CONFLICT, m.into());
    if task.line.is_none() {
        return Err(conflict("This task isn't part of a line: say it in your answer"));
    }
    let code = v["code"].as_str().unwrap_or("");
    if !["approved", "minor", "changes", "blocked"].contains(&code) {
        return Err(bad("The verdict must be approved, minor, changes, or blocked"));
    }
    if !task.review && code != "blocked" {
        return Err(conflict("You did the work, so you can only say blocked: the review judges it"));
    }
    let dir = std::path::PathBuf::from(task.dir.unwrap_or_default());
    let (head, dirty) = tokio::task::spawn_blocking(move || {
        let out = |args: &[&str]| runner::git(&dir, args).map(|o| String::from_utf8_lossy(&o).trim().to_string());
        if !runner::own_repo(&dir) {
            return (None, None);
        }
        (out(&["rev-parse", "--verify", "HEAD"]).filter(|h| !h.is_empty()), out(&["status", "--porcelain"]).map(|s| !s.is_empty()))
    }).await.unwrap_or_default();
    if !app.verdict(id, &json!({ "code": code, "note": note, "head": head, "dirty": dirty, "at": db::now() })) {
        return Err(conflict("Only while the task runs"));
    }
    Ok("Noted. It counts when you finish your turn.".into())
}

/// The user lets a chain over its hard budget go on: `{extra_usd}` more than it cost so far. Only the user.
async fn allow_budget(State(app): State<AppState>, Extension(user): Extension<User>, Path(id): Path<i64>, Json(v): Json<Value>) -> Res {
    user_only(user)?;
    let extra = v["extra_usd"].as_f64().filter(|x| x.is_finite() && *x > 0.0 && *x <= 1000.0).ok_or_else(|| bad("extra_usd must be a number of dollars, more than 0 and at most 1000"))?;
    app.db.task(id).ok_or_else(|| ApiError(StatusCode::NOT_FOUND, format!("No task #{id}")))?;
    let root = app.db.chain_root(id);
    let allowed = app.chain_cost(root) + extra;
    app.db.set_kv(&format!("budget_allow:{root}"), (allowed * 100.0).round() as i64);
    Ok(Json(json!({ "root": root, "allowedUsd": allowed })))
}

// Screens: the live view of a Bot's screen. Opening it starts the screen.

async fn screen_info(State(app): State<AppState>, Extension(User(user)): Extension<User>, Path(id): Path<String>, headers: header::HeaderMap) -> Res {
    // The URL carries the screen's token: a Bot must not take another Bot's screen.
    if !user_view(user, &headers) {
        return Err(forbidden());
    }
    need_bot(&app, &id)?;
    let off = || ApiError(StatusCode::NOT_FOUND, "Screens are off on this server. Install Xvfb, openbox, and voxl.".into());
    let screens = app.screens.as_ref().filter(|_| screen::on_path("voxl")).ok_or_else(off)?;
    let info = screens.ensure(&id, |b| app.uses_screen(b)).await;
    let info = info.ok_or_else(|| ApiError(StatusCode::SERVICE_UNAVAILABLE, "All screens are in use. Try again when a Bot finishes.".into()))?;
    // The proxy in front serves /screen/<port>/ from that local voxl port.
    Ok(Json(json!({ "url": format!("/screen/{}/?token={}", info.port, info.token) })))
}

// A Bot's command needs the screen: starts it, and says how to reach it as KEY=value lines.
// Only a run that holds its Bot's screen may ask, with the key of that run.

async fn screen_env(State(app): State<AppState>, Json(v): Json<Value>) -> Result<String, ApiError> {
    let (bot, run, key) = (v["from"].as_str().unwrap_or_default(), v["run"].as_i64().unwrap_or(0), v["key"].as_str().unwrap_or_default());
    let screens = app.screens.as_ref().ok_or_else(|| bad("This server has no screens."))?;
    if !app.owns_screen(bot, run, key) {
        return Err(ApiError(StatusCode::FORBIDDEN, "This run has no screen. Use the browser you were given.".into()));
    }
    let info = screens.ensure(bot, |id| app.uses_screen(id)).await;
    let info = info.ok_or_else(|| ApiError(StatusCode::SERVICE_UNAVAILABLE, "No screen is free: all are in use by working Bots. Wait a minute and run the command again.".into()))?;
    Ok(info.env())
}

/// The Bot that asks and its run, from `{from, run, key}`: the key proves them, since anyone can write an id (ADR 0025).
fn asking(app: &App, v: &Value) -> Result<(db::Bot, runner::Caller), ApiError> {
    let run = v["run"].as_i64().unwrap_or(0);
    let bot = v["from"].as_str().and_then(|id| app.db.bot(id)).filter(|b| app.owns_run(&b.id, run, v["key"].as_str().unwrap_or_default()));
    let bot = bot.ok_or_else(|| ApiError(StatusCode::FORBIDDEN, "Only a Bot's own run can do this, with botctl and while it works.".into()))?;
    let caller = app.caller(&bot.id, Some(run)).map_err(bad)?;
    Ok((bot, caller))
}

// A Bot hands its screen to the user: `botctl handoff`. Waits for "Done".

async fn handoff(State(app): State<AppState>, Json(v): Json<Value>) -> Result<String, ApiError> {
    let (bot, caller) = asking(&app, &v)?;
    let text = v["text"].as_str().map(str::trim).filter(|t| !t.is_empty()).ok_or_else(|| bad("Say what you need"))?;
    let text: String = text.chars().take(300).collect();
    if !app.can_hand_off(caller) {
        return Err(bad("This run has no screen that the user can take over. Say in your answer what you need from them."));
    }
    let q = json!({ "title": text, "options": ["Done", "I can't right now"], "handoff": true });
    Ok(answered(app.handoff(&bot, caller, q, app.cfg.ask_timeout).await, caller.worker))
}

/// What the Bot that asked with a handoff card hears.
fn answered(answer: Option<String>, worker: bool) -> String {
    match answer {
        Some(answer) => format!("The user answered: {answer}"),
        None if worker => "The user hasn't answered yet. Run the same command again to keep waiting, or finish and say what you need.".into(),
        None => "The user hasn't answered yet. Stop here and tell them in one line what you need. You'll get their answer as a new message.".into(),
    }
}

// A Bot asks the user before a risky action: `botctl approve`. Says Approved, Denied, or No answer.

async fn approve(State(app): State<AppState>, Json(v): Json<Value>) -> Result<String, ApiError> {
    let (bot, caller) = asking(&app, &v)?;
    let text = v["text"].as_str().map(str::trim).filter(|t| !t.is_empty()).ok_or_else(|| bad("Say what you will do"))?;
    // Never cut: the user would approve a text that isn't the one the Bot asked with.
    if text.chars().count() > 300 {
        return Err(bad("Too long to approve: say what you will do in at most 300 characters, and ask again"));
    }
    let work = v["work"] == json!(true);
    if work && (caller.worker || !caller.run.is_some_and(|run| app.db.asked_by_user(run))) {
        return Err(bad("Only the chat that got the user's request can ask for all of it. Ask for this one step, without --work"));
    }
    Ok(app.approve(&bot, caller, text, work, app.cfg.ask_timeout).await.into())
}

/// `botctl approved`: what the user approved in advance for the request this run works on, as they read it (ADR 0025).
async fn approved(State(app): State<AppState>, Query(p): Query<HashMap<String, String>>) -> Result<String, ApiError> {
    let run = p.get("run").and_then(|r| r.parse().ok()).ok_or_else(|| bad("Only while you work on a message or a task"))?;
    app.caller(p.get("from").map_or("", String::as_str), Some(run)).map_err(bad)?;
    let grants = app.db.message(run).map(|m| app.db.grants(m.thread, db::now())).unwrap_or_default();
    if grants.is_empty() {
        return Ok("Nothing approved in advance for this request.".into());
    }
    let day = |ms: &Value| chrono::DateTime::from_timestamp_millis(ms.as_i64().unwrap_or(0)).unwrap_or_default().with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M").to_string();
    let line = |m: db::Message| {
        let q = m.question.unwrap_or_default();
        format!("#{}, approved {}, valid until {}:\n{}", m.id, day(&q["answeredAt"]), day(&q["until"]), q["title"].as_str().unwrap_or(""))
    };
    Ok(format!("The user approved, for this whole request and only what is written here:\n\n{}", grants.into_iter().map(line).collect::<Vec<_>>().join("\n\n")))
}

/// The user takes back an approval for a whole request. It stops no command that already runs.
async fn withdraw(State(app): State<AppState>, Path(id): Path<i64>, Extension(user): Extension<User>) -> Result<StatusCode, ApiError> {
    user_only(user)?;
    if !app.db.withdraw(id, db::now()) {
        return Err(ApiError(StatusCode::CONFLICT, "This approval is over already".into()));
    }
    app.push_card(id);
    Ok(StatusCode::NO_CONTENT)
}

// Version and updates (deploy/update): the user starts one in the app; a Bot only through an approval card.

/// `/healthz?exe`: /proc/<botd>/exe is closed to the deploy script too, so botd tells it which binary runs.
/// Only for a loopback Host (a proxy in front could otherwise publish it). Hashed on the first ask that works.
async fn healthz(uri: axum::http::Uri, headers: axum::http::HeaderMap) -> Response {
    static EXE: OnceLock<String> = OnceLock::new();
    if uri.query() != Some("exe") {
        return Json(json!({ "ok": true })).into_response();
    }
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    let name = host.strip_prefix('[').and_then(|h| h.split_once(']')).map_or_else(|| host.split(':').next().unwrap_or(""), |(n, _)| n);
    if !["127.0.0.1", "localhost", "::1"].contains(&name) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let hash = || std::fs::read("/proc/self/exe").map(|b| login::sha256(&b).iter().map(|x| format!("{x:02x}")).collect::<String>());
    // A failed read is not kept: the next ask tries again.
    let exe = tokio::task::spawn_blocking(move || cached(&EXE, hash)).await;
    match exe {
        Ok(Ok(exe)) => Json(json!({ "ok": true, "pid": std::process::id(), "exe": exe })).into_response(),
        _ => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

/// The value in `cell`, or what `f` gives, kept only when it worked.
fn cached<E>(cell: &OnceLock<String>, f: impl FnOnce() -> Result<String, E>) -> Result<String, E> {
    match cell.get() {
        Some(v) => Ok(v.clone()),
        None => f().map(|v| cell.get_or_init(|| v).clone()),
    }
}

fn updater() -> Result<&'static update::Updater, ApiError> {
    update::get().ok_or_else(|| ApiError(StatusCode::SERVICE_UNAVAILABLE, "Updates are off on this server: set UPDATE_DIR and update.conf (deploy/update/README.md).".into()))
}

/// `{commit, update: {available, tip, count, commits, checked_at, error?} | null, state: {phase, ...} | null, running}`;
/// `running` is the number of tasks an update's restart would interrupt.
async fn version(State(app): State<AppState>, Extension(User(user)): Extension<User>) -> Json<Value> {
    let up = update::get();
    let check = match up {
        Some(u) => Some(u.check().await),
        None => None,
    };
    Json(json!({ "commit": update::commit(), "update": check, "state": up.map(|u| update_view(&app, u, user)), "running": app.db.running_tasks() }))
}

async fn update_state(State(app): State<AppState>, Extension(User(user)): Extension<User>) -> Res {
    let up = updater()?;
    let mut v = update_view(&app, up, user);
    if let Some(armed) = up.armed().await {
        v["armed"] = armed;
    }
    Ok(Json(v))
}

/// The phase; for the user also why it failed: the log may hold paths, so it isn't for a Bot's token.
fn update_view(app: &App, up: &update::Updater, user: bool) -> Value {
    let mut v = up.state();
    if user {
        up.add_reason(&mut v, &recall::secret_values(app));
    }
    v
}

/// `{expect: <full sha of origin/main the user saw>}`. Only the user: a Bot goes through `botctl update`.
async fn update_start(Extension(User(user)): Extension<User>, Json(v): Json<Value>) -> Res<(StatusCode, Json<Value>)> {
    if !user {
        return Err(ApiError(StatusCode::FORBIDDEN, "Only the user, logged in with AUTH_PASSWORD, can start an update. A Bot uses `botctl update`.".into()));
    }
    let up = updater()?;
    let sha = v["expect"].as_str().unwrap_or_default();
    if !update::is_sha(sha, 40) {
        return Err(bad("expect must be the full sha of origin/main"));
    }
    up.start(sha).map_err(|e| ApiError(StatusCode::CONFLICT, e.into()))?;
    Ok((StatusCode::ACCEPTED, Json(up.state())))
}

/// `botctl update`: an approval card with the commit and the number of changes, written here, not by the Bot.
/// Only "Approve" starts it; a no or no answer arms nothing.
async fn update_ask(State(app): State<AppState>, Json(v): Json<Value>) -> Result<String, ApiError> {
    let (bot, caller) = asking(&app, &v)?;
    let up = updater()?;
    let check = up.check().await;
    if let Some(e) = check["error"].as_str() {
        return Err(ApiError(StatusCode::CONFLICT, format!("Can't update: {e}")));
    }
    let (Some(tip), Some(count)) = (check["tip"].as_str(), check["count"].as_u64()) else {
        return Err(ApiError(StatusCode::CONFLICT, "Can't update: no origin/main".into()));
    };
    if count == 0 {
        return Ok(format!("Already up to date ({}).", &tip[..7]));
    }
    let (plural, running) = (|n: i64| if n == 1 { "" } else { "s" }, app.db.running_tasks());
    let interrupted = if running > 0 { format!("; {running} task{} running now would be interrupted", plural(running)) } else { String::new() };
    let text = format!("Update SuperBot to {} ({count} new commit{}{interrupted})", &tip[..7], plural(count as i64));
    let answer = app.approve(&bot, caller, &text, false, app.cfg.ask_timeout).await;
    if answer != "Approved" {
        return Err(ApiError(StatusCode::CONFLICT, format!("{answer}: nothing armed.")));
    }
    up.start(tip).map_err(|e| ApiError(StatusCode::CONFLICT, e.into()))?;
    Ok(format!("Approved. Preparing {}: build and tests take 10-20 minutes, then it installs when no Bot is working. `botctl update --check` shows the phase.", &tip[..7]))
}

// Routines

async fn list_routines(State(app): State<AppState>, Path(id): Path<String>) -> Res {
    need_bot(&app, &id)?;
    // Off the async threads: a schedule that comes once a year takes a while to look for.
    let list = tokio::task::spawn_blocking(move || {
        let view = |r: db::Routine| {
            let mut v = json!(r);
            v["next_run_at"] = json!(r.enabled.then(|| r.once_at.or_else(|| cron::next_runs(&r.cron, 1).ok()?.first().copied())).flatten());
            v["last_run"] = json!(app.db.routine_runs(&r.id, 1).first().map(|l| json!({ "at": l["at"], "status": l["status"] })));
            v
        };
        app.db.routines(Some(&id)).into_iter().map(view).collect::<Vec<_>>()
    });
    Ok(Json(json!(list.await.map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't read the routines".into()))?)))
}

/// Who may create, change or delete a routine of the Bot `owner`: the user; a run of that Bot or of the primary one, with its key.
/// Without AUTH_PASSWORD the user's page sends nothing, so whoever says it is a Bot is taken for one. The Bot, if it's one.
fn may_change_routines(app: &App, User(user): User, headers: &header::HeaderMap, v: &Value, owner: &str) -> Result<Option<(db::Bot, runner::Caller)>, ApiError> {
    if user || (v["from"].is_null() && user_view(user, headers)) {
        return Ok(None);
    }
    let (bot, caller) = asking(app, v)?;
    if bot.primary || bot.id == owner {
        return Ok(Some((bot, caller)));
    }
    Err(ApiError(StatusCode::FORBIDDEN, "This routine is another Bot's: only that Bot, the primary Bot or the user can change it.".into()))
}

/// The command `new` would run by itself, if it isn't the one of `old`: only the user may add it, or a Bot whose card they approve
/// (ADR 0039). The card is written here, and shows all of the command. Waits for the answer.
async fn approve_check(app: &App, user: User, who: &Option<(db::Bot, runner::Caller)>, old: &db::Routine, new: &db::Routine) -> Result<Option<String>, ApiError> {
    let Some(cmd) = new.check_cmd.clone().filter(|_| new.check_cmd != old.check_cmd) else { return Ok(None) };
    let Some((bot, caller)) = who else { return user_only(user).map(|_| Some(cmd)) };
    let cron = new.cron.split_whitespace().collect::<Vec<_>>().join(" ");
    let text = format!("Routine \"{}\": run this command by itself, on schedule \"{cron}\", with your account and no Bot:\nCommand: {cmd}", webhook::plain_line(&new.name));
    match app.approve(bot, *caller, &text, false, app.cfg.ask_timeout).await {
        "Approved" => Ok(Some(cmd)),
        answer => Err(ApiError(StatusCode::CONFLICT, format!("{answer}: nothing saved."))),
    }
}

async fn create_routine(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>, headers: header::HeaderMap, Json(v): Json<Value>) -> Res<(StatusCode, Json<Value>)> {
    need_bot(&app, &id)?;
    let who = may_change_routines(&app, user, &headers, &v, &id)?;
    let has = |k: &str| v[k].as_str().is_some_and(|s| !s.trim().is_empty());
    if !has("name") || !has("instruction") || !(has("cron") || has("at")) {
        return Err(bad("name, cron, and instruction are required"));
    }
    let blank = db::Routine::new(&id);
    let mut routine = cron::edit(&blank, &v, db::now())?;
    if approve_check(&app, user, &who, &blank, &routine).await?.is_some() {
        need_bot(&app, &id)?; // it may have taken minutes
        routine = cron::edit(&blank, &v, db::now())?;
    }
    app.db.add_routine(&routine).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't save: {e}")))?;
    app.push_routine(&id, &routine.id);
    Ok((StatusCode::CREATED, Json(json!(app.db.routine(&routine.id)))))
}

async fn update_routine(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>, headers: header::HeaderMap, Json(v): Json<Value>) -> Res {
    let old = app.db.routine(&id).ok_or_else(|| not_found("Routine"))?;
    let who = may_change_routines(&app, user, &headers, &v, &old.bot_id)?;
    let approved = approve_check(&app, user, &who, &old, &cron::edit(&old, &cron::unchanged_kept(&old, &v)?, db::now())?).await?;
    // Read again, with what changed while the user thought about it.
    let saved = app.db.edit_routine(&id, |cur| {
        let new = cron::edit(cur, &cron::unchanged_kept(cur, &v)?, db::now())?;
        if new.check_cmd.is_some() && new.check_cmd != cur.check_cmd && new.check_cmd != approved {
            return Err(ApiError(StatusCode::CONFLICT, "The routine changed meanwhile. Try again".into()));
        }
        Ok(new)
    });
    saved.ok_or_else(|| not_found("Routine"))??;
    app.push_routine(&old.bot_id, &id);
    Ok(Json(json!(app.db.routine(&id))))
}

/// "Run now" on a run skipped while the server was off: as the schedule would have, once, whatever its condition.
async fn run_skipped(State(app): State<AppState>, Path(id): Path<String>) -> Res<(StatusCode, Json<Value>)> {
    let r = app.db.routine(&id).ok_or_else(|| not_found("Routine"))?;
    if !r.enabled && r.once_at.is_none() {
        return Err(ApiError(StatusCode::CONFLICT, "Routine paused".into()));
    }
    if !cron::run(&app, &r, db::Start::RunNow, None) {
        return Err(ApiError(StatusCode::CONFLICT, "No skipped run to start: it ran already".into()));
    }
    app.push_routine(&r.bot_id, &id);
    Ok((StatusCode::ACCEPTED, Json(json!({ "ok": true }))))
}

/// The page sends no body, a Bot who it is.
async fn delete_routine(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>, headers: header::HeaderMap, body: axum::body::Bytes) -> Res {
    let bot_id = app.db.routine(&id).ok_or_else(|| not_found("Routine"))?.bot_id;
    may_change_routines(&app, user, &headers, &serde_json::from_slice(&body).unwrap_or_default(), &bot_id)?;
    app.db.delete_routine(&id);
    app.push_routine(&bot_id, &id);
    Ok(Json(json!({ "ok": true })))
}

// Webhooks of a routine. Listing, revoking and the runs: the Bots too. Creating, rotating and testing:
// only the user, since a token is a lasting way in from outside (ADR 0014). Token and secret show once.

async fn list_webhooks(State(app): State<AppState>, Path(id): Path<String>) -> Res {
    app.db.routine(&id).ok_or_else(|| not_found("Routine"))?;
    Ok(Json(json!(app.db.webhooks(&id))))
}

fn shown_once(app: &App, (mut w, token, secret): (Value, String, Option<String>)) -> Response {
    let routine = w["routineId"].as_str().unwrap_or_default().to_string();
    if let Some(r) = app.db.routine(&routine) {
        app.push_routine(&r.bot_id, &r.id);
    }
    w["path"] = json!(format!("/hooks/{token}"));
    w["token"] = json!(token);
    if let Some(s) = secret {
        w["secret"] = json!(s);
    }
    (StatusCode::CREATED, [(header::CACHE_CONTROL, "no-store")], Json(w)).into_response()
}

async fn create_webhook(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res<Response> {
    user_only(user)?;
    app.db.routine(&id).ok_or_else(|| not_found("Routine"))?;
    let label = v["label"].as_str().unwrap_or_default().trim();
    if label.chars().count() > 64 || label.chars().any(char::is_control) {
        return Err(bad("The label has at most 64 characters, none of them control characters."));
    }
    let made = app.db.add_webhook(&id, label, v["signed"].as_bool().unwrap_or(false)).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't save: {e}")))?;
    let made = made.ok_or_else(|| ApiError(StatusCode::CONFLICT, format!("At most {} webhooks per routine.", db::MAX_WEBHOOKS)))?;
    Ok(shown_once(&app, made))
}

async fn rotate_webhook(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>) -> Res<Response> {
    user_only(user)?;
    Ok(shown_once(&app, app.db.rotate_webhook(&id).ok_or_else(|| not_found("Webhook"))?))
}

async fn delete_webhook(State(app): State<AppState>, Path(id): Path<String>) -> Res {
    let w = app.db.webhook(&id).ok_or_else(|| not_found("Webhook"))?;
    app.db.delete_webhook(&id);
    if let Some(r) = w["routineId"].as_str().and_then(|r| app.db.routine(r)) {
        app.push_routine(&r.bot_id, &r.id);
    }
    Ok(Json(json!({ "ok": true })))
}

/// The token of the Office's feeder (`POST /hooks/meal`), shown once: the first one, or a new one in place of the old. Only the user, as for a webhook.
async fn new_feeder(State(app): State<AppState>, Extension(user): Extension<User>) -> Res<Response> {
    user_only(user)?;
    let token = app.db.new_feeder().map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't save: {e}")))?;
    app.send(json!({ "type": "settings" }));
    Ok((StatusCode::CREATED, [(header::CACHE_CONTROL, "no-store")], Json(json!({ "path": "/hooks/meal", "token": token }))).into_response())
}

async fn delete_feeder(State(app): State<AppState>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    app.db.delete_feeder().map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't save: {e}")))?;
    app.send(json!({ "type": "settings" }));
    Ok(Json(json!({ "ok": true })))
}

/// The symbols the Office's sign can have: EMBLEMS in officeart.ts has the pictures. New ones go in both.
const EMBLEMS: [&str; 6] = ["robot", "rocket", "leaf", "star", "mug", "peak"];

/// `{name, symbol}`: the company on the Office's sign. Only the user: a Bot can't rename the company. An empty name is the first one again.
async fn set_company(State(app): State<AppState>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res {
    user_only(user)?;
    let name = v["name"].as_str().ok_or_else(|| bad("name must be text"))?.trim();
    if name.chars().count() > 40 || name.chars().any(pending::odd) {
        return Err(bad("The name is one line of at most 40 characters"));
    }
    if threads::sensitive(name, &recall::secret_values(&app)) {
        return Err(bad("That may hold a secret: choose another name"));
    }
    let symbol = v["symbol"].as_str().filter(|s| EMBLEMS.contains(s)).ok_or_else(|| bad(format!("symbol must be one of {}", EMBLEMS.join(", "))))?;
    app.db.set_company(name, symbol).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't save: {e}")))?;
    app.send(json!({ "type": "settings" }));
    Ok(Json(json!({ "name": name, "symbol": symbol })))
}

/// Runs the routine as a webhook would, with this payload, without a token.
async fn test_routine(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res<Response> {
    user_only(user)?;
    app.db.routine(&id).ok_or_else(|| not_found("Routine"))?;
    let payload = match &v["payload"] {
        Value::Null => "",
        Value::String(s) => s.as_str(),
        _ => return Err(bad("payload is text")),
    };
    if payload.len() > webhook::MAX_BODY {
        return Err(ApiError(StatusCode::PAYLOAD_TOO_LARGE, "The payload is over 256 KiB.".into()));
    }
    let run = db::NewRun { delivery: None, signed: false, content_type: None, event: None, payload };
    let (code, status, res) = webhook::start(&app, &id, None, &run);
    res.ok_or_else(|| ApiError(code, status[4..].into()))
}

async fn routine_runs(State(app): State<AppState>, Path(id): Path<String>, Query(q): Query<HashMap<String, String>>) -> Res {
    app.db.routine(&id).ok_or_else(|| not_found("Routine"))?;
    let limit = q.get("limit").and_then(|l| l.parse().ok()).unwrap_or(20i64).clamp(1, 100);
    Ok(Json(json!(app.db.routine_runs(&id, limit))))
}

// Prompts: saved texts per Bot, typed after `/` in the composer. Only the user.

const MAX_PROMPTS: i64 = 100;

/// A prompt's name or text from the body: None when absent, else trimmed and checked.
fn prompt_field(v: &Value, key: &str) -> Result<Option<String>, ApiError> {
    let Some(x) = v.get(key).filter(|x| !x.is_null()) else { return Ok(None) };
    let x = x.as_str().map(str::trim).unwrap_or_default();
    let ok = match key {
        "name" => (1..=40).contains(&x.chars().count()) && x.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_'),
        _ => (1..=20_000).contains(&x.chars().count()),
    };
    match ok {
        true => Ok(Some(x.into())),
        false if key == "name" => Err(bad("name must be 1-40 letters, digits, - or _")),
        false => Err(bad("text must be 1 to 20000 characters")),
    }
}

fn prompt_saved(r: rusqlite::Result<Option<Value>>, none: ApiError) -> Res {
    match r {
        Ok(Some(p)) => Ok(Json(p)),
        Ok(None) => Err(none),
        Err(rusqlite::Error::SqliteFailure(e, _)) if e.code == rusqlite::ErrorCode::ConstraintViolation => Err(ApiError(StatusCode::CONFLICT, "This Bot already has a prompt with that name".into())),
        Err(e) => Err(ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't save: {e}"))),
    }
}

async fn list_prompts(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    need_bot(&app, &id)?;
    Ok(Json(json!(app.db.prompts(&id))))
}

async fn create_prompt(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res<(StatusCode, Json<Value>)> {
    user_only(user)?;
    need_bot(&app, &id)?;
    let (Some(name), Some(text)) = (prompt_field(&v, "name")?, prompt_field(&v, "text")?) else {
        return Err(bad("name and text are required"));
    };
    let full = bad(format!("A Bot can have at most {MAX_PROMPTS} prompts"));
    Ok((StatusCode::CREATED, prompt_saved(app.db.add_prompt(&id, &name, &text, MAX_PROMPTS), full)?))
}

async fn update_prompt(State(app): State<AppState>, Path(id): Path<i64>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res {
    user_only(user)?;
    let (name, text) = (prompt_field(&v, "name")?, prompt_field(&v, "text")?);
    let (was_name, was_text) = (prompt_field(&v["was"], "name")?, prompt_field(&v["was"], "text")?);
    let saved = app.db.update_prompt(id, name.as_deref(), text.as_deref(), was_name.as_deref(), was_text.as_deref());
    let none = match app.db.prompt(id) {
        Some(_) => ApiError(StatusCode::CONFLICT, "This prompt was changed elsewhere while you were editing. Nothing was saved.".into()),
        None => not_found("Prompt"),
    };
    prompt_saved(saved, none)
}

async fn delete_prompt(State(app): State<AppState>, Path(id): Path<i64>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    match app.db.delete_prompt(id) {
        true => Ok(Json(json!({ "ok": true }))),
        false => Err(not_found("Prompt")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_read_is_not_kept() {
        let cell = OnceLock::new();
        assert!(cached(&cell, || Err::<String, _>("no")).is_err());
        assert_eq!(cached(&cell, || Ok::<_, ()>("h1".into())), Ok("h1".into()));
        assert_eq!(cached(&cell, || Ok::<_, ()>("h2".into())), Ok("h1".into()), "kept once it worked");
    }

    #[test]
    fn budgets_are_cents_in_range() {
        for (v, want) in [(json!(null), Some(None)), (json!(5), Some(Some(500))), (json!(0.01), Some(Some(1))), (json!(10000), Some(Some(1_000_000))), (json!(3.1), Some(Some(310)))] {
            assert_eq!(budget_cents(&v), want, "{v}");
        }
        for v in [json!(0), json!(-1), json!(10000.01), json!(1.005), json!("5"), json!(true)] {
            assert_eq!(budget_cents(&v), None, "{v}");
        }
    }
}
