<script lang="ts">
  // Developer B: the Bot panel (hero, Activity / Memory / Settings, tasks via groupTasks, routines, usage).
  import { store } from "../lib/store.svelte.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";
  const b = $derived(store.bot(store.details.bot));
</script>

{#if b}
  <aside class="panel" aria-label="{b.name} details">
    <header class="panel-top">
      <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => store.closePanel()}><Icon name="back" /></button>
      <span class="grow"></span>
      <button type="button" class="btn-icon" aria-label="Close details" onclick={() => store.closePanel()}><Icon name="close" /></button>
    </header>
    <div class="hero"><Avatar bot={b} size={88} /><h2>{b.name}</h2></div>
  </aside>
{/if}
