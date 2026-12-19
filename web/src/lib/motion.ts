// Motion: whether things may move, and same-document view transitions with a plain fallback (MWG same-document-transitions).
import { flushSync } from "svelte";

/** True when nothing should move: the system asks for less motion, or the app's Animations switch is off. */
export const calm = () =>
  typeof document === "undefined" || !document.startViewTransition ||
  document.documentElement.hasAttribute("data-motion-off") || matchMedia("(prefers-reduced-motion: reduce)").matches;

let seq = 0;
/** Runs `update` inside a view transition of the given kind (html[data-vt] picks the CSS), or right away when calm.
 *  The state still changes exactly once; clicks pass through the transition (::view-transition has no pointer events). */
export function move(kind: "view" | "bot" | "panel" | "theme" | "pop", update: () => void) {
  if (typeof document === "undefined") return update();
  const root = document.documentElement, app = document.querySelector<HTMLElement>(".app");
  const quiet = root.hasAttribute("data-motion-off") || matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Phone, list -> chat (or any view): the new screen slides in from the right. "pop" (in-app Back) is the way out.
  const push = !quiet && (kind === "view" || kind === "bot") && app?.dataset.view === "list" && matchMedia("(max-width: 720px)").matches;
  if (push || (kind === "pop" && !quiet)) return slide(push ? "push" : "pop", update);
  if (kind === "pop") return update();
  if (calm()) return update();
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

/** Phone screen slide (iOS style). With View Transitions the old screen stays under (dimmed, nudged); without them
 *  (Safari < 18) the incoming screen alone slides, through the Web Animations API. Only transform and opacity move. */
function slide(kind: "push" | "pop", update: () => void) {
  const root = document.documentElement, mine = ++seq;
  const ms = parseFloat(getComputedStyle(root).getPropertyValue("--motion-panel")) || 0;
  if (!document.startViewTransition) {
    update(); flushSync();
    const next = document.querySelector(kind === "push" ? ".app > .main" : ".app > .side");
    next?.animate({ transform: [kind === "push" ? "translateX(100%)" : "translateX(-25%)", "none"] }, { duration: ms, easing: "cubic-bezier(.16, 1, .3, 1)" });
    return;
  }
  root.dataset.vt = kind;
  const t = document.startViewTransition(() => { update(); flushSync(); });
  t.ready.catch(() => {});
  t.finished.finally(() => { if (seq === mine) delete root.dataset.vt; });
}

/** For a panel that takes the focus when it opens: returns a cleanup that, if the focus was inside it when it closed,
 *  gives it back to what opened it (or `fallback`), so it never drops to <body> — with or without a transition. */
export function focusBack(fallback: string) {
  const from = document.activeElement as HTMLElement | null;
  return () => queueMicrotask(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    (from?.isConnected && from !== document.body ? from : document.querySelector<HTMLElement>(fallback))?.focus({ preventScroll: true });
  });
}
