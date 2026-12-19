<script lang="ts">
  // Developer A: the New Bot window. A name, a look and a harness; the server does the rest.
  import { store } from "../lib/store.svelte.ts";
  import { HARNESS_NAMES, cap } from "../lib/format.ts";
  import Avatar, { SHAPES } from "./Avatar.svelte";
  import Icon from "./Icon.svelte";

  const COLORS = ["#f5f5f5", "#9a6b3f", "#e5484d", "#e8702e", "#e9a23b", "#4cc06a", "#4fb5a5", "#3b82f6", "#8b5cf6", "#e64a9c", "#7a7a7a"];
  const COLOR_NAMES = ["White", "Brown", "Red", "Orange", "Amber", "Green", "Teal", "Blue", "Violet", "Pink", "Gray"];
  const pickOne = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];

  let dialog = $state<HTMLDialogElement>();
  let name = $state("");
  const templates = [
    ["Researcher","Investigate questions, compare primary sources and flag uncertainty. Return a short evidence summary with links."],
    ["Reviewer","Review proposed work. Prioritize correctness, identify risks and suggest concrete tests. Do not edit files unless asked."],
    ["Writer","Draft concise copy for the requested audience. Check claims against the supplied material and highlight missing details."],
    ["Planner","Turn goals into ordered tasks with dependencies, success criteria and clear ownership."],
  ];
  let job = $state("");
  let preset = $state("");
  let color = $state(COLORS[0]);
  let shape = $state("waddle");
  let harness = $state("claude");
  let error = $state("");
  let busy = $state(false);
  const harnesses = $derived(store.harnesses.length ? store.harnesses : Object.keys(HARNESS_NAMES));

  export function open() {
    job = ""; preset = "";
    name = ""; error = ""; busy = false;
    color = pickOne(COLORS); shape = pickOne(Object.keys(SHAPES)); harness = store.defaultHarness;
    dialog?.showModal(); // the focus goes to the name (autofocus), Esc closes, and the focus returns to "+"
  }
  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    busy = true;
    try {
      await store.createBot({ name: name.trim(), color, shape, harness, job: job.trim() });
      dialog?.close();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    busy = false;
  }
</script>

