<script lang="ts">
  // The Bridge: who works on what, what waits for you, and the day so far. One time drives it all: every part is a function of
  // (tasks, chat runs, cards, time), in lib/bridge.ts, so looking back needs no other data. From 860px of `main` everything
  // shows at once; below, one part at a time.
  import { tick } from "svelte";
  import { store, botState } from "../lib/store.svelte.ts";
  import { level, move } from "../lib/motion.ts";
  import { hhmm, money, plural } from "../lib/format.ts";
  import { at, dayStart, events, jobs, merge, over, pile, type Event } from "../lib/bridge.ts";
  import Avatar from "./Avatar.svelte";
  import BotPeek from "./BotPeek.svelte";
  import BridgeMap from "./BridgeMap.svelte";
  import DayLanes from "./DayLanes.svelte";
  import DecisionPile from "./DecisionPile.svelte";
  import Icon from "./Icon.svelte";
  import TeamView from "./TeamView.svelte";

  let clock = $state(Date.now());
  $effect(() => { const timer = setInterval(() => (clock = Date.now()), 15_000); return () => clearInterval(timer); });
  $effect(() => { void [store.day, store.board, store.cards]; clock = Date.now(); }); // what just happened isn't in the future
  const offline = $derived(!store.online || store.stale);
  const end = $derived(offline ? store.syncedAt ?? clock : clock); // without the connection the day stops where it was last seen

  let t = $state<number | null>(null); // null: live
  const all = $derived(jobs(store.board ?? [], store.day?.runs ?? []));
  const cards = $derived(merge(store.day?.cards ?? [], store.cards, end));
  const start = $derived(dayStart(end, all, cards));
  const now = $derived(at({ bots: store.bots, jobs: all, cards }, t, start, botState));
  const bots = $derived(store.bots.filter((b) => !b.hidden || now.bots[b.id].st)); // a hidden Bot shows while it does something
  const log = $derived(events(all, cards, start));
  const cursor = $derived(t ?? end);
  const live = $derived(t === null);
  const working = $derived(bots.filter((b) => now.bots[b.id].st === "work").length);
  const loaded = $derived(!!store.board && !!store.day);
  const failed = $derived(!loaded && (store.boardFailed || store.dayFailed));

  let tab = $state<"map" | "decide" | "day">("map"); // narrow only
  let mode = $state<"map" | "list">("map");
  let still = $state(false);
  let decide = $state<DecisionPile>(), slider = $state<HTMLInputElement>();
  const top = $derived(pile(store.cards, store.later)[0]);
  const peek = $derived(store.peek ? store.bot(store.peek) : undefined);

  let said = $state("");
  const say = (text: string) => { said = ""; tick().then(() => (said = text)); };
  let known: Set<number> | undefined;
  $effect(() => { // a new decision is announced, the clocks never are
    const ids = store.cards.map((c) => c.id), c = known && store.cards.find((x) => !known!.has(x.id));
    known = new Set(ids);
    if (c) say(`New decision from ${store.bot(c.botId)?.name}: ${c.title}`);
  });

  // ---- Time ----
  function goTo(to: number, quiet = false) {
    t = to >= end ? null : Math.max(start, to);
    if (t === null) stop();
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
    if (live) t = start;
    // Less motion: from event to event instead of a running clock.
    timer = level() === "full" ? setInterval(() => goTo(cursor + 90_000, true), 90) : setInterval(() => step(1, true), 1400);
    say("Replaying the day");
  }

  async function showDecisions(id?: number) {
    if (!live) toLive();
    tab = "decide";
    if (store.peek) store.closePeek();
    await tick();
    if (id !== undefined) decide?.front(id); else decide?.focus();
  }
  function keydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || document.querySelector("dialog[open], :popover-open, .menu")) return;
    if (store.peek) store.closePeek();
    else if (!live) toLive();
    else return;
    e.preventDefault();
  }
  const EV = { start: "right", review: "shield", done: "check", fail: "close", stop: "stop", ask: "bell", answer: "check" } as const;
  const thread = (e: Event) => (e.thread ? store.requests[e.thread] : undefined);
</script>

