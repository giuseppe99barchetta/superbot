<script lang="ts">
  // Hidden layout diagnostics: big text on an opaque card in a corner, so a screenshot is readable. Local only.
  import { debug, snapshot } from "../lib/debug.svelte.ts";
  import { store } from "../lib/store.svelte.ts";
  import { navlog } from "../lib/navlog.ts";
  let text = $state("");
  let log = $state("");
  let low = $state(false);
  $effect(() => {
    if (!debug.on) return;
    navlog.start();
    // right after a Back the layout reads wait: they would add work to the swipe the log is measuring
    const tick = () => { log = navlog.text(); if (!navlog.busy()) text = snapshot(); };
    tick();
    const t = setInterval(tick, 400), vv = window.visualViewport;
    for (const e of ["resize", "scroll"]) vv?.addEventListener(e, tick);
    addEventListener("resize", tick);
    return () => { clearInterval(t); for (const e of ["resize", "scroll"]) vv?.removeEventListener(e, tick); removeEventListener("resize", tick); navlog.stop(); };
  });
  async function copy(what: string) {
    try { await navigator.clipboard.writeText(what); store.toast("Copied."); } catch { store.toast("Couldn't copy. Take a screenshot instead."); }
  }
</script>

{#if debug.on}
  <aside class="dbg" class:low aria-label="Layout diagnostics">
    <pre>{text}</pre>
    <pre class="nav" tabindex="0" aria-label="Navigation log">{log || "Navigation log: go Back to fill it"}</pre>
    <div><button type="button" onclick={() => copy(text)}>Copy</button><button type="button" onclick={() => copy(navlog.text())}>Copy log</button><button type="button" onclick={() => (low = !low)}>Move</button><button type="button" onclick={() => (debug.on = false)}>Close</button></div>
  </aside>
{/if}

<style>
  .dbg { position: fixed; z-index: 2147483647; top: 4px; right: 4px; width: min(calc(100% - 8px), 420px); padding: 8px; border-radius: 8px; background: #000; color: #fff;
    border: 2px solid #ff0; font: 600 13px/1.35 ui-monospace, monospace; }
  .dbg.low { top: auto; bottom: 4px; }
  .dbg pre { margin: 0 0 8px; padding: 0; background: none; color: #fff; border: 0 !important; border-radius: 0; box-shadow: none; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
  .dbg pre.nav { max-height: 30vh; overflow: auto; font-size: 11px; white-space: pre; }
  div { display: flex; gap: 8px; }
  button { flex: 1; min-height: 44px; border-radius: 6px; background: #fff; color: #000; font-weight: 700; font-size: 15px; }
</style>
