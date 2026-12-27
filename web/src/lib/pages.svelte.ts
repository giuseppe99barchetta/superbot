// The Bots' pages (ADR 0042): the list, and one page open, in Workspace's window or beside the chat.
import { getFile, getPages, pageUrl } from "./api.ts";
import type { Page } from "./types.ts";

type Version = Page["versions"][0];

/** Every page, by name. The one who shows them calls `load` again when one changes. */
export class PageList {
  items = $state.raw<Page[]>(); failed = $state("");
  #turn = 0;
  load = async () => {
    const mine = ++this.#turn;
    try {
      const got = await getPages();
      if (mine !== this.#turn) return; // a newer read is on its way
      this.items = got.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id); this.failed = "";
    } catch (e) { if (mine === this.#turn) this.failed = (e as Error).message; }
  };
}

/** The open page. A newer version is told; it comes in by itself only when the user asked for it and isn't using the one on show. */
export class PageReader {
  page = $state.raw<Page>(); // as it was read last
  shown = $state.raw<Version>(); // the one chosen
  on = $state.raw<{ text: string }>(); // what is on show: the one before stays until the chosen one is here
  bad = $state(""); old = $state(false); gone = $state(false);
  /** Its scripts run: the frame says so. */
  running = $state(false);
  /** The version that was on show when a newer one came in by itself. */
  was = $state(0);
  #seen = $state(0); // the newest the user knows of
  #coming = $state(0); // being read, to come in by itself
  #read?: AbortController;

  newest = $derived(this.page?.versions[0]);
  told = $derived(!this.gone && !!this.newest && this.newest.n > this.#seen && this.newest.n !== this.#coming);
  /** What the user can ask of the one on show: a change, or that an older one comes back, while it is kept. */
  ask = $derived(this.gone || this.old || !this.shown ? null : this.shown.n >= this.#seen ? "change" : this.page!.versions.some((v) => v.n === this.shown!.n) ? "back" : null);
  /** One that is no longer kept stays in the menu while it is on show. */
  versions = $derived(!this.page || !this.shown || this.page.versions.some((v) => v.n === this.shown!.n) ? this.page?.versions ?? [] : [...this.page.versions, this.shown]);

  open(p: Page) { this.close(); this.page = p; this.latest(); }
  close() { this.#read?.abort(); this.page = this.shown = this.on = undefined; this.gone = this.running = false; this.#seen = this.#coming = this.was = 0; }
  latest() { this.pick(this.newest!.n); }
  pick(n: number) {
    this.shown = this.versions.find((v) => v.n === n)!;
    this.was = 0; this.#seen = Math.max(this.#seen, n);
    this.retry();
  }
  retry = () => { this.bad = ""; this.old = false; void this.#get(this.shown!); };

  /** The list was read again. `asked`: when the user last asked for something (the server's time), null for never. */
  follow(all: Page[], asked: number | null = null, inUse = () => true) {
    const now = all.find((p) => p.id === this.page?.id), before = this.newest?.n;
    if (!this.page) return;
    this.gone = !now;
    if (!now) return;
    this.page = now;
    const top = now.versions[0];
    if (top.n > before! && (this.#coming || this.shown!.n) === before && asked !== null && top.at >= asked && !inUse()) void this.#get(top, inUse);
  }

  async #get(v: Version, inUse?: () => boolean) {
    this.#read?.abort();
    const c = this.#read = new AbortController();
    this.#coming = inUse ? v.n : 0;
    try {
      const r = await getFile(pageUrl(this.page!.id, v.n), c.signal);
      if (r.status === 404 && v.n !== this.newest?.n) { if (!c.signal.aborted && !inUse) { this.old = true; this.on = undefined; } return; }
      if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || "Cannot load the page");
      const text = await r.text();
      if (c.signal.aborted || inUse?.()) return; // in use by now: only told
      if (inUse) { this.was = this.shown!.n; this.shown = v; this.#seen = v.n; this.bad = ""; this.old = false; }
      this.on = { text };
    } catch (e) { if (!c.signal.aborted && !inUse) { this.bad = (e as Error).message; this.on = undefined; } }
    finally { if (this.#read === c) this.#coming = 0; }
  }
}
