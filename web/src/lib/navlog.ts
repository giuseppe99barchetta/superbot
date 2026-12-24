// Navigation log for Diagnostics: what happens around a Back (popstate, history writes, animations, SSE, bfcache).
// Off: no listeners, no patched history, and note()/sse() return at the first check. Nothing leaves the page.
// The switch and the lines stay in this browser (localStorage): written line by line, they outlive an app that hung and was closed.
// Only ids, sizes, times and element names: never a text of the page, nor an error's message, which could hold one.
const MAX = 200, WIDE = 240, AFTER_POP = 400, TAPS = 8, HELD = 3000;
const ON = "nav-log-on", KEPT = "nav-log";
type St = { depth?: number; dlg?: number; base?: boolean } | null;

export function createNavLog(now: () => number = () => performance.now(), box?: Pick<Storage, "getItem" | "setItem">) {
  const kept = (k: string) => { try { return box?.getItem(k) ?? ""; } catch { return ""; } };
  const keep = (k: string, v: string) => { try { box?.setItem(k, v); } catch { /* full or blocked: only in memory */ } };
  let lines = kept(KEPT).split("\n").filter(Boolean), lastPop = -Infinity, prev: St = null, off: (() => void) | null = null, inPop = false;
  let win: Window, doc: Document, taps = TAPS;
  const anims = () => doc.getAnimations?.().length ?? "n/a";
  const add = (s: string) => {
    lines = [...lines, `${new Date().toISOString().slice(5, 23)} ${now().toFixed(1).padStart(9)}  ${s}`.slice(0, WIDE)].slice(-MAX);
    keep(KEPT, lines.join("\n"));
  };
  const where = (s: St) => (s?.dlg ? `dlg${s.dlg}` : s?.base ? "base" : `d${s?.depth ?? 0}`);
  const tag = (e: Element | null) => (e ? e.tagName.toLowerCase() + (e.classList?.length ? "." + [...e.classList].slice(0, 2).join(".") : "") : "none");
  const json = (s: unknown) => { try { return JSON.stringify(s); } catch { return "?"; } };

  return {
    get on() { return !!off; },
    text: () => lines.join("\n"),
    /** The switch, as it was left. */
    wanted: () => kept(ON) === "1",
    want(v: boolean, h?: History) { keep(ON, v ? "1" : ""); if (v) this.start(h); else this.stop(); },
    /** Within 1 s of a popstate: the panel skips its own layout reads so it does not add work to the swipe it measures. */
    busy: () => now() - lastPop < 1000,
    note(s: string) { if (off) add(s); },
    /** Each SSE event; logged only in the 400 ms after a popstate. */
    sse(type: string) { if (off && now() - lastPop < AFTER_POP) add(`sse ${type}  +${Math.round(now() - lastPop)}ms after popstate`); },
    /** Called first in nav.ts's popstate listener, the first one registered, so the work measured includes the app's. */
    pop(e: Event) {
      if (!off) return;
      const t0 = now(), s = (e as PopStateEvent).state as St, ua = (e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition;
      lastPop = t0; inPop = true; taps = 0;
      add(`popstate ${where(prev)}→${where(s)} ${json(s)}  ua-transition ${ua ?? "n/a"}  anims ${anims()}  focus ${tag(doc.activeElement)}`);
      // the longest gap between frames in the next 600 ms: works where longtask does not (Safari)
      let last = t0, worst = 0;
      const frame = () => { const t = now(); worst = Math.max(worst, t - last); last = t; if (t - t0 < 600) win.requestAnimationFrame(frame); else add(`  longest frame gap ${worst.toFixed(1)}ms in 600ms after popstate`); };
      win.requestAnimationFrame(frame);
      prev = s;
      // the task ends after every listener and Svelte's render (microtasks); the frame shows what is left running
      setTimeout(() => { inPop = false; const t1 = now(); win.requestAnimationFrame(() => add(`  popstate work ${(t1 - t0).toFixed(1)}ms (listeners+render), frame +${(now() - t0).toFixed(1)}ms, anims ${anims()}`)); });
    },
    start(h: History = history, w: Window = window, d: Document = document) {
      if (off) return;
      win = w; doc = d;
      const push = h.pushState, replace = h.replaceState;
      prev = h.state;
      const wrap = (name: string, real: History["pushState"]) => function (this: History, s: St, u: string, url?: string | URL | null) {
        add(`${name} ${where(prev)}→${where(s)} ${json(s)}${inPop ? "  (inside popstate)" : ""}`);
        prev = s; return real.call(this, s, u, url);
      };
      h.pushState = wrap("pushState", push); h.replaceState = wrap("replaceState", replace);
      const page = (e: Event) => add(`${e.type} persisted ${(e as PageTransitionEvent).persisted}`);
      let beat = now();
      const vis = () => { beat = now(); add(`visibility ${doc.visibilityState}`); };
      // a page that could not run: seen once it runs again (hidden, its timers sleep: not that)
      const pulse = setInterval(() => { const t = now(); if (doc.visibilityState === "visible" && t - beat > HELD) add(`page held ${Math.round(t - beat)}ms`); beat = t; }, 1000);
      const failed = (e: Event) => {
        const err = (e as ErrorEvent).error ?? (e as PromiseRejectionEvent).reason, at = /[\w.-]+\.(?:js|ts|svelte):\d+:\d+/.exec(String(err?.stack ?? ""))?.[0];
        add(`${e.type} ${/^\w+$/.exec(String(err?.name ?? ""))?.[0] ?? "?"} at ${at ?? "?"}`);
      };
      // the first touches after a Back: how soon, and whether they hit something the user cannot see or use. None here though the user taps: iOS keeps them
      const down = (e: Event) => {
        if (taps >= TAPS || now() - lastPop > 60_000) return;
        taps++;
        const t = e.target as Element, app = doc.querySelector(".app"), view = app?.getAttribute("data-view");
        const pn = t.closest?.(".app > *"), shown = !pn || pn.matches(view === "list" ? ".side" : view === "panel" ? ".panel" : ".main");
        const bad = [!shown && "pane not shown", t.closest?.("[inert]") && "inert", app?.hasAttribute("data-slide") && "slide running"].filter(Boolean);
        add(`pointerdown +${Math.round(now() - lastPop)}ms on ${tag(t)}  view ${view ?? "none"} state ${where(h.state)} dialogs ${doc.querySelectorAll("dialog[open]").length}  ${bad.length ? "IGNORED? " + bad.join(", ") : "ok"}`);
      };
      win.addEventListener("pointerdown", down, true);
      const lt = typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")
        ? new PerformanceObserver((l) => l.getEntries().forEach((x) => { if (x.startTime - lastPop < 600 && x.startTime >= lastPop) add(`  long task ${x.duration.toFixed(0)}ms at +${(x.startTime - lastPop).toFixed(0)}ms`); })) : null;
      lt?.observe({ type: "longtask" });
      win.addEventListener("pageshow", page); win.addEventListener("pagehide", page);
      doc.addEventListener("visibilitychange", vis);
      win.addEventListener("error", failed); win.addEventListener("unhandledrejection", failed);
      const nv = win.navigator;
      add(`log on  build ${doc.querySelector?.<HTMLMetaElement>('meta[name="build"]')?.content ?? "?"}  ${/OS [\d_]+|Android [\d.]+/.exec(nv?.userAgent ?? "")?.[0] ?? "desktop"}  iOS app ${(nv as { standalone?: boolean })?.standalone ?? "n/a"}  state ${json(h.state)}  length ${h.length}`);
      off = () => {
        h.pushState = push; h.replaceState = replace;
        win.removeEventListener("pageshow", page); win.removeEventListener("pagehide", page);
        doc.removeEventListener("visibilitychange", vis);
        win.removeEventListener("pointerdown", down, true); lt?.disconnect(); clearInterval(pulse);
        win.removeEventListener("error", failed); win.removeEventListener("unhandledrejection", failed);
      };
    },
    /** The lines stay, to be copied. */
    stop() { off?.(); off = null; lastPop = -Infinity; },
  };
}

const store = () => { try { return localStorage; } catch { return undefined; } };
export const navlog = createNavLog(undefined, store());
