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
test("followViewport sets the vars on resize and stops on cleanup", () => {
  const vv = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
  const props = new Map<string, string>(); let kb = false;
  const root = { style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k) }, toggleAttribute: (_: string, on: boolean) => (kb = on) } as unknown as HTMLElement;
  const stop = followViewport({ visualViewport: vv, innerHeight: 844 } as unknown as Window, root);
  assert.equal(props.has("--vvh"), false); assert.equal(kb, false); // no keyboard: the CSS fills the layout viewport, even if vv.height is short
  vv.height = 800; vv.dispatchEvent(new Event("resize")); assert.equal(props.has("--vvh"), false);
  vv.height = 500; vv.offsetTop = 40; vv.dispatchEvent(new Event("resize"));
  assert.equal(props.get("--vvh"), "500px"); assert.equal(props.get("--vvt"), "40px"); assert.equal(kb, true);
  vv.height = 844; vv.offsetTop = 0; vv.dispatchEvent(new Event("resize"));
  assert.equal(props.has("--vvh"), false); assert.equal(props.get("--vvt"), "0px"); assert.equal(kb, false); // keyboard closed: full layout viewport
  vv.height = 500; vv.dispatchEvent(new Event("resize"));
  stop(); vv.height = 800; vv.dispatchEvent(new Event("resize"));
  assert.equal(props.get("--vvh"), "500px");
});

const REAL = { height: 479, offsetTop: 0 }; // iPhone PWA: the keyboard shrinks the layout viewport too
test("layout viewport resized: focused field + drop from baseline is a keyboard", () => {
  assert.deepEqual(vvState(REAL, 479, 956, true), { h: 479, top: 0, kb: true });
  assert.equal(vvState(REAL, 479, 956, false).kb, false); // no focused field
  assert.equal(vvState({ height: 956, offsetTop: 0 }, 956, 956, true).kb, false); // back to full height
  assert.equal(vvState({ height: 850, offsetTop: 0 }, 850, 956, true).kb, false); // URL bar sized drop
});
function rig(width: number, height: number) {
  const vv = Object.assign(new EventTarget(), { height, offsetTop: 0 });
  const win = Object.assign(new EventTarget(), { visualViewport: vv, innerHeight: height, innerWidth: width, document: { activeElement: null as unknown } });
  const props = new Map<string, string>(); let kb = false;
  const root = { style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k) }, toggleAttribute: (_: string, on: boolean) => (kb = on) } as unknown as HTMLElement;
  return { vv, win, props, root, kb: () => kb, fire: async (t: EventTarget, n: string) => { t.dispatchEvent(new Event(n)); await new Promise((r) => setTimeout(r)); } };
}
test("followViewport: layout resize with focus sets kb, blur and rotation clear it", async () => {
  const r = rig(440, 956); const ta = { tagName: "TEXTAREA" };
  const stop = followViewport(r.win as unknown as Window, r.root);
  r.win.document.activeElement = ta; await r.fire(r.win, "focusin"); assert.equal(r.kb(), false);
  r.win.innerHeight = 479; r.vv.height = 479; await r.fire(r.win, "resize");
  assert.equal(r.kb(), true); assert.equal(r.props.get("--vvh"), "479px"); assert.equal(r.props.get("--vvt"), "0px");
  r.win.document.activeElement = null; await r.fire(r.win, "focusout"); assert.equal(r.kb(), false); assert.equal(r.props.has("--vvh"), false); assert.equal(r.props.get("--vvt"), "0px");
  r.win.document.activeElement = ta; await r.fire(r.win, "focusin"); assert.equal(r.kb(), true);
  r.win.innerWidth = 956; r.win.innerHeight = 440; r.vv.height = 440; await r.fire(r.win, "orientationchange"); // rotation: new baseline
  assert.equal(r.kb(), false);
  r.win.innerHeight = r.vv.height = 956; await r.fire(r.win, "resize"); assert.equal(r.kb(), false);
  stop();
});

test("iPhone PWA black-translucent: vv short by the status bar is no keyboard, a pan still moves the views", async () => {
  const r = rig(440, 956); r.vv.height = 897; // visualViewport.height 59px short of innerHeight (the status bar)
  const stop = followViewport(r.win as unknown as Window, r.root);
  assert.equal(r.kb(), false); assert.equal(r.props.has("--vvh"), false); assert.equal(r.props.get("--vvt"), "0px");
  r.vv.offsetTop = 40; await r.fire(r.vv, "scroll"); // panned: body and dialogs follow, nothing slides under the bar
  assert.equal(r.props.get("--vvt"), "40px"); assert.equal(r.props.has("--vvh"), false);
  stop();
});
test("keyboard closed with stale sizes for a few frames: the 300ms recheck clears data-kb", async () => {
  const r = rig(440, 956); const ta = { tagName: "TEXTAREA" };
  const stop = followViewport(r.win as unknown as Window, r.root);
  r.win.document.activeElement = ta; r.win.innerHeight = r.vv.height = 479; await r.fire(r.win, "resize"); assert.equal(r.kb(), true);
  r.vv.height = 479; r.win.document.activeElement = null; r.vv.offsetTop = 0; // focusout, but iOS still reports the keyboard size
  r.win.innerHeight = 479; r.win.document.activeElement = ta; await r.fire(r.win, "focusout"); assert.equal(r.kb(), true);
  r.win.document.activeElement = null; r.win.innerHeight = 956; r.vv.height = 897; // sizes settle, no event fires
  await new Promise((res) => setTimeout(res, 320));
  assert.equal(r.kb(), false); assert.equal(r.props.has("--vvh"), false);
  stop();
});
