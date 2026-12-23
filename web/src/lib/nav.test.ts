import { test } from "node:test";
import assert from "node:assert/strict";
import { createNav } from "./nav.ts";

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
