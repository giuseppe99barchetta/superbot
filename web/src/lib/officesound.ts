// The Office's three sounds (ADR 0030): one needs you, a job is done, SuperBot was updated. Short notes made by the browser: no file, no request.
// The audio system is made only once they are on and the user has touched the page, and it sleeps between two sounds.
export type Ring = "need" | "done" | "bell";
const NOTES: Record<Ring, number[]> = { need: [659, 880], done: [784, 523], bell: [1047, 1319, 1568] }, GAP = 5000;

export class Chime {
  #may: (r: Ring) => boolean; #ctx: AudioContext | undefined; #last = -GAP; #timer: ReturnType<typeof setTimeout> | undefined; #busy = false; #asked = 0;
  /** The browser let it play once: from then on it needs no gesture. */ #open = false;
  /** `may`: is it still worth a sound? Asked right before each one. */
  constructor(may: (r: Ring) => boolean) { this.#may = may; }
  /** One every 5 s at most. Who needs you waits for its turn; the others just aren't heard. */
  ring(r: Ring) {
    if (!this.#may(r)) return;
    if (r !== "need" && this.#timer) return; // a question is waiting for its turn: it comes first
    const left = this.#last + GAP - performance.now();
    if (left <= 0) return this.play(r);
    if (r === "need") { clearTimeout(this.#timer); this.#timer = setTimeout(() => { this.#timer = undefined; this.ring(r); }, left); }
  }
  play(r: Ring) { clearTimeout(this.#timer); this.#timer = undefined; this.#last = performance.now(); void this.#sound(NOTES[r]); }
  /** From a gesture: Safari lets the first sound out only if the audio began in one. */
  wake() { if (!this.#open) void this.#sound([]); }
  close() { clearTimeout(this.#timer); this.#timer = undefined; this.#ctx?.close().catch(() => {}); this.#ctx = undefined; this.#open = this.#busy = false; }
  async #sound(notes: number[]) {
    if (!this.#ctx && navigator.userActivation?.hasBeenActive === false) return;
    const asked = performance.now(), n = ++this.#asked;
    try {
      const c = (this.#ctx ??= new AudioContext());
      await c.resume(); // held back by the browser it stays pending, until a gesture
      if (c !== this.#ctx) return;
      this.#open = true;
      if (!notes.length || performance.now() - asked > 1000) { if (!this.#busy && n === this.#asked) void c.suspend(); return; } // too late: it would tell of something old. Only the last one asked for may put it to sleep: a newer one is about to play
      this.#busy = true;
      notes.forEach((f, i) => {
        const o = c.createOscillator(), g = c.createGain(), at = c.currentTime + 0.02 + i * 0.14;
        o.type = "triangle"; o.frequency.value = f; o.connect(g).connect(c.destination);
        g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.15, at + 0.01); g.gain.exponentialRampToValueAtTime(0.001, at + 0.4);
        o.start(at); o.stop(at + 0.42);
        if (i === notes.length - 1) o.onended = () => { this.#busy = false; if (c === this.#ctx) void c.suspend(); };
      });
    } catch { /* no audio here: the office stays silent */ }
  }
}
