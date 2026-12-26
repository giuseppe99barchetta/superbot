<script lang="ts">
  // Save a key for the Bots (ADR 0027): from this field to a file on the server, never in the chat, a draft, a toast or a URL.
  // The value lives only here, and goes when the dialog closes. No closing by a tap outside: it would lose what was pasted.
  import { tick } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { getSecrets, putSecret } from "../lib/api.ts";
  import { MAX_VALUE, nameError, oneLine, shape, type Secret } from "../lib/secrets.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";

  let { onsaved }: { /** Once saved, also if the dialog was closed meanwhile. */ onsaved?: (name: string, bots: string[]) => void } = $props();

  let dialog = $state<HTMLDialogElement>(), nameField = $state<HTMLInputElement>(), valueField = $state<HTMLInputElement>();
  let shown = $state(false), name = $state(""), value = $state(""), picks = $state<string[]>([]), list = $state<Secret[]>([]);
  let left = $state(false), lines = $state(false), error = $state(""), busy = $state(false);
  let asker = $state<string>(); // the Bot whose card asks: the name is its own, and it is ticked
  let turn = 0, chosen = false; // the user changed the ticks: from then on only they do
  const id = $props.id();
  // Chromium offers to save what a password field held, with the name as the user, whatever `autocomplete` says: a text field drawn as dots, where the browser can.
  const MASK = CSS.supports("-webkit-text-security", "disc");
  const bots = $derived([...store.bots].sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name)));
  const old = $derived(list.find((s) => s.name === name));
  const size = $derived([...value.trim()].length);
  const wrong = $derived(nameError(name));
  const valueError = $derived(lines ? "Only one-line values. SSH and PEM keys can't be saved here." : size > MAX_VALUE ? `At most ${MAX_VALUE.toLocaleString("en")} characters.` : "");
  const ready = $derived(!busy && !wrong && !valueError && size > 0 && picks.length > 0);

  /** With `bot`, for its card. */
  export async function open(v: { name?: string; bot?: string } = {}) {
    const now = ++turn;
    name = v.name ?? ""; value = error = ""; left = lines = busy = false; list = []; chosen = false;
    asker = v.bot && store.bot(v.bot) ? v.bot : undefined; known(); shown = true;
    await tick();
    dialog?.showModal();
    if (matchMedia("(pointer: fine)").matches) (asker ? valueField : nameField)?.focus(); // on a phone the keyboard would cover the rest
    try { const l = await getSecrets(); if (now === turn && shown) { list = l; known(); } } catch { /* the server refuses a name that is taken, and then it is asked */ }
  }
  /** The ticks until the user changes them: the Bot that asks, and those the name has if it is there already. */
  function known() {
    if (!chosen) picks = [...new Set([...(old?.bots.filter((b) => store.bot(b)) ?? []), ...(asker ? [asker] : [])])];
  }
  function typed(el: HTMLInputElement) {
    const at = el.selectionStart;
    name = shape(el.value);
    if (el.value !== name) { el.value = name; el.setSelectionRange(at, at); }
    known();
  }
  function into(e: Event, text = "") { lines = !oneLine(text); if (lines) e.preventDefault(); }
  /** The value goes at once: the browser's `close` event may come later. */
  function shut() { value = ""; dialog?.close(); }
  function closed() { turn++; shown = false; value = ""; }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    left = true;
    if (!ready) return;
    const now = turn, to = name, who = [...picks], here = () => now === turn;
    busy = true; error = "";
    try {
      await putSecret(to, { value: value.trim(), bots: who, replace: !!old });
      if (here()) shut();
      store.toast(`Saved ${to}`);
      onsaved?.(to, who);
    } catch (err) {
      if ((err as { status?: number }).status === 409 && here()) { // saved meanwhile: the next press replaces it, for the Bots ticked here
        const l = await getSecrets().catch(() => [...list, { name: to, bots: who, savedAt: null }]);
        if (here()) { list = l; chosen = true; if (!old) error = err instanceof Error ? err.message : String(err); }
      } else {
        const why = err instanceof Error ? err.message : String(err);
        if (here()) error = why; else store.toast(`Couldn't save ${to}: ${why}`);
      }
    }
    if (here()) busy = false;
  }
</script>

