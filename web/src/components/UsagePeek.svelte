<script lang="ts">
  // Today's usage: the plans' limits, the total, and one line per Bot. The bar compares the Bots with each other; a budget is said in words.
  import { store } from "../lib/store.svelte.ts";
  import { money, plural, shortly, tokens } from "../lib/format.ts";
  import { focusBack, move } from "../lib/motion.ts";
  import { usageSummary } from "../lib/today.ts";
  import type { Job } from "../lib/bridge.ts";
  import type { UsageRow } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";
  import Limits from "./Limits.svelte";

  let { rows, failed, ended, onretry }: { rows: UsageRow[] | null; failed: boolean; /** What is over today: for the tasks and their time. */ ended: Job[]; onretry: () => void } = $props();
  const use = $derived(rows && usageSummary(rows));
  const most = $derived(Math.max(...(use?.bots ?? []).map((e) => e.cost ?? 0), 0.01));
  function did(id: string, runs: number) {
    const l = ended.filter((j) => j.bot === id && j.task !== null && j.start !== null), done = l.filter((j) => j.st === "done").length;
    if (!l.length) return plural(runs, "run");
    return `${done === l.length ? plural(done, "task") : `${done} of ${plural(l.length, "task")}`} done, ${shortly(l.reduce((n, j) => n + j.end! - j.start!, 0) / l.length)}${l.length > 1 ? " each" : ""}`;
  }
  let title = $state<HTMLElement>();
  $effect(() => focusBack('.nums [data-k="cost"]'));
  $effect(() => { title?.focus({ preventScroll: true }); });
</script>

<header class="in-head">
  <button type="button" class="btn-icon" aria-label="Close usage" onclick={() => store.closeSide()}><Icon name="close" /></button>
  <div><h2 tabindex="-1" bind:this={title}>Usage today{store.bridgeProject ? `, ${store.projectName(store.bridgeProject) ?? "no project"}` : ""}</h2></div>
</header>
<div class="in-body us">
  {#if failed}<p class="dim" role="status">{use ? "This may be old: usage couldn't be read again." : "Usage unavailable."} <button type="button" class="link" onclick={onretry}>Try again</button></p>{/if}
  {#if use}
    <p class="us-total"><b class="num">{use.cost == null ? "—" : money(use.cost)}</b><span class="num">{tokens(use.tokens)} tokens</span></p>
    <p class="dim us-hint">What the API would charge since midnight. Your plan is flat: what counts are the limits.</p>
    {#if store.bridgeProject}<p class="dim us-hint">The limits count every project together.</p>{/if}
    <Limits />
    <ul role="list" aria-label="By Bot">
      {#each use.bots as e (e.id)}
        {@const b = store.bot(e.id)}{@const cap = store.bridgeProject ? null : b?.budgetUsd}{@const pct = cap && e.cost != null ? Math.round((e.cost / cap) * 100) : null}
        <li>
          <span class="us-who">{#if b}<Avatar bot={b} size={24} state="" label={false} />{/if}<b>{e.name}</b><span class="num">{e.cost == null ? "no cost" : money(e.cost)}</span></span>
          <span class="us-bar" aria-hidden="true"><i style:width="{(e.cost ?? 0) / most * 100}%"></i></span>
          <span class="us-f num">{did(e.id, e.runs)} · {tokens(e.tokens)} tokens{e.unknown && e.cost != null ? ` · ${plural(e.unknown, "run")} without a cost` : ""}{#if pct !== null}{" · "}<span data-over={pct >= 100}>{pct}% of its {money(cap!)} budget{pct >= 100 ? ", over" : ""}</span>{/if}</span>
        </li>
      {:else}<li class="dim">No usage yet today.</li>{/each}
    </ul>
    <button type="button" class="btn-ghost all-t" onclick={() => move("pop", () => store.openSettings("stats"))}>Longer periods, in Statistics<Icon name="right" /></button>
  {:else if !failed}<div class="skeleton" role="status" aria-label="Loading"></div>{/if}
</div>
