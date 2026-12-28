<script lang="ts">
  // The Office (ADR 0030): every Bot as a person at its desk, and one more of it for each other job it has, doing what it really does now. A tap on a person only opens its card:
  // what acts on a Bot is a button in there. What each Bot does is a pure function of the store's data (lib/office.ts); the drawing is lib/officestage.ts.
  import { tick, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { store, botState, EVERYONE } from "../lib/store.svelte.ts";
  import { at, jobs, merge, type Job } from "../lib/bridge.ts";
  import { bubble, byProject, type AtWork, chatRuns, deptOf, failures, lasting, links, named, news, noteRun, passage, resting, staff, turned, urgent, wake, whose, type Body, type Crew, type Data, type Marks, type Status, type Talk, type View, STATES, unnamed } from "../lib/office.ts";
  import { season } from "../lib/officeseason.ts";
  import { absence, bars, days, due, eats, fitted, grown, MEAL, morning, newDay, things, tightest, trophy, type Update } from "../lib/officethings.ts";
  import { flow, threadOf } from "../lib/officeflow.ts";
import { past, periods, type Past, type Period } from "../lib/replay.ts";
  import { groups, TODO } from "../lib/pending.ts";
  import { health } from "../lib/health.svelte.ts";
  import { sign } from "../lib/officeart.ts";
  import { EDGE, ROOMS, type Building, type Seat } from "../lib/officemap.ts";
  import { Camera, Stage } from "../lib/officestage.ts";
  import { Chime } from "../lib/officesound.ts";
  import { hhmm, shortly } from "../lib/format.ts";
  import { clock as dated } from "../lib/limits.ts";
  import { getEnded, getMeeting, getMeetings, getMilestones, getPast, getUpdate, getVersion } from "../lib/api.ts";
  import type { Bot, Ended, MeetingRow, Milestones } from "../lib/types.ts";
  import Icon from "./Icon.svelte";
  import OfficeCard from "./OfficeCard.svelte";
  import OfficePostcard from "./OfficePostcard.svelte";
  import OfficeTime from "./OfficeTime.svelte";
  import OfficeView from "./OfficeView.svelte";

  // ---- What there is to show ----
  // The meeting at work, or the last one (ADR 0035): read when the Office opens, when one begins and when it ends, never on a timer.
  let met = $state.raw<{ /** The one asked for; none: the last one. */ of?: number; /** Left out: it couldn't be read. */ m?: MeetingRow | null }>(), wants = 0;
  $effect(() => {
    void store.meetingRev;
    const id = store.meeting?.id, n = ++wants;
    if (id !== undefined && untrack(() => met?.of === id && met.m)) return; // who is in it doesn't change
    (id === undefined ? getMeetings().then((r) => r.meetings[0] ?? null) : getMeeting(id)).catch(() => undefined).then((m) => { if (n === wants) met = { of: id, m }; });
  });
  const read = $derived(!!met && met.of === store.meeting?.id);
  // Who speaks comes with the turn: they go round in their order (meeting.rs), so no read can be late for it.
  const talk = $derived.by((): Talk | null => {
    const now = store.meeting, m = met?.m;
    return now && m?.id === now.id ? { ...now, bots: m.bots, speaking: now.turn > now.turns ? null : m.bots[(now.turn - 1) % m.bots.length].id, since: m.createdAt } : null;
  });

  let loaded = $state(false), ready = $state(false), clock = $state(0);
  const refresh = () => (clock = Date.now());
  const load = () => store.loadOffice().then(() => { loaded = true; });
  // Nothing to show after as long as a read may take: say it. "Try again" also makes a new live stream, or an old dead one would keep the office waiting.
  let late = $state(false), tries = $state(0);
  $effect(() => { void tries; if (view) return; late = false; const timer = setTimeout(() => (late = true), 15_000); return () => clearTimeout(timer); });
  function again() { tries++; if (offline) void store.resume(); load(); }
  $effect(() => { untrack(load); });
  $effect(() => { if (loaded && read) ready = true; });
  const offline = $derived(!store.online || store.stale);
  // From the moment something may have been missed (no connection, or the page slept) until the next full load, the office stays as it was
  // last seen: what happened meanwhile is not acted out, people are simply where they are now, also at the table.
  let gap = $state<number | null>(null);
  $effect(() => { if (offline) gap ??= Date.now(); else if (gap !== null && read && (store.syncedAt ?? 0) >= gap) gap = null; });
  const frozen = $derived(!ready || gap !== null);

  const bots = $derived([...store.bots.filter((b) => b.primary), ...store.bots.filter((b) => !b.primary && !b.hidden)]);
  const now = $derived.by(() => { void clock; const t = Date.now(); return at({ bots: store.bots, jobs: jobs(store.board ?? [], chatRuns(store.day?.runs ?? [], store.bots)), cards: merge(store.day?.cards ?? [], store.cards, t) }, null, t - 864e5, botState, true); });
  let has: Crew | undefined, places: Record<string, number> | undefined; // who had which job a moment ago, and who did which: it stays with them
  const live = $derived.by((): View => {
    void clock;
    const d: Data = { bots: store.bots, tasks: store.board ?? [], now, doing: store.doing, harnesses: store.harnesses, paused: store.paused, talk, staff: store.fullStaff, atWork: store.cast !== "people", t: Date.now() }, n = store.night?.now, on = n?.state === "working" || n?.state === "testing", job = d.tasks.find((k) => k.id === n?.taskId), team = staff(bots, d, has, places), who = whose(team);
    if (loaded) ({ crew: has, held: places } = team); // before the jobs are read nobody has one, and that is no news
    return { d, bots, ...team, wires: links(now, d.tasks, bots, who), night: on ? { bot: job ? who(job.bot, job.id) : null, title: job?.title || (n!.jobId ? `Job #${n!.jobId}` : "") } : null };
  });
  let seen = $state.raw<View | null>(null); // the live office, as last seen
  $effect(() => { const v = live; if (!frozen) seen = v; });
  // Looking back (ADR 0034): the same scene at a past time. It can't be taken for now: "Replay" stays on show, and nothing in it acts.
  let wall = $state(false); // for a second monitor: see "Wall mode"
  let replay = $state(false), then = $state.raw<View | null>(null), playing = $state(false);
  const view = $derived.by(() => { const v = then ?? seen; return v && store.cast !== "people" ? unnamed(v) : v; }), held = $derived(frozen && !then);
  function toLive() {
    replay = false; then = null;
    void tick().then(() => { if (document.activeElement === document.body) document.getElementById("of-back")?.focus({ preventScroll: true }); });
  }
  // An update that isn't installed: read when the Office opens, after each full load (the server may have restarted with it), when its card opens, and every 10 minutes. The server itself looks for one once an hour at most.
  let update = $state.raw<Update | null>(null), looked = 0;
  const unpack = $derived(store.peek === "#update");
  async function look() {
    looked = Date.now();
    try {
      const state = await getUpdate().catch((e) => { if (e.status === 503) update = null; /* updates are off */ throw e; }), { update: fresh, commit } = await getVersion(); // the phase first: if the update ends in between, what is left to install is read after it
      update = fresh ? { fresh, state } : null;
      done = fitted(commit, state);
      store.officeBell ??= done ?? "none"; // the first time here: what was installed before is no news
    } catch { /* else what was read stays */ }
  }
  $effect(() => { void store.syncedAt; if (!frozen) untrack(look); });
  $effect(() => { if (unpack) untrack(look); });
  $effect(() => { void clock; if (!frozen && Date.now() - looked > 600_000) untrack(look); });
  $effect(() => { if (frozen || update?.state.phase !== "installing") return; const timer = setTimeout(look, 10_000); return () => clearTimeout(timer); }); // the new server answers a little before the update is written down as installed
  // The bell in Business: once on each device for each update of SuperBot that is installed for good, as soon as you are here to see it.
  let done = $state<string | null>(null), rung = $state(false);
  $effect(() => {
    if (!done || frozen || replay || (store.phone && store.pane !== "main") || !view || document.hidden || done === store.officeBell) return;
    store.officeBell = done; rung = true; stage?.ring(); chime.ring("bell");
  });
  $effect(() => { if (!rung) return; const timer = setTimeout(() => (rung = false), 20_000); return () => clearTimeout(timer); });
  // The cats, if they are on. They eat for a while after the feeder told a meal, and for no other reason.
  const cats = $derived.by(() => { void clock; return !store.officeCats ? null : eats(store.feeder, Date.now()) ? "eat" : "rest"; });
  $effect(() => { if (cats !== "eat") return; const timer = setTimeout(refresh, Math.max(0, store.feeder!.at! + MEAL - Date.now()) + 50); return () => clearTimeout(timer); });
  // You at your desk: what waits for your answer, and what is to do. Not looking back, nor on a wall: then nobody sits there.
  const you = $derived(view && !view.past && !wall ? { look: store.officeMe, asks: store.oldest.map((c) => store.bot(c.botId)?.color ?? "#6a6577"), todo: groups(store.pending?.items ?? [], view.d.t).todo.length } : null);
  // The screen in Business: what was finished and failed in each of the last days. Read when the Office opens, after each full load, when a job ends and when a day begins; what couldn't be read, a minute later.
  let ends = $state.raw<Ended[] | null>(null), counted = 0, counts = 0;
  const today = $derived(seen ? days(seen.d.t).at(-1)! : 0), ended = $derived(seen?.d.now.ended.find((j) => j.task !== null)), lastEnd = $derived(ended && `${ended.key} ${ended.end}`);
  const count = () => { const n = ++counts; counted = Date.now(); getEnded(days(counted)).catch(() => null).then((r) => { if (n === counts) ends = r; }); };
  $effect(() => { void store.syncedAt; void today; void lastEnd; if (!frozen) untrack(count); });
  $effect(() => { void clock; if (!frozen && !untrack(() => ends) && Date.now() - counted > 60_000) untrack(count); });
  const daily = $derived(view && !view.past && ends?.at(-1)?.from === days(view.d.t).at(-1) ? ends : null); // never yesterday's as today's
  // The things that say something true (ADR 0030): from what the app reads anyway, and the routines, read again when one is due.
  const about = $derived(view ? things(view, { board: !!store.board, health: offline ? null : health.data, limits: store.limits, plans: store.plans, jobs: daily, meeting: met?.m, update, cats: cats ? { feeder: store.feeder, eat: cats === "eat" } : undefined, you: { name: store.me.name.trim().split(/\s+/)[0] || "You", asks: store.cards.length }, company: store.company.name }) : []);
  const pinned = $derived(about.find((x) => x.id === "#queue")?.rows.map((r) => view!.d.bots.find((b) => b.id === view!.d.tasks.find((k) => k.id === r.task)?.bot)?.color ?? "#6a6577") ?? []);
  const mail = $derived(view && !view.past && !wall ? view.bots.filter((b) => b.unread).map((b) => b.id) : []); // looking back: what was unread then isn't kept
  // The request you follow: its people stay lit, the others fade, and the lines are its own.
  const thread = $derived(threadOf(store.peek)), request = $derived(view && thread !== null ? flow(thread, view.d) : null);
  const wires = $derived.by(() => { if (!view || !request) return view?.wires ?? []; const { now, tasks } = view.d, of = (j: Job) => j.thread === thread; return links({ ...now, running: now.running.filter(of), queued: now.queued.filter(of) }, tasks, view.bots, whose(view)); });
  /** Of a Bot with more jobs, only who has this one; the Bot itself if it is only next. */
  const lit = $derived.by(() => { const { people = [], st = {} } = view ?? {}, on = (x: Body) => st[x.id].job?.thread === thread; return new Set([...(request?.team ?? [])].flatMap((id) => { const all = people.filter((x) => (x.of ?? x.id) === id), of = all.filter(on); return (of.length ? of : all.slice(0, 1)).map((x) => x.id); })); });
  const holder = $derived([...lit][0] ?? null);
  $effect(() => { if (holder) { const id = holder; void tick().then(() => cam?.look(id)); } }); // who has it stays in sight, also when it passes on
  // The projects at work, if they are on: the one you tap keeps its people lit, until the next tap. A request you follow goes first.
  const projects = $derived(view && store.officeProjects && !wall ? byProject(view, projectOf) : null);
  /** By its id. A task outside every project may still name one: then it is that one, if it isn't archived. */
  function projectOf(j: Job) {
    const id = store.projectOf(j.thread), name = view!.d.tasks.find((k) => k.id === j.task)?.project, p = store.projects?.find((x) => x.id === id) ?? store.openProjects.find((x) => x.name === name);
    return p ? { id: p.id, name: p.archivedAt === null ? p.name : `${p.name} (archived)` } : name ? { id: `name:${name}`, name } : null;
  }
  let project = $state.raw<AtWork | null>(null);
  /** With the one you picked, also when nobody works on it any more. */
  const chips = $derived(projects && [...projects, ...(project && !projects.some((x) => x.id === project!.id) ? [{ ...project, who: new Set<string>() }] : [])]);
  const glow = $derived(holder ? lit : project ? chips?.find((x) => x.id === project!.id)?.who : undefined);
  function pick(p: AtWork) {
    project = project?.id === p.id ? null : p;
    if (request) store.closeSide();
    const [first] = project?.who ?? [];
    if (first) cam?.look(first);
  }
  // While you were away, if it is on: one card for each absence, once the office is here, and never over what you opened.
  const AWAY = "#away";
  let missed = $state.raw<Past | null>(null);
  const absent = $derived(missed && seen && !replay ? absence(missed, seen) : null);
  const here = $derived(!wall && !(store.phone && store.pane !== "main")), welcome = $derived(store.officeAway && here);
  // This morning: by itself the first time the Office is here in a day, from where the last one ended, and from your desk whenever you ask. It takes the place of that absence's card.
  const MORNING = "#morning", DAY = 864e5;
  let report = $state.raw<Past | null>(null), taking = $state<"reading" | "failed" | "">(""), begin = $state.raw<Period>(), takes = 0;
  const stand = $derived(report && seen && !replay ? morning(report, seen) : null);
  /** `asked`: from your desk, so its card is open while it is read. */
  async function take(asked: boolean) {
    const n = ++takes, to = Date.now(), old = store.stood, first = newDay(old?.at, to), from = Math.max((first ? old?.at : old?.from) ?? to - DAY, to - 6 * DAY); // /api/day gives a week at most
    taking = "reading";
    if (asked) { report = null; store.openCard(MORNING); }
    try {
      const of = { id: "morning", name: `Since ${dated(from, to)}`, from, to }, r = past(of, ...(await getPast(from, to)));
      if (n !== takes) return;
      taking = "";
      if (!main || (asked ? store.peek !== MORNING : !here || !store.officeMorning || replay || document.hidden || store.peek)) return; // you went elsewhere while it was read: not shown yet
      report = r;
      if (first) store.setStood(from, to);
      store.awayTold = store.awayFrom;
      if (!asked && stand?.groups.length) store.openCard(MORNING);
    } catch { if (n === takes) taking = "failed"; } // by itself it says nothing: it tries again the next time the Office is here
  }
  $effect(() => { if (here && store.officeMorning && !frozen && !replay) untrack(() => { if (!document.hidden && !store.peek && taking !== "reading" && newDay(store.stood?.at, Date.now())) void take(false); }); });
  $effect(() => { if (!frozen && store.peek === MORNING && !report && !taking) untrack(() => void take(true)); }); // a phone's reload keeps the card, not what was read
  $effect(() => {
    const from = store.awayFrom;
    if (!welcome || frozen || replay || from === null || from === store.awayTold || (store.officeMorning && newDay(store.stood?.at, Date.now()))) return;
    store.awayTold = from;
    const [of] = periods(Date.now(), from);
    getPast(of.from, of.to).then((r) => {
      if (store.awayFrom !== from) return;
      if (!main || !welcome) return void (store.awayTold = null); // turned off, or you went elsewhere, while it was read: not shown yet
      missed = past(of, ...r);
      if (absent && !store.peek) store.openCard(AWAY);
    }, () => { if (!main || !welcome) store.awayTold = null; else store.awayLost = true; }); // not again by itself: the button in the head is still there
  });
  const shown = $derived(!!view && !!store.peek && (store.peek === EVERYONE || (store.peek === AWAY && !!absent) || (store.peek === MORNING && !replay) || !!view.st[store.peek] || !!request || about.some((x) => x.id === store.peek)));
  let asked = Date.now(); // at most once a minute: the server's clock may be behind this one, and would give the same time again
  $effect(() => { void clock; const t = Date.now(); if (!frozen && t - asked > 60_000 && (!store.plans || due(store.plans) < t - 5000)) { asked = t; void store.fetchPlans(); } });
  // The milestones: read when the Office opens, for the trophy and what the company got as it grew, and each time the card of the bookcase or of the sign does.
  let miles = $state.raw<Milestones>(), unread = $state(false);
  const books = $derived(store.peek === "#done" || store.peek === "#company");
  $effect(() => { if (books || !untrack(() => miles)) getMilestones().then((m) => { miles = m; unread = false; }, () => (unread = true)); });
  let mute = $state(false); // Esc hides the label under the pointer or the focus, until either leaves (WCAG 1.4.13)
  $effect(() => { const timer = setTimeout(refresh, seen ? wake(seen.d, seen.st) : 15_000); return () => clearTimeout(timer); });

  // ---- The stage ----
  let main = $state<HTMLElement>(), box = $state<HTMLElement>(), world = $state<HTMLElement>(), cv = $state<HTMLCanvasElement>();
  let stage: Stage | undefined, cam: Camera | undefined;
  let map = $state.raw<Building | null>(null), zoom = $state([1, 1, 2]); // now, least, most
  let beside = $state(false); // there is room for a card at the side: as the container query of OfficeCard
  let lines = $state(false), saving = $state(false), full = $state(false), posting = $state(false), said = $state("");
  const dark = new MediaQuery("prefers-color-scheme: dark"), less = new MediaQuery("prefers-reduced-motion: reduce");
  const still = $derived(less.current || !store.motion), calm = $derived(still || saving), rests = $derived(calm || (!!then && !playing));
  const light = $derived(view?.night ? "night" : store.scheme === "dark" || (store.scheme === "light dark" && dark.current) ? "dusk" : "day");
  const li: Record<string, HTMLLIElement> = {};
  /** Names and bubbles follow the people: written by hand, 30 times a second while somebody walks. */
  function place() {
    if (!box || !cam) return;
    const small = cam.s < 1.7, tiny = cam.s < 1.2;
    box.toggleAttribute("data-small", small); box.toggleAttribute("data-tiny", tiny);
    for (const w of stage?.who.values() ?? []) {
      const el = li[w.b.id], down = !!w.path || !w.at.desk;
      if (!el) continue;
      for (const [k, v] of [["--x", w.x + EDGE], ["--y", w.y + EDGE], ["--drop", down ? 1 + ((small || w.at.ask) && !w.path ? w.at.low ?? 0 : 0) : tiny && map!.seats.indexOf(w.at as Seat) % 2 > 0 /* two rows of names where the next ones would touch */ ? 14 + (plan ? 18 / cam.s /* as high as a name is on the screen */ : 15) : 14], ["--lift", w.at.lift ?? 0]] as const) el.style.setProperty(k, String(v));
      el.toggleAttribute("data-quiet", !!w.b.stays); // the pointer, the focus and a tap show it
       el.toggleAttribute("data-spot", !w.at.desk); el.toggleAttribute("data-ask", !!w.at.ask && !w.path); el.toggleAttribute("data-walk", !!w.path); el.toggleAttribute("data-up", !!w.at.up && !w.path);
    }
  }
  $effect(() => {
    const s = (stage = new Stage(cv!, place)), c = (cam = new Camera(box!, world!, s, () => { zoom = [c.k, ...c.range]; place(); })), off = new AbortController(), { signal } = off;
    const drag = c.listen(signal, ".of-card, .of-tools, .is-wall *");
    // The second of a double tap that closed a window of the card: it neither takes the focus nor closes or changes what came up.
    for (const x of ["mousedown", "click"]) box!.addEventListener(x, (e) => { if (store.leftChanges.on) { e.preventDefault(); e.stopPropagation(); } }, { signal, capture: true });
    let from: Element | null = null; // where the press began: out of the card, and let go on the office, it is no tap on it
    box!.addEventListener("pointerdown", (e) => { from = e.target as Element; }, { signal, capture: true });
    box!.addEventListener("click", (e) => {
      const on = e.target as Element;
      if (wall) return leave(); // the button too: it has no click of its own
      if ((e.detail && drag.moved()) /* the keyboard never drags */ || !on.isConnected || (e.detail && from?.closest(".of-card") && !on.closest(".of-card"))) return;
      const bot = on.closest<HTMLElement>("li[data-id]");
      const room = map?.rooms.find((r) => r.id === on.closest<HTMLElement>("[data-room]")?.dataset.room);
      if (room) c.center(room.X + room.W / 2 + EDGE, room.Y + room.H / 2 + EDGE); // no need to drag (WCAG 2.5.7)
      const thing = on.closest<HTMLElement>("li[data-thing]");
      if (bot || thing) store.openCard(bot?.dataset.id ?? thing!.dataset.thing!); else if (!on.closest(".of-card, .of-tools, .of-note") && store.peek) store.closeSide();
    }, { signal });
    world!.addEventListener("focusin", (e) => { const el = e.target as Element; if (el.matches(":focus-visible")) { box!.scrollTo(0, 0); const { id, thing } = el.closest<HTMLElement>("li")!.dataset; c.look(id ?? thing!); } }, { signal });
    const size = new ResizeObserver(() => {
      if (!box!.clientWidth) return;
      beside = box!.clientWidth > 620;
      const kind = box!.clientWidth < 700 ? "tall" : "wide";
      if (map?.kind === kind) { c.resize(); if (store.peek && store.peek !== EVERYONE) c.look(holder ?? store.peek); return place(); }
      lay(kind);
    });
    size.observe(box!);
    return () => { off.abort(); size.disconnect(); s.destroy(); stage = cam = undefined; };
  });
  /** Where its label must end: on a phone yours stays in its room, or it would touch the bubble of the next one. */
  const wallOf = (id: string) => { if (id === "#company" && map!.kind === "tall") return map!.w / 2 - 40; // left of the sign, outside
    const r = id === "#you" && map!.kind === "tall" && map!.rooms.find((r) => r.id === "direction"); return r ? r.X + r.W : map!.w; };
  const plan = $derived(store.fullStaff > 0);
  let laid: boolean | undefined;
  function lay(kind: Building["kind"]) { laid = plan; stage!.layout(kind, plan); fresh = true; map = stage!.map; cam!.fit(wall); if (store.peek && store.peek !== EVERYONE) cam!.look(holder ?? store.peek); }
  $effect(() => { if (plan !== laid) untrack(() => { if (map) lay(map.kind); }); }); // before the next one: people go to desks that are there
  $effect(() => { if (stage) stage.asleep = store.phone && store.pane !== "main"; });
  let fresh = true; // nobody is in place yet: no walking in
  let board: unknown; // the tasks last shown
  let back = false, flown = 0; // looking back; the past time whose passages were shown
  $effect(() => {
    if (held || back !== !!then) fresh = true;
    back = !!then;
    if (!stage || !map) return;
    Object.assign(stage, { still: held, calm: rests, links: lines || !!request, pick: request ? null : store.peek });
    if (!view) return;
    if (stage.cast !== store.cast) { stage.cast = store.cast; fresh = true; } // a change of characters is there at once
    stage.set({ people: view.people, st: view.st, wires, team: glow, night: view.night?.bot ?? null, light, t: view.d.t, quota: view.past || wall ? null : (tightest(store.limits, view.d.paused, view.d.t)?.left ?? 0) / 100, queue: pinned, jobs: daily && bars(daily), mail, you, season: store.officeTree ? season(view.d.t)?.look ?? null : null, trophy: trophy(miles, view.d.t), grown: grown(miles, view.d.t), company: store.company.symbol, parcel: !wall && about.some((x) => x.id === "#update"), cats: view.past ? null : cats, past: !!view.past }, !fresh && (!view.past || view.past.walk));
    // A passage is shown once, and only if it happened while you were looking.
    if (view.past) { if (view.past.walk && !fresh && view.d.t !== flown) for (const m of view.past.moves) { const way = passage(m, view.d.tasks, whose(view)); if (way) stage.fly(...way); } flown = view.d.t; }
    if (frozen || view.past) store.moved = [];
    else if (view.d.tasks !== board) for (const s of store.moved.splice(0)) { const way = fresh ? null : passage(s, view.d.tasks, whose(view)); if (way) stage.fly(...way); }
    if (!held) { board = view.d.tasks; fresh = false; }
  });

  // ---- The card ----
  let was: string | null = null;
  $effect(() => {
    const id = store.peek, old = was;
    was = id;
    if (id === old) return;
    void tick().then(() => {
      if (id) { if (!document.activeElement?.closest(".of-card")) document.getElementById("card-t")?.focus({ preventScroll: true }); /* else it opened with the cursor in its draft */ if (id !== EVERYONE) cam?.look(id); else cam?.uncover(); return; }
      cam?.uncover();
      if (document.activeElement === document.body) (li[old!]?.querySelector("button") ?? document.getElementById("of-all"))?.focus({ preventScroll: true });
    });
  });
  // That Bot is gone, or looking back doesn't have that thing. One more person of a Bot goes when its job is over: then the Bot's own card.
  $effect.pre(() => {
    if (!view || !store.peek || shown) return;
    const bot = store.peek.replace(/#\d+$/, "");
    if (bot === store.peek || !view.st[bot]) store.closeSide(); else store.openCard(bot);
  });
  // Who can't see the bubbles hears of the two that matter, when they begin: not of every state.
  let told: Record<string, string> | undefined;
  $effect(() => {
    if (!seen) return;
    const { people, st } = seen, old = told, next = (told = Object.fromEntries(people.map((b) => { const s = st[b.id]; return [b.id, [s.st === "waiting_user" && "needs you", (s.st === "error" || s.others.includes("error")) && "failed"].filter(Boolean).join(" and ")]; })));
    if (old && people.some((b) => next[b.id] !== (old[b.id] ?? ""))) said = people.filter((b) => next[b.id] && next[b.id] !== old[b.id]).map((b) => `${store.cast === "people" ? named(b) : b.name} ${next[b.id]}`).join(", ");
  });
  $effect(() => { void store.cast; said = ""; }); // what was said may hold a person's name, and isn't said again
  // The two sounds, if they are on: only for what happens while you are here. After a gap, a reload or a hidden page what is already there is no news.
  let marks: Marks | undefined;
  const chime = new Chime((r) => store.officeSounds && !replay && !frozen && !document.hidden && (r !== "need" || need.length > 0));
  $effect(() => {
    if (frozen) { marks = undefined; return; }
    const n = news(live, marks);
    marks = n.marks;
    if (n.ring) chime.ring(n.ring);
  });
  $effect(() => () => chime.close());
  const need = $derived(seen?.people.filter((b) => seen!.st[b.id].st === "waiting_user") ?? []);
  const failed = $derived(seen ? failures(seen.d.now, seen.bots) : []), fell = $derived(seen?.bots.filter((b) => failed.some((j) => j.bot === b.id)) ?? []);
  /** The card of the first of them, and with each press of the next one. */
  function next(of: Bot[]) { if (replay) toLive(); store.openCard(of[(of.findIndex((b) => b.id === store.peek) + 1) % of.length].id); }

  // ---- A file dropped on a person, or on its card: it waits in what you are writing to that Bot. A thing to do from your desk's card, dropped on a person: the window that asks opens. Nothing is sent by a drop ----
  let over = $state<string | null>(null);
  const el = (e: DragEvent) => (e.target instanceof Element ? e.target : (e.target as Text).parentElement!); // Firefox can drag over the text itself (bug 1709832)
  const under = (e: DragEvent) => { const on = el(e), id = on.closest<HTMLElement>("li[data-id]")?.dataset.id ?? (on.closest(".of-card") ? store.peek : null); return offline || then || wall || !view?.st[id ?? ""] ? null : id; };
  const lifted = (e: DragEvent) => !!e.dataTransfer?.types.includes(TODO);
  function dragover(e: DragEvent) {
    if (!e.dataTransfer || !(lifted(e) || e.dataTransfer.types.includes("Files"))) return;
    e.preventDefault(); // elsewhere too, or the browser would open the file
    over = lifted(e) && !el(e).closest("li[data-id]") ? null : under(e);
    e.dataTransfer.dropEffect = over ? "copy" : "none";
  }
  /** Only the item's number came with it: what it says, and whether it is still to do, is what this page knows now. */
  function ask(e: DragEvent) {
    e.preventDefault();
    const to = over && view?.people.find((x) => x.id === over), id = +e.dataTransfer!.getData(TODO), item = groups(store.pending?.items ?? [], Date.now()).todo.find((p) => p.id === id);
    over = null;
    if (!to) return;
    if (!item) return void store.toast("It was already changed elsewhere.", undefined, "pending");
    if (store.peek !== "#you") store.openCard("#you");
    main?.querySelector<HTMLElement>(`.of-card li[data-row="p${id}"]`)?.focus({ preventScroll: true }); // where the focus goes when the window closes
    store.giving = { item, to: to.of ?? to.id };
  }
  function drop(e: DragEvent) {
    if (lifted(e)) return ask(e);
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    const to = view?.people.find((x) => x.id === under(e)), b = store.bot(to?.of ?? to?.id ?? null);
    over = null;
    if (!to || !b || !view) return;
    const files = Array.from(e.dataTransfer.files), note = el(e).closest<HTMLElement>("[data-run]")?.dataset.run, job = view.st[to.id].job, asking = !note && !!el(e).closest(".of-card")?.querySelector("[data-fresh]") /* its "New request" is open: that takes the file */, run = asking ? null : note ? +note : job && noteRun(b, job, view.d.tasks), at = run == null ? b.id : to.id; // a message goes to the Bot itself
    if (store.peek !== at) store.openCard(at);
    if (run == null && !asking) store.toQuestion(b.id);
    void store.attachFiles(b.id, files, run ?? undefined);
  }

  function keydown(e: KeyboardEvent) {
    if (wall) {
      if (e.key === "Escape" || (e.key.length === 1 && (e.ctrlKey || e.metaKey || e.altKey))) leave(); // a shortcut opens something: not on a wall
      else if (e.key === "Tab") e.preventDefault(); // there is one button
      return stir();
    }
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest?.('input:not([type="radio"]), select, textarea') || document.querySelector("dialog[open], :popover-open")) return;
    const by = ({ ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] } as Record<string, [number, number]>)[e.key];
    if (e.key === "Escape") { if (store.peek) store.closeSide(); else if (replay) toLive(); else if (full && !document.fullscreenElement) full = false; else mute = true; }
    else if (by) { if (box?.contains(e.target as Node) && !(e.target as Element).closest(".of-card, .of-tools")) { e.preventDefault(); cam?.pan(...by, true); } }
    else if (!main?.contains(e.target as Node)) return; // single keys only with the focus in here (WCAG 2.1.4)
    else if (e.key === "+" || e.key === "=") cam?.zoom(1);
    else if (e.key === "-") cam?.zoom(-1);
    else if (e.key === "0") whole();
  }
  /** On a phone it goes from the whole width to all the rooms, and back. */
  const whole = () => cam?.fit(map?.kind === "tall" && !cam.least);
  /** Where there is no Fullscreen API (iPhone) the view covers the window. */
  async function fullscreen() {
    if (document.fullscreenElement) return void document.exitFullscreen();
    if (full) { full = false; return; }
    try { await main!.requestFullscreen(); } catch { full = true; }
  }

  // ---- Wall mode: a second monitor that shows who works and who waits, and nothing private. It acts on nothing ----
  let time = $state(""), hint = $state(false), hiding: ReturnType<typeof setTimeout> | undefined;
  /** The way out shows for a while, whenever somebody is there. */
  function stir() { hint = true; clearTimeout(hiding); hiding = setTimeout(() => (hint = false), 5000); }
  function enterWall() { if (replay) toLive(); if (store.peek) store.closeSide(); wall = true; if (!full) void fullscreen().then(() => { if (!wall) leave(); }); } // left before the browser gave the full screen
  function leave() { wall = full = false; if (document.fullscreenElement) void document.exitFullscreen(); }
  $effect(() => {
    if (!wall) return;
    let timer: ReturnType<typeof setTimeout>, lock: WakeLockSentinel | undefined;
    const tock = () => { const t = Date.now(); time = hhmm(t); timer = setTimeout(tock, 60_000 - (t % 60_000)); };
    // The browser lets the lock go when the page is hidden. It can refuse it (low battery) or not have it (plain http): then the screen goes off as always.
    const awake = async () => { if (!document.hidden) try { const l = await navigator.wakeLock.request("screen"); if (wall) lock = l; else void l.release(); } catch { /* as above */ } };
    tock(); void awake(); untrack(() => { stir(); cam?.fit(true); });
    document.addEventListener("visibilitychange", awake);
    void tick().then(() => document.getElementById("of-leave")?.focus({ preventScroll: true }));
    return () => {
      clearTimeout(timer); clearTimeout(hiding); document.removeEventListener("visibilitychange", awake); void lock?.release(); cam?.fit();
      void tick().then(() => { if (document.activeElement === document.body) document.getElementById("of-view")?.focus({ preventScroll: true }); });
    };
  });
  // The view goes slowly to who starts, waits, stops or ends, one at a time and who needs you first, then back to the whole office.
  let before: Record<string, Status> | null = null, scene: ReturnType<typeof setTimeout> | undefined;
  const wanted = new Set<string>();
  let close = false; // between two Bots always the whole office: who waits for you is never out of sight for long
  function film() {
    const back = close, id = !back && view ? urgent(view.people, view.st).find((b) => wanted.has(b.id) && !resting(view.st[b.id].st))?.id : undefined;
    if (!back) wanted.clear();
    close = !!id;
    if (id || back) cam?.glide(() => (id ? cam!.near(id) : cam!.fit(true)));
    scene = id || back ? setTimeout(film, 15_000) : undefined;
  }
  $effect(() => {
    if (!wall || held || calm || !view) {
      before = null; wanted.clear();
      if (scene) { clearTimeout(scene); scene = undefined; close = false; if (wall) cam?.fit(true); }
      return;
    }
    const was = before;
    before = view.st;
    if (was) for (const b of view.people) if (turned(was[b.id], view.st[b.id])) wanted.add(b.id);
    if (wanted.size && !scene) film();
  });
  $effect(() => () => clearTimeout(scene));
  const age = (s: Status) => (s.since && s.st !== "idle" && !lasting(s, view!.d.t) ? `, ${shortly(view!.d.t - s.since)}` : "");