<!-- A click outside closes it: closedby="any", and by hand where that isn't supported (Safari). The form fills the dialog. -->
<dialog class="nb" bind:this={dialog} aria-labelledby="nb-title" closedby="any" onclick={(e) => { if (e.target === dialog) dialog?.close(); }}>
  <form onsubmit={submit}>
    <header class="nb-head"><h2 id="nb-title">New Bot</h2><button type="button" class="btn-icon" aria-label="Close" onclick={() => dialog?.close()}><Icon name="close" /></button></header>
    <div class="nb-body">
      <div class="nb-preview"><Avatar bot={{ name: name || "New Bot", color, shape }} size={112} label={false} /></div>
      <div class="nb-fields">
        <label class="nb-field"><b>Template</b>
          <select bind:value={preset} onchange={e=>{
            const template=templates.find(t=>t[0]===e.currentTarget.value);
            if (!name || templates.some(t=>t[0]===name)) name=template?.[0]??"";
            job=template?.[1]??"";
          }}><option value="">Blank Bot</option>{#each templates as t}<option value={t[0]}>{t[0]}</option>{/each}</select>
        </label>
        <label class="nb-field"><b>Job</b><textarea class="input" rows="3" maxlength="2000" placeholder="Optional instructions for this Bot" bind:value={job}></textarea></label>
        <label class="nb-field"><b>Name</b>
          <!-- svelte-ignore a11y_autofocus -->
          <input bind:value={name} autofocus maxlength="40" autocomplete="off" placeholder="e.g. Writer" required />
        </label>
        <fieldset><legend>Look</legend>
          <div class="nb-shapes">
            {#each Object.keys(SHAPES) as s (s)}
              <button type="button" class="nb-shape" aria-label={cap(s)} title={cap(s)} aria-pressed={s === shape} onclick={() => (shape = s)}><Avatar bot={{ name: s, color, shape: s }} size={40} label={false} /></button>
            {/each}
          </div>
        </fieldset>
        <fieldset><legend>Color</legend>
          <div class="nb-colors">
            {#each COLORS as c, i (c)}
              <button type="button" class="nb-color" style:--sw={c} aria-label={COLOR_NAMES[i]} title={COLOR_NAMES[i]} aria-pressed={c === color} onclick={() => (color = c)}></button>
            {/each}
          </div>
        </fieldset>
        <label class="nb-field"><b>Harness</b>
          <select bind:value={harness}>{#each harnesses as h (h)}<option value={h}>{HARNESS_NAMES[h] || h}</option>{/each}</select>
        </label>
      </div>
    </div>
    {#if error}<p class="send-error" role="alert"><Icon name="off" /><span>{error}</span></p>{/if}
    <footer class="nb-foot">
      <button type="button" class="btn" onclick={() => dialog?.close()}>Cancel</button>
      <button type="submit" class="btn nb-create" disabled={!name.trim() || busy}>Create</button>
    </footer>
  </form>
</dialog>

<style>
  .nb { width: min(560px, 100% - 32px); max-height: min(720px, 100% - 32px); padding: 0; border: 0; border-radius: var(--r-xl); color: inherit;
    background: var(--bg-raised); box-shadow: var(--float); overflow: auto; overscroll-behavior: contain; }
  .nb::backdrop { background: var(--bg-scrim); backdrop-filter: blur(2px); }
  form { display: grid; gap: 16px; padding: 18px 20px 20px; }
  .nb-head { display: flex; align-items: center; justify-content: space-between; }
  h2 { margin: 0; font-size: var(--t-xl); font-weight: var(--w-bold); letter-spacing: -.02em; }
  .nb-body { display: grid; grid-template-columns: 136px 1fr; gap: 20px; align-items: start; }
  .nb-preview { --row-bg: var(--bg-sunken); display: grid; place-items: center; aspect-ratio: 1; border-radius: var(--r-lg); background: var(--bg-sunken); }
  .nb-fields { display: grid; gap: 14px; min-width: 0; }
  .nb-field { display: grid; gap: 6px; }
  .nb-field textarea { background:var(--bg); width:100%; min-width:0; border:1px solid var(--line); padding:10px; border-radius:var(--r-sm); resize:vertical; }
  .nb-field b, legend { font-size: var(--t-sm); font-weight: var(--w-semi); }
  fieldset { margin: 0; padding: 0; border: 0; display: grid; gap: 6px; }
  input { min-height: 40px; padding: 0 12px; border-radius: var(--r-sm); border: 1px solid var(--line-strong); background: var(--bg); outline: none; }
  input:focus-visible { box-shadow: 0 0 0 1px var(--focus); border-color: var(--focus); }
  .nb-shapes { --row-bg: var(--bg-raised); display: grid; grid-template-columns: repeat(6, 1fr); gap: 4px; }
  .nb-shape { display: grid; place-items: center; aspect-ratio: 1; border-radius: var(--r-sm); transition: background-color var(--d-1); }
  .nb-shape:hover { background: var(--bg-hover); }
  .nb-shape[aria-pressed="true"] { background: var(--bg-active); box-shadow: inset 0 0 0 2px var(--fg); }
  .nb-colors { display: grid; grid-template-columns: repeat(11, minmax(0, 28px)); justify-content: space-between; gap: 4px; }
  @media (max-width: 720px) { .nb-colors { grid-template-columns: repeat(6, 36px); justify-content: start; gap: 10px; } }
  .nb-color { width: 100%; height: auto; aspect-ratio: 1; border-radius: 50%; background: var(--sw); box-shadow: inset 0 0 0 1px var(--line-strong); transition: transform var(--d-1) var(--ease-out); }
  .nb-color:hover { transform: scale(1.08); }
  .nb-color[aria-pressed="true"] { box-shadow: 0 0 0 2px var(--bg-raised), 0 0 0 4px var(--fg); }
  .nb-foot { display: flex; justify-content: flex-end; gap: 8px; }
  .nb-create { background: var(--fg); color: var(--bg); box-shadow: none; }
  .nb-create:disabled { opacity: .45; cursor: not-allowed; }
  .send-error { margin: 0; }
  @media (max-width: 720px) {
    .nb { inset: var(--vvt, 0px) 0 auto; margin: 0; width: 100%; max-width: none; height: var(--vvh, var(--fullh, 100%)); max-height: var(--vvh, var(--fullh, 100%)); border-radius: 0;
      border-top: env(safe-area-inset-top) solid var(--bg-raised); } /* a border, not padding: the sheet scrolls and padding would go under the status bar */
    .nb-body { grid-template-columns: 1fr; }
    .nb-preview { aspect-ratio: auto; padding: 16px; }
    input, select { font-size: 16px; min-height: 44px; }
  }
</style>
