<script lang="ts">
  // The command palette (Ctrl/Cmd+K): Bots, views and actions from what the store already holds, one fuzzy search.
  // A native <dialog> (modal, focus trap, Esc and the focus coming back are the browser's) with a combobox over a listbox.
  import { tick, untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { isStop, items, search, remote, parts, plain, type Ctx, type Item } from "../lib/palette.ts";
  import { searchAll } from "../lib/api.ts";
  import { move } from "../lib/motion.ts";
  import { ask, askApprove } from "../lib/confirm.svelte.ts";
  import { savePrompt } from "../lib/prompts.svelte.ts";
  import TextDialog from "./TextDialog.svelte";
  import Avatar from "./Avatar.svelte";

  let dialog = $state<HTMLDialogElement>();
  let list = $state<HTMLUListElement>();
  let q = $state("");
  let active = $state(0);
  let saveDlg = $state<TextDialog>();
  let saveFor = "";

  const ctx = $derived<Ctx>({
    bots: store.bots, cards: store.cards, board: store.board, office: store.office,
    // "Save message as prompt…": only with something written that is not itself a command
    save: store.activeId && store.input.trim() && !store.input.trimStart().startsWith("/") ? () => { saveFor = store.activeId!; saveDlg?.open({ text: store.input.trim() }); } : undefined,
    chat: (id, mid) => move(store.view === "chat" ? "bot" : "view", () => store.openChat(id, mid)),
    memory: (id) => move("view", () => { store.openChat(id); if (store.panel !== "details") store.openDetails(); store.setTab("memory"); }),
    view: (v) => move("view", () => v === "search" ? store.openSearch() : v === "decisions" ? store.decisions() : v === "now" ? store.openNow() : v === "tasks" ? store.bridge("tasks") : store.go(v)),
    settings: () => (store.settingsOpen = true),
    stop: async (id) => { const name = store.bot(id)?.name; if (name && await ask({ title: `Stop ${name}?`, text: "What it is doing in its chat ends now.", ok: `Stop ${name}`, danger: true })) await store.stopRun(`chat-${id}`); },
    answer: async (b, id, k) => { const c = store.cards.find((x) => x.id === id); if (c && (k !== 0 || await askApprove(store.bot(b)?.name ?? "the Bot", c))) await store.answer(b, id, k); },
    task: (id) => move("view", () => store.openTask(id)),
    meeting: store.password ? () => store.openMeeting() : undefined,
    newBot: () => (store.newBotOpen = true),
    theme: () => move("theme", () => store.toggleTheme()),
  });
  const all = $derived(store.paletteOpen ? items(ctx) : []);
  // Local items first and at once; the server's (messages, tasks, memories) join them a moment later.
  let found = $state<Item[]>([]);
  let phase = $state<"idle" | "loading" | "error">("idle");
  let retry = $state(0);
  const seeAll: Item = { id: "see-all", group: "Views", label: "See all results in Search", run: () => store.openSearch(undefined, q.trim()) };
  const local = $derived(search(all, q, ctx));
  const shown = $derived([...local.filter((i) => !isStop(i)).slice(0, q.trim() ? 20 : 50), ...found, ...(found.length ? [seeAll] : []), ...local.filter(isStop)]); // a Stop is under everything: never one press away from what you look for
  const GROUP_LABEL = { Bots: "Bot", Views: "View", Actions: "Action", Messages: "Message", Tasks: "Task", Memories: "Memory" } as const;
  const REMOTE = ["Messages", "Tasks", "Memories"];
  // Without a query the groups get headings; with one the order is the match's, so each local row says what it is. Server groups always have one.
  const headed = (i: number) => (!q.trim() || REMOTE.includes(shown[i].group)) && (i === 0 || shown[i - 1].group !== shown[i].group);
  const kind = (it: Item) => !q.trim() ? false : !REMOTE.includes(it.group);

  // One request in flight: a new key aborts the old one, so an old answer never overwrites a newer one. Offline: local only, quietly.
  $effect(() => {
    const text = q.trim(); void retry;
    if (!store.paletteOpen || text.length < 2 || /^#\d+$/.test(text)) { found = []; phase = "idle"; return; }
    phase = "loading";
    const ac = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await searchAll(text, ac.signal);
        if (ac.signal.aborted) return;
        found = remote(res, untrack(() => ctx)); phase = "idle";
      } catch { if (!ac.signal.aborted) { found = []; phase = navigator.onLine ? "error" : "idle"; } }
    }, 200);
    return () => { clearTimeout(timer); ac.abort(); };
  });
  $effect(() => { void [q, shown.length]; active = 0; });

  $effect(() => {
    if (store.paletteOpen && dialog && !dialog.open) untrack(show);
  });
  function show() {
    q = ""; active = 0;
    if (store.board === null) store.loadBoard();
    store.paletteOpen = true; // set by hand too: a close event still on its way would have left it true, and nothing would open
    dialog?.showModal();
  }
  $effect(() => { void active; tick().then(() => list?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })); });

  // Ctrl/Cmd+K, from anywhere (a modal dialog open elsewhere keeps its keys). The page's own Ctrl+K only, never the browser's.
  function onkey(e: KeyboardEvent) {
    if (e.isComposing || e.defaultPrevented || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "k") return;
    if (!dialog?.open && document.querySelector("dialog[open]")) return;
    e.preventDefault();
    if (dialog?.open) dialog.close(); else show();
  }

  async function run(it: Item | undefined) {
    if (!it) return;
    dialog?.close(); store.paletteOpen = false; // first: the focus is back where it was when the command acts
    await tick();
    try { await it.run(); } catch (err) { store.toast(err instanceof Error ? err.message : String(err)); }
  }
  function keydown(e: KeyboardEvent) {
    const n = shown.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (n) active = (active + (e.key === "ArrowDown" ? 1 : -1) + n) % n; }
    else if (e.key === "Home" && n) { e.preventDefault(); active = 0; }
    else if (e.key === "End" && n) { e.preventDefault(); active = n - 1; }
    else if (e.key === "Enter") { e.preventDefault(); if (!e.isComposing) run(shown[active]); }
  }
