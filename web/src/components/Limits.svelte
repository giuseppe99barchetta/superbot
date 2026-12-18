<script lang="ts">
  // Developer B: plan limits per harness (/api/limits, read by the store at start and every 5 min). The 5-hour window
  // is the meter, the week goes under it. Missing windows or harnesses are not shown: nothing is made up.
  import { store } from "../lib/store.svelte.ts";
  import { HARNESS_NAMES } from "../lib/format.ts";
  import type { LimitWindow } from "../lib/types.ts";

  const lvl = (p: number) => (p >= 90 ? "full" : p >= 75 ? "high" : "ok");
  // Claude writes its own text ("Dec 18, 6:50pm (Europe/Rome)"): drop the zone. Codex gives a time.
  const reset = (w: LimitWindow) =>
    w.resets ? w.resets.replace(/\s*\([^)]*\)\s*$/, "")
    : w.resets_at ? new Date(w.resets_at).toLocaleString([], new Date(w.resets_at).toDateString() === new Date().toDateString() ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" })
    : "";
  const rows = $derived(Object.entries(store.limits).flatMap(([h, l]) => {
    const main = l.five_hour ?? l.week;
    if (!main) return [];
    const name = HARNESS_NAMES[h] ?? h;
    const pct = Math.round(main.used_percent);
    const week = l.five_hour && l.week ? Math.round(l.week.used_percent) : null;
    const old = Date.now() - l.seen_at > 3_600_000;
    const r = reset(main);
    const said = `${name}, ${l.five_hour ? "5 hours" : "week"} ${pct}% used${r ? `, resets ${r}` : ""}${week != null ? `; week ${week}% used` : ""}${old ? ", old data" : ""}`;
    return [{ h, name: name.replace(/ Code$/, ""), pct, week, r, old, said, seen: new Date(l.seen_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }];
  }));
</script>

{#if rows.length}
  <section class="meters" aria-label="Usage limits" style:grid-template-columns={rows.length === 1 ? "1fr" : undefined}>
    {#each rows as r (r.h)}
      <div class="meter" data-lvl={lvl(r.pct)} title="Updated {r.seen}">
        <div class="meter-row" aria-hidden="true"><span>{r.name}</span><span class="num">{r.pct}%</span></div>
        <div class="meter-track" role="meter" aria-label={r.said} aria-valuenow={r.pct} aria-valuemin={0} aria-valuemax={100} aria-valuetext={r.said}><span style:--v="{Math.min(r.pct, 100)}%"></span></div>
        <div class="meter-sub" aria-hidden="true">{#if r.week != null}<span class="num" data-lvl={lvl(r.week)}>Week {r.week}%</span>{/if}{#if r.r}<span>Resets {r.r}</span>{/if}{#if r.old}<span>(old data)</span>{/if}</div>
      </div>
    {/each}
  </section>
{/if}
