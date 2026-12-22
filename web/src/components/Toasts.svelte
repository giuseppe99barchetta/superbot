<script lang="ts">
  // Developer A: messages that stay until closed (MWG persistent-toast-notifications), in one live region.
  import { store } from "../lib/store.svelte.ts";
  import { flip } from "svelte/animate";
  import { fly } from "svelte/transition";
  import { calm } from "../lib/motion.ts";
  import Icon from "./Icon.svelte";
</script>

<div class="toasts" role="region" aria-label="Notifications" aria-live="polite">
  {#each store.toasts as t (t.id)}
    <div class="toast" role="status" animate:flip={{ duration: calm() ? 0 : 200 }} out:fly={{ x: 16, duration: calm() ? 0 : 140 }}><Icon name="info" /><span>{t.text}</span>{#if t.action}{@const a = t.action}{@const wait = a.wait?.()}<button type="button" class="btn-ghost sm" disabled={!!wait} onclick={() => { store.dismiss(t.id); a.run(); }}>{wait || a.label}</button>{/if}<button type="button" class="btn-icon sm" aria-label="Close message" onclick={() => store.dismiss(t.id)}><Icon name="close" /></button></div>
  {/each}
</div>

<style>
  .toasts { position: fixed; right: 20px; top: 76px; z-index: 20; display: grid; justify-items: end; gap: 8px; pointer-events: none; }
  .toasts .toast { position: static; pointer-events: auto; }
  .toast > :global(.ic:first-child) { width: 18px; height: 18px; color: var(--fg-dim); margin-left: 2px; }
  .toast > .btn-ghost:disabled { background: none; text-align: left; overflow-wrap: anywhere; }
  @media (max-width: 720px) { .toasts { left: 12px; right: 12px; top: auto; bottom: calc(var(--dock-h, 96px) + 8px); } .toasts .toast { max-width: none; width: 100%; } }
</style>
