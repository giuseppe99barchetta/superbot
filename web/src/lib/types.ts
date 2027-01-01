// What the server sends (server/src). Field names are the server's.

/** A card waiting for the user, as bot_view lists it (newest 20). */
export interface PendingCard {
  id: number; // the message that carries it
  thread?: number; // the request it belongs to
  title: string;
  options: string[];
  approval?: boolean;
  work?: boolean; // an approval for the whole request (ADR 0025)
  handoff?: boolean;
  secret?: string; // see Question
  expiresAt?: number; // ms; approvals only
}

/** bot_view in runner.rs */
export interface Bot {
  id: string;
  name: string;
  color: string;
  shape: string;
  harness: string;
  model: string | null;
  effort: string | null;
  profile?: string | null; // context profile; null or absent = full
  person?: string | null; // its name in the Office, next to `name`; an older server leaves it out
  people?: Record<string, string>; // the names given to the others of its staff there, by place from 2; an older server leaves it out
  look?: string | null; // how its person looks there, `gem.3`; null: as its avatar and id have it; an older server leaves it out
  connectors?: boolean; // may use the AI account's connectors; an older server leaves it out
  primary: boolean;
  hidden: boolean;
  unread: boolean;
  seenAt?: number | null; // the user's last visit; an older server leaves it out
  preview: string;
  working: boolean; // its chat runs
  active: number; // chat + tasks running
  attention?: "wait" | "err"; // a card waits for the user, or the last answer failed and the user has not dismissed that
  failed?: { run: number; at: number }; // that error, unless it was dismissed in the Office; an older server leaves it out
  pending: PendingCard[];
  status?: string; // while working
  does?: string; // while working: what its chat run does, one word of server/src/activity.rs, and since when; an older server leaves both out
  doesSince?: number;
  retryAt?: number | null; // while its harness waits to call the model again: until when
  draft?: string; // while working
  thread?: number | null; // while working: the thread its chat answers in
  run?: number; // while working: the message its chat works on
  aside?: Aside[]; // its chat's runs that stepped aside for a newer message (ADR 0032); an older server leaves it out
  steers?: boolean; // its harness reads notes while it works; an older server leaves it out
  talks?: boolean; // its harness can run with no tools, so it can sit in a meeting (ADR 0035); an older server leaves it out
  budgetUsd?: number | null; // daily budget; an older server leaves it out
}

export interface Aside { run: number; thread: number | null; title?: string | null; status: string; since: number; /** As Bot.does; an older server leaves both out. */ does?: string; doesSince?: number }

export interface Question {
  title: string;
  options: string[];
  picked?: number | null;
  expired?: boolean;
  approval?: boolean;
  handoff?: boolean;
  secret?: string; // a handoff that asks for this secret (ADR 0027): option 0 is given by saving it
  expiresAt?: number;
  work?: boolean; // an approval for the whole request (ADR 0025): once approved it holds `until` then, unless `revokedAt`
  until?: number;
  revokedAt?: number;
}

export interface Message {
  id: number;
  botId: string;
  role: "user" | "bot" | "routine" | "peer" | "reply";
  text: string;
  question: Question | null;
  error: boolean;
  fromBot: string | null;
  replyTo: number | null;
  /** A task's progress bubble: `replyTo` is the task. */
  progress?: boolean;
  /** The message that opened the request this one belongs to (ADR 0020). */
  thread: number;
  at: number;
}

/** GET /api/threads: one request of the user and all it led to, in every chat. */
export interface Thread {
  id: number;
  botId: string; // the chat it was opened in
  title: string;
  at: number;
  lastAt: number;
  state: "waits" | "running" | "closed";
  tasks: number;
  openTasks: number;
  cards: number;
  bots: string[];
  costUsd: number | null;
}

/** A note of the user to a run while it works (ADR 0021). `run`: the message or task it works on. */
export interface Note {
  id: number;
  run: number;
  botId: string;
  text: string;
  mode: "live" | "after" | "restart";
  state: "sent" | "read" | "missed";
  next: number | null; // the message or task that carries it ("after", "restart")
  at: number;
  readAt: number | null;
}

