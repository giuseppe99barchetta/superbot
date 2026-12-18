// The live answer of a running task, per task id (taskDraft events): the last few thousand characters, "" once it is final.
export const taskDraft = $state<Record<number, string>>({});
