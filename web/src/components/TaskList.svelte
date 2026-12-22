<script lang="ts">
  // The tasks at the Bridge's time, in the map's place: running, up next, failed, done, stopped. The numbers in the head filter it.
  // "7 days" reads its own list of what is over. One line per task; it opens on the right.
  import { store } from "../lib/store.svelte.ts";
  import * as api from "../lib/api.ts";
  import { WAITS_WHY, hhmm, money, shortly } from "../lib/format.ts";
  import { askedBy, jobs, type Job, type Now } from "../lib/bridge.ts";
  import type { DayCard, Task } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";

  let { now, all, mine, clock }: { now: Now; /** Every job, to name the one another waits for. */ all: Job[]; /** In the project on show. */ mine: (j: Job) => boolean; clock: number } = $props();
  const live = $derived(now.t === null), f = $derived(store.taskFilter), week = $derived(f.week && live);
  let weekly = $state<Task[] | null>(null), weekFailed = $state(false), whole = $state(false);
  function loadWeek() {
    weekFailed = false;
    api.getTasks(null, Date.now() - 7 * 86_400_000).then((l) => (weekly = l), () => (weekFailed = true));
  }
  $effect(() => { if (week) { void store.board; loadWeek(); } }); // again on every task update

  const ended = $derived((week && weekly ? jobs(weekly, []).filter((j) => j.end !== null && mine(j)).sort((a, b) => b.end! - a.end!) : now.ended).filter((j) => j.task !== null));
  const asks = $derived(new Map(now.open.map((c) => [askedBy(c.id, all, store.day?.cards)?.key, c] as [string | undefined, DayCard])));
  const groups = $derived(([
    ["run", "Running", [...now.running].sort((a, b) => Number(asks.has(b.key)) - Number(asks.has(a.key)) || a.start! - b.start!)],
    ["queued", "Up next", now.queued],
    ["fail", "Failed", ended.filter((j) => j.st === "fail")],
    ["done", "Done", ended.filter((j) => j.st === "done")],
    ["stop", "Stopped", ended.filter((j) => j.st === "stop")],
  ] as [string, string, Job[]][]).map(([k, name, l]) => ({ k, name, list: l.filter((j) => !f.bot || j.bot === f.bot) })).filter((g) => (f.st ? g.k === f.st : g.list.length)));
  const ASK = { approval: "Approval", question: "Question", handoff: "Handoff" };
  const day = (t: number) => (t >= new Date(clock).setHours(0, 0, 0, 0) ? hhmm(t) : new Date(t).toLocaleDateString([], { weekday: "short", day: "numeric" }));
  /** One more thing about it, as it was at that time: nothing that came later. */
  function note(j: Job, k: string) {
    if (k === "fail") return j.error?.split("\n")[0] || "Failed";
    if (k === "run") return live ? j.phase ?? "" : "";
    if (k !== "queued") return "";
    const before = j.after === null ? undefined : all.find((x) => x.task === j.after);
    if (before && (before.end === null || before.end > clock)) return `after ${before.title}`;
    const why = live ? store.board?.find((t) => t.id === j.task)?.waitsWhy : null;
    return why ? WAITS_WHY[why] : "waits for a free slot";
  }
</script>

<div class="tl">
  <div class="tl-tools">
    {#if live}<div class="seg" role="group" aria-label="Range">{#each [[false, "Today"], [true, "7 days"]] as const as [k, l] (l)}<button type="button" aria-pressed={f.week === k} onclick={() => (store.taskFilter = { ...f, week: k })}>{l}</button>{/each}</div>
    {:else}<p class="dim">As it was at {hhmm(clock)}</p>{/if}
    <select aria-label="Tasks of" value={f.bot} onchange={(e) => (store.taskFilter = { ...f, bot: e.currentTarget.value })}><option value="">All Bots</option>{#each store.bots as b (b.id)}<option value={b.id}>{b.name}</option>{/each}</select>
  </div>
  {#if week && weekFailed}<p class="dim" role="status">{weekly ? "This may be old: the last 7 days couldn't be read again." : "Couldn't load the last 7 days."} <button type="button" class="link" onclick={loadWeek}>Try again</button></p>{/if}
  {#if week && !weekly}{#if !weekFailed}<div class="skeleton" role="status" aria-label="Loading"></div>{/if}
  {:else}
    {#each groups as g (g.k)}
      <section aria-labelledby="tl-{g.k}">
        <h2 id="tl-{g.k}">{g.name} <span class="num">{g.list.length}</span></h2>
        <ul role="list">
          {#each (g.k === "done" && !whole ? g.list.slice(0, 20) : g.list) as j (j.key)}
            {@const b = store.bot(j.bot)}{@const c = g.k === "run" ? asks.get(j.key) : undefined}{@const th = j.thread ? store.requests[j.thread] : undefined}{@const over = g.k !== "run" && g.k !== "queued"}
            <li data-st={c ? "wait" : g.k}>
              <button type="button" class="tl-row1" aria-current={j.task !== null && store.tasksSel === j.task ? "true" : undefined} onclick={() => (j.task === null ? store.openPeek(j.bot) : store.openTask(j.task))}>
                {#if b}<Avatar bot={b} size={30} state="" label={false} />{:else}<span class="tl-ic"><Icon name="tasks" /></span>{/if}
                <span class="tl-t"><b>{j.task === null ? `${b?.name ?? "A Bot"} is answering in its chat` : j.title}</b>
                  <span class="tl-s"><span>{b?.name ?? "Deleted Bot"}</span>{#if c}<span class="tl-ask">{ASK[c.kind]}</span>{:else if note(j, g.k)}<span class="tl-n">{note(j, g.k)}</span>{:else if th}<span class="tl-th" style:--th="var(--th-{store.threadColors[th.id] ?? 1})"><i class="knot" aria-hidden="true"></i><span>{th.title}</span></span>{/if}</span></span>
                <span class="tl-m num"><span>{j.start !== null && g.k !== "queued" ? shortly((over ? j.end! : clock) - j.start) : ""}</span><small>{[over ? day(j.end!) : "", (over || live) && j.cost ? money(j.cost) : ""].filter(Boolean).join(" · ")}</small></span>
              </button>
            </li>
          {:else}<li class="dim">None.</li>{/each}
        </ul>
        {#if g.k === "done" && !whole && g.list.length > 20}<button type="button" class="btn-ghost" onclick={() => (whole = true)}>Show all {g.list.length}</button>{/if}
      </section>
    {:else}<p class="dim tl-none">{f.bot ? "No tasks of this Bot." : live && store.bridgeProject ? `No tasks here ${week ? "in the last 7 days" : "today"}.` : live ? "No tasks yet. Write to a Bot to start." : "Nothing had started yet."}</p>{/each}
  {/if}
</div>
