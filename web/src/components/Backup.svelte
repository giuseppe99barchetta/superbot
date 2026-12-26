<script lang="ts">
  // Settings → Backup: the list of backups on the server's disk, and the flows Export (always encrypted), Upload, Verify (dry run), Restore, Delete.
  // The server does the work; this view only asks, shows its report and waits for the restart. A passphrase lives only in the open dialog.
  import { tick } from "svelte";
  import * as api from "../lib/api.ts";
  import { ask } from "../lib/confirm.svelte.ts";
  import { downloadBlob } from "../lib/download.ts";
  import { when } from "../lib/format.ts";
  import { whenBack } from "../lib/store.svelte.ts";
  import type { BackupItem, BackupList, BackupReport } from "../lib/types.ts";
  import Icon from "./Icon.svelte";

  let { active }: { active: boolean } = $props();
  const MIN = 12;
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
  const KIND: Record<string, string> = { auto: "Automatic", manual: "Manual", "pre-restore": "Before a restore", uploaded: "Uploaded" };
  const ERR: Record<string, string> = { disk_low: "not enough free space", io: "the disk refused the write", integrity: "the copy failed its integrity check" };
  const BLOCK: Record<string, string> = {
    busy: "A Bot is working. Wait until it is done.", update: "An update is being installed.", disk_low: "Not enough free disk space.",
    newer_schema: "This backup is from a newer version of SuperBot than the one running.", damaged: "The file is damaged.",
  };

  let list = $state<BackupList | null>(null);
  let error = $state<string | null>(null);
  let note = $state<{ ok: boolean; text: string } | null>(null);
  let working = $state(""); // what is running, for the buttons
  async function load() {
    try { list = await api.getBackups(); error = null; } catch (e) { error = msg(e); }
  }
  $effect(() => { if (active) load(); });
  whenBack(() => error, load);

  async function exportNow() {
    working = "export"; note = null;
    try { const { item } = await api.createBackup(); await load(); await openDownload(item); }
    catch (e) { note = { ok: false, text: (e as { status?: number }).status === 409 ? "Another backup is running. Try again in a moment." : `Couldn't create it: ${msg(e)}` }; }
    working = "";
  }
  async function upload(e: Event & { currentTarget: HTMLInputElement }) {
    const f = e.currentTarget.files?.[0]; e.currentTarget.value = "";
    if (!f) return;
    working = "upload"; note = null;
    try { await api.uploadBackup(f); note = { ok: true, text: `${f.name} uploaded. Verify it before you restore.` }; await load(); }
    catch (err) { note = { ok: false, text: `Couldn't upload: ${msg(err)}` }; }
    working = "";
  }
  async function remove(it: BackupItem) {
    if (!(await ask({ title: "Delete this backup?", text: `${it.name} is removed from the server's disk. It can't be undone.`, ok: "Delete backup", danger: true }))) return;
    try { await api.deleteBackup(it.name); note = { ok: true, text: "Deleted." }; await load(); } catch (e) { note = { ok: false, text: `Couldn't delete: ${msg(e)}` }; }
  }

  // ---- One dialog for the three flows ----
  type Mode = "download" | "verify" | "restore";
  let dialog = $state<HTMLDialogElement>();
  let shown = $state(false); // the form exists only while the dialog is open
  let mode = $state<Mode>("download");
  let it = $state<BackupItem | null>(null);
  let pass = $state(""), pass2 = $state(""), typed = $state("");
  let phase = $state<"form" | "checking" | "report" | "restarting" | "result">("form");
  let report = $state<BackupReport | null>(null);
  let err = $state(""), busy = $state(false);
  let result = $state<{ ok: boolean; text: string } | null>(null);
  const id = $props.id();

  async function show(m: Mode, item: BackupItem) {
    mode = m; it = item; pass = pass2 = typed = err = ""; report = null; result = null; busy = false;
    phase = m === "download" || item.encrypted ? "form" : "checking"; shown = true;
    await tick();
    dialog?.showModal();
    if (phase === "checking") runCheck();
  }
  const openDownload = (item: BackupItem) => show("download", item);
  const weak = $derived(pass.length < MIN);
  const canSend = $derived(!busy && (mode === "download" ? !weak && pass === pass2 : !it?.encrypted || pass.length > 0));

  async function runCheck() {
    phase = "checking"; err = ""; busy = true;
    try { report = await api.checkBackup(it!.name, it!.encrypted ? pass : undefined); phase = "report"; }
    catch (e) { err = /wrong_passphrase/.test(msg(e)) ? "Wrong passphrase, or the file is damaged." : msg(e); phase = it!.encrypted ? "form" : "report"; }
    busy = false;
  }
  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!canSend) return;
    if (phase === "report") return restore();
    if (mode !== "download") return runCheck();
    busy = true; err = "";
    try { downloadBlob(`${it!.name}${it!.name.endsWith(".enc") ? "" : ".enc"}`, await api.downloadBackup(it!.name, pass)); dialog?.close(); note = { ok: true, text: "Encrypted file downloaded. Keep the passphrase: without it the file can't be opened." }; }
    catch (x) { err = msg(x); }
    busy = false;
  }
  async function restore() {
    busy = true; err = "";
    const before = list?.lastRestore?.at ?? 0;
    try {
      await api.restoreBackup(it!.name, typed, it!.encrypted ? pass : undefined);
      phase = "restarting";
      for (let i = 0; i < 60; i++) { // the server exits and systemd brings it back; the connection banner shows the gap
        await new Promise((r) => setTimeout(r, 1500));
        try { const l = await api.getBackups(); if (l.lastRestore && l.lastRestore.at > before) { list = l; const r = l.lastRestore; result = { ok: r.ok, text: r.ok ? "Restored. Everything is as it was in the backup." : `The restore failed (${r.error ?? "unknown"}). Your data from before is untouched.` }; phase = "result"; busy = false; return; } } catch { /* still restarting */ }
      }
      result = { ok: false, text: "The server didn't report back. Check it, then reload this page." }; phase = "result";
    } catch (x) {
      const b = (x as { blockers?: string[] }).blockers;
      err = b?.length ? b.map((c) => BLOCK[c] ?? c).join(" ") : msg(x);
    }
    busy = false;
  }
  const closing = (e: Event) => { if (phase === "restarting") e.preventDefault(); }; // no way out while it swaps
