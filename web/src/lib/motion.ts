// Motion: whether things may move, and same-document view transitions with a plain fallback (MWG same-document-transitions).
import { flushSync } from "svelte";

/** True when nothing should move: the system asks for less motion, or the app's Animations switch is off. */
export const calm = () =>
  typeof document === "undefined" || !document.startViewTransition ||
  document.documentElement.hasAttribute("data-motion-off") || matchMedia("(prefers-reduced-motion: reduce)").matches;

let seq = 0;
/** Runs `update` with the motion of the given kind: on a phone a pane slide, elsewhere a view transition (html[data-vt] picks the CSS), or right away when calm.
 *  The state still changes exactly once; clicks pass through the transition (::view-transition has no pointer events). */
export function move(kind: "view" | "bot" | "panel" | "theme" | "pop", update: () => void) {
  if (typeof document === "undefined") return update();
  const root = document.documentElement, app = document.querySelector<HTMLElement>(".app");
  const quiet = root.hasAttribute("data-motion-off") || matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Phone: moving between list, view and panel slides the pane (no View Transitions: they snapshot the page and look like a reload).
  if (matchMedia("(max-width: 720px)").matches) return kind === "theme" || !app || quiet ? update() : slide(app, update);
  if (kind === "pop" || calm()) return update();
  const mine = ++seq;
  if (kind === "bot") {
    // Same view, other Bot: change at once (what you type next must reach the new Bot's composer), then fade the column in.
    update(); flushSync();
    const ms = parseFloat(getComputedStyle(root).getPropertyValue("--motion-enter")) || 0;
    document.querySelector(".app > .main")?.animate({ opacity: [0.3, 1] }, { duration: ms, easing: "cubic-bezier(.16, 1, .3, 1)" });
    return;
  }
  root.dataset.vt = kind;
  const t = document.startViewTransition(() => { update(); flushSync(); });
  t.ready.catch(() => {}); // skipped by a newer one: the update still ran
  t.finished.finally(() => { if (seq === mine) delete root.dataset.vt; });
}

/** Phone: the pane that comes in slides over the one under it (iOS push), or the pane that leaves slides away (pop).
 *  Only that pane moves, with the Web Animations API; the others stay put and keep their scroll. Same pane: plain update. */
let running: Animation[] = [];
function slide(app: HTMLElement, update: () => void) {
  running.forEach((a) => a.finish());
  const rank = { list: 0, main: 1, panel: 2 }, before = app.dataset.view as keyof typeof rank, old = pane(app, before);
  update(); flushSync();
  const now = app.dataset.view as keyof typeof rank, cur = pane(app, now);
  if (now === before || !old || !cur || !old.isConnected) return; // nothing to slide, or the leaving pane is gone
  const forward = rank[now] > rank[before], top = forward ? cur : old, under = forward ? old : cur;
  const ms = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--motion-panel")) || 0;
  if (!ms) return;
  app.dataset.slide = "";
  const o = { duration: ms, easing: "cubic-bezier(.16, 1, .3, 1)", fill: "both" as const }, go = forward ? ["translateX(100%)", "none"] : ["none", "translateX(100%)"];
  running = [top.animate({ transform: go }, o), under.animate({ transform: forward ? ["none", "translateX(-25%)"] : ["translateX(-25%)", "none"] }, o)];
  const mine = running;
  Promise.all(mine.map((a) => a.finished)).catch(() => {}).finally(() => { if (running === mine) { delete app.dataset.slide; mine.forEach((a) => a.cancel()); running = []; } });
}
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
