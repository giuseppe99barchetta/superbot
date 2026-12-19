# SuperBot desktop

A small app (Tauri 2) that shows your SuperBot server in its own window, with a tray icon and system notifications. Windows, macOS, Linux.

## Install
Take the installer for your system from the releases of the repository (built by `.github/workflows/desktop.yml` on a `desktop-v*` tag). The installers are not signed: Windows and macOS warn on first start.
Linux builds need `libwebkit2gtk-4.1` and `libappindicator3`.

## First start
Type the address of your server: `https://…` (plain `http://` only for `localhost`). It is saved in the app's config folder as `config.json` (only the address). To change it, delete that file and start again.

## Use
- Closing the window hides it; the tray icon menu has **Open**, **Start with the system** and **Quit**.
- `Ctrl/Cmd+Shift+Space` shows or hides the window.
- A Bot that needs you or replies while the window is in the background gives a system notification. Clicking it is not detected on desktop: when you bring the window back within 10 minutes, it opens that Bot's chat.

## Security
- The window loads only the configured origin. Links to other sites open in the system browser.
- The page gets one permission: system notifications, for that origin. No shell, file, or HTTP access.
- Nothing secret is stored; you log in on the web page as in a browser.
- The first-run page has a strict CSP. For the server's pages the CSP is the server's own: the app doesn't add one.

## Build
`cd desktop && cargo test -p superbot-desktop-core`. The app needs the Tauri system libraries (Linux: `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`); then `cargo tauri build` in `desktop/app`. Icons were made with `cargo tauri icon` from a plain placeholder: replace `desktop/app/icons`.

## Limits
Notification click, signing, auto-update and a changeable URL in the UI are not done. The server must be at the root of its address (a path is dropped).
