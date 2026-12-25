<script lang="ts">
  // The way to what a task changed (ADR 0031), from where that task isn't on show: an approval, a review, the Office. git is only asked once the window opens.
  import { store } from "../lib/store.svelte.ts";
  import type { Task } from "../lib/types.ts";
  import Icon from "./Icon.svelte";

  let { t, ready = () => true }: { t: Task; /** False right after it came up: a tap was meant for something else. */ ready?: () => boolean } = $props();
  const uid = $props.id();
  function open(e: MouseEvent & { currentTarget: HTMLElement }) {
    if (!ready()) return;
    e.currentTarget.focus({ preventScroll: true }); // Safari doesn't on a click, and the window gives the focus back to what had it
    store.changesOf = t;
  }
</script>

<!-- A task with no title: its text is a prompt, and stays out. -->
<div class="see">
  <button type="button" class="btn" aria-haspopup="dialog" aria-describedby="{uid}-w" onclick={open}><Icon name="branch" /><span>See the changes of #{t.id}</span></button>
  <p id="{uid}-w" aria-live="polite">{[t.title, store.bot(t.bot)?.name ?? t.botName ?? "Deleted Bot", !t.finishedAt && "at work"].filter(Boolean).join(", ")}</p>
</div>

<style>
  .see { display: grid; gap: 4px; justify-items: start; min-width: 0; }
  p { margin: 0; font-size: var(--t-sm); color: var(--fg-dim); overflow-wrap: anywhere; }
  @media (pointer: coarse) { .btn { min-height: var(--tap); } }
</style>
