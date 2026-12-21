<script lang="ts">
  // The system dot in the bar's foot: ok / warnings / problem / unknown. Colour is never the only sign: the icon differs too.
  // Click: a native popover with disk, memory, last backup, Telegram and the warnings in words.
  import { onMount } from "svelte";
  import { ago, gb } from "../lib/format.ts";
  import { health, healthLabel, refreshHealth, startHealth, WARNING_TEXT } from "../lib/health.svelte.ts";
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";

  const h = $derived(health.data);
  const level = $derived(h ? h.level : "unknown");
  const ICON = { ok: "check", warn: "info", bad: "close", unknown: "clock" } as const;
  const used = (x: { free: number; total: number } | { available: number; total: number }) => Math.round((1 - ("free" in x ? x.free : x.available) / x.total) * 100);
  onMount(startHealth);
  const id = $props.id();
</script>

<button type="button" class="hp-btn" data-level={level} popovertarget="{id}-pop" aria-label={healthLabel(h)} title={healthLabel(h)}>
  <span class="hp-dot" aria-hidden="true"><Icon name={ICON[level]} /></span>
</button>
<div class="hp-pop" popover id="{id}-pop" aria-label="System" ontoggle={(e) => { if ((e as ToggleEvent).newState === "open") refreshHealth(); }}>
  <h2>System <span data-level={level}>{h ? (h.level === "ok" ? "ok" : h.level === "warn" ? "needs a look" : "problem") : "unknown"}</span></h2>
  {#if !h}
    <p class="hp-note">Couldn't read the system's state. Trying again every minute.</p>
  {:else}
    <dl>
      {#if h.disk}<dt>Disk</dt><dd><meter min="0" max="100" value={used(h.disk)} high="90" optimum="0" aria-label="Disk used">{used(h.disk)}%</meter><span>{gb(h.disk.free)} free of {gb(h.disk.total)}</span></dd>{/if}
      {#if h.mem}<dt>Memory</dt><dd><meter min="0" max="100" value={used(h.mem)} high="90" optimum="0" aria-label="Memory used">{used(h.mem)}%</meter><span>{gb(h.mem.available)} free of {gb(h.mem.total)}</span></dd>{/if}
      <dt>Last backup</dt><dd><span>{h.backup == null ? "not configured" : h.backup.lastAt == null ? "none yet" : ago(h.backup.lastAt)}</span></dd>
      <dt>Telegram</dt><dd><span>{!h.telegram.on ? "off" : h.telegram.lastOkAt == null ? "on · not heard yet" : `ok · ${ago(h.telegram.lastOkAt)}`}</span></dd>
    </dl>
    {#if h.warnings.length}<ul class="hp-warn">{#each h.warnings as w (w)}<li><Icon name="info" />{WARNING_TEXT[w]}</li>{/each}</ul>{/if}
    <p class="hp-note">Checked {ago(h.checkedAt)}.</p>
    {#if h.system}<button type="button" class="link hp-more" popovertarget="{id}-pop" popovertargetaction="hide" onclick={() => store.openSettings("system")}>Open System</button>{/if}
  {/if}
</div>

<style>
  .hp-btn { width: 36px; height: 36px; display: inline-grid; place-items: center; border-radius: var(--r-sm); flex-shrink: 0; }
  .hp-btn:hover { background: var(--bg-hover); }
  .hp-dot { width: 20px; height: 20px; display: grid; place-items: center; border-radius: 50%; background: var(--hp, var(--fg-dim)); color: var(--hp-ink, var(--bg)); }
  .hp-dot :global(.ic) { width: 12px; height: 12px; stroke-width: 2.6; }
  [data-level="ok"] { --hp: var(--live); --hp-ink: var(--on-signal); }
  [data-level="warn"] { --hp: var(--attn); --hp-ink: var(--bg); }
  [data-level="bad"] { --hp: var(--fail-ink); --hp-ink: var(--bg); }
  .hp-pop { position: fixed; inset: auto auto 64px 12px; margin: 0; width: min(300px, 100vw - 24px); padding: 14px 16px; border: 0; border-radius: var(--r-lg); background: var(--bg-raised); color: inherit; box-shadow: var(--float); }
  .hp-pop:not(:popover-open) { display: none; }
  h2 { margin: 0 0 10px; font-size: var(--t-md); font-weight: var(--w-bold); }
  h2 span { font-size: var(--t-sm); font-weight: var(--w-med); color: var(--fg-dim); } h2 span[data-level="bad"] { color: var(--fail-ink); }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 8px 14px; margin: 0; font-size: var(--t-sm); }
  dt { color: var(--fg-dim); } dd { margin: 0; display: grid; gap: 2px; }
  meter { width: 100%; height: 8px; }
  dd span { font-size: var(--t-xs); color: var(--fg-dim); } dl dd:not(:has(meter)) span { font-size: var(--t-sm); color: var(--fg); }
  .hp-warn { list-style: none; margin: 12px 0 0; padding: 0; display: grid; gap: 6px; font-size: var(--t-sm); }
  .hp-warn li { display: flex; gap: 8px; align-items: flex-start; } .hp-warn :global(.ic) { width: 16px; height: 16px; flex-shrink: 0; margin-top: 2px; color: var(--attn); }
  .hp-note { margin: 10px 0 0; font-size: var(--t-xs); color: var(--fg-dim); }
  .hp-more { min-height: 32px; margin-top: 6px; font-size: var(--t-sm); }
  @media (max-width: 720px) { .hp-btn { width: 44px; height: 44px; } .hp-more { min-height: 44px; } }
</style>
