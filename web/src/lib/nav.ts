// Phone history beyond the panes: modal dialogs get an entry (Back closes them, the view stays), a sentinel entry
// keeps the system's Back at the root from leaving a dead page, and a push waits for a Back we asked for.
// Pane entries ({depth, panel, view}) stay in the store; this only adds `dlg` and `base`.
import { navlog } from "./navlog.ts";

/** The iPhone app's history, in memory. iOS plays its swipe back over a picture of the page from before and can leave it still and deaf
 *  to taps; it only starts with an entry behind in the browser's list, so there is none: edgeSwipe() below does the gesture (ADR 0028).
 *  Same calls and the same popstate, so nothing else knows. `box` (sessionStorage) keeps it over a reload. */
export function memoryHistory(win: EventTarget, box?: Pick<Storage, "getItem" | "setItem">): History {
  let list: unknown[] = [null], at = 0;
  try { const s = JSON.parse(box?.getItem("nav") ?? ""); if (Array.isArray(s.list) && s.at in s.list) ({ list, at } = s); } catch { /* none, or blocked */ }
  const keep = () => { try { box?.setItem("nav", JSON.stringify({ list, at })); } catch { /* not kept */ } };
  const go = (n = 0) => void setTimeout(() => { // later, one at a time, like the browser's
    if (!n || !(at + n in list)) return;
    at += n; keep();
    win.dispatchEvent(Object.assign(new Event("popstate"), { state: list[at] }));
  });
  return {
    get state() { return list[at]; }, get length() { return list.length; }, scrollRestoration: "auto",
    pushState(s: unknown) { list = [...list.slice(0, ++at), s]; keep(); },
    replaceState(s: unknown) { list[at] = s; keep(); },
    go, back: () => go(-1), forward: () => go(1),
  };
}

export const EDGE = 24, PULL = 60; // px: where the swipe starts (the Bridge's pile leaves it the same), and how far it goes before it counts
/** The iPhone app's swipe back: from the left edge, more across than down. It only listens, so scrolling stays the browser's. */
export function edgeSwipe(win: EventTarget, can: () => boolean, back: () => void) {
  let from: { x: number; y: number } | null = null;
  const on = (type: string, fn: (t: TouchList) => void) => win.addEventListener(type, (e) => fn((e as TouchEvent).touches), { capture: true, passive: true });
  on("touchstart", (t) => { from = t.length === 1 && t[0].clientX < EDGE && can() ? { x: t[0].clientX, y: t[0].clientY } : null; });
  on("touchmove", (t) => {
    if (!from) return;
    const dx = t[0].clientX - from.x, dy = Math.abs(t[0].clientY - from.y);
    if (t.length > 1 || (dy > 10 && dy > dx)) from = null; // a scroll
    else if (dx >= PULL) { from = null; back(); }
  });
  on("touchend", () => { from = null; }); on("touchcancel", () => { from = null; });
}

export interface Env { hist: History; win: EventTarget; phone: () => boolean; standalone: boolean }

