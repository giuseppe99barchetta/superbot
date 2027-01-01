<script lang="ts">
  // Developer B: the Settings dialog. This browser: theme, animations, notifications. The server (user only):
  // worker limits and Telegram approvals (/api/settings), each Bot's model and effort, skills and MCP (read only),
  // updates (Updates.svelte).
  // Every control saves on change: no Save button, Esc loses nothing.
  // Layout (container query on .set): narrow = a list of sections, each opens its own page with a Back arrow;
  // wide = the list on the left, the page on the right.
  import "../ui-b.css";
  import { store, whenBack, type Scheme } from "../lib/store.svelte.ts";
  import * as api from "../lib/api.ts";
  import * as notify from "../lib/notify.ts";
  import * as push from "../lib/push.ts";
  import { HARNESS_NAMES, money, parseBudget } from "../lib/format.ts";
  import { rulesLine } from "../lib/meeting.ts";
  import type { Snippet } from "svelte";
  import type { MeetingRules, Setting, SettingsView, Tools } from "../lib/types.ts";
  import type { IconName } from "../lib/icons.ts";
  import Avatar from "./Avatar.svelte";
  import Characters from "./Characters.svelte";
  import Icon from "./Icon.svelte";
  import { tick } from "svelte";
  import { on } from "svelte/events";
  import { move } from "../lib/motion.ts";
  import { ask } from "../lib/confirm.svelte.ts";
  import ModelPicker from "./ModelPicker.svelte";
  import Updates from "./Updates.svelte";
  import Backup from "./Backup.svelte";
  import Router from "./Router.svelte";
  import Feeder from "./Feeder.svelte";
  import Secrets from "./Secrets.svelte";
  import Night from "./Night.svelte";
  import Actions from "./Actions.svelte";
  import RecallStatus from "./RecallStatus.svelte";
  import Voices from "./Voices.svelte";
  import { debug } from "../lib/debug.svelte.ts";
  import { hist } from "../lib/nav.ts";
  import { navlog } from "../lib/navlog.ts";
  import { downloadText } from "../lib/download.ts";
  import StatsView from "./StatsView.svelte";
  import SystemView from "./SystemView.svelte";
  import { health } from "../lib/health.svelte.ts";

  let dialog: HTMLDialogElement;
  let logOn = $state(navlog.wanted());
  async function copyLog() {
    const text = navlog.text();
    if (!text) return void store.toast("The log is empty. Turn it on, then go back and forth.");
    try { await navigator.clipboard.writeText(text); store.toast("Log copied."); } catch { downloadText("superbot-navigation-log.txt", text); }
  }
  $effect(() => {
    if (store.settingsOpen && !dialog.open) dialog.showModal();
    else if (!store.settingsOpen && dialog.open) dialog.close();
  });
  const THEMES: [Scheme, string, string, string][] = [["light dark", "auto", "Auto", "Follows the system"], ["light", "light", "Light", ""], ["dark", "dark", "Dark", ""]];
  // key, title, icon, what it holds (one short line), group
  const ALL_SECTIONS: [string, string, IconName, string, string][] = [
    ["account", "Sign-in", "shield", "Sign out, how long sign-ins last", "Account"],
    ["notifications", "Notifications", "bell", "Alerts from your Bots", "App"],
    ["general", "Appearance", "sliders", "Theme, accent, animations", "App"],
    ["bots", "Bots & models", "star", "Model, effort, context", "Bots"],
    ["secrets", "Secrets", "key", "Keys saved for your Bots", "Bots"],
    ["voices", "Voices", "speak", "Hear and choose the spoken voice", "Bots"],
    ["night", "Night work", "clock", "Jobs for while you are away", "Bots"],
    ["actions", "Actions", "command", "What Bots publish, change or delete", "Bots"],
    ["meetings", "Meetings", "chat", "When Bots may start one by themselves", "Bots"],
    ["limits", "Limits", "users", "Stop everything, reviews, parallel work, budget", "Bots"],
    ["router", "Model router", "bolt", "Pick the model for each task", "Bots"],
    ["system", "System", "monitor", "Memory, CPU and who uses them", "Advanced & info"],
    ["recall", "Memory and files", "search", "What search can find, rebuild the index", "Advanced & info"],
    ["stats", "Statistics", "chart", "Usage and where it goes", "Advanced & info"],
    ["tools", "Skills & tools", "bolt", "What the harnesses offer", "Advanced & info"],
    ["backup", "Backup", "down", "Automatic copies, export, restore", "Advanced & info"],
    ["updates", "Updates", "down", "This server's version", "Advanced & info"],
    ["diagnostics", "Diagnostics", "sliders", "Layout numbers and navigation log for a bug report", "Advanced & info"],
  ];
  const SECTIONS = $derived(ALL_SECTIONS.filter(([k]) => (k !== "account" && k !== "stats" && k !== "backup" && k !== "router" && k !== "secrets" && k !== "night" && k !== "actions" && k !== "meetings" && k !== "voices") || store.password) // no password, no login to end
    .filter(([k]) => k !== "voices" || store.tts)
    .filter(([k]) => k !== "system" || health.data?.system || store.settingsSection === "system")); // open already: a failed read of the health doesn't close it
  const GROUPS = $derived([...new Set(SECTIONS.map((x) => x[4]))].map((g) => [g, SECTIONS.filter((x) => x[4] === g)] as const));
  const shown = (s: string) => store.settingsSection === s;
  const here = $derived(SECTIONS.find(([k]) => k === store.settingsSection) ?? SECTIONS[0]);
  async function open(k: string) { store.settingsSection = k; store.settingsList = false; await tick(); document.getElementById("set-back")?.focus(); }
  async function back() { store.settingsList = true; await tick(); document.getElementById(`set-go-${store.settingsSection}`)?.focus(); }

  // On a phone Back from a section goes to the list, as the arrow does (nav.ts).
  $effect(() => on(dialog, "back", (e) => { if (document.getElementById("set-back")!.offsetParent) { e.preventDefault(); void back(); } }));

  // ---- Server settings ----
  let server = $state<SettingsView | null>(null);
  let serverError = $state<string | null>(null); // "user" = no password on this server
  let status = $state<Record<string, { ok?: boolean; text: string }>>({});
  async function loadServer() {
    serverError = null;
    try { server = await api.getSettings(); } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      serverError = /only the user|AUTH_PASSWORD|403/i.test(m) ? "user" : m;
    }
  }
  $effect(() => { void store.settingsRev; if (store.settingsOpen) loadServer(); }); // opened, or changed in another tab
  whenBack(() => serverError && serverError !== "user", loadServer);
  const setting = (k: string) => server?.settings.find((s) => s.key === k);

  const shownValue = (s: Setting) => (s.value < s.min ? "" : String(s.value)); // below the minimum: not set
  async function save(s: Setting, value: number | boolean | null, input?: HTMLInputElement) {
    if (typeof value === "number" && (!Number.isInteger(value) || value < s.min || value > s.max)) {
      status[s.key] = { text: `Use a whole number from ${s.min} to ${s.max}.` };
      if (input) input.value = shownValue(s);
      return;
    }
    status[s.key] = { ok: true, text: "Saving…" };
    try {
      server = await api.putSettings({ [s.key]: value });
      status[s.key] = { ok: true, text: "Saved" };
    } catch (err) {
      status[s.key] = { text: err instanceof Error ? err.message : String(err) };
      if (input) input.type === "checkbox" ? (input.checked = !!s.value) : (input.value = shownValue(s));
    }
  }
  // "Stop everything" asks before it goes on, not before it goes off.
  async function halt(s: Setting, el: HTMLInputElement) {
    const on = el.checked;
    if (on) {
      el.checked = false; // it isn't on until the answer
      if (!(await ask({ title: "Stop everything?", text: "This cancels every open task, stops running chats and meetings, and pauses routines. Nothing starts until you turn it off. Your own chat messages still get answered.", ok: "Stop everything", danger: true }))) return;
      el.checked = true;
    }
    await save(s, on, el);
  }
  const WORKERS: [string, string, string][] = [
    ["max_workers", "At the same time", "A cap on tasks, all Bots together. 0 = automatic: as many as memory and CPU allow. Recommended 0."],
    ["max_workers_per_bot", "Per Bot", "A cap for each Bot. 0 = automatic. Recommended 0."],
    ["max_workers_per_harness", "Per harness", "A cap for each harness, e.g. Claude Code. 0 = automatic. Recommended 0."],
  ];
  const SESSIONS: [string, string, string][] = [
    ["session_days", "Sign-in lasts", "Days, then every device signs in again. Recommended 30."],
    ["session_idle_days", "Unused for", "Days without use that end a sign-in. Recommended 7."],
  ];
  const BACKUP: [string, string, string][] = [
    ["backup_hours", "Every (hours)", "How often a copy is made. 0 turns automatic copies off. Recommended 24."],
    ["backup_keep", "Keep", "How many automatic copies to keep; older ones are deleted. Recommended 7."],
  ];
  const SOURCE: Record<string, string> = { env: "from .env", default: "default" };

  // ---- Meetings that start by themselves (ADR 0036) ----
  const MEET_WHEN: [string, string, string][] = [
    ["meeting_before", "Before big or important work", "Two Bots agree on the approach first. The work waits for them, NN minutes at most, and gets their minutes."],
    ["meeting_stuck", "When work is stuck", "After three refused reviews, a blocked job, or two failures. Nothing starts without you."],
  ];
  const MEET_STEPS: [string, string, string][] = [
    ["meeting_auto_day", "At most a day", "Both reasons together, and those you ask the main Bot for. Those you open yourself don't count. Recommended 2."],
    ["meeting_auto_gap", "Hours between two", "The least time from one to the next. Recommended 4."],
    ["meeting_wait", "Longest wait (minutes)", "Then the work starts anyway, without minutes. Recommended 15."],
  ];
  let rules = $state<MeetingRules | null>(null), rulesError = $state(""), rulesAsked = 0;
  async function loadRules() {
    const n = ++rulesAsked;
    rulesError = "";
    try { const r = await api.getMeetings(); if (n === rulesAsked) rules = r.rules ?? null; } catch (err) { if (n === rulesAsked) rulesError = err instanceof Error ? err.message : String(err); }
  }
  // Opened, changed, or a meeting began or ended. Saving here counts too: the server tells every page.
  $effect(() => { void store.settingsRev; void store.meetingRev; if (store.settingsOpen && shown("meetings") && store.password) loadRules(); });

  whenBack(() => rulesError, loadRules);

  // ---- Notifications ----
  // With Web Push (a PWA on iOS, Android, desktop) one switch turns the server's pushes on for this device; elsewhere the old local one.
  const pushable = push.available();
  let notifyOn = $state(pushable ? push.on() : notify.enabled() && notify.supported() && Notification.permission === "granted");
  let notifyWhy = $state(pushable ? "" : push.needsInstall() ? push.INSTALL_HINT : notify.supported() ? "" : "Not supported in this browser");
  let notifyBusy = $state(false);
  async function setNotify(e: Event & { currentTarget: HTMLInputElement }) {
    const el = e.currentTarget;
    notifyBusy = true;
    try {
      if (!el.checked) { notify.turnOff(); if (pushable) await push.disable(); notifyOn = false; notifyWhy = ""; return; }
      const r = await (pushable ? push.enable() : notify.turnOn());
      notifyOn = el.checked = r.on;
      notifyWhy = r.why ?? "";
    } finally { notifyBusy = false; }
  }
  const PUSH_TYPES: [string, string, string][] = [
    ["push_approval", "Approvals and questions", "A Bot waits for your answer."],
    ["push_reply", "Replies", "A Bot finished in a chat you are not looking at."],
    ["push_failed", "Failures", "A Bot's answer failed, or delegated work failed or was interrupted."],
    ["push_done", "Finished tasks", "Delegated work completed."],
  ];
  let testWait = $state(false);
  async function sendTest() {
    testWait = true;
    setTimeout(() => (testWait = false), 10_000); // the server allows one a 10 s
    try {
      const r = await api.pushTest();
      store.toast(r.sent ? `Test sent to ${r.sent} device${r.sent === 1 ? "" : "s"}.` : r.failed ? "The push service refused the test." : "No device to send to. Turn push off and on again.");
    } catch (err) { store.toast(`Test failed: ${err instanceof Error ? err.message : String(err)}`); }
  }

  // ---- Skills & tools (per harness) ----
  let toolsFor = $state("");
  let tools = $state<Record<string, Tools | "loading" | "failed">>({});
  $effect(() => { if (!toolsFor && store.harnesses.length) toolsFor = store.harnesses[0]; });
  $effect(() => { if (store.settingsOpen && shown("tools") && toolsFor && !tools[toolsFor]) loadTools(toolsFor); });
  const t = $derived(tools[toolsFor]);
  async function loadTools(h: string) {
    tools[h] = "loading";
    try { tools[h] = await api.getTools(h); } catch { tools[h] = "failed"; }
  }
  whenBack(() => tools[toolsFor] === "failed", () => loadTools(toolsFor));
  // ---- Daily budget per Bot: saved when you leave the field or press Enter; empty or Clear removes it ----
  let budgetNote = $state<Record<string, { ok?: boolean; text: string }>>({});
  let costSeen = $state<Set<string> | null>(null); // Bots that ever reported a cost; null: not known
  $effect(() => {
    if (store.settingsOpen && shown("limits") && !costSeen) api.getUsage(0).then((rows) => (costSeen = new Set(rows.filter((r) => r.costUsd != null).map((r) => r.botId))), () => {});
  });
  async function saveBudget(id: string, el: HTMLInputElement) {
    const raw = el.value.trim(), usd = raw ? parseBudget(raw) : null;
    if (raw && usd == null) { budgetNote[id] = { text: "Use an amount from 0.01 to 10,000 with at most 2 decimals." }; return; }
    if (usd === (store.bot(id)?.budgetUsd ?? null)) { delete budgetNote[id]; return; }
    budgetNote[id] = { ok: true, text: "Saving…" };
    try { await store.setBudget(id, usd); budgetNote[id] = { ok: true, text: usd == null ? "Cleared" : "Saved" }; if (usd == null) el.value = ""; }
    catch (err) { budgetNote[id] = { text: err instanceof Error ? err.message : String(err) }; el.value = store.bot(id)?.budgetUsd?.toFixed(2) ?? ""; }
  }
  const PROFILES = [["", "Full context"], ["developer", "Developer"], ["coordinator", "Coordinator"], ["chat", "Chat"]] as const;
  let profRev = $state(0); // a failed save redraws the selects with the Bot's real value
  const sortedBots = $derived([...store.bots].sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name)));
