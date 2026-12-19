import { test } from "node:test";
import assert from "node:assert/strict";
import { sameKey, decode, syncWith, watchPresence } from "./push.ts";

const g = globalThis as any;
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const KEY = b64(Uint8Array.from({ length: 65 }, (_, i) => (i * 7 + 4) % 256)); // has "-"/"_" in it after encoding
const OTHER = b64(Uint8Array.from({ length: 65 }, (_, i) => (i * 5 + 1) % 256));

/** Fake server + fake PushManager: records the calls the page makes. */
function rig(opts: { key?: string; existing?: string } = {}) {
  const calls: string[] = [];
  g.fetch = async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}${init.body ? " " + init.body : ""}`);
    return new Response(url === "/api/push/key" ? JSON.stringify({ key: opts.key ?? KEY }) : "{}", { status: 200 });
  };
  const mk = (key: string, endpoint: string) => ({ endpoint, options: { applicationServerKey: decode(key).buffer }, unsubscribe: async () => void calls.push("unsubscribe " + endpoint), toJSON: () => ({ endpoint, keys: { p256dh: "p", auth: "a" } }) });
  let sub: any = opts.existing ? mk(opts.existing, "https://push.example/old") : null;
  const reg = { pushManager: { getSubscription: async () => sub, subscribe: async (o: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }) => { calls.push(`subscribe ${o.userVisibleOnly} ${b64(o.applicationServerKey)}`); return (sub = mk(b64(o.applicationServerKey), "https://push.example/new")); } } };
  return { reg: reg as any, calls };
}

test("decode/sameKey: base64url, no padding; a different or missing key is not the same", () => {
  assert.equal(b64(decode(KEY)), KEY);
  assert.equal(sameKey(decode(KEY).buffer as ArrayBuffer, KEY), true);
  assert.equal(sameKey(decode(OTHER).buffer as ArrayBuffer, KEY), false);
  assert.equal(sameKey(null, KEY), false);
});

test("sync: a new device subscribes with the server's key and sends the subscription", async () => {
  const { reg, calls } = rig();
  assert.equal(await syncWith(reg, "granted"), true);
  assert.deepEqual(calls, ["GET /api/push/key", `subscribe true ${KEY}`, `PUT /api/push/subscription ${JSON.stringify({ endpoint: "https://push.example/new", keys: { p256dh: "p", auth: "a" } })}`]);
});

test("sync: a subscription made with the same key is only sent again (rebinds it after a new login)", async () => {
  const { reg, calls } = rig({ existing: KEY });
  assert.equal(await syncWith(reg, "granted"), true);
  assert.deepEqual(calls.map((c) => c.split(" ").slice(0, 2).join(" ")), ["GET /api/push/key", "PUT /api/push/subscription"]);
});

test("sync: the server's key changed -> old one dropped (browser and server), a new one made", async () => {
  const { reg, calls } = rig({ existing: OTHER });
  assert.equal(await syncWith(reg, "granted"), true);
  assert.deepEqual(calls.map((c) => c.split(" ").slice(0, 2).join(" ")), ["GET /api/push/key", "unsubscribe https://push.example/old", "DELETE /api/push/subscription", `subscribe true`, "PUT /api/push/subscription"]);
});

test("sync: without permission it never subscribes", async () => {
  const { reg, calls } = rig();
  assert.equal(await syncWith(reg, "denied"), false);
  assert.deepEqual(calls, ["GET /api/push/key"]);
});

test("presence: sent on focus/blur/visibility and every minute while in view; nothing when logged out; stops", async () => {
  const sent: string[] = [], ev: Record<string, () => void> = {};
  let vis = "visible", focus = true, timer: () => void = () => {}, auth = true;
  g.fetch = async (_u: string, init: RequestInit) => (sent.push(String(init.body)), new Response("{}"));
  g.addEventListener = (t: string, f: () => void) => (ev[t] = f); g.removeEventListener = (t: string) => delete ev[t];
  g.document = { get visibilityState() { return vis; }, hasFocus: () => focus, addEventListener: (t: string, f: () => void) => (ev[t] = f), removeEventListener: (t: string) => delete ev[t] };
  const si = g.setInterval; g.setInterval = (f: () => void) => ((timer = f), 1); const ci = g.clearInterval; g.clearInterval = () => (timer = () => {});
  try {
    const stop = watchPresence(() => auth, 60_000);
    ev.focus(); focus = false; ev.blur(); vis = "hidden"; ev.visibilitychange();
    timer(); // hidden: no keep-alive
    vis = "visible"; focus = true; timer();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(sent, ['{"visible":true}', '{"visible":false}', '{"visible":false}', '{"visible":true}']);
    auth = false; ev.focus(); await new Promise((r) => setTimeout(r, 0));
    assert.equal(sent.length, 4);
    stop();
    assert.deepEqual(Object.keys(ev), []);
  } finally { g.setInterval = si; g.clearInterval = ci; }
});
