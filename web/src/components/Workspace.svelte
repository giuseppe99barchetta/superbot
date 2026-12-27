<script lang="ts">
  import { store, whenBack } from "../lib/store.svelte.ts";
  import { getRoutines } from "../lib/api.ts";
  import { CONDITIONS, scheduleWords } from "../lib/cron.ts";
  import { plural } from "../lib/format.ts";
  import type { Routine } from "../lib/types.ts";
  import type { Resource } from "../lib/workspace.ts";
  import Icon from "./Icon.svelte";
  import Deliveries from "./Deliveries.svelte";
  import Pages from "./Pages.svelte";
  import Avatar from "./Avatar.svelte";
  import { memoryDraft } from "../lib/drafts.svelte.ts";
  import Files from "./Files.svelte";
  import Memory from "./Memory.svelte";
  import Conversation from "./Conversation.svelte";
  import ProjectsView from "./ProjectsView.svelte";
  import Flow from "./Flow.svelte";
  import RoutineEditor from "./RoutineEditor.svelte";

  const tabs = ["Projects","Deliveries","Pages","Files","Memory","Split view","Workflows"];
  const tab = $derived(store.workspaceTab);
  let bot = $state(store.file?.bot ?? store.activeId ?? "");
  let other = $state("");
  // The other column of Split view: never the first one's Bot, which Files and Workflows can change too.
  const second = $derived(other && other !== bot ? other : store.bots.find((b) => b.id !== bot && !b.hidden)?.id ?? "");
  let error = $state(""), refresh = $state(0);
  let editor: RoutineEditor;
  let routines = $state<Routine[]>();
  const project = $derived(store.current);
  const shown = $derived(store.bots.filter((b) => !b.hidden)), hidden = $derived(store.bots.filter((b) => b.hidden));
  // Memory: a wide window always has one open (the chat's Bot first); a phone shows the list until one is picked.
  const memory = $derived(store.bot(store.memoryBot ?? (store.phone ? null : bot)));
  function first(id: string) { other = id === second ? bot : second; bot = id; }
  $effect(() => {
    let alive = true;
    void refresh;
    error = "";
    const ids = tab === "Split view" ? [bot,second] : tab === "Files" ? [bot] : [];
    for (const id of ids) if (store.bot(id)) store.loadConversation(id).catch(e=>{ if (alive) error=e.message; });
    if (tab==="Workflows" && bot) {
      routines = undefined;
      getRoutines(bot).then(r=>{if(alive) routines=r;},e=>{if(alive) error=e.message;});
    }
    return () => { alive=false; };
  });
  whenBack(() => error, () => refresh++);
  function open(f:Resource) { store.workspacePart("Files"); bot=f.bot; store.file=f; }
