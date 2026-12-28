<script module lang="ts">
  /** How each Retry went, by job. Kept when the card closes: what failed stays counted, and only this tells that it went again. */
  const again: Record<string, { busy?: boolean; ok?: string; error?: string }> = $state({});
  /** The Bot a job was just handed on to: its card opens with the cursor in the draft. */
  let handed = "";
</script>

<script lang="ts">
  // The Office's card (ADR 0030): one Bot, one more person of it with its own job, or everyone as a list. Here you answer it, write to it, stop it and see its screen, with the
  // same parts and rules as the chat and the Bridge. Its own words never show what a Bot is writing, a command, a prompt or a path:
  // only titles, times, numbers and the reason of a failure or of a stop. The screen shows what it shows, so it is in here and never in the scene.
  import { tick, untrack } from "svelte";
  import type { Attachment } from "svelte/attachments";
  import { store, EVERYONE } from "../lib/store.svelte.ts";
  import { cancelQueued, getLoad, getUsage, getWeek, patchBot, retryTask, topTask } from "../lib/api.ts";
  import { move } from "../lib/motion.ts";
  import { costText, duration, HARNESS_NAMES, hhmm, modelName, plural, shortly, sumCost, tokens } from "../lib/format.ts";
  import { midnight } from "../lib/today.ts";
  import { newName } from "../lib/names.ts";
  import { Hold } from "../lib/hold.svelte.ts";
  import { called, deptOf, failures, handOn, inFull, jobState, named, noteRun, STATES, urgent, whose, type Body, type View } from "../lib/office.ts";
  import { person, sign } from "../lib/officeart.ts";
  import { ROOMS } from "../lib/officemap.ts";
  import { POSE } from "../lib/officestage.ts";
  import { growth, milestones, morningName, system, type Absence, type Thing } from "../lib/officethings.ts";
  import { cardOf, flow, threadOf, type Flow, type Step } from "../lib/officeflow.ts";
  import { clock } from "../lib/limits.ts";
  import { groups } from "../lib/pending.ts";
  import { changed } from "../lib/changes.ts";
  import { health } from "../lib/health.svelte.ts";
  import type { Job } from "../lib/bridge.ts";
  import { giveRule, KEEP, readRules, rules, takeRule } from "../lib/rules.svelte.ts";
  import type { Bot, LoadView, MeetingRow, Milestones, Rule, UsageRow, Week } from "../lib/types.ts";
  import Deliveries from "./Deliveries.svelte";
  import Icon from "./Icon.svelte";
  import Notes from "./Notes.svelte";
  import OfficeCompany from "./OfficeCompany.svelte";
  import OfficeLook from "./OfficeLook.svelte";
  import OfficeSay from "./OfficeSay.svelte";
  import Avatar from "./Avatar.svelte";
  import QuestionCard from "./QuestionCard.svelte";
  import PendingList from "./PendingList.svelte";
  import RuleDialog from "./RuleDialog.svelte";
  import RunActs from "./RunActs.svelte";
  import SeeChanges from "./SeeChanges.svelte";
  import ScreenShot from "./ScreenShot.svelte";

  let { id, view, thing: told, request, away, morning, replay, last, miles }: { id: string; view: View; /** What it says, when it is about a thing. */ thing?: Thing; /** How it stands, when it is about a request. */ request?: Flow | null; /** What it says, when it is about your absence. */ away?: Absence | null; /** Its card is "This morning": how the read went, and how to read it. */ morning: { state: "reading" | "failed" | ""; open: () => void }; /** Looks back at it. */ replay: () => void; /** The meeting at work, or the last one. */ last?: MeetingRow | null; /** Of the bookcase. null: they couldn't be read. */ miles?: Milestones | null } = $props();
  const { d, bots, people, st } = $derived(view), gone = $derived(!!view.past); // looking back: what was, and nothing that acts
  const face = (b: Body): Attachment<HTMLCanvasElement> => (c) => {
    const s = st[b.id].st, g = c.getContext("2d")!;
    g.clearRect(0, 0, 32, 32); g.drawImage(person(b, { gear: deptOf(b), lead: b.primary, eyes: POSE[s][1], off: s === "offline" }), 0, -4);
  };

  const cast = $derived(store.cast === "people"), TELEGRAM = "This server has no password, so approvals are answered in Telegram.";

  // ---- A thing of the room ----
  let load = $state<LoadView | null>(null);
  $effect(() => { if (id === "#system" && health.data?.system) getLoad(1).then((v) => (load = v), () => (load = null)); }); // the CPU is only told there; again with the app's own look at the health
  const thing = $derived(told?.id === "#system" ? system(health.data, load) : told);
  /** The full view of it: the Office is never the only way. */
  const whole = $derived.by((): [string, () => void] | null => {
    switch (thing?.id) {
      case "#queue": return ["Open Tasks", () => move("view", () => store.bridge("tasks", { st: "queued" }))];
      case "#done": return ["Open Tasks", () => move("view", () => store.bridge("tasks", { st: "done" }))];
      case "#quota": return ["Open today's usage", () => move("view", () => store.openUsage())];
      case "#system": return health.data?.system ? ["Open System", () => store.openSettings("system")] : null;
      case "#backup": return store.password ? ["Open Backup", () => store.openSettings("backup")] : null;
      case "#jobs": return store.password ? ["Open Statistics", () => store.openSettings("stats")] : null;
      case "#cats": return store.password ? ["Open Settings", () => store.openSettings("general")] : null;
      case "#update": return ["Open Updates", () => store.openSettings("updates")];
      case "#you": return ["Open the Bridge", () => move("view", () => store.bridge("pending"))];
      case "#meeting": return last ? [last.state === "running" ? "Open the meeting" : last.state === "done" ? "Read the minutes" : "Open the last meeting", () => store.openMeeting(last.id)] : null;
      default: return null;
    }
  });

  /** Whose card it is, and its Bot: one more person has only its job and its questions, the rest is the Bot's. */
  const me = $derived(people.find((x) => x.id === id)), own = $derived(me?.of ?? id), b = $derived(bots.find((x) => x.id === own)), s = $derived(st[id]);
  const team = $derived(people.filter((x) => (x.of ?? x.id) === own && x.id !== id)), who = $derived(whose(view));
  const task = (n: number | null | undefined) => d.tasks.find((k) => k.id === n);
  /** Its turn in a meeting. Looking back, an old chat run has such a number too. */
  const turnOf = (j: Job) => !gone && (j.run ?? 0) < 0;
  // A task with no title shows its number: its text is the prompt, and that stays out of here.
  const title = (j: Job) => (j.task === null ? (turnOf(j) ? "In a meeting" : "In its chat") : task(j.task)?.title || `Task #${j.task}`);
  /** A chat run that stepped aside has the title of its request. */
  const chat = (j: Job) => (j.task === null && b?.aside?.find((x) => x.run === j.run)?.title) || title(j);
  const known = (x: string | null | undefined) => people.find((v) => v.id === x);
  const job = $derived(s?.job), shown = $derived(job ?? (s?.st === "completed" || (s?.st === "error" && s.last?.st === "fail") ? s.last : undefined)), mine = $derived(task(shown?.task));
  /** Its own job. The Bot itself has those with no desk too, so none is without a card. */
  const mineNow = $derived((d.now.bots[own]?.jobs ?? []).filter((j) => (me?.of ? j.key === job?.key : !team.some((x) => st[x.id].job?.key === j.key))));
  /** Each has its own facts; with none at work, the one that just ended. */
  const facts = $derived(mineNow.length > 1 ? mineNow : [shown]);
  const helps = $derived([...new Set(d.now.running.filter((j) => j.from === own && who(own, task(j.task)?.origin) === id).map((j) => who(j.bot, j.run)))].flatMap((x) => known(x) ?? []));
  /** All that failed, answers in a chat too, of who is on show; and of this Bot. */
  const bad = $derived(failures(d.now, view.bots)), fell = $derived(bad.filter((j) => (me?.of ? j.key === s?.last?.key : j.bot === id))), past = $derived(d.now.ended.filter((j) => j.bot === own).filter((j, i) => (i < 5 && !me?.of) || fell.includes(j))); // the last five, and all that failed
  const first = untrack(() => st), everyone = $derived(urgent(people, first)); // in order when it opens: nobody moves while you read
  /** The requests it has something in with no job on show: only a question, or a job that waits. */
  const more = $derived(me?.of ? [] : [...new Set([...d.now.open.filter((c) => c.bot === id && !team.some((x) => st[x.id].cards?.includes(c.id))), ...(d.now.bots[id]?.queued ?? [])].map((x) => x.thread))].filter((t) => t !== null && !facts.some((j) => j?.thread === t)));
  /** What the job that just ended left to look at: its own changes, or for a review those of the work it looked at. */
  const left = (j?: Job) => { const dir = !gone && store.password && j?.end ? task(j.task)?.dir : null; return dir ? changed(d.tasks, (t) => t.dir === dir)[0] : undefined; };
  const project = (j?: Job) => store.projectName(store.projectOf(j?.thread)) ?? task(j?.task)?.project;
  const harness = $derived(mine?.route?.harness ?? mine?.harness ?? b?.harness ?? ""), model = $derived(mine?.route?.model ?? mine?.model ?? b?.model);
  const active = $derived(job ? d.doing[job.run ?? b?.run ?? 0]?.since ?? job.start : s?.last?.end);

  // ---- What you can do ----
  let saying = $state(false); // at work, but what you are writing to it is a message: its field stays until it is sent, also when you empty it
  let fresh = $state(false); // "New request" was pressed: its field is there also next to a note or a question, and answers neither
  const asksIt = (c: { id: number }) => (me?.of ? !!s?.cards?.includes(c.id) : !team.some((x) => st[x.id].cards?.includes(c.id)));
  const cards = $derived((b?.pending ?? []).filter(asksIt)), jobs = $derived(mineNow.filter((j) => !turnOf(j))) /* a turn is the meeting's: nothing to stop here */, offline = $derived(!store.online || store.stale);
  const takes = $derived(!!b && jobs.some((j) => noteRun(b, j, d.tasks) !== null)); // a note, so no message
  const says = $derived(!!b && !me?.of && (!takes || saying || fresh)), inThread = $derived(!!b && (store.toOf(own) !== null || (!store.draftOf(own).trim() && !!store.questionOf(b)))); // the field is there; what you write in it goes on in a thread
  $effect.pre(() => { if (fresh && store.toOf(own) !== null) fresh = false; }); // aimed at a thread after all, from its chat or another tab
  function askNew() { if (hold.on) return; if (!store.draftOf(own).trim()) store.setTo(own, null); fresh = true; }
  $effect.pre(() => { if (!takes) saying = false; else if (store.draftOf(id).trim() || store.talk.active(id)) saying = true; });
  const unsent = $derived(b && !me?.of ? store.unsentNotes(b, d.now.bots[own]?.jobs ?? []) : []);
  // Buttons come under the finger when the card opens, a question comes or goes, a job starts or ends. A tap meant for what was
  // there before (the second of a double tap on the person) does nothing; a focus that was on what went away goes to the title.
  const hold = new Hold(), acts = $derived([gone, ...cards.map((c) => c.id), ...jobs.map((j) => j.key), ...bad.map((j) => j.key), !!b?.unread, !!store.changesOf, !!away, says, fresh, ...(rules.of[own]?.rules.map((r) => r.id) ?? []), ...(thing?.id === "#queue" ? thing.rows.map((r) => r.key) : []), ...(id === "#you" ? [...store.oldest, ...(store.pending?.items.filter((p) => p.state === "open") ?? [])].map((x) => x.id) : [])].join()); // gone: back to now, Stop comes under the finger; so it does when the window of the changes closes
  // Your desk: the way to the list, which starts under the questions.
  const todos = $derived(id === "#you" || id === "#morning" ? groups(store.pending?.items ?? [], d.t).todo.length : 0);
  /** Only the card scrolls: `scrollIntoView` would take the whole office along. */
  function toList() {
    const h = document.getElementById("pd-h-todo"), card = h?.closest(".of-card");
    if (!h || !card) return;
    h.focus({ preventScroll: true });
    card.scrollTop += h.getBoundingClientRect().top - card.querySelector("header")!.getBoundingClientRect().bottom - 8;
  }
  let doing = $state<HTMLElement>(), said = $state("");
  let inside = false; // the last focus was in there: a button that is off, or gone, has already lost it
  $effect.pre(() => {
    void acts;
    untrack(() => {
      hold.start();
      if (inside) void tick().then(() => { if (document.activeElement === document.body) document.getElementById("card-t")?.focus({ preventScroll: true }); });
    });
  });
  /** The keyboard came up and the card got shorter: what you are writing in stays in sight. */
  function keep() { const on = document.activeElement; if (doing?.contains(on)) (on!.closest("form") ?? on)!.scrollIntoView({ block: "nearest" }); }
  // The card gets shorter at once, and what is under it moves up: the pause starts here, not at the server's news.
  async function answer(c: { id: number; options: string[] }, k: number, bot = own) { hold.start(); if (await store.answer(bot, c.id, k)) said = `${(me && named(me)) ?? store.bot(bot)?.name ?? "The Bot"} got your answer: ${c.options[k]}`; }

  $effect(() => { void store.cast; said = ""; }); // as in Office.svelte: it may hold a person's name

  // Its row says how a Retry went: a message of the app would cover the card.
  async function retry(j: Job) {
    if (hold.on || again[j.key]?.busy) return;
    again[j.key] = { busy: true };
    try { again[j.key] = { ok: (said = `Task #${(await retryTask(j.task!)).id} started.`) }; } catch (e) { again[j.key] = { error: e instanceof Error ? e.message : String(e) }; }
    hold.start();
  }

  // Out of the Office, here and on every device. Its row goes away, so the focus goes to the title.
  let clearing = $state(false), kept = $state("");
  async function dismiss(l: Job[]) {
    if (hold.on || clearing) return;
    clearing = true; kept = "";
    try { await store.dismissFailed(l); said = "Dismissed"; } catch (e) { kept = e instanceof Error ? e.message : String(e); }
    clearing = false; hold.start();
    await tick();
    if (document.activeElement === document.body) document.getElementById("card-t")?.focus({ preventScroll: true });
  }

  // ---- The queue: a job goes first, or doesn't start at all ----
  let moving = $state<{ id: number; error?: string } | null>(null);
  /** The jobs that wait for it, and those that wait for them: the server cancels them with it. */
  const behind = (n: number): number => d.tasks.filter((k) => k.status === "queued" && k.after === n).reduce((sum, k) => sum + 1 + behind(k.id), 0);
  async function reorder(r: { task?: number; what: string }, top: boolean) {
    if (hold.on || (moving && !moving.error)) return;
    const n = r.task!;
    moving = { id: n };
    try { await (top ? topTask(n) : cancelQueued(n)); moving = null; said = `${r.what}: ${top ? "first in the queue" : "cancelled"}`; } catch (e) { moving = { id: n, error: e instanceof Error ? e.message : String(e) }; }
    hold.start();
    await store.loadBoard(); await tick();
    if (document.activeElement === document.body) document.getElementById("card-t")?.focus({ preventScroll: true });
  }

  // ---- Hand on a job: a draft for another Bot, in its own card. Nothing is sent here ----
  const start = untrack(() => id) === handed;
  handed = "";
  const over = $derived(gone ? [] : d.now.ended.filter((j) => j.bot === id && j.task !== null && (j.st === "done" || j.st === "fail")));
  let handing = $state<number | null>(null), dialog = $state<HTMLDialogElement>(); // the task in the window
  const picked = $derived(over.find((j) => j.task === handing) ?? over[0]);
  $effect(() => { if (dialog && !dialog.open) dialog.showModal(); });
  function openHand(e: MouseEvent & { currentTarget: HTMLElement }) {
    e.currentTarget.focus({ preventScroll: true }); // Safari doesn't on a click, and the window gives the focus back to what had it
    hold.start(); // the second of a double tap picks nobody
    handing = over[0].task;
  }
  let taker = ""; // who gets the job
  /** Why it can't get a draft now, "" when it can. */
  const cant = (x: Bot) => (["busy", "unsure"].includes(store.sending[x.id]?.state ?? "") ? "Check its chat first" : st[x.id].st === "offline" ? `Offline: ${HARNESS_NAMES[x.harness] ?? x.harness} isn't available` : "");
  function hand(x: Bot) {
    if (hold.on || cant(x)) return;
    const j = picked;
    store.handOn(x.id, handOn(j.task!, task(j.task)?.title, j.st === "fail", b!.name), store.projectOf(j.thread));
    taker = x.id;
    store.leftChanges.start(); // from here: `close` comes later, and the second of a double tap may come first
    dialog?.close();
  }
  /** Its card opens only once the window is closed: on a phone the window has its own entry for Back, which goes first. */
  function shut() {
    handing = null; hold.start(); store.leftChanges.start();
    if (taker) { handed = taker; store.openCard(taker); }
  }

  // ---- What you judge of its work: a rule in its memory, for all its jobs. The server says which are there ----
  const judges = $derived(!!b && !me?.of && !gone && store.password), mineRules = $derived(rules.of[own]?.rules ?? []);
  const judged = $derived(judges && past.some((j) => j.st === "done" || j.st === "fail"));
  let judging = $state<Rule["kind"] | null>(null), ruling = $state(false), unruled = $state("");
  $effect(() => { if (judges && !offline) void readRules(own); }); // as the card opens, back from a replay, and when the connection is back
  function judge(e: MouseEvent & { currentTarget: HTMLElement }, kind: Rule["kind"]) {
    if (hold.on) return;
    e.currentTarget.focus({ preventScroll: true }); // as in `openHand`
    judging = kind;
  }
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
  async function saveRule(bot: Bot, kind: Rule["kind"], text: string) {
    const same = (r: Rule) => r.kind === kind && r.text === text, known = rules.of[bot.id], old = known?.rules.find(same);
    let now;
    try { now = await giveRule(bot.id, kind, text); } catch (e) { if ((e as { status?: number }).status === 409) void readRules(bot.id); throw e; }
    const id = now.rules.find(same)?.id;
    if (!known) store.toast(`${bot.name} has the rule`, undefined, "rule"); // the list wasn't read: it may be one from before
    else if (old || id === undefined) store.toast(old?.there ? `${bot.name} has that rule already` : `${bot.name} has the rule again`, undefined, "rule"); // no Undo: it would take away one from before
    else store.toast(`${bot.name} has a new rule`, { label: "Undo", run: () => void undoRule(() => takeRule(bot.id, id)) }, "rule");
  }
  /** From a message of the app: the card may be closed by now. */
  async function undoRule(go: () => Promise<unknown>) {
    try { await go(); } catch (e) { store.toast(`Couldn't undo it: ${why(e)}`, undefined, "rule"); }
    await nearRule(0, true);
  }
  /** What had the focus is gone: it goes to the rule that took its place, or the title. */
  async function nearRule(i: number, undo = false) {
    await tick();
    const on = document.activeElement!; // after an Undo it may still be on the message that fades, or in Safari on what holds the page
    if (on !== document.body && (!undo || on.closest(".of-card, dialog"))) return;
    const l = document.querySelectorAll<HTMLElement>(".of-card li[data-rule]");
    (l[Math.min(i, l.length - 1)] ?? document.getElementById("card-t"))?.focus({ preventScroll: !l.length });
  }
  async function changeRule(r: Rule, put: boolean) {
    if (hold.on || ruling || offline) return;
    const bot = own, i = mineRules.indexOf(r), { kind, text } = r;
    ruling = true; unruled = "";
    try {
      await (put ? giveRule(bot, kind, text) : takeRule(bot, r.id));
      if (put) said = "The rule is back in its memory"; else store.toast("Rule removed", { label: "Undo", run: () => void undoRule(() => giveRule(bot, kind, text)) }, "rule");
    } catch (e) { unruled = `Couldn't ${put ? "put it back" : "remove it"}: ${why(e)}`; }
    ruling = false; hold.start();
    await nearRule(i);
  }

  let usage = $state<UsageRow[] | null>(null);
  const ended = $derived(s?.last?.key);
  $effect(() => { // again when a job ends: only then its tokens are known
    void ended;
    if (id === EVERYONE || id.startsWith("#") || gone || own !== id) return;
    let old = false;
    getUsage(midnight(Date.now()), id).then((r) => { if (!old && Array.isArray(r)) usage = r; }, () => {}); // only a hint: nothing is shown
    return () => { old = true; };
  });
  const used = $derived(usage?.length ? usage.reduce((n, u) => n + u.input + u.output, 0) : null), ctx = $derived(usage?.find((u) => u.harness === b?.harness)?.ctxLast);

  // ---- Its last 7 days, and what it delivered: only its own, next to nobody else's ----
  const works = $derived(!!b && !me?.of && !gone && store.password);
  let week = $state.raw<Week | null>(null), weekless = $state(false);
  /** They come late, and move what is under them: for a moment that takes no tap. What is over them always does. */
  const late = new Hold();
  const lastJob = $derived(d.now.ended.find((j) => j.bot === own)?.key); // also of one more person of it
  $effect(() => {
    void lastJob;
    if (!works || offline) return; // and again when the connection is back
    let old = false;
    getWeek(own).then((w) => { if (!old) { week = w; weekless = false; } }, () => { if (!old) weekless = true; }).finally(() => late.start());
    return () => { old = true; };
  });
  const sum = (of: (u: UsageRow) => number | null | undefined) => sumCost(week?.usage.map(of) ?? []);
  const spent = $derived(costText(sum((u) => u.costUsd), sum((u) => u.costUnverifiedUsd))), untold = $derived(sum((u) => u.costUnknownRuns) ?? 0);

  // ---- Its name in the Office: the Bot's own name, which the others call it by, stays ----
  const current = $derived((me?.place ? me : b)?.person ?? "");
  let nick = $state(""), refused = $state(""), busy = false; // busy: one change at a time; the buttons stay enabled, or they would lose the focus
  $effect(() => { nick = current; refused = ""; });
  const taken = () => [...store.bots.flatMap((x) => [x.person ?? "", ...Object.values(x.people ?? {})]), ...people.map((x) => x.person ?? "")].filter(Boolean);
  let queued: string | undefined; // asked during another change: the last one goes after it
  async function rename(name: string) {
    if (busy) return void (queued = name);
    if (name === current) return;
    const bot = own, place = me?.place; // the card may close before the last one goes
    busy = true;
    for (let n: string | undefined = name; n !== undefined; n = queued, queued = undefined) {
      nick = n; refused = "";
      try {
        await patchBot(bot, { person: n || null, place });
        const x = store.bot(bot);
        if (x && place) { const { [place]: _, ...more } = x.people ?? {}; x.people = n ? { ...more, [place]: n } : more; } else if (x) x.person = n || null; // known from here on: the server's news may come late, and would undo what the next one shows
        await tick();
        if (place && !n) nick = current; // it has one again, not from the user
      } catch (e) { refused = e instanceof Error ? e.message : String(e); } // said by the field: a message of the app would cover the card, or be covered in full screen
    }
    busy = false;
  }
  /** A name for each Bot that has none, one at a time: the server refuses two the same. */
  async function nameAll() {
    if (busy) return;
    busy = true;
    const used = taken();
    for (const x of bots) if (!x.person) { const n = newName(used); used.push(n); if (!(await store.patchBot({ person: n }, x.id))) break; }
    busy = false;
    document.getElementById("card-t")?.focus({ preventScroll: true }); // the button goes away
  }
