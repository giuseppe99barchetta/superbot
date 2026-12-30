// The server's HTTP API, typed. Errors throw with the server's message and `status`; none when no answer came.
import type { Changes, Patch, RouterView, Away, BackupItem, BackupList, BackupReport, Bot, Day, Delivery, Grant, Health, Limits, LoadView, Meeting, MeetingPlan, MeetingRow, MeetingRules, Message, Ended, Milestones, Model, Note, Page, PendingAct, PendingItem, Prompt, Routine, Rule, RulesView, SettingsView, StateResponse, Task, TaskDetail, Thread, Tools, UpdateState, UsageRow, Week, VersionView, Stats, Watched } from "./types.ts";
import type { Imported, Project, Step } from "./workspace.ts";
import type { Secret } from "./secrets.ts";
import type { NightView } from "./night.ts";
import type { RecallOpen, RecallResult, RecallStatus } from "./recall.ts";

// The login cookie counts on writes only with this header (botd's CSRF check): another site can't send it.
const OURS = { "x-requested-with": "SuperBot" };
// Only the user's own input keeps the login alive: every request says how long ago it was, so polls renew nothing new.
let lastInput = Date.now(); // loading the page is the user's doing
for (const e of ["pointerdown", "keydown", "wheel"]) globalThis.addEventListener?.(e, () => { lastInput = Date.now(); }, { capture: true, passive: true });
const ours = () => ({ ...OURS, "x-superbot-idle": String(Math.floor((Date.now() - lastInput) / 1000)) });
let loggedOut = () => {};
/** Called on every 401: the session is over, the app shows the login. */
export const onLoggedOut = (f: () => void) => { loggedOut = f; };

/** No answer at all, in our words and not the browser's ("signal timed out", "Load failed"). A stop we asked for stays one. */
const silent = (e: unknown): never => { const name = e instanceof Error ? e.name : ""; throw name === "AbortError" ? e : Object.assign(new Error("The server didn't answer"), { name, cause: e }); };

export async function api<T = unknown>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method,
    signal,
    headers: body ? { ...ours(), "content-type": "application/json" } : ours(),
    body: body ? JSON.stringify(body) : undefined,
  }).catch(silent);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) loggedOut();
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, retryAfter: data.retryAfter, blockers: data.blockers, line: data.line, project: data.project });
  return data as T;
}
/** For `read`: updates wait for it, so it can't take forever. */
export const get = <T>(path: string) => api<T>("GET", path, undefined, AbortSignal.timeout(15000));

/** A file or a folder. 15 s are for the answer to begin: a big file on a slow line then takes what it takes. */
export async function getFile(path: string, signal: AbortSignal): Promise<Response> {
  const late = new AbortController(), timer = setTimeout(() => late.abort(new DOMException("", "TimeoutError")), 15_000);
  try { return await fetch(path, { headers: ours(), signal: AbortSignal.any([signal, late.signal]) }).catch(silent); } finally { clearTimeout(timer); }
}

const q = encodeURIComponent;
export type BotPatch = Partial<Pick<Bot, "name" | "color" | "shape" | "harness" | "model" | "effort" | "profile" | "person" | "look" | "connectors" | "hidden">> & { /** Whose name `person` is: one more of its staff. */ place?: number };

