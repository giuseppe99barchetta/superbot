// SuperBot desktop shell: shows the web UI of the configured server; the UI itself is unchanged.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use std::{path::PathBuf, sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst}, time::Duration};

use superbot_desktop_core as core;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::{NewWindowResponse, PageLoadEvent},
    image::Image,
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Update, UpdaterExt};

const SHORTCUT: &str = "CommandOrControl+Shift+Space";

fn config_path(app: &AppHandle) -> PathBuf {
    app.path().app_config_dir().unwrap_or_default().join("config.json")
}

fn log_path(app: &AppHandle) -> PathBuf {
    app.path().app_log_dir().unwrap_or_default().join("superbot.log")
}

/// Navigation events and errors only; URLs as scheme+host(+port), never a path, query or fragment (they may carry tokens).
fn log(app: &AppHandle, msg: &str) { core::log_line(&log_path(app), msg); }

const LOAD_TIMEOUT: Duration = Duration::from_secs(20);
static STARTED: AtomicU64 = AtomicU64::new(0);
static DONE: AtomicU64 = AtomicU64::new(0);
/// Windows opened for a server so far: each one gets a new label (see core::main_label).
static WINDOWS: AtomicU64 = AtomicU64::new(0);
/// The server answered at least once, and whether its last page load worked. Before the first success a failure
/// shows the error window ("Change address"); after it the shell reconnects on its own.
static EVER_LOADED: AtomicBool = AtomicBool::new(false);
static LAST_OK: AtomicBool = AtomicBool::new(false);
static RECONNECTING: AtomicBool = AtomicBool::new(false);

/// The server went away after it had worked: load the page again with a growing pause until it answers.
/// The page's own banner covers an open page; this covers a reload that met a dead server. Never builds a window.
fn reconnect(app: &AppHandle, label: String, url: Url) {
    if RECONNECTING.swap(true, SeqCst) { return; }
    LAST_OK.store(false, SeqCst);
    log(app, "server lost, reconnecting");
    if let Some(t) = app.tray_by_id("main") { let _ = t.set_tooltip(Some("SuperBot: server not reachable, reconnecting")); }
    let app = app.clone();
    std::thread::spawn(move || {
        let mut n = 0u32;
        loop {
            std::thread::sleep(core::backoff(n));
            n = n.saturating_add(1);
            let Some(w) = app.get_webview_window(&label) else { break };
            if LAST_OK.load(SeqCst) { break; }
            let _ = w.navigate(url.clone());
        }
        RECONNECTING.store(false, SeqCst);
    });
}

fn setup_window(app: &AppHandle) -> tauri::Result<()> {
    WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("index.html".into())).title("SuperBot").inner_size(480.0, 320.0).build()?;
    Ok(())
}

/// The remote page did not load: a local window says why and offers "Change address".
/// Builds a window, so it must never run on the main thread's event callbacks directly.
fn show_error(app: &AppHandle, why: &str) {
    log(app, &format!("load error: {why}"));
    if app.get_webview_window("error").is_some() { return; }
    let url = format!("error.html?m={}", why.replace(' ', "%20"));
    if let Err(e) = WebviewWindowBuilder::new(app, "error", WebviewUrl::App(url.into())).title("SuperBot").inner_size(480.0, 320.0).build() {
        log(app, &format!("error window: {e}"));
    }
}

/// A link that leaves the configured origin goes to the system browser; the webview never follows it.
fn external(u: &Url) {
    if matches!(u.scheme(), "http" | "https") {
        let _ = webbrowser::open(u.as_str());
    }
}

/// Files of the configured origin go to the Downloads folder (the path is already chosen, and never an existing file).
/// The end is always told: the window shows nothing of its own. `success` says nothing about the HTTP status, which wry
/// does not pass on: the page reads the file and hands over only a good one (saveChecked in web/src/lib/desktop.ts).
#[cfg(target_os = "macos")]
fn download(app: &AppHandle, own: &Url, ev: tauri::webview::DownloadEvent<'_>) -> bool {
    use tauri::webview::DownloadEvent::{Finished, Requested};
    let (url, done) = match ev {
        Requested { url, .. } => (url, None),
        Finished { url, success, .. } => (url, Some(success)),
        _ => return true,
    };
    match core::download_step(own, &url, done) {
        core::Download::Save | core::Download::Quiet => {}
        core::Download::Refuse => {
            log(app, &format!("download deny {}", core::log_url(&url)));
            external(&url);
            return false;
        }
        core::Download::Saved => {
            log(app, "download finished");
            if let Err(e) = app.notification().builder().title("Download finished").body("The file is in your Downloads folder.").show() {
                log(app, &format!("notification: {e}"));
            }
        }
        core::Download::Failed => {
            log(app, "download failed");
            say(app, MessageDialogKind::Error, "The file could not be downloaded.");
        }
    }
    true
}

