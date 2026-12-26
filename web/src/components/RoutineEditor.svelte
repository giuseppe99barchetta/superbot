<script lang="ts">
  import { tick } from "svelte";
  import { createRoutine, patchRoutine, previewRoutine, deleteRoutine } from "../lib/api.ts";
  import { simpleCron } from "../lib/cron.ts";
  import type { Routine } from "../lib/types.ts";
  import Icon from "./Icon.svelte";
  import { ask } from "../lib/confirm.svelte.ts";
  import Webhooks from "./Webhooks.svelte";

  let { onchanged }: { onchanged: () => void } = $props();
  let dialog = $state<HTMLDialogElement>();
  let shown = $state(false);
  let botId = $state("");
  let editing = $state<string | undefined>();
  const reportCommand = "/superbot usage-report";
  let report = $state(false);
  let condition = $state<Routine["condition"]>("always");
  let catchUp = $state(false);
  let name = $state(""), instruction = $state(""), cron = $state("0 9 * * *");
  let frequency = $state("daily"), time = $state("09:00"), weekday = $state("1");
  let error = $state(""), previewError = $state(""), busy = $state(false), checking = $state(false);
  let runs = $state<number[]>([]);
  const expression = $derived.by(() => {
    const [hour, minute] = time.split(":").map(Number);
    if (frequency === "daily") return `${minute} ${hour} * * *`;
    if (frequency === "weekdays") return `${minute} ${hour} * * 1-5`;
    if (frequency === "weekly") return `${minute} ${hour} * * ${weekday}`;
    if (frequency === "hourly") return `${minute} * * * *`;
    return cron.trim();
  });
  $effect(() => {
    const expr = expression;
    if (!shown) return;
    runs = []; previewError = ""; checking = true;
    let active = true;
    const timer = setTimeout(async () => {
      try { const result = await previewRoutine(expr); if (active) runs = result.runs; }
      catch (e) { if (active) previewError = e instanceof Error ? e.message : String(e); }
      finally { if (active) checking = false; }
    }, 350);
    return () => { active = false; clearTimeout(timer); };
  });

  export async function open(id: string, routine?: Routine, usageReport=false) {
    condition = routine?.condition ?? "always"; catchUp = routine?.catch_up ?? false;
    botId = id; editing = routine?.id; name = routine?.name ?? ""; instruction = routine?.instruction ?? "";
    report = usageReport || instruction===reportCommand;
    if (report) { instruction=reportCommand; name ||= "Daily usage report"; }
    cron = routine?.cron ?? "0 9 * * *";
    const simple = simpleCron(cron);
    frequency = simple?.frequency ?? "custom"; time = simple?.time ?? "09:00"; weekday = simple?.weekday ?? "1";
    error = ""; busy = false; shown = true;
    await tick(); dialog?.showModal();
  }
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (busy || checking || previewError || !name.trim() || !instruction.trim()) return;
    busy = true; error = "";
    try {
      const body = { name: name.trim(), instruction: instruction.trim(), cron: expression, condition, catch_up: catchUp };
      if (editing) await patchRoutine(editing, body);
      else await createRoutine(botId, body);
      onchanged(); dialog?.close();
    } catch (e) { error = e instanceof Error ? e.message : String(e); }
    finally { busy = false; }
  }
  async function remove() {
    const id = editing;
    if (!id || busy) return;
    if (!(await ask({ title: "Delete this routine?", text: "It won't run again. This can't be undone.", ok: "Delete routine", danger: true }))) return;
    busy = true; error = "";
    try { await deleteRoutine(id); onchanged(); dialog?.close(); }
    catch (e) { error = e instanceof Error ? e.message : String(e); }
    finally { busy = false; }
  }
</script>

