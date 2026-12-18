<script lang="ts">
  // Developer B: model + effort of one Bot (Bot panel, Settings). Saved on change; a failed save shows what is true again.
  import { store } from "../lib/store.svelte.ts";
  import { choices, modelPatch, models } from "../lib/models.ts";
  import { cap } from "../lib/format.ts";
  import type { Bot, Model } from "../lib/types.ts";
  let { bot, idp }: { bot: Bot; idp: string } = $props();
  let list = $state<Model[] | null>(null);
  $effect(() => { const h = bot.harness; list = null; models(h).then((l) => { if (bot.harness === h) list = l; }); });
  const c = $derived(list ? choices(list, bot) : null);
  let rev = $state(0); // a failed save redraws the selects with the Bot's real values
  async function save(body: { model?: string | null; effort?: string | null }) { if (!(await store.patchBot(body, bot.id))) rev++; }
</script>

{#key rev}
  <select id="{idp}-model" aria-label="{bot.name}'s model" disabled={!c} onchange={(e) => save(modelPatch(list!, bot, e.currentTarget.value))}>
    {#if c}{#each c.opts as m (m.id)}<option value={m.id} selected={m === c.current}>{m.label}</option>{/each}{:else}<option>Loading…</option>{/if}
  </select>
  {#if c?.current.efforts.length}
    <select id="{idp}-effort" aria-label="{bot.name}'s effort" onchange={(e) => save({ effort: e.currentTarget.value || null })}>
      {#each ["", ...c.current.efforts] as e (e)}<option value={e} selected={e === (bot.effort || "")}>{e ? cap(e) : "Default effort"}</option>{/each}
    </select>
  {/if}
{/key}