fn open_main(app: &AppHandle, url: &Url) -> tauri::Result<()> {
    // Before the window exists: its IPC permissions are for this origin only.
    let label = core::main_label(WINDOWS.fetch_add(1, SeqCst));
    app.add_capability(core::remote_capability(url, &label))?;
    let (nav, new, load) = (url.clone(), url.clone(), url.clone());
    let (a_nav, a_load) = (app.clone(), app.clone());
    log(app, &format!("open main {}", core::log_url(url)));
    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url.clone()))
        .title("SuperBot")
        .inner_size(1100.0, 800.0)
        // Kept explicit: the page may remove the native bar (titlebar_ready), and the window must stay resizable with its shadow.
        .resizable(true)
        .shadow(true)
        // Tauri's own drop handler swallows file drops on Windows: the page's drag and drop (chat attachments) needs this off.
        .disable_drag_drop_handler()
        .on_navigation(move |u| {
            let own = core::nav_allowed(&nav, u);
            log(&a_nav, &format!("navigate {} {}", if own { "allow" } else { "deny" }, core::log_url(u)));
            if !own { external(u); }
            own
        })
        .on_page_load(move |w, p| {
            let app = w.app_handle().clone();
            match p.event() {
                PageLoadEvent::Started => {
                    log(&a_load, &format!("load started {}", core::log_url(p.url())));
                    // A new page has no custom bar yet: native controls back until it asks again.
                    let _ = w.set_decorations(true);
                    let n = STARTED.fetch_add(1, SeqCst) + 1;
                    let (label, again) = (w.label().to_string(), load.clone());
                    // No "finished" in time (offline, TLS error, hang): say so instead of a blank window.
                    std::thread::spawn(move || {
                        std::thread::sleep(LOAD_TIMEOUT);
                        if DONE.load(SeqCst) < n {
                            if EVER_LOADED.load(SeqCst) { reconnect(&app, label, again); } else { show_error(&app, "The server did not answer in time."); }
                        }
                    });
                }
                PageLoadEvent::Finished => {
                    DONE.store(STARTED.load(SeqCst), SeqCst);
                    log(&a_load, &format!("load finished {}", core::log_url(p.url())));
                    if core::load_failed(&load, p.url()) {
                        let (label, again) = (w.label().to_string(), load.clone());
                        std::thread::spawn(move || if EVER_LOADED.load(SeqCst) { reconnect(&app, label, again) } else { show_error(&app, "The server could not be reached.") });
                    } else {
                        EVER_LOADED.store(true, SeqCst);
                        LAST_OK.store(true, SeqCst);
                    }
                }
            }
        })
        .on_new_window(move |u, _| {
            if !core::same_origin(&new, &u) { external(&u); }
            NewWindowResponse::Deny
        });
    // Only macOS: there every download is cancelled without this handler. Windows and Linux save files on their own,
    // and a handler would hide the download list of Windows.
    #[cfg(target_os = "macos")]
    let win = {
        let own = url.clone();
        win.on_download(move |w, ev| download(w.app_handle(), &own, ev))
    };
    win.build()?;
    Ok(())
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.webview_windows().into_values().find(|w| core::is_main(w.label()))
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    main_window(app).or_else(|| app.get_webview_window("setup"))
}

fn show(app: &AppHandle) {
    if let Some(w) = window(app) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn toggle(app: &AppHandle) {
    match window(app) {
        Some(w) if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) => { let _ = w.hide(); }
        _ => show(app),
    }
}

/// Only the first-run page may call this (the capability says so, and so does this check).
/// Async on purpose: on Windows a synchronous command that builds a window blocks the event loop,
/// which leaves this window open and the new one blank.
#[tauri::command]
async fn save_url(app: AppHandle, window: WebviewWindow, url: String) -> Result<(), String> {
    if window.label() != "setup" { return Err("Not allowed".into()); }
    let u = core::validate_url(&url)?;
    core::save(&config_path(&app), &u).map_err(|e| e.to_string())?;
    if let Err(e) = open_main(&app, &u) {
        log(&app, &format!("open main failed: {e}"));
        return Err(e.to_string());
    }
    let _ = window.close();
    Ok(())
}

