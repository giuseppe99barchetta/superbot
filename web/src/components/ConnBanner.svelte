<script lang="ts">
  // Developer A: connection lost. Shows only once something was loaded; before that the chat says why.
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
  const at = $derived(store.syncedAt ? new Date(store.syncedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
</script>

{#if store.bots.length && (!store.online || store.stale)}
  <div class="conn" role="status">
    <Icon name="off" /><span><b>{store.online ? "Couldn't refresh." : "Connection lost."}</b> Showing what we had at {at}. Reconnecting…</span>
    <button type="button" class="btn-ghost sm" onclick={() => store.retry()}>Retry now</button>
  </div>
{/if}
