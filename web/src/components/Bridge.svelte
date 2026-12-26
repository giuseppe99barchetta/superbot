<script lang="ts">
  // The Bridge: who works on what, what waits for you, and the day so far. One time drives it all: every part is a function of
  // (tasks, chat runs, cards, time), in lib/bridge.ts, so looking back needs no other data. From 860px of `main` the map (or the
  // tasks), the day and the decisions show at once; below, one part at a time.
  import { tick, untrack } from "svelte";
  import { store, botState, type Part } from "../lib/store.svelte.ts";
  import { level, move } from "../lib/motion.ts";
  import * as api from "../lib/api.ts";
  import { HARNESS_NAMES, hhmm, money, plural, shortly, sumCost } from "../lib/format.ts";
  import { midnight, nextMidnight } from "../lib/today.ts";
  import type { UsageRow } from "../lib/types.ts";
  import { groups } from "../lib/pending.ts";
  import { meetingLine } from "../lib/meeting.ts";
  import { at, dayStart, events, inProject, jobs, merge, over, pile, type Event } from "../lib/bridge.ts";
  import Avatar from "./Avatar.svelte";
  import BotPeek from "./BotPeek.svelte";
  import BridgeMap from "./BridgeMap.svelte";
  import DayLanes from "./DayLanes.svelte";
  import DecisionPile from "./DecisionPile.svelte";
  import PendingList from "./PendingList.svelte";
  import Icon from "./Icon.svelte";
  import NowPeek from "./NowPeek.svelte";
  import NightLine from "./NightLine.svelte";
  import TaskList from "./TaskList.svelte";
  import TaskPeek from "./TaskPeek.svelte";
  import TeamView from "./TeamView.svelte";
  import UsagePeek from "./UsagePeek.svelte";

  let clock = $state(Date.now());
  $effect(() => { const timer = setInterval(() => (clock = Date.now()), 15_000); return () => clearInterval(timer); });
  $effect(() => { void [store.day, store.board, store.cards]; clock = Date.now(); }); // what just happened isn't in the future
  const offline = $derived(!store.online || store.stale);
  const end = $derived(offline ? store.syncedAt ?? clock : clock); // without the connection the day stops where it was last seen

  let t = $state<number | null>(null); // null: live
  const everyJob = $derived(jobs(store.board ?? [], store.day?.runs ?? []));
  const everyCard = $derived(merge(store.day?.cards ?? [], store.cards, end));
  const start = $derived(dayStart(end, everyJob, everyCard));
  const whole = $derived(at({ bots: store.bots, jobs: everyJob, cards: everyCard }, t, midnight(t ?? end), botState)); // the map may start before midnight, "today" doesn't
  // One project on show: jobs and cards are filtered here only, so the numbers, the map, the lanes, the list and the log agree.
  const show = $derived(store.bridgeProject);
  const mine = (x: { thread?: number | null }) => inProject(show, store.projectOf(x.thread), store.openProjects);
  const all = $derived(everyJob.filter(mine));
  const cards = $derived(everyCard.filter(mine));
  const waiting = $derived(store.cards.filter(mine));
  const other = $derived(store.cards.length - waiting.length);
  const pending = $derived((store.pending?.items ?? []).filter(mine));
  const todo = $derived(groups(pending, clock).todo.length);
  const now = $derived(show ? at({ bots: store.bots, jobs: all, cards }, t, midnight(t ?? end)) : whole);
  /** Bots busy in what isn't on show. */
  const away = $derived(new Set(show ? store.bots.filter((b) => !["work", "wait"].includes(now.bots[b.id].st) && ["work", "wait"].includes(whole.bots[b.id].st)).map((b) => b.id) : []));
  const bots = $derived(store.bots.filter((b) => !b.hidden || now.bots[b.id].st).map((b) => (show ? { ...b, active: now.bots[b.id].jobs.length } : b))); // a hidden Bot shows while it does something
  const log = $derived(events(all, cards, start));
  const cursor = $derived(t ?? end);
  const live = $derived(t === null);
  const loaded = $derived(!!store.board && !!store.day);
  const failed = $derived(!loaded && (store.boardFailed || store.dayFailed));

  let width = $state(0);
  const roomy = $derived(width >= 860); // as in bridge.css: the decisions and the day show next to the map or the tasks
  // What is pending is only about now, and on a phone it is under the decisions.
  const tab = $derived<Part>(store.part !== "pending" ? store.part : !roomy ? "decide" : live ? "pending" : "map");
  const PARTS: [Part, string][] = [["map", "Map"], ["decide", "Decide"], ["tasks", "Tasks"], ["day", "Day"], ["pending", "Pending"]];
  let mode = $state<"map" | "list">("map");
  let still = $state(false);
  let decide = $state<DecisionPile>(), list = $state<PendingList>(), slider = $state<HTMLInputElement>();
  const top = $derived(pile(waiting, store.later)[0]);
  const peek = $derived(store.peek ? store.bot(store.peek) : undefined);
  const panel = $derived(loaded && (!!peek || store.tasksSel !== null || store.usageOpen || store.nowOpen));
  let wide = $state(false); // the open task over the whole Bridge, to read it
  $effect(() => { if (store.tasksSel === null) wide = false; });

  // ---- The numbers of the head: the same jobs as the map, the lanes and the list, at the same time ----
  const count = (st: string) => now.ended.filter((j) => j.task !== null && j.st === st).length;
  const nums = $derived([
    ["run", now.running.length, "running"], ["queued", now.queued.length, "up next"], ["wait", now.open.length, now.open.length === 1 ? "needs you" : "need you"],
    ["fail", count("fail"), "failed"], ["done", count("done"), "done"],
  ] as const);
  const on = (k: string) => tab === "tasks" && store.taskFilter.st === k;
  /** Shows just what the number counts: every Bot, today. Again: all the tasks. */
  const pick = (k: (typeof nums)[number][0]) => (k === "wait" ? showDecisions() : store.bridge("tasks", { st: on(k) ? "" : k }));

  // Usage since midnight, every run. Read again 5 s after a run ends, at midnight, and on coming back to the page.
  // With one project on show, at once when it changes, or what is in it. `of`: what the rows are about, as text, so the same again reads nothing.
  const usageOf = $derived(show && JSON.stringify([show, store.openProjects.map((p) => p.id), store.threadProjects]));
  let usage = $state.raw<{ rows: UsageRow[]; of: string } | null>(null), usageFailed = $state(false), day0 = $state(midnight()), seq = 0;
  async function loadUsage() {
    const n = ++seq, of = usageOf, project = show || undefined;
    try { const rows = await api.getUsage(day0, undefined, project); if (n === seq) { usage = { rows, of }; usageFailed = false; } }
    catch { if (n === seq) usageFailed = true; }
  }
  const lastEnd = $derived(Math.max(0, ...everyJob.map((j) => j.end ?? 0)));
  $effect(() => { void [lastEnd, day0]; const of = usageOf; if (!loaded) return; const timer = setTimeout(loadUsage, untrack(() => usage?.of) === of ? 5000 : 0); return () => clearTimeout(timer); });
  $effect(() => { const timer = setTimeout(() => { usage = null; day0 = midnight(); store.loadBoard(); store.loadDay(); }, nextMidnight(day0) - Date.now()); return () => clearTimeout(timer); });
  const usageRows = $derived(usage?.of === usageOf ? usage.rows : null); // never another project's, nor from before a request moved
  const cost = $derived(live ? usageRows && sumCost(usageRows.map((u) => u.costUsd)) : now.spent);

  // ---- The log: what came back, or all that happened ----
  let every = $state(false);
  const beside = $derived(tab === "tasks" && roomy); // the results are in the list next to it: the log tells the rest
  const full = $derived(every || beside);
  const news = $derived(live && !full && !show ? store.bots.filter((b) => b.attention === "err" || !store.isRead(b)) : []);
  const rows = $derived(log.filter((e) => (live || e.t <= cursor) && (full || (e.task !== null && (e.kind === "done" || e.kind === "fail")))).reverse().slice(0, 40));

  let said = $state("");
  const say = (text: string) => { said = ""; tick().then(() => (said = text)); };
  let known: Set<number> | undefined;
  $effect(() => { // a new decision is announced, the clocks never are
    const ids = store.cards.map((c) => c.id), c = known && store.cards.find((x) => !known!.has(x.id));
    known = new Set(ids);
    if (c) say(`New decision${mine(c) ? "" : " in another project"} from ${store.bot(c.botId)?.name}: ${c.title}`);
  });

  // ---- Which project ----
  function choose(project: string) {
    store.onlyProject = project;
    tick().then(() => say(`${plural(now.running.length, "job")} running, ${now.open.length} waiting for you`)); // the menu says its own name
  }
  function showAll() { choose(""); tick().then(() => decide?.focus()); } // its button goes away

  // ---- Time ----
  function goTo(to: number, quiet = false) {
    t = to >= end ? null : Math.max(start, to);
    if (t === null) stop(); else if (store.nowOpen) store.closeSide();
    if (!quiet) tick().then(() => say(`${hhmm(cursor)}${live ? ", live" : ""}. ${plural(now.running.length, "job")} running, ${now.open.length} waiting for you`));
  }
  function step(d: 1 | -1, quiet = false) {
    const next = d > 0 ? log.find((e) => e.t > cursor) : log.filter((e) => e.t < cursor).at(-1);
    goTo(next?.t ?? (d > 0 ? end : start), quiet);
  }
  function toLive() { stop(); t = null; say("Live"); tick().then(() => slider?.focus({ preventScroll: true })); }
  let timer = $state<ReturnType<typeof setInterval>>();
  const stop = () => { clearInterval(timer); timer = undefined; };
  $effect(() => stop);
  function play() {
    if (timer) return stop();
    if (live) goTo(start, true);
    // Less motion: from event to event instead of a running clock.
    timer = level() === "full" ? setInterval(() => goTo(cursor + 90_000, true), 90) : setInterval(() => step(1, true), 1400);
    say("Replaying the day");
  }

  async function showDecisions(id?: number) {
    if (!live) toLive();
    if (id !== undefined && !waiting.some((c) => c.id === id)) store.onlyProject = ""; // asked by a task or a Bot of another project
    store.bridge("decide");
    await tick();
    if (id !== undefined) decide?.front(id); else decide?.focus();
  }
  // "What's happening" tells only of now: opened from anywhere, the clock goes back to it; looking back closes it (goTo).
  $effect(() => { if (store.nowOpen) untrack(() => { stop(); t = null; }); });
  /** Where there is room the list takes the map's place; on a phone it is further down in Decide. */
  async function showPending() {
    stop(); t = null;
    store.bridge("pending");
    if (roomy) return;
    await tick();
    list?.focus();
  }
  $effect(() => { if (store.wantDecisions && loaded) { store.wantDecisions = false; untrack(() => { if (!waiting.length) store.onlyProject = ""; showDecisions(); }); } });
  function keydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || document.querySelector("dialog[open], :popover-open, .menu")) return;
    if (wide) wide = false;
    else if (panel) store.closeSide();
    else if (!live) toLive();
    else return;
    e.preventDefault();
  }
  const EV = { start: "right", review: "shield", done: "check", fail: "close", stop: "stop", ask: "bell", answer: "check" } as const;
  const thread = (e: Event) => (e.thread ? store.requests[e.thread] : undefined);
