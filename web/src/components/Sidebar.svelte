<script lang="ts">
  // Developer A: the bar. Views on top, Bots (search, hidden ones), then limits (Limits.svelte, Developer B) and the user.
  import { tick, untrack } from "svelte";
  import { flip } from "svelte/animate";
  import { fade } from "svelte/transition";
  import { store, botState, urgency } from "../lib/store.svelte.ts";
  import { calm, move } from "../lib/motion.ts";
  import BotRow from "./BotRow.svelte";
  import Icon from "./Icon.svelte";
  import HealthDot from "./HealthDot.svelte";
  import Limits from "./Limits.svelte";
  import NewBot from "./NewBot.svelte";

  let searching = $state(false);
  let filter = $state("");
  let showHidden = $state(false);
  let category = $state("all");
  let searchEl = $state<HTMLInputElement>();
  let searchBtn = $state<HTMLButtonElement>();
  let newBot = $state<NewBot>();

  const CATS = [["all", "All"], ["work", "Working"], ["idle", "Idle"], ["attention", "Needs attention"], ["favorites", "Favorites"]];
  let filterOpen = $state(false);
  let filterBtn = $state<HTMLButtonElement>();
  const total = $derived(store.bots.filter((b) => b.hidden === showHidden).length);
  async function toggleFilter(e: MouseEvent) {
    filterOpen = !filterOpen;
    if (filterOpen && e.detail === 0) { await tick(); filterBtn?.parentElement?.querySelector<HTMLElement>("[aria-checked=true]")?.focus(); } // keyboard only
  }
  function pick(v: string) { category = v; filterOpen = false; filterBtn?.focus(); }
  function filterKey(e: KeyboardEvent) {
    if (!filterOpen) return;
    const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[role^=menuitem]")], i = items.indexOf(document.activeElement as HTMLElement);
    const to = e.key === "ArrowDown" ? (i + 1) % items.length : e.key === "ArrowUp" ? (i - 1 + items.length) % items.length : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : -1;
    if (to >= 0) { e.preventDefault(); items[to].focus(); }
    else if (e.key === "Escape") { e.stopPropagation(); filterOpen = false; filterBtn?.focus(); }
    else if (e.key === "Tab") filterOpen = false;
  }
  const outside = (e: MouseEvent) => { if (filterOpen && !(e.target as Element).closest(".filter-wrap")) filterOpen = false; };

  const hidden = $derived(store.bots.filter((b) => b.hidden).length);
  // On a phone the list doesn't fit: who needs you comes first. In order when you open it, or come back to the app; never while you read it.
  let ranks = $state.raw<Record<string, number>>({}), stale = true, still = $state(false); // still: that change of order doesn't move the rows, the pane is sliding in
  const open = $derived(store.phone && store.pane === "list");
  $effect.pre(() => {
    void store.syncedAt;
    if (!open) stale = true;
    else if (stale && store.bots.length) { stale = false; still = true; void tick().then(() => (still = false)); ranks = untrack(() => Object.fromEntries(store.bots.map((b) => [b.id, urgency(b)]))); }
  });
  const rank = (b: (typeof store.bots)[number]) => (store.phone ? ranks[b.id] ?? 2 : 0);
  const list = $derived.by(() => {
    const q = filter.trim().toLowerCase();
    const match = (b: (typeof store.bots)[number]) => {
      const state = botState(b);
      const matchesCategory = category === "all" || (category === "favorites" && store.favorites.includes(b.id)) ||
        (category === "attention" && (state === "wait" || state === "err" || !store.isRead(b))) ||
        (category === "idle" && state === "") || category === state;
      return matchesCategory && (!q || b.name.toLowerCase().includes(q) || (b.preview || "").toLowerCase().includes(q));
    };
    const rest = store.bots.filter((b) => !b.primary && b.hidden === showHidden && match(b));
    rest.sort((a, b) => Number(store.favorites.includes(b.id)) - Number(store.favorites.includes(a.id)));
    return (showHidden ? rest : [...store.bots.filter((b) => b.primary && match(b)), ...rest]).sort((a, b) => rank(a) - rank(b));
  });

  // One highlight under the open Bot that slides to the next one (transform only); rows reorder with FLIP.
  const outExpo = (t: number) => (t === 1 ? 1 : 1 - 2 ** (-10 * t));
  let listEl = $state<HTMLUListElement>();
  let sel = $state<{ y: number; h: number; ready: boolean } | null>(null);
  $effect(() => {
    void [store.activeId, store.view, store.compact, store.collapsed, store.pane, store.phone, list];
    tick().then(() => {
      const row = listEl?.querySelector<HTMLElement>(".bot-row.is-sel");
      if (!row) { sel = null; return; }
      const li = row.parentElement!; // its <li>: offsetTop ignores the FLIP transform, so the highlight goes straight to the end
      sel = { y: li.offsetTop, h: li.offsetHeight, ready: !!sel };
    });
  });

  async function openSearch() {
    if (store.phone && store.pane !== "list") store.back(); // the bar is behind the chat
    searching = true;
    await Promise.resolve();
    searchEl?.focus();
  }
  function closeSearch() { searching = false; filter = ""; searchBtn?.focus(); }

  // The New Bot window can be asked for from the command palette.
  $effect(() => { if (store.newBotOpen) { store.newBotOpen = false; newBot?.open(); } });

  function toggleSidebar() {
    if (searching) closeSearch();
    store.toggleSidebar();
  }
  const rail = $derived(store.collapsed && !store.phone);
  function keydown(e: KeyboardEvent) {
    if (e.isComposing || e.defaultPrevented || document.querySelector("dialog[open]")) return;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b" && !store.phone) {
      e.preventDefault();
      if (!e.repeat) toggleSidebar();
      return;
    }
    if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      const view = (["bridge", "search", "decisions", "tasks"] as const)[Number(e.key) - 1];
      if (view) {
        e.preventDefault();
        if (!e.repeat) move("view", () => view === "search" ? store.openSearch() : view === "decisions" ? store.decisions() : view === "tasks" ? store.bridge("tasks") : store.go(view));
        return;
      }
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const ids = list.map((b) => b.id);
      const next = ids[ids.indexOf(store.activeId ?? "") + (e.key === "ArrowDown" ? 1 : -1)];
      if (next) move("bot", () => store.openChat(next));
    }
  }
