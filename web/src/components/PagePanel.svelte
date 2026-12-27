<script lang="ts">
  // A Bot's page beside the chat (ADR 0042), opened from its link. From 1100 px there is room for both; under that, or made wider, it covers the chat.
  // Only the layout changes, so the page is not loaded again.
  import { onMount, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { downloadText } from "../lib/download.ts";
  import { when } from "../lib/format.ts";
  import { focusBack, move } from "../lib/motion.ts";
  import { PageList, PageReader } from "../lib/pages.svelte.ts";
  import { store, whenBack } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
  import PageView, { asking, versions } from "./PageView.svelte";

  const { id } = store.pageOpen!, list = new PageList(), view = new PageReader(), narrow = new MediaQuery("width < 1100px");
  let box: HTMLElement, wide = $state(false), missing = $state(false);
  const page = $derived(view.page), title = $derived(page?.name ?? store.pageOpen?.name);
  onMount(() => { const back = focusBack(".composer textarea"); box.querySelector<HTMLElement>(store.phone ? ".only-phone" : ".close")?.focus({ preventScroll: true }); return back; });

  const over = $derived(!store.phone && (wide || narrow.current));
  $effect(() => { store.pageOver = over; if (over) return () => { store.pageOver = false; store.markRead(); }; });

  $effect(() => { void store.pageRev; void store.syncedAt; list.load(); });
  whenBack(() => list.failed, list.load);
  const inUse = () => view.running || (document.activeElement instanceof HTMLIFrameElement && box.contains(document.activeElement));
  $effect(() => {
    const all = list.items?.filter((p) => store.bot(p.bot)); // a Bot that was deleted took its pages along
    if (all) untrack(() => {
      if (view.page) return view.follow(all, store.pageAsked, inUse);
      const p = all.find((x) => x.id === id);
      missing = !p; if (p) view.open(p);
    });
  });
  // What was asked for is here and the Bot is done: the next version is somebody else's idea.
  $effect(() => { if (store.pageAsked !== null && view.shown && view.shown.at >= store.pageAsked && !store.bot(store.pageOpen?.chat)?.working) store.pageAsked = null; });
  let opened = store.pageOpen; // its link again
  $effect(() => { const now = store.pageOpen; if (now && now !== opened) { opened = now; untrack(() => { if (view.shown && view.shown.n !== view.newest!.n) view.latest(); }); } });
  $effect(() => () => view.close());
  const close = () => move("panel", store.closePanel);
  /** Written in the chat that is open; you send it. Where the page covers it, it makes room. */
  function ask(words?: string) {
    if (!store.askPage(store.activeId!, page!, words)) return;
    wide = false;
    if (store.phone || narrow.current) close();
  }
</script>

<!-- Escape in here only: pressed while writing beside it, it is the chat's. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions (it only listens for Escape) -->
<aside class="panel page-panel" aria-labelledby="page-panel-t" bind:this={box} onkeydown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); close(); } }}>
  <header>
    <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={close}><Icon name="back" /></button>
    <div class="t"><h2 id="page-panel-t">{title}</h2>{#if page}<span class="m">{store.bot(page.bot)?.name ?? "A Bot"}{#if page.at > page.versions[0].at}{" · "}Checked {when(page.at)}{/if}</span>{/if}</div>
    {#if view.on}<button type="button" class="btn-icon" aria-label="Download" title="Download" onclick={() => downloadText(`${page!.name}.html`, view.on!.text)}><Icon name="download" /></button>{/if}
    {#if !narrow.current}<button type="button" class="btn-icon" aria-pressed={wide} aria-label="Wider, over the chat" title="Wider, over the chat" onclick={() => (wide = !wide)}><Icon name="expand" /></button>{/if}
    <button type="button" class="btn-icon close" aria-label="Close page" title="Close" onclick={close}><Icon name="close" /></button>
  </header>
  {#if view.shown}
    {#if !view.gone}<div class="tools">{@render versions(view, true)}{@render asking(view, ask)}</div>{/if}
    <PageView {view} beside />
  {:else if missing}<p role="alert">This page is no longer here: it was deleted, or its Bot was.</p>
  {:else if list.failed}<p role="alert">{list.failed}. <button type="button" class="link" onclick={list.load}>Try again</button></p>
  {:else}<div class="skeleton" role="status" aria-label="Opening page"></div>{/if}
</aside>

<style>
  :global(.app) { --page-now: clamp(420px, var(--page-w, calc((100vw - var(--side-w-effective, var(--side-w))) * .55)), calc(100vw - var(--side-w-effective, var(--side-w)) - 380px)); } /* also where its grip is (Resize.svelte) */
  .page-panel { width: var(--page-now); overflow: hidden; gap: 8px; padding: 10px 12px 12px; }
  header { display: flex; align-items: flex-start; gap: 4px; padding-left: 4px; }
  .t { flex: 1; min-width: 0; } h2 { margin: 0; font-size: var(--t-lg); font-weight: var(--w-semi); line-height: var(--lh-ui); overflow-wrap: anywhere; }
  .page-panel :global(.m) { font-size: var(--t-sm); color: var(--fg-dim); font-variant-numeric: tabular-nums; }
  .tools { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding-left: 4px; } .tools :global(select) { width: auto; max-width: 100%; margin-left: -4px; }
  .page-panel > p { margin: 0; padding: 4px; } .page-panel > .skeleton { flex: 1; width: 100%; max-width: none; margin: 0; }
  .page-panel > :global(.body) { flex: 1 1 0; }
  :global(.app.page-over) > :is(:global(.main), .page-panel) { grid-area: 1 / 2 / 2 / 4; width: auto; }
  :global(.app.page-over > .main) { visibility: hidden; } /* laid out still: it keeps its place, and nobody gets to it from the keyboard */
  @media (max-width: 720px) { .page-panel { width: auto; padding: max(8px, env(safe-area-inset-top)) 12px max(12px, env(safe-area-inset-bottom)); } .close { display: none; } header { margin-left: -8px; padding: 0; } }
  @media (pointer: coarse) { .link { min-height: var(--tap); } }
</style>
