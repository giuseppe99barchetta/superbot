<script lang="ts">
  // The notes to one run, and, while it works, the form for one more. Before you send it says what this harness can do:
  // read it at its next step, or only take it at the end or start again with it.
  import { store } from "../lib/store.svelte.ts";
  import { ask } from "../lib/confirm.svelte.ts";
  import { move } from "../lib/motion.ts";
  import { MAX_NOTE, noteState, type NoteMode } from "../lib/notes.ts";
  import { joinDraft, parseAttachments, splitDraft } from "../lib/workspace.ts";
  import { pastedFiles } from "../lib/paste.ts";
  import Attachments from "./Attachments.svelte";
  import type { Bot } from "../lib/types.ts";
  import Icon from "./Icon.svelte";
  import Voice from "./Voice.svelte";
  import VoicePanel from "./VoicePanel.svelte";
  import { keyOf } from "../lib/voice.svelte.ts";

  let { run, bot, steers, running, nested = false, thread = null, chat = false }: { run: number; bot: Bot; steers: boolean; running: boolean; nested?: boolean; thread?: number | null; chat?: boolean } = $props();
  const uid = $props.id();
  // In a chat, one that became a message shows as that message; a task's goes on in another task.
  const list = $derived((store.notes[bot.id] ?? []).filter((n) => n.run === run && !(chat && n.next !== null)));
  const d = $derived(store.noteDrafts[run]);
  const parts = $derived(splitDraft(d?.text ?? "", bot.id));
  function write(text: string, atts = parts.atts) { d!.text = joinDraft(text, atts); store.noteEdited(run); }
  function paste(e: ClipboardEvent) {
    const files = pastedFiles(e.clipboardData);
    if (!files.length || late || offline) return;
    e.preventDefault();
    store.attachFiles(bot.id, files, run);
  }
  const live = $derived(steers && !d?.choose);
  const late = $derived(!!d?.late || (!running && !!d?.open && !!d.text.trim()));
  const offline = $derived(!store.online || store.stale);
  let later = $state<"after" | "restart">("after");
  let area = $state<HTMLTextAreaElement>(), picker = $state<HTMLInputElement>();
  const uploading = $derived(!!store.uploading[bot.id]), talking = $derived(store.talk.active(keyOf({ bot: bot.id, run })));
  let opener = $state<HTMLButtonElement>();
  $effect(() => { store.wantNotes(bot.id); });

  function show(open: boolean) {
    store.openNote(run, bot.id, open);
    requestAnimationFrame(() => (open ? area : opener)?.focus());
  }
  async function send() {
    if (!d?.text.trim() || d.busy || offline) return;
    const mode: NoteMode = live ? "live" : later, to = run, who = bot.id; // the props follow the open panel, the question below doesn't
    if (mode === "restart" && !(await ask({ title: `Stop ${bot.name} and start again?`, text: "What it is doing right now is cut off. It then goes on from there, with your note.", ok: "Stop and restart", danger: true }))) return;
    if (await store.sendNote(to, who, mode)) opener?.focus();
  }
  async function attach(e: Event) {
    const input = e.currentTarget as HTMLInputElement, files = Array.from(input.files ?? []);
    input.value = "";
    await store.attachFiles(bot.id, files, run);
    area?.focus();
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); show(false); return; }
    if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    if (e.repeat || e.isComposing || e.keyCode === 229) return;
    send();
  }
</script>

