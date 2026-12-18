<script lang="ts">
  // A small modal form: an optional name and a text. One for relaunching a task with changes, saving or editing a prompt.
  // Native <dialog> (focus, Esc, backdrop); the error from the server shows inside; Cancel has the first focus.
  import { tick } from "svelte";
  import Icon from "./Icon.svelte";

  let { title, submit, nameLabel, textLabel = "Text", hint = "", onsubmit }: {
    title: string; submit: string; nameLabel?: string; textLabel?: string; hint?: string;
    /** Throws the message to show; resolves to close. */
    onsubmit: (v: { name: string; text: string }) => Promise<unknown>;
  } = $props();

  let dialog = $state<HTMLDialogElement>();
  let shown = $state(false); // the form exists only while the dialog is open: a closed one adds no fields to the page
  let name = $state(""), text = $state(""), error = $state(""), busy = $state(false);
  const id = $props.id();

  export async function open(v: { name?: string; text?: string } = {}) {
    name = v.name ?? ""; text = v.text ?? ""; error = ""; busy = false; shown = true;
    await tick(); // the form first: showModal() gives the focus to its autofocus (Cancel)
    dialog?.showModal();
  }
  async function send(e: SubmitEvent) {
    e.preventDefault();
    if (busy || !text.trim() || (nameLabel && !name.trim())) return;
    busy = true; error = "";
    try { await onsubmit({ name: name.trim(), text }); dialog?.close(); }
    catch (err) { error = err instanceof Error ? err.message : String(err); }
    busy = false;
  }
</script>

<dialog class="dlg" bind:this={dialog} aria-labelledby="{id}-t" closedby="any" onclose={() => (shown = false)} onclick={(e) => { if (e.target === dialog) dialog?.close(); }}>
  {#if shown}<form onsubmit={send}>
    <header><h2 id="{id}-t">{title}</h2><button type="button" class="btn-icon" aria-label="Close" onclick={() => dialog?.close()}><Icon name="close" /></button></header>
    {#if nameLabel}
      <label class="dlg-field"><b>{nameLabel}</b>
        <input bind:value={name} maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" required />
      </label>
    {/if}
    <label class="dlg-field"><b>{textLabel}</b>
      <textarea bind:value={text} rows="8" maxlength="100000" required></textarea>
    </label>
    {#if hint}<p class="dlg-hint">{hint}</p>{/if}
    {#if error}<p class="send-error" role="alert"><Icon name="off" /><span>{error}</span></p>{/if}
    <footer>
      <!-- svelte-ignore a11y_autofocus -->
      <button type="button" class="btn" autofocus onclick={() => dialog?.close()}>Cancel</button>
      <button type="submit" class="btn dlg-go" disabled={busy || !text.trim() || (!!nameLabel && !name.trim())}>{submit}</button>
    </footer>
  </form>{/if}
</dialog>
