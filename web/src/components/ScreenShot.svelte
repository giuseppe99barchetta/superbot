<script lang="ts">
  // A Bot's screen as it was at most 15 seconds ago, and the way to the live one. Looking never turns a screen on: only the button does.
  import { store } from "../lib/store.svelte.ts";
  import { move } from "../lib/motion.ts";
  import type { Bot } from "../lib/types.ts";
  import Icon from "./Icon.svelte";

  let { bot }: { bot: Bot } = $props();
  let version = $state(Date.now()), seen = $state(false);
  $effect(() => { const timer = setInterval(() => { if (!document.hidden) version = Date.now(); }, 15_000); return () => clearInterval(timer); });
  $effect(() => { void bot.id; seen = false; });
</script>

<div class="scr-wrap">
  <img class="scr" class:off={!seen} src="/api/bots/{encodeURIComponent(bot.id)}/screen/preview?v={version}" alt="{bot.name}'s screen" onload={() => (seen = true)} onerror={() => (seen = false)} />
  {#if !seen}<p class="scr-off"><Icon name="monitor" /><span>Screen is off</span></p>{/if}
  <button type="button" class="btn" onclick={() => move("view", () => { store.openChat(bot.id); store.openScreen(); })}><Icon name="full" /><span>{seen ? "Watch live" : "Open screen"}</span></button>
</div>
