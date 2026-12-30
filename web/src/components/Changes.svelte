<script lang="ts">
  // What a task changed, file by file, as git tells it. Once it has ended, a line takes a comment, and Fix sends them all to
  // the same Bot, which goes on in the same folder. Remounted for each task: the comments live in lib/drafts.svelte.ts.
  import { onDestroy, tick, untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import * as api from "../lib/api.ts";
  import { ask } from "../lib/confirm.svelte.ts";
  import { plural } from "../lib/format.ts";
  import { MAX_COMMENT, MAX_FIX, at, fixText, same } from "../lib/changes.ts";
  import { lineComments } from "../lib/drafts.svelte.ts";
  import type { ChangeLine, Changes, Patch } from "../lib/types.ts";
  import Icon from "./Icon.svelte";

  let { id, ended, onfix }: { id: number; ended: boolean; onfix: (task: number) => void } = $props();
  const uid = $props.id();
  let all = $state<Changes | "loading" | string>("loading");
  let patches = $state<Record<string, Patch | "loading" | "failed">>({});
  let editing = $state<{ path: string; line: ChangeLine } | null>(null), draft = $state("");
  let area = $state<HTMLTextAreaElement>();
  let sending = $state(false), error = $state("");
  const comments = $derived(lineComments[id] ?? []);
  const offline = $derived(!store.online || store.stale);
  const WHY = { secret: "Not shown: this file is made to hold secrets.", binary: "Not text.", big: "Too big to show here." };
  const STATUS: Record<string, string> = { A: "New", D: "Deleted", M: "Changed" };

  let turn = 0; // only the last reading counts
  async function load() {
    const me = ++turn; let got: typeof all;
    keep(); all = "loading"; patches = {};
    try { got = await api.getChanges(id); } catch (e) { got = e instanceof Error ? e.message : String(e); }
    if (me === turn) all = got;
  }
  async function open(path: string) {
    if (patches[path] && patches[path] !== "failed") return;
    const to = patches; // a new reading has its own
    to[path] = "loading";
    try { to[path] = await api.getPatch(id, path); } catch { to[path] = "failed"; }
  }
  // It ended: what was read while it worked is old.
  $effect(() => { void ended; untrack(load); });
  onDestroy(keep); // closed in the middle of a comment

  const is = (path: string, l: ChangeLine) => editing?.path === path && editing.line === l;
  async function edit(path: string, line: ChangeLine) {
    keep();
    draft = comments.find((c) => same(c, path, line))?.text ?? "";
    editing = { path, line };
    await tick(); area?.focus();
  }
  function save() {
    if (!editing) return;
    const { path, line } = editing, rest = comments.filter((c) => !same(c, path, line));
    lineComments[id] = draft.trim() ? [...rest, { path, ...at(line), code: line.text ?? "", text: draft.trim() }] : rest;
    shut();
  }
  /** The editor goes away on its own (another line, a new reading, its file closed): what was written stays. */
  function keep() { if (editing) { if (draft.trim()) save(); else shut(); } }
  function shut() {
    const from = area?.closest("li")?.querySelector<HTMLElement>(".ch-n");
    editing = null; draft = "";
    from?.focus({ preventScroll: true });
  }
  function keydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); shut(); }
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
  }
  /** One Tab stop for a file's lines; the arrows go through them. */
  function arrows(e: KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], from = (e.target as HTMLElement).closest(".ch-n");
    if (!step || !from) return;
    const rows = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(".ch-n")], to = rows[rows.indexOf(from as HTMLElement) + step];
    if (!to) return;
    e.preventDefault(); from.setAttribute("tabindex", "-1"); to.setAttribute("tabindex", "0"); to.focus();
  }
  async function discard() {
    const of = id;
    if (await ask({ title: "Discard your comments?", text: "They haven't been sent.", ok: "Discard", danger: true })) delete lineComments[of];
  }
  const text = $derived(fixText(comments));
  async function fix() {
    if (sending || !comments.length) return;
    sending = true; error = "";
    const of = id, sent = new Set(comments); // one written while it is on its way wasn't sent, and stays
    try { const { id: n } = await api.fixTask(of, text); lineComments[of] = (lineComments[of] ?? []).filter((c) => !sent.has(c)); if (store.view !== "office") store.toast(`Task #${n} started.`); onfix(n); } // it would stay on the Office's card: there the line under the button says it
    catch (e) { error = e instanceof Error ? (e.name === "TimeoutError" ? "No answer. It may have started: look at the tasks before you send it again." : e.message) : String(e); }
    sending = false;
  }
