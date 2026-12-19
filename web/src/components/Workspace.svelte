<script lang="ts">
  import { store } from "../lib/store.svelte.ts";
  import { getRoutines } from "../lib/api.ts";
  import type { Routine } from "../lib/types.ts";
  import type { Project } from "../lib/workspace.ts";
  import Icon from "./Icon.svelte";
  import Avatar from "./Avatar.svelte";
  import Files from "./Files.svelte";
  import Memory from "./Memory.svelte";
  import Conversation from "./Conversation.svelte";
  import Room from "./Room.svelte";
  import ProjectCopies from "./ProjectCopies.svelte";
  import Mission from "./Mission.svelte";
  import Flow from "./Flow.svelte";
  import RoutineEditor from "./RoutineEditor.svelte";

  const tabs = ["Projects","Files","Memory","Split view","Activity","Workflows"];
  const tab = $derived(store.workspaceTab);
  let name = $state(""), bot = $state(store.file?.bot ?? store.activeId ?? "");
  let other = $state(store.bots.find(b=>b.id!==bot && !b.hidden)?.id ?? "");
  let error = $state(""), refresh = $state(0);
  let editor: RoutineEditor;
  let routines = $state<Routine[]>();
  const project = $derived(store.projects.find(p => p.name===store.project) ?? store.projects[0]);
  const tasks = $derived(store.board ?? []);
  const events = $derived(tasks.flatMap(t => [
    {id:t.id,at:t.createdAt,text:"Queued",task:t},
    ...(t.startedAt ? [{id:t.id,at:t.startedAt,text:"Started",task:t}] : []),
    ...(t.finishedAt ? [{id:t.id,at:t.finishedAt,text:t.status,task:t}] : [])
  ]).sort((a,b) => b.at-a.at));
  $effect(() => {
    if (!store.project && project) store.project = project.name;
  });
  $effect(() => {
    let alive = true;
    void refresh;
    error = "";
    const ids = tab === "Projects" ? project?.bots ?? [] : tab === "Split view" ? [bot,other] : tab === "Files" ? [bot] : [];
    for (const id of ids) if (store.bot(id)) store.loadConversation(id).catch(e=>{ if (alive) error=e.message; });
    if (tab==="Workflows" && bot) {
      routines = undefined;
      getRoutines(bot).then(r=>{if(alive) routines=r;},e=>{if(alive) error=e.message;});
    }
    return () => { alive=false; };
  });
  function add() {
    const title = name.trim();
    if (!title || store.projects.some(p=>p.name.toLowerCase()===title.toLowerCase())) return;
    store.projects.push({name:title,bots:[],files:[],tasks:[]});
    store.project=title; name=""; store.saveProjects();
  }
  function remove(p:Project) {
    store.projects=store.projects.filter(x=>x!==p);
    store.project=""; store.saveProjects();
    store.toast("Project removed. Chats and files kept.",{label:"Undo",run:()=>{
      if (!store.projects.some(x=>x.name===p.name)) {store.projects.push(p); store.project=p.name; store.saveProjects();}
    }});
  }
  function change(tab:string) {
    store.file=null; store.artifact=null; store.workspaceTab=tab;
  }
