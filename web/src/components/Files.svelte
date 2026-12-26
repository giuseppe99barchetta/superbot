<script lang="ts">
  import { store, whenBack } from "../lib/store.svelte.ts";
  import { getFile } from "../lib/api.ts";
  import { fileUrl, codeBlocks, staticHtml, type Resource } from "../lib/workspace.ts";
  import { kb, when } from "../lib/format.ts";
  import { md } from "../lib/md.ts";
  import { downloadText } from "../lib/download.ts";
  import Icon from "./Icon.svelte";
  import { ask } from "../lib/confirm.svelte.ts";
  import { fileDraft } from "../lib/drafts.svelte.ts";
  let {bot = $bindable()}: {bot:string} = $props();
  type Entry = {name:string;folder:boolean;size:number;modified:number};
  let area = $state(store.file?.area ?? "workspace"), path = $state(""), filter = $state(""), refresh = $state(0);
  let entries = $state<Entry[]>([]), error = $state(""), loading = $state(false);
  let image = $state(""), source = $state(false), binary = $state(false);
  const artifact = $derived(store.artifact);
  const file = $derived(store.file);
  // The edited copy lives outside this view, per file (or per block of a chat), so leaving doesn't lose it.
  const key = $derived(file ? (file.area === "workspace" ? "workspace\n"+file.path : fileUrl(file)) : artifact ? artifact.name+"\n"+artifact.text : ""); // the shared workspace is one for all Bots
  let opened = $state(false);
  let anchor = $state<HTMLElement>(); // a button that stays when "Try again" goes: it takes the focus
  const draft = $derived(fileDraft[key]);
  const editing = $derived(opened || draft !== undefined);
  const copy = $derived(draft ?? artifact?.text ?? "");
  const content = $derived(editing ? copy : artifact?.text ?? "");
  const dirty = $derived(draft !== undefined && draft !== artifact?.text);
  function edit(value: string) {
    opened = true;
    if (value === artifact!.text) delete fileDraft[key];
    else fileDraft[key] = value;
  }
  const name = $derived(artifact?.name ?? file?.path.split("/").at(-1) ?? "");
  const ext = $derived(name.split(".").at(-1)?.toLowerCase() || "");
  const project = $derived(store.current);
  const blocks = $derived((store.messages[bot] ?? []).filter(m => m.role === "bot").flatMap(codeBlocks).reverse());
  /** The one menu: the shared workspace, or a Bot's attachments. A file opened from elsewhere shows its own. */
  const where = $derived((file?.area ?? area) === "workspace" ? "workspace" : file?.bot ?? bot);
  function go(to: string) {
    if (to === "workspace") area = to;
    else { area = "attachments"; bot = to; }
    folder("");
  }
  function close() { store.file = null; store.artifact = null; source = false; opened = false; }
  function show(item: Resource) { close(); store.file = item; }
  function folder(next: string) { close(); path = next; filter = ""; }
  function bookmark(item: Resource) {
    if (!project) return;
    const { id, name } = project;
    if (project.files.some(f => fileUrl(f) === fileUrl(item))) return store.toast("Already in "+name);
    const file = $state.snapshot(item);
    store.changeProject(id, p => ({ files: [...p.files, file] })).then(ok => { if (ok) store.toast("Added to "+name); });
  }
  $effect(() => {
    void refresh;
    const target = file;
    if (!target && store.artifact) return;
    const controller = new AbortController();
    const item = target ?? {bot,area,path};
    let url = "";
    image = ""; binary = false; error = ""; loading = true;
    getFile(fileUrl(item), controller.signal).then(async response => {
      if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || "Cannot load file");
      if (!target) {
        const data = await response.json();
        if (!controller.signal.aborted) entries = data.entries.sort((a:Entry,b:Entry) => Number(b.folder)-Number(a.folder) || a.name.localeCompare(b.name));
        return;
      }
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const type = target.path.split(".").at(-1)?.toLowerCase();
      if (type && ["png","jpg","jpeg","webp","gif","avif"].includes(type)) {
        image = url = URL.createObjectURL(blob.slice(0,blob.size,"image/"+(type==="jpg"?"jpeg":type)));
      } else if (blob.size > 1024*1024) binary = true;
      else {
        const bytes = await blob.arrayBuffer();
        if (controller.signal.aborted) return;
        try {
          const text = new TextDecoder("utf-8",{fatal:true}).decode(bytes);
          if (text.includes("\0")) binary = true;
          else store.artifact = {name:target.path.split("/").at(-1)!,text};
        } catch { binary = true; }
      }
    }).catch(e => { if (!controller.signal.aborted) error = e.message; })
      .finally(() => { if (!controller.signal.aborted) loading = false; });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  });
  whenBack(() => error, () => refresh++);
  // `modified` is in seconds. A file of another year says which: no hour then.
  const changed = (s: number) => { const d = new Date(s * 1000); return d.getFullYear() === new Date().getFullYear() ? when(+d) : d.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }); };
  const html = $derived(["html","htm"].includes(ext));
  const markdown = $derived(["md","markdown"].includes(ext));
