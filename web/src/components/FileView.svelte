<script lang="ts">
  // A picture, a Markdown or an HTML file (no script) over where you are; closed when `file` is not set. With `open` it offers that too.
  import { fileUrl, staticHtml, viewKind, type Attached, type Resource } from "../lib/workspace.ts";
  import { md } from "../lib/md.ts";
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
  let { file = $bindable(), open }: { file?: Attached; open?: (file: Resource) => void } = $props();
  let dialog = $state<HTMLDialogElement>();
  const left = () => store.leftChanges.start(); // the second of a double tap that closed it must not close the card under it
  $effect(() => { if (file && dialog && !dialog.open) dialog.showModal(); });
  const kind = $derived(file?.res && viewKind(file.res.path));
  let text = $state<string>(), failed = $state("");
  $effect(() => { // a Markdown or HTML file is read when it opens, with the limits of the Files view
    text = undefined; failed = "";
    if (!file?.res || kind === "image") return;
    const controller = new AbortController();
    fetch(fileUrl(file.res), { signal: controller.signal, headers: { "x-requested-with": "SuperBot" } }).then(async (r) => {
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

{#if file?.res}
  <dialog class="dlg att-big" bind:this={dialog} aria-label={file.name} closedby="any" onclose={() => { left(); file = undefined; }} onclick={(e) => { if (e.target === dialog && window.getSelection()?.isCollapsed) dialog?.close(); }}>
    {#if kind === "image"}<img src={fileUrl(file.res)} alt={file.name} />
    {:else if failed}<p class="body" role="alert">{failed}</p>
    {:else if text === undefined}<div class="body skeleton" role="status" aria-label="Opening file"></div>
    {:else if kind === "html"}<iframe class="body" sandbox="" title="Static HTML preview" srcdoc={staticHtml(text)}></iframe>
    {:else}<!-- svelte-ignore a11y_no_noninteractive_tabindex (it scrolls: the keyboard has to reach it) -->
      <div class="body prose" tabindex="0" role="region" aria-label="File content">{@html md(text)}</div>{/if}
    <footer><span class="n">{file.name}</span>{#if open}<button type="button" class="btn" title="Open in Workspace" onclick={() => { const r = file!.res!; dialog?.close(); open(r); }}><Icon name="folder" />Workspace</button>{/if}<a class="btn" href={fileUrl(file.res)} download={file.name}><Icon name="download" />Download</a><!-- svelte-ignore a11y_autofocus (a dialog's first focus: else it lands inside the file, where Escape may not be heard) -->
      <button type="button" class="btn" autofocus onclick={() => { left(); dialog?.close(); }}>Close</button></footer>
  </dialog>
{/if}

<style>
  .n { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
