<script lang="ts">
  // Developer B: plan limits per harness (/api/limits), the 5-hour window. Skeleton: the meters, no reset text yet.
  import { store } from "../lib/store.svelte.ts";
  import { HARNESS_NAMES } from "../lib/format.ts";
  const rows = $derived(Object.entries(store.limits).flatMap(([h, l]) => (l.five_hour ? [{ name: HARNESS_NAMES[h] ?? h, pct: Math.round(l.five_hour.used_percent) }] : [])));
</script>

{#if rows.length}
  <div class="meters" role="group" aria-label="Plan limits">
    {#each rows as r (r.name)}
      <div class="meter" data-lvl={r.pct >= 100 ? "full" : r.pct >= 80 ? "high" : "ok"}>
        <div class="meter-row"><span>{r.name}</span><span class="num">{r.pct}%</span></div>
        <div class="meter-track" role="meter" aria-label="{r.name} usage" aria-valuenow={r.pct} aria-valuemin={0} aria-valuemax={100}><span style:--v="{Math.min(r.pct, 100)}%"></span></div>
      </div>
    {/each}
  </div>
{/if}
