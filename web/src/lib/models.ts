// Model and effort choices for a Bot (the old renderModelBar), shared by the Bot panel and Settings.
import { getModels } from "./api.ts";
import type { Bot, Model } from "./types.ts";

const lists: Record<string, Promise<Model[]>> = {}; // harness -> its models, asked once
export const models = (harness: string) => (lists[harness] ??= getModels(harness).catch(() => { delete lists[harness]; return []; }));

/** The options for `b`: "Default model" first; a model saved under an alias shows as its exact model. */
export function choices(list: Model[], b: Bot) {
  const all = [...new Set(list.flatMap((m) => m.efforts))];
  const opts: Model[] = [{ id: "", label: "Default model", efforts: all }, ...list];
  const isCurrent = (m: Model) => m.id === (b.model || "") || (!!b.model && !!m.aliases?.includes(b.model));
  if (b.model && !list.some(isCurrent)) opts.push({ id: b.model, label: b.model, efforts: all });
  return { opts, current: opts.find(isCurrent)! };
}

/** The PATCH for a new model: the effort stays only if the new model has it. */
export function modelPatch(list: Model[], b: Bot, id: string) {
  const m = list.find((x) => x.id === id);
  return { model: id || null, effort: m && b.effort && !m.efforts.includes(b.effort) ? null : b.effort };
}
