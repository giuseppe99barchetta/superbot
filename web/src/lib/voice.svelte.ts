// Speak instead of typing: records here, the server writes it down with its own program (/api/transcribe), and the words
// go in the draft you were in when you began. It never sends anything. One at a time in the page; the store has it, so
// going elsewhere halfway loses nothing.
import { transcribe } from "./api.ts";
import { Hold } from "./hold.svelte.ts";

export interface Target { bot: string; /** The run a note is for; without it, the Bot's own draft. */ run?: number; /** Gives an empty draft the thread of the question open now. True: it did. */ aim?: () => boolean }
export interface Speech extends Target { phase: "starting" | "listening" | "writing" | "failed"; seconds: number; aimed?: boolean; error?: string; /** What was said, not written down yet: Try again sends it again. */ audio?: Blob }
/** What the store does with it. */
export interface Out {
  /** The words, after what was written there. Gives the whole text. */
  put(t: Target, words: string): string;
  /** Nothing comes: an aimed draft that is still empty goes back to a new thread. */
  drop(t: Speech): void;
  /** Its place isn't on the screen any more: say where the words go, or that they didn't. */
  away(t: Speech): void;
  /** Is this run still at work? */
  runs(run: number): boolean;
}

export const MAX_S = 90, HOLD_MS = 300;
const MIN_MS = 500;
export const keyOf = (t: Target) => (t.run === undefined ? t.bot : `${t.bot}/${t.run}`);
/** Not on plain http from another machine: there the browser has no microphone to give. */
export const canRecord = () => !!globalThis.navigator?.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
const quiet = (s?: MediaStream) => s?.getTracks().forEach((t) => t.stop());

function noMic(e: unknown) {
  const name = (e as { name?: string })?.name;
  return name === "NotAllowedError" || name === "SecurityError" ? "The microphone is off for this app." : name === "NotFoundError" ? "No microphone was found." : "The microphone didn't start.";
}

export class Talk {
  now = $state<Speech | null>(null);
  /** Buttons just changed under the finger: nothing here, and no Send, takes a tap. */
  hold = new Hold();
  #last = $state<{ key: string; text: string } | null>(null);
  #out: Out;
  #n = 0; // the one going on: what comes late from another is not for it
  #rec?: MediaRecorder;
  #stream?: MediaStream;
  #tick?: ReturnType<typeof setInterval>;
  #ask?: AbortController;
  #shown = new Map<string, number>();
  constructor(out: Out) { this.#out = out; }

  /** Where it shows. What failed for a run that is over shows at its Bot's own draft: the note has no place any more. */
  get key() { const t = this.now; return t && (t.phase === "failed" && t.run !== undefined && !this.#out.runs(t.run) ? t.bot : keyOf(t)); }
  at = (key: string) => (this.key === key ? this.now : null);
  /** Is the field there giving its place to this? */
  active = (key: string) => { const t = this.at(key); return !!t && t.phase !== "failed"; };
  /** Something said would be lost by starting another. */
  get busy() { return !!this.now && (this.now.phase !== "failed" || !!this.now.audio); }
  /** The words just came there, and nobody touched them yet. */
  fresh = (key: string, text: string) => this.#last?.key === key && this.#last.text === text;

  async start(t: Target) {
    this.#end();
    const n = this.#n;
    this.#last = null;
    this.now = { bot: t.bot, run: t.run, aim: t.aim, aimed: t.aim?.(), phase: "starting", seconds: 0 };
    this.hold.start();
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { if (n === this.#n) this.#fail(noMic(e)); return; }
    if (n !== this.#n) return quiet(stream);
    this.#stream = stream;
    const chunks: Blob[] = [];
    let began = 0;
    try {
      const type = ["audio/mp4", "audio/webm"].find((x) => MediaRecorder.isTypeSupported(x));
      const rec = (this.#rec = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 64_000 }));
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      // Also by itself, when the phone takes the microphone away (a call).
      rec.onstop = () => { if (n === this.#n) this.#heard(new Blob(chunks, { type: rec.mimeType }), performance.now() - began); };
      rec.start();
      began = performance.now();
    } catch (e) { return this.#fail(noMic(e)); }
    this.now!.phase = "listening";
    this.hold.start();
    this.#tick = setInterval(() => { this.now!.seconds = Math.floor((performance.now() - began) / 1000); if (this.now!.seconds >= MAX_S) this.stop(); }, 200);
  }
  /** Enough: it writes it down. */
  stop() { if (this.now?.phase === "listening" && this.#rec?.state !== "inactive") this.#rec?.stop(); }
  /** Nothing of it stays. */
  cancel() {
    const t = this.now;
    this.#end();
    this.now = null;
    this.hold.start();
    if (t) this.#out.drop(t);
  }
  retry() {
    const t = this.now;
    if (t?.phase !== "failed") return;
    if (this.key === t.bot) t.run = undefined; // before both: the note's place is gone with its run, and it would listen with nothing on the screen
    if (!t.audio) return void this.start(t);
    void this.#write();
  }
  /** Its place is on the screen, until the function it gives is called. Called with nobody else showing it, listening ends there. */
  show(key: string) {
    this.#shown.set(key, (this.#shown.get(key) ?? 0) + 1);
    return () => {
      this.#shown.set(key, this.#shown.get(key)! - 1);
      queueMicrotask(() => { // it may only have been drawn again
        if (this.#shown.get(key)) return;
        this.#shown.delete(key);
        const t = this.at(key);
        if (t?.phase === "starting") return this.cancel();
        if (t?.phase === "listening") this.stop(); else if (t?.phase !== "writing") return;
        this.#out.away(t);
      });
    };
  }

  #heard(audio: Blob, ms: number) {
    this.#free();
    if (ms < MIN_MS) return this.#fail("Hold it, or tap once and speak.");
    this.now!.audio = audio;
    void this.#write();
  }
  async #write() {
    const t = this.now!, n = this.#n, ask = (this.#ask = new AbortController());
    t.phase = "writing";
    this.hold.start();
    let words: string;
    try { words = await transcribe(t.audio!, ask.signal); } catch (e) {
      if (n !== this.#n) return;
      const { status, message } = e as { status?: number; message?: string };
      if (status === 422) return this.#fail("No words were heard. What you had written is still here.");
      if (status === 413) return this.#fail("That was too long to write down.");
      return this.#fail(`${!status ? "The server didn't answer." : status === 429 ? "The server is writing down something else." : status === 504 ? "It took too long." : `It couldn't be written down: ${message}.`} What you said is kept.`, true);
    }
    if (n !== this.#n) return;
    this.now = null;
    this.hold.start();
    this.#last = { key: keyOf(t), text: this.#out.put(t, words) };
  }
  #fail(error: string, keep = false) {
    this.#free();
    const t = this.now!;
    Object.assign(t, { phase: "failed", error, audio: keep ? t.audio : undefined });
    this.hold.start();
    if (!keep) this.#out.drop(t);
    if (!this.#shown.has(this.key!)) this.#out.away(t);
  }
  /** The microphone's light goes off. */
  #free() { clearInterval(this.#tick); quiet(this.#stream); this.#stream = this.#rec = undefined; }
  #end() { this.#n++; this.#ask?.abort(); this.#free(); }
}
