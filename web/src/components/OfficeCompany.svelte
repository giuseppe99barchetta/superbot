<script lang="ts">
  // The company on the Office's sign (ADR 0030): its name, and one of a few symbols of ours. Saved on the server, for every device. MWG forms.
  import type { Attachment } from "svelte/attachments";
  import { store } from "../lib/store.svelte.ts";
  import { putCompany } from "../lib/api.ts";
  import { emblem, EMBLEMS } from "../lib/officeart.ts";
  import { COMPANY } from "../lib/officethings.ts";

  // What you changed here and didn't save; the rest follows the server, or Save would put back what another device has changed.
  let typed = $state<string | null>(null), picked = $state<string | null>(null), saving = $state(false), refused = $state(""), said = $state("");
  const draw = (s: string): Attachment<HTMLCanvasElement> => (c) => c.getContext("2d")!.drawImage(emblem(s), 0, 0);
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (saving) return;
    const sent = [typed, picked], want = { name: (typed ?? store.company.name).trim(), symbol: picked ?? store.company.symbol };
    saving = true; refused = said = "";
    try { await putCompany(want); store.company = { ...want, name: want.name || COMPANY.name }; if (typed === sent[0]) typed = null; if (picked === sent[1]) picked = null; said = "Saved."; } catch (err) { refused = err instanceof Error ? err.message : String(err); }
    saving = false;
  }
</script>

<form class="co" onsubmit={save}>
  <h3>Your company</h3>
  <label for="of-co">Name on the sign</label>
  <input class="input" id="of-co" maxlength="40" autocomplete="off" aria-invalid={!!refused} aria-describedby="of-co-h" bind:value={() => typed ?? store.company.name, (v) => (typed = v)} oninput={() => { refused = said = ""; }} />
  <fieldset><legend>Symbol</legend><div>{#each Object.entries(EMBLEMS) as [id, { says }] (id)}<label title={says}><input type="radio" name="of-co-symbol" value={id} aria-label={says} checked={(picked ?? store.company.symbol) === id} onchange={() => { picked = id; refused = said = ""; }} /><canvas width="14" height="14" aria-hidden="true" {@attach draw(id)}></canvas></label>{/each}</div></fieldset>
  <div class="end"><button type="submit" class="btn" aria-disabled={saving}>Save</button><p class:bad={!!refused} id="of-co-h" aria-live="polite">{refused || said || `Leave it empty for ${COMPANY.name}`}</p></div>
</form>

<style>
  .co { display: grid; gap: 8px; padding-top: 14px; border-top: 1px solid var(--line); } h3 { margin: 0; font-size: var(--t-sm); font-weight: var(--w-semi); }
  .co > label, legend { font-size: var(--t-sm); color: var(--fg-dim); } .input { min-width: 0; width: 100%; } .input[aria-invalid="true"] { border-color: var(--fail-ink); }
  fieldset { min-width: 0; margin: 4px 0; padding: 0; border: 0; } legend { padding: 0 0 6px; } fieldset > div { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 6px; }
  fieldset label { position: relative; display: grid; place-items: center; min-height: var(--tap); border: 2px solid transparent; border-radius: var(--r-sm); background: var(--bg-sunken); cursor: pointer; } fieldset label:hover { background: var(--bg-hover); }
  fieldset label:has(:checked) { border-color: var(--fg); } fieldset label:has(:focus-visible) { outline: 2px solid var(--focus); outline-offset: 2px; }
  fieldset input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; } canvas { width: 28px; height: 28px; image-rendering: pixelated; }
  .end { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; } p { margin: 0; flex: 1 1 12ch; font-size: var(--t-sm); color: var(--fg-dim); overflow-wrap: anywhere; } p.bad { color: var(--fail-ink); }
  @media (max-width: 720px) { .input { font-size: 16px; } } /* no zoom on iOS focus */
  @media (pointer: coarse) { .btn, .input { min-height: var(--tap); } }
  @media (forced-colors: active) { fieldset label { border-color: Canvas; } fieldset label:has(:checked) { border-color: Highlight; } }
</style>
