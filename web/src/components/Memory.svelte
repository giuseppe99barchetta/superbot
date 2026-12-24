<script lang="ts">
  import { api, get } from "../lib/api.ts";
  import { store } from "../lib/store.svelte.ts";
  import { memoryDraft } from "../lib/drafts.svelte.ts";
  let {bot}: {bot:string} = $props();
  let current = $state<string>(), error = $state(""), busy = $state(false);
  const draft = $derived(memoryDraft[bot]);
  const original = $derived(draft?.before ?? current), text = $derived(draft?.text ?? current ?? "");
  const url = $derived("/api/bots/"+encodeURIComponent(bot)+"/memory");
  $effect(() => {
    let alive = true;
    const id = bot;
    current = undefined; error = "";
    get<{text:string}>(url).then(r => { if (!alive) return; if (memoryDraft[id]?.text === r.text) delete memoryDraft[id]; current = r.text; }, e => { if (alive) error = e.message; });
    return () => { alive = false; };
  });
  function edit(value: string) {
    if (value === current) delete memoryDraft[bot];
    else memoryDraft[bot] = { before: original!, text: value };
  }
  /** The server's memory went from `from` to `to`: a draft typed on top of `from` now starts from `to`. */
  function moved(id: string, from: string, to: string) {
    const d = memoryDraft[id];
    if (d?.before === from) d.before = to;
  }
  async function save(before: string, value: string) {
    error = ""; busy = true;
    const endpoint = url, id = bot;
    try {
      await api("PUT",endpoint,{before,text:value});
      if (memoryDraft[id]?.text === value) delete memoryDraft[id];
      else moved(id, before, value);
      current = value;
      store.toast("Memory saved", {label:"Undo",run:async () => {
        try {
          await api("PUT",endpoint,{before:value,text:before});
          moved(id, value, before);
          if (current === value) current = before;
          store.toast("Memory restored");
        } catch { store.toast("Memory changed. Reload before editing."); }
      }});
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      get<{text:string}>(endpoint).then(r => { current = r.text; }, () => {}); // Revert then shows what the server has now
    } finally { busy = false; }
  }
</script>
<p>These notes guide the Bot on future runs. Saved on the server.</p>
{#if current !== undefined}
  <textarea class="input" aria-label="Bot memory" rows="16" value={text} oninput={(e) => edit(e.currentTarget.value)} disabled={busy}></textarea>
  <div class="tools"><button class="btn primary" disabled={busy || !draft} onclick={() => save(original!,text)}>Save memory</button>
    <button class="btn-ghost" disabled={busy || !draft} onclick={() => { delete memoryDraft[bot]; error = ""; }}>Revert</button></div>
{:else if !error}<div class="skeleton" role="status" aria-label="Reading memory"></div>{/if}
{#if error}<p role="alert">{error}</p>{/if}
<style>textarea.input { width:100%; min-height:40vh; height:auto; line-height:1.6; padding:16px; resize:vertical; }</style>