export const getState = () => get<StateResponse>("/api/state");
/** The 200 before a message. */
export const getEarlier = (bot: string, before: number) => get<Message[]>(`/api/bots/${q(bot)}/messages?before=${before}`);
/** The last 200, or back to the message `from`: a page at a time, so no answer is long. */
export async function getMessages(bot: string, from = Infinity) {
  let list = await get<Message[]>(`/api/bots/${q(bot)}/messages`);
  while (list[0]?.id > from) {
    const page = await getEarlier(bot, list[0].id);
    if (!(page[0]?.id < list[0].id)) break; // nothing earlier, or a server from before `before`: it sends the last 200 again
    list = [...page.filter((m) => m.id >= from), ...list];
    if (page[0].id <= from) break; // far enough, also when `from` itself is gone
  }
  return list;
}
/** One thread as this chat shows it, at most the last 500 messages. */
export const getThreadMessages = (bot: string, thread: number) => get<Message[]>(`/api/bots/${q(bot)}/messages?thread=${thread}`);
/** The user's requests that show in a Bot's chat; null: in any, with something new after `since` (ms). */
export const getThreads = (bot: string | null, since = 0) => get<Thread[]>(bot ? `/api/threads?bot=${q(bot)}` : `/api/threads?since=${since}`);
/** Chat runs and cards from `since` (ms) to now, for the Bridge. */
export const getDay = (since: number) => get<Day>(`/api/day?since=${since}`);
/** What there is to look back at in the Office: the tasks, and the day with what each run did. */
export const getPast = (since: number, until: number) => Promise.all([get<Task[]>(`/api/tasks?all=1&since=${since}&until=${until}`), get<Day>(`/api/day?since=${since}&until=${until}&activity=1`)]);
export const messageContext = (bot: string, id: number) => get<Message[]>(`/api/bots/${q(bot)}/messages?around=${id}`);
export const searchMessages = (text: string, bot?: string, before?: number) => get<Message[]>(`/api/messages/search?q=${q(text)}${bot ? `&bot=${q(bot)}` : ""}${before != null ? `&before=${before}` : ""}`);
/** The palette's server search (messages by full-text index, tasks, MEMORY.md lines). Snippets mark hits with U+E000/U+E001. */
export interface SearchAll {
  messages: { id: number; botId: string; at: number; role: string; snippet: string }[];
  tasks: { id: number; bot: string; status: string; title: string | null; snippet: string }[];
  memories: { botId: string; line: number; snippet: string }[];
}
export const searchAll = (text: string, signal?: AbortSignal) => api<SearchAll>("GET", `/api/search?q=${q(text)}`, undefined, signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : undefined);
/** The words in a recording, written down on the server and sent nowhere. The server gives up after 60 s. */
export async function transcribe(audio: Blob, signal: AbortSignal): Promise<string> {
  const res = await fetch("/api/transcribe", { method: "POST", headers: { ...ours(), "content-type": "application/octet-stream" }, body: audio, signal: AbortSignal.any([signal, AbortSignal.timeout(75_000)]) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) loggedOut();
  if (!res.ok || typeof data.text !== "string") throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data.text;
}
export async function uploadAttachment(bot: string, file: File): Promise<{ path: string; name: string }> {
  const res = await fetch(`/api/bots/${q(bot)}/attachments?name=${q(file.name)}`, { method: "POST", headers: { ...ours(), "content-type": "application/octet-stream" }, body: file });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) loggedOut();
  if (!res.ok || typeof data.path !== "string") throw new Error(data.error || `Upload failed (HTTP ${res.status})`);
  return data;
}
/** `answer` picks an option of a card, or drops it. `clientId` names the message: posted again, it makes no second one.
 *  `thread`: the request it goes on with; without, it opens a new one, in `project` if given. No answer in 20 s: it may have arrived. */
export const sendMessage = (bot: string, text: string, answer?: { messageId: number } & ({ option: number; /** How long a yes for a whole request lasts, as the user was told: without it the server refuses that yes. */ workDays?: number } | { dismiss: true }), clientId?: string, thread?: number, project?: string) =>
  api<unknown>("POST", `/api/bots/${q(bot)}/messages`, { text, answer, clientId, thread, project }, AbortSignal.timeout(20_000));
/** Puts the turn a message is in, or with `all` its whole thread, in another thread of the chat (null: one of its own, ADR 0024).
 *  `closed`: the questions this closed. `undo`: the thread that takes it back, left out when one step can't. */
export const moveTurn = (message: number, thread: number | null, all = false) =>
  api<{ thread: number; closed: number; undo?: { thread: number | null } }>("PUT", `/api/messages/${message}/thread`, { thread, all }, AbortSignal.timeout(15000));
