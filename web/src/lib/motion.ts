// Motion: whether things may move, and same-document view transitions with a plain fallback (MWG same-document-transitions, motion).
import { flushSync } from "svelte";

/** True when nothing should move: the system asks for less motion, or the app's Animations switch is off. */
export const calm = () =>
  typeof document === "undefined" || !document.startViewTransition ||
  document.documentElement.hasAttribute("data-motion-off") || matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How much may move: "off" when the app's Animations switch is off, "soft" when the system asks for less motion
 *  (iOS Reduce Motion: a short fade instead of a slide, never nothing), else "full". */
export const level = (): "full" | "soft" | "off" =>
  typeof document === "undefined" || document.documentElement.hasAttribute("data-motion-off") ? "off"
    : matchMedia("(prefers-reduced-motion: reduce)").matches ? "soft" : "full";

export const EASE = "cubic-bezier(.2, .8, .2, 1)"; // spring-like settle, no overshoot

/** The one way the app animates from script: transform/opacity keyframes on `el` (GPU only).
 *  Soft keeps only the opacity, in 120 ms; off, or nothing left to change, gives null. */
export function play(el: Element, frames: Keyframe[], ms = 280): Animation | null {
  const l = level();
  if (l === "off" || !el.animate) return null;
  if (l === "soft") {
    frames = frames.map((f) => ({ opacity: f.opacity ?? 1 }));
    if (frames.every((f) => f.opacity === frames[0].opacity)) return null;
    ms = 120;
  }
  return el.animate(frames, { duration: ms, easing: EASE, fill: "both" });
}

let seq = 0;
/** Runs `update` with the motion of the given kind: on a phone a pane slide, elsewhere a view transition (html[data-vt] picks the CSS), or right away when calm.
 *  The state still changes exactly once; clicks pass through the transition (::view-transition has no pointer events). */
export function move(kind: "view" | "bot" | "panel" | "theme" | "pop", update: () => void) {
  if (typeof document === "undefined") return update();
  const root = document.documentElement, app = document.querySelector<HTMLElement>(".app");
  // Phone: moving between list, view and panel slides the pane (no View Transitions: they snapshot the page and look like a reload).
  // Reduce Motion still gets a fade (play() keeps only the opacity); only the app's own switch stops it.
  if (matchMedia("(max-width: 720px)").matches) return kind === "theme" || !app || level() === "off" ? update() : slide(app, update);
  if (kind === "pop" || calm()) return update();
  const mine = ++seq;
  if (kind === "bot") {
    // Same view, other Bot: change at once (what you type next must reach the new Bot's composer), then fade the column in.
    update(); flushSync();
    const main = document.querySelector(".app > .main"), a = main && play(main, [{ opacity: 0.3 }, { opacity: 1 }], 180);
    if (a) a.finished.then(() => a.cancel(), () => {});
    return;
  }
  root.dataset.vt = kind;
  const t = document.startViewTransition(() => { update(); flushSync(); });
  t.ready.catch(() => {}); // skipped by a newer one: the update still ran
  t.finished.finally(() => { if (seq === mine) delete root.dataset.vt; });
}

/** Phone: the pane that comes in slides over the one under it (iOS push), or the pane that leaves slides away (pop);
 *  the one under moves a little and darkens (the .scrim between them). A new view in the same pane rises in.
 *  Only those panes move; the others stay put and keep their scroll. */
let running: Animation[] = [];
function slide(app: HTMLElement, update: () => void) {
  running.forEach((a) => { a.finish(); a.cancel(); }); // finished panes keep their last frame until cancelled
  const rank = { list: 0, main: 1, panel: 2 }, before = app.dataset.view as keyof typeof rank;
  let old = pane(app, before);
  const copy = before === "panel" ? old?.cloneNode(true) as HTMLElement | undefined : undefined; // the panel unmounts on close
  update(); flushSync();
  const now = app.dataset.view as keyof typeof rank, cur = pane(app, now);
  if (!old || !cur) return;
  if (!old.isConnected && copy && now !== before) { // a still copy slides away in its place, then goes
    copy.inert = true; copy.setAttribute("aria-hidden", "true"); app.append(copy); old = copy;
  }
  if (now === before) { // same pane, other view (the Bridge -> a chat): the new one comes in
    const a = old !== cur && play(cur, [{ opacity: 0, transform: "translateX(24px)" }, { opacity: 1, transform: "none" }], 240);
    if (a) a.finished.then(() => a.cancel(), () => {});
    return;
  }
  if (!old.isConnected) return; // the leaving pane is gone
  const forward = rank[now] > rank[before], top = forward ? cur : old, under = forward ? old : cur;
  const scrim = app.querySelector<HTMLElement>(":scope > .scrim");
  if (scrim) scrim.dataset.over = rank[forward ? before : now] ? "main" : "side";
  const sway = (a: Keyframe, b: Keyframe) => (forward ? [a, b] : [b, a]);
  const ends = sway({ opacity: 0, transform: "translateX(100%)" }, { opacity: 1, transform: "none" });
  running = [
    // opaque early (in) and late (out): a see-through pane over another looks like a glitch
    play(top, [ends[0], { opacity: 1, offset: forward ? 0.3 : 0.7 }, ends[1]], 300),
    play(under, sway({ transform: "none" }, { transform: "translateX(-25%)" }), 300),
    scrim && play(scrim, sway({ opacity: 0 }, { opacity: 1 }), 300),
  ].filter((a): a is Animation => !!a);
  const done = () => { if (old === copy) copy?.remove(); };
  if (!running.length) return done();
  app.dataset.slide = "";
  const mine = running;
  // a finish that never comes (rendering held by a system swipe) must not leave the panes stacked: data-slide shows all of them
  setTimeout(() => { if (running === mine) settle(); }, 400);
  Promise.all(mine.map((a) => a.finished)).catch(() => {}).finally(() => { done(); if (running === mine) { delete app.dataset.slide; mine.forEach((a) => a.cancel()); running = []; } });
}
/** Ends a pane slide now. A Back that is not ours (the system swipe) calls it, so the pane it lands on takes taps at once
 *  instead of sitting under the stacked panes of data-slide; finish() resolves `finished`, which removes data-slide and the copy. */
export function settle() { running.forEach((a) => a.finish()); }
const pane = (app: HTMLElement, v: string) => app.querySelector<HTMLElement>(`:scope > .${v === "list" ? "side" : v}`);

/** For a panel that takes the focus when it opens: returns a cleanup that, if the focus was inside it when it closed,
 *  gives it back to what opened it (or `fallback`), so it never drops to <body> — with or without a transition. */
export function focusBack(fallback: string) {
  const from = document.activeElement as HTMLElement | null;
  return () => queueMicrotask(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    (from?.isConnected && from !== document.body ? from : document.querySelector<HTMLElement>(fallback))?.focus({ preventScroll: true });
  });
}
