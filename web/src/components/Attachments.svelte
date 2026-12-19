<script lang="ts">
  // Files a user message carries: pictures as thumbnails (click = large, in a dialog), other files as chips (icon, name, size) that download.
  // Served by the existing files endpoint (same origin, same login). The message text the Bot gets is untouched.
  import { api } from "../lib/api.ts";
  import { fileUrl, type Attached } from "../lib/workspace.ts";
  import Icon from "./Icon.svelte";
  let { items }: { items: Attached[] } = $props();
  const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp)$/i; // no svg: it would not render through this endpoint and can hold script
  let broken = $state<Record<string, boolean>>({});
  let sizes = $state<Record<string, string>>({});
  let big = $state<Attached>();
  let dialog = $state<HTMLDialogElement>();
  const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const isImg = (it: Attached) => !!it.res && IMAGE.test(it.res.path) && !broken[it.res.path];
  $effect(() => { // the size is the one the folder listing gives; unknown stays blank
    for (const it of items) {
      const r = it.res;
      if (!r || isImg(it) || sizes[r.path] !== undefined) continue;
      const [id, file] = r.path.split("/");
      sizes[r.path] = "";
      api<{ entries: { name: string; size: number }[] }>("GET", fileUrl({ ...r, path: id }))
        .then((l) => { const f = l.entries.find((e) => e.name === file); if (f) sizes[r.path] = kb(f.size); }).catch(() => {});
    }
  });
  $effect(() => { if (big && dialog && !dialog.open) dialog.showModal(); });
</script>

<div class="atts">
  {#each items as it, i (i)}
    {#if it.res && isImg(it)}
      <button type="button" class="thumb" aria-label="Open {it.name}" onclick={() => (big = it)}><img src={fileUrl(it.res)} alt={it.name} loading="lazy" onerror={() => (broken[it.res!.path] = true)} /></button>
    {:else if it.res}
      <a class="chip" href={fileUrl(it.res)} download={it.name} title="Download {it.name}"><Icon name="attach" /><span class="n">{it.name}</span>{#if sizes[it.res.path]}<span class="s">{sizes[it.res.path]}</span>{/if}</a>
    {:else}
      <span class="chip"><Icon name="attach" /><span class="n">{it.name}</span></span>
    {/if}
  {/each}
</div>
{#if big?.res}
  <dialog class="dlg att-big" bind:this={dialog} aria-label={big.name} closedby="any" onclose={() => (big = undefined)} onclick={(e) => { if (e.target === dialog) dialog?.close(); }}>
    <img src={fileUrl(big.res)} alt={big.name} />
    <footer><span class="n">{big.name}</span><a class="btn" href={fileUrl(big.res)} download={big.name}><Icon name="download" />Download</a><button type="button" class="btn" onclick={() => dialog?.close()}>Close</button></footer>
  </dialog>
{/if}

<style>
  .atts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; max-width: 100%; }
  .thumb { display: block; padding: 0; border-radius: var(--r-md); overflow: hidden; box-shadow: inset 0 0 0 1px var(--line-strong); background: var(--bg-raised); cursor: zoom-in; }
  .thumb img { display: block; max-width: 220px; max-height: 160px; min-width: 48px; min-height: 48px; object-fit: cover; }
  .thumb:focus-visible, .chip:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .chip { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; min-height: 36px; padding: 0 12px; border-radius: var(--r-pill); box-shadow: inset 0 0 0 1px var(--line-strong); background: var(--bg-raised); color: inherit; font-size: var(--t-sm); text-decoration: none; }
  a.chip:hover { background: var(--bg-hover); }
  .chip :global(.ic) { flex: none; width: 14px; height: 14px; }
  .n { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .s { flex: none; color: var(--fg-dim); }
  .att-big { max-width: min(92vw, 1000px); padding: 12px; }
  .att-big img { display: block; max-width: 100%; max-height: 75vh; margin: 0 auto; object-fit: contain; }
  .att-big footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 10px; }
  .att-big .n { flex: 1; color: var(--fg-dim); font-size: var(--t-sm); }
</style>
