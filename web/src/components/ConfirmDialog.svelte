<script lang="ts">
  // The app's confirm dialog: native <dialog> (focus trap, Esc, backdrop). The safe choice has the first focus.
  // The second click of a double click belongs to the button that opened it: it answers nothing here (so no closedby="any": the browser would close on it).
  import { confirmState } from "../lib/confirm.svelte.ts";
  import WorkNote from "./WorkNote.svelte";
  let dialog = $state<HTMLDialogElement>();
  const r = $derived(confirmState.req);
  $effect(() => {
    if (r && dialog && !dialog.open) { dialog.returnValue = ""; dialog.showModal(); dialog.scrollTop = 0; } // a long text starts at its first line, though the focus is on Cancel below it
  });
  function closed() {
    if (dialog?.open) return; // the event comes late: another ask is on show by now, and it answered the one before
    const req = confirmState.req;
    confirmState.req = null;
    req?.done(dialog?.returnValue === "ok");
  }
</script>

<dialog class="dlg dlg-confirm" bind:this={dialog} aria-labelledby="confirm-t" aria-describedby={[r?.text && "confirm-d", r?.note && "confirm-n"].filter(Boolean).join(" ") || undefined} onclose={closed}
  onclickcapture={(e) => { if (e.detail > 1) { e.preventDefault(); e.stopPropagation(); } }} onclick={(e) => { if (e.target === dialog) dialog?.close(); }}>
  {#if r}<form method="dialog">
    <h2 id="confirm-t">{r.title}</h2>
    {#if r.text}<p id="confirm-d" class="dlg-hint">{r.text}</p>{/if}
    {#if r.note}<WorkNote id="confirm-n" text={r.note} />{/if}
    <footer>
      <!-- svelte-ignore a11y_autofocus -->
      <button value="cancel" class="btn" autofocus>{r.cancel ?? "Cancel"}</button>
      <button value="ok" class="btn dlg-go" class:is-danger={r.danger}>{r.ok}</button>
    </footer>
  </form>{/if}
</dialog>