</script>

{#snippet tools()}
    <div class="of-tools" role="group" aria-label="Office tools">
      <button type="button" class="btn-icon" id="of-all" aria-label="Everyone" title="Everyone" aria-expanded={store.peek === EVERYONE} onclick={() => (store.peek === EVERYONE ? store.closeSide() : store.openCard(EVERYONE))}><Icon name="users" /></button>
      <hr />
      <button type="button" class="btn-icon wide" aria-label="Zoom out" title="Zoom out" disabled={zoom[0] <= zoom[1]} onclick={() => cam?.zoom(-1)}><Icon name="minus" /></button>
      <button type="button" class="btn-icon wide" aria-label="Zoom in" title="Zoom in" disabled={zoom[0] >= zoom[2]} onclick={() => cam?.zoom(1)}><Icon name="plus" /></button>
      <button type="button" class="btn-icon" aria-label="Whole office" title="Whole office" aria-pressed={map?.kind === "tall" ? zoom[0] <= zoom[1] : undefined} onclick={whole}><Icon name="fit" /></button>
      <OfficeView t={view?.d.t ?? Date.now()} bind:lines bind:saving {still} {full} sounds={(on) => { store.setOfficeSounds(on); if (on) chime.play("need"); else chime.close(); }} {fullscreen} wall={enterWall} postcard={() => (posting = true)} />
    </div>
{/snippet}

<svelte:window onclickcapture={() => { if (store.officeSounds) chime.wake(); }} onkeydown={keydown} onpointermove={(e) => { if (wall && (e.movementX || e.movementY)) stir(); }} />
<svelte:document onvisibilitychange={() => { if (document.hidden) return; gap ??= Date.now(); refresh(); }} onfullscreenchange={() => { full = !!document.fullscreenElement; if (!full) wall = false; }} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions: the card has a button for files -->
<main class="main office" class:is-full={full} class:is-wall={wall} class:is-idle={wall && !hint} class:is-beside={beside} id="main" bind:this={main} ondragover={dragover} ondrop={drop} ondragleave={() => (over = null)}>
  {#if !wall}<header class="of-head">
    <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => store.back()}><Icon name="back" /></button>
    <h1>Office</h1>
    {#if view?.past}<p class="of-past"><Icon name="retry" /><b>Replay</b><span>{view.past.name}</span></p>{/if}
    {#if view?.night}<p class="of-shift"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M5 0h4v1H7v1H6v1H5v5h1v1h1v1h5v1h-1v1H4v-1H3v-1H2V9H1V4h1V3h1V2h1V1h1z" /></svg><b>Night Shift</b><span>{view.night.title}</span></p>{/if}
    {#if !replay}<button type="button" class="btn of-back" id="of-back" aria-label={store.awayFrom ? "While you were away" : "Replay"} title={store.awayFrom ? "While you were away" : "Replay the day"} disabled={!seen} onclick={() => { begin = undefined; replay = true; }}><Icon name="retry" /><span>{store.awayFrom ? "While you were away" : "Replay"}</span></button>{/if}
    {#if seen && store.cards.length}<button type="button" class="btn of-need" onclick={() => { if (replay) toLive(); store.openCard("#you"); }}><span class="dot" aria-hidden="true"></span><span>{store.cards.length} need{store.cards.length === 1 ? "s" : ""} you{#if then}<span class="now">{" "}now</span>{/if}</span></button>{/if}
    {#if failed.length}<button type="button" class="btn of-need" title="Failed in the last 24 hours" onclick={() => next(fell)}><span class="dot" data-fail aria-hidden="true"></span><span>{failed.length} failed</span></button>{/if}
    {#if map?.kind === "wide"}{@render tools()}{/if}
    {#if chips}<div class="of-projects" role="group" aria-label="Projects at work">
      {#each chips as x (x.id)}<button type="button" class="btn" aria-pressed={project?.id === x.id} onclick={() => pick(x)}><span class="pj">{x.name}</span><span class="num">{x.who.size}<span class="sr-only"> at work</span></span></button>{:else}<p>No project has work now.</p>{/each}
    </div>{/if}
  </header>{/if}
  <div class="of-stage" data-light={light} class:is-lost={offline && !then} class:is-past={!!then} data-nameless={store.officeNames ? undefined : ""} data-cast={store.cast} data-kind={map?.kind === "wide" && map.staffed ? "staffed" : map?.kind} bind:this={box}>
    <div class="of-world" bind:this={world}>
      <canvas bind:this={cv} aria-hidden="true"></canvas>
      <div aria-hidden="true">{#each map?.rooms ?? [] as r (r.id)}<span class="of-sign" data-room={r.id} style:--x={r.X + EDGE + (r.X ? 3 : 0)} style:--y={r.Y + EDGE}>{r.name}</span>{/each}</div>
      <ul aria-label="Things in the office" class:mute onpointerout={() => (mute = false)} onfocusout={() => (mute = false)}>
        {#each map && !wall ? about : [] as x (x.id)}{@const at = map!.tells.find((o) => o.id === x.id)!}
          <li data-thing={x.id} style:--x={at.x + at.w / 2 + EDGE} style:--y={at.y + at.h / 2 + EDGE} {@attach (el) => { li[x.id] = el; return () => { delete li[x.id]; }; }}>
            <button type="button" class="thing" data-alert={x.alert || undefined} data-edge={at.x + at.w / 2 > wallOf(x.id) - (map!.kind === "tall" ? 90 : 50) || undefined} style:--far={wallOf(x.id) - at.x - at.w / 2} style:--tw={at.w} style:--th={at.h} aria-expanded={store.peek === x.id}><span class="tag">{#if x.alert}<Icon name="info" />{/if}<span>{x.label}</span></span></button>
          </li>{/each}
      </ul>
      <ul aria-label="Bots in the office">
        {#each (map && view?.people) || [] as b (b.id)}{@const s = view!.st[b.id]}{@const word = bubble(s, view!.d)}{@const long = lasting(s, view!.d.t)}
          <li data-id={b.id} class:is-over={over === b.id} class:is-team={glow?.has(b.id)} {@attach (el) => { li[b.id] = el; untrack(place); return () => { delete li[b.id]; }; }}>
            <svelte:element this={wall ? "div" : "button"} type={wall ? undefined : "button"} class="bot" data-st={s.st} aria-expanded={wall ? undefined : store.peek === b.id}>
              <span class="nm">{#if b.person && store.cast === "people"}{@const [first, ...more] = b.person.split(" ")}<b>{first}{#if more.length}<span class="more">{" "}{more.join(" ")}</span>{/if}</b>{/if}<span>{b.name}<span class="sr-only">, </span></span></span>
              <span class="bub-wrap">{#if word}<span class="bub"><svg class="sign" viewBox="0 0 9 9" aria-hidden="true"><path d={sign(s.st)} /></svg><span><b>{word}</b>{#if long}{" "}<span class="long">{long}</span>{/if}</span>
                {#each s.others.slice(0, s.others.length > 2 ? 1 : 2) as o, i (i)}<svg class="sign" viewBox="0 0 9 9" aria-hidden="true"><path d={sign(o)} /></svg><b>{STATES[o][0]}</b>{/each}
                {#if s.others.length > 2}<span class="num">+{s.others.length - 1}</span>{/if}</span>{/if}</span>
              <span class="sr-only">{word ? "" : STATES[s.st][1]}{age(s)}{mail.includes(b.id) ? ", unread reply" : ""}. {ROOMS[deptOf(b)].name}</span>
            </svelte:element>
          </li>{/each}
      </ul>
    </div>
    <div role="status">
      {#if offline && view && full && !then}<p class="of-note"><Icon name="off" />Not connected. This is the office at {hhmm(gap ?? view.d.t)}.</p>
      {:else if ready && store.boardFailed}<p class="of-note">The tasks couldn't be read.{#if !wall}<button type="button" class="btn" onclick={load}>Try again</button>{/if}</p>
      {:else if !view && late}<p class="of-note">The server didn't answer.{#if !wall}<button type="button" class="btn" onclick={again}>Try again</button>{/if}</p>
      {:else if !view}<p class="of-note">Opening the office</p>
      {:else if rung && !then}<p class="of-note"><Icon name="bell" />SuperBot is updated.</p>
      {:else if !view.bots.length}<p class="of-note">No Bots here yet.</p>{/if}
    </div>
    {#if wall}
      <p class="of-clock"><time>{time}</time>{#if daily}<span>{about.find((x) => x.id === "#jobs")!.label}</span>{/if}</p>
      <button type="button" class="btn of-leave" id="of-leave">Leave wall mode<span>Esc, or a tap anywhere</span></button>
    {:else if map?.kind === "tall"}{@render tools()}{/if}
    {#if store.peek && view && shown && !wall}{#key store.peek}<OfficeCard id={store.peek} {view} thing={about.find((x) => x.id === store.peek)} {request} away={store.peek === AWAY ? absent : store.peek === MORNING ? stand : null} morning={{ state: taking, open: () => void take(true) }} replay={() => { begin = store.peek === MORNING ? report?.of : undefined; store.closeSide(); replay = true; }} last={met?.m} miles={unread ? null : miles} />{/key}{/if}
  </div>
  {#if replay}<OfficeTime {bots} still={calm} live={toLive} first={begin} bind:view={then} bind:playing />{/if}
  <p class="sr-only" role="status">{said}</p>
  {#if posting}<OfficePostcard view={frozen || !store.board || !store.day ? null : seen} lost={offline || store.boardFailed || store.dayFailed} close={() => (posting = false)} />{/if}
</main>

<style>
  /* Names, bubbles and signs lie on the drawing, not on the theme: their colours are fixed (DESIGN.md, 8). */
  .office { --ink: #1b1824; --paper: #fffdf8; --wall: #383444; --chalk: #f1eef6; --amber: #ffc55c; --red: #a8272f; --ash: #d9d5df; display: grid; grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr); }
  .office.is-full:not(:fullscreen) { position: fixed; inset: 0; z-index: 50; padding-top: env(safe-area-inset-top); }
  /* On a wall: the scene, the time, and for a moment the way out. Messages wait until you leave: their words are private. */
  .is-wall { grid-template-rows: minmax(0, 1fr); } .is-wall .of-stage { border: 0; cursor: default; } .is-wall .bot { cursor: inherit; } .is-idle .of-stage { cursor: none; }
  :global(body:has(.is-wall) .toasts) { display: none !important; }
  /* Beside the card, or a message would cover its Close. In full screen they are in here, right under it. */
  :global(body:has(.office.is-beside .of-card) .toast-home > .toasts), .office.is-beside:has(:global(.of-card)) > :global(.toasts:popover-open) { right: 374px; }
  :global(body:has(.is-wall) .side) { visibility: hidden; content-visibility: hidden; } /* it is covered: no Tab gets there, and its faces don't move for nobody */
  .of-clock { position: absolute; z-index: 5; right: max(20px, env(safe-area-inset-right)); bottom: max(14px, env(safe-area-inset-bottom)); margin: 0; padding: 4px 14px; border-radius: var(--r-sm); color: var(--paper); background: color-mix(in srgb, var(--ink) 85%, transparent); font-size: clamp(26px, 3cqi, 56px); font-weight: var(--w-bold); font-variant-numeric: tabular-nums; line-height: 1.2; pointer-events: none; }
  .of-clock span { display: block; font-size: max(var(--t-sm), .42em); font-weight: var(--w-med); }
  .of-leave { position: absolute; z-index: 5; left: max(20px, env(safe-area-inset-left)); bottom: max(14px, env(safe-area-inset-bottom)); min-height: var(--tap); height: auto; padding-block: 8px; display: grid; justify-items: start; line-height: 1.3; box-shadow: var(--float); transition: opacity var(--motion-enter); } .of-leave span { font-size: var(--t-xs); font-weight: var(--w-reg); }
  .is-idle .of-leave { opacity: 0; }
  @container stage (max-width: 480px) { .of-leave { bottom: calc(max(14px, env(safe-area-inset-bottom)) + 76px); } } /* no room for both side by side */
  /* Read from further away: the words grow with the drawing. */
  .is-wall :is(.nm, .bub) { scale: clamp(1, calc(var(--s, 1) / 2.4), 2); transform-origin: 50% 0; } .is-wall :is(.bub, li:global([data-up]) .nm) { transform-origin: 50% 100%; }
  .of-head { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; min-height: 60px; padding: 8px 12px 8px 24px; }
  .of-head h1 { margin: 0; font-size: var(--t-2xl); font-weight: var(--w-bold); letter-spacing: -.02em; line-height: var(--lh-tight); }
  .of-shift { margin: 0; min-width: 0; display: flex; align-items: center; gap: 8px; font-size: var(--t-sm); color: var(--fg-dim); }
  .of-shift svg { flex: none; width: 16px; height: 16px; fill: var(--fg); } .of-shift b { white-space: nowrap; } .of-shift span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .of-past { margin: 0; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 6px 14px 6px 10px; border-radius: var(--r-sm); background: var(--signal); color: var(--on-signal); font-size: var(--t-md); } .of-past b { font-weight: var(--w-bold); letter-spacing: .02em; } .of-past span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .is-past::after { content: ""; position: absolute; inset: 0; border: 4px solid var(--signal); pointer-events: none; z-index: 1; }
  .of-back { margin-left: auto; white-space: nowrap; } .of-back ~ .of-need, .of-need + .of-need { margin-left: 0; }
  .of-need { margin-left: auto; white-space: nowrap; } .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--attn); } .dot[data-fail] { background: var(--fail); }
  .of-projects { order: 2; flex: 1 0 100%; min-width: 0; display: flex; gap: 6px; overflow-x: auto; padding: 3px; margin: -3px; scrollbar-width: none; } .of-projects p { margin: 0; font-size: var(--t-sm); color: var(--fg-dim); }
  .of-projects .btn { flex: none; gap: 8px; } .of-projects .btn[aria-pressed="true"] { background: var(--fg); color: var(--bg); } .pj { max-width: 22ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .of-stage { position: relative; overflow: hidden; min-height: 0; touch-action: none; cursor: grab; container: stage / size; background: var(--wall); border-top: 1px solid var(--line); user-select: none; -webkit-user-select: none; }
  /* Around the rooms the walls go on, in the same light (LAMP in officestage.ts): the office fills the window, it isn't a box in it. */
  .of-stage[data-light="dusk"] { background: #181528; } .of-stage[data-light="night"] { background: #0d0e20; }
  .of-stage:global(.is-drag) { cursor: grabbing; }
  .of-world { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }
  .of-world:global(.is-eased) { transition: transform var(--motion-panel) var(--motion-ease-out); }
  canvas { display: block; width: calc(var(--w, 0) * var(--s, 1) * 1px); height: calc(var(--h, 0) * var(--s, 1) * 1px); image-rendering: pixelated; }
  .is-lost canvas { filter: grayscale(.9) opacity(.55); }
  ul { list-style: none; margin: 0; padding: 0; }
  li, .of-sign { position: absolute; left: 0; top: 0; transform: translate(calc(var(--x, 0) * var(--s, 1) * 1px), calc(var(--y, 0) * var(--s, 1) * 1px)); }
  li { width: 0; height: 0; }
  li:has(button:is(:hover, :focus-visible, [aria-expanded="true"])) { z-index: 3; }
  /* The button covers the person; the bubble and the name hang from it. The words are text in the app's font, never pixels. */
  .bot { position: absolute; left: 0; bottom: calc(var(--s, 1) * -2px); translate: -50% 0; width: max(44px, calc(var(--s, 1) * 30px)); height: max(44px, calc(var(--s, 1) * 36px)); border-radius: var(--r-xs); cursor: pointer; }
  .bot:focus-visible { outline: 2px solid var(--ink); outline-offset: 1px; box-shadow: 0 0 0 5px var(--paper); }
  .is-over .bot { outline: 3px dashed var(--paper); box-shadow: 0 0 0 3px var(--ink); background: color-mix(in srgb, var(--paper) 25%, transparent); }
  .nm { position: absolute; left: 50%; top: calc(100% + var(--drop, 0) * var(--s, 1) * 1px); translate: -50% 0; padding: 1px 3px; border-radius: 4px; font-size: var(--t-xs); font-weight: var(--w-semi); line-height: 16px; white-space: nowrap; max-width: 14ch; color: var(--paper); background: color-mix(in srgb, var(--ink) 85%, transparent); }
  .nm > * { display: block; overflow: hidden; text-overflow: ellipsis; text-align: center; } .nm b { font-weight: var(--w-bold); } .nm b + span { font-weight: var(--w-reg); }
  /* Where people are close to each other the first name is enough, and where there is no room for two lines it stands alone: the card says it all. */
  .of-stage:global([data-small]) .more, li:global([data-spot]) .more { display: none; }
  .of-stage:global([data-small]) .nm b, li:global([data-spot]) .nm b { max-width: 7ch; margin-inline: auto; } /* no wider than the next chair is far */
  .bot:is([data-st="idle"], [data-st="offline"]) .nm { font-weight: var(--w-reg); color: var(--chalk); background: color-mix(in srgb, var(--ink) 65%, transparent); }
  :is(.bot[aria-expanded="true"], .is-team .bot) .nm { color: var(--ink); background: var(--paper); box-shadow: 0 0 0 2px var(--ink); font-weight: var(--w-bold); }
  li:global([data-up]) .nm { top: auto; bottom: calc(100% + 1px + var(--lift, 0) * var(--s, 1) * 1px); }
  /* Names put away (View menu): only out of sight, the button is still called by them; the one you reach or tap shows its own. */
  /* The same for who rests of the full staff: who works stands out. */
  .of-stage[data-nameless] .bot:not(:focus-visible, [aria-expanded="true"]) .nm, li:global([data-quiet]) .bot:not(:hover, :focus-visible, [aria-expanded="true"]) .nm { width: 1px; height: 1px; padding: 0; border: 0; overflow: hidden; clip-path: inset(50%); }
  [data-cast="none"] .bub-wrap { translate: 0 calc(14px * var(--s)); } /* no head to stay clear of */
  .bub-wrap { position: absolute; left: 0; right: 0; top: 0; height: 0; filter: drop-shadow(0 1px 0 color-mix(in srgb, var(--ink) 50%, transparent)); }
  .bub { --bb: var(--paper); --bi: var(--ink); position: absolute; left: 50%; bottom: 0; translate: -50% 0; display: grid; grid-template-columns: auto auto; align-items: center; column-gap: 5px; justify-items: start; line-height: 16px; padding: 3px 7px 7px; font-size: var(--t-xs); font-weight: var(--w-semi); white-space: nowrap; color: var(--bi); background: var(--bb);
    clip-path: polygon(3px 0, calc(100% - 3px) 0, calc(100% - 3px) 3px, 100% 3px, 100% calc(100% - 7px), calc(100% - 3px) calc(100% - 7px), calc(100% - 3px) calc(100% - 4px), calc(50% + 4px) calc(100% - 4px), calc(50% + 4px) 100%, 50% 100%, 50% calc(100% - 4px), 3px calc(100% - 4px), 3px calc(100% - 7px), 0 calc(100% - 7px), 0 3px, 3px 3px); }
  li:global(:not([data-spot])) .long { display: block; text-align: start; } /* under the word: beside it, it would cover the bubble of the next desk, or be covered */
  .bub b { font-weight: inherit; } .sign { width: 13.5px; height: 13.5px; fill: currentColor; flex: none; }
  .bub .num { grid-column: 1 / -1; }
  .bot[data-st="waiting_user"] .bub { --bb: var(--amber); } .bot[data-st="error"] .bub { --bb: var(--red); --bi: var(--paper); } .bot:is([data-st="offline"], [data-st="limited"]) .bub { --bb: var(--ash); }
  /* No room for the role or the state: only out of sight. A Bot is called by its button's own words, so the screen and a voice always agree. */
  .of-stage:global([data-tiny]) .nm b + span, .of-stage:global([data-small]) li:global([data-spot]) .nm b + span,
  .of-stage:global([data-small]) .bot:not([data-st="waiting_user"], [data-st="error"], [aria-expanded="true"]) .bub b { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .of-stage:global([data-tiny]) .bot:not([data-st="waiting_user"], [aria-expanded="true"]) .long { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .of-stage:global([data-small]) .bub { padding-inline: 6px; }
  /* A thing is mute until you point at it, reach it, open its card, or something is wrong. The label is always there for who listens. */
  li:has(.thing:is(:hover, :focus-visible, [aria-expanded="true"])) { z-index: 4; }
  .thing { position: absolute; left: 0; top: 0; translate: -50% -50%; width: max(24px, calc(var(--s, 1) * var(--tw) * 1px)); height: max(24px, calc(var(--s, 1) * var(--th) * 1px)); border-radius: var(--r-xs); cursor: pointer; }
  .thing:focus-visible { outline: 2px solid var(--ink); outline-offset: 1px; box-shadow: 0 0 0 5px var(--paper); }
  .tag { position: absolute; display: flex; align-items: center; gap: 5px; max-width: 24ch; padding: 1px 8px; border: 2px solid var(--ink); border-radius: 6px; font-size: var(--t-xs); font-weight: var(--w-semi); line-height: 20px; white-space: nowrap; color: var(--ink); background: var(--paper); }
  .tag > span { overflow: hidden; text-overflow: ellipsis; } .tag :global(.ic) { width: 14px; height: 14px; flex: none; }
  .tag { left: 50%; top: -4px; translate: -50% 0; } li[data-thing="#quota"] .tag { top: auto; bottom: -4px; } /* over the heads, but by the battery nobody sits */
  li[data-thing="#meeting"] .tag { top: calc(100% + 14px); } li[data-thing="#meeting"] .tag::before { content: ""; position: absolute; inset: -18px 0 100%; } /* under the names of who is at the table; the pointer can cross the gap */
  .thing[data-edge] .tag { left: auto; right: calc(50% - var(--s, 1) * var(--far) * 1px + 3px); translate: none; } /* never past the wall */
  .thing:not(:focus-visible, [aria-expanded="true"], [data-alert]) .tag { opacity: 0; pointer-events: none; }
  @media (hover: hover) { .thing:hover .tag { opacity: 1; pointer-events: auto; } } /* after a tap a finger would still "hover" */
  .mute .thing:not([aria-expanded="true"], [data-alert]) .tag { opacity: 0; pointer-events: none; }
  .thing[data-alert="high"] .tag { background: var(--amber); } .thing[data-alert="full"] .tag { color: var(--paper); background: var(--red); }
  /* Your desk: your name is always there, over your head, and goes with the other names. */
  li[data-thing="#jobs"] .tag { top: auto; bottom: 100%; } /* not on what it tells, and with no gap for the pointer */
  li[data-thing="#you"] .tag { top: auto; bottom: calc(100% + 2px); padding-inline: 7px; max-width: 32ch; } .of-stage:not([data-nameless]) li[data-thing="#you"] .thing .tag { opacity: 1; }
  /* The company's sign: its name is always there too, over it, on a phone beside it, and goes with the others. */
  .of-stage:not([data-nameless]) li[data-thing="#company"] .thing .tag { opacity: 1; } li[data-thing="#company"] .tag { top: auto; bottom: calc(50% + var(--s, 1) * 9px); max-width: calc(var(--s, 1) * 80px); }
  [data-kind="staffed"] li[data-thing="#company"] .tag { left: 0; translate: none; } /* on its left are the names of the room above */
  [data-kind="tall"] li[data-thing="#company"] .tag { top: 50%; bottom: auto; translate: 0 -50%; max-width: calc(var(--s, 1) * 100px); }
  /* On a phone it ends at the wall of its room and is as short as can be, clear of the bubble next door. With all the rooms in sight there is no room for that: over your head. */
  li[data-thing="#you"] .thing[data-edge] .tag :global(.ic) { display: none; } .of-stage:global([data-tiny]) li[data-thing="#you"] .thing .tag { left: 50%; right: auto; translate: -50% 0; }
  @media (pointer: coarse) { .thing { min-width: 44px; min-height: 44px; } }
  /* In front of it the folder and the amber name say it: a bubble would cover the desk. */
  li:global([data-ask]) .bub-wrap { width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); } li:global([data-ask]) .bot:not([aria-expanded="true"]) .nm { color: var(--ink); background: var(--amber); }
  @container stage (max-width: 620px) { li:global([data-ask]) .bot:not(:focus-visible, [aria-expanded="true"]) .nm { width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); } } /* on a phone they would cover the sign of the room below: the card says who */
  .of-sign { padding: 1px 7px; border-radius: 0 0 5px 0; font-size: var(--t-xs); font-weight: var(--w-med); line-height: 16px; white-space: nowrap; color: var(--chalk); background: var(--wall); cursor: pointer; }
  .of-sign::after { content: ""; position: absolute; inset: -4px; } @media (pointer: coarse) { .of-sign::after { inset: -13px; } }
  .of-tools { position: absolute; left: 50%; bottom: max(14px, env(safe-area-inset-bottom)); translate: -50% 0; display: flex; gap: 2px; padding: 4px; border-radius: var(--r-md); background: var(--bg-raised); box-shadow: var(--float); cursor: default; }
  .of-head .of-tools { position: static; translate: none; margin-left: auto; padding: 0; background: none; box-shadow: none; } .of-head:has(.of-tools) :is(.of-need, .of-back) { order: 1; margin-left: 0; }
  hr { width: 1px; margin: 6px 3px; border: 0; background: var(--line); } .of-tools .btn-icon:disabled { opacity: .4; cursor: default; }
  .of-note { position: absolute; top: 14px; left: 50%; translate: -50% 0; margin: 0; display: flex; align-items: center; gap: 8px; width: max-content; max-width: calc(100% - 28px); padding: 9px 14px; border-radius: var(--r-sm); background: var(--bg-raised); box-shadow: var(--float); font-size: var(--t-sm); font-weight: var(--w-med); }
  .of-tools [aria-pressed="true"] { box-shadow: inset 0 0 0 2px var(--fg); }
  @media (max-width: 720px) { .of-need + .of-need, .of-need:has(+ .of-need) { padding-inline: 9px; gap: 6px; } .of-head:has(.of-need + .of-need) { column-gap: 5px; } .of-head { gap: 8px; padding: 4px 12px 4px 4px; } .of-head h1 { font-size: var(--t-xl); } .of-shift span, .of-back span, .of-past :is(span, :global(.ic)), .now { display: none; } .of-past { padding: 5px 12px; } }
  @media (pointer: coarse) { .of-projects .btn { min-height: var(--tap); } .of-need, .of-back { min-height: var(--tap); min-width: var(--tap); } }
  @media (forced-colors: active) { .bub { clip-path: none; border: 1px solid; } .nm, .of-sign, .of-tools { border: 1px solid; } :is(.of-tools, .of-projects) [aria-pressed="true"] { outline: 2px solid Highlight; } }
</style>
