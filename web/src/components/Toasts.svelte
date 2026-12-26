<script lang="ts">
  // Developer A: messages that stay until closed (MWG persistent-toast-notifications), in one live region.
  import { store } from "../lib/store.svelte.ts";
  import { flip } from "svelte/animate";
  import { fly } from "svelte/transition";
  import { calm } from "../lib/motion.ts";
  import Icon from "./Icon.svelte";

  let home: HTMLDivElement, region: HTMLDivElement;
  // A modal dialog makes the rest of the page inert and covers it, and so does full screen (the Office): the same live region moves into the one on top,
  // as a popover so no dialog clips it (MWG persistent-top-layer-ui), and comes home when the last one closes.
  $effect(() => {
    const shown = [...document.querySelectorAll("dialog[open]")]; // in the order they opened
    const place = (raise: boolean) => {
      const top = shown.filter((d) => d.isConnected && d.matches(":modal")).at(-1), over = top ?? document.fullscreenElement, to = over ?? home;
      if (!raise && region.parentNode === to) return;
      // moveBefore keeps the node's state; it needs both ends in the page, and Safari has none yet
      if (region.isConnected && "moveBefore" in to) (to as Element & { moveBefore(n: Node, c: null): void }).moveBefore(region, null);
      else to.append(region);
      if (region.matches("[popover]:popover-open")) region.hidePopover(); // shown again, it goes above the newest dialog
      region.popover = over ? "manual" : null;
      if (over) region.showPopover();
    };
    const seen = new MutationObserver((changes) => {
      let raise = false;
      for (const { type, target } of changes) {
        if (type !== "attributes" || !(target instanceof HTMLDialogElement)) continue;
        const i = shown.indexOf(target);
        if (i >= 0) shown.splice(i, 1);
        if (target.open) shown.push(target);
        raise = true;
      }
      place(raise);
    });
    seen.observe(document.body, { subtree: true, childList: true, attributeFilter: ["open"] });
    place(true);
    const full = () => place(true);
    document.addEventListener("fullscreenchange", full);
    return () => { seen.disconnect(); document.removeEventListener("fullscreenchange", full); };
  });
</script>

<div class="toast-home" bind:this={home}>
<div class="toasts" role="region" aria-label="Notifications" aria-live="polite" bind:this={region}>
  {#each store.toasts as t (t.id)}
    <div class="toast" role="status" animate:flip={{ duration: calm() ? 0 : 200 }} out:fly={{ x: 16, duration: calm() ? 0 : 140 }}><Icon name="info" /><span>{t.text}</span>{#if t.action}{@const a = t.action}{@const wait = a.wait?.()}<button type="button" class="btn-ghost sm" disabled={!!wait} onclick={() => { store.dismiss(t.id); a.run(); }}>{wait || a.label}</button>{/if}<button type="button" class="btn-icon sm" aria-label="Close message" onclick={() => store.dismiss(t.id)}><Icon name="close" /></button></div>
  {/each}
</div>
</div>

<style>
  .toasts { position: fixed; right: 20px; top: 76px; z-index: 20; display: grid; justify-items: end; gap: 8px; pointer-events: none; }
  .toast-home { display: contents; }
  /* Over a dialog: clear of its buttons. PC: bottom right. Phone: under the header, so Back and Close stay free. */
  .toasts:popover-open { inset: auto 20px 20px auto; margin: 0; border: 0; padding: 0; background: none; color: inherit; overflow: visible; }
  .toasts .toast { position: static; pointer-events: auto; }
  .toast > :global(.ic:first-child) { width: 18px; height: 18px; color: var(--fg-dim); margin-left: 2px; }
  .toast > .btn-ghost:disabled { opacity: 1; /* it says what to wait for */ background: none; text-align: left; overflow-wrap: anywhere; }
  @media (max-width: 720px) { .toasts, .toasts:popover-open { left: 12px; right: 12px; top: auto; bottom: calc(var(--dock-h, 96px) + 8px); width: auto; } .toasts:popover-open { top: calc(env(safe-area-inset-top) + 64px); bottom: auto; } .toasts .toast { max-width: none; width: 100%; }
    /* No bar at the bottom of Workspace and of the side panel: down to the edge, clear of what is being written. */
    :global(.app:is([data-view="main"]:has(> .workspace), [data-view="panel"])) ~ .toast-home { --dock-h: env(safe-area-inset-bottom, 0px); } }
</style>