<dialog class="dlg" bind:this={dialog} aria-labelledby="{id}-t" oncancel={() => (value = "")} onclose={closed}>
  {#if shown}<form class="sec" onsubmit={save} autocomplete="off">
    <header><h2 id="{id}-t">Save a secret</h2><button type="button" class="btn-icon" aria-label="Close" onclick={shut}><Icon name="close" /></button></header>
    <div class="dlg-field"><label for="{id}-n"><b>Name</b></label>
      <input id="{id}-n" class="mono" bind:this={nameField} readonly={!!asker} value={name} oninput={(e) => { if (!(e as unknown as InputEvent).isComposing) typed(e.currentTarget); }} oncompositionend={(e) => typed(e.currentTarget)} onblur={() => (left ||= !!name)}
        placeholder="TMDB_KEY" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="next" aria-invalid={left && !!wrong} aria-describedby="{id}-nh" />
      <p class={left && wrong ? "field-err" : "dlg-hint"} id="{id}-nh" aria-live="polite">{left && wrong ? wrong : "Capitals, digits, _"}</p></div>
    <div class="dlg-field"><label for="{id}-v"><b>Value</b></label>
      <input id="{id}-v" bind:this={valueField} class:mask={MASK} type={MASK ? "text" : "password"} {value} oninput={(e) => { value = e.currentTarget.value; lines = false; }} onpaste={(e) => into(e, e.clipboardData?.getData("text"))} ondrop={(e) => into(e, e.dataTransfer?.getData("text"))}
        autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" aria-invalid={!!valueError} aria-describedby="{id}-vh" />
      <p class={valueError ? "field-err" : "dlg-hint"} id="{id}-vh" aria-live="polite">{valueError || `${size.toLocaleString("en")} ${size === 1 ? "character" : "characters"}`}</p></div>
    {#if old}<p class="notice" role="status"><Icon name="info" /><span>Replaces the value saved{old.savedAt ? ` on ${new Date(old.savedAt).toLocaleDateString([], { day: "numeric", month: "short" })}` : " before"}.</span></p>{/if}
    <fieldset aria-describedby="{id}-w" onchange={() => (chosen = true)}><legend>Who can use it</legend>
      {#each bots as b (b.id)}<label><input type="checkbox" value={b.id} bind:group={picks} /><Avatar bot={b} size={24} state="" label={false} /><span>{b.name}</span></label>{/each}
    </fieldset>
    <p class="dlg-hint" id="{id}-w" aria-live="polite">{picks.length ? "" : "Pick at least one Bot."}</p>
    <p class="dlg-hint">Kept in a file on the server, not in the chat. Bots share one system user, so this guards against mistakes, not against a hostile Bot.</p>
    {#if error}<p class="send-error" role="alert"><Icon name="off" /><span>{error}</span></p>{/if}
    <footer><button type="button" class="btn" onclick={shut}>Cancel</button><button type="submit" class="btn dlg-go" disabled={!ready} data-busy={busy}>{busy ? "Saving…" : old ? "Replace" : "Save secret"}</button></footer>
  </form>{/if}
</dialog>

<style>
  .sec { padding-bottom: 0; }
  .sec > * { min-width: 0; }
  .mono { font-family: var(--mono); } .mono::placeholder { color: var(--fg-faint); }
  .mask { -webkit-text-security: disc; }
  .sec .field-err, .sec .notice { margin: 0; } .sec .field-err { font-size: var(--t-sm); color: var(--fail-ink); }
  fieldset { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr)); gap: 0 12px; margin: 0; padding: 0; border: 0; }
  legend { padding: 0 0 4px; font-size: var(--t-sm); font-weight: var(--w-semi); }
  fieldset label { display: flex; align-items: center; gap: 10px; min-height: var(--tap); cursor: pointer; }
  fieldset label span { min-width: 0; overflow-wrap: anywhere; }
  fieldset input { flex: none; width: 20px; height: 20px; min-height: 0; padding: 0; accent-color: var(--signal); }
  .dlg-hint:empty { display: none; }
  /* The buttons stay in sight however many Bots there are. */
  footer { position: sticky; bottom: 0; margin-inline: -20px; padding: 12px 20px max(20px, env(safe-area-inset-bottom)); background: var(--bg-raised); border-top: 1px solid var(--line); }
</style>
