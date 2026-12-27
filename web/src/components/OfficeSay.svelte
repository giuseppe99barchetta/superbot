<script lang="ts">
  // The Office's line to a Bot at rest, or at work with a draft: the draft of its chat, sent as the chat sends it (store.send). It says where the text goes before you send.
  import { untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import type { Bot } from "../lib/types.ts";
  import Icon from "./Icon.svelte";
  import Voice from "./Voice.svelte";
  import VoicePanel from "./VoicePanel.svelte";
  import Attachments from "./Attachments.svelte";
  import { joinDraft, splitDraft } from "../lib/workspace.ts";
  import { pastedFiles } from "../lib/paste.ts";

  let { bot, hold, start = false, fresh = false, sent }: { bot: Bot; /** "New request": what you write answers no question. */ fresh?: boolean; /** It opens with the cursor after what is written. */ start?: boolean; /** What is asked just changed, and with it where the text goes. */ hold: boolean; sent: () => void } = $props();
  const uid = $props.id();
  let picker = $state<HTMLInputElement>(), area = $state<HTMLTextAreaElement>();
  const out = $derived(store.sending[bot.id]), text = $derived(store.draftOf(bot.id)), uploading = $derived(!!store.uploading[bot.id]);
  const parts = $derived(splitDraft(text, bot.id));
  const busy = $derived(out?.state === "busy"), unsure = $derived(out?.state === "unsure" && out.text === text.trim()), offline = $derived(!store.online || store.stale);
  // An open question takes as its answer what you write from here on, not words that were there before it, nor a draft with a thread of its own.
  const talking = $derived(store.talk.active(bot.id));
  const question = $derived(store.questionOf(bot));
  const to = $derived(unsure ? out!.thread ?? null : store.toOf(bot.id) ?? (fresh || text.trim() || talking ? null : question?.thread ?? null)); // what you say goes where it would when you began
  const project = $derived(to === null ? store.projectName(unsure ? out!.project : store.toProjectOf(bot.id)) : undefined);
  const atWork = $derived(bot.working || bot.active > 0);
  const off = $derived(busy || unsure || uploading || offline);

  $effect(() => { if (area && untrack(() => start)) { area.focus(); area.setSelectionRange(area.value.length, area.value.length); area.scrollTop = area.scrollHeight; } });

  let aimed = false; // the draft got its thread here: emptied, it has none again
  function write(v: string) {
    if (!text.trim() && !fresh) aimed = store.toQuestion(bot.id);
    else if (aimed && !v.trim()) { aimed = false; store.setTo(bot.id, null); }
    store.setDraft(bot.id, v);
  }
  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (off || hold || !text.trim()) return;
    if (await store.send(bot.id, text.trim())) sent();
  }
  // As in the chat: Enter sends, Shift+Enter adds a line, never while an IME is composing. MWG ime-safe-enter-submit.
  function keydown(e: KeyboardEvent) {
    if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    if (!e.repeat && !e.isComposing && e.keyCode !== 229) area?.form?.requestSubmit();
  }
  async function attach(e: Event) {
    const input = e.currentTarget as HTMLInputElement, files = Array.from(input.files ?? []);
    input.value = "";
    await add(files);
  }
  function paste(e: ClipboardEvent) {
    const files = pastedFiles(e.clipboardData);
    if (!files.length) return;
    e.preventDefault();
    add(files);
  }
  async function add(files: File[]) {
    if (!fresh) store.toQuestion(bot.id);
    await store.attachFiles(bot.id, files);
    area?.focus();
  }
</script>

<form onsubmit={submit} data-fresh={fresh || undefined}>
  {#if out?.error}
    <p class="send-error" role="alert"><Icon name="off" /><span>{out.error}</span>
      {#if out.state !== "toolong"}<button type="button" class="btn-ghost sm" disabled={offline} onclick={async () => { if (await store.resend(bot.id)) sent(); }}><Icon name="retry" /><span>{unsure ? "Send again" : "Retry"}</span></button>{/if}</p>
  {/if}
  <Attachments items={parts.items} disabled={busy} done={() => area?.focus()} remove={(i) => write(joinDraft(parts.text, parts.atts.filter((_, j) => j !== i)))} />
  <div class="say" hidden={talking}>
    <textarea bind:this={area} rows="1" autocomplete="off" enterkeyhint="send" aria-label={question && to === question.thread ? `Answer ${bot.name} in your own words` : to === null ? `New request to ${bot.name}` : `Message ${bot.name}`} aria-describedby="{uid}-to" placeholder={question && to === question.thread ? "Or answer in your own words" : fresh ? "A new request" : `Tell ${bot.name} something`}
      readonly={busy} value={parts.text} oninput={(e) => write(joinDraft(e.currentTarget.value, parts.atts))} onkeydown={keydown} onpaste={paste}></textarea>
    <input type="file" multiple hidden bind:this={picker} onchange={attach} />
    <button type="button" class="btn-icon" aria-label="Attach files" title="Attach files" disabled={off} onclick={() => picker?.click()}><Icon name="attach" /></button>
    <Voice bot={bot.id} {off} {hold} aim={() => (aimed = !fresh && store.toQuestion(bot.id))} />
    <button type="submit" class="send" aria-label="Send" disabled={off || !text.trim()}><Icon name="up" /></button>
  </div>
  {#if store.voice}<VoicePanel bot={bot.id} {off} />{/if}
  <p class="dest" id="{uid}-to" role="status">{#if uploading}Uploading…{:else if busy}Sending…{:else if question && to === question.thread}Answers “{question.title}”{:else if to !== null}Goes on in {store.requests[to] ? `“${store.requests[to].title}”` : "an earlier thread"}{:else}New request: a new thread in its chat{project ? `, in ${project}` : ""}{#if atWork}. The job at work goes on, and this one may wait for it{/if}{/if}</p>
</form>

<style>
  form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; } .send-error { margin: 0; }
  .say { display: flex; align-items: end; gap: 6px; } .say[hidden] { display: none; }
  textarea { flex: 1; min-width: 0; min-height: 40px; max-height: calc(8 * 1.5em + 18px); field-sizing: content; resize: none; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: var(--r-sm); background: var(--bg); line-height: 1.5; overflow-wrap: anywhere; }
  .send { flex: none; margin: 0; width: 40px; height: 40px; border-radius: var(--r-sm); } .send:disabled, .btn-icon:disabled { opacity: .4; cursor: default; transform: none; }
  .dest { margin: 0; font-size: var(--t-xs); color: var(--fg-dim); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
  @media (max-width: 720px) { textarea { font-size: 16px; } } /* no zoom on iOS focus */
  @media (pointer: coarse) { textarea { min-height: var(--tap); } .send { width: var(--tap); height: var(--tap); } }
</style>
