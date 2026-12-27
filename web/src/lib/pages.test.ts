// The open page: when a newer version comes in by itself, and when it is only told.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PageReader } from "./pages.svelte.ts";
import type { Page } from "./types.ts";

let wait: Promise<void> | undefined, status = 200;
globalThis.fetch = (async (path: string, init: RequestInit) => {
  await wait; init.signal!.throwIfAborted();
  return new Response(status === 200 ? `text of ${path.split("=")[1]}` : '{"error":"Broken"}', { status });
}) as typeof fetch;
const rest = () => new Promise((r) => setTimeout(r, 5));
const page = (top: number, at = top * 10): Page => ({ id: 1, bot: "b", name: "Prices", at, versions: Array.from({ length: Math.min(top, 10) }, (_, i) => ({ n: top - i, at: at - i * 10, bytes: 1 })) });
async function opened() { status = 200; wait = undefined; const v = new PageReader(); v.open(page(14)); await rest(); return v; }
const free = () => false;

test("a version the user asked for comes in by itself, with the way back", async () => {
  const v = await opened(), first = v.on;
  v.follow([page(15)], 145, free); assert.equal(v.told, false, "nothing flashes while it is read"); assert.equal(v.on, first, "the one before stays");
  await rest();
  assert.deepEqual([v.on?.text, v.shown?.n, v.was, v.told], ["text of 15", 15, 14, false]);
  v.pick(14); await rest(); assert.deepEqual([v.on?.text, v.was, v.told], ["text of 14", 0, false]);
});

test("not asked, asked after it was written, in use, or an older one on show: only told", async () => {
  for (const [asked, inUse] of [[null, false], [151, false], [145, true]] as const) {
    const v = await opened(); v.follow([page(15)], asked, () => inUse); await rest();
    assert.deepEqual([v.on?.text, v.shown?.n, v.told], ["text of 14", 14, true]);
    v.follow([page(15)], 145, free); await rest(); assert.equal(v.shown?.n, 14, "nor later, when the list is read again");
    v.latest(); await rest(); assert.deepEqual([v.on?.text, v.told, v.was], ["text of 15", false, 0]);
  }
  const v = await opened(); v.pick(12); await rest(); v.follow([page(15)], 145, free); await rest(); assert.deepEqual([v.shown?.n, v.told], [12, true]);
});

test("used while the new one is read, or it can't be read: it stays, and it is told", async () => {
  let go!: () => void, using = false;
  const v = await opened(); wait = new Promise((r) => (go = r));
  v.follow([page(15)], 145, () => using); using = true; go(); await rest(); assert.deepEqual([v.on?.text, v.told], ["text of 14", true]);
  const w = await opened(); status = 500; w.follow([page(15)], 145, free); await rest(); assert.deepEqual([w.on?.text, w.told, w.bad], ["text of 14", true, ""]);
});

test("two in a row: the last one comes in, back is the one the user had", async () => {
  let go!: () => void; const v = await opened(); wait = new Promise((r) => (go = r));
  v.follow([page(15)], 145, free); v.follow([page(16)], 145, free); go(); await rest();
  assert.deepEqual([v.on?.text, v.was, v.told], ["text of 16", 14, false]);
});

test("a version that is gone, one that can't be read, a page that is deleted", async () => {
  const v = await opened(); status = 404; v.pick(6); await rest(); assert.deepEqual([v.old, v.on], [true, undefined]);
  status = 500; v.latest(); await rest(); assert.deepEqual([v.old, v.bad], [false, "Broken"]); status = 200; v.retry(); await rest(); assert.deepEqual([v.bad, v.on?.text], ["", "text of 14"]);
  v.follow([], 145, free); assert.deepEqual([v.gone, v.on?.text], [true, "text of 14"]);
});

test("what can be asked: a change of the newest, an older one back while it is kept, nothing of one that is gone", async () => {
  const v = await opened(); assert.equal(v.ask, "change");
  v.follow([page(15)]); assert.deepEqual([v.told, v.ask], [true, "change"], "a newer one that is only told changes nothing");
  v.pick(12); await rest(); assert.equal(v.ask, "back"); v.latest(); await rest(); assert.equal(v.ask, "change");
  v.pick(6); await rest(); v.follow([page(16)]); assert.deepEqual([v.on?.text, v.ask], ["text of 6", null], "on show, but no longer kept");
  v.latest(); await rest(); v.follow([page(17)], 165, free); await rest(); assert.deepEqual([v.was, v.ask], [16, "change"]); v.pick(16); await rest(); assert.equal(v.ask, "back");
  v.follow([]); assert.equal(v.ask, null); v.close(); assert.equal(v.ask, null);
});
