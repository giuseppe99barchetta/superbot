// The command palette's brain, pure: the list of commands (from what the store already holds) and the fuzzy search.
import type { Bot, Task } from "./types.ts";

export type Group = "Bots" | "Views" | "Actions";
export interface Item { id: string; group: Group; label: string; run: () => unknown; /** What the search reads, if not the label: an approval is found by its command, not by the Bot it belongs to. */ match?: string }
/** What the palette needs from the app: data it already has, and what each command does. */
export interface Ctx {
  bots: Bot[];
  /** Open cards waiting for the user (approvals only are listed). */
  cards: { id: number; botId: string; title: string; approval?: boolean }[];
  board: Task[] | null;
  /** The open Bot's unsent text, when "Save message as prompt…" is possible. */
  save?: () => unknown;
  chat(id: string): unknown;
  view(v: "chat" | "inbox" | "tasks" | "team" | "search" | "workspace"): unknown;
  settings(): unknown;
  stop(botId: string): unknown;
  answer(botId: string, id: number, option: number): unknown;
  task(id: number): unknown;
  newBot(): unknown;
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
  out.push({ id: "v:chat", group: "Views", label: "Chat", run: () => c.view("chat") }, { id: "v:inbox", group: "Views", label: "Today", match: "Today Needs you approvals", run: () => c.view("inbox") },
    { id: "v:team", group: "Views", label: "Team", run: () => c.view("team") }, { id: "v:search", group: "Views", label: "Search chats", run: () => c.view("search") },
    { id: "v:workspace", group: "Views", label: "Workspace", run: () => c.view("workspace") },
    { id: "v:tasks", group: "Views", label: "Tasks", run: () => c.view("tasks") }, { id: "v:settings", group: "Views", label: "Settings", run: () => c.settings() });
  const name = (id: string) => c.bots.find((b) => b.id === id)?.name ?? "Bot";
  for (const b of c.bots) if (b.working || b.active > 0) out.push({ id: `stop:${b.id}`, group: "Actions", label: `Stop ${b.name}`, run: () => c.stop(b.id) });
  for (const k of c.cards) if (k.approval) {
    out.push({ id: `ok:${k.id}`, group: "Actions", label: `Approve: ${k.title} — ${name(k.botId)}`, match: `Approve ${k.title}`, run: () => c.answer(k.botId, k.id, 0) },
      { id: `no:${k.id}`, group: "Actions", label: `Deny: ${k.title} — ${name(k.botId)}`, match: `Deny ${k.title}`, run: () => c.answer(k.botId, k.id, 1) });
  }
  for (const t of [...(c.board ?? [])].sort((a, b) => b.id - a.id).slice(0, 50))
    out.push({ id: `task:${t.id}`, group: "Actions", label: `Go to task #${t.id} ${t.title || t.text || ""}`.trim(), run: () => c.task(t.id) });
  out.push({ id: "new", group: "Actions", label: "New Bot", run: () => c.newBot() }, { id: "theme", group: "Actions", label: "Toggle theme", run: () => c.theme() });
  if (c.save) out.push({ id: "save", group: "Actions", label: "Save message as prompt…", run: c.save });
  return out;
}

/** Empty query: the Bots and what is active now. Else the best 50; `#123` is always offered first. */
export function search(all: Item[], query: string, c: Pick<Ctx, "task">): Item[] {
  const q = query.trim();
  if (!q) return all.filter((i) => i.group === "Bots" || /^(stop|ok|no):/.test(i.id));
  const hit = /^#(\d+)$/.exec(q);
  const direct: Item[] = hit ? [{ id: `task:${hit[1]}`, group: "Actions", label: `Go to task #${hit[1]}`, run: () => c.task(+hit[1]) }] : [];
  const ranked = all.filter((i) => !direct.some((d) => d.id === i.id)).map((i) => ({ i, s: score(q, i.match ?? i.label) })).filter((x): x is { i: Item; s: number } => x.s !== null)
    .sort((a, b) => b.s - a.s || GROUPS.indexOf(a.i.group) - GROUPS.indexOf(b.i.group)).map((x) => x.i);
  return [...direct, ...ranked].slice(0, 50);
}
