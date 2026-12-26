<script lang="ts">
  // Settings: the feeder of the Office's cats (ADR 0030). A real one tells its meals with a token of its own; it is shown once, like a webhook's.
  import { tick } from "svelte";
  import { deleteFeeder, newFeeder } from "../lib/api.ts";
  import { store } from "../lib/store.svelte.ts";

  let fresh = $state<{ path: string; token: string }>(), sure = $state<"" | "new" | "off">(""), busy = $state(false), error = $state(""), copied = $state(""), title = $state<HTMLElement>();
  const url = $derived(fresh ? location.origin + fresh.path : ""), at = $derived(store.feeder?.at);
  const curl = $derived(fresh ? `curl -X POST '${url}' \\\n  -H 'Authorization: Bearer ${fresh.token}'` : "");
  let closed = 0; // times: an answer that comes after a close must not bring the token back, not even in a window opened again
  $effect(() => { if (!store.settingsOpen) { closed++; fresh = undefined; copied = error = sure = ""; } }); // the window stays in the page when it closes: the token doesn't
  async function run(f: () => Promise<unknown>) {
    if (busy) return;
    busy = true; error = copied = sure = "";
    try { await f(); await store.read(store.fetchOffice); /* in line: a meal told meanwhile stays */ } catch (e) { error = e instanceof Error ? e.message : String(e); }
    busy = false;
    await tick();
    if (document.activeElement === document.body) title?.focus({ preventScroll: true }); // the button that was pressed may be gone
  }
  const make = () => (store.feeder && sure !== "new" ? void (sure = "new") : run(async () => { const was = closed, made = await newFeeder(); if (was === closed) fresh = made; }));
  const off = () => (sure !== "off" ? void (sure = "off") : run(async () => { await deleteFeeder(); fresh = undefined; }));
  async function copy(text: string, what: string) {
    try { await navigator.clipboard.writeText(text); copied = `${what} copied`; } catch { copied = `Couldn't copy: select the ${what.toLowerCase()} and copy it by hand`; }
  }
</script>

<section class="fd" aria-labelledby="fd-t">
  <div class="top">
    <div><h4 id="fd-t" tabindex="-1" bind:this={title}>Cats' feeder</h4>
      <p>The cats of the Office (its View menu) eat only when your real feeder gives a meal. Let what runs it, such as a home automation, send a request here. It starts no Bot and uses no tokens.</p>
      <p role="status">{!store.feeder ? "Not connected." : at ? `Last meal: ${new Date(at).toLocaleString()}` : "Connected. No meal yet."}</p></div>
    <div class="acts">
      <button type="button" class="btn" disabled={busy} onclick={make}>{!store.feeder ? "Connect a feeder" : sure === "new" ? "Confirm new token" : "New token"}</button>
      {#if store.feeder}<button type="button" class="btn danger-quiet" disabled={busy} onclick={off}>{sure === "off" ? "Confirm disconnect" : "Disconnect"}</button>{/if}
    </div>
  </div>
  {#if error}<p class="bad" role="alert">{error}</p>{/if}
  {#if fresh}<div class="new" role="group" aria-label="The feeder's token, shown once">
    <p><b>Copy the token now.</b> It is shown once and can't be read again.</p>
    {#each [["Token", fresh.token], ["Address", url]] as [what, text] (what)}<label><b>{what}</b><span><input readonly value={text} onfocus={(e) => e.currentTarget.select()} /><button type="button" class="btn" onclick={() => copy(text, what)}>Copy<span class="sr-only"> the {what.toLowerCase()}</span></button></span></label>{/each}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <pre tabindex="0" role="region" aria-label="Example">{curl}</pre>
    <p role="status">{copied}</p>
    <div><button type="button" class="btn" onclick={() => { fresh = undefined; copied = ""; void tick().then(() => title?.focus({ preventScroll: true })); }}>Done, hide it</button></div>
  </div>{/if}
</section>

<style>
  .fd { display: grid; gap: 12px; padding: 12px 0; }
  .top { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; } .top > div:first-child { flex: 1 1 260px; }
  h4 { margin: 0; font-size: inherit; font-weight: var(--w-semi); } p { margin: 2px 0 0; font-size: var(--t-sm); color: var(--fg-dim); } .bad { color: var(--fail-ink); }
  .acts { display: flex; flex-wrap: wrap; gap: 8px; }
  .new { display: grid; gap: 10px; padding: 12px; background: var(--bg-sunken); border-radius: var(--r-sm); min-width: 0; } .new p { margin: 0; color: inherit; min-height: 1.2em; }
  label { display: grid; gap: 4px; font-size: var(--t-sm); } label > span { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
  input { min-width: 0; min-height: 36px; padding: 0 10px; font-family: var(--mono); font-size: var(--t-xs); color: inherit; background: var(--bg); border: 1px solid var(--line-strong); border-radius: var(--r-sm); }
  @media (pointer: coarse) { input { min-height: var(--tap); font-size: 16px; } } /* smaller, an iPhone would zoom in */
  pre { margin: 0; padding: 10px; overflow-x: auto; background: var(--bg); border: 1px solid var(--line); border-radius: var(--r-sm); font-family: var(--mono); font-size: var(--t-xs); }
  pre:focus-visible { outline: 2px solid var(--focus); }
</style>
