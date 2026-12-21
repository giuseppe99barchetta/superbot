import { test } from "node:test";
import assert from "node:assert/strict";
import { amount, answer, byUse, hm, left, lines, meters, nameOf, partial, tip } from "./system.ts";
import type { LoadView, Uses } from "./types.ts";

const G = 2 ** 30, U: Uses = { mem: { now: 1, avg: 1, peak: 1 }, cpu: { now: 0, avg: 0, peak: 0 } };
const person = (id: string, name: string | null, tasks: number) => ({ ...U, id, name, me: id === "", live: true, tasks, chats: 0, waiting: false, bots: [], line: null, high: null });
const V = (o: Partial<LoadView> = {}): LoadView => ({
  at: 2e12, hours: 24, since: 2e12 - 864e5, mem: { available: 7.1 * G, total: 12.5e9 }, cpu: 0.39, disk: { free: 56e9, total: 100e9 }, warnings: [], pressure: { memory: 2, cpu: 12 },
  limits: { margin: 1.5 * G, weight: 0.75 * G, low: G, memory: 10, cpu: 50, cpuBusy: 40, waitMinutes: 30 }, room: { places: 4, why: null, turn: null }, sum: null, waits: {}, caps: { all: 0, bot: 0, harness: 0 },
  people: [person("", "Boss", 3), person("8081", "Anna", 1)], other: U, unmatched: U, used: U, step: 300_000, free: [], low: null, suggestions: [], explains: null, ...o,
});
const room = (places: number, why: LoadView["room"]["why"], o: Partial<LoadView> = {}) => answer(V({ room: { places, why, turn: why === "turn" ? "8081" : null }, ...o }));

test("answer: every case of the first line", () => {
  assert.deepEqual(room(4, null), { title: "Room for 4 more tasks", sub: "3 running, none waiting for room." });
  assert.equal(room(1, null).title, "Room for 1 more task");
  assert.match(room(0, "memory").sub, /^Memory is short/);
  assert.match(room(0, "cpu").sub, /^The CPU is busy/);
  assert.deepEqual(room(0, "turn"), { title: "The next place goes to Anna", sub: "Anna is waiting and has fewer tasks running." });
  assert.deepEqual(room(0, "cap", { caps: { all: 4, bot: 0, harness: 0 } }), { title: "Your cap of 4 tasks is reached", sub: "", cap: true });
  assert.equal(room(1, "first").title, "Room for 1 task");
});
test("meters: amber and red by the server's limits, never by percent", () => {
  assert.deepEqual(meters(V()).map((m) => m.level), ["ok", "ok", "ok"]);
  assert.equal(meters(V({ cpu: 0.95 }))[1].level, "ok");
  const at = (available: number) => meters(V({ mem: { available, total: 12.5e9 } }))[0];
  assert.deepEqual([at(1.4 * G).level, at(0.9 * G).word], ["high", "Very low"]);
  assert.equal(meters(V({ pressure: { memory: 0, cpu: 40 } }))[1].word, "Busy");
  assert.equal(meters(V({ warnings: ["disk_low"] }))[2].level, "full");
  assert.deepEqual(meters(V({ mem: null, cpu: null, disk: null })), []);
});
test("left: shared out only when a task fits", () => {
  const at = (n: number) => left(V().limits, n);
  assert.deepEqual([at(3e9), at(-2e9), at(0.5e9)], ["3.0 GB, about 0.8 GB each", "− 2.0 GB, a task needs about 0.8 GB", "0.5 GB, a task needs about 0.8 GB"]);
});
test("tip: the number and its limit", () => {
  const v = V(), t = new Date(2026, 0, 1, 14, 35).getTime();
  assert.deepEqual(tip({ rule: "memory", times: 2, low: 0.9e9, lowAt: t }, v), ["Don't run builds and heavy browsing together", `Free memory fell below 1.6 GB in 2 five-minute periods; lowest 0.9 GB at ${hm(t)}.`]);
  assert.match(tip({ rule: "waits", minutes: 42 }, v)[1], /42 minutes in total \(limit 30\)/);
  assert.equal(tip({ rule: "leftover", bot: "Dev", mem: 6e8, minutes: 25 }, v)[0], "Close Dev's screen");
});
test("names, amounts, order, first day", () => {
  assert.deepEqual([nameOf(person("", "Boss", 0)), nameOf(person("8081", null, 0))], ["You", "SuperBot on port 8081"]);
  assert.deepEqual([amount("mem", null), amount("cpu", 0.001), amount("cpu", 0), amount("mem", 8e8)], ["–", "<1%", "0%", "0.8 GB"]);
  const b = (name: string, avg: number | null, now = 0) => ({ name, mem: { now, avg, peak: 0 }, cpu: U.cpu });
  assert.deepEqual([b("c", 1), b("a", 1), b("z", 5), b("n", null, 3)].sort(byUse("mem")).map((x) => x.name), ["z", "n", "a", "c"]);
  assert.equal(partial(V()), null);
  assert.equal(partial(V({ since: 2e12 - 36e5 })), hm(2e12 - 36e5));
});
test("lines: a gap is never joined, a lone point shows", () => {
  const at = 1e12, s = 300_000, p = (i: number): [number, number] => [at - i * s, 50];
  const l = lines([p(9), p(8), p(4), p(3), p(2)], at, 1, s, 100);
  assert.deepEqual(l.map((x) => x.split(" ").length), [2, 3]);
  assert.equal(lines([p(5)], at, 1, s, 100)[0].split(" ").length, 2);
  assert.ok(l.every((x) => x.split(" ").every((q) => { const [a, b] = q.split(",").map(Number); return a >= 0 && a <= 100 && b === 20; })));
});
