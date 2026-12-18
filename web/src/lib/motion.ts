// Motion: whether things may move, and same-document view transitions with a plain fallback (MWG same-document-transitions).
import { flushSync } from "svelte";

/** True when nothing should move: the system asks for less motion, or the app's Animations switch is off. */
export const calm = () =>
  typeof document === "undefined" || !document.startViewTransition ||
  document.documentElement.hasAttribute("data-motion-off") || matchMedia("(prefers-reduced-motion: reduce)").matches;

let seq = 0;
/** Runs `update` inside a view transition of the given kind (html[data-vt] picks the CSS), or right away when calm.
 *  The state still changes exactly once; clicks pass through the transition (::view-transition has no pointer events). */
export function move(kind: "view" | "bot" | "panel" | "theme", update: () => void) {
  if (calm()) return update();
  const root = document.documentElement, mine = ++seq;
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

/** For a panel that takes the focus when it opens: returns a cleanup that, if the focus was inside it when it closed,
 *  gives it back to what opened it (or `fallback`), so it never drops to <body> — with or without a transition. */
export function focusBack(fallback: string) {
  const from = document.activeElement as HTMLElement | null;
  return () => queueMicrotask(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    (from?.isConnected && from !== document.body ? from : document.querySelector<HTMLElement>(fallback))?.focus({ preventScroll: true });
  });
}
