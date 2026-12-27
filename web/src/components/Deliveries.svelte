<script lang="ts">
  // The files the Bots delivered (ADR 0038), newest first and by day, each with the job it comes from. `few`: only the last three, in the Office; with `bot`, of that one, and the older ones on "Show more".
  // Read when it opens and on "Show older", never by itself. A file opens in the chat's own viewer, or downloads.
  import { tick } from "svelte";
  import { getDeliveries } from "../lib/api.ts";
  import { dayOf, hhmm, kb, when } from "../lib/format.ts";
  import { move } from "../lib/motion.ts";
  import { store, whenBack } from "../lib/store.svelte.ts";
  import type { Delivery } from "../lib/types.ts";
  import { fileUrl, viewKind, type Attached } from "../lib/workspace.ts";
  import FileView from "./FileView.svelte";
  import Icon from "./Icon.svelte";

  let { few = false, bot, come }: { few?: boolean; bot?: string; /** There are more, or none: what is under them moved. */ come?: () => void } = $props();
  const THUMB = 2 << 20; // the thumbnail is the file itself: a bigger picture gets an icon
  let items = $state.raw<Delivery[]>([]), next = $state<number | null>(), busy = $state(false), failed = $state(""), said = $state(""), big = $state<Attached>();
  let broken = $state<Record<string, boolean>>({}), box = $state<HTMLElement>();
  const key = (d: Delivery) => `${d.area === "attachments" ? d.bot : ""}/${d.path}`;
  let all = $state(false);
  const days = $derived((few && !all ? items.slice(0, 3) : items).reduce<{ day: string; list: Delivery[] }[]>((all, d) => {
    const day = few ? "" : dayOf(d.at), last = all.at(-1);
    if (last?.day === day) last.list.push(d); else all.push({ day, list: [d] });
    return all;
  }, []));
  async function load() {
    if (busy) return;
    busy = true; failed = "";
    try {
      const page = await getDeliveries(next ?? undefined, bot), had = new Set(items.map(key)), more = page.items.filter((d) => !had.has(key(d)));
      const older = next != null;
      items = [...items, ...more]; next = page.next;
      if (older) {
        said = more.length ? `${more.length} more` : "None in these answers";
        await tick();
        if (next === null) [...(box?.querySelectorAll<HTMLElement>(".f") ?? [])].at(-1)?.focus(); // the button is gone
      }
    } catch (e) { failed = (e as Error).message; }
    busy = false;
    come?.();
  }
  /** Those read and not on show come first, then the older ones. */
  async function show() {
    const more = all ? 0 : items.length - 3;
    all = true;
    if (more <= 0) return load();
    said = `${more} more`; come?.();
    await tick();
    if (next === null) box?.querySelectorAll<HTMLElement>(".f")[3].focus(); // the button is gone
  }
  load();
  whenBack(() => failed && !items.length, load);
  const who = (d: Delivery) => store.bot(d.bot)?.name ?? "A Bot";
  const about = (d: Delivery) => d.state === "gone" ? "The file is gone" : [!bot && who(d), few ? when(d.at) : hhmm(d.at), !few && kb(d.size!)].filter(Boolean).join(", ") + (d.state === "big" ? ". Too big to open here" : "");
  const ext = (name: string) => /\.(\w{1,5})$/.exec(name)?.[1].toLowerCase() ?? "file";
  const job = (d: Delivery) => (d.task ? d.task.title || `Task #${d.task.id}` : "In its chat");
</script>

