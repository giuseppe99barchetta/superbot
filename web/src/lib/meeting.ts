// Meetings (ADR 0035): the words of the Meeting window. Pure.
import { HARNESS_NAMES, hhmm, money, tokens } from "./format.ts";
import type { Bot, Meeting, MeetingAt, MeetingPlan, MeetingRow, MeetingRules, Task } from "./types.ts";

export const MAX_QUESTION = 2000, MAX_MATERIAL = 12_000;

export const meetingLine = (m: MeetingAt) => (m.turn > m.turns ? "Meeting, writing the minutes" : `Meeting, turn ${m.turn} of ${m.turns}`);
/** What it will take, said before it starts. An unknown price is said, never $0. */
export const planLine = (p: MeetingPlan) => `${p.turns} turns, then minutes. At most ${tokens(p.maxTokens)} tokens, ${p.maxCostUsd === null ? "at a cost that isn't known: a Bot has no model with a known price" : `${money(p.maxCostUsd)} at API prices`}.`;
export const usedLine = (m: Pick<MeetingRow, "tokens" | "costUsd">, max?: number) => `${tokens(m.tokens)}${max ? ` of at most ${tokens(max)}` : ""} tokens${m.costUsd === null ? "" : `, ${money(m.costUsd)} at API prices`}`;
export const STATE: Record<MeetingRow["state"], string> = { running: "At work", done: "Done", stopped: "Stopped", failed: "Failed", interrupted: "Interrupted" };
/** Why a Bot can't sit down. */
export const cantTalk = (b: Bot) => (b.talks ? "" : `${HARNESS_NAMES[b.harness] ?? b.harness} can't turn its tools off`);
/** Why it can't start now, for the harnesses of these Bots. */
export function resting(bots: Bot[], paused: Record<string, number>, now = Date.now()): string {
  const h = bots.map((b) => b.harness).find((h) => paused[h] > now);
  return h ? `${HARNESS_NAMES[h] ?? h} is at its limit until ${hhmm(paused[h])}.` : "";
}
export const thinking = (m: Meeting) => (m.speaking === null ? "" : m.speaking === "minutes" ? "Writing the minutes…" : `${m.bots.find((b) => b.id === m.speaking)?.name ?? "A Bot"} is thinking…`);
/** For screen readers: who just spoke, or how it ended. Never the numbers. */
export function told(m: Meeting): string {
  if (m.state === "done") return "The minutes are ready.";
  if (m.state !== "running") return `The meeting is over: ${STATE[m.state].toLowerCase()}.`;
  const last = m.turns.at(-1);
  return [last && (last.error ? `${last.name} didn't speak.` : `${last.name} has spoken.`), thinking(m)].filter(Boolean).join(" ");
}
/** What stands under the switch: how many of the day's are used, and why the last that could have started didn't. */
export const rulesLine = (r: MeetingRules) => (r.on ? `${r.today} of ${r.max} today, with those you asked the main Bot for.${r.waiting ? ` The last one didn't start: ${r.waiting}.` : ""}` : `Off: none starts by itself.${r.today ? ` ${r.today} of ${r.max} today, with those you asked the main Bot for.` : ""}`);
/** On a task: whether a meeting came first. Nothing while it waits, nor for one that never started. */
export function cameFirst(t: Pick<Task, "meet" | "meetEnd" | "startedAt" | "finishedAt">): string {
  if (!t.meetEnd) return "";
  if (t.meetEnd === "minutes") return `A meeting came first: ${t.meet}.`;
  return t.startedAt ? `It started without a meeting: ${t.meetEnd}.` : t.finishedAt ? "" : `It goes on without a meeting: ${t.meetEnd}.`;
}
/** The minutes as a message to a Bot, with what they answer. The server knows it by "Minutes of meeting #" (MARK in server/src/meeting.rs)
 *  and starts no meeting for that request: change both or neither. */
export const handover = (m: Meeting) => `Minutes of meeting #${m.id} (${m.bots.map((b) => b.name).join(", ")}) about: ${m.question}\n\n${m.minutes ?? ""}\n\nNothing here was verified by a tool.`;
