<script lang="ts">
  // Plan limits per harness (/api/limits, read by the store at start and every 5 min): one row each, the 5-hour window is
  // the meter, the week and the reset go under it. Missing windows or harnesses are not shown: nothing is made up.
  // The whole block is a button: a native popover (a bottom sheet on a phone) tells resets and when each window would run out.
  import { store } from "../lib/store.svelte.ts";
  import { HARNESS_NAMES } from "../lib/format.ts";
  import { clock, forecast, level as lvl, relReset, resetAt, STALE_MS } from "../lib/limits.ts";
  import Icon from "./Icon.svelte";

  let now = $state(Date.now());
  $effect(() => { const t = setInterval(() => (now = Date.now()), 30_000); return () => clearInterval(t); });

  const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const rows = $derived(Object.entries(store.limits).flatMap(([h, l]) => {
    const main = l.five_hour ?? l.week;
    if (!main) return [];
    const name = (HARNESS_NAMES[h] ?? h).replace(/ Code$/, "");
    const pct = Math.round(main.used_percent);
    const win = l.five_hour ? "5h" : "Week";
    const week = l.five_hour && l.week ? Math.round(l.week.used_percent) : null;
    const at0 = main.seen_at ?? l.seen_at, old = now - at0 > STALE_MS;
    const at = resetAt(main, now), r = relReset(at, now);
    const said = `${name}, ${l.five_hour ? "5 hours" : "week"} ${pct}% used${r ? `, resets ${r}` : ""}${week != null ? `; week ${week}% used` : ""}${old ? ", old data" : ""}`;
    return [{ h, name, pct, win, week, r, at, old, said, seen: hm(at0) }];
  }));
  const id = $props.id();
  let btn = $state<HTMLButtonElement>(), pop = $state<HTMLElement>();
  const details = $derived(Object.entries(store.limits).filter(([, l]) => l.five_hour || l.week).map(([h, l]) => ({ h, name: HARNESS_NAMES[h] ?? h,
    wins: ([["5 hours", l.five_hour], ["Week", l.week]] as const).flatMap(([label, w]) => (w ? [{ label, seen: w.seen_at ?? l.seen_at, pct: Math.round(w.used_percent), at: resetAt(w, now), f: w.estimate && forecast(w.estimate, now), stranded: w.estimate?.stranded }] : [])) })));
  function place(e: ToggleEvent) { // phone: the CSS sheet. Wider: over or under the meters, on the side with more room.
    if (e.newState !== "open" || !btn || !pop) return;
    now = Date.now();
    store.loadLimits(); // cached by the server
    pop.removeAttribute("style");
    if (matchMedia("(max-width: 720px)").matches) return;
    const r = btn.getBoundingClientRect(), up = r.top > innerHeight - r.bottom;
    Object.assign(pop.style, { left: `${Math.max(8, Math.min(r.left, innerWidth - 368))}px`, [up ? "bottom" : "top"]: `${(up ? innerHeight - r.top : r.bottom) + 6}px`, maxHeight: `${(up ? r.top : innerHeight - r.bottom) - 16}px` });
  }
  // Said once when a meter crosses into high or full (not on every refresh).
  let seen: Record<string, string> = {}, said = $state("");
  $effect(() => {
    for (const r of rows) {
      const l = lvl(r.pct), was = seen[r.h];
      seen[r.h] = l;
      if (was && was !== l && l !== "ok") said = `${r.name} usage is ${l === "full" ? "almost full" : "high"}: ${r.pct}%`;
    }
  });
</script>

