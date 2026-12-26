<script module lang="ts">
  import type { UpdateState } from "../lib/types.ts";

  export const BUSY = ["preparing", "armed", "installing", "rolling_back"];
  export const PHASE: Record<UpdateState["phase"], string> = {
    idle: "",
    preparing: "Preparing: building and testing the new version. This takes 10–20 minutes.",
    armed: "Ready: installs as soon as no Bot is working.",
    installing: "Installing…",
    done: "Updated",
    rolling_back: "The new version didn't pass the checks: going back to the previous one…",
    rolled_back: "The update didn't pass the checks and was rolled back.",
    failed: "The update stopped",
    up_to_date: "Already up to date.",
  };
</script>

<script lang="ts">
  // Settings → Updates: the running version, the new commits on origin/main, and the Update button (user only).
  // The server builds and tests the exact sha shown here, then arms deploy/update; this view polls the phase.
  import * as api from "../lib/api.ts";
  import { whenBack } from "../lib/store.svelte.ts";
  import type { VersionView } from "../lib/types.ts";
  import Icon from "./Icon.svelte";

  let { active }: { active: boolean } = $props();
  let v = $state<VersionView | null>(null);
  let st = $state<UpdateState | null>(null);
  let error = $state<string | null>(null);
  let startError = $state<string | null>(null);
  let confirm: HTMLDialogElement;

  const busy = $derived(!!st && BUSY.includes(st.phase));
  // An older commit that is armed and still waits can be replaced by the latest one.
  const replaces = $derived(st?.phase === "armed" && !!st.commit && !!v?.update?.tip && !v.update.tip.startsWith(st.commit));
  const short = (sha?: string | null) => (sha ?? "").slice(0, 7);

  async function load() {
    error = null;
    try {
      v = await api.getVersion();
      st = v.state;
    } catch (err) { error = err instanceof Error ? err.message : String(err); }
  }
  $effect(() => { if (active) load(); });
  whenBack(() => error, load);
  // While an update runs, follow its phase.
  $effect(() => {
    if (!active || !busy) return;
    const t = setInterval(async () => { try { st = await api.getUpdate(); } catch { /* next tick */ } }, 5000);
    return () => clearInterval(t);
  });

  // One bar for the whole update: preparing is most of the wait, then arming and installing.
  const pct = $derived(!st ? null : st.phase === "preparing" ? Math.round((st.progress ?? 0) * 0.85) : ({ armed: 90, installing: 95, done: 100 } as Record<string, number>)[st.phase] ?? null);

  async function start() {
    const tip = v?.update?.tip;
    confirm.close();
    if (!tip) return;
    startError = null;
    try { st = await api.startUpdate(tip); } catch (err) {
      const e = err as Error & { status?: number };
      startError = e.status === 403 ? "Only the user, logged in with AUTH_PASSWORD, can update." : e.message;
    }
  }
</script>

