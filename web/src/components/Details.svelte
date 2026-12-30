<script lang="ts">
  // Developer B: the Bot panel. Activity (what runs, waits and ran, routines, computer, today's usage) and Settings
  // (name, harness, model/effort, hidden, delete). Ported from the old app.js renderDetails/renderTasks.
  import { onMount } from "svelte";
  import { store, groupTasks, activity } from "../lib/store.svelte.ts";
  import { HARNESS_NAMES, WAITS_WHY, costText, duration, modelName, money, tokens, when } from "../lib/format.ts";
  import { lastRun, nextRun, retryIn, scheduleWords } from "../lib/cron.ts";
  import { md } from "../lib/md.ts";
  import type { Task } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";
  import { focusBack, move } from "../lib/motion.ts";
  import { ask as confirmAsk } from "../lib/confirm.svelte.ts";
  import ModelPicker from "./ModelPicker.svelte";
  import PromptsTab from "./PromptsTab.svelte";
  import Memory from "./Memory.svelte";
  import RoutineEditor from "./RoutineEditor.svelte";
  import { downloadText } from "../lib/download.ts";
  let routineEditor = $state<RoutineEditor>();

  const b = $derived(store.bot(store.details.bot));
  const everyone = $derived(store.allTasks());
  const g = $derived(groupTasks(Object.values(store.tasks ?? {}), everyone));
  const STATES: Record<string, string> = { queued: "Queued", running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled", interrupted: "Interrupted" };
  const harnesses = $derived(store.harnesses.length ? store.harnesses : Object.keys(HARNESS_NAMES));

  // Durations tick while something runs.
  let now = $state(Date.now());
  const live = $derived(store.details.tab === "activity" && !!b && (b.active > 0 || g.active.length + g.queued.length > 0));
  $effect(() => { if (!live) return; const t = setInterval(() => (now = Date.now()), 1000); return () => clearInterval(t); });

  let closeBtn = $state<HTMLButtonElement>();
  onMount(() => { const back = focusBack('.chat-head [aria-label="Details"]'); closeBtn?.focus({ preventScroll: true }); return back; });
  const onkey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !store.settingsOpen && !document.querySelector("dialog[open]")) move("panel", store.closePanel); };

  const title = (t: Task) => t.title || t.text || `Task #${t.id}`;
  const stateText = (t: Task) => (t.status !== "queued" ? STATES[t.status] ?? t.status : t.waitsFor ? `Waiting for task #${t.waitsFor}` : t.waitsWhy ? WAITS_WHY[t.waitsWhy] : "Waiting for a free slot or folder");
  const since = (t: Task) => (t.finishedAt && !t.startedAt ? "" : duration((t.finishedAt ?? now) - (t.startedAt ?? t.createdAt)));
  const meta = (t: Task) => [everyone && (t.botName || "Deleted Bot"), store.projectName(store.projectOf(t.thread)), stateText(t), since(t), costText(t.costUsd, t.costUnverifiedUsd)].filter(Boolean).join(" · ");
  const pause = $derived(Object.entries(store.paused).filter(([h]) => everyone || h === b?.harness));

  function facts(t: Task) {
    const full = store.results[t.id];
    const r = typeof full === "object" ? full : null;
    return Object.entries({
      Task: `#${t.id}`,
      From: store.bot(t.asker)?.name || "a deleted Bot",
      Model: modelName(t.model || store.bot(t.bot)?.model || "Default model"),
      Phase: t.phase,
      Updated: t.finishedAt ? when(t.updatedAt) : `${duration(now - t.updatedAt)} ago`,
      Tokens: r?.usage && `${tokens(r.usage.input)} in · ${tokens(r.usage.output)} out · ${duration(r.usage.ms)}`,
      Error: r?.error || t.error,
    }).filter(([, v]) => v) as [string, string][];
  }
  function toggled(t: Task, e: Event) {
    if ((e.currentTarget as HTMLDetailsElement).open && t.finishedAt && !store.results[t.id]) store.loadResult(t.id);
  }

  // Tabs: arrows move between them (APG tabs, selection follows focus).
  const TABS = [["activity", "Activity"], ["settings", "Settings"], ["prompts", "Prompts"], ["memory", "Memory"]] as const;
  function tabKey(e: KeyboardEvent) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const i = TABS.findIndex(([k]) => k === store.details.tab);
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length][0];
    store.setTab(next);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`#tab-${next}`)?.focus();
  }

  let nameInput = $state("");
  // By the name alone: each event of a working Bot brings a new object, which must not undo what is being typed.
  const botName = $derived(b?.name);
  $effect(() => { nameInput = botName ?? ""; });
  function rename() {
    const name = nameInput.trim();
    if (b && name && name !== b.name) store.patchBot({ name }, b.id);
    else nameInput = b?.name ?? "";
  }
  async function del() {
    if (b && await confirmAsk({ title: `Delete ${b.name}?`, text: "This erases its chat, memory and routines. Files on its computer stay.", ok: "Delete Bot", danger: true })) store.deleteBot(b.id);
  }
  const ask = (text: string) => {
    if (!store.prefill(text)) return store.toast("Your message box isn't empty: send or clear it first.");
    if (!store.phone) document.querySelector<HTMLElement>(".composer textarea")?.focus();
  };
