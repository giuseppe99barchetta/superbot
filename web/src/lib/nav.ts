// Phone history beyond the panes: modal dialogs get an entry (Back closes them, the view stays), a sentinel entry
// keeps the system's Back at the root from leaving a dead page, and a push waits for a Back we asked for.
// Pane entries ({depth, panel, view}) stay in the store; this only adds `dlg` and `base`.
import { navlog } from "./navlog.ts";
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
    d.addEventListener("close", () => { // on it, not on the document: one taken out of the page right after close() still gets here. Capture: before its own listeners
      const i = open.indexOf(d);
      if (i < 0) return;
      open.splice(i, 1);
      if (!waiting && spare()) { waiting = true; hist.back(); } // closed by the app or Esc, not by Back
    }, { capture: true, once: true });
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
    if (open.length > level) { handled = true; open[open.length - 1].close(); return; } // that close sees dlg == length: no second Back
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
const stub = { state: null, pushState() {}, replaceState() {}, back() {} } as unknown as History; // Node (unit tests of the store)
export const nav = createNav(browser ? {
  hist: history, win: window,
  phone: () => matchMedia("(max-width: 720px)").matches,
  standalone: matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true,
} : { hist: stub, win: new EventTarget(), phone: () => false, standalone: false });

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
