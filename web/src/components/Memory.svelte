<script module lang="ts">
  /** Per Bot: the notices that can bring a dropped text back. */
  const notices: Record<string, number[]> = {};
</script>
<script lang="ts">
  import { tick } from "svelte";
  import { api, get } from "../lib/api.ts";
  import { store, whenBack } from "../lib/store.svelte.ts";
  import { memoryDraft } from "../lib/drafts.svelte.ts";
  import Icon from "./Icon.svelte";
  let {bot}: {bot:string} = $props();
  let current = $state<string>(), error = $state(""), busy = $state(false), tries = $state(0);
  let again = $state<() => void>(); // what "Try again" does; none when the same try can only fail
  let area = $state<HTMLElement>(), retry = $state<HTMLElement>();
  const draft = $derived(memoryDraft[bot]);
  const original = $derived(draft?.before ?? current), text = $derived(draft?.text ?? current ?? "");
  const url = $derived("/api/bots/"+encodeURIComponent(bot)+"/memory");
  $effect(() => {
    let alive = true;
    const id = bot;
    void tries;
    current = undefined; busy = true;
    get<{text:string}>(url).then(r => { if (!alive) return; if (memoryDraft[id]?.text === r.text) delete memoryDraft[id]; current = r.text; fine(); },
      e => { if (alive) { error = e.message; again = () => tries++; } }).finally(() => { if (alive) busy = false; });
    return () => { alive = false; };
  });
  whenBack(() => error && current === undefined, () => tries++);
  /** No error any more. "Try again" goes with it: its focus moves to the text. */
  function fine() {
    const had = !!retry && document.activeElement === retry;
    error = "";
    if (had) tick().then(() => area?.focus());
  }
  function edit(value: string) {
    if (value === current) { delete memoryDraft[bot]; error = ""; } // nothing left to save
    else memoryDraft[bot] = { before: original!, text: value };
  }
  /** The server's memory went from `from` to `to`: a draft typed on top of `from` now starts from `to`. */
  function moved(id: string, from: string, to: string) {
    const d = memoryDraft[id];
    if (d?.before === from) d.before = to;
  }
  /** Saved: a text dropped before it started from an older memory, so bringing it back could only be refused. */
  function saved(id: string) {
    notices[id]?.forEach((n) => store.dismiss(n));
    delete notices[id];
  }
  /** Undo in a notice, from the keyboard: the notice goes away with the focus, which moves to the text. */
  function toText() {
    if (document.activeElement?.matches(":focus-visible")) tick().then(() => area?.focus());
  }
  /** Puts `to` in place of the draft. Whatever text that drops can be brought back from the notice. */
  function replace(id: string, to: typeof draft | undefined, said: string) {
    const was = $state.snapshot(memoryDraft[id]);
    if (to) memoryDraft[id] = to;
    else delete memoryDraft[id];
    if (was && was.text !== to?.text) (notices[id] ??= []).push(store.toast(said, {label:"Undo",run:() => { toText(); replace(id, was, "Changes restored"); }}));
  }
  async function save(before: string, value: string) {
    if (busy) return;
    busy = true;
    const endpoint = url, id = bot;
    try {
      await api("PUT",endpoint,{before,text:value});
      if (memoryDraft[id]?.text === value) delete memoryDraft[id];
      else moved(id, before, value);
      current = value; fine(); saved(id);
      store.toast("Memory saved", {label:"Undo",run:async () => {
        toText();
        try {
          await api("PUT",endpoint,{before:value,text:before});
          moved(id, value, before);
          if (current === value) current = before;
          store.toast("Memory restored");
        } catch { store.toast("Memory changed. Reload before editing."); }
      }});
    } catch (e) {
      const changed = (e as {status?:number}).status === 409;
      error = changed ? "This memory changed since you opened it. Copy your text, then Undo changes to see the new one." : e instanceof Error ? e.message : String(e);
      again = changed ? undefined : () => { if (draft) save(original!, text); };
      get<{text:string}>(endpoint).then(r => { // Undo changes then shows what the server has now
        current = r.text;
        if (memoryDraft[id]?.text === r.text) { delete memoryDraft[id]; fine(); saved(id); } // it was saved, only the answer got lost
      }, () => {});
    } finally { busy = false; }
  }
</script>
<p>What this Bot reads at the start of every run.</p>
<div><!-- one box, not two rows of the panel's grid: the buttons stay in sight only within it -->
  {#if current !== undefined}<div class="tools"><!-- aria-disabled: a button that goes off keeps the focus --><button class="btn primary" aria-disabled={busy || !draft} onclick={() => { if (draft) save(original!,text); }}>Save</button>
    <button class="btn-ghost" aria-disabled={busy || !draft} onclick={() => { if (busy || !draft) return; replace(bot, undefined, "Changes undone"); error = ""; }}>Undo changes</button>
    <small role="status">{busy ? "Saving…" : draft ? "Not saved yet" : "Saved"}</small></div>{/if}
  <!-- Above the text: the notices at the bottom of a phone never cover it. -->
  {#if error}<p class="notice" role="alert" {@attach (e) => e.scrollIntoView({ block: "nearest" })}><Icon name="info" /><span>{error}</span>{#if again}<button type="button" class="btn" bind:this={retry} aria-disabled={busy} onclick={() => { if (!busy) again!(); }}>Try again</button>{/if}</p>{/if}
  {#if current !== undefined}<textarea bind:this={area} class="input" aria-label="Bot memory" rows="16" value={text} oninput={(e) => edit(e.currentTarget.value)} readonly={busy}></textarea>{:else if !error}<div class="skeleton" role="status" aria-label="Reading memory"></div>{/if}
</div>
<style>
  small { color:var(--fg-dim); font-size:var(--t-sm); }
  /* Above the text, and it stays there: with the keyboard open the page scrolls under it, and the caret stops below it. */
  .tools { position:sticky; top:0; z-index:1; display:flex; align-items:center; flex-wrap:wrap; gap:10px; background:var(--bg-side); margin:0 -2px 4px; padding:8px 2px; }
  :global(.workspace) .tools { background:var(--bg); margin:0 -2px 4px; } /* the margin again: ui.css has one for every .tools there */
  :global(.view-body:has(textarea[aria-label="Bot memory"])) { scroll-padding-top:64px; }
  :global(.panel:has(textarea[aria-label="Bot memory"])) { scroll-padding-top:92px; } /* narrow: the row can take two lines */
  /* On a phone the notices stay at the bottom until they are closed: the end of the text, and the caret, stop above them (two at most). */
  @media (max-width:720px) {
    :global(.app:has(~ .toast-home .toast) :is(.view-body, .panel):has(textarea[aria-label="Bot memory"])) { --notices:calc(env(safe-area-inset-bottom, 0px) + 84px); padding-bottom:var(--notices); scroll-padding-bottom:var(--notices); }
    :global(.app:has(~ .toast-home .toast + .toast) :is(.view-body, .panel):has(textarea[aria-label="Bot memory"])) { --notices:calc(env(safe-area-inset-bottom, 0px) + 152px); }
  }
  textarea.input { width:100%; max-width:var(--measure); min-height:40vh; height:auto; line-height:1.6; padding:16px; resize:vertical; }
  :global(.workspace) textarea.input { min-height:min(60vh,560px); } /* the Bot's panel stays shorter */
  .notice { max-width:var(--measure); font-size:var(--t-md); color:var(--fg); } .notice > span { flex:1; min-width:0; overflow-wrap:anywhere; } .notice .btn { flex:none; }
</style>
