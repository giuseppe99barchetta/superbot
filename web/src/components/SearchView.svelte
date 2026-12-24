<script lang="ts">
  import { onMount } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { searchMessages, recall } from "../lib/api.ts";
  import { KIND, visibleText, type RecallResult } from "../lib/recall.ts";
  import { parts } from "../lib/palette.ts";
  import type { Message } from "../lib/types.ts";
  import { move } from "../lib/motion.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";

  let query = $state(store.searchQuery);
  let botId = $state("");
  let list = $state<Message[]>([]);
  let searched = $state(false);
  let busy = $state(false);
  let error = $state("");
  let more = $state(false);
  let revision = 0;
  let searchInput: HTMLInputElement;
  onMount(() => searchInput?.focus());
  $effect(() => { botId = store.searchBot ?? ""; });
  $effect(() => {
    const text = query.trim(), bot = botId, rev = ++revision;
    list = []; searched = false; error = ""; more = false; busy = false;
    if (!text) return;
    busy = true;
    const timer = setTimeout(() => load(text, bot, rev), 250);
    return () => clearTimeout(timer);
  });
  // Memory and files (Recall): the same words, over MEMORY.md, USER.md, tasks, attachments and project folders.
  // "View as" shows what a Bot would find, to check who can see what.
  let viewAs = $state("");
  let docs = $state<RecallResult | null>(null), docsError = $state(""), docsBusy = $state(false);
  $effect(() => {
    const text = query.trim(), as = viewAs;
    docs = null; docsError = ""; docsBusy = false;
    if (!text) return;
    docsBusy = true;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      recall(text, { as: as || undefined, kind: "memory,user,task,attachment,file" }, ac.signal)
        .then((r) => { docs = r; }).catch((e) => { if (!ac.signal.aborted) docsError = e instanceof Error ? e.message : String(e); })
        .finally(() => { if (!ac.signal.aborted) docsBusy = false; });
    }, 250);
    return () => { clearTimeout(timer); ac.abort(); };
  });
  const botName = (id: string) => store.bot(id)?.name ?? id;
  async function load(text: string, bot: string, rev: number, before?: number) {
    busy = true; error = "";
    try {
      const result = await searchMessages(text, bot || undefined, before);
      if (rev !== revision) return;
      list = before ? [...list, ...result] : result;
      more = result.length === 50;
      searched = true;
    } catch (e) {
      if (rev === revision) error = e instanceof Error ? e.message : String(e);
    } finally { if (rev === revision) busy = false; }
  }
  function snippet(text: string) {
    const at = text.toLowerCase().indexOf(query.trim().toLowerCase());
    const start = Math.max(0, at - 90);
    const end = Math.min(text.length, Math.max(start + 220, at + query.trim().length));
    const value = (start ? "…" : "") + text.slice(start, end) + (text.length > end ? "…" : "");
    const match = at < 0 ? -1 : at - start + (start ? 1 : 0);
    return match < 0 ? { before: value, hit: "", after: "" } : { before: value.slice(0, match), hit: value.slice(match, match + query.trim().length), after: value.slice(match + query.trim().length) };
  }
</script>

