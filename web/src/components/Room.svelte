<script lang="ts">
  import { store, newClientId } from "../lib/store.svelte.ts";
  import { sendMessage } from "../lib/api.ts";
  import type { Project } from "../lib/workspace.ts";
  let {project}: {project:Project} = $props();
  let text = $state(""), busy = $state(false);
  const members = $derived(store.bots.filter(b => project.bots.includes(b.id)));
  const prefix = $derived("[Project · "+project.name+"]\n");
  const thread = $derived.by(() => {
    const all = members.flatMap(b => store.messages[b.id] ?? []).sort((a,b) => a.id-b.id);
    const sent = new Set(all.filter(m => m.role==="user" && m.text.startsWith(prefix)).map(m => m.id));
    return all.filter(m => sent.has(m.id) || (m.role==="bot" && m.replyTo && sent.has(m.replyTo)));
  });
  async function send() {
    if (!text.trim() || busy) return;
    busy = true;
    const recipients = members.slice(), body = prefix + text.trim();
    const results = await Promise.allSettled(recipients.map(async b => {
      const m = await sendMessage(b.id,body,undefined,newClientId()) as {id:number;botId:string};
      if (typeof m?.id !== "number" || m.botId !== b.id) throw Error("No confirmation");
    }));
    const failed = recipients.filter((_,i) => results[i].status === "rejected");
    if (failed.length) store.toast("Check delivery in "+failed.map(b=>b.name).join(", ")+" before retrying.");
    if (failed.length < recipients.length) text = "";
    busy = false;
  }
</script>
<h2>Project chat</h2>
<p>{members.length ? members.map(b=>b.name).join(" · ") : "Select Bots to start a conversation."}</p>
{#if members.length}<small>Each Bot receives your message in its chat. Quote a reply to share it with the team.</small>{/if}
{#each thread as m (m.id)}
  <article>
    <button class="link" onclick={()=>store.openChat(m.botId,m.id)}>{m.role==="user"?"You → ":""}{store.bot(m.botId)?.name}</button>
    <p>{m.role==="user"?m.text.slice(prefix.length):m.text}</p>
    {#if m.role==="bot"}<button class="btn-ghost sm" disabled={busy} onclick={() => text += "\n"+store.bot(m.botId)?.name+" wrote\n"+m.text+"\n"}>Quote</button>{/if}
  </article>
{/each}
<textarea class="input" rows="3" aria-label="Project message" placeholder="Ask the project team…" disabled={busy} bind:value={text}></textarea>
<button class="btn primary" disabled={busy || !text.trim() || !members.length} onclick={send}>Send to {members.length} {members.length===1?"Bot":"Bots"}</button>
<style>
  article { padding:12px 0; border-top:1px solid var(--line); }
  article p { white-space:pre-wrap; overflow-wrap:anywhere; }
  textarea.input { display:block; width:100%; min-height:84px; padding:12px; margin:12px 0; }
</style>
