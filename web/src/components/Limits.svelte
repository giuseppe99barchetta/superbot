<script lang="ts">
  // Plan limits per harness (/api/limits, read by the store at start and every 5 min): one row each, the 5-hour window is
  // the meter, the week and the reset go under it. Missing windows or harnesses are not shown: nothing is made up.
  import { store } from "../lib/store.svelte.ts";
  import { HARNESS_NAMES } from "../lib/format.ts";
  import { level as lvl, relReset, resetAt, STALE_MS } from "../lib/limits.ts";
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
    const old = now - l.seen_at > STALE_MS;
    const at = resetAt(main, now), r = relReset(at, now);
    const said = `${name}, ${l.five_hour ? "5 hours" : "week"} ${pct}% used${r ? `, resets ${r}` : ""}${week != null ? `; week ${week}% used` : ""}${old ? ", old data" : ""}`;
    return [{ h, name, pct, win, week, r, at, old, said, seen: hm(l.seen_at) }];
  }));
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
    {#each rows as r (r.h)}
      <div class="meter" data-lvl={lvl(r.pct)} data-old={r.old || undefined} title="Updated {r.seen}{r.at ? `; resets ${new Date(r.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}">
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
        </div>
      </div>
    {/each}
    <span class="sr-only" aria-live="polite">{said}</span>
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