{#if list.length || running || late}
<div class="notes">
  {#if list.length}
    <ul aria-label="Your notes to this run">
      {#each list as n (n.id)}{@const u = parseAttachments(n.text, bot.id)}
        <li data-st={n.state}>
          {#if u.items.length}<Attachments items={u.items} />{/if}{#if u.text}<p class="n-text">{u.text}</p>{/if}
          <p class="n-st"><Icon name={n.state === "read" ? "check" : n.state === "missed" ? "off" : "clock"} /><span>{noteState(n, running)}{#if n.next !== null && n.state !== "missed"}{" "}<button type="button" class="link" onclick={() => move("view", () => store.openTask(n.next!))}>#{n.next}</button>{/if}</span>
            {#if n.state === "missed"}<button type="button" class="link" onclick={() => store.noteToMessage(bot.id, n.text, thread)}>Write it as a message</button>{/if}</p>
        </li>
      {/each}
    </ul>
  {/if}
  {#if running && !live && nested}
    <p class="fine">Another job waits for this answer, and this Bot can't read notes while it works.</p>
  {:else if running || late}
    {#if d?.open || d?.late}
      <form data-run={run} onsubmit={(e) => { e.preventDefault(); send(); }}>
        <label for="{uid}-t">Note to {bot.name}</label>
        <Attachments items={parts.items} disabled={d.busy} done={() => area?.focus()} remove={(i) => write(parts.text, parts.atts.filter((_, j) => j !== i))} />
        <textarea id="{uid}-t" bind:this={area} bind:value={() => parts.text, write} rows="2" maxlength={MAX_NOTE - (d.text.length - parts.text.length)} hidden={talking} readonly={d.busy} aria-describedby="{uid}-h" onkeydown={keydown} onpaste={paste}></textarea>
        {#if store.voice}<VoicePanel bot={bot.id} {run} off={d.busy || offline} />{/if}
        {#if live || late}
          <p class="fine" id="{uid}-h">{late ? "It ended before your note." : "Reads it at its next step. It finishes the command it is running first."}</p>
        {:else}
          <fieldset aria-describedby="{uid}-h">
            <legend class="sr-only">When it gets the note</legend>
            <label><input type="radio" name="{uid}-m" value="after" bind:group={later} /><span>When this run ends</span></label>
            <label><input type="radio" name="{uid}-m" value="restart" bind:group={later} /><span>Stop now and restart with the note</span></label>
          </fieldset>
          <p class="fine" id="{uid}-h">{d.choose && steers ? "It has already given its answer." : "It can't read notes while it works."}</p>
        {/if}
        {#if d.error}<p class="t-error" role="alert">{d.error}</p>{/if}
        <div class="row-btns" hidden={talking}>
          {#if late}<button type="button" class="btn" disabled={d.busy} onclick={() => store.noteToMessage(bot.id, d.text, thread, run)}>Write it as a message</button>
          {:else}<button type="submit" class="btn n-send" disabled={!d.text.trim() || d.busy || uploading || offline} data-busy={d.busy}>{d.busy ? "Sending…" : live ? "Send note" : later === "after" ? "Leave note" : "Stop and restart…"}</button>{/if}
          <button type="button" class="btn-ghost" onclick={() => show(false)}>Close</button>
          {#if !late}<input type="file" multiple hidden bind:this={picker} onchange={attach} /><button type="button" class="btn-icon n-att" aria-label="Attach files" title="Attach files" disabled={d.busy || uploading || offline} onclick={() => picker?.click()}><Icon name="attach" /></button><Voice bot={bot.id} {run} off={d.busy || uploading || offline} />{/if}
          {#if uploading}<span class="fine" role="status">Uploading…</span>{/if}
        </div>
      </form>
    {:else}
      <button type="button" class="btn-ghost sm n-open" bind:this={opener} disabled={offline} onclick={() => show(true)}><Icon name="plus" /><span>{d?.text.trim() ? "Finish your note" : "Add a note"}</span></button>
    {/if}
  {/if}
</div>
{/if}

<style>
  .notes, form { grid-template-columns: minmax(0, 1fr); } .notes { display: grid; gap: 8px; min-width: 0; }
  p, ul, fieldset { margin: 0; padding: 0; }
  ul { list-style: none; display: grid; gap: 8px; }
  li { padding: 8px 12px; border-left: 2px solid var(--line-strong); font-size: var(--t-sm); min-width: 0; }
  li[data-st="missed"] { border-color: var(--fail-ink); }
  .n-text { white-space: pre-wrap; overflow-wrap: anywhere; }
  .n-st { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; margin-top: 2px; color: var(--fg-dim); font-size: var(--t-xs); }
  .n-st :global(.ic) { width: 14px; height: 14px; }
  li[data-st="missed"] .n-st > span { color: var(--fail-ink); }
  form { display: grid; gap: 8px; padding: 12px; border-radius: var(--r-md); background: var(--bg-sunken); }
  form [hidden] { display: none; }
  form > label { font-size: var(--t-sm); font-weight: var(--w-med); }
  textarea { width: 100%; min-height: 4.2em; max-height: 30vh; field-sizing: content; resize: vertical; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: var(--r-sm); background: var(--bg); overflow-wrap: anywhere; }
  fieldset { border: 0; display: grid; gap: 2px; font-size: var(--t-sm); }
  fieldset label { display: flex; align-items: center; gap: 8px; min-height: 28px; }
  .n-send { background: var(--signal); color: var(--on-signal); } .n-send:disabled { opacity: .5; }
  .n-open { justify-self: start; } .n-att:disabled { opacity: .4; }
  @media (pointer: coarse) { fieldset label, .n-open, .n-st .link { min-height: var(--tap); } }
</style>
