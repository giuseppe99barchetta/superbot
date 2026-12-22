<script lang="ts">
  // New project: a name, nothing else; the rest is on its page. One window for the whole app (store.newProject), outside
  // the composer's form. MWG dialog, forms.
  import { store } from "../lib/store.svelte.ts";
  import { createProject } from "../lib/api.ts";
  import Icon from "./Icon.svelte";

  let dialog = $state<HTMLDialogElement>(), field = $state<HTMLInputElement>();
  let name = $state(""), error = $state(""), busy = $state(false);
  $effect(() => { if (dialog) { name = error = ""; dialog.showModal(); } });

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    const ask = store.newProject;
    busy = true; error = "";
    try {
      const { id } = await createProject(name.trim());
      await store.read(store.fetchProjects);
      if (ask && store.newProject === ask) { dialog?.close(); ask.done(id); } // closed meanwhile: the project is there, and that's all
    } catch (err) { if (store.newProject === ask) { error = err instanceof Error ? err.message : String(err); field?.focus(); } } // the name stays written
    busy = false;
  }
</script>

{#if store.newProject}
<dialog class="dlg dlg-confirm np" bind:this={dialog} aria-labelledby="np-title" closedby="any" onclose={() => (store.newProject = null)} onclick={(e) => { if (e.target === dialog) dialog?.close(); }}>
  <form onsubmit={submit}>
    <h2 id="np-title">New project</h2>
    <label class="dlg-field"><b>Name</b>
      <!-- svelte-ignore a11y_autofocus -->
      <input name="name" bind:this={field} bind:value={name} oninput={() => (error = "")} autofocus maxlength="60" autocomplete="off" enterkeyhint="done" required aria-invalid={!!error} aria-describedby="np-hint" />
    </label>
    <div id="np-hint">{#if error}<p class="send-error" role="alert"><Icon name="off" /><span>{error}</span></p>{:else}<p class="dlg-hint">Folder, notes and Bots can come later.</p>{/if}</div>
    <footer><button type="button" class="btn" onclick={() => dialog?.close()}>Cancel</button><button class="btn dlg-go" disabled={busy}>Create</button></footer>
  </form>
</dialog>
{/if}

<style>
  /* On a phone it sits high, clear of the keyboard. */
  @media (max-width: 720px) { .np { margin-top: calc(env(safe-area-inset-top) + min(72px, 8vh)); } }
</style>
