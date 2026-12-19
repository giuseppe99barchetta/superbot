<script lang="ts">
  // Today: what waits for you (every card from every Bot, answered with store.answer like in the chat), who works now,
  // today's usage against the budgets and plan limits, and today's results. Live from the store; usage is read here.
  import { store, type Card } from "../lib/store.svelte.ts";
  import QuestionCard from "./QuestionCard.svelte";
  import Icon from "./Icon.svelte";
  import Avatar from "./Avatar.svelte";
  import Limits from "./Limits.svelte";
  import { move } from "../lib/motion.ts";
  import * as api from "../lib/api.ts";
  import { money, tokens, duration } from "../lib/format.ts";
  import { midnight, nextMidnight, results, usageSummary, working } from "../lib/today.ts";
  import type { Task, UsageRow } from "../lib/types.ts";

  type Kind = "all" | "approval" | "question";
  let show = $state<Kind>("all");
  const list = $derived(store.cards.filter((c) => show === "all" || (show === "approval") === !!c.approval));
  const approvals = $derived(store.cards.filter((c) => c.approval).length);
  const grouped = $derived.by(() => {
    const groups = new Map<string, Card[]>();
    for (const card of list) {
      const current = groups.get(card.botId);
      if (current) current.push(card);
      else groups.set(card.botId, [card]);
    }
    return [...groups].map(([id, cards]) => ({ id, cards: [...cards].sort((a, b) => Number(!!b.approval) - Number(!!a.approval) || (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity)) }))
      .sort((a, b) => Number(b.cards.some(c => c.approval)) - Number(a.cards.some(c => c.approval)));
  });
  const alerts = $derived(store.bots.filter(b => b.attention === "err" || !store.isRead(b)).sort((a, b) => Number(b.attention === "err") - Number(a.attention === "err")));

  let now = $state(Date.now());
  $effect(() => { const t = setInterval(() => (now = Date.now()), store.cards.some((c) => c.expiresAt) ? 1000 : 30_000); return () => clearInterval(t); });

  let start = $state(midnight());
  const busy = $derived(store.bots.filter((b) => b.working || b.active > 0));
  const running = $derived(working(store.board ?? []));
  const done = $derived(results(store.board ?? [], start));
  const label: Record<string, string> = { done: "Done", failed: "Failed", interrupted: "Interrupted", cancelled: "Cancelled", running: "Running", queued: "Queued" };
  const icon = { done: "check", failed: "close", interrupted: "retry", cancelled: "off", running: "clock", queued: "clock" } as const;
  const title = (t: Task) => t.title || t.text?.split("\n")[0] || `Task #${t.id}`;
  const clock = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const empty = $derived(store.board !== null && !store.cards.length && !busy.length && !running.length && !done.length && !alerts.length);

  // Usage since local midnight. Read again 5 s after a run ends (debounced), at midnight, and on coming back to the page.
  let rows = $state<UsageRow[] | null>(null), usageFailed = $state(false), seq = 0;
  async function loadUsage() {
    const mine = ++seq;
    try { const r = await api.getUsage(start); if (mine === seq) { rows = r; usageFailed = false; } }
    catch { if (mine === seq) usageFailed = true; }
  }
  const usage = $derived(rows && usageSummary(rows));
  const budget = (id: string) => store.bot(id)?.budgetUsd ?? null;
  const signal = $derived(store.bots.map((b) => `${b.id}${b.working}${b.active}`).join() + (store.board?.filter((t) => t.finishedAt).length ?? 0));
  let primed = false;
  $effect(() => { start; loadUsage(); });
  $effect(() => { signal; if (!primed) { primed = true; return; } const t = setTimeout(loadUsage, 5000); return () => clearTimeout(t); });
  $effect(() => { const t = setTimeout(() => { start = midnight(); store.loadBoard(); }, nextMidnight() - Date.now()); return () => clearTimeout(t); });
  const left = (c: Card) => Math.max(0, (c.expiresAt ?? 0) - now);
  const first = $derived(store.cards.find((c) => c.expiresAt));
  const updates = $derived(alerts.length ? ` · ${alerts.length} update${alerts.length === 1 ? "" : "s"}` : "");
  const sub = $derived((!store.cards.length ? "Nothing waiting" : `${store.cards.length} waiting${first ? ` · first expires in ${Math.max(1, Math.round(left(first) / 60_000))} min` : ""}`) + (busy.length ? ` · ${busy.length} working` : "") + updates);
</script>

