<script lang="ts">
  // Settings → Memory and files: what the search index holds, and a button to rebuild it. Only reads GET /api/recall/status.
  import * as api from "../lib/api.ts";
  import { ask } from "../lib/confirm.svelte.ts";
  import { when } from "../lib/format.ts";
  import { KIND, savedTokens, type RecallStatus } from "../lib/recall.ts";
  import { store, whenBack } from "../lib/store.svelte.ts";

  let { active }: { active: boolean } = $props();
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const size = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
  let st = $state<RecallStatus | null>(null), error = $state<string | null>(null), note = $state<string | null>(null), busy = $state(false);

  async function load() {
    try { st = await api.recallStatus(); error = null; } catch (e) { error = msg(e); }
  }
  $effect(() => { if (active) load(); });
  whenBack(() => error, load);
  // While it builds, look again every few seconds; nothing is pushed by the server for this.
  $effect(() => {
    if (!active || !st?.indexing) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  });
  async function rebuild() {
    if (!(await ask({ title: "Rebuild the search index?", text: "It is made again from your chats, memories, tasks, attachments and folders. Searching for files is incomplete until it is done. Nothing you wrote is changed.", ok: "Rebuild" }))) return;
    busy = true; note = null;
    try { await api.recallReindex(); note = "Rebuilding. This page updates itself."; await load(); } catch (e) { note = `Couldn't start: ${msg(e)}`; }
    busy = false;
  }
  const name = (id: string) => (id === "user" ? "You" : store.bot(id)?.name ?? id);
  const dropped = $derived(st?.dropped ? st.dropped.secret + st.dropped.toobig + st.dropped.deny : 0);
</script>

{#if error}
  <p class="field-err" role="alert">Couldn't load the index state: {error}. <button type="button" class="link" onclick={load}>Try again</button></p>
{:else if !st}
  <div class="skeleton" role="status" aria-label="Loading the index state"></div>
{:else if !st.enabled}
  <p class="bk-note">Search of memory and files is off on this server. Chats can still be searched.</p>
{:else}
  <p role="status" class="bk-note">{#if st.indexing}Indexing… {st.progress ?? 0} sources so far.{:else}Up to date{#if st.lastScan}, last checked {when(st.lastScan)}{/if}. The index file is {size(st.bytes ?? 0)}.{/if}</p>
  <h5>What is indexed</h5>
  <ul class="tool-list" aria-label="Indexed sources">
    {#each Object.entries(st.sources ?? {}) as [k, v] (k)}<li class="row"><b>{KIND[k] ?? k}</b><span class="tag">{v.n} sources · {v.chunks} excerpts</span></li>{:else}<li class="row"><span>Nothing yet.</span></li>{/each}
  </ul>
  <h5>Folders</h5>
  <ul class="tool-list" aria-label="Indexed folders">
    {#each st.roots ?? [] as r (r.label)}<li class="row"><b>{r.label}</b><span class="tag">{r.scope} · {r.files} files</span></li>{:else}<li class="row"><span>None. Folders are chosen in the server's settings file (RECALL_ROOTS), not here.</span></li>{/each}
  </ul>
  {#if dropped}<p class="bk-note">Left out: {st.dropped?.secret} excerpts that looked like secrets, {st.dropped?.toobig} too big, {st.dropped?.deny} in places never indexed. Harmless text can be among them.</p>{/if}
  <h5>Use in the last 30 days</h5>
  <ul class="tool-list" aria-label="Use per Bot">
    {#each Object.entries(st.usage ?? {}) as [id, u] (id)}<li class="row"><b>{name(id)}</b><span class="tag">{u.calls} searches · about {savedTokens(u).toLocaleString("en")} tokens saved (estimate)</span></li>{:else}<li class="row"><span>No searches yet.</span></li>{/each}
  </ul>
  <p class="bk-note">Who can see what is a rule between Bots, not a lock: Bots share this computer, so one that wants to can still read the files.</p>
  <div><button class="btn" disabled={busy || st.indexing} onclick={rebuild}>Rebuild index</button></div>
  {#if note}<p class="bk-note" role="status">{note}</p>{/if}
{/if}
