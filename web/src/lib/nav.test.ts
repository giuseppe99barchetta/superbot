import { test } from "node:test";
import assert from "node:assert/strict";
import { createNav, edgeSwipe, memoryHistory } from "./nav.ts";

// A tiny browser: a history list whose back() fires popstate later, like the real one.
function rig(standalone = true) {
  const win = new EventTarget();
  const list: any[] = [null]; let at = 0;
  const hist = {
    get state() { return list[at]; },
    pushState(s: any) { list.splice(++at, 9, s); },
    replaceState(s: any) { list[at] = s; },
    back() { at = Math.max(0, at - 1); queueMicrotask(() => win.dispatchEvent(new Event("popstate"))); },
  } as unknown as History;
  const nav = createNav({ hist, win, phone: () => true, standalone });
  class Dialog extends EventTarget { closed = false; isConnected = true; close() { this.closed = true; this.dispatchEvent(new Event("close")); } }
  const dialog = () => new Dialog() as any;
  const tick = () => new Promise((r) => setImmediate(r));
  return { nav, hist, list, win, dialog, tick, at: () => at };
}
const pops = (r: ReturnType<typeof rig>) => { let n = 0; r.win.addEventListener("popstate", () => { if (!r.nav.ownPop()) n++; }); return () => n; };

test("sentinel: first Back lands under the root and is pushed again, once, only standalone", async () => {
  const r = rig(); r.nav.sentinel();
  assert.deepEqual(r.list, [{ base: true }, { depth: 0 }]);
  const seen = pops(r); r.hist.back(); await r.tick();
  assert.deepEqual(r.list[r.at()], { depth: 0 }); assert.equal(r.at(), 1); assert.equal(seen(), 1); // the store still follows (shows the list)
  for (let i = 0; i < 3; i++) { r.hist.back(); await r.tick(); }
  assert.equal(r.at(), 1);
  const w = rig(false); w.nav.sentinel(); assert.equal(w.list.length, 1);
});

test("sentinel: a reload deeper in keeps its entry", () => {
  const r = rig(); r.list[0] = { depth: 1 }; r.nav.sentinel(); assert.equal(r.list.length, 1);
});

test("a dialog is one entry: Back closes it and the view stays", async () => {
  const r = rig(false); r.hist.pushState({ depth: 1, view: "chat" }, "");
  const d = r.dialog(); r.nav.opened(d);
  assert.equal(r.hist.state.dlg, 1); assert.equal(r.hist.state.depth, 1);
  r.hist.back(); await r.tick();
  assert.equal(d.closed, true); assert.equal(r.nav.ownPop(), true); assert.equal(r.nav.ownPop(), false);
  assert.deepEqual(r.hist.state, { depth: 1, view: "chat" });
});

test("a page inside a dialog is a step of its own: Back leaves it first, the dialog stays with its entry, and the next Back closes it", async () => {
  const r = rig(false); r.hist.pushState({ depth: 0 }, "");
  const d = r.dialog(); let page = true; d.addEventListener("back", (e: Event) => { if (page) { page = false; e.preventDefault(); } });
  r.nav.opened(d); r.hist.back(); await r.tick();
  assert.deepEqual([page, d.closed, r.hist.state.dlg, r.nav.ownPop()], [false, false, 1, true]);
  r.hist.back(); await r.tick();
  assert.deepEqual([d.closed, r.hist.state, r.nav.ownPop()], [true, { depth: 0 }, true]);
  // Closed from the page by its own button: one entry to give back, as ever.
  const x = r.dialog(); x.addEventListener("back", (e: Event) => e.preventDefault()); r.nav.opened(x); r.hist.back(); await r.tick(); r.nav.ownPop(); x.close(); await r.tick();
  assert.deepEqual(r.hist.state, { depth: 0 });
});

test("a dialog closed by its own button gives its entry back; a push right after waits for it", async () => {
  const r = rig(false); r.hist.pushState({ depth: 0 }, "");
  const d = r.dialog(); r.nav.opened(d); d.close();
  r.nav.write(true, { depth: 1, view: "chat" }); // goTo straight after the close
  await r.tick();
  assert.deepEqual(r.list.slice(0, r.at() + 1), [null, { depth: 0 }, { depth: 1, view: "chat" }]);
});

