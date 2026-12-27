// The rules the user gave each Bot in the Office (ADR 0030), as the server last told them: they outlive the card, as an Undo does.
import { addRule, getRules, removeRule } from "./api.ts";
import type { Rule, RulesView } from "./types.ts";

/** By Bot. `failed`: the last read didn't go. */
export const rules = $state<{ of: Record<string, RulesView | undefined>; failed: Record<string, boolean> }>({ of: {}, failed: {} });
/** What was being written, by Bot and kind: kept until it is saved. */
export const ruleDrafts = $state<Record<string, string>>({});
export const KEEP: Record<Rule["kind"], string> = { keep: "Keep doing", change: "Change" };
/** As the server writes it (`line` in rules.rs): shown before it is saved. */
export const ruleLine = (kind: Rule["kind"], text: string) => `- [utente] ${KEEP[kind]}: ${text}`;

/** An answer cut off halfway comes as an empty one. */
const whole = (v: RulesView) => { if (!Array.isArray(v?.rules)) throw new Error("The server didn't answer"); return v; };

let line: Promise<unknown> = Promise.resolve(), writes = 0;
/** What was read before a change says nothing of it. */
export async function readRules(bot: string) {
  const n = writes;
  try { const v = whole(await getRules(bot)); if (n === writes) rules.of[bot] = v; rules.failed[bot] = false; } catch { rules.failed[bot] = true; }
}
/** One after the other: each answer is the whole list, and the last one holds. */
function write(bot: string, send: () => Promise<RulesView>) {
  const p = line.then(async () => { writes++; try { const v = whole(await send()); rules.failed[bot] = false; return (rules.of[bot] = v); } finally { writes++; } });
  line = p.catch(() => {});
  return p;
}
/** Also puts back one that is missing in the file: the server adds only what isn't there. */
export const giveRule = (bot: string, kind: Rule["kind"], text: string) => write(bot, () => addRule(bot, kind, text));
/** Gone already, by another tap or device: that is what was asked. */
export const takeRule = (bot: string, id: number) => write(bot, () => removeRule(bot, id).catch((e) => { if (e?.status === 404) return getRules(bot); throw e; }));
