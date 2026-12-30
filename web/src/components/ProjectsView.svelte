<script lang="ts">
  // Workspace > Projects: the list, then one project. What was asked is on the left; folder, notes, Bots and files on the right.
  import { tick, untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { freePushes, getFolders, getSettings } from "../lib/api.ts";
  import { hhmm, money, plural } from "../lib/format.ts";
  import { move } from "../lib/motion.ts";
  import type { Thread } from "../lib/types.ts";
  import type { Resource } from "../lib/workspace.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";
  import ProjectNotes from "./ProjectNotes.svelte";
  import ProjectPick from "./ProjectPick.svelte";

  let { onfile, onbrowse }: { onfile: (f: Resource) => void; onbrowse: () => void } = $props();
  const p = $derived(store.openProjects.find((x) => x.id === store.project));
  const archived = $derived((store.projects ?? []).filter((x) => x.archivedAt !== null));

  // Counts and requests are read again when the work moves: tasks (the board), then what the Bots do in their chats.
  const work = $derived(store.bots.map((b) => `${b.working}${b.active}${b.pending.length}`).join());
  $effect(() => { void [store.board, work]; untrack(() => store.refresh(store.fetchProjects)); });
  $effect(() => { if (p?.id && store.projects) untrack(() => store.refresh(store.fetchProjectThreads)); });
  const threads = $derived(store.projectThreads?.id === p?.id ? store.projectThreads?.list : undefined);
  const list = $derived(Array.isArray(threads) ? threads : []);
  const groups = $derived(([["Open", list.filter((t) => t.state !== "closed")], ["Closed", list.filter((t) => t.state === "closed")]] as const).filter(([, l]) => l.length));

  /** Threads per project, from what the app already follows. */
  const count = (ids: (number | null | undefined)[]) => {
    const n: Record<string, number> = {};
    for (const t of new Set(ids)) { const id = store.projectOf(t); if (id) n[id] = (n[id] ?? 0) + 1; }
    return n;
  };
  const waits = $derived(count(store.cards.map((c) => c.thread)));
  const runs = $derived(count([...(store.board ?? []).filter((t) => t.status === "running").map((t) => t.thread), ...store.bots.flatMap((b) => [b.working ? b.thread : null, ...(b.aside ?? []).map((x) => x.thread)])]));
  const rows = $derived([...store.openProjects].sort((a, b) => (waits[b.id] ?? 0) - (waits[a.id] ?? 0) || (b.lastAt ?? b.createdAt) - (a.lastAt ?? a.createdAt)));
  const day = (t: number) => (t >= new Date().setHours(0, 0, 0, 0) ? hhmm(t) : new Date(t).toLocaleDateString([], { day: "numeric", month: "short" }));
  const base = (path: string) => path.split("/").at(-1)!;
  const openThread = (t: Thread) => move("view", () => { store.openChat(t.botId); store.showThread(t.id); });

  // Another project, or the list: its title gets the focus, or the row you come from; what was half done here is dropped.
  let title = $state<HTMLElement>(), rowsEl = $state<HTMLElement>(), was: string | undefined;
  let naming = $state(false), nameErr = $state(""), choosing = $state(false), path = $state(""), pathErr = $state(""), busy = $state(false);
  let folders = $state<{ path: string; threads: number }[] | null>(null);
  const pid = $derived(p?.id); // the same through every new read, which must not close a form being filled
  $effect(() => {
    const id = pid;
    untrack(() => {
      naming = choosing = false;
      if (id !== was) tick().then(() => (id ? title : rowsEl?.querySelector<HTMLElement>(`[data-id="${was}"]`))?.focus({ preventScroll: true })).then(() => { was = id; });
    });
  });

  let typed = $state(""); // the field's own: a new read of the project must not write over it
  let nameWas = ""; // as the user saw it when they began: renamed elsewhere since, they are told before theirs goes over it
  async function rename(e: SubmitEvent) {
    e.preventDefault();
    const { id } = p!, v = typed.trim();
    if (busy) return;
    busy = true; nameErr = "";
    try {
      if (v !== nameWas) await store.editProject(id, (now) => {
        if (now.name === nameWas || now.name === v) return { name: v };
        nameWas = now.name;
        throw new Error(`Renamed elsewhere to “${now.name}” meanwhile. Save again to use yours.`);
      });
      if (p?.id === id) naming = false;
    }
    catch (err) { nameErr = err instanceof Error ? err.message : String(err); }
    busy = false;
  }
  async function choose() {
    choosing = true; path = p!.folder ?? ""; pathErr = ""; folders = null;
    folders = await getFolders().catch(() => []);
  }
  async function setFolder(v: string | null) {
    const { id } = p!;
    if (busy) return;
    busy = true; pathErr = "";
    try { await store.setFolder(id, v); if (p?.id === id) choosing = false; }
    catch (err) { pathErr = err instanceof Error ? err.message : String(err); }
    busy = false;
  }
  // Whether pushes are free matters only while actions are watched (ADR 0040).
  let watching = $state(false);
  $effect(() => { void store.settingsRev; if (pid && store.password) getSettings().then((v) => (watching = !!v.settings.find((s) => s.key === "guard_mode")?.value), () => {}); });
  async function free(id: string, el: HTMLInputElement) {
    const on = el.checked;
    try { await freePushes(id, on); } catch (err) { el.checked = !on; store.toast(`Couldn't change it: ${err instanceof Error ? err.message : String(err)}`); }
  }
  const earlier = $derived(p && store.earlier[p.id]);
  const team = $derived(store.bots.filter((b) => !b.primary && !b.hidden));
  const chosen = $derived(team.filter((b) => p?.bots.includes(b.id)).length); // a deleted one stays in the data, unseen
  function toggle(id: string, bot: string) {
    const add = !p!.bots.includes(bot);
    void store.changeProject(id, (x) => ({ bots: [...x.bots.filter((b) => b !== bot), ...(add ? [bot] : [])] }));
  }
  function drop(id: string, f: Resource) {
    const it = JSON.stringify(f);
    void store.changeProject(id, (x) => ({ files: x.files.filter((o) => JSON.stringify(o) !== it) }));
  }
  const create = () => { store.newProject = { done: (id) => store.openProject(id) }; };
</script>

{#if store.fromBrowser.length}<div class="notice calm from" role="status"><Icon name="info" /><div>{#each store.fromBrowser as line, i (i)}<p>{line}</p>{/each}</div><button type="button" class="btn" onclick={() => (store.fromBrowser = [])}>OK</button></div>{/if}
{#if !store.projects}
  {#if store.projectsFailed}<p class="notice" role="alert"><Icon name="info" /><span>The projects couldn't be read.</span><button type="button" class="btn" onclick={() => store.refresh(store.fetchProjects)}>Try again</button></p>{:else}<div class="skeleton" role="status" aria-label="Loading projects"></div>{/if}
{:else if !p}
  {#if rows.length}
    <button type="button" class="btn primary" onclick={create}><Icon name="plus" /> New project</button>
    <ul class="pl" role="list" bind:this={rowsEl}>
      {#each rows as x (x.id)}
        <li><button type="button" data-id={x.id} onclick={() => move("view", () => store.openProject(x.id))}><Icon name="folder" />
          <span class="t-main"><b>{x.name}</b><span>{[plural(x.requests, "request"), x.folder && base(x.folder), x.costUsd && money(x.costUsd)].filter(Boolean).join(" · ")}</span></span>
          <span class="pl-s">{#if waits[x.id]}<span class="need">{waits[x.id]} {waits[x.id] === 1 ? "needs" : "need"} you</span>{/if}{#if runs[x.id]}<span class="run"><i class="live-dot" aria-hidden="true"></i>{runs[x.id]} running</span>{:else if !waits[x.id] && x.lastAt}<span class="num">{day(x.lastAt)}</span>{/if}</span>
          <Icon name="right" /></button></li>
      {/each}
    </ul>
  {:else}
    <div class="none"><h2>No projects yet</h2><p>A project keeps its requests, tasks, notes and folder together. A name is enough to start.</p><button type="button" class="btn primary" onclick={create}><Icon name="plus" /> New project</button></div>
  {/if}
  {#if archived.length}<details class="arch"><summary>Archived ({archived.length})</summary>
    <ul role="list">{#each archived as x (x.id)}<li><span>{x.name}</span><button type="button" class="btn" aria-label="Restore {x.name}" onclick={() => store.archiveProject(x, false)}>Restore</button></li>{/each}</ul></details>{/if}
{:else}
  <button type="button" class="btn-ghost up" onclick={() => move("view", () => store.openProject(null))}><Icon name="back" /> All projects</button>
  <header class="ph">
    {#if naming}
      <form onsubmit={rename}><!-- svelte-ignore a11y_autofocus --><input class="input" name="name" bind:value={typed} required maxlength="60" autocomplete="off" enterkeyhint="done" aria-label="Project name" aria-invalid={!!nameErr} autofocus onkeydown={(e) => { if (e.key === "Escape") naming = false; }} />
        <button class="btn" disabled={busy}>Save</button><button type="button" class="btn-ghost" onclick={() => (naming = false)}>Cancel</button>
        {#if nameErr}<p class="t-error" role="alert">{nameErr}</p>{/if}</form>
    {:else}<h2 tabindex="-1" bind:this={title}>{p.name}</h2>{/if}
    <button type="button" class="btn primary new-rq" onclick={() => move("view", () => store.requestIn(p.id))}><Icon name="plus" /> New request</button>
  </header>
  <div class="pg">
    <section aria-label="Requests">
      {#if threads === "failed"}<p class="dim">Couldn't load the requests. <button type="button" class="link" onclick={() => store.refresh(store.fetchProjectThreads)}>Try again</button></p>{:else if !threads}<div class="skeleton" role="status" aria-label="Loading the requests"></div>
      {:else if !list.length}<div class="none"><p><b>No requests yet.</b> Write the first one, or choose this project under any message you write.</p></div>{/if}
      {#each groups as [name, l] (name)}
        <h3>{name} <span class="num dim">{l.length}</span></h3>
        <ul class="rq" role="list">{#each l as t (t.id)}{@const b = store.bot(t.botId)}
          <li><button type="button" disabled={!b} onclick={() => openThread(t)}><i class="knot" style:--th="var(--th-{store.threadColors[t.id] ?? 1})" aria-hidden="true"></i>
            <span class="t-main"><b>{t.title || "Untitled"}</b><span>{[b?.name ?? "Deleted Bot", t.tasks && plural(t.tasks, "task"), t.costUsd && money(t.costUsd), day(t.lastAt)].filter(Boolean).join(" · ")}</span></span>
            {#if t.state === "waits"}<span class="need">Needs you</span>{:else if t.state === "running"}<span class="run"><i class="live-dot" aria-hidden="true"></i>Working</span>{/if}</button>
            <ProjectPick icon thread title={t.title} value={p.id} pick={(v) => { if (v !== p.id) void store.moveThread(t.id, { project: v }); }} /></li>{/each}</ul>
      {/each}
      {#if list.length && p.requests > list.length}<p class="dim">The last {list.length} of {p.requests}. The others are in the chats.</p>{/if}
    </section>
    <aside aria-label="About this project">
      <h3>Folder</h3>
      {#if choosing}
        <form class="fd" onsubmit={(e) => { e.preventDefault(); void setFolder(path.trim() || null); }}>
          <!-- svelte-ignore a11y_autofocus -->
          <input class="input" name="folder" bind:value={path} aria-label="Folder on the server" placeholder="/path/to/folder" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" autofocus aria-invalid={!!pathErr} />
          {#if pathErr}<p class="t-error" role="alert">{pathErr}</p>{/if}
          <button class="btn" disabled={busy}>Save</button>{#if p.folder}<button type="button" class="btn" disabled={busy} onclick={() => setFolder(null)}>No folder</button>{/if}<button type="button" class="btn-ghost" onclick={() => (choosing = false)}>Cancel</button>
          {#if !folders}<p class="dim" role="status">Looking for folders…</p>{:else if folders.length}<p class="dim">Where your Bots already work</p>
            <ul role="list">{#each folders as f (f.path)}<li><button type="button" disabled={busy} onclick={() => setFolder(f.path)}><code>{f.path}</code><span class="num dim">{plural(f.threads, "request")}</span></button></li>{/each}</ul>{/if}
        </form>
      {:else if p.folder}<p class="fp"><code>{p.folder}</code><button type="button" class="btn-ghost sm" aria-label="Change folder" onclick={choose}>Change</button></p><p class="dim">New work done here joins the project by itself.</p>
      {:else}<button type="button" class="btn" onclick={choose}><Icon name="folder" /> Choose a folder</button><p class="dim">A repository or any folder on the server. Work done there joins the project by itself.</p>{/if}
      {#if watching && p.folder && !choosing}<div class="field-switch">
        <label for="push-free"><b>Pushes are fine</b><span>Bots may push this repository to origin: the list in Settings &gt; Actions counts it as free. A forced push, or one to another remote, never is.</span></label>
        <input type="checkbox" role="switch" id="push-free" checked={!!p.pushFree} onchange={(e) => free(p.id, e.currentTarget)} /></div>{/if}
      {#if earlier}<div class="notice calm past" role="status"><Icon name="clock" /><span>{earlier.again ? "The project was changed meanwhile, so nothing was added. " : ""}{earlier.count === null ? `Add the earlier requests of “${base(earlier.folder)}”?` : `${plural(earlier.count, "earlier request")} worked in “${base(earlier.folder)}”.`}</span>
        <button type="button" class="btn" onclick={() => store.adopt(p.id)}>Add {earlier.count === 1 ? "it" : "them"}</button><button type="button" class="btn-icon" aria-label="Don't add" onclick={() => { store.earlier[p.id] = undefined; }}><Icon name="close" /></button></div>{/if}

      {#key p.id}<ProjectNotes project={p} />{/key}

      <h3 id="p-bots">Bots</h3>
      <div class="bt" role="group" aria-labelledby="p-bots">{#each team as b (b.id)}<button type="button" aria-pressed={p.bots.includes(b.id)} onclick={() => toggle(p.id, b.id)}><Avatar bot={b} size={22} state="" label={false} />{b.name}{#if p.bots.includes(b.id)}<Icon name="check" />{/if}</button>{/each}</div>
      <p class="dim">{chosen ? `${store.primary?.name} gives them the work first.` : `None chosen: ${store.primary?.name} picks from everyone.`}</p>

      <h3>Files</h3>
      {#if p.files.length}<ul class="fl" role="list">{#each p.files as f (JSON.stringify(f))}<li><button type="button" class="link" onclick={() => onfile(f)}>{f.path}</button><button type="button" class="btn-icon" aria-label="Remove {f.path}" onclick={() => drop(p.id, f)}><Icon name="close" /></button></li>{/each}</ul>{/if}
      <button type="button" class="btn" onclick={onbrowse}><Icon name="folder" /> Browse files</button>
      <p class="ends"><button type="button" class="btn-ghost sm" onclick={() => { nameErr = ""; nameWas = typed = p.name; naming = true; }}>Rename</button><button type="button" class="btn-ghost sm" onclick={() => store.archiveProject(p, true)}>Archive</button></p>
    </aside>
  </div>
{/if}

<style>
  .t-error { color: var(--fail-ink); }
  ul { list-style: none; margin: 0; padding: 0; }
  .dim { color: var(--fg-dim); font-size: var(--t-sm); margin: 6px 0 0; }
  .pl { margin-top: 16px; border-top: 1px solid var(--line); }
  .pl > li { border-bottom: 1px solid var(--line); }
  .pl button, .rq li > button:first-child { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 60px; padding: 8px 6px; text-align: left; border-radius: var(--r-sm); }
  .pl button:hover, .rq li > button:first-child:enabled:hover { background: var(--bg-hover); }
  .pl button > :global(.ic) { flex: none; color: var(--fg-dim); }
  .t-main { flex: 1; min-width: 0; display: grid; gap: 2px; } .t-main b { font-weight: var(--w-semi); overflow-wrap: anywhere; } .t-main span { font-size: var(--t-sm); color: var(--fg-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pl-s { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 2px 12px; font-size: var(--t-sm); color: var(--fg-dim); }
  .need { color: var(--attn-ink); font-size: var(--t-sm); font-weight: var(--w-semi); white-space: nowrap; }
  .run { display: inline-flex; align-items: center; gap: 6px; font-size: var(--t-sm); color: var(--fg); white-space: nowrap; }
  .none { max-width: 46ch; padding: 12px 0 28px; } .none h2 { margin-top: 0; } .none p { margin: 0 0 16px; }
  .arch { margin-top: 20px; } .arch li { display: flex; align-items: center; justify-content: space-between; gap: 12px; max-width: 420px; padding: 4px 0; } .arch li span { min-width: 0; overflow-wrap: anywhere; }
  .field-switch { margin-top: 10px; }
  .up { margin-left: -10px; }
  .ph { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; margin: 4px 0 18px; }
  .ph h2 { margin: 0; font-size: var(--t-xl); font-weight: var(--w-bold); outline: none; overflow-wrap: anywhere; } .ph form { display: flex; flex-wrap: wrap; gap: 8px; } .ph form .input { flex: 1 1 200px; min-width: 0; } .ph form p { flex: 1 1 100%; margin: 0; }
  .pg { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 340px); gap: 36px; align-items: start; }
  h3 { margin: 22px 0 8px; font-size: var(--t-md); font-weight: var(--w-semi); } .pg > * > h3:first-child { margin-top: 0; } h3 .dim { font-weight: var(--w-reg); }
  .rq li { display: flex; align-items: center; gap: 4px; border-top: 1px solid var(--line); } .rq li > button:first-child { flex: 1; min-width: 0; }
  .fp { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0; } code { font-size: var(--t-sm); overflow-wrap: anywhere; }
  .fd { display: flex; flex-wrap: wrap; gap: 8px; } .fd .input { flex: 1 1 100%; min-width: 0; min-height: 40px; } .fd > :is(p, ul) { flex: 1 1 100%; margin: 0; }
  .fd ul { max-height: 300px; overflow: auto; } .fd li button { display: flex; justify-content: space-between; gap: 12px; width: 100%; min-height: 40px; padding: 4px 8px; text-align: left; align-items: center; border-radius: var(--r-xs); } .fd li button:hover { background: var(--bg-hover); } .fd li .dim { flex: none; margin: 0; }
  .notice { margin: 10px 0; overflow-wrap: anywhere; } .notice.calm { background: var(--bg-sunken); color: var(--fg); } .notice.calm > :global(.ic) { flex: none; color: var(--fg-dim); } .notice .btn { white-space: nowrap; flex: none; } .notice > :is(span, div) { flex: 1; min-width: 0; }
  .past { flex-wrap: wrap; } .past > span { flex: 1 1 calc(100% - 40px); } .past .btn { margin-left: 28px; } .past .btn-icon :global(.ic) { color: inherit; }
  .from { margin: 0 0 16px; } .from p { margin: 0; color: var(--fg); } .from p + p { margin-top: 6px; }
  .bt { display: flex; flex-wrap: wrap; gap: 6px; } .bt button { display: flex; align-items: center; gap: 7px; max-width: 100%; min-height: 34px; padding: 0 11px 0 6px; border-radius: var(--r-pill); box-shadow: inset 0 0 0 1px var(--line-strong); font-size: var(--t-sm); color: var(--fg-dim); } .bt button[aria-pressed="true"] { background: var(--bg-active); color: var(--fg); font-weight: var(--w-semi); } .bt button :global(.ic) { width: 14px; height: 14px; }
  .fl { margin-bottom: 8px; } .fl li { display: flex; align-items: center; justify-content: space-between; } .fl .link { min-width: 0; text-align: left; overflow-wrap: anywhere; } .ends { display: flex; flex-wrap: wrap; gap: 4px; margin: 26px 0 0 -10px; }
  @media (pointer: coarse) { .bt button, .fd li button, .fl .link, .up, .fp .btn-ghost, .ends .btn-ghost, .btn { min-height: var(--tap); } }
  @container main (max-width: 860px) { .pg { grid-template-columns: minmax(0, 1fr); gap: 28px; } .new-rq { width: 100%; justify-content: center; } }
  @media (max-width: 720px) { .input { font-size: 16px; min-height: 44px; } }
</style>
