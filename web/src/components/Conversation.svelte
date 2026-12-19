<script lang="ts">
  import { store } from "../lib/store.svelte.ts";
  import { tick } from "svelte";
  import { md } from "../lib/md.ts";
  import { userText } from "../lib/workspace.ts";
  import Icon from "./Icon.svelte";
  let { bot }: { bot: string } = $props();
  let pane = $state<HTMLElement>();
  const messages = $derived(store.messages[bot]);
  const draft = $derived(store.drafts[bot]);
  const pending = $derived(store.sending[bot]);
  $effect.pre(() => {
    void [messages?.length,draft,bot];
    const el = pane;
    if (el && (!el.childElementCount || el.scrollHeight-el.clientHeight-el.scrollTop < 80))
      tick().then(() => el.scrollTop = el.scrollHeight);
  });
</script>
<section>
  <div class="scroll" bind:this={pane}>
    {#each messages ?? [] as msg (msg.id)}
      {#if msg.role === "user" ? userText(msg.text) : msg.text}<article><button onclick={() => store.openChat(bot,msg.id)}>{msg.role === "user" ? "You" : store.bot(bot)?.name} · {new Date(msg.at).toLocaleTimeString()}</button>
        {#if msg.role === "user"}<p>{userText(msg.text)}</p>{:else}<div class="prose">{@html md(msg.text)}</div>{/if}
      </article>{/if}
    {/each}
    {#if draft}<p>{draft}</p>{/if}
  </div>
  {#if pending?.error}<p role="alert">{pending.error}</p>{/if}
  <form onsubmit={e => { e.preventDefault(); if (pending?.state==="unsure") store.resend(bot); else store.send(bot); }}>
    <textarea rows="2" placeholder="Message {store.bot(bot)?.name}" aria-label="Message {store.bot(bot)?.name}" value={store.draftOf(bot)} oninput={e => store.setDraft(bot,e.currentTarget.value)} readonly={pending?.state==="busy"}></textarea>
    <button class="btn-icon" disabled={!store.draftOf(bot).trim() || pending?.state==="busy" || store.uploading[bot]} aria-label="Send message">{#if pending?.state==="unsure"}Retry{:else}<Icon name="up"/>{/if}</button>
  </form>
</section>
<style>
  section { border-radius:var(--r-md); border:1px solid var(--line); display:flex; flex-direction:column; height:56dvh; min-width:0; }
  .scroll { padding:16px; overflow:auto; flex:1; }
  article { margin-bottom:18px; overflow-wrap:anywhere; }
  article button { font-size:var(--t-xs); color:var(--fg-dim); margin-bottom:5px; }
  p { white-space:pre-wrap; overflow-wrap:anywhere; margin:0; }
  form { display:flex; align-items:center; gap:4px; padding:10px; border-top:1px solid var(--line); }
  textarea { background:transparent; min-width:0; flex:1; resize:vertical; border:0; padding:6px; }
</style>
