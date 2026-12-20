<script lang="ts">
  // Why a task runs on the model it does: the router's stored decision, as the server wrote it. Nothing is decided here.
  import { HARNESS_NAMES, money } from "../lib/format.ts";
  import type { Task } from "../lib/types.ts";

  let { task, bot }: { task: Task; bot?: string | null } = $props();
  const r = $derived(task.route!);
  const name = (h: string) => HARNESS_NAMES[h as keyof typeof HARNESS_NAMES] ?? h;
  const pick = (model: string | null, effort: string | null) => `${model ?? "default model"}${effort ? `/${effort}` : ""}`;
  const up = $derived(r.source.startsWith("escalate") ? r.source.split(":")[1]?.replaceAll("_", " ") ?? "asked by the Bot" : null);
  const CTX: Record<string, string> = { resume: "Same session resumed", handoff: "New session with a handoff", native: "Session compacted, then resumed" };
</script>

{#if r.source === "shadow" && r.shadow}
  <p class="rd-line">Applied: {pick(r.model, r.effort) || bot} (Bot) · Would have picked: {pick(r.shadow.model, r.shadow.effort)}{r.shadow.level ? ` ${r.shadow.level}` : ""}</p>
{:else if r.cap}
  <p class="rd-line">Lowered by a limit: {r.cap}</p>
{/if}
<details class="rd">
  <summary>Why this model</summary>
  <dl>
    <dt>Picked</dt><dd>{pick(r.model, r.effort)}{r.level ? ` · level ${r.level}` : ""}{r.harness ? ` · ${name(r.harness)}` : ""}</dd>
    <dt>Because</dt><dd>{r.reason ?? r.shadow?.reason ?? (task.kind ? `${r.source}: ${task.kind}` : r.source)}</dd>
    {#if r.caps?.length}<dt>Limits</dt><dd><ul>{#each r.caps as c (c.cap)}<li>{c.cap}{c.ageMin != null ? ` (read ${c.ageMin} min before)` : ""}</li>{/each}</ul></dd>{/if}
    {#if r.signals?.length}<dt>Signals</dt><dd>{r.signals.join(", ")}</dd>{/if}
    {#if up}<dt>Escalated</dt><dd>{up}, step {r.step}</dd>{/if}
    {#if r.switchedFrom}<dt>Switched</dt><dd>From {name(r.switchedFrom)}{r.harness ? ` to ${name(r.harness)}` : ""}. The Bot runs without {name(r.switchedFrom)}'s own skills.</dd>{/if}
    {#if r.ctxMode}<dt>Context</dt><dd>{CTX[r.ctxMode] ?? r.ctxMode}</dd>{/if}
    {#if r.budget && r.budget.state !== "off"}<dt>Chain budget</dt><dd>{money(r.budget.chainUsd)} spent when it started · soft {money(r.budget.soft)}, hard {money(r.budget.hard)}</dd>{/if}
  </dl>
</details>

<style>
  .rd-line { margin: 0; font-size: var(--t-xs); color: var(--fg-dim); overflow-wrap: anywhere; }
  .rd summary { cursor: pointer; padding: 4px 0; font-size: var(--t-sm); color: var(--fg-dim); }
  .rd summary:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 10px; margin: 6px 0 0; font-size: var(--t-sm); }
  dt { color: var(--fg-dim); }
  dd { margin: 0; overflow-wrap: anywhere; }
  ul { margin: 0; padding: 0; list-style: none; }
  @media (max-width: 720px) { .rd summary { min-height: 44px; display: flex; align-items: center; } }
</style>
