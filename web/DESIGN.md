# SuperBot design

The look is "Graphite & Signal". Source of truth for values: `src/tokens.css`. Rules in this file are what the code must keep to; `npm run contrast` checks the colour rules.

## 1. Principles

- **Quiet chrome, loud Bots.** The interface is warm graphite and white. The colour comes from the Bots' avatars.
- **Status without green.** Working is a filled dot with a pulse. Amber means "needs you". Red means "failed". Never rely on colour alone: pair each with text or shape.
- **One accent, neutral.** The primary action is white on dark, graphite on light. No brand colour in the chrome.
- **Hairlines first.** Dividers and edges are 1px lines. Shadow is only for things that float (menus, dialogs).
- **Calm by default.** Motion is short, moves only `transform` and `opacity`, becomes short fades when the system asks for less motion, and turns off with the in-app switch.

## 2. Colour

- Every colour is a `light-dark()` pair, so the theme follows `color-scheme`. The theme choice lives in a `<meta name="color-scheme">`.
- Neutrals have hue 75 and almost no chroma: warm, never beige.
- Text tokens: `--fg` (primary), `--fg-dim` (secondary, at least 4.5:1 on every surface), `--fg-faint` (icons and large meta, at least 3:1).
- Status: `--attn` (needs you), `--fail` (failed), `--live` (working, same as `--signal`). Status as text uses `--attn-ink` and `--fail-ink`, which pass 4.5:1.
- Threads: `--th-1` to `--th-5`, given in rotation to the user's requests. Only for the line and the knot in the chat's margin and on the Bridge (wires, knots), never for text, always next to the thread's title or with it a tap away. At least 3:1 on `--bg` and `--bg-raised`; clear of amber and red, no green.
- Focus ring: `--focus` (= `--signal`), at least 3:1 against the surface.
- Forced colours and `prefers-contrast: more` swap in system colours and stronger lines.
- Rule: no hex or `rgb()` in components. Use tokens. Only `tokens.css` defines colour values.

## 3. Type

- Font: Bricolage Grotesque (`public/font.woff2`, OFL), with system fallbacks. Mono: system monospace for code.
- Scale: `--t-xs` 12, `--t-sm` 13, `--t-md` 15 (body), `--t-lg` 17, `--t-xl` 21, `--t-2xl` 28, `--t-3xl` 36. Sizes are `rem`, so the OS text size is respected.
- Weights: 400, 520, 620, 720.
- Rule: no font size outside the scale. No text below 12px.
- Line length: body text at most `--measure` (68ch).
- Rule: inputs and selects are 16px under 720px wide, so iOS does not zoom on focus.

## 4. Space and shape

- Space: 4px base. `--s-1` (4) to `--s-12` (48).
- Radius: concentric. A child's radius is its parent's radius minus its padding. Scale: `--r-xs` 6, `--r-sm` 10, `--r-md` 14, `--r-lg` 20, `--r-xl` 28, `--r-pill`.
- Touch target: `--tap` 44px for every control under 720px wide and on any touch screen (`pointer: coarse`). Desktop icon buttons are 36px (`.btn-icon`).

## 5. Depth and layout

- Edges: `--edge` (1px inset line). Surfaces: `--bg` (canvas), `--bg-side` (sidebar, rails), `--bg-raised` (cards, composer, dialogs), `--bg-sunken` (wells, code, tracks), `--bg-bubble` (your messages).
- Shadows: `--lift` for cards at rest, `--float` for menus and dialogs. No shadow on plain text blocks.
- Layout: sidebar `--side-w` 288px, side panel `--panel-w` 380px. Below 720px the app shows one pane at a time.
- Rule: use flex, grid and intrinsic sizes. No layout from JS measurements.

## 6. Motion

The motion system. Tokens: `--motion-*` in `tokens.css`. Only `transform` and `opacity` move; nothing here changes layout or blocks clicks.

