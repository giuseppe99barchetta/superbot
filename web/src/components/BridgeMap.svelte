<script lang="ts">
  // The map: Bots on a horseshoe, you at its open end, jobs as wires between them. Two layouts are in the page and a container
  // query shows one (the other isn't focusable, read or animated), so nothing is measured. MWG motion: only transform and opacity move.
  import { store } from "../lib/store.svelte.ts";
  import type { Bot } from "../lib/types.ts";
  import { level, move } from "../lib/motion.ts";
  import { duration, money, plural } from "../lib/format.ts";
  import { bez, placed, wires, YOU, type Job, type Now, type Wire } from "../lib/bridge.ts";
  import Avatar from "./Avatar.svelte";

  let { bots, now, away, jobs, clock, still, onlist, ondecide }: { bots: Bot[]; now: Now; /** Busy in a project that isn't on show. */ away: Set<string>; jobs: Job[]; /** What time it is, or was. */ clock: number; still: boolean; onlist: () => void; ondecide: () => void } = $props();
  const WORD = { "": "idle", work: "working", wait: "needs you" }; // "Failed" is on the map
  const ASK = { approval: "Approval", question: "Question", handoff: "Handoff" };
  const name = (id: string) => store.bot(id)?.name ?? "a deleted Bot";
  const took = (j: Job) => duration(clock - j.start!).replace(/ \d+s$/, "");
  const cost = (j: Job) => (now.t === null && j.cost ? ` · ${money(j.cost)}` : ""); // looking back, a job that wasn't over has no cost to show
  const what = (id: string) => { const s = now.bots[id], j = s.jobs[0]; return s.ask ? ASK[s.ask.kind] : j ? (now.t === null && j.phase) || j.title : s.st === "work" ? "In its chat" : fresh(id) ? "New reply" : ""; };
  const fresh = (id: string) => { const b = store.bot(id); return now.t === null && !store.bridgeProject && !now.bots[id].st && !!b && !store.isRead(b); };
  const meta = (id: string) => { const s = now.bots[id], j = s.jobs[0]; return j ? `${took(j)}${s.jobs.length > 1 ? ` · ${s.jobs.length} jobs` : cost(j)}` : s.st === "err" ? "Failed" : s.queued.length ? "Up next" : away.has(id) ? "Elsewhere" : ""; };
  // Read after the words on the map, which begin the button's name (WCAG 2.5.3): no aria-label here, it would replace them. The map can hide the time only on a Bot that waits, and the cost also on one with more jobs.
  const more = (b: Bot) => { const s = now.bots[b.id], j = s.jobs[0], wait = s.st === "wait"; return [s.st !== "err" && (s.st || !away.has(b.id)) && WORD[s.st], s.ask?.title, j && `${j.title}${wait ? `, ${took(j)}` : ""}${wait || s.jobs.length > 1 ? cost(j) : ""}`, !j && s.queued[0] && `next: ${s.queued[0].title}`, wait && s.jobs.length > 1 && `${s.jobs.length} jobs`, s.out && `${plural(s.out, "job")} handed out`, fresh(b.id) && "new reply", away.has(b.id) && "busy in another project"].filter(Boolean).join(", "); };
  const color = (w: Wire) => (w.thread && store.requests[w.thread] ? `var(--th-${store.threadColors[w.thread] ?? 1})` : "var(--signal)");
  const open = (w: Wire) => { if (w.thread && store.requests[w.thread]) move("view", () => store.openThread(w.thread!)); };

  /** A packet travels its wire in container units; standing still it marks the direction. */
  const fly = (w: Wire, i: number, go: boolean) => (el: HTMLElement) => {
    const to = ([x, y]: [number, number]) => `translate(${x}cqw, ${y}cqh)`, N = 14;
    el.style.transform = to(bez(w, 0.72));
    if (!go) return;
    const a = el.animate(Array.from({ length: N + 1 }, (_, k) => ({ transform: to(bez(w, 0.1 + (0.78 * k) / N)), opacity: k === 0 || k === N ? 0 : 1 })),
      { duration: w.kind === "you" ? 3600 : 2600, delay: -i * 700, iterations: Infinity });
    return () => a.cancel();
  };
  const go = $derived(now.t === null && !still && store.motion && store.online && !store.stale && level() === "full");
</script>

