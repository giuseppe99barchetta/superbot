<script lang="ts">
  import {store} from "../lib/store.svelte.ts";
  import {getUsage} from "../lib/api.ts";
  import {tokens,duration,costText,sumCost} from "../lib/format.ts";
  import {taskDraft} from "../lib/taskdraft.svelte.ts";
  import type {UsageRow} from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";

  let usage=$state<UsageRow[]>(), error=$state(""), refresh=$state(0);
  let filter=$state("");
  $effect(()=>{
    void refresh;
    let alive=true;
    const load=()=>getUsage(Date.now()-86400000).then(rows=>{if(alive){usage=rows;error="";}},e=>{if(alive)error=e.message;});
    load();
    const timer=setInterval(()=>{if(!document.hidden){load();store.loadBoard();}},30000);
    return ()=>{alive=false;clearInterval(timer);};
  });
  const tasks=$derived(store.board??[]);
  const live=$derived(tasks.filter(t=>!t.finishedAt && (!filter || t.bot===filter || t.asker===filter)));
  const traffic=$derived(store.execution.filter(e=>!filter || e.bot===filter));
  const chats=$derived(store.bots.filter(b=>b.working && (!filter || filter===b.id)));
  const stats=$derived(store.bots.filter(b=>!filter || b.id===filter).map(bot=>{
    const rows=(usage??[]).filter(r=>r.botId===bot.id);
    const finished=tasks.filter(t=>t.bot===bot.id && t.finishedAt);
    const timed=finished.filter(t=>t.startedAt);
    const ms=timed.reduce((n,t)=>n+t.finishedAt!-t.startedAt!,0);
    const done=finished.filter(t=>t.status==="done").length;
    return {bot,done,total:finished.length,mean:timed.length?duration(ms/timed.length):"—",
      runs:rows.reduce((n,r)=>n+r.runs,0),input:rows.reduce((n,r)=>n+r.input,0),output:rows.reduce((n,r)=>n+r.output,0),
      cost:costText(sumCost(rows.map(r=>r.costUsd)),sumCost(rows.map(r=>r.costUnverifiedUsd)))||"—",
      unknown:rows.reduce((n,r)=>n+(r.costUnknownRuns??0),0)};
  }));
</script>
<div class="tools">
  <h2>Mission Control</h2>
  <select aria-label="Monitor Bot" bind:value={filter}><option value="">All Bots</option>{#each store.bots as b}<option value={b.id}>{b.name}</option>{/each}</select>
  <button class="btn-icon" aria-label="Refresh usage" onclick={()=>{refresh++;store.loadBoard();}}><Icon name="retry"/></button>
</div>
{#each live as t (t.id)}
  <article>
    <div class="chain">
      <span>{store.bot(t.asker)?.name??"Deleted Bot"}</span>
      <span class="wire" class:moving={t.status==="running"}></span>
      <strong>{t.botName}</strong>
      <button class="btn" onclick={()=>store.openTask(t.id)}>#{t.id} · {t.phase||t.status}</button>
    </div>
    <p>{t.title || t.text}</p>
    {#if t.after}<button class="link" onclick={()=>store.openTask(t.after!)}>{t.waitsFor?"Waiting for":"Follows"} #{t.after}</button>{/if}
    {#if taskDraft[t.id]??t.draft}<pre>{(taskDraft[t.id]??t.draft??"").slice(-1800)}</pre>{/if}
  </article>
{:else}{#if !chats.length}<p>No active delegations.</p>{/if}{/each}
{#each chats as b (b.id)}
  <article>
    <div class="chain"><Avatar bot={b} size={28}/><strong>{b.name}</strong><span>{b.status||"Working"}</span>
      <button class="btn" onclick={()=>store.openChat(b.id)}>Open chat</button>
    </div>
    {#if store.drafts[b.id]}<pre>{store.drafts[b.id]?.slice(-1800)}</pre>{/if}
  </article>
{/each}
<details open>
  <summary>Live execution log · This session</summary>
  <div class="feed">
    {#each traffic as event}
      <div><time>{new Date(event.at).toLocaleTimeString()}</time><b>{store.bot(event.bot)?.name}</b>
        {#if event.task}<button class="link" onclick={()=>store.openTask(event.task!)}>#{event.task}</button>{/if}
        {event.text}
      </div>
    {:else}<p>Waiting for a task or chat update.</p>{/each}
  </div>
</details>
<h2>Performance · Last 24 hours</h2>
<p>Recorded usage and API-equivalent cost. Task completion includes up to 1,000 recent finished tasks.</p>
{#if error}<p role="alert">{error}</p>{:else if !usage}<div class="skeleton"></div>
{:else}
  <div class="table-wrap">
    <table>
      <thead><tr><th>Bot</th><th>Done</th><th>Avg time</th><th>Runs</th><th>In / out</th><th>Cost</th></tr></thead>
      <tbody>{#each stats as s}
        <tr><th><button onclick={()=>store.openChat(s.bot.id)}><Avatar bot={s.bot} size={26} label={false}/>{s.bot.name}</button></th>
          <td>{s.done} / {s.total}{#if s.total}<progress aria-label="Completed tasks" value={s.done} max={s.total}></progress>{/if}</td>
          <td>{s.mean}</td><td>{s.runs}</td><td>{tokens(s.input)} / {tokens(s.output)}</td>
          <td>{s.cost}{#if s.unknown}<small> · {s.unknown} unknown</small>{/if}</td></tr>
      {/each}</tbody>
    </table>
  </div>
{/if}
<style>
  article { padding:16px; border-radius:var(--r-md); box-shadow:var(--edge),var(--lift); background:var(--bg-raised); margin:10px 0; overflow-wrap:anywhere; }
  article p { margin:8px 0 0; }
  .chain, th button, .feed div { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
  .wire { flex:1; min-width:36px; max-width:110px; height:2px; position:relative; background:var(--line); }
  .wire::after { content:""; position:absolute; right:0; top:-2px; width:6px; height:6px; background:var(--signal); border-radius:50%; }
  @media (prefers-reduced-motion:no-preference) { :global(html:not([data-motion-off])) .moving::after { animation:flow 1.8s linear infinite; } }
  @keyframes flow { from {right:95%} to {right:0} }
  pre,.feed { font-size:var(--t-sm); background:var(--bg-sunken); padding:12px; border-radius:var(--r-sm); overflow:auto; max-height:190px; white-space:pre-wrap; overflow-wrap:anywhere; }
  .feed div { padding:4px; }
  time,th { color:var(--fg-dim); }
  .table-wrap { overflow:auto; }
  table { width:100%; text-align:left; font-variant-numeric:tabular-nums; border-collapse:collapse; white-space:nowrap; }
  th,td { padding:10px; border-bottom:1px solid var(--line); font-size:var(--t-sm); }
  progress { width:58px; height:5px; display:block; accent-color:var(--signal); }
</style>
