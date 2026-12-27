<script lang="ts">
  // Developer A: the chat. Header, messages (Markdown, cards, events), the live answer, empty state, then the composer.
  import { tick, onDestroy, untrack } from "svelte";
  import { attachments, branchContext, codeBlocks, parseAttachments, plainText, withoutFiles, type Resource } from "../lib/workspace.ts";
  import Attachments from "./Attachments.svelte";
  import { messageContext, screenOn } from "../lib/api.ts";
  import { store, botState } from "../lib/store.svelte.ts";
  import { md } from "../lib/md.ts";
  import { isRef, linkRefs } from "../lib/recall.ts";
  import { newSince, progressLine, retries } from "../lib/msg.ts";
  import { away as awayState, awayLines } from "../lib/away.svelte.ts";
  import { HARNESS_NAMES, modelName } from "../lib/format.ts";
  import { retryIn } from "../lib/cron.ts";
  import { ICONS } from "../lib/icons.ts";
  import type { Message } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Composer from "./Composer.svelte";
  import Icon from "./Icon.svelte";
  import Notes from "./Notes.svelte";
  import { ask } from "../lib/confirm.svelte.ts";
  import QuestionCard from "./QuestionCard.svelte";
  import Steps from "./Steps.svelte";
  import ThreadMenu from "./ThreadMenu.svelte";
  import ThreadStrip from "./ThreadStrip.svelte";
  import { WORD, folded, segments } from "../lib/threads.ts";
  import { money } from "../lib/format.ts";
  import { calm, move, play } from "../lib/motion.ts";
  import { downloadText } from "../lib/download.ts";

  const b = $derived(store.active);
  const bid = $derived(b?.id); // a string: effects that read it don't rerun when an update replaces the Bot object
  const recent = $derived(b ? store.messages[b.id] : undefined);
  let context = $state<Message[]>([]);
  const older = $derived(context.filter(m => m.botId === b?.id && m.id < (recent?.[0]?.id ?? Infinity)));
  const list = $derived(recent && older.length ? [...older, ...recent] : recent);
  // ---- Threads (ADR 0020). With fewer than two there is nothing to tell apart, and the chat looks as it always did. ----
  const only = $derived(store.only);
  const grouped = $derived(only !== null || store.threadList.length > 1);
  const shown = $derived.by(() => {
    if (!list || only === null) return list;
    const all = new Map((store.onlyList ?? []).concat(list.filter(store.shows)).map((m) => [m.id, m])); // the chat's own copy is the live one
    return [...all.values()].sort((x, y) => x.id - y.id);
  });
  const current = $derived(typeof only === "number" ? store.threadList.find((x) => x.t.id === only) : undefined);
  const threadOf = $derived(new Map(store.threadList.map((x) => [x.t.id, x])));
  const elsewhere = $derived(only !== null && b?.working && b.thread != null && b.thread !== only && !(only === "routines" && store.isRoutine(b.thread)) ? b.thread : null);
  const others = $derived(typeof only === "number" ? store.cards.filter((c) => c.thread === only && c.botId !== b?.id) : []); // cards of the Bots it was handed to
  // Which rows fold is decided when the chat (or a thread alone) opens: what comes while you read stays open.
  let foldAll = $state.raw(new Set<number>()), foldOnly = $state.raw(new Set<number>()), foldFor = "";
  $effect.pre(() => {
    const key = only === null ? "" : `${only}:${!!store.onlyList}`;
    if (key !== foldFor) untrack(() => { foldFor = key; if (key) foldOnly = folded(shown ?? []); });
  });
  const segs = $derived(segments(shown ?? [], !grouped ? new Set() : only === null ? foldAll : foldOnly,
    { split: grouped, cut: older.length ? recent?.[0]?.id : undefined, live: grouped && b?.working && elsewhere === null ? b.thread ?? undefined : undefined }));
  const liveApart = $derived(!!b?.working && elsewhere === null && !segs.at(-1)?.live); // its thread isn't known, or there is only one
  let openSteps = $state<Record<string, boolean>>({}); // what the user opened or closed, per view
  let head = $state<HTMLElement>(), main = $state<HTMLElement>(), stream = $state<HTMLElement>();
  let place: { bot: string; top: number; k?: string } | null = null; // where you were before a thread alone
  let said = $state("");
  /** Shows a thread alone; the same one again, or null, shows everything. */
  async function pick(v: number | "routines" | null, toHead = false) {
    const next = v === only ? null : v;
    if (only === null && next !== null && scroller && b) place = { bot: b.id, top: scroller.scrollTop, k: (document.activeElement?.closest("[data-k]") as HTMLElement | null)?.dataset.k };
    store.showThread(next);
    await tick();
    if (next !== null && toHead) head?.focus({ preventScroll: true });
  }
  // Which message is moving, set by its button right before the menu opens.
  let moving = $state.raw<{ id: number; all: boolean; at: { btn: HTMLElement; thread: number; split: boolean } }>();
  const toMove = (e: MouseEvent, m: { id: number; thread: number }, all = false) => (moving = { id: m.id, all, at: { btn: e.currentTarget as HTMLElement, thread: m.thread, split: !all && m.id !== m.thread } });
  const write = async () => { await tick(); document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(); };
  let was: typeof only = null;
  $effect(() => {
    if (only === was) return;
    was = only;
    said = only === null ? "All messages" : `Only ${only === "routines" ? "routines" : untrack(() => store.threadTitle(only))}`;
    if (stream) play(stream, [{ opacity: 0 }, { opacity: 1 }], 120);
  });
  const lastAnswer = $derived(list?.filter((m) => m.role === "bot" && !m.progress).at(-1));
  $effect(() => { if (grouped && lastAnswer && fresh(lastAnswer)) said = `New answer in ${untrack(() => store.threadTitle(lastAnswer.thread))}`; });

  const pins = $derived(store.pins.filter(p => p.bot === b?.id));
  let loading = $state(false);
  let dragging = $state(false);
  // On a phone the header has Screen only when there is something on it, in the place of the star (Details has it too): asked when the chat opens, when a run starts or ends, and now and then while one works: a screen comes on when a command first needs it.
  let lit = $state(false);
  const runs = $derived(b?.active ?? 0), here = $derived(store.phone && store.chatVisible());
  $effect(() => {
    const id = bid, busy = runs > 0;
    if (!here || !id) return;
    let old = false;
    const look = () => screenOn(id).then((on) => { if (!old) lit = on; });
    look();
    const timer = busy ? setInterval(() => { if (!document.hidden && !lit) look(); }, 15_000) : undefined;
    return () => { old = true; clearInterval(timer); };
  });
  $effect(() => { void bid; lit = false; });
  function drag(e: DragEvent) {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    dragging = true;
  }
  function drop(e: DragEvent) {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    dragging = false;
    if (b) store.attachFiles(b.id, Array.from(e.dataTransfer.files));
  }
  const st = $derived(b ? botState(b) : "");
  const draft = $derived(b?.working ? store.drafts[b.id] : undefined);
  // The seconds to the next try tick only while there are some.
  let now = $state(Date.now());
  $effect(() => { if (!b?.retryAt) return; now = Date.now(); const t = setInterval(() => (now = Date.now()), 1000); return () => clearInterval(t); });
  const wait = $derived(retryIn(b?.retryAt, now));
  const tasks = $derived(b ? b.active - (b.working ? 1 : 0) - (b.aside?.length ?? 0) : 0); // runs besides the chat's: its workers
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
  const rich = (text: string) => linkRefs(md(withoutFiles(text))).replaceAll("<pre><code>", `<pre>${COPY}<code>`).replaceAll('<div class="table-wrap">', '<div class="table-wrap" tabindex="0" role="region" aria-label="Table">');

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
  let laid = "", top = 0; // the chat's size, and where it was, when `away` was last looked at
  const room = () => `${scroller?.clientWidth}x${scroller?.clientHeight}`;
  const look = () => { away = !atBottom(); top = scroller?.scrollTop ?? 0; };
  let shownFor: string | null = null;
  const atBottom = () => !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  // Messages that arrive while the chat is open slide in; the history you open does not.
  let known = new Set<Message["id"]>(), knownFor: string | null = null;
  // Progress lines need the task states: one light read of the last 24 h when the chat has some and none were read yet.
  $effect(() => { if (store.board === null && list?.some((m) => m.progress)) store.loadBoard(); });
  $effect.pre(() => { if (b && list && knownFor !== b.id) { known = new Set(list.map((m) => m.id)); knownFor = b.id; foldAll = folded(untrack(() => list)); openSteps = {}; } });
  $effect(() => { if (store.phone && store.pane === "list") knownFor = null; }); // the phone's list covers the chat: coming back opens it again
  const fresh = (m: Message) => knownFor === b?.id && !known.has(m.id);
  const viewKey = $derived(`${bid}:${only ?? ""}:${!!store.onlyList}`);
  // What you haven't read is read from its start: the chat goes there when it opens, or if it came while you didn't see the chat.
  let unseen: { bot: string; at: number } | null = null, looking = Date.now();
  const covered = $derived(store.phone && store.pane === "list");
  $effect.pre(() => {
    const at = b?.unread ? b.seenAt : null;
    if (b && at != null) unseen = { bot: b.id, at };
    else if (unseen?.bot !== bid || covered || shownFor === viewKey) unseen = null; // else read a moment before it shows
  });
  /** How far down the first unread message is, a little under the top; null: nothing to go to. */
  function unreadTop(opening: boolean) {
    if (!scroller || !shown || only !== null || unseen?.bot !== bid || store.target?.bot === bid) return null;
    for (const m of newSince(shown, unseen!.at)) {
      const row = scroller.querySelector(`[data-mid="${m.id}"]`) ?? scroller.querySelector(`#ask-${m.id}`)?.closest("article");
      if (!row) continue;
      if (!opening && !covered && !document.hidden && m.at >= looking) return null; // it came under your eyes
      return scroller.scrollTop + (row.closest("details:not([open])") ?? row).getBoundingClientRect().top - scroller.getBoundingClientRect().top - 48;
    }
    return null;
  }
  let stick = true;
  $effect.pre(() => {
    void [shown?.length, draft, b?.working, tasks, b?.aside?.length, grouped]; // what grows the thread
    stick = atBottom() || shownFor !== viewKey;
  });
  $effect(() => {
    void [shown?.length, draft, b?.working, tasks, b?.aside?.length, grouped];
    if (!scroller || !list) return;
    const unread = stick || covered ? untrack(() => unreadTop(shownFor !== viewKey)) : null;
    if (shownFor !== viewKey && only === null && place?.bot === bid) { // everything again: back where you were
      scroller.scrollTop = place!.top;
      if (document.activeElement === document.body) (main?.querySelector<HTMLElement>(`[data-k="${place!.k ?? "all"}"]`) ?? main?.querySelector<HTMLElement>('[data-k="all"]'))?.focus({ preventScroll: true });
      place = null;
    } else if (shownFor !== viewKey && (only === "routines" || untrack(() => current?.st) === "done")) scroller.scrollTop = 0; // a closed thread is read from its start
    else if (unread !== null) scroller.scrollTop = unread;
    else if (stick) scroller.scrollTop = scroller.scrollHeight;
    shownFor = viewKey;
    look();
  });
  // Earlier messages come in above what you read: it stays where it is on the screen (by hand: Safari has no scroll anchoring), and as open as it was.
  let oldest: { bot: string; id: number } | null = null, held: { id: number; top: number; focus: boolean } | null = null;
  const rowTop = (r: Element) => r.getBoundingClientRect().top;
  $effect.pre(() => {
    const id = recent?.[0]?.id, was = oldest && oldest.bot === bid ? oldest.id : undefined;
    oldest = bid && id !== undefined ? { bot: bid, id } : null;
    if (id === undefined || was === undefined || id >= was) return;
    untrack(() => {
      const edge = scroller?.querySelector(`[data-mid="${was}"]`), steps = edge?.closest("details");
      for (const m of recent!) if (m.id < was) known.add(m.id);
      foldAll = new Set([...foldAll, ...[...folded(recent!)].filter((x) => x < was)]);
      if (edge && !steps) foldAll.delete(was); // a step alone, shown in full
      if (steps?.open) { const k = segs.flatMap((s) => s.blocks).find((k) => k.rows.some((m) => m.id === was)); if (k) openSteps[`-${k.key}`] = true; } // its block starts earlier now
      const row = [...scroller?.querySelectorAll<HTMLElement>("[data-mid]") ?? []].find((r) => Number(r.dataset.mid) >= was && !r.closest("details:not([open])"));
      held = row ? { id: Number(row.dataset.mid), top: rowTop(row), focus: !!document.activeElement?.closest(".earlier") } : null;
      said = `Earlier messages loaded, back to ${since(recent![0].at)}`;
    });
  });
  $effect(() => {
    void recent?.[0]?.id;
    const row = held && scroller?.querySelector<HTMLElement>(`[data-mid="${held.id}"]`);
    if (row) {
      scroller!.scrollTop += rowTop(row) - held!.top;
      if (held!.focus) { row.tabIndex = -1; row.focus({ preventScroll: true }); } // not on the button: it is far up now, or gone
      look();
    }
    held = null;
  });
  // Keyboard opens or closes: if you were at the bottom, stay there (`away` still holds the state from before the resize).
  $effect(() => {
    const vv = window.visualViewport;
    const follow = () => { if (!away) requestAnimationFrame(() => scroller && (scroller.scrollTop = scroller.scrollHeight)); };
    vv?.addEventListener("resize", follow);
    // The same when a column beside opens, closes or is dragged: narrower, the text is longer. At once, so nothing is seen to jump.
    const ro = new ResizeObserver(() => {
      laid = room();
      if (!scroller || away || (!atBottom() && scroller.scrollTop < top)) return; // the last: just moved up, to a message, and not told yet
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight >= 1) scroller.scrollTop = scroller.scrollHeight;
      look();
    });
    if (scroller) ro.observe(scroller);
    return () => { vv?.removeEventListener("resize", follow); ro.disconnect(); };
  });
  // Like iMessage: dragging the messages (not a tap) closes the keyboard. The field's own scroll never reaches here.
  const closeKeyboard = () => { const a = document.activeElement; if (a instanceof HTMLTextAreaElement && a.closest(".composer")) a.blur(); };
  const down = () => scroller?.scrollTo({ top: scroller.scrollHeight, behavior: calm() ? "instant" : "smooth" });

  // ---- Focus: on a phone the chat replaces the list, so the focus goes to its Back button ----
  let backBtn = $state<HTMLButtonElement>();
  $effect(() => {
    if (store.phone && store.pane === "main" && store.view === "chat" && bid) tick().then(() => { if (!main?.contains(document.activeElement)) backBtn?.focus({ preventScroll: true }); }); // unless a panel that closed gave it back to what opened it
  });

  const gone = $derived(b ? awayState[b.id] : null);
  const goneLines = $derived(gone ? awayLines(gone) : []);
  const since = (ts: number) => (dayOf(ts) === dayOf(Date.now()) ? hhmm(ts) : new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" }) + " " + hhmm(ts));
  // From what is loaded down to the newest, not from the pages around an old message: there a request that went again could be missing.
  const retry = $derived(retries(recent && [...new Map([...(store.onlyList ?? []), ...recent].map((m) => [m.id, m])).values()].sort((x, y) => x.id - y.id), !!b?.working));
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
        const steps = row.closest("details");
        if (steps) steps.open = true;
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
    const voice = new SpeechSynthesisUtterance(plainText(m.text));
    speaking = m.id;
    voice.onend = voice.onerror = () => { if (speaking === m.id) speaking = null; };
    speech.speak(voice);
  }
  function contextMenu(e: MouseEvent) {
    if (!(e.target instanceof Element) || e.target.closest("a, input, textarea, pre, button, dialog") || !window.getSelection()?.isCollapsed) return;
    const row = e.target.closest<HTMLElement>(".msg[data-mid]");
    if (!row) return;
    e.preventDefault();
    tapped = Number(row.dataset.mid);
    row.querySelector(".msg-actions")?.scrollIntoView({block:"nearest"});
  }
  function closeMenus(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    if (menu !== null || tapped !== null) {
      if (menu !== null) document.querySelector<HTMLElement>(`.msg[data-mid="${menu}"] .more`)?.focus();
      menu = tapped = null;
      return;
    }
    // Then the thread shown alone, then where the message goes. Never the text.
    if (e.defaultPrevented || e.isComposing || !b || document.querySelector("dialog[open], :popover-open") || (store.panel && !main?.contains(document.activeElement))) return;
    if (only !== null) { e.preventDefault(); store.showThread(null); }
    else if (store.toOf(b.id) !== null) { e.preventDefault(); store.aim(null); said = "New thread"; write(); }
  }
  function toggleActions(e: MouseEvent) {
    const el = e.target;
    if (!(el instanceof Element)) return;
    if (menu !== null && !el.closest(".menu, .more")) menu = null;
    if (el.closest(".msg-actions")) return; // taps inside the bar keep it open
    const touch = ("pointerType" in e && e.pointerType === "touch") || matchMedia("(hover: none)").matches;
    const row = touch && !el.closest("button, a, input, select, textarea, summary, dialog") && window.getSelection()?.isCollapsed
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
      const msg = act.closest<HTMLElement>("[data-mid]"), m = shown?.find((x) => x.id === Number(msg?.dataset.mid));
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
        try { await store.branch(b, branchContext((shown ?? []).filter((x) => !grouped || x.thread === m.thread), m.id)); }
        catch (error) { store.toast(String(error)); }
      }
      else if (act.dataset.act === "download") downloadText(`message-${m.id}.md`, m.text);
      else if (act.dataset.act === "quote") { if (store.addQuote(m.text, m.thread)) write(); }
      else if (act.dataset.act === "reply") { store.aim(m.thread); write(); }
      else if (act.dataset.act === "only") pick(m.thread, true);
      else if (act.dataset.act === "retry") { const q = retry.get(m.id); if (q) await store.retryText(b.id, q.text, q.thread); }
      return;
    }
    const btn = (e.target as Element).closest<HTMLButtonElement>("button.copy");
    if (!btn) return;
    copy(btn, btn.parentElement?.querySelector("code")?.textContent ?? "");
  }
  const openFile = (file: Resource) => { store.artifact = null; store.file = file; store.workspace("Files"); };
  const from = (m: Message) => store.bot(m.fromBot);
  $effect(() => { if (b) store.wantNotes(b.id); });
  /** A question the server no longer counts as open: the user wrote instead of choosing. Its list has the oldest 20. */
  const isClosed = (m: Message) => !m.question!.approval && !b!.pending.some((c) => c.id === m.id) && (b!.pending.length < 20 || m.id < b!.pending.at(-1)!.id);
