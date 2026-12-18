<script lang="ts">
  // Developer A: model and effort chips, / commands, Stop. The send rules below come from the old app.js.
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
  let form: HTMLFormElement;
  let busy = $state(false);

  // The text goes only after the server took it; meanwhile the field is read-only, so a second Enter can't send it twice.
  async function submit(e: SubmitEvent) {
    e.preventDefault();
    const text = store.input.trim();
    if (!text || busy) return;
    busy = true;
    const sent = await store.send(text);
    busy = false;
    if (sent) store.input = "";
  }
  // Enter sends, Shift+Enter adds a line. Not while an IME is composing (keyCode 229 covers Safari). MWG ime-safe-enter-submit.
  function keydown(e: KeyboardEvent) {
    if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    if (!e.isComposing && e.keyCode !== 229) form.requestSubmit();
  }
</script>

<div class="dock">
  {#if store.sendError}<p class="send-error" role="alert">{store.sendError}</p>{/if}
  <form class="composer" bind:this={form} onsubmit={submit}>
    <textarea rows="1" autocomplete="off" enterkeyhint="send" aria-label="Message" placeholder="Message {store.active?.name ?? ''}"
      readonly={busy} bind:value={store.input} onkeydown={keydown} oninput={() => (store.sendError = "")}></textarea>
    <div class="composer-bar"><span class="grow"></span><button type="submit" class="send" aria-label="Send"><Icon name="up" /></button></div>
  </form>
</div>
