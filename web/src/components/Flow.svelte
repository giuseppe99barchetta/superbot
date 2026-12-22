<script lang="ts">
  import {untrack} from "svelte";
  import {store} from "../lib/store.svelte.ts";
  import {ask} from "../lib/confirm.svelte.ts";
  import type {Project,Step} from "../lib/workspace.ts";
  import Icon from "./Icon.svelte";
  let {project}: {project:Project}=$props();
  const workers=$derived(store.bots.filter(b=>!b.primary && !b.hidden && project.bots.includes(b.id)));
  const empty=(after:number):Step=>({instruction:"",bot:"",after});
  const shown=(plan:Step[]|null)=>JSON.stringify(plan?.length?plan:[empty(-1)]);
  const flow=$derived(store.flows[project.id]); // sent to run and not settled yet, also from before this page was closed
  const left=untrack(()=>flow && !flow.edited ? flow : null); // its steps come back with their base, never with the server's newer plan
  let base=$state(left ? left.base : shown(untrack(()=>project.plan))); // the server's plan these steps come from
  let steps=$state<Step[]>(JSON.parse(left ? left.plan : untrack(()=>base))), saving=$state(false), error=$state("");
  const busy=$derived(saving || !!flow?.busy);
  $effect(()=>{ if(flow) flow.edited=JSON.stringify(steps)!==flow.plan; });
  // Changed on another device while nothing is changed here: follow it.
  $effect(()=>{ const now=shown(project.plan); untrack(()=>{ if(!busy && now!==base && JSON.stringify(steps)===base){ steps=JSON.parse(now); base=now; } }); });
  let lastRun=$state<number[]>([]), submitted=$state("");
  const samePlan=$derived(submitted===JSON.stringify(steps));
  const arcs=$derived(steps.some((s,i)=>s.after>=0 && s.after<i-1));
  async function save(){
    const {id,name}=project, plan=$state.snapshot(steps), mine=JSON.stringify(plan);
    let other=""; // what someone else saved since these steps were read
    const put=()=>store.editProject(id,p=>{
      const now=shown(p.plan);
      if(now!==base && now!==other && now!==mine){ other=now; return null; }
      return {plan};
    });
    saving=true; error="";
    try {
      let done=await put();
      while(!done){
        if(!await ask({title:`Replace the workflow of ${name}?`,text:"It was changed on another device since you opened it here.",ok:"Replace with mine",cancel:"Keep editing"})) return;
        done=await put();
      }
      base=mine; if(store.flows[id]) store.flows[id].base=mine; // also when this page closed meanwhile
      store.toast("Workflow saved.");
    } catch(e) { error=e instanceof Error?e.message:String(e); } finally { saving=false; }
  }
  function remove(i:number){
    steps.splice(i,1);
    for(const s of steps) if(s.after===i) s.after=-1; else if(s.after>i) s.after--;
  }
  async function run(){
    if (busy) return;
    error="";
    // Bots and notes are the project's: the server reads them.
    const sent=$state.snapshot(steps), tasks=await store.runFlow(project.id,sent,base);
    if(!tasks) return;
    lastRun=tasks; submitted=JSON.stringify(sent);
    store.toast("Workflow queued · "+tasks.map(n=>"#"+n).join(", "),{label:"Watch",run:()=>store.bridge("tasks")});
    store.loadBoard();
  }
</script>

<section>
  <h2>{project.name} · Workflow</h2>
  {#if !store.password}<p>Sign in on a password-protected server to run delegated tasks.</p>
  {:else if !workers.length}<p>Add a visible worker Bot to this project. The lead Bot receives the results.</p>
  {:else}
    <p>Auto picks the least busy member when queued. Connected steps receive the preceding result. The lead Bot gets the replies.</p>
    <div class="graph" class:arcs style:--count={steps.length}>
      {#each steps as step,i}
        <article class:linked={i>0 && step.after===i-1}>
          {#if step.after>=0 && step.after<i-1}
            {@const span=i-step.after}
            <div class="arc" aria-hidden="true" style:width={"calc("+span*100+"% + "+span*30+"px)"} style:height={12+span*4+"px"}></div>
          {/if}
          <div class="tools">
            <b>{i+1}</b>
            <select aria-label="Step {i+1} worker" disabled={busy} bind:value={step.bot}>
              <option value="">Auto assign</option>
              {#each workers as worker}<option value={worker.id}>{worker.name}</option>{/each}
            </select>
            {#if steps.length>1}<button class="btn-icon sm" aria-label="Remove step {i+1}" disabled={busy} onclick={()=>remove(i)}><Icon name="close"/></button>{/if}
          </div>
          <select aria-label="Step {i+1} input" disabled={busy} bind:value={step.after}>
            <option value={-1}>Start immediately</option>
            {#each steps.slice(0,i) as _,j}<option value={j}>After step {j+1}</option>{/each}
          </select>
          <textarea class="input" placeholder="What should this Bot do?" aria-label="Step {i+1} instructions" rows="4" maxlength="8000" disabled={busy} bind:value={step.instruction}></textarea>
          {#if samePlan && lastRun[i]}
            {@const task=store.board?.find(t=>t.id===lastRun[i])}
            <button class="btn-ghost sm" onclick={()=>store.openTask(lastRun[i])}>#{lastRun[i]} · {task?.botName??"Task"} · {task?.status??"Open"}</button>
          {/if}
        </article>
      {/each}
    </div>
    <div class="tools">
      <button class="btn" disabled={busy || steps.length>=16} onclick={()=>steps.push(empty(steps.length-1))}><Icon name="plus"/> Add step</button>
      <button class="btn" disabled={busy} onclick={save}>Save</button>
      <button class="btn primary" disabled={busy || steps.some(s=>!s.instruction.trim() || (s.bot && !workers.some(b=>b.id===s.bot)))} onclick={run}>Run {steps.length} {steps.length===1?"step":"steps"}</button>
    </div>
    {#if project.notes}<small>All steps receive the project’s notes.</small>{/if}
    {#if error || (flow?.error && !flow.edited)}<p role="alert">{error || flow?.error}</p>{/if}
  {/if}
</section>
<style>
  .graph { display:flex; gap:30px; overflow:auto; padding:4px 2px 18px; }
  .graph.arcs { padding-top:calc(16px + var(--count,16)*4px); }
  .arc { position:absolute; right:50%; bottom:100%; pointer-events:none; border:1px solid var(--fg-faint); border-bottom:none; border-radius:10px 10px 0 0; }
  .arc::after { content:""; position:absolute; bottom:1px; right:-4px; width:6px; height:6px; border:solid var(--fg-faint); border-width:0 1px 1px 0; transform:rotate(45deg); }
  article { flex:0 0 min(260px,92%); min-width:0; border-radius:var(--r-md); background:var(--bg-raised); padding:14px; box-shadow:var(--edge),var(--lift); position:relative; }
  article.linked::before { content:"→"; position:absolute; left:-24px; top:44%; color:var(--fg-dim); font-size:20px; }
  b { background:var(--signal); color:var(--on-signal); border-radius:50%; width:24px; height:24px; display:grid; place-items:center; }
  select { flex:1; }
  article>select, textarea.input { display:block; width:100%; }
  textarea.input { margin-top:10px; height:auto; resize:vertical; }
  section { border-bottom:1px solid var(--line); padding-bottom:14px; }
</style>
