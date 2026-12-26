<script lang="ts">
  // Settings > System: is there room, what to change, how the server decides, who uses the most, and the last hours.
  // Every number and threshold comes from /api/load. Read every 10 seconds, only while the page is in view.
  import { untrack } from "svelte";
  import * as api from "../lib/api.ts";
  import { store } from "../lib/store.svelte.ts";
  import { gb, WAITS_WHY } from "../lib/format.ts";
  import { WARNING_TEXT } from "../lib/health.svelte.ts";
  import { amount, answer, byUse, count, hm, left, lines, meters, minus, nameIn, nameOf, partial, pct, tip, type Measure } from "../lib/system.ts";
  import type { LoadPerson, LoadView, Uses } from "../lib/types.ts";
  import Icon from "./Icon.svelte";

  let { active }: { active: boolean } = $props();
  const HOURS = [[1, "1 hour"], [6, "6 hours"], [24, "24 hours"]] as const;
  const MEASURES = [["mem", "Memory"], ["cpu", "CPU"]] as const;
  const SHOWN = 5;
  const uid = $props.id();
  let hours = $state<number>(24), measure = $state<Measure>("mem");
  let v = $state<LoadView | null>(null), error = $state<{ text: string; gone: boolean } | null>(null), readAt = $state(0);
  let all = $state<Record<string, boolean>>({}); // people whose Bots all show
  // The order of the table: made when the page opens or a filter changes, so rows never move under a finger.
  let order = $state<Record<string, string[]>>({}), sortedFor = "", asked = 0, reading = 0; // the period on its way

  async function load() {
    const h = hours;
    if (reading === h) return; // the last try has 15 s to answer: one more every 10 would throw away its error each time
    const mine = ++asked;
    reading = h;
    try {
      const got = await api.getLoad(h);
      if (mine !== asked) return; // another period was picked meanwhile
      v = got; error = null; readAt = Date.now();
      sort();
    } catch (e) {
      if (mine === asked) error = { text: e instanceof Error ? e.message : String(e), gone: (e as { status?: number }).status === 404 };
    } finally { if (mine === asked) reading = 0; }
  }
  function sort(again = false) {
    if (!v || (!again && sortedFor === `${measure}${v.hours}`)) return;
    sortedFor = `${measure}${v.hours}`;
    order = Object.fromEntries(v.people.map((p) => [p.id, [...(p.bots ?? [])].sort(byUse(measure)).map((b) => b.id)]));
  }
  $effect(() => {
    void hours;
    if (!active) { sortedFor = ""; return; }
    const go = () => { if (document.visibilityState === "visible") load(); };
    go();
    const t = setInterval(go, 10_000);
    document.addEventListener("visibilitychange", go);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", go); };
  });

  const now = $derived(v && answer(v));
  const shareDown = $derived(v?.warnings.includes("share_down"));
  const alone = $derived(v?.people.length === 1);
  const busy = $derived(v != null && v.hours !== hours);
  const place = (p: LoadPerson, id: string) => { const i = order[p.id]?.indexOf(id) ?? -1; return i < 0 ? 1e9 : i; };
  const botsOf = (p: LoadPerson) => [...(p.bots ?? [])].filter((b) => b[measure].now || b[measure].avg || b[measure].peak).sort((a, b) => place(p, a.id) - place(p, b.id));
  const people = $derived((v?.people ?? []).map((p) => ({ p, bots: botsOf(p) })));
  const longest = $derived(Math.max(1e-9, ...people.flatMap((x) => x.bots.map((b) => b[measure].avg ?? b[measure].now ?? 0))));
  const top = $derived(people.flatMap((x) => x.bots).sort(byUse(measure))[0]);
  const work = (p: LoadPerson) => [p.tasks ? count(p.tasks, "task") : "", p.chats ? count(p.chats, "chat") : ""].filter(Boolean).join(", ") || "nothing";
  const waiting = $derived(Object.entries(v?.waits ?? {}) as [keyof typeof WAITS_WHY, number][]);
  const caps = $derived(v ? [v.caps.all && `${v.caps.all} at the same time`, v.caps.bot && `${v.caps.bot} per Bot`, v.caps.harness && `${v.caps.harness} per harness`].filter(Boolean).join(", ") : "");
  const warnings = $derived((v?.warnings ?? []).filter((w) => w === "disk_low" || w === "backup_old" || w === "backup_failed"));

  // Said when the reason changes, never the numbers of every round.
  let said = $state(""), was: string | null = null;
  $effect(() => {
    if (!v || !now) return;
    const why = v.room.why ?? "room";
    if (was != null && was !== why) said = now.title;
    was = why;
  });

  // ---- The local model's words, asked for when opened and when what it is told changes while open ----
  let open = $state(false), words = $state<string | null | "wait">("wait"), wordsFor = "";
  const facts = $derived(v?.explains ?? "");
  async function explain(key: string) {
    if (wordsFor === key && words) return;
    wordsFor = key; words = "wait";
    const text = await api.explainLoad().then((r) => r.text, () => null);
    if (wordsFor === key) words = text;
  }
  $effect(() => { const key = facts; if (active && open && key) untrack(() => explain(key)); });

  function arrows(e: KeyboardEvent & { currentTarget: HTMLElement }) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")];
    const next = all[(all.indexOf(e.target as HTMLElement) + step + all.length) % all.length];
    next.focus(); next.click();
  }
