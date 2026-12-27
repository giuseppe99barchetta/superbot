<script lang="ts">
  import { getWebhooks, createWebhook, rotateWebhook, revokeWebhook, testRoutine, getRoutineRuns, type Webhook, type NewWebhook, type RoutineRun } from "../lib/api.ts";

  let { routineId }: { routineId: string } = $props();
  let hooks = $state<Webhook[]>([]), runs = $state<RoutineRun[]>([]);
  let label = $state(""), signed = $state(true), payload = $state("");
  let fresh = $state<NewWebhook>(); // token and secret, only while this panel is open
  let confirming = $state<string>(); // "revoke:<id>" or "rotate:<id>"
  let busy = $state(false), error = $state(""), copied = $state(""), tested = $state("");
  const url = $derived(fresh ? location.origin + fresh.path : "");
  const curl = $derived(!fresh ? "" : fresh.secret
    ? `body='{"hello":"world"}'\nsig=$(printf %s "$body" | openssl dgst -sha256 -hmac '${fresh.secret}' | sed 's/^.* //')\ncurl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -H "X-Hub-Signature-256: sha256=$sig" \\\n  -d "$body"`
    : `curl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"hello":"world"}'`);
  const fail = (e: unknown) => { error = e instanceof Error ? e.message : String(e); };

  async function load() {
    try { [hooks, runs] = await Promise.all([getWebhooks(routineId), getRoutineRuns(routineId)]); error = ""; } catch (e) { fail(e); }
  }
  $effect(() => { routineId; load(); });

  async function run(f: () => Promise<void>) {
    if (busy) return;
    busy = true; error = ""; copied = ""; confirming = undefined;
    try { await f(); } catch (e) { fail(e); } finally { busy = false; }
  }
  const add = () => run(async () => { fresh = await createWebhook(routineId, { label: label.trim(), signed }); label = ""; await load(); });
  const rotate = (h: Webhook) => confirming !== `rotate:${h.id}` ? (confirming = `rotate:${h.id}`) : run(async () => { fresh = await rotateWebhook(h.id); await load(); });
  const revoke = (h: Webhook) => confirming !== `revoke:${h.id}` ? (confirming = `revoke:${h.id}`) : run(async () => { await revokeWebhook(h.id); if (fresh?.id === h.id) fresh = undefined; await load(); });
  const test = () => run(async () => { const r = await testRoutine(routineId, payload.trim()); tested = `Started (run #${r.run})`; await load(); });
  async function copy(text: string, what: string) {
    try { await navigator.clipboard.writeText(text); copied = `${what} copied`; }
    catch { copied = `Couldn't copy: select the ${what.toLowerCase()} and copy it by hand`; }
  }
  const when = (t: number | null) => t ? new Date(t).toLocaleString() : "never";
</script>

