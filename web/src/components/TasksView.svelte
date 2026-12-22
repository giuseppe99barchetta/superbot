<script lang="ts">
  import { routeBadge } from "../lib/router.ts";
  import RouteDetail from "./RouteDetail.svelte";
  // Developer B: the tasks dashboard. Stats, a timeline with one row per Bot (overlapping tasks stack), the selected
  // task's steps, tokens and cost. 6 h and Today come from store.board (24 h, re-read on task updates); 7 days reads
  // its own list each time the board changes.
  import { store } from "../lib/store.svelte.ts";
  import * as api from "../lib/api.ts";
  import { HARNESS_NAMES, WAITS_WHY, costText, duration, modelName, money, sumCost, tokens } from "../lib/format.ts";
  import { md } from "../lib/md.ts";
  const rich = (t: string) => md(t);
  import type { Task, TaskDetail, UsageRow } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import TextDialog from "./TextDialog.svelte";
  import { taskDraft } from "../lib/taskdraft.svelte.ts";
  import Icon from "./Icon.svelte";
  import Notes from "./Notes.svelte";
  import { calm, move } from "../lib/motion.ts";
  import { Tween } from "svelte/motion";
  import { cubicOut } from "svelte/easing";
  import { downloadText } from "../lib/download.ts";

  type Range = "6h" | "today" | "7d";
  const H = 3_600_000;
  let range = $state<Range>("6h");
  let layout = $state<"timeline" | "board">("timeline");
  let filterBot = $state("");
  const columns = [["queue", "Queued"], ["run", "Running"], ["wait", "Needs you"], ["done", "Done"], ["fail", "Failed"], ["off", "Cancelled"]] as const;
  let now = $state(Date.now());
  $effect(() => { const t = setInterval(() => (now = Date.now()), 30_000); return () => clearInterval(t); }); // running bars grow
  const midnight = () => new Date().setHours(0, 0, 0, 0);
  const from = $derived(range === "6h" ? now - 6 * H : range === "today" ? midnight() : now - 7 * 24 * H);
  const to = $derived(now + (now - from) * 0.06);

  let week = $state<Task[] | null>(null);
  let weekFailed = $state(false);
  $effect(() => {
    if (range !== "7d") return;
    void store.board; // read again on every task update
    weekFailed = false;
    api.getTasks(null, Date.now() - 7 * 24 * H).then((l) => (week = l), () => (weekFailed = !week));
  });
  let usage = $state<UsageRow[] | null>(null);
  $effect(() => { void store.board; api.getUsage(midnight()).then((u) => (usage = u), () => {}); });

  const source = $derived(range === "7d" ? week : store.board);
  const failed = $derived(range === "7d" ? weekFailed : store.boardFailed);
  const end = (t: Task) => t.finishedAt ?? now;
  const start = (t: Task) => t.startedAt ?? t.createdAt;
  const inRange = $derived((source ?? []).filter((t) => end(t) >= from && (!filterBot || t.bot === filterBot)));

  const ST = (t: Task) => {
    if (t.status === "queued") return "queue";
    if (t.status === "running") return store.bot(t.bot)?.attention === "wait" ? "wait" : "run";
    return t.status === "done" ? "done" : t.status === "cancelled" ? "off" : "fail";
  };
  const LABEL: Record<string, string> = { run: "Running", queue: "Queued", done: "Done", fail: "Failed", wait: "Waiting for you", off: "Cancelled" };

  const stats = $derived.by(() => {
    const c = { run: 0, queue: 0, done: 0, fail: 0 };
    for (const t of inRange) { const s = ST(t); if (s === "run" || s === "wait") c.run++; else if (s in c) c[s as keyof typeof c]++; }
    const ds = inRange.filter((t) => t.status === "done" && t.startedAt).map((t) => t.finishedAt! - t.startedAt!).sort((a, b) => a - b);
    return { ...c, median: ds.length ? ds[ds.length >> 1] : null, bots: new Set(inRange.filter((t) => t.status === "running").map((t) => t.bot)).size };
  });  // The numbers count to their new value (tabular figures, so nothing shifts); at once when calm.
  const kpi = () => ({ run: stats.run, queue: stats.queue, done: stats.done, fail: stats.fail });
  const shown = new Tween(calm() ? kpi() : { run: 0, queue: 0, done: 0, fail: 0 }, { duration: () => (calm() ? 0 : 420), easing: cubicOut });
  $effect(() => { shown.target = kpi(); });
  const n = (k: keyof ReturnType<typeof kpi>) => Math.round(shown.current[k]);

  const todayCost = $derived(usage ? sumCost(usage.map((u) => u.costUsd)) : undefined); // undefined: not loaded, null: no cost reported
  const todayTokens = $derived(usage ? usage.reduce((s, u) => s + u.input + u.output, 0) : null);
  const perBot = (id: string) => usage?.filter((u) => u.botId === id).reduce((s, u) => ({ tokens: s.tokens + u.input + u.output, runs: s.runs + u.runs }), { tokens: 0, runs: 0 });

  // One row per Bot, the lead first; overlapping tasks go on extra sub-rows.
  const lanes = $derived.by(() => {
    const by = new Map<string, Task[]>();
    for (const t of [...inRange].sort((a, b) => start(a) - start(b) || a.id - b.id)) by.set(t.bot, [...(by.get(t.bot) ?? []), t]);
    const order = (id: string) => { const i = store.bots.findIndex((b) => b.id === id); return store.bots[i]?.primary ? -1 : i < 0 ? 1e9 : i; };
    return [...by.entries()].sort(([a], [b]) => order(a) - order(b)).map(([id, ts]) => {
      const ends: number[] = [];
      const bars = ts.map((t) => { let i = ends.findIndex((e) => e <= start(t)); if (i < 0) i = ends.length; ends[i] = end(t); return { t, i }; });
      return { id, name: store.bot(id)?.name ?? ts[0].botName ?? "Deleted Bot", bars, n: ends.length };
    });
  });
  const pct = (ts: number) => `${(((Math.min(Math.max(ts, from), to) - from) / (to - from)) * 100).toFixed(2)}%`;

  // Axis: the first step that gives at most 7 ticks, on round local hours (or days).
  const STEPS = [H, 2 * H, 3 * H, 6 * H, 12 * H, 24 * H];
  const ticks = $derived.by(() => {
    const step = STEPS.find((s) => (to - from) / s <= 7) ?? 24 * H;
    const first = new Date(from); first.setMinutes(0, 0, 0);
    if (step >= 24 * H) first.setHours(0); else first.setHours(Math.ceil(first.getHours() / (step / H)) * (step / H));
    const out: { x: string; label: string }[] = [];
    for (let t = +first; t <= now - step / 3; t += step) if (t >= from) out.push({ x: pct(t), label: step >= 24 * H ? new Date(t).toLocaleDateString([], { weekday: "short" }) : new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) });
    return { out, grid: `${((step / (to - from)) * 100).toFixed(3)}%`, off: out[0]?.x ?? "0%" };
  });
  const clock = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const hours = $derived(range === "6h" ? "Last 6 hours" : range === "today" ? "Today" : "Last 7 days");

  // The selected task (desktop: the detail column; phone: the Bot's panel).
  const sel = $derived(store.tasksSel);
  // A task from the palette may not be on the board: then its own read stands in.
  const task = $derived(sel == null ? null : (source ?? []).find((t) => t.id === sel) ?? (typeof store.results[sel] === "object" ? ({ phase: null, updatedAt: 0, ...(store.results[sel] as TaskDetail) } as Task) : null));
  const full = $derived(task ? store.results[task.id] : undefined);
  const detail = $derived(typeof full === "object" ? full : null);
  $effect(() => { if (sel != null && !store.results[sel]) store.loadResult(sel); });
  $effect(() => { if (sel != null && store.results[sel] === "failed" && !task) { store.toast(`No task #${sel}.`); store.closeTask(); } });
  const said = $derived(sel != null ? store.taskMessages[sel] : undefined);
  $effect(() => { if (sel != null && !store.taskMessages[sel]) store.loadTaskMessages(sel); });
  $effect(() => { if (task?.finishedAt && detail && !detail.finishedAt) store.loadResult(task.id); }); // it ended: read the totals again
  function select(t: Task) {
    move(store.phone ? "view" : "panel", () => store.openTask(t.id));
  }
  const label = (t: Task, name: string) => `#${t.id} ${t.title || t.text || "Task"}, ${name}, ${LABEL[ST(t)].toLowerCase()}, ${duration(end(t) - start(t))}${costText(t.costUsd, t.costUnverifiedUsd) ? `, ${costText(t.costUsd, t.costUnverifiedUsd)}` : ""}${t.project ? `, project ${t.project}` : ""}${routeBadge(t) ? `, model ${routeBadge(t)}` : ""}`;
  const steps = (t: Task) => [
    { st: "done", what: "Queued", at: t.createdAt },
    { st: t.startedAt ? "done" : "todo", what: "Started", at: t.startedAt },
    t.finishedAt ? { st: "done", what: LABEL[ST(t)], at: t.finishedAt } : t.startedAt ? { st: "run", what: t.phase || "Working", at: null } : { st: "todo", what: "Waiting for a free slot", at: null },
  ];
  // Live: what the running task writes now (events), or what the server held when this opened (reload).
  const live = $derived(task && !task.finishedAt ? (taskDraft[task.id] ?? detail?.draft ?? "") : "");
  let liveEl = $state<HTMLElement>();
  $effect(() => { void live; if (liveEl && liveEl.scrollHeight - liveEl.scrollTop - liveEl.clientHeight < 60) liveEl.scrollTop = liveEl.scrollHeight; }); // follows the tail unless you scrolled up
  // Retry: one click, one task; the button waits for the answer. Relaunch: the same with the text changed.
  let retrying = $state(false);
  let relaunch = $state<TextDialog>();
  async function allow(id: number, root: number) {
    try { await api.allowBudget(root, 5); store.toast(`Chain #${root} may spend $5 more.`); await store.loadResult(id); }
    catch (e) { store.toast(e instanceof Error ? e.message : String(e)); }
  }
  async function retry(t: Task) {
    if (retrying) return;
    retrying = true;
    try { await store.retryTask(t.id); } catch (err) { store.toast(err instanceof Error ? err.message : String(err)); }
    retrying = false;
  }
