<script lang="ts">
  // The day in one lane per Bot: its jobs as bars, its chat runs as thin ones, and in amber the time it waited for you.
  import { store } from "../lib/store.svelte.ts";
  import type { Bot, DayCard } from "../lib/types.ts";
  import { move } from "../lib/motion.ts";
  import { hhmm, money } from "../lib/format.ts";
  import { over, pack, type Job } from "../lib/bridge.ts";
  import Avatar from "./Avatar.svelte";

  let { bots, jobs, cards, start, end, t }: { bots: Bot[]; jobs: Job[]; cards: DayCard[]; start: number; end: number; /** The cursor. */ t: number } = $props();
  const pct = (x: number) => (Math.min(end, Math.max(start, x)) - start) / Math.max(1, end - start) * 100;
  const seen = (from: number, to: number | null) => (to ?? end) > start && from < end;
  const rows = $derived(bots.map((b) => ({
    b, waits: cards.filter((c) => c.bot === b.id && seen(c.at, over(c))), chats: jobs.filter((j) => j.bot === b.id && j.task === null && seen(j.start!, j.end)),
    bars: pack(jobs.filter((j) => j.bot === b.id && j.task !== null && j.start !== null && seen(j.start, j.end)), end),
  })).filter((r) => r.bars.length || r.chats.length || r.waits.length));
  // A tick every hour, or every few when the day is long.
  const ticks = $derived.by(() => { const h = 3_600_000, step = Math.ceil((end - start) / h / 9) * h, out: number[] = []; for (let x = new Date(start).setMinutes(0, 0, 0); x < end; x += step) if (x >= start) out.push(x); return out; });
  const WORD = { run: "running", done: "done", fail: "failed", stop: "stopped", queued: "queued" };

  // One tab stop per lane; the arrows go from bar to bar (MWG spatial-navigation).
  let at = $state<Record<string, string>>({});
  function key(e: KeyboardEvent, bot: string) {
    const all = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(".ln-bar")], i = all.indexOf(e.target as HTMLElement);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined || i < 0) return;
    e.preventDefault();
    const el = all[Math.max(0, Math.min(all.length - 1, to))];
    at[bot] = el.dataset.key!; el.focus();
  }
</script>

<div class="ln-in">
  <div class="ln-axis" aria-hidden="true"><span></span><span class="ln-ticks num">{#each ticks as x (x)}<span style:left="{pct(x)}%">{hhmm(x)}</span>{/each}</span></div>
  {#each rows as r (r.b.id)}
    {@const n = Math.max(0, ...r.bars.map((x) => x.row + 1))}
    <div class="ln">
      <span class="ln-who"><Avatar bot={r.b} size={18} state="" label={false} /><span>{r.b.name}</span></span>
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <ul class="ln-track" role="list" aria-label={r.b.name} style:--n={n} onkeydown={(e) => key(e, r.b.id)}>
        {#each r.chats as j (j.key)}<li class="ln-chat" data-st={j.st} data-future={j.start! > t} style:left="{pct(j.start!)}%" style:width="{pct(j.end ?? end) - pct(j.start!)}%" title="In its chat, {hhmm(j.start!)} to {j.end ? hhmm(j.end) : 'now'}"><span class="sr-only">In its chat, {hhmm(j.start!)} to {j.end ? hhmm(j.end) : "now"}, {WORD[j.st]}</span></li>{/each}
        {#each r.bars as { job: j, row }, i (j.key)}
          <li style:--row={row} style:left="min({pct(j.start!)}%, 100% - 6px)" style:width="max({pct(j.end ?? end) - pct(j.start!)}%, 6px)">
            <button type="button" class="ln-bar" data-key={j.key} data-st={j.st} data-future={j.start! > t} tabindex={(r.bars.some((x) => x.job.key === at[r.b.id]) ? at[r.b.id] === j.key : i === 0) ? 0 : -1}
              title="#{j.task} {j.title}" aria-label="Task {j.task}, {j.title}, {hhmm(j.start!)} to {j.end ? hhmm(j.end) : 'now'}, {WORD[j.st]}{j.cost ? `, ${money(j.cost)}` : ''}"
              onclick={() => move("view", () => store.openTask(j.task!))}><span class="ln-fill"></span></button>
          </li>
        {/each}
        {#each r.waits as c (c.id)}<li class="ln-wait" style:left="min({pct(c.at)}%, 100% - 3px)" style:width="max({pct(over(c) ?? end) - pct(c.at)}%, 3px)" title="Waited for you: {c.title}"><span class="sr-only">Waited for you, {hhmm(c.at)} to {over(c) ? hhmm(over(c)!) : "now"}: {c.title}</span></li>{/each}
      </ul>
    </div>
  {:else}<p class="dim">Nothing has run yet today.</p>{/each}
  {#if rows.length}<span class="ln-cur" aria-hidden="true" style:--p={pct(t) / 100}></span>{/if}
</div>
{#if rows.length}<p class="tl-legend"><span data-st="run">Running</span><span data-st="done">Done</span><span data-st="wait">Waited for you</span><span data-st="fail">Failed</span><span data-st="chat">In its chat</span></p>{/if}
