<script lang="ts">
  // Settings → Model router: the policy as TOML text, checked and saved by the server (GET/PUT /api/router). The switch only
  // flips `enabled` in that text. Nothing here decides anything: it shows what the server says, its warnings and its recent picks.
  import { tick } from "svelte";
  import * as api from "../lib/api.ts";
  import { ask } from "../lib/confirm.svelte.ts";
  import { money, when } from "../lib/format.ts";
  import { routeBadge, setEnabled } from "../lib/router.ts";
  import { store } from "../lib/store.svelte.ts";
  import type { RouterStats, RouterView } from "../lib/types.ts";

  let { active }: { active: boolean } = $props();
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const id = $props.id();
  let view = $state<RouterView | null>(null), stats = $state<RouterStats | null>(null);
  let text = $state(""), busy = $state(false), loadError = $state<string | null>(null);
  let problem = $state<{ text: string; line: number | null } | null>(null); // from a refused save
  let note = $state<string | null>(null);
  let area = $state<HTMLTextAreaElement>();
  const dirty = $derived(!!view && text !== view.text);
  const shownProblem = $derived(problem ?? (!dirty && view && !view.valid ? { text: view.error ?? "The saved policy can't be used.", line: view.line } : null));

  async function load() {
    try { view = await api.getRouter(); text = view.text; loadError = null; } catch (e) { loadError = msg(e); return; }
    api.getStats(7).then((s) => (stats = s.router ?? null)).catch(() => (stats = null));
    if (store.board === null) store.loadBoard();
  }
  $effect(() => { if (active) load(); });

  async function save(next: string | null) {
    busy = true; problem = null; note = null;
    try { view = await api.putRouter(next); text = view.text; note = next === null ? "Back to the built-in policy (off)." : "Saved."; }
    catch (e) { problem = { text: msg(e), line: (e as { line?: number }).line ?? null }; }
    busy = false;
    if (problem) { await tick(); jump(problem.line); } // the editor is enabled again: focus lands in it
  }
  // Put the caret at the start of the line the server names, so the fix is where the focus is.
  function jump(line: number | null) {
    if (!area) return;
    area.focus();
    if (line && line > 0) { const at = text.split("\n").slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0); area.setSelectionRange(at, at); }
  }
  // The box flips under the finger before the server answers: after a refusal it must show the saved state again.
  async function toggle(el: HTMLInputElement) { await save(setEnabled(text, el.checked)); el.checked = view?.enabled ?? false; }
  async function reset() {
    if (await ask({ title: "Go back to the built-in policy?", text: "Your policy is replaced by the default, which is off. Tasks keep the model they were already given.", ok: "Restore default", danger: true })) save(null);
  }

  const recent = $derived((store.board ?? []).filter((t) => t.route).sort((a, b) => b.createdAt - a.createdAt).slice(0, 8));
  const levels = (l: Record<string, { model: string; effort: string | null }>) => Object.entries(l).map(([k, v]) => `${k} ${v.model}${v.effort ? `/${v.effort}` : ""}`).join(" · ");
</script>

