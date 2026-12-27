<script lang="ts">
  import { store } from "../lib/store.svelte.ts";
  const sizes = { side: [260,288,420], panel: [300,380,600], page: [420,0,4000] }; // page: 0 is a share of the window (.page-panel), and what fits is its CSS's
  type Edge = keyof typeof sizes;
  function saved(edge: Edge) {
    try { return Number(localStorage.getItem(edge+"Width")) || sizes[edge][1]; }
    catch { return sizes[edge][1]; }
  }
  let widths = $state({side:saved("side"), panel:saved("panel"), page:saved("page")});
  function resize(edge: Edge, width: number) {
    widths[edge] = width && Math.max(sizes[edge][0], Math.min(sizes[edge][2], width));
    try { localStorage.setItem(edge+"Width", String(widths[edge])); } catch {}
  }
  $effect(() => {
    const root = document.documentElement;
    root.dataset.accent = store.accent;
    root.style.setProperty("--side-w", widths.side+"px");
    root.style.setProperty("--panel-w", widths.panel+"px");
    if (widths.page) root.style.setProperty("--page-w", widths.page+"px"); else root.style.removeProperty("--page-w");
  });
</script>

{#each ["side","panel","page"] as key}
  {@const edge = key as Edge}
  {#if !store.phone && (edge === "side" ? !store.collapsed : edge === "panel" ? store.panel === "details" : store.panel === "page" && !store.pageOver)}
    <button class="resize {edge}-grip" aria-label="Resize {{side:'sidebar',panel:'details',page:'page'}[edge]}" title="Drag to resize · Double-click to reset"
      onpointerdown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onpointermove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(edge, edge === "side" ? e.clientX : innerWidth-e.clientX); }}
      ondblclick={() => resize(edge,sizes[edge][1])}
      onkeydown={e => {
        if (e.key === "Home") resize(edge,sizes[edge][1]);
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          resize(edge,(edge === "page" ? document.querySelector<HTMLElement>(".page-panel")!.offsetWidth : widths[edge])+(e.key === "ArrowLeft" ? -12 : 12)*(edge === "side" ? 1 : -1));
        }
      }}></button>
  {/if}
{/each}
<style>
  :global(.app) { position: relative; }
  .resize { position:absolute; inset-block:0; z-index:6; width:8px; cursor:col-resize; touch-action:none; }
  .side-grip { left:calc(var(--side-w-effective) - 4px); }
  .panel-grip { right:calc(min(var(--panel-w),38vw) - 4px); }
  :global(.app:has(> .page-grip:active) iframe) { pointer-events:none; } /* while it is dragged the pointer passes over the page, a frame that would keep it */
  .page-grip { right:calc(var(--page-now) - 4px); }
  .resize:hover::after, .resize:active::after { content:""; position:absolute; inset:0 3px; background:var(--fg-faint); }
  @media (max-width: 1050px) { .resize { display:none; } }
</style>
