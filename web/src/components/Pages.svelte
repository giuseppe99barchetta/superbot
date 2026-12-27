<script lang="ts">
  // The Bots' pages (ADR 0042), by name so that one is always in the same place, and one of them open over the list.
  // A newer version is told, never put in place of the one on show: its scripts may be running.
  import { tick } from "svelte";
  import { deletePage, getFile, getPages, pageUrl } from "../lib/api.ts";
  import { ask } from "../lib/confirm.svelte.ts";
  import { downloadText } from "../lib/download.ts";
  import { plural, when } from "../lib/format.ts";
  import { store, whenBack } from "../lib/store.svelte.ts";
  import type { Page } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import HtmlFrame from "./HtmlFrame.svelte";
  import Icon from "./Icon.svelte";

  let items = $state.raw<Page[]>(), failed = $state(""), box = $state<HTMLElement>(), dialog = $state<HTMLDialogElement>();
  const list = $derived(items?.filter((p) => store.bot(p.bot))); // a Bot that was deleted took its pages along
  // The open one: `last` as it was read last, `shown` the version on show, `seen` the newest the user knows of.
  let last = $state.raw<Page>(), shown = $state.raw<Page["versions"][0]>(), seen = $state(0);
  let text = $state<string>(), bad = $state(""), old = $state(false), tries = $state(0);
  const now = $derived(list?.find((p) => p.id === last?.id)), page = $derived(now ?? last), gone = $derived(!!last && !!list && !now);
  const newest = $derived(page?.versions[0]);
  // One that is no longer kept stays in the menu while it is on show.
  const versions = $derived(!page || !shown || page.versions.some((v) => v.n === shown!.n) ? page?.versions ?? [] : [...page.versions, shown]);
  const who = (p: Page) => store.bot(p.bot)?.name ?? "A Bot";
  const checked = (p: Page) => p.at > p.versions[0].at;

  let turn = 0;
  async function load() {
    const mine = ++turn;
    try {
      const got = await getPages();
      if (mine !== turn) return; // a newer read is on its way
      items = got.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id); failed = "";
      last = now ?? last;
    } catch (e) { if (mine === turn) failed = (e as Error).message; }
  }
  $effect(() => { void store.pageRev; void store.syncedAt; load(); }); // also after the connection was lost: an update may have been missed

  const url = $derived(last && shown && pageUrl(last.id, shown.n));
  $effect(() => {
    void tries; text = undefined; bad = ""; old = false;
    if (!url) return;
    const c = new AbortController();
    getFile(url, c.signal).then(async (r) => {
      if (r.status === 404 && shown?.n !== newest?.n) return void (old = !c.signal.aborted);
      if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || "Cannot load the page");
      const got = await r.text();
      if (!c.signal.aborted) text = got;
    }).catch((e) => { if (!c.signal.aborted) bad = e.message; });
    return () => c.abort();
  });
  whenBack(() => bad, () => tries++);

  async function show(p: Page) {
    last = p; shown = p.versions[0]; seen = shown.n;
    await tick(); // opened with Close in it, which takes the focus
    if (!dialog!.open) { dialog!.showModal(); dialog!.scrollTop = 0; } // on a low screen it starts at its title, though the focus is on Close below it
  }
  function pick(n: number) { shown = versions.find((v) => v.n === n); if (n === newest!.n) seen = n; }
  function latest() { pick(newest!.n); dialog?.querySelector<HTMLElement>("select, .close")?.focus(); }
  async function remove() {
    const p = page!, all = p.versions.length > 1 ? `All ${plural(p.versions.length, "version")} are` : "It is";
    if (!await ask({ title: `Delete “${p.name}”?`, text: `${all} deleted for good. If ${who(p)} writes this page again, it comes back as a new one.`, ok: "Delete page", danger: true })) return;
    const at = list!.findIndex((x) => x.id === p.id);
    try { await deletePage(p.id); } catch (e) { return void store.toast((e as Error).message); }
    dialog?.close();
    items = items!.filter((x) => x.id !== p.id);
    store.toast("Page deleted");
    await tick();
    const rows = box?.querySelectorAll<HTMLElement>(".row") ?? [];
    (rows[Math.min(Math.max(at, 0), rows.length - 1)] ?? document.querySelector<HTMLElement>('.workspace nav [aria-current="page"]'))?.focus();
  }
</script>

