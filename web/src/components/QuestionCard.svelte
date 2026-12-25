<script lang="ts">
  // Developer A: a question, an approval, a handoff or a request for a secret from a Bot. In its chat, and (with `pile`) on the Bridge and in the Office.
  // The answer goes through store.answer: shown at once, put back with a toast if it couldn't be sent, never sent twice.
  import { tick, untrack } from "svelte";
  import type { Snippet } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { dayTime, hhmm } from "../lib/format.ts";
  import { calm, move } from "../lib/motion.ts";
  import { askApprove, WORK } from "../lib/confirm.svelte.ts";
  import { changed } from "../lib/changes.ts";
  import type { Bot, Question } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";
  import WorkNote from "./WorkNote.svelte";
  import SeeChanges from "./SeeChanges.svelte";

  let { botId, id, q, at, from, fresh = false, closed = false, pile }: { botId: string; id: number; q: Question; at?: number; from?: { bot: Bot; where: string }; fresh?: boolean; closed?: boolean;
    /** Where cards come and go under the finger: `off` turns the answers off (not Later); `ready` is false right after the card came up; `send` posts instead of store.answer. `later` and `facts`: only in the pile. */
    pile?: { off: boolean; ready: () => boolean; later?: () => void; send: (k: number) => void; dismiss: () => void; facts?: Snippet } } = $props();

  const sent = $derived(store.answering[id]);
  const picked = $derived(q.picked ?? sent ?? null);
  const phase = $derived(q.expired ? "expired" : picked != null ? "done" : closed ? "closed" : "wait");
  const dropped = $derived(!!q.expired && !q.approval && q.options[0] === "Dismissed");
  const kind = $derived(q.approval ? "Approval" : q.secret ? "Secret" : q.handoff ? "Handoff" : "Question");
  const KEYS = "ABCDEF";

  // The work of its request, to look at before the answer. Which of it the approval is about, nobody knows: the card doesn't say it does.
  const thread = $derived(q.approval && phase === "wait" && store.password ? store.cards.find((c) => c.id === id)?.thread : undefined);
  const work = $derived(thread ? changed(store.board ?? [], (t) => t.thread === thread) : []);
  $effect(() => { void store.syncedAt; if (thread && store.view === "chat") untrack(() => store.loadBoard()); }); // also after a lost connection; the other views read it themselves

  // Expiry ring: what is left of the time between the card and its deadline.
  let now = $state(Date.now());
  $effect(() => {
    if (phase !== "wait" || !q.expiresAt) return;
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });
  // An approval for the whole request, once given: until when, and the card says so when that passes.
  const grant = $derived(phase === "done" && q.until ? { until: q.until, state: q.revokedAt ? "withdrawn" : q.until > now ? "live" : "over" } : null);
  $effect(() => {
    if (grant?.state !== "live") return;
    const t = setTimeout(() => (now = Date.now()), grant.until - Date.now() + 100);
    return () => clearTimeout(t);
  });
  let withdrawing = $state(false);
  const offline = $derived(!store.online || store.stale);
  async function withdraw() {
    const inside = card?.contains(document.activeElement);
    withdrawing = true;
    await store.withdraw(id);
    withdrawing = false;
    if (inside) card?.focus({ preventScroll: true }); // the button was off, and goes away with the live update
  }
  const moment = (ms: number) => (new Date(ms).toDateString() === new Date().toDateString() ? `at ${hhmm(ms)}` : dayTime(ms));
  const left = $derived(q.expiresAt ? Math.max(0, q.expiresAt - now) : 0);
  // Without the card's time (in its chat) the ring is full at 15 minutes or more.
  const share = $derived(q.expiresAt ? Math.min(1, left / (at ? Math.max(1, q.expiresAt - at) : 15 * 60_000)) : 1);
  const clock = (ms: number) => { const s = Math.ceil(ms / 1000); return s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor(s / 60) % 60} min` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

  // True from the tap to the answer (also while the confirm dialog is open): no second tap, no second request.
  let busy = $state(false);
  let card = $state<HTMLElement>();
  /** Runs `f` once at a time; a focus that was in the card stays there: the buttons go away with the answer. */
  async function once(f: () => unknown) {
    if (phase !== "wait" || busy) return;
    const inside = card?.contains(document.activeElement);
    busy = true;
    try { await f(); } finally {
      busy = false;
      await tick();
      if (inside && (!document.activeElement || document.activeElement === document.body)) card?.focus({ preventScroll: true });
    }
  }
  const ready = () => !store.leftChanges.on && (pile?.ready() ?? true);
  export const pick = (k: number) => once(async () => {
    if (pile?.off || !ready()) return;
    if (q.secret && k === 0) { store.wantSecret = { name: q.secret, bot: botId }; return; } // saving it answers the card
    // Approve (option 0) always asks first; Deny never does.
    if (q.approval && k === 0) {
      const inside = card?.contains(document.activeElement);
      if (!(await askApprove(store.bot(botId)?.name ?? "the Bot", q))) return;
      if (inside) card?.focus({ preventScroll: true }); // the button was off meanwhile, so the dialog couldn't give the focus back
    }
    if (phase !== "wait") return; // expired or answered elsewhere while the dialog was open
    if (pile) return pile.send(k);
    await send(k);
  });
  const dismiss = () => once(() => (pile?.off || !ready() ? undefined : pile ? pile.dismiss() : store.dismissCard(botId, id)));
  async function send(k: number) {
    // The card settles in place with a view transition where movement is allowed; elsewhere it just changes.
    if (!calm()) await document.startViewTransition(async () => { store.answer(botId, id, k); await tick(); }).updateCallbackDone;
    else store.answer(botId, id, k);
  }
  // A to F pick an option while the focus is inside the card (never a bare key elsewhere).
  function keydown(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.repeat || phase !== "wait") return; // a key held down answers one card, not the next ones too
    if (pile?.later && e.key.toLowerCase() === "l") { e.preventDefault(); if (ready()) pile.later(); return; }
    const k = KEYS.indexOf(e.key.toUpperCase());
    if (e.key.length === 1 && k >= 0 && k < q.options.length) { e.preventDefault(); pick(k); }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
<article class="ask" class:fresh data-state={phase} aria-labelledby="ask-{id}" tabindex={from ? 0 : -1} bind:this={card} style:view-transition-name={pile ? undefined : `ask-${id}`} onkeydown={keydown}>
  <header class="ask-head">
    {#if from}<Avatar bot={from.bot} size={28} state={phase === "wait" ? "wait" : ""} /><span class="ask-from"><button type="button" class="link" onclick={() => move("view", () => store.openChat(botId))}><b>{from.bot.name}</b></button><span>{from.where}</span></span>{/if}
    <span class="ask-kind" data-kind={kind}>{kind}</span>
    {#if phase === "wait" && q.expiresAt}
      <span class="ask-timer" style:--left={share} title="Expires at {hhmm(q.expiresAt)}"><span class="ring" aria-hidden="true"></span><span aria-hidden="true">{clock(left)} left</span><span class="sr-only">{clock(left)} left, expires at {hhmm(q.expiresAt)}</span></span>
    {/if}
  </header>
  <p class="ask-q" id="ask-{id}">{q.title}</p>
  {#if q.work && phase === "wait"}<WorkNote text={WORK} />{/if}
  {@render pile?.facts?.()}
  {#if work.length}
    <section class="ask-work" aria-labelledby="ask-{id}-w"><h3 id="ask-{id}-w">Work in this request</h3>
      {#each work.slice(0, 3) as t (t.dir)}<SeeChanges {t} {ready} />{/each}
      {#if work.length > 3}<button type="button" class="link" onclick={() => ready() && move("view", () => store.openThread(thread!))}>and {work.length - 3} more</button>{/if}
    </section>
  {/if}
  {#if phase === "wait"}
    {#if q.handoff && !q.secret}<div class="row-btns"><button type="button" class="btn" onclick={() => { if (store.activeId !== botId || store.view !== "chat") store.openChat(botId); store.openScreen(); }}><Icon name="monitor" /><span>Open screen</span></button></div>{/if}
    <div class="ask-opts" role="group" aria-label="Answer" aria-busy={busy}>
      {#each q.options as o, k (k)}
        <button type="button" class="opt" class:primary={(q.approval || q.secret) && k === 0} aria-haspopup={q.secret && k === 0 ? "dialog" : undefined} aria-keyshortcuts={KEYS[k]} disabled={busy || pile?.off} onclick={() => pick(k)}><kbd aria-hidden="true">{KEYS[k]}</kbd><span>{q.secret && k === 0 ? `Enter ${q.secret}` : o}</span></button>
      {/each}
      {#if pile?.later}<button type="button" class="btn-ghost later" disabled={busy} aria-keyshortcuts="L" title="To the back of the pile, on this device; it still expires" onclick={() => ready() && pile.later?.()}><span>Later</span><kbd aria-hidden="true">L</kbd></button>{/if}
      {#if !q.approval}<button type="button" class="btn-ghost" disabled={busy || pile?.off} title="No longer needed: close it without an answer" onclick={dismiss}><Icon name="close" /><span>Dismiss</span></button>{/if}
    </div>
  {:else if grant}
    {#if grant.state === "live"}
      <p class="ask-result"><Icon name="check" /><span><b>Approved for the whole request</b> until {dayTime(grant.until)}</span></p>
      {#if store.password}<button type="button" class="btn-ghost" disabled={withdrawing || offline} title={offline ? "Offline: you can withdraw it when the connection is back" : "No Bot on this request can count on it any more"} onclick={withdraw}>Withdraw</button>{/if}
    {:else if grant.state === "withdrawn"}
      <p class="ask-result"><Icon name="close" /><span>Withdrawn {moment(q.revokedAt!)}. Steps already under way aren’t stopped.</span></p>
    {:else}
      <p class="ask-result"><Icon name="clock" /><span>Approval ran out {dayTime(grant.until)}.</span></p>
    {/if}
  {:else if phase === "done"}
    <p class="ask-result"><Icon name="check" /><span>{sent != null && q.picked == null ? "Sending" : "You picked"} <b>{q.options[picked!] ?? ""}</b>{sent != null && q.picked == null ? "…" : ""}</span></p>
  {:else if phase === "closed"}
    <p class="ask-result"><Icon name="close" /><span>Closed: you wrote in the chat instead</span></p>
  {:else if dropped}
    <p class="ask-result"><Icon name="close" /><span>Dismissed</span></p>
  {:else}
    <p class="ask-result"><Icon name="clock" /><span>Expired{q.expiresAt ? ` at ${hhmm(q.expiresAt)}` : ""}. {from?.bot.name ?? store.bot(botId)?.name ?? "The Bot"} was told “no answer”.</span></p>
  {/if}
</article>

<style>
  .ask-work { display: grid; gap: 8px; justify-items: start; padding-top: 12px; border-top: 1px solid var(--line); }
  .ask-work h3 { margin: 0; font-size: var(--t-sm); font-weight: var(--w-semi); }
  .ask-work .link { font-size: var(--t-sm); } @media (pointer: coarse) { .ask-work .link { min-height: var(--tap); } }
</style>
