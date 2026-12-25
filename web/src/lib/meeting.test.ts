import { test } from "node:test";
import assert from "node:assert/strict";
import { cantTalk, handover, meetingLine, planLine, resting, told, usedLine } from "./meeting.ts";
import type { Bot, Meeting } from "./types.ts";

const bot = (harness: string, talks?: boolean) => ({ id: harness, name: harness, harness, talks }) as Bot;
const meeting = (more: Partial<Meeting> = {}): Meeting => ({ id: 1, question: "Q?", material: "", bots: [{ id: "a", name: "Ann" }, { id: "b", name: "Ben" }], state: "running", reason: null, tokens: 0, costUsd: null, createdAt: 1, endedAt: null, turns: [], minutes: null, maxTokens: 120_000, speaking: "a", ...more });
const turn = (name: string, error: string | null = null) => ({ bot: name, name, round: 1, text: "x", cut: false, error, tokens: 1, costUsd: null });

test("the plan says turns, tokens and cost, and an unknown cost is never $0", () => {
  assert.equal(planLine({ turns: 4, maxTokens: 120_000, maxCostUsd: 1.12 }), "4 turns, then minutes. At most 120K tokens, $1.12 at API prices.");
  assert.match(planLine({ turns: 6, maxTokens: 168_000, maxCostUsd: null }), /168K tokens, at a cost that isn't known/);
  assert.doesNotMatch(planLine({ turns: 6, maxTokens: 168_000, maxCostUsd: null }), /\$/);
  assert.equal(usedLine({ tokens: 22_000, costUsd: null }, 120_000), "22K of at most 120K tokens");
});

test("where it is, in words", () => {
  assert.equal(meetingLine({ id: 1, turn: 3, turns: 4 }), "Meeting, turn 3 of 4");
  assert.equal(meetingLine({ id: 1, turn: 5, turns: 4 }), "Meeting, writing the minutes");
  assert.equal(told(meeting({ turns: [turn("Ann")], speaking: "b" })), "Ann has spoken. Ben is thinking…");
  assert.equal(told(meeting({ turns: [turn("Ann", "broken")], speaking: "minutes" })), "Ann didn't speak. Writing the minutes…");
  assert.equal(told(meeting({ state: "done", minutes: "m" })), "The minutes are ready.");
  assert.equal(told(meeting({ state: "failed" })), "The meeting is over: failed.");
});

test("who can't sit down, and when nobody can", () => {
  assert.equal(cantTalk(bot("codex", false)), "Codex can't turn its tools off");
  assert.equal(cantTalk(bot("claude")), "Claude Code can't turn its tools off", "an older server says nothing: no");
  assert.equal(cantTalk(bot("claude", true)), "");
  assert.match(resting([bot("claude", true)], { claude: 2000 }, 1000), /^Claude Code is at its limit until /);
  assert.equal(resting([bot("claude", true)], { claude: 2000, codex: 9000 }, 3000), "");
});

test("the minutes handed to a Bot say what they answer and that nothing was checked", () => {
  const t = handover(meeting({ minutes: "## Recommendation\nBlue" }));
  assert.ok(t.includes("Ann, Ben") && t.includes("Q?") && t.includes("Blue") && t.endsWith("Nothing here was verified by a tool."));
});
