<script lang="ts">
  // Developer A: the chat. Header, messages (Markdown, cards, events), the live answer, empty state, then the composer.
  import { tick } from "svelte";
  import { store, botState } from "../lib/store.svelte.ts";
  import { md } from "../lib/md.ts";
  import { retryTarget } from "../lib/msg.ts";
  import { away as awayState, awayLines } from "../lib/away.svelte.ts";
  import { HARNESS_NAMES } from "../lib/format.ts";
  import { ICONS } from "../lib/icons.ts";
  import type { Message } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Composer from "./Composer.svelte";
  import Icon from "./Icon.svelte";
  import QuestionCard from "./QuestionCard.svelte";
  import { calm, move } from "../lib/motion.ts";
  import { downloadText } from "../lib/download.ts";

  const b = $derived(store.active);
  const list = $derived(b ? store.messages[b.id] : undefined);
  const st = $derived(b ? botState(b) : "");
  const draft = $derived(b?.working ? store.drafts[b.id] : undefined);
  const tasks = $derived(b ? b.active - (b.working ? 1 : 0) : 0); // runs besides the chat: its workers
  const stop = $derived(b ? store.stops[`chat-${b.id}`] : undefined);

  const hhmm = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const dayOf = (ts: number) => new Date(ts).toDateString();
  function dayLabel(ts: number) {
    const d = new Date(ts), today = new Date();
    if (d.toDateString() === today.toDateString()) return "Today";
    if (d.toDateString() === new Date(+today - 86_400_000).toDateString()) return "Yesterday";
    return d.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
  }
  // Markdown plus what only the chat needs: a Copy button on code blocks, and wide tables you can scroll with the keyboard.
  const COPY = `<button type="button" class="copy" aria-label="Copy code" title="Copy"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS.copy}</svg></button>`;
  const rich = (text: string) => md(text).replaceAll("<pre><code>", `<pre>${COPY}<code>`).replaceAll('<div class="table-wrap">', '<div class="table-wrap" tabindex="0" role="region" aria-label="Table">');

  // The cursor sits at the end of the text that is being written, inside its last paragraph.
  const CARET = '<span class="caret" aria-hidden="true"></span>';
  const withCaret = (html: string) => (html.endsWith("</p>") ? `${html.slice(0, -4)}${CARET}</p>` : html + CARET);

  const STARTERS = [
    ["Give it a job", "Your job: ", "“Your job: draft the weekly newsletter from our blog posts.”"],
    ["First task", "Tell me what you can do", "“Tell me what you can do, and what you need from me.”"],
    ["Set a routine", "Set up a routine to ", "“Every Friday at 9, summarize what shipped.”"],
  ];
  async function start(text: string) {
    if (!store.prefill(text)) return;
    await tick();
    document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
  }

  // ---- Scroll: stay at the bottom when something new comes, unless you scrolled up to read ----
  let scroller = $state<HTMLElement>();
  let away = $state(false); // scrolled up: show the jump button
  let shownFor: string | null = null;
  const atBottom = () => !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  // Messages that arrive while the chat is open slide in; the history you open does not.
  let known = new Set<Message["id"]>(), knownFor: string | null = null;
  $effect.pre(() => { if (b && list && knownFor !== b.id) { known = new Set(list.map((m) => m.id)); knownFor = b.id; } });
  const fresh = (m: Message) => knownFor === b?.id && !known.has(m.id);
  let stick = true;
  $effect.pre(() => {
    void [list?.length, draft, b?.working, tasks]; // what grows the thread
    stick = atBottom() || shownFor !== b?.id;
  });
  $effect(() => {
    void [list?.length, draft, b?.working, tasks];
    if (!scroller || !list) return;
    if (stick) { scroller.scrollTop = scroller.scrollHeight; shownFor = b?.id ?? null; }
    away = !atBottom();
  });
  const down = () => scroller?.scrollTo({ top: scroller.scrollHeight, behavior: calm() ? "instant" : "smooth" });

  // ---- Focus: on a phone the chat replaces the list, so the focus goes to its Back button ----
  let backBtn = $state<HTMLButtonElement>();
  $effect(() => {
    if (store.phone && store.pane === "main" && store.view === "chat" && b?.id) tick().then(() => backBtn?.focus({ preventScroll: true }));
  });

  const gone = $derived(b ? awayState[b.id] : null);
  const goneLines = $derived(gone ? awayLines(gone) : []);
  const since = (ts: number) => (dayOf(ts) === dayOf(Date.now()) ? hhmm(ts) : new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" }) + " " + hhmm(ts));
  const retry = $derived(retryTarget(list, !!b?.working));
  const done = (btn: HTMLElement) => { btn.classList.add("is-done"); setTimeout(() => btn.classList.remove("is-done"), 1200); };
  const copy = (btn: HTMLElement, text: string) =>
    navigator.clipboard?.writeText(text).then(() => done(btn), () => store.toast("Couldn't copy: the browser said no."));

  // Copy a code block; and a message's actions: Copy (what you read), Copy Markdown, Quote, Retry. Icons turn into a check for a moment.
  async function click(e: MouseEvent) {
    const act = (e.target as Element).closest<HTMLButtonElement>("button.act");
    if (act) {
      const msg = act.closest<HTMLElement>("[data-mid]"), m = list?.find((x) => x.id === Number(msg?.dataset.mid));
      if (!msg || !m || !b) return;
      if (act.dataset.act === "copy") copy(act, msg.querySelector<HTMLElement>(".msg-body, .bubble")?.innerText ?? m.text);
      else if (act.dataset.act === "md") copy(act, m.text);
      else if (act.dataset.act === "download") downloadText(`message-${m.id}.md`, m.text);
      else if (act.dataset.act === "quote") { if (store.addQuote(m.text)) { await tick(); document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(); } }
      else if (act.dataset.act === "retry" && retry?.id === m.id) await store.retryText(b.id, retry.text);
      return;
    }
    const btn = (e.target as Element).closest<HTMLButtonElement>("button.copy");
    if (!btn) return;
    copy(btn, btn.parentElement?.querySelector("code")?.textContent ?? "");
  }
  const from = (m: Message) => store.bot(m.fromBot);
</script>

{#snippet actions(m: Message, md: boolean)}
  <div class="msg-actions" role="group" aria-label="Message actions">
    <button type="button" class="act" data-act="copy" aria-label="Copy message" title="Copy"><Icon name="copy" /></button>
    {#if md}<button type="button" class="act" data-act="md" aria-label="Copy as Markdown" title="Copy as Markdown"><Icon name="markdown" /></button>{/if}
    {#if md}<button type="button" class="act" data-act="download" aria-label="Download message" title="Download Markdown"><Icon name="download" /></button>{/if}
    <button type="button" class="act" data-act="quote" aria-label="Quote" title="Quote"><Icon name="quote" /></button>
    {#if retry?.id === m.id}<button type="button" class="act" data-act="retry" aria-label="Retry" title="Retry" disabled={store.sending[b!.id]?.state === "busy"}><Icon name="retry" /></button>{/if}
  </div>
{/snippet}

<main class="main chat" id="main">
  {#if b}
    <header class="chat-head">
      <button type="button" class="btn-icon only-phone" bind:this={backBtn} aria-label="Back to Bots" onclick={() => store.back()}><Icon name="back" /></button>
      <button type="button" class="chat-who" aria-expanded={store.panel === "details"} onclick={() => move("panel", () => store.toggleDetails())}>
        <Avatar bot={b} size={40} label={false} />
        <span class="who-text">
          <span class="chat-name">{b.name}</span>
          <span class="chat-status" data-st={st}>
            {#if !store.online || store.stale}As of {store.syncedAt ? hhmm(store.syncedAt) : "—"} · {/if}
            {#if st === "work"}<span class="live-dot" aria-hidden="true"></span>{b.active > 1 ? `${b.active} workers · ` : ""}{b.working ? `${b.status || "Working"}…` : "Working on a task…"}
            {:else if st === "wait"}Waiting for you{:else if st === "err"}Last answer failed{:else}Idle{/if}
          </span>
        </span>
      </button>
      <span class="chat-tools">
        <button type="button" class="btn-icon" aria-label="Search this chat" title="Search this chat" onclick={() => move("view", () => store.openSearch(b!.id))}><Icon name="search" /></button>
        <span class="chip-quiet hide-narrow">{HARNESS_NAMES[b.harness] ?? b.harness}{b.model ? ` · ${b.model}` : ""}{b.effort ? ` · ${b.effort}` : ""}</span>
        <button type="button" class="btn-ghost hide-narrow" aria-pressed={store.panel === "screen"} onclick={() => move("panel", () => store.toggleScreen())}><Icon name="monitor" /><span>Screen</span></button>
        <button type="button" class="btn-icon" aria-label="Details" title="Details" aria-pressed={store.panel === "details"} onclick={() => move("panel", () => store.toggleDetails())}><Icon name="panel" /></button>
      </span>
    </header>

    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <section class="messages" class:empty-wrap={list && !list.length && !b.working} aria-label="Conversation with {b.name}" bind:this={scroller}
      onscroll={() => (away = !atBottom())} onclick={click}>
      {#if store.loadError && !list}<p class="placeholder">Can't reach the server: {store.loadError}</p>
      {:else if !list}<p class="placeholder">Loading…</p>
      {:else if !list.length && !b.working}
        <div class="empty-state">
          <div class="empty-av"><Avatar bot={b} size={112} label={false} /></div>
          <h1>{b.name} is ready.</h1>
          <p>It has its own computer and works on its own. Give it a job once, then hand it tasks. Risky steps come to <b>Needs you</b> first.</p>
          <!-- Only on an empty composer: a suggestion never replaces what you wrote or what is on its way. -->
          {#if !store.input.trim() && store.sending[b.id]?.state !== "busy"}
          <div class="starters" role="group" aria-label="Ways to start">
            {#each STARTERS as [title, text, example] (title)}
              <button type="button" class="starter" onclick={() => start(text)}><b>{title}</b><span>{example}</span></button>
            {/each}
          </div>
          {/if}
        </div>
      {:else}
        <div class="thread">
          {#if gone && goneLines.length}
            <section class="away" role="status" aria-label="While you were away">
              <h2>While you were away <span>· since {since(gone.since)}</span></h2>
              <ul>
                {#each goneLines as l (l)}<li>{l}</li>{/each}
                {#each gone.tasks.items as t (t.id)}<li><button type="button" class="link" onclick={() => move("view", () => store.openTask(t.id))}>#{t.id} {t.title || "Task"}</button> <span class="away-st" data-st={t.status}>{t.status}</span></li>{/each}
              </ul>
              <button type="button" class="btn-icon sm away-x" aria-label="Dismiss summary" onclick={() => store.dismissAway(b.id)}><Icon name="close" /></button>
            </section>
          {/if}
          {#each list as m, i (m.id)}
            {#if i === 0 || dayOf(m.at) !== dayOf(list[i - 1].at)}<div class="day"><span>{dayLabel(m.at)}</span></div>{/if}
            {#if m.role === "user"}
              <div class="msg you" class:fresh={fresh(m)} data-mid={m.id}><div class="bubble prose">{#each m.text.split("\n") as line, j (j)}{#if j}<br />{/if}{line}{/each}</div><time datetime={new Date(m.at).toISOString()}>{hhmm(m.at)}</time>{@render actions(m, false)}</div>
            {:else if m.role === "routine"}
              <div class="event" data-kind="routine" class:fresh={fresh(m)}><Icon name="routine" /><span><b>Routine</b> · {m.text}</span><span class="event-meta">{hhmm(m.at)}</span></div>
            {:else if m.role === "peer" || m.role === "reply"}
              {@const who = from(m)}
              <div class="msg bot peer" class:fresh={fresh(m)} data-mid={m.id}>
                <div class="msg-meta">{#if who}<Avatar bot={who} size={24} state="" label={false} />{/if}<span class="msg-name">{m.role === "peer" ? "From" : "Reply from"} {who?.name ?? "another Bot"}</span><time>{hhmm(m.at)}</time></div>
                <div class="msg-body prose">{@html rich(m.text)}</div>
                {@render actions(m, true)}
              </div>
            {:else}
              {#if m.text}
                <div class="msg bot" class:is-error={m.error} class:fresh={fresh(m)} data-mid={m.id}>
                  <div class="msg-meta"><Avatar bot={b} size={24} state="" label={false} /><span class="msg-name">{b.name}</span><time>{hhmm(m.at)}</time>
                    {#if m.error}<span class="msg-flag"><Icon name="off" />Failed</span>{/if}</div>
                  <div class="msg-body prose">{@html rich(m.text)}</div>
                  {@render actions(m, true)}
                </div>
              {/if}
              {#if m.question}<QuestionCard botId={b.id} id={m.id} q={m.question} at={m.at} fresh={fresh(m)} />{/if}
            {/if}
          {/each}

          {#if tasks > 0}
            <div class="event" data-kind="run"><span class="spin" aria-hidden="true"></span><span><b>{tasks} {tasks === 1 ? "task" : "tasks"}</b> running for {b.name}</span>
              <button type="button" class="btn-ghost sm event-meta" onclick={() => move("panel", () => store.openDetails())}>See<Icon name="right" /></button></div>
          {/if}
          {#if b.working}
            <div class="msg bot live fresh">
              <div class="msg-meta"><Avatar bot={b} size={24} state="" label={false} /><span class="msg-name">{b.name}</span>
                <span class="tool"><Icon name="bolt" /><span>{b.status || "Working"}</span></span></div>
              <div class="msg-body prose">
                {#if draft}{@html withCaret(rich(draft))}{:else}<span class="typing" aria-hidden="true"><i></i><i></i><i></i></span>{/if}
              </div>
              <button type="button" class="btn-ghost sm stop" disabled={stop === true} onclick={() => store.stopRun(`chat-${b.id}`)}><Icon name="stop" /><span>{stop === true ? "Stopping…" : "Stop"}</span></button>
              {#if typeof stop === "string"}<p class="stop-error" role="alert">Couldn't stop: {stop}</p>{/if}
            </div>
          {/if}
        </div>
      {/if}
      <span class="sr-only" aria-live="polite">{b.working ? `${b.name} is working: ${b.status || "working"}` : ""}</span>
    </section>
    {#if away}<button type="button" class="jump" aria-label="Scroll to the newest message" onclick={down}><Icon name="down" /></button>{/if}
    <Composer />
  {:else}
    <p class="placeholder">{store.loadError ? `Can't reach the server: ${store.loadError}` : "Loading…"}</p>
  {/if}
</main>

<style>
  .who-text { display: grid; min-width: 0; }
  .away { position: relative; padding: 14px 44px 14px 16px; border-radius: var(--r-md); background: var(--bg-sunken); box-shadow: var(--edge); font-size: var(--t-sm); }
  .away h2 { margin: 0 0 6px; font-size: var(--t-sm); font-weight: var(--w-semi); } .away h2 span { font-weight: var(--w-reg); color: var(--fg-dim); }
  .away ul { margin: 0; padding-left: 18px; display: grid; gap: 2px; }
  .away-st { color: var(--fg-dim); font-size: var(--t-xs); } .away-st[data-st="failed"], .away-st[data-st="interrupted"] { color: var(--fail-ink); }
  .away-x { position: absolute; top: 8px; right: 8px; }
  .msg-actions { display: flex; gap: 2px; margin-left: 32px; }
  .msg.you .msg-actions { margin-left: 0; }
  :global(.messages button.act) { min-width: 28px; height: 28px; padding: 0 4px; display: inline-grid; place-items: center; border-radius: var(--r-xs); color: var(--fg-dim); font-size: var(--t-xs); font-weight: var(--w-semi); }
  :global(.messages button.act:hover:not(:disabled)) { background: var(--bg-hover); color: var(--fg); }
  :global(.messages button.act:disabled) { opacity: .5; }
  :global(.messages button.act .ic) { width: 16px; height: 16px; }
  :global(.messages button.act.is-done) { color: var(--live-ink); }
  @container main (max-width: 600px) { .msg-actions { margin-left: 0; } }
  .msg-body { overflow-wrap: anywhere; }
  .msg-body :global(pre) { overflow-wrap: normal; }
  :global(.messages button.copy) { width: 28px; height: 28px; display: grid; place-items: center; border-radius: var(--r-xs); color: var(--fg-dim); }
  :global(.messages button.copy:hover) { background: var(--bg-hover); color: var(--fg); }
  :global(.messages button.copy .ic) { width: 16px; height: 16px; }
  :global(.messages button.copy.is-done) { color: var(--live-ink); }
  :global(.messages pre button.copy) { position: absolute; top: 8px; right: 8px; }
  .msg.is-error .msg-body { color: var(--fail-ink); }
  .msg-flag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: var(--r-pill); background: var(--fail-soft); color: var(--fail-ink); font-size: var(--t-xs); font-weight: var(--w-semi); }
  .msg-flag :global(.ic) { width: 13px; height: 13px; }
  .peer .msg-body { padding: 10px 14px; margin-left: 32px; border-radius: var(--r-md); box-shadow: inset 0 0 0 1px var(--line); max-width: var(--measure); }
  .event[data-kind="routine"] :global(.ic) { color: var(--fg-dim); }
  .event .btn-ghost { gap: 2px; }
  .stop:disabled { opacity: .6; }
  .stop-error { margin: 0 0 0 32px; font-size: var(--t-sm); color: var(--fail-ink); }
  .typing { display: inline-flex; gap: 4px; vertical-align: middle; margin-right: 4px; }
  .typing i { width: 6px; height: 6px; border-radius: 50%; background: var(--fg-faint); }
  @media (prefers-reduced-motion: no-preference) {
    :global(html:not([data-motion-off])) .typing i { animation: hop 1.2s var(--ease-in-out) infinite; }
    :global(html:not([data-motion-off])) .typing i:nth-child(2) { animation-delay: .15s; }
    :global(html:not([data-motion-off])) .typing i:nth-child(3) { animation-delay: .3s; }
    :global(html:not([data-motion-off])) .jump { animation: rise var(--d-2) var(--ease-out); }
  }
  @keyframes hop { 0%, 60%, 100% { transform: translateY(0); opacity: .5; } 30% { transform: translateY(-4px); opacity: 1; } }
  @keyframes rise { from { transform: translateY(8px); opacity: 0; } }
  .jump { position: absolute; right: 50%; translate: 50% 0; bottom: calc(var(--dock-h, 120px) + 8px); z-index: 4; width: 36px; height: 36px; display: grid; place-items: center;
    border-radius: 50%; background: var(--bg-raised); color: var(--fg); box-shadow: var(--float); }
  .jump:hover { transform: translateY(-1px); }
  @container main (max-width: 600px) { .peer .msg-body { margin-left: 0; } .stop-error { margin-left: 0; } }
</style>