/** GET /api/day: the chat runs and the cards of a stretch of time, for the Bridge (the tasks come from /api/tasks). */
export interface DayCard {
  id: number; bot: string; kind: "approval" | "question" | "handoff"; title: string; at: number; thread: number | null;
  answer: string | null;
  answeredAt?: number; expiredAt?: number; closedAt?: number; // none of the three: still open
}
export interface Day {
  runs: { bot: string; run?: number | null; from: number; to: number | null; costUsd: number | null; thread: number | null; failed: boolean; /** Its failure was taken out of the Office; an older server leaves it out. */ dismissed?: boolean }[];
  cards: DayCard[];
  activity?: [run: number, does: string, at: number][]; // only when asked for
}

export type TaskStatus = "queued" | "running" | "done" | "failed" | "cancelled" | "interrupted";

/** task_view: no result, text and error cut. */
export interface Task {
  id: number;
  bot: string;
  botName: string | null;
  asker: string;
  origin: number | null;
  thread?: number | null; // the request it belongs to
  status: TaskStatus;
  text: string | null;
  error: string | null;
  title: string | null;
  project: string | null;
  dir: string | null;
  repo: string | null;
  lock: string | null;
  model: string | null;
  harness: string | null;
  session: string | null;
  after: number | null;
  continues: number | null;
  priority: number;
  top?: number; // you put it first: before any priority; an older server leaves it out
  timeout: number | null;
  attempts: number;
  nested: boolean;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  phase: string | null; // what the run is doing
  does?: string | null; // while running: the same in one word, see Bot.does
  doesSince?: number | null;
  steers?: boolean; // while running: it still reads notes
  updatedAt: number;
  waitsFor?: number | null;
  waitsWhy?: "memory" | "cpu" | "turn" | "meeting" | null; // queued only for room on the machine, or for its meeting; an older server leaves it out
  meet?: string | null; // why a meeting was to come first (ADR 0036); an older server leaves it out
  meetEnd?: string | null; // "minutes": it got them; else why it goes without
  costUsd?: number | null; // API-equivalent, all runs of the task since the cost was verified; an older server leaves it out
  costUnverifiedUsd?: number | null; // older runs, which counted a session's earlier runs again: at most this
  draft?: string | null; // the live answer tail, only while running
  kind?: string | null; // --kind, for the router
  night?: number | null; // the night job it does
  verdict?: { code: string; note: string } | null; // of a step of a line (ADR 0033); an older server leaves it out
  dismissed?: boolean; // its failure was taken out of the Office; an older server leaves it out
  route?: TaskRoute | null; // how the router picked its model; null/absent = it didn't
}
/** The fields after `step` come from router v2; null on a v1 decision, absent on an older server. */
export interface TaskRoute {
  level: string | null; model: string; effort: string | null; source: string; cap: string | null; step: number;
  harness?: string; reason?: string | null; caps?: { cap: string; ageMin: number | null }[] | null; signals?: { codes: string[]; triggers: string[] } | null;
  ctxMode?: string | null; switchedFrom?: string | null; budget?: { chainUsd: number; soft: number; hard: number; state: string } | null;
  shadow?: { level: string | null; model: string | null; effort: string | null; source: string; reason: string | null } | null;
}

export interface UsageTotals {
  runs: number;
  input: number;
  output: number;
  cached: number;
  costUsd: number | null; // API-equivalent, verified runs only
  costUnverifiedUsd?: number | null; // runs from before that: at most this
  costUnknownRuns?: number; // runs whose cost can't be told (their session's earlier cost is unknown)
  partialRuns?: number; // runs cut short: their tokens are what the stream showed
  ms: number;
}

/** GET /api/tasks/{id} */
export interface TaskDetail extends Omit<Task, "phase" | "updatedAt" | "waitsFor" | "waitsWhy"> {
  result: string | null;
  usage: UsageTotals | null;
  changes?: boolean; // it has a repository of its own: GET /api/tasks/{id}/changes (user only)
  meetingId?: number | null; // the meeting that came first
  chainOver?: { root: number; chainUsd: number; hardUsd: number } | null; // over its hard budget now (user only)
}

