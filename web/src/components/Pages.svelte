<script lang="ts">
  // The Bots' pages (ADR 0042), by name so that one is always in the same place, and one of them open over the list.
  // A newer version is told, never put in place of the one on show: its scripts may be running.
  import { tick, untrack } from "svelte";
  import { deletePage } from "../lib/api.ts";
  import { ask } from "../lib/confirm.svelte.ts";
  import { downloadText } from "../lib/download.ts";
  import { plural, when } from "../lib/format.ts";
  import { PageList, PageReader } from "../lib/pages.svelte.ts";
  import { move } from "../lib/motion.ts";
  import { store } from "../lib/store.svelte.ts";
  import type { Page } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";
  import PageView, { asking, versions } from "./PageView.svelte";

  const pages = new PageList(), view = new PageReader();
  let box = $state<HTMLElement>(), dialog = $state<HTMLDialogElement>();
  const list = $derived(pages.items?.filter((p) => store.bot(p.bot))); // a Bot that was deleted took its pages along
  const page = $derived(view.page);
  const who = (p: Page) => store.bot(p.bot)?.name ?? "A Bot";
  const checked = (p: Page) => p.at > p.versions[0].at;
  $effect(() => { void store.pageRev; void store.syncedAt; pages.load(); }); // also after the connection was lost: an update may have been missed
  $effect(() => { if (list) untrack(() => view.follow(list)); });

  async function show(p: Page) {
    view.open(p);
    await tick(); // opened with Close in it, which takes the focus
    if (!dialog!.open) { dialog!.showModal(); dialog!.scrollTop = 0; } // on a low screen it starts at its title, though the focus is on Close below it
  }
  /** In the chat of the Bot that keeps it; you send it. */
  function askFor(words?: string) {
    const p = page!;
    store.showThread(null); // as openChat does, but before the draft has the page: it would keep the thread that was shown alone
    if (!store.askPage(p.bot, p, words)) return;
    dialog?.close();
    move("view", () => store.openChat(p.bot));
  }
  async function remove() {
    const p = page!, all = p.versions.length > 1 ? `All ${plural(p.versions.length, "version")} are` : "It is";
    if (!await ask({ title: `Delete “${p.name}”?`, text: `${all} deleted for good. If ${who(p)} writes this page again, it comes back as a new one.`, ok: "Delete page", danger: true })) return;
    const at = list!.findIndex((x) => x.id === p.id);
    try { await deletePage(p.id); } catch (e) { return void store.toast((e as Error).message); }
    dialog?.close();
    pages.items = pages.items!.filter((x) => x.id !== p.id);
    store.toast("Page deleted");
    await tick();
    const rows = box?.querySelectorAll<HTMLElement>(".row") ?? [];
    (rows[Math.min(Math.max(at, 0), rows.length - 1)] ?? document.querySelector<HTMLElement>('.workspace nav [aria-current="page"]'))?.focus();
  }
</script>

<div class="pg" bind:this={box}>
  {#if pages.failed}<p role="alert">{pages.failed}. <button type="button" class="link" onclick={pages.load}>Try again</button></p>{/if}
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
  {:else if !pages.failed}<p class="dim" role="status">Reading the pages…</p>{/if}
</div>

<dialog class="dlg page-dlg" bind:this={dialog} aria-labelledby="page-t" closedby="any" onclose={() => { if (!dialog?.open) view.close(); /* it comes late: a page may be open again */ }}>
  {#if page && view.shown}
    <header>
      <h2 id="page-t">{page.name}</h2>
      <span class="m">{who(page)}{#if checked(page)}{" · "}Checked {when(page.at)}{/if}</span>
      {@render versions(view)}
    </header>
    <PageView {view} />
    <footer>
      {#if !view.gone}<button type="button" class="btn danger-quiet del" onclick={remove}>Delete</button>{/if}
      {@render asking(view, askFor)}
      {#if view.on}<button type="button" class="btn" onclick={() => downloadText(`${page.name}.html`, view.on!.text)}><Icon name="download" />Download</button>{/if}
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
  .page-dlg :global(.m) { grid-column: 1; align-self: center; font-size: var(--t-sm); color: var(--fg-dim); }
  header :global(:is(select, .v)) { grid-area: 1 / 2 / 3 / 3; align-self: center; } header :global(select) { min-width: 25ch; }
  .page-dlg > :global(.body) { flex: 1 0 15rem; }
  .page-dlg footer { flex-wrap: wrap; align-items: center; } .del { margin-right: auto; }
  @media (min-width: 721px) { dialog.page-dlg { width: min(94vw, 1200px); height: min(88dvh, 900px); max-height: none; } }
  @media (max-width: 720px) { .page-dlg header { grid-template-columns: minmax(0, 1fr); } header :global(:is(select, .v)) { grid-area: auto; } header :global(.v) { justify-self: start; } header :global(select) { width: 100%; min-width: 0; margin-top: 6px; } }
  @media (pointer: coarse) { .link { min-height: var(--tap); } }
  @container main (max-width: 680px) { .row { grid-template-columns: 40px minmax(0, 1fr); } .c { grid-column: 2; } }
</style>