/// The page drew its own title bar: drop the native one. No argument, main window only; the page is the one asking, so it is there.
/// Not on macOS (the page does not ask there, and this refuses anyway).
#[tauri::command]
async fn titlebar_ready(window: WebviewWindow) -> Result<(), String> {
    if !core::is_main(window.label()) || cfg!(target_os = "macos") { return Err("Not allowed".into()); }
    window.set_decorations(false).map_err(|e| e.to_string())
}

/// The page reports its unread count and what the Bots are doing (payload checked in core::parse_status):
/// tray tooltip and icon colour everywhere, taskbar overlay on Windows, dock/launcher badge where the system has one.
#[tauri::command]
async fn set_status(app: AppHandle, window: WebviewWindow, unread: i64, state: String) -> Result<(), String> {
    if !core::is_main(window.label()) { return Err("Not allowed".into()); }
    let s = core::parse_status(unread, &state)?;
    let rgb = core::status_rgb(s.work);
    if let Some(t) = app.tray_by_id("main") {
        let _ = t.set_tooltip(Some(core::status_tooltip(&s)));
        if let Some(i) = app.default_window_icon()
            && let Some(px) = core::dot_on(i.rgba(), i.width(), i.height(), rgb)
        {
            let _ = t.set_icon(Some(Image::new_owned(px, i.width(), i.height())));
        }
    }
    #[cfg(windows)]
    {
        let on = s.unread > 0 || s.work == core::Work::Waiting;
        let _ = window.set_overlay_icon(on.then(|| Image::new_owned(core::disc(16, rgb), 16, 16)));
    }
    let _ = window.set_badge_count((s.unread > 0).then_some(i64::from(s.unread)));
    Ok(())
}

/// Only the error page may call this: forget the address and go back to the first-run page.
#[tauri::command]
async fn change_address(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if window.label() != "error" { return Err("Not allowed".into()); }
    let _ = std::fs::remove_file(config_path(&app));
    setup_window(&app).map_err(|e| e.to_string())?;
    if let Some(m) = main_window(&app) { let _ = m.destroy(); } // its label is never reused: the old origin keeps no permission
    let _ = window.close();
    Ok(())
}

/// Where updates come from, or why they are off. Decided at build time (see docs/desktop-updates.md).
struct Updates(Result<Url, &'static str>);
static CHECKING: AtomicBool = AtomicBool::new(false);

fn say(app: &AppHandle, kind: MessageDialogKind, text: impl Into<String>) {
    app.dialog().message(text).title("SuperBot").kind(kind).show(|_| {});
}

/// Never from a page: only the tray and the start call this. `manual` also reports "up to date" and errors;
/// the check at start stays silent unless there is an update. Nothing is installed without the user's "Install".
fn check_updates(app: &AppHandle, manual: bool) {
    let src = match &app.state::<Updates>().0 {
        Ok(u) => u.clone(),
        Err(why) => {
            log(app, "updates off");
            if manual { say(app, MessageDialogKind::Info, *why); }
            return;
        }
    };
    if CHECKING.swap(true, SeqCst) {
        if manual { say(app, MessageDialogKind::Info, "Already checking for updates."); }
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let found = async {
            app.updater_builder()
                .endpoints(vec![src])?
                .version_comparator(|cur, rel| core::is_newer(&cur.to_string(), &rel.version.to_string()))
                .build()?
                .check()
                .await
        }.await;
        CHECKING.store(false, SeqCst);
        match found {
            Ok(Some(u)) => ask_install(&app, u),
            Ok(None) => if manual { say(&app, MessageDialogKind::Info, format!("SuperBot {} is up to date.", app.package_info().version)); },
            Err(e) => {
                log(&app, &format!("update check failed: {e}"));
                if manual { say(&app, MessageDialogKind::Error, "Could not check for updates. See the log for details."); }
            }
        }
    });
}

fn ask_install(app: &AppHandle, u: Update) {
    log(app, &format!("update offered {}", u.version));
    let text = format!("SuperBot {} is available (you have {}). Install it now? The app restarts when it is done.", u.version, u.current_version);
    let app = app.clone();
    app.clone().dialog().message(text).title("SuperBot update").kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom("Install".into(), "Later".into()))
        .show(move |yes| {
            if !yes { return; }
            if !core::https_only(&u.download_url) {
                log(&app, "update refused: download not over https");
                return say(&app, MessageDialogKind::Error, "The update was refused: it is not served over https.");
            }
            tauri::async_runtime::spawn(async move {
                // The plugin checks the signature against the key built into the app before installing anything.
                match u.download_and_install(|_, _| {}, || {}).await {
                    Ok(()) => { log(&app, &format!("update installed {}", u.version)); app.restart(); }
                    Err(e) => {
                        log(&app, &format!("update failed: {e}"));
                        say(&app, MessageDialogKind::Error, "The update could not be installed. See the log for details.");
                    }
                }
            });
        });
}

