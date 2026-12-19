<script lang="ts">
  // Developer A: one Bot in the sidebar. What it does (or waits for), and whether there is something new.
  import { store, activity, botState } from "../lib/store.svelte.ts";
  import type { Bot } from "../lib/types.ts";
  import Avatar from "./Avatar.svelte";
  import Icon from "./Icon.svelte";
  import { move } from "../lib/motion.ts";
  let { bot }: { bot: Bot } = $props();
  const current = $derived(bot.id === store.activeId && store.view === "chat");
  const st = $derived(botState(bot));
  const sub = $derived(st === "wait" ? (bot.pending[0]?.title ?? "Waiting for you") : activity(bot) || (st === "err" ? "Last answer failed" : bot.preview));
  // The time of the newest message, when its chat was opened here.
  const last = $derived(store.messages[bot.id]?.at(-1)?.at);
  const time = $derived(last ? (Date.now() - last < 86_400_000 ? new Date(last).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : new Date(last).toLocaleDateString([], { weekday: "short" })) : "");
</script>

  <button type="button" class="bot-row" title={store.collapsed && !store.phone ? bot.name : undefined} class:is-sel={current} aria-current={current ? "page" : undefined} data-st={st || undefined} data-id={bot.id} onclick={() => move(store.view === "chat" ? "bot" : "view", () => store.openChat(bot.id))}>
    <Avatar {bot} size={store.compact || (store.collapsed && !store.phone) ? 36 : 44} />
    <span class="bot-main">
      <span class="bot-name">{bot.name}{#if bot.primary || store.favorites.includes(bot.id)}<span class="lead" title={bot.primary ? "Lead Bot" : "Favorite"}><Icon name="star" /><span class="sr-only">{bot.primary ? ", lead Bot" : ", favorite"}</span></span>{/if}</span>
      <span class="bot-sub">{#if st === "wait"}<span class="sr-only">Waiting for you: </span>{/if}{sub}</span>
    </span>
    <span class="bot-aside">
      {#if time}<span class="bot-time">{time}</span>{/if}
      {#if !store.isRead(bot)}<span class="unread dot"><span class="sr-only">Unread</span></span>{/if}
    </span>
  </button>

<style>
  .dot { min-width: 10px; width: 10px; height: 10px; padding: 0; margin-top: 4px; }
</style>
