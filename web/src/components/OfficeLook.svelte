<script lang="ts">
  // How a Bot's person looks in the Office (ADR 0030): a haircut with its clothes, and a pair of skin and hair colour. Each choice is on at once, here and in the scene, and is saved.
  // The avatar elsewhere stays, unless Settings has people instead of robots, and so do the colour of the clothes, which says whose they are, and what the room gives to wear.
  import { untrack } from "svelte";
  import type { Attachment } from "svelte/attachments";
  import { store } from "../lib/store.svelte.ts";
  import { patchBot } from "../lib/api.ts";
  import { CUTS, person, TONES, wears, type Look } from "../lib/officeart.ts";
  import Icon from "./Icon.svelte";

  let { bot, save }: { bot: Look; /** Yours, at your desk: kept on this device, so it is saved at once. */ save?: (look: string | null) => void } = $props();
  const uid = $props.id(), id = untrack(() => bot.id), cuts = Object.keys(CUTS);
  let open = $state(false), refused = $state(""), said = $state("");
  let want = $state<string | null>(); // being saved; the server's news of the change before must not move the choice back
  const now = $derived(want === undefined ? bot.look ?? null : want), [cut, tone] = $derived(wears({ ...bot, look: now }));
  const style = (c: string) => `Style ${cuts.indexOf(c) + 1} of ${cuts.length}: ${CUTS[c].says}, ${CUTS[c].top}`, colours = (t: number) => `Colours ${t + 1} of ${TONES.length}: ${TONES[t][2]}`;
  const face = (look: string): Attachment<HTMLCanvasElement> => (c) => { const g = c.getContext("2d")!; g.clearRect(0, 0, 32, 32); g.drawImage(person({ id, color: bot.color, shape: bot.shape, look }, {}), 0, -4); };
  const put = (look: string | null) => { const x = store.bot(id); if (x) x.look = look; };

  /** One change at a time: the last one asked meanwhile goes after it. Refused, it is again as it was. */
  async function wear(look: string | null) {
    if (look === now) return;
    if (save) return save(look);
    let saved = bot.look ?? null;
    const going = want !== undefined;
    want = look; refused = ""; put(look);
    if (going) return;
    for (let sent: string | null | undefined; (sent = want) !== undefined; ) {
      put(sent);
      try { await patchBot(id, { look: sent }); saved = sent; } catch (e) { if (want === sent) refused = e instanceof Error ? e.message : String(e); }
      if (want === sent) want = undefined;
    }
    put(saved);
  }
  function surprise() {
    let look = now;
    while (look === now || look === `${cut}.${tone}`) look = `${cuts[Math.floor(Math.random() * cuts.length)]}.${Math.floor(Math.random() * TONES.length)}`;
    void wear(look); tell();
  }
  const tell = () => { said = `${style(cut)}. ${colours(tone)}`; }; // the choices say it by themselves, these two buttons don't
</script>

{#snippet pick(group: string, value: string, name: string, on: boolean)}
  <label title={name}><input type="radio" name="{uid}-{group}" {value} checked={on} aria-label={name} onchange={() => wear(value)} /><canvas width="32" height="32" aria-hidden="true" {@attach face(value)}></canvas></label>
{/snippet}

<section class="look" aria-labelledby="{uid}-t">
  <h3 id="{uid}-t">{save ? "Your look in the Office" : "Look in the Office"}</h3>
  <details class="tk-more" bind:open><summary>Change {save ? "your" : "its"} look</summary>
    {#if open}<div class="all">
      <button type="button" class="btn" onclick={surprise}><Icon name="retry" /><span>Surprise me</span></button>
      <fieldset><legend>Hair and clothes</legend><div>{#each cuts as c (c)}{@render pick("cut", `${c}.${tone}`, style(c), c === cut)}{/each}</div></fieldset>
      <fieldset><legend>Skin and hair colour</legend><div>{#each TONES as _, t (t)}{@render pick("tone", `${cut}.${t}`, colours(t), t === tone)}{/each}</div></fieldset>
      {#if refused}<p class="bad" role="alert">Couldn't save it: {refused}</p>{/if}
      <p>{save ? "On this device only." : store.avatars === "people" ? "Everywhere on this device: Settings has people instead of robots." : "Only in here: the robot in the chat stays the same."}</p>
      <button type="button" class="btn-ghost" aria-disabled={now === null} onclick={() => { if (now !== null) { void wear(null); tell(); } }}>Back to {save ? "your" : "its"} first look</button>
      <p class="sr-only" role="status">{said}</p>
    </div>{/if}
  </details>
</section>

<style>
  .look { position: relative; padding-top: 14px; border-top: 1px solid var(--line); } h3 { margin: 0; font-size: var(--t-sm); font-weight: var(--w-semi); }
  .all { display: grid; gap: 12px; justify-items: start; padding-top: 4px; }
  fieldset { width: 100%; min-width: 0; margin: 0; padding: 0; border: 0; } legend { padding: 0 0 6px; font-size: var(--t-sm); color: var(--fg-dim); } fieldset > div { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 6px; }
  label { position: relative; display: grid; place-items: center; min-height: var(--tap); border: 2px solid transparent; border-radius: var(--r-sm); background: var(--bg-sunken); cursor: pointer; } label:hover { background: var(--bg-hover); }
  label:has(:checked) { border-color: var(--fg); } label:has(:focus-visible) { outline: 2px solid var(--focus); outline-offset: 2px; }
  input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; } canvas { width: 40px; height: 40px; max-width: 100%; object-fit: contain; image-rendering: pixelated; }
  p:not(.sr-only) { margin: 0; font-size: var(--t-sm); color: var(--fg-dim); overflow-wrap: anywhere; } p.bad:not(.sr-only) { color: var(--fail-ink); } .btn-ghost { margin-left: -10px; }
  @media (pointer: coarse) { :is(.btn, .btn-ghost) { min-height: var(--tap); } }
  @media (forced-colors: active) { label { border-color: Canvas; } label:has(:checked) { border-color: Highlight; } } /* or every face has the edge of the chosen one */
</style>
