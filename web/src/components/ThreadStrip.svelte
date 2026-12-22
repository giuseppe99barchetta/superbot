<script lang="ts">
  // The chat's threads under its header: All, those that need you, the open ones, the last two closed. One line that scrolls sideways.
  import { store } from "../lib/store.svelte.ts";
  import { WORD } from "../lib/threads.ts";
  import Icon from "./Icon.svelte";
  import ThreadMenu from "./ThreadMenu.svelte";

  /** `head`: the choice comes from the list, so the focus goes to the thread's title. */
  let { pick }: { pick: (v: number | "routines" | null, head?: boolean) => void } = $props();
  let nav = $state<HTMLElement>();
  // While you point at it or it has the focus, nothing changes place under your finger.
  let over = $state(false), inside = $state(false);
  let kept: number[] = [];
  const chips = $derived.by(() => {
    const all = store.threadList, closed = all.filter((x) => x.st === "done").slice(0, 2);
    const show = all.filter((x) => x.st !== "done" || closed.includes(x) || x.t.id === store.only);
    if (over || inside) { // the ones there stay where they are, a new one goes last
      const at = (x: (typeof all)[number]) => { const i = kept.indexOf(x.t.id); return i < 0 ? Infinity : i; };
      return all.filter((x) => kept.includes(x.t.id) || x.st !== "done" || x.t.id === store.only).sort((a, b) => at(a) - at(b) || 0);
    }
    kept = show.map((x) => x.t.id);
    return show;
  });
  const news = $derived(Object.values(store.news).reduce((a, n) => a + n, 0));
  $effect(() => { if (typeof store.only === "number") nav?.querySelector(`[data-k="t-${store.only}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }); });
</script>

<nav class="ths" aria-label="Threads" bind:this={nav} onpointerenter={(e) => (over = e.pointerType === "mouse")} onpointerleave={() => (over = false)}
  onfocusin={() => (inside = true)} onfocusout={(e) => (inside = e.currentTarget.contains(e.relatedTarget as Node | null))}>
  <button type="button" class="th-chip" data-k="all" aria-pressed={store.only === null} onclick={() => store.only !== null && pick(null)}>All{#if news}<span class="num th-new">{news} new</span>{/if}</button>
  <div class="ths-row">
    {#each chips as { t, st, color } (t.id)}
      <button type="button" class="th-chip" data-k="t-{t.id}" data-st={st} aria-pressed={store.only === t.id} title={t.title} onclick={() => pick(t.id)}>
        <i class="knot" style:--th="var(--th-{color})" aria-hidden="true"></i><span class="th-t">{t.title || "Untitled"}</span>
        {#if store.news[t.id]}<span class="num th-new">{store.news[t.id]} new</span>{/if}
        {#if st === "wait"}<i class="th-need" aria-hidden="true">!</i>{:else if st === "work"}<i class="live-dot" aria-hidden="true"></i>{:else}<Icon name={st === "next" ? "clock" : "check"} />{/if}
        <span class="sr-only">, {WORD[st]}</span>
      </button>
    {/each}
  </div>
  <ThreadMenu mode="only" pick={(v) => pick(v, true)} />
</nav>
