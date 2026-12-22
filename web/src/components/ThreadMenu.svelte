<script lang="ts">
  // Every thread of the open chat, behind a button: to show one alone ("only"), to choose where the message goes ("to"),
  // or where one already there moves ("move": its buttons are in the chat, `at` is the one pressed).
  // A native popover: it opens and closes with its button, Esc and a tap outside, and gives the focus back.
  import { tick } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { WORD } from "../lib/threads.ts";
  import Icon from "./Icon.svelte";

  let { mode, pick, disabled = false, at }: { mode: "only" | "to" | "move"; pick: (v: number | "routines" | null) => void; disabled?: boolean;
    at?: { btn: HTMLElement; thread: number; /** It can also be a thread of its own. */ split: boolean } } = $props();
  let pop = $state<HTMLElement>(), own = $state<HTMLButtonElement>();
  const btn = $derived(at?.btn ?? own);
  let open = $state(false);
  const to = $derived(mode === "to");
  const move = $derived(mode === "move");
  const list = $derived(move ? store.threadList.filter((x) => x.t.id !== at?.thread && x.t.botId === store.activeId) : store.threadList);
  const cur = $derived(move ? undefined : to ? store.toOf(store.activeId) : store.only);
  const title = $derived(typeof cur === "number" ? store.threadTitle(cur) : "");
  const color = (id: number) => store.threadColors[id];
  const groups = $derived(([["Open", list.filter((x) => x.st !== "done")], ["Closed", list.filter((x) => x.st === "done")]] as const).filter(([, l]) => l.length));
  const when = (ts: number) => new Date(ts).toDateString() === new Date().toDateString()
    ? new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });

  function place(e: ToggleEvent) {
    if (e.newState !== "open" || !btn || !pop) return;
    open = true;
    const r = (btn.closest("form") ?? btn).getBoundingClientRect(); // over the composer, or under its button
    if (move) { // in the chat: on the side with more room
      const over = r.top > innerHeight - r.bottom;
      Object.assign(pop.style, { left: `${Math.max(16, Math.min(r.left, innerWidth - 436))}px`, top: over ? "auto" : `${r.bottom + 6}px`, bottom: over ? `${innerHeight - r.top + 6}px` : "auto",
        maxHeight: `${Math.min(520, (over ? r.top : innerHeight - r.bottom) - 14)}px` });
      return;
    }
    Object.assign(pop.style, to ? { left: `${r.left}px`, bottom: `${innerHeight - r.top + 6}px` } : { right: `${innerWidth - r.right}px`, top: `${r.bottom + 6}px` });
  }
  async function toggled(e: ToggleEvent) {
    open = e.newState === "open";
    if (!open) return;
    await tick();
    (pop?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? pop?.querySelector("button"))?.focus();
  }
  function arrows(e: KeyboardEvent) {
    const items = [...pop!.querySelectorAll("button")], i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: (i + 1) % items.length, ArrowUp: (i - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
    if (next !== undefined) { e.preventDefault(); items[next].focus(); }
  }
  function choose(v: number | "routines" | null) { pop?.hidePopover(); pick(v); }
</script>

{#snippet item(v: number | "routines" | null, label: string, icon: string, side = "", st = "")}
  <li><button type="button" aria-pressed={cur === v} onclick={() => choose(v)}>
    {#if typeof v === "number" && color(v)}<i class="knot" style:--th="var(--th-{color(v)})" aria-hidden="true"></i>{:else}<Icon name={icon as "plus"} />{/if}
    <span class="th-t">{label}</span>{#if side}<span class="th-s" data-st={st}>{side}</span>{/if}</button></li>
{/snippet}

{#if to}
  <button type="button" class="to" bind:this={own} popovertarget="th-menu-to" {disabled} aria-haspopup="dialog"
    aria-label="{cur === null ? 'Starts a new thread' : `Goes to the thread ${title}`}. Change">
    {#if typeof cur !== "number"}<Icon name="plus" />{:else if color(cur)}<i class="knot" style:--th="var(--th-{color(cur)})" aria-hidden="true"></i>{:else}<Icon name="reply" />{/if}
    <span class="th-t">{cur === null ? "New thread" : title}</span><Icon name="down" /></button>
{:else if !move}
  <button type="button" class="btn-icon" bind:this={own} popovertarget="th-menu-only" aria-haspopup="dialog" aria-label="All threads" title="All threads"><Icon name="tasks" /></button>
{/if}
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="th-menu" id="th-menu-{mode}" popover="auto" role="dialog" aria-label={move ? "Move to" : to ? "Where this message goes" : "Threads"} tabindex="-1" bind:this={pop} onbeforetoggle={place} ontoggle={toggled} onkeydown={arrows}>
  {#if open}
    {#if to || at?.split}<ul role="list">{@render item(null, "New thread", "plus")}</ul>{/if}
    {#each groups as [name, list] (name)}
      <h3>{name}</h3>
      <ul role="list">{#each list as { t, st } (t.id)}{@render item(t.id, t.title || "Untitled", "reply", st === "done" ? when(t.lastAt) : WORD[st], st)}{/each}</ul>
    {/each}
    {#if move && !at?.split && !groups.length}<h3>There is no other thread in this chat.</h3>{/if}
    {#if mode === "only"}<h3>By themselves</h3><ul role="list">{@render item("routines", "Routines", "routine")}</ul>{/if}
  {/if}
</div>
