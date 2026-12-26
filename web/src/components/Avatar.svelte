<script lang="ts" module>
  // Avatar C "Vivo": a robot with a head, a graphite visor and an antenna. Stored shape names stay the same, so
  // existing Bots keep their look: each is a head and a pair of eyes. Order matters: New Bot shows them in this order.
  import { shapeOf, SHAPES, type Head } from "../lib/botshape.ts";
  import { inkOn } from "../lib/ink.ts";
  export { shapeOf, SHAPES };
  const TOP: Record<Head, number> = { round: 11, box: 12, wide: 16, tv: 12, dome: 13 }; // where the antenna meets the head
  // Light colors get a thin outline so they show on a light surface.
  export const isLight = (c: string) => { const n = parseInt(c.slice(1), 16); return /^#[0-9a-f]{6}$/i.test(c) && 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 200; };
</script>

<script lang="ts">
  import type { Attachment } from "svelte/attachments";
  import { store, botState, type BotState } from "../lib/store.svelte.ts";
  import { deptOf } from "../lib/office.ts";
  import { person, type Pose } from "../lib/officeart.ts";
  import type { Bot } from "../lib/types.ts";
  type Look = Pick<Bot, "name" | "color" | "shape"> & Partial<Pick<Bot, "id" | "look" | "primary" | "attention" | "working" | "active">>;
  // `state` overrides the Bot's own (e.g. "" for the small one next to a message). `label` false: decorative.
  let { bot, size = 44, state: override, label = true }: { bot: Look; size?: number; state?: BotState; label?: boolean } = $props();
  const st = $derived(override ?? ("active" in bot ? botState(bot as Bot) : ""));
  // Live avatars can sleep. Previews and avatars in message history have no live state.
  const live = $derived(override === undefined && "active" in bot);
  let celebrating = $state(false);
  $effect(() => {
    const success = live && bot.id ? store.lastSuccess[bot.id] : undefined;
    const left = success ? 3000 - (Date.now() - success) : 0;
    celebrating = left > 0;
    if (left > 0) { const timer = setTimeout(() => (celebrating = false), left); return () => clearTimeout(timer); }
  });
  // Out of "people" nobody has a mood: no sleep, joy, wide or crossed eyes. The words and the dot still tell the state.
  const moods = $derived(store.cast === "people");
  const happy = $derived(moods && live && celebrating && st === "");
  const idle = $derived(live && st === "" && !happy);
  const sleeping = $derived(moods && idle);
  const n = $derived(st === "work" && (bot.active ?? 0) > 1 ? Math.min(bot.active!, 9) : 0); // shortcut: shows 9 above 9 workers
  const look = $derived(shapeOf(bot.shape));
  const top = $derived(TOP[look[0]]);
  const WORD = { "": "", work: "working", wait: "needs you", err: "failed" };
  const status = $derived(happy ? "completed work" : idle ? "idle" : WORD[st]);
  // The one place that chooses what stands for a Bot: its robot, or its person of the Office. A Bot not made yet (New Bot) has no person: that comes from its id.
  const human = $derived(moods && store.avatars === "people" && !!bot.id);
  const eyes = $derived(happy ? "joy" : sleeping ? "sleep" : st === "wait" || st === "err" ? st : "");
  const eyed = $derived(moods ? st : "");
  const FACE = 28; // the head and shoulders of the sprite, hats included; whole pixels first, then the browser makes it smaller: every pixel looks the same size
  const face = (pose: Pose): Attachment<HTMLCanvasElement> => (c) => {
    const { id, name, color, shape, look, primary } = bot, g = c.getContext("2d")!, k = Math.ceil((size * devicePixelRatio) / FACE);
    c.width = c.height = FACE * k; g.imageSmoothingEnabled = false;
    g.drawImage(person({ id: id!, color, shape, look }, { gear: deptOf({ name, primary: !!primary }), lead: primary, ...pose }), 2, 3, FACE, FACE, 0, 0, c.width, c.height);
  };
  const aria = $derived(`${bot.name}${status ? `, ${status}` : ""}${n ? `, ${bot.active} workers` : ""}`);
</script>

<span class="av" data-st={st || "idle"} style:--s="{size}px" role={label ? "img" : undefined} aria-label={label ? aria : undefined} aria-hidden={label ? undefined : "true"}>
  <span class="av-ring"></span>
  {#if human}<canvas aria-hidden="true" {@attach face({ eyes })}></canvas>
    <!-- At work: the Office's own two frames (typing, eyes left and right) over the still one. The CSS shows them in turn, next to the robot's `scan`. -->
    {#if st === "work"}{#each [0, 1] as beat (beat)}<canvas class="av-busy" aria-hidden="true" {@attach face({ arms: "type", eyes: "scan", beat })}></canvas>{/each}{/if}{/if}
  {#if store.cast === "none"}<span class="av-tile" style:--c={bot.color} style:--ink={inkOn(bot.color)} aria-hidden="true">{[...bot.name][0]}</span>{:else}
  <svg viewBox="0 0 48 48" aria-hidden="true" style:--c={bot.color}>
    {#if !human}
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
      {#if sleeping}<path d="M15 28q3 4 6 0M27 28q3 4 6 0" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />
      {:else if eyed === "err"}<path d="M15 26l6 6m0-6-6 6m12-6 6 6m0-6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
      {:else if eyed === "wait"}<circle cx="18" cy="28" r="4.3" /><circle cx="30" cy="28" r="4.3" />
      {:else if happy}<path d="M15 30.5q3-5 6 0M27 30.5q3-5 6 0" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" />
      {:else if look[1] === "dots" || (!moods && look[1] === "happy")}<circle cx="18" cy="29" r="3.2" /><circle cx="30" cy="29" r="3.2" />
      {:else if look[1] === "pill"}<rect x="15" y="25.5" width="5" height="7" rx="2.5" /><rect x="28" y="25.5" width="5" height="7" rx="2.5" />
      {:else if look[1] === "bar"}<rect x="14.5" y="27" width="19" height="4" rx="2" />
      {:else if look[1] === "happy"}<path d="M15 30.5q3-4 6 0M27 30.5q3-4 6 0" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" />
      {:else}<circle cx="18" cy="29" r="4.2" /><circle cx="30" cy="29" r="4.2" />{/if}
    </g>
    {/if}
    {#if sleeping}
      <g class="av-sleep">
        <text x="31" y="15" font-size="8">z</text>
        <text x="36" y="9" font-size="10">z</text>
        <text x="42" y="4" font-size="12">z</text>
      </g>
    {:else if happy}
      <g class="av-cheer" fill="var(--fg-dim)">
        <path d="M40 1l2 5 5 2-5 2-2 5-2-5-5-2 5-2zM7 5l1 3 3 1-3 1-1 3-1-3-3-1 3-1z" />
      </g>
    {/if}
  </svg>
  {/if}
  {#if st}<span class="av-dot" class:num={n}>{n || (st === "wait" ? "!" : st === "err" ? "×" : "")}</span>{/if}
</span>

<style>
  .av-tile { display: grid; place-items: center; width: 86%; height: 86%; margin: 7%; box-sizing: border-box; border: 1px solid var(--line-strong); border-radius: 28%; background: var(--c); color: var(--ink); font-size: calc(var(--s) * .42); font-weight: var(--w-semi); line-height: 1; }
  .av-sleep {
    fill: var(--av-sleep-ink, var(--fg-dim));
    font-weight: var(--w-bold);
    pointer-events: none;
  }
  @media (prefers-reduced-motion: no-preference) {
    :global(html:not([data-motion-off])) .av-sleep {
      animation: sleep-float 3s ease-in-out infinite;
    }
    :global(html:not([data-motion-off])) .av-cheer { animation: cheer .7s ease-out 3; }
  }
  @keyframes sleep-float {
    0%, 100% { opacity: .8; transform: translateY(0); }
    50% { opacity: 1; transform: translateY(-2px); }
  }
  @keyframes cheer { 0%, 100% { opacity: .7; transform: translateY(0); } 50% { opacity: 1; transform: translateY(-2px); } }
</style>
