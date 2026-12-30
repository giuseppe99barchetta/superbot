<script lang="ts">
  // Settings → Model router: the policy as TOML text, checked and saved by the server (GET/PUT /api/router). The switch only
  // flips `enabled` in that text. Nothing here decides anything: it shows what the server says, its warnings and its recent picks.
  import { tick } from "svelte";
  import * as api from "../lib/api.ts";
  import { ask } from "../lib/confirm.svelte.ts";
  import { money, when } from "../lib/format.ts";
  import { capText, proposalText, quotaText, routeBadge, setEnabled, setShadow } from "../lib/router.ts";
  import { store, whenBack } from "../lib/store.svelte.ts";
  import type { RouterProposal, RouterStats, RouterView } from "../lib/types.ts";

  let { active }: { active: boolean } = $props();
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const id = $props.id();
  let view = $state<RouterView | null>(null), stats = $state<RouterStats | null>(null);
  let text = $state(""), busy = $state(false), loadError = $state<string | null>(null);
  let problem = $state<{ text: string; line: number | null } | null>(null); // from a refused save
  let note = $state<string | null>(null);
  // The answer to a proposal or a restore, next to its list: the editor and its own messages can be screens away.
  let done = $state<{ at: "prop" | "hist"; text: string; bad: boolean } | null>(null);
  let doneEl = $state<HTMLElement>();
  let area = $state<HTMLTextAreaElement>();
  const dirty = $derived(!!view && text !== view.text);
  const shownProblem = $derived(problem ?? (!dirty && view && !view.valid ? { text: view.error ?? "The saved policy can't be used.", line: view.line } : null));

  async function load() {
    // Read again when the section is opened again: an edit not saved yet stays.
    try { const r = await api.getRouter(); const keep = dirty; view = r; if (!keep) text = r.text; loadError = null; } catch (e) { loadError = msg(e); return; }
    api.getStats(7).then((s) => (stats = s.router ?? null)).catch(() => (stats = null));
    if (store.board === null) store.loadBoard();
  }
  $effect(() => { if (active) load(); });
  whenBack(() => loadError, load);

  async function save(next: string | null) {
    busy = true; problem = null; note = null; done = null;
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

  // Converting writes the v2 text in the editor: nothing is saved until the user does.
  async function convert() {
    busy = true; problem = null; note = null; done = null;
    try {
      const c = await api.convertRouter();
      text = c.text; note = `Converted to v2 in shadow mode. Read it, then save.${c.warnings.length ? ` ${c.warnings.join(". ")}.` : ""}`;
    } catch (e) { problem = { text: msg(e), line: null }; }
    busy = false;
  }
  async function apply() {
    if (await ask({ title: "Start routing?", text: "From now on the router changes the model tasks run on.", ok: "Start routing" })) save(setShadow(view!.text, false));
  }
  async function restore(v: number) {
    if (!(await ask({ title: `Restore version #${v}?`, text: "It replaces the policy in force. You can restore this one again from the history.", ok: "Restore" }))) return;
    busy = true; problem = null; note = null; done = null;
    try { view = await api.restoreRouter(v); text = view.text; done = { at: "hist", text: `Version #${v} restored.`, bad: false }; }
    catch (e) { done = { at: "hist", text: msg(e), bad: true }; }
    await settled();
  }
  // The button that was pressed is gone or was disabled: focus goes to the answer, which scrolls it into view.
  async function settled() { busy = false; await tick(); doneEl?.focus(); }
  async function decide(p: RouterProposal, action: "approve" | "reject") {
    busy = true; problem = null; note = null; done = null;
    try {
      await api.decideProposal(p.id, action); await load();
      done = { at: "prop", text: action === "approve" ? `Applied: ${proposalText(p)}. Undo it from Policy history.` : `Rejected: ${proposalText(p)}.`, bad: false };
    } catch (e) { const bad = msg(e); await load(); done = { at: "prop", text: bad, bad: true }; } // a refused one may be set aside: show the list as it is now
    await settled();
  }

  const open = $derived((view?.proposals ?? []).filter((p) => p.state === "trial" || p.state === "ready"));
  const inShadow = $derived(!!view?.shadow && view.enabled);
  const mode = $derived(view ? `${!view.enabled ? "Off" : inShadow ? "Shadow, nothing changes yet" : view.version === 2 ? "Active" : "On"} · policy v${view.version ?? 1}` : "");
  const unverified = $derived(stats?.pricesVerified === false);
  const noReading = $derived(Object.values(view?.quota ?? {}).some((w) => [w.five_hour, w.seven_day].some((q) => !q || q.stale)));
  // "proposal #4" in the history says nothing: name the change while the proposal is still known.
  const historyNote = (n: string) => n.replace(/proposal #(\d+)/, (all, i) => { const p = view?.proposals?.find((x) => x.id === Number(i)); return p ? proposalText(p) : all; });
  const shadow = $derived(stats?.shadow);

  const recent = $derived((store.board ?? []).filter((t) => t.route).sort((a, b) => b.createdAt - a.createdAt).slice(0, 8));
  const day = (at: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const levels = (l: Record<string, { model: string; effort: string | null }>) => Object.entries(l).map(([k, v]) => `${k} ${v.model}${v.effort ? `/${v.effort}` : ""}`).join(" · ");
</script>

{#if loadError}
  <p class="field-err" role="alert">Couldn't load the router: {loadError}. <button type="button" class="link" onclick={load}>Try again</button></p>
{:else if !view}
  <div class="skeleton" role="status" aria-label="Loading the router"></div>
{:else}
  <div class="field-switch">
    <label for="{id}-on"><b>Choose models automatically</b><span>{inShadow ? "Shadow mode: it only records what it would pick. Every task still runs on its Bot's model." : "For the Bots the policy lists, a task gets the cheapest model that fits it. A model you name yourself always wins."}{dirty ? " Save or revert your edits first." : ""}</span></label>
    <input type="checkbox" role="switch" id="{id}-on" checked={view.enabled} disabled={busy || dirty} onchange={(e) => toggle(e.currentTarget)} />
  </div>
  <p class="rt-status" role="status">
    {mode}{view.saved ? "" : " · built-in policy"}
    {#if view.week && !view.quota} · Claude week {Math.round(view.week.utilization * 100)}%, resets {when(view.week.resetsAt)}{/if}
  </p>
  {#if view.quota}
    <ul class="rt-quota" aria-label="Usage windows the router reads">
      {#each Object.entries(view.quota) as [h, w] (h)}<li>{quotaText(h, "five_hour", w.five_hour)}</li><li>{quotaText(h, "seven_day", w.seven_day)}</li>{/each}
    </ul>
    {#if noReading}<p class="fine">Without a recent reading the router stays cautious and may cap the level.</p>{/if}
  {/if}

  {#if view.warnings.length}<ul class="rt-warn" aria-label="Warnings">{#each view.warnings as w (w)}<li>{w}</li>{/each}</ul>{/if}
  {#snippet proposals()}
    <h5 id="{id}-prop">Weekly proposals</h5>
    {#if done?.at === "prop"}<p class={done.bad ? "field-err" : "rt-done"} role={done.bad ? "alert" : "status"} tabindex="-1" bind:this={doneEl}>{done.text}</p>{/if}
    {#if open.length}
      {#if dirty}<p class="fine">Save or revert your policy edits first.</p>{/if}
      <ul class="rt-list" aria-labelledby="{id}-prop">
        {#each open as p (p.id)}
          <li>
            <div><b>{proposalText(p)}</b> <span class="tag">{p.state === "trial" ? `on trial since ${day(p.createdAt)}` : "ready"}</span>
              <small><code>{p.target}</code></small>
              <small>{p.reason}{p.stats?.trial ? `. In the trial ${p.stats.trial.changed} of ${p.stats.trial.tasks} tasks would have changed` : ""}</small></div>
            <div class="rt-actions">
              {#if p.state === "ready"}<button type="button" class="btn primary" disabled={busy || dirty} aria-label="Approve: {proposalText(p)}" onclick={() => decide(p, "approve")}>Approve</button>{/if}
              <button type="button" class="btn-ghost" disabled={busy || dirty} aria-label="Reject: {proposalText(p)}" onclick={() => decide(p, "reject")}>Reject</button>
            </div>
          </li>
        {/each}
      </ul>
    {:else}<p class="fine">No open proposal. They come once a week when <code>tuning.mode</code> is "propose" or "auto".</p>{/if}
  {/snippet}
  {#if view.version === 2}
    {#if open.length}{@render proposals()}{/if}
    <h5>Shadow report <small>last 7 days</small></h5>
    {#if shadow?.tasks}
      <p class="rt-status">{Math.round(shadow.agreePct)}% agreement: {shadow.changed} of {shadow.tasks} task{shadow.tasks > 1 ? "s" : ""} would have run on another model or effort. Estimated cost {money(shadow.estNowUsd)} as run, {money(shadow.estShadowUsd)} as routed {#if unverified}<span class="tag rt-unv">estimate, unverified prices</span>{:else}<span class="tag">estimate</span>{/if}</p>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (a scrollable table must be reachable by keyboard) -->
      <div class="table-wrap" role="region" aria-label="Shadow report by kind" tabindex="0"><table>
        <caption class="sr-only">Tasks shadow mode would have changed, by kind</caption>
        <thead><tr><th scope="col">Kind</th><th scope="col">Tasks</th><th scope="col">Would change</th><th scope="col">Cheaper</th><th scope="col">Dearer</th></tr></thead>
        <tbody>{#each shadow.byKind as k (k.key)}<tr><th scope="row">{k.key}</th><td>{k.tasks}</td><td>{k.changed}</td><td>{k.cheaper}</td><td>{k.dearer}</td></tr>{/each}</tbody></table></div>
      <p class="fine">The same tokens priced at both models, API-equivalent: another model would not use the same tokens, and effort isn't priced.{shadow.unpricedTasks ? ` ${shadow.unpricedTasks} without a price or a run are left out.` : ""}{stats?.pricesVerified === false ? " Some prices in the policy are not verified." : ""}</p>
    {:else}<p class="fine">No shadow decision in the last 7 days.</p>{/if}
    {#if inShadow && view.valid}<div class="tools"><button type="button" class="btn-ghost" disabled={busy || dirty} onclick={apply}>Start routing</button></div>{/if}
    {#if stats?.byKind?.length}
      <h5>Outcomes by kind <small>last 7 days</small></h5>
      {#if unverified}<p class="rt-status">Avg cost: <span class="tag rt-unv">estimate, unverified prices</span></p>{/if}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (a scrollable table must be reachable by keyboard) -->
      <div class="table-wrap" role="region" aria-label="Outcomes by kind" tabindex="0"><table>
        <caption class="sr-only">Chains of tasks by kind: success, escalations, rejected reviews, average cost</caption>
        <thead><tr><th scope="col">Kind</th><th scope="col">Chains</th><th scope="col">Success</th><th scope="col">Went up</th><th scope="col">Rejected</th><th scope="col">Avg cost</th></tr></thead>
        <tbody>{#each stats.byKind as k (k.key)}<tr><th scope="row">{k.key}</th><td>{k.chains}</td><td>{Math.round(k.successPct)}%</td><td>{k.escalated}</td><td>{k.rejected}</td><td>{money(k.avgCostUsd)}</td></tr>{/each}</tbody></table></div>
    {/if}

    {#if !open.length}{@render proposals()}{/if}
  {/if}

  <h5 id="{id}-rec">Latest decisions <small>last 24 hours</small></h5>
  {#if recent.length}
    <ul class="rt-recent" aria-labelledby="{id}-rec">
      {#each recent as t (t.id)}<li><span class="tag">{routeBadge(t)}</span> <button type="button" class="rt-link" onclick={() => { store.settingsOpen = false; store.openTask(t.id); }}>#{t.id} {t.title || t.text || ""}</button>{#if t.route?.cap} <small>Limited by: {capText(t.route.cap)}</small>{/if}</li>{/each}
    </ul>
  {:else}<p class="fine">No routed task in the last 24 hours.</p>{/if}
  {#if stats && stats.tasks}
    <p class="fine">Estimated saving, 7 days: <b>{money(stats.estNetUsd)}</b> {#if unverified}<span class="tag rt-unv">estimate, unverified prices</span>{:else}<span class="tag">estimate</span>{/if} It compares prices set in the policy, not what each model would really have used.</p>
  {/if}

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
  <div class="tools">
    <button type="button" class="btn primary" disabled={busy || !dirty} onclick={() => save(text)}>Save policy</button>
    <button type="button" class="btn-ghost" disabled={busy || !dirty} onclick={() => { text = view!.text; problem = null; }}>Revert</button>
    <button type="button" class="btn-ghost" disabled={busy || (!view.saved && !dirty)} onclick={reset}>Restore default</button>
    {#if view.version === 1 && view.valid}<button type="button" class="btn-ghost" disabled={busy || dirty} onclick={convert}>Convert to v2</button>{/if}
  </div>
  <p class="bk-note" role="status">{note ?? ""}</p>

  {#if view.history}
    <h5 id="{id}-hist">Policy history</h5>
    {#if done?.at === "hist"}<p class={done.bad ? "field-err" : "rt-done"} role={done.bad ? "alert" : "status"} tabindex="-1" bind:this={doneEl}>{done.text}</p>{/if}
    {#if dirty}<p class="fine">Save or revert your policy edits first.</p>{/if}
    {#if view.history.length}
      <ul class="rt-list" aria-labelledby="{id}-hist">
        {#each view.history as h, i (h.id)}
          <li>
            <div><b>#{h.id}</b> {h.source}{h.note ? ` · ${historyNote(h.note)}` : ""} <small>{when(h.createdAt)}</small></div>
            {#if i === 0}<span class="tag">in force</span>{:else}<button type="button" class="btn-ghost" disabled={busy || dirty} aria-label="Restore version {h.id}" onclick={() => restore(h.id)}>Restore</button>{/if}
          </li>
        {/each}
      </ul>
    {:else}<p class="fine">No saved version yet.</p>{/if}
  {/if}

  {#if view.version === 2 && view.prices}
    <h5>Prices</h5>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (a scrollable table must be reachable by keyboard) -->
      <div class="table-wrap" role="region" aria-label="Model prices" tabindex="0"><table>
      <caption class="sr-only">USD per million tokens, used for estimates</caption>
      <thead><tr><th scope="col">Model</th><th scope="col">Input</th><th scope="col">Output</th><th scope="col">Cache read</th><th scope="col">Cache write</th></tr></thead>
      <tbody>{#each view.prices as p (p.model)}
        <tr><th scope="row">{p.model}<small>{#if !p.verified}<span class="tag rt-unv">not verified</span>{:else if p.source?.startsWith("https://")}<a href={p.source.split(" ")[0]} target="_blank" rel="noreferrer">checked {p.source.match(/\d{4}-\d\d-\d\d/)?.[0] ?? "here"}</a>{:else}your policy{/if}</small></th><td>{p.input}</td><td>{p.output}</td><td>{p.cacheRead}</td><td>{p.model.startsWith("gpt") && !p.override ? "not reported" : p.cacheWrite}</td></tr>
      {/each}</tbody></table></div>
    <p class="fine">USD per million tokens. On a subscription these are API-equivalent, not money billed. A price change also recomputes past estimates.</p>
  {/if}
{/if}

<style>
  .rt-text { width: 100%; min-height: 40vh; padding: 12px; resize: vertical; font-family: var(--mono, ui-monospace, monospace); font-size: var(--t-sm); line-height: 1.5; tab-size: 2; white-space: pre; overflow: auto; }
  .rt-text[aria-invalid="true"] { border-color: var(--fail-ink); }
  .rt-status { margin: 4px 0 8px; font-size: var(--t-sm); color: var(--fg-dim); }
  .rt-quota { list-style: none; margin: 0 0 8px; padding: 0; display: flex; flex-wrap: wrap; gap: 2px 16px; font-size: var(--t-xs); color: var(--fg-dim); }
  .rt-list { list-style: none; margin: 4px 0 8px; padding: 0; display: grid; gap: 8px; font-size: var(--t-sm); }
  .rt-list li { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; justify-content: space-between; }
  .rt-list li > div:first-child { flex: 1 1 16rem; min-width: 0; overflow-wrap: anywhere; }
  .rt-list small { display: block; color: var(--fg-dim); }
  small, small code { font-size: var(--t-xs); }
  .rt-recent small, .table-wrap small { display: block; font-weight: var(--w-reg); }
  .table-wrap small .tag { margin-left: 0; }
  .rt-actions { display: flex; gap: 8px; }
  .rt-done { margin: 4px 0 8px; font-size: var(--t-sm); }
  .rt-done:focus-visible, .field-err:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .rt-unv { background: var(--attn-soft); color: var(--fg); }
  .table-wrap:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .table-wrap td, .table-wrap th { white-space: nowrap; }
  .rt-bots, .rt-recent, .rt-warn { list-style: none; margin: 4px 0 8px; padding: 0; display: grid; gap: 6px; font-size: var(--t-sm); }
  .rt-bots small, .rt-recent small { color: var(--fg-dim); overflow-wrap: anywhere; }
  .rt-warn li { padding: 8px 12px; border-radius: var(--r-md); background: var(--attn-soft); }
  .rt-link { background: none; border: 0; padding: 4px 0; text-align: left; text-decoration: underline; cursor: pointer; overflow-wrap: anywhere; }
  .rt-link:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .bk-note { margin: 0; min-height: 1.4em; font-size: var(--t-sm); }
  @media (max-width: 720px) { .tools :global(.btn), .tools :global(.btn-ghost), .rt-list button { min-height: 44px; } .table-wrap td, .table-wrap th { padding-inline: 8px; } }
</style>
