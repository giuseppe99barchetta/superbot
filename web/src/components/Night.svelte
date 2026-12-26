<script lang="ts">
  // Settings: work the Bots do while you are away (ADR 0029). The server decides everything; this only shows it and saves.
  import type { Snippet } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import { addNightJob, allowNight, removeNightJob } from "../lib/api.ts";
  import { ask } from "../lib/confirm.svelte.ts";
  import { HARNESS_NAMES, hhmm, dayTime } from "../lib/format.ts";
  import { move } from "../lib/motion.ts";
  import { firstLine, fromTime, JOB_STATES, LIMIT, logLine, nightDay, nights, toTime, type NightJob, type NightProject } from "../lib/night.ts";
  import type { Setting } from "../lib/types.ts";
  import NightLine from "./NightLine.svelte";

  let { active, setting, save, note, steps }: {
    active: boolean; setting: (k: string) => Setting | undefined; save: (s: Setting, value: number | boolean | null, input?: HTMLInputElement) => Promise<void>;
    note: Snippet<[Setting]>; steps: Snippet<[[string, string, string][]]>;
  } = $props();
  const why = (err: unknown) => (err instanceof Error ? err.message : String(err));
  const n = $derived(store.night), mode = $derived(setting("night_mode"));

  const MODES: [string, string][] = [["Off", "Nothing starts."], ["Observe only", "Only writes down what it would have started, and why not. Try this first, for about two weeks."], ["Active", "Starts the jobs below, one at a time."]];
  let radios = $state<HTMLInputElement[]>([]);
  async function pick(v: number) {
    if (!mode) return;
    const saved = () => { const now = radios[setting("night_mode")?.value ?? 0]; if (now) now.checked = true; };
    if (v === 2) {
      saved(); // it isn't on until the answer
      if (!(await ask({ title: "Let Bots work at night?", text: LIMIT, ok: "Turn on" }))) return;
    }
    await save(mode, v);
    saved();
  }

  // Jobs
  let project = $state(""), bot = $state(""), text = $state(""), test = $state(""), adding = $state(false), addError = $state(""), added = $state("");
  let jobsTitle = $state<HTMLElement>(), jobText = $state<HTMLTextAreaElement>();
  const usable = $derived((n?.projects ?? []).filter((p) => p.allowed && p.ok));
  async function add(e: SubmitEvent) {
    e.preventDefault();
    if (adding) return;
    adding = true; addError = added = "";
    try {
      await addNightJob({ projectId: project, botId: bot, text: text.trim(), test: test.trim() });
      text = test = "";
      added = "Job added.";
      await store.loadNight();
      jobText?.focus();
    } catch (err) { addError = why(err); }
    finally { adding = false; }
  }
  async function remove(j: NightJob) {
    const live = j.state === "running" || j.state === "testing";
    if (!(await ask({ title: `Remove job #${j.id}?`, text: `${live ? "It stops now. " : ""}Its branch and folder stay.`, ok: "Remove", danger: true }))) return;
    try { await removeNightJob(j.id); } catch (err) { store.toast(`Couldn't remove it: ${why(err)}`); }
    await store.loadNight();
    jobsTitle?.focus(); // its row is gone
  }
  const openTask = (id: number) => { store.settingsOpen = false; move("view", () => store.openTask(id)); };
  const PILL: Partial<Record<NightJob["state"], string>> = { running: "run", testing: "run", to_check: "wait", failed: "fail" };

  async function allow(p: NightProject, el: HTMLInputElement) {
    try { await allowNight(p.id, el.checked); } catch (err) { el.checked = p.allowed; store.toast(`Couldn't change ${p.name}: ${why(err)}`); }
    await store.loadNight();
  }

  // Hours: a time field changes at every key, so it's saved when it stays still.
  const timers: Record<string, ReturnType<typeof setTimeout>> = {};
  function hour(s: Setting, el: HTMLInputElement) {
    clearTimeout(timers[s.key]);
    timers[s.key] = setTimeout(async () => {
      const m = fromTime(el.value);
      if (m != null && m !== s.value) await save(s, m);
      el.value = toTime(setting(s.key)?.value ?? s.value);
    }, 700);
  }
  const HOURS = [["night_from", "From"], ["night_to", "To"]] as const;
  const CAPS: [string, string, string][] = [
    ["night_jobs", "Jobs a night", "The most starts for one night. Recommended 3."],
    ["night_minutes", "Minutes a job", "Then it's stopped. Its tests get as long again. Recommended 30."],
    ["night_budget", "Weekly limit to use (%)", "Points of a plan's weekly limit for one night. Recommended 2."],
    ["night_reserve_week", "Keep of the week (%)", "Night work stops when no more than this is left of a plan's week. Recommended 40."],
    ["night_reserve_5h", "Keep of 5 hours (%)", "The same, for its 5-hour limit. Recommended 25."],
  ];
  const FLAGS: [string, string, string][] = [
    ["night_commit", "Allow local commits", "Each job commits on its own branch. Never pushed or merged. Off: its changes stay in its folder."],
    ["night_report", "Morning report", "One message in your main Bot's chat, and on Telegram if it's set up, when the hours end."],
  ];