test("a push while the dialog is still open replaces its entry (no stray Back)", () => {
  const r = rig(false); r.hist.pushState({ depth: 0 }, "");
  r.nav.opened(r.dialog()); r.nav.write(true, { depth: 1 });
  assert.deepEqual(r.list.slice(0, r.at() + 1), [null, { depth: 0 }, { depth: 1 }]);
});

/** WebKit (iPhone): a back() asked before the last one has run takes its place, so two give one popstate. */
function webkit(r: ReturnType<typeof rig>) {
  let due = false; const back = r.hist.back.bind(r.hist);
  r.hist.back = () => { if (due) return; due = true; setImmediate(() => { due = false; back(); }); };
}
const settle = async (r: ReturnType<typeof rig>) => { for (let i = 0; i < 6; i++) await r.tick(); };

test("two dialogs closed together: both entries go, also where two back() count as one, and the next swipe is followed", async () => {
  for (const kind of ["chromium", "webkit"]) {
    const r = rig(false); r.hist.pushState({ depth: 0 }, ""); r.hist.pushState({ depth: 1, view: "chat" }, "");
    if (kind === "webkit") webkit(r);
    const a = r.dialog(), b = r.dialog(); r.nav.opened(a); r.nav.opened(b); b.close(); a.close();
    await settle(r);
    assert.deepEqual(r.hist.state, { depth: 1, view: "chat" }, kind);
    r.nav.ownPop();
    const seen = pops(r); r.hist.back(); await settle(r);
    assert.deepEqual([r.hist.state, seen()], [{ depth: 0 }, 1], `${kind}: the swipe reaches the store`);
    r.nav.write(true, { depth: 1, view: "bridge" });
    assert.deepEqual(r.hist.state, { depth: 1, view: "bridge" }, `${kind}: pushes aren't held for ever`);
  }
});

test("the app's Back right after a dialog closes waits for its entry to go", async () => {
  const r = rig(false); r.hist.pushState({ depth: 0 }, ""); r.hist.pushState({ depth: 1 }, ""); webkit(r);
  const d = r.dialog(); r.nav.opened(d); d.close(); r.nav.back();
  await settle(r);
  assert.deepEqual(r.hist.state, { depth: 0 });
});

test("a dialog taken out of the page while open (the session ended) doesn't keep the next Backs for itself", async () => {
  const r = rig(false); r.hist.pushState({ depth: 0 }, "");
  const d = r.dialog(); r.nav.opened(d); d.isConnected = false; // no close event
  r.nav.write(true, { depth: 1, view: "chat" }); // takes the place of its entry
  assert.deepEqual(r.list.slice(0, r.at() + 1), [null, { depth: 0 }, { depth: 1, view: "chat" }]);
  const seen = pops(r); r.hist.back(); await r.tick();
  assert.deepEqual([r.hist.state, seen(), d.closed], [{ depth: 0 }, 1, false]);
});

test("a dialog closed and taken out of the page at once gives its entry back", async () => {
  const r = rig(false); r.hist.pushState({ depth: 0 }, "");
  const d = r.dialog(); r.nav.opened(d); d.isConnected = false; d.close(); await r.tick();
  assert.deepEqual(r.hist.state, { depth: 0 });
});

test("a dialog opened again before its late close arrives keeps its entry, and is still heard when it closes", async () => {
  const r = rig(false); r.hist.pushState({ depth: 0 }, "");
  const d = r.dialog(), late = () => d.dispatchEvent(new Event("close"));
  d.open = true; r.nav.opened(d);
  d.open = false; d.open = true; r.nav.opened(d); late(); await r.tick();
  assert.deepEqual([r.hist.state.dlg, r.at()], [1, 2]);
  d.open = false; late(); await r.tick();
  assert.deepEqual([r.hist.state, r.at()], [{ depth: 0 }, 1]);
  d.open = true; r.nav.opened(d); assert.equal(r.hist.state.dlg, 1); // and once more, from the start
  d.open = false; late(); await r.tick(); assert.equal(r.at(), 1);
});

