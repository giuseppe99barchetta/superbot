<script lang="ts">
  import { store, newClientId } from "../lib/store.svelte.ts";
  import { sendMessage } from "../lib/api.ts";
  import { deliver, type Project, type Recipient } from "../lib/workspace.ts";
  let {project}: {project:Project} = $props();
  let text = $state(""), busy = $state(false);
  let pending = $state<Recipient[]>([]);
  let pendingBody = "";
  const retry = $derived(pending.filter(r=>members.some(b=>b.id===r.bot)));
  const members = $derived(store.bots.filter(b => project.bots.includes(b.id)));
  const prefix = $derived("[Project · "+project.name+"]\n");
  const thread = $derived.by(() => {
    const all = members.flatMap(b => store.messages[b.id] ?? []).sort((a,b) => a.id-b.id);
    const sent = new Set(all.filter(m => m.role==="user" && m.text.startsWith(prefix)).map(m => m.id));
    return all.filter(m => sent.has(m.id) || (m.role==="bot" && m.replyTo && sent.has(m.replyTo)));
  });
  $effect(() => {
    store.roomWait = busy ? `Update waits: sending to ${project.name}` : pending.length ? `Update waits: check ${project.name}'s chat` : "";
    return () => { store.roomWait = ""; };
  });
  async function send() {
    if (!text.trim() || busy) return;
    busy = true;
    try {
      const recipients = pending.length ? retry : members.map(b=>({bot:b.id, clientId:newClientId()}));
      if (!pending.length) pendingBody = prefix+text.trim()+(project.memory?.trim() ? "\n\nProject notes\n"+project.memory : "");
      pending = await deliver(pendingBody,recipients,sendMessage);
      if (!pending.length) text = "";
    } finally { busy = false; }
  }
</script>
<h2>Project chat</h2>
{#if project.memory}<small>Project notes are included in each new message.</small>{/if}
<p>{members.length ? members.map(b=>b.name).join(" · ") : "Select Bots to start a conversation."}</p>
{#if members.length}<small>Each Bot receives your message in its chat. Quote a reply to share it with the team.</small>{/if}
{#each thread as m (m.id)}
  <article>
    <button class="link" onclick={()=>store.openChat(m.botId,m.id)}>{m.role==="user"?"You → ":""}{store.bot(m.botId)?.name}</button>
    <p>{m.role==="user"?m.text.slice(prefix.length):m.text}</p>
    {#if m.role==="bot"}<button class="btn-ghost sm" disabled={busy || !!pending.length} onclick={() => text += "\n"+store.bot(m.botId)?.name+" wrote\n"+m.text+"\n"}>Quote</button>{/if}
  </article>
{/each}
<textarea class="input" rows="3" aria-label="Project message" placeholder="Ask the project team…" readonly={busy || !!pending.length} bind:value={text}></textarea>
{#if pending.length}
  <p role="alert">Delivery unconfirmed for {pending.map(r=>store.bot(r.bot)?.name ?? "Deleted Bot").join(", ")}.</p>
  <button class="btn primary" disabled={busy || !retry.length} onclick={send}>Retry {retry.length} remaining</button>
  <button class="btn-ghost" disabled={busy} onclick={()=>{pending=[];text="";}}>Dismiss</button>
{:else}
  <button class="btn primary" disabled={busy || !text.trim() || !members.length} onclick={send}>Send to {members.length} {members.length===1?"Bot":"Bots"}</button>
{/if}
<style>
  article { padding:12px 0; border-top:1px solid var(--line); }
  article p { white-space:pre-wrap; overflow-wrap:anywhere; }
  textarea.input { display:block; width:100%; min-height:84px; padding:12px; margin:12px 0; }
</style>
