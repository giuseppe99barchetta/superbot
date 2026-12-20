// Navigation log for Diagnostics: what happens around a Back (popstate, history writes, animations, SSE, bfcache).
// Off: no listeners, no patched history, and note()/sse() return at the first check. Nothing leaves the page.
const MAX = 30, AFTER_POP = 400;
type St = { depth?: number; dlg?: number; base?: boolean } | null;

export function createNavLog(now: () => number = () => performance.now()) {
  let lines: string[] = [], lastPop = -Infinity, prev: St = null, off: (() => void) | null = null, inPop = false;
  let win: Window, doc: Document, touched = true;
  const anims = () => doc.getAnimations?.().length ?? "n/a";
  const add = (s: string) => { lines.push(`${now().toFixed(1).padStart(9)}  ${s}`); if (lines.length > MAX) lines.shift(); };
  const where = (s: St) => (s?.dlg ? `dlg${s.dlg}` : s?.base ? "base" : `d${s?.depth ?? 0}`);
  const tag = (e: Element | null) => (e ? e.tagName.toLowerCase() + (e.classList?.length ? "." + [...e.classList].slice(0, 2).join(".") : "") : "none");
  const json = (s: unknown) => { try { return JSON.stringify(s); } catch { return "?"; } };

  return {
    get on() { return !!off; },
    text: () => lines.join("\n"),
    /** Within 1 s of a popstate: the panel skips its own layout reads so it does not add work to the swipe it measures. */
    busy: () => now() - lastPop < 1000,
    note(s: string) { if (off) add(s); },
    /** Each SSE event; logged only in the 400 ms after a popstate. */
    sse(type: string) { if (off && now() - lastPop < AFTER_POP) add(`sse ${type}  +${Math.round(now() - lastPop)}ms after popstate`); },
    /** Called first in nav.ts's popstate listener, the first one registered, so the work measured includes the app's. */
    pop(e: Event) {
      if (!off) return;
      const t0 = now(), s = (e as PopStateEvent).state as St, ua = (e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition;
      lastPop = t0; inPop = true; touched = false;
      add(`popstate ${where(prev)}→${where(s)} ${json(s)}  ua-transition ${ua ?? "n/a"}  anims ${anims()}  focus ${tag(doc.activeElement)}`);
      // the longest gap between frames in the next 600 ms: works where longtask does not (Safari)
      let last = t0, worst = 0;
      const frame = () => { const t = now(); worst = Math.max(worst, t - last); last = t; if (t - t0 < 600) win.requestAnimationFrame(frame); else add(`  longest frame gap ${worst.toFixed(1)}ms in 600ms after popstate`); };
      win.requestAnimationFrame(frame);
      prev = s;
      // the task ends after every listener and Svelte's render (microtasks); the frame shows what is left running
      setTimeout(() => { inPop = false; const t1 = now(); win.requestAnimationFrame(() => add(`  popstate work ${(t1 - t0).toFixed(1)}ms (listeners+render), frame +${(now() - t0).toFixed(1)}ms, anims ${anims()}`)); });
    },
    start(w: Window = window, d: Document = document) {
      if (off) return;
      win = w; doc = d;
      const h = win.history, push = h.pushState, replace = h.replaceState;
      prev = h.state;
      const wrap = (name: string, real: History["pushState"]) => function (this: History, s: St, u: string, url?: string | URL | null) {
        add(`${name} ${where(prev)}→${where(s)} ${json(s)}${inPop ? "  (inside popstate)" : ""}`);
        prev = s; return real.call(this, s, u, url);
      };
      h.pushState = wrap("pushState", push); h.replaceState = wrap("replaceState", replace);
      const page = (e: Event) => add(`${e.type} persisted ${(e as PageTransitionEvent).persisted}`);
      const vis = () => add(`visibility ${doc.visibilityState}`);
      // the first touch after a Back: how soon, and whether it hit something the user cannot see or use
      const down = (e: Event) => {
        if (touched || now() - lastPop > 3000) return;
        touched = true;
        const t = e.target as Element, app = doc.querySelector(".app"), view = app?.getAttribute("data-view");
        const pn = t.closest?.(".app > *"), shown = !pn || pn.matches(view === "list" ? ".side" : view === "panel" ? ".panel" : ".main");
        const bad = [!shown && "pane not shown", t.closest?.("[inert]") && "inert", app?.hasAttribute("data-slide") && "slide running"].filter(Boolean);
        add(`pointerdown +${Math.round(now() - lastPop)}ms on ${tag(t)}  ${bad.length ? "IGNORED? " + bad.join(", ") : "ok"}`);
      };
      win.addEventListener("pointerdown", down, true);
      const lt = typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")
        ? new PerformanceObserver((l) => l.getEntries().forEach((x) => { if (x.startTime - lastPop < 600 && x.startTime >= lastPop) add(`  long task ${x.duration.toFixed(0)}ms at +${(x.startTime - lastPop).toFixed(0)}ms`); })) : null;
      lt?.observe({ type: "longtask" });
      win.addEventListener("pageshow", page); win.addEventListener("pagehide", page);
      doc.addEventListener("visibilitychange", vis);
      add(`log on  state ${json(h.state)}  history.length ${h.length}`);
      off = () => {
        h.pushState = push; h.replaceState = replace;
        win.removeEventListener("pageshow", page); win.removeEventListener("pagehide", page);
        doc.removeEventListener("visibilitychange", vis);
        win.removeEventListener("pointerdown", down, true); lt?.disconnect();
      };
    },
    stop() { off?.(); off = null; lines = []; lastPop = -Infinity; },
  };
}

export const navlog = createNavLog();