</script>

<svelte:window onkeydown={onkey} />
<TextDialog bind:this={saveDlg} title="Save as prompt" submit="Save" nameLabel="Name" textLabel="Prompt" hint="Type / and its name in this Bot's message box to use it."
  onsubmit={async ({ name, text }) => { await savePrompt(saveFor, name, text); store.toast(`Saved /${name}.`); }} />

<dialog class="cp" bind:this={dialog} aria-label="Commands" closedby="any" onclose={() => { if (!dialog?.open) store.paletteOpen = false; }}
  onclick={(e) => { if (e.target === dialog) dialog?.close(); }}>
  <div class="cp-box">
    <!-- svelte-ignore a11y_autofocus -->
    <input type="text" class="cp-input" role="combobox" aria-label="Search chats, tasks, memories and commands" aria-expanded="true" aria-controls="cp-list" aria-autocomplete="list"
      aria-activedescendant={shown.length ? `cp-o-${active}` : undefined} placeholder="Search chats, tasks, memories, or type a command…" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go"
      autofocus bind:value={q} onkeydown={keydown} />
    <ul class="cp-list" id="cp-list" role="listbox" aria-label="Results" bind:this={list}>
      {#each shown as it, i (it.id)}
        {#if headed(i)}<li role="presentation" class="cp-head">{it.group === "Bots" ? "Bots" : REMOTE.includes(it.group) ? it.group : "Now"}</li>{/if}
        <!-- svelte-ignore a11y_click_events_have_key_events: the combobox input owns the keyboard (aria-activedescendant) -->
        <li role="option" id="cp-o-{i}" class="cp-opt" aria-selected={i === active} aria-label={it.snippet ? `${it.label}, ${GROUP_LABEL[it.group]}, ${plain(it.snippet)}` : undefined} onmousemove={() => (active = i)} onclick={() => run(it)}>
          {#if it.id.startsWith("chat:")}{@const pb = store.bot(it.id.slice(5))}{#if pb}<Avatar bot={pb} size={24} state="" label={false} />{/if}{/if}
          {#if it.snippet}
            <span class="cp-text"><span class="cp-label">{it.label}{#if it.sub} <small>· {it.sub}</small>{/if}</span>
              <span class="cp-snip">{#each parts(it.snippet) as p}{#if p.hit}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}</span></span>
          {:else}<span class="cp-label">{it.label}</span>{/if}
          {#if kind(it)}<span class="cp-kind">{GROUP_LABEL[it.group]}</span>{/if}
        </li>
      {/each}
      {#if phase === "error"}<li role="presentation" class="cp-empty">Search failed — <button type="button" class="cp-retry" onclick={() => retry++}>retry</button></li>{/if}
      {#if !shown.length && phase !== "error"}<li role="presentation" class="cp-empty">{phase === "loading" ? "Searching…" : "No matches"}</li>{/if}
    </ul>
    <p class="sr-only" role="status">{phase === "loading" ? "Searching…" : phase === "error" ? "Search failed" : shown.length ? `${shown.length} ${shown.length === 1 ? "result" : "results"}` : "No matches"}</p>
    <p class="cp-foot" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Enter</kbd> run · <kbd>Esc</kbd> close</p>
  </div>
</dialog>

<style>
  .cp { width: min(600px, 100% - 32px); max-height: min(520px, 100% - 32px); margin: 12vh auto auto; padding: 0; border: 0; border-radius: var(--r-xl); color: inherit;
    background: var(--bg-raised); box-shadow: var(--float); overflow: hidden; }
  .cp::backdrop { background: var(--bg-scrim); backdrop-filter: blur(2px); }
  .cp-box { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; max-height: inherit; }
  .cp-input { min-height: 52px; padding: 0 18px; border: 0; border-bottom: 1px solid var(--line); background: none; font-size: var(--t-md); outline: none; border-radius: 0; }
  .cp-input:focus-visible { box-shadow: inset 0 -2px 0 var(--focus); }
  .cp-list { margin: 0; padding: 6px; list-style: none; overflow: auto; overscroll-behavior: contain; max-height: 380px; }
  .cp-head { padding: 10px 12px 4px; font-size: var(--t-xs); font-weight: var(--w-semi); color: var(--fg-dim); text-transform: uppercase; letter-spacing: .04em; }
  .cp-opt { display: flex; align-items: center; gap: 12px; min-height: 40px; padding: 0 12px; border-radius: var(--r-sm); cursor: pointer; }
  .cp-opt[aria-selected="true"] { background: var(--bg-active); box-shadow: inset 2px 0 0 var(--signal); }
  .cp-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cp-text { flex: 1; min-width: 0; display: grid; gap: 2px; padding: 6px 0; }
  .cp-text .cp-label small { color: var(--fg-dim); font-size: var(--t-xs); }
  .cp-snip { font-size: var(--t-sm); color: var(--fg-dim); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .cp-snip mark { background: none; color: var(--fg); font-weight: var(--w-semi); text-decoration: underline; text-decoration-color: var(--signal); text-underline-offset: 2px; }
  .cp-retry { background: none; border: 0; padding: 0 4px; min-height: 32px; color: var(--signal); text-decoration: underline; cursor: pointer; font: inherit; }
  .cp-kind { font-size: var(--t-xs); color: var(--fg-dim); }
  .cp-empty { padding: 20px 12px; text-align: center; color: var(--fg-dim); font-size: var(--t-sm); }
  .cp-foot { margin: 0; padding: 8px 14px; border-top: 1px solid var(--line); font-size: var(--t-xs); color: var(--fg-dim); display: flex; gap: 4px; align-items: center; }
  @media (max-width: 720px) { .cp { margin-top: 8vh; } .cp-input { font-size: 16px; } .cp-opt { min-height: 44px; } .cp-foot { display: none; } }
</style>
