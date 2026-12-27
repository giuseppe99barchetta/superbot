<script lang="ts">
  // Settings: the Bots' actions that leave this server or change it, only watched (ADR 0040).
  import type { Snippet } from "svelte";
  import { getActions } from "../lib/api.ts";
  import { dayTime, HARNESS_NAMES } from "../lib/format.ts";
  import { store, whenBack } from "../lib/store.svelte.ts";
  import type { Setting, Watched } from "../lib/types.ts";

  let { active, setting, save, note }: {
    active: boolean; setting: (k: string) => Setting | undefined; save: (s: Setting, value: number | boolean | null, input?: HTMLInputElement) => Promise<void>; note: Snippet<[Setting]>;
  } = $props();
  const mode = $derived(setting("guard_mode"));
  const KINDS: Record<string, string> = { publish: "Publish", root: "Act as administrator", remote: "Reach another machine", system: "Change services or containers", connector: "Use a connector", delete: "Delete folders elsewhere" };
  const DECISIONS: Record<string, string> = { would_ask: "Would ask", free: "Free", seen: "Seen" };

  let list = $state<Watched | null>(null), error = $state("");
  async function load() {
    try { list = await getActions(); error = ""; } catch (err) { error = err instanceof Error ? err.message : String(err); }
  }
  $effect(() => { void store.settingsRev; if (active) load(); });
  whenBack(() => error, load);
</script>

{#if mode}
  <div class="field-switch">
    <label for="set-guard_mode"><b>Only watch</b><span>Keeps a list of these actions for 30 days: what was done, never the command. No Bot is stopped and nobody is asked. From the next message or task.</span>{@render note(mode)}</label>
    <input type="checkbox" role="switch" id="set-guard_mode" checked={mode.value > 0} onchange={(e) => save(mode, e.currentTarget.checked ? 1 : 0, e.currentTarget)} />
  </div>
{/if}
<p class="fine"><b>The list isn't complete.</b> It sees the commands and connectors of Claude Code and Codex, not Pi. It misses what a script or a program does, commands kept in a variable, the checks of routines, and what is done on the screen. A line says that a Bot started something, not that it worked. All Bots run as one Linux user, so it helps to find mistakes, and proves nothing.</p>

{#if error}<p class="d-empty">Couldn't load it: {error}. <button type="button" class="link" onclick={load}>Try again</button></p>
{:else if !list}<p class="d-empty">Loading…</p>
{:else}
  <h4>Last 7 days</h4>
  {#if list.week.length}<ul class="set-bots" aria-label="Last 7 days">
    {#each list.week as w (w.kind)}
      <li><span class="t-main"><b>{KINDS[w.kind] ?? w.kind}</b><span>{[w.wouldAsk && `would have asked: ${w.wouldAsk}`, w.free && `free: ${w.free}`].filter(Boolean).join(" · ") || "would not have asked"}</span></span><span class="num">{w.count}</span></li>
    {/each}</ul>
  {:else}<p class="d-empty">Nothing yet.</p>{/if}
  {#if list.actions.length}
    <h4>Latest <span>50 at most</span></h4>
    <ul class="set-bots" aria-label="Latest actions">
      {#each list.actions as a (a.id)}
        <li><span class="t-main"><b class="what">{a.what}</b><span>{[store.bot(a.botId)?.name ?? "Deleted Bot", HARNESS_NAMES[a.harness] ?? a.harness, store.projectName(a.project), dayTime(a.at)].filter(Boolean).join(" · ")}</span></span><span class="pill" data-st={a.decision === "would_ask" ? "wait" : "off"}>{DECISIONS[a.decision] ?? a.decision}</span></li>
      {/each}
    </ul>
  {/if}
{/if}

<style>
  h4 { margin-top: 26px; }
  .t-main { display: grid; gap: 2px; }
  .what { overflow-wrap: anywhere; }
</style>
