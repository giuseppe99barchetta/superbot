// The command palette's brain, pure: the list of commands (from what the store already holds) and the fuzzy search.
import type { Bot, Task } from "./types.ts";
import type { SearchAll } from "./api.ts";
import { when } from "./format.ts";

export type Group = "Bots" | "Views" | "Actions" | "Messages" | "Tasks" | "Memories";
export interface Item { id: string; group: Group; label: string; run: () => unknown; /** What the search reads, if not the label: an approval is found by its command, not by the Bot it belongs to. */ match?: string; /** A server hit's text; the hit is between U+E000 and U+E001. Show it as text (see `parts`), never as HTML. */ snippet?: string; sub?: string }
/** What the palette needs from the app: data it already has, and what each command does. */
export interface Ctx {
  bots: Bot[];
  /** Open cards waiting for the user (approvals only are listed). */
  cards: { id: number; botId: string; title: string; approval?: boolean }[];
  board: Task[] | null;
  /** The open Bot's unsent text, when "Save message as prompt…" is possible. */
  save?: () => unknown;
  chat(id: string, mid?: number): unknown;
  /** The Bot's panel, on its Memory tab. */
  memory(botId: string): unknown;
  view(v: "chat" | "decisions" | "tasks" | "bridge" | "office" | "search" | "workspace" | "now"): unknown;
  /** The Office is on. */
  office?: boolean;
  settings(): unknown;
  stop(botId: string): unknown;
  answer(botId: string, id: number, option: number): unknown;
  task(id: number): unknown;
  newBot(): unknown;
  /** The server has a password, so the user can hold one. */
  meeting?: () => unknown;
  theme(): unknown;
}

/** Lower case, no accents: "perché" is "perche". */
export const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const wordStart = (l: string, i: number) => i === 0 || /[^a-z0-9]/.test(l[i - 1]);

/** null: not a match (the letters must appear in order). Higher is better: a run of the letters beats scattered ones,
 *  a word's start beats the middle, gaps cost a little. */
export function score(query: string, label: string): number | null {
  const q = norm(query).replace(/\s+/g, ""), l = norm(label);
  if (!q) return 0;
  const at = l.indexOf(q);
  if (at >= 0) return 100 + (at === 0 ? 50 : wordStart(l, at) ? 30 : 0) - at / 100;
  let pos = -1, s = 0;
  for (const ch of q) {
    // the next word start with this letter, if it is close; else the next occurrence
    let i = l.indexOf(ch, pos + 1);
    if (i < 0) return null;
    for (let j = i; j < Math.min(l.length, i + 4) && !wordStart(l, i); j = l.indexOf(ch, j + 1)) { if (j < 0) break; if (wordStart(l, j)) { i = j; break; } }
    s += (wordStart(l, i) ? 5 : 0) + (i === pos + 1 ? 3 : 0) - (i - pos - 1) * 0.5;
    pos = i;
  }
  return s;
}

const GROUPS: Group[] = ["Bots", "Views", "Actions"];

export function items(c: Ctx): Item[] {
  const out: Item[] = [];
  // The Sidebar's order: the lead first, the visible ones, then the hidden ones.
  const bots = [...c.bots.filter((b) => b.primary), ...c.bots.filter((b) => !b.primary && !b.hidden), ...c.bots.filter((b) => !b.primary && b.hidden)];
  for (const b of bots) out.push({ id: `chat:${b.id}`, group: "Bots", label: `Open chat: ${b.name}${b.hidden ? " (hidden)" : ""}`, match: b.name, run: () => c.chat(b.id) });
  out.push({ id: "v:chat", group: "Views", label: "Chat", run: () => c.view("chat") }, { id: "v:decisions", group: "Views", label: "Bridge: decisions", match: "Decisions Today Needs you approvals Bridge", run: () => c.view("decisions") },
    { id: "v:bridge", group: "Views", label: "Bridge", match: "Bridge Team map day", run: () => c.view("bridge") }, { id: "v:now", group: "Views", label: "Bridge: what's happening now", match: "What's happening now queue routines update Bridge", run: () => c.view("now") }, { id: "v:search", group: "Views", label: "Search chats", run: () => c.view("search") },
    { id: "v:workspace", group: "Views", label: "Workspace", run: () => c.view("workspace") },
    { id: "v:tasks", group: "Views", label: "Bridge: tasks", match: "Tasks Bridge", run: () => c.view("tasks") }, { id: "v:settings", group: "Views", label: "Settings", run: () => c.settings() });
  if (c.office) out.push({ id: "v:office", group: "Views", label: "Office", run: () => c.view("office") });
  const name = (id: string) => c.bots.find((b) => b.id === id)?.name ?? "Bot";
  for (const b of c.bots) if (b.working || b.active > 0) out.push({ id: `stop:${b.id}`, group: "Actions", label: `Stop ${b.name}`, match: b.name, run: () => c.stop(b.id) });
  for (const k of c.cards) if (k.approval) {
    out.push({ id: `ok:${k.id}`, group: "Actions", label: `Approve: ${k.title} — ${name(k.botId)}`, match: `Approve ${k.title}`, run: () => c.answer(k.botId, k.id, 0) },
      { id: `no:${k.id}`, group: "Actions", label: `Deny: ${k.title} — ${name(k.botId)}`, match: `Deny ${k.title}`, run: () => c.answer(k.botId, k.id, 1) });
  }
  for (const t of [...(c.board ?? [])].sort((a, b) => b.id - a.id).slice(0, 50))
    out.push({ id: `task:${t.id}`, group: "Actions", label: `Go to task #${t.id} ${t.title || t.text || ""}`.trim(), run: () => c.task(t.id) });
  out.push({ id: "new", group: "Actions", label: "New Bot", run: () => c.newBot() }, { id: "theme", group: "Actions", label: "Toggle theme", run: () => c.theme() });
  if (c.meeting) out.push({ id: "meeting", group: "Actions", label: "Ask in a meeting…", match: "Meeting ask Bots together minutes", run: c.meeting });
  if (c.save) out.push({ id: "save", group: "Actions", label: "Save message as prompt…", run: c.save });
  return out;
}

