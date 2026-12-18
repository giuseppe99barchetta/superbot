<script lang="ts">
  // Developer A: header, messages (Markdown, cards via store.answer), live draft, empty state. Skeleton: header and plain list.
  import { store } from "../lib/store.svelte.ts";
  import { md } from "../lib/md.ts";
  import Avatar from "./Avatar.svelte";
  import Composer from "./Composer.svelte";
  import Icon from "./Icon.svelte";
  const b = $derived(store.active);
  const list = $derived(b ? store.messages[b.id] : undefined);
</script>

<main class="main chat" id="main">
  {#if b}
    <header class="chat-head">
      <button type="button" class="btn-icon only-phone" aria-label="Back to Bots" onclick={() => store.back()}><Icon name="back" /></button>
      <button type="button" class="chat-who" aria-expanded={store.panel === "details"} onclick={() => store.toggleDetails()}>
        <Avatar bot={b} size={40} /><span><span class="chat-name">{b.name}</span></span>
      </button>
      <span class="chat-tools">
        <button type="button" class="btn-ghost hide-narrow" aria-pressed={store.panel === "screen"} onclick={() => store.toggleScreen()}><Icon name="monitor" /><span>Screen</span></button>
      </span>
    </header>
    <section class="messages" aria-label="Messages">
      {#if store.loadError && !list}<p class="placeholder">Can't reach the server: {store.loadError}</p>
      {:else if !list}<p class="placeholder">Loading…</p>
      {:else}
        {#each list as m (m.id)}
          <div class="msg {m.role === 'user' ? 'you' : 'bot'}"><div class="msg-body prose">{@html md(m.text || m.question?.title || "")}</div></div>
        {/each}
      {/if}
    </section>
    <Composer />
  {:else}
    <p class="placeholder">{store.loadError ? `Can't reach the server: ${store.loadError}` : "Loading…"}</p>
  {/if}
</main>
