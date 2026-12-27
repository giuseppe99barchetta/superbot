import type { Message } from "./types.ts";
import { inDesktop } from "./desktop.ts";

export type Resource = { bot: string; area: string; path: string };
/** One step of a workflow; `after`: the step it waits for, -1 for none. */
export type Step = { instruction: string; bot: string; after: number };
/** A project on the server. `requests`, `lastAt` and `costUsd` are counted there. */
export type Project = {
  id: string; name: string; folder: string | null; notes: string; bots: string[]; files: Resource[]; plan: Step[] | null;
  archivedAt: number | null; revision: number; createdAt: number; updatedAt: number; requests: number; lastAt: number | null; costUsd: number | null;
  pushFree?: boolean; // its plain pushes don't count as something to ask (ADR 0040)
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
 *  another chat still names it where it was made. `bot`: whose it is when it doesn't. Or a Bot's page, as `botctl page put` prints it. */
function saved(path: string, bot: string): Resource | null {
  const page = /^\/pages\/(\d+\/[^/]+\.html)$/.exec(path);
  if (page) return { bot, area: "pages", path: page[1] };
  const hit = /(?:\/bots\/([^/]+))?\/attachments\/([a-f0-9]{32}\/[^/]+)$/.exec(path);
  return hit && { bot: hit[1] ?? bot, area: "attachments", path: hit[2] };
}

/** The lines of a Bot's text that name a saved file, by the same rule as the server's deliveries: a line of its own, not in a code block or a quote. */
function fileLines(text: string, bot: string) {
  const found: { start: number; end: number; res: Resource }[] = [];
  let fence = "";
  for (const { 0: line, index } of text.matchAll(/^.*$/gm)) {
    const t = line.trimStart(), indented = line.length - t.length > 3;
    if (!indented && fence) { if (t.startsWith(fence)) fence = ""; }
    else if (!indented) fence = ["```", "~~~"].find((f) => t.startsWith(f)) ?? "";
    const res = !indented && !fence && t.startsWith("File path:") && saved(t.slice(10).trim(), bot);
    if (res) found.push({ start: index, end: index + line.length, res });
  }
  return found;
}

/** The same, each with the "Attachment: name" line over it, if the app wrote one. */
function fileBlocks(text: string) {
  return fileLines(text, "").map(({ start, end, res }) => {
    const over = /(?<=^|\n)Attachment: ([^\r\n]*)\r?\n$/.exec(text.slice(0, start));
    return { start: over?.index ?? start, end, name: over?.[1] || res.path.split("/")[1] };
  });
}

export function attachments(text: string, bot: string): Resource[] {
  return fileLines(text, bot).map((f) => f.res);
}

/** The uploads at the end of a text are the app's, whatever Markdown is open before them: apart from the rest, which keeps its exact characters. */
function uploadsAtEnd(text: string) {
  const atts: string[] = [];
  for (let m; (m = /(^|\n)(Attachment: [^\r\n]*\r?\nFile path: (?:[^\r\n]*\/attachments\/[a-f0-9]{32}\/[^/\r\n]+|\/pages\/\d+\/[^/\r\n]+\.html))\r?\n?$/.exec(text)); ) {
    atts.unshift(m[2] + "\n");
    text = text.slice(0, m.index + m[1].length).replace(/\n\n$/, "");
  }
  return { text, atts };
}

/** The text without the lines of saved files; everything else stays. */
export function withoutFiles(text: string) {
  return fileBlocks(text).reverse().reduce((t, b) => t.slice(0, b.start) + t.slice(b.end).replace(/^\r?\n/, ""), text);
}

/** For a title, a quote, reading aloud: the words, or the files' names when there are none. */
export function plainText(text: string) {
  const end = uploadsAtEnd(text), rest = withoutFiles(end.text).trim();
  const names = [...fileBlocks(end.text), ...fileBlocks(end.atts.join(""))].map((b) => b.name);
  return (rest !== "[da Telegram]" && rest) || names.join(", ") || rest;
}

/** A draft as its field shows it: the words, and the file blocks apart. `joinDraft` puts them back, at the end. */
export function splitDraft(draft: string, bot = "") {
  const end = uploadsAtEnd(draft);
  let text = end.text;
  const atts: string[] = [];
  for (const b of fileBlocks(end.text).reverse()) {
    const rest = text.slice(b.end), last = rest === "" || rest === "\n";
    text = text.slice(0, b.start) + (last ? "" : rest.replace(/^\n/, ""));
    if (last) text = text.replace(/\n\n$/, "");
    atts.unshift(end.text.slice(b.start, b.end) + "\n");
  }
  atts.push(...end.atts);
  return { text, atts, items: parseAttachments(atts.join(""), bot).items };
}
export const joinDraft = (text: string, atts: string[]) => atts.reduce((d, a) => (d ? `${d}\n\n${a}` : a), text);

/** A draft about a Bot's page: its line goes with the files, in place of another page's, and `words` over what is written.
 *  The words an earlier press put there go away: they were about what was on show then. */
export function aboutPage(draft: string, page: { id: number; name: string }, words = "") {
  const { text, atts } = splitDraft(draft), rest = text.replace(/^Bring back version \d+ of this page\.\s*/, "");
  const line = `Attachment: ${page.name}\nFile path: /pages/${page.id}/${page.name.replaceAll("/", "-")}.html\n`; // as `link` in the server's pages.rs
  return joinDraft(words && rest ? `${words}\n\n${rest}` : words || rest, [...atts.filter((a) => !/^File path: \/pages\//m.test(a)), line]);
}
export const bringBack = (n: number) => `Bring back version ${n} of this page.`;

export type Attached = { name: string; res?: Resource };

/** What opens over the chat, by file name; null: it only downloads. No svg: it would not render through the files endpoint and can hold script. */
export const viewKind = (name: string) => (/\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(name) ? "image" : /\.(md|markdown)$/i.test(name) ? "markdown" : /\.html?$/i.test(name) ? "html" : null);

/** An HTML file as it is shown, in an iframe with `sandbox=""`: no script, nothing loaded from anywhere. The file is in a second frame: the policy
 *  of the page around it also stops where a click on a link would take that frame. A policy doesn't stop two things, so they are changed in the file:
 *  `<link rel=prerender>`, and the connection a browser opens for a frame's address before it refuses it. */
export const staticHtml = (content: string) => `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"><style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style><iframe sandbox="" title="Document" srcdoc="${
  content.replace(/<(link|iframe|frame)(?=[\s/>])/gi, (_, tag: string) => HARMLESS[tag.toLowerCase()]).replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe>`;
/** `basefont` does nothing, and is parsed as `link` is: with an unknown tag the rest of the page would end up inside it. For frames an empty address
 *  put first wins over the file's own; the slash keeps a `=` after it from giving it a value. */
const HARMLESS: Record<string, string> = { link: "<basefont", iframe: "<iframe srcdoc/", frame: "<frame src/" };
/** Has it anything to run: a script, or an `onclick` and the like? A guess on the text; wrong, it only shows a button too many. */
export const hasScripts = (content: string) => /<script[\s/>]|[\s"'/]on[a-z]{3,}\s*=/i.test(content);
/** The logic of a live page, as the Bots are told to write it. */
const LOGIC = /<script\s+type=["']?text\/logic["']?\s*>/i;
/** A live page (ADR 0043): it has a logic, a filter or an order in our own format, and no other script. With one, it is a page like the others. */
export function isLive(content: string) {
  const [first, ...rest] = content.split(LOGIC), html = first + rest.map((r) => { const end = r.search(/<\/script/i); return end < 0 ? "" : r.slice(end + 9); }).join("");
  return (rest.length > 0 || /<(input|select|th)\b[^<]*?\sdata-(filter|sort)\b/i.test(html)) && !hasScripts(html);
}
/** Where "Run scripts" is offered: browsers that can take the network away from a page. The frame checks it again (public/frame.html). Not in the
 *  desktop app: its shell opens addresses in the browser, a way out. No `userAgentData` (Safari, Firefox, plain HTTP): no. */
export function canRunHtml() {
  const brands = (navigator as { userAgentData?: { brands: { brand: string; version: string }[] } }).userAgentData?.brands;
  return !inDesktop() && !!brands?.some((b) => b.brand === "Chromium" && Number(b.version) >= 160);
}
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

export function branchContext(messages: Message[], id: number) {
  const end = messages.findIndex(m => m.id === id);
  if (end < 0) return "";
  return messages.slice(Math.max(0, end - 19), end + 1).map(m => `${m.role}: ${m.text}`).join("\n\n").slice(-50000);
}

export function fileUrl(file: Resource) {
  if (file.area === "pages") return `/api/pages/${file.path.split("/")[0]}`; // its newest version
  const params = new URLSearchParams({area:file.area, path:file.path});
  return `/api/bots/${encodeURIComponent(file.bot)}/files?${params}`;
}