</script>

<dialog class="dialog" bind:this={dialog} aria-labelledby="set-title" onclose={() => { store.settingsOpen = false; store.settingsList = true; }}>
  <div class="set" data-list={store.settingsList}>
  <nav class="set-nav" aria-label="Settings sections">
    <header class="set-navhead">
      <h2 id="set-title">Settings</h2>
      <button type="button" class="btn-icon set-x" aria-label="Close settings" onclick={() => (store.settingsOpen = false)}><Icon name="close" /></button>
    </header>
    {#each GROUPS as [g, items] (g)}
      <h3 class="set-group">{g}</h3>
      <ul class="set-rows">
        {#each items as [k, label, icon, desc] (k)}
          <li><button type="button" id="set-go-{k}" class="set-row" aria-current={store.settingsSection === k ? "true" : undefined} onclick={() => open(k)}>
            <Icon name={icon} /><span class="set-row-t"><b>{label}</b><small>{desc}</small></span><Icon name="right" />
          </button></li>
        {/each}
      </ul>
    {/each}
  </nav>
  <div class="set-body">
    <header class="set-head">
      <button type="button" id="set-back" class="btn-icon set-back" aria-label="Back to settings" onclick={back}><Icon name="back" /></button>
      <h3>{here[1]}</h3>
      <button type="button" class="btn-icon set-x" aria-label="Close settings" onclick={() => (store.settingsOpen = false)}><Icon name="close" /></button>
    </header>

    <section id="set-general" class="set-sec" hidden={!shown("general")} aria-label="Appearance">
      {@render head("Appearance", "")}
      <fieldset class="themes">
        <legend>Theme <span>This device only</span></legend>
        {#each THEMES as [value, v, label, help] (v)}
          <label class="theme-opt" data-v={v}>
            <input type="radio" name="theme" {value} checked={store.scheme === value} onchange={() => move("theme", () => store.setScheme(value))} />
            <span class="theme-prev" aria-hidden="true"><i></i><i></i><i></i></span>
            <span>{label}{#if help}<small>{help}</small>{/if}</span>
          </label>
        {/each}
      </fieldset>
      <div class="field-switch">
        <label for="accent"><b>Accent color</b><span>Buttons and active indicators on this device.</span></label>
        <select class="input" id="accent" value={store.accent} onchange={e => store.setAccent(e.currentTarget.value)}>
          <option value="graphite">Graphite</option><option value="iris">Iris</option><option value="ocean">Ocean</option><option value="forest">Forest</option>
        </select>
      </div>
      <div class="field-switch">
        <label for="set-compact"><b>Compact layout</b><span>Reduce spacing between chats and messages.</span></label>
        <input type="checkbox" role="switch" id="set-compact" checked={store.compact} onchange={() => store.toggleDensity()} />
      </div>
      <Characters />
      {#if store.cast === "people"}
      <div class="field-switch">
        <label for="set-people"><b>People instead of robots</b><span>Each Bot has the face of its person in the Office, with the look chosen there. On this device.</span></label>
        <input type="checkbox" role="switch" id="set-people" checked={store.avatars === "people"} onchange={(e) => store.setAvatars(e.currentTarget.checked ? "people" : "robots")} />
      </div>
      {/if}
      <div class="field-switch">
        <label for="set-motion"><b>Animations</b><span>Bots move while they work. Off also when your system asks for less motion.</span></label>
        <input type="checkbox" role="switch" id="set-motion" checked={store.motion} onchange={(e) => store.setMotion(e.currentTarget.checked)} />
      </div>
      {#if store.password}{@render serverPart(office)}{@render livePages()}{/if}
      {#if !store.phone}
        <details class="shortcuts">
          <summary>Keyboard shortcuts</summary>
          <p>Commands <kbd>Ctrl / ⌘ K</kbd></p>
          <p>Toggle sidebar <kbd>Ctrl / ⌘ B</kbd></p>
          <p>Switch Bot <kbd>Alt ↑ / ↓</kbd></p>
          <p>Bridge, Search, Decisions, Tasks <kbd>Alt 1–4</kbd></p>
        </details>
      {/if}
    </section>

    <section id="set-notifications" class="set-sec" hidden={!shown("notifications")} aria-label="Notifications">
      {@render head("Notifications", "Alerts from your Bots")}
      <div class="field-switch">
        <label for="set-notify"><b>{pushable ? "Push notifications on this device" : "Browser notifications"}</b><span>{pushable ? "A Bot that needs you or replies, even with the app closed. This device only." : "A Bot that needs you or replies. This browser only; nothing when the page is closed."}</span>{#if notifyWhy}<span class="field-err" role="status">{notifyWhy}</span>{/if}</label>
        <input type="checkbox" role="switch" id="set-notify" checked={notifyOn} disabled={notifyBusy || (pushable ? false : !notify.supported())} onchange={setNotify} />
      </div>
      {#if pushable && notifyOn}
        {@render serverPart(pushTypes)}
        <div class="field-switch">
          <label for="set-push-test"><b>Test</b><span>Sends a notification to your devices now.</span></label>
          <button type="button" class="btn" id="set-push-test" disabled={testWait} onclick={sendTest}>Send test notification</button>
        </div>
      {:else if !pushable}
        <div class="field-switch">
          <label for="task-alerts"><b>Task failures</b><span>Also notify me when delegated work fails or is interrupted.</span></label>
          <input type="checkbox" role="switch" id="task-alerts" disabled={!notifyOn} checked={store.taskAlerts} onchange={e=>store.setTaskAlerts(e.currentTarget.checked)} />
        </div>
      {/if}
      {@render serverPart(tg)}
    </section>

    <section id="set-bots" class="set-sec" hidden={!shown("bots")} aria-label="Bots">
      {@render head("Bots", "Model, effort and context for each Bot, hidden ones too")}
      <ul class="set-bots">
        {#each sortedBots as b (b.id)}
          <li>
            <Avatar bot={b} size={28} />
            <span class="t-main"><b>{b.name}{#if b.hidden}<span class="tag">hidden</span>{/if}</b><span>{HARNESS_NAMES[b.harness] ?? b.harness}</span></span>
            <span class="pick"><ModelPicker bot={b} idp="set-{b.id}" />
              {#if b.harness === "claude"}{#key profRev}
                <select id="set-{b.id}-profile" aria-label="{b.name}'s context profile" onchange={async (e) => { if (!(await store.patchBot({ profile: e.currentTarget.value || null }, b.id))) profRev++; }}>
                  {#each PROFILES as [v, label] (v)}<option value={v} selected={v === (b.profile ?? "")}>{label}</option>{/each}
                </select>
              {/key}{/if}
              {#if b.connectors != null && (b.harness === "claude" || b.harness === "codex")}
                <label class="set-conn"><input type="checkbox" role="switch" id="set-{b.id}-conn" aria-label="{b.name}'s connectors" checked={b.connectors}
                  onchange={async (e) => { const el = e.currentTarget; if (!(await store.patchBot({ connectors: el.checked }, b.id))) el.checked = !el.checked; }} />Connectors</label>
              {/if}</span>
          </li>
        {/each}
      </ul>
      <p class="fine">Context profile (Claude Code only): what a Bot loads on every call. Full is everything. The others give it fewer built-in tools and no MCP servers, so each call re-reads less; Coordinator and Chat also drop skills. A Bot can't use what its profile leaves out: it says so and stops. Applies from its next message.</p>
      <p class="fine">Connectors (Claude Code and Codex): the apps linked to your AI account, like email, calendar or home. Off, the Bot can't use them in chats, tasks or routines; on Claude Code that leaves out every other MCP server too. New Bots start with them off, and only you can turn them on.</p>
      {@render serverPart(compaction)}
    </section>

    <section id="set-secrets" class="set-sec" hidden={!store.password || !shown("secrets")} aria-label="Secrets">
      {@render head("Secrets", "Keys your Bots use by name, kept in files on the server, not in the chat")}
      {#if store.password}<Secrets active={store.settingsOpen && shown("secrets")} />{/if}
    </section>

    <section id="set-voices" class="set-sec" hidden={!store.password || !store.tts || !shown("voices")} aria-label="Voices">
      {@render head("Voices", "Voices installed on this server, for whatever speaks here, like phone calls. Saved on the server")}
      {#if store.password && store.tts}<Voices active={store.settingsOpen && shown("voices")} />{/if}
    </section>

    <section id="set-night" class="set-sec" hidden={!store.password || !shown("night")} aria-label="Night work">
      {@render head("Night work", "Bots do the jobs you list here while you are away. Off until you turn it on")}
      {#if store.password}{@render serverPart(night)}{/if}
    </section>

    <section id="set-actions" class="set-sec" hidden={!store.password || !shown("actions")} aria-label="Actions">
      {@render head("Actions", "A list of what your Bots publish, change on this server or delete. Off until you turn it on")}
      {#if store.password}{@render serverPart(actions)}{/if}
    </section>

    <section id="set-meetings" class="set-sec" hidden={!store.password || !shown("meetings")} aria-label="Meetings">
      {@render head("Meetings", "Two Bots talk a question over and write the minutes. You can always start one from the Bridge")}
      {#if store.password}{@render serverPart(meetings)}{/if}
    </section>

    <section id="set-account" class="set-sec" hidden={!store.password || !shown("account")} aria-label="Account">
      {@render head("Account", "Sign-ins, saved on the server")}
      <div class="field-switch">
        <p class="field-text"><b>Sign out</b><span>Ends the sign-in of this browser. Other devices stay signed in.</span></p>
        <button type="button" class="btn danger-quiet" onclick={() => store.logout()}>Sign out</button>
      </div>
      {@render serverPart(sessions)}
    </section>

    <section id="set-limits" class="set-sec" hidden={!shown("limits")} aria-label="Limits">
      {#if server}{@render stops()}{/if}
      <h4>Parallel work <span>All Bots, saved on the server</span></h4>
      {@render serverPart(workers)}

    <section id="set-budget" class="set-sec" hidden={!shown("budget")} aria-label="Budget">
      {@render head("Daily budget per Bot", "A Telegram alert once a day when a Bot passes it")}
      <ul class="set-bots set-budget">
        {#each sortedBots as b (b.id)}
          {@const n = budgetNote[b.id]}
          <li>
            <Avatar bot={b} size={28} />
            <label class="t-main" for="bud-{b.id}"><b>{b.name}</b>
              <span>{costSeen && !costSeen.has(b.id) ? `No cost reported by ${HARNESS_NAMES[b.harness] ?? b.harness} yet: a budget can't be reached` : "USD per day, API-equivalent"}</span>
              <span class={n && !n.ok ? "field-err" : "saved"} role="status" aria-live="polite">{#if n}{#if n.ok && n.text === "Saved"}<Icon name="check" />{/if}{n.text}{/if}</span></label>
            <span class="bud"><span aria-hidden="true">$</span>
              <input id="bud-{b.id}" class="input" type="number" inputmode="decimal" min="0.01" max="10000" step="0.01" placeholder="No budget" value={b.budgetUsd ?? ""}
                onchange={(e) => saveBudget(b.id, e.currentTarget)} onkeydown={(e) => e.key === "Enter" && e.currentTarget.blur()} /></span>
            {#if b.budgetUsd != null}<button type="button" class="btn-ghost sm" aria-label="Clear budget of {b.name}" onclick={() => { const el = document.getElementById(`bud-${b.id}`) as HTMLInputElement; el.value = ""; saveBudget(b.id, el); }}>Clear</button>{/if}
          </li>
        {/each}
      </ul>
      <p class="fine">Alerts go to Telegram once a day. Cost is API-equivalent: what the API would charge, not money spent on a flat plan. Runs from before it was verified are not counted.</p>
    </section>

    </section>

    <section id="set-stats" class="set-sec" hidden={!shown("stats") || !store.password} aria-label="Statistics">
      {@render head("Statistics", "Usage, where it goes, and what could be better")}
      <StatsView active={store.settingsOpen && shown("stats") && !!store.password} />
    </section>

    <section id="set-system" class="set-sec" hidden={!shown("system")} aria-label="System">
      <SystemView active={store.settingsOpen && shown("system")} />
    </section>

    <section id="set-tools" class="set-sec" hidden={!shown("tools")} aria-label="Skills and tools">
      {@render head("Skills & tools", "Read only")}
      {#if store.harnesses.length > 1}
        <div class="seg" role="radiogroup" aria-label="Harness">
          {#each store.harnesses as h (h)}<button type="button" role="radio" aria-checked={toolsFor === h} onclick={() => (toolsFor = h)}>{HARNESS_NAMES[h] ?? h}</button>{/each}
        </div>
      {/if}
      <p class="fine">Shared by every Bot on {HARNESS_NAMES[toolsFor] ?? toolsFor}. Change them on the computer.</p>
      {#if t === "loading" || !t}<p class="d-empty">Loading…</p>
      {:else if t === "failed"}<p class="d-empty">Couldn't load them. <button type="button" class="link" onclick={() => loadTools(toolsFor)}>Try again</button></p>
      {:else if !t.skills.length && !t.mcp.length}<p class="d-empty">No skills or tools found for {HARNESS_NAMES[toolsFor] ?? toolsFor}.</p>
      {:else}
        {#if t.skills.length}
          <h5 id="set-skills">Skills <span class="num">{t.skills.length}</span></h5>
          <ul class="tool-list" aria-labelledby="set-skills">{#each t.skills as s (s.name)}<li><b>{s.name}</b>{#if s.description}<span>{s.description}</span>{/if}</li>{/each}</ul>
        {/if}
        {#if t.mcp.length}
          <h5 id="set-mcp">MCP servers <span class="num">{t.mcp.length}</span></h5>
          <ul class="tool-list" aria-labelledby="set-mcp">{#each t.mcp as m (m.name)}<li class="row"><b>{m.name}</b><span class="tag">{m.kind === "url" ? "URL" : "command"}</span></li>{/each}</ul>
        {/if}
      {/if}
    </section>

    <section id="set-router" class="set-sec" hidden={!shown("router") || !store.password} aria-label="Model router">
      {@render head("Model router", "Which model each task gets, by rules you can read and edit")}
      <Router active={store.settingsOpen && shown("router") && !!store.password} />
    </section>

    <section id="set-recall" class="set-sec" hidden={!shown("recall")} aria-label="Memory and files">
      {@render head("Memory and files", "The index behind search of memories, tasks, attachments and project folders")}
      <RecallStatus active={store.settingsOpen && shown("recall")} />
    </section>

    <section id="set-backup" class="set-sec" hidden={!shown("backup") || !store.password} aria-label="Backup">
      {@render head("Backup", "Copies of this server's chats, tasks, routines, settings and memories, kept on its own disk")}
      {@render serverPart(backupSettings)}
      <Backup active={store.settingsOpen && shown("backup") && !!store.password} />
    </section>

    <section id="set-updates" class="set-sec" hidden={!shown("updates")} aria-label="Updates">
      {@render head("Updates", "This server's version, from origin/main of its source checkout")}
      <Updates active={store.settingsOpen && shown("updates")} />
    </section>
    <section id="set-diagnostics" class="set-sec" hidden={!shown("diagnostics")} aria-label="Diagnostics">
      {@render head("Diagnostics", "For a bug report. Kept only on this device, never sent anywhere")}
      <div class="field-switch">
        <label for="set-debug"><b>Layout panel</b><span>A card in a corner with the layout numbers, to copy or screenshot. Off again when you reload.</span></label>
        <input type="checkbox" role="switch" id="set-debug" checked={debug.on} onchange={(e) => (debug.on = e.currentTarget.checked)} />
      </div>
      <div class="field-switch">
        <label for="set-navlog"><b>Navigation log</b><span>The last steps back and forth and the taps after them, without any text of your chats. Stays on, and keeps its lines, when the app is closed.</span></label>
        <input type="checkbox" role="switch" id="set-navlog" checked={logOn} onchange={(e) => navlog.want((logOn = e.currentTarget.checked), hist)} />
      </div>
      <div class="field-switch">
        <p class="field-text"><b>Copy the log</b><span>If the app gets stuck, close it, open it again and copy the log here.</span></p>
        <button type="button" class="btn sm" onclick={copyLog}><Icon name="copy" />Copy log</button>
      </div>
      <div class="field-switch">
        <p class="field-text"><b>Viewport lab</b><span>Four layout variants with live numbers, for the iPhone test.</span></p>
        <a class="link" href="/lab">Open lab</a>
      </div>
    </section>
  </div>
  </div>
</dialog>

<!-- What the server holds: loading, error, "no password", or the controls. -->
{#snippet serverPart(body: Snippet)}
  {#if serverError === "user"}<p class="d-empty">Set AUTH_PASSWORD on the server to change these settings.</p>
  {:else if serverError}<p class="d-empty">Couldn't load: {serverError}. <button type="button" class="link" onclick={loadServer}>Try again</button></p>
  {:else if !server}<p class="d-empty">Loading…</p>
  {:else}{@render body()}{/if}
{/snippet}

{#snippet tg()}
  {@const s = setting("telegram_approvals")}
  {#if s}<div class="field-switch">
    <label for="set-tg"><b>Approval cards on Telegram</b>
      <span>{server!.telegram.on ? "Answer from your phone when the browser is closed. Off: only for requests sent from Telegram." : "Telegram is not set up on this server."}</span>
      {@render note(s)}</label>
    <input type="checkbox" role="switch" id="set-tg" checked={!!s.value} disabled={!server!.telegram.on} onchange={(e) => save(s, e.currentTarget.checked, e.currentTarget)} />
  </div>{/if}
{/snippet}

{#snippet office()}
  {@const s = setting("office")}
  {#if s}<div class="field-switch">
    <label for="set-office"><b>Office</b><span>Your Bots in a small office, doing what they really do now. In the menu of every device. It only shows, and uses no tokens.</span>{@render note(s)}</label>
    <input type="checkbox" role="switch" id="set-office" checked={!!s.value} onchange={(e) => save(s, e.currentTarget.checked, e.currentTarget)} />
  </div>{/if}
  {@const full = setting("office_staff")}{@const per = setting("max_workers_per_bot")?.value}{@const all = setting("max_workers")?.value}
  {#if s && full}<div class="field-switch">
    <label for="set-office_staff"><b>Full staff</b><span>The Office has {per ? `${per} people for each Bot, as in "Per Bot"` : '3 people for each Bot, as "Per Bot" is automatic'}, each with a name and a look of its own. Who has no job rests in the lounge or in the open space, or is out and drives in when called.{all ? ` At most ${all} work at the same time, all Bots together.` : ""}</span>{@render note(full)}</label>
    <input type="checkbox" role="switch" id="set-office_staff" checked={!!full.value} disabled={!s.value} onchange={(e) => save(full, e.currentTarget.checked, e.currentTarget)} />
  </div>{/if}
  {#if s?.value}<Feeder />{/if}
{/snippet}

{#snippet livePages()}
  {@const s = setting("live_pages")}
  {#if s}<div class="field-switch">
    <label for="set-live_pages"><b>Live pages</b><span>A Bot's page with filters and calculations works as soon as it opens, on every device. It has no network. Off: it is only shown.</span>{@render note(s)}</label>
    <input type="checkbox" role="switch" id="set-live_pages" checked={!!s.value} onchange={(e) => save(s, e.currentTarget.checked, e.currentTarget)} />
  </div>{/if}
{/snippet}

{#snippet night()}<Night active={store.settingsOpen && shown("night")} {setting} {save} {note} {steps} />{/snippet}

{#snippet actions()}<Actions active={store.settingsOpen && shown("actions")} {setting} {save} {note} />{/snippet}

{#snippet meetings()}
  {@const auto = setting("meeting_auto")}
  {#if auto}
    <div class="field-switch">
      <label for="set-meeting_auto"><b>Start meetings by themselves</b><span>By fixed rules: deciding uses no tokens. They only talk and propose.</span>{@render note(auto)}</label>
      <input type="checkbox" role="switch" id="set-meeting_auto" checked={!!auto.value} onchange={(e) => save(auto, e.currentTarget.checked, e.currentTarget)} />
    </div>
    {#each MEET_WHEN as [k, title, sub] (k)}{@const s = setting(k)}{#if s}
      <div class="field-switch">
        <label for="set-{k}"><b>{title}</b><span>{sub.replace("NN", String(setting("meeting_wait")?.value ?? 15))}</span>{#if k === "meeting_stuck" && setting("meeting_before")?.value && setting("meeting_auto_day")?.value === 1}<span>With one a day it never starts: that one is kept for big or important work.</span>{/if}{@render note(s)}</label>
        <input type="checkbox" role="switch" id="set-{k}" checked={!!s.value} disabled={!auto.value} onchange={(e) => save(s, e.currentTarget.checked, e.currentTarget)} />
      </div>
    {/if}{/each}
    {@render steps(MEET_STEPS)}
    {#if store.bots.filter((b) => b.talks).length < 2}<p class="fine">None can start now: it takes two Bots that can turn their tools off, as those on Claude Code.</p>{/if}
    <p class="fine" role="status">{rules ? rulesLine(rules) : rulesError ? "" : "Loading…"}</p>
    {#if rulesError}<p class="d-empty">Couldn't load how it stands: {rulesError}. <button type="button" class="link" onclick={loadRules}>Try again</button></p>{/if}
    <p class="fine">About 55K tokens each, never over 120K.</p>
  {/if}
{/snippet}

{#snippet backupSettings()}
  {@render steps(BACKUP)}
  {@const a = setting("backup_attachments")}
  {#if a}<div class="field-switch">
    <label for="set-bk-att"><b>Include attachments</b><span>Files sent to the Bots. Makes each copy bigger.</span>{@render note(a)}</label>
    <input type="checkbox" role="switch" id="set-bk-att" checked={!!a.value} onchange={(e) => save(a, e.currentTarget.checked, e.currentTarget)} />
  </div>{/if}
{/snippet}

{#snippet pushTypes()}
  {#each PUSH_TYPES as [k, title, sub] (k)}{@const s = setting(k)}{#if s}
    <div class="field-switch">
      <label for="set-{k}"><b>{title}</b><span>{sub}</span>{@render note(s)}</label>
      <input type="checkbox" role="switch" id="set-{k}" checked={!!s.value} onchange={(e) => save(s, e.currentTarget.checked, e.currentTarget)} />
    </div>
  {/if}{/each}
{/snippet}

{#snippet stops()}
  {@const h = setting("halted")}
  {#if h}<div class="field-switch">
    <label for="set-halted"><b>Stop everything</b><span>Nothing new starts until you turn it off. Routines stay paused afterwards.</span>{@render note(h)}</label>
    <input type="checkbox" role="switch" id="set-halted" checked={!!h.value} onchange={(e) => halt(h, e.currentTarget)} />
  </div>{/if}
  {@const r = setting("require_review")}
  {#if r}<div class="field-switch">
    <label for="set-require_review"><b>Require a review</b><span>Work a Bot gives another in a project folder or repository must name a second Bot that reviews it. The server refuses it otherwise.</span>{@render note(r)}</label>
    <input type="checkbox" role="switch" id="set-require_review" checked={!!r.value} onchange={(e) => save(r, e.currentTarget.checked, e.currentTarget)} />
  </div>{/if}
{/snippet}

{#snippet workers()}
  {@render steps(WORKERS)}
  <p class="fine">Nothing running is ever stopped: new tasks wait until there is room. One task can always run.</p>
{/snippet}

{#snippet compaction()}
  {@const s = setting("compact_tokens")}
  {#if s}<div class="field-step">
    <label for="set-compaction"><b>Compact long conversations at</b><span>Tokens in a conversation before the harness sums it up and goes on from the summary. Lower: each call re-reads less, but details can get lost. Empty: the harness decides. All Bots on Claude Code and Codex, from their next message.</span><span class="range">{s.min.toLocaleString("en")}–{s.max.toLocaleString("en")}{s.source === "db" ? " · saved here" : ""}</span>{@render note(s)}</label>
    {#if s.source === "db"}<button type="button" class="btn-ghost sm" aria-label="Clear: the harness decides" onclick={() => save(s, null)}>Clear</button>{/if}
    <input id="set-compaction" class="input compact-n" type="number" inputmode="numeric" min={s.min} max={s.max} step="1" placeholder="Automatic" value={shownValue(s)}
      onchange={(e) => { const el = e.currentTarget; save(s, el.value || el.validity.badInput ? el.valueAsNumber : null, el); }} />
  </div>{/if}
{/snippet}

{#snippet sessions()}
  {@render steps(SESSIONS)}
  <p class="fine">Shorter limits end the sign-ins already past them.</p>
{/snippet}

{#snippet steps(list: [string, string, string][])}
  {#each list as [key, label, help] (key)}
    {@const s = setting(key)}
    {#if s}
      <div class="field-step">
        <label for="w-{key}"><b>{label}</b><span>{help}</span><span class="range">{#if s.value === 0 && key.startsWith("max_workers")}{"Automatic · "}{/if}{s.min}–{s.max}{s.source !== "db" ? ` · ${SOURCE[s.source] ?? s.source}` : " · saved here"}</span>{@render note(s)}</label>
        {#if s.source === "db"}<button type="button" class="btn-ghost sm" onclick={() => save(s, null)} title="Back to {s.default}">Reset</button>{/if}
        <div class="stepper">
          <button type="button" aria-label="Fewer: {label}" disabled={s.value <= s.min} onclick={() => save(s, s.value - 1)}>−</button>
          <input id="w-{key}" type="number" inputmode="numeric" min={s.min} max={s.max} step="1" value={s.value} onchange={(e) => save(s, e.currentTarget.valueAsNumber, e.currentTarget)} />
          <button type="button" aria-label="More: {label}" disabled={s.value >= s.max} onclick={() => save(s, s.value + 1)}>+</button>
        </div>
      </div>
    {/if}
  {/each}
{/snippet}

{#snippet head(_name: string, sub: string)}
  {#if sub}<p class="set-sub">{sub}</p>{/if}
{/snippet}

{#snippet note(s: Setting)}
  {@const st = status[s.key]}
  <span class={st && !st.ok ? "field-err" : "saved"} role="status" aria-live="polite">{#if st}{#if st.ok && st.text === "Saved"}<Icon name="check" />{/if}{st.text}{/if}</span>
{/snippet}
