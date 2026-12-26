<script lang="ts">
  import { store } from "../lib/store.svelte.ts";
  import { tick } from "svelte";
  import { md } from "../lib/md.ts";
  import { attachments, joinDraft, parseAttachments, splitDraft, withoutFiles } from "../lib/workspace.ts";
  import { pastedFiles } from "../lib/paste.ts";
  import Attachments from "./Attachments.svelte";
  import Icon from "./Icon.svelte";
  let { bot }: { bot: string } = $props();
  let pane = $state<HTMLElement>();
  const messages = $derived(store.messages[bot]);
  const draft = $derived(store.drafts[bot]);
  const pending = $derived(store.sending[bot]);
  const parts = $derived(splitDraft(store.draftOf(bot), bot));
  const busy = $derived(pending?.state === "busy");
  let area = $state<HTMLTextAreaElement>(), picker = $state<HTMLInputElement>();
  const write = (text: string, atts = parts.atts) => store.setDraft(bot, joinDraft(text, atts));
  function attach(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    store.attachFiles(bot, Array.from(input.files ?? []));
    input.value = "";
  }
  /** Pasted or dropped. */
  function take(e: Event, files: File[]) {
    if (!files.length) return;
    e.preventDefault();
    store.attachFiles(bot, files);
  }
  /** A Bot's answer names its files in lines that show as chips. */
  const filesOf = (text: string) => attachments(text, bot).map((res) => ({ name: res.path.split("/")[1], res }));
  $effect.pre(() => {
    void [messages?.length,draft,bot];
    const el = pane;
    if (el && (!el.childElementCount || el.scrollHeight-el.clientHeight-el.scrollTop < 80))
      tick().then(() => el.scrollTop = el.scrollHeight);
  });
</script>
<section aria-label="Chat with {store.bot(bot)?.name}" ondragover={(e) => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); }} ondrop={(e) => take(e, Array.from(e.dataTransfer?.files ?? []))}>
  <div class="scroll" bind:this={pane}>
    {#each messages ?? [] as msg (msg.id)}
      {@const u = msg.role === "user" ? parseAttachments(msg.text, bot) : { text: withoutFiles(msg.text), items: filesOf(msg.text) }}
      {#if u.text || u.items.length}<article><button onclick={() => store.openChat(bot,msg.id)}>{msg.role === "user" ? "You" : store.bot(bot)?.name} · {new Date(msg.at).toLocaleTimeString()}</button>
        {#if msg.role === "user"}<p>{u.text}</p>{:else}<div class="prose">{@html md(u.text)}</div>{/if}
        {#if u.items.length}<Attachments items={u.items} />{/if}
      </article>{/if}
    {/each}
    {#if draft}<p>{draft}</p>{/if}
  </div>
  {#if pending?.error}<p role="alert">{pending.error}</p>{/if}
  <form onsubmit={e => { e.preventDefault(); if (pending?.state==="unsure") store.resend(bot); else store.send(bot); }}>
    <Attachments items={parts.items} disabled={busy} done={() => area?.focus()} remove={(i) => write(parts.text, parts.atts.filter((_, j) => j !== i))} />
    <div class="say">
    <textarea bind:this={area} rows="2" placeholder="Message {store.bot(bot)?.name}" aria-label="Message {store.bot(bot)?.name}" value={parts.text} oninput={e => write(e.currentTarget.value)} onpaste={e => take(e, pastedFiles(e.clipboardData))} readonly={busy}></textarea>
    <input type="file" multiple hidden bind:this={picker} onchange={attach} />
    <button type="button" class="btn-icon" aria-label="Attach files" title="Attach files" disabled={busy || pending?.state==="unsure" || store.uploading[bot]} onclick={() => picker?.click()}><Icon name="attach"/></button>
    <button class="btn-icon" disabled={!store.draftOf(bot).trim() || pending?.state==="busy" || store.uploading[bot]} aria-label="Send message">{#if pending?.state==="unsure"}Retry{:else}<Icon name="up"/>{/if}</button>
    </div>
  </form>
</section>
<style>
  section { border-radius:var(--r-md); border:1px solid var(--line); display:flex; flex-direction:column; height:56dvh; min-width:0; }
  .scroll { padding:16px; overflow:auto; flex:1; }
  article { margin-bottom:18px; overflow-wrap:anywhere; }
  article :global(.atts) { justify-content:flex-start; margin-top:6px; }
  article > button { font-size:var(--t-xs); color:var(--fg-dim); margin-bottom:5px; }
  p { white-space:pre-wrap; overflow-wrap:anywhere; margin:0; }
  form { display:grid; grid-template-columns:minmax(0,1fr); gap:4px; padding:10px; border-top:1px solid var(--line); }
  .say { display:flex; align-items:center; gap:4px; }
  textarea { background:transparent; min-width:0; flex:1; resize:vertical; border:0; padding:6px; }
</style>
