<script lang="ts">
  import { onMount } from "svelte";
  import { wantsTitleBar, appWindow, titleBarReady, maxLabel } from "../lib/desktop.ts";
  let ready = $state(false);
  let maxed = $state(false);
  onMount(() => {
    if (!wantsTitleBar()) return;
    const sync = () => appWindow().isMaximized().then((m) => (maxed = m)).catch(() => {});
    // Bar only after the shell has removed the native one; on any failure the native bar stays.
    titleBarReady().then(() => { ready = true; document.documentElement.classList.add("has-titlebar"); sync(); }).catch(() => {});
    addEventListener("resize", sync);
    return () => removeEventListener("resize", sync);
  });
  const act = (f: "minimize" | "toggleMaximize" | "close") => () => { appWindow()[f]().catch(() => {}); };
</script>

{#if ready}
<header class="titlebar" data-titlebar>
  <span class="mark" aria-hidden="true"></span>
  <div class="drag" data-tauri-drag-region><span data-tauri-drag-region>SuperBot</span></div>
  <button class="wc" type="button" title="Minimize" aria-label="Minimize" onclick={act("minimize")}>
    <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M0 5.5h10" /></svg>
  </button>
  <button class="wc" type="button" title={maxLabel(maxed)} aria-label={maxLabel(maxed)} onclick={act("toggleMaximize")}>
    {#if maxed}<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z" /></svg>
    {:else}<svg viewBox="0 0 10 10" aria-hidden="true"><rect x=".5" y=".5" width="9" height="9" /></svg>{/if}
  </button>
  <button class="wc close" type="button" title="Close" aria-label="Close" onclick={act("close")}>
    <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M0 0l10 10M10 0L0 10" /></svg>
  </button>
</header>
{/if}