/** Takes back an approval for a whole request (ADR 0025). 409 if it is over already. */
/** Without `grants` it isn't the user who asks. */
export const getPending = () => get<{ items: PendingItem[]; grants?: Grant[] }>("/api/pending");
/** 409: it isn't as `p` any more. */
export const actPending = (p: PendingItem, act: PendingAct) => api<PendingItem>("PATCH", `/api/pending/${p.id}`, { ...act, seen: p.updatedAt }, AbortSignal.timeout(15000));
/** The rules the user gave a Bot. Each change answers with the whole list. */
export const getRules = (bot: string) => get<RulesView>(`/api/bots/${q(bot)}/rules`);
export const addRule = (bot: string, kind: Rule["kind"], text: string) => api<RulesView>("POST", `/api/bots/${q(bot)}/rules`, { kind, text }, AbortSignal.timeout(15000));
export const removeRule = (bot: string, id: number) => api<RulesView>("DELETE", `/api/bots/${q(bot)}/rules/${id}`, undefined, AbortSignal.timeout(15000));
export const withdraw = (message: number) => api<void>("POST", `/api/messages/${message}/withdraw`, {}, AbortSignal.timeout(15000));
// Keys for the Bots (ADR 0027): only the names come back. 409: the name is taken and `replace` is false.
export const getSecrets = () => get<Secret[]>("/api/secrets");
export const putSecret = (name: string, body: { value: string; bots: string[]; replace: boolean }) => api<void>("PUT", `/api/secrets/${q(name)}`, body, AbortSignal.timeout(15000));
export const deleteSecret = (name: string) => api<void>("DELETE", `/api/secrets/${q(name)}`, undefined, AbortSignal.timeout(15000));
// Meetings (ADR 0035). 409 with why: another one, a limit, no room; or, for a stop, it is over.
export const getMeetings = () => get<{ meetings: MeetingRow[]; /** An older server leaves it out. */ rules?: MeetingRules }>("/api/meetings");
export const getMeeting = (id: number) => get<Meeting>(`/api/meetings/${id}`);
export const planMeeting = (bots: string[]) => get<MeetingPlan>(`/api/meetings/plan?bots=${bots.map(q).join(",")}`);
export const openMeeting = (body: { question: string; material: string; bots: string[] }) => api<{ id: number }>("POST", "/api/meetings", body, AbortSignal.timeout(15000));
export const stopMeeting = (id: number, minutes: boolean) => api<void>("POST", `/api/meetings/${id}/stop`, { minutes }, AbortSignal.timeout(15000));
// Projects (ADR 0023), the same on every device. `threads`: which project each decided request is in.
export const getProjects = () => get<{ projects: Project[]; threads: Record<string, string> }>("/api/projects");
export const createProject = (name: string) => api<Project>("POST", "/api/projects", { name }, AbortSignal.timeout(15000));
export type ProjectPatch = Partial<Pick<Project, "name" | "folder" | "notes" | "bots" | "files" | "plan"> & { archived: boolean }>;
/** 409 with `project`: it changed since `revision`. `earlier`: requests that worked in the new folder before. */
export const patchProject = (id: string, body: ProjectPatch & { revision: number }) => api<Project & { earlier?: number }>("PATCH", `/api/projects/${q(id)}`, body, AbortSignal.timeout(15000));
export const adoptThreads = (id: string, revision: number) => api<{ threads: number[] }>("POST", `/api/projects/${q(id)}/adopt`, { revision }, AbortSignal.timeout(15000));
export const importProject = (old: Record<string, unknown>) => api<Imported>("POST", "/api/projects/import", old, AbortSignal.timeout(15000));
/** The same `client` again starts nothing new. No answer in 20 s: it may have started. */
export const runWorkflow = (project: string, steps: Step[], client: string) => api<{ tasks: number[] }>("POST", "/api/workflows/run",
  { client, project, steps: steps.map((s) => ({ instruction: s.instruction, bot: s.bot || null, after: s.after < 0 ? null : s.after })) }, AbortSignal.timeout(20_000));