</script>

<section class="ch" aria-labelledby="{uid}-h">
  <header><h3 id="{uid}-h">Changes</h3>
    <button type="button" class="btn-icon sm" aria-label="Read the changes again" title="Read the changes again" disabled={all === "loading"} onclick={load}><Icon name="retry" /></button></header>
  {#if all === "loading"}<div class="skeleton" role="status" aria-label="Loading the changes"></div>
  {:else if typeof all === "string"}<p class="dim">{all}.</p>
  {:else}
    <p class="ch-sum">{#if all.count}<span class="num">{plural(all.count, "file")}</span> · <span class="num"><b>+{all.add}</b> <b>−{all.del}</b></span>{:else}No changes{/if}{all.commits ? ` · ${plural(all.commits, "commit")}` : ""}{all.uncommitted ? " · not all committed" : ""} · <code>{all.branch}</code></p>
    {#each all.files as f (f.path)}{@const p = patches[f.path]}
      <details ontoggle={(e) => { if (e.currentTarget.open) open(f.path); else if (editing?.path === f.path) keep(); }}>
        <summary><span class="ch-p">{f.path}</span>{#if f.status !== "M"}<span class="tag">{STATUS[f.status] ?? "Changed"}</span>{/if}<span class="num ch-c">{f.add === null ? "" : `+${f.add} −${f.del}`}</span></summary>
        {#if !p || p === "loading"}<div class="skeleton" role="status" aria-label="Loading"></div>
        {:else if p === "failed"}<p class="dim">Couldn't load it. <button type="button" class="link" onclick={() => open(f.path)}>Try again</button></p>
        {:else if p.why}<p class="dim">{WHY[p.why]}</p>
        {:else if !p.lines.length}<p class="dim">No lines to show.</p>
        {:else}{@const first = p.lines.findIndex((l) => l.k !== "@" && !l.hidden)}
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions: the arrows only move between the buttons inside -->
          <ol role="list" aria-label="Lines of {f.path}" onkeydown={arrows}>
            {#each p.lines as l, i (i)}{@const n = at(l).line}{@const c = comments.find((c) => l.k !== "@" && same(c, f.path, l))}
              {#if l.k === "@"}{#if i}<li class="ch-gap" aria-label="Lines left out">⋯</li>{/if}
              {:else}
                <li data-k={l.k} class:has={!!c}>
                  {#if ended && !l.hidden}<button type="button" class="ch-n num" tabindex={i === first ? 0 : -1} aria-label="{c ? "Change the comment" : "Comment"} on {l.k === "-" ? "removed " : ""}line {n}" onclick={() => edit(f.path, l)}>{n}</button>{:else}<span class="ch-n num">{n}</span>{/if}
                  <span class="ch-k">{#if l.k !== " "}<span class="sr-only">{l.k === "+" ? "added" : "removed"}</span>{/if}<span aria-hidden="true">{l.k === "-" ? "−" : l.k}</span></span>
                  {#if l.hidden}<em>hidden: it may hold a secret</em>{:else}<code>{l.text}</code>{/if}
                  {#if is(f.path, l)}
                    <form onsubmit={(e) => { e.preventDefault(); save(); }}>
                      <label for="{uid}-c">Comment on line {n}</label>
                      <textarea id="{uid}-c" bind:this={area} bind:value={draft} rows="2" maxlength={MAX_COMMENT} onkeydown={keydown}></textarea>
                      <div class="row-btns"><button type="submit" class="btn" disabled={!draft.trim() && !c}>{c ? (draft.trim() ? "Save" : "Remove comment") : "Add comment"}</button><button type="button" class="btn-ghost" onclick={shut}>Cancel</button></div>
                    </form>
                  {:else if c}<p class="ch-said">{c.text}</p>{/if}
                </li>
              {/if}
            {/each}
          </ol>
          {#if p.cut}<p class="dim">It goes on: only a part is shown.</p>{/if}
        {/if}
      </details>
    {/each}
    {#if all.count > all.files.length}<p class="dim">And {plural(all.count - all.files.length, "more file")}.</p>{/if}
    {#if ended && all.count && !comments.length}<p class="dim">Pick a line to comment on it.</p>{/if}
  {/if}
  {#if ended && comments.length}
    <div class="ch-fix">
      <span>{plural(comments.length, "comment")}</span>
      <button type="button" class="btn-ghost" disabled={sending} onclick={discard}>Discard</button>
      <button type="button" class="btn ch-go" disabled={sending || offline || !!editing || text.length > MAX_FIX} data-busy={sending} onclick={fix}>{sending ? "Sending…" : "Fix"}</button>
      {#if text.length > MAX_FIX}<p class="t-error" role="alert">Too much for one go: remove a comment.</p>{/if}
      {#if error}<p class="t-error" role="alert">{error}</p>{/if}
    </div>
  {/if}
</section>

<style>
  .ch { display: grid; gap: 8px; min-width: 0; padding-top: 12px; border-top: 1px solid var(--line); }
  header { display: flex; align-items: center; justify-content: space-between; }
  h3 { font-size: var(--t-md); font-weight: var(--w-semi); margin: 0; }
  p { margin: 0; font-size: var(--t-sm); }
  .ch-sum { color: var(--fg-dim); overflow-wrap: anywhere; } .ch-sum b { font-weight: var(--w-med); color: var(--fg); }
  code { font-family: var(--mono); font-size: var(--t-xs); }
  details { min-width: 0; border-radius: var(--r-sm); box-shadow: var(--edge); }
  summary { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 6px 12px; cursor: pointer; font-size: var(--t-sm); list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary::before { content: "›"; color: var(--fg-dim); } details[open] > summary::before { rotate: 90deg; }
  .ch-p { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: var(--w-med); } .ch-c { flex: none; color: var(--fg-dim); font-size: var(--t-xs); }
  details > :global(:is(p, .skeleton)) { margin: 0 12px 10px; }
  ol { list-style: none; margin: 0; padding: 0 0 6px; border-top: 1px solid var(--line); }
  li { position: relative; display: grid; grid-template-columns: 4.4ch 2ch minmax(0, 1fr); align-items: start; font-size: var(--t-xs); line-height: 20px; }
  li[data-k="+"] { background: var(--bg-active); } li[data-k="-"] { background: var(--fail-soft); }
  li.has { box-shadow: inset 2px 0 0 var(--signal); }
  .ch-gap { display: block; text-align: center; color: var(--fg-dim); background: var(--bg-sunken); }
  .ch-n { padding: 0 4px 0 0; text-align: right; font-size: var(--t-xs); line-height: 20px; color: var(--fg-dim); }
  button.ch-n:hover { color: var(--fg); text-decoration: underline; } button.ch-n:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
  .ch-k { text-align: center; font-family: var(--mono); font-weight: var(--w-bold); }
  li code { white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 2; line-height: 20px; padding-right: 8px; } em { color: var(--fg-dim); }
  form, .ch-said { grid-column: 1 / -1; margin: 6px 10px 10px; padding: 10px 12px; border-radius: var(--r-sm); background: var(--bg-raised); box-shadow: var(--edge); }
  form { position: relative; z-index: 1; display: grid; gap: 8px; } form label { font-size: var(--t-sm); font-weight: var(--w-med); }
  textarea { width: 100%; min-height: 4.2em; max-height: 30vh; field-sizing: content; resize: vertical; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: var(--r-xs); background: var(--bg); }
  .ch-said { white-space: pre-wrap; overflow-wrap: anywhere; line-height: var(--lh-ui); }
  .ch-fix { position: sticky; bottom: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px; border-radius: var(--r-md); background: var(--bg-raised); box-shadow: var(--float); font-size: var(--t-sm); }
  .ch-fix > span { flex: 1; } .ch-fix p { flex-basis: 100%; }
  .ch-go { background: var(--signal); color: var(--on-signal); } .ch-go:disabled { opacity: .5; }
  @media (pointer: coarse) {
    summary { min-height: var(--tap); }
    li:not(.ch-gap) { min-height: 28px; padding-block: 4px; }
    button.ch-n::after { content: ""; position: absolute; inset: 0; } /* the whole line takes the tap */
  }
</style>
