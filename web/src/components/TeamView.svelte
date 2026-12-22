<script lang="ts">
  // The Bridge as a list: the same facts as the map in one card per Bot. Looking back, the cards only tell.
  import { store, activity } from "../lib/store.svelte.ts";
  import type { Bot } from "../lib/types.ts";
  import type { Now } from "../lib/bridge.ts";
  import { move } from "../lib/motion.ts";
  import { duration } from "../lib/format.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";

  let { bots, now, clock }: { bots: Bot[]; now: Now; clock: number } = $props();
  const past = $derived(now.t !== null);
  const count = (...st: string[]) => bots.filter((b) => st.includes(now.bots[b.id].st)).length;
  let version = $state(Date.now());
  let live = $state<Record<string, boolean>>({});
  $effect(() => {
    const timer = setInterval(() => { if (!document.hidden) version = Date.now(); }, 15000);
    return () => clearInterval(timer);
  });
  const statuses = { work: "Working", wait: "Needs you", err: "Failed", "": "Idle" };
  function chat(bot: Bot) { move("view", () => store.openChat(bot.id)); }
  function screen(bot: Bot) { move("view", () => { store.openChat(bot.id); store.openScreen(); }); }
</script>

<dl class="stats">
  <div><dt>Working</dt><dd class="num">{count("work")}</dd></div>
  <div class="attention-stat"><dt>Needs attention</dt><dd class="num">{count("wait", "err")}</dd></div>
  <div><dt>Idle</dt><dd class="num">{count("")}</dd></div>
</dl>
<div class="team-grid">
  {#each bots as bot (bot.id)}
    {@const s = now.bots[bot.id]}
    {@const state = s.st}
    {@const running = s.jobs.filter((j) => j.task !== null)}
    {@const queued = s.queued.length}
    <article class="team-card">
      <div class="team-head">
        <Avatar {bot} size={48} state={past ? state : undefined} />
        <div class="team-name"><h2>{bot.name}</h2><span data-state={state}>{statuses[state]}{!past && bot.active > 1 ? ` · ${bot.active} runs` : ""}</span></div>
        <button class="btn-icon favorite" aria-label="Favorite {bot.name}" aria-pressed={store.favorites.includes(bot.id)} onclick={() => store.toggleFavorite(bot.id)}><Icon name="star" /></button>
      </div>
      {#if !past}<button class="preview" class:live={live[bot.id]} onclick={() => screen(bot)}>
        <img src="/api/bots/{encodeURIComponent(bot.id)}/screen/preview?v={version}" alt="" loading="lazy"
          onload={() => (live[bot.id] = true)} onerror={() => (live[bot.id] = false)} />
        {#if !live[bot.id]}
          <span class="screen-empty">{bot.active ? "Preview unavailable" : "No live screen"}</span>
        {/if}
        <span class="watch"><Icon name="monitor" /> Watch<span class="sr-only"> {bot.name}'s computer</span></span>
      </button>{/if}
      <div class="team-activity">
        {#if state === "wait"}<p>{s.ask?.title ?? "Waiting for your input"}</p>
        {:else if state === "err"}<p>{s.last?.st === "fail" ? s.last.error || s.last.title : "Last answer failed"}</p>
        {:else if running.length}<p>{running[0].title}{!past && running[0].phase ? ` · ${running[0].phase}` : ""}</p>
        {:else if past}<p>{s.jobs.length ? "In its chat" : s.last ? `Last: ${s.last.title}` : "Nothing yet"}</p>
        {:else}<p>{activity(bot) || bot.preview || "Ready for work"}</p>{/if}
      </div>
      <!-- one fixed line, always present: card height never depends on how many runs are active -->
      {#if running.length}
        <button class="btn-ghost sm task-link" title={running.map((j) => `#${j.task} ${j.title}`).join("\n")} onclick={() => store.openTask(running[0].task!)}>{running.length > 1 ? `${running.length} runs · ` : ""}#{running[0].task} · {(!past && running[0].phase) || `Running, ${duration(clock - running[0].start!).replace(/ \d+s$/, "")}`}{queued ? ` · ${queued} queued` : ""}</button>
      {:else}<span class="task-link none">{queued ? `${queued} queued` : "No active runs"}</span>{/if}
      <div class="team-actions">
        <button class="btn" onclick={() => chat(bot)}>{state === "wait" ? "Answer" : "Open chat"} <Icon name="right" /></button>
      </div>
    </article>
  {:else}
    <p>No visible Bots. Create a Bot to get started.</p>
  {/each}
</div>

<style>
  .team-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 265px), 1fr)); gap: 16px; }
  .team-card { min-width: 0; display: grid; align-content: space-between; grid-template-columns: minmax(0, 1fr); gap: 14px; padding: 16px; background: var(--bg-raised); border: 1px solid var(--line); border-radius: var(--r-lg); }
  .team-head { display: flex; align-items: center; gap: 12px; }
  .team-name { flex: 1; min-width: 0; }
  h2 { font-size: var(--t-lg); margin: 0; overflow-wrap: anywhere; }
  .team-name span { color: var(--fg-dim); font-size: var(--t-sm); }
  .team-name [data-state="wait"] { color: var(--attn-ink); }
  .team-name [data-state="err"] { color: var(--fail-ink); }
  .favorite[aria-pressed="true"] :global(svg) { fill: currentColor; }
  .preview { position: relative; display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; height: 44px; padding: 8px 8px 8px 12px; border-radius: var(--r-md); background: var(--bg-sunken); overflow: hidden; border: 1px solid var(--line); }
  .preview img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; visibility: hidden; }
  .live img { visibility: visible; }
  .screen-empty { text-align: left; overflow-wrap: anywhere; color: var(--fg-dim); font-size: var(--t-sm); }
  .live .watch { position: absolute; bottom: 8px; right: 8px; }
  .watch { display: flex; align-items: center; gap: 5px; background: var(--bg-raised); color: var(--fg); border-radius: var(--r-pill); padding: 5px 10px; font-size: var(--t-xs); box-shadow: var(--edge); }
  .watch :global(svg) { width: 14px; height: 14px; }
  .team-activity { height: 3em; }
  .stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .attention-stat dd { color: var(--attn-ink); }
  @media (max-width: 720px) { .stats > div { padding: 10px 12px; } .stats > div:nth-child(3) { border-left: 1px solid var(--line); border-top: 0; } }
  .team-activity p { margin: 0; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .team-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .task-link { display: block; height: 28px; line-height: 28px; padding-block: 0; min-width: 0; max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; text-align: left; font-size: var(--t-sm); }
  .task-link.none { color: var(--fg-dim); padding-inline: 12px; }
</style>
