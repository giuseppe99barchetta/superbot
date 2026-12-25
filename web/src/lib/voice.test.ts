// Speaking instead of typing, on the real store, with a fake microphone, recorder and server.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const saved = new Map<string, string>();
(globalThis as any).localStorage = { get length() { return saved.size; }, key: (i: number) => [...saved.keys()][i] ?? null, getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k) };
let answers: (() => Promise<any>)[] = [], calls: string[] = [];
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  calls.push(`${init?.method ?? "GET"} ${path}`);
  if (path !== "/api/transcribe") return { ok: true, status: 200, json: async () => ({ id: 1, botId: path.split("/")[3] }) };
  return Promise.race([answers.shift()!(), new Promise((_, no) => init!.signal!.addEventListener("abort", () => no(new Error("aborted"))))]);
}) as typeof fetch;
const says = (text: string) => async () => ({ ok: true, status: 200, json: async () => ({ text }) });
const refuses = (status: number) => async () => ({ ok: false, status, json: async () => ({ error: "no" }) });

let lights = 0, mic: () => Promise<any>, clock = 1000;
performance.now = () => clock;
const stream = () => { lights++; let on = true; return { getTracks: () => [{ stop: () => { if (on) lights--; on = false; } }] }; };
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: { getUserMedia: () => mic() } } });
class Recorder {
  static isTypeSupported = (t: string) => t === "audio/webm";
  static last: Recorder;
  state = "inactive"; mimeType: string; ondataavailable!: (e: any) => void; onstop!: () => void;
  constructor(_: unknown, o: { mimeType: string }) { this.mimeType = o.mimeType; Recorder.last = this; }
  start() { this.state = "recording"; }
  stop() { this.state = "inactive"; queueMicrotask(() => { this.ondataavailable({ data: new Blob(["sound"]) }); this.onstop(); }); }
}
(globalThis as any).MediaRecorder = Recorder;

const { Store } = await import("./store.svelte.ts");
const beat = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const store = () => { const s = new Store(); s.bots = ["a", "b"].map((id) => ({ id, name: id.toUpperCase(), pending: [], run: null })) as any; return s; };
const sent = () => calls.filter((c) => c.startsWith("POST") && !c.endsWith("/transcribe"));
/** Speaks to `t` for `ms`, up to Done. */
const speak = async (s: InstanceType<typeof Store>, t: any, ms = 2000) => { assert.equal(s.speak(t), true); await beat(); assert.equal(s.talk.now!.phase, "listening"); clock += ms; s.talk.stop(); await beat(); };

beforeEach(() => { saved.clear(); answers = []; calls = []; lights = 0; mic = async () => stream(); });

test("the words go after what was written, and nothing is sent until you do", async () => {
  const s = store();
  s.setDraft("a", "First this.");
  answers = [says("Then that.")];
  await speak(s, { bot: "a" });
  assert.equal(s.draftOf("a"), "First this. Then that.");
  assert.equal(lights, 0, "the microphone is off");
  assert.ok(s.talk.fresh("a", s.draftOf("a")));
  assert.equal(await s.send("a"), false, "a tap meant for the button that was there");
  assert.deepEqual(sent(), []);
  await beat(420);
  assert.equal(await s.send("a"), true);
  assert.deepEqual(sent(), ["POST /api/bots/a/messages"]);
});

test("going elsewhere halfway ends it, for the Bot it began with", async () => {
  const s = store(), leave = s.talk.show("a");
  answers = [says("For A.")];
  s.speak({ bot: "a" });
  await beat();
  assert.equal(await s.send("a", ""), false);
  clock += 2000;
  leave();
  s.talk.show("b");
  await beat();
  assert.deepEqual([s.draftOf("a"), s.draftOf("b")], ["For A.", ""]);
  assert.match(s.toasts[0].text, /goes in your draft to A, not sent/);
});

test("drawn again is not left", async () => {
  const s = store(), leave = s.talk.show("a");
  s.speak({ bot: "a" });
  await beat();
  leave(); s.talk.show("a");
  await beat();
  assert.equal(s.talk.now!.phase, "listening");
  s.talk.cancel();
  assert.deepEqual([s.talk.now, lights], [null, 0]);
});