export const getProjectThreads = (id: string) => get<Thread[]>(`/api/threads?project=${q(id)}`);
/** A thread's project, or that nobody decided it. The answer is what it was: sent back, it undoes this. */
export type Belongs = { project: string | null } | { auto: true };
export const setThreadProject = (thread: number, to: Belongs) => api<Belongs>("PUT", `/api/threads/${thread}/project`, to, AbortSignal.timeout(15000));
export const getFolders = () => get<{ path: string; threads: number }[]>("/api/folders");
export const markRead = (bot: string) => api("POST", `/api/bots/${q(bot)}/read`);
export const stopBot = (bot: string) => api("POST", `/api/bots/${q(bot)}/stop`);
export const createBot = (b: { name: string; color: string; shape: string; harness: string; job?: string }) => api<{ id: string }>("POST", "/api/bots", b);
export const patchBot = (bot: string, body: BotPatch) => api("PATCH", `/api/bots/${q(bot)}`, body);
export const deleteBot = (bot: string) => api("DELETE", `/api/bots/${q(bot)}`);
export const getModels = (harness: string) => api<Model[]>("GET", `/api/harnesses/${q(harness)}/models`);
export const getRoutines = (bot: string) => get<Routine[]>(`/api/bots/${q(bot)}/routines`);
/** `at`: the only time it runs, on the server's clock ("2026-12-29T18:06"), instead of `cron`. */
export type RoutineDraft = Pick<Routine, "name" | "instruction" | "condition" | "catch_up" | "once" | "quiet" | "clean"> & { cron?: string; at?: string; check?: string };
/** 409: what `was` says the user started from changed meanwhile, in a field they changed too. */
export const patchRoutine = (id: string, body: Partial<RoutineDraft & { enabled: boolean }> & { was?: Routine }) => api("PATCH", `/api/routines/${q(id)}`, body);
export const createRoutine = (bot: string, body: RoutineDraft) => api<Routine>("POST", `/api/bots/${q(bot)}/routines`, body);
/** "Run now" on a skipped run. */
export const runSkipped = (id: string) => api("POST", `/api/routines/${q(id)}/run`);
export const deleteRoutine = (id: string) => api("DELETE", `/api/routines/${q(id)}`);
export interface Webhook { id: string; label: string; hint: string; signed: boolean; createdAt: number; lastUsedAt: number | null; lastStatus: string | null }
/** The answer to create and rotate: `token` and `secret` come once, never again. */
export type NewWebhook = Webhook & { path: string; token: string; secret?: string };
export interface RoutineRun { id: number; origin: "cron" | "webhook" | "test" | "check" | "skipped"; webhookId: string | null; status: string; at: number; bytes: number; signed: boolean; delivery: string | null }
export const getWebhooks = (routine: string) => get<Webhook[]>(`/api/routines/${q(routine)}/webhooks`);
export const createWebhook = (routine: string, body: { label: string; signed: boolean }) => api<NewWebhook>("POST", `/api/routines/${q(routine)}/webhooks`, body);
export const rotateWebhook = (id: string) => api<NewWebhook>("POST", `/api/webhooks/${q(id)}/rotate`);
export const revokeWebhook = (id: string) => api("DELETE", `/api/webhooks/${q(id)}`);
export const testRoutine = (routine: string, payload: string) => api<{ status: string; run: number }>("POST", `/api/routines/${q(routine)}/test`, { payload });
export const getRoutineRuns = (routine: string) => get<RoutineRun[]>(`/api/routines/${q(routine)}/runs?limit=10`);
export const previewRoutine = (by: "cron" | "at", value: string) => get<{ runs: number[] }>(`/api/routines/preview?${by}=${q(value)}`);
/** One Bot's tasks, or everyone's (`since` in ms, for the dashboard). */
export const getTasks = (bot: string | null, since?: number) =>
  get<Task[]>(bot ? `/api/tasks?bot=${q(bot)}` : `/api/tasks?all=1${since != null ? `&since=${since}` : ""}`);
