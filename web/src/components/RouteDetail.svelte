<script lang="ts">
  // Why a task runs on the model it does: the router's stored decision, as the server wrote it. Nothing is decided here.
  import { HARNESS_NAMES, money } from "../lib/format.ts";
  import { capText } from "../lib/router.ts";
  import type { Task } from "../lib/types.ts";

  let { task }: { task: Task } = $props();
  const r = $derived(task.route!);
  const name = (h: string) => HARNESS_NAMES[h as keyof typeof HARNESS_NAMES] ?? h;
  const pick = (model: string | null, effort: string | null) => `${model || "default model"}${effort ? `, ${effort} effort` : ""}`; // "" = the Bot has no model of its own
  const up = $derived(r.source.startsWith("escalate") ? r.source.split(":")[1]?.replaceAll("_", " ") ?? "asked by the Bot" : r.step > 0 ? "earlier in this chain" : null);
  // What the router would have picked, when something else ran: its reason belongs to that, not to the model that ran.
  const other = $derived(r.shadow ? `${pick(r.shadow.model, r.shadow.effort)}${r.shadow.level ? ` (level ${r.shadow.level})` : ""}` : null);
  const CTX: Record<string, string> = { resume: "Same session resumed", handoff: "New session with a handoff", native: "Session compacted, then resumed" };
</script>

{#if r.source === "shadow" && other}
  <p class="rd-line">Ran on: {pick(r.model, r.effort)} (the Bot's model) · Router would pick: {other}</p>
{:else if r.source === "fallback_switch" && r.switchedFrom && r.harness}
  <p class="rd-line">Moved from {name(r.switchedFrom)} to {name(r.harness)}</p>
{:else if r.cap}
  <p class="rd-line">Limited by: {capText(r.cap)}</p>
{/if}
<details class="rd">
  <summary>Why this model</summary>
  <dl>
    {#if r.source === "shadow" || r.source === "manual"}
      <dt>Ran on</dt><dd>{pick(r.model, r.effort)}{r.harness ? ` · ${name(r.harness)}` : ""}</dd>
      {#if r.source === "manual"}<dt>Because</dt><dd>You or the asking Bot named this model</dd>{/if}
      {#if other}<dt>Router would pick</dt><dd>{other}</dd><dt>Its reason</dt><dd>{r.shadow?.reason ?? r.reason ?? r.shadow?.source}</dd>{/if}
    {:else}
      <dt>Picked</dt><dd>{pick(r.model, r.effort)}{r.level ? ` · level ${r.level}` : ""}{r.harness ? ` · ${name(r.harness)}` : ""}</dd>
      <dt>Because</dt><dd>{r.reason ?? (task.kind ? `${r.source}: ${task.kind}` : r.source)}</dd>
    {/if}
    {#if r.caps?.length}<dt>Limits</dt><dd><ul>{#each r.caps as c (c.cap)}<li>{capText(c.cap)}{c.ageMin != null ? ` (read ${c.ageMin} min before)` : ""}{#if c.cap === r.cap} <span class="tag">applied</span>{/if}</li>{/each}</ul></dd>{/if}
    {#if r.signals?.codes?.length}<dt>Signals</dt><dd>{r.signals.codes.map((c) => c.replaceAll("_", " ")).join(", ")}</dd>{/if}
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
  @media (max-width: 720px) { .rd summary { padding: 12px 0; } }
</style>
