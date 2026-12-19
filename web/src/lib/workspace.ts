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

/** What the user typed: the "Attachment: name / File path: ..." lines the composer adds for the Bot are not shown (the chip is). */
export function userText(text: string) {
  return text.replace(/^Attachment: [^\r\n]*\r?\nFile path: [^\r\n]*(\r?\n|$)/gm, "").trim();
}

export function branchContext(messages: Message[], id: number) {
  const end = messages.findIndex(m => m.id === id);
  if (end < 0) return "";
  return messages.slice(Math.max(0, end - 19), end + 1).map(m => `${m.role}: ${m.text}`).join("\n\n").slice(-50000);
}

export function fileUrl(file: Resource) {
  const params = new URLSearchParams({area:file.area, path:file.path});
  return `/api/bots/${encodeURIComponent(file.bot)}/files?${params}`;
}
