// SuperBot desktop shell: shows the web UI of the configured server; the UI itself is unchanged.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use std::path::PathBuf;
use superbot_desktop_core as core;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::NewWindowResponse,
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const SHORTCUT: &str = "CommandOrControl+Shift+Space";

fn config_path(app: &AppHandle) -> PathBuf {
    app.path().app_config_dir().unwrap_or_default().join("config.json")
}

/// A link that leaves the configured origin goes to the system browser; the webview never follows it.
fn external(u: &Url) {
    if matches!(u.scheme(), "http" | "https") {
        let _ = webbrowser::open(u.as_str());
    }
}

fn open_main(app: &AppHandle, url: &Url) -> tauri::Result<()> {
    // Before the window exists: its IPC permissions are for this origin only.
    app.add_capability(core::remote_capability(url))?;
    let (nav, new) = (url.clone(), url.clone());
    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.clone()))
        .title("SuperBot")
        .inner_size(1100.0, 800.0)
        .on_navigation(move |u| {
            let own = core::same_origin(&nav, u);
            if !own { external(u); }
            own
        })
        .on_new_window(move |u, _| {
            if !core::same_origin(&new, &u) { external(&u); }
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main").or_else(|| app.get_webview_window("setup"))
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
#[tauri::command]
fn save_url(app: AppHandle, window: WebviewWindow, url: String) -> Result<(), String> {
    if window.label() != "setup" { return Err("Not allowed".into()); }
    let u = core::validate_url(&url)?;
    core::save(&config_path(&app), &u).map_err(|e| e.to_string())?;
    open_main(&app, &u).map_err(|e| e.to_string())?;
    let _ = window.close();
    Ok(())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![save_url])
        .on_window_event(|w, e| {
            if let (WindowEvent::CloseRequested { api, .. }, "main") = (e, w.label()) {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .setup(|app| {
            let h = app.handle();
            match core::load(&config_path(h)) {
                Some(u) => open_main(h, &u)?,
                None => { WebviewWindowBuilder::new(h, "setup", WebviewUrl::App("index.html".into())).title("SuperBot").inner_size(480.0, 320.0).build()?; }
            }
            let auto = CheckMenuItem::with_id(h, "auto", "Start with the system", true, h.autolaunch().is_enabled().unwrap_or(false), None::<&str>)?;
            let menu = Menu::with_items(h, &[
                &MenuItem::with_id(h, "open", "Open", true, None::<&str>)?,
                &auto,
                &PredefinedMenuItem::separator(h)?,
                &MenuItem::with_id(h, "quit", "Quit", true, None::<&str>)?,
            ])?;
            let mut tray = TrayIconBuilder::new()
                .tooltip("SuperBot")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, ev| match ev.id().as_ref() {
                    "open" => show(app),
                    "quit" => app.exit(0),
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
            // A taken shortcut is not fatal: the tray still works.
            if let Err(e) = h.global_shortcut().on_shortcut(SHORTCUT, |app, _, ev| {
                if ev.state == ShortcutState::Pressed { toggle(app); }
            }) { eprintln!("shortcut {SHORTCUT}: {e}"); }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build the app");
    app.run(|app, ev| {
        // Closing the last window keeps the app in the tray, once there is a server to show.
        if let RunEvent::ExitRequested { api, code: None, .. } = ev
            && core::load(&config_path(app)).is_some()
        {
            api.prevent_exit();
        }
    });
}
