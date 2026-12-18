<script lang="ts">
  // Developer A: one Bot in the sidebar.
  import { store, activity, botState } from "../lib/store.svelte.ts";
  import type { Bot } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";
  let { bot }: { bot: Bot } = $props();
  const current = $derived(bot.id === store.activeId && store.view === "chat");
  const st = $derived(botState(bot));
</script>

<li>
  <button type="button" class="bot-row" class:is-sel={current} aria-current={current ? "page" : undefined} data-st={st || undefined} onclick={() => store.openChat(bot.id)}>
    <Avatar {bot} size={44} />
    <span class="bot-main">
      <span class="bot-name">{bot.name}{#if bot.primary}<span class="lead" title="Lead Bot"><Icon name="star" /></span>{/if}</span>
      <span class="bot-sub">{st === "wait" ? "Waiting for you" : activity(bot) || bot.preview}</span>
    </span>
    <span class="bot-aside">{#if !store.isRead(bot)}<span class="unread"><span class="sr-only">Unread</span>•</span>{/if}</span>
  </button>
</li>