/** GET /api/tasks/{id}/changes: what git says changed in the task's folder. Counts are null for a binary file. */
export interface Changes {
  branch: string; commits: number; uncommitted: boolean; count: number; add: number; del: number; // `count`: all of them, `files` may be fewer
  files: { path: string; status: string; add: number | null; del: number | null }[];
}
/** One line of a patch; "@" is a jump. `hidden`: it may hold a secret, so it has no text. */
export interface ChangeLine { k: " " | "+" | "-" | "@"; old: number | null; new: number | null; text?: string; hidden?: boolean }
export type Patch = { lines: ChangeLine[]; cut: boolean; why?: undefined } | { why: "secret" | "binary" | "big" };

/** GET /api/usage?since=&bot= : one row per Bot and harness. */
export interface UsageRow extends UsageTotals {
  botId: string;
  botName: string | null;
  harness: string;
  ctxLast?: number | null; // tokens in the context at its last call, where the harness tells; an older server leaves it out
}

/** When a window would run out at its recent pace (server/src/forecast.rs). `from` (ms): since when the pace is measured. `left`: % unused at the reset. */
export type Estimate = ({ state: "ends"; from: number; at: number } | { state: "lasts" | "idle"; from: number; left: number } | { state: "out" | "few" | "old" })
  & { /** Week only: % that can't be used even with every 5-hour window full, and how many windows that is. */ stranded?: { percent: number; windows: number } };
export interface LimitWindow {
  used_percent: number;
  resets?: string; // Claude: as Claude Code wrote it
  resets_at?: number; // ms. Claude: once a run has told it
  seen_at?: number; // ms, with an estimate: when this window was read (a run may have said more than the harness's own reading)
  estimate?: Estimate; // absent without a password, and on a server from before it
}
export interface HarnessLimits {
  five_hour?: LimitWindow;
  week?: LimitWindow;
  seen_at: number;
}
/** GET /api/limits: harness -> windows. Harnesses that can't tell are left out. */
export type Limits = Record<string, HarnessLimits>;

export interface Setting {
  key: string;
  value: number;
  source: string; // "default" | "env" | "saved" ...
  default: number;
  min: number;
  max: number;
  type: "bool" | "int";
}
/** GET/PUT /api/settings (user only) */
export interface SettingsView {
  settings: Setting[];
  telegram: { on: boolean };
}

/** GET /api/actions: what `guard_mode` watched. `week`: the last 7 days, per kind. */
export interface Watched {
  week: { kind: string; count: number; wouldAsk: number; free: number }[];
  actions: { id: number; at: number; botId: string; run: number; harness: string; kind: string; what: string; project: string | null; decision: string }[];
}

/** GET /api/tools?harness= */
export interface Tools {
  skills: { name: string; description: string }[];
  mcp: { name: string; kind: "url" | "command" }[];
}

export interface Model {
  id: string;
  label: string;
  efforts: string[];
  aliases?: string[];
  latest?: boolean; // an alias option made by the UI: follows the newest version
}

export interface Routine {
  condition?: "always" | "idle" | "clear" | "check";
  id: string;
  bot_id: string;
  name: string;
  cron: string;
  instruction: string;
  enabled: boolean;
  last_run_at: number | null;
  /** Only in a Bot's list. null: paused, or not within a year. */
  next_run_at?: number | null;
  /** The last run on record, webhooks and tests too. "unknown", "gone": how it went isn't. */
  last_run?: { at: number; status: string } | null;
  /** Missed while the server was off: it runs once when the server is back, if not late. */
  catch_up?: boolean;
  /** Turns itself off when it starts; `once_at`: the only time it runs (ms), instead of its cron. */
  once?: boolean;
  once_at?: number | null;
  /** May have nothing to say: then nothing stays in the chat. */
  quiet?: boolean;
  /** In a session of its own, not the chat's. */
  clean?: boolean;
  /** With the condition "check": the command whose output it watches, and why it doesn't work, if so. */
  check_cmd?: string | null;
  check_error?: string | null;
  created_at: number;
}