<div class="pg" bind:this={box}>
  {#if failed}<p role="alert">{failed}. <button type="button" class="link" onclick={load}>Try again</button></p>{/if}
  {#if list?.length}
    <ul>
      {#each list as p (p.id)}
        <li><button type="button" class="row" aria-haspopup="dialog" onclick={(e) => { e.currentTarget.focus({ preventScroll: true }); /* Safari doesn't, and the dialog gives it back */ show(p); }}>
          <Avatar bot={store.bot(p.bot)!} size={40} state="" label={false} />
          <span class="t"><b>{p.name}</b><span>{who(p)} · Changed {when(p.versions[0].at)}</span></span>
          {#if checked(p)}<span class="c">Checked {when(p.at)}</span>{/if}
        </button></li>
      {/each}
    </ul>
  {:else if list}<p class="dim">No pages yet. Ask a Bot for a page that stays here and that it keeps up to date, like a price list.</p>
  {:else if !failed}<p class="dim" role="status">Reading the pages…</p>{/if}
</div>

<dialog class="dlg page-dlg" bind:this={dialog} aria-labelledby="page-t" closedby="any" onclose={() => { if (!dialog?.open) last = shown = undefined; /* it comes late: a page may be open again */ }}>
  {#if page && shown}
    <header>
      <h2 id="page-t">{page.name}</h2>
      <span class="m">{who(page)}{#if checked(page)}{" · "}Checked {when(page.at)}{/if}</span>
      {#if versions.length > 1 && !gone}<select class="input" aria-label="Version" bind:value={() => shown!.n, pick}>{#each versions as v (v.n)}<option value={v.n}>Version {v.n} · {when(v.at)}</option>{/each}</select>
      {:else}<span class="m v">Version {shown.n} · {when(shown.at)}</span>{/if}
    </header>
    <div role="status">
      {#if gone}<p class="new">{text === undefined ? "This page was deleted." : "This page was deleted. Download it to keep what you see."}</p>
      {:else if newest!.n > seen}<p class="new"><span>A newer version is here.</span><button type="button" class="btn" onclick={latest}>Show</button></p>{/if}
    </div>
    <div class="body">
      {#if old}<p role="alert">This version is gone: only the last 10 are kept. {#if !gone}<button type="button" class="link" onclick={latest}>Show the newest</button>{/if}</p>
      {:else if bad}<p role="alert">{bad}. {#if !gone}<button type="button" class="link" onclick={() => tries++}>Try again</button>{/if}</p>
      {:else if text === undefined}<div class="skeleton" role="status" aria-label="Opening page"></div>
      {:else}<HtmlFrame content={text} />{/if}
    </div>
    <footer>
      {#if !gone}<button type="button" class="btn danger-quiet del" onclick={remove}>Delete</button>{/if}
      {#if text !== undefined}<button type="button" class="btn" onclick={() => downloadText(`${page.name}.html`, text!)}><Icon name="download" />Download</button>{/if}
      <!-- svelte-ignore a11y_autofocus (a dialog's first focus: else it lands inside the page, where Escape may not be heard) -->
      <button type="button" class="btn close" autofocus onclick={() => dialog?.close()}>Close</button>
    </footer>
  {/if}
</dialog>

<style>
  .pg { max-width: 860px; } p { margin: 0; } .dim { color: var(--fg-dim); font-size: var(--t-sm); }
  ul { list-style: none; margin: 0; padding: 0; } li { border-bottom: 1px solid var(--line); } li:last-child { border: 0; }
  .row { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; column-gap: 12px; align-items: center; width: 100%; min-height: 60px; padding: 8px 0; border-radius: var(--r-sm); text-align: left; }
  .t { display: grid; min-width: 0; } .t b { font-weight: var(--w-semi); overflow-wrap: anywhere; } .t span, .c { font-size: var(--t-sm); color: var(--fg-dim); font-variant-numeric: tabular-nums; }
  .row:hover b { text-decoration: underline; text-underline-offset: 3px; }
  .page-dlg { padding: 12px 12px max(12px, env(safe-area-inset-bottom)); }
  .page-dlg[open] { display: flex; flex-direction: column; gap: 10px; }
  .page-dlg header { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 12px; padding-inline: 4px; }
  .page-dlg h2 { font-size: var(--t-lg); line-height: var(--lh-ui); overflow-wrap: anywhere; }
  .m { grid-column: 1; align-self: center; font-size: var(--t-sm); color: var(--fg-dim); }
  header :is(select, .v) { grid-area: 1 / 2 / 3 / 3; align-self: center; } header select { min-width: 25ch; }
  .new { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; min-height: 48px; padding: 8px 8px 8px 14px; border-radius: var(--r-md); background: var(--bg-sunken); font-size: var(--t-sm); } .new span { flex: 1 1 14ch; }
  .page-dlg .body { display: flex; flex: 1 0 15rem; min-height: 0; } .body > p { padding: 4px; }
  .page-dlg footer { flex-wrap: wrap; align-items: center; } .del { margin-right: auto; }
  @media (min-width: 721px) { dialog.page-dlg { width: min(94vw, 1200px); height: min(88dvh, 900px); max-height: none; } }
  @media (max-width: 720px) { .page-dlg header { grid-template-columns: minmax(0, 1fr); } header :is(select, .v) { grid-area: auto; } header .v { justify-self: start; } header select { width: 100%; min-width: 0; margin-top: 6px; } }
  @media (pointer: coarse) { .link { min-height: var(--tap); } }
  @container main (max-width: 680px) { .row { grid-template-columns: 40px minmax(0, 1fr); } .c { grid-column: 2; } }
</style>