<div class="stage" data-still={!go}>
  {#each [false, true] as wide (wide)}
    {@const seat = placed(bots, now, wide)}
    {@const list = wires(now, seat.pos, jobs, wide)}
    {@const g = wide ? "w" : "t"}
    <div class="layer" data-shape={wide ? "wide" : "tall"}>
      <!-- Drawing only: every Bot's name says the same in words, and its panel has the same links. -->
      <svg class="wires" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs>{#each list.filter((w) => w.kind === "run") as w (w.key)}<linearGradient id="{g}-{w.key}" gradientUnits="userSpaceOnUse" x1={w.a[0]} y1={w.a[1]} x2={w.b[0]} y2={w.b[1] + 0.01} style:--w={color(w)}><stop offset=".1" class="g0" /><stop offset=".85" class="g1" /></linearGradient>{/each}</defs>
        {#if seat.deck.length > 2}<path class="deck" d="M{seat.deck.map((p) => p.join(" ")).join(" L")}" />{/if}
        {#each list as w (w.key)}
          <path class="wire" data-kind={w.kind} data-on={(store.tasksSel !== null && w.jobs.some((x) => x.task === store.tasksSel)) || undefined} d="M{w.a} Q{w.c} {w.b}" stroke={w.kind === "run" ? `url(#${g}-${w.key})` : undefined} />
          {#if w.thread && store.requests[w.thread]}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <path class="hit" d="M{w.a} Q{w.c} {w.b}" onclick={() => open(w)}><title>{store.requests[w.thread].title}</title></path>
          {/if}
        {/each}
      </svg>
      <div class="pks" aria-hidden="true">{#each list.filter((w) => w.kind !== "next") as w, i (w.key)}<i class="pk" data-kind={w.kind} style:--c={store.bot(w.from)?.color} {@attach fly(w, i, go)}></i>{/each}</div>
      <ul class="nodes" role="list" aria-label="Bots">
        {#each bots.filter((b) => seat.pos[b.id]) as b (b.id)}
          {@const s = now.bots[b.id]}
          <li style:left="{seat.pos[b.id][0]}%" style:top="{seat.pos[b.id][1]}%" data-st={s.st || "idle"} data-new={fresh(b.id) || undefined} data-lead={b.primary || undefined}>
            <button type="button" class="node" aria-pressed={store.peek === b.id} onclick={() => store.openPeek(b.id)}>
              <Avatar bot={now.t === null ? b : { ...b, active: s.jobs.length }} size={b.primary ? 60 : s.st ? 52 : 42} state={now.t === null && !store.bridgeProject ? undefined : s.st} label={false} />
              <span class="node-t"><b>{b.name}</b>{#if what(b.id)}<span class="what">{what(b.id)}</span>{/if}{#if meta(b.id)}<span class="meta num">{meta(b.id)}</span>{/if}</span>{#if more(b)}<span class="sr-only">, {more(b)}</span>{/if}
            </button>
          </li>
        {/each}
        {#if seat.restAt}
          {@const idle = seat.rest.every((b) => !now.bots[b.id].st)}
          <li style:left="{seat.restAt[0]}%" style:top="{seat.restAt[1]}%" data-st="idle"><button type="button" class="node" onclick={onlist}><span class="more-n num">+{seat.rest.length}</span><span class="node-t"><b>{idle ? "Idle" : "More"}</b></span><span class="sr-only"> Bots. Show the list</span></button></li>
        {/if}
      </ul>
      <div class="chips">{#each list as w (w.key)}{@const j = w.jobs.find((x) => x.task !== null)}{#if w.chip && j}
        <button type="button" class="chip" aria-pressed={store.tasksSel !== null && w.jobs.some((x) => x.task === store.tasksSel)} data-kind={w.kind} style:left="{w.chip[0]}%" style:top="{w.chip[1]}%" title={j.title}
          onclick={() => store.openTask(j.task!)}>#{j.task}{w.jobs.length > 1 ? ` +${w.jobs.length - 1}` : ""}<span class="sr-only">, {j.title}, {name(w.from)} to {name(w.to)}{w.kind === "next" ? ", up next" : ""}</span></button>
      {/if}{/each}</div>
      <button type="button" class="you" style:left="{YOU[0]}%" style:top="{YOU[1]}%" data-n={now.open.length} onclick={ondecide}>
        <span class="you-c">You</span>{#if now.open.length}<span class="count attn num" aria-hidden="true">{now.open.length}</span>{/if}<span class="sr-only">, {plural(now.open.length, "decision")} waiting</span></button>
      {#if !now.running.length && !now.open.length && bots.every((b) => now.bots[b.id].st !== "work")}<p class="quiet">{store.bridgeProject ? `Nobody ${now.t === null ? "is" : "was"} working here.` : now.t === null ? "Nobody is working. Write to a Bot to start." : "Nobody was working."}</p>{/if}
    </div>
  {/each}
</div>
