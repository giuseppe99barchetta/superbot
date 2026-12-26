<script lang="ts">
  // What happened between a request and its answer, in one line that opens: "7 steps · Architect, Developer · 2h 41m",
  // or "Reply from Developer · 14:02" for a result alone.
  import type { Snippet } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { duration } from "../lib/format.ts";
  import type { Bot, Message } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";

  let { rows, bot, routine = "", open, ontoggle, children }: { rows: Message[]; bot: Bot; routine?: string; open: boolean; ontoggle: (open: boolean) => void; children: Snippet } = $props();
  const who = $derived([...new Set(rows.map((m) => (m.role === "peer" || m.role === "reply" ? store.bot(m.fromBot) : bot)))].filter((b) => !!b));
  const states = $derived([...new Set(rows.filter((m) => m.replyTo != null && (m.role === "reply" || m.progress)).map((m) => m.replyTo!))].map((id) => store.taskStatus[id]));
  const failed = $derived(states.filter((s) => s === "failed").length);
  const live = $derived(states.includes("running"));
  const at = $derived(rows[0].at);
  const hhmm = $derived(new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
  const took = (ms: number) => (ms < 60_000 ? duration(ms) : duration(ms).replace(/ \d+s$/, "")); // whole minutes are enough
</script>

<details class="th-steps" class:routine={!!routine} {open} ontoggle={(e) => ontoggle(e.currentTarget.open)}>
  <summary>
    {#if routine}
      <Icon name="routine" /><span class="st-n">Routine</span><span class="st-who">{routine}</span><span class="st-i num">{hhmm}</span>
    {:else}
      <span class="faces" aria-hidden="true">{#each who.slice(0, 4) as b (b.id)}<Avatar bot={b} size={20} state="" label={false} />{/each}</span>
      {#if rows.length === 1}<span class="st-n">Reply from</span><span class="st-who">{who[0]?.name ?? (rows[0].fromBot ? "another Bot" : "a meeting")}</span>
      {:else}<span class="st-n num">{rows.length} steps</span><span class="st-who">{who.map((b) => b.name).join(", ")}</span>{/if}
      {#if failed}<span class="st-err">{failed} failed</span>{/if}
      <span class="st-i num">{#if live}<i class="live-dot" aria-hidden="true"></i><span>Working</span>{:else if rows.length === 1}{hhmm}{:else}{took(rows.at(-1)!.at - at)}{/if}</span>
    {/if}
    <Icon name="down" />
  </summary>
  <div class="st-body">{@render children()}</div>
</details>