</script>

{#snippet seg(label: string, list: readonly (readonly [string | number, string])[], value: string | number, pick: (k: any) => void)}
  <div class="seg" role="radiogroup" tabindex="-1" aria-label={label} onkeydown={arrows}>
    {#each list as [k, name] (k)}<button type="button" role="radio" aria-checked={value === k} tabindex={value === k ? 0 : -1} onclick={() => pick(k)}>{name}</button>{/each}
  </div>
{/snippet}

{#snippet cells(u: Uses, live = true)}
  <td>{live ? amount(measure, u[measure].now) : "–"}</td><td>{amount(measure, u[measure].avg)}</td><td>{amount(measure, u[measure].peak)}</td>
{/snippet}

{#snippet chart(name: string, pts: [number, number][], value: string, note: string, dashed: number | null)}
  {#if v?.mem}{@const max = v.mem.total}
    <div class="stat-line sys-line"><span>{name}</span><b>{value}</b>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="{name}. {note}">
        {#if dashed != null}<line x1="0" x2="100" y1={39 - (dashed / max) * 38} y2={39 - (dashed / max) * 38} />{/if}
        {#each lines(pts, v.at, v.hours, v.step, max) as l, i (i)}<polyline points={l} />{/each}
      </svg>
      <small>{note}</small></div>
  {/if}
{/snippet}

<div class="sys">
  <span class="sr-only" aria-live="polite">{said}</span>
  {#if error?.gone}<p class="d-empty">This page isn't available on this server.</p>
  {:else if !v || !now}
    {#if error}<p class="field-err" role="alert">Couldn't load: {error.text}. <button type="button" class="link" onclick={load}>Try again</button></p>
    {:else}<p class="d-empty">Loading…</p>{/if}
  {:else}
    {#if error}<p class="d-stale" role="status">Not updated since {hm(readAt)}. Trying again…</p>{/if}
    <h4 class="sys-now">{now.title}</h4>
    <p class="fine">{now.sub}{#if now.cap}<button type="button" class="link" onclick={() => store.openSettings("limits")}>Change it in Limits</button>{/if}</p>
    {#if shareDown}<p class="fine sys-warn"><Icon name="info" />{WARNING_TEXT.share_down}</p>{/if}
    <div class="sys-meters">
      {#each meters(v) as m (m.name)}
        {@const text = `${m.name}, ${pct(m.part)} used${m.text ? `, ${m.text}` : ""}${m.word ? `. ${m.word}` : ""}`}
        <div class="meter" data-lvl={m.level}>
          <div class="meter-row" aria-hidden="true"><span class="meter-name">{m.name}</span><span class="num">{pct(m.part)}</span></div>
          <div class="meter-track" role="meter" aria-label={m.name} aria-valuenow={Math.round(m.part * 100)} aria-valuemin={0} aria-valuemax={100} aria-valuetext={text}><span style:--v={Math.min(1, Math.max(0, m.part))}></span></div>
          <div class="meter-sub" aria-hidden="true">{#if m.word}<Icon name="info" /><span data-lvl={m.level}>{m.word}</span>{/if}{#if m.text}<span>{m.text}</span>{/if}</div>
        </div>
      {/each}
    </div>

    <h4>Suggestions <span>{partial(v) ? `Since ${partial(v)}` : v.since == null ? "" : "Last 24 hours"}</span></h4>
    {#if warnings.length || v.suggestions.length}
      <ul class="stat-tips" role="list">
        {#each warnings as w (w)}<li><b>{WARNING_TEXT[w]}</b></li>{/each}
        {#each v.suggestions as t, i (i)}{@const [advice, fact] = tip(t, v)}<li><b>{advice}</b><span>{fact}</span></li>{/each}
      </ul>
      {#if v.explains && v.suggestions.length}
        <details class="sys-why" bind:open>
          <summary>Explain these</summary>
          <p role="status">{words === "wait" ? "Writing an explanation…" : (words ?? "Explanation not available.")}</p>
          {#if words && words !== "wait"}<p class="fine">Explanation by a local model, may be inaccurate.</p>{/if}
        </details>
      {/if}
    {:else if v.since == null}<p class="fine">No history to look at yet.</p>
    {:else}<p class="fine">Nothing to change.</p>{/if}

    <h4>How work is managed</h4>
    <p class="fine">A task starts when there is memory for it and the machine isn't struggling. Nothing running is ever stopped.</p>
    {#if v.sum}
      <ul class="stat-list" role="list">
        <li><b>Free memory now</b><span>{gb(v.sum.free)}</span></li>
        <li><b>Running work may still need</b><span>{minus(v.sum.committed)}</span></li>
        <li><b>Always kept free</b><span>{minus(v.sum.margin)}</span></li>
        {#each v.sum.keptFor as id (id)}<li><b>Place kept for {nameIn(v, id)}</b><span>{minus(v.limits.weight)}</span></li>{/each}
        <li class="sys-sum"><b>Left for new tasks</b><span>{left(v.limits, v.sum.left)}</span></li>
      </ul>
    {/if}
    <ul class="stat-list sys-gap" role="list">
      <li><b>Running</b><span>{alone ? work(v.people[0]) : v.people.filter((p) => p.live).map((p) => `${nameOf(p)} ${work(p)}`).join(" · ")}</span></li>
      <li><b>Waiting for room</b><span>{#if waiting.length}{count(waiting.reduce((a, [, n]) => a + n, 0), "task")}{#each waiting as [why, n] (why)}<br />{WAITS_WHY[why]}{waiting.length > 1 ? `: ${n}` : ""}{/each}{:else}None{/if}</span></li>
      <li><b>Memory pressure</b><span>{v.pressure.memory == null ? "Not reported by this machine" : `${Math.round(v.pressure.memory)}%, new tasks wait from ${v.limits.memory}%`}</span></li>
      <li><b>CPU pressure</b><span>{v.pressure.cpu == null ? "Not reported by this machine" : `${Math.round(v.pressure.cpu)}%, new tasks wait from ${v.limits.cpu}%`}</span></li>
      <li><b>Your caps</b><span>{caps || "None"} <button type="button" class="link" onclick={() => store.openSettings("limits")}>Change in Limits</button></span></li>
    </ul>

    {#if v.folders !== undefined}
      <h4>Disk space</h4>
      <ul class="stat-list" role="list"><li><b>Task folders</b><span>{v.folders == null ? "Not measured yet" : gb(v.folders)}</span></li></ul>
      <p class="fine">When a task ends, its target, node_modules, .venv, .cache and .pytest_cache folders are removed if git ignores them and no other task needs its folder. Nothing else is deleted.</p>
    {/if}

    <h4>What uses the most</h4>
    {#if top}<p class="fine">{top.name} uses the most: {top[measure].avg != null ? `${amount(measure, top[measure].avg)} on average` : `${amount(measure, top[measure].now)} now`}.</p>{/if}
    <div class="sys-segs">
      {@render seg("Measure", MEASURES, measure, (k) => { measure = k; sort(true); })}
      {@render seg("Period", HOURS, hours, (k) => (hours = k))}
    </div>
    <div class="table-wrap" aria-busy={busy}><table>
      <caption class="sr-only">{measure === "mem" ? "Memory" : "CPU"} now, and average and peak over {v.hours === 1 ? "the last hour" : `the last ${v.hours} hours`}, by person and Bot</caption>
      <thead><tr><th scope="col">Who</th><th scope="col">Now</th><th scope="col">Average</th><th scope="col">Peak</th></tr></thead>
      {#each people as { p, bots } (p.id)}
        <tbody>
          {#if !alone}
            <tr class="sys-person"><th scope="rowgroup">{nameOf(p)}{#if !p.live}<small>Not running</small>{:else if !p.bots}<small>Details not available</small>{/if}</th>{@render cells(p, p.live)}</tr>
          {/if}
          {#each all[p.id] ? bots : bots.slice(0, SHOWN) as b (b.id)}
            <tr><th scope="row" class:in1={!alone}><span class="bar" style:width="{((b[measure].avg ?? b[measure].now ?? 0) / longest) * 100}%" aria-hidden="true"></span>{b.name}{#if p.live && !b.busy && b.mem.now}<span class="tag">no work running</span>{/if}</th>{@render cells(b, p.live)}</tr>
            {#if b.browser}<tr class="sys-sub"><th scope="row" class={alone ? "in1" : "in2"}>Browser<span class="sr-only"> of {b.name}</span></th>{@render cells(b.browser)}</tr>{/if}
          {/each}
          {#if bots.length > SHOWN}
            <tr><td colspan="4"><button type="button" class="btn-ghost sm" aria-expanded={!!all[p.id]} onclick={() => (all[p.id] = !all[p.id])}>{all[p.id] ? "Show fewer" : `Show all ${bots.length} Bots`}</button></td></tr>
          {/if}
        </tbody>
      {/each}
      <tbody>
        <tr><th scope="row">Other programs</th>{@render cells(v.other)}</tr>
        <tr><th scope="row">Not matched to a Bot</th>{@render cells(v.unmatched)}</tr>
        <tr class="sys-person"><th scope="row">Used in total</th>{@render cells(v.used)}</tr>
      </tbody>
    </table></div>
    <p class="fine">{#if measure === "cpu"}100% is all cores.{" "}{/if}Averages cover the whole period, idle time too. Peaks happen at different times, so they don't add up.</p>

    <h4 id="{uid}-t">Memory over time</h4>
    {#if !v.free.length || !v.mem}<p class="fine">No history yet. The first point appears within 5 minutes.</p>
    {:else}
      <div aria-busy={busy}>
        {@render chart("Free memory", v.free, gb(v.mem.available), `${v.low ? `Lowest ${gb(v.low[0])} at ${hm(v.low[1])}. ` : ""}Dashed: ${gb(v.limits.margin)} always kept free`, v.limits.margin)}
        {#each v.people as p (p.id)}{#if p.line?.length}{@render chart(alone ? "SuperBot" : nameOf(p), p.line, p.live ? amount("mem", p.mem.now) : "–", p.high ? `Highest ${gb(p.high[0])} at ${hm(p.high[1])}` : "", null)}{/if}{/each}
        <p class="sys-axis" aria-hidden="true"><span>{hm(v.at - v.hours * 3_600_000)}</span><span>Now</span></p>
      </div>
    {/if}
  {/if}
</div>

<style>
  .sys { font-variant-numeric: tabular-nums; }
  .sys .d-stale { margin: 0 0 10px; }
  .sys-now { margin: 6px 0 0; font-size: var(--t-lg); font-weight: var(--w-semi); }
  .sys-warn { display: flex; gap: 6px; } .sys-warn :global(.ic) { flex: none; width: 16px; height: 16px; color: var(--attn-ink); }
  .sys-meters { display: grid; gap: 14px; margin-top: 16px; }
  .sys-meters .meter { align-content: start; } .sys-meters .meter-name { flex: 1; }
  .sys-meters .meter[data-lvl="high"] .meter-sub :global(.ic) { color: var(--attn-ink); }
  .sys-meters .meter-track span { transition: none; } /* new numbers every 10 s: no movement */
  .stat-tips b, .stat-tips span { display: block; overflow-wrap: anywhere; } .stat-tips b { font-weight: var(--w-semi); }
  .sys-why { margin-top: 10px; font-size: var(--t-sm); } .sys-why summary { display: list-item; padding: 6px 0; cursor: pointer; font-weight: var(--w-semi); } .sys-why p { margin: 4px 0 0; overflow-wrap: anywhere; }
  .stat-list li { align-items: baseline; } .sys .fine + .stat-list { margin-top: 10px; }
  .stat-list b { flex: none; max-width: 60%; font-weight: var(--w-med); overflow-wrap: anywhere; } .stat-list li > span { min-width: 0; }
  .stat-list .sys-sum b, .stat-list .sys-sum span { font-weight: var(--w-bold); color: var(--fg); }
  .sys-gap { margin-top: 18px; }
  .sys-segs { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin-top: 10px; }
  table { table-layout: fixed; }
  th:not(:first-child), td:not([colspan]) { width: min(5rem, 14cqi); text-align: right; white-space: nowrap; }
  tbody th { position: relative; font-weight: var(--w-med); color: var(--fg); border-top: 1px solid var(--line); overflow-wrap: anywhere; }
  tbody th small { display: block; font-size: var(--t-xs); font-weight: var(--w-reg); color: var(--fg-dim); }
  tbody th .tag { overflow-wrap: normal; }
  .in1 { padding-left: 28px; } .in2 { padding-left: 44px; }
  .sys-person :is(th, td) { font-weight: var(--w-bold); }
  .sys-sub :is(th, td) { color: var(--fg-dim); border-top: 0; padding-top: 0; }
  .sys-line { grid-template: "name line value" auto ". note note" auto / 7rem 1fr 4.5rem; gap: 2px 10px; margin-top: 12px; }
  .sys-line > span { grid-area: name; overflow-wrap: anywhere; } .sys-line > b { grid-area: value; white-space: nowrap; }
  .sys-line svg { display: block; grid-area: line; height: 40px; overflow: visible; }
  .sys-line line { stroke: var(--line-strong); stroke-dasharray: 4 4; vector-effect: non-scaling-stroke; }
  .sys-line small { grid-area: note; font-size: var(--t-xs); }
  .sys-axis { display: flex; justify-content: space-between; margin: 6px calc(4.5rem + 10px) 0 calc(7rem + 10px); font-size: var(--t-xs); color: var(--fg-dim); }
  @container set (min-width: 800px) {
    .sys-meters { grid-template-columns: repeat(3, minmax(150px, 1fr)); }
    /* The word on its own line: no dot at the start of the next. */
    .sys-meters .meter-sub > span + span { flex-basis: 100%; } .sys-meters .meter-sub > span + span::before { content: none; }
  }
  @container set (max-width: 799.98px) {
    .sys-segs { display: grid; justify-items: start; }
    .sys .link { min-height: var(--tap); } .sys-why summary { padding: 13px 0; min-height: var(--tap); }
    th, td { padding-inline: 8px; }
    th:not(:first-child), td:not([colspan]) { width: min(4.25rem, 21cqi); }
    .in1 { padding-left: 24px; } .in2 { padding-left: 40px; }
    .sys-line { grid-template: "name value" auto "line line" auto "note note" auto / 1fr auto; }
    .sys-line { margin-top: 20px; } .sys-axis { margin-inline: 0; }
    tbody th .tag { display: block; width: fit-content; margin: 2px 0 0; }
  }
  @container set (max-width: 359.98px) {
    th, td { padding-inline: 4px; }
    th:not(:first-child), td:not([colspan]) { width: 3.75rem; }
    .in1 { padding-left: 16px; } .in2 { padding-left: 24px; }
  }
</style>
