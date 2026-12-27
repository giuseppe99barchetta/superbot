# Desktop app changelog

One `## <version> - <date>` section per release: CI publishes it as the release notes. Changes to the web interface come with the server, not with this app.

## 0.1.8 - 2026-12-27
- **macOS and Linux:** HTML pages and HTML files of the Bots are shown: their preview was blank. Their scripts stay off in the app, as before.

## 0.1.7 - 2026-12-27
- **macOS:** downloads work: files of the Bots, deliveries, backup exports and the Office postcard are saved in the Downloads folder, and the app tells you when they are done.
- **macOS:** a click on the Dock icon brings back the window closed with the red button.

The server must be up to date too: without it, a file that is no longer there is saved as an error page instead of being reported.

## 0.1.6 - 2026-12-24
- **macOS:** the window title bar now follows the theme picked in SuperBot's Settings (light, dark or auto), instead of always following the system.

The server must be up to date too: features of the web interface arrive with the server, not with this app.

## 0.1.5 - 2026-12-19
- Automatic updates: the app checks at start and from the tray (**Check for updates**), and installs a signed update only after you confirm. This version has to be installed by hand.

## 0.1.4 - 2026-12-19
- The tray icon and badge show the live status.
- The app reconnects by itself when the connection drops, waiting longer between attempts.
- You can paste files.
- New icons.
- Approval notifications now say that an approval is needed.

## 0.1.3 - 2026-12-19
- Clicking a system notification shows the window and opens that Bot's chat.

## 0.1.2 - 2026-12-19
- The version number is raised, so the installers upgrade the app you already have.

## 0.1.1 - 2026-12-19
- **Windows and Linux:** the title bar is now part of the web interface; the native bar stays as a fallback.
- **Windows:** fixed a freeze when saving the server address.
- A window explains when the server page cannot be loaded.
- New log file and developer tools in the tray menu. The log does not record page paths.