test("the iPhone app's history: same moves as the browser's, one popstate each, and kept over a reload", async () => {
  const kept = new Map<string, string>(), box = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const win = new EventTarget(), h = memoryHistory(win, box), seen: any[] = [];
  win.addEventListener("popstate", (e) => seen.push([(e as any).state, h.state]));
  const wait = () => new Promise((r) => setTimeout(r, 5));
  h.replaceState({ depth: 0 }, ""); h.pushState({ depth: 1 }, ""); h.pushState({ depth: 2 }, "");
  h.back(); assert.deepEqual(h.state, { depth: 2 }); // later, not at once
  await wait(); assert.deepEqual([h.state, seen.length], [{ depth: 1 }, 1]);
  const again = memoryHistory(new EventTarget(), box); assert.deepEqual([again.state, again.length], [{ depth: 1 }, 3]);
  h.pushState({ depth: 2, panel: "screen" }, ""); assert.equal(h.length, 3); // takes the place of what was ahead
  h.go(-2); await wait(); assert.deepEqual(seen.at(-1), [{ depth: 0 }, { depth: 0 }]);
  h.back(); h.go(-5); h.go(9); await wait(); assert.deepEqual([h.state, seen.length], [{ depth: 0 }, 2]); // nothing there: nothing happens
  kept.set("nav", '{"list":[],"at":3}'); assert.equal(memoryHistory(win, box).state, null);
});

test("dialogs on the iPhone app's history: two closed together, or one opened while a Back is on its way, never hold the next Back", async () => {
  const win = new EventTarget(), hist = memoryHistory(win), nav = createNav({ hist, win, phone: () => true, standalone: false });
  const wait = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r)); }; // the history's own delay: timers of one delay go in turn, so each round ends the Backs asked before it, however slow
  class D extends EventTarget { open = true; isConnected = true; close() { this.open = false; this.dispatchEvent(new Event("close")); } }
  const dlg = () => { const d = new D(); nav.opened(d as any); return d; };
  nav.write(true, { depth: 1 });
  const a = dlg(), b = dlg(); b.close(); a.close(); await wait();
  assert.deepEqual(hist.state, { depth: 1 }); nav.ownPop();
  dlg().close(); const c = dlg(); await wait(); nav.ownPop(); assert.equal(c.open, true); // still open, with its entry
  hist.back(); await wait(); assert.equal(c.open, false); nav.ownPop();
  hist.back(); await wait(); assert.equal(hist.state?.depth ?? 0, 0); assert.equal(nav.ownPop(), false);
});

test("the iPhone app's swipe: from the edge and across, once; not a scroll, two fingers, or with nothing behind", () => {
  const win = new EventTarget(); let n = 0, can = true; edgeSwipe(win, () => can, () => { n++; });
  const touch = (type: string, ...p: [number, number][]) => win.dispatchEvent(Object.assign(new Event(type), { touches: p.map(([clientX, clientY]) => ({ clientX, clientY })) }));
  const run = (...moves: [number, number][]) => { n = 0; touch("touchstart", moves[0]); moves.slice(1).forEach((m) => touch("touchmove", m)); touch("touchend"); return n; };
  assert.equal(run([5, 300], [30, 302], [70, 305], [200, 305]), 1);
  assert.equal(run([40, 300], [200, 300]), 0); // not the edge
  assert.equal(run([5, 300], [12, 330], [100, 330]), 0); // it started as a scroll
  assert.equal(run([5, 300], [40, 300]), 0); touch("touchmove", [200, 300]); assert.equal(n, 0); // let go before
  n = 0; touch("touchstart", [5, 300]); touch("touchmove", [30, 300], [200, 300]); touch("touchmove", [90, 300]); assert.equal(n, 0);
  can = false; assert.equal(run([5, 300], [200, 300]), 0);
});
