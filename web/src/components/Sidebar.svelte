<script lang="ts">
  // Developer A: the bar. Views on top, Bots, then limits (Limits.svelte, Developer B) and the user.
  import { store } from "../lib/store.svelte.ts";
  import BotRow from "./BotRow.svelte";
  import Icon from "./Icon.svelte";
  import Limits from "./Limits.svelte";
  const list = $derived([...store.bots.filter((b) => b.primary), ...store.bots.filter((b) => !b.primary && !b.hidden)]);
</script>

<aside class="side" aria-label="SuperBot">
  <header class="side-top">
    <span class="brand">
      <svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="var(--signal)" /><rect x="6" y="10" width="20" height="13" rx="6.5" fill="var(--visor)" /><circle cx="12.5" cy="16.5" r="2.2" fill="var(--signal)" /><circle cx="19.5" cy="16.5" r="2.2" fill="var(--signal)" /></svg>
      <span>SuperBot</span>
    </span>
  </header>
  <nav class="side-nav" aria-label="Views">
    <button type="button" class="nav-item" aria-current={store.view === "inbox" ? "page" : undefined} onclick={() => store.go("inbox")}>
      <Icon name="inbox" /><span>Needs you</span>{#if store.cards.length}<span class="count attn">{store.cards.length}<span class="sr-only"> waiting</span></span>{/if}
    </button>
    <button type="button" class="nav-item" aria-current={store.view === "tasks" ? "page" : undefined} onclick={() => store.go("tasks")}>
      <Icon name="tasks" /><span>Tasks</span>{#if store.running}<span class="nav-meta"><span class="live-dot" aria-hidden="true"></span>{store.running} running</span>{/if}
    </button>
  </nav>
  <div class="side-label"><span id="bots-label">Bots</span><span class="num">{list.length}</span></div>
  <ul class="bot-list" aria-labelledby="bots-label">
    {#each list as bot (bot.id)}<BotRow {bot} />{/each}
  </ul>
  <footer class="side-foot">
    <Limits />
    <div class="me">
      <span class="me-av" aria-hidden="true">{(store.me.name || "?")[0].toUpperCase()}</span><span class="me-name">{store.me.name}</span>
      <button type="button" class="btn-icon" aria-label="Settings" title="Settings" onclick={() => (store.settingsOpen = true)}><Icon name="sliders" /></button>
    </div>
  </footer>
</aside>