</script>

{#snippet actions(m: Message, md: boolean)}
  {@const pinned = pins.some(p => p.id === m.id)}
  {@const files = m.role === "user" ? [] : attachments(m.text, m.botId)}
  {#if files.length}<Attachments items={files.map((res) => ({ name: res.path.split("/")[1], res }))} open={openFile} beside />{/if}
  <div class="msg-actions" class:tapped={tapped === m.id || menu === m.id} role="group" aria-label="Message actions">
    <button type="button" class="act" data-act="copy" aria-label="Copy message" title="Copy"><Icon name="copy" /></button>
    <button type="button" class="act" data-act="reply" aria-label="Reply in this thread" title="Reply in this thread"><Icon name="reply" /></button>
    <button type="button" class="act" data-act="quote" aria-label="Quote" title="Quote"><Icon name="quote" /></button>
    {#if retry.has(m.id) && !m.error}<button type="button" class="act" data-act="retry" aria-label="Retry" title="Retry" disabled={store.sending[b!.id]?.state === "busy"}><Icon name="retry" /></button>{/if}
    <button type="button" class="more" aria-label="More actions" title="More actions" aria-haspopup="menu" aria-expanded={menu === m.id} onclick={(e) => openMenu(e, m.id)}><Icon name="more" /></button>
    {#if menu === m.id}
      <div class="menu" role="menu" aria-label="More message actions" tabindex="-1" onkeydown={menuKey}>
        {#if grouped && only !== m.thread && threadOf.has(m.thread)}<button type="button" role="menuitem" class="act" data-act="only" title="Show only this thread"><Icon name="filter" />Show only this thread</button>{/if}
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

<!-- What you noted to the run that worked on this message, once it is over: until then it shows by the live answer. -->
{#snippet noted(m: Message)}
  {#if b!.run !== m.id && (store.noteDrafts[m.id]?.text || store.notes[b!.id]?.some((n) => n.run === m.id && n.next === null))}<div class="noted"><Notes run={m.id} bot={b!} chat running={store.aside(b!, m.id)} steers={store.aside(b!, m.id) && !!b!.steers} thread={m.thread} /></div>{/if}
{/snippet}

<!-- "In: title · Move": over what the user wrote, and where a thread goes on. -->
{#snippet belongs(thread: number, key: string, m?: Message)}
  {@const th = threadOf.get(thread)}
  {@const mine = m?.role === "user"}
  {#if th && (grouped || (m && m.id !== thread))}
    <div class="th-in" class:mine style:--th="var(--th-{th.color})">
      {#if only === null}<button type="button" class="th-label" data-k={key} title="Show only this thread" onclick={() => pick(thread, true)}><i class="knot" class:hollow={m?.id !== thread} aria-hidden="true"></i><span class="th-t"><span class="th-s">In:</span> {th.t.title || "Untitled"}</span>{#if !mine}<span class="th-s" data-st={th.st}>{WORD[th.st]}</span>{/if}</button>{/if}
      {#if m && th.t.botId === b!.id}{#if only === null}<span class="th-s" aria-hidden="true">·</span>{/if}<button type="button" class="th-move" popovertarget="th-menu-move" aria-haspopup="dialog" aria-label="Move to another thread" onclick={(e) => toMove(e, m)}>Move</button>{/if}
    </div>
  {/if}
{/snippet}

{#snippet earlier()}
  {@const past = only === null ? store.past[b!.id] : undefined}
  {#if past?.more}
    <div class="earlier"><button type="button" class="btn-ghost" aria-disabled={!!past.busy} data-busy={!!past.busy} onclick={() => store.loadEarlier(b!.id)}><Icon name="up" /><span>{past.busy ? "Loading…" : "Load earlier"}</span></button></div>
  {:else if past?.from != null}<div class="day">This is the start</div>{/if}
{/snippet}

{#snippet message(m: Message, prev: Message | undefined)}
  {#if m.role === "user"}
    {@render belongs(m.thread, `m-${m.id}`, m)}
    {@const u = parseAttachments(m.text, m.botId)}
    <div class="msg you" class:fresh={fresh(m)} data-mid={m.id}>{#if u.items.length}<Attachments items={u.items} beside />{/if}{#if u.text || !u.items.length}<div class="bubble prose">{#each u.text.split("\n") as line, j (j)}{#if j}<br />{/if}{line}{/each}</div>{/if}<time datetime={new Date(m.at).toISOString()}>{hhmm(m.at)}</time>{@render actions(m, false)}</div>
    {@render noted(m)}
  {:else if m.role === "routine"}
    <div class="event" data-mid={m.id} data-kind="routine" class:fresh={fresh(m)}><Icon name="routine" /><span><b>Routine</b> · {m.text}</span><span class="event-meta">{hhmm(m.at)}</span></div>
    {@render noted(m)}
  {:else if m.role === "peer" || m.role === "reply"}
    {@const who = from(m)}
    <div class="msg bot peer" class:is-error={m.error} class:fresh={fresh(m)} data-mid={m.id}>
      <div class="msg-meta">{#if who}<Avatar bot={who} size={24} state="" label={false} />{/if}<span class="msg-name">{m.role === "peer" ? "From" : "Reply from"} {who?.name ?? (m.role === "reply" && !m.fromBot ? "a meeting" : "another Bot")}</span><time>{hhmm(m.at)}</time>
        {#if m.error}<span class="msg-flag"><Icon name="off" />Failed</span>{/if}</div>
      <div class="msg-body prose">{@html rich(m.text)}</div>
      {@render actions(m, true)}
    </div>
    {@render noted(m)}
  {:else if m.progress}
    {#if prev?.progress !== true || prev.replyTo !== m.replyTo}
      {@const pl = progressLine(m.replyTo == null ? undefined : store.taskStatus[m.replyTo])}
      <div class="event" data-kind="task">{#if pl.spin}<span class="spin" aria-hidden="true"></span>{:else}<Icon name={pl.icon} />{/if}<span><b>Task #{m.replyTo}</b> · {pl.text}</span><span class="event-meta">{hhmm(m.at)}</span></div>
    {/if}
    <div class="msg bot progress" class:is-error={m.error}>
      <div class="msg-body prose">{@html rich(m.text)}</div>
    </div>
  {:else}
    {#if m.text}
      <div class="msg bot" class:is-error={m.error} class:fresh={fresh(m)} data-mid={m.id}>
        <div class="msg-meta"><Avatar bot={b!} size={24} state="" label={false} /><span class="msg-name">{b!.name}</span><time>{hhmm(m.at)}</time>
          {#if m.error}<span class="msg-flag"><Icon name="off" />Failed</span>{/if}</div>
        <div class="msg-body prose">{@html rich(m.text)}</div>
        {#if m.error && retry.has(m.id)}<button type="button" class="btn act again" data-act="retry" disabled={store.sending[b!.id]?.state === "busy"}><Icon name="retry" /><span>Retry</span></button>{/if}
        {@render actions(m, true)}
      </div>
    {/if}
    {#if m.question}<QuestionCard botId={b!.id} id={m.id} q={m.question} at={m.at} fresh={fresh(m)} closed={isClosed(m)} />{/if}
  {/if}
{/snippet}

{#snippet writing()}
  <div class="msg bot live fresh">
    <div class="msg-meta"><Avatar bot={b!} size={24} state="" label={false} /><span class="msg-name">{b!.name}</span>
      <span class="tool"><Icon name="bolt" /><span>{b!.status || "Working"}{wait}</span></span></div>
    <div class="msg-body prose">
      {#if draft}{@html withCaret(rich(draft))}{:else}<span class="typing" aria-hidden="true"><i></i><i></i><i></i></span>{/if}
    </div>
    {#if b!.run}{#key b!.run}<div class="noted"><Notes run={b!.run} bot={b!} chat running steers={b!.steers ?? false} thread={b!.thread} /></div>{/key}{/if}
    <button type="button" class="btn-ghost sm stop" disabled={stop === true} data-busy={stop === true} onclick={() => store.stopRun(`chat-${b!.id}`)}><Icon name="stop" /><span>{stop === true ? "Stopping…" : "Stop"}</span></button>
    {#if typeof stop === "string"}<p class="stop-error" role="alert">Couldn't stop: {stop}</p>{/if}
  </div>
{/snippet}

<svelte:window onclick={toggleActions} onkeydown={closeMenus} />
<svelte:document onvisibilitychange={() => { if (!document.hidden) looking = Date.now(); }} />

<main class="main chat" id="main" bind:this={main} ondragover={drag} ondrop={drop}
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
            {#if st === "work"}<span class="live-dot" aria-hidden="true"></span>{b.active > 1 ? `${b.active} workers · ` : ""}{b.working ? `${b.status || "Working"}${wait}…` : "Working on a task…"}
            {:else if st === "wait"}Waiting for you{:else if st === "err"}Last answer failed{:else}Idle{/if}
          </span>
        </span>
      </button>
      <span class="chat-tools">
        {#if !b.primary}
          {@const favorite = store.favorites.includes(b.id)}
          <button class="btn-icon chat-pin" class:hide-narrow={lit} aria-label={favorite ? "Unpin chat" : "Pin chat"} title={favorite ? "Remove from favorites" : "Pin chat to favorites"} aria-pressed={favorite} onclick={() => store.toggleFavorite(b!.id)}><Icon name="star" /></button>
        {/if}
        <button type="button" class="btn-icon" aria-label="Search this chat" title="Search this chat" onclick={() => move("view", () => store.openSearch(b!.id))}><Icon name="search" /></button>
        <span class="chip-quiet hide-narrow">{HARNESS_NAMES[b.harness] ?? b.harness}{b.model ? ` · ${modelName(b.model)}` : ""}{b.effort ? ` · ${b.effort}` : ""}</span>
        <button type="button" class="btn-ghost hide-narrow" aria-pressed={store.panel === "screen"} onclick={() => move("panel", () => store.toggleScreen())}><Icon name="monitor" /><span>Screen</span></button>
        {#if lit}<button type="button" class="btn-icon only-phone" aria-label="Screen" title="Screen" aria-pressed={store.panel === "screen"} onclick={() => move("panel", () => store.toggleScreen())}><Icon name="monitor" /></button>{/if}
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
            <button onclick={(e) => { e.currentTarget.closest("details")!.open = false; store.showThread(null); store.target = pin; }}>{(message && plainText(message.text)) || `Earlier message #${pin.id}`}</button>
            <button class="btn-icon" aria-label="Unpin message" onclick={() => store.togglePin(pin.bot, pin.id)}><Icon name="close" /></button>
          </div>
        {/each}
      </details>
    {/if}
    {/key}
    {#if list && (store.threadList.length > 1 || only !== null)}<ThreadStrip {pick} />{/if}
    {#if loading}<p class="day" role="status">Loading earlier messages…</p>{/if}

    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <section class="messages" class:empty-wrap={list && !list.length && !b.working} aria-label="Conversation with {b.name}" bind:this={scroller}
      onscroll={() => { if (room() === laid) look(); /* else it comes from a new size, and the observer is next */ }} ontouchmove={closeKeyboard} onclick={click} oncontextmenu={contextMenu}
      onloadcapture={() => { if (!away && scroller) scroller.scrollTop = scroller.scrollHeight; }}>
      {#if store.loadError && !list}<p class="placeholder">Can't reach the server: {store.loadError}</p>
      {:else if !list}<div class="skeleton" role="status" aria-label="Loading conversation"></div>
      {:else if !list.length && !b.working}
        <div class="empty-state">
          <div class="empty-av"><Avatar bot={b} size={112} label={false} /></div>
          <h1>{b.name} is ready.</h1>
          <p>It has its own computer and works on its own. Give it a job once, then hand it tasks. Risky steps come to the <b>Bridge</b> first.</p>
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
        {#if only !== null}
          <div class="th-head">
            <div>
              <h2 tabindex="-1" bind:this={head}>{only === "routines" ? "Routines" : store.threadTitle(only)}</h2>
              {#if only === "routines"}<p class="dim">They run by themselves, so they are not threads.</p>
              {:else if current}<p class="dim num"><span class="th-s" data-st={current.st}>{WORD[current.st]}</span> · started {since(current.t.at)}{current.t.tasks ? ` · ${current.t.tasks} ${current.t.tasks === 1 ? "job" : "jobs"}` : ""}{current.t.costUsd != null ? ` · ${money(current.t.costUsd)}` : ""}</p>{/if}
            </div>
            {#if current?.t.botId === b.id}<button type="button" class="btn-ghost merge" popovertarget="th-menu-move" aria-haspopup="dialog" aria-label="Merge into…" title="Merge into another thread" onclick={(e) => toMove(e, { id: current!.t.id, thread: current!.t.id }, true)}><Icon name="branch" /><span>Merge into…</span></button>{/if}
            <button type="button" class="btn-ghost" onclick={() => pick(null)}><Icon name="close" /><span>Show all</span></button>
          </div>
          {#if !shown?.length && only === "routines"}<p class="placeholder">No routine ran in the messages loaded here.</p>{/if}
        {/if}
        <div class="thread" class:grouped bind:this={stream}>
          {#if gone && goneLines.length && only === null}
            <section class="away" role="status" aria-label="While you were away">
              <h2>While you were away <span>· since {since(gone.since)}</span></h2>
              <ul>
                {#each goneLines as l (l)}<li>{l}</li>{/each}
                {#each gone.tasks.items as t (t.id)}<li><button type="button" class="link" onclick={() => move("view", () => store.openTask(t.id))}>#{t.id} {t.title || "Task"}</button> <span class="away-st" data-st={t.status}>{t.status}</span></li>{/each}
              </ul>
              <button type="button" class="btn-icon sm away-x" aria-label="Dismiss summary" onclick={() => store.dismissAway(b.id)}><Icon name="close" /></button>
            </section>
          {/if}
          {#if !older.length}{@render earlier()}{/if}
          {#each segs as s (s.key)}
            {@const th = threadOf.get(s.thread)}
            {#if older.length && s.blocks[0]?.key === recent?.[0]?.id}{@render earlier()}<div class="day">Recent messages</div>{/if}
            {#if s.day}<div class="day"><span>{dayLabel(s.day)}</span></div>{/if}
            <div class="sg" class:plain={!grouped} role={grouped ? "group" : undefined} aria-label={!grouped ? undefined : `${s.routine ? "Routine" : "Thread"}: ${store.threadTitle(s.thread)}`} style:--th={th && `var(--th-${th.color})`}>
              {#if grouped && only === null && th}
                <!-- The line is a second way to do what the label does: out of the keyboard's and the reader's way. -->
                <button type="button" class="rail" tabindex="-1" aria-hidden="true" title="Show only: {th.t.title}" onclick={() => pick(s.thread, true)}></button>
                {@const first = s.blocks[0]?.rows[0]}
                {#if first?.role !== "user"}{@render belongs(s.thread, `l-${s.key}`, first)}{/if}
              {/if}
              {#each s.blocks as k (k.key)}
                {#if k.steps}
                  {@const id = `${only ?? ""}-${k.key}`}
                  <Steps rows={k.rows} bot={b} routine={s.routine ? store.threadTitle(s.thread) : ""} open={openSteps[id] ?? (only === "routines" || current?.st === "work")} ontoggle={(o) => (openSteps[id] = o)}>
                    {#each k.rows as m, i (m.id)}{@render message(m, k.rows[i - 1])}{/each}
                  </Steps>
                {:else}
                  {#each k.rows as m, i (m.id)}{@render message(m, k.rows[i - 1])}{/each}
                {/if}
              {/each}
              {#if s.live}{@render writing()}{/if}
            </div>
          {/each}
          {#each others as c (c.id)}
            {@const from = store.bot(c.botId)}
            {#if from}<QuestionCard botId={c.botId} id={c.id} q={c} from={{ bot: from, where: c.approval ? "asks to go ahead" : c.secret ? "needs a key" : c.handoff ? "hands over to you" : "asks you" }} />{/if}
          {/each}

          {#if tasks > 0 && only === null}
            <div class="event" data-kind="run"><span class="spin" aria-hidden="true"></span><span><b>{tasks} {tasks === 1 ? "task" : "tasks"}</b> running for {b.name}</span>
              <button type="button" class="btn-ghost sm event-meta" onclick={() => move("panel", () => store.openDetails())}>See<Icon name="right" /></button></div>
          {/if}
          {#if liveApart}{@render writing()}{/if}
          {#if b.aside?.length}
            <ul class="asides">
              {#each b.aside as x (x.run)}
                {@const halt = store.stops[x.run]}
                <li class="event" data-kind="run"><span class="spin" aria-hidden="true"></span>
                  <span class="aside-what">Still working on: <b>{x.title || `#${x.run}`}</b> · {x.status}
                    {#if typeof halt === "string"}<span class="aside-error" role="alert">Couldn't stop: {halt}</span>{/if}</span>
                  <button type="button" class="btn-ghost sm event-meta" disabled={halt === true} data-busy={halt === true} aria-label="{halt === true ? "Stopping…" : "Stop"} {x.title || `#${x.run}`}" onclick={() => store.stopRun(String(x.run))}><Icon name="stop" /><span>{halt === true ? "Stopping…" : "Stop"}</span></button></li>
              {/each}
            </ul>
          {/if}
        </div>
      {/if}
      <span class="sr-only" role="status">{said}</span>
      <span class="sr-only" aria-live="polite">{b.working ? `${b.name} is working: ${b.status || "working"}` : ""}</span>
    </section>
    {#if away}<button type="button" class="jump" aria-label="Scroll to the newest message" onclick={down}><Icon name="down" /></button>{/if}
    {#if elsewhere !== null}<button type="button" class="elsewhere" onclick={() => pick(elsewhere, true)}><i class="live-dot" aria-hidden="true"></i><span>{b.name} is writing in <b>{store.threadTitle(elsewhere)}</b></span><Icon name="right" /></button>{/if}
    <ThreadMenu mode="move" at={moving?.at} pick={(v) => { if (moving && v !== "routines") void store.moveTurn(moving.id, v, moving.all); }} />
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
  .msg { position:relative; }
  /* Overlay on the message's top corner: out of the flow, so it never moves text or adds height. */
  .msg-actions { position:absolute; top:-8px; right:0; z-index:2; display:flex; padding:2px; border-radius:var(--r-md);
    background:var(--bg-raised); box-shadow:var(--edge),var(--lift); opacity:0; pointer-events:none; transition:opacity var(--motion-press); }
  .msg.you .msg-actions { top:auto; bottom:calc(100% - 6px); } /* above the short bubble, not over its text */
  .thread { padding-bottom:40px; }
  .earlier { display:grid; justify-content:center; }
  .msg-actions.tapped, .msg-actions:focus-within:has(:focus-visible) { opacity: 1; pointer-events: auto; }
  @media (hover: hover) {
    .msg:hover .msg-actions, .msg-actions:focus-within { opacity: 1; pointer-events: auto; }
  }
  .menu { position:absolute; top:calc(100% + 4px); right:0; min-width:180px; max-width:calc(100vw - 32px); display:grid; padding:4px; border-radius:var(--r-md);
    background:var(--bg-raised); box-shadow:var(--edge),var(--lift); }
  :global(.messages .menu button.act) { justify-content:start; display:flex; align-items:center; gap:10px; min-height:36px; padding:0 10px; white-space:nowrap; }
  :global(.messages .msg-actions > button.act), .msg-actions .more { min-width:28px; height:28px; display:inline-grid; place-items:center; border-radius:var(--r-xs); color:var(--fg-dim); }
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
  .again { width: fit-content; margin-top: 10px; }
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
  .noted { margin-left: 32px; max-width: var(--measure); }
  .stop:disabled, .asides button:disabled { opacity: .6; }
  .asides { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
  @media (pointer: coarse) { .asides button { min-height: 44px; } }
  .aside-what { min-width: 0; overflow-wrap: anywhere; } .aside-error { display: block; color: var(--fail-ink); }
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
  @container main (max-width: 600px) { .peer .msg-body { margin-left: 0; } .stop-error, .noted { margin-left: 0; } }
</style>
