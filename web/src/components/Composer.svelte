<script lang="ts" module>
  import * as api from "../lib/api.ts";
  import type { Model } from "../lib/types.ts";
  const models: Record<string, Promise<Model[]>> = {}; // harness -> its list, read once
  const modelsOf = (h: string) => (models[h] ??= api.getModels(h).catch(() => []));
</script>

<script lang="ts">
  import { pastedFiles } from "../lib/paste.ts";
  import Voice from "./Voice.svelte";
  // Developer A: what you write to the Bot. Enter sends, Shift+Enter adds a line, the text is never lost.
  import { store } from "../lib/store.svelte.ts";
  import { HARNESS_NAMES, cap } from "../lib/format.ts";
  import { loadPrompts, promptsOf, slashWord, filterPrompts, preview } from "../lib/prompts.svelte.ts";
  import type { Prompt } from "../lib/types.ts";
  import Icon from "./Icon.svelte";

  let form = $state<HTMLFormElement>();
  let area = $state<HTMLTextAreaElement>();
  let dock = $state<HTMLElement>();
  const b = $derived(store.active);
  // Sending, its error and the text are the store's, per Bot: they outlive this component and never mix Bots.
  const out = $derived(b ? store.sending[b.id] : undefined);
  const busy = $derived(out?.state === "busy");
  // After an unsure send the same text goes again only with "Send again", never with Enter or this button.
  const held = $derived(out?.state === "unsure" && out.text === store.input.trim());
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
    if (uploading || busy || held) return void store.toast("Finish the current upload or send before adding files.");
    store.attachFiles(b.id, files);
  }

  // Meanwhile the field is read-only, so a second Enter can't send it twice.
  async function submit(e?: SubmitEvent) {
    e?.preventDefault();
    if (b && !uploading) await store.send(b.id, store.input.trim()); // the text of this gesture, read once
    area?.focus();
  }
  async function again() {
    if (b) await store.resend(b.id);
    area?.focus();
  }
  // ---- Saved prompts: "/" and a word offers this Bot's prompts. Choosing one fills the field (never sends it). ----
  let pop = $state<HTMLElement>();
  let off = $state<string | null>(null); // the text for which Esc closed the list
  let pa = $state(0); // the active option
  const word = $derived(b ? slashWord(store.input) : null);
  $effect(() => { if (b && word !== null) loadPrompts(b.id); });
  const hits = $derived(b && word !== null && off !== store.input ? filterPrompts(promptsOf(b.id), word) : []);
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
    store.input = p.text;
    area?.focus();
  }
  function popKey(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); pa = (pa + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length; return true; }
    if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) { e.preventDefault(); if (!e.repeat) choose(hits[pa]); return true; }
    if (e.key === "Escape") { e.preventDefault(); off = store.input; return true; }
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
    if (sizes || !area) return;
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight}px`;
  });
  // The dock's height moves the "newest" button above it.
  $effect(() => {
    if (!dock) return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty("--dock-h", `${dock!.offsetHeight}px`));
    ro.observe(dock);
    return () => ro.disconnect();
  });

  // ---- Model and effort: saved on the Bot, so each Bot keeps its own ----
  let list = $state<Model[]>([]);
  $effect(() => {
    const h = b?.harness;
    if (h) modelsOf(h).then((l) => { if (b?.harness === h) list = l; });
  });
  const all = $derived([...new Set(list.flatMap((m) => m.efforts))]);
  // A Bot saved with an alias (e.g. "opus") shows as its exact model.
  const isCurrent = (m: Model) => !!b && (m.id === (b.model || "") || (!!b.model && !!m.aliases?.includes(b.model)));
  const options = $derived.by(() => {
    const o: Model[] = [{ id: "", label: store.phone ? "Model" : "Default model", efforts: all }, ...list];
    if (b?.model && !list.some(isCurrent)) o.push({ id: b.model, label: b.model, efforts: all });
    return o;
  });
  const current = $derived(options.find(isCurrent) ?? options[0]);
  // A failed save puts the control back to what is true: the select reads the Bot again.
  let rev = $state(0);
  async function setModel(id: string) {
    const m = list.find((x) => x.id === id);
    const effort = m && b?.effort && !m.efforts.includes(b.effort) ? null : b?.effort ?? null; // keep the effort only if the new model has it
    if (!(await store.patchBot({ model: id || null, effort }))) rev++;
  }
  async function setEffort(v: string) { if (!(await store.patchBot({ effort: v || null }))) rev++; }

  const slash = $derived(store.input.startsWith("/") && !popOpen);
</script>

<div class="dock" bind:this={dock}>
  {#if out?.error}
    <p class="send-error" role="alert"><Icon name="off" /><span>{out.error}</span>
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
    <textarea bind:this={area} rows="1" role="combobox" aria-haspopup="listbox" aria-autocomplete="list" aria-expanded={popOpen} aria-controls="slash-list" aria-activedescendant={popOpen ? `slash-o-${pa}` : undefined} autocomplete="off" enterkeyhint="send" aria-label="Message {b?.name ?? ''}" placeholder="Message {b?.name ?? ''}…"
      readonly={busy} bind:value={store.input} onpaste={paste} onkeydown={keydown} onkeyup={release} onblur={release}></textarea>
    <div class="composer-bar">
      <input type="file" multiple hidden bind:this={picker} onchange={attach} />
      {#if !busy && !held}<Voice />{/if}
      <button type="button" class="btn-icon" title="Attach files" aria-label="Attach files" disabled={busy || held || uploading} onclick={() => picker?.click()}><Icon name="attach" /></button>
      {#if uploading}<span class="fine" role="status">Uploading…</span>{/if}
      {#if b && list.length}
        {#key rev}
          <label class="chip-select"><span class="sr-only">Model</span>
            <select value={current.id} onchange={(e) => setModel(e.currentTarget.value)}>
              {#each options as m (m.id)}<option value={m.id}>{m.label}</option>{/each}
            </select><Icon name="down" /></label>
          {#if current.efforts.length}
            <label class="chip-select"><span class="sr-only">Effort</span>
              <select value={b.effort || ""} onchange={(e) => setEffort(e.currentTarget.value)}>
                <option value="">{store.phone ? "Effort" : "Default effort"}</option>
                {#each current.efforts as e (e)}<option value={e}>{cap(e)}</option>{/each}
              </select><Icon name="down" /></label>
          {/if}
        {/key}
      {/if}
      <span class="composer-hint hide-narrow"><kbd>Enter</kbd> send · <kbd>Shift</kbd> <kbd>Enter</kbd> new line</span>
      <button type="submit" class="send" aria-label="Send" disabled={busy || held || uploading || !store.input.trim()}><Icon name="up" /></button>
    </div>
  </form>
</div>

<style>
  .chip-select { position: relative; padding: 0; min-width: 0; flex: 0 1 auto; }
  .chip-select select { appearance: none; border: 0; min-height: 28px; padding: 0 26px 0 10px; border-radius: var(--r-pill); background: none;
    font-size: var(--t-sm); font-weight: var(--w-med); cursor: pointer; width: 100%; min-width: 0; max-width: 22ch; text-overflow: ellipsis; }
  .chip-select select:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .chip-select :global(.ic) { position: absolute; right: 6px; pointer-events: none; }
  .chip-select:hover { background: var(--bg-hover); }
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
  @media (max-width: 720px) { .chip-select select { min-height: 36px; font-size: 16px; } }
</style>