</script>
<label class="where">Location
  <select class="input" value={where} onchange={(e) => go(e.currentTarget.value)}>
    <option value="workspace">Shared workspace</option>
    <optgroup label="Attachments">{#each store.bots.filter((b) => !b.hidden) as b (b.id)}<option value={b.id}>{b.name}</option>{/each}</optgroup>
    {#if store.bots.some((b) => b.hidden)}<optgroup label="Hidden">{#each store.bots.filter((b) => b.hidden) as b (b.id)}<option value={b.id}>{b.name}</option>{/each}</optgroup>{/if}
  </select>
</label>
{#if artifact || file}
  <div class="tools">
    <button bind:this={anchor} class="btn-icon" aria-label="Back to files" onclick={close}><Icon name="back" /></button><strong>{name}</strong>
    {#if artifact}
      <button class="btn" onclick={async () => {
        if (dirty && !await ask({ title: "Discard the edited copy?", text: "Your changes to this copy are lost.", ok: "Discard changes", danger: true })) return;
        const open = !editing;
        delete fileDraft[key]; opened = open; source = false;
      }}>{editing?"Close editor":"Edit copy"}</button>
      {#if editing}
        <button class="btn primary" onclick={()=>downloadText(name,copy)}>Download copy</button>
        <button class="btn" disabled={!dirty} onclick={()=>edit(artifact!.text)}>Reset</button>
      {:else if html || markdown}<button class="btn" onclick={() => source = !source}>{source ? "Preview" : "Source"}</button>{/if}
    {/if}
    {#if file}
      <a class="btn" href={fileUrl(file)} download={name}>Download</a>
      {#if project}<button class="btn" onclick={() => bookmark(file!)}>Add to {project.name}</button>{/if}
    {:else if artifact && !editing}<button class="btn" onclick={() => downloadText(name, artifact!.text)}>Download</button>{/if}
  </div>
  {#if image}<img src={image} alt={name} />
  {:else if binary}<p>Download to view binary files or text larger than 1 MB.</p>
  {:else if artifact}
    {#if editing}<p>Temporary copy · Kept until you close or reload this page. Download it to keep it.</p>{/if}
    <div class:split={editing && (html || markdown)}>
      {#if editing}<textarea aria-label="Artifact source" spellcheck="false" value={copy} oninput={(e) => edit(e.currentTarget.value)}></textarea>{/if}
      {#if html && !source}<iframe sandbox="" title="Static HTML preview" srcdoc={staticHtml(content)}></iframe>
      {:else if markdown && !source}<!-- svelte-ignore a11y_no_noninteractive_tabindex (the keyboard has to reach it to scroll, its own box or the page) --><div class="prose" tabindex="0" role="region" aria-label="File content">{@html md(content)}</div>
      {:else if !editing}<!-- svelte-ignore a11y_no_noninteractive_tabindex (as above) --><pre tabindex="0" role="region" aria-label="File content"><code>{content}</code></pre>{/if}
    </div>
  {/if}
{:else}
  <div class="tools">
    <input class="input" type="search" placeholder="Filter files" aria-label="Filter files" bind:value={filter}/>
    <button bind:this={anchor} class="btn-icon" aria-label="Refresh files" onclick={() => refresh++}><Icon name="retry" /></button>
  </div>
  {#if blocks.length}
    <details><summary>Code from this chat · {blocks.length}</summary>
      {#each blocks as block}<button class="line" onclick={() => store.artifact = block}><Icon name="markdown"/>{block.name}</button>{/each}
    </details>
  {/if}
  {#if path}<button class="line" onclick={() => folder(path.split("/").slice(0,-1).join("/"))}><Icon name="back"/> /{path}</button>{/if}
  {#if !loading && !error}
    {#each entries.filter(e => e.name.toLowerCase().includes(filter.toLowerCase())) as entry}
      {@const next = [path,entry.name].filter(Boolean).join("/")}
      <button class="line" aria-label={entry.folder ? `${entry.name}, folder` : undefined} onclick={() => entry.folder ? folder(next) : show({bot,area,path:next})}>
        <Icon name={entry.folder ? "folder" : "markdown"} /><span>{entry.name}</span>
        {#if !entry.folder}<small class="size">{kb(entry.size)}</small><small class="date">{changed(entry.modified)}</small>{/if}
      </button>
    {:else}<p>No matching files in this folder.</p>{/each}
    {#if entries.length === 1000}<small>Showing the first 1,000 entries.</small>{/if}
  {/if}
{/if}
{#if loading}<div class="skeleton" role="status" aria-label="Opening files"></div>{/if}
{#if error}<p class="notice" role="alert"><Icon name="info" /><span>{error}</span><button type="button" class="btn" onclick={() => { anchor?.focus(); refresh++; }}>Try again</button></p>{/if}
<style>
  .where { display:flex; align-items:center; gap:8px; margin-bottom:12px; color:var(--fg-dim); font-size:var(--t-sm); }
  .where select { min-width:0; max-width:100%; color:var(--fg); }
  .split { display:grid; gap:16px; grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr)); }
  textarea { width:100%; min-height:54dvh; padding:16px; background:var(--bg-sunken); border:1px solid var(--line); border-radius:var(--r-md); font:14px/1.6 monospace; resize:vertical; }
  .prose { max-width:var(--measure); overflow-wrap:anywhere; }
  .split .prose { overflow:auto; max-height:65dvh; } /* a box only beside the editor: read alone, the page is the one scroll */
  .prose :global(:is(p, li)) { max-width:46ch; } /* at most 68 letters a line: a "ch" is a zero, wider than most. Tables and code keep the full width */
  iframe, img { display:block; width:100%; border:0; border-radius:var(--r-md); }
  iframe { height:60vh; background:white; }
  img { object-fit:contain; max-height:65vh; }
  pre { background:var(--bg-sunken); padding:18px; border-radius:var(--r-md); overflow:auto; }
  .line span { flex:1; min-width:0; }
  .line small { flex:none; white-space:nowrap; text-align:right; color:var(--fg-dim); font-size:var(--t-sm); font-variant-numeric:tabular-nums; }
  .size { width:70px; } .date { min-width:130px; }
  .notice { max-width:var(--measure); font-size:var(--t-md); color:var(--fg); } .notice > span { flex:1; min-width:0; overflow-wrap:anywhere; } .notice .btn { flex:none; }
  @media (max-width:720px) { .size { display:none; } .date { min-width:0; } }
</style>
