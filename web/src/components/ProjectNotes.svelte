<script lang="ts">
  // The notes on a project's page: they save themselves (projectnotes.svelte.ts). Made anew for each project.
  import { untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { notesOf } from "../lib/projectnotes.svelte.ts";
  import type { Project } from "../lib/workspace.ts";
  import Icon from "./Icon.svelte";

  let { project }: { project: Project } = $props();
  const n = notesOf(untrack(() => project));
  let area = $state<HTMLTextAreaElement>();
  $effect(() => n.follow(project));
  $effect(() => { if (store.online) untrack(() => { if (n.st === "failed") void n.save(); }); }); // back on line, or back here
  $effect(() => () => void n.save()); // leaving the page doesn't always blur the field
</script>

<h3><label for="pn">Notes</label> <span class="dim" role="status">{{ "": "", saving: "Saving…", saved: "Saved", failed: "" }[n.st]}</span></h3>
{#if n.theirs !== null}
  <div class="clash" role="alert">
    <p><b>These notes were changed elsewhere.</b> Yours are below, not saved yet. The others:</p>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex: a scrollable region is reached by keyboard -->
    <blockquote tabindex="0" aria-label="The other notes">{n.theirs || "(empty)"}</blockquote>
    <div class="row"><button type="button" class="btn" onclick={() => { void n.keepMine(); area?.focus(); }}>Keep mine</button><button type="button" class="btn" onclick={() => { n.takeTheirs(); area?.focus(); }}>Use the others</button></div>
  </div>
{/if}
<textarea id="pn" class="input" rows="5" maxlength="8000" placeholder="Goals, limits, decisions" bind:this={area} value={n.text} oninput={(e) => n.write(e.currentTarget.value)} onblur={() => void n.save()} aria-describedby="pn-hint"></textarea>
{#if n.st === "failed"}<p class="t-error" role="alert"><Icon name="info" /><span>Not saved: {n.error}. {n.kept ? "This browser keeps them." : "They are only on this page: don't close it."}</span> <button type="button" class="link" onclick={() => void n.save()}>Try again</button></p>{/if}
<p class="dim" id="pn-hint">Bots read them with every request of this project.</p>

<style>
  .t-error { color: var(--fail-ink); }
  h3 { margin: 22px 0 8px; font-size: var(--t-md); font-weight: var(--w-semi); }
  .dim { color: var(--fg-dim); font-size: var(--t-sm); font-weight: var(--w-reg); margin: 6px 0 0; }
  textarea { width: 100%; min-height: 110px; resize: vertical; line-height: var(--lh-read); }
  .clash { margin: 0 0 10px; padding: 10px 14px; border-radius: var(--r-md); background: var(--attn-soft); font-size: var(--t-sm); }
  .clash p { margin: 0; color: var(--fg); }
  blockquote { max-height: 160px; margin: 8px 0; padding: 8px 10px; overflow: auto; border-radius: var(--r-sm); background: var(--bg-raised); white-space: pre-wrap; overflow-wrap: anywhere; }
  .row { display: flex; flex-wrap: wrap; gap: 8px; }
  @media (max-width: 720px) { textarea { font-size: 16px; } }
  @media (pointer: coarse) { .row .btn, .link { min-height: var(--tap); } }
</style>
