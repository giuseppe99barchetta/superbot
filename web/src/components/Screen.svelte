<script lang="ts">
  // Developer B: the Bot's live screen, streamed by voxl. View only until Take over: a shield takes the clicks.
  import { onMount } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
  import { focusBack, move } from "../lib/motion.ts";
  let taken = $state(false);
  let frame = $state<HTMLIFrameElement>();
  let closeBtn: HTMLButtonElement;
  let wide = $state(false);
  let view = $state<HTMLDivElement>();
  const canFull = typeof document !== "undefined" && !!document.fullscreenEnabled;
  $effect(() => { void store.screen.url; taken = false; }); // a new stream starts view only
  onMount(() => { const back = focusBack(".chat-head [aria-pressed]"); closeBtn?.focus({ preventScroll: true }); return back; });
  function take() {
    taken = !taken;
    if (taken) frame?.focus();
  }
  const full = () => (document.fullscreenElement ? document.exitFullscreen() : view?.requestFullscreen());
  const name = $derived(store.active?.name ?? "Bot");
  const onkey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !taken && !document.querySelector("dialog[open]")) move("panel", store.closePanel); };
</script>

<svelte:window onkeydown={onkey} />
<aside class="panel screen" data-wide={wide} aria-label="{name}'s screen">
  <header class="panel-top screen-top">
    <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => move("panel", store.closePanel)}><Icon name="back" /></button>
    <h2>{name}'s screen</h2>
    {#if store.screen.url}
      <button type="button" class="btn-icon only-desk" aria-pressed={wide} aria-label="Wider panel" title="Wider panel" onclick={() => (wide = !wide)}><Icon name="expand" /></button>
      {#if canFull}<button type="button" class="btn-icon" aria-label="Full screen" title="Full screen" onclick={full}><Icon name="full" /></button>{/if}
    {/if}
    <button type="button" class="btn-icon" aria-label="Close screen" title="Close" bind:this={closeBtn} onclick={() => move("panel", store.closePanel)}><Icon name="close" /></button>
  </header>
  {#if store.screen.url}
    <div class="screen-state" role="status" data-taken={taken}>
      <span class="pill" data-st={taken ? "you" : "run"}><i aria-hidden="true"></i>{taken ? "You're in control" : "Bot is working"}</span>
      <span class="fine">{taken ? "The Bot sees what you do." : "View only. The Bot keeps going."}</span>
      <button type="button" class={taken ? "btn-ghost take" : "btn take-primary"} aria-pressed={taken} onclick={take}>{taken ? "Give back" : "Take over"}</button>
    </div>
  {/if}
  <div class="screen-view" data-taken={taken} bind:this={view}>
    {#if store.screen.error}
      <p class="screen-msg" role="status"><Icon name="off" /><span>{store.screen.error}</span><button type="button" class="btn-ghost sm" onclick={() => store.loadScreen()}><Icon name="retry" /><span>Try again</span></button></p>
    {:else if store.screen.url}
      <iframe bind:this={frame} title="{name}'s screen" src={store.screen.url} allow="clipboard-read; clipboard-write"></iframe>
      {#if !taken}<button type="button" class="screen-shield" onclick={take} title="Take over to use this screen"><span><Icon name="monitor" />View only. Take over to use it.</span></button>{/if}
    {:else}
      <p class="screen-msg" role="status"><span class="spin" aria-hidden="true"></span><span>Waking up the computer…</span></p>
    {/if}
  </div>
</aside>