export const getTask = (id: number) => get<TaskDetail>(`/api/tasks/${id}`);
export const getTaskMessages = (id: number) => get<Message[]>(`/api/tasks/${id}/messages`);
export const cancelTask = (id: number) => api("POST", `/api/tasks/${id}/cancel`);
/** Only if it hasn't started: 409 once it has. */
export const cancelQueued = (id: number) => api("POST", `/api/tasks/${id}/cancel`, { queued: true });
export const topTask = (id: number) => api("POST", `/api/tasks/${id}/top`);
export const getNotes = (bot: string) => get<Note[]>(`/api/bots/${q(bot)}/notes`);
/** To a run while it works. The same `clientId` again is the same note. 409: the run ended, or gave its answer. */
export const addNote = (run: number, text: string, mode: Note["mode"], clientId: string) => api<Note>("POST", `/api/runs/${run}/notes`, { text, mode, clientId }, AbortSignal.timeout(20_000));
/** `project`: its id, or "none" for what is in no active one. */
export const getUsage = (since: number, bot?: string, project?: string) => get<UsageRow[]>(`/api/usage?since=${since}${bot ? `&bot=${q(bot)}` : ""}${project ? `&project=${q(project)}` : ""}`);
export const getLimits = () => get<Limits>("/api/limits");
export const getStats = (days: number, f: Partial<Record<"bot" | "harness" | "model" | "effort" | "project", string>> = {}) =>
  get<Stats>(`/api/stats?days=${days}${Object.entries(f).filter(([, v]) => v).map(([k, v]) => `&${k}=${q(v!)}`).join("")}`);
export const getTools = (harness: string) => get<Tools>(`/api/tools?harness=${q(harness)}`);
export const getSettings = () => get<SettingsView>("/api/settings");
/** `{key: value}`, null removes the saved value. */
export const putSettings = (body: Record<string, number | boolean | null>) => api<SettingsView>("PUT", "/api/settings", body);
/** Is its screen on? Asking never turns it on. */
export const screenOn = (bot: string) => fetch(`/api/bots/${q(bot)}/screen/preview`).then((r) => r.ok && !!r.headers.get("content-type")?.startsWith("image/"), () => false);
export const getScreen = (bot: string) => api<{ url: string }>("GET", `/api/bots/${q(bot)}/screen`);
/** The server may fetch origin/main first (at most once an hour): no short timeout. */
/** The token of the cats' feeder, shown once; again: a new one in place of the old. */
export const newFeeder = () => api<{ path: string; token: string }>("POST", "/api/office/feeder");
/** The company on the Office's sign. An empty name: the first one again. */
export const putCompany = (body: { name: string; symbol: string }) => api("PUT", "/api/office/company", body, AbortSignal.timeout(15000));
export const deleteFeeder = () => api("DELETE", "/api/office/feeder");
export const getVersion = () => api<VersionView>("GET", "/api/version");
export const getUpdate = () => get<UpdateState>("/api/update");
/** `expect`: the full sha of origin/main the user saw. Only the user, logged in. */
export const startUpdate = (expect: string) => api<UpdateState>("POST", "/api/update", { expect });