</script>

{#snippet left()}<PendingList bind:this={list} items={pending} grants={(store.pending?.grants ?? []).filter(mine)} other={groups(store.pending?.items ?? [], clock).todo.length - todo} now={clock} {say} showAll={() => { choose(""); tick().then(() => list?.focus()); }} />{/snippet}
<svelte:window onkeydown={keydown} />
<svelte:document onvisibilitychange={() => { if (document.visibilityState === "visible") loadUsage(); }} />
<main class="main view bridge" id="main" data-tab={tab} data-live={live} data-panel={panel} bind:clientWidth={width}>
  <header class="view-head">
    <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back" /></button>
    <div class="hd"><h1 id="br-title" tabindex="-1">Bridge</h1>
      {#if loaded}
        <div class="nums" role="group" aria-label={live ? "Now" : `At ${hhmm(t!)}`}>
          <button type="button" data-k="now" aria-pressed={store.nowOpen} title="Who works, what waits, what comes later today" onclick={() => (store.nowOpen ? store.closeSide() : store.openNow())}><Icon name="bolt" /><span class="now-w">What's happening</span><span class="now-s">Now</span></button>
          {#each nums as [k, n, word] (k)}{#if n || k === "run" || on(k)}<button type="button" data-k={k} aria-pressed={k === "wait" ? undefined : on(k)} onclick={() => pick(k)}><b class="num">{n}</b> {word}</button>{/if}{/each}
          {#if live && todo}<button type="button" data-k="todo" aria-pressed={roomy ? tab === "pending" : undefined} onclick={showPending}><b class="num">{todo}</b> to do</button>{/if}
          <button type="button" data-k="cost" title={live ? "Every run since midnight, at API prices" : "What was over by then, at API prices"} aria-pressed={store.usageOpen} onclick={() => (store.usageOpen ? store.closeSide() : store.openUsage())}><b class="num">{cost == null ? "—" : money(cost)}</b> <span class="when">{live ? "today" : `by ${hhmm(t!)}`}</span></button>
        </div>
      {:else}<p class="view-sub">{failed ? "Couldn't load" : "Loading"}</p>{/if}
    </div>
    {#if store.password}<button type="button" class="btn br-meet" onclick={() => store.openMeeting()}><Icon name="users" />{store.meeting ? meetingLine(store.meeting) : "Meeting"}</button>{/if}
    {#if store.openProjects.length}<select class="br-proj" data-on={!!show} aria-label="Project" value={show} onchange={(e) => choose(e.currentTarget.value)}>
      <option value="">All projects</option>{#each store.openProjects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}<option value="none">No project</option></select>{/if}
    <div class="seg" role="group" aria-label="Show">
      {#each PARTS.filter(([v]) => roomy || v !== "pending") as [v, label] (v)}<button type="button" class:only-narrow={v === "decide" || v === "day"} aria-pressed={tab === v || (roomy && v === "map" && tab !== "tasks" && tab !== "pending")} onclick={() => (v === "pending" ? showPending() : store.bridge(v))}>{label}{#if v === "decide" && now.open.length}{" "}<span class="num">{now.open.length}</span>{/if}{#if v === "decide" && live && other}{" "}<span class="num dec-more" aria-hidden="true">+{other}</span><span class="sr-only">, {other} in other projects</span>{/if}</button>{/each}
    </div>
  </header>
  <p class="sr-only" role="status">{said}</p>
  {#if !loaded}
    <div class="view-body" aria-busy={!failed}>
      {#if failed}<p class="notice"><Icon name="info" /><span>The day couldn't be read.</span><button type="button" class="btn" onclick={() => { store.loadBoard(); store.loadDay(); }}>Try again</button></p>
      {:else}<div class="skeleton"></div><div class="skeleton"></div>{/if}
    </div>
  {:else}
  {#each Object.entries(store.paused) as [h, until] (h)}
    <p class="notice br-paused" role="status"><Icon name="clock" /><span><b>{HARNESS_NAMES[h] ?? h} is paused</b> until {hhmm(until)}: the plan's limit is reached. Its tasks wait.</span></p>
  {/each}
  <NightLine stopped={() => document.getElementById("br-title")?.focus()} />
  <div class="br-body" data-wide={wide}>
    <section class="br-map" aria-label={tab === "tasks" ? "Tasks" : tab === "pending" ? "Pending" : "Map"}>
      {#if tab === "tasks"}<TaskList {now} all={everyJob} {mine} clock={cursor} />{:else if tab === "pending"}<div class="pd-wide">{@render left()}</div>{:else}
      <div class="map-tools">
        <button type="button" class="btn-icon" aria-label="Show as {mode === 'map' ? 'list' : 'map'}" title="Show as {mode === 'map' ? 'list' : 'map'}" onclick={() => (mode = mode === "map" ? "list" : "map")}><Icon name={mode === "map" ? "tasks" : "bridge"} /></button>
        {#if mode === "map" && live && !offline && store.motion && level() === "full" && (now.running.length || now.open.length)}
          <button type="button" class="btn-icon" aria-pressed={still} aria-label="Hold the map still" title={still ? "Move the map again" : "Hold the map still"} onclick={() => (still = !still)}><Icon name={still ? "play" : "pause"} /></button>{/if}
      </div>
      {#if mode === "map"}<BridgeMap {bots} {now} {away} jobs={everyJob} clock={cursor} {still} onlist={() => (mode = "list")} ondecide={() => showDecisions()} />
      {:else}<div class="stage-list"><TeamView {bots} {now} {away} clock={cursor} /></div>{/if}
      {/if}
    </section>
    {#if top && live}
      {@const b = store.bot(top.botId)!}
      <button type="button" class="strip only-narrow" onclick={() => showDecisions()}><Avatar bot={b} size={26} state="wait" label={false} /><span class="t-main"><b>{top.title}</b><span>{b.name}{waiting.length > 1 ? ` and ${waiting.length - 1} more` : ""}</span></span><Icon name="right" /></button>
    {/if}
    {#if other && live}<button type="button" class="strip others only-narrow" onclick={() => showDecisions()}><Icon name="bell" /><span class="t-main"><b>{plural(other, "decision")} in other projects</b></span><Icon name="right" /></button>{/if}
    <section class="br-time" aria-label="Time">
      <div class="tm-ctl">
        <button type="button" class="btn-icon" aria-label={timer ? "Pause replay" : "Replay the day"} title={timer ? "Pause replay" : "Replay the day"} onclick={play}><Icon name={timer ? "pause" : "play"} /></button>
        <button type="button" class="btn-icon" aria-label="Previous event" title="Previous event" onclick={() => { stop(); step(-1); }}><Icon name="back" /></button>
        <button type="button" class="btn-icon" aria-label="Next event" title="Next event" aria-disabled={live} onclick={() => { if (!live) { stop(); step(1); } }}><Icon name="right" /></button>
        <span class="tm-clock num"><b>{hhmm(cursor)}</b> {#if !live}Looking back{:else if offline}Last seen{:else}<span class="live-dot" aria-hidden="true"></span> Live{/if}</span>
        {#if !live}<button type="button" class="btn" onclick={toLive}>Back to live</button>{/if}
      </div>
      <div class="tm-row"><span aria-hidden="true"></span>
        <!-- MWG slider: the native one, in minutes -->
        <input type="range" class="tm" bind:this={slider} min={Math.floor(start / 60_000)} max={Math.floor(end / 60_000)} step="1" value={Math.floor(cursor / 60_000)} aria-label="Time of day" aria-valuetext="{hhmm(cursor)}{live ? ', live' : ''}"
          style:--v="{(cursor - start) / Math.max(1, end - start) * 100}%" oninput={(e) => { stop(); goTo(e.currentTarget.value === e.currentTarget.max ? end : +e.currentTarget.value * 60_000, true); }} onchange={() => goTo(cursor)} />
      </div>
    </section>
    <section class="br-lanes" aria-label="Timeline"><DayLanes {bots} jobs={all} {cards} {start} {end} t={cursor} /></section>
    <div class="br-side" inert={panel}>
      <section class="br-decide" aria-label="Decisions">
        {#if live}<DecisionPile bind:this={decide} cards={waiting} jobs={everyJob} now={clock} {say} />
          {#if other}<p class="br-other"><Icon name="bell" /><span>{plural(other, "decision")} in other projects</span><button type="button" class="btn" onclick={showAll}>Show all</button></p>{/if}
          {#if !roomy}{@render left()}{/if}
        {:else}
          <h2>Waiting at {hhmm(t!)}</h2>
          {#if now.open.length}<ul class="was" role="list">{#each now.open as c (c.id)}{@const b = store.bot(c.bot)}
            <li>{#if b}<Avatar bot={b} size={28} state="" label={false} />{/if}<span class="t-main"><b>{c.title}</b><span>{over(c) === null ? "Still waiting now" : c.answeredAt ? `You answered “${c.answer ?? ""}” at ${hhmm(c.answeredAt)}` : c.expiredAt ? `Expired at ${hhmm(c.expiredAt)}` : `Closed at ${hhmm(c.closedAt!)}`}</span></span></li>{/each}</ul>
          {:else}<p class="dim">Nothing was waiting for you.</p>{/if}
          <p><button type="button" class="btn" onclick={toLive}>Back to live</button></p>
        {/if}
      </section>
      <section class="br-log" aria-label="Events">
        <header class="log-h"><h2>{!live ? `Up to ${hhmm(t!)}` : full ? "Latest" : "Came back"}</h2>
          {#if !beside}<div class="seg" role="group" aria-label="Show in the log">{#each [[false, "Results"], [true, "Everything"]] as const as [k, l] (l)}<button type="button" aria-pressed={every === k} onclick={() => (every = k)}>{l}</button>{/each}</div>{/if}</header>
        <ol class="log" role="list">
          {#each news as b (b.id)}{@const bad = b.attention === "err"}
            <li data-kind={bad ? "fail" : "new"}><span class="log-new" aria-hidden="true"></span><Icon name={bad ? "close" : "reply"} />
              <div><button type="button" onclick={() => move("view", () => store.openChat(b.id))}><b>{b.name}</b> {bad ? "couldn't answer: its last run failed" : `wrote: ${b.preview || "a new message"}`}</button></div></li>
          {/each}
          {#each rows as e, i (`${e.t}${e.kind}${e.bot}${e.task}${e.text}${i}`)}
            {@const th = full ? thread(e) : undefined}{@const j = full ? undefined : all.find((x) => x.task === e.task)}
            <li data-kind={e.kind} class:is-now={!live && i === 0}><button type="button" class="log-t num" title="Go to {hhmm(e.t)}" onclick={() => { stop(); goTo(e.t); }}><span class="sr-only">Go to </span>{hhmm(e.t)}</button><Icon name={EV[e.kind]} />
              <div><button type="button" aria-current={e.task !== null && store.tasksSel === e.task ? "true" : undefined} onclick={() => { if (e.task !== null) store.openTask(e.task); else { stop(); goTo(e.t); } }}>
                {#if j}<b>{j.title}</b><span class="log-s">{store.bot(e.bot)?.name ?? "A deleted Bot"} · {j.st === "fail" ? j.error?.split("\n")[0] || "failed" : [j.start !== null && shortly(j.end! - j.start), j.cost && money(j.cost)].filter(Boolean).join(" · ")}</span>
                {:else}<b>{store.bot(e.bot)?.name ?? "A deleted Bot"}</b> {e.text}{/if}</button>
              {#if th}<button type="button" class="th-tag" style:--th="var(--th-{store.threadColors[th.id] ?? 1})" title="Show this request in the chat" onclick={() => move("view", () => store.openThread(th.id))}><i class="knot" aria-hidden="true"></i><span>{th.title}</span></button>{/if}</div></li>
          {:else}{#if !news.length}<li class="dim">{full ? "Nothing yet." : "No results yet today."}</li>{/if}{/each}
        </ol>
      </section>
    </div>
    {#if peek}<section class="br-bot" aria-label={peek.name}><BotPeek bot={peek} {now} {whole} away={away.has(peek.id)} clock={cursor} onanswer={showDecisions} /></section>
    {:else if store.tasksSel !== null}<section class="br-bot" aria-label="Task">{#key store.tasksSel}<TaskPeek id={store.tasksSel} all={everyJob} clock={cursor} past={!live} bind:wide onanswer={showDecisions} />{/key}</section>
    {:else if store.usageOpen}<section class="br-bot" aria-label="Usage"><UsagePeek rows={usageRows} failed={usageFailed} ended={at({ bots: [], jobs: all, cards: [] }, null, day0).ended} onretry={loadUsage} /></section>
    {:else if store.nowOpen}<section class="br-bot" aria-label="What's happening now"><NowPeek now={at({ bots: [], jobs: all, cards }, null, end)} all={everyJob} {clock} onanswer={showDecisions} /></section>{/if}
  </div>
  {/if}
</main>
