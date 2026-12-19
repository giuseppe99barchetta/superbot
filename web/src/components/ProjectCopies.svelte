<script lang="ts">
  import { api, get } from "../lib/api.ts";
  import { store } from "../lib/store.svelte.ts";
  import type { Project } from "../lib/workspace.ts";
  import Icon from "./Icon.svelte";
  import { ask } from "../lib/confirm.svelte.ts";

  type Copy = {project:Project; revision:string; updated:number};
  let { project }: { project?:Project } = $props();
  let dialog: HTMLDialogElement;
  let copies = $state<Copy[]>([]);
  let error = $state(""), busy = $state(false), notice = $state("");
  const existing = $derived(copies.find(c => c.project.name === project?.name));

  async function run(action:()=>Promise<void>) {
    if (busy) return;
    busy = true; error = ""; notice = "";
    try { await action(); }
    catch (e) { error = e instanceof Error ? e.message : String(e); }
    finally { busy = false; }
  }
  function refresh() {
    return run(async () => { copies = await get<Copy[]>("/api/projects"); });
  }
  async function publish() {
    if (!project || (existing && !await ask({ title: "Replace the server copy of "+project.name+"?", text: "The server keeps the current local version instead.", ok: "Replace server copy" }))) return;
    const body = {project, revision:existing?.revision};
    run(async () => {
      const updated = await api<Copy>("PUT","/api/projects",body);
      copies = [updated,...copies.filter(c=>c.project.name!==updated.project.name)];
      notice = "Saved "+updated.project.name+" to this server.";
    });
  }
  async function restore(copy:Copy) {
    const p = copy.project;
    const idx = store.projects.findIndex(local=>local.name.toLowerCase()===p.name.toLowerCase());
    const previous = store.projects[idx];
    if (previous && !await ask({ title: "Replace your local copy of "+previous.name+"?", text: "You can undo this right after.", ok: "Replace local copy" })) return;
    const next = $state.snapshot(p);
    if (previous) store.projects[idx] = next;
    else store.projects.push(next);
    store.project = next.name;
    store.saveProjects();
    dialog.close();
    if (previous) store.toast("Local copy replaced", {label:"Undo",run:()=>{
      const i = store.projects.findIndex(x=>x.name===next.name);
      if (i<0 || JSON.stringify(store.projects[i])!==JSON.stringify(p)) { store.toast("Project changed since import."); return; }
      store.projects[i]=previous; store.project=previous.name; store.saveProjects();
    }});
  }
  async function remove(copy:Copy) {
    const name=copy.project.name;
    if (!await ask({ title: "Delete the server copy of "+name+"?", text: "Local copies and chats stay.", ok: "Delete server copy", danger: true })) return;
    run(async () => {
      await api("DELETE","/api/projects",{name,revision:copy.revision});
      copies=copies.filter(c=>c.revision!==copy.revision);
      notice="Server copy deleted.";
    });
  }
</script>

<button type="button" class="btn-ghost sm" onclick={()=>{dialog.showModal(); refresh();}}><Icon name="folder"/> Server copies</button>
<dialog bind:this={dialog} class="dlg" aria-labelledby="copies-title" oncancel={e=>{if(busy)e.preventDefault();}}>
  <header><h2 id="copies-title">Server copies</h2>
    <button class="btn-icon" aria-label="Close server copies" disabled={busy} onclick={()=>dialog.close()}><Icon name="close"/></button>
  </header>
  <p>Save project notes, members, task links and file paths for your other devices. Changes stay local until you save again.</p>
  <div class="tools">
    {#if project}<button class="btn primary" disabled={busy || !!error} onclick={publish}>{existing?"Update":"Save"} {project.name}</button>{/if}
    <button class="btn" disabled={busy} onclick={refresh}>Refresh</button>
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if notice}<p role="status">{notice}</p>{/if}
  {#if busy}<div class="skeleton" role="status" aria-label="Updating server copies"></div>
  {:else}
    {#each copies as copy (copy.revision)}
      {@const p=copy.project}
      <section>
        <strong>{p.name}</strong> · <small>{new Date(copy.updated).toLocaleString()}</small>
        <p>{p.bots.map(id=>store.bot(id)?.name ?? "Deleted Bot").join(", ") || "No Bots"} · {p.tasks.length} tasks · {p.files.length} files</p>
        <button class="btn" onclick={()=>restore(copy)}>Load on this device</button>
        <button class="btn-ghost" onclick={()=>remove(copy)}>Delete server copy</button>
      </section>
    {:else}{#if !error}<p>No saved projects on this server yet.</p>{/if}{/each}
  {/if}
</dialog>
<style>
  dialog.dlg { padding:22px; max-height:80dvh; overflow:auto; overflow-wrap:anywhere; }
  section { border-top:1px solid var(--line); padding-block:14px; }
  p, small { color:var(--fg-dim); }
</style>