| Job | Token | Duration |
|---|---|---|
| Hover, press | `--motion-press` | 120ms |
| A message, toast or banner arriving | `--motion-enter` | 180ms |
| Leaving (quicker than arriving) | `--motion-exit` | 140ms |
| Switching views | `--motion-view` | 120ms |
| Right panel, dialogs | `--motion-panel` | 240ms |
| Timeline bars, counters | `--motion-grow` | 420ms |

- Slide distance: `--motion-shift` 8px.
- Easing: `--motion-ease-out` (`cubic-bezier(.2, .8, .2, 1)`) for arriving, `--motion-ease-in` for leaving, `--motion-spring` for small overshoot.
- Less motion (`prefers-reduced-motion: reduce`, e.g. iOS Reduce Motion): every duration is 120ms and `--motion-shift` 0, so things fade instead of travelling; loops that travel stop, the typing and live dots only breathe (opacity). Never nothing: a static app feels broken.
- Off switch (`html[data-motion-off]`, in Settings): every duration is 0 and nothing animates; the status dot and text still show the state.
- Script motion goes through `play()` in `lib/motion.ts` (one easing, opacity-only in 120ms with less motion, nothing when off). Phone panes: the new pane slides over from the right (300ms), the one under moves 25% left and darkens (`.scrim`); Back reverses it.
- Rule: no `transition: all`. No animation on layout properties. Animations must be interruptible.

## 7. Accessibility floor

- Contrast: text 4.5:1, large text and icons 3:1, controls and focus 3:1. Checked by `npm run contrast` (solid colour pairs only).
- Focus: visible on every control with `:focus-visible`. Inputs may hide the default outline only if a ring or border replaces it.
- Names: every icon-only button has `aria-label`. Status changes that matter are announced (`aria-live`).
- Keyboard: every action reachable with Tab. Shortcuts are listed in `aria-keyshortcuts`.
- Zoom: layout holds at 200%.

## 8. Components

- Global classes live in `src/ui.css`, `src/ui-b.css` and `src/bridge.css` (the Bridge only). Components use those classes.
- Shared patterns (buttons, fields, dialogs, lists) live in `ui.css`. A component may keep a scoped `<style>` block for its own layout (ADR 0006, amended 2026-12-19).
- Rule: a scoped block uses tokens only. No colour values, and font sizes from the scale (16px inputs on phones are the one exception).
- Bridge: one time drives the map, the cards, the lanes and the log, all pure functions of (data, time) in `lib/bridge.ts`. Looking back answers nothing. A number in its head is a filter: it equals the rows it shows. A Bot, a task or the usage opens in the one panel, never in a view of its own (ADR 0022). With one project on show, jobs and cards are filtered once, in `Bridge.svelte`; what isn't shown is told ("Elsewhere", "3 decisions in other projects"), and an open task keeps every job. The map has two layouts in the page and a container query shows one; seats and wires are in percent, nothing is measured.
- Office (ADR 0030): what a Bot does is a pure function of the store's data (`lib/office.ts`); `officestage.ts` is the only file that touches the canvas and time. No data, no activity: only idle people may do something nobody told. Every state has a word, a sign and a pose, never a colour alone. Names, bubbles and buttons are HTML over the drawing, the canvas is hidden from screen readers. A tap on a person only opens its card; what acts on a Bot is a button in the card, made of the parts of the chat and the Bridge (`QuestionCard`, `RunActs`, `store.send`), and does nothing for 0.4 s after the buttons move (`Hold`). A window of the card ("Hand on a job") is a `dialog.dlg` out of its `.body`; what it opens waits for its `close` event, or on a phone Back finds an entry too many. The Bot's screen is in the card, never in the scene. A thing of the room that tells something (`lib/officethings.ts`, seven at most) is mute while all is well: its label shows by the pointer, the focus or a tap, and by itself only when something is wrong.
  Looking back (ADR 0034) is the same scene at a past time (`lib/replay.ts`). The word "Replay" and a frame around the scene stay on show, the card has nothing that acts, and one tap goes back to now.
  The bar has only what is used all the time; every other choice goes in the "View" menu (`OfficeView.svelte`), with its words. A sound is made in `lib/officesound.ts` only, never before the user turned it on.
  Wall mode is the same scene for a second monitor: nothing private on it (no title, text, screen or message) and nothing that acts; Esc or a tap leaves. Whatever is added to the Office must stay out of it, unless it says who works or who waits.
  Three exceptions, for this view only: the scene has its own palette (`officeart.ts`, `officemap.ts`), and the words that lie on it have fixed colours (`Office.svelte`), as the drawing's light doesn't follow the theme's surfaces; pan and zoom are measured in JS. Canvas text is not allowed.
