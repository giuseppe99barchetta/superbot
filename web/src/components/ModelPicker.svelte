<script lang="ts">
  // Developer B: model + effort of one Bot as ONE control: a pill ("Sonnet 5.5 · High") that opens one popover
  // (a bottom sheet on a phone) with the models and, under them, the effort the chosen model supports.
  // Used in the composer, the Bot panel and Settings. Saved on click. The popover never takes focus from the
  // field you were typing in (mousedown is prevented), so the keyboard stays up. MWG: popover, viewport-aware-dropdowns.
  import { store } from "../lib/store.svelte.ts";
  import { choices, modelPatch, models } from "../lib/models.ts";
  import { cap } from "../lib/format.ts";
  import Icon from "./Icon.svelte";
  import type { Bot, Model } from "../lib/types.ts";
  let { bot, idp, chip = false }: { bot: Bot; idp: string; chip?: boolean } = $props();
  let list = $state<Model[] | null>(null);
  $effect(() => { const h = bot.harness; list = null; models(h).then((l) => { if (bot.harness === h) list = l; }); });
  const c = $derived(list ? choices(list, bot) : null);
  const efforts = $derived(c?.current.efforts ?? []);
  const effort = $derived(efforts.includes(bot.effort ?? "") ? bot.effort : null); // an effort the model lacks isn't shown
  const name = $derived(!c ? "Loading…" : c.current.id ? c.current.label : "Default");
  const label = $derived(`${name}${effort ? ` · ${cap(effort)}` : ""}`);
  const short = (e: string) => (e === "medium" ? "Med" : cap(e)); // the narrow composer shortens the effort, never the model name
  let pop = $state<HTMLElement>();
  let btn = $state<HTMLButtonElement>();
  const keepFocus = (e: Event) => e.preventDefault(); // a tap here must not blur the textarea
  function place() { // phone: the CSS sheet. Wider: next to the pill, above it when it is low on the screen.
    if (!pop || !btn) return;
    pop.removeAttribute("style");
    if (matchMedia("(max-width: 720px)").matches) return;
    const r = btn.getBoundingClientRect(), w = pop.offsetWidth, up = r.top > innerHeight - r.bottom;
    Object.assign(pop.style, { left: `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`, ...(up ? { bottom: `${innerHeight - r.top + 6}px`, top: "auto" } : { top: `${r.bottom + 6}px` }) });
    pop.style.maxHeight = `${(up ? r.top : innerHeight - r.bottom) - 16}px`;
  }
  // Claude has both kinds: say which is which. A harness without aliases keeps one plain list.
  const groups = $derived.by(() => {
    const opts = c?.opts ?? [], latest = opts.filter((m) => m.latest);
    if (!latest.length) return [{ head: "Model", opts }];
    return [{ head: "Always the latest version", opts: [opts[0], ...latest] }, { head: "Exact version", opts: opts.slice(1).filter((m) => !m.latest) }];
  });
  const save = (body: { model?: string | null; effort?: string | null }) => store.patchBot(body, bot.id);
</script>

<button type="button" id="{idp}-model" bind:this={btn} class="mp" class:chip popovertarget="{idp}-pop" disabled={!c} aria-label="{bot.name}'s model and effort: {label}" onmousedown={keepFocus}>
  <span class="mp-n">{name}</span>{#if effort}<span class="mp-e">&nbsp;· <span class="e-full">{cap(effort)}</span><span class="e-short">{short(effort)}</span></span>{/if}<Icon name="down" />
</button>
<!-- svelte-ignore a11y_no_noninteractive_element_interactions: only keeps the field's focus; the buttons inside are the controls -->
<div id="{idp}-pop" class="mp-pop" popover="auto" bind:this={pop} ontoggle={(e) => { if ((e as ToggleEvent).newState === "open") place(); }} role="group" aria-label="{bot.name}'s model and effort" onmousedown={keepFocus}>
  {#if c}
    {#each groups as g (g.head)}
      <p class="mp-h">{g.head}</p>
      <div class="mp-list" role="group" aria-label={g.head}>
        {#each g.opts as m (m.id)}
          <button type="button" aria-pressed={m === c.current} onclick={() => save(modelPatch(list!, bot, m.id))}><span>{m.label}</span>{#if m === c.current}<Icon name="check" />{/if}</button>
        {/each}
      </div>
    {/each}
    {#if efforts.length}
      <p class="mp-h">Effort</p>
      <div class="seg mp-seg" role="group" aria-label="Effort">
        {#each ["", ...efforts] as e (e)}<button type="button" aria-pressed={e === (effort ?? "")} onclick={() => save({ effort: e || null })}>{e ? cap(e) : "Default"}</button>{/each}
      </div>
    {/if}
  {/if}
</div>

<style>
  .mp { display: inline-flex; align-items: center; min-width: 0; max-width: 100%; min-height: 36px; padding: 0 10px 0 12px; border-radius: var(--r-pill);
    box-shadow: inset 0 0 0 1px var(--line-strong); font-size: var(--t-sm); font-weight: var(--w-med); }
  .mp span { white-space: nowrap; }
  .mp-n { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .e-short { display: none; }
  @container composer-bar (max-width: 370px) { .chip .e-full { display: none; } .chip .e-short { display: inline; } }
  .mp :global(.ic) { flex: none; width: 14px; height: 14px; margin-left: 6px; }
  .mp:hover:not(:disabled) { background: var(--bg-hover); }
  .mp:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .mp.chip { min-height: 28px; box-shadow: none; max-width: none; flex: 0 1 auto; }
  .mp-pop { position: fixed; inset: auto; margin: 0; width: min(320px, 100% - 16px); padding: 8px; border: 0; border-radius: var(--r-md); background: var(--bg-raised); color: inherit;
    box-shadow: var(--float); overflow: auto; overscroll-behavior: contain; }
  .mp-pop:not(:popover-open) { display: none; }
  .mp-h { margin: 8px 8px 4px; font-size: var(--t-xs); font-weight: var(--w-semi); color: var(--fg-dim); text-transform: uppercase; letter-spacing: .04em; }
  .mp-h:first-child { margin-top: 2px; }
  .mp-list { display: grid; }
  .mp-list button { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 40px; padding: 0 10px; border-radius: var(--r-sm); text-align: left; font-size: var(--t-md); }
  .mp-list button:hover { background: var(--bg-hover); }
  .mp-list button[aria-pressed="true"] { background: var(--bg-active); font-weight: var(--w-semi); }
  .mp-list button:focus-visible, .mp-seg button:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
  .mp-seg { display: flex; flex-wrap: wrap; margin: 0 4px 4px; }
  .mp-seg button { flex: 1 1 auto; min-height: 36px; }
  .mp-seg button[aria-pressed="true"] { background: var(--bg-raised); color: var(--fg); box-shadow: var(--edge), var(--lift); }
  @media (max-width: 374px) { .mp.chip :global(.ic) { margin-left: 2px; } }
  @media (max-width: 720px) {
    .mp { min-height: 44px; font-size: 16px; }
    .mp.chip { min-height: 40px; font-size: 14px; }
    :global(html[data-kb]) .mp.chip { min-height: 32px; }
    .mp-pop { inset: auto 0 0; width: 100%; max-height: calc(100% - 56px);
      padding: 14px 12px max(14px, env(safe-area-inset-bottom)); border-radius: var(--r-xl) var(--r-xl) 0 0; }
    :global(html[data-kb]) .mp-pop { padding-bottom: 14px; }
    .mp-pop::backdrop { background: var(--bg-scrim); }
    .mp-list button, .mp-seg button { min-height: 48px; }
  }
</style>
