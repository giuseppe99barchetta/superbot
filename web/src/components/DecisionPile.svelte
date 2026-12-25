<script lang="ts">
  // What waits for the user, one card at a time (the same cards as the chats, answered with store.answer).
  // Swipe is for fingers and pens, with a button and a key for all it does. It never approves on its own: that asks first.
  // MWG swipe-to-remove, with pointer events instead of scroll-snap: left has two stages, right opens a confirm.
  import { tick, untrack } from "svelte";
  import type { DayCard } from "../lib/types.ts";
  import { store, type Card } from "../lib/store.svelte.ts";
  import { confirmState } from "../lib/confirm.svelte.ts";
  import { calm, move, play } from "../lib/motion.ts";
  import { duration, hhmm, money, plural } from "../lib/format.ts";
  import { askedBy, intent, outcome, over, pile, type Intent, type Job } from "../lib/bridge.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";
  import QuestionCard from "./QuestionCard.svelte";

  let { cards, jobs, now, say }: { /** Those of the project on show. */ cards: Card[]; jobs: Job[]; now: number; say: (text: string) => void } = $props();

  let gone = $state<number[]>([]); // answered here: they leave before the server says so
  const list = $derived(pile(cards.filter((c) => !gone.includes(c.id) && store.answering[c.id] == null), store.later));
  const offline = $derived(!store.online || store.stale);
  const kindOf = (c: Card): DayCard["kind"] => (c.approval ? "approval" : c.handoff ? "handoff" : "question");

  // The card on top stays there while it is in use (a finger on it, the focus in it, its confirm or the changes open), even if a more urgent one comes.
  let topId = $state<number>();
  let box = $state<HTMLElement>(), card = $state<QuestionCard>(), heading = $state<HTMLElement>();
  let drag = $state<{ id: number; card: Card; x: number; y: number; w: number; dx: number; on: boolean } | null>(null);
  let shownAt = 0;
  const held = new Set<string>(); // keys down now
  let stale = new Set<string>(); // and those that were down when the card came up
  let chosen: number | undefined; // brought to the front by hand
  let left = $state<number>(); // the card that went away on its own
  $effect.pre(() => {
    const ids = list.map((c) => c.id);
    untrack(() => {
      if (topId !== undefined && ids.includes(topId) && (topId === chosen || drag || confirmState.req || store.changesOf || box?.contains(document.activeElement))) return;
      put(ids[0]);
    });
  });
  const top = $derived(list.find((c) => c.id === topId));
  /** Changes the card on top. The new one takes keys and taps only after a moment, and once the key that answered the last one is up. */
  function put(id: number | undefined) {
    if (id === topId) return;
    const had = !!box?.contains(document.activeElement);
    const old = topId;
    topId = id; shownAt = performance.now();
    stale = new Set(held);
    if (old !== undefined && !gone.includes(old) && !store.cards.some((c) => c.id === old)) left = old;
    if (had) tick().then(() => focus());
  }
  const ready = () => performance.now() - shownAt > 400 && !stale.size;
  /** The focus goes to the card on top, or to the heading when none is left. */
  export function focus() { (box?.querySelector<HTMLElement>(".ask") ?? heading)?.focus({ preventScroll: false }); }

  // Decided somewhere else (Telegram, another tab) or expired while it was on top: say so, it doesn't just vanish.
  const leftCard = $derived(store.day?.cards.find((c) => c.id === left && over(c) !== null));
  $effect(() => { if (leftCard) untrack(() => say(`${store.bot(leftCard!.bot)?.name ?? "A Bot"} ${outcome(leftCard!)}`)); });

  /** A copy of the card leaves while the next one is already there. */
  function leave(dir: number) {
    const el = box?.querySelector<HTMLElement>(".ask");
    if (!el) return;
    const copy = el.cloneNode(true) as HTMLElement, from = el.style.transform || "none";
    copy.inert = true; copy.setAttribute("aria-hidden", "true"); copy.classList.add("leaving");
    copy.style.height = `${el.offsetHeight}px`;
    for (const x of [copy, ...copy.querySelectorAll("[id]")]) x.removeAttribute("id");
    const a = play(copy, [{ transform: from, opacity: 1 }, { transform: `translateX(${dir * 115}%) rotate(${dir * 4}deg)`, opacity: 0 }], 200);
    if (!a) return;
    box!.append(copy);
    a.finished.catch(() => {}).finally(() => copy.remove());
    setTimeout(() => copy.remove(), 400);
  }
  let swiped = 0; // the way a swipe went, for the card's exit
  async function answer(c: Card, k: number) {
    if (offline || !store.cards.some((x) => x.id === c.id)) return;
    const dir = swiped || (k === 0 ? 1 : -1), sent = store.answer(c.botId, c.id, k); // sent first: the motion only shows it
    out(c.id, dir);
    if (await sent) say(`${store.bot(c.botId)?.name ?? "The Bot"} got your answer: ${c.options[k]}`);
    else restore(c.id);
  }
  async function dismiss(c: Card) {
    const sent = store.dismissCard(c.botId, c.id);
    out(c.id, -1);
    if (!(await sent)) restore(c.id);
  }
  /** It didn't go: the card comes back on top, unless the next one is already in use. */
  function restore(id: number) {
    gone = gone.filter((x) => x !== id);
    if (!drag && !confirmState.req) { chosen = id; put(id); }
  }
  function out(id: number, dir: number) {
    left = undefined;
    leave(dir);
    gone = [...gone.slice(-50), id];
    put(list.find((c) => c.id !== id)?.id);
  }
  function later(c: Card) {
    if (list.length < 2) { const here = store.bridgeProject ? " here" : ""; say(`This is the only decision waiting${here}.`); store.toast(`It's the only one waiting${here}.`); return; }
    leave(-1);
    store.setLater([...store.later.filter((x) => x !== c.id), c.id]);
    put(pile(list, store.later)[0].id);
    say("Moved to the back of the pile");
  }
  export function front(id: number) { store.setLater(store.later.filter((x) => x !== id)); chosen = id; put(id); tick().then(focus); }

  // ---- Swipe ----
  const does = $derived<Intent>(drag?.on ? intent(drag.dx, drag.w, kindOf(drag.card)) : null);
  const right = (c: Card) => (c.approval ? "Review and approve" : c.secret ? "Enter it" : c.handoff ? "Open screen" : null);
  const offFor = (c: Card) => offline || (!!c.approval && !store.password); // without a password the server takes approvals only from Telegram
  function down(e: PointerEvent) {
    if (!top || e.pointerType === "mouse" || !e.isPrimary || e.clientX < 24 || !ready() || offFor(top)) return; // 24px: the system's back gesture
    drag = { id: e.pointerId, card: top, x: e.clientX, y: e.clientY, w: (e.currentTarget as HTMLElement).offsetWidth, dx: 0, on: false };
  }
  function pan(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    if (!drag.on) {
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(e.clientY - drag.y)) return;
      drag.on = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
    drag.dx = dx > 0 && !right(drag.card) ? dx * 0.15 : dx; // nothing to do on that side: it resists
    const el = box?.querySelector<HTMLElement>(".ask");
    if (el) el.style.transform = `translateX(${drag.dx}px)${calm() ? "" : ` rotate(${(drag.dx / drag.w) * 4}deg)`}`;
  }
  async function up(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag, what = e.type === "pointercancel" ? null : does;
    drag = null;
    if (!d.on) return;
    // The tap that ends a swipe is not a tap on a button.
    const eat = (x: Event) => { x.preventDefault(); x.stopPropagation(); }, el = box;
    el?.addEventListener("click", eat, true); setTimeout(() => el?.removeEventListener("click", eat, true), 50);
    const still = d.card.id === topId;
    if (still && what === "go" && (!d.card.handoff || d.card.secret)) {
      swiped = 1;
      settle(); // it stays, and asks
      await card?.pick(0);
    } else if (still && what === "deny") { swiped = -1; await card?.pick(1); }
    else if (still && what === "later") later(d.card);
    if (still && what === "go" && d.card.handoff && !d.card.secret) screen(d.card);
    swiped = 0;
    if (d.card.id === topId) settle();
  }
  function settle() {
    const el = box?.querySelector<HTMLElement>(".ask"), from = el?.style.transform;
    if (!el || !from) return;
    el.style.transform = "";
    const a = play(el, [{ transform: from }, { transform: "none" }], 240);
    a?.finished.then(() => a.cancel(), () => {});
  }
  const screen = (c: Card) => move("view", () => { store.openChat(c.botId); store.openScreen(); });

  const jobOf = (c: Card) => { const j = askedBy(c.id, jobs, store.day?.cards); return j?.task != null && j.st === "run" ? j : undefined; };
  const askedAt = (c: Card) => store.day?.cards.find((x) => x.id === c.id)?.at;
