<script lang="ts">
  // Who you see for each Bot, on this device: in the lists, in the chats and in the Office.
  import { store } from "../lib/store.svelte.ts";
  let { compact = false }: { compact?: boolean } = $props();
  const uid = $props.id();
  const ALL = [["people", "People", "People in the Office. They move, rest, come and go."], ["robots", "Robots", "They stay at their desks, without expressions."], ["none", "Status only", "No characters: a name, a colour and what it does."]] as const;
</script>

<fieldset class:compact>
  <legend>Characters <span>This device only</span></legend>
  <div>{#each ALL as [v, label, says] (v)}<label><input type="radio" name="{uid}-c" value={v} checked={store.cast === v} aria-describedby={compact ? undefined : `${uid}-${v}`} onchange={() => store.setCast(v)} /><span><b>{label}</b>{#if !compact}<small id="{uid}-{v}">{says}</small>{/if}</span></label>{/each}</div>
  {#if compact}<p role="status">{ALL.find(([v]) => v === store.cast)![2]}</p>{/if}
</fieldset>

<style>
  fieldset { min-width: 0; margin: 0; padding: 12px 0; border: 0; border-top: 1px solid var(--line); } legend { float: left; width: 100%; padding: 0 0 6px; font-weight: var(--w-semi); } legend + * { clear: both; } legend span { margin-left: 6px; font-size: var(--t-sm); font-weight: 400; color: var(--fg-dim); }
  label { display: flex; align-items: center; gap: 12px; min-height: var(--tap); padding: 8px 0; cursor: pointer; } b { font-weight: var(--w-med); } small { display: block; font-size: var(--t-sm); color: var(--fg-dim); }
  input { flex: none; width: 18px; height: 18px; margin: 0; accent-color: var(--fg); }
  .compact { padding: 6px 10px; border: 0; } .compact legend { font-size: var(--t-md); font-weight: 400; } .compact legend span { display: none; }
  .compact > div { display: grid; grid-template-columns: 1fr 1fr 1.25fr; gap: 2px; padding: 2px; border-radius: var(--r-sm); background: var(--bg-sunken); }
  .compact label { justify-content: center; min-height: 36px; padding: 0 4px; border-radius: calc(var(--r-sm) - 2px); font-size: var(--t-sm); white-space: nowrap; } .compact input { position: absolute; opacity: 0; pointer-events: none; }
  .compact label:has(:checked) { background: var(--bg); box-shadow: 0 0 0 1px var(--line-strong); } .compact label:has(:focus-visible) { outline: 2px solid var(--focus); }
  p { margin: 6px 0 0; font-size: var(--t-xs); color: var(--fg-dim); }
  @media (pointer: coarse) { .compact label { min-height: var(--tap); } }
</style>