</script>

{#snippet pic(x: Body)}{#if cast}<canvas width="32" height="32" aria-hidden="true" {@attach face(x)}></canvas>{:else}<span class="pic"><Avatar bot={{ name: x.name, color: x.color, shape: x.shape }} size={40} label={false} /></span>{/if}{/snippet}
{#snippet mark(k: string)}{#if k !== "idle"}<svg class="sign" viewBox="0 0 9 9" aria-hidden="true"><path d={sign(k)} /></svg>{/if}{/snippet}
{#snippet to(x: Body)}<button type="button" class="lnk" onclick={() => store.openCard(x.id)}>{named(x)}</button>{/snippet}
{#snippet follow(thread: number | null | undefined)}{@const f = thread == null ? null : flow(thread, d)}{#if f}<dt>Request</dt><dd><button type="button" class="lnk" onclick={() => store.openCard(cardOf(thread!))}><span class="sr-only">Follow it: </span>{f.said}</button></dd>{/if}{/snippet}
{#snippet steps(name: string, l: Step[])}{#if l.length}<div class="steps"><h3>{name}</h3><ol>{#each l as s (s.key)}{@const x = people.find((v) => st[v.id].job?.key === s.key) ?? known(s.bot)}<li><div>{#if x}{@render to(x)}{:else}<b>{store.bot(s.bot)?.name ?? "A Bot"}</b>{/if}<span class="dim">{s.more}</span></div>{#if s.task === null}<span>{s.what}</span>{:else}<button type="button" class="lnk" onclick={() => move("view", () => store.openTask(s.task!))}>{s.what}</button>{/if}</li>{/each}</ol></div>{/if}{/snippet}
<!-- With a Retry in it, it comes before the picture and the numbers: they arrive late, and would push it from under the finger. -->
{#snippet day()}
      <div class="past"><h3>{gone ? `Before ${hhmm(d.t)}` : "Last 24 hours"}</h3>
        {#if past.length}<ul>{#each past as j (j.key)}{#if fell.includes(j)}<li class="fell"><time>{hhmm(j.end!)}</time><div>{#if j.task === null}{title(j)}{:else}<button type="button" class="lnk" onclick={() => move("view", () => store.openTask(j.task!))}>{title(j)}</button>{/if}<p>Failed{j.error ? `: ${j.error.split("\n")[0]}` : ""}</p>{#if again[j.key]?.error}<p role="alert">Couldn't retry it: {again[j.key].error}</p>{:else if again[j.key]?.ok}<p class="dim">{again[j.key].ok}</p>{/if}</div>
          {#if !gone}<div class="btns">{#if j.task !== null}<button type="button" class="btn" aria-disabled={hold.on || again[j.key]?.busy} data-busy={again[j.key]?.busy} disabled={offline} onclick={() => retry(j)}><Icon name="retry" /><span>{again[j.key]?.busy ? "Starting…" : "Retry"}</span><span class="sr-only">: {title(j)}</span></button>{/if}{#if j.run !== null}<button type="button" class="btn-ghost" title="Take it out of the Office. Its task and chat stay" aria-disabled={hold.on || clearing} disabled={offline} onclick={() => dismiss([j])}><Icon name="close" /><span>Dismiss</span><span class="sr-only">: {title(j)}</span></button>{/if}</div>{/if}</li>{:else}<li><time>{hhmm(j.end!)}</time><span>{title(j)}</span><span class="r">{j.st === "stop" ? "stopped" : j.start ? duration(j.end! - j.start).replace(/ \d+s$/, "") : ""}</span></li>{/if}{/each}</ul>{:else}<p class="dim">Nothing finished.</p>{/if}
        {#if fell.length}{@render clear()}{/if}
        {#if over.length}<button type="button" class="btn" aria-haspopup="dialog" onclick={openHand}>Hand on a job…</button>{/if}
        {#if judged}<div class="judge"><button type="button" class="btn" aria-haspopup="dialog" aria-disabled={hold.on} disabled={offline} onclick={(e) => judge(e, "keep")}>Well done</button><button type="button" class="btn" aria-haspopup="dialog" aria-disabled={hold.on} disabled={offline} onclick={(e) => judge(e, "change")}>Not like this</button></div>{/if}</div>
{/snippet}
<!-- Under the day, so what comes late moves none of its buttons. -->
{#snippet lately()}
      <div class="past week"><h3>Last 7 days</h3>
        {#if week}<dl><dt>Finished</dt><dd>{plural(week.done, "job")}</dd><dt>Failed</dt><dd>{plural(week.failed, "job")}</dd>
          {#if week.usage.length}<dt>Tokens</dt><dd>{tokens(sum((u) => u.input + u.output)!)}, chats too</dd>{/if}
          {#if spent}<dt>At API list prices</dt><dd>{spent}{untold ? `, ${plural(untold, "run")} without a cost` : ""}<span class="dim">Not money spent: what the API would charge.</span></dd>{/if}</dl>
        {:else}<p class="dim" role="status">{weekless ? "The last 7 days couldn't be read." : "Reading the last 7 days…"}</p>{/if}</div>
      <div class="past"><h3>Deliveries</h3><Deliveries few bot={own} come={() => late.start()} /></div>
{/snippet}
{#snippet ruled()}{@const off = hold.on || ruling}
      {#if rules.failed[own] && !offline}<div class="past"><h3>Rules from you</h3><p class="dim" role="status">Couldn't read the rules.</p><button type="button" class="btn" onclick={() => readRules(own)}>Try again</button></div>
      {:else if mineRules.length}<div class="past rules"><h3>Rules from you <span class="num">{mineRules.length} of {rules.of[own]!.max}</span></h3>
        <ul>{#each mineRules as r (r.id)}<li data-rule tabindex="-1"><p><b>{KEEP[r.kind]}:</b> {r.text}</p>{#if !r.there}<p class="bad">Not in its memory any more, word for word</p>{/if}
          <div class="btns">{#if !r.there}<button type="button" class="btn" aria-disabled={off} disabled={offline} onclick={() => changeRule(r, true)}>Put back<span class="sr-only">: {r.text}</span></button>{/if}<button type="button" class="btn-ghost" aria-disabled={off} disabled={offline} onclick={() => changeRule(r, false)}><Icon name="close" /><span>Remove</span><span class="sr-only">: {r.text}</span></button></div></li>{/each}</ul>
        {#if unruled}<p class="bad" role="alert">{unruled}</p>{/if}</div>{/if}
{/snippet}
{#snippet clear()}{@const l = bad.filter((j) => j.run !== null)}{#if !gone}
        {#if l.length > 1}<div><button type="button" class="btn" title="Of every Bot, out of the Office. Their tasks and chats stay" aria-disabled={hold.on || clearing} disabled={offline} onclick={() => dismiss(l)}>Dismiss all {l.length} failed{id !== EVERYONE && l.some((j) => j.bot !== own) ? ", of every Bot" : ""}</button></div>{/if}
        {#if kept}<p class="bad" role="alert">Couldn't dismiss: {kept}</p>{/if}{/if}
{/snippet}
{#snippet bridge()}{#if whole}<div class:btns={id === "#you"}><button type="button" class="btn" onclick={whole[1]}>{whole[0]}</button>{#if id === "#you"}<button type="button" class="btn" disabled={offline} onclick={morning.open}><Icon name="sun" />{morningName(d.t)}</button>{/if}</div>{/if}{/snippet}
{#snippet groupsOf(a: Absence)}{#each a.groups as g (g.name)}<div><h3>{g.name}: {g.rows.length}</h3><ul class="rows">{#each g.rows.slice(0, 5) as r (r.key)}<li><button type="button" class="lnk" aria-disabled={hold.on} onclick={() => { if (hold.on) return; if (r.task === null) store.openCard(r.bot); else move("view", () => store.openTask(r.task!)); }}>{r.what}</button><span class="dim">{r.more}</span>{#if r.why}<span class="why">{r.why}</span>{/if}</li>{/each}</ul>
        {#if g.rows.length > 5}<p class="dim">And {g.rows.length - 5} more.</p>{/if}</div>{/each}{/snippet}
{#snippet close()}<button type="button" class="btn-icon" aria-label="Close" onclick={() => store.closeSide()}><Icon name="close" /></button>{/snippet}

<svelte:window onresize={keep} />
<svelte:document onfocusin={(e) => { inside = !!doing?.contains(e.target as Node); }} />

<section class="of-card" class:held={hold.on || late.on} aria-labelledby="card-t">
  {#if id === EVERYONE}
    <header><div><h2 id="card-t" tabindex="-1">Everyone</h2></div>{@render close()}</header>
    <ul class="all">
      {#each everyone as x (x.id)}<li><button type="button" data-st={st[x.id].st} onclick={() => store.openCard(x.id)}>{@render pic(x)}<span><b>{called(x)}</b><small>{[inFull(st[x.id], d), ...st[x.id].others.map((o) => STATES[o][1])].join(", ")}</small></span>{@render mark(st[x.id].st)}</button></li>{/each}
    </ul>
    {#if !gone}<p class="sr-only" role="status">{said}</p>{#if bad.length > 1 || kept}<div class="body">{@render clear()}</div>{/if}{/if}
    {#if !gone && cast && bots.some((x) => !x.person)}<div class="body"><p class="dim">Your Bots can have a person's name in here. Elsewhere nothing changes.</p><div><button type="button" class="btn" onclick={nameAll}>Give everyone a name</button></div></div>{/if}
  {:else if thing}
    <header><div><h2 id="card-t" tabindex="-1">{thing.name}</h2></div>{#if thing.id === "#you" && todos}<button type="button" class="btn" onclick={toList}>{todos} to do</button>{/if}{@render close()}</header>
    <div class="body">
      {#if thing.id === "#done" && !gone && store.password}
        <div><h3>Last deliveries</h3><Deliveries few /><button type="button" class="btn all-dv" onclick={() => move("view", () => store.workspace("Deliveries"))}><Icon name="folder" /><span>All deliveries</span></button></div>
        <div><h3>Milestones</h3>{#if miles}<ul class="rows">{#each milestones(miles, d.t) as m (m.what)}<li><b>{m.what}</b><span class="dim">{m.more}</span></li>{/each}</ul>{:else}<p class="dim" role="status">{miles === null ? "The milestones couldn't be read." : "Reading the milestones…"}</p>{/if}</div>
        <h3 class="next">Finished jobs</h3>
      {/if}
      {#if thing.id === "#you"}
        <div class="acts" bind:this={doing}><h3>Waiting for your answer{#if store.oldest.length}{" "}<span class="num">{store.oldest.length}</span>{/if}</h3>
          {#each store.oldest as c (c.id)}{@const x = store.bot(c.botId)}<QuestionCard botId={c.botId} id={c.id} q={c} at={d.now.open.find((o) => o.id === c.id)?.at} from={x && { bot: x, where: "" }}
            pile={{ off: offline || (!!c.approval && !store.password), ready: () => !hold.on, send: (k) => answer(c, k, c.botId), dismiss: () => store.dismissCard(c.botId, c.id) }} />{:else}<p class="dim">Nobody waits for you.</p>{/each}
          {#if !store.password && store.cards.some((c) => c.approval)}<p class="dim">{TELEGRAM}</p>{/if}
          <p class="sr-only" role="status">{said}</p></div>
        <!-- What is over the list may have just gone: the second of a double tap must not land on Do. Not in the window of "Give to…": nothing moves in there. -->
        <div class="todo" onclickcapture={(e) => { if (hold.on && !(e.target as Element).closest("dialog")) { e.preventDefault(); e.stopPropagation(); } }}><PendingList few={5} items={store.pending?.items ?? []} grants={[]} other={0} now={d.t} say={(t) => (said = t)} showAll={() => {}} /></div>
        {@render bridge()}
        {#if cast}<OfficeLook bot={store.officeMe} save={(look) => store.setOfficeLook(look)} />{/if}
      {:else if thing.id === "#company"}
        <div><h3>As it grew</h3>{#if miles}<ul class="rows">{#each growth(miles, d.t) as g (g.what)}<li><b>{g.what}</b><span class="dim">{g.more}</span></li>{/each}</ul>{:else}<p class="dim" role="status">{miles === null ? "The milestones couldn't be read." : "Reading the milestones…"}</p>{/if}</div>
        {#if store.password}<OfficeCompany />{/if}
      {:else if thing.rows.length}<ul class="rows">{#each thing.rows as r, i (r.key)}<li>{#if r.task}<button type="button" class="lnk" onclick={() => move("view", () => store.openTask(r.task!))}>{r.what}</button>{:else}<b>{r.what}</b>{/if}<span class="dim">{r.more}</span>{#if r.bar}<span class="bar" aria-hidden="true"><i style:width="{r.bar[0]}%"></i><i style:width="{r.bar[1]}%"></i></span>{/if}{#if r.thread != null}<button type="button" class="lnk dim" onclick={() => store.openCard(cardOf(r.thread!))}>Follow the request<span class="sr-only"> of {r.what}</span></button>{/if}
        {#if thing.id === "#queue" && !gone && store.password}{@const n = behind(r.task!)}<div class="btns">
          {#if i}<button type="button" class="btn" aria-disabled={hold.on || (!!moving && !moving.error)} disabled={offline} onclick={() => reorder(r, true)}><Icon name="up" /><span>Move to top</span><span class="sr-only">: {r.what}</span></button>{/if}
          <button type="button" class="btn-ghost" title={n ? "What waits for it is cancelled too" : undefined} aria-disabled={hold.on || (!!moving && !moving.error)} disabled={offline} onclick={() => reorder(r, false)}><Icon name="close" /><span>Cancel{n ? ` with ${n} after it` : ""}</span><span class="sr-only">: {r.what}</span></button></div>
          {#if moving?.id === r.task && moving?.error}<p class="bad" role="alert">{moving?.error}</p>{/if}{/if}</li>{/each}</ul>{:else}<p class="dim">{thing.none}</p>{/if}
      {#if thing.id === "#queue" && !gone}<p class="sr-only" role="status">{said}</p>{/if}
      {#if thing.id !== "#you"}{@render bridge()}{/if}
      {#if thing.id === "#meeting" && !gone && store.password && !store.meeting}<div><button type="button" class="btn" aria-haspopup="dialog" onclick={() => store.openMeeting()}><Icon name="users" /><span>Call a meeting</span></button></div>{/if}
    </div>
  {:else if request}{@const whole = store.requests[threadOf(id)!]}
    <header><div><h2 id="card-t" tabindex="-1">Request</h2></div>{@render close()}</header>
    <div class="body">
      <p class="now" data-st={request.tone === "you" ? "waiting_user" : request.tone === "fail" ? "error" : undefined} role="status">{request.said}</p>
      {@render steps("Now", request.now)}{@render steps("Next", request.next)}{@render steps("Before", request.done)}
      {#if request.earlier}<p class="dim">And {request.earlier} more before.</p>{/if}
      {#if whole && !gone}<div><button type="button" class="btn" onclick={() => move("view", () => store.openThread(whole.id))}><Icon name="chat" />Open its chat</button></div>{/if}
    </div>
  {:else if id === "#morning"}
    <header><div><h2 id="card-t" tabindex="-1">{morningName(d.t)}</h2>{#if away}<p>Since {clock(away.from, d.t)}</p>{/if}</div>{@render close()}</header>
    <div class="body">
      {#if away}{@render groupsOf(away)}{#if !away.groups.length}<p class="dim">Nothing was finished, nothing stopped and nobody waits for you.</p>{/if}
        {#if todos}<p class="dim">{plural(todos, "thing")} to do on your desk.</p>{/if}
        <div class="btns"><button type="button" class="btn" aria-disabled={hold.on} onclick={() => { if (!hold.on) store.openCard("#you"); }}>Open your desk</button><button type="button" class="btn" aria-disabled={hold.on} onclick={() => { if (!hold.on) replay(); }}><Icon name="retry" />Replay it</button></div>
      {:else}<p class="dim" role="status">{morning.state === "failed" ? "It couldn't be read." : "Reading what happened"}</p>{#if morning.state === "failed"}<div><button type="button" class="btn" disabled={offline} onclick={() => { document.getElementById("card-t")?.focus({ preventScroll: true }); morning.open(); }}>Try again</button></div>{/if}{/if}
    </div>
  {:else if away}
    <header><div><h2 id="card-t" tabindex="-1">While you were away</h2><p>Since {clock(away.from, d.t)}</p></div>{@render close()}</header>
    <div class="body">
      {@render groupsOf(away)}
      <div><button type="button" class="btn" onclick={replay}><Icon name="retry" />Replay it</button></div>
    </div>
  {:else if b && me}
    <header>{@render pic(me)}<div><h2 id="card-t" tabindex="-1">{called(me)}</h2><p>{ROOMS[deptOf(b)].name}</p></div>{#if !gone}<button type="button" class="btn-icon" aria-label="Open chat" title="Open chat" aria-disabled={hold.on} onclick={() => { if (!hold.on) move("view", () => store.openChat(b.id)); }}><Icon name="chat" /></button>{/if}{@render close()}</header>
    <!-- A rule that goes moves up what is under the list, what comes late moves it down: that tap must not open a file, take a rule away, or change its look or its name. -->
    <div class="body" onclickcapture={(e) => { if ((hold.on || late.on) && (e.target as Element).closest(late.on ? ".dv .f, .rules, .look, .nick" : ".look, .nick")) { e.preventDefault(); e.stopPropagation(); } }}>
      <p class="now" data-st={s.st}>{@render mark(s.st)}{inFull(s, d)}{#if s.since}<span class="num">{shortly(d.t - s.since)}</span>{/if}</p>
      {#if s.error}<p class="msg err">{s.error}</p>{/if}
      {#if gone}{#each d.now.open.filter((c) => c.bot === own && asksIt(c)) as c (c.id)}<p class="msg">{c.title}</p>{/each}{:else}
      <div class="acts" bind:this={doing}>
        {#each cards as c (c.id)}<QuestionCard botId={own} id={c.id} q={c} at={d.now.open.find((x) => x.id === c.id)?.at}
          pile={{ off: offline || (!!c.approval && !store.password), ready: () => !hold.on, send: (k) => answer(c, k), dismiss: () => store.dismissCard(own, c.id) }} />{/each}
        {#if !store.password && cards.some((c) => c.approval)}<p class="dim">{TELEGRAM}</p>{/if}
        {#if b.unread && !me.of}<div><button type="button" class="btn" aria-disabled={hold.on} onclick={() => { if (!hold.on) move("view", () => store.openChat(b.id)); }}><Icon name="chat" />Read its reply</button></div>{/if}
        {#if me.of ? s.job && turnOf(s.job) : d.talk?.bots.some((x) => x.id === id)}<div><button type="button" class="btn" onclick={() => store.openMeeting(d.talk!.id)}>Open the meeting</button></div>{/if}
        {#each jobs as j (j.key)}
          {#if jobs.length > 1}<h3>{chat(j)}</h3><p class="dim does">{STATES[jobState(j, b, d)][1]}</p>{/if}
          <RunActs {j} bot={b} title={title(j)} hold={hold.on} />
        {/each}
        {#each unsent as run (run)}<Notes {run} bot={b} running={store.aside(b, run)} steers={store.aside(b, run) && !!b.steers} />{/each}
        {#if says}{#key fresh}<OfficeSay bot={b} hold={hold.on} {fresh} start={start || fresh} sent={() => { said = `Sent to ${b.name}`; saying = fresh = false; }} />{/key}{/if}
        {#if fresh && !store.draftOf(own).trim() && !store.talk.active(own)}<div><button type="button" class="btn-ghost" aria-disabled={hold.on} onclick={() => { if (!hold.on) fresh = saying = false; }}>Cancel the request</button></div>
        {:else if !me.of && !fresh && !store.draftOf(own).trim() && (!says || inThread)}<div><button type="button" class="btn" aria-disabled={hold.on} disabled={offline} onclick={askNew}><Icon name="plus" /><span>New request</span></button></div>{/if}
        <p class="sr-only" role="status">{said}</p>
      </div>
      {#if fell.length}{@render day()}{/if}
      {#if !me.of}<ScreenShot bot={b} />{/if}
      {/if}
      {#if team.length}<dl><dt>Also</dt><dd>{#each team as x, i (x.id)}{i ? ", " : ""}{@render to(x)}{/each}</dd></dl>{/if}
      {#if facts.length > 1}<h3 class="several">{facts.length} jobs at the same time</h3>{/if}
      {#each facts as j, i (j?.key)}{@const from = j?.from ? known(who(j.from, task(j.task)?.origin)) : undefined}{@const next = j?.task != null && !j.end ? d.now.queued.find((x) => x.after === j.task) : undefined}{#if j || helps.length}<dl>
        {#if j}<dt>Task</dt><dd>{#if j.task === null}{chat(j)}{:else}<button type="button" class="lnk" onclick={() => move("view", () => store.openTask(j.task!))}>{title(j)}</button>{/if}</dd>{/if}
        {#if j && facts.length > 1}<dt>Doing</dt><dd>{STATES[jobState(j, b, d)][1]}</dd>{/if}
        {#if project(j)}<dt>Project</dt><dd>{project(j)}</dd>{/if}
        {#if j?.start && j.start !== j.end}<dt>Time</dt><dd>{shortly((j.end ?? d.t) - j.start)}</dd>{/if}
        {#if from}<dt>From</dt><dd>{@render to(from)}</dd>{/if}
        {#if helps.length && !i}<dt>With</dt><dd>{#each helps as x, i (x.id)}{i ? ", " : ""}{@render to(x)}{/each}</dd>{/if}
        {#if next}{@const x = known(next.bot)}<dt>Next</dt><dd>{#if x}{@render to(x)}: {/if}{title(next)}</dd>{/if}
        {@render follow(j?.thread)}
      </dl>{/if}{@const work = left(j)}{#if work}<SeeChanges t={work} ready={() => !hold.on} />{/if}{/each}
      {#if more.length}<dl>{#each more as t (t)}{@render follow(t)}{/each}</dl>{/if}
      {#if !gone}<dl>
        <dt>Runs on</dt><dd>{HARNESS_NAMES[harness] ?? harness}, {model ? modelName(model) : "its default model"}</dd>
        {#if !me.of && (used !== null || job)}<dt>Tokens</dt><dd>{used === null ? "Known when it ends" : `${tokens(used)} today${job ? ", this job when it ends" : ""}`}</dd>{/if}
        {#if ctx}<dt>Context</dt><dd>{tokens(ctx)} at the last call</dd>{/if}
        {#if active}<dt>Last activity</dt><dd>{hhmm(active)}</dd>{/if}
      </dl>{/if}
      {#if !me.of && (gone || !fell.length)}{@render day()}{/if}
      {#if works}{@render lately()}{/if}
      {#if judges}{@render ruled()}{/if}
      {#if !gone && cast && !me.of}{#key own}<OfficeLook bot={b} />{/key}{/if}
      {#if !gone && cast && (!me.of || me.place)}<form class="nick" onsubmit={(e) => { e.preventDefault(); void rename(nick.trim()); }}>
        <label for="of-nick">Name in the Office</label>
        <input class="input" id="of-nick" maxlength="40" autocomplete="off" placeholder="None" aria-invalid={!!refused} aria-describedby="of-nick-h" bind:value={nick} oninput={() => { refused = ""; }} />
        <button type="button" class="btn-icon" aria-label="Another name" title="Another name" onclick={() => rename(newName(taken()))}><Icon name="retry" /></button>
        <button type="submit" class="btn">Save</button>
        <p class={refused ? "bad" : "dim"} id="of-nick-h" aria-live="polite">{refused || (me.place ? "Leave it empty for the one it came with." : "Leave it empty for no name.")}</p>
      </form>{/if}
    </div>
    {#if judging}{@const kind = judging}<RuleDialog bot={b} {kind} save={(text) => saveRule(b, kind, text)} close={() => { judging = null; hold.start(); }} />{/if}
    <!-- Out of .body, which takes the margins off what is in it. MWG dialog, light-dismiss-a-dialog. -->
    {#if handing !== null && picked}
    <dialog class="dlg hand" bind:this={dialog} aria-labelledby="ho-t" closedby="any" onclose={shut} onclick={(e) => { if (e.target === dialog) dialog?.close(); }}>
      <header><div><h2 id="ho-t">Hand on a job</h2></div><button type="button" class="btn-icon" aria-label="Close" onclick={() => dialog?.close()}><Icon name="close" /></button></header>
      <label class="dlg-field"><b>What {b.name} finished</b>
        <select class="input" value={picked.task} onchange={(e) => { handing = +e.currentTarget.value; }}>{#each over as j (j.key)}<option value={j.task}>{title(j)}, {hhmm(j.end!)}{j.st === "fail" ? ", failed" : ""}</option>{/each}</select></label>
      <div><h3 id="ho-to">To</h3><p class="dim" id="ho-d">Nothing is sent: you get a draft to finish and send.</p></div>
      <ul class="all" aria-labelledby="ho-to" aria-describedby="ho-d">
        {#each bots.filter((x) => x.id !== id) as x (x.id)}{@const no = cant(x)}<li><button type="button" data-st={no ? undefined : st[x.id].st} aria-disabled={!!no} onclick={() => hand(x)}>{@render pic(x)}<span><b>{called(x)}</b><small>{no || inFull(st[x.id], d)}{store.draftOf(x.id).trim() ? ". Has a draft of yours" : ""}</small></span>{#if !no}<Icon name="right" />{/if}</button></li>{/each}
      </ul>
    </dialog>
    {/if}
  {/if}
</section>

<style>
  .of-card { position: absolute; top: 14px; right: 14px; width: min(340px, calc(100% - 28px)); max-height: calc(100% - 28px); overflow: auto; scroll-padding-top: 76px; /* its head stays on top of what gets the focus */ overscroll-behavior: contain; border-radius: var(--r-lg); background: var(--bg-raised); box-shadow: var(--float); cursor: default; user-select: text; -webkit-user-select: text; touch-action: pan-y; scrollbar-width: thin; animation: card-in var(--motion-enter) var(--motion-ease-out); }
  @keyframes card-in { from { opacity: 0; transform: translateY(var(--motion-shift)); } }
  header { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 10px; padding: 14px 10px 10px 16px; background: var(--bg-raised); }
  canvas { width: 40px; height: 40px; image-rendering: pixelated; flex: none; } .pic { display: grid; flex: none; } header canvas { width: 48px; height: 48px; border-radius: var(--r-sm); background: var(--bg-sunken); }
  header div { flex: 1; min-width: 0; } h2 { margin: 0; font-size: var(--t-lg); font-weight: var(--w-bold); line-height: 1.2; overflow-wrap: anywhere; } h2:focus { outline: none; } header p { margin: 2px 0 0; font-size: var(--t-sm); color: var(--fg-dim); }
  .body, .acts { display: grid; grid-template-columns: minmax(0, 1fr); } .body { gap: 14px; padding: 2px 16px 18px; } .body > * { margin: 0; }
  .sign { width: 15px; height: 15px; fill: currentColor; flex: none; }
  .now { display: flex; align-items: center; gap: 8px; font-weight: var(--w-semi); } .now .sign { width: 18px; height: 18px; } .now .num { margin-left: auto; font-weight: var(--w-reg); color: var(--fg-dim); font-size: var(--t-sm); }
  :is(.now, .all button)[data-st="waiting_user"] { --st: var(--attn-ink); } :is(.now, .all button)[data-st="error"] { --st: var(--fail-ink); }
  .now { color: var(--st, var(--fg)); } .all :is(small, .sign) { color: var(--st, var(--fg-dim)); }
  .msg { display: grid; gap: 8px; justify-items: start; padding: 10px 12px; border-radius: var(--r-sm); background: var(--attn-soft); font-size: var(--t-sm); overflow-wrap: anywhere; } .err { background: var(--fail-soft); }
  .held :global(:is(.btn, .btn-ghost, .btn-icon)[aria-disabled="true"]) { opacity: 1; } /* a pause of a moment, not a button that is off: no blink each time the card opens */
  .acts { gap: 10px; } .acts h3 { margin: 4px 0 0; overflow-wrap: anywhere; } .acts :global(.ask) { margin: 0; padding: 14px; } .acts :global(.ask-opts .opt) { flex: 1 1 auto; } .acts :global(.btn-ghost:disabled), .acts :global(:is(.btn, .opt):disabled) { opacity: .45; cursor: default; }
  dl { display: grid; grid-template-columns: 84px minmax(0, 1fr); gap: 7px 12px; font-size: var(--t-sm); } dt, .dim, .past :is(time, .r) { color: var(--fg-dim); } dd { margin: 0; overflow-wrap: anywhere; }
  .nick { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; } .nick label { flex: 1 0 100%; font-size: var(--t-sm); font-weight: var(--w-semi); } .nick .input { flex: 1; min-width: 0; } .nick .input[aria-invalid="true"] { border-color: var(--fail-ink); } .nick p { flex: 1 0 100%; margin: 0; overflow-wrap: anywhere; } .bad { font-size: var(--t-sm); color: var(--fail-ink); }
  .body > .btns { grid-column: 1; } .why { font-size: var(--t-sm); } .rows { display: grid; gap: 12px; } .rows li { display: grid; gap: 2px; overflow-wrap: anywhere; } .rows b { font-weight: var(--w-semi); } .rows .btns { grid-column: 1; margin-top: 4px; } .rows :is(.btn, .btn-ghost):disabled { opacity: .45; cursor: default; } .several { margin-bottom: -6px; } .acts p.does { margin-top: -8px; }
  .all-dv { margin-top: 10px; } .body > .next { margin-bottom: -6px; padding-top: 14px; border-top: 1px solid var(--line); }
  .todo { padding-top: 14px; border-top: 1px solid var(--line); } .todo :global(h3) { margin: 0 0 6px; font-size: var(--t-sm); font-weight: var(--w-semi); } .body h3 .num, .todo :global(.dim) { color: var(--fg-dim); } .todo :global(.pd-b) { gap: 4px 2px; } .todo :global(.pd-b .btn-ghost) { padding-inline: 8px; } .todo :global(li[draggable="true"]) { cursor: grab; } .todo :global(h3 .num) { color: var(--fg-dim); }
  .steps li { display: grid; gap: 2px; font-size: var(--t-sm); overflow-wrap: anywhere; } .steps li + li { margin-top: 10px; } .steps li > div { display: flex; flex-wrap: wrap; column-gap: 8px; } .steps li > div > :first-child { font-weight: var(--w-semi); }
  dl + dl, .body > :global(.see + dl), .nick, .past { padding-top: 14px; border-top: 1px solid var(--line); }
  h3 { margin: 0 0 6px; font-size: var(--t-sm); font-weight: var(--w-semi); } :is(ul, ol) { list-style: none; margin: 0; padding: 0; } .dim { margin: 0; font-size: var(--t-sm); } .acts :global(.dim) { margin: 0; font-size: var(--t-sm); color: var(--fg-dim); }
  .past ul { display: grid; gap: 6px; font-size: var(--t-sm); } .past li { display: grid; grid-template-columns: 44px minmax(0, 1fr) auto; gap: 8px; overflow-wrap: anywhere; } .past .fell { align-items: start; } .fell > div:not(.btns) { grid-column: 2 / -1; color: var(--fail-ink); } .btns { grid-column: 2 / -1; display: flex; flex-wrap: wrap; gap: 4px 8px; } .btns .btn-ghost:first-child { margin-left: -10px; } .fell p { margin: 0; } .past :is(.btn, .btn-ghost):disabled, .body > div > .btn:disabled { opacity: .45; cursor: default; } .bad { margin: 0; }
  .bar { display: flex; gap: 2px; height: 8px; } .bar i { min-width: 0; border-radius: 2px; background: var(--fg-dim); } .bar i + i { background: var(--fail-ink); }
  .week dl { margin: 0; } .week dd .dim { display: block; }
  .judge { display: flex; flex-wrap: wrap; gap: 0 8px; } .past.rules ul { gap: 12px; } .past.rules li { grid-template-columns: minmax(0, 1fr); gap: 4px; border-radius: var(--r-sm); } .rules p { margin: 0; } .rules b { font-weight: var(--w-semi); } .rules .btns { grid-column: 1; } .rules .num { font-weight: var(--w-reg); }
  .lnk { text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--line-strong); text-align: left; }
  .all { padding: 0 8px 12px; } .all button { width: 100%; display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; align-items: center; gap: 10px; min-height: 52px; padding: 4px 10px 4px 6px; border-radius: var(--r-sm); text-align: left; }
  .all button:hover { background: var(--bg-hover); } .all span { display: grid; min-width: 0; } .all b { font-weight: var(--w-semi); overflow-wrap: anywhere; } small { font-size: var(--t-sm); }
  .past .btn { margin-top: 10px; } .past li .btn { margin-top: 0; } .hand { cursor: default; } .hand > :is(label, div) { margin: 0 16px 14px; } .hand > div { margin-bottom: 4px; } .hand h3 { margin-bottom: 2px; } .hand select { width: 100%; } .hand .all { padding-bottom: max(12px, env(safe-area-inset-bottom)); }
  .all [aria-disabled="true"] { cursor: default; } .all [aria-disabled="true"]:hover { background: none; } .all [aria-disabled="true"] :is(canvas, b) { opacity: .5; }
  @container stage (max-width: 620px) and (min-height: 420px) { .of-card { top: auto; left: 0; right: 0; bottom: 0; width: 100%; max-height: 62%; border-radius: var(--r-lg) var(--r-lg) 0 0; padding-bottom: env(safe-area-inset-bottom); } }
  /* A keyboard is open, or the phone lies on its side: the card takes what is left. */
  @container stage (max-width: 620px) and (max-height: 419.98px) { .of-card { inset: 0; width: 100%; max-height: 100%; border-radius: 0; animation: none; } }
  @media (max-width: 720px) { .nick .input { font-size: 16px; } } /* no zoom on iOS focus */
  @media (pointer: coarse) { .acts :global(kbd) { display: none; } :is(.btn, .btn-ghost, .nick .input) { min-height: var(--tap); } .lnk { min-height: var(--tap); display: inline-flex; align-items: center; padding-block: 12px; margin-block: -12px; } /* the room for a finger is around the words: a title on two lines keeps clear of what is under it */ .rows:has(.dim.lnk) { gap: 24px; } .rows li:has(.dim.lnk), .steps li { gap: 5px; } .steps li + li { margin-top: 24px; } .steps li > div { display: contents; } .steps li .lnk { justify-self: start; } } /* one under the other: no target covers the next */
</style>