{#snippet face(d: Delivery)}
  {#if d.state === "ok" && viewKind(d.name) === "image" && d.size! <= THUMB && !broken[key(d)]}<img src={fileUrl(d)} alt="" loading="lazy" decoding="async" onerror={() => (broken[key(d)] = true)} />
  {:else}<span class="k" aria-hidden="true"><Icon name={d.state === "gone" ? "off" : "attach"} /><small>{ext(d.name)}</small></span>{/if}
  <span class="t"><b title={d.name}>{d.name}</b><span>{about(d)}</span></span>
{/snippet}

<div class="dv" class:few bind:this={box}>
  {#each days as { day, list } (list[0].id + key(list[0]))}
    {#if day}<h2>{day}</h2>{/if}
    <ul>
      {#each list as d (key(d))}
        <li class:gone={d.state === "gone"}>
          {#if d.state !== "ok"}<div class="f" tabindex="-1">{@render face(d)}</div>
          {:else if viewKind(d.name)}<button type="button" class="f" aria-haspopup="dialog" onclick={(e) => { e.currentTarget.focus({ preventScroll: true }); /* Safari doesn't, and the viewer gives it back */ big = { name: d.name, res: { bot: d.bot, area: d.area, path: d.path } }; }}>{@render face(d)}</button>
          {:else}<a class="f" href={fileUrl(d)} download={d.name}>{@render face(d)}<span class="sr-only">Download</span></a>{/if}
          {#if !few}<button type="button" class="j" onclick={() => move("view", () => (d.task ? store.openTask(d.task.id) : store.openChat(d.chat, d.id)))}>{job(d)}<span class="sr-only">: where {d.name} comes from</span></button>{/if}
        </li>
      {/each}
    </ul>
  {/each}
  {#if failed}<p role="alert">{failed}{#if next === undefined}. <button type="button" class="link" onclick={load}>Try again</button>{/if}</p>
  {:else if next === undefined}<p class="dim" role="status">Reading the deliveries…</p>
  {:else if !items.length}<p class="dim">{next === null ? `Nothing delivered yet.${bot ? "" : " Files your Bots make for you land here."}` : "Nothing in the latest answers."}</p>{/if}
  {#if bot ? next != null || (!all && items.length > 3) : !few && next != null}<button type="button" class="btn older" aria-disabled={busy} data-busy={busy} onclick={bot ? show : load}>{busy ? "Reading…" : bot ? "Show more" : "Show older"}</button>{/if}
  {#if bot || !few}<p class="sr-only" role="status">{said}</p>{/if}
</div>
<FileView bind:file={big} />

<style>
  .dv { position: relative; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; max-width: 860px; justify-items: start; }
  h2 { margin: 14px 0 0; font-size: var(--t-md); font-weight: var(--w-semi); } h2:first-child { margin-top: 0; }
  p { margin: 0; } .dim { color: var(--fg-dim); font-size: var(--t-sm); }
  ul { list-style: none; margin: 0; padding: 0; width: 100%; } li { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 260px); align-items: center; gap: 16px; padding: 4px 0; border-bottom: 1px solid var(--line); } li:last-child { border: 0; }
  .f { display: grid; grid-template-columns: 56px minmax(0, 1fr); gap: 14px; align-items: center; min-height: 52px; padding: 4px 0; border-radius: var(--r-sm); text-align: left; color: inherit; text-decoration: none; }
  img, .k { width: 56px; height: 44px; border-radius: var(--r-xs); object-fit: cover; box-shadow: var(--edge); }
  .k { display: grid; place-content: center; justify-items: center; background: var(--bg-sunken); color: var(--fg-dim); } .k small { font-size: 12px; line-height: 1; } .k :global(.ic) { width: 14px; height: 14px; }
  .t { display: grid; min-width: 0; } .t b { font-weight: var(--w-semi); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .t span { font-size: var(--t-sm); color: var(--fg-dim); }
  :is(a, button).f:hover b { text-decoration: underline; text-underline-offset: 3px; }
  .j { justify-self: start; min-height: 44px; text-align: left; font-size: var(--t-sm); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--line-strong); overflow-wrap: anywhere; }
  .gone b { color: var(--fg-dim); font-weight: var(--w-reg); }
  .few { gap: 6px; } .few li { grid-template-columns: minmax(0, 1fr); } .few .f { grid-template-columns: 44px minmax(0, 1fr); gap: 10px; } .few :is(img, .k) { width: 44px; height: 36px; } .few b { font-size: var(--t-sm); }
  @container main (max-width: 680px) { li { grid-template-columns: minmax(0, 1fr); gap: 4px; } .j { margin-left: 70px; } }
  @media (pointer: coarse) { .older, .link { min-height: var(--tap); } }
</style>
