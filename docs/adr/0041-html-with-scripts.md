# 0041: A Bot's HTML page can run its scripts, off the network

Date: 2026-12-27. Status: accepted.

## Context

A chart or a table with a filter needs scripts. The page is written by a Bot, perhaps from text it read elsewhere: with scripts and a network it could send out what it contains. A sandbox and a content policy keep it away from the app, but not from the network: WebRTC and `prerender` still get out.

## Decision

- An HTML file opens still, as before. **Run scripts** runs it for that opening only: not remembered, and gone at any change of the file.
- It runs in two frames. `/frame.html`, public and without data, has `sandbox allow-scripts`, a policy that loads nothing, and `Connection-Allowlist: ()`, which closes every connection. The page is in a frame inside it and takes both; where it tries to go is stopped by the outer one. Never `allow-same-origin`, popups, forms, downloads, dialogs or navigation of the app.
- The app hands the page over with a message, and listens to none.
- **Closed unless proven.** The header is only in Chromium and may change. The button is there from Chromium 160. Then `/frame.html` tries a WebRTC connection, with no server named, and shows the page only when the browser reports that the list blocked it. No header (a proxy dropped it), a browser that ignores it, no answer: a line says that scripts stay off.
- Not on Safari and Firefox, which don't have the header, nor over plain HTTP outside loopback, where the browser doesn't tell its version. Not in the desktop app: its shell opens other addresses in the browser, a way out. There, a file that has scripts comes with a line that says they stay off.
- The shell's filter is asked for the frames of the page too on macOS and Linux: it lets `about:srcdoc` through, the text of the still preview (before 0.1.8 it didn't, and every HTML file was blank there). Where that text tries to go is stopped by the policy around it, before the shell hears of it: nothing opens in the browser.

## Rejected

- The version alone: it says what a browser could do, not that the header arrived and holds.
- Scripts with a warning where the network stays on: a warning doesn't stop a page.
- Serving the file itself as `text/html`: it would be on the app's origin.

## Limits

- `web/e2e/html-real.mjs` tries the ways out against a real botd. If a new Chromium fails it, take the button away.
- Tried on Chromium only. For filters and calculations on every device: live pages, ADR 0043.