/** GET /api/state */
export interface StateResponse {
  me: { name: string };
  harnesses: string[];
  defaultHarness: string;
  bots: Bot[];
  paused: Record<string, number>; // harness -> until (ms)
  voice?: boolean; // the server can write down what you say; an older server leaves it out
  tts?: boolean; // the server has voices to choose from (TTS_CMD)
  halted?: boolean; // "Stop everything" is on (Settings); an older server leaves it out
  office?: boolean; // the Office is on (Settings); an older server leaves it out
  staff?: number; // how many people of each Bot are always in it, 0: only who works; an older server leaves it out
  livePages?: boolean; // a live page starts when it opens (Settings, ADR 0043); an older server leaves it out
  feeder?: { at: number | null } | null; // the feeder of the Office's cats and its last meal (ms), null: none is connected; an older server leaves it out
  company?: { name: string; symbol: string } | null; // on the Office's sign, null: never changed, and an empty name is the first one; an older server leaves it out
  meeting?: MeetingAt | null; // the one at work; an older server leaves it out
}

/** Where a meeting is (ADR 0035). `turn` over `turns`: the minutes are being written. */
export interface MeetingAt { id: number; turn: number; turns: number }
export interface MeetingRow {
  id: number;
  auto?: "before" | "stuck" | "asked" | null; // it started by itself (ADR 0036): before the work `taskId`, or when that was stuck. asked: the main Bot opened it for you. null: you did
  why?: string | null;
  taskId?: number | null;
  question: string;
  bots: { id: string; name: string }[]; // as they were: one may be deleted since
  state: "running" | "done" | "stopped" | "failed" | "interrupted";
  reason: string | null;
  tokens: number;
  costUsd: number | null;
  createdAt: number;
  endedAt: number | null;
}
export interface MeetingTurn { bot: string; name: string; round: number; text: string; /** It said more than was kept. */ cut: boolean; /** Why it said nothing. */ error: string | null; tokens: number; costUsd: number | null }
/** Those that start by themselves today. `waiting`: why the last that could have started didn't, or null. */
export interface MeetingRules { on: boolean; today: number; max: number; waiting: string | null }
/** GET /api/meetings/{id} */
export interface Meeting extends MeetingRow { material: string; turns: MeetingTurn[]; minutes: string | null; maxTokens: number; speaking: string | "minutes" | null }
/** The most a meeting may use; no cost: a model isn't set, or its price isn't known. */
export interface MeetingPlan { turns: number; maxTokens: number; maxCostUsd: number | null }

/** GET /api/bots/{id}/away: what happened since the last visit; null when there is nothing to tell. */
export interface Away {
  since: number;
  tasks: { done: number; failed: number; cancelled: number; items: { id: number; title: string | null; status: TaskStatus }[] };
  approvalsExpired: number;
  errors: number;
  newMessages: number;
  costUsd: number | null;
}

/** GET /api/health */
export interface Health {
  checkedAt: number;
  level: "ok" | "warn" | "bad";
  disk: { free: number; total: number } | null;
  mem: { available: number; total: number } | null;
  backup: { lastAt: number | null } | null; // null: updates are not set up
  telegram: { on: boolean; lastOkAt: number | null };
  warnings: ("disk_low" | "mem_low" | "backup_old" | "backup_failed" | "telegram_down" | "share_down")[];
  system?: boolean; // the System page is there
}

