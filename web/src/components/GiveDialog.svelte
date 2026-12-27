<script lang="ts">
  // "Give to…" and a thing to do dropped on a Bot (ADR 0026): who does it, and one more press before anything starts.
  // MWG dialog. No closedby and no form: the second of a double tap closes nothing, a held Enter sends nothing.
  import { store, botState } from "../lib/store.svelte.ts";
  import { HARNESS_NAMES, hhmm } from "../lib/format.ts";
  import type { Bot, PendingItem } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";

  let { item, to, give, close }: { item: PendingItem; /** The Bot it was dropped on. */ to: string | null; give: (item: PendingItem, bot: string) => void; close: () => void } = $props();
  const uid = $props.id(), offline = $derived(!store.online || store.stale);
  const bots = $derived(store.bots.filter((b) => b.primary || !b.hidden));
  const cant = (b: Bot) => (store.harnesses.includes(b.harness) ? "" : `Offline: ${HARNESS_NAMES[b.harness] ?? b.harness} isn't available`);
  const how = (b: Bot) => { const until = store.paused[b.harness] ?? 0; return cant(b) || (until > Date.now() ? `Out of usage until ${hhmm(until)}` : { wait: "Needs you", work: "At work", err: "Free. Its last job failed", "": "Free" }[botState(b)]); };
  // svelte-ignore state_referenced_locally
  let id = $state(to), dialog = $state<HTMLDialogElement>(), sent = false;
  const who = $derived(bots.find((b) => b.id === id && !cant(b))); // gone or offline meanwhile: nobody is chosen
  $effect(() => { if (!dialog || dialog.open) return; dialog.showModal(); (dialog.querySelector<HTMLElement>("input:checked") ?? dialog.querySelector<HTMLElement>("input:not(:disabled)"))?.focus(); });
  // `close` comes a moment later: the second of a double tap may land under the window before it.
  function go() { if (!who || offline || sent) return; sent = true; store.leftChanges.start(); dialog?.close(); give(item, who.id); }
</script>

<dialog class="dlg give" bind:this={dialog} aria-labelledby="{uid}-t" aria-describedby="{uid}-w" onclose={() => { store.leftChanges.start(); close(); }}
  onclickcapture={(e) => { if (e.detail > 1) { e.preventDefault(); e.stopPropagation(); } }} onclick={(e) => { if (e.target === dialog) dialog?.close(); }}>
  <header><h2 id="{uid}-t">Give it to a Bot</h2><button type="button" class="btn-icon" aria-label="Close" onclick={() => dialog?.close()}><Icon name="close" /></button></header>
  <div class="in">
    <p class="what" id="{uid}-w">{item.title}</p>
    <fieldset><legend>Who does it</legend>
      {#each bots as b (b.id)}<label class:off={!!cant(b)}><input type="radio" name="{uid}-b" value={b.id} disabled={!!cant(b)} bind:group={id} /><Avatar bot={b} size={32} state="" label={false} /><span><b>{b.name}</b><small>{how(b)}{b.id === item.botId ? ". Wrote it" : ""}</small></span></label>{/each}
    </fieldset>
  </div>
  <footer>
    <p class="dlg-hint" role="status">{#if offline}Offline. You can give it when the connection is back.{:else if !who}Nothing starts until you choose and press Give.{:else}{who.name} gets it as a new request from you{who.working || who.active > 0 ? ". The job at work goes on, and this one may wait for it" : " and starts on it"}.{/if}</p>
    <button type="button" class="btn" onclick={() => dialog?.close()}>Cancel</button>
    <button type="button" class="btn dlg-go" disabled={!who || offline} onclick={go}>{who ? `Give to ${who.name}` : "Give"}</button>
  </footer>
</dialog>

<style>
  .give[open] { display: flex; flex-direction: column; width: min(420px, 100% - 32px); overflow: hidden; cursor: default; }
  header { padding: 14px 10px 10px 20px; } .in { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 0 20px 6px; }
  .what { margin: 0 0 14px; padding: 10px 12px; border-radius: var(--r-sm); background: var(--bg-sunken); overflow-wrap: anywhere; }
  fieldset { margin: 0; padding: 0; border: 0; min-width: 0; } legend { padding: 0 0 4px; font-size: var(--t-sm); font-weight: var(--w-semi); }
  label { display: grid; grid-template-columns: auto 32px minmax(0, 1fr); align-items: center; gap: 10px; min-height: 48px; padding: 4px 8px; margin-inline: -8px; border-radius: var(--r-sm); cursor: pointer; }
  label:hover:not(.off), label:has(:checked) { background: var(--bg-hover); } label:has(:focus-visible) { outline: 2px solid var(--focus); outline-offset: -2px; } .off { cursor: default; }
  .give input { width: 18px; height: 18px; min-height: 0; margin: 0; padding: 0; accent-color: var(--fg); } .give input:focus-visible { outline: none; box-shadow: none; }
  label span { display: grid; min-width: 0; overflow-wrap: anywhere; } b { font-weight: var(--w-semi); } small { font-size: var(--t-sm); color: var(--fg-dim); } .off :is(b, :global(svg)) { opacity: .5; }
  footer { flex-wrap: wrap; padding: 12px 20px max(16px, env(safe-area-inset-bottom)); border-top: 1px solid var(--line); } footer p { flex: 1 0 100%; min-height: 3em; } footer .btn { justify-content: center; min-width: 0; overflow-wrap: anywhere; }
  @media (max-width: 720px) { .give[open] { width: 100%; } }
  @media (pointer: coarse) { footer .btn { min-height: var(--tap); } }
</style>