<dialog class="dlg" bind:this={dialog} aria-label={editing ? "Edit routine" : "New routine"} oncancel={e => { if (busy) e.preventDefault(); }} onclose={() => (shown = false)}>
  {#if shown}
    <form onsubmit={save}>
      <header><h2>{editing ? "Edit routine" : "New routine"}</h2><button class="btn-icon" type="button" aria-label="Close" disabled={busy} onclick={() => dialog?.close()}><Icon name="close" /></button></header>
      <label class="dlg-field"><b>Name</b><input bind:value={name} required maxlength="100" placeholder="Daily summary" /></label>
      <label class="dlg-field"><b>1 · Trigger</b>
        <select bind:value={frequency}><option value="daily">Every day</option><option value="weekdays">Weekdays</option><option value="weekly">Every week</option><option value="hourly">Every hour</option><option value="custom">Custom cron</option></select>
      </label>
      {#if frequency === "weekly"}
        <label class="dlg-field"><b>Day</b><select bind:value={weekday}>{#each ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as day, index}<option value={String(index)}>{day}</option>{/each}</select></label>
      {/if}
      {#if frequency === "custom"}<label class="dlg-field"><b>Cron expression</b><input bind:value={cron} required maxlength="200" placeholder="0 9 * * 1-5" /></label>
      {:else if frequency === "hourly"}<label class="dlg-field"><b>Minute of the hour</b><select value={time.split(":")[1]} onchange={e => (time = `00:${e.currentTarget.value}`)}>{#each Array.from({length: 60}, (_, i) => String(i).padStart(2, "0")) as minute}<option value={minute}>{minute}</option>{/each}</select></label>
      {:else}<label class="dlg-field"><b>Time</b><input type="time" bind:value={time} required /></label>{/if}
      <div class="schedule-preview" role="status">
        <b>Next runs</b> <code>{expression}</code>
        <p>Schedule uses the server's timezone. Dates below use your local timezone.</p>
        {#if checking}<p>Checking…</p>
        {:else if previewError}<p class="field-err">{previewError}</p>
        {:else if runs.length}<ul>{#each runs as run}<li>{new Date(run).toLocaleString()}</li>{/each}</ul>
        {:else}<p>No matching run in the next year.</p>{/if}
      </div>
      <label class="dlg-field"><b>2 · Condition</b>
        <select bind:value={condition}>
          <option value="always">Every scheduled run</option>
          <option value="idle">Only when the Bot is idle</option>
          <option value="clear">Only when no questions await you</option>
        </select>
      </label>
      {#if condition !== "always"}<small>Skipped runs wait until the next scheduled time.</small>{/if}
      <div class="field-switch">
        <label for="routine-catch"><b>Catch up after downtime</b><span>If the server was off at the scheduled time, run once when it is back, within 6 hours. Off: the run is marked skipped, and you can start it yourself.</span></label>
        <input type="checkbox" role="switch" id="routine-catch" bind:checked={catchUp} />
      </div>
      {#if report}<p>3 · Send a 24-hour task, token and cost report to this chat. No AI run needed. Enable browser notifications in Settings for background alerts.</p>
      {:else}<label class="dlg-field"><b>3 · Instructions</b><textarea bind:value={instruction} required rows="5" maxlength="100000" placeholder="What should the Bot do?"></textarea></label>{/if}
      {#if editing && !report}<Webhooks routineId={editing} />{/if}
      {#if error}<p class="send-error" role="alert">{error}</p>{/if}
      <footer>
        {#if editing}<button type="button" class="btn danger-quiet" disabled={busy} onclick={remove}>Delete</button>{/if}
        <button type="button" class="btn" disabled={busy} onclick={() => dialog?.close()}>Cancel</button>
        <button type="submit" class="btn dlg-go" disabled={busy || checking || !!previewError || !name.trim() || !instruction.trim()}>{editing ? "Save" : "Create"}</button>
      </footer>
    </form>
  {/if}
</dialog>

<style>
  .dlg-field select { min-width: 0; min-height: 40px; padding: 8px 32px 8px 8px; border: 1px solid var(--line-strong); background-color: var(--bg-raised); border-radius: var(--r-sm); }
  .schedule-preview { padding: 10px 12px; background: var(--bg-sunken); border-radius: var(--r-sm); font-size: var(--t-sm); }
  .schedule-preview p, .schedule-preview ul { margin: 6px 0 0; color: var(--fg-dim); }
  .schedule-preview ul { padding-left: 18px; }
</style>