{#if loadError}
  <p class="field-err" role="alert">Couldn't load the router: {loadError}</p>
{:else if !view}
  <div class="skeleton" role="status" aria-label="Loading the router"></div>
{:else}
  <div class="field-switch">
    <label for="{id}-on"><b>Choose models automatically</b><span>For the Bots the policy lists, a task gets the cheapest model that fits it. A model you name yourself always wins.{dirty ? " Save or revert your edits first." : ""}</span></label>
    <input type="checkbox" role="switch" id="{id}-on" checked={view.enabled} disabled={busy || dirty} onchange={(e) => toggle(e.currentTarget)} />
  </div>
  <p class="rt-status" role="status">
    {view.enabled ? "On" : "Off"}{view.saved ? "" : " · built-in policy"}
    {#if view.week} · Claude week {Math.round(view.week.utilization * 100)}%, resets {when(view.week.resetsAt)}{/if}
  </p>

  <h5 id="{id}-bots">Bots</h5>
  <ul class="rt-bots" aria-labelledby="{id}-bots">
    {#each view.bots as b (b.id)}
      <li><b>{b.name}</b> <span class="tag">{b.routed ? "routed" : "not routed"}</span> <small>{b.harness}{levels(b.levels) ? ` · ${levels(b.levels)}` : ""}</small></li>
    {/each}
  </ul>

  <h5><label for="{id}-text">Policy</label></h5>
  <p class="dlg-hint" id="{id}-hint">TOML. Rules are checked top to bottom, the first match wins. The server checks it before it saves anything.</p>
  <textarea bind:this={area} id="{id}-text" class="input rt-text" rows="18" spellcheck="false" autocomplete="off" bind:value={text} disabled={busy}
    aria-invalid={shownProblem ? "true" : undefined} aria-describedby="{id}-hint{shownProblem ? ` ${id}-err` : ""}"></textarea>
  {#if shownProblem}<p class="field-err" id="{id}-err" role="alert">{shownProblem.line ? `Line ${shownProblem.line}: ` : ""}{shownProblem.text.replace(/^line \d+:\s*/i, "")}</p>{/if}
  {#if view.warnings.length}<ul class="rt-warn" aria-label="Warnings">{#each view.warnings as w (w)}<li>{w}</li>{/each}</ul>{/if}
  <div class="tools">
    <button type="button" class="btn primary" disabled={busy || !dirty} onclick={() => save(text)}>Save policy</button>
    <button type="button" class="btn-ghost" disabled={busy || !dirty} onclick={() => { text = view!.text; problem = null; }}>Revert</button>
    <button type="button" class="btn-ghost" disabled={busy || (!view.saved && !dirty)} onclick={reset}>Restore default</button>
  </div>
  <p class="bk-note" role="status">{note ?? ""}</p>

  <h5 id="{id}-rec">Latest decisions <small>last 24 hours</small></h5>
  {#if recent.length}
    <ul class="rt-recent" aria-labelledby="{id}-rec">
      {#each recent as t (t.id)}<li><span class="tag">{routeBadge(t)}</span> <button type="button" class="rt-link" onclick={() => { store.settingsOpen = false; store.openTask(t.id); }}>#{t.id} {t.title || t.text || ""}</button>{#if t.route?.cap} <small>capped: {t.route.cap}</small>{/if}</li>{/each}
    </ul>
  {:else}<p class="fine">No routed task in the last 24 hours.</p>{/if}
  {#if stats && stats.tasks}
    <p class="fine">Estimated saving, 7 days: <b>{money(stats.estNetUsd)}</b> <span class="tag">estimate</span> It compares prices set in the policy, not what each model would really have used.</p>
  {/if}
{/if}

<style>
  .rt-text { width: 100%; min-height: 40vh; padding: 12px; resize: vertical; font-family: var(--mono, ui-monospace, monospace); font-size: var(--t-sm); line-height: 1.5; tab-size: 2; white-space: pre; overflow: auto; }
  .rt-text[aria-invalid="true"] { border-color: var(--fail-ink); }
  .rt-status { margin: 4px 0 8px; font-size: var(--t-sm); color: var(--fg-dim); }
  .rt-bots, .rt-recent, .rt-warn { list-style: none; margin: 4px 0 8px; padding: 0; display: grid; gap: 6px; font-size: var(--t-sm); }
  .rt-bots small, .rt-recent small { color: var(--fg-dim); overflow-wrap: anywhere; }
  .rt-warn li { padding: 8px 12px; border-radius: var(--r-md); background: var(--attn-soft); }
  .rt-link { background: none; border: 0; padding: 4px 0; text-align: left; text-decoration: underline; cursor: pointer; overflow-wrap: anywhere; }
  .rt-link:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .bk-note { margin: 0; min-height: 1.4em; font-size: var(--t-sm); }
  @media (max-width: 720px) { .tools :global(.btn), .tools :global(.btn-ghost) { min-height: 44px; } }
</style>
