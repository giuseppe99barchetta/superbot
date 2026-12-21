// Model and effort choices for a Bot (the old renderModelBar), shared by the Bot panel and Settings.
import { getModels } from "./api.ts";
import { modelName } from "./format.ts";
import type { Bot, Model } from "./types.ts";

const lists: Record<string, Promise<Model[]>> = {}; // harness -> its models, asked once
export const models = (harness: string) => (lists[harness] ??= getModels(harness).catch(() => { delete lists[harness]; return []; }));

/** The options for `b`: "Default model", then each alias ("opus": whatever its latest version is), then the exact
 *  versions. A saved name nobody lists is shown as it is. */
export function choices(list: Model[], b: Bot) {
  const all = [...new Set(list.flatMap((m) => m.efforts))];
  const latest: Model[] = list.flatMap((m) => (m.aliases ?? []).map((a) => ({ id: a, label: modelName(a), efforts: m.efforts, latest: true })));
  const opts: Model[] = [{ id: "", label: "Default model", efforts: all }, ...latest, ...list];
  if (b.model && !opts.some((m) => m.id === b.model)) opts.push({ id: b.model, label: b.model, efforts: all });
  return { opts, current: opts.find((m) => m.id === (b.model || ""))! };
}

/** The PATCH for a new model: the effort stays only if the new model has it. */
export function modelPatch(list: Model[], b: Bot, id: string) {
  const m = list.find((x) => x.id === id || x.aliases?.includes(id));
  return { model: id || null, effort: m && b.effort && !m.efforts.includes(b.effort) ? null : b.effort };
}
