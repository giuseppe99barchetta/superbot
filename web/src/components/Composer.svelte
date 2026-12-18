<script lang="ts" module>
  import * as api from "../lib/api.ts";
  import type { Model } from "../lib/types.ts";
  const models: Record<string, Promise<Model[]>> = {}; // harness -> its list, read once
  const modelsOf = (h: string) => (models[h] ??= api.getModels(h).catch(() => []));
</script>

<script lang="ts">
  // Developer A: what you write to the Bot. Enter sends, Shift+Enter adds a line, the text is never lost.
  import { untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { HARNESS_NAMES, cap } from "../lib/format.ts";
  import Icon from "./Icon.svelte";

  let form = $state<HTMLFormElement>();
  let area = $state<HTMLTextAreaElement>();
  let dock = $state<HTMLElement>();
  let busy = $state(false);
  const b = $derived(store.active);

  // ---- Unsent text, per Bot, kept in this browser: switching Bot or reloading never loses it ----
  const key = (id: string) => `draft:${id}`;
  const keep = (id: string, v: string) => { try { v ? localStorage.setItem(key(id), v) : localStorage.removeItem(key(id)); } catch { /* not kept */ } };
  const kept = (id: string) => { try { return localStorage.getItem(key(id)) ?? ""; } catch { return ""; } };
  let shownFor: string | null = null;
  $effect(() => {
    const id = store.activeId;
    untrack(() => {
      if (id === shownFor) return;
      if (shownFor) keep(shownFor, store.input);
      shownFor = id;
      if (id) store.input = kept(id);
    });
  });
  $effect(() => { const v = store.input; if (shownFor) untrack(() => keep(shownFor!, v)); });

  // The text goes only after the server took it; meanwhile the field is read-only, so a second Enter can't send it twice.
  async function submit(e?: SubmitEvent) {
    e?.preventDefault();
    const text = store.input.trim();
    if (!text || busy) return;
    busy = true;
    const sent = await store.send(text);
    busy = false;
    if (sent) store.input = "";
    area?.focus();
  }
  // Enter sends, Shift+Enter adds a line. Not while an IME is composing (keyCode 229 covers Safari). MWG ime-safe-enter-submit.
  function keydown(e: KeyboardEvent) {
    if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    if (!e.isComposing && e.keyCode !== 229) form?.requestSubmit();
  }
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
    const o: Model[] = [{ id: "", label: "Default model", efforts: all }, ...list];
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

  const slash = $derived(store.input.startsWith("/"));
</script>

<div class="dock" bind:this={dock}>
  {#if store.sendError}
    <p class="send-error" role="alert"><Icon name="off" /><span>{store.sendError}</span>
      <button type="button" class="btn-ghost sm" disabled={busy} onclick={() => submit()}><Icon name="retry" /><span>Retry</span></button></p>
  {/if}
  {#if slash}<p class="slash-hint"><kbd>/</kbd><span>Sent to {HARNESS_NAMES[b?.harness ?? ""] ?? "the harness"} as written: its commands and skills run there.</span></p>{/if}
  <form class="composer" bind:this={form} onsubmit={submit}>
    <textarea bind:this={area} rows="1" autocomplete="off" enterkeyhint="send" aria-label="Message {b?.name ?? ''}" placeholder="Message {b?.name ?? ''}…"
      readonly={busy} bind:value={store.input} onkeydown={keydown} oninput={() => (store.sendError = "")}></textarea>
    <div class="composer-bar">
      {#if b && list.length}
        {#key rev}
          <label class="chip-select"><span class="sr-only">Model</span>
            <select value={current.id} onchange={(e) => setModel(e.currentTarget.value)}>
              {#each options as m (m.id)}<option value={m.id}>{m.label}</option>{/each}
            </select><Icon name="down" /></label>
          {#if current.efforts.length}
            <label class="chip-select"><span class="sr-only">Effort</span>
              <select value={b.effort || ""} onchange={(e) => setEffort(e.currentTarget.value)}>
                <option value="">Default effort</option>
                {#each current.efforts as e (e)}<option value={e}>{cap(e)}</option>{/each}
              </select><Icon name="down" /></label>
          {/if}
        {/key}
      {/if}
      <span class="composer-hint hide-narrow"><kbd>Enter</kbd> send · <kbd>Shift</kbd> <kbd>Enter</kbd> new line</span>
      <button type="submit" class="send" aria-label="Send" disabled={busy || !store.input.trim()}><Icon name="up" /></button>
    </div>
  </form>
</div>

<style>
  .chip-select { position: relative; padding: 0; }
  .chip-select select { appearance: none; border: 0; min-height: 28px; padding: 0 26px 0 10px; border-radius: var(--r-pill); background: none;
    font-size: var(--t-sm); font-weight: var(--w-med); cursor: pointer; max-width: 22ch; text-overflow: ellipsis; }
  .chip-select select:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .chip-select :global(.ic) { position: absolute; right: 6px; pointer-events: none; }
  .chip-select:hover { background: var(--bg-hover); }
  .send:disabled { opacity: .4; cursor: default; transform: none; }
  .send-error .btn-ghost:disabled { opacity: .6; }
  .slash-hint { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; padding: 6px 12px; border-radius: var(--r-md); background: var(--bg-sunken);
    font-size: var(--t-sm); color: var(--fg-dim); }
  @media (max-width: 720px) { .chip-select select { min-height: 36px; font-size: 16px; } }
</style>
