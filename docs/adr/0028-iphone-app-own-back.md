# 0028: The iPhone app keeps its own history and swipe back

Date: 2026-12-24. Status: accepted.

## Context

On the installed iPhone app, a swipe back from a chat to the list could leave the page still and deaf to taps. It never happened in WebKit or Chromium under test, where the system's gesture can't be made. In WebKit's source that gesture moves the live page into a temporary view under a picture of the page before, and gives it back when a list of signals has come. None of that is visible to the page, or in its hands.

## Decision

- **Only in the iPhone app** (`navigator.standalone`), the app's entries live in memory (`memoryHistory` in `web/src/lib/nav.ts`), with the browser's calls and the same `popstate`. The browser's own list stays at one entry, and with nothing behind iOS doesn't start its gesture.
- **The app does the swipe** (`edgeSwipe`): from 24px of the left edge, once 60px across, it is the Back button.
- `sessionStorage` keeps the entries when iOS reloads the page.
- Everywhere else, Android's installed app included, it is the browser's history as before.
- Taps go to the open pane even while another is still sliding away, and a Back that closes a dialog also shows the pane its entry says.

## Limits

- That the system's gesture was the cause is an inference: not proved on a phone. The navigation log (Settings, Diagnostics) stays over a restart to tell.
- The pane doesn't follow the finger: it slides once the swipe counts.
- `/lab` is a page of its own: after it, iOS has entries behind again until the app is closed.
