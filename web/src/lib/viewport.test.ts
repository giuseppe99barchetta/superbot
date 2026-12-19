import { test } from "node:test";
import assert from "node:assert/strict";
import { vvState, followViewport } from "./viewport.ts";

test("keyboard open: height and offset follow the visual viewport", () => {
  assert.deepEqual(vvState({ height: 510, offsetTop: 0 }, 844), { h: 510, top: 0, kb: true });
  assert.deepEqual(vvState({ height: 509.6, offsetTop: 120.4 }, 844), { h: 510, top: 120, kb: true });
});
test("no keyboard: URL bar or zoom is not a keyboard", () => {
  assert.equal(vvState({ height: 790, offsetTop: 0 }, 844).kb, false);
  assert.equal(vvState({ height: 844, offsetTop: -3 }, 844).top, 0);
});
const REAL = { height: 479, offsetTop: 0 }; // iPhone PWA: the keyboard shrinks the layout viewport too
test("layout viewport resized: focused field + drop from baseline is a keyboard", () => {
  assert.deepEqual(vvState(REAL, 479, 956, true), { h: 479, top: 0, kb: true });
  assert.equal(vvState(REAL, 479, 956, false).kb, false); // no focused field
  assert.equal(vvState({ height: 956, offsetTop: 0 }, 956, 956, true).kb, false); // back to full height
  assert.equal(vvState({ height: 850, offsetTop: 0 }, 850, 956, true).kb, false); // URL bar sized drop
});
// root without a style: any write to the root's style throws, so the tests also prove followViewport never sets sizes.
function rig(width: number, height: number) {
  const vv = Object.assign(new EventTarget(), { height, offsetTop: 0 });
  const win = Object.assign(new EventTarget(), { visualViewport: vv, innerHeight: height, innerWidth: width, document: { activeElement: null as unknown } });
  let kb = false, writes = 0;
  const root = { get style(): never { throw new Error("followViewport touched the root style"); }, hasAttribute: () => kb, toggleAttribute: (_: string, on: boolean) => { writes++; kb = on; } } as unknown as HTMLElement;
  return { vv, win, root, kb: () => kb, writes: () => writes, fire: async (t: EventTarget, n: string) => { t.dispatchEvent(new Event(n)); await new Promise((r) => setTimeout(r)); } };
}
test("followViewport: resize sets data-kb only, and stops on cleanup", () => {
  const r = rig(390, 844);
  const stop = followViewport(r.win as unknown as Window, r.root);
  assert.equal(r.kb(), false);
  r.vv.height = 800; r.vv.dispatchEvent(new Event("resize")); assert.equal(r.kb(), false); // URL bar
  r.vv.height = 500; r.vv.dispatchEvent(new Event("resize")); assert.equal(r.kb(), true);
  r.vv.height = 844; r.vv.dispatchEvent(new Event("resize")); assert.equal(r.kb(), false);
  stop(); r.vv.height = 500; r.vv.dispatchEvent(new Event("resize")); assert.equal(r.kb(), false);
});
test("followViewport: layout resize with focus sets kb, blur and rotation clear it", async () => {
  const r = rig(440, 897); const ta = { tagName: "TEXTAREA" };
  const stop = followViewport(r.win as unknown as Window, r.root);
  r.win.document.activeElement = ta; await r.fire(r.win, "focusin"); assert.equal(r.kb(), false);
  r.win.innerHeight = 479; r.vv.height = 479; await r.fire(r.win, "resize"); assert.equal(r.kb(), true); // real iPhone PWA numbers
  r.win.document.activeElement = null; await r.fire(r.win, "focusout"); assert.equal(r.kb(), false);
  r.win.document.activeElement = ta; await r.fire(r.win, "focusin"); assert.equal(r.kb(), true);
  r.win.innerWidth = 956; r.win.innerHeight = 440; r.vv.height = 440; await r.fire(r.win, "orientationchange"); // rotation: new baseline
  assert.equal(r.kb(), false);
  stop();
});
test("keyboard closed with stale sizes for a few frames: the 300ms recheck clears data-kb", async () => {
  const r = rig(440, 897); const ta = { tagName: "TEXTAREA" };
  const stop = followViewport(r.win as unknown as Window, r.root);
  r.win.document.activeElement = ta; r.win.innerHeight = r.vv.height = 479; await r.fire(r.win, "resize"); assert.equal(r.kb(), true);
  await r.fire(r.win, "focusout"); assert.equal(r.kb(), true); // iOS still reports the keyboard size
  r.win.document.activeElement = null; r.win.innerHeight = r.vv.height = 897; // sizes settle, no event fires
  await new Promise((res) => setTimeout(res, 320));
  assert.equal(r.kb(), false);
  stop();
});
test("repeated resizes with the same state write nothing: no feedback loop", async () => {
  const r = rig(440, 897);
  const stop = followViewport(r.win as unknown as Window, r.root);
  for (let i = 0; i < 20; i++) { r.vv.height = i % 2 ? 897 : 880; await r.fire(r.win, "resize"); r.vv.dispatchEvent(new Event("resize")); }
  assert.equal(r.writes(), 0);
  stop();
});
