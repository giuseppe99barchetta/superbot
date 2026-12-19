# SuperBot desktop

A small app (Tauri 2) that shows your SuperBot server in its own window, with a tray icon and system notifications. Windows, macOS, Linux.

## Install
Take the installer for your system from the releases of the repository (built by `.github/workflows/desktop.yml` on a `desktop-v*` tag). The installers are not signed: Windows and macOS warn on first start.
Linux builds need `libwebkit2gtk-4.1` and `libappindicator3`.

## First start
Type the address of your server: `https://…` (plain `http://` only for `localhost`). It is saved in the app's config folder as `config.json` (only the address). To change it, delete that file and start again.

## Use
- Closing the window hides it; the tray icon menu has **Open**, **Start with the system** and **Quit**.
- On Windows and Linux the window has its own thin title bar (drawn by the web UI, same look and themes): drag it to move, double-click to maximize or restore, Minimize/Maximize/Close on the right (Close hides to the tray). macOS keeps its native bar. The bar is drawn first and the native one is removed only after it is on screen; if the shell refuses, the bar is hidden again. The window never has neither.
- `Ctrl/Cmd+Shift+Space` shows or hides the window.
- A Bot that needs you or replies while the window is in the background gives a system notification. Clicking it is not detected on desktop: when you bring the window back within 10 minutes, it opens that Bot's chat.

## Security
- The window loads only the configured origin. Links to other sites open in the system browser.
- The page gets these permissions, for that origin only: system notifications; minimize, maximize/restore, close, drag and "is maximized" on the main window; and `titlebar_ready` (removes the native bar, no argument). No shell, file, or HTTP access, nothing else on the window.
- Each server address gets a window with a new label and its own permissions (Tauri keeps a label's permissions until the app quits), so after "Change address" the old origin keeps nothing. No app restart needed.
- The log (`superbot.log`, owner-only, 0600 on Unix, in the app's own log folder on Windows) holds only scheme, host and port of visited addresses and event types: never a path, query or fragment, since they can carry tokens.
- **Developer tools** (tray menu, only on click) open the remote page's inspector: it shows that page's traffic and storage, so use it only on your own server.
- Nothing secret is stored; you log in on the web page as in a browser.
- The first-run page has a strict CSP. For the server's pages the CSP is the server's own: the app doesn't add one.

## Build
`cd desktop && cargo test -p superbot-desktop-core`. The app needs the Tauri system libraries (Linux: `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`); then `cargo tauri build` in `desktop/app`. Icons were made with `cargo tauri icon` from a plain placeholder: replace `desktop/app/icons`.

## Limits
Notification click, signing, auto-update and a changeable URL in the UI are not done. The server must be at the root of its address (a path is dropped).