</script>

<main class="main view tasks" id="main" class:no-detail={!task}>
  <header class="view-head">
    <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back" /></button>
    <div><h1>Tasks</h1><p class="view-sub">{hours} · {clock(from)} → now{todayTokens != null ? ` · ${tokens(todayTokens)} tokens today` : ""}{todayCost !== undefined ? ` · cost today ${todayCost == null ? "—" : `≈ ${money(todayCost)}`}` : ""}</p></div>
    <div class="seg" role="radiogroup" aria-label="Range">
      {#each [["6h", "6 h"], ["today", "Today"], ["7d", "7 days"]] as [k, l] (k)}
        <button type="button" role="radio" aria-checked={range === k} onclick={() => (range = k as Range)}>{l}</button>
      {/each}
    </div>
  </header>
  <div class="view-body">
    <div class="task-filters">
      <div class="seg" role="radiogroup" aria-label="Task layout">
        <button role="radio" aria-checked={layout === "timeline"} onclick={() => (layout = "timeline")}>Timeline</button>
        <button role="radio" aria-checked={layout === "board"} onclick={() => (layout = "board")}>Board</button>
      </div>
      <select aria-label="Filter tasks by Bot" bind:value={filterBot}><option value="">All Bots</option>{#each store.bots as bot (bot.id)}<option value={bot.id}>{bot.name}</option>{/each}</select>
    </div>
    <dl class="stats">
      <div data-k="run"><dt>Running</dt><dd class="num">{n("run")}</dd><dd class="stat-sub">{stats.bots === 1 ? "1 Bot" : `${stats.bots} Bots`}</dd></div>
      <div data-k="queue"><dt>Queued</dt><dd class="num">{n("queue")}</dd><dd class="stat-sub">{stats.queue ? "wait for a free slot" : "none waiting"}</dd></div>
      <div><dt>Done</dt><dd class="num">{n("done")}</dd><dd class="stat-sub">{stats.median != null ? `median ${duration(stats.median)}` : hours.toLowerCase()}</dd></div>
      <div data-k="fail"><dt>Failed</dt><dd class="num">{n("fail")}</dd><dd class="stat-sub">{hours.toLowerCase()}</dd></div>
    </dl>
    {#each Object.entries(store.paused) as [h, until] (h)}
      <p class="notice" role="status"><Icon name="clock" /><span><b>{HARNESS_NAMES[h] ?? h} is paused</b> until {clock(until)} (plan limit). Its tasks wait in the queue.</span></p>
    {/each}
    {#if store.stale && source}<p class="d-stale" role="status">Couldn't refresh. Showing what we had; trying again…</p>{/if}

    {#if failed}
      <div class="tl-state"><p>Couldn't load tasks.</p><button type="button" class="btn" onclick={() => (range === "7d" ? (week = null, store.loadBoard()) : store.loadBoard())}><Icon name="retry" /><span>Try again</span></button></div>
    {:else if !source}
      <div class="tl-state tl-loading" role="status"><p class="sr-only">Loading tasks…</p>
        <div class="tl-skel" aria-hidden="true">{#each [62, 38, 80] as w, i (i)}<span style:--w="{w}%"></span>{/each}</div></div>
    {:else if !lanes.length}
      <div class="tl-state is-empty"><span class="inbox-empty-ic" aria-hidden="true"><Icon name="tasks" /></span><p>No tasks {range === "today" ? "today" : `in the ${hours.toLowerCase()}`}.</p></div>
    {:else if layout === "board"}
      <div class="kanban">
        {#each columns as [key, name] (key)}
          {@const entries = inRange.filter(t => ST(t) === key)}
          <section class="kanban-col" aria-label={name}>
            <h2>{name} <span class="num">{entries.length}</span></h2>
            {#each entries as t (t.id)}
              {@const bot = store.bot(t.bot)}
              <button class="kanban-card" class:selected={t.id === sel} onclick={() => select(t)} aria-label={label(t, bot?.name ?? t.botName ?? "Bot")}>
                <b>{t.title || t.text || `Task #${t.id}`}</b>
                <span>{#if bot}<Avatar {bot} size={22} />{/if}{bot?.name ?? t.botName ?? "Deleted Bot"}</span>
                <small>#{t.id} · {duration(end(t) - start(t))}{t.phase ? ` · ${t.phase}` : ""}</small>
                {#if routeBadge(t)}<small data-route>{routeBadge(t)}</small>{/if}
                {#if t.waitsFor}<small>Waiting for #{t.waitsFor}</small>{:else if t.waitsWhy}<small>{WAITS_WHY[t.waitsWhy]}</small>{/if}
              </button>
            {:else}<p>No tasks</p>{/each}
          </section>
        {/each}
      </div>
    {:else}
      <div class="tl-wrap">
        <section class="timeline" aria-label="Timeline, one row per Bot" style:--grid={ticks.grid} style:--off={ticks.off}>
          <div class="tl-axis" aria-hidden="true"><span></span><div class="tl-ticks">{#each ticks.out as k (k.x)}<span style:--x={k.x}>{k.label}</span>{/each}</div></div>
          {#each lanes as l (l.id)}
            {@const b = store.bot(l.id)}
            {@const u = perBot(l.id)}
            <div class="tl-row" style:--n={l.n}>
              <div class="tl-who">{#if b}<Avatar bot={b} size={28} />{/if}<span class="tl-name"><span>{l.name}</span>{#if u?.runs}<small>{tokens(u.tokens)} today</small>{/if}</span></div>
              <ol class="tl-track" aria-label="{l.name}'s tasks">
                {#each l.bars as { t, i } (t.id)}
                  <li class="tl-bar" class:is-sel={t.id === sel} data-st={ST(t)} style:--a={pct(start(t))} style:--b={pct(end(t))} style:--i={i}>
                    <button type="button" aria-label={label(t, l.name)} title={label(t, l.name)} aria-pressed={t.id === sel} onclick={() => select(t)}><span>{t.title || t.text || `#${t.id}`}</span></button>
                  </li>
                {/each}
              </ol>
            </div>
          {/each}
          <div class="tl-now" aria-hidden="true" style:--now={(now - from) / (to - from)}><span>now</span></div>
        </section>
      </div>
      <section class="tl-legend" aria-label="Legend"><span data-st="run">Running</span><span data-st="queue">Queued</span><span data-st="done">Done</span><span data-st="wait">Waiting for you</span><span data-st="fail">Failed</span></section>
    {/if}
  </div>
  {#if task}
    {@const st = ST(task)}
    {@const b = store.bot(task.bot)}
    <aside class="task-detail" aria-label="Task details">
      <header>
        <span class="pill" data-st={st}>{#if st === "run"}<span class="live-dot" aria-hidden="true"></span>{/if}{LABEL[st]} · {duration(end(task) - start(task))}</span>
        <button type="button" class="btn-icon sm" aria-label="Close task details" onclick={() => move(store.phone ? "view" : "panel", () => store.closeTask())}><Icon name="close" /></button>
      </header>
      <h2>{task.title || task.text || `Task #${task.id}`}</h2>
      <p class="who">{#if b}<Avatar bot={b} size={20} />{/if}{b?.name ?? task.botName ?? "Deleted Bot"}{#if task.project} · project <code>{task.project}</code>{/if}</p>
      <ol class="steps">
        {#each steps(task) as s, i (i)}<li data-st={s.st}><span><b>{s.what}</b></span>{#if s.at}<time>{clock(s.at)}</time>{/if}</li>{/each}
      </ol>
      <dl class="facts">
        <dt>Task</dt><dd>#{task.id}{task.attempts > 1 ? ` · attempt ${task.attempts}` : ""}</dd>
        {#if task.waitsWhy}<dt>Waiting</dt><dd>{WAITS_WHY[task.waitsWhy]}</dd>{/if}
        <dt>Model</dt><dd>{task.route?.switchedFrom && task.route.source === "fallback_switch" ? task.route.model : modelName(task.model || b?.model || "Default model")}{#if routeBadge(task)} <span class="tag" data-route>{task.route?.source === "fallback_switch" ? "switched" : routeBadge(task)}</span>{/if}</dd>{#if task.route}<dt></dt><dd><RouteDetail task={task} /></dd>{/if}
        {#if detail?.usage}
          <dt>Tokens</dt><dd class="num">{tokens(detail.usage.input)} in · {tokens(detail.usage.output)} out</dd>
          {#if costText(detail.usage.costUsd, detail.usage.costUnverifiedUsd)}<dt>Cost</dt><dd>{costText(detail.usage.costUsd, detail.usage.costUnverifiedUsd)} API-equivalent</dd>{/if}
          {#if detail.usage.costUnknownRuns}<dt></dt><dd class="fine">{detail.usage.costUnknownRuns} run{detail.usage.costUnknownRuns > 1 ? "s" : ""} without a cost: it can't be told.</dd>{/if}
          {#if detail.usage.partialRuns}<dt></dt><dd class="fine">{detail.usage.partialRuns} run{detail.usage.partialRuns > 1 ? "s were" : " was"} cut short: tokens are what it showed.</dd>{/if}
        {:else if full === "loading"}<dt>Tokens</dt><dd>Loading…</dd>{/if}
        {#if detail?.chainOver}{@const over = detail.chainOver}<dt>Budget</dt><dd role="status">Chain #{over.root} is over its budget: {money(over.chainUsd)} of {money(over.hardUsd)}. It gets no new run.{#if store.password}<br><button type="button" class="btn sm" style="margin-top: 6px" onclick={() => allow(task.id, over.root)}>Allow $5 more</button>{/if}</dd>{/if}
        {#if detail?.error || task.error}<dt>Error</dt><dd class="t-err">{detail?.error || task.error}</dd>{/if}
      </dl>
      {#if b}{#key task.id}<Notes run={task.id} bot={b} running={task.status === "running"} steers={task.steers ?? false} nested={task.nested} thread={task.thread} />{/key}{/if}
      <section class="said" aria-label="Messages of this task">
        <h3>Messages</h3>
        {#if said === "failed"}<p class="fine">Couldn't load the messages. <button type="button" class="link" onclick={() => store.loadTaskMessages(task.id)}>Try again</button></p>
        {:else if !Array.isArray(said)}<p class="fine" role="status">Loading…</p>
        {:else if !said.length}<p class="fine">Nothing said yet.</p>
        {:else}{#each said as m (m.id)}<div class="said-msg" class:is-error={m.error}><time datetime={new Date(m.at).toISOString()}>{clock(m.at)}</time><div class="prose">{@html md(m.text)}</div></div>{/each}{/if}
      </section>
      <div class="row-btns">
        <button type="button" class="btn" onclick={() => move("view", () => store.openChat(task.bot))}>Open chat</button>
        {#if task.finishedAt}
          <button type="button" class="btn" disabled={retrying} onclick={() => retry(task)}><Icon name="retry" /><span>Retry</span></button>
          <button type="button" class="btn" onclick={() => relaunch?.open({ text: detail?.text ?? task.text ?? "" })}><span>Relaunch with changes</span></button>
        {:else}
          <button type="button" class="btn danger-quiet" aria-disabled={store.stops[task.id] === true} onclick={() => store.stopRun(String(task.id))}><Icon name="stop" /><span>{store.stops[task.id] === true ? "Stopping…" : "Stop"}</span></button>
        {/if}
      </div>
      {#if live}
        <section class="live-out" aria-label="Live answer">
          <h3><span class="live-dot" aria-hidden="true"></span>Live</h3>
          <!-- svelte-ignore a11y_no_noninteractive_tabindex: a scrollable region is reached by keyboard -->
          <div class="live-text prose" aria-live="off" tabindex="0" role="region" aria-label="Live answer text" bind:this={liveEl}>{@html rich(live)}</div>
        </section>
      {/if}
      {#if detail?.result}
        <section class="live-out" aria-label="Task result">
          <div class="result-heading"><h3>Result</h3><button class="btn-ghost sm" onclick={() => downloadText(`task-${task!.id}.md`, detail!.result!)}><Icon name="download" /> Download</button></div>
          <div class="live-text prose">{@html rich(detail.result)}</div>
        </section>
      {/if}
      {#if typeof store.stops[task.id] === "string"}<p class="t-error" role="status">Couldn't stop it: {store.stops[task.id]}</p>{/if}
      {#if detail?.usage}<p class="fine">API-equivalent is what the API would charge for this use, not money you spent: your plan is flat.</p>{/if}
    </aside>
  {/if}
</main>
<TextDialog bind:this={relaunch} title="Relaunch with changes" submit="Relaunch" textLabel="Task text" hint="A new task starts with this text; the old one stays as it was."
  onsubmit={async ({ text }) => { if (task) await store.retryTask(task.id, text); }} />

<style>
  .task-filters { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
  .task-filters select { background: var(--bg-raised); border: 1px solid var(--line); border-radius: var(--r-sm); padding: 7px 10px; }
  .kanban { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(210px, 1fr); gap: 12px; overflow-x: auto; padding: 2px 2px 12px; }
  .kanban-col { background: var(--bg-sunken); border-radius: var(--r-md); padding: 10px; min-height: 180px; }
  .kanban-col h2 { font-size: var(--t-md); margin: 0 0 12px; display: flex; justify-content: space-between; align-items: center; }
  .kanban-col h2 span, .kanban-col p { font-size: var(--t-sm); color: var(--fg-dim); }
  .kanban-card { display: grid; width: 100%; gap: 8px; padding: 12px; text-align: left; background: var(--bg-raised); border-radius: var(--r-sm); margin-bottom: 8px; box-shadow: var(--edge); }
  .kanban-card.selected { box-shadow: inset 0 0 0 2px var(--signal); }
  .kanban-card b { display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .kanban-card span { display: flex; align-items: center; gap: 8px; font-size: var(--t-sm); color: var(--fg-dim); }
  .kanban-card small { color: var(--fg-dim); overflow-wrap: anywhere; }
  .result-heading { display: flex; justify-content: space-between; align-items: center; }
  @media (max-width: 720px) {
    .main.tasks:not(.no-detail) { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); grid-template-areas: "detail"; }
    .main.tasks:not(.no-detail) .view-head, .main.tasks:not(.no-detail) .view-body { display: none; }
    .main.tasks:not(.no-detail) .task-detail { display: flex; border: 0; padding: 16px; }
  }
</style>
