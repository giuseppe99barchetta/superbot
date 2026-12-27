<script lang="ts">
  // Files a message carries: pictures as thumbnails, other files as chips (icon, name, size). Pictures, Markdown and HTML open over the chat,
  // the rest downloads; with `open` (a Bot's files) the rest goes there instead, and the viewer offers it too.
  // Served by the existing files endpoint (same origin, same login). The message text is untouched.
  // With `beside` (the chat) a Bot's page opens in the panel next to it, not over it.
  // With `remove` it is the row over a text field: small, one line, each file with a ✕ that drops it from the draft.
  import { tick } from "svelte";
  import { api } from "../lib/api.ts";
  import { fileUrl, viewKind, type Attached, type Resource } from "../lib/workspace.ts";
  import { store } from "../lib/store.svelte.ts";
  import { move } from "../lib/motion.ts";
  import { kb } from "../lib/format.ts";
  import FileView from "./FileView.svelte";
  import Icon from "./Icon.svelte";
  let { items, open, beside = false, remove, done, disabled = false }: { items: Attached[]; open?: (file: Resource) => void; beside?: boolean; remove?: (i: number) => void; /** No ✕ left to focus. */ done?: () => void; disabled?: boolean } = $props();
  let row = $state<HTMLElement>(), said = $state("");
  async function drop(i: number) {
    const name = items[i].name;
    remove!(i);
    said = `${name} removed`;
    await tick();
    const next = row?.querySelectorAll("button")[i];
    if (next) next.focus();
    else done?.();
  }
  let broken = $state<Record<string, boolean>>({});
  let sizes = $state<Record<string, string>>({});
  let big = $state<Attached>();
  const isImg = (it: Attached) => !!it.res && viewKind(it.res.path) === "image" && !broken[it.res.path];
  const pageId = (it: Attached) => (beside && it.res?.area === "pages" ? parseInt(it.res.path) : 0);
  $effect(() => { // the size is the one the folder listing gives; unknown stays blank
    for (const it of items) {
      const r = it.res;
      if (remove || !r || r.area === "pages" || isImg(it) || sizes[r.path] !== undefined) continue;
      const [id, file] = r.path.split("/");
      sizes[r.path] = "";
      api<{ entries: { name: string; size: number }[] }>("GET", fileUrl({ ...r, path: id }))
        .then((l) => { const f = l.entries.find((e) => e.name === file); if (f) sizes[r.path] = kb(f.size); }).catch(() => {});
    }
  });
</script>

{#snippet label(it: Attached)}<Icon name="attach" /><span class="n">{it.name}</span>{#if sizes[it.res!.path]}<span class="s">{sizes[it.res!.path]}</span>{/if}{/snippet}

{#if remove}
  {#if items.length}
    <ul class="draft-atts" aria-label="Attached files" bind:this={row}>
      {#each items as it, i (i)}
        <li class="chip" title={it.name}>
          {#if it.res && isImg(it)}<img src={fileUrl(it.res)} alt="" onerror={() => (broken[it.res!.path] = true)} />{:else}<Icon name={it.res?.area === "pages" ? "panel" : "attach"} />{/if}
          <span class="n">{it.name}</span>
          <button type="button" class="x" aria-label="Remove {it.name}" {disabled} onclick={() => drop(i)} onkeydown={(e) => { if (e.key === "Delete") { e.preventDefault(); drop(i); } }}><Icon name="close" /></button>
        </li>
      {/each}
    </ul>
  {/if}
  <p class="sr-only" role="status">{said}</p>
{:else}
<div class="atts">
  {#each items as it, i (i)}
    {#if pageId(it)}
      {@const on = store.panel === "page" && store.pageOpen?.id === pageId(it)}
      {@const name = it.name.replace(/\.html$/, "")}
      <button type="button" class="chip pg" title="Open beside the chat" aria-expanded={on} onclick={(e) => { e.currentTarget.focus({ preventScroll: true }); /* Safari doesn't, and the panel gives it back */ move("panel", () => store.openPage(pageId(it), name)); }}><Icon name="panel" /><span class="n">{name}</span><span class="s">{on ? "Open" : "Page"}</span></button>
    {:else if it.res && isImg(it)}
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
<FileView bind:file={big} {open} />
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
  .pg { min-height: 40px; } .pg .n { font-weight: var(--w-med); } .pg[aria-expanded="true"] { background: var(--bg-active); }
  .chip :global(.ic) { flex: none; width: 14px; height: 14px; }
  .n { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .s { flex: none; color: var(--fg-dim); }
  .draft-atts { display: flex; gap: 6px; min-width: 0; max-width: 100%; margin: 0; padding: 4px; list-style: none; overflow-x: auto; }
  .draft-atts .chip { flex: none; padding: 0 0 0 4px; }
  .draft-atts .chip > :global(.ic) { margin-left: 8px; }
  .draft-atts img { width: 32px; height: 32px; border-radius: var(--r-sm); object-fit: cover; }
  .draft-atts .n { max-width: 200px; }
  .x { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: var(--r-pill); color: var(--fg-dim); }
  .x:hover { background: var(--bg-hover); color: var(--fg); }
  .x:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
  @media (pointer: coarse) { .pg { min-height: var(--tap); } .x { width: var(--tap); height: var(--tap); } }
</style>
