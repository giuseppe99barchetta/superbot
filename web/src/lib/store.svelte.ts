// The one store. All state lives on the server; live updates come over /api/events.
// Ported from the old web/app.js: same reads, same order rules, same retries.
import * as api from "./api.ts";
import type { BotPatch } from "./api.ts";
import type { Bot, Day, Grant, MeetingAt, PendingAct, PendingItem, TaskStatus, Limits, Message, Note, PendingCard, Routine, ServerEvent, Task, TaskDetail, Thread } from "./types.ts";
import { move, settle } from "./motion.ts";
import type { NoteDraft, NoteMode } from "./notes.ts";
import type { Job } from "./bridge.ts";
import { quote } from "./msg.ts";
import { colors, ordered, stateOf, titleOf } from "./threads.ts";
import { money, sumCost } from "./format.ts";
import { WORK_DAYS } from "./confirm.svelte.ts";
import { Hold } from "./hold.svelte.ts";
import { taskDraft } from "./taskdraft.svelte.ts";
import { keyOf, Talk, type Target } from "./voice.svelte.ts";
import { away } from "./away.svelte.ts";
import { aboutPage, importNews, joinDraft, oldProjects, plainText, splitDraft, type Project, type Step } from "./workspace.ts";
import { untrack } from "svelte";
import { backoffMs } from "./backoff.ts";
import { clearCaches } from "./sw.ts";
import { followTheme } from "./desktop.ts";
import { badge, closeRead } from "./notify.ts";
import * as push from "./push.ts";
import { hist, nav, ownBack, watchSwipe } from "./nav.ts";
import { navlog } from "./navlog.ts";
import { target as refTarget } from "./recall.ts";
import type { NightView } from "./night.ts";
import { heard, type Doing, type Moved } from "./office.ts";
import { COMPANY, startsFirst } from "./officethings.ts";

export type View = "chat" | "bridge" | "office" | "search" | "workspace";
/** The Bridge's part on show. Wide: map, tasks or pending; the decisions and the day are always there. Narrow: one of the
 *  four; what is pending is under the decisions. */
export type Part = "map" | "decide" | "tasks" | "day" | "pending";
export type Pane = "list" | "main" | "panel"; // phone: the one pane on screen
const PANES: Pane[] = ["list", "main", "panel"]; // by depth()
export type Panel = "details" | "screen" | "page" | null; // the right-hand column
export type Scheme = "light dark" | "light" | "dark";
export type BotState = "wait" | "work" | "err" | "";
export type Card = PendingCard & { botId: string };

// Browser storage can throw (site data blocked): then nothing is kept.
const ls = {
  get(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string | null) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* not kept */ } },
};
/** undefined: never, or a clock that was ahead. */
function stoodOf(v: string | null): { from: number; at: number } | undefined {
  const [from, at] = (v ?? "").split(" ").map(Number);
  return from > 0 && from <= at && at <= Date.now() ? { from, at } : undefined;
}
/** Of this tab only: another window may stay on another view. */
const tab = {
  get(): string | null { try { return sessionStorage.getItem("view"); } catch { return null; } },
  set(v: string) { try { sessionStorage.setItem("view", v); } catch { /* not kept */ } },
};
const isPhone = () => typeof matchMedia === "function" && matchMedia("(max-width: 720px)").matches;
/** 0 the list, 1 a view, 2 the panel or the screen over it. Phone only. */
const depth = (): number => hist.state?.depth || 0;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const status = (err: unknown) => (err as { status?: number })?.status;
/** The server keeps at most this many characters of a message. */
export const MAX_TEXT = 100_000;
/** A message on its way, or why it didn't go: "busy" while the request is out; "failed" refused for sure (4xx),
 *  Retry; "unsure" no answer came, it may have arrived: check the chat first; "toolong" never sent (over 10 MB even as a file). A text over MAX_TEXT goes as a .txt: `path` is its upload, kept for a retry. */
export type Sending = { text: string; state: "busy" | "failed" | "unsure" | "toolong"; error: string; clientId?: string; thread?: number; project?: string; path?: string; name?: string; /** the first try */ at?: number; /** this try */ by?: string };
/** `wait`: why it can't run yet; shown in place of the label. */
export type ToastAction = { label: string; run: () => void; wait?: () => string };
/** A project's workflow sent to run, until the server took it: kept here because its page may close meanwhile. `plan`: its steps;
 *  `base`: the server's plan they were written from, or the page that shows them again would save them over a newer one.
 *  `unsure`: no answer came, it may have started. `edited`: the page now shows other steps, so it won't be sent again. */
export type FlowRun = { plan: string; base: string; client: string; busy: boolean; unsure: boolean; edited?: boolean; error?: string };
const PAGE = 200; // botd's MESSAGE_PAGE: a shorter page is the last one
const MAX_FILE = 10 * 1024 * 1024; // the server's upload limit
const pad = (n: number) => String(n).padStart(2, "0");
/** A message's own id, so the server takes it once. getRandomValues, unlike randomUUID, works on plain http too. */
export const newClientId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

const UNSURE = "Not sure it was sent: check the chat first. Your message is still here.";
const RESEND_MS = 6 * 86_400_000; // botd knows a clientId for 7 days; after that it would make a second message
/** Tells a draft from another without storing it twice: a long one would fill the browser's storage. */
const sum = (t: string) => { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0; return `${t.length}:${h}`; };

/** The Office's card with all the Bots, in the place of one's id. */
export const EVERYONE = "*";

/** One signal per Bot: a card waiting for the user comes first; an error shows only once the Bot stopped. */
export function botState(b: Bot): BotState {
  if (b.attention === "wait") return "wait";
  if (b.working || b.active > 0) return "work";
  return b.attention === "err" ? "err" : "";
}
/** On a phone's list, who needs you comes first: a question, then a failure. */
export const urgency = (b: Bot) => ({ wait: 0, err: 1, work: 2, "": 2 })[botState(b)];
/** The last message of a chat, if a Bot wrote it: what you write next is likely about it. */
export function replyTo(list: Message[] | undefined): Message | undefined {
  const m = list?.filter((x) => !x.progress).at(-1);
  return m && m.role !== "user" && m.role !== "routine" ? m : undefined;
}
/** Reads again what couldn't be read, once the connection is back (each full load). For a component, as it starts. */
export function whenBack(failed: () => unknown, again: () => unknown) {
  $effect(() => { void store.syncedAt; untrack(() => { if (failed()) again(); }); });
}
/** What a Bot is doing, in a few words. Its tasks run next to its chat, and `active` counts both. */
export const activity = (b: Bot) => (b.working ? `${b.status || "Working"}…` : b.active > 1 ? `${b.active} active…` : b.active ? "Working on a task…" : "");

/** The panel's lists: running, queued (as they start), finished (newest; 5, or 50 for every Bot). */
export function groupTasks(all: Task[], everyone: boolean) {
  return {
    active: all.filter((t) => t.status === "running"),
    queued: all.filter((t) => t.status === "queued").sort(startsFirst),
    recent: all.filter((t) => t.finishedAt).sort((x, y) => y.finishedAt! - x.finishedAt! || y.id - x.id).slice(0, everyone ? 50 : 5),
  };
}

// The tab shows what needs you: a dot on the mark.
const FAVICON = (dot: number) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#ececec"/><rect x="6" y="10" width="20" height="13" rx="6.5" fill="#1a1714"/><circle cx="12.5" cy="16.5" r="2.2" fill="#ececec"/><circle cx="19.5" cy="16.5" r="2.2" fill="#ececec"/>${dot ? '<circle cx="25" cy="7" r="7" fill="#d4462f" stroke="#fff" stroke-width="2"/>' : ""}</svg>`)}`;

export class Store {
  // ---- From the server ----
  me = $state({ name: "" });
  harnesses = $state<string[]>([]);
  defaultHarness = $state("claude");
  bots = $state<Bot[]>([]);
  paused = $state<Record<string, number>>({}); // harness -> until when it takes no tasks, in ms
  messages = $state<Record<string, Message[]>>({}); // botId -> list, loaded on first open
  past = $state<Record<string, { more: boolean; busy?: boolean; from?: number }>>({}); // botId -> is there anything before that list; `from`: how far back the user loaded it
  drafts = $state<Record<string, string | undefined>>({}); // botId -> streaming text
  limits = $state<Limits>({});
  limitsState = $state<"loading" | "ok" | "error">("loading");
  night = $state<NightView | null>(null);
  nightFailed = $state("");
  meeting = $state<MeetingAt | null>(null); // the one at work
  #metAuto = 0; // the last one told to have started by itself: its turns, or a reconnection, don't tell it again
  meetingRev = $state(0); // +1 when one may have changed: the window reads again
  halted = $state(false); // "Stop everything" is on: nothing new starts
  office = $state(false); // the Office is on: a setting of the server
  livePages = $state(false); // live pages start when they open: a setting of the server
  company = $state.raw(COMPANY); // on the Office's sign: the user's words
  feeder = $state.raw<{ at: number | null } | null>(null); // the cats' feeder and its last meal; null: none is connected
  staff = $state(0); // how many people of each Bot are always in it; 0: only who works
  doing = $state<Record<number, Doing>>({}); // run (message or task) -> what it does now
  pageRev = $state(0); // +1 when a Bot's page was written, checked or deleted: Pages reads them again
  settingsRev = $state(0); // +1 on every "settings" update: SettingsView reads again

  // ---- Login ----
  /** "checking" at start; "login" when the server wants a password this browser hasn't given, or its session ended. */
  auth = $state<"checking" | "login" | "in">("checking");
  password = $state(false); // the server has AUTH_PASSWORD: Settings shows Sign out

  // ---- Connection ----
  online = $state(true); // the live stream is up
  stale = $state(false); // a read failed: what shows may be old until the next load
  syncedAt = $state<number | null>(null); // last good load ("As of …")
  loadError = $state<string | null>(null); // nothing loaded yet: why

  // ---- Navigation (no router) ----
  activeId = $state<string | null>(ls.get("activeBot"));
  view = $state<View>("chat");
  pane = $state<Pane>("list");
  panel = $state<Panel>(null);
  phone = $state(isPhone());
  focused = $state(true); // the window has the focus
  settingsOpen = $state(false); // the Settings dialog
  settingsSection = $state("general"); // its open section
  settingsList = $state(true); // narrow screens: the list of sections (true) or one section's page
  paletteOpen = $state(false); // the command palette (Ctrl+K)
  newBotOpen = $state(false); // asks the Sidebar to open the New Bot window
  tasksSel = $state<number | null>(null); // the task open on the Bridge
  searchBot = $state<string | undefined>();
  /** The source open in the excerpt panel (Recall): `as` is the Bot whose view the user chose, if any. */
  recallRef = $state<{ ref: string; as?: string } | null>(null);
  lastSuccess = $state<Record<string, number>>({});
  favorites = $state<string[]>([]);
  collapsed = $state(ls.get("sidebar") === "collapsed");
  accent = $state(ls.get("accent") ?? "graphite");
  setAccent(color: string) {
    this.accent = color;
    ls.set("accent", color);
  }
  workspaceTab = $state("Projects");

  // ---- Projects (ADR 0023): on the server. A thread is in one or in none, and its tasks, runs, cards and cost go with it. ----
  projects = $state<Project[] | null>(null);
  projectsFailed = $state(false);
  threadProjects = $state<Record<string, string>>({}); // thread -> its project
  project = $state<string | null>(null); // the one open in Workspace > Projects
  lastProject = $state<string | null>(null); // the one Files and Workflows are about
  projectThreads = $state<{ id: string; list: Thread[] | "failed" } | null>(null); // the open one's requests
  newProject = $state<{ done: (id: string) => void } | null>(null); // the New project window, and what to do with the project
  /** The task whose changes are on show in their window (ChangesDialog); `leftChanges` is on for a moment after it, "Hand on a job" or a file, closed: a second tap must not answer what was under it. */
  changesOf = $state.raw<Task | null>(null);
  leftChanges = new Hold();
  meetingOpen = $state(false); // the Meeting window
  meetingId = $state<number | null>(null); // the one it shows; null: the form
  meetingDraft = $state<{ question: string; material: string; bots: string[] }>({ question: "", material: "", bots: [] }); // kept when the window closes
  /** A thing to do on its way to a Bot: the window that asks is open (PendingList), nothing is sent yet. */
  giving = $state.raw<{ item: PendingItem; to: string | null } | null>(null);
  /** The one at work if none is named, else the form. */
  openMeeting(id = this.meeting?.id ?? null) { this.meetingId = id; this.meetingOpen = true; }
  fromBrowser = $state<string[]>([]); // what became of the projects this browser kept
  /** Past requests that worked in a folder just chosen, to add only if the user says so. `again`: the project changed since. */
  earlier = $state<Record<string, { count: number | null; folder: string; revision: number; again: boolean } | undefined>>({});
  openProjects = $derived((this.projects ?? []).filter((p) => p.archivedAt === null));
  current = $derived(this.openProjects.find((p) => p.id === this.lastProject) ?? this.openProjects[0]);
  projectName = (id: string | null | undefined) => (id ? this.projects?.find((p) => p.id === id)?.name : undefined);
  projectOf = (thread: number | null | undefined) => (thread == null ? null : this.threadProjects[thread] ?? null);

