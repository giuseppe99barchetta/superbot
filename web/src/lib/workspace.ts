import type { Message } from "./types.ts";

export type Resource = { bot: string; area: string; path: string };
export type Project = { name: string; bots: string[]; files: Resource[]; tasks: number[]; memory?:string };

export type Recipient = { bot: string; clientId: string };
export async function deliver(body: string, recipients: Recipient[], send: (id:string, text:string, answer:undefined, clientId:string)=>Promise<unknown>) {
  const results = await Promise.allSettled(recipients.map(async ({bot,clientId}) => {
    const message = await send(bot,body,undefined,clientId) as {id:number;botId:string};
    if (typeof message?.id !== "number" || message.botId !== bot) throw Error("No confirmation");
  }));
  return recipients.filter((_,i) => results[i].status === "rejected");
}

export function readProjects(): Project[] {
  try {
    const data = JSON.parse(localStorage.getItem("projects.v1") ?? "[]");
    return data.filter((p: Project) => typeof p?.name === "string" && Array.isArray(p.bots) && Array.isArray(p.files) && Array.isArray(p.tasks));
  } catch { return []; }
}

export function codeBlocks(m: Message) {
  return [...m.text.matchAll(/^```([\w+-]*)[^\n]*\n([\s\S]*?)^```\s*$/gm)].map((hit, i) => ({
    name: `message-${m.id}-${i + 1}.${hit[1] || "txt"}`, text: hit[2]
  }));
}

export function attachments(text: string, bot: string): Resource[] {
  return [...text.matchAll(/^File path: [^\r\n]*\/attachments\/([a-f0-9]{32}\/[\w.-]+)$/gm)]
    .map(hit => ({ bot, area: "attachments", path: hit[1] }));
}

export type Attached = { name: string; res?: Resource };
const ATT = /^\s*Attachment:[ \t]*(.*?)\s*$/, PATH = /^\s*File path:[ \t]*(.+?)\s*$/, OURS = /\/attachments\/([a-f0-9]{32})\/([^/]+)$/;
/** Splits a sent message into what the user typed and the files the composer added for the Bot ("Attachment: name" + "File path: ..."; a lone
 *  path under /attachments/ too). Only files the app saved (/attachments/<id>/<file>) get a `res`, so the file endpoint can serve them. */
export function parseAttachments(text: string, bot = ""): { text: string; items: Attached[] } {
  const lines = text.split(/\r?\n/), keep: string[] = [], items: Attached[] = [];
  for (let i = 0; i < lines.length; i++) {
    const a = ATT.exec(lines[i]), path = PATH.exec(a ? lines[i + 1] ?? "" : lines[i]);
    const hit = path && OURS.exec(path[1]);
    if (!path || (!a && !hit)) { keep.push(lines[i]); continue; }
    if (a) i++;
    const file = hit ? hit[2] : path[1].split("/").at(-1)!;
    items.push({ name: a?.[1] || file, ...(hit && { res: { bot, area: "attachments", path: `${hit[1]}/${hit[2]}` } }) });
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
