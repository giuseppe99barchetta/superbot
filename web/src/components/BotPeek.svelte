<script lang="ts">
  // One Bot on the Bridge: its screen, its jobs, where they come from and what follows. Looking back it only tells, nothing acts.
  import { untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import type { Bot } from "../lib/types.ts";
  import { focusBack, move } from "../lib/motion.ts";
  import { Hold } from "../lib/hold.svelte.ts";
  import { duration, hhmm, money } from "../lib/format.ts";
  import type { Job, Now } from "../lib/bridge.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";
  import Notes from "./Notes.svelte";

  let { bot, now, whole, away, clock, onanswer }: { bot: Bot; now: Now; /** The same with every project, and if it is busy only there. */ whole: Now; away: boolean; clock: number; onanswer: (id: number) => void } = $props();
  const s = $derived(now.bots[bot.id]);
  const live = $derived(now.t === null);
  const today = $derived([...now.running, ...now.queued, ...now.ended.filter((j) => j.task !== null)].filter((j) => j.bot === bot.id).length); // the rows its list has
  const WORD = { "": "Idle", work: "Working", wait: "Needs you", err: "Failed" };
  const END = { done: "done", fail: "failed", stop: "stopped", run: "", queued: "" };
  const next = (j: Job) => now.queued.find((q) => j.task !== null && q.after === j.task);
  const task = (j: Job) => store.board?.find((t) => t.id === j.task);
  // What you were writing to a run that ended meanwhile.
  const unsent = $derived(Object.entries(store.noteDrafts).filter(([run, d]) => d.bot === bot.id && d.open && d.text.trim() && !whole.bots[bot.id].jobs.some((j) => (j.run ?? bot.run) === +run)).map(([run]) => +run));
  const offline = $derived(!store.online || store.stale);
  // When a job ends the next one takes its place: a tap meant for the one before stops nothing.
  const hold = new Hold(), shown = $derived(`${bot.id}: ${s.jobs.map((j) => `${j.key},`).join("")}`);
  let was = "";
  $effect(() => { if (was.startsWith(`${bot.id}:`) && !shown.startsWith(was)) untrack(() => hold.start()); was = shown; });

  let version = $state(Date.now()), seen = $state(false);
  $effect(() => { const timer = setInterval(() => { if (!document.hidden) version = Date.now(); }, 15_000); return () => clearInterval(timer); });
  $effect(() => { void bot.id; seen = false; });

  let title = $state<HTMLElement>();
  $effect(() => focusBack(".node"));
  $effect(() => { void bot.id; title?.focus({ preventScroll: true }); });
</script>

<header class="in-head">
  <button type="button" class="btn-icon" aria-label="Close {bot.name}" onclick={() => store.closeSide()}><Icon name="close" /></button>
  <div><Avatar {bot} size={40} state={live && !store.bridgeProject ? undefined : s.st} label={false} /><span class="t-main"><b tabindex="-1" bind:this={title}>{bot.name}</b><span class="br-st" data-st={s.st}>{!s.st && away ? "Elsewhere" : WORD[s.st]}</span></span></div>
  <button type="button" class="btn-ghost" onclick={() => move("view", () => store.openChat(bot.id))}>Open chat</button>
</header>
<div class="in-body">
  {#if live}
    <div class="scr-wrap">
      <img class="scr" class:off={!seen} src="/api/bots/{encodeURIComponent(bot.id)}/screen/preview?v={version}" alt="{bot.name}'s screen" onload={() => (seen = true)} onerror={() => (seen = false)} />
      {#if !seen}<p class="scr-off"><Icon name="monitor" /><span>Screen is off</span></p>{/if}
      <button type="button" class="btn" onclick={() => move("view", () => { store.openChat(bot.id); store.openScreen(); })}><Icon name="full" /><span>{seen ? "Watch live" : "Open screen"}</span></button>
    </div>
  {/if}
  {#if s.ask}
    <p class="notice"><Icon name="bell" /><span>{s.ask.title}</span>{#if live}<button type="button" class="btn" onclick={() => onanswer(s.ask!.id)}>Answer</button>{/if}</p>
  {/if}
  {#each s.jobs as j (j.key)}
    {@const th = j.thread ? store.requests[j.thread] : undefined}
    {@const then = next(j)}
    {@const run = j.run ?? bot.run}
    {@const chat = j.task === null && run === bot.run}
    {@const side = j.task === null ? bot.aside?.find((x) => x.run === run) : undefined}
    {@const key = chat ? `chat-${bot.id}` : `${run}`}
    <section class="job">
      <h3>{#if j.task !== null}<button type="button" class="jt" onclick={() => store.openTask(j.task!)}>{j.title}<Icon name="right" /></button>{:else}{j.title}{/if}</h3>
      <p class="dim">{live ? j.phase || (chat ? bot.status : side?.status) || "Working" : `As it was at ${hhmm(now.t!)}`}</p>
      {#if live && chat && store.drafts[bot.id]}<p class="tk-live">{store.drafts[bot.id]!.slice(-600)}</p>{/if}
      <dl class="facts">
        <dt>Time</dt><dd class="num">{duration(clock - j.start!)}</dd>
        {#if live && j.cost}<dt>Cost</dt><dd class="num">{money(j.cost)}</dd>{/if}
        {#if j.from}<dt>From</dt><dd>{#if store.bot(j.from)}<button type="button" class="link" onclick={() => store.openPeek(j.from!)}>{store.bot(j.from)!.name}</button>{:else}a deleted Bot{/if}</dd>{/if}
        {#if th}<dt>For</dt><dd class="th-link" style:--th="var(--th-{store.threadColors[th.id] ?? 1})"><i class="knot" aria-hidden="true"></i><button type="button" class="link" onclick={() => move("view", () => store.openThread(th.id))}>{th.title}</button></dd>{/if}
        {#if then}<dt>Then</dt><dd><button type="button" class="link" onclick={() => store.openPeek(then.bot)}>{store.bot(then.bot)?.name}</button>: {then.title}</dd>{/if}
        {#if j.task !== null}<dt>Task</dt><dd><button type="button" class="link" onclick={() => store.openTask(j.task!)}>#{j.task}</button></dd>{/if}
      </dl>
      {#if live}
        {#if run}{#key run}<Notes {run} {bot} chat={j.task === null} running steers={(j.task === null ? bot.steers : task(j)?.steers) ?? false} nested={task(j)?.nested} thread={j.thread} />{/key}{/if}
        <div class="row-btns"><button type="button" class="btn danger-quiet" aria-disabled={hold.on || store.stops[key] === true} disabled={offline} onclick={() => { if (!hold.on) store.stopRun(key); }}><Icon name="stop" /><span>{store.stops[key] === true ? "Stopping…" : "Stop"}</span><span class="sr-only">: {side?.title || j.title}</span></button></div>
        {#if typeof store.stops[key] === "string"}<p class="dim" role="alert">Couldn't stop it: {store.stops[key]}</p>{/if}
      {/if}
    </section>
  {:else}
    {#if away}<p class="dim">Busy in another project.</p>{/if}
    {#if s.st !== "work"}<p class="dim">{#if s.queued[0]}Next: {s.queued[0].title}{s.queued[0].after ? `, after #${s.queued[0].after}` : ""}.{:else if s.last}Last job: {s.last.title}, {END[s.last.st]} at {hhmm(s.last.end!)}{s.last.cost ? `, ${money(s.last.cost)}` : ""}.{:else}No jobs today.{/if}</p>{/if}
  {/each}
  {#if today}<button type="button" class="btn-ghost all-t" onclick={() => store.bridge("tasks", { bot: bot.id })}>All its tasks today <span class="num">{today}</span><Icon name="right" /></button>{/if}
  {#if live}{#each unsent as run (run)}<Notes {run} {bot} running={store.aside(bot, run)} steers={store.aside(bot, run) && !!bot.steers} />{/each}{/if}
  {#if s.last && s.last.st === "fail" && s.last.error && !s.jobs.length}<p class="notice"><Icon name="info" /><span>{s.last.error}</span></p>{/if}
</div>
