<script lang="ts">
  // The app's confirm dialog: native <dialog> (focus trap, Esc, backdrop). The safe choice has the first focus.
  import { confirmState } from "../lib/confirm.svelte.ts";
  let dialog = $state<HTMLDialogElement>();
  const r = $derived(confirmState.req);
  $effect(() => {
    if (r && dialog && !dialog.open) { dialog.returnValue = ""; dialog.showModal(); }
  });
  function closed() {
    const req = confirmState.req;
    confirmState.req = null;
    req?.done(dialog?.returnValue === "ok");
  }
</script>

<dialog class="dlg dlg-confirm" bind:this={dialog} aria-labelledby="confirm-t" aria-describedby={r?.text ? "confirm-d" : undefined} closedby="any" onclose={closed}
  onclick={(e) => { if (e.target === dialog) dialog?.close(); }}>
  {#if r}<form method="dialog">
    <h2 id="confirm-t">{r.title}</h2>
    {#if r.text}<p id="confirm-d" class="dlg-hint">{r.text}</p>{/if}
    <footer>
      <!-- svelte-ignore a11y_autofocus -->
      <button value="cancel" class="btn" autofocus>{r.cancel ?? "Cancel"}</button>
      <button value="ok" class="btn dlg-go" class:is-danger={r.danger}>{r.ok}</button>
    </footer>
  </form>{/if}
</dialog>
