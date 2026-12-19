<script lang="ts">
  import { store, botState, activity } from "../lib/store.svelte.ts";
  import type { Bot } from "../lib/types.ts";
  import { move } from "../lib/motion.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";

  const bots = $derived(store.bots.filter(b => !b.hidden));
  const working = $derived(bots.filter(b => botState(b) === "work").length);
  const attention = $derived(bots.filter(b => ["wait", "err"].includes(botState(b))).length);
  const idle = $derived(bots.length - working - attention);
  let version = $state(Date.now());
  let missing = $state<Record<string, number>>({});
  $effect(() => {
    const timer = setInterval(() => { if (!document.hidden) version = Date.now(); }, 15000);
    return () => clearInterval(timer);
  });
  const statuses = { work: "Working", wait: "Needs you", err: "Failed", "": "Idle" };
  function chat(bot: Bot) { move("view", () => store.openChat(bot.id)); }
  function screen(bot: Bot) { move("view", () => { store.openChat(bot.id); store.openScreen(); }); }
</script>

<main class="main view" id="main">
  <header class="view-head">
    <button class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back" /></button>
    <div><h1>Team</h1><p class="view-sub">Mission Control · {bots.length} Bots · {store.running} active runs</p></div>
    <button class="btn" onclick={() => store.workspace("Activity")}><Icon name="clock" /> Live activity</button>
    <button class="btn" onclick={() => (store.newBotOpen = true)}><Icon name="plus" /> New Bot</button>
  </header>
  <div class="view-body">
    <dl class="stats">
      <div><dt>Working</dt><dd class="num">{working}</dd></div>
      <div class="attention-stat"><dt>Needs attention</dt><dd class="num">{attention}</dd></div>
      <div><dt>Idle</dt><dd class="num">{idle}</dd></div>
    </dl>
    <div class="team-grid">
      {#each bots as bot (bot.id)}
        {@const state = botState(bot)}
        {@const running = (store.board ?? []).filter(t => t.bot === bot.id && t.status === "running")}
        {@const queued = (store.board ?? []).filter(t => t.bot === bot.id && t.status === "queued").length}
        <article class="team-card">
          <div class="team-head">
            <Avatar {bot} size={48} />
            <div class="team-name"><h2>{bot.name}</h2><span data-state={state}>{statuses[state]}{bot.active > 1 ? ` · ${bot.active} runs` : ""}</span></div>
            <button class="btn-icon favorite" aria-label="Favorite {bot.name}" aria-pressed={store.favorites.includes(bot.id)} onclick={() => store.toggleFavorite(bot.id)}><Icon name="star" /></button>
          </div>
          <button class="preview" aria-label="Watch {bot.name}'s computer" onclick={() => screen(bot)}>
            {#key version}
              {#if missing[bot.id] !== version}
                <img src="/api/bots/{encodeURIComponent(bot.id)}/screen/preview?v={version}" alt="" loading="lazy" onerror={() => (missing[bot.id] = version)} />
              {:else}
                <span class="screen-empty"><Icon name="monitor" />{bot.active ? "Preview unavailable" : "No live screen"}</span>
              {/if}
            {/key}
            <span class="watch"><Icon name="monitor" /> Watch</span>
          </button>
          <div class="team-activity">
            {#if state === "wait"}<p>{bot.pending[0]?.title ?? "Waiting for your input"}</p>
            {:else if state === "err"}<p>Last answer failed</p>
            {:else if running.length}<p>{running[0].title || running[0].text || "Running task"}{running[0].phase ? ` · ${running[0].phase}` : ""}</p>
            {:else}<p>{activity(bot) || bot.preview || "Ready for work"}</p>{/if}
            {#if queued}<small>{queued} queued</small>{/if}
          </div>
          <div class="team-actions">
            {#each running as task (task.id)}
              <button class="btn-ghost sm" onclick={() => store.openTask(task.id)}>#{task.id} · {task.phase || "Running"}</button>
            {/each}
            <button class="btn" onclick={() => chat(bot)}>Open chat <Icon name="right" /></button>
            {#if state === "wait"}<button class="btn-ghost" onclick={() => move("view", () => store.go("inbox"))}>Needs you</button>{/if}
          </div>
        </article>
      {:else}
        <p>No visible Bots. Create a Bot to get started.</p>
      {/each}
    </div>
  </div>
</main>

<style>
  .team-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 265px), 1fr)); gap: 16px; }
  .view-head > div { margin-right: auto; }
  .team-card { min-width: 0; display: grid; gap: 14px; padding: 16px; background: var(--bg-raised); border: 1px solid var(--line); border-radius: var(--r-lg); }
  .team-head { display: flex; align-items: center; gap: 12px; }
  .team-name { flex: 1; min-width: 0; }
  h2 { font-size: var(--t-lg); margin: 0; overflow-wrap: anywhere; }
  .team-name span, small { color: var(--fg-dim); font-size: var(--t-sm); }
  .team-name [data-state="wait"] { color: var(--attn-ink); }
  .team-name [data-state="err"] { color: var(--fail-ink); }
  .favorite[aria-pressed="true"] :global(svg) { fill: currentColor; }
  .preview { position: relative; display: grid; place-items: center; aspect-ratio: 16/9; border-radius: var(--r-md); background: var(--bg-sunken); overflow: hidden; border: 1px solid var(--line); }
  .preview img { width: 100%; height: 100%; object-fit: contain; }
  .screen-empty { display: grid; justify-items: center; gap: 8px; color: var(--fg-dim); font-size: var(--t-sm); }
  .screen-empty :global(svg) { width: 30px; height: 30px; }
  .watch { position: absolute; bottom: 8px; right: 8px; display: flex; align-items: center; gap: 5px; background: var(--bg-raised); color: var(--fg); border-radius: var(--r-pill); padding: 5px 10px; font-size: var(--t-xs); box-shadow: var(--edge); }
  .watch :global(svg) { width: 14px; height: 14px; }
  .team-activity { min-height: 48px; }
  .stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .attention-stat dd { color: var(--attn-ink); }
  @media (max-width: 720px) { .stats > div { padding: 10px 12px; } .stats > div:nth-child(3) { border-left: 1px solid var(--line); border-top: 0; } }
  .team-activity p { margin: 0; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .team-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
</style>
