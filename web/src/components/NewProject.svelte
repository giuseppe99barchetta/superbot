<script lang="ts">
  // New project window: the name only; Bots and files are chosen on the project's page. Same dialog pattern as TextDialog (.dlg).
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";

  let dialog = $state<HTMLDialogElement>();
  let name = $state("");
  const title = $derived(name.trim());
  const dup = $derived(store.projects.some(p => p.name.toLowerCase() === title.toLowerCase()));

  export function open() {
    name = "";
    dialog?.showModal();
  }
  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!title || dup) return;
    store.projects.push({ name: title, bots: [], files: [], tasks: [] });
    store.project = title; store.saveProjects();
    dialog?.close();
  }
</script>

<dialog class="dlg" bind:this={dialog} aria-labelledby="np-title" closedby="any" onclick={e => { if (e.target === dialog) dialog?.close(); }}>
  <form onsubmit={submit}>
    <header><h2 id="np-title">New project</h2><button type="button" class="btn-icon" aria-label="Close" onclick={() => dialog?.close()}><Icon name="close"/></button></header>
    <label class="dlg-field"><b>Name</b>
      <!-- svelte-ignore a11y_autofocus -->
      <input aria-label="Project name" bind:value={name} autofocus maxlength="60" autocomplete="off" placeholder="e.g. Launch" required aria-invalid={dup}/>
    </label>
    {#if dup}<p role="alert">A project with this name already exists.</p>{/if}
    <div class="tools"><button type="button" class="btn" onclick={() => dialog?.close()}>Cancel</button><button class="btn primary" disabled={!title || dup}>Create project</button></div>
  </form>
</dialog>
<style>
  p { color: var(--danger, var(--fg-dim)); margin: 0; }
</style>
