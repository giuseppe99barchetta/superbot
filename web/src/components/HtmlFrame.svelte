<script lang="ts">
  // An HTML file. It opens still; "Run scripts" runs it apart from the app and off the network (ADR 0041), for this time only. Nothing here listens to it.
  import { canRunHtml, staticHtml } from "../lib/workspace.ts";
  let { content }: { content: string } = $props();
  let running = $state(false);
  $effect.pre(() => { void content; running = false; }); // another file, or an edit: not what was agreed to
</script>

<div class="html">
  {#if running}<iframe sandbox="allow-scripts" title="HTML preview, scripts on" src="/frame.html" onload={(e) => (e.currentTarget as HTMLIFrameElement).contentWindow?.postMessage(content, "*")}></iframe>
  {:else}<iframe sandbox="" title="Static HTML preview" srcdoc={staticHtml(content)}></iframe>{/if}
  {#if canRunHtml()}<div class="run"><button type="button" class="btn" onclick={() => running = !running}>{running ? "Stop" : "Run scripts"}</button><small>Runs apart from SuperBot, with no network. It can't see your chats or your login.</small></div>{/if}
</div>

<style>
  .html { display: flex; flex-direction: column; gap: 8px; width: 100%; height: 100%; }
  iframe { flex: 1; min-height: 0; width: 100%; border: 0; border-radius: var(--r-md); background: white; }
  .run { display: flex; align-items: center; gap: 10px; }
  .run .btn { flex: none; }
  small { color: var(--fg-dim); font-size: var(--t-sm); }
</style>
