<script lang="ts">
  // Developer B: the Settings dialog. Done here: theme and animations (this browser). B adds notifications, workers,
  // approvals, usage, skills/MCP from /api/settings, /api/usage, /api/tools (store.settingsRev changes on every update).
  import { store, type Scheme } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
  let dialog: HTMLDialogElement;
  $effect(() => {
    if (store.settingsOpen && !dialog.open) dialog.showModal();
    else if (!store.settingsOpen && dialog.open) dialog.close();
  });
  const THEMES: [Scheme, string, string, string][] = [["light dark", "auto", "Auto", "Follows the system"], ["light", "light", "Light", ""], ["dark", "dark", "Dark", ""]];
</script>

<dialog class="dialog" bind:this={dialog} aria-labelledby="set-title" onclose={() => (store.settingsOpen = false)}>
  <nav class="set-nav" aria-label="Settings sections">
    <h2 id="set-title">Settings</h2>
    <a href="#set-general" aria-current="true"><Icon name="sliders" /><span>General</span></a>
  </nav>
  <div class="set-body" id="set-general">
    <header class="set-head">
      <h3>General</h3>
      <button type="button" class="btn-icon" aria-label="Close settings" onclick={() => (store.settingsOpen = false)}><Icon name="close" /></button>
    </header>
    <fieldset class="themes">
      <legend>Theme <span>This device only</span></legend>
      {#each THEMES as [value, v, label, help] (v)}
        <label class="theme-opt" data-v={v}>
          <input type="radio" name="theme" {value} checked={store.scheme === value} onchange={() => store.setScheme(value)} />
          <span class="theme-prev" aria-hidden="true"><i></i><i></i><i></i></span>
          <span>{label}{#if help}<small>{help}</small>{/if}</span>
        </label>
      {/each}
    </fieldset>
    <div class="field-switch">
      <label for="set-motion"><b>Animations</b><span>Bots move while they work. Off also when your system asks for less motion.</span></label>
      <input type="checkbox" role="switch" id="set-motion" checked={store.motion} onchange={(e) => store.setMotion(e.currentTarget.checked)} />
    </div>
  </div>
</dialog>