fn main() {
    let ctx = tauri::generate_context!();
    // The public key is in tauri.conf.json; the repository comes from CI. Without either the updater is not even loaded.
    let pubkey = ctx.config().plugins.0.get("updater").and_then(|c| c.get("pubkey")).and_then(|k| k.as_str()).unwrap_or("").to_owned();
    let updates = core::update_source(&pubkey, option_env!("SUPERBOT_UPDATE_REPO"));
    let mut builder = tauri::Builder::default();
    if updates.is_ok() { builder = builder.plugin(tauri_plugin_updater::Builder::new().build()); }
    let app = builder
        .manage(Updates(updates))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![save_url, change_address, titlebar_ready, set_status])
        .on_window_event(|w, e| {
            if let (WindowEvent::CloseRequested { api, .. }, true) = (e, core::is_main(w.label())) {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .setup(|app| {
            let h = app.handle();
            log(h, "start");
            match core::load(&config_path(h)) {
                Some(u) => open_main(h, &u)?,
                None => setup_window(h)?,
            }
            let auto = CheckMenuItem::with_id(h, "auto", "Start with the system", true, h.autolaunch().is_enabled().unwrap_or(false), None::<&str>)?;
            let menu = Menu::with_items(h, &[
                &MenuItem::with_id(h, "open", "Open", true, None::<&str>)?,
                &auto,
                &MenuItem::with_id(h, "updates", "Check for updates", true, None::<&str>)?,
                &MenuItem::with_id(h, "log", "Open log", true, None::<&str>)?,
                &MenuItem::with_id(h, "devtools", "Developer tools", true, None::<&str>)?,
                &PredefinedMenuItem::separator(h)?,
                &MenuItem::with_id(h, "quit", "Quit", true, None::<&str>)?,
            ])?;
            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("SuperBot")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, ev| match ev.id().as_ref() {
                    "open" => show(app),
                    "quit" => app.exit(0),
                    "updates" => check_updates(app, true),
                    "log" => {
                        let p = log_path(app);
                        if !p.exists() { log(app, "log opened"); }
                        let _ = webbrowser::open(&p.to_string_lossy());
                    }
                    // Only on an explicit click; never opened by itself.
                    "devtools" => if let Some(w) = main_window(app) { w.open_devtools(); },
                    "auto" => {
                        let m = app.autolaunch();
                        let r = if m.is_enabled().unwrap_or(false) { m.disable() } else { m.enable() };
                        if r.is_err() { eprintln!("autostart: could not change"); }
                        let _ = auto.set_checked(m.is_enabled().unwrap_or(false));
                    }
                    _ => {}
                })
                .on_tray_icon_event(|t, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev { show(t.app_handle()); }
                });
            if let Some(i) = app.default_window_icon() { tray = tray.icon(i.clone()); }
            tray.build(h)?;
            // A click on a system notification (as far as the OS reports it: on Windows only while the toast is on screen)
            // shows the window and opens that Bot's chat. Must be registered before any notification is shown.
            let handle = h.clone();
            h.notification().on_action(move |a| {
                if a.action_id() != "tap" { return; }
                show(&handle);
                let script = a.notification().and_then(|n| n.extra().get("botId")).and_then(|v| v.as_str()).and_then(core::open_chat_script);
                if let (Some(js), Some(w)) = (script, main_window(&handle)) { let _ = w.eval(js); }
            })?;
            // A taken shortcut is not fatal: the tray still works.
            if let Err(e) = h.global_shortcut().on_shortcut(SHORTCUT, |app, _, ev| {
                if ev.state == ShortcutState::Pressed { toggle(app); }
            }) { eprintln!("shortcut {SHORTCUT}: {e}"); }
            check_updates(h, false); // in the background: the window does not wait for it
            Ok(())
        })
        .build(ctx)
        .expect("failed to build the app");
    app.run(|app, ev| {
        // A click on the Dock icon: the red button only hid the window.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = ev { show(app); }
        // Closing the last window keeps the app in the tray, once there is a server to show.
        if let RunEvent::ExitRequested { api, code: None, .. } = ev
            && core::load(&config_path(app)).is_some()
        {
            api.prevent_exit();
        }
    });
}
