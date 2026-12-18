<script lang="ts">
  // Developer A: toasts with avatar and action (mockup .toast). Skeleton: text and close, in one live region.
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
</script>

<div class="toasts" role="region" aria-label="Notifications" aria-live="polite">
  {#each store.toasts as t (t.id)}
    <div class="toast"><span>{t.text}</span><button type="button" class="btn-icon sm" aria-label="Close message" onclick={() => store.dismiss(t.id)}><Icon name="close" /></button></div>
  {/each}
</div>