</script>

<svelte:window onkeydown={onkey} />
{#if b}
  <aside class="panel" aria-label="{b.name} details">
    <header class="panel-top">
      <button type="button" class="btn-icon only-phone" aria-label="Back" onclick={() => move("panel", store.closePanel)}><Icon name="back" /></button>
      <span class="grow"></span>
      <button type="button" class="btn-icon" aria-label="Close details" title="Close" bind:this={closeBtn} onclick={() => move("panel", store.closePanel)}><Icon name="close" /></button>
    </header>
    <div class="hero">
      <Avatar bot={b} size={88} />
      <h2>{b.name}{#if b.primary}<span class="lead" title="Lead Bot"><Icon name="star" /><span class="sr-only">, lead Bot</span></span>{/if}</h2>
      <p>{[HARNESS_NAMES[b.harness] ?? b.harness, b.model && modelName(b.model), b.effort].filter(Boolean).join(" · ")}</p>
      <div class="row-btns">
        <button type="button" class="btn" onclick={() => store.openScreen()}><Icon name="monitor" /><span>Watch screen</span></button>
        <button type="button" class="btn" onclick={() => routineEditor?.open(b.id)}><Icon name="routine" /><span>New routine</span></button>
        <button type="button" class="btn-icon favorite" aria-label="Favorite {b.name}" aria-pressed={store.favorites.includes(b.id)} onclick={() => store.toggleFavorite(b.id)}><Icon name="star" /></button>
      </div>
    </div>
    <div class="tabs" role="tablist" aria-label="{b.name}" tabindex="-1" onkeydown={tabKey}>
      {#each TABS as [k, label] (k)}
        <button type="button" role="tab" id="tab-{k}" aria-selected={store.details.tab === k} tabindex={store.details.tab === k ? 0 : -1} onclick={() => store.setTab(k)}>{label}</button>
      {/each}
    </div>
    {#if store.stale}<p class="d-stale" role="status">Couldn't refresh. Trying again…</p>{/if}

    {#if store.details.tab === "activity"}
      <div class="panel-body" role="tabpanel" aria-labelledby="tab-activity">
        {#if b.primary}
          <div class="seg" role="radiogroup" aria-label="Whose tasks">
            <button type="button" role="radio" aria-checked={!store.details.all} onclick={() => store.setAll(false)}>Mine</button>
            <button type="button" role="radio" aria-checked={store.details.all} onclick={() => store.setAll(true)}>All Bots</button>
          </div>
        {/if}
        {#each pause as [h, until] (h)}
          <p class="notice" role="status"><Icon name="clock" /><span><b>{HARNESS_NAMES[h] ?? h} is paused</b> until {when(until).replace(/^Today /, "").replace(/^T/, "t")} (limit reached). Its tasks wait.</span></p>
        {/each}

        {#if store.tasksFailed}
          <section><h3>Tasks</h3><div class="task-list"><div class="t-row"><span class="t-main"><b>Couldn't load tasks.</b></span><button type="button" class="btn-ghost sm" onclick={() => store.loadTasks()}><Icon name="retry" /><span>Try again</span></button></div></div></section>
        {:else if !store.tasks}
          <section><h3>Tasks</h3><p class="d-empty">Loading…</p></section>
        {:else}
          {@const n = everyone ? g.active.length : b.active}
          {#if b.working || b.aside?.length || g.active.length}
            <section>
              <h3 id="d-now">Now <span class="num">{n}</span></h3>
              <ul class="task-list" aria-labelledby="d-now">
                {#if b.working}{@render runRow("chat-" + b.id, "Conversation", (b.status || "Working") + retryIn(b.retryAt, now), true)}{/if}
                {#each b.aside ?? [] as x (x.run)}{@render runRow(`${x.run}`, x.title || `#${x.run}`, x.status, true)}{/each}
                {#each g.active as t (t.id)}{@render taskRow(t)}{/each}
              </ul>
            </section>
          {/if}
          {#if g.queued.length}
            <section>
              <h3 id="d-queued">Queued <span class="num">{g.queued.length}</span></h3>
              <ul class="task-list" aria-labelledby="d-queued">{#each g.queued as t (t.id)}{@render taskRow(t)}{/each}</ul>
            </section>
          {/if}
          {#if g.recent.length}
            <section>
              <h3 id="d-recent">Earlier</h3>
              <ul class="task-list" aria-labelledby="d-recent">{#each g.recent as t (t.id)}{@render taskRow(t)}{/each}</ul>
            </section>
          {/if}
          {#if !b.working && !b.aside?.length && !g.active.length && !g.queued.length && !g.recent.length}
            <section><h3>Tasks</h3><p class="d-empty">No tasks yet. <button type="button" class="link" onclick={() => ask("Your job: ")}>Give it a job</button></p></section>
          {/if}
        {/if}

        <section>
          <h3 id="d-routines">Routines</h3>
          {#if store.routinesFailed}
            <div class="task-list"><div class="t-row"><span class="t-main"><b>Couldn't load routines.</b></span><button type="button" class="btn-ghost sm" onclick={() => store.loadRoutines()}><Icon name="retry" /><span>Try again</span></button></div></div>
          {:else if !store.details.routines}
            <p class="d-empty">Loading…</p>
          {:else if !store.details.routines.length}
            <p class="d-empty">No routines yet. <button type="button" class="link" onclick={() => routineEditor?.open(b.id)}>Create one</button></p>
          {:else}
            <ul class="task-list" aria-labelledby="d-routines">
              {#each store.details.routines as r (r.id)}
                {@const sw = store.switching[r.id]}
                {@const words = scheduleWords(r)}
                {@const last = lastRun(r)}
                <li><Icon name="routine" /><button class="t-main routine-edit" type="button" onclick={() => routineEditor?.open(b.id, r)}><b>{r.name}</b><span class="routine-when" title={r.cron}>{#if words}{words}{:else}<code>{r.cron}</code>{/if}{#if nextRun(r)}{" · "}{nextRun(r)}{/if}{#if last}{" · "}<span class:bad={last.failed}>{last.text}</span>{/if}{#if r.check_error}<br /><span class="bad">{r.check_error.split("\n")[0].replace(/:$/, "")}</span>{/if}</span></button>
                  {#if (r.enabled || r.once_at != null) && r.last_run?.status === "skipped"}<button type="button" class="btn-ghost sm run-now" aria-label="Run now: {r.name}" disabled={store.starting[r.id]} onclick={() => store.runSkipped(r.id)}><Icon name="play" /><span>Run now</span></button>{/if}
                  <input type="checkbox" role="switch" checked={sw ? sw.to : r.enabled} aria-label="{r.name}{sw ? ': checking…' : ''}" title={sw ? "Checking…" : r.enabled ? "Pause" : "Resume"}
                    aria-disabled={!!sw} class:unknown={!!sw} onclick={(e) => { e.preventDefault(); if (!sw) store.switchRoutine(r.id); }} /></li>
              {/each}
            </ul>
          {/if}
        </section>

        <section>
          <h3>Computer</h3>
          <div class="computer" data-awake={b.active > 0}>
            <span class="computer-screen" aria-hidden="true" style:--av-sleep-ink="oklch(0.8 0.01 80)"><Avatar bot={{ id: b.id, look: b.look, primary: b.primary, name: b.name, color: b.color, shape: b.shape, active: 0, working: false }} size={34} state={b.active || b.working ? "" : undefined} /></span>
            <span class="t-main"><b>{b.name}'s computer</b><span>{b.active ? activity(b) || "Working…" : "Asleep"}</span></span>
            <button type="button" class="btn-ghost sm" onclick={() => store.openScreen()}><Icon name="monitor" /><span>Watch</span></button>
          </div>
        </section>

        <section>
          <h3>Today</h3>
          {#if store.details.usage}
            <div class="usage">
              <div><b class="num">{tokens(store.details.usage.tokens)}</b><span>tokens</span></div>
              <div><b class="num">{store.details.usage.runs}</b><span>{store.details.usage.runs === 1 ? "run" : "runs"}</span></div>
              {#if store.details.usage.cost != null}<div><b class="num">≈ {money(store.details.usage.cost)}</b><span>cost today</span></div>{/if}
              <div><b class="num">{b.active}</b><span>running now</span></div>
            </div>
            <p class="fine">Input and output tokens since midnight. Your plan is flat; this is only a guide.</p>
          {:else}<p class="d-empty">No usage yet today.</p>{/if}
        </section>
      </div>
    {:else if store.details.tab === "memory"}
      <div class="panel-body" role="tabpanel" aria-labelledby="tab-memory">{#key b.id}<Memory bot={b.id} />{/key}</div>
    {:else if store.details.tab === "prompts"}
      <div class="panel-body" role="tabpanel" aria-labelledby="tab-prompts"><PromptsTab bot={b} /></div>
    {:else}
      <div class="panel-body" role="tabpanel" aria-labelledby="tab-settings">
        <section class="d-form">
          <div class="field-select"><label for="d-name"><b>Name</b></label>
            <input id="d-name" class="input" maxlength="60" spellcheck="false" bind:value={nameInput} onblur={rename} onkeydown={(e) => e.key === "Enter" && e.currentTarget.blur()} /></div>
          <div class="field-select"><label for="d-harness"><b>Runs on</b><span>The agent harness on its computer</span></label>
            <select id="d-harness" onchange={async (e) => { const el = e.currentTarget; if (!(await store.patchBot({ harness: el.value }, b.id))) el.value = b.harness; }}>
              {#each harnesses as h (h)}<option value={h} selected={h === b.harness}>{HARNESS_NAMES[h] ?? h}</option>{/each}
            </select></div>
          <div class="field-select"><label for="d-model-model"><b>Model and effort</b><span>For its chat and tasks</span></label><span class="pick"><ModelPicker bot={b} idp="d-model" /></span></div>
          <div class="field-switch"><label for="d-hide"><b>Hide from sidebar</b><span>It keeps working; find it in Settings → Bots</span></label>
            <input type="checkbox" role="switch" id="d-hide" checked={b.hidden} onchange={async (e) => { const el = e.currentTarget; if (!(await store.patchBot({ hidden: el.checked }, b.id))) el.checked = b.hidden; }} /></div>
        </section>
        {#if !b.primary}
          <section><button type="button" class="btn danger-quiet" onclick={del}><Icon name="close" /><span>Delete {b.name}</span></button></section>
        {/if}
      </div>
    {/if}
  </aside>
{/if}
<RoutineEditor bind:this={routineEditor} onchanged={() => store.loadRoutines()} />

{#snippet stopBtn(key: string, name: string)}
  {@const s = store.stops[key]}
  <button type="button" class="btn-icon sm" aria-label="{s === true ? 'Stopping' : 'Stop'} {name}" title={s === true ? "Stopping…" : "Stop"} aria-disabled={s === true} onclick={() => store.stopRun(key)}><Icon name="stop" /></button>
{/snippet}
{#snippet runRow(key: string, name: string, sub: string, running: boolean)}
  <li data-st="run"><span class="live-dot" aria-hidden="true"></span><span class="t-main"><b>{name}</b><span>{sub}</span></span>
    {#if running}{@render stopBtn(key, name)}{/if}
    {#if typeof store.stops[key] === "string"}<p class="t-error" role="status">Couldn't stop it: {store.stops[key]}</p>{/if}</li>
{/snippet}
{#snippet taskRow(t: Task)}
  {@const st = t.status === "running" ? "run" : t.status === "queued" ? "queue" : t.status === "done" ? "done" : "fail"}
  {@const full = store.results[t.id]}
  <li data-st={st} class="t-item">
    <details ontoggle={(e) => toggled(t, e)}>
      <summary>
        {#if st === "run"}<span class="live-dot" aria-hidden="true"></span>{:else if st === "queue"}<span class="q-dot" aria-hidden="true"></span>{:else}<Icon name={st === "done" ? "check" : "close"} />{/if}
        <span class="t-main"><b>{title(t)}</b><span>{meta(t)}</span></span>
      </summary>
      <dl class="facts">{#each facts(t) as [k, v] (k)}<dt>{k}</dt><dd>{v}</dd>{/each}</dl>
      {#if t.finishedAt}
        {#if full === "loading"}<p class="fine">Loading…</p>
        {:else if full === "failed"}<p class="fine">Couldn't load the result. <button type="button" class="link" onclick={() => store.loadResult(t.id)}>Try again</button></p>
        {:else if full?.result}<div class="t-result prose">{@html md(full.result)}</div><button type="button" class="btn-ghost sm" onclick={() => downloadText(`task-${t.id}.md`, full.result!)}><Icon name="download" /> Download result</button>
        {:else if full && t.status === "done"}<p class="fine">No result.</p>{/if}
      {/if}
    </details>
    {#if !t.finishedAt}{@render stopBtn(String(t.id), title(t))}{/if}
    {#if !t.finishedAt && typeof store.stops[t.id] === "string"}<p class="t-error" role="status">Couldn't stop it: {store.stops[t.id]}</p>{/if}
  </li>
{/snippet}

<style>
  .routine-edit { text-align: left; }
  .routine-edit .routine-when { white-space: normal; }
  @media (pointer: coarse) { .run-now { min-height: var(--tap); } }
  .routine-when .bad { color: var(--fail-ink); }
  .routine-edit:hover b { text-decoration: underline; }
  .favorite[aria-pressed="true"] :global(svg) { fill: currentColor; }
</style>
