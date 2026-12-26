<script lang="ts">
  import { store } from "../lib/store.svelte.ts";
  import { getRoutines } from "../lib/api.ts";
  import { cronWords, otherZone } from "../lib/cron.ts";
  import { plural } from "../lib/format.ts";
  import type { Routine } from "../lib/types.ts";
  import type { Resource } from "../lib/workspace.ts";
  import Icon from "./Icon.svelte";
  import Deliveries from "./Deliveries.svelte";
  import Files from "./Files.svelte";
  import Memory from "./Memory.svelte";
  import Conversation from "./Conversation.svelte";
  import ProjectsView from "./ProjectsView.svelte";
  import Flow from "./Flow.svelte";
  import RoutineEditor from "./RoutineEditor.svelte";

  const tabs = ["Projects","Deliveries","Files","Memory","Split view","Workflows"];
  const tab = $derived(store.workspaceTab);
  let bot = $state(store.file?.bot ?? store.activeId ?? "");
  let other = $state(store.bots.find(b=>b.id!==bot && !b.hidden)?.id ?? "");
  let error = $state(""), refresh = $state(0);
  let editor: RoutineEditor;
  let routines = $state<Routine[]>();
  const project = $derived(store.current);
  $effect(() => {
    let alive = true;
    void refresh;
    error = "";
    const ids = tab === "Split view" ? [bot,other] : tab === "Files" ? [bot] : [];
    for (const id of ids) if (store.bot(id)) store.loadConversation(id).catch(e=>{ if (alive) error=e.message; });
    if (tab==="Workflows" && bot) {
      routines = undefined;
      getRoutines(bot).then(r=>{if(alive) routines=r;},e=>{if(alive) error=e.message;});
    }
    return () => { alive=false; };
  });
  function open(f:Resource) { store.workspacePart("Files"); bot=f.bot; store.file=f; }
</script>
<main class="main view workspace" id="main">
  <header class="view-head">
    <button class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back"/></button>
    <div><h1>Workspace</h1><p class="view-sub">{store.projects ? `${plural(store.openProjects.length, "project")} · ` : ""}{plural(store.bots.length, "Bot")}</p></div>
  </header>
  <nav aria-label="Workspace sections">
    {#each tabs.filter((t) => t !== "Deliveries" || store.password) as item}<button aria-current={tab===item?"page":undefined} onclick={()=>store.workspacePart(item)}>{item}</button>{/each}
  </nav>
  <div class="view-body">
    {#if error}<p role="alert">{error} <button class="link" onclick={()=>refresh++}>Retry</button></p>{/if}
    {#if tab==="Projects"}
      <ProjectsView onfile={open} onbrowse={()=>store.workspacePart("Files")}/>
    {:else if tab==="Deliveries"}<Deliveries/>
    {:else}
      <div class="tools">
        <select aria-label="Workspace Bot" value={bot} onchange={e=>{
          if (e.currentTarget.value===other) other=bot;
          bot=e.currentTarget.value; store.file=null; store.artifact=null;
        }}>{#each store.bots as b}<option value={b.id}>{b.name}</option>{/each}</select>
        {#if tab==="Split view"}
          <select aria-label="Second Bot" bind:value={other}>{#each store.bots.filter(b=>b.id!==bot) as b}<option value={b.id}>{b.name}</option>{/each}</select>
        {/if}
      </div>
      {#if tab==="Files"}{#key bot}<Files {bot}/>{/key}
      {:else if tab==="Memory"}{#key bot}<Memory {bot}/>{/key}
      {:else if tab==="Split view"}
        {#if other}
          <div class="columns">{#each [bot,other] as id (id)}<div><h2>{store.bot(id)?.name}</h2><Conversation bot={id}/></div>{/each}</div>
        {:else}<p>Create a second Bot to open two chats.</p>{/if}
      {:else if tab==="Workflows"}
        <h2>Schedule for {store.bot(bot)?.name}</h2>
        <div class="tools">
          <button class="btn primary" onclick={()=>editor.open(bot)}><Icon name="plus"/> New workflow</button>
          <button class="btn" onclick={()=>editor.open(bot,undefined,true)}><Icon name="chart"/> Schedule report</button>
        </div>
        {#each routines ?? [] as r (r.id)}
          <button class="line" onclick={()=>editor.open(bot,r)}><Icon name="routine"/><strong>{r.name}</strong><span title={r.cron}>{cronWords(r.cron) ?? r.cron}{otherZone(r) ? " (server time)" : ""}</span> · {r.condition==="idle"?"When idle":r.condition==="clear"?"No pending questions":"Every run"} · {r.enabled?"On":"Paused"}</button>
        {:else}{#if routines}<p>No scheduled workflows for this Bot.</p>{/if}{/each}
        {#if project}
          <div class="tools"><select aria-label="Workflow project" value={project.id} onchange={e=>{store.lastProject=e.currentTarget.value;}}>{#each store.openProjects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</select></div>
          {#key project.id}<Flow {project}/>{/key}
        {:else}<p>Create a project and add worker Bots to build a multi-step workflow.</p>{/if}
      {/if}
    {/if}
  </div>
</main>
<RoutineEditor bind:this={editor} onchanged={()=>refresh++}/>
<style>
  nav { display:flex; gap:20px; margin:0 24px 18px; border-bottom:1px solid var(--line); overflow:auto; flex:none; }
  nav button { white-space:nowrap; padding:10px 0; color:var(--fg-dim); border-bottom:2px solid transparent; }
  nav button[aria-current] { color:var(--fg); border-color:var(--signal); }
  .columns { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:18px; }
  .columns > * { min-width:0; }
  @container main (max-width:680px) {
    .columns { grid-template-columns:1fr; }
    nav { margin-inline:16px; display:grid; grid-template-columns:repeat(3,1fr); gap:4px; border:none; }
    nav button { font-size:var(--t-sm); border:0; border-radius:var(--r-sm); }
    nav button[aria-current] { background:var(--bg-active); }
  }
</style>
