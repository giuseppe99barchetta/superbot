<script lang="ts">
  // Developer A: the chat. Header, messages (Markdown, cards, events), the live answer, empty state, then the composer.
  import { tick, onDestroy } from "svelte";
  import { attachments, branchContext, codeBlocks, parseAttachments, userText } from "../lib/workspace.ts";
  import Attachments from "./Attachments.svelte";
  import { messageContext } from "../lib/api.ts";
  import { store, botState } from "../lib/store.svelte.ts";
  import { md } from "../lib/md.ts";
  import { isRef, linkRefs } from "../lib/recall.ts";
  import { progressLine, retryTarget } from "../lib/msg.ts";
  import { away as awayState, awayLines } from "../lib/away.svelte.ts";
  import { HARNESS_NAMES, modelName } from "../lib/format.ts";
  import { ICONS } from "../lib/icons.ts";
  import type { Message } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Composer from "./Composer.svelte";
  import Icon from "./Icon.svelte";
  import { ask } from "../lib/confirm.svelte.ts";
  import QuestionCard from "./QuestionCard.svelte";
  import { calm, move } from "../lib/motion.ts";
  import { downloadText } from "../lib/download.ts";

  const b = $derived(store.active);
  const bid = $derived(b?.id); // a string: effects that read it don't rerun when an update replaces the Bot object
  const recent = $derived(b ? store.messages[b.id] : undefined);
  let context = $state<Message[]>([]);
  const older = $derived(context.filter(m => m.botId === b?.id && m.id < (recent?.[0]?.id ?? Infinity)));
  const list = $derived(recent && older.length ? [...older, ...recent] : recent);
  const pins = $derived(store.pins.filter(p => p.bot === b?.id));
  let loading = $state(false);
  let dragging = $state(false);
  function drag(e: DragEvent) {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    dragging = true;
  }
  function drop(e: DragEvent) {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    dragging = false;
    if (!b) return;
    if (store.uploading[b.id] || ["busy", "unsure"].includes(store.sending[b.id]?.state ?? "")) {
      store.toast("Finish the current upload or send before adding files.");
      return;
    }
    store.attachFiles(b.id, Array.from(e.dataTransfer.files));
  }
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
  const rich = (text: string) => linkRefs(md(text)).replaceAll("<pre><code>", `<pre>${COPY}<code>`).replaceAll('<div class="table-wrap">', '<div class="table-wrap" tabindex="0" role="region" aria-label="Table">');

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
  // Progress lines need the task states: one light read of the last 24 h when the chat has some and none were read yet.
  $effect(() => { if (store.board === null && list?.some((m) => m.progress)) store.loadBoard(); });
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
  // Keyboard opens or closes: if you were at the bottom, stay there (`away` still holds the state from before the resize).
  $effect(() => {
    const vv = window.visualViewport;
    const follow = () => { if (!away) requestAnimationFrame(() => scroller && (scroller.scrollTop = scroller.scrollHeight)); };
    vv?.addEventListener("resize", follow);
    return () => vv?.removeEventListener("resize", follow);
  });
  // Like iMessage: dragging the messages (not a tap) closes the keyboard. The field's own scroll never reaches here.
  const closeKeyboard = () => { const a = document.activeElement; if (a instanceof HTMLTextAreaElement && a.closest(".composer")) a.blur(); };
  const down = () => scroller?.scrollTo({ top: scroller.scrollHeight, behavior: calm() ? "instant" : "smooth" });

  // ---- Focus: on a phone the chat replaces the list, so the focus goes to its Back button ----
  let backBtn = $state<HTMLButtonElement>();
  $effect(() => {
    if (store.phone && store.pane === "main" && store.view === "chat" && bid) tick().then(() => backBtn?.focus({ preventScroll: true }));
  });

  const gone = $derived(b ? awayState[b.id] : null);
  const goneLines = $derived(gone ? awayLines(gone) : []);
  const since = (ts: number) => (dayOf(ts) === dayOf(Date.now()) ? hhmm(ts) : new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" }) + " " + hhmm(ts));
  const retry = $derived(retryTarget(recent, !!b?.working));
  $effect(() => {
    void bid;
    context = [];
    dragging = false;
  });
  $effect(() => {
    const target = store.target;
    if (!target || target.bot !== b?.id || !recent || !scroller) return;
    const viewport = scroller;
    const { bot, id } = target;
    const archived = !recent.some(m => m.id === id);
    let cancelled = false;
    async function reveal() {
      try {
        if (archived) {
          loading = true;
          const rows = await messageContext(bot, id);
          if (cancelled) return;
          context = rows;
        }
        await tick();
        if (cancelled) return;
        const row = viewport.querySelector<HTMLElement>(`[data-mid="${id}"]`);
        if (!row) { store.toast("This message is no longer available."); return; }
        row.scrollIntoView({ block: row.offsetHeight > viewport.clientHeight ? "start" : "center", behavior: "instant" });
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
        row.classList.add("found");
        setTimeout(() => row.classList.remove("found"), 2600);
      } catch { if (!cancelled) store.toast("Couldn't load the message. Try again."); }
      finally { if (!cancelled) store.target = null; }
    }
    reveal();
    return () => { cancelled = true; loading = false; };
  });
  const done = (btn: HTMLElement) => {
    const label = btn.getAttribute("aria-label") ?? "";
    btn.classList.add("is-done"); btn.setAttribute("aria-label", "Copied"); btn.title = "Copied";
    setTimeout(() => { btn.classList.remove("is-done"); btn.setAttribute("aria-label", label); btn.title = "Copy"; }, 1200);
  };
  // Clipboard API needs a secure context; over plain HTTP fall back to a hidden textarea + execCommand.
  const legacyCopy = (text: string) => {
    const t = Object.assign(document.createElement("textarea"), { value: text });
    t.style.cssText = "position:fixed;opacity:0"; document.body.append(t); t.select();
    try { return document.execCommand("copy"); } finally { t.remove(); }
  };
  const copy = (btn: HTMLElement, text: string) =>
    (navigator.clipboard?.writeText(text) ?? Promise.reject()).catch(() => legacyCopy(text) || Promise.reject())
      .then(() => done(btn), () => store.toast("Couldn't copy: the browser said no."));

  // Copy a code block; and a message's actions: Copy (what you read), Copy Markdown, Quote, Retry. Icons turn into a check for a moment.
  let tapped = $state<number | null>(null);
  let menu = $state<number | null>(null); // message whose ">>" menu is open
  async function openMenu(e: MouseEvent, id: number) {
    const trigger = e.currentTarget as HTMLElement, wasOpen = menu === id;
    menu = wasOpen ? null : id;
    if (!wasOpen && e.detail === 0) { await tick(); trigger.parentElement?.querySelector<HTMLElement>("[role^=menuitem]")?.focus(); } // keyboard only: a tap keeps the composer's focus
  }
  function menuKey(e: KeyboardEvent) {
    const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[role^=menuitem]")], i = items.indexOf(document.activeElement as HTMLElement);
    const to = e.key === "ArrowDown" ? (i + 1) % items.length : e.key === "ArrowUp" ? (i - 1 + items.length) % items.length : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : -1;
    if (to >= 0) { e.preventDefault(); items[to].focus(); }
  }
  let speaking = $state<number | null>(null);
  const speech = window.speechSynthesis;
  onDestroy(() => { if (speaking) speech?.cancel(); });
  function speak(m: Message) {
    speech.cancel();
    if (speaking === m.id) { speaking = null; return; }
    const voice = new SpeechSynthesisUtterance(m.text);
    speaking = m.id;
    voice.onend = voice.onerror = () => { if (speaking === m.id) speaking = null; };
    speech.speak(voice);
  }
  function contextMenu(e: MouseEvent) {
    if (!(e.target instanceof Element) || e.target.closest("a, input, textarea, pre, button") || !window.getSelection()?.isCollapsed) return;
    const row = e.target.closest<HTMLElement>(".msg[data-mid]");
    if (!row) return;
    e.preventDefault();
    tapped = Number(row.dataset.mid);
    row.querySelector(".msg-actions")?.scrollIntoView({block:"nearest"});
  }
  function closeMenus(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    if (menu !== null) document.querySelector<HTMLElement>(`.msg[data-mid="${menu}"] .more`)?.focus();
    menu = tapped = null;
  }
  function toggleActions(e: MouseEvent) {
    const el = e.target;
    if (!(el instanceof Element)) return;
    if (menu !== null && !el.closest(".menu, .more")) menu = null;
    if (el.closest(".msg-actions")) return; // taps inside the bar keep it open
    const touch = ("pointerType" in e && e.pointerType === "touch") || matchMedia("(hover: none)").matches;
    const row = touch && !el.closest("button, a, input, select, textarea, summary") && window.getSelection()?.isCollapsed
      ? el.closest<HTMLElement>(".msg[data-mid]") : null;
    const id = row ? Number(row.dataset.mid) : null;
    tapped = tapped === id ? null : id;
  }
  async function click(e: MouseEvent) {
    const ref = (e.target as Element).closest<HTMLButtonElement>("button.ref");
    if (ref?.dataset.ref && isRef(ref.dataset.ref)) { store.openRef(ref.dataset.ref); return; }
    const act = (e.target as Element).closest<HTMLButtonElement>("button.act");
    if (act) {
      if (act.closest(".menu")) menu = null;
      const msg = act.closest<HTMLElement>("[data-mid]"), m = list?.find((x) => x.id === Number(msg?.dataset.mid));
      if (!msg || !m || !b) return;
      if (act.dataset.act === "copy") copy(act, msg.querySelector<HTMLElement>(".msg-body, .bubble")?.innerText ?? m.text);
      else if (act.dataset.act === "md") copy(act, m.text);
      else if (act.dataset.act === "pin") store.togglePin(b.id, m.id);
      else if (act.dataset.act === "speak") speak(m);
      else if (act.dataset.act === "preview") {
        store.file = null;
        store.artifact = codeBlocks(m)[0] ?? {name:"message-"+m.id+".md",text:m.text};
        store.workspace("Files");
      }
      else if (act.dataset.act === "branch" && await ask({ title: "Branch to a new Bot?", text: "The new Bot gets up to 20 messages as an editable draft. Nothing is sent until you review it.", ok: "Create branch" })) {
        try { await store.branch(b, branchContext(list ?? [],m.id)); }
        catch (error) { store.toast(String(error)); }
      }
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
  {@const pinned = pins.some(p => p.id === m.id)}
  {#each m.role === "user" ? [] : attachments(m.text,m.botId) as item}
    <button class="attachment btn" onclick={() => {store.artifact=null;store.file=item;store.workspace("Files");}}><Icon name="attach"/>{item.path.split("/").at(-1)}</button>
  {/each}
  <div class="msg-actions" class:tapped={tapped === m.id || menu === m.id} role="group" aria-label="Message actions">
    <button type="button" class="act" data-act="copy" aria-label="Copy message" title="Copy"><Icon name="copy" /></button>
    <button type="button" class="act" data-act="quote" aria-label="Quote" title="Quote"><Icon name="quote" /></button>
    {#if retry?.id === m.id}<button type="button" class="act" data-act="retry" aria-label="Retry" title="Retry" disabled={store.sending[b!.id]?.state === "busy"}><Icon name="retry" /></button>{/if}
    <button type="button" class="more" aria-label="More actions" title="More actions" aria-haspopup="menu" aria-expanded={menu === m.id} onclick={(e) => openMenu(e, m.id)}><Icon name="more" /></button>
    {#if menu === m.id}
      <div class="menu" role="menu" aria-label="More message actions" tabindex="-1" onkeydown={menuKey}>
        <button type="button" role="menuitemcheckbox" class="act" data-act="pin" aria-checked={pinned} title={pinned ? "Unpin message" : "Pin message"}><Icon name="pin" />{pinned ? "Unpin" : "Pin"}</button>
        {#if md}<button type="button" role="menuitem" class="act" data-act="md" title="Copy as Markdown"><Icon name="markdown" />Copy Markdown</button>
        <button type="button" role="menuitem" class="act" data-act="download" title="Download Markdown"><Icon name="download" />Download</button>
        <button type="button" role="menuitem" class="act" data-act="preview" title="Preview artifact"><Icon name="monitor" />Preview</button>{/if}
        {#if speech}<button type="button" role="menuitem" class="act" data-act="speak" title="Read aloud"><Icon name={speaking===m.id?"stop":"speak"}/>{speaking===m.id?"Stop reading":"Read aloud"}</button>{/if}
        {#if store.password}<button type="button" role="menuitem" class="act" data-act="branch" title="Branch to a new Bot"><Icon name="branch"/>Branch</button>{/if}
      </div>
    {/if}
  </div>
{/snippet}

<svelte:window onclick={toggleActions} onkeydown={closeMenus} />

<main class="main chat" id="main" ondragover={drag} ondrop={drop}
  ondragleave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) dragging = false; }}>
  {#if b}
    {#if dragging}<div class="drop-files"><Icon name="attach" /> Drop files to attach to {b.name}</div>{/if}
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
        {#if !b.primary}
          {@const favorite = store.favorites.includes(b.id)}
          <button class="btn-icon chat-pin" aria-label={favorite ? "Unpin chat" : "Pin chat"} title={favorite ? "Remove from favorites" : "Pin chat to favorites"} aria-pressed={favorite} onclick={() => store.toggleFavorite(b!.id)}><Icon name="star" /></button>
        {/if}
        <button type="button" class="btn-icon" aria-label="Search this chat" title="Search this chat" onclick={() => move("view", () => store.openSearch(b!.id))}><Icon name="search" /></button>
        <span class="chip-quiet hide-narrow">{HARNESS_NAMES[b.harness] ?? b.harness}{b.model ? ` · ${modelName(b.model)}` : ""}{b.effort ? ` · ${b.effort}` : ""}</span>
        <button type="button" class="btn-ghost hide-narrow" aria-pressed={store.panel === "screen"} onclick={() => move("panel", () => store.toggleScreen())}><Icon name="monitor" /><span>Screen</span></button>
        <button type="button" class="btn-icon" aria-label="Details" title="Details" aria-pressed={store.panel === "details"} onclick={() => move("panel", () => store.toggleDetails())}><Icon name="panel" /></button>
      </span>
    </header>
    {#key b.id}
    {#if pins.length}
      <details class="pins">
        <summary><Icon name="pin" /> {pins.length} pinned {pins.length === 1 ? "message" : "messages"} <Icon name="down" /></summary>
        {#each pins as pin (pin.id)}
          {@const message = list?.find(m => m.id === pin.id)}
          <div>
            <button onclick={(e) => { e.currentTarget.closest("details")!.open = false; store.target = pin; }}>{(message && userText(message.text)) || `Earlier message #${pin.id}`}</button>
            <button class="btn-icon" aria-label="Unpin message" onclick={() => store.togglePin(pin.bot, pin.id)}><Icon name="close" /></button>
          </div>
        {/each}
      </details>
    {/if}
    {/key}
    {#if loading}<p class="day" role="status">Loading earlier messages…</p>{/if}

    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <section class="messages" class:empty-wrap={list && !list.length && !b.working} aria-label="Conversation with {b.name}" bind:this={scroller}
      onscroll={() => (away = !atBottom())} ontouchmove={closeKeyboard} onclick={click} oncontextmenu={contextMenu}>
      {#if store.loadError && !list}<p class="placeholder">Can't reach the server: {store.loadError}</p>
      {:else if !list}<div class="skeleton" role="status" aria-label="Loading conversation"></div>
      {:else if !list.length && !b.working}
        <div class="empty-state">
          <div class="empty-av"><Avatar bot={b} size={112} label={false} /></div>
          <h1>{b.name} is ready.</h1>
          <p>It has its own computer and works on its own. Give it a job once, then hand it tasks. Risky steps come to <b>Today</b> first.</p>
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
            {#if older.length && i === older.length}<div class="day">Recent messages</div>{/if}
            {#if i === 0 || dayOf(m.at) !== dayOf(list[i - 1].at)}<div class="day"><span>{dayLabel(m.at)}</span></div>{/if}
            {#if m.role === "user"}
              {@const u = parseAttachments(m.text, m.botId)}
              <div class="msg you" class:fresh={fresh(m)} data-mid={m.id}>{#if u.items.length}<Attachments items={u.items} />{/if}{#if u.text || !u.items.length}<div class="bubble prose">{#each u.text.split("\n") as line, j (j)}{#if j}<br />{/if}{line}{/each}</div>{/if}<time datetime={new Date(m.at).toISOString()}>{hhmm(m.at)}</time>{@render actions(m, false)}</div>
            {:else if m.role === "routine"}
              <div class="event" data-mid={m.id} data-kind="routine" class:fresh={fresh(m)}><Icon name="routine" /><span><b>Routine</b> · {m.text}</span><span class="event-meta">{hhmm(m.at)}</span></div>
            {:else if m.role === "peer" || m.role === "reply"}
              {@const who = from(m)}
              <div class="msg bot peer" class:fresh={fresh(m)} data-mid={m.id}>
                <div class="msg-meta">{#if who}<Avatar bot={who} size={24} state="" label={false} />{/if}<span class="msg-name">{m.role === "peer" ? "From" : "Reply from"} {who?.name ?? "another Bot"}</span><time>{hhmm(m.at)}</time></div>
                <div class="msg-body prose">{@html rich(m.text)}</div>
                {@render actions(m, true)}
              </div>
            {:else if m.progress}
              {#if list[i - 1]?.progress !== true || list[i - 1].replyTo !== m.replyTo}
                
                {@const pl = progressLine(m.replyTo == null ? undefined : store.taskStatus[m.replyTo])}
                <div class="event" data-kind="task">{#if pl.spin}<span class="spin" aria-hidden="true"></span>{:else}<Icon name={pl.icon} />{/if}<span><b>Task #{m.replyTo}</b> · {pl.text}</span><span class="event-meta">{hhmm(m.at)}</span></div>
              {/if}
              <div class="msg bot progress" class:is-error={m.error}>
                <div class="msg-body prose">{@html rich(m.text)}</div>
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
  .drop-files { position: absolute; inset: 12px; z-index: 8; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px;
    background: color-mix(in oklch, var(--bg-raised) 90%, transparent); backdrop-filter: blur(6px); border: 1px dashed var(--fg-dim);
    border-radius: var(--r-lg); font-weight: var(--w-semi); pointer-events: none; }
  .pins { flex: none; max-height: 28%; overflow: auto; border-bottom: 1px solid var(--line); font-size: var(--t-sm); }
  .pins summary, .pins div { display: flex; align-items: center; gap: 8px; max-width: 800px; margin: auto; padding: 0 20px; }
  .pins summary { min-height: 38px; color: var(--fg-dim); cursor: pointer; font-weight: var(--w-med); }
  .pins summary :global(svg) { width: 16px; }
  .pins summary :global(svg:last-child) { margin-left: auto; }
  .pins[open] summary :global(svg:last-child) { transform: rotate(180deg); }
  .pins div button:first-child { flex: 1; text-align: left; padding: 10px 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pins div:hover { background: var(--bg-hover); }
  .msg-actions button[aria-checked="true"] :global(svg) { fill: currentColor; }
  .messages :global(.found) { border-radius: var(--r-sm); outline: 2px solid var(--fg-faint); outline-offset: 4px; background: var(--bg-hover); }
  .who-text { display: grid; min-width: 0; }
  .chat-name, .chat-status { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .chat-pin[aria-pressed="true"] :global(svg) { fill: currentColor; }
  @container main (max-width: 360px) { .chat-pin { display: none; } }
  .away { position: relative; padding: 14px 44px 14px 16px; border-radius: var(--r-md); background: var(--bg-sunken); box-shadow: var(--edge); font-size: var(--t-sm); }
  .away h2 { margin: 0 0 6px; font-size: var(--t-sm); font-weight: var(--w-semi); } .away h2 span { font-weight: var(--w-reg); color: var(--fg-dim); }
  .away ul { margin: 0; padding-left: 18px; display: grid; gap: 2px; }
  .away-st { color: var(--fg-dim); font-size: var(--t-xs); } .away-st[data-st="failed"], .away-st[data-st="interrupted"] { color: var(--fail-ink); }
  .away-x { position: absolute; top: 8px; right: 8px; }
  .attachment { justify-self:start; max-width:100%; overflow-wrap:anywhere; }
  .msg { position:relative; }
  /* Overlay on the message's top corner: out of the flow, so it never moves text or adds height. */
  .msg-actions { position:absolute; top:-8px; right:0; z-index:2; display:flex; padding:2px; border-radius:var(--r-md);
    background:var(--bg-raised); box-shadow:var(--edge),var(--lift); opacity:0; pointer-events:none; transition:opacity var(--motion-press); }
  .msg.you .msg-actions { top:auto; bottom:calc(100% - 6px); } /* above the short bubble, not over its text */
  .thread { padding-bottom:40px; }
  .msg-actions.tapped, .msg-actions:focus-within:has(:focus-visible) { opacity: 1; pointer-events: auto; }
  @media (hover: hover) {
    .msg:hover .msg-actions, .msg-actions:focus-within { opacity: 1; pointer-events: auto; }
  }
  .menu { position:absolute; top:calc(100% + 4px); right:0; min-width:180px; max-width:calc(100vw - 32px); display:grid; padding:4px; border-radius:var(--r-md);
    background:var(--bg-raised); box-shadow:var(--edge),var(--lift); }
  :global(.messages .menu button.act) { justify-content:start; display:flex; align-items:center; gap:10px; min-height:36px; padding:0 10px; white-space:nowrap; }
  .msg-actions .more { min-width:28px; height:28px; display:inline-grid; place-items:center; border-radius:var(--r-xs); color:var(--fg-dim); }
  .msg-actions .more:hover { background: var(--bg-hover); color: var(--fg); }
  .msg-actions .more :global(.ic) { width:16px; height:16px; }
  @media (pointer: coarse) {
    :global(.messages .msg-actions button.act), .msg-actions .more { min-width:44px; height:44px; }
    :global(.messages .menu button.act) { min-height:44px; }
  }
  :global(.messages button.act:hover:not(:disabled)) { background: var(--bg-hover); color: var(--fg); }
  :global(.messages button.act:disabled) { opacity: .5; }
  :global(.messages button.act .ic) { width: 16px; height: 16px; }
  :global(.messages button.act.is-done) { color: var(--live-ink); }
  .msg-body { overflow-wrap: anywhere; }
  .msg-body :global(pre) { overflow-wrap: normal; }
  :global(.messages button.copy) { width: 28px; height: 28px; display: grid; place-items: center; border-radius: var(--r-xs); color: var(--fg-dim); }
  :global(.messages button.copy:hover) { background: var(--bg-hover); color: var(--fg); }
  :global(.messages button.copy .ic) { width: 16px; height: 16px; }
  :global(.messages button.copy.is-done) { color: var(--live-ink); }
  :global(.messages pre) { padding-top: 40px; } /* its own row: Copy never covers the first line */
  :global(.messages pre button.copy) { position: absolute; top: 6px; right: 8px; }
  .msg.is-error .msg-body { color: var(--fail-ink); }
  .msg-flag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: var(--r-pill); background: var(--fail-soft); color: var(--fail-ink); font-size: var(--t-xs); font-weight: var(--w-semi); }
  .msg-flag :global(.ic) { width: 13px; height: 13px; }
  /* Work in progress: quieter than an answer, a rule on the left groups the bubbles of one task. */
  .progress .msg-body { margin-left: 32px; padding: 4px 0 4px 12px; border-left: 2px solid var(--line); color: var(--fg-dim); font-size: var(--t-sm); max-width: var(--measure); }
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