</script>

{#if error}<p class="d-empty">Couldn't load: {error}. <button type="button" class="link" onclick={load}>Try again</button></p>
{:else if !list}<p class="d-empty">Loading…</p>
{:else}
  <dl class="up-facts bk-facts">
    <div><dt>Last backup</dt><dd>{#if list.last.at}{when(list.last.at)}{:else}never{/if}{#if list.last.ok === false} · <span class="field-err">failed: {ERR[list.last.error ?? ""] ?? list.last.error ?? "unknown"}</span>{/if}</dd></div>
    <div><dt>Next</dt><dd>{list.next ? when(list.next) : "off"}</dd></div>
    <div><dt>Free space</dt><dd>{size(list.disk.free)} of {size(list.disk.total)}</dd></div>
  </dl>
  {#if list.lastRestore}<p class={list.lastRestore.ok ? "fine" : "field-err"}>Last restore {when(list.lastRestore.at)}: {list.lastRestore.ok ? "done" : `failed (${list.lastRestore.error ?? "unknown"}), nothing was changed`}.</p>{/if}

  {@render trust()}
  <div class="bk-act">
    <button type="button" class="btn" disabled={!!working} data-busy={working === "export"} onclick={exportNow}><Icon name="download" />{working === "export" ? "Creating…" : "Export now"}</button>
    <label class="btn" class:is-off={!!working} aria-disabled={!!working} data-busy={working === "upload"}><Icon name="plus" />{working === "upload" ? "Uploading…" : "Upload backup"}
      <input class="sr-only" type="file" accept=".sbk,.enc" disabled={!!working} onchange={upload} />
    </label>
  </div>
  <p class="bk-note {note && !note.ok ? 'field-err' : 'saved'}" role="status" aria-live="polite">{note?.text ?? ""}</p>

  <h5 id="bk-list">Backups <span class="num">{list.items.length}</span></h5>
  {#if !list.items.length}<p class="d-empty">No backups yet. Press Export now, or wait for the next automatic one.</p>
  {:else}
    <ul class="tool-list bk-list" aria-labelledby="bk-list">
      {#each list.items as b (b.name)}
        <li>
          <div class="bk-main">
            <b>{when(b.createdAt)}</b>
            <span>{KIND[b.kind] ?? b.kind} · {size(b.size)}{b.attachments ? " · with attachments" : ""}{b.encrypted ? " · encrypted" : ""}</span>
          </div>
          <div class="bk-btns">
            <button type="button" class="btn-ghost sm" aria-label="Download {b.name} encrypted" onclick={() => show("download", b)}><Icon name="download" />Download</button>
            <button type="button" class="btn-ghost sm" aria-label="Verify {b.name}" onclick={() => show("verify", b)}>Verify</button>
            <button type="button" class="btn-ghost sm" aria-label="Restore {b.name}" onclick={() => show("restore", b)}>Restore</button>
            <button type="button" class="btn-ghost sm" aria-label="Delete {b.name}" onclick={() => remove(b)}>Delete</button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
  <p class="fine">Backups are kept on this server's own disk: they protect against mistakes and bad restores, not against a failed disk. To keep a copy elsewhere, download it. Downloads are always encrypted with a passphrase you choose. Not included: sign-ins, push subscriptions, browser profiles of the Bots, and the project folder. Restoring on another machine needs notifications turned on again and the Bots to sign in again.</p>
{/if}

<!-- Always shown, can't be dismissed: a backup carries routines, prompts and Bot instructions (R5). -->
{#snippet trust()}
  <p class="notice bk-trust" role="note"><Icon name="info" /><span>Restore only backups you made yourself. A backup holds routines, saved prompts and Bot instructions: one made by someone else can make the Bots run its commands on this server.</span></p>
{/snippet}

<dialog class="dlg bk-dlg" bind:this={dialog} aria-labelledby="{id}-t" closedby={phase === "restarting" ? "none" : "any"} oncancel={closing} onclose={() => { shown = false; pass = pass2 = ""; if (phase === "result") load(); }}
  onclick={(e) => { if (e.target === dialog && phase !== "restarting") dialog?.close(); }}>
  {#if shown && it}<form onsubmit={submit}>
    <header>
      <h2 id="{id}-t">{mode === "download" ? "Download encrypted" : mode === "verify" ? "Verify backup" : "Restore backup"}</h2>
      {#if phase !== "restarting"}<button type="button" class="btn-icon" aria-label="Close" onclick={() => dialog?.close()}><Icon name="close" /></button>{/if}
    </header>
    <p class="dlg-hint"><code>{it.name}</code></p>
    {#if mode === "restore" && phase !== "restarting" && phase !== "result"}{@render trust()}{/if}

    {#if phase === "form"}
      <label class="dlg-field"><b>Passphrase</b>
        <input type="password" bind:value={pass} autocomplete={mode === "download" ? "new-password" : "current-password"} minlength={mode === "download" ? MIN : undefined} required aria-describedby="{id}-h" />
      </label>
      {#if mode === "download"}
        <label class="dlg-field"><b>Repeat it</b><input type="password" bind:value={pass2} autocomplete="new-password" required /></label>
        <p id="{id}-h" class="dlg-hint">At least {MIN} characters. It is not saved anywhere: lose it and the file can't be opened.</p>
        {#if pass && weak}<p class="field-err" role="status">{pass.length} of {MIN} characters.</p>{:else if pass2 && pass !== pass2}<p class="field-err" role="status">The two don't match.</p>{/if}
      {:else}<p id="{id}-h" class="dlg-hint">The passphrase this file was encrypted with.</p>{/if}
    {:else if phase === "checking"}
      <p class="dlg-hint" role="status">Checking the file…</p>
    {:else if phase === "report" && report}
      {@const r = report}
      <div class="bk-report" role="status">
        <p>Made {when(r.createdAt)} · {r.counts.bots} Bots, {r.counts.messages} messages, {r.counts.tasks} tasks, {r.counts.routines} routines, {r.counts.memories} memories, {r.counts.files} files ({size(r.counts.bytes)}).</p>
        <ul>
          <li>{r.diff.messages === 0 ? "Same number of messages as now." : `${Math.abs(r.diff.messages)} ${r.diff.messages > 0 ? "more" : "fewer"} messages than now.`}</li>
          {#if r.diff.botsAdded.length}<li>Comes back: {r.diff.botsAdded.join(", ")}.</li>{/if}
          {#if r.diff.botsRemoved.length}<li>Removed (not in the backup): {r.diff.botsRemoved.join(", ")}.</li>{/if}
          <li>Cancelled, not run again: {r.neutralize.queuedTasks} queued tasks, {r.neutralize.queuedMessages} queued messages, {r.neutralize.telegramPending + r.neutralize.telegramIn} Telegram messages.</li>
          <li>Your sign-in stays. A copy of the current state is saved first, so you can go back.</li>
        </ul>
      </div>
      {#if r.blockers.length}<ul class="bk-block field-err" role="alert">{#each r.blockers as c (c)}<li>{BLOCK[c] ?? c}</li>{/each}</ul>
      {:else if mode === "restore"}
        <label class="dlg-field"><b>Type the file name to confirm</b>
          <input bind:value={typed} autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="{id}-c" />
        </label>
        <p id="{id}-c" class="dlg-hint">SuperBot restarts for a few seconds. Replaces the chats, tasks, routines, settings and memories now on this server.</p>
      {:else}<p class="saved" role="status"><Icon name="check" /> The backup is sound. Nothing was changed.</p>{/if}
    {:else if phase === "restarting"}
      <p class="dlg-hint" role="status" aria-live="polite">Restarting… This takes a few seconds. Don't close this page.</p>
    {:else if result}
      <p class={result.ok ? "saved" : "field-err"} role="status" aria-live="polite">{#if result.ok}<Icon name="check" />{/if} {result.text}</p>
    {/if}

    {#if err}<p class="send-error" role="alert"><Icon name="off" /><span>{err}</span></p>{/if}
    <footer>
      {#if phase === "result"}<button type="button" class="btn dlg-go" onclick={() => dialog?.close()}>Done</button>
      {:else if phase !== "restarting"}
        <!-- svelte-ignore a11y_autofocus -->
        <button type="button" class="btn" autofocus onclick={() => dialog?.close()}>{phase === "report" && mode === "verify" ? "Close" : "Cancel"}</button>
        {#if phase === "form"}<button type="submit" class="btn dlg-go" disabled={!canSend} data-busy={busy}>{busy ? "Working…" : mode === "download" ? "Encrypt and download" : "Check"}</button>
        {:else if phase === "report" && mode === "restore" && report && !report.blockers.length}<button type="submit" class="btn dlg-go is-danger" disabled={busy || typed !== it.name} data-busy={busy}>{busy ? "Working…" : "Restore and restart"}</button>{/if}
      {/if}
    </footer>
  </form>{/if}
</dialog>

<style>
  .bk-facts { display: grid; gap: 6px; margin: 0 0 12px; }
  .bk-facts div { display: flex; gap: 12px; font-size: var(--t-sm); }
  .bk-facts dt { width: 84px; flex-shrink: 0; color: var(--fg-dim); }
  .bk-facts dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
  .bk-trust { align-items: flex-start; margin: 8px 0 0; }
  .bk-trust :global(.ic) { flex-shrink: 0; margin-top: 1px; }
  .bk-act { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 4px; }
  .bk-act :global(.btn) { cursor: pointer; }
  .bk-act label:focus-within { outline: 2px solid var(--focus); outline-offset: 2px; }
  .bk-act label.is-off { opacity: .45; cursor: not-allowed; }
  .bk-note { margin: 0; min-height: 1.4em; font-size: var(--t-sm); }
  .bk-list li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
  .bk-main { display: grid; gap: 2px; min-width: 0; }
  .bk-main b { font-family: inherit; font-size: var(--t-sm); font-weight: var(--w-semi); }
  .bk-btns { display: flex; flex-wrap: wrap; gap: 2px; margin-left: -8px; }
  .bk-report { display: grid; gap: 8px; font-size: var(--t-sm); }
  .bk-report p, .bk-report ul { margin: 0; }
  .bk-report ul, .bk-block { padding-left: 18px; }
  .bk-block { margin: 0; font-size: var(--t-sm); }
  .bk-dlg code { overflow-wrap: anywhere; font-size: var(--t-xs); }
  @media (max-width: 720px) { .bk-btns :global(.btn-ghost) { min-height: 44px; } .bk-act :global(.btn) { flex: 1 1 140px; justify-content: center; } }
</style>
