<script lang="ts">
  // Files a message carries: pictures as thumbnails, other files as chips (icon, name, size). Pictures, Markdown and HTML open over the chat,
  // the rest downloads; with `open` (a Bot's files) the rest goes there instead, and the viewer offers it too.
  // Served by the existing files endpoint (same origin, same login). The message text is untouched.
  import { api } from "../lib/api.ts";
  import { fileUrl, staticHtml, viewKind, type Attached, type Resource } from "../lib/workspace.ts";
  import { md } from "../lib/md.ts";
  import Icon from "./Icon.svelte";
  let { items, open }: { items: Attached[]; open?: (file: Resource) => void } = $props();
  let broken = $state<Record<string, boolean>>({});
  let sizes = $state<Record<string, string>>({});
  let big = $state<Attached>();
  let dialog = $state<HTMLDialogElement>();
  const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const isImg = (it: Attached) => !!it.res && viewKind(it.res.path) === "image" && !broken[it.res.path];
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
  const kind = $derived(big?.res && viewKind(big.res.path));
  let text = $state<string>(), failed = $state("");
  $effect(() => { // a Markdown or HTML file is read when it opens, with the limits of the Files view
    text = undefined; failed = "";
    if (!big?.res || kind === "image") return;
    const controller = new AbortController();
    fetch(fileUrl(big.res), { signal: controller.signal, headers: { "x-requested-with": "SuperBot" } }).then(async (r) => {
      if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || "Cannot load file");
      const blob = await r.blob();
      if (blob.size > 1024 * 1024) throw Error("Download to view files larger than 1 MB.");
      const bytes = await blob.arrayBuffer();
      if (controller.signal.aborted) return;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { /* not UTF-8 */ }
      if (text === undefined || text.includes("\0")) { text = undefined; throw Error("Download to view: this is not a text file."); }
    }).catch((e) => { if (!controller.signal.aborted) failed = e.message; });
    return () => controller.abort();
  });
</script>

{#snippet label(it: Attached)}<Icon name="attach" /><span class="n">{it.name}</span>{#if sizes[it.res!.path]}<span class="s">{sizes[it.res!.path]}</span>{/if}{/snippet}

<div class="atts">
  {#each items as it, i (i)}
    {#if it.res && isImg(it)}
      <button type="button" class="thumb" aria-label="Open {it.name}" onclick={() => (big = it)}><img src={fileUrl(it.res)} alt={it.name} loading="lazy" onerror={() => (broken[it.res!.path] = true)} /></button>
    {:else if it.res && viewKind(it.res.path) && viewKind(it.res.path) !== "image"}
      <button type="button" class="chip" title="Open {it.name}" onclick={() => (big = it)}>{@render label(it)}</button>
    {:else if it.res && open}
      <button type="button" class="chip" title="Open {it.name} in Workspace" onclick={() => open(it.res!)}>{@render label(it)}</button>
    {:else if it.res}
      <a class="chip" href={fileUrl(it.res)} download={it.name} title="Download {it.name}">{@render label(it)}</a>
    {:else}
      <span class="chip"><Icon name="attach" /><span class="n">{it.name}</span></span>
    {/if}
  {/each}
</div>
{#if big?.res}
  <dialog class="dlg att-big" bind:this={dialog} aria-label={big.name} closedby="any" onclose={() => (big = undefined)} onclick={(e) => { if (e.target === dialog && window.getSelection()?.isCollapsed) dialog?.close(); }}>
    {#if kind === "image"}<img src={fileUrl(big.res)} alt={big.name} />
    {:else if failed}<p class="body" role="alert">{failed}</p>
    {:else if text === undefined}<div class="body skeleton" role="status" aria-label="Opening file"></div>
    {:else if kind === "html"}<iframe class="body" sandbox="" title="Static HTML preview" srcdoc={staticHtml(text)}></iframe>
    {:else}<!-- svelte-ignore a11y_no_noninteractive_tabindex (it scrolls: the keyboard has to reach it) -->
      <div class="body prose" tabindex="0" role="region" aria-label="File content">{@html md(text)}</div>{/if}
    <footer><span class="n">{big.name}</span>{#if open}<button type="button" class="btn" title="Open in Workspace" onclick={() => { const r = big!.res!; dialog?.close(); open(r); }}><Icon name="folder" />Workspace</button>{/if}<a class="btn" href={fileUrl(big.res)} download={big.name}><Icon name="download" />Download</a><!-- svelte-ignore a11y_autofocus (a dialog's first focus: else it lands inside the file, where Escape may not be heard) -->
      <button type="button" class="btn" autofocus onclick={() => dialog?.close()}>Close</button></footer>
  </dialog>
{/if}

<style>
  .atts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; max-width: 100%; }
  /* In a Bot's message they line up with its text, which is indented but on a phone. */
  :global(.msg.bot) .atts { justify-content: flex-start; align-items: center; padding-left: 32px; }
  @container main (max-width: 600px) { :global(.msg.bot) .atts { padding-left: 0; } }
  .thumb { display: block; padding: 0; border-radius: var(--r-md); overflow: hidden; box-shadow: inset 0 0 0 1px var(--line-strong); background: var(--bg-raised); cursor: zoom-in; }
  .thumb img { display: block; max-width: 220px; max-height: 160px; min-width: 48px; min-height: 48px; object-fit: cover; }
  .thumb:focus-visible, .chip:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .chip { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; min-height: 36px; padding: 0 12px; border-radius: var(--r-pill); box-shadow: inset 0 0 0 1px var(--line-strong); background: var(--bg-raised); color: inherit; font-size: var(--t-sm); text-decoration: none; cursor: pointer; }
  a.chip:hover, button.chip:hover { background: var(--bg-hover); }
  .chip :global(.ic) { flex: none; width: 14px; height: 14px; }
  .n { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .s { flex: none; color: var(--fg-dim); }
  .att-big { padding: 12px 12px max(12px, env(safe-area-inset-bottom)); }
  @media (min-width: 721px) { dialog.att-big { width: min(92vw, 1000px); } }
  .att-big img { display: block; max-width: 100%; max-height: 75vh; margin: 0 auto; object-fit: contain; }
  .att-big .body { display: block; width: 100%; height: 70vh; margin: 0; border: 0; border-radius: var(--r-md); }
  iframe.body { background: white; }
  .att-big .prose { overflow: auto; overflow-wrap: anywhere; }
  .att-big footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 10px; }
  .att-big .n { flex: 1 1 12ch; color: var(--fg-dim); font-size: var(--t-sm); }
  @media (max-width: 720px) { .att-big[open] { display: flex; flex-direction: column; } .att-big .body { flex: 1; height: auto; min-height: 0; } .att-big .n { flex-basis: 100%; } }
</style>
