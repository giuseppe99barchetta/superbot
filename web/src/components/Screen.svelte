<script lang="ts">
  // Developer B: the Bot's live screen, streamed by voxl. View only until Take over: a shield takes the clicks.
  import { onMount } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
  import { focusBack, move } from "../lib/motion.ts";
  let taken = $state(false);
  let frame = $state<HTMLIFrameElement>();
  let closeBtn: HTMLButtonElement;
  $effect(() => { void store.screen.url; taken = false; }); // a new stream starts view only
  onMount(() => { const back = focusBack(".chat-head [aria-pressed]"); closeBtn?.focus({ preventScroll: true }); return back; });
  function take() {
    taken = !taken;
    if (taken) frame?.focus();
  }
  const name = $derived(store.active?.name ?? "Bot");
  const onkey = (e: KeyboardEvent) => { if (e.key === "Escape" && !taken && !document.querySelector("dialog[open]")) move("panel", store.closePanel); };
</script>

<svelte:window onkeydown={onkey} />
<aside class="panel screen" aria-label="{name}'s screen">
  <header class="panel-top screen-top">
    <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => move("panel", store.closePanel)}><Icon name="back" /></button>
    <h2>{name}'s screen</h2>
    {#if store.screen.url}
      <button type="button" class="btn-ghost sm take" aria-pressed={taken} onclick={take}>{taken ? "Give back" : "Take over"}</button>
    {/if}
    <button type="button" class="btn-icon" aria-label="Close screen" title="Close" bind:this={closeBtn} onclick={() => move("panel", store.closePanel)}><Icon name="close" /></button>
  </header>
  <div class="screen-view" data-taken={taken}>
    {#if store.screen.error}
      <p class="screen-msg" role="status"><Icon name="off" /><span>{store.screen.error}</span><button type="button" class="btn-ghost sm" onclick={() => store.loadScreen()}><Icon name="retry" /><span>Try again</span></button></p>
    {:else if store.screen.url}
      <iframe bind:this={frame} title="{name}'s screen" src={store.screen.url} allow="clipboard-read; clipboard-write"></iframe>
      {#if !taken}<button type="button" class="screen-shield" onclick={take} title="Take over to use this screen"><span><Icon name="monitor" />View only. Take over to use it.</span></button>{/if}
    {:else}
      <p class="screen-msg" role="status"><span class="spin" aria-hidden="true"></span><span>Waking up the computer…</span></p>
    {/if}
  </div>
  <p class="fine screen-note">{taken ? "You're in control. The Bot sees what you do." : "Watching. The Bot keeps working."}</p>
</aside>
