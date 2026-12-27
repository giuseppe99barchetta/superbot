<script lang="ts">
  // "Well done" and "Not like this" (ADR 0030): the user's words become a rule in the Bot's memory. The window shows the line as it will be written, and closes only once it is saved.
  // MWG dialog, forms, form-fields-automatically-fit-contents. Enter makes a new line, as on a phone: only the button saves.
  import { store } from "../lib/store.svelte.ts";
  import { ruleDrafts, ruleLine, rules } from "../lib/rules.svelte.ts";
  import type { Bot, Rule } from "../lib/types.ts";
  import Icon from "./Icon.svelte";

  let { bot, kind, save, close }: { bot: Bot; kind: Rule["kind"]; /** Rejects if it wasn't saved. */ save: (text: string) => Promise<void>; close: () => void } = $props();
  const MAX = 300, uid = $props.id(), offline = $derived(!store.online || store.stale), key = $derived(`${bot.id} ${kind}`);
  const text = $derived((ruleDrafts[key] ?? "").replace(/\s+/g, " ").trim()), long = $derived([...text].length), view = $derived(rules.of[bot.id]), full = $derived(!!view && view.rules.length >= view.max);
  let dialog = $state<HTMLDialogElement>(), area = $state<HTMLTextAreaElement>(), busy = $state(false), error = $state("");
  const why = $derived(offline ? "Offline. You can save it when the connection is back." : full ? `${view!.rules.length} of ${view!.max}: remove one first.` : long > MAX ? `Too long: ${long - MAX} over ${MAX} characters.` : !text ? "Write it in a few words to save it." : "");
  $effect(() => { if (!dialog || dialog.open) return; dialog.showModal(); area?.focus(); area?.setSelectionRange(area.value.length, area.value.length); });

  const shut = () => { if (!busy) dialog?.close(); };
  async function go() {
    if (busy || why) return;
    const k = key;
    busy = true; error = "";
    try { await save(text); delete ruleDrafts[k]; store.leftChanges.start(); dialog?.close(); } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      if (!dialog?.open) store.toast(`Couldn't save the rule: ${error}`, undefined, "rule"); // closed by the browser meanwhile: the words are still there
    }
    busy = false;
  }
</script>

<dialog class="dlg rule" bind:this={dialog} aria-labelledby="{uid}-t" aria-describedby="{uid}-d" oncancel={(e) => { if (busy) e.preventDefault(); }} onclose={() => { store.leftChanges.start(); close(); }}
  onclickcapture={(e) => { if (e.detail > 1 && !(e.target instanceof HTMLTextAreaElement)) { e.preventDefault(); e.stopPropagation(); } }} onclick={(e) => { if (e.target === dialog) shut(); }}>
  <header><h2 id="{uid}-t">What should {bot.name} {kind === "keep" ? "keep doing" : "change"}?</h2><button type="button" class="btn-icon" aria-label="Close" onclick={shut}><Icon name="close" /></button></header>
  <div class="in">
    <p class="dlg-hint" id="{uid}-d">It becomes a rule for all of {bot.name}’s jobs, from the next one on.</p>
    <label class="dlg-field"><b>Your rule</b>
      <textarea bind:this={area} rows="3" autocomplete="off" readonly={busy} aria-invalid={long > MAX || undefined} aria-describedby="{uid}-n {uid}-w" value={ruleDrafts[key] ?? ""} oninput={(e) => { ruleDrafts[key] = e.currentTarget.value; error = ""; }}></textarea></label>
    <p class="dlg-hint n" id="{uid}-n"><span>{long} of {MAX} characters</span>{#if view}<span>{view.rules.length} of {view.max} rules</span>{/if}</p>
    <div class="dlg-field"><b id="{uid}-p">Goes in its memory</b><p class="line" role="group" aria-labelledby="{uid}-p">{ruleLine(kind, text || "…")}</p></div>
    {#if error}<p class="send-error" role="alert"><Icon name="off" /><span>Not saved: {error}</span></p>{/if}
  </div>
  <footer>
    <p class="dlg-hint" id="{uid}-w" role="status">{busy ? "" : why}</p>
    <button type="button" class="btn" aria-disabled={busy} onclick={shut}>Cancel</button>
    <button type="button" class="btn dlg-go" disabled={!!why && !busy} aria-disabled={busy} onclick={go}>{busy ? "Saving…" : "Save"}</button>
  </footer>
</dialog>

<style>
  .rule[open] { display: flex; flex-direction: column; width: min(440px, 100% - 32px); overflow: hidden; cursor: default; }
  header { gap: 10px; padding: 14px 10px 6px 20px; } h2 { min-width: 0; overflow-wrap: anywhere; } header .btn-icon { flex: none; }
  .in { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: 14px; padding: 2px 20px 14px; }
  .rule textarea { width: 100%; field-sizing: content; min-height: 5.5em; max-height: 12em; overflow-wrap: anywhere; } .rule textarea[aria-invalid] { border-color: var(--fail-ink); }
  .n { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 12px; margin-top: -8px; }
  .line { margin: 0; padding: 10px 12px; border-radius: var(--r-sm); background: var(--bg-sunken); font-size: var(--t-sm); overflow-wrap: anywhere; }
  footer { flex-wrap: wrap; padding: 12px 20px max(16px, env(safe-area-inset-bottom)); border-top: 1px solid var(--line); } footer p { flex: 1 0 100%; min-height: 1.5em; }
  @media (max-width: 720px) { .rule[open] { width: 100%; } }
  @media (pointer: coarse) { footer .btn { min-height: var(--tap); } }
</style>