</script>

<svelte:window onkeydowncapture={(e) => held.add(e.code)} onkeyupcapture={(e) => { held.delete(e.code); stale.delete(e.code); }} onblur={() => { held.clear(); stale.clear(); }} />

{#if top}
  {@const c = top}
  {@const job = jobOf(c)}
  {@const asked = askedAt(c)}
  <h2>{plural(list.length, "decision")} for you</h2>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="pile" data-behind={Math.min(2, list.length - 1)} data-swipe={drag?.on ? (drag.dx > 0 ? "right" : "left") : undefined} data-intent={does ?? undefined} bind:this={box}
    onpointerdown={down} onpointermove={pan} onpointerup={up} onpointercancel={up}>
    <div class="under" aria-hidden="true">
      <span class="u-l">{#if right(c)}<Icon name={c.secret ? "key" : c.handoff ? "monitor" : "check"} />{right(c)}{/if}</span>
      <span class="u-r"><Icon name={does === "deny" ? "close" : "clock"} />{does === "deny" ? "Deny" : "Later"}</span>
    </div>
    {#key c.id}
      <QuestionCard bind:this={card} botId={c.botId} id={c.id} q={c} at={asked} from={{ bot: store.bot(c.botId)!, where: store.later.includes(c.id) ? "You set this aside" : asked ? `Asked ${now - asked < 60_000 ? "just now" : `${duration(now - asked).replace(/ \d+s$/, "")} ago`}` : "" }}
        pile={{ off: offFor(c), ready, later: () => later(c), send: (k) => answer(c, k), dismiss: () => dismiss(c), facts }} />
    {/key}
    {#snippet facts()}
      {#if job || c.thread && store.requests[c.thread]}<dl class="facts">
        {#if c.thread && store.requests[c.thread]}<dt>For</dt><dd><button type="button" class="link" onclick={() => move("view", () => store.openThread(c.thread!))}>{store.requests[c.thread].title}</button></dd>{/if}
        {#if job}<dt>Task</dt><dd><button type="button" class="link" onclick={() => store.openTask(job.task!)}>#{job.task} {job.title}</button></dd>
        <dt>So far</dt><dd class="num">{duration(now - job.start!)}{job.cost ? ` · ${money(job.cost)}` : ""}</dd>{/if}
      </dl>{/if}
      {#if offline}<p class="dim">Offline. You can answer when the connection is back.</p>
      {:else if offFor(c)}<p class="dim">This server has no password, so approvals are answered in Telegram.</p>{/if}
    {/snippet}
  </div>
  {#if !offFor(c)}<p class="swipe-help">{right(c) ? `Swipe right to ${right(c)!.toLowerCase()}. ` : ""}Swipe left for later{c.approval ? ", further to deny" : ""}.</p>{/if}
  {#if list.length > 1}
    <div class="behind"><span>Then</span>
      {#each list.filter((x) => x.id !== c.id) as x (x.id)}{@const b = store.bot(x.botId)!}
        <button type="button" class="btn-ghost sm" title={x.title} onclick={() => front(x.id)}><Avatar bot={b} size={20} state="" label={false} /> {b.name}<span class="sr-only">: {x.title}</span></button>{/each}
    </div>
  {/if}
{:else}
  <h2 tabindex="-1" bind:this={heading}>Nothing needs you{store.bridgeProject ? " here" : ""}</h2>
  <p class="dim">Questions and approvals from your Bots land here.</p>
{/if}
{#if leftCard}<p class="dim left"><b>{store.bot(leftCard.bot)?.name}</b> {outcome(leftCard)} <span class="num">{hhmm(over(leftCard)!)}</span></p>{/if}
