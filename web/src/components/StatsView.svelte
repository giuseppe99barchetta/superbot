<script lang="ts">
  // Settings > Statistics: sums of what the runs reported, where it goes, and fixed-rule hints. Loaded when opened and on Refresh:
  // no timer. Nothing here calls a model. "est." marks an estimate; everything else was reported by the harness.
  import * as api from "../lib/api.ts";
  import { HARNESS_NAMES, money, tokens, when } from "../lib/format.ts";
  import type { Limits, StatGroup, StatSums, Stats } from "../lib/types.ts";

  let { active }: { active: boolean } = $props();
  const DAYS = [[1, "24 hours"], [7, "7 days"], [30, "30 days"]] as const;
  const DIMS = [["bot", "Bot"], ["model", "Model"], ["harness", "Harness"], ["effort", "Effort"], ["project", "Project"]] as const;
  let days = $state(7), dim = $state<"bot" | "model" | "harness" | "effort" | "project">("bot");
  let filter = $state({ bot: "", harness: "", model: "", effort: "", project: "" });
  let data = $state<Stats | null>(null), limits = $state<Limits | null>(null), error = $state<string | null>(null), loading = $state(false);
  let options = $state<Stats["groups"] | null>(null); // the choices come from the unfiltered view, so a filter can be undone

  async function load() {
    loading = true; error = null;
    try {
      data = await api.getStats(days, filter);
      if (!Object.values(filter).some(Boolean)) options = data.groups;
      limits = await api.getLimits().catch(() => null);
    } catch (e) { error = e instanceof Error ? e.message : String(e); } finally { loading = false; }
  }
  let loadedFor = "";
  $effect(() => { const k = `${days}${JSON.stringify(filter)}`; if (active && k !== loadedFor) { loadedFor = k; load(); } });

  const n = (v: number | null | undefined) => (v == null ? "–" : tokens(v));
  const usd = (v: number | null | undefined) => (v == null ? "–" : money(v));
  const ordinary = (s: StatSums) => Math.max(0, s.input - s.cacheRead - (s.cacheCreate ?? 0));
  const change = (now: number | null | undefined, was: number | null | undefined) => (now == null || !was ? "" : `${now >= was ? "+" : "−"}${Math.round((Math.abs(now - was) / was) * 100)}% vs before`);
  const share = (v: number, all: number) => (all > 0 ? Math.round((100 * v) / all) : 0);
  const rows = $derived<StatGroup[]>(data?.groups[dim] ?? []);
  const maxTokens = $derived(Math.max(1, ...rows.map((r) => r.input + r.output)));
  const windows = $derived.by(() => {
    const out: Record<string, { at: number; utilization: number }[]> = {};
    for (const r of data?.rateLimits ?? []) (out[`${r.harness} ${r.window}`] ??= []).push({ at: r.at, utilization: r.utilization });
    return out;
  });
  const line = (pts: { at: number; utilization: number }[]) => {
    if (pts.length < 2) return "";
    const t0 = pts[0].at, span = Math.max(1, pts[pts.length - 1].at - t0);
    return pts.map((p) => `${(((p.at - t0) / span) * 100).toFixed(1)},${(22 - p.utilization * 20).toFixed(1)}`).join(" ");
  };
  const WINDOW = { five_hour: "5 hours", seven_day: "7 days" } as Record<string, string>;
  const maxBucket = $derived(Math.max(1, ...(data?.contextBuckets ?? []).map((b) => b.runs)));
  const BUCKETS = ["<50k", "50-100k", "100-150k", "150-200k", "200-250k", "250k+"];
  const buckets = $derived(BUCKETS.map((b) => data?.contextBuckets.find((x) => x.bucket === b) ?? { bucket: b, runs: 0, costUsd: null }));
  const END: Record<string, string> = { done: "Finished", error: "Error", limit: "Limit reached", timeout: "Timed out", stopped: "Stopped", shutdown: "Interrupted by restart", lost_session: "Lost session", deleted: "Deleted", unknown: "Older run, no reason kept" };
</script>

