// "While you were away": what the server says about a Bot since the last visit, kept per Bot until dismissed.
import type { Away } from "./types.ts";
import { money } from "./format.ts";

export const away = $state<Record<string, Away | null | undefined>>({});

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
/** The lines of the card: only what is more than 0. */
export function awayLines(a: Away): string[] {
  const t = a.tasks, out: string[] = [];
  const parts = [t.done && `${t.done} done`, t.failed && `${t.failed} failed`, t.cancelled && `${t.cancelled} cancelled`].filter(Boolean);
  if (parts.length) out.push(`${n(t.done + t.failed + t.cancelled, "task")}: ${parts.join(", ")}`);
  if (a.approvalsExpired) out.push(`${n(a.approvalsExpired, "approval")} expired`);
  if (a.errors) out.push(n(a.errors, "error"));
  if (a.newMessages) out.push(n(a.newMessages, "new message"));
  if (a.costUsd) out.push(`≈ ${money(a.costUsd)} API-equivalent`);
  return out;
}
