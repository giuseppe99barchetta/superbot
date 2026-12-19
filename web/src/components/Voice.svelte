<script lang="ts">
  import { store } from "../lib/store.svelte.ts";
  import Icon from "./Icon.svelte";
  type Speech = {start():void; abort():void; lang:string; onresult:(e:{results:{0:{0:{transcript:string}}}})=>void; onerror:(e:{error:string})=>void; onend:()=>void};
  const browser = window as Window & { SpeechRecognition?: new()=>Speech; webkitSpeechRecognition?: new()=>Speech };
  const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  let listening = $state<Speech>();
  $effect(() => {
    void store.activeId;
    return () => { listening?.abort(); listening = undefined; };
  });
  function dictate() {
    const id = store.activeId;
    if (!Recognition || !id) return;
    if (listening) { listening.abort(); listening = undefined; return; }
    const mic = new Recognition();
    mic.lang = navigator.language;
    mic.onresult = e => {
      if (mic === listening && store.activeId === id) store.setDraft(id, [store.draftOf(id),e.results[0][0].transcript].filter(Boolean).join(" "));
    };
    mic.onerror = e => { if (e.error !== "aborted") store.toast("Dictation unavailable · "+e.error); };
    mic.onend = () => { if (mic === listening) listening = undefined; };
    try { mic.start(); listening = mic; } catch { store.toast("Could not start dictation."); }
  }
</script>
{#if Recognition}
  <button type="button" class="btn-icon" aria-label={listening ? "Cancel dictation" : "Dictate message"} title="Dictate using browser speech recognition" aria-pressed={!!listening} onclick={dictate}><Icon name={listening ? "stop" : "mic"} /></button>
{/if}
