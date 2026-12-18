<script lang="ts" module>
  // Avatar C "Vivo": a robot with a head, a graphite visor and an antenna. Stored shape names stay the same, so
  // existing Bots keep their look: each is a head and a pair of eyes. Order matters: New Bot shows them in this order.
  export const SHAPES: Record<string, [Head, Eyes]> = {
    waddle: ["round", "big"], drop: ["wide", "pill"], cloud: ["dome", "happy"], bean: ["tv", "dots"], onigiri: ["wide", "big"], peanut: ["tv", "pill"],
    pebble: ["round", "bar"], square: ["box", "pill"], jelly: ["dome", "dots"], gem: ["tv", "bar"], gear: ["box", "bar"], heart: ["round", "happy"],
  };
  // Shapes from before the robots.
  const OLD: Record<string, string> = { round: "waddle", star: "gear", flower: "gear", scallop: "gear", splat: "gear", blob: "pebble", egg: "drop", wide: "bean", triangle: "onigiri", pentagon: "gem", hexagon: "gem" };
  type Head = "round" | "box" | "wide" | "tv" | "dome";
  type Eyes = "dots" | "pill" | "bar" | "happy" | "big";
  export const shapeOf = (s: string) => SHAPES[s] ?? SHAPES[OLD[s]] ?? SHAPES.waddle;
  const TOP: Record<Head, number> = { round: 11, box: 12, wide: 16, tv: 12, dome: 13 }; // where the antenna meets the head
  // Light colors get a thin outline so they show on a light surface.
  export const isLight = (c: string) => { const n = parseInt(c.slice(1), 16); return /^#[0-9a-f]{6}$/i.test(c) && 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 200; };
</script>

<script lang="ts">
  import { botState, type BotState } from "../lib/store.svelte.ts";
  import type { Bot } from "../lib/types.ts";
  type Look = Pick<Bot, "name" | "color" | "shape"> & Partial<Pick<Bot, "attention" | "working" | "active">>;
  // `state` overrides the Bot's own (e.g. "" for the small one next to a message). `label` false: decorative.
  let { bot, size = 44, state, label = true }: { bot: Look; size?: number; state?: BotState; label?: boolean } = $props();
  const st = $derived(state ?? ("active" in bot ? botState(bot as Bot) : ""));
  const n = $derived(st === "work" && (bot.active ?? 0) > 1 ? Math.min(bot.active!, 9) : 0); // shortcut: shows 9 above 9 workers
  const look = $derived(shapeOf(bot.shape));
  const top = $derived(TOP[look[0]]);
  const WORD = { "": "", work: "working", wait: "needs you", err: "failed" };
  const aria = $derived(`${bot.name}${WORD[st] ? `, ${WORD[st]}` : ""}${n ? `, ${bot.active} workers` : ""}`);
</script>

<span class="av" data-st={st || "idle"} style:--s="{size}px" role={label ? "img" : undefined} aria-label={label ? aria : undefined} aria-hidden={label ? undefined : "true"}>
  <span class="av-ring"></span>
  <svg viewBox="0 0 48 48" aria-hidden="true" style:--c={bot.color}>
    <circle class="av-glow" cx="24" cy={top - 7} r="6.5" />
    <g stroke={isLight(bot.color) ? "var(--line-strong)" : "none"} stroke-width="1.5">
      <rect x="22.8" y={top - 7} width="2.4" height="8" rx="1.2" fill={bot.color} /><circle class="av-bulb" cx="24" cy={top - 7} r="3.6" />
      {#if look[0] === "round"}<circle cx="24" cy="28" r="17" fill={bot.color} />
      {:else if look[0] === "box"}<rect x="7" y="12" width="34" height="32" rx="11" fill={bot.color} />
      {:else if look[0] === "wide"}<rect x="4" y="16" width="40" height="26" rx="13" fill={bot.color} />
      {:else if look[0] === "tv"}<rect x="8" y="13" width="32" height="30" rx="7" fill={bot.color} /><rect x="4" y="23" width="5" height="10" rx="2.5" fill={bot.color} /><rect x="39" y="23" width="5" height="10" rx="2.5" fill={bot.color} />
      {:else}<path d="M7 44V30a17 17 0 0 1 34 0v14z" fill={bot.color} />{/if}
    </g>
    <rect x="11" y="21" width="26" height="16" rx="8" fill="var(--visor)" />
    <g class="av-eyes">
      {#if look[1] === "dots"}<circle cx="18" cy="29" r="3.2" /><circle cx="30" cy="29" r="3.2" />
      {:else if look[1] === "pill"}<rect x="15" y="25.5" width="5" height="7" rx="2.5" /><rect x="28" y="25.5" width="5" height="7" rx="2.5" />
      {:else if look[1] === "bar"}<rect x="14.5" y="27" width="19" height="4" rx="2" />
      {:else if look[1] === "happy"}<path d="M15 30.5q3-4 6 0M27 30.5q3-4 6 0" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" />
      {:else}<circle cx="18" cy="29" r="4.2" /><circle cx="30" cy="29" r="4.2" />{/if}
    </g>
  </svg>
  {#if st}<span class="av-dot" class:num={n}>{n || (st === "wait" ? "!" : st === "err" ? "×" : "")}</span>{/if}
</span>
