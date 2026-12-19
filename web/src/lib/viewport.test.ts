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
  const root = { style: { setProperty: (k: string, v: string) => props.set(k, v) }, toggleAttribute: (_: string, on: boolean) => (kb = on) } as unknown as HTMLElement;
  const stop = followViewport({ visualViewport: vv, innerHeight: 844 } as unknown as Window, root);
  assert.equal(props.get("--vvh"), "844px"); assert.equal(kb, false);
  vv.height = 500; vv.offsetTop = 40; vv.dispatchEvent(new Event("resize"));
  assert.equal(props.get("--vvh"), "500px"); assert.equal(props.get("--vvt"), "40px"); assert.equal(kb, true);
  stop(); vv.height = 800; vv.dispatchEvent(new Event("resize"));
  assert.equal(props.get("--vvh"), "500px");
});