/** GET /api/load: bytes, and parts (0 to 1) of the machine's CPU. null: not known. */
export interface Took { now: number | null; avg: number | null; peak: number | null }
export interface Uses { mem: Took; cpu: Took }
export interface LoadBot extends Uses { id: string; name: string; busy: boolean; browser?: Uses | null }
export interface LoadPerson extends Uses {
  id: string; // a port, "" for this server
  name: string | null;
  me: boolean;
  live: boolean;
  tasks: number | null;
  chats: number | null;
  waiting: boolean;
  bots: LoadBot[] | null; // null: it didn't say
  line: [number, number][] | null;
  high: [number, number] | null; // bytes, when
}
export type LoadTip =
  | { rule: "ram"; days: number; from: number; to: number }
  | { rule: "memory"; times: number; low: number; lowAt: number }
  | { rule: "cpu"; percent: number; at: number }
  | { rule: "waits"; minutes: number }
  | { rule: "leftover"; bot: string; mem: number; minutes: number }
  | { rule: "heavy"; bot: string; percent: number };
export interface LoadView {
  at: number;
  hours: number;
  since: number | null;
  mem: { available: number; total: number } | null;
  cpu: number | null;
  disk: { free: number; total: number } | null;
  folders?: number | null; // bytes in the tasks' folders; null until they are measured
  warnings: Health["warnings"];
  pressure: { memory: number | null; cpu: number | null };
  limits: { margin: number; weight: number; low: number; memory: number; cpu: number; cpuBusy: number; waitMinutes: number };
  room: { places: number; why: "memory" | "cpu" | "turn" | "cap" | "first" | null; turn: string | null };
  sum: { free: number; committed: number; margin: number; kept: number; keptFor: string[]; left: number } | null;
  waits: Partial<Record<"memory" | "cpu" | "turn", number>>;
  caps: { all: number; bot: number; harness: number };
  people: LoadPerson[];
  other: Uses;
  unmatched: Uses;
  used: Uses;
  step: number;
  free: [number, number][];
  low: [number, number] | null;
  suggestions: LoadTip[];
  explains: string | null; // what a local model would be told; null: no model
}

/** /api/bots/{id}/prompts */
export interface Prompt { id: number; botId: string; name: string; text: string; updatedAt: number }

/** /api/events */
export type ServerEvent =
  | { type: "message"; message: Message; bot?: Bot }
  | { type: "page"; id: number } // written, found the same, or deleted
  | { type: "messageGone"; botId: string; id: number } // of a routine that had nothing to say
  | { type: "bot"; bot: Bot }
  | { type: "botDeleted"; botId: string }
  | { type: "draft"; botId: string; text: string }
  | { type: "status"; botId: string; working: boolean; status?: string; retryAt?: number | null; active?: number; thread?: number; run?: number }
  /** What a run does now, in one word: `run` is the message or the task it works on. */
  | { type: "activity"; bot: string; run: number; task: boolean; does: string; since: number }
  | { type: "harness_paused"; harness: string; until: number | null }
  | { type: "task"; id: number; bot: string; status: TaskStatus; thread?: number }
  | { type: "dismissed" } // failures were taken out of the Office
  | { type: "taskDraft"; id: number; bot: string; text: string }
  | { type: "budget"; botId: string; spentUsd: number; budgetUsd: number }
  | { type: "routine"; botId: string; id: string; enabled: boolean | null }
  | { type: "note"; id: number; run: number; task: boolean; botId: string; state: Note["state"] }
  /** Messages that changed thread, id -> its new one; empty: only a title came. */
  | { type: "threads"; moved: Record<string, number> }
  | { type: "settings" }
  | { type: "session" }
  | { type: "projects" }
  | { type: "pending" }
  | { type: "night" }
  | { type: "meal"; at: number } // a real feeder gave one (ADR 0030)
  | ({ type: "meeting"; state: MeetingRow["state"]; auto?: MeetingRow["auto"] } & MeetingAt)
  | { type: "ping" } // every 30 s: the stream is alive
  | { type: "resync" };

