<script module lang="ts">
  // What Workspace's window and the panel beside the chat share: one page of a Bot (ADR 0042), its versions, what there is to say of it, its frame.
  import { when } from "../lib/format.ts";
  import type { PageReader } from "../lib/pages.svelte.ts";
  import { bringBack } from "../lib/workspace.ts";
  export { asking, versions };
</script>

<script lang="ts">
  import { whenBack } from "../lib/store.svelte.ts";
  import HtmlFrame from "./HtmlFrame.svelte";
  import Icon from "./Icon.svelte";
  let { view, beside = false }: { view: PageReader; /** The chat's panel: it also says what came in by itself, and that an older version is on show. */ beside?: boolean } = $props();
  let box = $state<HTMLElement>();
  whenBack(() => view.bad, () => view.retry());
  /** The button that asked for it goes away: the focus goes on the versions. */
  function show(n: number) { view.pick(n); const near = box!.parentElement!; (near.querySelector<HTMLElement>("select") ?? near.querySelector<HTMLElement>(".close"))?.focus(); }
</script>

{#snippet versions(view: PageReader, short = false)}
  {#if view.versions.length > 1 && !view.gone}<select class="input" aria-label="Version" bind:value={() => view.shown!.n, (n) => view.pick(n)}>{#each view.versions as v (v.n)}<option value={v.n}>{short ? "v" : "Version "}{v.n} · {when(v.at)}</option>{/each}</select>
  {:else}<span class="m v">Version {view.shown!.n} · {when(view.shown!.at)}</span>{/if}
{/snippet}

{#snippet asking(view: PageReader, ask: (words?: string) => void)}
  {#if view.ask === "change"}<button type="button" class="btn" onclick={() => ask()}><Icon name="chat" />Ask for a change</button>
  {:else if view.ask}<button type="button" class="btn" onclick={() => ask(bringBack(view.shown!.n))}><Icon name="retry" />Bring it back</button>{/if}
{/snippet}

<div role="status" class="said" bind:this={box}>
  {#if view.gone}<p>{view.on ? "This page was deleted. Download it to keep what you see." : "This page was deleted."}</p>
  {:else if view.told}<p><span>A newer version is here.</span><button type="button" class="btn" onclick={() => show(view.newest!.n)}>Show</button></p>
  {:else if beside && view.was}<p><span>Updated to version {view.shown!.n}.</span><button type="button" class="btn" onclick={() => show(view.was)}>See version {view.was}</button></p>
  {:else if beside && view.shown!.n < view.newest!.n && !view.old}<p><span>This is version {view.shown!.n}. The newest is {view.newest!.n}.</span><button type="button" class="btn" onclick={() => show(view.newest!.n)}>Show the newest</button></p>{/if}
</div>
<div class="body">
  {#if view.old}<p role="alert">This version is gone: only the last 10 are kept. {#if !view.gone}<button type="button" class="link" onclick={() => show(view.newest!.n)}>Show the newest</button>{/if}</p>
  {:else if view.bad}<p role="alert">{view.bad}. {#if !view.gone}<button type="button" class="link" onclick={view.retry}>Try again</button>{/if}</p>
  {:else if !view.on}<div class="skeleton" role="status" aria-label="Opening page"></div>
  {:else}{#key view.on}<HtmlFrame content={view.on.text} bind:running={view.running} />{/key}<!-- a new frame for each version: a new text in the same one is a step for the phone's Back -->{/if}
</div>

<style>
  .said p { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; min-height: 48px; margin: 0; padding: 8px 8px 8px 14px; border-radius: var(--r-md); background: var(--bg-sunken); font-size: var(--t-sm); } .said span { flex: 1 1 14ch; }
  .body { display: flex; min-height: 0; } .body > p { margin: 0; padding: 4px; } .body .skeleton { flex: 1; height: 100%; max-width: none; margin: 0; }
  @media (pointer: coarse) { .link { min-height: var(--tap); } }
</style>