<section class="wh" aria-labelledby="wh-title">
  <h3 id="wh-title">Webhooks</h3>
  <p class="dlg-hint">Start this routine from outside with <code>POST</code> to a secret URL (GitHub, Home Assistant, curl). The Bot reads the content you send, so don't give a webhook routine irreversible actions without asking you first.</p>

  {#if fresh}
    <div class="wh-new" role="group" aria-label="New webhook, shown once">
      <p><b>Copy these now.</b> They are shown once and can't be read again.</p>
      <label class="dlg-field"><b>URL</b>
        <span class="wh-row"><input readonly value={url} onfocus={e => e.currentTarget.select()} /><button type="button" class="btn" onclick={() => copy(url, "URL")}>Copy</button></span></label>
      {#if fresh.secret}
        <label class="dlg-field"><b>Secret</b>
          <span class="wh-row"><input readonly value={fresh.secret} onfocus={e => e.currentTarget.select()} /><button type="button" class="btn" onclick={() => copy(fresh!.secret!, "Secret")}>Copy</button></span></label>
      {/if}
      <div class="dlg-field"><b>Example</b>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <pre tabindex="0">{curl}</pre>
        <span><button type="button" class="btn" onclick={() => copy(curl, "Example")}>Copy example</button></span></div>
      <details><summary>Use it in GitHub</summary>
        <p class="dlg-hint">Repository → Settings → Webhooks → Add webhook. Payload URL: the URL above. Content type: <code>application/json</code>{#if fresh.secret}. Secret: the secret above{/if}.</p></details>
      <p class="wh-status" role="status">{copied}</p>
      <button type="button" class="btn" onclick={() => { fresh = undefined; copied = ""; }}>Done, hide them</button>
    </div>
  {/if}

  {#if hooks.length}
    <ul class="wh-list">
      {#each hooks as h (h.id)}
        <li>
          <div class="wh-main">
            <b>{h.label || "Untitled"}</b> <code>••••{h.hint}</code>{#if h.signed} <span class="wh-badge">signed</span>{/if}
            <small>Last used: {when(h.lastUsedAt)}{h.lastStatus ? ` · ${h.lastStatus}` : ""}</small>
          </div>
          <div class="wh-acts">
            <button type="button" class="btn" disabled={busy} onclick={() => rotate(h)}>{confirming === `rotate:${h.id}` ? "Confirm new token" : "Regenerate"}</button>
            <button type="button" class="btn danger-quiet" disabled={busy} onclick={() => revoke(h)}>{confirming === `revoke:${h.id}` ? "Confirm revoke" : "Revoke"}</button>
          </div>
        </li>
      {/each}
    </ul>
  {:else}<p class="dlg-hint">No webhooks yet.</p>{/if}

  {#if hooks.length < 5}
    <div class="wh-add">
      <label class="dlg-field"><b>Label</b><input bind:value={label} maxlength="64" placeholder="GitHub pushes" onkeydown={e => { if (e.key === "Enter") { e.preventDefault(); add(); } }} /></label>
      <label class="wh-check"><input type="checkbox" bind:checked={signed} /> Sign with HMAC (GitHub secret)</label>
      <span><button type="button" class="btn" disabled={busy} onclick={add}>Add webhook</button></span>
    </div>
  {:else}<p class="dlg-hint">At most 5 webhooks per routine.</p>{/if}

  <div class="wh-test">
    <label class="dlg-field"><b>Test</b><textarea bind:value={payload} rows="3" maxlength="100000" placeholder="Optional JSON sent to the Bot, like a webhook would"></textarea></label>
    <span><button type="button" class="btn" disabled={busy} onclick={test}>Run test</button></span>
    <p class="wh-status" role="status">{tested}</p>
  </div>

  {#if error}<p class="send-error" role="alert">{error}</p>{/if}

  <div class="wh-runs"><b>Latest runs</b>
    {#if runs.length}
      <ul>{#each runs.slice(0, 10) as r (r.id)}<li><span class="wh-badge">{r.origin}</span> {when(r.at)} <span class="wh-run-st" class:bad={r.status === "failed"}>{r.origin === "skipped" ? "server off" : r.status === "silent" ? "nothing to say" : r.status}</span></li>{/each}</ul>
    {:else}<p class="dlg-hint">No runs yet.</p>{/if}
  </div>
</section>

<style>
  .wh { display: grid; gap: 12px; padding-top: 14px; border-top: 1px solid var(--line); }
  .wh h3 { margin: 0; font-size: var(--t-md); font-weight: var(--w-semi); }
  .wh code, .wh pre { font-family: var(--mono); font-size: var(--t-sm); }
  .wh-row { display: grid; grid-template-columns: 1fr auto; gap: 8px; }
  .wh-new { display: grid; gap: 10px; padding: 12px; background: var(--bg-sunken); border-radius: var(--r-sm); }
  .wh-new p { margin: 0; }
  .wh pre { margin: 0; padding: 10px; overflow-x: auto; background: var(--bg); border: 1px solid var(--line); border-radius: var(--r-sm); white-space: pre; }
  .wh pre:focus-visible { outline: 2px solid var(--focus); }
  .wh summary { cursor: pointer; font-size: var(--t-sm); }
  .wh-status { min-height: 1.2em; margin: 0; font-size: var(--t-sm); color: var(--fg-dim); }
  .wh-list, .wh-runs ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  .wh-list li { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-sm); }
  .wh-main { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
  .wh-main small, .wh-runs li { color: var(--fg-dim); font-size: var(--t-sm); }
  .wh-acts { display: flex; flex-wrap: wrap; gap: 8px; }
  .wh-badge { padding: 1px 8px; border-radius: 999px; background: var(--bg-sunken); border: 1px solid var(--line); font-size: var(--t-sm); color: var(--fg-dim); }
  .wh-add, .wh-test { display: grid; gap: 8px; }
  .wh-check { display: flex; align-items: center; gap: 8px; font-size: var(--t-sm); }
  .wh-check input { min-height: 0; width: 18px; height: 18px; padding: 0; accent-color: var(--fg); }
  .wh-runs { display: grid; gap: 6px; }
  .wh-run-st.bad { color: var(--fail-ink); }
  @media (max-width: 720px) { .wh-acts { width: 100%; } .wh-acts .btn { flex: 1; } }
</style>
