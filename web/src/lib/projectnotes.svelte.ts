// The notes of one project as they are being written: saved a moment after the last key, one request at a time. What isn't
// on the server yet is also kept in this browser, so leaving the page, a reload or no network lose nothing.
// A text goes to the server only over the one it was written from. The same words there aren't enough once a text may have
// been there and gone (sent without an answer, or found here after a reload): then also at the same revision, else the user chooses.
// Each page writes only its own draft. The page that saves or drops another's leaves a mark in its place: that one is over.
import { newClientId, store } from "./store.svelte.ts";
import type { Project } from "./workspace.ts";

const PAUSE = 500;
const FORGET = 30 * 24 * 3_600_000; // marks of pages long gone
/** An unsaved text as a page left it, from the server's `base` at `revision`. `at` tells one writing from the next; `from`:
 *  the older ones it grew out of, by key. */
type Draft = { text: string; base: string; revision: number; at: number; from: Record<string, number> };
/** Instead of a draft another page dealt with: which writing of it, and when. */
type Mark = { settled: number; on: number };
function read(key: string): Partial<Draft & Mark> | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
}
const isDraft = (d: Partial<Draft> | null): d is Draft => typeof d?.text === "string" && typeof d.base === "string" && !!d.from;

export class ProjectNotes {
  text = $state("");
  st = $state<"" | "saving" | "saved" | "failed">("");
  error = $state("");
  kept = $state(true); // what isn't saved is also in this browser
  /** What the server has instead of the text this one was written from: nothing is saved until the user chooses. */
  theirs = $state<string | null>(null);
  #theirs = 0; // its revision
  #base = $state(""); // the server's text this one was written from
  #revision = 0; // and where it was read
  #doubt = false; // this text may have been on the server already: the same words there don't prove that nothing happened
  #mine: { key: string; at: number } | null = null; // where this text is kept: its own draft, or the one it was found in
  #timer: ReturnType<typeof setTimeout> | undefined;
  #busy = $state(false);
  #from: Draft["from"] = {};
  #left: string[] = []; // drafts found here at the start, of this page before a reload or of another one
  readonly id: string;
  readonly #key: string; // its own: another page never writes there
  constructor(p: Project) {
    this.id = p.id;
    this.#key = `notes:${p.id}:${newClientId()}`;
    this.text = this.#base = p.notes;
    this.#revision = p.revision;
    try {
      const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k.startsWith(`notes:${p.id}:`));
      for (const k of keys) {
        const d = read(k);
        if (isDraft(d)) this.#left.push(k);
        else if (!(Date.now() - (d?.on ?? 0) < FORGET)) localStorage.removeItem(k);
      }
    } catch { /* none can be read */ }
    globalThis.addEventListener?.("storage", (e) => {
      if (e.key !== this.#mine?.key || this.#busy) return; // a save looks by itself
      if (this.#settled()) this.#retire();
      else if (e.key === this.#key && read(e.key)?.at !== this.#mine.at) { this.#doubt = true; this.#keep(); } // the mark was for an older writing
    });
    void this.save();
  }

  /** The project was read again: a text nobody is changing here follows it. */
  follow(p: Project) {
    if (this.#busy || this.text !== this.#base) return;
    this.text = this.#base = p.notes;
    this.#revision = p.revision;
  }
  write(text: string) {
    this.text = text;
    this.#keep();
    clearTimeout(this.#timer);
    if (this.theirs === null) this.#timer = setTimeout(() => void this.save(), PAUSE);
  }
  /** Another page saved or dropped exactly this text; a found one also when its own page did. */
  #settled() {
    if (!this.#mine) return false;
    const d = read(this.#mine.key);
    return d ? d.settled === this.#mine.at : this.#mine.key !== this.#key;
  }
  /** Then here it is over too: the page shows the server's. */
  #retire() { this.text = this.#base; this.theirs = null; this.st = ""; this.#keep(); }
  #keep() {
    try {
      if (this.text !== this.#base) {
        if (this.#settled()) this.#doubt = true; // written on after that
        const at = Math.max(Date.now(), (this.#mine?.at ?? 0) + 1);
        localStorage.setItem(this.#key, JSON.stringify({ text: this.text, base: this.#base, revision: this.#revision, at, from: this.#from } satisfies Draft));
        this.#mine = { key: this.#key, at };
      } else {
        localStorage.removeItem(this.#key);
        for (const [key, at] of Object.entries(this.#from)) if (read(key)?.at === at) localStorage.setItem(key, JSON.stringify({ settled: at, on: Date.now() } satisfies Mark)); // not what was written there since
        this.#from = {}; this.#mine = null; this.#doubt = false;
      }
      this.kept = true;
    } catch { this.kept = false; this.#mine = null; }
  }
  /** Goes on with the newest draft left here, if any. */
  #recover() {
    const all = this.#left.map((key) => ({ key, d: read(key) })).filter((x): x is { key: string; d: Draft } => isDraft(x.d));
    const old = (x: { key: string; d: Draft }) => all.some((o) => o.d.from[x.key] === x.d.at);
    const next = all.filter((x) => !old(x)).sort((x, y) => y.d.at - x.d.at)[0];
    if (!next) return false;
    this.#left = this.#left.filter((k) => k !== next.key && next.d.from[k] === undefined);
    this.text = next.d.text; this.#base = next.d.base; this.#revision = next.d.revision;
    this.#mine = { key: next.key, at: next.d.at }; this.#doubt = true;
    this.#from = { ...next.d.from, [next.key]: next.d.at };
    return true;
  }
  async save() {
    clearTimeout(this.#timer);
    if (this.#busy || this.theirs !== null) return;
    this.#busy = true;
    while (this.theirs === null && (this.text !== this.#base || this.#recover())) { // again for what was written during a save
      const sent = this.text, doubt = this.#doubt;
      this.st = "saving";
      try {
        let there: Project | null = null; // it has these words already, or others: nothing is sent
        const saved = await store.editProject(this.id, (p) => { // each time it was just read
          there = null;
          if (this.#settled()) return null;
          if (p.notes === sent || p.notes !== this.#base || (doubt && p.revision !== this.#revision)) { there = p; return null; }
          this.#doubt = true; // until it answers
          return { notes: sent };
        });
        const p = saved ?? (there as Project | null);
        if (!p) { this.#retire(); continue; }
        if (saved || p.notes === sent) { this.#base = sent; this.#revision = p.revision; this.#doubt = false; this.st = "saved"; this.#keep(); }
        else { this.theirs = p.notes; this.#theirs = p.revision; this.st = ""; }
      } catch (err) { this.st = "failed"; this.error = err instanceof Error ? err.message : String(err); if (!this.kept) this.#keep(); break; }
    }
    this.#busy = false;
  }
  /** The user saw the other text and chose. */
  #settle() { if (this.theirs === null) return; this.#base = this.theirs; this.#revision = this.#theirs; this.#doubt = false; this.theirs = null; }
  keepMine() { this.#settle(); this.#keep(); return this.save(); }
  takeTheirs() { this.#settle(); this.text = this.#base; this.st = ""; this.#keep(); return this.save(); }
}

const open = new Map<string, ProjectNotes>();
/** Always the same one for a project: its unsaved text outlives the page that shows it. */
export function notesOf(p: Project): ProjectNotes {
  let n = open.get(p.id);
  if (!n) open.set(p.id, (n = new ProjectNotes(p)));
  return n;
}
