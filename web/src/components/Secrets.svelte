<script lang="ts">
  // Settings: the keys saved for the Bots (ADR 0027), by name. The server never gives a value back.
  import { store, whenBack } from "../lib/store.svelte.ts";
  import { deleteSecret, getSecrets } from "../lib/api.ts";
  import { ask } from "../lib/confirm.svelte.ts";
  import type { Secret } from "../lib/secrets.ts";
  import Avatar from "./Avatar.svelte";
  import SecretDialog from "./SecretDialog.svelte";

  let { active }: { active: boolean } = $props();
  let list = $state<Secret[] | null>(null), error = $state(""), add = $state<HTMLButtonElement>();
  let dialog: SecretDialog;
  const why = (err: unknown) => (err instanceof Error ? err.message : String(err));
  async function load() { error = ""; try { list = await getSecrets(); } catch (err) { error = why(err); } }
  $effect(() => { if (active) load(); });
  whenBack(() => error, load);
  async function remove(name: string) {
    if (!(await ask({ title: `Delete ${name}?`, text: "Bots can no longer use it.", ok: "Delete", danger: true }))) return;
    try { await deleteSecret(name); store.toast(`Deleted ${name}`); } catch (err) { store.toast(`Couldn't delete ${name}: ${why(err)}`); }
    await load();
    add?.focus(); // its row is gone
  }
</script>

<div class="top"><button type="button" class="btn" bind:this={add} onclick={() => dialog.open()}>Add secret</button></div>
{#if error}<p class="d-empty">Couldn't load them: {error}. <button type="button" class="link" onclick={load}>Try again</button></p>
{:else if !list}<p class="d-empty">Loading…</p>
{:else if !list.length}<p class="d-empty">No secrets saved.</p>
{:else}<ul class="set-bots">
  {#each list as s (s.name)}{@const bots = s.bots.map((b) => store.bot(b)).filter((b) => !!b)}
    <li>
      <span class="t-main"><b class="mono">{s.name}</b>
        <span class="who">{#each bots as b (b.id)}<span class="bot"><Avatar bot={b} size={18} state="" label={false} />{b.name}</span>{:else}No Bot can use it{/each}</span>
        {#if s.savedAt}<span>Saved {new Date(s.savedAt).toLocaleDateString([], { day: "numeric", month: "short" })}</span>{/if}</span>
      <span class="do"><button type="button" class="btn-ghost" aria-label="Replace {s.name}" onclick={() => dialog.open({ name: s.name })}>Replace</button>
        <button type="button" class="btn-ghost" aria-label="Delete {s.name}" onclick={() => remove(s.name)}>Delete</button></span>
    </li>
  {/each}</ul>
{/if}
<p class="fine">To change which Bots can use one, replace it: the value has to be pasted again. Backups don't hold secrets.</p>
<SecretDialog bind:this={dialog} onsaved={load} />

<style>
  .top { margin: 10px 0; }
  .t-main { display: grid; gap: 2px; }
  .mono { font-family: var(--mono); font-size: var(--t-sm); }
  .who { display: flex; flex-wrap: wrap; gap: 2px 10px; } .bot { display: inline-flex; align-items: center; gap: 4px; }
  .do { display: flex; gap: 4px; }
</style>
