<script lang="ts">
  // Developer B: "Needs you": every waiting card from every Bot (store.cards, soonest to expire first).
  // Answered here with store.answer, the same path as the chat; the card leaves when the Bot's update drops it.
  import { store, type Card } from "../lib/store.svelte.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";

  type Kind = "all" | "approval" | "question";
  let show = $state<Kind>("all");
  const kind = (c: Card) => (c.approval ? "Approval" : c.handoff ? "Handoff" : "Question");
  const list = $derived(store.cards.filter((c) => show === "all" || (show === "approval") === !!c.approval));
  const approvals = $derived(store.cards.filter((c) => c.approval).length);

  let now = $state(Date.now());
  $effect(() => { if (!store.cards.some((c) => c.expiresAt)) return; const t = setInterval(() => (now = Date.now()), 1000); return () => clearInterval(t); });
  const FULL = 15 * 60_000; // the ring is full at 15 minutes or more
  const left = (c: Card) => Math.max(0, (c.expiresAt ?? 0) - now);
  const mmss = (ms: number) => { const s = Math.ceil(ms / 1000); return s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor(s / 60) % 60} min` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const at = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const first = $derived(store.cards.find((c) => c.expiresAt));
  const sub = $derived(!store.cards.length ? "Nothing waiting" : `${store.cards.length} waiting${first ? ` · first expires in ${Math.max(1, Math.round(left(first) / 60_000))} min` : ""}`);

  const motionOk = () => !document.documentElement.hasAttribute("data-motion-off") && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  function pick(c: Card, k: number) {
    if (store.answering[c.id] != null) return;
    const go = () => store.answer(c.botId, c.id, k);
    if (document.startViewTransition && motionOk()) document.startViewTransition(go);
    else go();
  }
  // A-F answer the focused card. Never a bare key outside a card.
  function key(c: Card, e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const k = "abcdef".indexOf(e.key.toLowerCase());
    if (e.key.length === 1 && k >= 0 && k < c.options.length) { e.preventDefault(); pick(c, k); }
  }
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
      {@const sent = store.answering[c.id]}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <article class="ask" data-state={sent != null ? "done" : "wait"} aria-labelledby="ask-{c.id}" tabindex="0" style:view-transition-name="ask-{c.id}" onkeydown={(e) => key(c, e)}>
        <header class="ask-head">
          {#if b}<Avatar bot={b} size={28} />{/if}
          <span class="ask-from"><button type="button" class="link" onclick={() => store.openChat(c.botId)}><b>{b?.name ?? "A Bot"}</b></button><span>{kind(c) === "Approval" ? "asks to go ahead" : kind(c) === "Handoff" ? "hands over to you" : "asks you"}</span></span>
          <span class="ask-kind" data-kind={kind(c)}>{kind(c)}</span>
          {#if c.expiresAt && sent == null}
            <span class="ask-timer" style:--left={Math.min(1, left(c) / FULL)} title="Expires at {at(c.expiresAt)}"><span class="ring" aria-hidden="true"></span>{mmss(left(c))} left<span class="sr-only">, expires at {at(c.expiresAt)}</span></span>
          {/if}
        </header>
        <p class="ask-q" id="ask-{c.id}">{c.title}</p>
        {#if sent == null}
          <div class="ask-opts" role="group" aria-label="Answer">
            {#each c.options as o, i (i)}
              <button type="button" class="opt" class:primary={c.approval && i === 0} aria-keyshortcuts={"ABCDEF"[i]} onclick={() => pick(c, i)}>{#if i < 6}<kbd>{"ABCDEF"[i]}</kbd>{/if}<span>{o}</span></button>
            {/each}
          </div>
        {:else}
          <p class="ask-result" role="status"><span class="spin" aria-hidden="true"></span><span>Sending <b>{c.options[sent]}</b>…</span></p>
        {/if}
      </article>
    {:else}
      <div class="inbox-empty">
        <span class="inbox-empty-ic" aria-hidden="true"><Icon name="check" /></span>
        <h2>{store.cards.length ? "Nothing of this kind." : "All clear."}</h2>
        <p>Approvals and questions from every Bot land here. Answer them with A, B, C without opening the chat.</p>
      </div>
    {/each}
  </div>
</main>
