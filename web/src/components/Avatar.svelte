<script lang="ts">
  // Developer A: the robot (avatar C "Vivo", see mockup-ui/app.js `av`). Skeleton: a colored disc with the dot.
  import { botState } from "../lib/store.svelte.ts";
  import type { Bot } from "../lib/types.ts";
  let { bot, size = 44 }: { bot: Bot; size?: number } = $props();
  const st = $derived(botState(bot));
  const LABEL = { "": "", work: "working", wait: "needs you", err: "failed" };
</script>

<span class="av" data-st={st || "idle"} style:--s="{size}px" role="img" aria-label="{bot.name}{LABEL[st] ? `, ${LABEL[st]}` : ''}">
  <svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="26" r="17" fill={bot.color} /></svg>
  {#if st}<span class="av-dot">{st === "wait" ? "!" : st === "err" ? "×" : ""}</span>{/if}
</span>
