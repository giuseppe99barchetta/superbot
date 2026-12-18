<script lang="ts">
  // Developer B: "Needs you": every waiting card from every Bot (store.cards, soonest to expire first).
  // Answered here with store.answer, the same path as the chat; the card leaves when the Bot's update drops it.
  import { store, type Card } from "../lib/store.svelte.ts";
  import QuestionCard from "./QuestionCard.svelte";
  import Icon from "./Icon.svelte";

  type Kind = "all" | "approval" | "question";
  let show = $state<Kind>("all");
  const list = $derived(store.cards.filter((c) => show === "all" || (show === "approval") === !!c.approval));
  const approvals = $derived(store.cards.filter((c) => c.approval).length);

  let now = $state(Date.now());
  $effect(() => { if (!store.cards.some((c) => c.expiresAt)) return; const t = setInterval(() => (now = Date.now()), 1000); return () => clearInterval(t); });
  const left = (c: Card) => Math.max(0, (c.expiresAt ?? 0) - now);
  const first = $derived(store.cards.find((c) => c.expiresAt));
  const sub = $derived(!store.cards.length ? "Nothing waiting" : `${store.cards.length} waiting${first ? ` · first expires in ${Math.max(1, Math.round(left(first) / 60_000))} min` : ""}`);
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
    {#each list as c (c.id)}
      {@const b = store.bot(c.botId)}
      {#if b}<QuestionCard botId={c.botId} id={c.id} q={c} from={{ bot: b, where: c.approval ? "asks to go ahead" : c.handoff ? "hands over to you" : "asks you" }} />{/if}
    {:else}
      <div class="inbox-empty">
        <span class="inbox-empty-ic" aria-hidden="true"><Icon name="check" /></span>
        <h2>{store.cards.length ? "Nothing of this kind." : "All clear."}</h2>
        <p>Approvals and questions from every Bot land here. Answer them with A, B, C without opening the chat.</p>
      </div>
    {/each}
  </div>
</main>
