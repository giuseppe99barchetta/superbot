<script lang="ts">
  import { pastedFiles } from "../lib/paste.ts";
  import Voice from "./Voice.svelte";
  import VoicePanel from "./VoicePanel.svelte";
  // Developer A: what you write to the Bot. Enter sends, Shift+Enter adds a line, the text is never lost.
  import { tick } from "svelte";
  import { replyTo, store } from "../lib/store.svelte.ts";
  import { HARNESS_NAMES } from "../lib/format.ts";
  import { loadPrompts, promptsOf, slashWord, filterPrompts, preview } from "../lib/prompts.svelte.ts";
  import type { Prompt } from "../lib/types.ts";
  import Icon from "./Icon.svelte";
  import Attachments from "./Attachments.svelte";
  import { joinDraft, splitDraft } from "../lib/workspace.ts";
  import ModelPicker from "./ModelPicker.svelte";
  import ProjectPick from "./ProjectPick.svelte";
  import ThreadMenu from "./ThreadMenu.svelte";

  let form = $state<HTMLFormElement>();
  let area = $state<HTMLTextAreaElement>();
  let dock = $state<HTMLElement>();
  const b = $derived(store.active);
  // The field shows the words; the files attached are chips over it. Both are the one draft.
  const parts = $derived(splitDraft(store.input, b?.id));
  const write = (text: string) => (store.input = joinDraft(text, parts.atts));
  // Sending, its error and the text are the store's, per Bot: they outlive this component and never mix Bots.
  const out = $derived(b ? store.sending[b.id] : undefined);
  const busy = $derived(out?.state === "busy");
  // After an unsure send the same text goes again only with "Send again", never with Enter or this button.
  const held = $derived(out?.state === "unsure" && out.text === store.input.trim());
  const talking = $derived(!!b && store.talk.active(b.id)), offline = $derived(!store.online || store.stale);
  let picker = $state<HTMLInputElement>();
  const uploading = $derived(!!b && !!store.uploading[b.id]);
  async function attach(event: Event) {
    const id = b?.id;
    const input = event.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!id) return;
    await store.attachFiles(id, files);
    if (b?.id === id) area?.focus();
  }

  function paste(e: ClipboardEvent) {
    const files = pastedFiles(e.clipboardData);
    if (!files.length || !b) return;
    e.preventDefault();
    store.attachFiles(b.id, files);
  }

  // Meanwhile the field is read-only, so a second Enter can't send it twice.
  async function submit(e?: SubmitEvent) {
    e?.preventDefault();
    if (talking) return;
    if (b && !uploading) await store.send(b.id, store.input.trim()); // the text of this gesture, read once
    area?.focus();
  }
  async function again() {
    if (b) await store.resend(b.id);
    area?.focus();
  }
  // Asked for from a Bot's page, which may still cover this or be in another view.
  $effect(() => { if (store.toWrite && store.chatVisible()) { store.toWrite = false; void tick().then(() => area?.focus({ preventScroll: true })); } });
  // ---- Saved prompts: "/" and a word offers this Bot's prompts. Choosing one fills the field (never sends it). ----
  let pop = $state<HTMLElement>();
  let off = $state<string | null>(null); // the text for which Esc closed the list
  let pa = $state(0); // the active option
  const word = $derived(b ? slashWord(parts.text) : null);
  $effect(() => { if (b && word !== null) loadPrompts(b.id); });
  const hits = $derived(b && word !== null && off !== parts.text ? filterPrompts(promptsOf(b.id), word) : []);
  const popOpen = $derived(hits.length > 0 && !busy);
  $effect(() => { void [word, hits.length]; pa = 0; });
  $effect(() => {
    if (!pop) return;
    if (popOpen && !pop.matches(":popover-open")) pop.showPopover();
    else if (!popOpen && pop.matches(":popover-open")) pop.hidePopover();
    if (popOpen && form) { // over the composer, as wide as it is
      const r = form.getBoundingClientRect();
      Object.assign(pop.style, { left: `${r.left}px`, width: `${r.width}px`, bottom: `${innerHeight - r.top + 6}px` });
    }
  });
  function choose(p: Prompt) {
    off = p.text; // a prompt that itself starts with "/" doesn't open the list again
    write(p.text);
    area?.focus();
  }
  function popKey(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); pa = (pa + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length; return true; }
    if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) { e.preventDefault(); if (!e.repeat) choose(hits[pa]); return true; }
    if (e.key === "Escape") { e.preventDefault(); off = parts.text; return true; }
    return false;
  }

  // Enter sends, Shift+Enter adds a line. Not while an IME is composing (keyCode 229 covers Safari). MWG ime-safe-enter-submit.
  function keydown(e: KeyboardEvent) {
    if (popOpen && popKey(e)) return;
    if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    if (e.repeat || e.isComposing || e.keyCode === 229) return; // a held key sends once: the next send needs a fresh press
    store.enterHeld = b?.id ?? null;
    form?.requestSubmit();
  }
  const release = (e: Event) => { if (!(e instanceof KeyboardEvent) || e.key === "Enter") store.enterHeld = null; };
  // Without field-sizing the height follows the text by hand (up to the CSS maximum).
  const sizes = typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");
  $effect(() => {
    void store.input;
    if (sizes || talking || !area) return;
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight}px`;
  });
  // The dock's height moves the "newest" button above it.
  $effect(() => {
    if (!dock) return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty("--dock-h", `${dock!.offsetHeight}px`));
    ro.observe(dock);
    return () => { ro.disconnect(); document.documentElement.style.removeProperty("--dock-h"); };
  });

  // ---- Which thread it goes to: always in sight before you send ----
  const to = $derived(b ? store.toOf(b.id) : null);
  const question = $derived(to === null && store.only === null ? b && store.questionOf(b) : undefined);
  /** A Bot wrote last, in words and not with buttons: one press goes on there. Without it, a new thread as ever. */
  const last = $derived(to === null && store.only === null && b && !question ? replyTo(store.messages[b.id]) : undefined);
  function aim(v: number | "routines" | null) { store.aim(v as number | null); area?.focus(); }
  const project = $derived(to !== null ? store.projectOf(to) : store.toProjectOf(b?.id ?? null));
  // Made for what is open now: a project created meanwhile still goes to the Bot and thread it was asked for.
  const file = $derived.by(() => {
    const id = b?.id, thread = to, now = project;
    return (v: string | null) => {
      if (thread !== null) { if (v !== now) store.moveThread(thread, { project: v }); }
      else if (id) { store.setToProject(id, v); area?.focus(); }
    };
  });
  /** An unsure message goes again where it went first, which may not be what the row says now. */
  const elsewhere = $derived(out?.state === "unsure" && ((out.thread ?? null) !== to || (to === null && (out.project ?? null) !== project)));

  const slash = $derived(parts.text.startsWith("/") && !popOpen);
</script>

<div class="dock" bind:this={dock}>
  {#if out?.error}
    <p class="send-error" role="alert"><Icon name="off" /><span>{out.error}{#if elsewhere}{" "}Send again goes where it was sent first: {out.thread ? `“${store.threadTitle(out.thread)}”` : `a new thread ${out.project ? `in ${store.projectName(out.project) ?? "its project"}` : "in no project"}`}.{/if}</span>
      {#if out.state !== "toolong"}<button type="button" class="btn-ghost sm" onclick={again}><Icon name="retry" /><span>{out.state === "unsure" ? "Send again" : "Retry"}</span></button>{/if}</p>
  {/if}
  {#if slash}<p class="slash-hint"><kbd>/</kbd><span>Sent to {HARNESS_NAMES[b?.harness ?? ""] ?? "the harness"} as written: its commands and skills run there.</span></p>{/if}
  <div class="slash-pop" popover="manual" bind:this={pop}>
    <ul id="slash-list" role="listbox" aria-label="Saved prompts">
      {#each hits as p, i (p.id)}
        <!-- svelte-ignore a11y_click_events_have_key_events: the field owns the keyboard (aria-activedescendant) -->
        <li role="option" id="slash-o-{i}" aria-selected={i === pa} onmousedown={(e) => { e.preventDefault(); choose(p); }} onmousemove={() => (pa = i)}><b>/{p.name}</b><span>{preview(p.text)}</span></li>
      {/each}
    </ul>
  </div>
  <p class="sr-only" role="status">{popOpen ? `${hits.length} saved ${hits.length === 1 ? "prompt" : "prompts"}. Arrow keys to choose, Enter to use.` : ""}</p>
  <form class="composer" bind:this={form} onsubmit={submit}>
    <div class="to-row">
      <ThreadMenu mode="to" pick={aim} disabled={busy || talking} />
      {#if to !== null && store.only === null}<button type="button" class="btn-icon sm" aria-label="Start a new thread instead" title="Start a new thread instead" disabled={busy || talking} onclick={() => aim(null)}><Icon name="close" /></button>{/if}
      {#if store.only !== "routines"}<ProjectPick value={project} pick={file} thread={to !== null} disabled={busy || talking} />{/if}
      {#if question}<button type="button" class="to answer" title={question.title} disabled={busy || talking} onclick={() => aim(question.thread!)}><Icon name="reply" /><span class="th-t">Answer: {question.title}</span></button>
      {:else if last}{@const title = store.threadTitle(last.thread)}<button type="button" class="to answer" {title} disabled={busy || talking} onclick={() => aim(last.thread)}><Icon name="reply" /><span class="th-t">Reply: {title}</span></button>{/if}
    </div>
    <Attachments items={parts.items} disabled={busy} done={() => area?.focus()} remove={(i) => (store.input = joinDraft(parts.text, parts.atts.filter((_, j) => j !== i)))} />
    <textarea bind:this={area} rows="1" role="combobox" aria-haspopup="listbox" aria-autocomplete="list" aria-expanded={popOpen} aria-controls="slash-list" aria-activedescendant={popOpen ? `slash-o-${pa}` : undefined} autocomplete="off" enterkeyhint="send" aria-label={to === null ? `Message ${b?.name ?? ""}` : `Message ${b?.name ?? ""}, reply in the thread ${store.threadTitle(to)}`} placeholder={to === null ? `Message ${b?.name ?? ""}…` : "Reply in this thread…"}
      hidden={talking} readonly={busy} bind:value={() => parts.text, write} onpaste={paste} onkeydown={keydown} onkeyup={release} onblur={release}></textarea>
    {#if b && store.voice}<VoicePanel bot={b.id} off={busy || held || offline} />{/if}
    <div class="composer-bar" hidden={talking}>
      <input type="file" multiple hidden bind:this={picker} onchange={attach} />
      {#if b}<Voice bot={b.id} browser off={busy || held || (store.voice && (uploading || offline))} />{/if}
      <button type="button" class="btn-icon" title="Attach files" aria-label="Attach files" disabled={busy || held || uploading} onclick={() => picker?.click()}><Icon name="attach" /></button>
      {#if uploading}<span class="fine" role="status">Uploading…</span>{/if}
      {#if b}{#key b.id}<ModelPicker bot={b} idp="cmp" chip />{/key}{/if}
      <span class="composer-hint hide-narrow"><kbd>Enter</kbd> send · <kbd>Shift</kbd> <kbd>Enter</kbd> new line</span>
      <button type="submit" class="send" aria-label="Send" disabled={busy || held || uploading || !store.input.trim()}><Icon name="up" /></button>
    </div>
  </form>
</div>

<style>
  .send:disabled { opacity: .4; cursor: default; transform: none; }
  .send-error .btn-ghost:disabled { opacity: .6; }
  .slash-pop { position: fixed; inset: auto; margin: 0; padding: 6px; border: 0; border-radius: var(--r-md); background: var(--bg-raised); color: inherit; box-shadow: var(--float); }
  .slash-pop:not(:popover-open) { display: none; }
  .slash-pop ul { list-style: none; margin: 0; padding: 0; max-height: 40vh; overflow: auto; }
  .slash-pop li { display: flex; align-items: baseline; gap: 12px; min-height: 36px; padding: 6px 10px; border-radius: var(--r-sm); cursor: pointer; }
  .slash-pop li[aria-selected="true"] { background: var(--bg-active); box-shadow: inset 2px 0 0 var(--signal); }
  .slash-pop b { font-weight: var(--w-semi); flex-shrink: 0; }
  .slash-pop span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg-dim); font-size: var(--t-sm); }
  .slash-hint { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; padding: 6px 12px; border-radius: var(--r-md); background: var(--bg-sunken);
    font-size: var(--t-sm); color: var(--fg-dim); }
</style>
