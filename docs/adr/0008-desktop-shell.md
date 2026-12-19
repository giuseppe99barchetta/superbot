# 0008: The desktop app is a thin Tauri shell around the existing web UI

Date: 2026-12-19. Status: accepted.

## Decision

- `desktop/` is its own Cargo workspace (Tauri 2). It shows the web UI of a SuperBot server; `server/` and `web/` stay as they are, apart from one small module (`web/src/lib/desktop.ts`) that is inert unless the shell injects `window.__TAURI__`.
- The logic that can be tested without GUI libraries (URL rules, config file, the remote capability) is a separate crate, `desktop/core`.
- The app stores one value: the server origin. No password, token or cookie of its own; the login is the web UI's cookie login (ADR 0007), which needs HTTPS, so only `https://` is accepted (plain `http://` only for localhost).
- The window loads that origin and nothing else. Other navigations and `window.open` go to the system browser. IPC from the remote page is a capability built at runtime for that origin alone, with the notification plugin only. The one app command (`save_url`) belongs to the local first-run page.
- Notifications use the existing live events (`toShow` in `notify.ts`). Desktop notifications give no click event, so returning to the window within 10 minutes opens the chat of the last notified Bot.
- Tray (Open, Start with the system, Quit), close = hide, one instance, global shortcut.

## Why

- A shell keeps one UI and one security model. A native UI would copy both.
- Tauri 2 uses the system webview, so installers are small, and Rust matches the project.

## Not done

- No signing or notarization, no auto-update, no mobile, no custom CSP for the remote page (the server sets it).
