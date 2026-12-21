import { test } from "node:test";
import assert from "node:assert/strict";
import { choices, modelPatch } from "./models.ts";
import type { Bot, Model } from "./types.ts";

const list: Model[] = [{ id: "opus-x", label: "Opus X", efforts: ["low", "high"], aliases: ["opus"] }, { id: "haiku-x", label: "Haiku X", efforts: [] }];
const bot = (model: string | null, effort: string | null) => ({ model, effort }) as Bot;

test("choices: an alias is its own option, exact versions stay pinnable, unknown model is kept", () => {
  const alias = choices(list, bot("opus", null));
  assert.deepEqual([alias.current.id, alias.current.label, alias.current.latest], ["opus", "Opus (latest)", true]);
  assert.equal(choices(list, bot("opus-x", null)).current.label, "Opus X");
  assert.deepEqual(modelPatch(list, bot("opus-x", "high"), "opus"), { model: "opus", effort: "high" });
  assert.equal(choices(list, bot(null, null)).current.label, "Default model");
  const odd = choices(list, bot("custom-1", null));
  assert.equal(odd.current.id, "custom-1");
  assert.deepEqual(odd.current.efforts, ["low", "high"]);
});

test("modelPatch keeps the effort only if the new model has it", () => {
  assert.deepEqual(modelPatch(list, bot("opus-x", "high"), "haiku-x"), { model: "haiku-x", effort: null });
  assert.deepEqual(modelPatch(list, bot("haiku-x", "high"), "opus-x"), { model: "opus-x", effort: "high" });
  assert.deepEqual(modelPatch(list, bot("opus-x", "low"), ""), { model: null, effort: "low" });
});