</script>

<svelte:window onkeydown={keydown} onclick={outside} />
<svelte:document onvisibilitychange={() => { if (!document.hidden) stale = true; /* the load that comes with the return puts it in order */ }} />

<aside class="side" aria-label="SuperBot">
  <header class="side-top">
    <span class="brand">
      <svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="var(--signal)" /><rect x="6" y="10" width="20" height="13" rx="6.5" fill="var(--on-signal)" /><circle cx="12.5" cy="16.5" r="2.2" fill="var(--signal)" /><circle cx="19.5" cy="16.5" r="2.2" fill="var(--signal)" /></svg>
      <span>SuperBot</span>
    </span>
    {#if !store.phone}
      <button class="btn-icon rail-toggle" aria-label={rail ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!rail} aria-keyshortcuts="Control+B Meta+B" title={rail ? "Expand sidebar" : "Collapse sidebar"} onclick={toggleSidebar}><Icon name="panel" /></button>
    {/if}
    <button type="button" class="btn-icon" bind:this={searchBtn} aria-label="Search Bots" title="Search Bots" aria-expanded={searching} onclick={() => (searching ? closeSearch() : openSearch())}><Icon name="search" /></button>
    <button type="button" class="btn-icon" aria-label="Search and commands" aria-keyshortcuts="Control+K Meta+K" title="Commands  Ctrl K" aria-haspopup="dialog" onclick={() => (store.paletteOpen = true)}><Icon name="command" /></button>
    <button type="button" class="btn-icon" aria-label="New Bot" title="New Bot" onclick={() => newBot?.open()}><Icon name="plus" /></button>
  </header>
  {#if searching}
    <div class="side-search">
      <Icon name="search" />
      <input type="search" bind:this={searchEl} bind:value={filter} placeholder="Search Bots" aria-label="Search Bots" autocomplete="off" spellcheck="false"
        onkeydown={(e) => { if (e.key === "Escape") { e.preventDefault(); closeSearch(); } else if (e.key === "Enter" && list[0]) { e.preventDefault(); const id = list[0].id; move("bot", () => store.openChat(id)); closeSearch(); } }} />
      <kbd aria-hidden="true">Esc</kbd>
    </div>
  {/if}
  <nav class="side-nav" aria-label="Views">
    <button type="button" class="nav-item" title="Bridge · Alt+1, decisions Alt+3, tasks Alt+4" aria-keyshortcuts="Alt+1 Alt+3 Alt+4" aria-current={store.view === "bridge" ? "page" : undefined} onclick={() => move("view", () => store.go("bridge"))}>
      <Icon name="bridge" /><span>Bridge</span>
      {#if store.running}<span class="nav-meta"><span class="live-dot" aria-hidden="true"></span>{store.running} running</span>{/if}
      {#if store.cards.length}<span class="count attn">{store.cards.length}<span class="sr-only"> waiting for you</span></span>{/if}
    </button>
    {#if store.office}<button type="button" class="nav-item" title="Office" aria-current={store.view === "office" ? "page" : undefined} onclick={() => move("view", () => store.go("office"))}>
      <Icon name="office" /><span>Office</span>
    </button>{/if}
    <button type="button" class="nav-item" title="Search chats · Alt+2" aria-keyshortcuts="Alt+2" aria-current={store.view === "search" ? "page" : undefined} onclick={() => move("view", () => store.openSearch())}>
      <Icon name="search" /><span>Search chats</span>
    </button>
    <button class="nav-item" title="Workspace" aria-current={store.view === "workspace" ? "page" : undefined} onclick={() => move("view", () => store.workspace())}>
      <Icon name="folder" /><span>Workspace</span>
    </button>
  </nav>
  <div class="side-label"><span id="bots-label">{showHidden ? "Hidden Bots" : "Bots"} <span class="num">{category === "all" ? list.length : `${list.length} / ${total}`}</span></span>
    <span class="filter-wrap" role="presentation" onkeydown={filterKey}>
      <button type="button" class="btn-icon sm filter-btn" bind:this={filterBtn} aria-label="Filter Bots: {CATS.find(c => c[0] === category)![1]}" title="Filter Bots" aria-haspopup="menu" aria-expanded={filterOpen} onclick={toggleFilter}>
        <Icon name="filter" />{#if category !== "all"}<span class="filter-dot" aria-hidden="true"></span>{/if}
      </button>
      {#if filterOpen}
        <div class="menu" role="menu" aria-label="Filter Bots" tabindex="-1">
          {#each CATS as [value, label]}
            <button type="button" role="menuitemradio" aria-checked={category === value} onclick={() => pick(value)}>{label}<span class="chk">{#if category === value}<Icon name="check" />{/if}</span></button>
          {/each}
        </div>
      {/if}
    </span>
  </div>
  <ul class="bot-list" aria-labelledby="bots-label" bind:this={listEl}>
    {#if sel}<li class="sel-bg" class:is-ready={sel.ready} aria-hidden="true" style:height="{sel.h}px" style:transform="translateY({sel.y}px)"></li>{/if}
    {#each list as bot (bot.id)}<li animate:flip={{ duration: calm() || still ? 0 : 260, easing: outExpo }} in:fade={{ duration: calm() ? 0 : 180 }}><BotRow {bot} /></li>{/each}
    {#if !list.length}<li class="side-empty">{filter ? `No Bot matches “${filter}”.` : showHidden ? "No hidden Bots." : "No Bots yet."}</li>{/if}
  </ul>
  {#if hidden || showHidden}
    <button type="button" class="side-hidden" onclick={() => (showHidden = !showHidden)}>
      {#if showHidden}<Icon name="back" /><span>Back to Bots</span>{:else}<span>Hidden Bots</span><span class="num">{hidden}</span>{/if}
    </button>
  {/if}
  <footer class="side-foot">
    <Limits />
    <div class="me">
      <span class="me-av" aria-hidden="true">{(store.me.name || "?")[0].toUpperCase()}</span><span class="me-name">{store.me.name}</span>
      <HealthDot />
      <button type="button" class="btn-icon" aria-label="Settings" title="Settings" onclick={() => (store.settingsOpen = true)}><Icon name="sliders" /></button>
    </div>
  </footer>
</aside>
<NewBot bind:this={newBot} />

<style>
  .side-search { display: flex; align-items: center; gap: 8px; margin: 2px 12px 6px; padding: 0 8px 0 12px; min-height: 40px; border-radius: var(--r-sm);
    background: var(--bg-raised); box-shadow: inset 0 0 0 1px var(--line-strong); }
  .side-search:focus-within { box-shadow: inset 0 0 0 1px var(--field-focus); }
  .side-search :global(.ic) { width: 16px; height: 16px; color: var(--fg-dim); }
  .side-search input { flex: 1; min-width: 0; border: 0; background: none; outline: none; padding: 0; }
  .side-search input::-webkit-search-cancel-button { display: none; }
  .side-empty { padding: 16px 12px; font-size: var(--t-sm); color: var(--fg-dim); }
  .filter-wrap { position: relative; }
  .filter-btn { position: relative; }
  .filter-dot { position: absolute; top: 4px; right: 4px; width: 7px; height: 7px; border-radius: 50%; background: var(--fg); box-shadow: 0 0 0 2px var(--bg); }
  .menu { position: absolute; top: calc(100% + 4px); right: 0; z-index: 20; min-width: 170px; display: grid; padding: 4px; border-radius: var(--r-md); background: var(--bg-raised); box-shadow: var(--edge), var(--lift); }
  .menu button { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 36px; padding: 0 10px; border-radius: var(--r-xs); white-space: nowrap; text-align: left; color: var(--fg); }
  .menu button:hover { background: var(--bg-hover); }
  .chk { width: 16px; height: 16px; display: inline-grid; } .chk :global(.ic) { width: 16px; height: 16px; }
  @media (pointer: coarse) { .filter-btn { width: 44px; height: 44px; margin: -8px 0; } .menu button { min-height: 44px; } }
  .side-hidden { display: flex; align-items: center; gap: 8px; margin: 0 8px 8px; padding: 0 12px; min-height: 36px; border-radius: var(--r-sm);
    font-size: var(--t-sm); font-weight: var(--w-med); color: var(--fg-dim); }
  .side-hidden:hover { background: var(--bg-hover); color: var(--fg); }
  .side-hidden .num { margin-left: auto; }
  .side-hidden :global(.ic) { width: 16px; height: 16px; }
  @media (max-width: 720px) { .side-search input { font-size: 16px; } }
</style>
