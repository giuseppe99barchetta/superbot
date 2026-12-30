<script lang="ts">
  // The Prompts tab of a Bot's panel: its saved prompts. Rename in place, edit the text in a dialog, delete after a confirm.
  import { loadPrompts, prompts, promptsOf, editPrompt, removePrompt, preview } from "../lib/prompts.svelte.ts";
  import { store, whenBack } from "../lib/store.svelte.ts";
  import type { Bot, Prompt } from "../lib/types.ts";
  import Icon from "./Icon.svelte";
  import { ask } from "../lib/confirm.svelte.ts";
  import TextDialog from "./TextDialog.svelte";

  let { bot }: { bot: Bot } = $props();
  $effect(() => { loadPrompts(bot.id); });
  whenBack(() => prompts[bot.id] === "failed", () => loadPrompts(bot.id, true));
  const st = $derived(prompts[bot.id]);
  const list = $derived(promptsOf(bot.id));
  let err = $state<Record<number, string>>({});
  let editing = $state<Prompt | null>(null);
  let dlg = $state<TextDialog>();
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

  async function rename(p: Prompt, el: HTMLInputElement) {
    const name = el.value.trim();
    if (name === p.name) { delete err[p.id]; return; }
    try { await editPrompt(bot.id, p.id, { name }, p); delete err[p.id]; }
    catch (e) {
      const theirs = (e as { theirs?: Prompt }).theirs; // the field shows theirs now: nothing is left there to save again
      err[p.id] = theirs ? `Changed elsewhere meanwhile: it is now /${theirs.name}. Nothing was saved. Type your name again to replace it.` : msg(e);
      el.value = theirs?.name ?? p.name;
    }
  }
  async function del(p: Prompt) {
    if (!await ask({ title: `Delete the prompt /${p.name}?`, ok: "Delete prompt", danger: true })) return;
    try { await removePrompt(bot.id, p.id); } catch (e) { err[p.id] = msg(e); }
  }
</script>

<section>
  <h3 id="pr-h">Saved prompts {#if Array.isArray(st)}<span class="num">{list.length}</span>{/if}</h3>
  {#if st === "failed"}
    <div class="task-list"><div class="t-row"><span class="t-main"><b>Couldn't load prompts.</b></span><button type="button" class="btn-ghost sm" onclick={() => loadPrompts(bot.id, true)}><Icon name="retry" /><span>Try again</span></button></div></div>
  {:else if !st || st === "loading"}
    <p class="d-empty">Loading…</p>
  {:else if !list.length}
    <p class="d-empty">No prompts yet. Write a message, press <kbd>Ctrl</kbd> <kbd>K</kbd> and choose “Save message as prompt…”. Then type <kbd>/</kbd> in {bot.name}'s message box to use it.</p>
  {:else}
    <ul class="task-list prompts" aria-labelledby="pr-h">
      {#each list as p (p.id)}
        <li>
          <span class="t-main">
            <span class="p-line"><span aria-hidden="true">/</span><input class="p-name" value={p.name} maxlength="40" aria-label="Name of prompt /{p.name}" spellcheck="false" autocomplete="off"
              onchange={(e) => rename(p, e.currentTarget)} onkeydown={(e) => e.key === "Enter" && e.currentTarget.blur()} /></span>
            <span class="p-pre">{preview(p.text)}</span>
            {#if err[p.id]}<span class="field-err" role="alert">{err[p.id]}</span>{/if}
          </span>
          <button type="button" class="btn-ghost sm" aria-label="Edit /{p.name}" onclick={() => { editing = p; dlg?.open({ text: p.text }); }}>Edit</button>
          <button type="button" class="btn-icon sm" aria-label="Delete /{p.name}" title="Delete" onclick={() => del(p)}><Icon name="close" /></button>
        </li>
      {/each}
    </ul>
  {/if}
</section>
<TextDialog bind:this={dlg} title={editing ? `Edit /${editing.name}` : "Edit prompt"} submit="Save" textLabel="Prompt"
  onsubmit={async ({ text }) => {
    if (!editing) return;
    try { await editPrompt(bot.id, editing.id, { text }, editing); }
    catch (e) { editing = (e as { theirs?: Prompt }).theirs ?? editing; throw e; } // the next Save is over what was just shown
  }} />

<style>
  .p-line { display: flex; align-items: center; gap: 2px; font-weight: var(--w-semi); }
  .p-name { min-width: 0; flex: 1; padding: 2px 6px; border: 1px solid transparent; border-radius: var(--r-xs); background: none; font-weight: var(--w-semi); }
  .p-name:hover { border-color: var(--line-strong); } .p-name:focus-visible { outline: none; border-color: var(--focus); box-shadow: 0 0 0 1px var(--focus); }
  .p-pre { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg-dim); font-size: var(--t-xs); }
  .prompts li { display: flex; align-items: center; gap: 6px; }
  .prompts .t-main { flex: 1; min-width: 0; display: grid; }
</style>