<svelte:document onvisibilitychange={() => { if (document.visibilityState === "visible") loadUsage(); }} />
<main class="main view" id="main">
  <header class="view-head">
    <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back" /></button>
    <div><h1>Today</h1><p class="view-sub">{sub}</p></div>
    {#if store.cards.length}
      <div class="seg" role="radiogroup" aria-label="Show">
        {#each [["all", "All", store.cards.length], ["approval", "Approvals", approvals], ["question", "Questions", store.cards.length - approvals]] as [k, label, n] (k)}
          <button type="button" role="radio" aria-checked={show === k} onclick={() => (show = k as Kind)}>{label} <span class="num">{n}</span></button>
        {/each}
      </div>
    {/if}
  </header>
  <div class="view-body">
  {#if empty}
    <div class="inbox-empty">
      <span class="inbox-empty-ic" aria-hidden="true"><Icon name="check" /></span>
      <h2>Quiet day so far.</h2>
      <p>Approvals, running work, and today's results show up here.</p>
      {#if store.primary}<button type="button" class="btn" onclick={() => move("view", () => store.openChat(store.primary!.id))}><Icon name="right" /><span>Open chat</span></button>{/if}
    </div>
  {:else}
  <div class="today">
   <div class="today-grid">
    <div class="today-col">
    <section class="notification-group" aria-labelledby="t-needs">
      <h2 id="t-needs">Needs you <span>{store.cards.length ? `${store.cards.length} waiting` : ""}</span></h2>
      {#each grouped as group (group.id)}
        {@const b = store.bot(group.id)}
        {#if b}
          <h3 class="from"><Avatar bot={b} size={24} /> {b.name} <span>{group.cards.length}</span></h3>
          {#each group.cards as c (c.id)}
            <QuestionCard botId={c.botId} id={c.id} q={c} from={{ bot: b, where: c.approval ? "asks to go ahead" : c.handoff ? "hands over to you" : "asks you" }} />
          {/each}
        {/if}
      {:else}
        <p class="quiet">{store.cards.length ? "Nothing of this kind." : "Nothing waiting."}</p>
      {/each}
    </section>

    <section class="notification-group" aria-labelledby="t-work">
      <h2 id="t-work">Working now <span>{busy.length + running.length || ""}</span></h2>
      {#each busy as b (b.id)}
        <button type="button" class="notification" onclick={() => move("view", () => store.openChat(b.id))}>
          <Avatar bot={b} size={36} />
          <span class="notification-main"><b>{b.name}</b><span>{b.status || "Working"}{b.active > 1 ? ` · ${b.active} running` : ""}</span></span><Icon name="right" />
        </button>
      {/each}
      {#each running as t (t.id)}
        <button type="button" class="notification" onclick={() => move("view", () => store.openTask(t.id))}>
          <span class="state" aria-hidden="true"><Icon name={icon[t.status as "running"]} /></span>
          <span class="notification-main"><b>{title(t)}</b><span>{t.botName ?? "Bot"} · {label[t.status]}{t.startedAt ? ` · ${duration(now - t.startedAt)}` : ""}</span></span><Icon name="right" />
        </button>
      {:else}
        {#if !busy.length}<p class="quiet">Nobody is working.</p>{/if}
      {/each}
    </section>
    </div>

    <div class="today-col">
    <section class="notification-group" aria-labelledby="t-use">
      <h2 id="t-use">Usage today</h2>
      {#if usage}
        <p class="total"><b class="num">{tokens(usage.tokens)}</b> tokens · <b class="num">{usage.cost == null ? "—" : money(usage.cost)}</b></p>
        <ul class="plain">
          {#each usage.top as e (e.id)}
            {@const cap = budget(e.id)}
            <li><span class="row"><span>{e.name}</span><span class="num">{tokens(e.tokens)} · {e.cost == null ? "—" : money(e.cost)}</span></span>
              {#if cap && e.cost != null}
                {@const pct = Math.round((e.cost / cap) * 100)}
                <span class="bar" role="img" aria-label="{pct}% of the {money(cap)} daily budget"><i style:width="{Math.min(100, pct)}%" data-over={pct >= 100}></i></span>
                <span class="hint num">{pct}% of {money(cap)} budget{pct >= 100 ? " · over" : ""}</span>
              {/if}
            </li>
          {/each}
          {#if usage.others}<li><span class="row"><span>{usage.others.count} other Bots</span><span class="num">{tokens(usage.others.tokens)} · {usage.others.cost == null ? "—" : money(usage.others.cost)}</span></span></li>{/if}
        </ul>
        {#if !usage.top.length}<p class="quiet">No usage yet today.</p>{/if}
        <p class="hint">API-equivalent cost; a subscription is not billed this way.</p>
      {:else if usageFailed}
        <p class="quiet" role="status">Usage unavailable. <button type="button" class="btn-ghost sm" onclick={loadUsage}><Icon name="retry" /> Retry</button></p>
      {:else}
        <div class="skeleton" style="height:96px;margin:0;max-width:none" aria-hidden="true"></div>
      {/if}
      <Limits />
    </section>

    <section class="notification-group" aria-labelledby="t-res">
      <h2 id="t-res">Results <span>{done.length || ""}</span></h2>
      {#if store.board === null}
        {#if store.boardFailed}<p class="quiet" role="status">Couldn't load tasks. <button type="button" class="btn-ghost sm" onclick={() => store.loadBoard()}><Icon name="retry" /> Retry</button></p>
        {:else}<div class="skeleton" style="height:96px;margin:0;max-width:none" aria-hidden="true"></div>{/if}
      {:else}
        {#each done.slice(0, 10) as t (t.id)}
          <button type="button" class="notification" onclick={() => move("view", () => store.openTask(t.id))}>
            <span class="state" data-s={t.status} aria-hidden="true"><Icon name={icon[t.status as "done"]} /></span>
            <span class="notification-main"><b>{title(t)}</b><span>{t.botName ?? "Bot"} · <span class="st" data-s={t.status}>{label[t.status]}</span> · {clock(t.finishedAt!)}{t.status === "failed" && t.error ? ` · ${t.error.split("\n")[0]}` : ""}</span></span><Icon name="right" />
          </button>
        {:else}
          <p class="quiet">No results yet today.</p>
        {/each}
        {#if done.length > 10}<button type="button" class="btn-ghost" onclick={() => move("view", () => store.go("tasks"))}>See all in Tasks <Icon name="right" /></button>{/if}
      {/if}
    </section>

    {#if alerts.length}
      <section class="notification-group" aria-labelledby="t-upd">
        <h2 id="t-upd">Updates <span>{alerts.length}</span></h2>
        {#each alerts as b (b.id)}
          <button class="notification" onclick={() => move("view", () => store.openChat(b.id))}>
            <Avatar bot={b} size={36} />
            <span class="notification-main"><b>{b.name}</b><span>{b.attention === "err" ? "Last answer failed" : b.preview || "New message"}</span></span>
            <span class="priority" data-error={b.attention === "err"}>{b.attention === "err" ? "High" : "Unread"}</span><Icon name="right" />
          </button>
        {/each}
      </section>
    {/if}
    </div>
   </div>
  </div>
  {/if}
  </div>
</main>

<style>
  .notification-group { display: grid; gap: 12px; }
  .notification-group h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: var(--t-md); }
  .notification-group h2 span { color: var(--fg-dim); font-size: var(--t-sm); font-weight: var(--w-reg); margin-left: auto; }
  .notification { display: flex; align-items: center; gap: 12px; text-align: left; padding: 12px; background: var(--bg-raised); border: 1px solid var(--line); border-radius: var(--r-md); }
  .notification-main { flex: 1; min-width: 0; display: grid; gap: 3px; }
  .notification-main span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--fg-dim); font-size: var(--t-sm); }
  .priority { font-size: var(--t-xs); background: var(--bg-sunken); padding: 4px 8px; border-radius: var(--r-pill); }
  .notification { min-height: 44px; width: 100%; }
  .today { container-type: inline-size; max-width: 720px; margin-inline: auto; }
  .today-grid, .today-col { display: grid; gap: 20px; align-content: start; }
  @container (min-width: 900px) { .today-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 28px; align-items: start; } }
  .today:has(.today-grid) { max-width: 1120px; }
  .from { display: flex; align-items: center; gap: 8px; margin: 4px 0 0; font-size: var(--t-sm); font-weight: var(--w-med); color: var(--fg-dim); }
  .from span { margin-left: auto; }
  .quiet { margin: 0; color: var(--fg-dim); font-size: var(--t-sm); }
  .hint { margin: 0; color: var(--fg-dim); font-size: var(--t-xs); }
  .total { margin: 0; font-size: var(--t-md); }
  .num { font-variant-numeric: tabular-nums; }
  .plain { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
  .plain li { display: grid; gap: 4px; }
  .row { display: flex; justify-content: space-between; gap: 12px; font-size: var(--t-sm); }
  .row > :first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar { display: block; height: 6px; border-radius: var(--r-pill); background: var(--bg-sunken); overflow: hidden; }
  .bar i { display: block; height: 100%; background: var(--signal); }
  .bar i[data-over="true"] { background: var(--fail); }
  .state { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; background: var(--bg-sunken); flex: none; }
  .state[data-s="failed"], .st[data-s="failed"] { color: var(--fail-ink); }
  .state[data-s="failed"] { background: var(--fail-soft); }
  .priority[data-error="true"] { color: var(--fail-ink); background: var(--fail-soft); }
</style>