<main class="main view" id="main">
  <header class="view-head">
    <button class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back" /></button>
    <div><h1>Search</h1><p class="view-sub">Find messages, memory and files across your team</p></div>
  </header>
  <div class="view-body">
    <div class="search-fields">
      <label><Icon name="search" /><input type="search" placeholder="Search message history" aria-label="Search message history" bind:this={searchInput} bind:value={query} maxlength="200" /></label>
      <select aria-label="Filter by Bot" bind:value={botId}><option value="">All Bots</option>{#each store.bots as bot (bot.id)}<option value={bot.id}>{bot.name}</option>{/each}</select>
    </div>
    {#if error}<p role="alert">{error} <button class="link" onclick={() => load(query.trim(), botId, revision)}>Try again</button></p>{/if}
    {#if busy && !list.length}<p role="status">Searching…</p>
    {:else if searched && !list.length}<p role="status">No matching messages.</p>
    {:else if !query.trim() && !list.length}
      <div class="inbox-empty">
        <span class="inbox-empty-ic" aria-hidden="true"><Icon name="search" /></span>
        <h2>Search every chat</h2>
        <p>Type a word from a message, a file name or an error, then pick a result to jump to it in its chat.</p>
      </div>{/if}
    {#if query.trim()}
      <section class="rc" aria-labelledby="rc-h">
        <div class="rc-head">
          <h2 id="rc-h">Memory and files</h2>
          <label class="rc-as">View as <select aria-label="View results as" bind:value={viewAs}><option value="">You</option>{#each store.bots as bot (bot.id)}<option value={bot.id}>{bot.name}</option>{/each}</select></label>
        </div>
        {#if viewAs}<p class="view-sub">Showing only what {botName(viewAs)} can find.</p>{/if}
        {#if docs?.indexing}<p role="status" class="view-sub">Indexing is still running: some files may be missing.</p>{/if}
        {#if docsError}<p role="alert">{docsError}</p>
        {:else if docsBusy && !docs}<p role="status">Searching…</p>
        {:else if docs && !docs.hits.length}<p role="status">Nothing in memory or files.</p>{/if}
        {#each docs?.hits ?? [] as hit (hit.ref)}
          <article>
            <div class="result-head">
              <div><b>{hit.title}</b> <span>· {KIND[hit.kind] ?? hit.kind} · {new Date(hit.at).toLocaleDateString()} · {visibleText(hit.visibleTo, botName)}</span></div>
              <button class="btn-ghost sm" aria-label="Open source: {hit.title}" onclick={() => store.openRef(hit.ref, viewAs || undefined)}>Open <Icon name="right" /></button>
            </div>
            <p class="rc-snip">{#each parts(hit.snippet) as p}{#if p.hit}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}</p>
          </article>
        {/each}
      </section>
      <h2 class="rc-sub">Chats</h2>
    {/if}
    <div class="search-results">
      {#each list as message (message.id)}
        {@const bot = store.bot(message.botId)}
        {@const excerpt = snippet(message.text)}
        <article>
          <div class="result-head">
            {#if bot}<Avatar {bot} state="" size={32} label={false} />{/if}
            <div><b>{bot?.name ?? "Bot"}</b> <span>· {message.role === "user" ? "You" : message.role} · {new Date(message.at).toLocaleString()}</span></div>
            <button class="btn-ghost sm" onclick={() => move("view", () => store.openChat(message.botId, message.id))}>Go to message <Icon name="right" /></button>
          </div>
          <details><summary>{excerpt.before}{#if excerpt.hit}<mark>{excerpt.hit}</mark>{/if}{excerpt.after}</summary><div class="result-text">{message.text}</div></details>
        </article>
      {/each}
    </div>
    {#if more}<button class="btn" disabled={busy} onclick={() => load(query.trim(), botId, revision, list.at(-1)?.id)}>Load older results</button>{/if}
  </div>
</main>

<style>
  .search-fields { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 20px; }
  .search-fields label { display: flex; align-items: center; gap: 8px; flex: 1 1 220px; padding: 0 12px; background: var(--bg-raised); border: 1px solid var(--line-strong); border-radius: var(--r-sm); }
  .search-fields label:focus-within { border-color: var(--field-focus); }
  input { flex: 1; min-width: 0; min-height: 44px; border: 0; outline: none; background: transparent; }
  @media (max-width: 720px) { input, select { font-size: 16px; } }
  select { padding: 8px 32px 8px 8px; border: 1px solid var(--line-strong); border-radius: var(--r-sm); background-color: var(--bg-raised); }
  .search-results { display: grid; gap: 12px; margin-bottom: 16px; }
  article { padding: 14px; background: var(--bg-raised); border: 1px solid var(--line); border-radius: var(--r-md); }
  .result-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; font-size: var(--t-sm); }
  .result-head div { flex: 1; }
  .result-head span { color: var(--fg-dim); }
  summary { cursor: pointer; overflow-wrap: anywhere; }
  .rc { display: grid; gap: 12px; margin-bottom: 20px; }
  .rc-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
  h2 { margin: 0; font-size: var(--t-lg); }
  .rc-as { display: flex; align-items: center; gap: 8px; font-size: var(--t-sm); }
  .rc-snip { margin: 0; overflow-wrap: anywhere; }
  .rc-sub { margin-bottom: 12px; }
  mark { color: var(--fg); background: var(--attn-soft); border-radius: 2px; padding: 0 2px; font-weight: var(--w-bold); }
  .result-text { white-space: pre-wrap; overflow-wrap: anywhere; background: var(--bg-sunken); border-radius: var(--r-sm); padding: 12px; margin-top: 12px; }
</style>
