<script lang="ts">
  // Developer B: the tasks dashboard (stats, timeline per Bot, detail). Data: store.board, refreshed on task updates.
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
</script>

<main class="main view" id="main">
  <header class="view-head">
    <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back" /></button>
    <div><h1>Tasks</h1><p class="view-sub">{store.running} running</p></div>
  </header>
  <div class="view-body">
    {#if store.boardFailed}<p class="placeholder">Couldn't load tasks.</p>
    {:else if !store.board}<p class="placeholder">Loading…</p>
    {:else}<p class="placeholder">{store.board.length} tasks in the last 24 hours.</p>{/if}
  </div>
</main>
