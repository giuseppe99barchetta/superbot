<script lang="ts">
  // The microphone next to the paper clip. With a transcription program on the server: hold it and speak, or tap it and tap Done (VoicePanel.svelte shows the rest).
  // Without one, in the chat only (`browser`): the browser's own dictation, where there is one.
  import type { Attachment } from "svelte/attachments";
  import { store } from "../lib/store.svelte.ts";
  import { canRecord, HOLD_MS, keyOf } from "../lib/voice.svelte.ts";
  import { joinDraft, splitDraft } from "../lib/workspace.ts";
  import Icon from "./Icon.svelte";
  let { bot, run, off = false, hold = false, aim, browser = false }: { bot: string; run?: number; off?: boolean; /** The buttons around it just changed: a tap may be for what was there. */ hold?: boolean; aim?: () => boolean; browser?: boolean } = $props();

  const mine = canRecord(), talk = store.talk, key = $derived(keyOf({ bot, run }));
  const kept = $derived(!!talk.at(key)?.audio); // said here and not written down: Try again or Discard first
  let mic = $state<HTMLButtonElement>(), down = 0, up = -1e4, was = false;
  function begin() { return !off && !hold && !kept && !talk.hold.on && store.speak({ bot, run, aim }); }
  function press(e: PointerEvent) {
    if (e.button || !e.isPrimary || !begin()) return;
    down = performance.now();
    try { mic!.setPointerCapture(e.pointerId); } catch { /* it is up already */ }
  }
  /** Let go after a while: that was all. After a tap, or while the browser still asks for the microphone, it goes on until Done. */
  function release(e: PointerEvent) {
    if (!down) return;
    if (e.type === "pointerup" && performance.now() - down >= HOLD_MS && talk.active(key)) talk.stop();
    down = 0; up = performance.now();
  }
  // A long press must not select text, open a menu or scroll. Svelte's own touchstart is passive, so it can't say so.
  const still: Attachment = (el) => { const no = (e: Event) => e.preventDefault(); el.addEventListener("touchstart", no, { passive: false }); return () => el.removeEventListener("touchstart", no); };
  // Back here at the end, never in the field: on a phone the keyboard would cover what there is to read.
  $effect(() => { const on = talk.active(key); if (was && !on && document.activeElement === document.body) mic?.focus({ preventScroll: true }); was = on; });

  type Speech = {start():void; abort():void; lang:string; onresult:(e:{results:{0:{0:{transcript:string}}}})=>void; onerror:(e:{error:string})=>void; onend:()=>void};
  const own = window as Window & { SpeechRecognition?: new()=>Speech; webkitSpeechRecognition?: new()=>Speech };
  const Recognition = own.SpeechRecognition ?? own.webkitSpeechRecognition;
  let listening = $state<Speech>();
  $effect(() => {
    void bot;
    return () => { listening?.abort(); listening = undefined; };
  });
  function dictate() {
    const id = bot;
    if (!Recognition) return;
    if (listening) { listening.abort(); listening = undefined; return; }
    const mic = new Recognition();
    mic.lang = navigator.language;
    mic.onresult = e => {
      if (mic !== listening || bot !== id) return;
      const { text, atts } = splitDraft(store.draftOf(id)); // the words go after the words, not after a file's path
      store.setDraft(id, joinDraft([text, e.results[0][0].transcript].filter(Boolean).join(" "), atts));
    };
    mic.onerror = e => { if (e.error !== "aborted") store.toast("Dictation unavailable · "+e.error); };
    mic.onend = () => { if (mic === listening) listening = undefined; };
    try { mic.start(); listening = mic; } catch { store.toast("Could not start dictation."); }
  }
</script>

<svelte:window onpointerup={release} onpointercancel={release} />
{#if store.voice && mine}
  <button type="button" class="btn-icon mic" bind:this={mic} aria-label="Speak instead of typing" title="Hold and speak, or tap to start" disabled={off || kept}
    onpointerdown={press} onmousedown={(e) => e.preventDefault()} oncontextmenu={(e) => e.preventDefault()} onclick={() => { if (!down && performance.now() - up > 700) begin(); }} {@attach still}><Icon name="mic" /></button>
{:else if browser && Recognition && !off}
  <button type="button" class="btn-icon" aria-label={listening ? "Cancel dictation" : "Dictate message"} title="Dictate using browser speech recognition" aria-pressed={!!listening} onclick={dictate}><Icon name={listening ? "stop" : "mic"} /></button>
{/if}

<style>
  .mic { touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; } .mic:disabled { opacity: .4; cursor: default; transform: none; }
</style>