{#if rows.length}
  <section class="meters" aria-label="Usage limits">
    <button type="button" class="lim-btn" bind:this={btn} popovertarget="{id}-pop" aria-label="Usage details and estimates" title="Usage details and estimates"></button>
    {#each rows as r, i (r.h)}
      <div class="meter" data-lvl={lvl(r.pct)} data-old={r.old || undefined}>
        <div class="meter-row">
          <span class="meter-lead" aria-hidden="true"><span class="meter-name">{r.name}</span><span class="meter-win">{r.win}</span></span>
          <div class="meter-track" role="meter" aria-label={r.said} aria-valuenow={r.pct} aria-valuemin={0} aria-valuemax={100} aria-valuetext={r.said}><span style:--v={Math.min(r.pct, 100) / 100}></span></div>
          <span class="num" aria-hidden="true">{r.pct}%</span>
        </div>
        <div class="meter-sub" aria-hidden="true">
          {#if r.pct >= 90}<Icon name="info" />{/if}
          {#if r.week != null}<span data-lvl={lvl(r.week)}>Week {r.week}%</span>{/if}
          {#if r.r && !r.old}<span>resets {r.r}</span>{/if}
          {#if r.old}<span class="old"><Icon name="clock" />Updated {r.seen}</span>{/if}
          {#if !i}<span class="more"><Icon name="right" /></span>{/if}
        </div>
      </div>
    {/each}
    <span class="sr-only" aria-live="polite">{said}</span>
    <div class="lim-pop" id="{id}-pop" popover="auto" role="group" aria-label="Usage details" bind:this={pop} onbeforetoggle={place}>
      {#each details as d (d.h)}
        <section aria-labelledby="{id}-{d.h}">
          <h2 id="{id}-{d.h}">{d.name}</h2>
          {#each d.wins as w (w.label)}
            <h3><span>{w.label}</span><span class="num" data-lvl={lvl(w.pct)}>{w.pct}% used</span></h3>
            {#if w.at}<p>Resets {clock(w.at, now)}{#if w.at - now < 86_400_000}, {relReset(w.at, now)}{/if}</p>{/if}
            {#if w.f}<p class="say" class:soon={w.f.soon}>{w.f.text}</p>{/if}
            <p><span class:old={now - w.seen > STALE_MS}>Read {clock(w.seen, now)}</span>{w.f?.basis ? ` · ${w.f.basis}` : ""}</p>
            {#if w.stranded}<p class="say">About {w.stranded.percent}% of the week can't be used in time, even with every 5-hour window full until it resets ({w.stranded.windows} left).</p>{/if}
          {/each}
        </section>
      {/each}
    </div>
  </section>
{:else if store.limitsState === "loading"}
  <section class="meters" data-loading aria-label="Usage limits" aria-busy="true">
    {#each [0, 1] as i (i)}<div class="meter" aria-hidden="true"><div class="meter-row"><span class="meter-lead">&nbsp;</span><div class="meter-track"><span style:--v="0.4"></span></div></div></div>{/each}
  </section>
{:else if store.limitsState === "error"}
  <section class="meters" aria-label="Usage limits">
    <div class="meter-err"><span role="status">Limits unavailable</span><button type="button" class="btn-ghost" onclick={() => store.loadLimits()}><Icon name="retry" />Retry</button></div>
  </section>
{/if}

<style>
  .meters { position: relative; }
  /* Over the meters, which are text only: the whole block is the target. */
  .lim-btn { position: absolute; inset: -6px 0; z-index: 1; border-radius: var(--r-sm); }
  :global(.us) .lim-btn { inset: 0; } /* between its lines */
  .lim-btn:hover { background: color-mix(in srgb, var(--fg) 6%, transparent); }
  .lim-btn:focus-visible { outline: 2px solid var(--focus); outline-offset: -1px; }
  .more { display: inline-flex; margin-left: auto; } .more::before { content: none !important; }
  .lim-pop { position: fixed; inset: auto; margin: 0; width: min(360px, 100% - 16px); padding: 14px 16px; border: 0; border-radius: var(--r-lg); background: var(--bg-raised); color: inherit;
    box-shadow: var(--float); overflow: auto; overscroll-behavior: contain; font-size: var(--t-sm); }
  .lim-pop:not(:popover-open) { display: none; }
  section + section { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--line); }
  h2, h3 { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin: 0; }
  h2 { font-size: var(--t-md); font-weight: var(--w-bold); }
  p .old { color: var(--attn-ink); }
  h3 { margin-top: 10px; font-size: var(--t-sm); font-weight: var(--w-semi); }
  [data-lvl="high"] { color: var(--attn-ink); } [data-lvl="full"] { color: var(--fail-ink); }
  p { margin: 2px 0 0; color: var(--fg-dim); text-wrap: pretty; } .say { color: var(--fg); } .soon { font-weight: var(--w-semi); }
  @media (max-width: 720px) {
    .lim-pop { inset: auto 0 0; width: 100%; max-height: calc(100% - 56px); padding: 18px 16px max(18px, env(safe-area-inset-bottom)); border-radius: var(--r-xl) var(--r-xl) 0 0; }
    .lim-pop::backdrop { background: var(--bg-scrim); }
  }
</style>