</script>
{#snippet options(skip = "")}
  {#each shown.filter((b) => b.id !== skip) as b (b.id)}<option value={b.id}>{b.name}</option>{/each}
  {#if hidden.some((b) => b.id !== skip)}<optgroup label="Hidden">{#each hidden.filter((b) => b.id !== skip) as b (b.id)}<option value={b.id}>{b.name}</option>{/each}</optgroup>{/if}
{/snippet}
{#snippet rows(list: typeof store.bots)}
  <ul>
    {#each list as b (b.id)}
      <li><button type="button" aria-current={memory?.id === b.id ? "true" : undefined} onclick={() => store.openMemory(b.id)}>
        <Avatar bot={b} size={28} state="" label={false}/><span class="n">{b.name}</span>
        {#if memoryDraft[b.id]}<small>Not saved</small>{/if}
      </button></li>
    {/each}
  </ul>
{/snippet}
<main class="main view workspace" id="main">
  <header class="view-head">
    <button class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back"/></button>
    <div><h1>Workspace</h1><p class="view-sub">{store.projects ? `${plural(store.openProjects.length, "project")} · ` : ""}{plural(store.bots.length, "Bot")}</p></div>
  </header>
  <nav aria-label="Workspace sections">
    {#each tabs.filter((t) => (t !== "Deliveries" && t !== "Pages") || store.password) as item}<button aria-current={tab===item?"page":undefined} onclick={()=>store.workspacePart(item)}>{item}</button>{/each}
  </nav>
  <div class="view-body">
    {#if error}<p role="alert">{error}. <button type="button" class="link" onclick={()=>refresh++}>Try again</button></p>{/if}
    {#if tab==="Projects"}
      <ProjectsView onfile={open} onbrowse={()=>store.workspacePart("Files")}/>
    {:else if tab==="Deliveries"}<Deliveries/>
    {:else if tab==="Pages"}<Pages/>
    {:else if tab==="Files"}<Files bind:bot/>
    {:else if tab==="Memory"}
      <div class="memory">
        {#if !store.phone || !memory}
          <div class="bots">
            {@render rows(shown)}
            {#if hidden.length}<h2>Hidden</h2>{@render rows(hidden)}{/if}
          </div>
        {/if}
        {#if memory}<section aria-label="Memory of {memory.name}"><h2>{memory.name}</h2>{#key memory.id}<Memory bot={memory.id}/>{/key}</section>{/if}
      </div>
    {:else}
      {#if tab==="Split view"}
        {#if second}
          <div class="columns">
            <div><select class="input who" aria-label="First Bot" value={bot} onchange={(e) => first(e.currentTarget.value)}>{@render options()}</select>{#key bot}<Conversation bot={bot}/>{/key}</div>
            <div><select class="input who" aria-label="Second Bot" value={second} onchange={(e) => (other = e.currentTarget.value)}>{@render options(bot)}</select>{#key second}<Conversation bot={second}/>{/key}</div>
          </div>
        {:else}<p>Create a second Bot to open two chats.</p>{/if}
      {:else if tab==="Workflows"}
        <h2 class="sched"><label for="sched-bot">Schedule for</label> <select id="sched-bot" class="input who" bind:value={bot}>{@render options()}</select></h2>
        <div class="tools">
          <button class="btn primary" onclick={()=>editor.open(bot)}><Icon name="plus"/> New workflow</button>
          <button class="btn" onclick={()=>editor.open(bot,undefined,true)}><Icon name="chart"/> Schedule report</button>
        </div>
        {#each routines ?? [] as r (r.id)}
          <button class="line" onclick={()=>editor.open(bot,r)}><Icon name="routine"/><strong>{r.name}</strong><span title={r.cron}>{scheduleWords(r) ?? r.cron}</span>{#if r.once_at==null}{" · "}{CONDITIONS[r.condition ?? "always"]}{/if}{#if r.check_error}{" · "}<span class="bad">the command doesn't work</span>{/if} · {r.enabled?"On":r.once_at!=null&&r.once_at<Date.now()?"Over":"Paused"}</button>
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
  .line .bad { color:var(--fail-ink); }
  nav { display:flex; gap:20px; margin:0 24px 18px; border-bottom:1px solid var(--line); overflow:auto; flex:none; }
  nav button { white-space:nowrap; padding:10px 0; color:var(--fg-dim); border-bottom:2px solid transparent; }
  nav button[aria-current] { color:var(--fg); border-color:var(--signal); }
  .columns { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:18px; }
  .columns > * { min-width:0; }
  .who { max-width:100%; margin-bottom:8px; font-weight:var(--w-semi); }
  .sched { display:flex; flex-wrap:wrap; align-items:center; gap:8px; } .sched .who { margin:0; }
  .memory { display:grid; grid-template-columns:200px minmax(0,1fr); gap:24px; align-items:start; }
  .memory > * { min-width:0; }
  .memory h2 { margin-top:0; }
  .bots ul { list-style:none; margin:0; padding:0; display:grid; gap:2px; }
  .bots h2 { margin:12px 0 4px; font-size:var(--t-xs); color:var(--fg-dim); }
  .bots button { display:flex; align-items:center; gap:10px; width:100%; min-height:var(--tap); padding:4px 8px; border-radius:var(--r-sm); text-align:left; }
  .bots button:hover { background:var(--bg-hover); }
  .bots button[aria-current] { background:var(--bg-active); }
  .bots .n { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .bots small { flex:none; color:var(--fg-dim); }
  @container main (max-width:680px) {
    .columns, .memory { grid-template-columns:minmax(0,1fr); }
    nav { margin-inline:16px; display:grid; grid-template-columns:repeat(auto-fit,minmax(max(4.1rem,22%),1fr)); gap:4px; border:none; }
    nav button { min-height:var(--tap); font-size:var(--t-sm); border:0; border-radius:var(--r-sm); }
    nav button[aria-current] { background:var(--bg-active); }
  }
</style>
