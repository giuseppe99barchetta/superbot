<script lang="ts">
  // What night work does now, with Stop: on the Bridge and at the top of its settings. Its reason changes with the clock, so it's read again every minute.
  import type { Snippet } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { nightLine } from "../lib/night.ts";
  import Icon from "./Icon.svelte";

  let { active = true, stopped, children }: { active?: boolean; /** Its Stop is gone: put the focus somewhere. */ stopped: () => void; children?: Snippet } = $props();
  let busy = $state(false);
  $effect(() => {
    if (!active) return;
    store.loadNight();
    const timer = setInterval(() => { if (document.visibilityState === "visible") store.loadNight(); }, 60_000);
    return () => clearInterval(timer);
  });
  const now = $derived(store.night?.now), on = $derived(!!now && now.state !== "off");
  async function stop() {
    busy = true;
    try { if (await store.stopNight()) stopped(); } finally { busy = false; }
  }
</script>

{#if now && (on || children)}
  <div class="notice nl" class:off={!on} class:br-paused={!children}>
    <Icon name="clock" /><span class="nl-t"><span role="status"><b>Night work</b> · {nightLine(now)}</span>{@render children?.()}</span>
    {#if on}<span class="nl-do"><button type="button" class="btn" aria-label="Stop night work" disabled={busy} onclick={stop}><Icon name="stop" />Stop</button>
      {#if !children}<button type="button" class="btn-ghost" aria-label="Open night work" onclick={() => store.openSettings("night")}>Open</button>{/if}</span>{/if}
  </div>
{/if}

<style>
  .nl { flex-wrap: wrap; } .nl.off { background: var(--bg-sunken); } .nl.off :global(.ic) { color: var(--fg-dim); }
  .nl > :global(.ic) { flex: none; }
  .nl-t { flex: 1 1 120px; min-width: 0; overflow-wrap: anywhere; }
  .nl-do { display: flex; gap: 4px; margin-left: auto; }
</style>
