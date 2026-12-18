<script lang="ts">
  // Developer B: "Needs you": every waiting card (store.cards, soonest to expire first), answered with store.answer.
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
</script>

<main class="main view" id="main">
  <header class="view-head">
    <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back" /></button>
    <div><h1>Needs you</h1><p class="view-sub">{store.cards.length} waiting</p></div>
  </header>
  <div class="view-body inbox-list">
    {#each store.cards as c (c.id)}<p>{store.bot(c.botId)?.name}: {c.title}</p>{:else}<p class="placeholder">Nothing waits for you.</p>{/each}
  </div>
</main>
