# 0043: Live pages: a Bot's page that works on every device

Date: 2026-12-27. Status: accepted.

## Context

"Run scripts" (ADR 0041) is only in Chromium, where a page can be shut off from the network. On Safari, iPhone and the desktop app a page with a filter or a calculation stays still. There no policy closes WebRTC and `preconnect`, and a script that never ends holds up the whole app, whose process the frame shares.

## Decision

- **A format of ours.** A page is live when it has `data-filter`, `data-sort` or one `<script type="text/logic">`, and no other script. Any other page is shown exactly as before.
- **No script of the Bot in the page, ever.** `/live.html`, public and without data, is in a frame with `sandbox="allow-scripts"`. Its policy loads nothing and allows one script, ours, by its hash. The policy is in the header and in the file, so a proxy that drops the header changes nothing. If no policy is in force, or the frame has an origin, nothing is shown there and the app shows the page still.
- **The HTML is copied through a list.** It is read in an inert document; only listed elements and attributes are made again in the page. No `link`, `iframe`, `script`, `meta`, address, or SVG `use`.
- **The logic runs in a Worker**: no page, no WebRTC, no storage, no network by the same policy. It hears what the user touches (`page.on`) and gives HTML back (`page.html(id, html)`), copied the same way.
- **One update at a time.** A flood of messages holds up the app on WebKit even if nobody reads them. So our code, first in the Worker, keeps the only way to the page for itself: errors, console, and Workers inside it too. What is asked for meanwhile replaces what was asked before; the next goes when the page says so, after four times what the last one cost. At most 300 KB and 5,000 elements at once, 30,000 in the page; one that takes over half a second is the last.
- **No answer for 5 seconds and the Worker is ended**: "This page stopped answering.", with "Start again".
- **It starts by itself.** There is no code to agree to in the page. **One switch turns it off**, for every device and for the pages already open: Settings, "Live pages" (`live_pages`). Then a live page is shown still, with a line that says so.
- **The app hears five words** from the frame: live, off, used, broken, stopped. Once used, a newer version is only told (ADR 0042).
- Writing in a field whose surroundings the logic writes again: the field itself never leaves the page, so focus, caret and the phone's keyboard stay.

## Rejected

- The Bot's scripts in the page with WebRTC taken away first: `preconnect` still gets out.
- An origin of its own for the pages: it separates from the app, as the sandbox does, and closes nothing.
- A browser on the server that sends pictures: heavy, and not accessible.
- Canvas drawn by the Worker: it stays empty on WebKit. Charts are SVG.

## Limits

- No library that needs the page: React, Chart.js.
- Heavy HTML or CSS can still slow the app down on WebKit, as in the still preview. A Worker can still take memory for 5 seconds, or for longer between two touches.
- `web/e2e/live-real.mjs` tries the ways out, the loops and the floods on Chromium and on WebKit for Linux. Safari, iPhone and the desktop app are not in it, nor is Firefox. If a new browser fails it, turn the switch off.