// Login: the password goes in the body, never in the URL. A wrong one is a 401 that doesn't mean "logged out".
export const getSession = () => get<{ password: boolean; ok: boolean }>("/api/session");
export async function login(password: string, remember: boolean) {
  const res = await fetch("/api/login", { method: "POST", headers: { ...ours(), "content-type": "application/json" }, body: JSON.stringify({ password, remember }), signal: AbortSignal.timeout(15000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, retryAfter: data.retryAfter as number | undefined });
}
export const logout = () => api("POST", "/api/logout");

// Ondata 4: contracts of 01-specifica-ondata4.md §2. An older server answers 404: the callers cope.
/** A task of its own from a finished one: the same text, or `text` changed. The new task's id. */
export const dismissFailed = (runs: { bot: string; run: number }[]) => api("POST", "/api/failed/dismiss", { runs });
export const retryTask = (id: number, text?: string) => api<{ id: number }>("POST", `/api/tasks/${id}/retry`, text == null ? {} : { text });
export const getChanges = (id: number) => get<Changes>(`/api/tasks/${id}/changes`);
export const getPatch = (id: number, path: string) => get<Patch>(`/api/tasks/${id}/changes/file?path=${q(path)}`);
/** The user's comments go to the same Bot, session and folder, as a new task. 409: it still works on it. */
export const fixTask = (id: number, text: string) => api<{ id: number }>("POST", `/api/tasks/${id}/fix`, { text }, AbortSignal.timeout(20_000));
/** What happened while you were away; null when nothing, or on first visit. Short timeout: it only decorates. */
export const getAway = (bot: string) => api<Away | null>("GET", `/api/bots/${q(bot)}/away`, undefined, AbortSignal.timeout(5000));
export const putBudget = (bot: string, usd: number | null) => api<Bot>("PUT", `/api/bots/${q(bot)}/budget`, { usd });
export const getHealth = () => api<Health>("GET", "/api/health", undefined, AbortSignal.timeout(10000));
/** Who uses the machine, for the System page; 404: not for this user. */
export const getLoad = (hours: number) => api<LoadView>("GET", `/api/load?hours=${hours}`, undefined, AbortSignal.timeout(15000));
/** The suggestions in a local model's words; it may take 20 s. */
export const explainLoad = () => api<{ text: string | null }>("GET", "/api/load/explain", undefined, AbortSignal.timeout(45000));
export const getPrompts = (bot: string) => get<Prompt[]>(`/api/bots/${q(bot)}/prompts`);
export const createPrompt = (bot: string, name: string, text: string) => api<Prompt>("POST", `/api/bots/${q(bot)}/prompts`, { name, text });
export const patchPrompt = (id: number, body: { name?: string; text?: string; was?: { name: string; text: string } }) => api<Prompt>("PATCH", `/api/prompts/${id}`, body);
export const deletePrompt = (id: number) => api("DELETE", `/api/prompts/${id}`);

// Web Push (user only, from this page): the public key, this device's subscription, the test, and whether a page is in view.
export const pushKey = () => get<{ key: string }>("/api/push/key");
export const putPushSub = (sub: unknown) => api<unknown>("PUT", "/api/push/subscription", sub);
export const delPushSub = (endpoint: string) => api<unknown>("DELETE", "/api/push/subscription", { endpoint });
export const pushTest = () => api<{ sent: number; removed: number; failed: number }>("POST", "/api/push/test", {});
export const presence = (visible: boolean) => api<unknown>("POST", "/api/presence", { visible });

// Model router (user only). A refused policy comes back as 400 {error, line}.
export const getRouter = () => get<RouterView>("/api/router");
export const putRouter = (text: string | null) => api<RouterView>("PUT", "/api/router", { text });
export const convertRouter = () => api<{ text: string; warnings: string[] }>("POST", "/api/router/convert", {});
export const restoreRouter = (id: number) => api<RouterView>("POST", `/api/router/history/${id}/restore`);
export const decideProposal = (id: number, action: "approve" | "reject") => api<{ message: string }>("POST", `/api/router/proposals/${id}`, { action });
export const allowBudget = (root: number, extra_usd: number) => api("POST", `/api/tasks/${root}/budget`, { extra_usd });

// Night work (user only).
export const getNight = () => get<NightView>("/api/night");
export const addNightJob = (job: { projectId: string; botId: string; text: string; test: string }) => api<unknown>("POST", "/api/night/jobs", job);
export const removeNightJob = (id: number) => api("DELETE", `/api/night/jobs/${id}`);
export const allowNight = (project: string, allowed: boolean) => api("PUT", `/api/night/projects/${q(project)}`, { allowed });

// The Bots' actions that were watched, and the projects whose pushes are free (user only).
export const getActions = () => get<Watched>("/api/actions");
export const freePushes = (project: string, free: boolean) => api("PUT", `/api/actions/projects/${q(project)}`, { free });

export const getEnded = (from: number[]) => get<Ended[]>(`/api/ended?from=${from}`);
export const getMilestones = () => get<Milestones>("/api/milestones");
/** The files the Bots delivered (user only), or those `bot` made, newest first. `next`: the `before` of what is older. */
export const getDeliveries = (before?: number, bot = "") => get<{ items: Delivery[]; next: number | null }>(`/api/deliveries?${before ? `before=${before}&` : ""}${bot && `bot=${q(bot)}`}`);
/** The last 7 days of one Bot (user only). */
export const getWeek = (bot: string) => get<Week>(`/api/bots/${q(bot)}/week`);

// The pages the Bots keep (user only). A version comes with `getFile`.
export const getPages = () => get<Page[]>("/api/pages");
export const pageUrl = (id: number, n: number) => `/api/pages/${id}?v=${n}`;
export const deletePage = (id: number) => api("DELETE", `/api/pages/${id}`);

// Backups (user only). A passphrase only ever goes in a JSON body, never in the address.
export const getBackups = () => get<BackupList>("/api/backups");
export const createBackup = () => api<{ item: BackupItem }>("POST", "/api/backups");
export const deleteBackup = (name: string) => api("DELETE", `/api/backups/${q(name)}`);
export const checkBackup = (name: string, passphrase?: string) => api<BackupReport>("POST", `/api/backups/${q(name)}/check`, { passphrase });
export const restoreBackup = (name: string, confirm: string, passphrase?: string) => api<{ restarting: boolean }>("POST", `/api/backups/${q(name)}/restore`, { passphrase, confirm });
export async function uploadBackup(file: File): Promise<{ item: BackupItem }> {
  const res = await fetch("/api/backups/upload", { method: "POST", headers: { ...ours(), "content-type": "application/octet-stream" }, body: file });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) loggedOut();
  if (!res.ok) throw new Error(data.error || `Upload failed (HTTP ${res.status})`);
  return data;
}
/** The encrypted file, as a Blob (held in memory: fine up to a few hundred MB). */
export async function downloadBackup(name: string, passphrase: string): Promise<Blob> {
  const res = await fetch(`/api/backups/${q(name)}/download`, { method: "POST", headers: { ...ours(), "content-type": "application/json" }, body: JSON.stringify({ passphrase }) });
  if (res.status === 401) loggedOut();
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Download failed (HTTP ${res.status})`);
  return res.blob();
}

// Local voices (TTS_CMD, ADR 0049).
export type Voices = { voices: { id: string; name: string }[]; selected: string | null };
export const getVoices = () => get<Voices>("/api/voices");
export const putVoice = (id: string) => api<Voices>("PUT", "/api/voices", { id });
export async function voiceSample(id: string): Promise<Blob> {
  const res = await fetch(`/api/voices/${q(id)}/sample`, { headers: ours() });
  if (res.status === 401) loggedOut();
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
  return res.blob();
}

// Recall (spec 24). `as` is a Bot id: the user sees what that Bot could (the user's own view when absent).
export const recall = (text: string, o: { as?: string; kind?: string; k?: number } = {}, signal?: AbortSignal) =>
  api<RecallResult>("GET", `/api/recall?q=${q(text)}&k=${o.k ?? 5}${o.kind ? `&kind=${q(o.kind)}` : ""}${o.as ? `&as=${q(o.as)}` : ""}`, undefined, signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000));
export const recallOpen = (ref: string, as?: string) => get<RecallOpen>(`/api/recall/open?ref=${q(ref)}${as ? `&as=${q(as)}` : ""}`);
export const recallStatus = () => get<RecallStatus>("/api/recall/status");
export const recallReindex = () => api("POST", "/api/recall/reindex", {});
