import { test } from "node:test";
import assert from "node:assert/strict";
import { createNavLog } from "./navlog.ts";
import { ownBack, BACK_MS } from "./nav.ts";

// A tiny window: history whose writes are recorded, popstate with timers like the real one.
function rig() {
  let t = 0; const writes: unknown[] = [];
  const win = new EventTarget() as any, doc = new EventTarget() as any;
  win.history = { state: { depth: 1 }, length: 3, pushState(s: unknown) { writes.push(["push", s]); }, replaceState(s: unknown) { writes.push(["replace", s]); } };
  win.requestAnimationFrame = (f: () => void) => { t += 16; f(); }; // frames at once, 16 ms apart: the lines land in the popstate's own timer
  doc.getAnimations = () => [1, 2];
  doc.visibilityState = "visible";
  const log = createNavLog(() => t);
  // wait(): a timer queued after the popstate's own (FIFO)
  return { log, win, doc, writes, at: (v: number) => { t = v; }, wait: () => new Promise((r) => setTimeout(r)) };
}
const pop = (state: unknown, ua?: boolean) => Object.assign(new Event("popstate"), { state, hasUAVisualTransition: ua });

test("off: nothing patched, nothing logged", () => {
  const r = rig(); const real = r.win.history.pushState;
  r.log.note("x"); r.log.sse("message"); r.log.pop(pop(null));
  assert.equal(r.log.text(), ""); assert.equal(r.win.history.pushState, real);
});

test("on: popstate with direction, ua flag, animations and its work; writes inside it are marked; SSE only within 400 ms", async () => {
  const r = rig(); r.log.start(r.win, r.doc);
  r.at(100); r.log.pop(pop({ depth: 0 }, false));
  r.win.history.pushState({ depth: 0 }, "");
  r.at(300); r.log.sse("message");
  r.at(600); r.log.sse("late");
  await r.wait();
  const t = r.log.text();
  assert.match(t, /popstate d1→d0 .*ua-transition false {2}anims 2/);
  assert.match(t, /pushState d0→d0 .*\(inside popstate\)/);
  assert.match(t, /sse message {2}\+200ms after popstate/);
  assert.doesNotMatch(t, /late/);
  assert.match(t, /popstate work .*ms \(listeners\+render\), frame/);
  assert.match(t, /longest frame gap 16\.0ms in 600ms after popstate/);
  assert.deepEqual(r.writes, [["push", { depth: 0 }]]); // the real write still happens
  r.at(1200); assert.equal(r.log.busy(), false);
  r.log.stop(); r.log.note("after");
  assert.equal(r.log.text(), "");
});

test("keeps the last 30 lines", () => {
  const r = rig(); r.log.start(r.win, r.doc);
  for (let i = 0; i < 40; i++) r.log.note(`n${i}`);
  const lines = r.log.text().split("\n");
  assert.equal(lines.length, 30); assert.match(lines[29], /n39$/);
  r.log.stop();
});

test("ownBack: only a fresh in-app ask, never after the browser animated the Back", () => {
  assert.equal(ownBack(1000, 1010), true);
  assert.equal(ownBack(1000, 1000 + BACK_MS), false); // a back() that moved nothing: the next system swipe does not slide twice
  assert.equal(ownBack(-Infinity, 5), false); // no ask
  assert.equal(ownBack(1000, 1010, true), false); // iOS swipe (hasUAVisualTransition)
  assert.equal(ownBack(1000, 1010, false), true);
});
