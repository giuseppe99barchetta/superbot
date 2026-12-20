// Recall (spec 24): what a source reference looks like, and the few places the app turns one into a button.
// A ref names a source the server indexed; the server decides what the caller may read. Never an href, never HTML from a ref.

const ID = "[A-Za-z0-9_-]{1,40}", SEG = "[A-Za-z0-9._-]{1,120}";
const KNOWN = new RegExp(`^(?:chat:${ID}:\\d{1,12}|(?:mem:${ID}|user|task:\\d{1,12}|att:${ID}/${SEG}/${SEG}|file:${SEG}(?:/${SEG})+)#L\\d{1,9}-\\d{1,9})$`);
/** True only for a ref of the server's grammar: no `..` segment, no URL, no scheme. */
export const isRef = (s: string) => KNOWN.test(s) && !s.split(/[/#]/).some((p) => p === "..");

const LOOSE = /(^|[^A-Za-z0-9_./:#-])((?:chat|mem|user|task|att|file)[:#][A-Za-z0-9_./:#-]{0,300}[A-Za-z0-9])(?![A-Za-z0-9_/-])/g;
const button = (r: string) => `<button type="button" class="ref" data-ref="${r}" title="Open this source">${r}</button>`;

/** Rendered Markdown in, the same with each valid ref in a Bot's text as a button. Not inside a link or a code block. */
export function linkRefs(html: string): string {
  let skip = 0;
  return html.split(/(<[^>]*>)/).map((part) => {
    if (part.startsWith("<")) {
      const m = /^<(\/?)(a|pre)[\s>]/i.exec(part);
      if (m) skip += m[1] ? -1 : 1;
      return part;
    }
    return skip > 0 ? part : part.replace(LOOSE, (all, pre: string, r: string) => (isRef(r) ? pre + button(r) : all));
  }).join("");
}

/** Where a ref leads: a chat message or a task has a view of its own; everything else opens in the excerpt panel. */
export function target(r: string): { chat: { bot: string; id: number } } | { task: number } | null {
  const c = /^chat:([^:]+):(\d+)$/.exec(r);
  if (c) return { chat: { bot: c[1], id: Number(c[2]) } };
  const t = /^task:(\d+)#L/.exec(r);
  return t ? { task: Number(t[1]) } : null;
}

export const KIND: Record<string, string> = { chat: "Chat", memory: "Memory", user: "About you", task: "Task", attachment: "Attachment", file: "File" };
export interface RecallHit { n: number; ref: string; kind: string; title: string; botId?: string; at: number; snippet: string; untrusted: boolean; visibleTo: string[] }
export interface RecallResult { hits: RecallHit[]; took: number; indexing: boolean }
export interface RecallOpen { ref: string; kind: string; title: string; botId?: string | null; at: number; text: string; prev: string | null; next: string | null; untrusted: boolean }
export interface RecallStatus {
  enabled: boolean; indexing?: boolean; progress?: number; bytes?: number; lastScan?: number | null;
  dropped?: { secret: number; toobig: number; deny: number };
  sources?: Record<string, { n: number; chunks: number }>;
  roots?: { label: string; scope: string; files: number; chunks: number }[];
  usage?: Record<string, { calls: number; bytesOut: number; bytesSrc: number }>;
}

/** Who may see a hit, in words. `name` turns a Bot id into its name. */
export function visibleText(v: string[], name: (id: string) => string): string {
  if (v.includes("*")) return "Every Bot";
  if (v.length === 1 && v[0] === "user") return "Only you";
  return "Only " + v.map((x) => (x === "user" ? "you" : name(x))).join(", ");
}
/** Saved reading, an estimate: a source not read in full, at about 4 characters a token. */
export const savedTokens = (u: { bytesOut: number; bytesSrc: number }) => Math.max(0, Math.round((u.bytesSrc - u.bytesOut) / 4));