/** GET /api/update, and `state` of /api/version: deploy/update's phase. */
export interface UpdateState {
  phase: "idle" | "preparing" | "failed" | "up_to_date" | "armed" | "installing" | "done" | "rolling_back" | "rolled_back";
  commit: string | null;
  /** Why it failed or went back. */
  error?: string;
  /** Failed while preparing: the end of its log, for the user only. */
  log?: string;
  /** While preparing: how far the build and tests are, 0-100, rough. */
  progress?: number;
  /** Only from GET /api/update: the one that waits to install, whatever the phase. The newest 50 commits it brings, and how many in all; left out when git can't tell. */
  armed?: { commit: string; count?: number; commits?: { sha: string; subject: string }[] };
}
export interface VersionView {
  commit: string; // "dev" for a build by hand
  /** null: updates are off on this server. */
  update: { available: boolean; installed?: string; tip?: string; count?: number; commits?: { sha: string; subject: string }[]; checked_at: number; error?: string } | null;
  state: UpdateState | null;
  /** Tasks running now: an update's restart interrupts them. */
  running?: number;
}

/** GET /api/stats: sums of what the runs reported. Fields starting with `est` are estimates, the rest are measured. */
export interface StatSums {
  runs: number; input: number; output: number; cacheRead: number; cacheCreate: number | null;
  costUsd: number | null; costUnverifiedUsd: number | null; apiCalls: number | null; compactions: number | null;
}
export interface StatGroup extends StatSums { key: string; name: string }
export interface Spread { p50: number | null; p90: number | null }
export interface StatTask { id: number; bot: string; runs: number; apiCalls: number | null; toolCalls: number | null; peakContext: number | null; costUsd: number | null; tokens: number }
export interface StatSession { bot: string; task: number | null; runs: number; apiCalls: number | null; firstContext: number | null; peakContext: number | null; compactions: number | null; costUsd: number | null }
export interface RateReading { harness: string; window: string; at: number; utilization: number; resetsAt: number; status: string }
export interface Stats {
  from: number; to: number; total: StatSums; before: StatSums;
  groups: Record<"bot" | "model" | "harness" | "effort" | "project", StatGroup[]>;
  perTask: { tasks: number; apiCalls: Spread; toolCalls: Spread; costUsd: Spread; tokens: Spread; peakContext: Spread; top: StatTask[] };
  contextBuckets: { bucket: string; runs: number; costUsd: number | null }[];
  callsPast: { total: number; over100k: number; over150k: number; over200k: number; over250k: number };
  topSessions: StatSession[];
  tools: { tool: string; calls: number; resultBytes: number; estTokens: number }[];
  toolResultBytes: number;
  ends: { end: string; runs: number }[];
  odd: { zeroTokenRuns: number; partialRuns: number; retriedRuns: number; unknownCostRuns: number; noUsageRuns: number };
  rateLimits: RateReading[];
  suggestions: { id: string; text: string; evidence: Record<string, unknown> }[];
  router?: RouterStats; // absent on a server from before the router
}
export interface RouterGroup { key: string; tasks: number; costUsd: number; tokens: number; upPct: number }
export interface RouterStats {
  tasks: number; byLevel: RouterGroup[]; bySource: RouterGroup[]; tokensByModel: RouterGroup[];
  chains: number; chainsUp: number; chainsUpPct: number; estSavedUsd: number; estWastedUsd: number; estNetUsd: number; unpricedTasks: number;
  byKind?: { key: string; chains: number; successPct: number; escalated: number; rejected: number; avgCostUsd: number }[];
  shadow?: { tasks: number; changed: number; agreePct: number; estNowUsd: number; estShadowUsd: number; unpricedTasks: number;
    byKind: { key: string; tasks: number; changed: number; dearer: number; cheaper: number }[] };
  pricesVerified?: boolean;
}
export interface QuotaWindow { used: number; seenAt: number; stale: boolean; rejected: boolean }
export interface RouterPrice { model: string; input: number; output: number; cacheRead: number; cacheWrite: number; verified: boolean; source: string | null; override: boolean }
export interface RouterProposal {
  id: number; createdAt: number; state: string; target: string; from: string | null; to: string | null; reason: string;
  stats: { trial?: { tasks: number; changed: number }; error?: string } | null;
}

