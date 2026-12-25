<script lang="ts">
  // What you see while you speak: it takes the place of the field, then says why nothing came or to read what did. Its button is Voice.svelte.
  import { store } from "../lib/store.svelte.ts";
  import { keyOf, MAX_S } from "../lib/voice.svelte.ts";
  import Icon from "./Icon.svelte";

  let { bot, run, off = false }: { bot: string; run?: number; /** Nothing can go to the server now. */ off?: boolean } = $props();
  const talk = store.talk, key = $derived(keyOf({ bot, run }));
  const t = $derived(talk.at(key)), phase = $derived(t?.phase), on = $derived(talk.active(key));
  const fresh = $derived(talk.fresh(key, run === undefined ? store.draftOf(bot) : store.noteDrafts[run]?.text ?? ""));
  let box = $state<HTMLElement>(), done = $state<HTMLButtonElement>();
  $effect(() => talk.show(key));
  // From the keyboard Enter ends it, and Esc works from anywhere in here. While there is nothing to end the focus is on no button: a second Enter must not cancel.
  let was: string | undefined;
  $effect(() => {
    const at = document.activeElement;
    if (on && phase !== was && (!was || at === document.body || box?.contains(at))) (done ?? box)?.focus({ preventScroll: true });
    was = on ? phase : undefined;
  });
  function keydown(e: KeyboardEvent) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); talk.cancel(); }
    else if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault(); // still down from the button that started it
  }
  const tap = (f: () => void) => () => { if (!talk.hold.on) f(); };
</script>

<svelte:document onvisibilitychange={() => { if (document.hidden && on) talk.stop(); }} />

{#if on}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions: Esc from its buttons -->
  <div class="v" role="group" aria-label="Speaking" tabindex="-1" bind:this={box} onkeydown={keydown}>
    {#if phase === "listening"}<i class="live-dot" aria-hidden="true"></i>{/if}
    <p><b>{#if phase === "listening"}Listening <span class="num">{Math.floor(t!.seconds / 60)}:{String(t!.seconds % 60).padStart(2, "0")}</span>{:else if phase === "writing"}Writing it down…{:else}Starting the microphone…{/if}</b>
      <span>{phase === "listening" ? `${MAX_S} s at most` : phase === "writing" ? "On your server. Nothing is sent." : "Allow it if you are asked."}</span></p>
    <button type="button" class="btn-ghost" onclick={tap(() => talk.cancel())}>Cancel</button>
    {#if phase === "listening"}<button type="button" class="btn go" bind:this={done} onclick={tap(() => talk.stop())}>Done</button>{/if}
  </div>
{:else if t}
  <p class="send-error" role="alert"><Icon name="off" /><span>{t.error}</span>
    <button type="button" class="btn-ghost sm" onclick={tap(() => talk.cancel())}>{t.audio ? "Discard" : "Close"}</button>
    <button type="button" class="btn-ghost sm" disabled={off} onclick={tap(() => talk.retry())}><Icon name="retry" /><span>Try again</span></button></p>
{/if}
<p class={fresh ? "read" : "sr-only"} role="status">{fresh ? "Read it before you send." : phase === "listening" ? `Listening, ${MAX_S} seconds at most` : phase === "writing" ? "Writing it down" : ""}</p>

<style>
  .v { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 6px 6px 6px 14px; border: 1px solid var(--line-strong); border-radius: var(--r-sm); background: var(--bg); }
  .v:focus-visible { outline: 2px solid var(--fg); outline-offset: 1px; }
  .v p { flex: 1; min-width: 0; margin: 0; display: grid; font-size: var(--t-sm); line-height: 1.35; } .v p > span { font-size: var(--t-xs); color: var(--fg-dim); }
  .v b { font-weight: var(--w-semi); } .v button { flex: none; } .go { background: var(--signal); color: var(--on-signal); } .go:hover { background: var(--signal-hover); }
  .send-error { margin: 0; flex-wrap: wrap; gap: 4px 10px; } .send-error > span { flex: 1 1 16ch; } .send-error .btn-ghost + .btn-ghost { margin-left: 0; } .send-error button:disabled { opacity: .5; }
  .read { margin: 0; font-size: var(--t-xs); color: var(--fg-dim); }
  @media (prefers-reduced-motion: reduce) { .v .live-dot { animation: none; } }
  @media (pointer: coarse) { .v button, .send-error button { min-height: var(--tap); min-width: var(--tap); } }
</style>