<svelte:window onkeydown={keydown} />
<main class="main view bridge" id="main" data-tab={tab} data-live={live}>
  <header class="view-head">
    <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back" /></button>
    <div><h1>Bridge</h1><p class="view-sub">{#if loaded}{working ? `${working} working · ` : ""}{now.open.length ? `${now.open.length} ${now.open.length === 1 ? "needs" : "need"} you · ` : ""}<span title="What the API would have charged for the jobs that are over">≈ {money(now.spent)} {!live ? `by ${hhmm(t!)}` : new Date(start).toDateString() === new Date(end).toDateString() ? "today" : `since ${hhmm(start)}`}</span>{:else}{failed ? "Couldn't load" : "Loading"}{/if}</p></div>
    <div class="seg only-narrow" role="group" aria-label="Show">
      {#each [["map", "Map"], ["decide", "Decide"], ["day", "Day"]] as const as [v, label] (v)}<button type="button" aria-pressed={tab === v} onclick={() => { tab = v; if (store.peek) store.closePeek(); }}>{label}{#if v === "decide" && now.open.length}{" "}<span class="num">{now.open.length}</span>{/if}</button>{/each}
    </div>
  </header>
  <p class="sr-only" role="status">{said}</p>
  {#if !loaded}
    <div class="view-body" aria-busy={!failed}>
      {#if failed}<p class="notice"><Icon name="info" /><span>The day couldn't be read.</span><button type="button" class="btn" onclick={() => { store.loadBoard(); store.loadDay(); }}>Try again</button></p>
      {:else}<div class="skeleton"></div><div class="skeleton"></div>{/if}
    </div>
  {:else}
  <div class="br-body" data-peek={!!peek}>
    <section class="br-map" aria-label="Map" inert={!!peek && store.phone}>
      <div class="map-tools">
        <button type="button" class="btn-icon" aria-label="Show as {mode === 'map' ? 'list' : 'map'}" title="Show as {mode === 'map' ? 'list' : 'map'}" onclick={() => (mode = mode === "map" ? "list" : "map")}><Icon name={mode === "map" ? "tasks" : "bridge"} /></button>
        {#if mode === "map" && live && !offline && store.motion && level() === "full" && (now.running.length || now.open.length)}
          <button type="button" class="btn-icon" aria-pressed={still} aria-label="Hold the map still" title={still ? "Move the map again" : "Hold the map still"} onclick={() => (still = !still)}><Icon name={still ? "play" : "pause"} /></button>{/if}
      </div>
      {#if mode === "map"}<BridgeMap {bots} {now} jobs={all} clock={cursor} {still} onlist={() => (mode = "list")} ondecide={() => showDecisions()} />
      {:else}<div class="stage-list"><TeamView {bots} {now} clock={cursor} /></div>{/if}
    </section>
    {#if top && live}
      {@const b = store.bot(top.botId)!}
      <button type="button" class="strip only-narrow" onclick={() => showDecisions()}><Avatar bot={b} size={26} state="wait" label={false} /><span class="t-main"><b>{top.title}</b><span>{b.name}{store.cards.length > 1 ? ` and ${store.cards.length - 1} more` : ""}</span></span><Icon name="right" /></button>
    {/if}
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
    <div class="br-side" inert={!!peek && !store.phone}>
      <section class="br-decide" aria-label="Decisions">
        {#if live}<DecisionPile bind:this={decide} jobs={all} now={clock} {say} />
        {:else}
          <h2>Waiting at {hhmm(t!)}</h2>
          {#if now.open.length}<ul class="was" role="list">{#each now.open as c (c.id)}{@const b = store.bot(c.bot)}
            <li>{#if b}<Avatar bot={b} size={28} state="" label={false} />{/if}<span class="t-main"><b>{c.title}</b><span>{over(c) === null ? "Still waiting now" : c.answeredAt ? `You answered “${c.answer ?? ""}” at ${hhmm(c.answeredAt)}` : c.expiredAt ? `Expired at ${hhmm(c.expiredAt)}` : `Closed at ${hhmm(c.closedAt!)}`}</span></span></li>{/each}</ul>
          {:else}<p class="dim">Nothing was waiting for you.</p>{/if}
          <p><button type="button" class="btn" onclick={toLive}>Back to live</button></p>
        {/if}
      </section>
      <section class="br-log" aria-label="Events">
        <h2>{live ? "Latest" : `Up to ${hhmm(t!)}`}</h2>
        <ol class="log" role="list">
          {#each (live ? [...log] : log.filter((e) => e.t <= cursor)).reverse().slice(0, 40) as e, i (`${e.t}${e.kind}${e.bot}${e.task}${e.text}${i}`)}
            {@const th = thread(e)}
            <li data-kind={e.kind} class:is-now={!live && i === 0}><time class="num">{hhmm(e.t)}</time><Icon name={EV[e.kind]} />
              <div><button type="button" title="Go to {hhmm(e.t)}" onclick={() => { stop(); goTo(e.t); }}><b>{store.bot(e.bot)?.name ?? "A deleted Bot"}</b> {e.text}</button>
              {#if th}<button type="button" class="th-tag" style:--th="var(--th-{store.threadColors[th.id] ?? 1})" title="Show this request in the chat" onclick={() => move("view", () => store.openThread(th.id))}><i class="knot" aria-hidden="true"></i><span>{th.title}</span></button>{/if}</div></li>
          {:else}<li class="dim">Nothing yet.</li>{/each}
        </ol>
      </section>
    </div>
    {#if peek}<section class="br-bot" aria-label={peek.name}><BotPeek bot={peek} {now} clock={cursor} onanswer={showDecisions} /></section>{/if}
  </div>
  {/if}
</main>
