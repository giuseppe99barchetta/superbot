<script lang="ts">
  // The excerpt around a source (GET /api/recall/open), read-only, with Previous and Next. Text only: never HTML, never a link.
  import { untrack } from "svelte";
  import * as api from "../lib/api.ts";
  import { KIND, type RecallOpen } from "../lib/recall.ts";
  import { when } from "../lib/format.ts";
  import { store } from "../lib/store.svelte.ts";

  let dialog = $state<HTMLDialogElement>();
  let cur = $state<string | null>(null);
  let doc = $state<RecallOpen | null>(null), error = $state<string | null>(null), busy = $state(false);
  let rev = 0;
  $effect(() => {
    const r = store.recallRef;
    if (r && dialog && !dialog.open) { cur = r.ref; dialog.showModal(); }
    if (!r) cur = null;
  });
  $effect(() => {
    const ref = cur, as = untrack(() => store.recallRef?.as), n = ++rev;
    if (!ref) { doc = null; error = null; return; }
    busy = true; error = null;
    api.recallOpen(ref, as).then((d) => { if (n === rev) doc = d; })
      .catch((e) => { if (n === rev) { doc = null; error = e?.status === 404 ? "This source isn't available: it changed, or that Bot can't see it." : e instanceof Error ? e.message : String(e); } })
      .finally(() => { if (n === rev) busy = false; });
  });
  const body = $state<{ el?: HTMLElement }>({});
  $effect(() => { void doc; body.el?.scrollTo?.(0, 0); });
</script>

<dialog class="dlg rc-dlg" bind:this={dialog} aria-labelledby="rc-t" closedby="any" onclose={() => (store.recallRef = null)}
  onclick={(e) => { if (e.target === dialog) dialog?.close(); }}>
  {#if store.recallRef}<div class="rc-box">
    <header>
      <h2 id="rc-t">{doc?.title ?? "Source"}</h2>
      <button class="btn" type="button" onclick={() => dialog?.close()}>Close</button>
    </header>
    <p class="dlg-hint">{#if doc}{KIND[doc.kind] ?? doc.kind} · {when(doc.at)}{#if doc.untrusted} · Written by someone else: shown as plain text{/if}{:else}<span class="rc-ref">{cur}</span>{/if}</p>
    <div class="rc-body" bind:this={body.el} tabindex="0" role="region" aria-label="Excerpt">
      {#if busy && !doc}<p role="status">Loading…</p>
      {:else if error}<p role="alert">{error}</p>
      {:else if doc}<pre>{doc.text}</pre>{/if}
    </div>
    <footer>
      <button class="btn" type="button" disabled={!doc?.prev || busy} onclick={() => (cur = doc!.prev)}>Previous</button>
      <button class="btn" type="button" disabled={!doc?.next || busy} onclick={() => (cur = doc!.next)}>Next</button>
    </footer>
  </div>{/if}
</dialog>

<style>
  @media (min-width: 721px) { dialog.rc-dlg { height: min(640px, 100% - 32px); } }
  @media (max-width: 720px) { dialog.rc-dlg { width: 100vw; max-width: 100vw; } }
  dialog.rc-dlg { overflow: hidden; }
  .rc-box { display: grid; gap: 12px; padding: 18px 20px 20px; max-height: inherit; grid-template-rows: auto auto minmax(0, 1fr) auto; height: 100%; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  h2 { font-size: var(--t-lg); margin: 0; overflow-wrap: anywhere; }
  .rc-ref { overflow-wrap: anywhere; }
  .rc-body { overflow: auto; background: var(--bg-sunken); border-radius: var(--r-sm); padding: 12px; min-height: 120px; }
  pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
  footer { display: flex; justify-content: space-between; gap: 8px; }
</style>
