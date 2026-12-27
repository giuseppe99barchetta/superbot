<script lang="ts">
  // The Office's time bar (ADR 0034): a day or a night again, from what the server kept. It only reads: `view` is the office at the time
  // of the bar (lib/replay.ts), null until there is one to show, and then the live one stays on show.
  import { onMount, untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { getPast } from "../lib/api.ts";
  import { before, office, PACE, past, periods, type Past, type Period } from "../lib/replay.ts";
  import type { View } from "../lib/office.ts";
  import type { Bot } from "../lib/types.ts";
  import { dayTime, hhmm } from "../lib/format.ts";
  import Icon from "./Icon.svelte";

  let { bots, still, live, first: start, view = $bindable(null), playing = $bindable(false) }: { bots: Bot[]; /** No walking: slower, from one moment to the next. */ still: boolean; live: () => void; /** What to begin with, if not with the first of the list. */ first?: Period; view?: View | null; playing?: boolean } = $props();
  const list = untrack(() => [...(start ? [start] : []), ...periods(Date.now(), store.awayFrom)]);
  let id = $state(list[0].id), p = $state.raw<Past | null>(null), t = $state(0), walk = $state(false), phase = $state<"reading" | "failed" | "">("reading"), said = $state("");
  let team: { all: Bot[]; shown: Bot[] } = { all: [], shown: [] }, seq = 0, play = $state<HTMLButtonElement>();
  async function load() {
    const of = list.find((x) => x.id === id)!, n = ++seq;
    playing = false; phase = "reading";
    try {
      const r = past(of, ...(await getPast(of.from, of.to)));
      if (n !== seq) return;
      team = { all: $state.snapshot(store.bots) as Bot[], shown: $state.snapshot(bots) as Bot[] }; // what they do now changes nothing back then
      p = r; walk = false; phase = ""; t = r.beats.length ? of.from : of.to;
      if (r.beats.length) { playing = true; said = `Replaying: ${of.name}`; } else said = "Nothing happened";
    } catch { if (n === seq) { p = null; phase = "failed"; } }
  }
  onMount(() => { store.awayFrom = null; /* offered once; a later absence has its own */ play?.focus({ preventScroll: true }); void load(); return () => { seq = -1; view = null; playing = false; }; });
  $effect(() => { const v = p && office(p, team.all, team.shown, t, walk, untrack(() => view?.crew), store.fullStaff, store.cast !== "people"); untrack(() => (view = v)); });

  const from = $derived(p?.of.from ?? 0), to = $derived(p?.of.to ?? 1), clock = $derived(to - from > 86_400_000 + 3_600_000 ? dayTime : hhmm); // a day can have 25 hours
  const first = $derived(!p || t <= from), last = $derived(!p?.beats.length || t >= p.beats.at(-1)!);
  /** What to tell of this moment: a failure or a question before the rest, else the last thing that happened. */
  const fact = $derived.by(() => {
    if (!p) return null;
    const prev = before(p, t), upTo = p.log.filter((e) => e.t <= t), here = upTo.filter((e) => e.t > prev);
    return here.find((e) => e.kind === "fail") ?? here.find((e) => e.kind === "ask") ?? upTo.at(-1) ?? null;
  });
  const text = $derived(fact ? `${team.all.find((b) => b.id === fact.bot)?.name ?? "A deleted Bot"} ${fact.text}` : "");
  const marks = $derived(p?.log.filter((e) => e.kind === "ask" || e.kind === "fail") ?? []);
  const count = (st: string) => view?.d.now.ended.filter((j) => j.task !== null && j.st === st).length ?? 0; // as the Bridge counts them
  const tell = () => { said = `${clock(t)}. ${text}`; };

  function step(d: 1 | -1) {
    if (!p) return;
    const next = d > 0 ? p.beats.find((b) => b > t) : p.beats.filter((b) => b < t).at(-1) ?? from;
    if (next === undefined) return;
    walk = playing; t = next;
  }
  function toggle() {
    if (playing) { playing = false; return tell(); }
    if (last) { walk = false; t = from; }
    playing = true; said = "Playing";
  }
  $effect(() => {
    if (!playing) return;
    const timer = setInterval(() => { if (last) { playing = false; said = "End of the replay"; } else step(1); }, still ? 1400 : PACE);
    return () => clearInterval(timer);
  });
</script>

<svelte:document onvisibilitychange={() => { if (document.hidden) playing = false; }} />

<section class="of-time" aria-label="Replay">
  <div class="ctl">
    <button type="button" class="btn-icon" bind:this={play} aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause" : "Play"} aria-disabled={!p?.beats.length} onclick={() => { if (p?.beats.length) toggle(); }}><Icon name={playing ? "pause" : "play"} /></button>
    <button type="button" class="btn-icon" aria-label="Previous moment" title="Previous moment" aria-disabled={first} onclick={() => { if (first) return; playing = false; step(-1); tell(); }}><Icon name="back" /></button>
    <button type="button" class="btn-icon" aria-label="Next moment" title="Next moment" aria-disabled={last} onclick={() => { if (last) return; playing = false; step(1); tell(); }}><Icon name="right" /></button>
    {#if p}<b class="at num">{clock(t)}</b>{/if}
    <p class="cap">{#if phase === "failed"}It couldn't be read. <button type="button" class="btn" onclick={load}>Try again</button>{:else if phase}Reading what happened{:else if !p?.log.length}Nothing happened{:else if fact}<span class="num">{clock(fact.t)}</span> {text}{/if}</p>
    <button type="button" class="btn" aria-label="Back to live" onclick={live}><span class="long">Back to live</span><span class="short">Live</span></button>
  </div>
  {#if p}
    <div class="bar">
      <span class="num" aria-hidden="true">{clock(from)}</span>
      <!-- MWG slider: the native one, in minutes, as in the Bridge -->
      <div class="line"><input type="range" class="tm" min={Math.floor(from / 60_000)} max={Math.floor(to / 60_000)} step="1" value={Math.floor(t / 60_000)} aria-label="Time" aria-valuetext={clock(t)} style:--v="{((t - from) / Math.max(1, to - from)) * 100}%"
        oninput={(e) => { playing = walk = false; t = e.currentTarget.value === e.currentTarget.max ? to : Math.max(from, +e.currentTarget.value * 60_000); }} onchange={tell} />
        <div class="marks" aria-hidden="true">{#each marks as m, i (i)}<i data-kind={m.kind} style:left="{((m.t - from) / Math.max(1, to - from)) * 100}%"></i>{/each}</div></div>
      <span class="num" aria-hidden="true">{clock(to)}</span>
    </div>
  {/if}
  <div class="sum">{#if p}<span><b class="num">{count("done")}</b> done</span><span><i data-kind="fail" aria-hidden="true"></i><b class="num">{count("fail")}</b> failed</span><span><i data-kind="ask" aria-hidden="true"></i><b class="num">{p.log.filter((e) => e.kind === "ask" && e.t <= t).length}</b> asked you</span>{/if}
    <select aria-label="What to look back at" bind:value={id} onchange={load}>{#each list as x (x.id)}<option value={x.id}>{x.name}</option>{/each}</select>
  </div>
  <p class="sr-only" role="status">{said}</p>
</section>

<style>
  .of-time { position: relative; padding: 6px 16px max(8px, env(safe-area-inset-bottom)); border-top: 1px solid var(--line); background: var(--bg); }
  .ctl { display: flex; align-items: center; gap: 2px; min-height: var(--tap); }
  .at { margin: 0 14px 0 8px; font-size: var(--t-xl); font-weight: var(--w-bold); white-space: nowrap; }
  .cap { flex: 1; min-width: 0; margin: 0 12px 0 0; font-size: var(--t-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .cap .num { color: var(--fg-dim); }
  .ctl .btn { margin-left: 6px; white-space: nowrap; } [aria-disabled="true"] { opacity: .45; cursor: default; }
  .short { display: none; }
  .bar { display: flex; align-items: center; gap: 20px; font-size: var(--t-xs); color: var(--fg-dim); white-space: nowrap; }
  .line { position: relative; flex: 1; min-width: 0; } .line .tm { display: block; }
  .marks { position: absolute; inset: auto 0 0; height: 0; pointer-events: none; }
  i { width: 8px; height: 8px; border-radius: 50%; background: var(--attn); } i[data-kind="fail"] { border-radius: 1px; background: var(--fail); } /* a round and a square one: not by colour alone */
  .marks i { position: absolute; bottom: -4px; translate: -50% 0; }
  .sum { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; margin: 4px 0 0; font-size: var(--t-sm); color: var(--fg-dim); } .sum span { display: inline-flex; align-items: center; gap: 6px; } .sum b { color: var(--fg); } .sum select { margin-left: auto; max-width: 100%; color: var(--fg); }
  @media (max-width: 720px) {
    .of-time { padding-inline: 12px; } .ctl { flex-wrap: wrap; } .at { margin-inline: 6px auto; } .cap { order: 1; flex: 1 0 100%; margin: 2px 0; } .bar { gap: 16px; } .sum { gap: 4px 12px; }
  }
  @media (pointer: coarse) { .btn, select { min-height: var(--tap); } .marks i { bottom: 4px; } }
  @media (max-width: 380px) { .long { display: none; } .short { display: inline; } }
  @media (forced-colors: active) { i { background: CanvasText; } }
</style>
