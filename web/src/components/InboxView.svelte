<script lang="ts">
  // Developer B: "Needs you": every waiting card from every Bot (store.cards, soonest to expire first).
  // Answered here with store.answer, the same path as the chat; the card leaves when the Bot's update drops it.
  import { store, type Card } from "../lib/store.svelte.ts";
  import QuestionCard from "./QuestionCard.svelte";
  import Icon from "./Icon.svelte";
  import Avatar from "./Avatar.svelte";
  import { move } from "../lib/motion.ts";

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
  $effect(() => { if (!store.cards.some((c) => c.expiresAt)) return; const t = setInterval(() => (now = Date.now()), 1000); return () => clearInterval(t); });
  const left = (c: Card) => Math.max(0, (c.expiresAt ?? 0) - now);
  const first = $derived(store.cards.find((c) => c.expiresAt));
  const updates = $derived(alerts.length ? ` · ${alerts.length} update${alerts.length === 1 ? "" : "s"}` : "");
  const sub = $derived((!store.cards.length ? "Nothing waiting" : `${store.cards.length} waiting${first ? ` · first expires in ${Math.max(1, Math.round(left(first) / 60_000))} min` : ""}`) + updates);
</script>

<main class="main view" id="main">
  <header class="view-head">
    <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back" /></button>
    <div><h1>Needs you</h1><p class="view-sub">{sub}</p></div>
    {#if store.cards.length}
      <div class="seg" role="radiogroup" aria-label="Show">
        {#each [["all", "All", store.cards.length], ["approval", "Approvals", approvals], ["question", "Questions", store.cards.length - approvals]] as [k, label, n] (k)}
          <button type="button" role="radio" aria-checked={show === k} onclick={() => (show = k as Kind)}>{label} <span class="num">{n}</span></button>
        {/each}
      </div>
    {/if}
  </header>
  <div class="view-body inbox-list">
    {#each grouped as group (group.id)}
      {@const b = store.bot(group.id)}
      {#if b}
        <section class="notification-group">
          <h2><Avatar bot={b} size={28} /> {b.name} <span>{group.cards.length} waiting</span></h2>
          {#each group.cards as c (c.id)}
            <QuestionCard botId={c.botId} id={c.id} q={c} from={{ bot: b, where: c.approval ? "asks to go ahead" : c.handoff ? "hands over to you" : "asks you" }} />
          {/each}
        </section>
      {/if}
    {:else}
      {#if show !== "all" || !alerts.length}
      <div class="inbox-empty">
        <span class="inbox-empty-ic" aria-hidden="true"><Icon name="check" /></span>
        <h2>{store.cards.length ? "Nothing of this kind." : "All clear."}</h2>
        <p>Approvals and questions from every Bot land here. Answer them with A, B, C without opening the chat.</p>
      </div>
      {/if}
    {/each}
    {#if alerts.length && show === "all"}
      <section class="notification-group">
        <h2>Updates <span>{alerts.length}</span></h2>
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
</main>

<style>
  .notification-group { display: grid; gap: 12px; }
  .notification-group h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: var(--t-md); }
  .notification-group h2 span { color: var(--fg-dim); font-size: var(--t-sm); font-weight: var(--w-reg); margin-left: auto; }
  .notification { display: flex; align-items: center; gap: 12px; text-align: left; padding: 12px; background: var(--bg-raised); border: 1px solid var(--line); border-radius: var(--r-md); }
  .notification-main { flex: 1; min-width: 0; display: grid; gap: 3px; }
  .notification-main span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--fg-dim); font-size: var(--t-sm); }
  .priority { font-size: var(--t-xs); background: var(--bg-sunken); padding: 4px 8px; border-radius: var(--r-pill); }
  .priority[data-error="true"] { color: var(--fail-ink); background: var(--fail-soft); }
</style>
