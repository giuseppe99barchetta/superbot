<script lang="ts">
  // An HTML file. It opens still; "Run scripts" runs it apart from the app and off the network (ADR 0041), for this time only. Nothing here listens to it.
  // A live page (ADR 0043) starts by itself in public/live.html, where only our script runs: that one says how it goes, with one word at a time.
  import { tick } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { canRunHtml, hasScripts, isLive, staticHtml } from "../lib/workspace.ts";
  let { content, running = $bindable(false) }: { content: string; /** Its scripts run, or it was used: another version doesn't take its place. */ running?: boolean } = $props();
  const live = $derived(isLive(content)), scripts = $derived(!live && hasScripts(content)); // none: nothing to run, nothing to say
  let how = $state(""), frame = $state<HTMLIFrameElement>(), ready = $state.raw<Window | null>(null), turn = $state(0);
  const on = $derived(live && store.livePages && how !== "off");
  $effect.pre(() => { void content; running = false; how = ""; }); // another file, or an edit: not what was agreed to
  $effect(() => { if (on) ready?.postMessage(content, "*"); });
  $effect(() => { if (on) return () => { ready = null; }; });
  // No word from it: the frame didn't come, or this browser can't.
  $effect(() => { if (!on || how) return; const t = setTimeout(() => (how = "off"), ready ? 3000 : 10_000); return () => clearTimeout(t); });
  function heard(e: MessageEvent) {
    if (!ready || e.source !== ready) return;
    if (e.data === "used") running = true;
    else if (["live", "off", "broken", "stopped"].includes(e.data)) how = e.data;
  }
  async function again() { ready = null; how = ""; running = false; turn++; await tick(); frame?.focus(); }
</script>

<svelte:window onmessage={heard} />
<div class="html">
  {#if on}{#key turn}<iframe bind:this={frame} sandbox="allow-scripts" title="Live page" src="/live.html" onload={(e) => (ready = (e.currentTarget as HTMLIFrameElement).contentWindow)}></iframe>{/key}
  {:else if running && !live}<iframe sandbox="allow-scripts" title="HTML preview, scripts on" src="/frame.html" onload={(e) => (e.currentTarget as HTMLIFrameElement).contentWindow?.postMessage(content, "*")}></iframe>
  {:else}<iframe sandbox="" title="Static HTML preview" srcdoc={staticHtml(content)}></iframe>{/if}
  {#if scripts && canRunHtml()}<div class="run"><button type="button" class="btn" onclick={() => running = !running}>{running ? "Stop" : "Run scripts"}</button><small>Runs apart from SuperBot, with no network. It can't see your chats or your login.</small></div>
  {:else if scripts}<small>Its scripts stay off here. To run them, open SuperBot in Chrome on a computer.</small>{/if}
  {#if live}<div role="status" class="run">
    {#if !on || how === "broken"}<small>Its controls don't work here. Everything else is shown.</small>
    {:else if how === "stopped"}<small>This page stopped answering.</small><button type="button" class="btn" onclick={again}>Start again</button>{/if}
  </div>{/if}
</div>

<style>
  .html { position: relative; display: flex; flex-direction: column; gap: 8px; width: 100%; height: 100%; }
  iframe { flex: 1; min-height: 0; width: 100%; border: 0; border-radius: var(--r-md); background: white; outline: 1px solid var(--line); outline-offset: -1px; }
  .run { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
  .run:empty { display: none; }
  .run .btn { flex: none; } .run small { flex: 1 1 24ch; }
  /* A touch inside the frame never reaches the app: with the margin beside it, this strip is where the iPhone app's swipe back starts (EDGE in lib/nav.ts). */
  @media (max-width: 720px) { .html::before { content: ""; position: absolute; z-index: 1; inset: 0 auto 0 0; width: 12px; } .run { position: relative; z-index: 2; } }
  small { color: var(--fg-dim); font-size: var(--t-sm); }
</style>
