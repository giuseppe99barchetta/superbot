import type { Message } from "./types.ts";

export type Resource = { bot: string; area: string; path: string };
/** One step of a workflow; `after`: the step it waits for, -1 for none. */
export type Step = { instruction: string; bot: string; after: number };
/** A project on the server. `requests`, `lastAt` and `costUsd` are counted there. */
export type Project = {
  id: string; name: string; folder: string | null; notes: string; bots: string[]; files: Resource[]; plan: Step[] | null;
  archivedAt: number | null; revision: number; createdAt: number; updatedAt: number; requests: number; lastAt: number | null; costUsd: number | null;
};

/** The projects this browser kept before they were on the server (ADR 0023), with their workflow, as they are: the server
 *  judges them. Only read: the keys stay as they were. `unread` names what can't be read. */
export function oldProjects(get: (key: string) => string | null): { projects: Record<string, unknown>[]; unread: string[] } {
  // null: not there. undefined: there but unreadable, or the browser refuses to tell.
  const parse = (key: string) => { try { const text = get(key); return text === null ? null : JSON.parse(text) ?? undefined; } catch { return undefined; } };
  const all = parse("projects.v1");
  if (all === null) return { projects: [], unread: [] };
  if (!Array.isArray(all)) return { projects: [], unread: ["the projects"] };
  const unread: string[] = [], projects: Record<string, unknown>[] = [];
  all.forEach((p, i) => {
    if (!p || typeof p !== "object" || Array.isArray(p)) return void unread.push(`project ${i + 1}`);
    const plan = typeof p.name === "string" ? parse(`plan:${p.name}`) : null;
    if (plan !== null && !Array.isArray(plan)) unread.push(`the workflow of “${p.name}”`);
    projects.push({ ...p, plan: plan ?? null });
  });
  return { projects, unread };
}

/** What the server made of one of them. */
export type Imported = { outcome: "created" | "merged" | "separate" | "already"; project: Project; skipped: { files: number; tasks: number; steps: number } };
/** What to say of one that came in, besides that it did. */
export function importNews(name: string, { outcome, project, skipped }: Imported): string[] {
  const left = (["files", "tasks", "steps"] as const).filter((k) => skipped[k]).map((k) => `${skipped[k]} ${skipped[k] === 1 ? k.slice(0, -1) : k}`);
  return [
    ...(outcome === "separate" ? [`“${name}” was already on the server with other notes or another workflow: the one from this browser is “${project.name}”.`] : []),
    ...(left.length ? [`Not taken from “${name}”, because they are gone or not valid: ${left.join(", ")}. This browser still has them.`] : []),
  ];
}

export function codeBlocks(m: Message) {
  return [...m.text.matchAll(/^```([\w+-]*)[^\n]*\n([\s\S]*?)^```\s*$/gm)].map((hit, i) => ({
    name: `message-${m.id}-${i + 1}.${hit[1] || "txt"}`, text: hit[2]
  }));
}

/** A file the app or a Bot saved, from its path: `…/bots/<Bot>/attachments/<id>/<name>`. The path tells whose it is: an answer that reaches
 *  another chat still names it where it was made. `bot`: whose it is when it doesn't. */
function saved(path: string, bot: string): Resource | null {
  const hit = /(?:\/bots\/([^/]+))?\/attachments\/([a-f0-9]{32}\/[^/]+)$/.exec(path);
  return hit && { bot: hit[1] ?? bot, area: "attachments", path: hit[2] };
}

/** The files a Bot's answer names, by the same rule as the server's deliveries: a line of its own, not in a code block or a quote. */
export function attachments(text: string, bot: string): Resource[] {
  const found: Resource[] = [];
  let fence = "";
  for (const line of text.split(/\r?\n/)) {
    const t = line.trimStart(), indented = line.length - t.length > 3;
    if (!indented && fence) { if (t.startsWith(fence)) fence = ""; }
    else if (!indented) fence = ["```", "~~~"].find((f) => t.startsWith(f)) ?? "";
    const file = !indented && !fence && t.startsWith("File path:") && saved(t.slice(10).trim(), bot);
    if (file) found.push(file);
  }
  return found;
}

export type Attached = { name: string; res?: Resource };

/** What opens over the chat, by file name; null: it only downloads. No svg: it would not render through the files endpoint and can hold script. */
export const viewKind = (name: string) => (/\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(name) ? "image" : /\.(md|markdown)$/i.test(name) ? "markdown" : /\.html?$/i.test(name) ? "html" : null);

/** An HTML file as it is shown, in an iframe with `sandbox=""`: no script, nothing loaded from anywhere. */
export const staticHtml = (content: string) => `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">${content}`;
const ATT = /^\s*Attachment:[ \t]*(.*?)\s*$/, PATH = /^\s*File path:[ \t]*(.+?)\s*$/;
/** Splits a sent message into what the user typed and the files the composer added for the Bot ("Attachment: name" + "File path: ..."; a lone
 *  path under /attachments/ too). Only files the app saved (/attachments/<id>/<file>) get a `res`, so the file endpoint can serve them. */
export function parseAttachments(text: string, bot = ""): { text: string; items: Attached[] } {
  const lines = text.split(/\r?\n/), keep: string[] = [], items: Attached[] = [];
  for (let i = 0; i < lines.length; i++) {
    const a = ATT.exec(lines[i]), path = PATH.exec(a ? lines[i + 1] ?? "" : lines[i]);
    const res = path && saved(path[1], bot);
    if (!path || (!a && !res)) { keep.push(lines[i]); continue; }
    if (a) i++;
    items.push({ name: a?.[1] || path[1].split("/").at(-1)!, ...(res && { res }) });
  }
  return { text: keep.join("\n").trim(), items };
}

/** What the user typed: the attachment lines are not shown (the preview or chip is). */
export const userText = (text: string) => parseAttachments(text).text;

export function branchContext(messages: Message[], id: number) {
  const end = messages.findIndex(m => m.id === id);
  if (end < 0) return "";
  return messages.slice(Math.max(0, end - 19), end + 1).map(m => `${m.role}: ${m.text}`).join("\n\n").slice(-50000);
}

export function fileUrl(file: Resource) {
  const params = new URLSearchParams({area:file.area, path:file.path});
  return `/api/bots/${encodeURIComponent(file.bot)}/files?${params}`;
}
