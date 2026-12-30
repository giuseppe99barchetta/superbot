<script lang="ts">
  import { tick } from "svelte";
  import { createRoutine, patchRoutine, previewRoutine, deleteRoutine, getRoutines } from "../lib/api.ts";
  import { serverAt, simpleCron } from "../lib/cron.ts";
  import { store } from "../lib/store.svelte.ts";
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
  let catchUp = $state(false), quiet = $state(false), clean = $state(false);
  let command = $state(""), stopAfter = $state(false), checkError = $state(""); // of the condition "check"
  let at = $state(""), was = $state(""); // the only time of one that runs once, on the server's clock; `was`: as saved
  let name = $state(""), instruction = $state(""), cron = $state("0 9 * * *");
  let frequency = $state("daily"), time = $state("09:00"), weekday = $state("1");
  let error = $state(""), previewError = $state(""), busy = $state(false), checking = $state(false);
  let runs = $state<number[]>([]);
  const once = $derived(frequency === "once"), checks = $derived(!once && condition === "check");
  const missing = $derived(!name.trim() || !instruction.trim() || (once && !at) || (checks && !command.trim()));
  const expression = $derived.by(() => {
    if (once) return at;
    const [hour, minute] = time.split(":").map(Number);
    if (frequency === "daily") return `${minute} ${hour} * * *`;
    if (frequency === "weekdays") return `${minute} ${hour} * * 1-5`;
    if (frequency === "weekly") return `${minute} ${hour} * * ${weekday}`;
    if (frequency === "hourly") return `${minute} * * * *`;
    return cron.trim();
  });
  $effect(() => {
    const expr = expression;
    const by = once ? "at" : "cron", saved = once && expr === was;
    if (!shown) return;
    runs = []; previewError = ""; checking = false;
    if (saved || !expr) return; // its time may be over, and that is fine
    checking = true;
    let active = true;
    const timer = setTimeout(async () => {
      try { const result = await previewRoutine(by, expr); if (active) runs = result.runs; }
      catch (e) { if (active) previewError = e instanceof Error ? e.message : String(e); }
      finally { if (active) checking = false; }
    }, 350);
    return () => { active = false; clearTimeout(timer); };
  });

  // The routine and the fields as the user started from them: a save over a change made meanwhile is refused (409).
  let base: Routine | undefined, start: ReturnType<typeof fields>;
  const fields = () => ({ name, instruction, frequency, time, weekday, cron, at, condition, command, stopAfter, catchUp, quiet, clean });
  function fill(routine?: Routine) {
    base = routine && $state.snapshot(routine);
    condition = routine?.condition ?? "always"; catchUp = routine?.catch_up ?? false; quiet = routine?.quiet ?? false; clean = routine?.clean ?? false;
    command = routine?.check_cmd ?? ""; checkError = routine?.check_error ?? "";
    at = was = routine?.once_at != null ? serverAt(routine) : ""; stopAfter = !was && !!routine?.once;
    name = routine?.name ?? ""; instruction = routine?.instruction ?? "";
    cron = was ? "0 9 * * *" : routine?.cron ?? "0 9 * * *";
    const simple = simpleCron(cron);
    frequency = was ? "once" : simple?.frequency ?? "custom"; time = simple?.time ?? "09:00"; weekday = simple?.weekday ?? "1";
  }
  export async function open(id: string, routine?: Routine, usageReport=false) {
    botId = id; editing = routine?.id;
    fill(routine);
    report = usageReport || instruction===reportCommand;
    if (report) { instruction=reportCommand; name ||= "Daily usage report"; }
    start = fields();
    error = ""; busy = false; shown = true;
    await tick(); dialog?.showModal();
  }
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (busy || checking || previewError || missing) return;
    busy = true; error = "";
    try {
      const body = {
        name: name.trim(), instruction: instruction.trim(), catch_up: catchUp, condition: once ? "always" as const : condition,
        ...(!once ? { cron: expression, once: checks && stopAfter } : at === was ? {} : { at }),
        ...(checks ? { check: command.trim() } : {}), ...(report ? {} : { quiet, clean }),
      };
      if (editing) await patchRoutine(editing, { ...body, was: base });
      else await createRoutine(botId, body);
      onchanged(); dialog?.close();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      if (editing && (e as { status?: number }).status === 409) await rebase();
    }
    finally { busy = false; }
  }
  // After a conflict the form shows their changes where the user made none, and says what theirs are where both did.
  async function rebase() {
    const theirs = await getRoutines(botId).then((l) => l.find((r) => r.id === editing), () => undefined);
    if (!theirs || JSON.stringify(theirs) === JSON.stringify(base)) return;
    const mine = fields(), from = start;
    fill(theirs);
    start = fields();
    const changed = (k: keyof typeof mine) => mine[k] !== from[k];
    const lost = (["name", "instruction", "cron", "time", "command"] as const).filter((k) => changed(k) && start[k] !== from[k] && start[k] !== mine[k]).map((k) => `${k}: “${String(start[k]).slice(0, 300)}”`);
    ({ name, instruction, frequency, time, weekday, cron, at, condition, command, stopAfter, catchUp, quiet, clean } =
      Object.fromEntries(Object.entries(mine).map(([k, v]) => [k, changed(k as keyof typeof mine) ? v : start[k as keyof typeof mine]])) as typeof mine);
    error += ` ${lost.length ? `Theirs now — ${lost.join("; ")}. ` : ""}Their other changes are in the form. Save again to keep what you see.`;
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
        <select bind:value={frequency} onchange={() => { if (once && !editing) catchUp = true; }}><option value="once">Once</option><option value="daily">Every day</option><option value="weekdays">Weekdays</option><option value="weekly">Every week</option><option value="hourly">Every hour</option><option value="custom">Custom cron</option></select>
      </label>
      {#if frequency === "weekly"}
        <label class="dlg-field"><b>Day</b><select bind:value={weekday}>{#each ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as day, index}<option value={String(index)}>{day}</option>{/each}</select></label>
      {/if}
      {#if once}<label class="dlg-field"><b>Date and time</b><input type="datetime-local" bind:value={at} required aria-describedby="routine-zone" /></label>
      {:else if frequency === "custom"}<label class="dlg-field"><b>Cron expression</b><input bind:value={cron} required maxlength="200" placeholder="0 9 * * 1-5" /></label>
      {:else if frequency === "hourly"}<label class="dlg-field"><b>Minute of the hour</b><select value={time.split(":")[1]} onchange={e => (time = `00:${e.currentTarget.value}`)}>{#each Array.from({length: 60}, (_, i) => String(i).padStart(2, "0")) as minute}<option value={minute}>{minute}</option>{/each}</select></label>
      {:else}<label class="dlg-field"><b>Time</b><input type="time" bind:value={time} required /></label>{/if}
      <div class="schedule-preview" role="status">
        <b>{once ? "Runs once" : "Next runs"}</b> {#if !once}<code>{expression}</code>{/if}
        <p id="routine-zone">Schedule uses the server's timezone. Dates below use your local timezone.</p>
        {#if checking}<p>Checking…</p>
        {:else if previewError}<p class="field-err">{previewError}</p>
        {:else if runs.length}<ul>{#each runs as run}<li>{new Date(run).toLocaleString()}</li>{/each}</ul>
        {:else if !once}<p>No matching run in the next year.</p>
        {:else if at && at === was}<p>As saved. To run it again, set a new time.</p>{/if}
      </div>
      {#if !once}
      <label class="dlg-field"><b>2 · Condition</b>
        <select bind:value={condition}>
          <option value="always">Every scheduled run</option>
          <option value="idle">Only when the Bot is idle</option>
          <option value="clear">Only when no questions await you</option>
          {#if !report || condition === "check"}<option value="check">Only when a command's output changes</option>{/if}
        </select>
      </label>
      {/if}
      {#if checks}
        <label class="dlg-field"><b>Command</b><input class="mono" bind:value={command} required maxlength="500" spellcheck="false" autocapitalize="none" autocomplete="off" disabled={!store.password} aria-describedby="routine-cmd" placeholder="git ls-remote https://example.com/app.git main" /></label>
        <small id="routine-cmd">{#if store.password}The server runs it at each scheduled time with your account, without a Bot, for a minute at most. It should only read. The Bot starts, with the output, only when that isn't the same as before; the first run only notes it.
          {:else}Only with a login (AUTH_PASSWORD) can you write a command here. A Bot can propose one, which you approve.{/if}</small>
        {#if checkError}<p class="field-err check-err" role="status">{checkError}</p>{/if}
        <div class="field-switch">
          <label for="routine-stop"><b>Stop after the first change</b><span>The routine turns itself off when the Bot starts.</span></label>
          <input type="checkbox" role="switch" id="routine-stop" bind:checked={stopAfter} />
        </div>
      {:else if !once && condition !== "always"}<small>Skipped runs wait until the next scheduled time.</small>{/if}
      <div class="field-switch">
        <label for="routine-catch"><b>Catch up after downtime</b><span>If the server was off at the scheduled time, run once when it is back, within 6 hours. Off: the run is marked skipped, and you can start it yourself.</span></label>
        <input type="checkbox" role="switch" id="routine-catch" bind:checked={catchUp} />
      </div>
      {#if !report}
        <div class="field-switch">
          <label for="routine-quiet"><b>Stay silent when there's nothing to say</b><span>The Bot decides, and then nothing stays in the chat. Errors always show.</span></label>
          <input type="checkbox" role="switch" id="routine-quiet" bind:checked={quiet} />
        </div>
        <div class="field-switch">
          <label for="routine-clean"><b>Start from a clean session</b><span>It costs less: the Bot doesn't read the whole chat again. It knows only the instructions here and its memory; the chat still hears what it said.</span></label>
          <input type="checkbox" role="switch" id="routine-clean" bind:checked={clean} />
        </div>
      {/if}
      {#if report}<p>3 · Send a 24-hour task, token and cost report to this chat. No AI run needed. Enable browser notifications in Settings for background alerts.</p>
      {:else}<label class="dlg-field"><b>3 · Instructions</b><textarea bind:value={instruction} required rows="5" maxlength="100000" placeholder="What should the Bot do?"></textarea></label>{/if}
      {#if editing && !report}<Webhooks routineId={editing} />{/if}
      {#if error}<p class="send-error" role="alert">{error}</p>{/if}
      <footer>
        {#if editing}<button type="button" class="btn danger-quiet" disabled={busy} onclick={remove}>Delete</button>{/if}
        <button type="button" class="btn" disabled={busy} onclick={() => dialog?.close()}>Cancel</button>
        <button type="submit" class="btn dlg-go" disabled={busy || checking || !!previewError || missing}>{editing ? "Save" : "Create"}</button>
      </footer>
    </form>
  {/if}
</dialog>

<style>
  .dlg-field select { min-width: 0; min-height: 40px; padding: 8px 32px 8px 8px; border: 1px solid var(--line-strong); background-color: var(--bg-raised); border-radius: var(--r-sm); }
  .mono { font-family: var(--mono); }
  .check-err { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .schedule-preview { padding: 10px 12px; background: var(--bg-sunken); border-radius: var(--r-sm); font-size: var(--t-sm); }
  .schedule-preview p, .schedule-preview ul { margin: 6px 0 0; color: var(--fg-dim); }
  .schedule-preview ul { padding-left: 18px; }
</style>
