<script lang="ts">
  // An HTML file. It opens still; "Run scripts" runs it apart from the app and off the network (ADR 0041), for this time only. Nothing here listens to it.
  import { canRunHtml, hasScripts, staticHtml } from "../lib/workspace.ts";
  let { content, running = $bindable(false) }: { content: string; running?: boolean } = $props();
  const scripts = $derived(hasScripts(content)); // none: nothing to run, nothing to say
  $effect.pre(() => { void content; running = false; }); // another file, or an edit: not what was agreed to
</script>

<div class="html">
  {#if running}<iframe sandbox="allow-scripts" title="HTML preview, scripts on" src="/frame.html" onload={(e) => (e.currentTarget as HTMLIFrameElement).contentWindow?.postMessage(content, "*")}></iframe>
  {:else}<iframe sandbox="" title="Static HTML preview" srcdoc={staticHtml(content)}></iframe>{/if}
  {#if scripts && canRunHtml()}<div class="run"><button type="button" class="btn" onclick={() => running = !running}>{running ? "Stop" : "Run scripts"}</button><small>Runs apart from SuperBot, with no network. It can't see your chats or your login.</small></div>
  {:else if scripts}<small>Its scripts stay off here. To run them, open SuperBot in Chrome on a computer.</small>{/if}
</div>

<style>
  .html { position: relative; display: flex; flex-direction: column; gap: 8px; width: 100%; height: 100%; }
  iframe { flex: 1; min-height: 0; width: 100%; border: 0; border-radius: var(--r-md); background: white; outline: 1px solid var(--line); outline-offset: -1px; }
  .run { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
  .run .btn { flex: none; } .run small { flex: 1 1 24ch; }
  /* A touch inside the frame never reaches the app: with the margin beside it, this strip is where the iPhone app's swipe back starts (EDGE in lib/nav.ts). */
  @media (max-width: 720px) { .html::before { content: ""; position: absolute; z-index: 1; inset: 0 auto 0 0; width: 12px; } .run { position: relative; z-index: 2; } }
  small { color: var(--fg-dim); font-size: var(--t-sm); }
</style>