export function createNav(env: Env) {
  const { hist, win } = env;
  const open: HTMLDialogElement[] = [];
  let handled = false; // the last popstate was ours: the store has nothing to follow
  let waiting = false; // a Back we asked for (a dialog closed by the app) has not arrived
  let later: (() => void)[] = [];

  const flush = () => { const f = later; later = []; f.forEach((fn) => fn()); };

  /** The entry is of a dialog that is closed. */
  const spare = () => (hist.state?.dlg ?? 0) > open.length;

  /** One taken out of the page while open (the session ended) sends no `close`: counted as open, it would take every Back from then on. */
  const prune = () => { for (let i = open.length; i--;) if (!open[i].isConnected) open.splice(i, 1); };

  /** A dialog opened (phone): one entry, so Back closes it. */
  function opened(d: HTMLDialogElement) {
    prune();
    if (!env.phone() || open.includes(d)) return;
    open.push(d);
    hist.pushState({ ...hist.state, dlg: open.length, base: undefined }, "");
    const closed = () => { // on it, not on the document: one taken out of the page right after close() still gets here. Capture: before its own listeners
      if (d.open) return; // it comes late: the dialog is open again, with the same entry
      d.removeEventListener("close", closed, true);
      const i = open.indexOf(d);
      if (i < 0) return;
      open.splice(i, 1);
      if (!waiting && spare()) { waiting = true; hist.back(); } // closed by the app or Esc, not by Back
    };
    d.addEventListener("close", closed, true);
  }

  win.addEventListener("popstate", (e) => {
    navlog.pop(e);
    prune();
    if (waiting) {
      handled = true;
      if (spare()) return hist.back(); // the next one only now: WebKit makes one of two asked together, and a count would wait for ever and drop the next swipe
      waiting = false; flush(); return;
    }
    const level = hist.state?.dlg ?? 0;
    if (open.length > level) {
      handled = true;
      const d = open[open.length - 1];
      // One that is on a page of its own goes back a page, and stays with its entry.
      if (!d.dispatchEvent(new Event("back", { cancelable: true }))) hist.pushState({ ...hist.state, dlg: open.length, base: undefined }, "");
      else d.close(); // it sees dlg == length: no second Back
      return;
    }
    if (hist.state?.base) hist.pushState({ depth: 0 }, ""); // Back at the root: stay (the store then shows the list)
  });

  return {
    opened,
    /** True once for a popstate the store should ignore. */
    ownPop: () => { const h = handled; handled = false; return h; },
    /** pushState/replaceState for panes; a push waits for a pending Back so it does not land on the wrong entry. */
    write(push: boolean, state: object) {
      const go = () => hist[push && !hist.state?.dlg ? "pushState" : "replaceState"](state, "");
      if (waiting) later.push(go); else go();
    },
    /** The app's Back, after a pending one: WebKit would drop one of the two. */
    back() { if (waiting) later.push(() => hist.back()); else hist.back(); },
    /** Standalone only: an entry under the first one, so the first Back lands on the sentinel and not outside. */
    sentinel() {
      if (!env.standalone || hist.state?.dlg) return;
      if (!hist.state?.base && !hist.state?.depth) hist.replaceState({ base: true }, "");
      if (hist.state?.base) hist.pushState({ depth: 0 }, "");
    },
  };
}

/** The in-app Back slides out only for its own popstate: a back() that moved nothing must not make the next system
 *  swipe slide twice, so the ask expires; and a Back the browser already animated (iOS swipe, Safari 18+) never slides. */
export const BACK_MS = 1000;
export const ownBack = (askedAt: number, now: number, uaMoved?: boolean) => !uaMoved && now - askedAt >= 0 && now - askedAt < BACK_MS;

const browser = typeof window !== "undefined";
const iosApp = browser && (navigator as { standalone?: boolean }).standalone === true; // only iOS has it
const stub = { state: null, pushState() {}, replaceState() {}, back() {}, go() {} } as unknown as History; // Node (unit tests of the store)
const session = () => { try { return sessionStorage; } catch { return undefined; } };
/** What everyone reads and writes in place of `history`. */
export const hist: History = !browser ? stub : iosApp ? memoryHistory(window, session()) : history;
export const nav = createNav(browser ? {
  hist, win: window,
  phone: () => matchMedia("(max-width: 720px)").matches,
  standalone: !iosApp && matchMedia("(display-mode: standalone)").matches, // in memory there is no outside to land on
} : { hist: stub, win: new EventTarget(), phone: () => false, standalone: false });

/** Starts the iPhone app's swipe; `back` is the store's, so it slides like the Back button. */
export const watchSwipe = (back: () => void) => { if (iosApp) edgeSwipe(window, () => !!(hist.state?.dlg || hist.state?.depth), back); };

if (browser) { // every modal dialog gets its entry, without each component knowing
  const show = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { show.call(this); nav.opened(this); };
}

/** Before a notification opens something: closes the dialogs that would cover it. One that refuses Esc (busy) stays. */
export async function closeDialogs() {
  for (const d of [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].reverse()) {
    if (!d.dispatchEvent(new Event("cancel", { cancelable: true }))) continue;
    const closed = new Promise((r) => d.addEventListener("close", r, { once: true }));
    d.close();
    await closed; // its history entry goes first (above), then the view writes its own
  }
}