{#if error}<p class="d-empty">Couldn't load: {error}. <button type="button" class="link" onclick={load}>Try again</button></p>
{:else if !v}<p class="d-empty">Loading…</p>
{:else}
  {@const u = v.update}
  <dl class="up-facts">
    <div><dt>Running</dt><dd><code>{v.commit === "dev" ? "dev build" : short(v.commit)}</code></dd></div>
    {#if u && !u.error}<div><dt>Latest</dt><dd><code>{short(u.tip)}</code> on origin/main{#if !u.available} · up to date{/if}</dd></div>{/if}
  </dl>
  {#if !u}<p class="d-empty">Updates are off on this server. Set UPDATE_DIR and update.conf (deploy/update/README.md).</p>
  {:else if u.error}<p class="d-empty">Can't check for updates: {u.error}.</p>
  {:else if u.available}
    <h5 id="up-new">New commits <span class="num">{u.count}</span></h5>
    <ul class="tool-list up-list" aria-labelledby="up-new">
      {#each u.commits ?? [] as c (c.sha)}<li class="row"><code>{short(c.sha)}</code><span>{c.subject}</span></li>{/each}
    </ul>
    {#if (u.count ?? 0) > (u.commits?.length ?? 0)}<p class="fine">And {(u.count ?? 0) - (u.commits?.length ?? 0)} older ones.</p>{/if}
  {/if}
  {#if u?.available || busy}
    <div class="up-act">
      <button type="button" class="btn up-go" disabled={(busy && !replaces) || !u?.available} onclick={() => confirm.showModal()}><Icon name="down" />Update</button>
    </div>
  {/if}
  {#if pct != null && (busy || st?.phase === "done")}
    <div class="up-prog"><progress max="100" value={pct} aria-label="Update progress"></progress><span class="num">{pct}%</span></div>
  {/if}
  <p class={st?.phase === "failed" || st?.phase === "rolled_back" || startError ? "field-err" : "saved"} role="status" aria-live="polite">
    {#if startError}{startError}
    {:else if st?.phase === "rolled_back" && st.error}Not updated: {st.error}
    {:else if st && st.phase !== "idle"}{PHASE[st.phase]}{#if st.phase === "done" && st.commit} to <code>{short(st.commit)}</code>{/if}{#if st.phase === "failed" && st.error}: {st.error}{/if}{/if}
  </p>
  {#if st?.phase === "failed" && st.log}
    <!-- Opens at the end: that is where the error is. -->
    <details class="up-log" ontoggle={(e) => { const p = e.currentTarget.querySelector("pre")!; p.scrollTop = p.scrollHeight; }}>
      <summary>Last lines of the log</summary>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <pre tabindex="0" role="region" aria-label="Last lines of the update log">{st.log}</pre>
      <p class="fine">The logs of the last 5 updates are in the update state folder on the server.</p>
    </details>
  {/if}
  {#if u?.checked_at}<p class="fine">{`Checked at ${new Date(u.checked_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}; at most once an hour.`}</p>{/if}
{/if}

<dialog class="up-confirm" bind:this={confirm} aria-labelledby="up-title" aria-describedby="up-desc">
  <h2 id="up-title">Update to <code>{short(v?.update?.tip)}</code>?</h2>
  <p id="up-desc">{v?.update?.count} new commit{v?.update?.count === 1 ? "" : "s"}. The server builds and tests this exact version, then installs it when no Bot is working. If it doesn't pass the checks, it goes back by itself.{#if replaces} It replaces <code>{short(st?.commit)}</code>, which is ready and waiting.{/if}{#if v?.running} {v.running} task{v.running === 1 ? "" : "s"} running now would be interrupted.{/if}</p>
  <footer>
    <!-- svelte-ignore a11y_autofocus -->
    <!-- Focus on the safe choice; the browser returns it to Update on close. -->
    <button type="button" class="btn" autofocus onclick={() => confirm.close()}>Cancel</button>
    <button type="button" class="btn up-go" onclick={start}>Update</button>
  </footer>
</dialog>

<style>
  .up-facts { display: grid; gap: 6px; margin: 0 0 12px; }
  .up-facts div { display: flex; gap: 12px; font-size: var(--t-sm); }
  .up-facts dt { width: 64px; color: var(--fg-dim); }
  .up-facts dd { margin: 0; }
  code { font-family: var(--mono); font-size: var(--t-xs); }
  .up-list { max-height: 240px; overflow: auto; }
  .up-list li.row { justify-content: flex-start; gap: 12px; }
  .up-prog { display: flex; align-items: center; gap: 10px; margin: 10px 0 4px; }
  .up-prog progress { flex: 1; height: 6px; appearance: none; border: 0; border-radius: 3px; overflow: hidden; background: var(--bg-sunken); }
  .up-prog progress::-webkit-progress-bar { background: var(--bg-sunken); }
  .up-prog progress::-webkit-progress-value { background: var(--signal); transition: width .4s; }
  .up-prog progress::-moz-progress-bar { background: var(--signal); }
  .up-prog span { width: 3rem; text-align: right; font-size: var(--t-sm); font-variant-numeric: tabular-nums; }
  .up-log { margin: 8px 0; font-size: var(--t-sm); }
  .up-log summary { width: fit-content; padding: 6px 0; cursor: pointer; color: var(--fg-dim); }
  .up-log pre { max-height: 40dvh; margin: 4px 0; padding: 10px; overflow: auto; background: var(--bg-sunken); border-radius: var(--r-sm); font-family: var(--mono); font-size: var(--t-xs); }
  .up-log pre:focus-visible { outline: 2px solid var(--focus); }
  .up-act { display: flex; margin: 12px 0 6px; }
  .up-go { background: var(--fg); color: var(--bg); box-shadow: none; }
  .up-go :global(.ic) { color: currentColor; }
  .up-go:disabled { opacity: .45; cursor: not-allowed; }
  .up-confirm { width: min(440px, 100% - 32px); padding: 20px; border: 0; border-radius: var(--r-xl); color: inherit; background: var(--bg-raised); box-shadow: var(--float); }
  .up-confirm::backdrop { background: var(--bg-scrim); }
  .up-confirm h2 { margin: 0 0 8px; font-size: var(--t-lg); }
  .up-confirm p { margin: 0 0 16px; color: var(--fg-dim); font-size: var(--t-sm); }
  .up-confirm footer { display: flex; justify-content: flex-end; gap: 8px; }
</style>
