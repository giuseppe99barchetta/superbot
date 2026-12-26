<script module lang="ts">
  let followed: number | null = null; // the task a Retry opens: its Stop is where Retry was
</script>

<script lang="ts">
  // One task on the Bridge, in the column of the decisions. First what you came for (what it writes now, its result, why it
  // failed), then what you can do, then where it comes from; the rest is folded.
  import { untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import * as api from "../lib/api.ts";
  import { WAITS_WHY, costText, hhmm, modelName, money, plural, shortly, tokens, when } from "../lib/format.ts";
  import { md } from "../lib/md.ts";
  import { cameFirst } from "../lib/meeting.ts";
  import { focusBack, move } from "../lib/motion.ts";
  import { Hold } from "../lib/hold.svelte.ts";
  import { downloadText } from "../lib/download.ts";
  import { taskDraft } from "../lib/taskdraft.svelte.ts";
  import { routeBadge } from "../lib/router.ts";
  import { askedBy, type Job } from "../lib/bridge.ts";
  import { changed } from "../lib/changes.ts";
  import type { Task, TaskDetail } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Changes from "./Changes.svelte";
  import Icon from "./Icon.svelte";
  import Notes from "./Notes.svelte";
  import SeeChanges from "./SeeChanges.svelte";
  import RouteDetail from "./RouteDetail.svelte";
  import TextDialog from "./TextDialog.svelte";

  let { id, all, clock, past, wide = $bindable(), onanswer }: { id: number; all: Job[]; clock: number; /** Looking back: nothing acts. */ past: boolean; wide: boolean; onanswer: (id: number) => void } = $props();

  const full = $derived(store.results[id]);
  const detail = $derived(typeof full === "object" ? full : null);
  // A task from the palette or a notification may not be on the board: then its own read stands in.
  const task = $derived((store.board ?? []).find((t) => t.id === id) ?? (detail ? ({ phase: null, updatedAt: 0, ...(detail as TaskDetail) } as Task) : null));
  const b = $derived(task ? store.bot(task.bot) : undefined);
  const said = $derived(store.taskMessages[id]);
  const th = $derived(task?.thread ? store.requests[task.thread] : undefined);
  const project = $derived(store.projects?.find((p) => p.id === store.projectOf(task?.thread)));
  const card = $derived(task?.status === "running" ? store.cards.find((c) => askedBy(c.id, all, store.day?.cards)?.task === id) : undefined);
  /** A review works in the folder of another task: the changes are of that one. */
  const looked = $derived(detail?.changes === false && task?.startedAt ? changed(store.board ?? [], (t) => t.dir === task!.dir)[0] : undefined);
  const titleOf = (n: number) => all.find((j) => j.task === n)?.title ?? `#${n}`;
  $effect(() => { if (!store.results[id]) store.loadResult(id); });
  $effect(() => { if (!store.taskMessages[id]) store.loadTaskMessages(id); });
  $effect(() => { if (task?.finishedAt && detail && !detail.finishedAt) store.loadResult(id); }); // it ended: read the totals again
  $effect(() => { if (task?.meetEnd && detail && !detail.meetEnd) store.loadResult(id); }); // its wait for a meeting is over: which one it was
  $effect(() => { if (full === "failed" && !task) { store.toast(`No task #${id}.`); store.closeSide(); } });

  const st = $derived(!task ? "" : task.status === "queued" ? "queue" : task.status === "running" ? (card ? "wait" : "run") : task.status === "done" ? "done" : task.status === "cancelled" ? "off" : "fail");
  const LABEL: Record<string, string> = { run: "Running", queue: "Up next", done: "Done", fail: "Failed", wait: "Waiting for you", off: "Stopped" };
  const verdict = $derived(task?.status === "done" ? (detail?.verdict ?? task.verdict) : null); // what a step of a line said of the work: it counts only if the step ended well
  const VERDICT: Record<string, string> = { approved: "Approved", minor: "Approved, with small fixes", changes: "Asked for changes", blocked: "Needs a decision" };
  const stamp = (t: number) => (t >= new Date(clock).setHours(0, 0, 0, 0) ? hhmm(t) : when(t));
  const live = $derived(task && !task.finishedAt ? (taskDraft[id] ?? detail?.draft ?? "") : "");
  const offline = $derived(!store.online || store.stale);
  let liveEl = $state<HTMLElement>();
  $effect(() => { void live; if (liveEl && liveEl.scrollHeight - liveEl.scrollTop - liveEl.clientHeight < 60) liveEl.scrollTop = liveEl.scrollHeight; }); // follows the tail unless you scrolled up

  let title = $state<HTMLElement>();
  $effect(() => focusBack(".you"));
  $effect(() => { title?.focus({ preventScroll: true }); });
  // Retry: one click, one task; the button waits for the answer. "Change and retry": the same with the text changed.
  let retrying = $state(false), relaunch = $state<TextDialog>();
  let here = true; // this panel, on this task: an answer that comes later must not move what is open by then
  $effect(() => () => { here = false; });
  const follow = (n: number) => { if (here) { followed = n; store.openTask(n); } };
  // Stop and Retry take each other's place: after a Retry, and when the open task ends.
  const hold = new Hold(), over = $derived(task && !!task.finishedAt);
  const held = $derived(hold.on || store.leftChanges.on); // so does the window of the changes, when it closes
  if (untrack(() => id) === followed) hold.start();
  followed = null;
  let was: boolean | null = null;
  $effect(() => { if (was !== null && over !== was) untrack(() => hold.start()); was = over; });
  async function retry() {
    if (retrying) return;
    retrying = true;
    try { follow(await store.retryTask(id)); } catch (err) { store.toast(err instanceof Error ? err.message : String(err)); }
    retrying = false;
  }
  let allowing = $state(false);
  async function allow(root: number) {
    if (allowing) return;
    allowing = true;
    const of = id; // the prop follows the open task
    try { await api.allowBudget(root, 5); store.toast(`Chain #${root} may spend $5 more.`); await store.loadResult(of); }
    catch (e) { store.toast(e instanceof Error ? e.message : String(e)); }
    allowing = false;
  }
</script>

<header class="in-head">
  <button type="button" class="btn-icon" aria-label="Close task" onclick={() => store.closeSide()}><Icon name="close" /></button>
  <div>{#if task}<span class="pill" data-st={st}>{#if st === "run"}<span class="live-dot" aria-hidden="true"></span>{/if}{LABEL[st]}</span>{/if}<span class="num dim tk-id">#{id}</span></div>
  <button type="button" class="btn-icon tk-wide" aria-pressed={wide} aria-label="Read it wide" title={wide ? "Back to the column" : "Read it wide"} onclick={() => (wide = !wide)}><Icon name="full" /></button>
</header>
<div class="in-body tk">
  {#if !task}<div class="skeleton" role="status" aria-label="Loading"></div>
  {:else}
    <h2 tabindex="-1" bind:this={title}>{task.title || task.text?.split("\n")[0] || `Task #${id}`}</h2>
    <p class="tk-who">{#if b}<button type="button" class="link" onclick={() => store.openPeek(b.id)}><Avatar bot={b} size={24} state="" label={false} /><span>{b.name}</span></button>{:else}<span>{task.botName ?? "Deleted Bot"}</span>{/if}
      <span class="num">{[task.startedAt && shortly((task.finishedAt ?? clock) - task.startedAt), costText(detail?.usage?.costUsd ?? task.costUsd, detail?.usage?.costUnverifiedUsd), task.finishedAt && stamp(task.finishedAt)].filter(Boolean).join(" · ")}</span></p>
    {#if past}<p class="dim">You are looking back at {hhmm(clock)}. This is the task as it is now.</p>{/if}
    {#if card}<p class="notice"><Icon name="bell" /><span>{card.title}</span>{#if !past}<button type="button" class="btn" onclick={() => onanswer(card.id)}>Answer</button>{/if}</p>{/if}
    {#if task.waitsFor}<p class="dim">Starts after <button type="button" class="link" onclick={() => store.openTask(task.waitsFor!)}>{titleOf(task.waitsFor)}</button>.</p>
    {:else if task.status === "queued"}<p class="dim">{task.waitsWhy ? WAITS_WHY[task.waitsWhy] : "Waiting for a free slot"}.</p>{/if}
    {#if cameFirst(task)}<p class="dim">{cameFirst(task)}{#if store.password && detail?.meetingId}{" "}<button type="button" class="link" onclick={() => store.openMeeting(detail!.meetingId!)}>Open the meeting</button>{/if}</p>{/if}
    {#if detail?.error || task.error}<p class="tk-err"><Icon name="info" /><span>{detail?.error || task.error}</span></p>{/if}
    {#if verdict}<p class="tk-verdict"><Icon name={verdict.code === "approved" || verdict.code === "minor" ? "check" : "info"} /><span><strong>{VERDICT[verdict.code] ?? verdict.code}</strong>: {verdict.note}</span></p>{/if}
    {#if task.status === "running" && !card}<p class="tk-phase"><span class="live-dot" aria-hidden="true"></span>{task.phase || "Working"}</p>{/if}
    {#if live}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex: a scrollable region is reached by keyboard -->
      <div class="prose tk-live" role="region" aria-label="What it writes now" tabindex="0" bind:this={liveEl}>{@html md(live)}</div>
    {/if}
    {#if detail?.result}<section class="prose tk-result" aria-label="Result">{@html md(detail.result)}</section>
    {:else if full === "loading"}<div class="skeleton" role="status" aria-label="Loading"></div>
    {:else if full === "failed"}<p class="dim">Couldn't load its result. <button type="button" class="link" onclick={() => store.loadResult(id)}>Try again</button></p>{/if}

    {#if !past}
      {#if detail?.chainOver}{@const chain = detail.chainOver}<p class="notice" role="status"><Icon name="info" /><span>Chain #{chain.root} is over its budget: {money(chain.chainUsd)} of {money(chain.hardUsd)}. It gets no new run.</span>{#if store.password}<button type="button" class="btn" disabled={allowing || offline} onclick={() => allow(chain.root)}>Allow $5 more</button>{/if}</p>{/if}
      {#if b}<Notes run={id} bot={b} running={task.status === "running"} steers={task.steers ?? false} nested={task.nested} thread={task.thread} />{/if}
      <div class="row-btns">
        {#if task.finishedAt}
          <button type="button" class="btn" disabled={retrying || held || offline} onclick={retry}><Icon name="retry" /><span>Retry</span></button>
          <button type="button" class="btn" disabled={retrying || held || offline} onclick={() => relaunch?.open({ text: detail?.text ?? task.text ?? "" })}>Change and retry</button>
        {:else}
          <button type="button" class="btn danger-quiet" disabled={held || offline} aria-disabled={store.stops[id] === true} data-busy={store.stops[id] === true} onclick={() => store.stopRun(String(id))}><Icon name="stop" /><span>{store.stops[id] === true ? "Stopping…" : "Stop"}</span></button>
        {/if}
        {#if detail?.result}<button type="button" class="btn-icon" aria-label="Download the result" title="Download the result" onclick={() => downloadText(`task-${id}.md`, detail!.result!)}><Icon name="download" /></button>{/if}
        <button type="button" class="btn-ghost" onclick={() => move("view", () => store.openChat(task.bot))}>Open chat</button>
      </div>
      {#if typeof store.stops[id] === "string"}<p class="t-error" role="alert">Couldn't stop it: {store.stops[id]}</p>{/if}
    {/if}

    {#if !past && detail?.changes && task.startedAt}{#key id}<Changes {id} ended={!!task.finishedAt} onfix={follow} />{/key}{:else if !past && looked}<SeeChanges t={looked} />{/if}

    <dl class="facts">
      {#if th}<dt>For</dt><dd class="th-link" style:--th="var(--th-{store.threadColors[th.id] ?? 1})"><i class="knot" aria-hidden="true"></i><button type="button" class="link" onclick={() => move("view", () => store.openThread(th.id))}>{th.title}</button></dd>{/if}
      {#if project}<dt>Project</dt><dd>{#if project.archivedAt === null}<button type="button" class="link" onclick={() => move("view", () => store.openProject(project.id))}>{project.name}</button>{:else}{project.name} (archived){/if}</dd>{/if}
      {#if task.asker !== task.bot && store.bot(task.asker)}<dt>From</dt><dd><button type="button" class="link" onclick={() => store.openPeek(task.asker)}>{store.bot(task.asker)!.name}</button></dd>{/if}
      {#each all.filter((j) => j.after === id) as j (j.key)}<dt>Then</dt><dd><button type="button" class="link" onclick={() => store.openTask(j.task!)}>{store.bot(j.bot)?.name ?? "Deleted Bot"}: {j.title}</button></dd>{/each}
    </dl>
    <details class="tk-more">
      <summary>Details{Array.isArray(said) && said.length ? ` and ${plural(said.length, "message")}` : ""}</summary>
      <dl class="facts">
        <dt>Queued</dt><dd class="num">{stamp(task.createdAt)}</dd>
        {#if task.startedAt}<dt>Started</dt><dd class="num">{stamp(task.startedAt)}{task.attempts > 1 ? ` · attempt ${task.attempts}` : ""}</dd>{/if}
        {#if task.finishedAt}<dt>Ended</dt><dd class="num">{stamp(task.finishedAt)}</dd>{/if}
        <dt>Model</dt><dd>{task.route?.switchedFrom && task.route.source === "fallback_switch" ? task.route.model : modelName(task.model || b?.model || "Default model")}{#if routeBadge(task)} <span class="tag" data-route>{task.route?.source === "fallback_switch" ? "switched" : routeBadge(task)}</span>{/if}</dd>
        {#if task.route}<dt></dt><dd><RouteDetail {task} /></dd>{/if}
        {#if detail?.usage}
          <dt>Tokens</dt><dd class="num">{tokens(detail.usage.input)} in · {tokens(detail.usage.output)} out</dd>
          {#if detail.usage.costUnknownRuns}<dt></dt><dd>{plural(detail.usage.costUnknownRuns, "run")} without a cost: it can't be told.</dd>{/if}
          {#if detail.usage.partialRuns}<dt></dt><dd>{plural(detail.usage.partialRuns, "run")} cut short: tokens are what it showed.</dd>{/if}
        {/if}
      </dl>
      <section class="said" aria-label="Messages of this task">
        {#if said === "failed"}<p class="dim">Couldn't load the messages. <button type="button" class="link" onclick={() => store.loadTaskMessages(id)}>Try again</button></p>
        {:else if !Array.isArray(said)}<p class="dim" role="status">Loading its messages…</p>
        {:else}{#each said as m (m.id)}<div class="said-msg" class:is-error={m.error}><time datetime={new Date(m.at).toISOString()}>{hhmm(m.at)}</time><div class="prose">{@html md(m.text)}</div></div>{:else}<p class="dim">Nothing said yet.</p>{/each}{/if}
      </section>
    </details>
  {/if}
</div>
<TextDialog bind:this={relaunch} title="Change and retry" submit="Start" textLabel="Task text" hint="A new task starts with this text; the old one stays as it was."
  onsubmit={async ({ text }) => { const n = await store.retryTask(id, text); return () => follow(n); }} />
