<script lang="ts">
  // What is happening, in one list: what waits for you, who works, what is queued, the routines still to run today, and an update on its way.
  // The same jobs and cards as the rest of the Bridge, always as of now. It only tells: a row opens the place where you can act.
  import { untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import * as api from "../lib/api.ts";
  import { cronWords, otherZone } from "../lib/cron.ts";
  import { hhmm, plural, shortly } from "../lib/format.ts";
  import { focusBack, move } from "../lib/motion.ts";
  import { laterToday } from "../lib/today.ts";
  import { waitNote, type Job, type Now } from "../lib/bridge.ts";
  import type { Bot, UpdateState } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";
  import { BUSY, PHASE } from "./Updates.svelte";

  let { now, all, clock, onanswer }: { /** Live, of the project on show. */ now: Now; /** Every job, to name the one another waits for. */ all: Job[]; clock: number; onanswer: (id: number) => void } = $props();
  const running = $derived([...now.running].sort((a, b) => a.start! - b.start!));
  const ASK = { approval: "Approval", question: "Question", handoff: "Handoff" }, WHEN = { idle: "Only if it is idle", clear: "Only if no question waits for you", check: "Only if a command's output changes" };

  // The routines and the update have no place in the Bridge's own data: read when it opens, then every half minute what may have changed.
  let tried = $state(false), update = $state<UpdateState | null>(null), updateState = $state<"" | "ok" | "off" | "failed">("");
  const later = $derived(store.plans && laterToday(store.bots, store.plans, clock));
  async function read() {
    const past = Date.now() - 5000, due = !store.plans || Object.values(store.plans).flat().some((r) => r.enabled && r.next_run_at && r.next_run_at < past);
    const plans = due || !tried ? store.fetchPlans().then(() => (tried = true)) : null;
    try { update = await api.getUpdate(); updateState = "ok"; } catch (e) { updateState = (e as { status?: number }).status === 503 ? "off" : "failed"; }
    await plans;
  }
  $effect(() => {
    untrack(read);
    const timer = setInterval(() => { if (document.visibilityState === "visible") read(); }, 30_000);
    return () => clearInterval(timer);
  });
  const armed = $derived(update?.armed), moving = $derived(!!update && update.phase !== "armed" && BUSY.includes(update.phase));

  function routines(b: Bot) { move("view", () => { store.openChat(b.id); if (store.panel !== "details") store.openDetails(); store.setTab("activity"); }); }
  let title = $state<HTMLElement>();
  $effect(() => focusBack('.nums [data-k="now"]'));
  $effect(() => { title?.focus({ preventScroll: true }); });
</script>

{#snippet row(bot: Bot | undefined, name: string, more: string, side: string, open: () => void, ask = "")}
  <li><button type="button" class="tl-row1" onclick={open}>
    {#if bot}<Avatar {bot} size={30} state="" label={false} />{:else}<span class="tl-ic"><Icon name="tasks" /></span>{/if}
    <span class="tl-t"><b>{name}</b><span class="tl-s"><span>{bot?.name ?? "Deleted Bot"}</span>{#if ask}<span class="tl-ask">{ask}</span>{/if}{#if more}<span>{more}</span>{/if}</span></span>
    <span class="tl-m num">{side}</span>
  </button></li>
{/snippet}
{#snippet head(id: string, name: string, n?: number)}<h3 id="nw-{id}">{name}{#if n}{" "}<span class="num">{n}</span>{/if}</h3>{/snippet}

<header class="in-head">
  <button type="button" class="btn-icon" aria-label="Close what's happening" onclick={() => store.closeSide()}><Icon name="close" /></button>
  <div><h2 tabindex="-1" bind:this={title}>What's happening now{store.bridgeProject ? `, ${store.projectName(store.bridgeProject) ?? "no project"}` : ""}</h2></div>
</header>
<div class="in-body nw">
  <section aria-labelledby="nw-wait">{@render head("wait", "Waiting for you", now.open.length)}
    <ul role="list">{#each now.open as c (c.id)}{@render row(store.bot(c.bot), c.title, "", "", () => onanswer(c.id), ASK[c.kind])}{:else}<li class="dim">Nothing needs you.</li>{/each}</ul></section>
  <section aria-labelledby="nw-run">{@render head("run", "Working", running.length)}
    <ul role="list">{#each running as j (j.key)}{@render row(store.bot(j.bot), j.title, j.phase ?? "", shortly(Math.max(0, clock - j.start!)), () => (j.task === null ? store.openPeek(j.bot) : store.openTask(j.task)))}{:else}<li class="dim">No Bot is working.</li>{/each}</ul></section>
  <section aria-labelledby="nw-next">{@render head("next", "Up next", now.queued.length)}
    <ul role="list">{#each now.queued as j (j.key)}{@render row(store.bot(j.bot), j.title, waitNote(j, all, clock, store.board?.find((t) => t.id === j.task)?.waitsWhy), "", () => store.openTask(j.task!))}{:else}<li class="dim">The queue is empty.</li>{/each}</ul></section>
  <section aria-labelledby="nw-later">{@render head("later", "Later today", later?.length)}
    {#if store.bridgeProject}<p class="dim">Routines belong to no project: these are all of them.</p>{/if}
    {#if later}<ul role="list">{#each later as { bot, r, at } (r.id)}{@render row(bot, r.name, [r.condition && r.condition !== "always" && WHEN[r.condition], r.once_at != null ? "Once" : !otherZone(r) && cronWords(r.cron)].filter(Boolean).join(" · "), hhmm(at), () => routines(bot))}{:else}<li class="dim">No routine runs before midnight.</li>{/each}</ul>
    {:else if tried}<p class="dim" role="status">The routines couldn't be read. <button type="button" class="link" onclick={read}>Try again</button></p>
    {:else}<div class="skeleton" role="status" aria-label="Loading"></div>{/if}</section>
  {#if updateState === "failed" || updateState === "ok"}
    <section aria-labelledby="nw-up">{@render head("up", "SuperBot update")}
      {#if updateState === "failed"}<p class="dim" role="status">It couldn't be read. <button type="button" class="link" onclick={read}>Try again</button></p>
      {:else if armed || moving}
        {#if moving}<p>{PHASE[update!.phase]}</p>{/if}
        {#if armed}
          <p>{moving ? "Until then an earlier one is ready: it installs as soon as no Bot is working." : PHASE.armed}</p>
          {#if armed.commits}
            <p class="dim">{armed.count ? `It brings ${plural(armed.count, "change")}:` : "It brings no new change."}</p>
            <ul class="up">{#each armed.commits.slice(0, 10) as c (c.sha)}<li>{c.subject}</li>{/each}</ul>
            {#if (armed.count ?? 0) > 10}<p class="dim">And {armed.count! - 10} older ones.</p>{/if}
          {:else}<p class="dim">What it brings couldn't be read.</p>{/if}
        {/if}
        <button type="button" class="btn-ghost all-t" onclick={() => store.openSettings("updates")}>Open Updates<Icon name="right" /></button>
      {:else}<p class="dim">No update is waiting to install.</p>{/if}</section>
  {/if}
</div>

<style>
  .nw { gap: 18px; }
  h3 { margin: 0 0 4px; font-size: var(--t-sm); font-weight: var(--w-semi); color: var(--fg-dim); }
  ul { list-style: none; margin: 0; padding: 0; } p { margin: 4px 0; font-size: var(--t-sm); overflow-wrap: anywhere; }
  li + li { border-top: 1px solid var(--line); } li.dim { font-size: var(--t-sm); }
  .tl-t > b { white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; }
  .up li { padding: 6px 0; font-size: var(--t-sm); overflow-wrap: anywhere; }
</style>
