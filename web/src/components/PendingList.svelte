<script lang="ts">
  // What is left for the user (ADR 0026): to do, put off, being done, approved in advance, closed. In the map's place where
  // there is room, under the decisions on a phone. Only the server's list is shown: a tap changes it there, then it is read again.
  import { tick, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { store } from "../lib/store.svelte.ts";
  import { move } from "../lib/motion.ts";
  import { dayTime, hhmm } from "../lib/format.ts";
  import { dayAfter, dayName, groups, nextMonday, TODO } from "../lib/pending.ts";
  import type { Grant, PendingAct, PendingItem } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import GiveDialog from "./GiveDialog.svelte";
  import Icon from "./Icon.svelte";

  let { items, grants, other, now, say, showAll, few }: { /** In the Office: only what is to do, and no more than this. */ few?: number; /** Those of the project on show, as `grants`. */ items: PendingItem[]; grants: Grant[]; /** To do in the others. */ other: number; now: number;
    say: (text: string) => void; showAll: () => void } = $props();

  const offline = $derived(!store.online || store.stale);
  const g = $derived.by(() => { const all = groups(items, now); return few ? { ...all, off: [], doing: [], closed: [] } : all; });
  const held = $derived(grants.filter((x) => x.until > now));
  const bare = $derived(!g.todo.length && !g.off.length && !g.doing.length && !held.length); // but for what is closed
  const short = (ms: number) => new Date(ms).toLocaleDateString([], { day: "numeric", month: "short" });
  const started = (ms: number) => (new Date(ms).toDateString() === new Date(now).toDateString() ? hhmm(ms) : `${short(ms)}, ${hhmm(ms)}`);

  const HEAD = "[id^=pd-h-]"; // under a card's title it is one level down
  let box = $state<HTMLElement>();
  /** The first heading: on a phone the list starts below the decisions. */
  export function focus() { box?.querySelector<HTMLElement>(HEAD)?.focus(); }

  // The row in use left its group, by a tap here or somewhere else: the focus goes to the next one there, or to a heading.
  $effect.pre(() => {
    void [g, held];
    untrack(() => {
      const li = document.activeElement?.closest<HTMLElement>("li[data-row]"), group = li?.closest("[data-group]");
      if (!li || !group || !box?.contains(li)) return;
      const all = [...group.querySelectorAll<HTMLElement>("li[data-row]")], i = all.indexOf(li), next = [...all.slice(i + 1), ...all.slice(0, i).reverse()];
      tick().then(() => {
        if (li.isConnected) return;
        const head = group.querySelector<HTMLElement>(`${HEAD}, summary`);
        (next.find((x) => x.isConnected) ?? (head?.isConnected ? head : box?.querySelector<HTMLElement>(HEAD)))?.focus();
      });
    });
  });

  let busy = $state<string[]>([]);
  const off = (row: string) => offline || busy.includes(row);
  async function once<T>(row: string, f: () => Promise<T>) {
    if (off(row)) return;
    busy = [...busy, row];
    try { return await f(); } finally { busy = busy.filter((x) => x !== row); }
  }
  const act = (p: PendingItem, a: PendingAct) => once(`p${p.id}`, () => store.actPending(p, a));
  /** Takes back the change that left it as `p`: refused if something else happened to it since. */
  const undo = (p: PendingItem, a: PendingAct) => ({ label: "Undo", run: () => void act(p, a) });
  async function start(p: PendingItem, to?: string) {
    const chat = (await act(p, { action: "do", to }))?.chat;
    if (chat) store.toast(`Sent to ${store.bot(chat.botId)?.name ?? "the Bot"}`, { label: "Open chat", run: () => open(chat.botId, chat.messageId) }, "pending");
  }
  async function drop(p: PendingItem) { const now = await act(p, { action: "drop" }); if (now) store.toast("Dropped", undo(now, { action: "reopen" }), "pending"); }
  async function plain(p: PendingItem, action: "done" | "reopen", what: string) { if (await act(p, { action })) say(what); }
  const open = (bot: string, message: number) => move("view", () => store.openChat(bot, message));
  const withdraw = (x: Grant) => once(`g${x.id}`, async () => { if (await store.withdraw(x.id)) { store.toast("Withdrawn. Steps already under way aren’t stopped.", undefined, "pending"); await store.loadPending(); } });

  // ---- Give to…: from its button, or dropped on a Bot in the Office. Only the window's own button sends it ----
  const mouse = new MediaQuery("(hover: hover) and (pointer: fine)"), drags = $derived(!!few && mouse.current && !offline); // a finger scrolls the list
  $effect(() => () => { store.giving = null; });
  /** The row it was opened from may have gone meanwhile, and the focus with it. */
  function shut() { store.giving = null; void tick().then(() => { if (document.activeElement === document.body) focus(); }); }
  function lift(e: DragEvent, p: PendingItem) {
    if (!e.dataTransfer || off(`p${p.id}`)) return e.preventDefault();
    e.dataTransfer.setData(TODO, `${p.id}`); e.dataTransfer.effectAllowed = "copy";
  }

  // ---- Later: one menu for every row ----
  let menu = $state<HTMLElement>(), at = $state<{ p: PendingItem; btn: HTMLElement } | null>(null), picked = $state("");
  const isOff = $derived(!!at && at.p.until !== null && at.p.until > now);
  function place(e: ToggleEvent) {
    if (e.newState !== "open" || !at || !menu) return;
    const r = at.btn.getBoundingClientRect(), over = r.top > innerHeight - r.bottom;
    Object.assign(menu.style, { left: `${Math.max(16, Math.min(r.left, innerWidth - 296))}px`, top: over ? "auto" : `${r.bottom + 6}px`, bottom: over ? `${innerHeight - r.top + 6}px` : "auto", maxHeight: `${(over ? r.top : innerHeight - r.bottom) - 14}px` });
  }
  async function until(day: string) {
    const p = at?.p;
    menu?.hidePopover(); // the focus goes back to the button, in the row
    if (!p || !day) return;
    const back: PendingAct = p.until !== null && p.until > now && p.day ? { action: "later", until: p.day } : { action: "reopen" };
    const off = await act(p, { action: "later", until: day });
    if (off) store.toast(`Put off until ${dayName(day)}`, undo(off, back), "pending");
  }
</script>

{#snippet row(key: string, botId: string, title: string, meta: string, buttons: import("svelte").Snippet, about: { id: number; botId: string; title: string } | null = null, item: PendingItem | null = null)}
  {@const b = store.bot(botId)}
  <li data-row={key} tabindex="-1" aria-busy={busy.includes(key)} draggable={(drags && !!item) || undefined} ondragstart={(e) => item && lift(e, item)}>
    {#if b}<Avatar bot={b} size={28} state="" label={false} />{:else}<span class="tl-ic"><Icon name="tasks" /></span>{/if}
    <div class="pd-t"><p>{title}</p>
      <p class="pd-m">{meta}</p>{#if about}<p class="pd-m pd-for"><span>For:</span><button type="button" class="link" title={about.title} onclick={() => { const c = store.requests[about.id]; if (c) move("view", () => store.openThread(about.id)); else open(about.botId, about.id); }}>{about.title}</button></p>{/if}
      <div class="pd-b">{@render buttons()}</div></div>
  </li>
{/snippet}
{#snippet waits(p: PendingItem)}
  {@const no = off(`p${p.id}`)}
  <button type="button" class="btn" aria-disabled={no} onclick={() => start(p)}>Do</button>
  <button type="button" class="btn-ghost" aria-disabled={no} aria-haspopup="dialog" onclick={() => { if (!no) store.giving = { item: p, to: null }; }}>Give to…</button>
  <button type="button" class="btn-ghost" aria-disabled={no} aria-haspopup="dialog" popovertarget="pd-later" onclick={(e) => { if (no) e.preventDefault(); else { at = { p, btn: e.currentTarget }; picked = ""; } }}>Later<Icon name="down" /></button>
  <button type="button" class="btn-ghost" aria-disabled={no} onclick={() => drop(p)}>Drop</button>
{/snippet}
{#snippet list(name: string, k: string, l: PendingItem[], meta: (p: PendingItem) => string)}
  {#if l.length}<section data-group={k} aria-labelledby="pd-h-{k}">
    <svelte:element this={few ? "h3" : "h2"} id="pd-h-{k}" tabindex="-1">{name} <span class="num">{l.length}</span></svelte:element>
    {#if drags && k === "todo"}<p class="dim">Drag one onto a Bot, or use its buttons.</p>{/if}
    <ul role="list">{#each l.slice(0, few) as p (p.id)}
      {#snippet buttons()}{#if k !== "doing"}{@render waits(p)}{:else}{@const no = off(`p${p.id}`)}
        {#if p.chat && store.bot(p.chat.botId)}<button type="button" class="btn" onclick={() => open(p.chat!.botId, p.chat!.messageId)}>Open chat</button>{/if}
        <button type="button" class="btn-ghost" aria-disabled={no} onclick={() => plain(p, "done", "Done")}>Done</button>
        <button type="button" class="btn-ghost" aria-disabled={no} onclick={() => plain(p, "reopen", "Back in To do")}>Back to to do</button>{/if}{/snippet}
      {@render row(`p${p.id}`, p.botId, p.title, meta(p), buttons, k === "todo" && p.about && p.thread ? { id: p.thread, ...p.about } : null, k === "todo" ? p : null)}
    {/each}</ul>{#if few && l.length > few}<p class="dim">And {l.length - few} more.</p>{/if}</section>{/if}
{/snippet}

<!-- The second of a double tap on the window's button must not land on what was under it. -->
<svelte:window onclickcapture={(e) => { if (store.leftChanges.on && e.detail) { e.preventDefault(); e.stopPropagation(); } }} />

<div class="pd" bind:this={box}>
  {#if store.pendingFailed}<p class="notice" role="status"><Icon name="info" /><span>Couldn't read the pending list.</span><button type="button" class="btn" onclick={() => store.loadPending()}>Try again</button></p>{/if}
  {#if !store.pending}{#if !store.pendingFailed}<div aria-busy="true"><div class="skeleton"></div><div class="skeleton"></div></div>{/if}
  {:else}
    {#if offline && !bare}<p class="dim">Offline. You can act when the connection is back.</p>{/if}
    {@render list("To do", "todo", g.todo, (p) => `${store.bot(p.botId)?.name ?? "A deleted Bot"} · added ${short(p.createdAt)}`)}
    {@render list("Put off", "off", g.off, (p) => `Back on ${p.day ? dayName(p.day) : short(p.until!)}`)}
    {@render list("Doing", "doing", g.doing, (p) => `Started ${started(p.updatedAt)}`)}
    {#if held.length}<section data-group="held" aria-labelledby="pd-h-held">
      <h2 id="pd-h-held" tabindex="-1">Approved in advance <span class="num">{held.length}</span></h2>
      <ul role="list">{#each held as x (x.id)}
        {#snippet buttons()}<button type="button" class="btn" onclick={() => open(x.botId, x.id)}>Open chat</button>
          {#if store.password}<button type="button" class="btn-ghost" aria-disabled={off(`g${x.id}`)} title="No Bot on this request can count on it any more. Steps already under way aren’t stopped." onclick={() => withdraw(x)}>Withdraw</button>{/if}{/snippet}
        {@render row(`g${x.id}`, x.botId, x.title, `until ${dayTime(x.until)}`, buttons)}
      {/each}</ul></section>{/if}
    {#if bare}<svelte:element this={few ? "h3" : "h2"} id="pd-h-none" tabindex="-1">{few ? "Nothing to do" : `Nothing pending${store.bridgeProject ? " here" : ""}`}</svelte:element><p class="dim">Tell {store.primary?.name ?? "SuperBot"} “keep this pending” and it shows up here.</p>{/if}
    {#if g.closed.length}<details class="tk-more" data-group="closed"><summary>Closed <span class="num">{g.closed.length}</span></summary>
      <ul role="list">{#each g.closed as p (p.id)}
        <li data-row="p{p.id}" tabindex="-1"><span class="tl-ic"><Icon name={p.state === "done" ? "check" : "close"} /></span>
          <div class="pd-t"><p>{p.title}</p><p class="pd-m">{p.state === "done" ? "Done" : "Dropped"} {short(p.updatedAt)}</p>
            <div class="pd-b"><button type="button" class="btn-ghost" aria-disabled={off(`p${p.id}`)} onclick={() => plain(p, "reopen", "Reopened")}>Reopen</button></div></div></li>
      {/each}</ul></details>{/if}
    {#if other}<p class="br-other"><Icon name="clock" /><span>{other} to do in other projects</span><button type="button" class="btn" onclick={showAll}>Show all</button></p>{/if}
  {/if}
  {#if store.giving}{#key store.giving}<GiveDialog {...store.giving} give={start} close={shut} />{/key}{/if}
  <!-- A native popover: it closes with Esc and a tap outside, and gives the focus back. The date is only taken with its button: iOS fires `change` while its wheel turns. -->
  <div class="th-menu pd-later" id="pd-later" popover="auto" role="dialog" aria-label="Put off until" tabindex="-1" bind:this={menu} onbeforetoggle={place} ontoggle={(e) => { if (e.newState === "open") menu?.querySelector("button")?.focus(); }}>
    {#if at}
      <ul role="list">
        {#if isOff}<li><button type="button" onclick={() => { menu?.hidePopover(); plain(at!.p, "reopen", "Back in To do"); }}>Now</button></li>{/if}
        {#each [["Tomorrow", dayAfter(now, 1)], ["Next week", nextMonday(now)]] as [name, day] (name)}<li><button type="button" onclick={() => until(day)}><span class="th-t">{name}</span><span class="th-s">{dayName(day)}</span></button></li>{/each}
      </ul>
      <form onsubmit={(e) => { e.preventDefault(); until(picked); }}><label for="pd-date">Pick a date</label><input class="input" id="pd-date" type="date" required min={dayAfter(now, 1)} bind:value={picked} /><button type="submit" class="btn">Put off</button></form>
    {/if}
  </div>
</div>
