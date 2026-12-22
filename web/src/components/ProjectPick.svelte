<script lang="ts">
  // Which project a request is in: the one being written, or one already there, which then moves. A native popover, as ThreadMenu.
  import { tick } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";

  let { value, pick, thread = false, icon = false, title = "", disabled = false }: {
    value: string | null; pick: (v: string | null) => void; /** It exists already. */ thread?: boolean;
    /** Just an icon, in a row about `title`. */ icon?: boolean; title?: string; disabled?: boolean;
  } = $props();
  const id = $props.id();
  let pop = $state<HTMLElement>(), btn = $state<HTMLButtonElement>(), open = $state(false);
  const name = $derived(store.projectName(value));
  const heading = $derived(thread ? "Move this request to" : "Project of the new request");

  function place(e: ToggleEvent) { // over the composer, or next to its button, on the side with more room
    if (e.newState !== "open" || !btn || !pop) return;
    open = true;
    const form = btn.closest("form"), r = (form ?? btn).getBoundingClientRect(), over = !!form || r.top > innerHeight - r.bottom;
    Object.assign(pop.style, form ? { left: `${r.left}px` } : { right: `${innerWidth - r.right}px` },
      over ? { top: "auto", bottom: `${innerHeight - r.top + 6}px` } : { top: `${r.bottom + 6}px`, bottom: "auto" },
      { maxHeight: `${Math.min(520, (over ? r.top : innerHeight - r.bottom) - 14)}px` });
  }
  async function toggled(e: ToggleEvent) {
    open = e.newState === "open";
    if (!open) return;
    await tick();
    (pop?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? pop?.querySelector("button"))?.focus();
  }
  function arrows(e: KeyboardEvent) {
    const items = [...pop!.querySelectorAll("button")], i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: (i + 1) % items.length, ArrowUp: (i - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
    if (next !== undefined) { e.preventDefault(); items[next].focus(); }
  }
  function choose(v: string | null) { pop?.hidePopover(); pick(v); }
  function create() { const done = pick; pop?.hidePopover(); store.newProject = { done }; }
</script>

{#if icon}<button type="button" class="btn-icon" bind:this={btn} popovertarget="pp-{id}" {disabled} aria-haspopup="dialog" aria-label="Move “{title}” to another project" title="Move to another project"><Icon name="folder" /></button>
{:else}<button type="button" class="to pp" data-on={!!name} bind:this={btn} popovertarget="pp-{id}" {disabled} aria-haspopup="dialog" aria-label="{name ? `In the project ${name}` : 'In no project'}. Change"><Icon name="folder" /><span class="th-t">{name ?? "No project"}</span><Icon name="down" /></button>{/if}
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="th-menu" id="pp-{id}" popover="auto" role="dialog" aria-label={heading} tabindex="-1" bind:this={pop} onbeforetoggle={place} ontoggle={toggled} onkeydown={arrows}>
  {#if open}
    <h3>{heading}</h3>
    {#if store.projectsFailed}<h3>The projects couldn't be read.</h3>{/if}
    <ul role="list">
      <li><button type="button" aria-pressed={value === null} onclick={() => choose(null)}><Icon name="close" /><span class="th-t">No project</span></button></li>
      {#each store.openProjects as p (p.id)}<li><button type="button" aria-pressed={value === p.id} onclick={() => choose(p.id)}><Icon name="folder" /><span class="th-t">{p.name}</span></button></li>{/each}
      <li><button type="button" onclick={create}><Icon name="plus" /><span class="th-t">New project…</span></button></li>
    </ul>
  {/if}
</div>

<style>
  .to.pp { flex: 0 1 auto; } .pp[data-on="true"] { color: var(--fg); }
</style>