  #getProjects = async () => {
    const r = await api.getProjects();
    if (!Array.isArray(r?.projects)) throw new Error("The projects couldn't be read"); // an older server
    this.projects = r.projects;
    this.threadProjects = r.threads ?? {};
    this.projectsFailed = false;
  };
  fetchProjects = async () => {
    try { await this.#getProjects(); } catch { this.projectsFailed = !this.projects; } // the rest of the app does without
  };
  fetchProjectThreads = async () => {
    const id = this.project;
    if (!id) return;
    const list = await api.getProjectThreads(id).catch(() => null);
    if (this.project !== id) return;
    if (!list) { if (this.projectThreads?.id !== id) this.projectThreads = { id, list: "failed" }; return; }
    this.threadColors = colors(this.threadColors, list.map((t) => t.id));
    this.projectThreads = { id, list };
  };
  flows = $state<Record<string, FlowRun>>({}); // project id -> its workflow on its way, or why it didn't start
  /** Starts a project's workflow: the tasks, or null when it didn't start for sure. The same steps after that keep their id: botd starts them once. */
  async runFlow(project: string, steps: Step[], base: string) {
    const was = this.flows[project], plan = JSON.stringify(steps), same = was?.plan === plan;
    if (was?.busy) return null;
    this.flows[project] = { plan, base, client: same ? was.client : newClientId(), busy: true, unsure: same && was.unsure };
    const f = this.flows[project]!;
    try {
      const { tasks } = await api.runWorkflow(project, steps, f.client);
      if (!Array.isArray(tasks)) throw new Error("no confirmation"); // e.g. a proxy's login page
      delete this.flows[project];
      return tasks;
    } catch (err) {
      const s = status(err), refused = !!s && s < 500;
      f.busy = false;
      f.unsure ||= !refused;
      f.error = !refused ? "Not sure it started: no answer from the server. Run it again: it starts only once."
        : f.unsure ? `Couldn't run it again: ${message(err)}. The first try may have started: check the tasks.` : message(err);
      return null;
    }
  }
  #sentOld = false; // a start may load twice
  /** Sends the projects this browser kept, at every start: the server knows which it has (after a restored backup, none).
   *  Nothing is written here, so they can't be lost. */
  async sendOldProjects() {
    if (this.#sentOld) return;
    this.#sentOld = true;
    const { projects, unread } = oldProjects((k) => localStorage.getItem(k)); // not `ls`: a refused read must be told
    const news = unread.map((what) => `Can't read ${what} kept in this browser. Nothing was changed there.`);
    const came: string[] = [];
    for (const [i, old] of projects.entries()) {
      const name = typeof old.name === "string" && old.name ? old.name : "Untitled";
      try {
        const r = await api.importProject(old);
        news.push(...importNews(name, r));
        if (r.outcome !== "already") came.push(r.project.name);
      } catch (err) {
        if (status(err)) { news.push(`“${name}” is still only in this browser: ${message(err)}`); continue; }
        const left = projects.length - i;
        news.push(`${left === 1 ? `“${name}” is` : `${left} projects are`} still only in this browser: the server didn't answer. SuperBot tries again the next time you open it.`);
        break;
      }
    }
    this.fromBrowser = came.length ? [`From this browser, now on the server for all your devices: ${came.join(", ")}.`, ...news] : news;
    if (!came.length) return;
    this.refresh(this.fetchProjects);
    this.toast(`${came.length === 1 ? "A project" : `${came.length} projects`} from this browser ${came.length === 1 ? "is" : "are"} now on the server.`, { label: "See", run: () => move("view", () => this.workspace()) });
  }

  #edits: Promise<unknown> = Promise.resolve();
  /** Changes a project, one change at a time. `make` says what, from the project as it is; when someone else changed it
   *  meanwhile it is asked again, with theirs. null: then it's no longer wanted. Read first: after a restored backup what the
   *  page has may be newer than the server's, even with the same revision. */
  editProject(id: string, make: (p: Project) => api.ProjectPatch | null) {
    const done = this.#edits.then(async () => {
      await this.read(this.#getProjects);
      let p = this.projects?.find((x) => x.id === id);
      if (!p) throw new Error("This project is gone");
      for (let tries = 0; ; tries++) {
        const patch = make(p);
        if (!patch) return null;
        try {
          const saved = await api.patchProject(id, { ...patch, revision: p.revision });
          await this.read(this.fetchProjects);
          this.projects = this.projects!.map((x) => (x.id === id && x.revision < saved.revision ? saved : x)); // that read may have failed
          return saved;
        } catch (err) {
          const theirs = (err as { project?: Project }).project;
          if (status(err) !== 409 || !theirs || tries === 4) throw err;
          p = theirs;
        }
      }
    });
    this.#edits = done.catch(() => {});
    return done;
  }
  /** The same, for a button: an error is told. True when it's done. */
  async changeProject(id: string, make: (p: Project) => api.ProjectPatch | null) {
    try { return !!(await this.editProject(id, make)); } catch (err) { this.toast(message(err)); return false; }
  }
  async archiveProject(p: Project, on: boolean) {
    if (!await this.changeProject(p.id, () => ({ archived: on }))) return;
    if (!on) return void this.toast(`${p.name} is back.`);
    if (this.project === p.id) this.openProject(null);
    this.toast(`${p.name} archived. Its requests stay in the chats.`, { label: "Undo", run: () => void this.archiveProject(p, false) });
  }
  async setFolder(id: string, folder: string | null) {
    const p = await this.editProject(id, () => ({ folder }));
    if (p) this.earlier[id] = p.earlier && p.folder ? { count: p.earlier, folder: p.folder, revision: p.revision, again: false } : undefined;
  }
  /** Adds those past requests: exactly for the project the user saw. It changed since: they are asked again. */
  async adopt(id: string) {
    const e = this.earlier[id];
    if (!e) return;
    try {
      const { threads } = await api.adoptThreads(id, e.revision);
      this.earlier[id] = undefined;
      await this.read(this.fetchProjects);
      this.toast(`${threads.length === 1 ? "1 earlier request" : `${threads.length} earlier requests`} added.`);
    } catch (err) {
      const now = (err as { project?: Project }).project;
      if (status(err) !== 409 || !now) return void this.toast(message(err));
      this.earlier[id] = now.folder && now.archivedAt === null ? { count: now.folder === e.folder ? e.count : null, folder: now.folder, revision: now.revision, again: true } : undefined;
      this.refresh(this.fetchProjects);
    }
  }
  /** Moves a thread, with its tasks, runs, cards and cost. */
  async moveThread(thread: number, to: api.Belongs) {
    let was: api.Belongs;
    try { was = await api.setThreadProject(thread, to); } catch (err) { return void this.toast(`Couldn't move it: ${message(err)}`); }
    await this.read(this.fetchProjects);
    const name = this.projectName(this.projectOf(thread));
    this.toast(name ? `Moved to ${name}, with its tasks.` : "In no project now.", { label: "Undo", run: () => void this.moveThread(thread, was) });
  }
  /** A project's page, or the list (null). On a phone it is a step in: Back leaves it. */
  openProject(id: string | null) {
    if (this.view !== "workspace" || this.workspaceTab !== "Projects" || (this.phone && this.pane !== "main")) this.workspace();
    this.project = id;
    if (id) this.lastProject = id;
    if (!this.phone) return;
    const inside = hist.state?.project != null;
    if (id) nav.write(!inside, { depth: 1, panel: null, view: "workspace", project: id });
    else if (inside) this.back();
  }
  /** Workspace > Memory: the Bot picked (null: the phone's list, and on a wide window the chat's Bot). On a phone it is a step in: Back leaves it. */
  memoryBot = $state<string | null>(null);
  openMemory(id: string | null) {
    this.memoryBot = id;
    if (!this.phone) return;
    const inside = hist.state?.memory != null;
    if (id) nav.write(!inside, { depth: 1, panel: null, view: "workspace", project: hist.state?.project, tab: "Memory", memory: id });
    else if (inside) this.back();
  }
  /** Another part of Workspace. From a project's page, on a phone, Back returns to it. */
  workspacePart(tab: string) {
    this.file = null; this.artifact = null;
    // A phone inside one Bot's memory first goes back to the list, so entries don't pile up.
    if (this.phone && hist.state?.memory != null) {
      if (tab !== "Memory") addEventListener("popstate", () => this.workspacePart(tab), { once: true });
      return this.back();
    }
    if (this.workspaceTab === tab) return;
    this.memoryBot = null;
    this.workspaceTab = tab;
    if (!this.phone) return;
    const s = hist.state, project = s?.project;
    if (project && s.tab && tab === "Projects") this.back();
    else nav.write(!!project && !s.tab, { depth: 1, panel: null, view: "workspace", project, tab: tab === "Projects" ? undefined : tab });
  }
  /** A new thread in this project, from the main Bot's chat. */
  requestIn(id: string) {
    const lead = this.primary?.id;
    if (!lead) return;
    this.openChat(lead);
    this.setTo(lead, null);
    this.setToProject(lead, id);
  }
  async branch(source: Bot, context: string) {
    const { id } = await api.createBot({name: source.name.slice(0, 40) + " branch", shape: source.shape, color: source.color, harness: source.harness});
    this.setDraft(id, "Context from an earlier conversation\n\n" + context + "\n\nNew direction\n");
    if (this.bot(id)) this.openChat(id);
    else { this.#toOpen = id; this.load(); }
  }
  artifact = $state<{name:string; text:string} | null>(null);
  file = $state<{bot:string; area:string; path:string} | null>(null);
  workspace(tab = "Projects") {
    if (tab !== "Files") { this.file = null; this.artifact = null; }
    this.workspaceTab = tab;
    this.project = null;
    this.memoryBot = null;
    this.go("workspace");
    if (this.phone && tab !== "Projects") nav.write(false, { depth: 1, panel: null, view: "workspace", tab });
  }
  async loadConversation(id: string) {
    if (this.messages[id]) return this.refresh(this.fetchThreads);
    await this.read(async () => {
      const threads = this.fetchThreads(), list = await api.getMessages(id);
      await Promise.race([threads, new Promise((r) => setTimeout(r, 1000))]); // the chat shows once, already in threads, unless they are late
      if (!this.messages[id]) this.#show(id, list);
    }, true);
  }
  #show(id: string, list: Message[]) {
    this.messages[id] = list;
    if (this.past[id]?.from == null) this.past[id] = { ...this.past[id], more: list.length >= PAGE };
  }
  /** "Load earlier": one more page on top of the chat. In line with the other reads: a load that began before would take it away again. */
  async loadEarlier(id: string) {
    const past = this.past[id];
    if (!past?.more || past.busy) return;
    past.busy = true;
    try {
      await this.read(async () => {
        const rows = await api.getEarlier(id, this.messages[id][0].id), list = this.messages[id];
        if (!list) return; // the Bot was deleted
        this.messages[id] = [...rows, ...list];
        this.past[id] = { more: rows.length >= PAGE, from: this.messages[id][0].id };
      });
    } catch { this.toast("Couldn't load earlier messages. Try again."); }
    finally { if (this.past[id]) this.past[id].busy = false; }
  }
  compact = $state(ls.get("density") === "compact");
  taskAlerts = $state(ls.get("taskAlerts") === "on");
  /** What stands for a Bot, on this device: only Avatar.svelte reads it. */
  avatars = $state<"robots" | "people">(ls.get("avatars") === "people" ? "people" : "robots");
  setAvatars(v: "robots" | "people") { this.avatars = v; ls.set("avatars", v === "robots" ? null : v); }
  /** Who you see for each Bot, on this device. Anything but "people" wins over `avatars`. */
  cast = $state<"people" | "robots" | "none">((["robots", "none"] as const).find((x) => x === ls.get("cast")) ?? "people");
  setCast(c: "people" | "robots" | "none") { this.cast = c; ls.set("cast", c === "people" ? null : c); }
  /** The full staff is people who rest: outside "people" only who works is there. */
  get fullStaff() { return this.cast === "people" ? this.staff : 0; }
  /** The Office's choices, for this device only. */
  officeNames = $state(ls.get("officeNames") !== "off");
  setOfficeNames(on: boolean) { this.officeNames = on; ls.set("officeNames", on ? null : "off"); }
  officeTree = $state(ls.get("officeTree") !== "off");
  setOfficeTree(on: boolean) { this.officeTree = on; ls.set("officeTree", on ? null : "off"); }
  officeAway = $state(ls.get("officeAway") === "on");
  setOfficeAway(on: boolean) { this.officeAway = on; ls.set("officeAway", on ? "on" : null); if (this.awayLost) { this.awayLost = false; this.awayTold = null; } }
  officeMorning = $state(ls.get("officeMorning") !== "off");
  setOfficeMorning(on: boolean) { this.officeMorning = on; ls.set("officeMorning", on ? null : "off"); }
  /** The last "This morning" here: from when it told, and when it was first shown. The next one begins there. */
  stood = $state.raw(stoodOf(ls.get("officeStood")));
  setStood(from: number, at: number) { this.stood = { from, at }; ls.set("officeStood", `${from} ${at}`); }
  officeProjects = $state(ls.get("officeProjects") === "on");
  setOfficeProjects(on: boolean) { this.officeProjects = on; ls.set("officeProjects", on ? "on" : null); }
  officeCats = $state(ls.get("officeCats") === "on");
  setOfficeCats(on: boolean) { this.officeCats = on; ls.set("officeCats", on ? "on" : null); }
  /** How you look at your desk there; null: not chosen. */
  officeLook = $state(ls.get("officeLook"));
  setOfficeLook(look: string | null) { this.officeLook = look; ls.set("officeLook", look); }
  /** Who sits there. The colour is of no Bot by default, and no Bot has that id. */
  get officeMe() { return { id: "#you", color: "#3f5d8a", shape: "square", look: this.officeLook }; }
  /** The update this device's Office last rang the bell for; null: it never looked. Read each time: another tab may have rung. */
  get officeBell() { return ls.get("officeBell") ?? this.#bell; }
  set officeBell(commit: string | null) { this.#bell = commit; ls.set("officeBell", null); ls.set("officeBell", commit); } // away first: with a full storage the old one would stay, and the bell ring again and again
  #bell: string | null = null; // where nothing can be kept, for as long as the page is open
  officeSounds = $state(ls.get("officeSounds") === "on");
  setOfficeSounds(on: boolean) { this.officeSounds = on; ls.set("officeSounds", on ? "on" : null); }
  setTaskAlerts(on:boolean) { this.taskAlerts=on; ls.set("taskAlerts",on?"on":null); }
  pins = $state<{ bot: string; id: number }[]>([]);
  target = $state<{ bot: string; id: number } | null>(null);

  toggleSidebar() {
    this.collapsed = !this.collapsed;
    ls.set("sidebar", this.collapsed ? "collapsed" : null);
  }
  toggleDensity() {
    this.compact = !this.compact;
    ls.set("density", this.compact ? "compact" : null);
  }
  togglePin(bot: string, id: number) {
    const rest = this.pins.filter(p => p.bot !== bot || p.id !== id);
    this.pins = rest.length === this.pins.length ? [{ bot, id }, ...rest] : rest;
    ls.set("messagePins", JSON.stringify(this.pins));
  }

  // ---- Chat ----
  inputs = $state<Record<string, string>>({}); // botId -> unsent text, also kept in this browser
  sending = $state<Record<string, Sending>>({}); // botId -> the message on its way, or why it didn't go
  uploading = $state<Record<string, boolean>>({});
  answering = $state<Record<number, number>>({}); // card message id -> option sent from here
  toasts = $state<{ id: number; text: string; action?: ToastAction; slot?: string }[]>([]);

  // ---- Threads (ADR 0020) ----
  threads = $state<Record<string, Thread[]>>({}); // botId -> the user's requests that show in its chat, last active first
  threadColors = $state<Record<number, number>>({});
  only = $state<number | "routines" | null>(null); // the open chat shows just this thread
  onlyList = $state<Message[] | null>(null); // its messages as read from the server, null = not yet
  toProject = $state<Record<string, string>>({}); // botId -> the project a new thread will be in ("": none), as `to`
  to = $state<Record<string, number | null>>({}); // botId -> the thread the draft goes to (null: a new one), also kept in this browser
  news = $state<Record<number, number>>({}); // thread -> what came there while another one was shown alone
  threadList = $derived(ordered((this.threads[this.activeId ?? ""] ?? []).map((t) => ({ t, st: stateOf(t, this.bot(t.botId)), color: this.threadColors[t.id] ?? 1 }))));

  // ---- Notes to a run while it works (ADR 0021) ----
  notes = $state<Record<string, Note[]>>({}); // botId -> the last ones, read when a page shows them
  noteDrafts = $state<Record<number, NoteDraft>>({}); // run -> what isn't sent yet
  #noteBots = new Set<string>(); // whose notes to read again

  // ---- Bot panel (details) and screen ----
  details = $state({ bot: null as string | null, tab: "activity", all: false, routines: null as Routine[] | null, usage: null as { tokens: number; runs: number; cost: number | null } | null });
  tasks = $state<Record<number, Task> | null>(null); // the panel Bot's (or everyone's), null = not loaded
  tasksFailed = $state(false);
  routinesFailed = $state(false);
  switching = $state<Record<string, { to: boolean; answered?: boolean }>>({}); // routines being switched, until confirmed
  stops = $state<Record<string, true | string>>({}); // task id or "chat-<bot>" -> true while stopping, or why it couldn't
  taskMessages = $state<Record<number, Message[] | "loading" | "failed">>({});
  results = $state<Record<number, TaskDetail | "loading" | "failed">>({});
  screen = $state({ url: null as string | null, error: null as string | null });

  // ---- Tasks ----
  taskStatus = $state<Record<number, TaskStatus>>({}); // last known status per task id: reads and task events (the chat's progress lines)
  board = $state<Task[] | null>(null); // every Bot's tasks of the last 24 h
  boardFailed = $state(false);

  // ---- Bridge ----
  day = $state<Day | null>(null); // the chat runs and cards of the last 24 h
  dayFailed = $state(false);
  pending = $state<{ items: PendingItem[]; grants: Grant[] } | null>(null); // what is left for the user (ADR 0026)
  pendingFailed = $state(false);
  requests = $state<Record<number, Thread>>({}); // every chat's threads of those 24 h
  // Its right column shows one panel at a time over the decisions: a Bot (peek), a task (tasksSel) or today's usage.
  peek = $state<string | null>(null);
  usageOpen = $state(false);
  nowOpen = $state(false); // "What's happening now"
  // The Office (ADR 0030): tasks that changed status while it was on show, and its card: `peek`, a Bot or EVERYONE.
  moved: Moved[] = [];
  plans = $state<Record<string, Routine[]> | null>(null); // each Bot's routines, for its calendar; null: not read, or they couldn't be
  part = $state<Part>("map");
  taskFilter = $state<{ st: "" | "run" | "queued" | "fail" | "done"; bot: string; week: boolean }>({ st: "", bot: "", week: false });
  onlyProject = $state(""); // the project chosen on the Bridge, or "none"; not saved
  /** The one on show; "" for all, also once it is archived. */
  bridgeProject = $derived(this.openProjects.some((p) => this.onlyProject === "none" || p.id === this.onlyProject) ? this.onlyProject : "");
  wantDecisions = $state(false); // asked from outside the Bridge: it goes live, with the focus on the first card
  /** Cards set aside ("Later"), on this device only: they go to the back of the pile. */
  later = $state<number[]>([]);
  setLater(ids: number[]) { this.later = ids.slice(-50); ls.set("later", JSON.stringify(this.later)); }

  // ---- Preferences (this browser) ----
  scheme = $state<Scheme>("light dark");
  motion = $state(true);

  // ---- Derived ----
  primary = $derived(this.bots.find((b) => b.primary));
  active = $derived(this.bots.find((b) => b.id === this.activeId));
  /** Every card that waits for the user, from every Bot: soonest to expire first. */
  cards = $derived<Card[]>(this.bots.flatMap((b) => (b.pending ?? []).map((c) => ({ ...c, botId: b.id })))
    .sort((x, y) => (x.expiresAt ?? Infinity) - (y.expiresAt ?? Infinity) || x.id - y.id));
  /** The same, the one that has waited longest first. */
  oldest = $derived([...this.cards].sort((x, y) => x.id - y.id));
  running = $derived(this.bots.reduce((n, b) => n + b.active, 0));
  /** Bots with something unread or waiting for an answer: the tab title and favicon. */
  attentionCount = $derived(this.bots.filter((b) => !this.isRead(b) || ["wait", "err"].includes(botState(b))).length);

  /** The number on the app's icon. An unread chat counts even if it is the one on screen: the app may be in the background. */
  waiting = $derived(this.bots.filter((b) => b.unread || ["wait", "err"].includes(botState(b))).length);

  // ---- Not shown: how reads and updates are ordered ----
  #reads: Promise<unknown> = Promise.resolve();
  #reading = 0;
  #waiting: ServerEvent[] = [];
  #refreshes = new Set<() => Promise<void>>(); // not started yet
  #loading: Promise<void> | null = null; // the load that hasn't started yet: one is enough
  #loadRetry: ReturnType<typeof setTimeout> | undefined;
  #toOpen: string | null = null; // a new Bot, opened as soon as it's known
  #es: EventSource | null = null;
  #reconnect: ReturnType<typeof setTimeout> | undefined;
  #silent: ReturnType<typeof setTimeout> | undefined; // the stream said nothing for too long
  #lost = 0; // failed reconnects in a row, for the growing pause
  #screenTimer: ReturnType<typeof setInterval> | undefined;
  #toastId = 0;

  bot = (id: string | null | undefined) => this.bots.find((b) => b.id === id);
  allTasks = () => this.details.all && !!this.bot(this.details.bot)?.primary; // only the primary Bot's panel shows everyone's

  // =================== Reads and live updates ===================
  // A read and the updates that cross it can arrive in any order, so reads go one at a time, and the updates that
  // come meanwhile wait and go on top. Every change sends an update: what was read ends up current.
  // The answer to a write is never stored: it can come after newer updates. Only updates and `read` change the state.

  /** `now`: not in line, for what the user is waiting to see: one read without an answer (a phone that just woke up) holds the line for 15 s or more. */
  read<T>(fetchAndStore: () => Promise<T>, now = false): Promise<T> {
    this.#reading++;
    const done = (now ? fetchAndStore() : this.#reads.then(fetchAndStore)).finally(() => {
      if (--this.#reading) return;
      this.#waiting.splice(0).forEach((e) => this.apply(e));
    });
    if (!now) this.#reads = done.catch(() => {});
    return done;
  }

  /** Updates about tasks and routines don't carry the details: one new read gets them for all that came together. */
  refresh(fetchAndStore: () => Promise<void>) {
    if (this.#refreshes.has(fetchAndStore)) return;
    this.#refreshes.add(fetchAndStore);
    this.read(() => { this.#refreshes.delete(fetchAndStore); return fetchAndStore(); }).catch(this.loadLater);
  }

  /** One update from /api/events (or held back by a read). */
  apply(e: ServerEvent) {
    switch (e.type) {
      case "message": {
        const m = e.message, list = this.messages[m.botId];
        const i = list ? list.findIndex((x) => x.id === m.id) : -1;
        if (m.question?.picked != null) delete this.answering[m.id]; // the server's word replaces ours
        if (i >= 0) list[i] = m; // an answered or expired card
        else if (list) { list.push(m); list.sort((a, b) => a.id - b.id); }
        const own = m.progress && m.replyTo != null ? this.taskMessages[m.replyTo] : undefined;
        if (Array.isArray(own) && !own.some((x) => x.id === m.id)) own.push(m); // the open task's list grows live
        const run = e.bot?.run ?? this.bot(m.botId)?.run;
        if (m.role === "bot" && !m.progress && (run == null || m.replyTo === run)) delete this.drafts[m.botId]; // not when a run that stepped aside speaks
        if (m.role === "bot" && !m.error && !m.question && !m.progress && i < 0) this.lastSuccess[m.botId] = Date.now();
        if (list && i < 0 && m.botId === this.activeId && m.role !== "user" && !m.progress && !this.shows(m)) this.news[m.thread] = (this.news[m.thread] ?? 0) + 1;
        if (!m.progress) this.refresh(this.fetchThreads);
        if (!m.progress && this.showsDay()) this.refresh(this.fetchDay);
        if (m.question?.work && this.view === "bridge") this.refresh(this.fetchPending); // approved for the whole request, or taken back
        if (e.bot) this.upsertBot(e.bot);
        if (m.botId === this.activeId) this.markRead();
        break;
      }
      case "messageGone":
        if (this.messages[e.botId]) this.messages[e.botId] = this.messages[e.botId].filter((m) => m.id !== e.id);
        this.refresh(this.fetchThreads);
        if (e.botId === this.details.bot) this.refresh(this.fetchRoutines);
        break;
      case "bot": this.upsertBot(e.bot); break;
      case "botDeleted":
        this.bots = this.bots.filter((b) => b.id !== e.botId);
        delete this.messages[e.botId];
        delete this.past[e.botId];
        delete this.lastSuccess[e.botId];
        if (this.activeId === e.botId) this.open(this.primary?.id ?? null);
        break;
      case "draft": this.drafts[e.botId] = e.text; break;
      case "status": {
        const b = this.bot(e.botId);
        if (b && (b.working !== e.working || (e.run && e.run !== b.run)) && this.showsDay()) this.refresh(this.fetchDay); // its chat run started or ended
        if (b?.run && !e.working) delete this.doing[b.run];
        if (b && e.run && e.run !== b.run) delete this.drafts[b.id]; // the one before stepped aside: its text comes as messages
        if (b) Object.assign(b, { working: e.working, status: e.status, retryAt: e.retryAt, active: e.active ?? b.active, thread: e.working ? e.thread ?? b.thread : undefined, run: e.working ? e.run ?? b.run : undefined });
        if (!e.working) delete this.drafts[e.botId];
        if ("active" in e) { // that run is over: this is the next one, or none
          delete this.stops[`chat-${e.botId}`];
          if (e.botId === this.details.bot) this.refresh(this.fetchRoutines); // it may have been a routine's
        }
        break;
      }
      case "activity": this.doing[e.run] = heard(this.doing[e.run], e, Date.now()); break;
      case "harness_paused":
        if (e.until) this.paused[e.harness] = e.until;
        else delete this.paused[e.harness];
        break;
      case "note":
        if (this.notes[e.botId]) this.loadNotes(e.botId);
        if (e.state === "missed") this.toast(`Your note didn't reach ${this.bot(e.botId)?.name ?? "the Bot"}.`, { label: "See it", run: () => move("view", () => (e.task ? this.openTask(e.run) : this.openChat(e.botId, e.run))) });
        break;
      case "taskDraft": taskDraft[e.id] = e.text; break; // "" (the answer is final) replaces too: a stale tail never comes back
      case "task":
        if ((this.#nowIs(e) || e.status === "queued") && (this.view === "office" || (this.view === "chat" && this.cards.some((c) => c.approval)))) this.refresh(this.fetchBoard); // the same status again is only a tool: `activity` tells that; of a queued one, that it moved. In a chat: for the work an approval names
        if (e.status === "done") this.lastSuccess[e.bot] = Date.now();
        if (e.status !== "running" && e.status !== "queued") { delete taskDraft[e.id]; delete this.doing[e.id]; }
        this.refresh(this.fetchThreads);
        if (e.bot === this.details.bot || this.allTasks()) this.refresh(this.fetchTasks);
        if (this.view === "bridge" || this.view === "workspace") this.refresh(this.fetchBoard);
        if (this.view === "bridge") this.refresh(this.fetchDay);
        break;
      case "dismissed": if (this.showsDay()) { this.refresh(this.fetchBoard); this.refresh(this.fetchDay); } break;
      case "routine": {
        if (this.view === "office" || this.nowOpen) void this.fetchPlans();
        if (e.botId !== this.details.bot) return;
        const known = this.details.routines?.find((r) => r.id === e.id);
        if (known) {
          known.enabled = e.enabled as boolean;
          this.setRoutines(this.details.routines!.filter((r) => e.id !== r.id || e.enabled !== null)); // null: deleted
        }
        this.refresh(this.fetchRoutines);
        break;
      }
      case "budget": this.toast(`Budget alert: ${this.bot(e.botId)?.name ?? "A Bot"} used ${money(e.spentUsd)} of API-equivalent cost today, over its ${money(e.budgetUsd)} daily budget. A subscription is not billed this way.`); break;
      case "settings": this.settingsRev++; this.refresh(this.fetchOffice); if (this.showsNight()) this.refresh(this.fetchNight); break;
      case "meal": if (this.feeder) this.feeder = { at: e.at }; break;
      case "night": if (this.showsNight()) this.refresh(this.fetchNight); break;
      case "meeting":
        this.meetingRev++;
        if (this.showsDay()) this.refresh(this.fetchDay); // who speaks now
        if (e.state === "running") {
          this.meeting = { id: e.id, turn: e.turn, turns: e.turns };
          if (e.auto && e.id > this.#metAuto) {
            this.#metAuto = e.id;
            if (!this.meetingOpen || this.meetingId !== e.id) this.toast(e.auto === "asked" ? `${this.primary?.name ?? "The main Bot"} opened a meeting for you.` : "A meeting started by itself.", { label: "Open", run: () => this.openMeeting(e.id) }, "meeting");
          }
          break;
        }
        if (this.meeting?.id === e.id) this.meeting = null;
        if (!this.meetingOpen || this.meetingId !== e.id) this.toast(e.state === "done" ? "The meeting's minutes are ready." : "The meeting ended without minutes.", { label: "Open", run: () => this.openMeeting(e.id) }, "meeting");
        break;
      case "page": this.pageRev++; break;
      case "projects": this.refresh(this.fetchProjects); break;
      case "pending": if (this.showsDay()) this.refresh(this.fetchPending); break;
      case "threads": this.#regroup(e.moved); break;
      case "session": this.checkSession(); break; // someone logged out: maybe this browser

    }
  }

  upsertBot(b: Bot) {
    const i = this.bots.findIndex((x) => x.id === b.id);
    for (const { run } of this.bots[i]?.aside ?? []) if (!b.aside?.some((x) => x.run === run)) { delete this.stops[run]; delete this.doing[run]; if (this.showsDay()) this.refresh(this.fetchDay); }
    if (i >= 0) this.bots[i] = { ...this.bots[i], ...b, attention: b.attention, failed: b.failed, thread: b.thread, run: b.run, retryAt: b.retryAt }; // left out by the server when nothing waits, or it is idle
    else this.bots.push(b);
  }

  /** One stream at a time: nothing new while one is open or connecting. */
  connect() {
    clearTimeout(this.#reconnect);
    if (this.#es && this.#es.readyState !== EventSource.CLOSED) return;
    const es = (this.#es = new EventSource("/api/events"));
    const old = () => this.#es !== es; // a stream that was replaced says nothing more
    // On a connection that is open but dead no error ever comes: only the silence tells (botd sends a ping every 30 s).
    const alive = (ms = 75_000) => { clearTimeout(this.#silent); this.#silent = setTimeout(() => { this.online = false; this.resume(); }, ms); };
    alive(15_000); // to open
    es.onopen = () => { if (old()) return; alive(); this.online = true; this.#lost = 0; this.load(); }; // also after a reconnect, in case updates were missed
    es.onmessage = (ev) => {
      if (old()) return;
      alive();
      const e = JSON.parse(ev.data) as ServerEvent;
      if (e.type === "ping") return;
      navlog.sse(e.type);
      if (e.type === "resync") return void this.load();
      if (this.#reading) return void this.#waiting.push(e);
      this.apply(e);
    };
    // The browser reconnects on its own, but not after an error page, e.g. from a proxy while the server restarts,
    // or botd's 401 once the session is over: the stream can't tell which, the session check can.
    es.onerror = () => {
      if (old()) return;
      this.online = false;
      if (!this.bots.length) this.loadError ??= "trying again…";
      if (es.readyState !== EventSource.CLOSED) return;
      clearTimeout(this.#silent);
      this.#reconnect = setTimeout(() => this.checkSession().then((ok) => ok && this.connect()), backoffMs(this.#lost++));
    };
  }

  /** Back in the foreground or online again: a stream that slept may be half-open, so replace it; once open, it loads what was missed (load replaces the lists: no duplicates). */
  async resume() {
    if (this.auth !== "in" || !(await this.checkSession())) return;
    clearTimeout(this.#reconnect);
    this.#es?.close();
    this.#es = null;
    this.#lost = 0;
    this.connect();
  }

  /** "Retry now": a new stream if the old one gave up, and a new load. */
  retry() {
    this.connect();
    this.load();
  }

  loadLater = () => {
    this.stale = true;
    clearTimeout(this.#loadRetry);
    this.#loadRetry = setTimeout(() => this.load(), 2000);
  };

  #reopen: string | null = null; // a wide window has no history entries: the view it had before a reload
  async load() {
    clearTimeout(this.#loadRetry);
    this.#waiting.length = 0; // older than what comes now
    const first = !this.bots.length;
    try {
      await (this.#loading ??= this.read(async () => {
        this.#loading = null;
        const state = await api.getState();
        const ids = state.bots.map((b) => b.id).filter((id) => this.messages[id] || id === this.activeId);
        if (this.panel === "details" && state.bots.some((b) => b.id === this.details.bot)) { await this.fetchTasks(); await this.fetchRoutines(); }
        if (this.showsDay() || this.view === "workspace") await this.fetchBoard();
        if (this.showsDay()) { await this.fetchDay(); await this.fetchPending(); }
        if (this.showsNight()) await this.fetchNight();
        const [lists] = await Promise.all([Promise.all(ids.map((id) => api.getMessages(id, this.past[id]?.from))), this.fetchThreads(), this.fetchProjects(), this.fetchOnly().catch(() => {})]);
        this.me = state.me;
        this.harnesses = state.harnesses;
        this.defaultHarness = state.defaultHarness;
        this.bots = state.bots;
        if (this.view === "office" || this.nowOpen) void this.fetchPlans();
        this.paused = state.paused;
        this.meeting = state.meeting ?? null;
        this.#metAuto = Math.max(this.#metAuto, this.meeting?.id ?? 0);
        this.meetingRev++;
        this.#setOffice(state);
        this.voice = !!state.voice;
        this.tts = !!state.tts;
        for (const b of state.bots) for (const r of [b, ...(b.aside ?? [])]) if (r.run && r.does) this.doing[r.run] = heard(undefined, { does: r.does, since: r.doesSince ?? 0 }, 0);
        ids.forEach((id, i) => { this.#show(id, lists[i]); delete this.stops[`chat-${id}`]; });
        for (const m of lists.flat()) if (m.question?.picked != null) delete this.answering[m.id];
        for (const b of state.bots) { this.drafts[b.id] = b.draft; this.#recall(b.id); }
        for (const id in this.notes) this.loadNotes(id);
        this.stale = false;
        this.loadError = null;
        this.syncedAt = Date.now();
      }));
    } catch (err) {
      if (first) this.loadError = message(err);
      return this.loadLater();
    }
    if (first) {
      this.activeId = this.bot(this.activeId)?.id ?? this.primary?.id ?? null;
      void this.sendOldProjects();
      if (this.phone) this.followHistory(); // a reload keeps its entry
      else {
        if (depth()) hist.go(-depth());
        const v = this.#reopen;
        this.#reopen = null; // once: a start may load twice, and by the second the user may have gone elsewhere
        if (this.view === "chat" && (v === "bridge" || v === "office" || v === "workspace" || v === "search")) this.go(v === "office" && !this.office ? "bridge" : v);
      }
    }
    if (this.#toOpen) this.openChat(this.#toOpen);
    else if (first || !this.bot(this.activeId)) await this.open(this.activeId);
    else this.markRead();
  }

  loadLimits = async () => {
    try { this.limits = await api.getLimits(); this.limitsState = "ok"; } catch { this.limitsState = "error"; /* only a hint: keep what was there */ }
  };

  // =================== Navigation ===================
  // On a phone one pane shows at a time. Each step in is a history entry, so the system's Back does what the
  // buttons do. Wide windows show everything and add no entries.

  /** The page beside the chat, and the chat it was opened from. Opened again it is a new object: the panel then shows the newest version. */
  pageOpen = $state.raw<{ id: number; name: string; chat: string } | null>(null);
  /** When the user last wrote in that chat, by the server's clock: a version from after it may come in by itself. */
  pageAsked = $state<number | null>(null);
  /** The page covers the chat (not on a phone, where it is a pane of its own). */
  pageOver = $state(false);

  isRead = (b: Bot) => !b.unread || (b.id === this.activeId && this.chatVisible());
  chatVisible = () => this.view === "chat" && (this.phone ? this.pane === "main" : !this.pageOver);

  goTo(level: number, panel: Panel = null) {
    if (level) this.pane = level === 1 ? "main" : "panel";
    if (this.phone) nav.write(depth() < level, { depth: level, panel, view: this.view, page: this.pageOpen });
  }

  /** Phone: shows what the history entry says. True when the pane changed. */
  followHistory() {
    const { depth: level = 0, panel = null, view: saved, task = null, thread = null, peek = null, usage = false, now = false, project = null, tab = "Projects", memory = null, page = null } = hist.state ?? {};
    const view = ["team", "inbox", "tasks"].includes(saved) || (saved === "office" && !this.office) ? "bridge" : saved; // an entry from before there was one Bridge
    const was = this.pane;
    this.pane = PANES[level] ?? "panel";
    if (view) this.view = view;
    this.tasksSel = task;
    this.peek = peek;
    this.usageOpen = usage;
    this.nowOpen = now;
    if (view === "workspace") { this.memoryBot = memory; this.project = project; this.workspaceTab = tab; if (project) this.lastProject = project; }
    if (level < 2) this.#setOnly(thread);
    if ((view === "bridge" || view === "workspace") && this.board === null) this.loadBoard();
    if (view === "bridge" && level === 1) { this.loadDay(); this.loadPending(); }
    if (panel !== "details" && this.panel === "details") this.hideDetails();
    if (panel !== "screen" && this.panel === "screen") this.hideScreen();
    if (panel !== "page" && this.panel === "page") this.hidePage();
    if (panel === "details" && this.panel !== "details") this.showDetails();
    if (panel === "screen" && this.panel !== "screen") this.showScreen();
    if (panel === "page" && page && this.pageOpen?.id !== page.id) this.showPage(page);
    setTimeout(() => this.markRead(), 300); // after the first frames of the pane: it re-checks that the chat is still shown
    return was !== this.pane;
  }

  /** Back, on a phone; on a wide window nothing is under the view. */
  back() { this.#backAt = performance.now(); nav.back(); }
  #backAt = -Infinity; // only the in-app Back slides out (ownBack); the system's own swipe-back already animates itself
  /** On a phone, Back closes what covers the view. */
  #closeOr(hide: () => void) { if (this.phone && depth() === 2) this.back(); else hide(); } // back(): it slides like the Back button

  /** The Bridge, with one panel open. On a phone it has one history entry, whichever panel it is: Back closes it. */
  #openPanel(p: { peek?: string; task?: number; usage?: true; now?: true }, view: View = "bridge") {
    if (this.view !== view || (this.phone && this.pane !== "main")) this.go(view);
    this.peek = p.peek ?? null; this.tasksSel = p.task ?? null; this.usageOpen = !!p.usage; this.nowOpen = !!p.now;
    if (this.phone) nav.write(!this.#onPanel(), { depth: 1, panel: null, view, ...p });
  }
  #onPanel = () => { const s = hist.state; return s?.peek != null || s?.task != null || !!s?.usage || !!s?.now; };
  /** Even a task that is not on the board: its detail is read. */
  openTask(id: number) { this.#openPanel({ task: id }); }
  openPeek(id: string) { this.#openPanel({ peek: id }); }
  /** The Office's card: a Bot, or EVERYONE. */
  openCard(id: string) { this.#openPanel({ peek: id }, "office"); }
  openUsage() { this.#openPanel({ usage: true }); }
  openNow() { this.#openPanel({ now: true }); }
  closeSide() {
    this.peek = null; this.tasksSel = null; this.usageOpen = false; this.nowOpen = false;
    if (this.phone && this.#onPanel()) this.back();
  }
  /** The Bridge at one of its parts, with no panel over it. */
  bridge(part: Part, filter: Partial<Store["taskFilter"]> = {}) {
    if (this.view !== "bridge" || (this.phone && this.pane !== "main")) this.go("bridge");
    else this.closeSide();
    this.part = part;
    if (part === "tasks") this.taskFilter = { st: "", bot: "", week: false, ...filter };
  }
  /** Alt+3, and the palette. */
  decisions() { this.bridge("decide"); this.wantDecisions = true; }
  toggleTheme() {
    const dark = this.scheme === "dark" || (this.scheme === "light dark" && typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches);
    this.setScheme(dark ? "light" : "dark");
  }

  /** Shows a view in the middle column. */
  go(view: View) {
    if (this.panel === "details") this.hideDetails();
    if (this.panel === "screen") this.hideScreen();
    this.hidePage();
    this.view = view;
    this.peek = null; this.tasksSel = null; this.usageOpen = false; this.nowOpen = false;
    this.goTo(1);
    if (view === "bridge" || view === "workspace") this.loadBoard();
    if (view === "bridge") { this.loadDay(); this.loadPending(); }
    if (view === "chat") this.markRead();
  }

  searchQuery = "";
  /** A source from Recall: a chat message or a task opens in its own view, the rest in the excerpt panel. */
  openRef(ref: string, as?: string) {
    const t = refTarget(ref);
    if (t && "chat" in t && this.bot(t.chat.bot)) move("view", () => this.openChat(t.chat.bot, t.chat.id));
    else if (t && "task" in t) move("view", () => this.openTask(t.task));
    else this.recallRef = { ref, as };
  }
  openSearch(bot?: string, query = "") { this.searchBot = bot; this.searchQuery = query; this.go("search"); }
  toggleFavorite(id: string) {
    this.favorites = this.favorites.includes(id) ? this.favorites.filter((b) => b !== id) : [...this.favorites, id];
    ls.set("favorites", JSON.stringify(this.favorites));
  }

  async open(id: string | null) {
    if (!this.bot(id)) id = this.primary?.id ?? null;
    if (!id) return;
    const changed = this.activeId !== id;
    if (changed) this.#setOnly(null);
    this.activeId = id;
    ls.set("activeBot", id);
    // What happened since the last visit, asked before the visit is recorded (markRead): the card goes away with the next look.
    const gone = changed || !(id in away) ? this.loadAway(id) : undefined;
    const loaded = this.loadConversation(id).catch(this.loadLater);
    if (this.panel === "details" && this.details.bot !== id) this.showDetails(); // the new Bot's
    await loaded;
    await gone;
    this.markRead();
    if (this.panel === "screen") this.loadScreen();
  }

  openChat(id: string | null | undefined, mid?: number) {
    this.target = id && mid != null ? { bot: id, id: mid } : null;
    this.#toOpen = null;
    this.#setOnly(null);
    if (this.pageOver) this.hidePage(); // or the chat would open under it
    this.view = "chat";
    this.goTo(1);
    this.open(id ?? null);
  }

  #awayPending = new Set<string>(); // Bots whose "while you were away" is being read: their visit is recorded after it
  async loadAway(id: string) {
    this.#awayPending.add(id);
    try { away[id] = await api.getAway(id); } catch { away[id] = undefined; } // only a hint: no card
    this.#awayPending.delete(id);
  }
  dismissAway(id: string) { away[id] = null; }

  markRead() {
    const b = this.bot(this.activeId);
    if (b?.unread && this.focused && this.chatVisible() && !this.#awayPending.has(b.id)) {
      b.unread = false;
      api.markRead(b.id).catch(() => {});
    }
  }

  // =================== Chat ===================

  // ---- Unsent text, per Bot, kept in this browser: switching Bot, closing the chat or reloading never loses it ----
  draftOf = (id: string | null) => (id ? this.inputs[id] ?? ls.get(`draft:${id}`) ?? "" : "");
  setDraft(id: string, v: string) {
    this.inputs[id] = v;
    const was = this.sending[id];
    if (was?.state === "unsure") this.#keep(id, was); // another tab may have dropped it, with the stored draft that comes back now
    ls.set(`draft:${id}`, v || null);
    if (!v.trim() && was?.state !== "busy") this.#drop(id); // emptied: what comes next is another message
    this.#settle(id);
  }
  /** The draft may have changed: an error about another text goes, and the warning of this one comes. */
  #settle(id: string) {
    const old = this.sending[id];
    if (old?.state !== "busy" && !(old?.state === "unsure" && old.text === this.draftOf(id).trim())) delete this.sending[id];
    this.#recall(id);
  }
  /** `sent:<bot>:<text>` is a message whose answer this browser still waits for, written before it goes. If it is the draft, the draft is unsure:
   *  also after the app was closed, or in another tab. One for each text, so two tabs with two messages never write over each other. */
  #sent = (id: string, text: string) => `sent:${id}:${sum(text)}`;
  #recall(id: string) {
    const text = this.draftOf(id).trim(), s = this.sending[id]?.state, raw = text && s !== "busy" && s !== "unsure" && ls.get(this.#sent(id, text)); // over "failed" too: another tab may have sent it since
    if (!raw) return;
    try {
      const sent = JSON.parse(raw);
      if (sent?.clientId) this.sending[id] = { ...sent, text, state: "unsure", error: UNSURE };
    } catch { /* not ours */ }
  }
  /** Not over the same words sent as another message, unless `over`. False: the draft would come back without its id, and go twice. */
  #keep(id: string, { text, state, error, ...sent }: Sending, over = false) {
    const key = this.#sent(id, text), mine = () => !!ls.get(key)?.includes(sent.clientId!);
    if (over || mine() || ls.get(key) === null) ls.set(key, JSON.stringify(sent));
    return mine() || ls.get(`draft:${id}`) === null;
  }
  /** Forgets it if it is still this message (its clientId) or this very try (its `by`): another tab may have written since. */
  #forget(id: string, text: string, mark: string) { const key = this.#sent(id, text); if (ls.get(key)?.includes(mark)) ls.set(key, null); }
  /** No draft is stored any more, so none can come back: nothing to wait for. A tab that still shows one writes it again (setDraft). */
  #drop(id: string) {
    try { for (let i = localStorage.length; i--;) { const k = localStorage.key(i)!; if (k.startsWith(`sent:${id}:`)) localStorage.removeItem(k); } } catch { /* not kept */ }
  }
  // ---- Threads: which one shows alone, and where what you write goes ----
  fetchThreads = async (id = this.activeId) => {
    const list = id && await api.getThreads(id).catch(() => null); // a hint: without it the chat stays as it was
    if (!id || !Array.isArray(list)) return;
    this.threadColors = colors(this.threadColors, list.map((t) => t.id));
    this.threads[id] = list;
  };
  /** The whole thread: what the chat has loaded may not reach its start. */
  fetchOnly = async () => {
    const id = this.activeId, v = this.only;
    if (!id || typeof v !== "number") return;
    const list = await api.getThreadMessages(id, v);
    if (this.activeId === id && this.only === v) this.onlyList = list;
  };
  isRoutine = (thread: number) => !!this.messages[this.activeId ?? ""]?.some((m) => m.id === thread && m.role === "routine");
  /** Is this message among those the open chat shows now? */
  shows = (m: Message) => this.only === null || (this.only === "routines" ? m.role === "routine" || this.isRoutine(m.thread) : m.thread === this.only);
  threadTitle = (id: number) => this.threads[this.activeId ?? ""]?.find((t) => t.id === id)?.title
    || titleOf((this.onlyList ?? []).concat(this.messages[this.activeId ?? ""] ?? []).find((m) => m.id === id));

  /** The open chat with one thread alone, the routines, or everything (null). On a phone it is a step in: Back leaves it. */
  showThread(v: number | "routines" | null) {
    if (v === this.only) return;
    this.#setOnly(v);
    if (!this.phone) return;
    const inside = hist.state?.thread != null;
    if (v !== null) nav.write(!inside, { depth: 1, panel: null, view: "chat", thread: v });
    else if (inside) nav.back();
  }
  #setOnly(v: number | "routines" | null) {
    const id = this.activeId;
    if (!id || v === this.only) return;
    this.only = v;
    this.onlyList = null;
    if (v === null) this.news = {};
    else delete this.news[v as number];
    if (typeof v === "number") {
      this.setTo(id, v);
      this.read(this.fetchOnly).catch(() => this.toast("Couldn't load the older messages of this thread."));
    } else if (!this.draftOf(id).trim()) { // a draft keeps the thread it was written for, and so do words on their way into it: until they come, or don't (drop)
      if (this.talk.busy && this.talk.now!.bot === id && this.talk.now!.run === undefined) this.talk.now!.aimed = true;
      else this.setTo(id, null);
    }
  }

  /** The server moved these messages (id -> thread): what this page holds follows. */
  #regroup(moved: Record<string, number>) {
    for (const m of [...Object.values(this.messages).flat(), ...(this.onlyList ?? [])]) m.thread = moved[m.id] ?? m.thread;
    for (const b of this.bots) { const to = moved[this.toOf(b.id) ?? ""]; if (to) this.setTo(b.id, to); } // its first message joined another
    if (typeof this.only === "number") {
      if (moved[this.only]) this.showThread(moved[this.only]);
      else this.refresh(this.fetchOnly);
    }
    this.refresh(this.fetchThreads);
    if (this.view === "bridge") { this.refresh(this.fetchDay); this.refresh(this.fetchBoard); this.refresh(this.fetchPending); }
  }
  /** Moves the turn of a message of the open chat, or its whole thread, to another thread (null: a new one). */
  async moveTurn(id: number, thread: number | null, all = false) {
    const from = this.messages[this.activeId ?? ""]?.find((m) => m.id === id)?.thread;
    let r: Awaited<ReturnType<typeof api.moveTurn>>;
    try { r = await api.moveTurn(id, thread, all); } catch (err) { return void this.toast(`Couldn't move it: ${message(err)}`); }
    if (r.thread === from) return void this.toast("It is there already.");
    const closed = r.closed ? ` ${r.closed === 1 ? "A question" : `${r.closed} questions`} there closed: you wrote after it.` : "";
    const back = r.undo;
    this.toast((thread === null ? "Now a thread of its own." : `Moved to “${this.threadTitle(r.thread)}”.`) + closed, back && { label: "Undo", run: () => void this.moveTurn(id, back.thread) });
  }

  toOf = (id: string | null) => { const v = id ? this.to[id] : null; return v === undefined ? Number(ls.get(`to:${id}`)) || null : v; };
  setTo(id: string, thread: number | null) {
    if (this.toOf(id) === thread) return;
    this.to[id] = thread;
    ls.set(`to:${id}`, thread === null ? null : `${thread}`);
    // The old error is about another message; but one that may have arrived still goes again only by Send again, where it went.
    if (this.sending[id]?.state !== "busy" && this.sending[id]?.state !== "unsure") delete this.sending[id];
  }
  /** The question that words written to a Bot can answer: its newest one, never an approval or a handoff. */
  questionOf = (b: Bot) => b.pending.filter((c) => !c.approval && !c.handoff && c.thread != null).at(-1);
  /** The first words, or the first file, of an empty draft answer the question open now: one that comes later doesn't take them. True: they do. */
  toQuestion(id: string) {
    const b = this.bot(id), thread = b && this.toOf(id) === null && !this.draftOf(id).trim() ? this.questionOf(b)?.thread : null;
    if (thread != null) this.setTo(id, thread);
    return thread != null;
  }
  /** The project of the new thread being written to a Bot, kept with its draft; null for none, or one archived meanwhile. */
  toProjectOf = (id: string | null) => { const v = id ? this.toProject[id] ?? ls.get(`in:${id}`) : null; return this.openProjects.some((p) => p.id === v) ? v : null; };
  setToProject(id: string, project: string | null) {
    this.toProject[id] = project ?? "";
    ls.set(`in:${id}`, project);
    if (this.sending[id]?.state !== "busy" && this.sending[id]?.state !== "unsure") delete this.sending[id]; // as in setTo
  }
  /** The user chose where the open chat's draft goes. Another thread than the one shown alone: everything shows again. */
  aim(thread: number | null) {
    if (!this.activeId || this.sending[this.activeId]?.state === "busy") return;
    if (this.only !== null && this.only !== thread) this.showThread(null);
    this.setTo(this.activeId, thread);
  }

  /** The open Bot's composer text. */
  get input() { return this.draftOf(this.activeId); }
  set input(v: string) { if (this.activeId) this.setDraft(this.activeId, v); }

  /** The Bot whose Enter key is down in this tab: another tab's draft doesn't replace its text meanwhile. */
  enterHeld: string | null = null;
  /** Another tab wrote a draft: follow it, unless this tab is sending that Bot's text or its Enter is down. */
  followDraft = (e: StorageEvent) => {
    const to = e.key?.startsWith("to:") ? e.key.slice(3) : null; // its thread comes with it
    if (to && this.sending[to]?.state !== "busy" && this.enterHeld !== to) this.setTo(to, Number(e.newValue) || null);
    const into = e.key?.startsWith("in:") ? e.key.slice(3) : null; // and its project
    if (into && this.sending[into]?.state !== "busy" && this.enterHeld !== into) this.setToProject(into, e.newValue);
    const id = e.key?.startsWith("draft:") ? e.key.slice(6) : null;
    if (id && this.sending[id]?.state !== "busy" && this.enterHeld !== id) { this.inputs[id] = e.newValue ?? ""; this.#settle(id); }
  };

  // ---- Speaking instead of typing: the words go in the draft it began in, wherever you are by then, and only you send them ----
  voice = $state(false); // the server can write down what you say
  tts = $state(false); // it has voices to choose from
  talk = new Talk({
    put: (t, words) => {
      const { text: old, atts } = splitDraft((t.run === undefined ? this.draftOf(t.bot) : this.noteDrafts[t.run]?.text) ?? ""); // the words go after the words, not after a file's path
      const text = joinDraft(`${old}${!old || /\s$/.test(old) ? "" : " "}${words}`, atts);
      if (!this.bot(t.bot)) return "";
      if (t.run === undefined) this.setDraft(t.bot, text);
      else { this.openNote(t.run, t.bot, true); this.noteDrafts[t.run].text = text; this.noteEdited(t.run); }
      return text;
    },
    drop: (t) => { if (t.aimed && !this.draftOf(t.bot).trim() && !(this.only !== null && this.activeId === t.bot)) this.setTo(t.bot, null); },
    away: (t) => {
      const name = this.bot(t.bot)?.name;
      if (!name) return;
      const failed = t.phase === "failed", open = { label: "Open", run: () => move("view", () => this.openChat(t.bot)) };
      this.toast(failed ? `What you said to ${name} isn't written down. ${t.error}` : `What you said goes in your ${t.run === undefined ? "draft" : "note"} to ${name}, not sent.`, open, "voice");
    },
    runs: (run) => this.runs(run),
  });
  /** Starts listening, unless something said elsewhere would be lost. True: it did. */
  speak(t: Target) {
    const other = this.talk.busy && this.bot(this.talk.now!.bot);
    if (other) { this.toast(`First finish what you were saying to ${other.name}.`, { label: "Open", run: () => move("view", () => this.openChat(other.id)) }, "voice"); return false; }
    void this.talk.start(t);
    return true;
  }
  /** Words are on their way into this text, or just came: nobody has read them. */
  #unread = (t: Target) => this.talk.active(keyOf(t)) || this.talk.hold.on;

  /** Uploaded files are references in the Bot's own draft, or in the note to `run`, including across view changes. */
  async attachFiles(id: string, files: File[], run?: number) {
    if (!this.bot(id) || !files.length) return;
    if (this.uploading[id] || (run === undefined ? ["busy", "unsure"].includes(this.sending[id]?.state ?? "") : this.noteDrafts[run]?.busy)) return this.toast("Finish the current upload or send before adding files.");
    this.uploading[id] = true;
    try {
      for (const file of files) {
        if (file.size > 10 * 1024 * 1024) { this.toast(`${file.name}: maximum file size is 10 MB.`); continue; }
        try {
          const saved = await api.uploadAttachment(id, file);
          if (!this.bot(id)) return;
          const draft = run === undefined ? this.draftOf(id) : this.noteDrafts[run]?.text ?? "";
          const text = joinDraft(draft, [`Attachment: ${file.name.replace(/[\r\n]/g, " ")}\nFile path: ${saved.path}\n`]);
          if (run === undefined) this.setDraft(id, text);
          else { this.openNote(run, id, true); this.noteDrafts[run].text = text; this.noteEdited(run); }
        } catch (e) { this.toast(message(e)); }
      }
    } finally { delete this.uploading[id]; }
  }

  /** Sends `text`, the Bot's draft as it was at the user's gesture; if the draft has changed since, nothing goes.
   *  True when the server took it; then only that text leaves the draft. Never sends twice at once. */
  async send(id = this.activeId, text = this.draftOf(id).trim(), again = false) {
    if (!id || !this.bot(id) || !text || this.draftOf(id).trim() !== text || this.sending[id]?.state === "busy" || this.uploading[id]) return false;
    if (this.#unread({ bot: id })) return false;
    this.#recall(id); // another tab may have it on its way
    if (this.sending[id]?.state === "unsure" && this.sending[id]!.text === text && !again) return false; // it may have arrived: only Send again repeats it
    this.inputs[id] ??= this.draftOf(id); // a draft from before a reload is only in storage: without this, the field would keep it once sent
    const prev = this.sending[id]?.text === text ? this.sending[id] : undefined;
    if (prev?.state === "unsure" && Date.now() - (prev.at ?? 0) > RESEND_MS) {
      this.sending[id] = { ...prev, error: "Not sure it was sent, and too long ago to send it again safely: check the chat. If it isn't there, clear the field and write it again." };
      return false;
    }
    const thread = again && prev ? prev.thread : this.toOf(id) ?? undefined;
    const project = again && prev ? prev.project : thread === undefined ? this.toProjectOf(id) ?? undefined : undefined;
    const long = [...text].length > MAX_TEXT;
    if (long && new TextEncoder().encode(text).length > MAX_FILE) {
      this.sending[id] = { text, state: "toolong", error: `Too large to send, even as a file: the limit is 10 MB. Shorten it or send it in parts.` };
      return false;
    }
    // The same text again, after it failed or may have arrived, keeps its id: botd won't post it twice.
    const clientId = (prev?.thread === thread && prev?.project === project && prev?.clientId) || newClientId();
    const at = (prev?.clientId === clientId && prev.at) || Date.now();
    let { path, name } = prev ?? ({} as Sending);
    const by = newClientId(), maybe = prev?.state === "unsure"; // an earlier try may have arrived
    const keep = (over: boolean) => this.#keep(id, { text, state: "busy", error: "", by, clientId, thread, project, path, name, at }, over);
    // Before anything is awaited, so another tab on this draft takes the same id.
    if (!keep(true)) {
      this.sending[id] = { text, state: maybe ? "unsure" : "failed", error: `Not sent${maybe ? " again" : ""}: this browser's storage is full, and the message could go twice. Clear another long draft, then try again. Your message is still here.`, clientId, thread, project, path, name, at };
      return false;
    }
    this.sending[id] = { text, state: "busy", error: "", clientId, thread, project, path, name, at };
    let body = text.startsWith("//") ? text.slice(1) : text; // "//x" sends "/x" as written
    const parts = splitDraft(text); // a long text goes as a file without the lines of the files already attached
    if (long) {
      try {
        if (!path) {
          const d = new Date();
          name = `pasted-text-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.txt`;
          path = (await api.uploadAttachment(id, new File([parts.text], name, { type: "text/plain" }))).path;
        }
      } catch (err) {
        this.sending[id] = { text, state: maybe ? "unsure" : "failed", error: `Couldn't upload the text as a file: ${message(err)}. ${maybe ? "The first try may have arrived: check the chat. " : ""}Your message is still here.`, clientId, thread, project, at };
        if (!maybe) this.#forget(id, text, by);
        return false;
      }
      this.sending[id] = { ...this.sending[id]!, path, name };
      keep(false); // with its file, for Send again
      body = `Attachment: ${name}\nFile path: ${path}\nThis long text (over ${MAX_TEXT.toLocaleString("en")} characters) was sent as a text file. Start:\n${[...parts.text].slice(0, 300).join("")}`;
      body = joinDraft(body, parts.atts);
    }
    try {
      // botd confirms with the queued message (202); anything else, e.g. a proxy's 200 login page, isn't a confirmation.
      const m = (await api.sendMessage(id, body, undefined, clientId, thread, project)) as Partial<Message> | null; // "//x" sends "/x" as written
      if (typeof m?.id !== "number" || m.botId !== id) throw new Error("no confirmation");
      this.#asked(id, m.at ?? Date.now());
    } catch (err) {
      const s = status(err), refused = !!s && s < 500;
      // botd has this id with other words, file or thread: most likely another tab's try, but only the user can tell.
      const taken = s === 409 && /clientId/.test(message(err));
      // Refused now, but the first try may have arrived: still unsure.
      this.sending[id] = taken
        ? { text, state: "unsure", error: "Not sent: a try of this message is already in the chat, maybe from another tab. Check it: if your text isn't there, clear the field and write it again.", clientId, thread, project, path, name, at }
        : refused && maybe
        ? { text, state: "unsure", error: `Couldn't send it again: ${message(err)}. The first try may have arrived: check the chat. Your message is still here.`, clientId, thread, project, path, name, at }
        : refused
        ? { text, state: "failed", error: `Couldn't send: ${message(err)}. Your message is still here.`, clientId, thread, project, path, name, at }
        : { text, state: "unsure", error: UNSURE, clientId, thread, project, path, name, at };
      if (this.sending[id]!.state === "failed") this.#forget(id, text, by); // it never arrived
      return false;
    }
    delete this.sending[id];
    if (long) this.toast(`Text over ${MAX_TEXT.toLocaleString("en")} characters sent as a text file`);
    // Memory and storage apart: another tab may have written a new draft for this Bot meanwhile.
    if (this.inputs[id]?.trim() === text) delete this.inputs[id]; // then the field shows what storage holds
    if (ls.get(`draft:${id}`)?.trim() === text) ls.set(`draft:${id}`, null);
    // After the draft: closed in between, it must not come back as a new one.
    if (ls.get(`draft:${id}`) === null) this.#drop(id); else this.#forget(id, text, clientId);
    // With everything shown the next message opens a new thread again; a thread shown alone keeps its own.
    const alone = id === this.activeId && this.only !== null;
    if (!alone && (again || this.toOf(id) === (thread ?? null))) this.setTo(id, null);
    if (this.toProject[id] || ls.get(`in:${id}`)) this.setToProject(id, null); // the next new thread starts in no project
    if (alone && this.only === "routines" && thread === undefined) this.showThread(null); // or your own message would be out of sight
    return true;
  }
  /** Why the page can't reload for an update yet, "" when it can. Only what can still be sent again or changed from the page counts, or it would wait forever. */
  get updateWait(): string {
    const said = this.talk.busy && this.bot(this.talk.now!.bot);
    if (said) return `Update waits: what you said to ${said.name} isn't written down yet`;
    for (const b of this.bots) {
      const s = this.sending[b.id], notes = Object.entries(this.noteDrafts).filter(([, d]) => d.bot === b.id);
      if (s?.state === "busy" || notes.some(([, d]) => d.busy)) return `Update waits: sending to ${b.name}`;
      if (s?.state === "unsure" && s.text === this.draftOf(b.id).trim()) return `Update waits: check ${b.name}'s chat`;
      if (notes.some(([run, d]) => d.unsure && (d.open || this.runs(+run)))) return `Update waits: check your note to ${b.name}`;
    }
    for (const p of this.openProjects) {
      const f = this.flows[p.id];
      if (f?.busy) return `Update waits: starting ${p.name}'s workflow`;
      if (f?.unsure && !f.edited) return `Update waits: check ${p.name}'s workflow`;
    }
    return "";
  }
  /** Retry, or Send again: only the text that didn't go, of that Bot. */
  resend(id: string) {
    const s = this.sending[id];
    return s && (s.state === "failed" || s.state === "unsure") && this.draftOf(id).trim() === s.text ? this.send(id, s.text, true) : Promise.resolve(false);
  }

  /** Picks option `k` of a card, from the chat or on the Bridge. Not sent: the card stays open. */
  async answer(botId: string, messageId: number, k: number) {
    const m = this.messages[botId]?.find((x) => x.id === messageId);
    const card = m?.question ?? this.bot(botId)?.pending.find((c) => c.id === messageId);
    if (!card || m?.question?.picked != null || this.answering[messageId] != null) return false;
    this.answering[messageId] = k;
    if (m?.question) m.question.picked = k;
    try {
      const sent = (await api.sendMessage(botId, card.options[k], { messageId, option: k, ...(card.work && k === 0 ? { workDays: WORK_DAYS } : {}) })) as Partial<Message> | null; // askApprove said it
      this.#asked(botId, sent?.at ?? Date.now());
      return true;
    } catch (err) {
      delete this.answering[messageId];
      if (m?.question && m.question.picked === k) m.question.picked = null;
      this.toast(status(err) === 409 ? message(err) : `Couldn't send: ${message(err)}`);
      if (status(err) === 409) this.load(); // decided elsewhere: show what it got
      return false;
    }
  }

  /** The secret a card asks for: App.svelte opens the field and clears this. Saving it answers the card, on the server. */
  wantSecret = $state<{ name: string; bot: string } | null>(null);

  /** Drops a question or handoff that is no longer needed: the Bot isn't started for it. */
  async dismissCard(botId: string, messageId: number) {
    try { await api.sendMessage(botId, "", { messageId, dismiss: true }); return true; }
    catch (err) {
      this.toast(status(err) === 409 ? message(err) : `Couldn't dismiss: ${message(err)}`);
      if (status(err) === 409) this.load();
      return false;
    }
  }

  /** Takes back an approval for a whole request; the card changes with the live update. */
  async withdraw(messageId: number) {
    try { await api.withdraw(messageId); return true; }
    catch (err) {
      this.toast(status(err) === 409 ? message(err) : `Couldn't withdraw: ${message(err)}`);
      if (status(err) === 409) this.load();
      return false;
    }
  }

  /** Fills an empty composer, e.g. from a suggestion. Never over a draft or a message on its way: false then. */
  prefill(text: string) {
    const id = this.activeId;
    if (!id || this.input.trim() || this.sending[id]?.state === "busy") return false;
    this.input = text;
    if (this.phone && this.panel) this.closePanel(); // the composer is behind it
    return true;
  }

  /** Puts a quote of `text` above what is written; the text stays, and goes to the quoted thread. False while a message is on its way. */
  addQuote(text: string, thread: number | null = null) {
    const id = this.activeId;
    if (!id || this.sending[id]?.state === "busy") return false;
    if (thread !== null) this.aim(thread);
    const now = splitDraft(this.input);
    this.input = joinDraft(`${quote(plainText(text))}\n\n${now.text}`, now.atts);
    if (this.phone && this.panel) this.closePanel();
    return true;
  }
  /** Sends `text` again in its thread, from an empty composer only: a draft is never replaced. */
  async retryText(id: string, text: string, thread: number | null = null) {
    if (this.sending[id]?.state === "busy") return false;
    if (this.draftOf(id).trim() && this.draftOf(id).trim() !== text) { this.toast("Send or clear what you are writing first."); return false; }
    this.setDraft(id, text);
    this.setTo(id, thread);
    return this.send(id, text);
  }

  // ---- Notes to a run while it works ----
  wantNotes(bot: string) { if (!this.notes[bot] && !this.#noteBots.has(bot)) this.loadNotes(bot); }
  loadNotes(bot: string) { this.#noteBots.add(bot); this.refresh(this.fetchNotes); }
  fetchNotes = async () => {
    const ids = [...this.#noteBots];
    this.#noteBots.clear();
    const lists = await Promise.all(ids.map((id) => api.getNotes(id).catch((err) => { if (status(err)) return []; ids.forEach((x) => this.#noteBots.add(x)); throw err; }))); // an older server has none
    ids.forEach((id, i) => (this.notes[id] = lists[i]));
  };
  /** Shows or closes the form. The same draft either way: one on its way gets its answer. */
  openNote(run: number, bot: string, open: boolean) {
    const d = this.noteDrafts[run];
    if (d) d.open = open; else this.noteDrafts[run] = { bot, text: "", open };
  }
  /** The text changed: another note, so another id, and the old error no longer counts. */
  noteEdited(run: number) { const d = this.noteDrafts[run]; if (d) { delete d.clientId; delete d.unsure; if (!d.late) delete d.error; } }
  /** True when the server has it. Else the text stays, and says why; after no answer the next try can't make a second note. */
  async sendNote(run: number, bot: string, mode: NoteMode) {
    const d = this.noteDrafts[run];
    if (!d || d.busy || this.uploading[bot] || !d.text.trim() || this.#unread({ bot, run })) return false;
    d.busy = true;
    delete d.error;
    d.clientId ??= newClientId();
    try {
      const note = await api.addNote(run, d.text.trim(), mode, d.clientId);
      this.#asked(bot, note?.at ?? Date.now());
      delete this.noteDrafts[run];
      this.loadNotes(bot);
      return true;
    } catch (err) {
      d.busy = false;
      const s = status(err);
      if (!s || s >= 500) d.unsure = true; else if (s === 409) delete d.unsure; // refused otherwise: an earlier try may still have arrived
      if (status(err) !== 409) d.error = status(err) ? `Couldn't send: ${message(err)}.` : "No answer from the server. Try again: it arrives only once.";
      else if (mode === "live" && this.runs(run)) d.choose = true; // it only waits for something it left running
      else d.late = true;
      return false;
    }
  }
  /** Did this run step aside in the Bot's chat, and goes on (ADR 0032)? */
  aside = (b: Bot, run: number) => !!b.aside?.some((x) => x.run === run);
  /** What you were writing to runs of a Bot that ended meanwhile; `jobs`: those still at work. */
  unsentNotes = (bot: Bot, jobs: Job[]) => Object.entries(this.noteDrafts).filter(([run, d]) => d.bot === bot.id && d.open && d.text.trim() && !jobs.some((j) => (j.run ?? bot.run) === +run)).map(([run]) => +run);
  /** Is this run still at work, as far as this page knows? */
  runs = (run: number) => this.bots.some((b) => b.run === run || this.aside(b, run)) || this.taskStatus[run] === "running";
  /** Its text goes to the Bot's chat, to be sent as any message. What is already written there stays. */
  noteToMessage(bot: string, text: string, thread: number | null, run?: number) {
    if (this.sending[bot]?.state === "busy" || (run !== undefined && this.noteDrafts[run]?.busy)) return;
    const old = this.draftOf(bot).trim();
    const a = splitDraft(old), b = splitDraft(text);
    this.setDraft(bot, old ? joinDraft([a.text.trim(), b.text.trim()].filter(Boolean).join("\n\n"), [...a.atts, ...b.atts]) : text);
    if (!old) this.setTo(bot, thread);
    if (run !== undefined) delete this.noteDrafts[run];
    move("view", () => this.openChat(bot));
  }

  /** A job handed on to a Bot, under what is already written to it; you send it. Always a request of its own, in the job's project:
   *  neither an approval given for a whole request (ADR 0025) nor a question's thread may take it. */
  handOn(bot: string, text: string, project: string | null) {
    const now = splitDraft(this.draftOf(bot)), old = now.text.trim();
    if (bot === this.activeId) this.#setOnly(null); // a thread shown alone takes what you write
    this.setDraft(bot, joinDraft(`${old ? `${old}\n\n` : ""}${text}\n\n`, now.atts));
    this.setTo(bot, null);
    this.setToProject(bot, project);
  }

  stopChat = () => api.stopBot(this.activeId!).catch(() => {});

  /** What changed comes as an update. False on failure: the control goes back to what is true. */
  async patchBot(body: BotPatch, id = this.activeId!) {
    try { await api.patchBot(id, body); return true; } catch (err) { this.toast(message(err)); return false; }
  }

  /** A Bot's daily budget in USD, or null to clear it. Throws the server's message; the Bot comes back updated. */
  async setBudget(id: string, usd: number | null) {
    this.upsertBot(await api.putBudget(id, usd));
  }

  async createBot(b: { name: string; color: string; shape: string; harness: string; job?: string }) {
    const { id } = await api.createBot(b); // throws: the dialog shows why
    if (this.bot(id)) return this.openChat(id);
    this.#toOpen = id; // its update isn't here yet
    this.load();
  }

  async deleteBot(id: string) {
    try { await api.deleteBot(id); this.closePanel(); } catch (err) { this.toast(message(err)); }
  }

  /** With a `slot`, it takes the place of the one there: a run of small changes doesn't pile up over the page. */
  toast(text: string, action?: ToastAction, slot?: string) {
    if (slot) this.toasts = this.toasts.filter((t) => t.slot !== slot);
    this.toasts.push({ id: ++this.#toastId, text, action, slot });
    return this.#toastId;
  }
  openSettings(section = "general") { this.settingsSection = section; this.settingsList = false; this.settingsOpen = true; }

  /** Says once per new origin/main tip that an update is there. The server fetches at most once an hour. */
  async checkUpdate() {
    const u = (await api.getVersion().catch(() => null))?.update;
    if (!u?.available || !u.tip || ls.get("updateSeen") === u.tip) return;
    ls.set("updateSeen", u.tip);
    this.toast(`Update available: ${u.count} new commit${u.count === 1 ? "" : "s"}.`, { label: "View", run: () => this.openSettings("updates") });
  }
  dismiss(id: number) { this.toasts = this.toasts.filter((t) => t.id !== id); }

  // =================== Bot panel ===================

  showDetails() {
    const id = this.activeId;
    if (this.panel === "screen") this.hideScreen(); // one right-hand panel at a time
    this.hidePage();
    this.panel = "details";
    Object.assign(this.details, { bot: id, routines: null, usage: null });
    this.tasks = null;
    this.loadTasks();
    this.loadRoutines();
    this.loadUsage();
  }
  hideDetails() {
    if (this.panel === "details") this.panel = null;
    this.details.bot = null;
  }
  openDetails() { this.showDetails(); this.goTo(2, "details"); }
  closePanel = () => this.#closeOr(() => {
    if (this.panel === "screen") this.hideScreen();
    else if (this.panel === "page") this.hidePage();
    else this.hideDetails();
    if (this.pane === "panel") this.pane = "main";
  });
  toggleDetails() { if (this.panel === "details") this.closePanel(); else this.openDetails(); }

  // =================== A Bot's page, beside the chat ===================

  showPage(page: NonNullable<Store["pageOpen"]>) {
    if (this.panel === "details") this.hideDetails();
    if (this.panel === "screen") this.hideScreen();
    if (this.pageOpen?.id !== page.id || this.pageOpen.chat !== page.chat) this.pageAsked = null;
    this.panel = "page";
    this.pageOpen = page;
  }
  hidePage() {
    if (this.panel === "page") this.panel = null;
    this.pageOpen = this.pageAsked = null;
  }
  openPage(id: number, name: string) { this.showPage({ id, name, chat: this.activeId! }); this.goTo(2, "page"); }
  /** The page goes in the draft to a Bot, with `words` if any; you send it. False while a message is on its way, or may be. */
  askPage(bot: string, page: { id: number; name: string }, words = "") {
    if (!this.bot(bot)) return false;
    if (["busy", "unsure"].includes(this.sending[bot]?.state ?? "")) { this.toast("Finish sending your message first."); return false; }
    this.setDraft(bot, aboutPage(this.draftOf(bot), page, words));
    if (this.pageOpen) this.pageOpen.chat = bot; // the one asked is the one it follows; not a new object, which would show the newest version
    this.toWrite = true;
    return true;
  }
  /** The text field takes the focus as soon as the chat is in sight. */
  toWrite = $state(false);
  #asked(bot: string, at: number) { if (this.pageOpen?.chat === bot) this.pageAsked = at; }

  setTab(tab: string) { this.details.tab = tab; }
  setAll(all: boolean) {
    if (all === this.details.all) return;
    this.details.all = all;
    this.tasks = null; // the two lists never mix
    this.loadTasks();
  }

  /** Today's tokens, read when the panel opens. Nothing on a failed read: it is only a hint. */
  async loadUsage() {
    const id = this.details.bot;
    if (!id) return;
    const rows = await api.getUsage(new Date().setHours(0, 0, 0, 0), id).catch(() => null);
    if (!rows || this.details.bot !== id) return;
    this.details.usage = { ...rows.reduce((s, u) => ({ tokens: s.tokens + u.input + u.output, runs: s.runs + u.runs }), { tokens: 0, runs: 0 }), cost: sumCost(rows.map((u) => u.costUsd)) };
  }

  setRoutines(list: Routine[], confirmed: string[] = []) {
    this.details.routines = list;
    for (const r of list) if (this.switching[r.id]?.to === r.enabled) delete this.switching[r.id];
    for (const id of confirmed) delete this.switching[id];
    if (!Object.values(this.switching).some((s) => s.answered)) this.routinesFailed = false;
  }
  fetchRoutines = async () => {
    const id = this.details.bot;
    if (!id) return; // closed while this waited its turn
    const answered = Object.keys(this.switching).filter((r) => this.switching[r].answered); // this read comes after them
    const list = await api.getRoutines(id);
    if (this.details.bot === id) this.setRoutines(list, answered);
  };
  async loadRoutines() {
    this.routinesFailed = false;
    try { await this.read(this.fetchRoutines); } catch { this.routinesFailed = !this.details.routines || Object.values(this.switching).some((s) => s.answered); }
  }
  async switchRoutine(id: string) {
    if (this.switching[id]) return;
    const to = !this.details.routines!.find((r) => r.id === id)!.enabled;
    this.switching[id] = { to };
    try { await api.patchRoutine(id, { enabled: to }); } catch (err) { this.toast(message(err)); }
    if (!this.switching[id]) return; // an update confirmed it
    this.switching[id].answered = true;
    if (this.panel === "details") this.loadRoutines(); // never repeats the write
  }
  starting = $state<Record<string, boolean>>({}); // skipped runs being started
  /** "Run now" on a skipped run. The server starts it once, however many times this is asked. */
  async runSkipped(id: string) {
    if (this.starting[id]) return;
    this.starting[id] = true;
    try { await api.runSkipped(id); } catch (err) { this.toast(message(err)); }
    if (this.panel === "details") await this.loadRoutines();
    delete this.starting[id];
  }

  fetchTasks = async () => {
    const id = this.details.bot;
    if (!id) return; // closed while this waited its turn
    const all = this.allTasks();
    const list = await api.getTasks(all ? null : id);
    if (this.details.bot !== id || this.allTasks() !== all) return; // another read follows
    this.tasks = Object.fromEntries(list.map((t) => [t.id, t]));
    for (const t of list) this.#nowIs(t);
    this.tasksFailed = false;
  };
  async loadTasks() {
    this.tasksFailed = false;
    try { await this.read(this.fetchTasks); } catch { this.tasksFailed = !this.tasks; }
  }

  async loadTaskMessages(id: number) {
    this.taskMessages[id] = "loading";
    try { this.taskMessages[id] = await api.getTaskMessages(id); } catch { this.taskMessages[id] = "failed"; }
  }
  async loadResult(id: number) {
    this.results[id] = "loading";
    try { this.results[id] = await api.getTask(id); } catch { this.results[id] = "failed"; }
  }

  /** A new task from a finished one, with `text` changed or as it was. Returns its id: who asked opens it, if still there. Throws the message. */
  async retryTask(id: number, text?: string) {
    const { id: n } = await api.retryTask(id, text);
    this.toast(`Task #${n} started.`);
    return n;
  }

  /** Takes failed jobs out of the Office; elsewhere they stay. Back once they are gone from here too. Throws the message. */
  async dismissFailed(l: Job[]) {
    await api.dismissFailed(l.map((j) => ({ bot: j.bot, run: j.run! })));
    for (const b of this.bots) if (l.some((j) => j.bot === b.id && j.run === b.failed?.run)) { b.failed = undefined; if (b.attention === "err") b.attention = undefined; }
    this.refresh(this.fetchBoard); this.refresh(this.fetchDay); // with the live update's own, one read
    await this.#reads;
  }

  /** key: a task id, or "chat-" and the Bot's id. */
  async stopRun(key: string) {
    if (this.stops[key] === true) return;
    this.stops[key] = true;
    try { await (key.startsWith("chat-") ? api.stopBot(key.slice(5)) : api.cancelTask(+key)); }
    catch (err) { if (this.stops[key]) this.stops[key] = message(err); } // unless that run is already over
  }

  // =================== Tasks ===================

  /** A task's status, from an update or a read: whichever comes first, the Office hears of the change once. True: it changed. */
  #nowIs({ id, status }: Moved) {
    if (this.taskStatus[id] === status) return false;
    this.taskStatus[id] = status;
    if (this.view === "office") this.moved.push({ id, status });
    return true;
  }
  fetchBoard = async () => {
    const list = await api.getTasks(null, Date.now() - 24 * 3_600_000);
    this.board = list;
    for (const t of list) {
      this.#nowIs(t);
      if (t.does && this.doing[t.id]?.since !== t.doesSince) this.doing[t.id] = heard(undefined, { does: t.does, since: t.doesSince ?? 0 }, 0);
    }
    this.boardFailed = false;
  };
  async loadBoard() {
    this.boardFailed = false;
    try { await this.read(this.fetchBoard); } catch { this.boardFailed = !this.board; }
  }

  // =================== Bridge ===================

  fetchDay = async () => {
    const since = Date.now() - 24 * 3_600_000;
    const [day, threads] = await Promise.all([api.getDay(since), api.getThreads(null, since).catch(() => null)]); // without the threads only their titles are missing
    this.day = day;
    this.dayFailed = false;
    if (!threads) return;
    this.threadColors = colors(this.threadColors, threads.map((t) => t.id));
    this.requests = Object.fromEntries(threads.map((t) => [t.id, t]));
  };
  async loadDay() {
    this.dayFailed = false;
    try { await this.read(this.fetchDay); } catch { this.dayFailed = !this.day; }
  }
  /** Never fails: the rest of the Bridge does without. */
  fetchPending = async () => {
    try {
      const r = await api.getPending();
      if (!Array.isArray(r?.items)) throw new Error("The pending list couldn't be read"); // e.g. a proxy's page
      this.pending = { items: r.items, grants: r.grants ?? [] };
      this.pendingFailed = false;
    } catch { this.pendingFailed = true; }
  };
  loadPending = () => this.read(this.fetchPending);
  /** The views made of the day: the chat runs and the cards. */
  showsDay = () => this.view === "bridge" || this.view === "office";
  showsNight = () => this.showsDay() || (this.settingsOpen && this.settingsSection === "night");
  /** Never fails: what was read stays. Without a password the server has no night work. */
  fetchNight = async () => {
    if (!this.password) return;
    try {
      const n = await api.getNight();
      if (!n?.now) throw new Error("It couldn't be read"); // e.g. a proxy's page
      this.night = n;
      this.nightFailed = "";
    } catch (err) { this.nightFailed = message(err); }
  };
  loadNight = () => this.read(this.fetchNight);
  /** Ends "Stop everything"; routines stay paused. */
  unhalt = async () => {
    try { await api.putSettings({ halted: false }); this.halted = false; }
    catch (err) { this.toast(`Couldn't resume: ${message(err)}`); }
  };
  fetchOffice = async () => { this.#setOffice(await api.getState()); };
  #setOffice({ halted, office, staff, feeder, livePages, company }: { halted?: boolean; office?: boolean; company?: { name: string; symbol: string } | null; livePages?: boolean; staff?: number; feeder?: { at: number | null } | null }) {
    this.halted = !!halted;
    const on = (this.office = !!office);
    this.staff = staff ?? 0;
    this.livePages = !!livePages;
    this.feeder = feeder ?? null;
    this.company = { name: company?.name || COMPANY.name, symbol: company?.symbol ?? COMPANY.symbol };
    if (!on && this.view === "office") this.go("bridge"); // turned off elsewhere while it was on show
  }
  /** When this browser last had SuperBot on show, if it was half an hour ago or more: "While you were away" starts there. */
  awayFrom = $state<number | null>(null);
  /** The absence whose card the Office has already shown: each has one. */
  awayTold = $state<number | null>(null);
  /** It couldn't be read: turning the choice off and on tries again. */
  awayLost = false;
  #cameBack() { const t = Number(ls.get("seen")); if (t && Date.now() - t >= 1_800_000) this.awayFrom = t; }
  /** Never fails: without them the calendar says so. */
  fetchPlans = async () => {
    const n = ++this.#plansRead, ids = this.bots.map((b) => b.id), lists = await Promise.all(ids.map(api.getRoutines)).catch(() => null);
    if (n === this.#plansRead) this.plans = ids.length && lists?.every(Array.isArray) ? Object.fromEntries(ids.map((id, i) => [id, lists[i]])) : null;
  };
  #plansRead = 0;
  /** What the Office needs when it opens; after that the updates keep it. */
  async loadOffice() { this.moved = []; void this.fetchPlans(); void this.loadPending(); await Promise.all([this.loadBoard(), this.loadDay(), this.loadNight()]); }
  /** Stops the job that runs and leaves night work off. */
  async stopNight() {
    try { await api.putSettings({ night_mode: 0 }); } catch (err) { this.toast(`Couldn't stop night work: ${message(err)}`); return false; }
    this.settingsRev++;
    await this.loadNight();
    this.toast("Night work is off.");
    return true;
  }
  /** Changes one item, if it still is as `p`; the list is read again whatever happened. null: it didn't go. */
  async actPending(p: PendingItem, act: PendingAct) {
    let done: PendingItem | null = null;
    try { done = await api.actPending(p, act); }
    catch (err) { this.toast(status(err) === 409 ? "It was already changed elsewhere." : `Couldn't change it: ${message(err)}`, undefined, "pending"); }
    await this.loadPending();
    return done;
  }
  /** The chat a request was written in, with that thread alone. */
  openThread(id: number) {
    const t = this.requests[id];
    if (!t) return;
    this.openChat(t.botId);
    this.showThread(id);
  }

  // =================== Screen ===================
  // The Bot's own desktop, streamed by voxl. Opening it also keeps it running while you watch.

  async loadScreen() {
    const id = this.activeId;
    if (!id) return;
    try {
      const { url } = await api.getScreen(id);
      if (id !== this.activeId || this.panel !== "screen") return;
      this.screen.url = url;
      this.screen.error = null;
    } catch (err) {
      this.screen.url = null;
      this.screen.error = message(err);
    }
  }
  showScreen() {
    if (this.panel === "details") this.hideDetails();
    this.hidePage();
    this.panel = "screen";
    this.loadScreen();
    clearInterval(this.#screenTimer);
    this.#screenTimer = setInterval(() => this.loadScreen(), 60000);
  }
  hideScreen() {
    if (this.panel === "screen") this.panel = null;
    clearInterval(this.#screenTimer);
    this.screen.url = null;
  }
  openScreen() { this.showScreen(); this.goTo(2, "screen"); }
  toggleScreen() { if (this.panel === "screen") this.closePanel(); else this.openScreen(); }

  // =================== Preferences ===================
  // Kept in this browser: theme (Auto follows the system) and the Bots' animations.

  applyPrefs = () => {
    try { this.favorites = JSON.parse(ls.get("favorites") ?? "[]").filter((id: unknown) => typeof id === "string"); } catch { this.favorites = []; }
    try {
      this.pins = JSON.parse(ls.get("messagePins") ?? "[]").filter((p: { bot: string; id: number }) =>
        typeof p?.bot === "string" && Number.isSafeInteger(p.id));
    } catch { this.pins = []; }
    try { this.later = JSON.parse(ls.get("later") ?? "[]").filter(Number.isSafeInteger); } catch { this.later = []; }
    this.scheme = (ls.get("color-scheme") as Scheme | null) ?? "light dark";
    this.motion = ls.get("motion") !== "off";
    applyScheme(this.scheme); // index.html
    void followTheme(this.scheme);
    document.documentElement.toggleAttribute("data-motion-off", !this.motion);
  };
  setScheme(v: Scheme) { ls.set("color-scheme", v === "light dark" ? null : v); this.applyPrefs(); }
  setMotion(on: boolean) { ls.set("motion", on ? null : "off"); this.applyPrefs(); }

  // =================== Start (browser) ===================

  /** Is this browser still logged in? If not, the login shows. True when it can't tell (server down): the caller tries again. */
  async checkSession(): Promise<boolean> {
    try {
      const s = await api.getSession();
      this.password = s.password;
      if (!s.ok) this.loggedOut();
      return s.ok;
    } catch { return true; }
  }

  /** The session is over: the login shows over everything. Drafts, unsent text and the open Bot stay for after it. */
  loggedOut = () => {
    if (this.auth === "login") return;
    this.auth = "login";
    void clearCaches();
    this.settingsOpen = false;
    clearTimeout(this.#reconnect);
    clearTimeout(this.#silent);
    this.#es?.close();
    this.#es = null;
  };

  /** Logged in (or no password needed): the live stream and the first load. */
  enter() {
    api.onLoggedOut(this.loggedOut);
    this.auth = "in";
    this.connect();
    this.load();
    this.loadLimits();
    this.checkUpdate();
    void push.sync();
  }

  /** Ends this browser's session; the reload drops what was loaded. */
  async logout() {
    try { await api.logout(); } catch (err) { this.toast(`Couldn't sign out: ${message(err)}`); return; }
    await clearCaches();
    await push.forget();
    location.reload();
  }

  start() {
    this.applyPrefs();
    addEventListener("storage", this.applyPrefs); // another tab changed them
    addEventListener("storage", this.followDraft); // and drafts
    const phone = matchMedia("(max-width: 720px)");
    addEventListener("popstate", (e) => {
      // read and cleared on every popstate, even one nav keeps: a stale ask would slide the next system swipe a second time
      const own = ownBack(this.#backAt, performance.now(), (e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition);
      this.#backAt = -Infinity;
      if (nav.ownPop() && (!this.phone || this.pane === PANES[depth()])) { navlog.note("  nav kept it (dialog or sentinel)"); return; } // a dialog closed by Back, or the root sentinel pushed again: the view stays, unless the entry is of another pane
      navlog.note(`  store follows, app slide ${own && this.phone}`);
      // The system swipe-back (or browser Back) already animates itself: only update, no second motion, no re-render.
      if (!this.phone) return;
      if (own) move("pop", () => this.followHistory());
      else { settle(); this.followHistory(); }
    });
    watchSwipe(() => this.back());
    const syncViewport = () => {
      if (this.phone === phone.matches) return;
      this.phone = phone.matches;
      if (!phone.matches) { if (depth()) hist.go(-depth()); return; } // or Back would first walk through views that aren't there
      const panel = this.panel;
      if (panel || this.pane !== "list") this.goTo(1);
      if (panel) this.goTo(2, panel);
    };
    phone.addEventListener("change", syncViewport);
    addEventListener("resize", syncViewport);
    addEventListener("focus", () => { this.focused = true; this.markRead(); if (this.auth === "in") this.checkUpdate(); });
    addEventListener("blur", () => { this.focused = false; });
    this.#cameBack();
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { this.#cameBack(); this.resume(); } else ls.set("seen", `${Date.now()}`); });
    addEventListener("pageshow", (e) => { if ((e as PageTransitionEvent).persisted) { if (this.phone) this.followHistory(); setTimeout(() => this.resume(), 300); } }); // bfcache: show the entry, keep the state, new stream (after the first frames)
    addEventListener("online", () => this.resume());
    addEventListener("offline", () => { this.online = false; });
    this.focused = document.hasFocus();
    if (this.phone && depth()) this.pane = "main"; // a reload starts where it was
    nav.sentinel();
    this.#reopen = tab.get();
    $effect.root(() => {
      $effect(() => { if (this.syncedAt) tab.set(this.view); }); // not before the first load: it reads what was there
      $effect(() => {
        const n = this.attentionCount;
        document.title = n ? `(${n}) SuperBot` : "SuperBot";
        (document.getElementById("favicon") as HTMLLinkElement).href = FAVICON(n);
      });
      const read = $derived(this.bots.filter((b) => !b.unread).map((b) => b.id).join());
      // Again after every load (syncedAt): the worker sets the number and shows notifications while the page sleeps.
      $effect(() => { if (this.syncedAt || this.auth === "login") badge(this.waiting); });
      $effect(() => { if (this.syncedAt && read) void closeRead(read.split(",")); });
    });
    setInterval(() => this.auth === "in" && this.loadLimits(), 5 * 60_000); // the server caches them; this only picks up the new values
    // Server down: start as before; its reconnects ask again, and a 401 shows the login.
    api.getSession().then((s) => { this.password = s.password; if (s.ok) this.enter(); else this.auth = "login"; }, () => this.enter());
  }
}

declare function applyScheme(v: string): void; // index.html, inline: runs before the CSS

export const store = new Store();
