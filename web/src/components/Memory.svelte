<script lang="ts">
  import { api, get } from "../lib/api.ts";
  import { store } from "../lib/store.svelte.ts";
  let {bot}: {bot:string} = $props();
  let original = $state<string>(), text = $state(""), error = $state(""), busy = $state(false);
  const url = $derived("/api/bots/"+encodeURIComponent(bot)+"/memory");
  $effect(() => {
    let alive = true;
    original = undefined; error = "";
    get<{text:string}>(url).then(r => { if (alive) original = text = r.text; }, e => { if (alive) error = e.message; });
    return () => { alive = false; };
  });
  async function save(before: string, value: string) {
    error = ""; busy = true;
    const endpoint = url;
    try {
      await api("PUT",endpoint,{before,text:value});
      if (url === endpoint) original = text = value;
      store.toast("Memory saved", {label:"Undo",run:async () => {
        try {
          await api("PUT",endpoint,{before:value,text:before});
          if (url === endpoint && original === value) {
            if (text === value) text = before;
            original = before;
          }
          store.toast("Memory restored");
        } catch { store.toast("Memory changed. Reload before editing."); }
      }});
    } catch (e) { error = e instanceof Error ? e.message : String(e); } finally { busy = false; }
  }
</script>
<p>These notes guide the Bot on future runs. Saved on the server.</p>
{#if original !== undefined}
  <textarea class="input" aria-label="Bot memory" rows="16" bind:value={text} disabled={busy}></textarea>
  <div class="tools"><button class="btn primary" disabled={busy || text === original} onclick={() => save(original!,text)}>Save memory</button>
    <button class="btn-ghost" disabled={busy || text === original} onclick={() => text = original!}>Revert</button></div>
{:else if !error}<div class="skeleton" role="status" aria-label="Reading memory"></div>{/if}
{#if error}<p role="alert">{error}</p>{/if}
<style>textarea.input { width:100%; min-height:40vh; height:auto; line-height:1.6; padding:16px; resize:vertical; }</style>
