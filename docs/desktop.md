# SuperBot desktop

A small app (Tauri 2) that shows your SuperBot server in its own window, with a tray icon and system notifications. Windows, macOS, Linux.

## Install
Take the installer for your system from the releases of the repository (built by `.github/workflows/desktop.yml` on a `desktop-v*` tag; if the macOS job did not run, start the workflow by hand with that tag to add the macOS files to the release). The installers are not signed: Windows and macOS warn on first start. Updates: see [desktop-updates.md](desktop-updates.md).
Linux builds need `libwebkit2gtk-4.1` and `libappindicator3`.

## First start
Type the address of your server: `https://…` (plain `http://` only for `localhost`). It is saved in the app's config folder as `config.json` (only the address). To change it, delete that file and start again.

## Use
- Closing the window hides it (on macOS a click on the Dock icon brings it back); the tray icon menu has **Open**, **Start with the system** and **Quit**.
- On Windows and Linux the window has its own thin title bar (drawn by the web UI, same look and themes): drag it to move, double-click to maximize or restore, Minimize/Maximize/Close on the right (Close hides to the tray). macOS keeps its native bar, which follows the theme picked in Settings (app 0.1.6 or newer; Auto follows the system). On macOS 26 the background of that bar comes from the page: keep opaque `fixed` or `sticky` boxes off the top edge of the window, or WebKit freezes its colour until a reload. What the app answered to the last theme is in Settings > Diagnostics > Layout panel. The bar is drawn first and the native one is removed only after it is on screen; if the shell refuses, the bar is hidden again. The window never has neither.
- On macOS downloads go to the Downloads folder, and a notification (or a message, if it failed) says when they are done (app 0.1.7 or newer).
- `Ctrl/Cmd+Shift+Space` shows or hides the window.
- A Bot that needs you or replies while the window is in the background gives a system notification. Clicking it is not detected on desktop: when you bring the window back within 10 minutes, it opens that Bot's chat.

## Security
- The window loads only the configured origin. Links to other sites open in the system browser.
- The page gets these permissions, for that origin only: system notifications; minimize, maximize/restore, close, drag, "is maximized" and the theme (light, dark or system) on the main window; and `titlebar_ready` (removes the native bar, no argument). No shell, file, or HTTP access, nothing else on the window.
- Each server address gets a window with a new label and its own permissions (Tauri keeps a label's permissions until the app quits), so after "Change address" the old origin keeps nothing. No app restart needed.
- The log (`superbot.log`, owner-only, 0600 on Unix, in the app's own log folder on Windows) holds only scheme, host and port of visited addresses and event types: never a path, query or fragment, since they can carry tokens.
- **Developer tools** (tray menu, only on click) open the remote page's inspector: it shows that page's traffic and storage, so use it only on your own server.
- Nothing secret is stored; you log in on the web page as in a browser.
- The first-run page has a strict CSP. For the server's pages the CSP is the server's own: the app doesn't add one.

## Build
`cd desktop && cargo test -p superbot-desktop-core`. The app needs the Tauri system libraries (Linux: `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`); then `cargo tauri build` in `desktop/app`. Icons: `desktop/app/icon-src/icon.svg` (the Squish robot) rendered to a 1024 px PNG, then `npx @tauri-apps/cli icon <png> -o desktop/app/icons`; keep only the ico, icns and png files already there.

## Limits
Notification click, signing, auto-update and a changeable URL in the UI are not done. The server must be at the root of its address (a path is dropped).

## Live status, attachments, reconnecting
- The page sends the tray its unread count and state (Bots at work, waiting for you, all quiet): tooltip and a coloured dot on the tray icon everywhere, a taskbar overlay on Windows, a badge count where the system has one.
- A system notification for an approval says so; a click opens that Bot's chat, where the card with Approve/Reject is. There are no buttons on the notification itself.
- Files can be dropped on the chat or pasted (a screenshot becomes `screenshot-<time>.png`); they are uploaded like the paperclip does.
- If the server goes away after it had worked, the page shows its "Connection lost" banner and reconnects with growing pauses (2 s up to 30 s); a reload that meets a dead server is retried the same way. The error page with "Change address" shows only if the server never answered.
