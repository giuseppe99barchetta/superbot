import { test } from "node:test";
import assert from "node:assert/strict";
import { calm, move } from "./motion.ts";

test("without a browser (or when calm) move() changes the state at once, exactly once", () => {
  assert.equal(calm(), true);
  let n = 0;
  move("view", () => n++);
  assert.equal(n, 1);
});

test("play(): full keeps the frames; less motion keeps only the opacity, in 120 ms; the switch off gives nothing", async () => {
  const { level, play, EASE } = await import("./motion.ts");
  const g = globalThis as Record<string, unknown>;
  let off = false, reduce = false;
  g.document = { documentElement: { hasAttribute: (n: string) => n === "data-motion-off" && off } };
  g.matchMedia = (q: string) => ({ matches: q.includes("reduce") && reduce });
  const calls: [Keyframe[], KeyframeAnimationOptions][] = [];
  const el = { animate: (f: Keyframe[], o: KeyframeAnimationOptions) => (calls.push([f, o]), {} as Animation) } as unknown as Element;
  const slideIn = [{ opacity: 0, transform: "translateX(100%)" }, { opacity: 1, transform: "none" }];
  try {
    assert.equal(level(), "full");
    assert.ok(play(el, slideIn, 300));
    assert.deepEqual(calls.pop(), [slideIn, { duration: 300, easing: EASE, fill: "both" }]);

    reduce = true;
    assert.equal(level(), "soft");
    assert.ok(play(el, slideIn, 300));
    assert.deepEqual(calls.pop(), [[{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: EASE, fill: "both" }]);
    assert.equal(play(el, [{ transform: "none" }, { transform: "translateX(-25%)" }]), null, "a move with no fade: nothing in soft");
    assert.equal(calls.length, 0);

    off = true;
    assert.equal(level(), "off");
    assert.equal(play(el, slideIn), null);
    assert.equal(calls.length, 0);
  } finally { delete g.document; delete g.matchMedia; }
});
