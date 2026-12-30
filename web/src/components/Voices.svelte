<script lang="ts">
  // Settings → Voices: the local voices (TTS_CMD), a trial phrase for each, and the one in use.
  import * as api from "../lib/api.ts";
  import { store, whenBack } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
  import { onDestroy } from "svelte";

  let { active }: { active: boolean } = $props();
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  let list = $state<api.Voices | null>(null), error = $state<string | null>(null), note = $state("");
  let busy = $state(""), heard = $state<{ id: string; url: string } | null>(null);
  const made = new Map<string, string>(); // id → blob URL: a second listen is immediate

  async function load() {
    try { list = await api.getVoices(); error = null; } catch (e) { error = msg(e); }
  }
  $effect(() => { void store.settingsRev; if (active) load(); });
  whenBack(() => error, load);
  $effect(() => { if (!active) heard = null; }); // left the page: nothing goes on playing
  onDestroy(() => made.forEach((url) => URL.revokeObjectURL(url)));

  let saving = Promise.resolve(); // one save after the other: the last tap is the one that stays
  function choose(id: string) {
    saving = saving.then(async () => {
      note = "";
      try { list = await api.putVoice(id); note = "Saved"; } catch (e) { note = msg(e); await load(); }
    });
  }
  async function hear(id: string) {
    note = ""; heard = null;
    let url = made.get(id);
    if (!url) {
      busy = id;
      try { url = URL.createObjectURL(await api.voiceSample(id)); made.set(id, url); }
      catch (e) { note = msg(e); return; }
      finally { busy = ""; }
    }
    if (active) heard = { id, url };
  }
  // Safari may not let a sound start after the wait for it: its own play button is there.
  const play = (el: HTMLAudioElement) => { el.play().catch(() => {}); };
</script>

{#if error}
  <p class="field-err" role="alert">Couldn't load the voices: {error}. <button type="button" class="link" onclick={load}>Try again</button></p>
{:else if !list}
  <p class="d-empty" role="status">Loading…</p>
{:else if !list.voices.length}
  <p class="d-empty">The voice program lists no voices.</p>
{:else}
  <p class="fine" role="status">{note || (busy ? "Preparing the voice. It can take a few seconds." : list.selected ? "" : "No voice chosen yet.")}</p>
  <ul class="voices" role="radiogroup" aria-label="Voice in use">
    {#each list.voices as v (v.id)}
      <li>
        <label><input type="radio" name="voice" checked={list.selected === v.id} onchange={() => choose(v.id)} /><span>{v.name}</span></label>
        <button type="button" class="btn sm" aria-label="Listen to {v.name}" disabled={!!busy} onclick={() => hear(v.id)}><Icon name="speak" />{busy === v.id ? "Preparing…" : "Listen"}</button>
        {#if heard?.id === v.id}<audio controls src={heard.url} aria-label="Trial phrase, {v.name}" use:play></audio>{/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  .voices { list-style: none; margin: 0; padding: 0; }
  li { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--line); }
  label { flex: 1; min-width: 0; min-height: 44px; display: flex; align-items: center; gap: 10px; }
  audio { width: 100%; }
</style>