/** Stopping a Bot is offered to who asks for it: "stop", or its name in full. A few letters that happen to be in it don't. */
export const isStop = (i: Item) => i.id.startsWith("stop:");
const asksStop = (query: string, name: string) => { const q = norm(query), n = norm(name); return q === n || (q.startsWith("stop") && n.includes(q.slice(4).trim())); };

/** Empty query: the Bots and the approvals. Else the best 50; `#123` is always offered first, a Stop always last. */
export function search(all: Item[], query: string, c: Pick<Ctx, "task">): Item[] {
  const q = query.trim();
  if (!q) return all.filter((i) => i.group === "Bots" || /^(ok|no):/.test(i.id));
  const hit = /^#(\d+)$/.exec(q);
  const direct: Item[] = hit ? [{ id: `task:${hit[1]}`, group: "Actions", label: `Go to task #${hit[1]}`, run: () => c.task(+hit[1]) }] : [];
  const ranked = all.filter((i) => !isStop(i) && !direct.some((d) => d.id === i.id)).map((i) => ({ i, s: score(q, i.match ?? i.label) })).filter((x): x is { i: Item; s: number } => x.s !== null)
    .sort((a, b) => b.s - a.s || GROUPS.indexOf(a.i.group) - GROUPS.indexOf(b.i.group)).map((x) => x.i);
  return [...[...direct, ...ranked].slice(0, 50), ...all.filter((i) => isStop(i) && asksStop(q, i.match!))];
}

/** A snippet in pieces: what is plain and what was hit. Text only, so a `<script>` in a message stays text. */
export function parts(s: string): { t: string; hit: boolean }[] {
  return s.split("\uE000").flatMap((chunk, i) => {
    const [a, ...rest] = chunk.split("\uE001");
    return i === 0 ? [{ t: chunk.replaceAll("\uE001", ""), hit: false }] : [{ t: a, hit: true }, { t: rest.join(""), hit: false }];
  }).filter((x) => x.t);
}
export const plain = (s: string) => parts(s).map((x) => x.t).join("");

/** The server's answer as items, in the order Messages, Tasks, Memories. */
export function remote(res: SearchAll, c: Pick<Ctx, "bots" | "chat" | "task" | "memory">): Item[] {
  const name = (id: string) => c.bots.find((b) => b.id === id)?.name ?? "Bot";
  return [
    ...res.messages.map((m): Item => ({ id: `m:${m.id}`, group: "Messages", label: name(m.botId), sub: when(m.at), snippet: m.snippet, run: () => c.chat(m.botId, m.id) })),
    ...res.tasks.map((t): Item => ({ id: `t:${t.id}`, group: "Tasks", label: `#${t.id} ${t.title ?? ""}`.trim(), sub: name(t.bot), snippet: t.snippet, run: () => c.task(t.id) })),
    ...res.memories.map((m): Item => ({ id: `mem:${m.botId}:${m.line}`, group: "Memories", label: `${name(m.botId)} · memory, line ${m.line}`, snippet: m.snippet, run: () => c.memory(m.botId) })),
  ];
}
