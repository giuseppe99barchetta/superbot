<script lang="ts">
  // Today's postcard, in a window: made when it opens, from what the page has already, so Share has its file before the tap (an iPhone wants that).
  // It stays on this device until you share it. MWG dialog, light-dismiss-a-dialog.
  import { untrack } from "svelte";
  import { store } from "../lib/store.svelte.ts";
  import type { View } from "../lib/office.ts";
  import { dated, lines, postcard } from "../lib/officecard.ts";
  import { season, type Season } from "../lib/officeseason.ts";
  import { tally, type Tally } from "../lib/today.ts";
  import { downloadBlob } from "../lib/download.ts";
  import Icon from "./Icon.svelte";

  let { view, lost, close }: { /** The live office; null: not all of today is known now. */ view: View | null; /** And it isn't just being read. */ lost: boolean; close: () => void } = $props();
  let dialog = $state<HTMLDialogElement>(), made = $state.raw<{ n: Tally; t: number; up: Season | null } | null>(null), file = $state.raw<File | null>(null), src = $state(""), wrong = $state("");
  $effect(() => { if (dialog && !dialog.open) dialog.showModal(); });
  $effect(() => { if (view && !document.hidden) untrack(() => { if (!made) void make(view); }); }); // once: the date is the one of the numbers. Hidden, nothing is drawn: `view` comes again after it
  $effect(() => { if (!file) return; const url = (src = URL.createObjectURL(file)); return () => URL.revokeObjectURL(url); });
  async function make(v: View) {
    const t = Date.now();
    made = { n: tally(store.board!, store.day!.cards, t), t, up: store.officeTree ? season(t) : null };
    try { file = await postcard(v, store.fullStaff, made.up?.look ?? null, made.n, t, store.cast); } catch { wrong = "The postcard couldn't be made."; }
  }
  let pressed: EventTarget | null = null; // as in ChangesDialog: a selection that ends outside doesn't close it
  const can = $derived(!!file && !!navigator.canShare?.({ files: [file] }));
  async function share() {
    wrong = "";
    try { await navigator.share({ files: [file!] }); } catch (e) { if (!["AbortError", "InvalidStateError"].includes((e as Error).name)) /* you changed your mind, or pressed it twice */ wrong = "It couldn't be shared. Save it instead."; }
  }
</script>

<dialog class="dlg pc" bind:this={dialog} aria-labelledby="pc-t" aria-describedby="pc-d" closedby="any" onclose={() => { store.leftChanges.start(); close(); }} onpointerdown={(e) => { pressed = e.target; }} onclick={(e) => { if (e.target === dialog && pressed === dialog) dialog?.close(); }}>
  <header><h2 id="pc-t">Today's postcard</h2><button type="button" class="btn-icon" aria-label="Close" onclick={() => dialog?.close()}><Icon name="close" /></button></header>
  <div class="pc-b">
    <div class="pic">{#if src && made}<img {src} width="1080" height="1080" alt="The office in the evening light{made.up ? `, decorated for ${made.up.name}` : ""}. {dated(made.t)}: {lines(made.n).map((x) => x.join(" ")).join(", ")}." />{:else if !made && lost}<p>Today couldn't be read.</p>{:else if !wrong}<p>Drawing it…</p>{/if}</div>
    <div><p class="dlg-hint" id="pc-d">No names, no titles. It stays on this device until you share it.</p>
      <div role="status">{#if wrong}<p class="send-error">{wrong}</p>{/if}</div></div>
    <footer><button type="button" class={["btn", !can && "dlg-go"]} disabled={!file} onclick={() => downloadBlob(file!.name, file!)}>Save</button>{#if can}<button type="button" class="btn dlg-go" onclick={share}>Share…</button>{/if}</footer>
  </div>
</dialog>

<style>
  .pc { cursor: default; } @media (min-width: 720.02px) { dialog.pc { width: min(480px, 100% - 32px); } }
  header { padding: 16px 12px 10px 20px; } .pc-b { display: grid; gap: 12px; padding: 0 20px max(20px, env(safe-area-inset-bottom)); }
  .pic { display: grid; place-items: center; justify-self: center; width: min(100%, max(200px, 100dvh - 230px)); /* on its side a phone shows the buttons too */ aspect-ratio: 1; border-radius: var(--r-md); background: var(--bg-sunken); color: var(--fg-dim); overflow: hidden; } .pic p { margin: 0; } img { display: block; width: 100%; height: auto; }
  .send-error { margin-top: 12px; }
  @media (max-width: 720px) { .pc-b { min-height: calc(100% - 64px); align-content: start; } /* it fills the window: a tap on its empty part is no tap outside */ header { padding-left: 16px; } .pc-b { padding-inline: 16px; } }
  @media (pointer: coarse) { .btn { min-height: var(--tap); } }
</style>
