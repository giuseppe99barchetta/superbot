<script lang="ts">
  // Developer B: the Bot's live screen (view only until Take over; see the old app.js).
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
</script>

<aside class="panel" aria-label="{store.active?.name ?? 'Bot'}'s screen">
  <header class="panel-top">
    <span class="grow"></span>
    <button type="button" class="btn-icon" aria-label="Close screen" onclick={() => store.closePanel()}><Icon name="close" /></button>
  </header>
  {#if store.screen.error}<p class="placeholder">{store.screen.error}</p>
  {:else if store.screen.url}<iframe title="Bot screen" src={store.screen.url}></iframe>{/if}
</aside>