- Changes (ADR 0031): in a task's card, for a task with a repository. Added and removed lines have a sign and a tint, no green. On a touch screen the whole line takes the tap, elsewhere its number does, so the code can be selected; the arrows go through the lines, which are one Tab stop. Comments live in `lib/drafts.svelte.ts` until they are sent. From an approval, a review and the Office they open in a window (`ChangesDialog`, one for the app; `SeeChanges` is its button): 960 px wide, the whole screen on a phone.
- A Bot's page (ADR 0042): `PageView` shows it, in Workspace's window and in the panel beside the chat (`PagePanel`). From 1100px the two share the room: 55% to the page, at least 420px, at least 380px to the chat, and the edge is dragged. Under that, or with "Wider", it covers the chat; on a phone it is the whole screen. Only the layout changes: the page is never loaded again for it. A new version gets a new frame, or the phone's Back would step through the old ones. What it says is a `role="status"` and never moves the focus. Escape closes it only from inside the panel. "Ask for a change", or "Bring it back" on an older version, writes in the draft and never sends: the focus goes to the text field, and a page that covers it goes back beside the chat or closes.
- A live page (ADR 0043) starts by itself, with no button and nothing said. Under it, in a `role="status"`, only what went wrong: "Its controls don't work here. Everything else is shown.", or "This page stopped answering." with "Start again".
- Pending (ADR 0026): in the map's place from 860px, under the decisions on a phone. Titles are never cut. A row that leaves its group hands the focus to the next one. A date is applied by its button, never on `change`: the iOS wheel fires it while it turns.
- Secrets (ADR 0027): one dialog, from the card of a Bot that asks (`Question.secret`) and from Settings; no button of its own in the chat. The value lives only in it: never in a draft, a toast, storage or a URL. It doesn't close on a tap outside. The buttons stay in sight.
- Toasts: a list of quick actions gives `toast()` a `slot`, so its last message replaces the one before.
- Back on phones: read and write `hist` from `lib/nav.ts`, never `history`: in the iPhone app it is in memory and the swipe is ours (ADR 0028).
- Swipe (the Bridge's pile): touch and pen only, each gesture has a button and a key. No gesture, key or button approves on its own: Approve always opens `askApprove()`, with the whole text. Deny goes at once. The card in use never changes under the finger or the focus.
- Confirmations: `ask()` from `lib/confirm.svelte.ts`, never the browser's `confirm()`. The title is the question, the button names the action ("Delete Bot"), `danger` for what cannot be undone.
- Icons: one set, `Icon.svelte`. Do not add a second icon set.
- Avatars: `Avatar.svelte`, the only place that chooses between the robot, the person of the Office ("People instead of robots", off) and the square with the initial (Characters: `Status only`), for this device. Outside Characters: `People` a face has no mood. Ring, dot and words of a state are the same for both, and at work both move: a robot's eyes `scan`, a person takes turns with the Office's two typing frames (`glance`). A light colour gets an outline so it shows on a light surface.

## 9. Checks

- `npm run contrast`: colour pairs in both themes. Exit 1 on a failure.
- `npm run check`: types.
- Before a visual change ships, look at it at 375px and 1280px, in both themes.
