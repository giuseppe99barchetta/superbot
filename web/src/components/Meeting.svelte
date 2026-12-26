<script lang="ts">
  // A meeting (ADR 0035): ask 2 or 3 Bots one question, follow it, read the minutes. One window for the whole app
  // (store.meetingOpen); what is written stays when it closes. It reads the server again at every "meeting" update. MWG dialog, forms.
  import { untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import * as api from "../lib/api.ts";
  import { md } from "../lib/md.ts";
  import { dayTime } from "../lib/format.ts";
  import { move } from "../lib/motion.ts";
  import { closeDialogs } from "../lib/nav.ts";
  import { cantTalk, handover, MAX_MATERIAL, MAX_QUESTION, planLine, resting, STATE, thinking, told, usedLine } from "../lib/meeting.ts";
  import type { Meeting, MeetingPlan, MeetingRow } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";

  let dialog = $state<HTMLDialogElement>();
  $effect(() => { if (dialog && !dialog.open) dialog.showModal(); });

  const draft = store.meetingDraft;
  const id = $derived(store.meetingId);
  let m = $state<Meeting | null>(null), past = $state<MeetingRow[] | null>(null);
  let plan = $state<{ key: string; p: MeetingPlan } | null>(null);
  let error = $state(""), failed = $state(""), busy = $state(false), copied = $state(false);

  const bots = $derived(store.bots.filter((b) => !b.hidden));
  const picks = $derived(draft.bots.filter((x) => bots.some((b) => b.id === x && b.talks)));
  const key = $derived(picks.join(","));
  const rests = $derived(resting(bots.filter((b) => picks.includes(b.id)), store.paused));
  const line = $derived(plan?.key === key ? planLine(plan.p) : "");
  const ready = $derived(!!line && !rests && !store.meeting && !!draft.question.trim() && !busy);

  // The one on show, or the list: again at each update. An answer for another one, or older than the last asked for, is dropped.
  let asked = 0;
  $effect(() => {
    if (!store.meetingOpen) return;
    const want = id, n = ++asked; void store.meetingRev;
    if (untrack(() => m?.id) !== want) { m = null; copied = false; } // untracked: each answer would ask again
    failed = "";
    (want === null ? api.getMeetings().then((r) => { if (n === asked) past = r.meetings; }) : api.getMeeting(want).then((r) => { if (n === asked) m = r; }))
      .catch((err) => { if (n === asked) failed = text(err); });
  });
  // What it would take: Start waits until this is on show for exactly these Bots.
  $effect(() => {
    const k = key;
    if (!store.meetingOpen || id !== null || picks.length < 2 || plan?.key === k) return;
    api.planMeeting(k.split(",")).then((p) => { if (k === key) plan = { key: k, p }; }).catch((err) => { if (k === key) error = text(err); });
  });

  const text = (err: unknown) => (err instanceof Error ? err.message : String(err));
  const pick = (b: string, on: boolean) => { error = ""; draft.bots = on ? [...picks, b] : picks.filter((x) => x !== b); };
  async function start(e: SubmitEvent) {
    e.preventDefault();
    if (!ready) return;
    busy = true; error = "";
    try {
      const { id } = await api.openMeeting({ question: draft.question.trim(), material: draft.material.trim(), bots: picks });
      draft.question = draft.material = "";
      store.meetingId = id;
    } catch (err) { error = text(err); }
    busy = false;
  }
  async function stop(minutes: boolean) {
    if (!m || busy) return;
    busy = true; error = "";
    try { await api.stopMeeting(m.id, minutes); } catch (err) { if ((err as { status?: number }).status !== 409) error = text(err); } // 409: it was over already
    busy = false;
    store.meetingRev++;
  }
  function again() { if (!m) return; Object.assign(draft, { question: m.question, material: m.material, bots: m.bots.map((b) => b.id) }); error = ""; store.meetingId = null; }
  function give() { const to = store.primary?.id; if (!m || !to) return; const t = handover(m); dialog?.close(); store.noteToMessage(to, t, null); }
  async function toTask(n: number) { await closeDialogs(); move("view", () => store.openTask(n)); } // closed first: on a phone that task may be right under this window
  const copy = () => navigator.clipboard.writeText(m?.minutes ?? "").then(() => (copied = true), () => (error = "Couldn't copy it."));
  const then = $derived(m?.auto === "before" ? "mt-then" : undefined);
  const said = $derived(m ? told(m) : "");
</script>

{#snippet turns(m: Meeting)}
  <ol class="mt-turns" role="list">
    {#each m.turns as t, i (i)}{@const b = store.bot(t.bot)}
      <li><h3>{#if b}<Avatar bot={b} size={24} state="" label={false} />{/if}{t.name}<span>round {t.round}{t.cut ? ", cut: it was too long" : ""}</span></h3>
        {#if t.error}<p class="dlg-hint">Didn't speak: {t.error}</p>{:else}<div class="prose">{@html md(t.text)}</div>{/if}</li>
    {/each}
  </ol>
{/snippet}

{#if store.meetingOpen}
<dialog class="dlg mt" bind:this={dialog} aria-labelledby="mt-title" closedby="any" onclose={() => (store.meetingOpen = false)} onclick={(e) => { if (e.target === dialog) dialog?.close(); }}>
  <form onsubmit={start}>
    <header><h2 id="mt-title">{m ? "Meeting" : "Ask in a meeting"}</h2><button type="button" class="btn-icon" aria-label="Close" onclick={() => dialog?.close()}><Icon name="close" /></button></header>
    <p class="sr-only" role="status">{said}</p>
    {#if id === null}
      <label class="dlg-field"><b>Question</b>
        <!-- svelte-ignore a11y_autofocus -->
        <textarea name="question" rows="3" maxlength={MAX_QUESTION} bind:value={draft.question} oninput={() => (error = "")} autofocus required></textarea>
      </label>
      <details class="mt-more" open={!!draft.material}><summary>Add material</summary>
        <label class="dlg-field"><b>What they should all read</b><textarea name="material" rows="5" maxlength={MAX_MATERIAL} bind:value={draft.material}></textarea></label>
      </details>
      <fieldset class="mt-bots"><legend>Who is in it: 2 or 3 Bots</legend>
        {#each bots as b (b.id)}{@const no = cantTalk(b)}
          <label><input type="checkbox" value={b.id} checked={picks.includes(b.id)} disabled={!!no || (picks.length === 3 && !picks.includes(b.id))} onchange={(e) => pick(b.id, e.currentTarget.checked)} />
            <Avatar bot={b} size={24} state="" label={false} /><span>{b.name}{#if no}<small>{no}</small>{/if}</span></label>
        {/each}
      </fieldset>
      <div class="mt-plan" id="mt-plan">
        {#if rests}<p>{rests}</p>{/if}
        {#if store.meeting}<p>Another meeting is going on. <button type="button" class="link" onclick={() => store.openMeeting()}>Open it</button></p>{/if}
        <p>{line || (picks.length < 2 ? "Choose the Bots to see what it takes." : "Working out what it takes…")}</p>
        <p class="dlg-hint">Bots only talk here: they can't read files or the web.</p>
      </div>
      {#if error}<p class="send-error" role="alert"><Icon name="off" /><span>{error}</span></p>{/if}
      <footer><button class="btn dlg-go" disabled={!ready} aria-describedby="mt-plan">Start</button></footer>
      {#if past?.length}
        <section class="mt-past" aria-labelledby="mt-past"><h3 id="mt-past">Past meetings</h3>
          <ul role="list">{#each past as x (x.id)}<li><button type="button" onclick={() => (store.meetingId = x.id)}><b>{x.question}</b><span>{x.auto === "asked" ? "Asked in chat · " : x.auto ? "By itself · " : ""}{dayTime(x.createdAt)} · {STATE[x.state]} · {usedLine(x)}</span></button></li>{/each}</ul>
        </section>
      {/if}
    {:else if !m}
      {#if failed}<p class="send-error" role="alert"><Icon name="off" /><span>{failed}</span></p><footer><button type="button" class="btn" onclick={() => store.meetingRev++}>Try again</button></footer>
      {:else}<div class="skeleton" aria-busy="true"></div>{/if}
    {:else}
      <p class="mt-q">{m.question}</p>
      {#if m.auto}<p class="dlg-hint">{m.auto === "asked" ? "" : "Started by itself: "}{m.why}.{#if m.taskId}{" "}<button type="button" class="link" onclick={() => toTask(m!.taskId!)}>Open task #{m.taskId}</button>{/if}</p>{/if}
      {#if m.state === "running"}
        {@render turns(m)}
        <p class="mt-now">{thinking(m)}</p>
      {:else if m.minutes}
        {#if m.reason}<p class="dlg-hint">{m.reason}.</p>{/if}
        <section><h3>Minutes</h3><div class="prose">{@html md(m.minutes)}</div></section>
        <p class="dlg-hint">Nothing here was verified by a tool.</p>
        <details class="mt-more"><summary>What was said</summary>{@render turns(m)}</details>
      {:else}
        <p class="notice"><Icon name="info" /><span>{STATE[m.state]}{m.reason ? `: ${m.reason}` : ", without minutes"}</span></p>
        {@render turns(m)}
      {/if}
      <p class="dlg-hint num">{usedLine(m, m.state === "running" ? m.maxTokens : undefined)}</p>
      {#if error || failed}<p class="send-error" role="alert"><Icon name="off" /><span>{error || failed}</span></p>{/if}
      {#if m.auto === "before" && m.state === "running"}<p class="dlg-hint" id="mt-then">The work starts when this ends.</p>{/if}
      <footer>
        {#if m.state === "running"}
          <button type="button" class="btn" disabled={busy} aria-describedby={then} onclick={() => stop(false)}>Stop</button>
          <button type="button" class="btn dlg-go" disabled={busy || m.speaking === "minutes"} aria-describedby={then} onclick={() => stop(true)}>Stop and write the minutes</button>
        {:else}
          <button type="button" class="btn" onclick={again}>Ask again</button>
          {#if m.minutes}<button type="button" class="btn" onclick={copy}>{copied ? "Copied" : "Copy"}</button>
          {#if store.primary}<button type="button" class="btn dlg-go" onclick={give}>Give it to a Bot</button>{/if}{/if}
        {/if}
      </footer>
    {/if}
  </form>
</dialog>
{/if}

<style>
  @media (min-width: 720.02px) { dialog.mt { width: min(720px, 100% - 32px); } }
  .mt form > * { min-width: 0; }
  .mt footer { flex-wrap: wrap; }
  .mt-more summary { cursor: pointer; font-size: var(--t-sm); min-height: 28px; align-content: center; } .mt-more[open] > summary { margin-bottom: 8px; }
  .mt-bots { margin: 0; padding: 0; border: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 4px 12px; }
  .mt-bots legend { padding: 0; margin-bottom: 6px; font-size: var(--t-sm); font-weight: var(--w-semi); }
  .mt-bots label { display: flex; align-items: center; gap: 8px; min-height: 40px; } .mt-bots input { min-height: 0; }
  .mt-bots span { overflow-wrap: anywhere; } .mt-bots small { display: block; font-size: var(--t-sm); color: var(--fg-dim); }
  .mt-plan { display: grid; gap: 4px; } .mt-plan p { margin: 0; }
  .mt-q { margin: 0; font-weight: var(--w-semi); white-space: pre-wrap; overflow-wrap: anywhere; }
  .mt-turns { margin: 0; padding: 0; list-style: none; display: grid; gap: 14px; }
  .mt h3 { margin: 0 0 4px; font-size: var(--t-md); font-weight: var(--w-semi); display: flex; align-items: center; gap: 8px; } .mt h3 span { font-size: var(--t-sm); font-weight: normal; color: var(--fg-dim); }
  .mt .prose { overflow-wrap: anywhere; } .mt-now { margin: 0; color: var(--fg-dim); }
  .mt-past ul { margin: 0; padding: 0; list-style: none; }
  .mt-past button { display: grid; gap: 2px; width: 100%; padding: 8px 0; min-height: var(--tap); text-align: start; border-top: 1px solid var(--line); }
  .mt-past b { font-weight: var(--w-semi); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .mt-past span { font-size: var(--t-sm); color: var(--fg-dim); }
  @media (pointer: coarse) { .mt-bots label, .mt-more summary { min-height: var(--tap); } }
</style>
