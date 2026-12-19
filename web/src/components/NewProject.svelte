<script lang="ts">
  // New project window: name, Bots and an optional file shortcut. Same dialog pattern as TextDialog (.dlg).
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";

  let dialog = $state<HTMLDialogElement>();
  let name = $state(""), bots = $state<string[]>([]), fbot = $state(""), area = $state("workspace"), path = $state("");
  const title = $derived(name.trim());
  const dup = $derived(store.projects.some(p => p.name.toLowerCase() === title.toLowerCase()));

  export function open() {
    name = ""; path = ""; area = "workspace"; bots = []; fbot = store.activeId ?? store.bots[0]?.id ?? "";
    dialog?.showModal();
  }
  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!title || dup) return;
    const file = path.trim().replace(/^\/+/, "");
    store.projects.push({ name: title, bots: [...bots], files: file && fbot ? [{ bot: fbot, area, path: file }] : [], tasks: [] });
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
    <fieldset><legend>Bots</legend>
      {#each store.bots as b (b.id)}<label class="line"><input type="checkbox" value={b.id} bind:group={bots}/>{b.name}</label>{/each}
    </fieldset>
    <fieldset><legend>File shortcut (optional)</legend>
      <select aria-label="File Bot" bind:value={fbot}>{#each store.bots as b (b.id)}<option value={b.id}>{b.name}</option>{/each}</select>
      <select aria-label="File location" bind:value={area}><option value="workspace">Shared workspace</option><option value="attachments">Bot attachments</option></select>
      <input aria-label="File path" bind:value={path} maxlength="300" autocomplete="off" placeholder="docs/plan.md"/>
    </fieldset>
    <div class="tools"><button type="button" class="btn" onclick={() => dialog?.close()}>Cancel</button><button class="btn primary" disabled={!title || dup}>Create project</button></div>
  </form>
</dialog>
<style>
  fieldset { display: grid; gap: 8px; border: 0; padding: 0; margin: 0; }
  legend { font-size: var(--t-sm); font-weight: var(--w-semi); margin-bottom: 6px; }
  p { color: var(--danger, var(--fg-dim)); margin: 0; }
</style>
