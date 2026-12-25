<script lang="ts">
  // What a task changed, in a window over where you are: closing it leaves all as it was. One for the whole app (store.changesOf), and
  // outside the cards: their keys, swipes and margins stop at them. MWG dialog, light-dismiss-a-dialog.
  import { store } from "../lib/store.svelte.ts";
  import { hhmm, when } from "../lib/format.ts";
  import Changes from "./Changes.svelte";
  import Icon from "./Icon.svelte";

  let dialog = $state<HTMLDialogElement>();
  $effect(() => { if (dialog && !dialog.open) dialog.showModal(); });
  const t = $derived(store.board?.find((x) => x.id === store.changesOf?.id) ?? store.changesOf);
  const stamp = (ms: number) => (ms >= new Date().setHours(0, 0, 0, 0) ? hhmm(ms) : when(ms));
  let pressed: EventTarget | null = null; // a selection of code that starts in the window and ends outside is a click on the dialog too: it doesn't close
  function closed() { store.changesOf = null; store.leftChanges.start(); }
</script>

{#if t}
<dialog class="dlg cd" bind:this={dialog} aria-labelledby="cd-t" aria-describedby="cd-d" closedby="any" onclose={closed} onpointerdown={(e) => { pressed = e.target; }} onclick={(e) => { if (e.target === dialog && pressed === dialog) dialog?.close(); }}>
  <header><div><h2 id="cd-t">{t.title || `Task #${t.id}`}</h2>
    <p id="cd-d">#{t.id}, {store.bot(t.bot)?.name ?? t.botName ?? "Deleted Bot"}{t.finishedAt ? `, ended ${stamp(t.finishedAt)}` : ""}. {t.finishedAt ? "" : "Still working: this can change. "}The folder as it is now.</p></div>
    <button type="button" class="btn-icon" aria-label="Close" onclick={() => dialog?.close()}><Icon name="close" /></button></header>
  <div class="cd-b">{#key t.id}<Changes id={t.id} ended={!!t.finishedAt} onfix={() => dialog?.close()} />{/key}</div>
</dialog>
{/if}

<style>
  @media (min-width: 720.02px) { dialog.cd { width: min(960px, 100% - 32px); max-height: min(860px, 100% - 32px); } }
  .cd header { position: sticky; top: 0; z-index: 3; gap: 12px; padding: 16px 12px 10px 20px; background: var(--bg-raised); } header div { min-width: 0; }
  .cd h2 { font-size: var(--t-lg); overflow-wrap: anywhere; } p { margin: 2px 0 0; font-size: var(--t-sm); color: var(--fg-dim); }
  .cd-b { padding: 0 20px max(20px, env(safe-area-inset-bottom)); } .cd-b :global(.ch) { padding-top: 0; border-top: 0; }
  @media (max-width: 720px) { .cd header { padding-left: 16px; } .cd-b { padding-inline: 16px; } }
</style>