test("without an answer what you said is kept, and nothing else can take its place", async () => {
  const s = store();
  s.setDraft("a", "Mine");
  answers = [async () => { throw new TypeError("network"); }, refuses(429), refuses(504), says("At last")];
  await speak(s, { bot: "a" });
  for (const why of [/didn't answer/, /something else/, /too long/]) {
    assert.equal(s.talk.now!.phase, "failed");
    assert.match(s.talk.now!.error!, why);
    assert.equal(s.draftOf("a"), "Mine");
    assert.equal(s.speak({ bot: "b" }), false);
    assert.match(s.updateWait, /what you said to A/);
    s.talk.retry();
    await beat();
  }
  assert.equal(s.draftOf("a"), "Mine At last");
  assert.equal(s.updateWait, "");
});

test("no words, too short, no permission: said, and nothing to try again with", async () => {
  const s = store();
  s.setDraft("a", "Mine");
  answers = [refuses(422)];
  await speak(s, { bot: "a" });
  assert.match(s.talk.now!.error!, /No words were heard/);
  await speak(s, { bot: "a" }, 300);
  assert.match(s.talk.now!.error!, /Hold it, or tap once and speak/);
  mic = async () => { throw Object.assign(new Error(), { name: "NotAllowedError" }); };
  s.speak({ bot: "a" });
  await beat();
  assert.equal(s.talk.now!.error, "The microphone is off for this app.");
  assert.deepEqual([s.talk.now!.audio, s.talk.busy, s.draftOf("a"), lights], [undefined, false, "Mine", 0]);
});

test("cancelled, it leaves nothing: while the browser asks, while it listens, while it is written down", async () => {
  const s = store();
  let allow!: (v: unknown) => void;
  mic = () => new Promise((r) => (allow = r));
  s.speak({ bot: "a" }); s.talk.cancel(); allow(stream()); await beat();
  assert.deepEqual([s.talk.now, lights], [null, 0], "allowed too late: off at once");
  mic = async () => stream();
  s.speak({ bot: "a" }); await beat(); s.talk.cancel(); await beat();
  assert.deepEqual([s.talk.now, lights, calls], [null, 0, []]);
  answers = [() => beat(30).then(says("Late"))];
  await speak(s, { bot: "a" });
  assert.equal(s.talk.now!.phase, "writing");
  s.talk.cancel(); await beat(50);
  assert.deepEqual([s.talk.now, s.draftOf("a")], [null, ""]);
});

test("a question open when you begin is what you answer; cancelled, the draft is for a new thread again", async () => {
  const s = store();
  s.bots[0].pending = [{ id: 5, thread: 7, title: "Which?" }] as any;
  const t = { bot: "a", aim: () => s.toQuestion("a") };
  s.speak(t); await beat();
  assert.equal(s.toOf("a"), 7);
  s.talk.cancel();
  assert.equal(s.toOf("a"), null);
  answers = [says("The blue one")];
  await speak(s, t);
  assert.deepEqual([s.toOf("a"), s.draftOf("a")], [7, "The blue one"]);
});

test("a note whose run ended meanwhile stays, not sent; what wasn't written down shows in the Bot's chat", async () => {
  const s = store();
  answers = [says("Use euros"), refuses(429), says("and cents")];
  await speak(s, { bot: "a", run: 9 });
  assert.deepEqual([s.noteDrafts[9].text, s.noteDrafts[9].open, s.draftOf("a")], ["Use euros", true, ""]);
  await speak(s, { bot: "a", run: 9 });
  assert.equal(s.talk.key, "a", "the run is over: its note has no place");
  s.talk.retry(); await beat();
  assert.deepEqual([s.draftOf("a"), s.noteDrafts[9].text], ["and cents", "Use euros"]);
  assert.deepEqual(sent(), []);
});

test("it ends by itself at 90 seconds, and when the phone takes the microphone away", async () => {
  const s = store();
  answers = [says("Long"), says("Cut")];
  s.speak({ bot: "a" }); await beat(); clock += 90_000; await beat(250);
  assert.equal(s.draftOf("a"), "Long");
  s.speak({ bot: "b" }); await beat(); clock += 3000; Recorder.last.stop(); await beat();
  assert.equal(s.draftOf("b"), "Cut");
});

test("a note whose run ended, with no words: Try again listens in the Bot's chat, where it shows", async () => {
  const s = store();
  answers = [refuses(422)];
  await speak(s, { bot: "a", run: 9 });
  s.talk.retry(); await beat();
  assert.deepEqual([s.talk.key, s.talk.active("a"), lights], ["a", true, 1]);
  s.talk.cancel();
});

test("begun in a thread, the words stay for it when the chat leaves it halfway; without words it is let go", async () => {
  const s = store();
  s.activeId = "a";
  s.showThread(7);
  answers = [refuses(429), says("For seven")];
  s.speak({ bot: "a" }); await beat(); clock += 2000;
  s.showThread(null);
  s.talk.stop(); await beat();
  s.talk.retry(); await beat();
  assert.deepEqual([s.draftOf("a"), s.toOf("a")], ["For seven", 7]);
  s.setDraft("a", ""); s.showThread(7);
  s.speak({ bot: "a" }); await beat(); s.showThread(null);
  s.talk.cancel();
  assert.equal(s.toOf("a"), null);
  s.showThread(7); s.speak({ bot: "a" }); await beat(); s.showThread(null); s.showThread(7);
  s.talk.cancel();
  assert.equal(s.toOf("a"), 7, "back in the thread: that is where it goes");
});