</script>
<main class="main view workspace" id="main">
  <header class="view-head">
    <button class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back"/></button>
    <div><h1>Workspace</h1><p class="view-sub">{store.projects.length} {store.projects.length===1?"project":"projects"} · {store.bots.length} Bots</p></div>
    {#if tab==="Projects" && store.password}<ProjectCopies {project}/>{/if}
  </header>
  <nav aria-label="Workspace sections">
    {#each tabs as item}<button aria-current={tab===item?"page":undefined} onclick={()=>change(item)}>{item}</button>{/each}
  </nav>
  <div class="view-body">
    {#if error}<p role="alert">{error} <button class="link" onclick={()=>refresh++}>Retry</button></p>{/if}
    {#if tab==="Projects"}
      <form class="tools projects" onsubmit={e=>{e.preventDefault();add();}}>
        {#if project}<select aria-label="Current project" bind:value={store.project}>{#each store.projects as p}<option value={p.name}>{p.name}</option>{/each}</select>{/if}
        <input class="input" aria-label="New project name" placeholder="Project name" maxlength="60" bind:value={name}/>
        <button class="btn primary" disabled={!name.trim() || store.projects.some(p=>p.name.toLowerCase()===name.trim().toLowerCase())}><Icon name="plus"/> New project</button>
      </form>
      {#if project}
        <div class="columns" class:chat-first={project.bots.length>0}>
          <section>
            <div class="tools"><h2>{project.name}</h2><button class="btn-ghost sm" onclick={()=>remove(project)}>Remove</button></div>
            <p>Membership and shortcuts are saved on this browser.</p>
            {#each store.bots as b (b.id)}
              <label class="line"><input type="checkbox" checked={project.bots.includes(b.id)} onchange={e=>{
                project.bots=e.currentTarget.checked?[...project.bots,b.id]:project.bots.filter(id=>id!==b.id); store.saveProjects();
              }}/><Avatar bot={b} size={28} label={false}/>{b.name}</label>
            {/each}
            <h2>Shared memory</h2>
            <p>Included in new project messages and workflow steps. Save a server copy to use these notes on another device.</p>
            <textarea class="input notes" aria-label="Project memory" placeholder="Goals, constraints, decisions…" rows="5" maxlength="8000" value={project.memory??""}
              oninput={e=>{project.memory=e.currentTarget.value;store.saveProjects();}}></textarea>
            <h2>Files</h2>
            {#each project.files as f,i}
              <div class="tools"><button class="link" onclick={()=>{change("Files");bot=f.bot;store.file=f;}}>{f.path}</button>
                <button class="btn-icon" aria-label="Remove file shortcut" onclick={()=>{project.files.splice(i,1);store.saveProjects();}}><Icon name="close"/></button></div>
            {/each}
            <button class="btn" onclick={()=>change("Files")}><Icon name="folder"/> Browse files</button>
            <h2>Tasks</h2>
            <select aria-label="Add task" onchange={e=>{const id=Number(e.currentTarget.value);if(id && !project.tasks.includes(id))project.tasks.push(id);store.saveProjects();e.currentTarget.value="";}}>
              <option value="">Link recent task…</option>
              {#each tasks as t}<option value={String(t.id)}>#{t.id} {t.title || t.text}</option>{/each}
            </select>
            {#each project.tasks as id,i}
              <div class="tools"><button class="link" onclick={()=>store.openTask(id)}>#{id} {tasks.find(t=>t.id===id)?.title || "Open task"}</button>
              <button class="btn-icon" aria-label="Unlink task" onclick={()=>{project.tasks.splice(i,1);store.saveProjects();}}><Icon name="close"/></button></div>
            {/each}
          </section>
          <section>{#key project.name}<Room {project}/>{/key}</section>
        </div>
      {:else}
        <section class="intro"><Icon name="folder"/><h2>Bring your team together</h2><p>Create a project to group Bots, share a conversation and keep related tasks and files together.</p></section>
      {/if}
    {:else if tab==="Activity"}
      <Mission/>
      <h2>Task activity · Last 24 hours</h2>
      {#if store.boardFailed}<button class="btn" onclick={()=>store.loadBoard()}>Retry loading tasks</button>
      {:else if !store.board}<div class="skeleton" role="status" aria-label="Loading tasks"></div>{/if}
      {#each events as event}
        <button class="line" onclick={()=>store.openTask(event.id)}><time>{new Date(event.at).toLocaleTimeString()}</time><strong>{event.task.botName}</strong>{event.text} · {event.task.title || "#"+event.id}</button>
      {:else}{#if store.board}<p>No recent activity.</p>{/if}{/each}
    {:else}
      <div class="tools">
        <select aria-label="Workspace Bot" value={bot} onchange={e=>{
          if (e.currentTarget.value===other) other=bot;
          bot=e.currentTarget.value; change(tab);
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
          <button class="line" onclick={()=>editor.open(bot,r)}><Icon name="routine"/><strong>{r.name}</strong>{r.cron} · {r.condition==="idle"?"When idle":r.condition==="clear"?"No pending questions":"Every run"} · {r.enabled?"On":"Paused"}</button>
        {:else}{#if routines}<p>No scheduled workflows for this Bot.</p>{/if}{/each}
        {#if project}
          <div class="tools"><select aria-label="Workflow project" bind:value={store.project}>{#each store.projects as p}<option value={p.name}>{p.name}</option>{/each}</select></div>
          {#key project.name}<Flow {project}/>{/key}
        {:else}<p>Create a project and add worker Bots to build a multi-step workflow.</p>{/if}
      {/if}
    {/if}
  </div>
</main>
<RoutineEditor bind:this={editor} onchanged={()=>refresh++}/>
<style>
  textarea.notes { width:100%; min-height:110px; resize:vertical; }
  nav { display:flex; gap:20px; margin:0 24px 18px; border-bottom:1px solid var(--line); overflow:auto; flex:none; }
  nav button { white-space:nowrap; padding:10px 0; color:var(--fg-dim); border-bottom:2px solid transparent; }
  nav button[aria-current] { color:var(--fg); border-color:var(--signal); }
  .columns { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:18px; }
  .columns > * { min-width:0; }
  section { background:var(--bg-raised); padding:18px; border-radius:var(--r-lg); box-shadow:var(--edge),var(--lift); overflow-wrap:anywhere; }
  .intro { padding:60px 20px; text-align:center; }
  .intro :global(svg) { width:42px; height:42px; color:var(--fg-dim); }
  .intro p { max-width:42ch; margin:auto; }
  time { color:var(--fg-dim); font-size:var(--t-sm); }
  @container main (max-width:680px) {
    .columns { grid-template-columns:1fr; }
    .chat-first section:last-child { order:-1; }
    nav { margin-inline:16px; display:grid; grid-template-columns:repeat(3,1fr); gap:4px; border:none; }
    nav button { font-size:var(--t-sm); border:0; border-radius:var(--r-sm); }
    nav button[aria-current] { background:var(--bg-active); }
    .projects input.input { flex:1 1 100px; width:0; }
    .projects select { max-width:32%; }
    .projects .btn { padding-inline:8px; }
    .projects .btn :global(svg) { display:none; }
    section { padding:14px; }
  }
</style>
