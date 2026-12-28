<script lang="ts">
  // The Office's "View" menu (ADR 0030): what used to be icons without a name. A native popover, as ThreadMenu: the bar can't cut it.
  import { store } from "../lib/store.svelte.ts";
  import { about } from "../lib/officeseason.ts";
  import Characters from "./Characters.svelte";
  import Icon from "./Icon.svelte";

  let { t, lines = $bindable(), saving = $bindable(), still, full, sounds, fullscreen, wall, postcard }: { /** The time on show. */ t: number; lines: boolean; saving: boolean; /** Animations are off on this device: low power stays on. */ still: boolean; full: boolean; sounds: (on: boolean) => void; fullscreen: () => void; wall: () => void; postcard: () => void } = $props();
  let btn = $state<HTMLButtonElement>(), pop = $state<HTMLElement>();
  const items = () => [...pop!.querySelectorAll<HTMLElement>('input:enabled:not([type="radio"]:not(:checked)), button')];
  /** Under its button, or over it where the bar is at the bottom; always inside the window. */
  function place() {
    if (!btn || !pop) return;
    const r = btn.getBoundingClientRect(), over = r.top > innerHeight / 2, wide = Math.min(320, innerWidth - 32);
    Object.assign(pop.style, { width: `${wide}px`, left: `${Math.max(16, Math.min(r.right - wide, innerWidth - wide - 16))}px`, top: over ? "auto" : `${r.bottom + 6}px`, bottom: over ? `${innerHeight - r.top + 10}px` : "auto", maxHeight: `${(over ? r.top : innerHeight - r.bottom) - 18}px` });
  }
  function arrows(e: KeyboardEvent) {
    if ((e.target as HTMLInputElement).type === "radio" && e.key.startsWith("Arrow")) return; // the group's own: Tab goes on
    const l = items(), i = l.indexOf(document.activeElement as HTMLElement), next = { ArrowDown: (i + 1) % l.length, ArrowUp: (Math.max(i, 0) - 1 + l.length) % l.length, Home: 0, End: l.length - 1 }[e.key];
    if (next !== undefined) { e.preventDefault(); l[next].focus(); }
  }
  function go(act: () => void) { pop?.hidePopover(); act(); }
</script>

{#snippet item(icon: "links" | "users" | "battery" | "star" | "bell" | "folder" | "clock" | "sun" | "cat", id: string, label: string, note: string, on: boolean, set: (on: boolean) => void, off = false)}
  <label class:off><Icon name={icon} /><span><span id="ofv-{id}">{label}</span>{#if note}<small id="ofv-{id}-d">{note}</small>{/if}</span>
    <input type="checkbox" role="switch" aria-labelledby="ofv-{id}" aria-describedby={note ? `ofv-${id}-d` : undefined} checked={on} disabled={off} onchange={(e) => set(e.currentTarget.checked)} /></label>
{/snippet}

<svelte:window onresize={place} />
<button type="button" class="btn-icon" id="of-view" bind:this={btn} popovertarget="of-view-pop" aria-haspopup="dialog" aria-label="View" title="View"><Icon name="sliders" /></button>
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="th-menu" id="of-view-pop" popover="auto" role="dialog" aria-label="View" tabindex="-1" bind:this={pop} onbeforetoggle={(e) => { if (e.newState === "open") place(); }} ontoggle={(e) => { if (e.newState === "open") items()[0].focus(); }} onkeydown={arrows}>
  <Characters compact />
  <hr />
  {@render item("links", "lines", "Lines between Bots", "", lines, (on) => (lines = on))}
  {@render item("users", "names", "Names and roles", "The label under each Bot", store.officeNames, (on) => store.setOfficeNames(on))}
  {@render item("folder", "projects", "Projects", "Tap one: only who works on it stays lit", store.officeProjects, (on) => store.setOfficeProjects(on))}
  {@render item("sun", "morning", "This morning", "Once a day: what waits for you, what stopped and what is done", store.officeMorning, (on) => store.setOfficeMorning(on))}
  {@render item("clock", "away", "While you were away", "What ended and what waits for you, when you come back", store.officeAway, (on) => store.setOfficeAway(on))}
  {@render item("battery", "power", "Low power", still ? "Animations are off on this device" : "Moves only when something changes", still || saving, (on) => (saving = on), still)}
  {@render item("star", "tree", "Seasonal decorations", about(t), store.officeTree, (on) => store.setOfficeTree(on))}
  {@render item("cat", "cats", "Cats", "They wander, sleep and play, and eat only when a real feeder gives a meal", store.officeCats, (on) => store.setOfficeCats(on))}
  {@render item("bell", "sounds", "Sounds", "Only in the Office: when one needs you, when a job is done, and when SuperBot is updated", store.officeSounds, sounds)}
  <hr />
  <button type="button" onclick={() => go(postcard)}><Icon name="download" /><span>Today's postcard</span></button>
  <button type="button" onclick={() => go(fullscreen)}><Icon name="full" /><span>{full ? "Leave full screen" : "Full screen"}</span></button>
  <button type="button" onclick={() => go(wall)}><Icon name="wall" /><span>Wall mode<small>For a second monitor, with nothing private</small></span></button>
</div>

<style>
  .th-menu { cursor: default; white-space: normal; }
  label, .th-menu button { display: flex; align-items: center; gap: 12px; width: 100%; min-height: var(--tap); padding: 6px 10px; border-radius: var(--r-sm); font-size: var(--t-md); text-align: left; cursor: pointer; }
  label > span, .th-menu button > span { flex: 1; min-width: 0; }
  small { display: block; font-size: var(--t-xs); color: var(--fg-dim); }
  .th-menu :global(.ic) { width: 18px; height: 18px; margin: 0; }
  :is(label, .th-menu button):hover { background: var(--bg-hover); } .off { cursor: default; } .off:hover { background: none; }
  hr { height: 1px; margin: 6px 10px; border: 0; background: var(--line); }
</style>
