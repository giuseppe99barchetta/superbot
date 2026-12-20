import { test } from "node:test";
import assert from "node:assert/strict";
import { createNav } from "./nav.ts";

// A tiny browser: a history list whose back() fires popstate later, like the real one.
function rig(standalone = true) {
  const win = new EventTarget(), doc = new EventTarget();
  const list: any[] = [null]; let at = 0;
  const hist = {
    get state() { return list[at]; },
    pushState(s: any) { list.splice(++at, 9, s); },
    replaceState(s: any) { list[at] = s; },
    back() { at = Math.max(0, at - 1); queueMicrotask(() => win.dispatchEvent(new Event("popstate"))); },
  } as unknown as History;
  const nav = createNav({ hist, win, doc, phone: () => true, standalone });
  class Close extends Event { dlg: unknown; constructor(d: unknown) { super("close"); this.dlg = d; } get target() { return this.dlg as EventTarget; } }
  const dialog = () => ({ closed: false, close() { this.closed = true; doc.dispatchEvent(new Close(this)); } }) as any;
  const tick = () => new Promise((r) => setImmediate(r));
  return { nav, hist, list, win, doc, dialog, tick, at: () => at };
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