<div class="stats-view">
  <div class="stats-bar">
    <div class="seg" role="radiogroup" aria-label="Period">
      {#each DAYS as [d, label] (d)}<button type="button" role="radio" aria-checked={days === d} onclick={() => (days = d)}>{label}</button>{/each}
    </div>
    {#each [["bot", "Bot"], ["harness", "Harness"], ["model", "Model"], ["effort", "Effort"], ["project", "Project"]] as const as [k, label] (k)}
      <label class="stats-filter"><span>{label}</span>
        <select class="input" bind:value={filter[k]}>
          <option value="">All</option>
          {#each options?.[k] ?? [] as g (g.key)}<option value={g.key}>{g.name}</option>{/each}
        </select></label>
    {/each}
    <button type="button" class="btn-ghost sm" onclick={load} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
  </div>
  <p class="fine"><b>Measured</b>: reported by the harness. <b>API-equivalent</b>: what the API would charge, not money spent on a flat plan. <b>est.</b>: worked out here, not reported.</p>

  {#if error}<p class="field-err" role="alert">{error}</p>
  {:else if !data}<p class="d-empty">Loading…</p>
  {:else if !data.total.runs}<p class="d-empty">No runs in this period{Object.values(filter).some(Boolean) ? " with these filters" : ""}.</p>
  {:else}
    {@const t = data.total}
    <h5>Overview</h5>
    <dl class="stat-cards">
      <div><dt>Runs</dt><dd>{t.runs}</dd><small>{change(t.runs, data.before.runs)}</small></div>
      <div><dt>Model calls</dt><dd>{n(t.apiCalls)}</dd><small>{change(t.apiCalls, data.before.apiCalls)}</small></div>
      <div><dt>Ordinary input</dt><dd>{n(ordinary(t))}</dd><small>{change(ordinary(t), ordinary(data.before))}</small></div>
      <div><dt>Cache read</dt><dd>{n(t.cacheRead)}</dd><small>{change(t.cacheRead, data.before.cacheRead)}</small></div>
      <div><dt>Cache write</dt><dd>{n(t.cacheCreate)}</dd><small>{change(t.cacheCreate, data.before.cacheCreate)}</small></div>
      <div><dt>Output</dt><dd>{n(t.output)}</dd><small>{change(t.output, data.before.output)}</small></div>
      <div><dt>API-equivalent cost</dt><dd>{usd(t.costUsd)}</dd><small>{change(t.costUsd, data.before.costUsd)}</small></div>
      <div><dt>Unverified cost</dt><dd>{usd(t.costUnverifiedUsd)}</dd><small>older runs, not in the figure above</small></div>
      <div><dt>Compactions</dt><dd>{t.compactions ?? "–"}</dd></div>
    </dl>

    <h5>Usage limits</h5>
    {#if limits && Object.keys(limits).length}
      <ul class="stat-list">
        {#each Object.entries(limits) as [h, w] (h)}
          {#each [["5 hours", w.five_hour], ["7 days", w.week]] as const as [label, win] (label)}
            {#if win}<li><b>{HARNESS_NAMES[h] ?? h} · {label}</b><span>{Math.round(win.used_percent)}% used{win.resets ? `, resets ${win.resets}` : win.resets_at ? `, resets ${when(win.resets_at)}` : ""}</span></li>{/if}
          {/each}
        {/each}
      </ul>
    {:else}<p class="fine">No harness reports its limits right now.</p>{/if}
    {#each Object.entries(windows) as [name, pts] (name)}
      {@const [h, w] = name.split(" ")}
      <div class="stat-line"><span>{HARNESS_NAMES[h] ?? h} · {WINDOW[w] ?? w}, as reported with each run</span>
        {#if pts.length > 1}<svg viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label="{Math.round(pts[0].utilization * 100)}% to {Math.round(pts[pts.length - 1].utilization * 100)}%"><polyline points={line(pts)} /></svg>{/if}
        <b>{Math.round(pts[pts.length - 1].utilization * 100)}%</b></div>
    {/each}
    {#if !Object.keys(windows).length}<p class="fine">No history yet: it fills as runs report their limits (Claude Code only).</p>{/if}

    <h5>Where it goes</h5>
    <div class="seg" role="radiogroup" aria-label="Group by">
      {#each DIMS as [k, label] (k)}<button type="button" role="radio" aria-checked={dim === k} onclick={() => (dim = k)}>{label}</button>{/each}
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th scope="col">{DIMS.find(([k]) => k === dim)?.[1]}</th><th scope="col">Runs</th><th scope="col">Input</th><th scope="col">Cache read</th><th scope="col">Cache write</th><th scope="col">Output</th><th scope="col">Cost</th></tr></thead>
      <tbody>{#each rows as r (r.key)}
        <tr><th scope="row"><span class="bar" style:width="{share(r.input + r.output, maxTokens)}%" aria-hidden="true"></span>{dim === "harness" ? (HARNESS_NAMES[r.name] ?? r.name) : r.name}</th>
          <td>{r.runs}</td><td>{n(ordinary(r))}</td><td>{n(r.cacheRead)}</td><td>{n(r.cacheCreate)}</td><td>{n(r.output)}</td>
          <td>{usd(r.costUsd)}{#if r.costUnverifiedUsd} <small>+ {usd(r.costUnverifiedUsd)} unverified</small>{/if}</td></tr>
      {/each}</tbody></table></div>

    <h5>Per task <span class="num">{data.perTask.tasks}</span></h5>
    {#if data.perTask.tasks}
      <ul class="stat-list">
        <li><b>Model calls</b><span>typical {n(data.perTask.apiCalls.p50)}, heavy {n(data.perTask.apiCalls.p90)}</span></li>
        <li><b>Tool calls</b><span>typical {n(data.perTask.toolCalls.p50)}, heavy {n(data.perTask.toolCalls.p90)}</span></li>
        <li><b>Tokens</b><span>typical {n(data.perTask.tokens.p50)}, heavy {n(data.perTask.tokens.p90)}</span></li>
        <li><b>Peak context</b><span>typical {n(data.perTask.peakContext.p50)}, heavy {n(data.perTask.peakContext.p90)}</span></li>
        <li><b>API-equivalent cost</b><span>typical {usd(data.perTask.costUsd.p50)}, heavy {usd(data.perTask.costUsd.p90)}</span></li>
      </ul>
      <p class="fine">Most expensive tasks:</p>
      <ul class="stat-list">{#each data.perTask.top as k (k.id)}<li><b>#{k.id} · {k.bot}</b><span>{usd(k.costUsd)} · {n(k.apiCalls)} calls · peak {n(k.peakContext)}</span></li>{/each}</ul>
    {:else}<p class="fine">No finished task in this period.</p>{/if}

    <h5>Context</h5>
    <p class="fine">Every model call re-reads the whole context. Runs by the context they ended with:</p>
    <ul class="stat-bars">{#each buckets as b (b.bucket)}<li><span>{b.bucket}</span><i style:width="{share(b.runs, maxBucket)}%"></i><b>{b.runs}</b></li>{/each}</ul>
    {#if data.callsPast.total}
      <p class="fine">Model calls with more than 100k tokens of context: {share(data.callsPast.over100k, data.callsPast.total)}% · 150k: {share(data.callsPast.over150k, data.callsPast.total)}% · 200k: {share(data.callsPast.over200k, data.callsPast.total)}% · 250k: {share(data.callsPast.over250k, data.callsPast.total)}% (of {data.callsPast.total}, kept for the retention period only).</p>
    {/if}
    {#if data.topSessions.length}
      <p class="fine">Sessions that cost most:</p>
      <ul class="stat-list">{#each data.topSessions as s, i (i)}<li><b>{s.bot}{s.task ? ` · task #${s.task}` : " · chat"}</b><span>{usd(s.costUsd)} · {n(s.apiCalls)} calls · {n(s.firstContext)} → {n(s.peakContext)}{s.compactions ? ` · compacted ${s.compactions}×` : ""}</span></li>{/each}</ul>
    {/if}

    <h5>Tools</h5>
    {#if data.tools.length}
      <div class="table-wrap"><table>
        <thead><tr><th scope="col">Tool</th><th scope="col">Calls</th><th scope="col">Output</th><th scope="col">Share</th></tr></thead>
        <tbody>{#each data.tools as r (r.tool)}<tr><th scope="row">{r.tool}</th><td>{r.calls}</td><td>{n(r.estTokens)} tokens <small>est.</small></td><td>{share(r.resultBytes, data.toolResultBytes)}%</td></tr>{/each}</tbody></table></div>
      <p class="fine">Output size is measured in characters; tokens are about a quarter of that (est.).</p>
    {:else}<p class="fine">No tool data for this period (Claude Code reports it).</p>{/if}

    {#if data.router?.tasks}
      {@const r = data.router}
      <h5>Model router</h5>
      <div class="table-wrap"><table>
        <caption class="sr-only">Tasks the router decided, by level</caption>
        <thead><tr><th scope="col">Level</th><th scope="col">Tasks</th><th scope="col">Cost</th><th scope="col">Went up</th></tr></thead>
        <tbody>{#each r.byLevel as g (g.key)}<tr><th scope="row">{g.key}</th><td>{g.tasks}</td><td>{usd(g.costUsd)}</td><td>{Math.round(g.upPct)}%</td></tr>{/each}</tbody></table></div>
      <ul class="stat-list">
        <li><b>Chains that went up a level</b><span>{r.chainsUp} of {r.chains} ({Math.round(r.chainsUpPct)}%)</span></li>
        <li><b>Estimated saving, net</b><span>{usd(r.estNetUsd)} {#if r.pricesVerified === false}<span class="tag rt-unv">est., unverified prices</span>{:else}<small>est.</small>{/if}</span></li>
      </ul>
      <p class="fine">Estimate: the tasks' cost at the Bot's own model, minus the cost at the model picked, minus the attempts that had to be redone. It uses the prices in the policy, not what each model would really have used.{r.unpricedTasks ? ` ${r.unpricedTasks} task${r.unpricedTasks > 1 ? "s" : ""} without a price are left out.` : ""} Tasks with a model you named are not counted.</p>
    {/if}

    <h5>Runs that did not go well</h5>
    <ul class="stat-list">
      {#each data.ends as e (e.end)}<li><b>{END[e.end] ?? e.end}</b><span>{e.runs}</span></li>{/each}
      {#if data.odd.partialRuns}<li><b>Cut short, counted from the stream</b><span>{data.odd.partialRuns}</span></li>{/if}
      {#if data.odd.retriedRuns}<li><b>Started again after a lost session</b><span>{data.odd.retriedRuns}</span></li>{/if}
      {#if data.odd.noUsageRuns}<li><b>No usage reported</b><span>{data.odd.noUsageRuns}</span></li>{/if}
      {#if data.odd.unknownCostRuns}<li><b>Cost can't be told</b><span>{data.odd.unknownCostRuns}</span></li>{/if}
    </ul>

    <h5>What could be better</h5>
    {#if data.suggestions.length}
      <ul class="stat-tips">{#each data.suggestions as s (s.id)}<li>{s.text}</li>{/each}</ul>
      <p class="fine">Fixed rules over the numbers above, not a model. Nothing is changed for you.</p>
    {:else}<p class="fine">Nothing stands out in this period.</p>{/if}
  {/if}
</div>

<style>
  .stats-bar { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: end; margin: 10px 0 0; }
  .stats-filter { display: grid; gap: 2px; font-size: var(--t-xs); color: var(--fg-dim); }
  .stats-filter select { min-width: 7rem; max-width: 11rem; }
  .stats-view h5 { margin: 22px 0 6px; }
  .stat-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr)); gap: 8px; margin: 0; }
  .stat-cards > div { background: var(--bg-sunken); border-radius: var(--r-md); padding: 10px 12px; }
  .stat-cards dt { font-size: var(--t-xs); color: var(--fg-dim); }
  .stat-cards dd { margin: 2px 0 0; font-size: var(--t-xl); font-weight: var(--w-med); font-variant-numeric: tabular-nums; }
  .stat-cards small, td small { color: var(--fg-dim); font-size: var(--t-xs); }
  .stat-list, .stat-tips, .stat-bars { list-style: none; margin: 4px 0 0; padding: 0; }
  .stat-list li { display: flex; justify-content: space-between; gap: 12px; padding: 7px 0; border-top: 1px solid var(--line); font-size: var(--t-sm); }
  .stat-list li span { color: var(--fg-dim); text-align: right; font-variant-numeric: tabular-nums; }
  .stat-tips li { padding: 8px 12px; margin-top: 6px; border-radius: var(--r-md); background: var(--attn-soft); font-size: var(--t-sm); }
  .stat-bars li { display: grid; grid-template-columns: 5.5rem 1fr 2.5rem; align-items: center; gap: 8px; font-size: var(--t-sm); padding: 2px 0; }
  .stat-bars i { display: block; height: 8px; border-radius: 4px; background: var(--signal); min-width: 2px; }
  .stat-bars b { text-align: right; font-variant-numeric: tabular-nums; }
  .stat-line { display: grid; grid-template-columns: 1fr 8rem 3rem; align-items: center; gap: 10px; margin-top: 8px; font-size: var(--t-sm); color: var(--fg-dim); }
  .stat-line svg { width: 100%; height: 24px; }
  .stat-line polyline { fill: none; stroke: var(--signal); stroke-width: 1.5; vector-effect: non-scaling-stroke; }
  .stat-line b { color: var(--fg); text-align: right; }
  th[scope="row"] { position: relative; text-align: left; font-weight: var(--w-med); }
  td, th { font-variant-numeric: tabular-nums; }
  .bar { position: absolute; inset: 0 auto 0 0; background: var(--bg-active); z-index: 0; pointer-events: none; }
  @media (max-width: 40rem) { .stat-line { grid-template-columns: 1fr 3rem; } .stat-line svg { display: none; } }
  .rt-unv { background: var(--attn-soft); color: var(--fg); }
</style>
