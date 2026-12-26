<script lang="ts">
  // What you can do to a run at work, on the Bridge and in the Office: a note to it, and Stop. A turn in a meeting (its id is negative) is the meeting's: that window has its own.
  import { store } from "../lib/store.svelte.ts";
  import type { Job } from "../lib/bridge.ts";
  import type { Bot } from "../lib/types.ts";
  import Icon from "./Icon.svelte";
  import Notes from "./Notes.svelte";

  let { j, bot, title, hold }: { j: Job; bot: Bot; title: string; /** The buttons just moved: a tap meant for what was there before stops nothing. */ hold: boolean } = $props();
  const run = $derived(j.run ?? bot.run), side = $derived(j.task === null ? bot.aside?.find((x) => x.run === run) : undefined);
  const key = $derived(j.task === null && run === bot.run ? `chat-${bot.id}` : `${run}`), task = $derived(store.board?.find((t) => t.id === j.task));
</script>

{#if run && run < 0}<div class="row-btns"><button type="button" class="btn" onclick={() => store.openMeeting(-run)}>Open the meeting</button></div>
{:else}
{#if run}{#key run}<Notes {run} {bot} chat={j.task === null} running steers={(j.task === null ? bot.steers : task?.steers) ?? false} nested={task?.nested} thread={j.thread} />{/key}{/if}
<div class="row-btns"><button type="button" class="btn danger-quiet" aria-disabled={hold || store.stops[key] === true} data-busy={store.stops[key] === true} disabled={!store.online || store.stale} onclick={() => { if (!hold) store.stopRun(key); }}><Icon name="stop" /><span>{store.stops[key] === true ? "Stopping…" : "Stop"}</span><span class="sr-only">: {side?.title || title}</span></button></div>
{#if typeof store.stops[key] === "string"}<p class="dim" role="alert">Couldn't stop it: {store.stops[key]}</p>{/if}
{/if}