/** GET/PUT /api/router (user only). `line` is the 1-based line of `error` in `text`. */
export interface RouterView {
  text: string; saved: boolean; enabled: boolean; valid: boolean; error: string | null; line: number | null; warnings: string[]; defaults: string;
  week: { utilization: number; resetsAt: number } | null;
  // Router v2; an older server leaves them out.
  version?: number; shadow?: boolean;
  quota?: Record<string, Record<"five_hour" | "seven_day", QuotaWindow | null>>;
  prices?: RouterPrice[]; proposals?: RouterProposal[];
  history?: { id: number; source: string; note: string | null; createdAt: number }[];
  bots: { id: string; name: string; harness: string; routed: boolean; levels: Record<string, { model: string; effort: string | null }> }[];
}

/** GET /api/backups (user only). `dir` is a folder name, never a path. */
export interface BackupItem { name: string; kind: "auto" | "manual" | "pre-restore" | "uploaded"; size: number; createdAt: number; attachments: boolean; encrypted: boolean }
export interface BackupList {
  dir: string;
  items: BackupItem[];
  last: { at: number | null; ok: boolean | null; error: string | null };
  next: number | null;
  lastRestore: { at: number; ok: boolean; error: string | null; source: string } | null;
  disk: { free: number; total: number };
}
/** POST /api/backups/{name}/check: the dry run. `blockers` non empty = it can't be restored now. */
export interface BackupReport {
  ok: boolean; createdAt: number; commit: string; attachments: boolean;
  counts: { bots: number; messages: number; tasks: number; routines: number; memories: number; files: number; bytes: number };
  diff: { botsAdded: string[]; botsRemoved: string[]; messages: number };
  neutralize: { queuedTasks: number; queuedMessages: number; telegramPending: number; telegramIn: number };
  disk: { need: number; free: number };
  blockers: string[];
}

/** One thing left for the user (ADR 0026). `until` in the future: put off to `day` (YYYY-MM-DD on the server). `about`: the
 *  request it came from, and the chat it was written in. `chat`: the message "Do" sent. */
export interface PendingItem {
  id: number; botId: string; title: string; state: "open" | "doing" | "done" | "dropped"; until: number | null; day: string | null;
  thread: number | null; about: { botId: string; title: string } | null; chat: { botId: string; messageId: number } | null; createdAt: number; updatedAt: number;
}
/** A rule the user gave a Bot in the Office. `line`: as it is in the Bot's MEMORY.md; `there`: it still is, word for word. */
export interface Rule { id: number; kind: "keep" | "change"; text: string; line: string; there: boolean; at: number }
export interface RulesView { max: number; rules: Rule[] }
/** An approval for a whole request that still holds. */
export interface Grant { id: number; botId: string; thread: number; title: string; until: number }
export type PendingAct = { action: "do"; /** The Bot that does it; without, the one that wrote it. */ to?: string } | { action: "drop" | "done" | "reopen" } | { action: "later"; until: string };

/** GET /api/milestones: how many so far, and when the n-th one ended (null: not yet). */
export interface Milestone { count: number; marks: { n: number; at: number | null }[] }
export interface Milestones { jobs: Milestone; reviews: Milestone }

/** GET /api/ended: the jobs of all the Bots that ended in a day. `from`: when it begins. */
export interface Ended { from: number; done: number; failed: number }

/** GET /api/bots/:id/week: its tasks that ended in the last 7 days, and what its runs used, chats too. */
export interface Week { done: number; failed: number; usage: UsageRow[] }

/** GET /api/pages: a page a Bot keeps. `at`: the last time it wrote it, also the same as before; `versions`: from the newest, `at` when it changed. */
export interface Page { id: number; bot: string; name: string; at: number; versions: { n: number; at: number; bytes: number }[] }

/** GET /api/deliveries: a file a Bot named in an answer. `id`: that answer, in the chat of `chat`; `bot`: who made it. */
export interface Delivery {
  id: number; at: number; bot: string; chat: string; thread: number; task: { id: number; title: string | null } | null;
  name: string; area: string; path: string; size: number | null; state: "ok" | "gone" | "big";
}