</script>

{#snippet quota()}
  {#each Object.entries(n?.quota ?? {}) as [h, q] (h)}
    <span class="nq">{HARNESS_NAMES[h] ?? h}: {q.week == null ? "week unknown" : `${Math.round(q.week)}% of the week used`}{q.fiveHour == null ? "" : `, ${Math.round(q.fiveHour)}% of 5 hours`}{q.seenAt ? ` · read ${dayTime(q.seenAt)}` : ""}</span>
  {:else}<span class="nq">Your plans' limits are read when a job could start.</span>{/each}
{/snippet}

<NightLine {active} stopped={() => radios[0]?.focus()}>{@render quota()}</NightLine>
{#if store.nightFailed}<p class="d-empty">Couldn't load it: {store.nightFailed}. <button type="button" class="link" onclick={() => store.loadNight()}>Try again</button></p>
{:else if !n}<p class="d-empty">Loading…</p>{/if}

{#if mode}
  <fieldset class="modes">
    <legend>Mode</legend>
    {#each MODES as [label, help], v (v)}
      <div class="mode"><input type="radio" name="night-mode" id="night-mode-{v}" bind:this={radios[v]} checked={mode.value === v} aria-describedby="night-mode-{v}-d" onchange={() => pick(v)} />
        <label for="night-mode-{v}"><b>{label}</b></label><span id="night-mode-{v}-d">{help}</span></div>
    {/each}
    {@render note(mode)}
  </fieldset>
{/if}
<p class="fine limit"><b>Know the limit.</b> {LIMIT}</p>

{#if n}
  <h4 tabindex="-1" bind:this={jobsTitle}>Jobs <span>Adding one is your go-ahead for it</span></h4>
  {#if !usable.length}<p class="d-empty">Allow a project below to add a job.</p>
  {:else}
    <form class="nj" onsubmit={add} aria-label="Add a job">
      <div class="two">
        <div class="f"><label for="nj-project">Project</label><select id="nj-project" required bind:value={project}><option value="" disabled>Choose…</option>{#each usable as p (p.id)}<option value={p.id}>{p.name}</option>{/each}</select></div>
        <div class="f"><label for="nj-bot">Bot</label><select id="nj-bot" required bind:value={bot}><option value="" disabled>Choose…</option>{#each store.bots as b (b.id)}<option value={b.id}>{b.name}</option>{/each}</select></div>
      </div>
      <div class="f"><label for="nj-text">What to do</label><textarea id="nj-text" class="input" rows="3" required maxlength="4000" bind:this={jobText} bind:value={text}></textarea></div>
      <div class="f"><label for="nj-test">Test command (optional)</label>
        <input id="nj-test" class="input mono" maxlength="300" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="nj-test-d" bind:value={test} />
        <span id="nj-test-d" class="help">SuperBot runs it after the job, without network. No command: it always ends as To check.</span></div>
      {#if addError}<p class="field-err" role="alert">{addError}</p>{/if}
      <button type="submit" class="btn" disabled={adding} data-busy={adding}>{adding ? "Adding…" : "Add job"}</button><span class="sr-only" role="status">{added}</span>
    </form>
  {/if}
  {#if !n.jobs.length}{#if usable.length}<p class="d-empty">No jobs yet.</p>{/if}
  {:else}<ul class="set-bots" aria-label="Jobs">
    {#each n.jobs as j (j.id)}
      <li>
        <span class="t-main"><b class="nj-t">#{j.id} {j.text}</b>
          <span>{n.projects.find((p) => p.id === j.projectId)?.name ?? "Deleted project"} · {store.bot(j.botId)?.name ?? "Deleted Bot"}{#if j.test}{" · "}<span class="mono">{j.test}</span>{/if}</span>
          {#if j.reason}<span>{j.reason}</span>{/if}
          {#if j.branch}<span class="mono">{j.branch}</span>{/if}</span>
        <span class="do"><span class="pill" data-st={PILL[j.state] ?? "off"}>{JOB_STATES[j.state]}</span>
          {#if j.taskId}<button type="button" class="btn-ghost" onclick={() => openTask(j.taskId!)}>Task #{j.taskId}</button>{/if}
          <button type="button" class="btn-ghost" aria-label="Remove job #{j.id}" onclick={() => remove(j)}>Remove</button></span>
      </li>
    {/each}</ul>{/if}

  <h4>Allowed projects <span>Only these can have jobs</span></h4>
  {#each n.projects as p (p.id)}
    <div class="field-switch">
      <label for="np-{p.id}"><b>{p.name}</b>{#if !p.ok}<span>Its folder isn't a Git repository with a commit.</span>{/if}</label>
      <input type="checkbox" role="switch" id="np-{p.id}" checked={p.allowed} disabled={!p.ok && !p.allowed} onchange={(e) => allow(p, e.currentTarget)} />
    </div>
  {:else}<p class="d-empty">No projects yet.</p>{/each}
{/if}

<h4>Hours and caps</h4>
<fieldset class="hours">
  <legend>Hours <span>Server time. It may pass midnight.</span></legend>
  {#each HOURS as [k, label] (k)}{@const s = setting(k)}{#if s}
    <div class="f"><label for="set-{k}">{label}</label><input type="time" class="input" id="set-{k}" required value={toTime(s.value)} onchange={(e) => hour(s, e.currentTarget)} />{@render note(s)}</div>
  {/if}{/each}
  {#if setting("night_from")?.value === setting("night_to")?.value}<p class="field-err">Same start and end: nothing starts.</p>{/if}
</fieldset>
{@render steps(CAPS)}
{#each FLAGS as [k, title, help] (k)}{@const s = setting(k)}{#if s}
  <div class="field-switch">
    <label for="set-{k}"><b>{title}</b><span>{help}</span>{@render note(s)}</label>
    <input type="checkbox" role="switch" id="set-{k}" checked={!!s.value} onchange={(e) => save(s, e.currentTarget.checked, e.currentTarget)} />
  </div>
{/if}{/each}

{#if n}
  <h4>Last nights</h4>
  {#each nights(n.log) as [day, lines], i (day)}
    <details class="nd" open={i === 0}>
      <summary>Night of {nightDay(day)}</summary>
      <ul>{#each lines as l, x (x)}{@const out = firstLine(l.detail)[1]}
        <li><time>{hhmm(l.at)}</time><span class="lt">{logLine(l)}{#if out}<details><summary>Test output</summary><!-- svelte-ignore a11y_no_noninteractive_tabindex --><pre tabindex="0">{out}</pre></details>{/if}</span></li>
      {/each}</ul>
    </details>
  {:else}<p class="d-empty">Nothing yet.</p>{/each}
{/if}

<style>
  .nq { display: block; color: var(--fg-dim); }
  fieldset { margin: 14px 0 0; padding: 0; border: 0; min-width: 0; }
  legend { padding: 0; font-weight: var(--w-semi); } legend span { margin-left: 6px; font-size: var(--t-sm); font-weight: var(--w-reg); color: var(--fg-dim); }
  .mode { display: grid; grid-template-columns: 24px minmax(0, 1fr); align-items: center; column-gap: 6px; padding: 4px 0; }
  .mode input { width: 18px; height: 18px; margin: 0; accent-color: var(--signal); }
  .mode label { display: flex; align-items: center; min-height: 32px; cursor: pointer; font-weight: var(--w-med); }
  .mode > span { grid-column: 2; font-size: var(--t-sm); color: var(--fg-dim); }
  .limit { padding: 10px 12px; border-radius: var(--r-md); background: var(--attn-soft); color: var(--fg); font-size: var(--t-sm); }
  h4 { margin-top: 26px; }
  .nj { display: grid; gap: 14px; margin-top: 10px; } .nj > .btn { justify-self: start; }
  .f { display: grid; gap: 6px; font-size: var(--t-sm); font-weight: var(--w-semi); min-width: 0; }
  .nj :is(.input, select) { width: 100%; font-weight: var(--w-reg); font-size: var(--t-md); }
  .nj textarea { padding: 8px 12px; resize: vertical; line-height: var(--lh-read); }
  .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px; }
  .help { font-size: var(--t-xs); font-weight: var(--w-reg); color: var(--fg-dim); }
  .mono { font-family: var(--mono); font-size: var(--t-xs); }
  .nj-t { white-space: pre-line; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; line-clamp: 4; overflow: hidden; }
  .set-bots .t-main { display: grid; gap: 2px; flex: 1 1 260px; }
  .do { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-left: auto; }
  .hours { display: flex; flex-wrap: wrap; gap: 6px 16px; padding-bottom: 14px; } .hours legend { margin-bottom: 8px; } .hours > p { flex-basis: 100%; margin: 0; }
  .hours .input { width: 130px; font-weight: var(--w-reg); }
  .nd { border-top: 1px solid var(--line); } .nd > summary { min-height: 44px; display: flex; align-items: center; cursor: pointer; font-weight: var(--w-med); font-size: var(--t-sm); }
  .nd > summary::before { content: "▸"; width: 18px; color: var(--fg-dim); } .nd[open] > summary::before { content: "▾"; }
  .nd ul { list-style: none; margin: 0 0 12px; padding: 0 0 0 18px; }
  .nd li { display: flex; gap: 12px; padding: 4px 0; font-size: var(--t-sm); } .nd time { flex: none; color: var(--fg-dim); font-variant-numeric: tabular-nums; }
  .lt { min-width: 0; overflow-wrap: anywhere; } .lt summary { min-height: 32px; cursor: pointer; color: var(--fg-dim); }
  pre { max-height: 240px; overflow: auto; margin: 4px 0; padding: 10px; border-radius: var(--r-sm); background: var(--bg-sunken); font-size: var(--t-xs); white-space: pre-wrap; overflow-wrap: anywhere; }
  @media (max-width: 720px) { .mode label { min-height: 44px; } .lt summary { min-height: 44px; padding-top: 12px; } }
</style>
