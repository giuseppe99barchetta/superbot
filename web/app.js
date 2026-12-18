// Thin client: all state lives on the server. Live updates come over /api/events.

// Bot avatars: robots with a head, a dark visor and an antenna. While a Bot works the antenna lights up in its color.
const DARK = "#141414";
const rect = (x, y, w, h, rx, f) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${f}"/>`;
const circ = (cx, cy, r, f) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${f}"/>`;
const HEADS = {
  round: (k) => circ(24, 28, 17, k),
  box: (k) => rect(7, 12, 34, 32, 11, k),
  wide: (k) => rect(4, 16, 40, 26, 13, k),
  tv: (k) => rect(8, 13, 32, 30, 7, k) + rect(4, 23, 5, 10, 2.5, k) + rect(39, 23, 5, 10, 2.5, k),
  dome: (k) => `<path d="M7 44V30a17 17 0 0 1 34 0v14z" fill="${k}"/>`,
};
const TOP = { round: 11, box: 12, wide: 16, tv: 12, dome: 13 }; // where the antenna meets the head
const EYES = {
  dots: '<circle cx="18" cy="29" r="3.2"/><circle cx="30" cy="29" r="3.2"/>',
  pill: '<rect x="15" y="25.5" width="5" height="7" rx="2.5"/><rect x="28" y="25.5" width="5" height="7" rx="2.5"/>',
  bar: '<rect x="14.5" y="27" width="19" height="4" rx="2"/>',
  happy: '<path d="M15 30.5q3-4 6 0M27 30.5q3-4 6 0" fill="none" stroke="#e9f2ff" stroke-width="2.6" stroke-linecap="round"/>',
  big: '<circle cx="18" cy="29" r="4.2"/><circle cx="30" cy="29" r="4.2"/>',
};
// Stored shape names stay the same, so existing Bots keep their look: each is a head and a pair of eyes.
// Order matters: the New Bot window shows them in this order.
const SHAPES = {
  waddle: ["round", "big"], drop: ["wide", "pill"], cloud: ["dome", "happy"], bean: ["tv", "dots"], onigiri: ["wide", "big"], peanut: ["tv", "pill"],
  pebble: ["round", "bar"], square: ["box", "pill"], jelly: ["dome", "dots"], gem: ["tv", "bar"], gear: ["box", "bar"], heart: ["round", "happy"],
};
// Shapes from before the robots, so existing Bots keep a similar look.
const OLD_SHAPES = { round: "waddle", star: "gear", flower: "gear", scallop: "gear", splat: "gear", blob: "pebble", egg: "drop", wide: "bean", triangle: "onigiri", pentagon: "gem", hexagon: "gem" };

// Light colors get a thin outline around the head and antenna, so they show on a light background.
const light = (c) => { const n = parseInt(c.slice(1), 16); return /^#[0-9a-f]{6}$/i.test(c) && (0.299 * (n >> 16) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) > 200; };

// ring: draw a selection outline around the head. The colors come from CSS, so they follow the theme.
function avatar(color, shape = "waddle", size = 48, ring = false) {
  const [h, e] = SHAPES[shape] ?? SHAPES[OLD_SHAPES[shape]] ?? SHAPES.waddle, top = TOP[h], head = HEADS[h];
  const scaled = (k, s, cls = "") => `<g class="${cls}" transform="translate(24 28) scale(${k}) translate(-24 -28)">${s}</g>`;
  const parts = `${rect(22.8, top - 7, 2.4, 8, 1.2, color)}<circle class="av-bulb" cx="24" cy="${top - 7}" r="3.6"/>${head(color)}`;
  const body = `<circle class="av-glow" cx="24" cy="${top - 7}" r="6.5"/>${light(color) ? `<g class="av-edge" stroke="currentColor" stroke-width="1.5">${parts}</g>` : parts}
    ${rect(11, 21, 26, 16, 8, DARK)}<g class="av-eyes" fill="#e9f2ff">${EYES[e]}</g>`;
  return `<svg class="avatar" viewBox="0 0 48 48" width="${size}" height="${size}" aria-hidden="true" style="--c:${color};stroke:none;width:${size}px;height:${size}px;overflow:visible">
    ${ring ? scaled(1.1, head("currentColor"), "av-ring") + scaled(1.02, head("currentColor"), "av-gap") + scaled(.86, body) : body}
  </svg>`;
}

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Small, safe Markdown: escape first, then add formatting.
function md(src) {
  const blocks = [];
  let s = esc(src).replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => `\u0000${blocks.push(code) - 1}\u0000`);
  const inline = (t) => t
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  // GFM table: a header row, a |---| row, then rows. Text before and after goes to the normal rules.
  const cells = (l) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  const isRow = (l) => /\|/.test(l), isSep = (l) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l) && /\|/.test(l);
  const table = (lines) => {
    const al = cells(lines[1]).map((c) => (c.startsWith(":") ? (c.endsWith(":") ? "center" : "left") : c.endsWith(":") ? "right" : ""));
    const cell = (tag) => (c, i) => `<${tag}${al[i] ? ` style="text-align:${al[i]}"` : ""}>${inline(c)}</${tag}>`;
    const row = (l, tag) => `<tr>${cells(l).slice(0, al.length).map(cell(tag)).join("")}</tr>`;
    return `<div class="table-wrap"><table><thead>${row(lines[0], "th")}</thead><tbody>${lines.slice(2).map((l) => row(l, "td")).join("")}</tbody></table></div>`;
  };
  const block = (para) => {
    const lines = para.split("\n");
    const at = lines.findIndex((l, i) => isRow(l) && lines[i + 1] !== undefined && isSep(lines[i + 1]) && cells(l).length === cells(lines[i + 1]).length);
    if (at >= 0) {
      let end = at + 2;
      while (end < lines.length && isRow(lines[end])) end++;
      return [lines.slice(0, at), null, lines.slice(end)].map((p, i) => i === 1 ? table(lines.slice(at, end)) : p.length ? block(p.join("\n")) : "").join("");
    }
    if (/^\u0000\d+\u0000$/.test(para.trim())) return para.trim();
    if (lines.every((l) => /^\s*[-*] /.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*] /, ""))}</li>`).join("")}</ul>`;
    if (lines.every((l) => /^\s*\d+[.)] /.test(l))) return `<ol>${lines.map((l) => `<li>${inline(l.replace(/^\s*\d+[.)] /, ""))}</li>`).join("")}</ol>`;
    const h = para.match(/^#{1,4} (.*)$/);
    if (h && lines.length === 1) return `<p><strong>${inline(h[1])}</strong></p>`;
    return `<p>${lines.map(inline).join("<br>")}</p>`;
  };
  return s.split(/\n{2,}/).map(block).join("").replace(/\u0000(\d+)\u0000/g, (_, i) => `<pre><code>${blocks[i]}</code></pre>`);
}

// Writes only what changed, so the focus and clicks around it survive. A focus inside returns to the same control.
const written = new WeakMap();
function write(el, html) {
  if (written.get(el) === html) return;
  written.set(el, html);
  const controls = () => [...el.querySelectorAll("button, input, select, summary")];
  const at = controls().indexOf(document.activeElement);
  el.innerHTML = html;
  if (at >= 0) controls()[at]?.focus({ preventScroll: true });
}

// Gives a list these children. Those already in place aren't touched.
function place(list, rows) {
  for (const el of [...list.children]) if (!rows.includes(el)) el.remove();
  rows.forEach((el, i) => { if (list.children[i] !== el) list.insertBefore(el, list.children[i] ?? null); });
}

// Messages that stay until closed, in one region (MWG persistent-toast-notifications). ariaNotify where it exists, else the region is live.
function toast(text) {
  const box = $("toasts"), t = document.createElement("div");
  t.className = "toast";
  t.innerHTML = '<span></span><button type="button" class="toast-x" aria-label="Close message"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
  t.firstChild.textContent = text;
  t.lastChild.onclick = () => { t.remove(); if (!box.children.length) box.hidePopover(); };
  box.append(t);
  if (!box.matches(":popover-open")) box.showPopover();
  box.ariaNotify?.(text);
}
if (!$("toasts").ariaNotify) $("toasts").setAttribute("aria-live", "polite"); // in place before the first message

async function api(method, path, body, signal) {
  const res = await fetch(path, {
    method, signal,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
// For `read`: updates wait for it, so it can't take forever.
const get = (path) => api("GET", path, undefined, AbortSignal.timeout(15000));

// State
let me = { name: "" };
let harnesses = [];
let defaultHarness = "claude";
let bots = [];
let paused = {}; // harness -> until when it takes no tasks, in ms
const messages = {}; // botId -> array, loaded on first open
const drafts = {}; // botId -> streaming text
let activeId = localStorage.getItem("activeBot");
let filter = "";
let showHidden = false;

const bot = (id) => bots.find((b) => b.id === id);
const primary = () => bots.find((b) => b.primary);

function upsertBot(b) {
  const i = bots.findIndex((x) => x.id === b.id);
  if (i >= 0) bots[i] = { ...bots[i], ...b }; else bots.push(b);
}

// What a Bot is doing, in a few words. Its tasks run next to its conversation, and `active` counts both.
const activity = (b) => b.working ? `${b.status || "Working"}…` : b.active > 1 ? `${b.active} active…` : b.active ? "Working on a task…" : "";
// One signal per Bot, top right of its avatar, with a ring in the same color. A question waiting for an answer comes first;
// an error shows only once the Bot stopped. Only the newest message counts, seen in its chat or live since the page loaded.
// shortcut: Bots whose chat isn't loaded show "waiting"/"error" only from live messages; a server field would cover them all.
const last = {}; // botId -> newest message seen live
const newest = (b) => messages[b.id]?.at(-1) ?? last[b.id];
function state(b) {
  const m = newest(b);
  if (m?.role === "bot" && m.question && m.question.picked == null) return "wait";
  if (b.working || b.active > 0) return "work";
  return m?.role === "bot" && m.error ? "err" : "";
}
const SIGN = { wait: "!", err: "×" };
// Working: the antenna glows and the eyes look around (CSS only); still with motion off. With two runs or more, the dot holds the number.
function face(b, size, tag = "span", inner = "") {
  const s = state(b), n = s === "work" && b.active > 1 ? b.active : 0;
  const dot = s ? `<span class="busy-ring" aria-hidden="true"></span><span class="dot${n ? " count" : ""}" aria-hidden="true">${n || SIGN[s] || ""}</span>` : "";
  return `<${tag} class="avatar-wrap"${s ? ` data-state="${s}"` : ""}${s === "work" ? " data-busy" : ""} style="--s:${size}px">${avatar(b.color, b.shape, size)}${dot}${inner}</${tag}>`;
}
// The line under a Bot's name: what it does, or that it waits for an answer, or its last words.
const note = (b, last = true) => state(b) === "wait" ? '<em class="ask">Waiting for you</em>' : activity(b) ? `<em>${esc(activity(b))}</em>` : last ? esc(b.preview || "") : "";
const STATE_TEXT = { wait: "waiting for your answer", err: "stopped with an error" };
const countText = (b) => (b.active > 1 ? `<span class="sr-only">${b.active} active runs</span>` : "") + (STATE_TEXT[state(b)] ? `<span class="sr-only">${STATE_TEXT[state(b)]}</span>` : "");

// On a phone the list and the chat take turns, and the panel or the screen covers the chat. Each step in is a history
// entry, so the system's Back does what the buttons do. Wide windows show everything and add no entries.
const phone = matchMedia("(max-width: 720px)");
const depth = () => history.state?.depth ?? 0; // 0 the list, 1 a chat, 2 the panel or the screen over it
const chatVisible = () => !phone.matches || (depth() === 1 && $("app").dataset.view === "chat");
const isRead = (b) => !b.unread || (b.id === activeId && chatVisible());

function goTo(level, panel) {
  if (level) $("app").dataset.view = "chat";
  if (phone.matches) history[depth() < level ? "pushState" : "replaceState"]({ depth: level, panel }, "");
}

/** Phone: shows what the history entry says. */
function followHistory() {
  const { depth: level = 0, panel } = history.state ?? {};
  const was = $("app").dataset.view;
  const view = $("app").dataset.view = level ? "chat" : "list";
  if (panel !== "details" && details.open) hideDetails();
  if (panel !== "screen" && !$("screen").hidden) hideScreen();
  if (panel === "details" && !details.open) showDetails();
  if (panel === "screen" && $("screen").hidden) showScreen();
  markRead();
  render(was === view);
  return was !== view;
}
window.addEventListener("popstate", () => {
  if (!phone.matches || !followHistory()) return;
  if (depth()) $("back-btn").focus();
  else (activeId === primary()?.id ? $("primary-bot") : botRows[activeId])?.focus();
});
phone.addEventListener("change", () => {
  if (!phone.matches) return depth() && history.go(-depth()); // or Back would first walk through views that aren't there
  const panel = details.open ? "details" : $("screen").hidden ? null : "screen";
  if (panel || $("app").dataset.view === "chat") goTo(1);
  if (panel) goTo(2, panel);
  render(true);
});

// Preferences, kept in this browser: theme (Auto follows the system) and the Bots' animations.
const scheme = document.querySelector('meta[name="color-scheme"]');
function applyPrefs() {
  applyScheme(localStorage.getItem("color-scheme") ?? "light dark"); // index.html
  const still = localStorage.getItem("motion") === "off";
  document.documentElement.toggleAttribute("data-motion-off", still);
  for (const r of document.querySelectorAll('#prefs [name="theme"]')) r.checked = r.value === scheme.content;
  $("motion").checked = !still;
}
$("prefs").addEventListener("change", (e) => {
  if (e.target.name === "theme") e.target.value === "light dark" ? localStorage.removeItem("color-scheme") : localStorage.setItem("color-scheme", e.target.value);
  if (e.target.id === "motion") e.target.checked ? localStorage.removeItem("motion") : localStorage.setItem("motion", "off");
  applyPrefs();
});
window.addEventListener("storage", applyPrefs); // another tab changed them
applyPrefs();

// Sidebar
const botRows = {}; // botId -> its button, which stays the same
function botRow(b) {
  const row = botRows[b.id] ??= document.createElement("button");
  row.className = `bot-row ${b.id === activeId ? "active" : ""}`;
  row.dataset.id = b.id;
  write(row, `${face(b, 44)}
      <div class="meta"><div class="name">${esc(b.name)}</div>${countText(b)}
        <div class="preview">${note(b)}</div></div>
      ${!isRead(b) ? '<span class="unread"></span>' : ""}`);
  return row;
}

function renderSidebar() {
  const p = primary();
  write($("primary-bot"), p ? `${face(p, 48, "div", !isRead(p) ? '<span class="unread"></span>' : "")}
    <span>${esc(p.name)}</span>${countText(p)}${note(p, false)}` : "");
  $("primary-bot").classList.toggle("active", p?.id === activeId);

  const q = filter.toLowerCase();
  const list = bots.filter((b) => !b.primary && b.hidden === showHidden)
    .filter((b) => !q || b.name.toLowerCase().includes(q) || (b.preview || "").toLowerCase().includes(q));
  place($("bot-list"), list.map(botRow));
  $("no-bots").hidden = !showHidden || list.length > 0;

  const hidden = bots.filter((b) => b.hidden).length;
  $("hidden-label").textContent = showHidden ? "Back to Bots" : "Hidden Bots";
  $("hidden-count").textContent = showHidden ? "" : hidden;
  $("hidden-btn").hidden = !showHidden && !hidden; // nothing to show
  $("me-name").textContent = me.name;
  tab();
  $("me-avatar").textContent = (me.name || "?")[0].toUpperCase();
}

// The tab shows what needs you: Bots with something unread or waiting for an answer.
const FAVICON = (dot) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#3b82f6"/><rect x="7" y="11" width="18" height="12" rx="5" fill="#141414"/><circle cx="12.5" cy="17" r="2" fill="#e9f2ff"/><circle cx="19.5" cy="17" r="2" fill="#e9f2ff"/>${dot ? '<circle cx="25" cy="7" r="7" fill="#e5484d" stroke="#fff" stroke-width="2"/>' : ""}</svg>`)}`;
let tabKey = "";
function tab() {
  const n = bots.filter((b) => !isRead(b) || state(b) === "wait").length;
  if (String(n) === tabKey) return;
  tabKey = String(n);
  document.title = n ? `(${n}) SuperBot` : "SuperBot";
  $("favicon").href = FAVICON(n);
}

// Chat
const ACTIONS = `<div class="actions">
  <button title="Copy" aria-label="Copy" data-act="copy"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg></button>
</div>`;

function when(ts) {
  const d = new Date(ts);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(d); day.setHours(0, 0, 0, 0);
  const diff = (today - day) / 86400000;
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

function renderMessage(m, prev) {
  let out = !prev || m.at - prev.at > 30 * 60000 ? `<div class="timestamp">${when(m.at)}</div>` : "";
  if (m.role === "routine") return out + `<div class="timestamp routine">Routine · ${esc(m.text)}</div>`;
  if (m.role === "peer" || m.role === "reply") {
    const who = bot(m.fromBot)?.name || "another Bot";
    const label = m.role === "peer" ? `From ${esc(who)}` : `Reply from ${esc(who)}`;
    return out + `<div class="msg-row peer"><div class="bubble"><div class="from">${label}</div>${md(m.text)}</div></div>`;
  }
  if (m.role === "user") return out + `<div class="msg-row user"><div class="bubble">${esc(m.text).replace(/\n/g, "<br>")}</div></div>`;
  if (m.text) {
    out += `<div class="msg-row bot" data-id="${m.id}"><div class="bubble ${m.error ? "error" : ""}">${md(m.text)}</div>${ACTIONS}</div>`;
  }
  if (m.question) {
    const q = m.question;
    const done = q.picked != null; // answered or expired: nothing left to press, so out of the Tab order too
    out += `<div class="msg-row bot"><div class="bubble question ${done ? "answered" : ""} ${q.expired ? "expired" : ""}" data-id="${m.id}">
      <h4>${esc(q.title)}</h4>
      ${q.handoff && !done ? `<button class="open-screen">Open screen</button>` : ""}
      ${q.options.map((o, k) => `<button class="option ${q.picked === k ? "picked" : ""}" data-k="${k}" ${done ? "disabled" : ""}>
        <span class="key">${"ABCDEF"[k]}</span>${esc(o)}</button>`).join("")}
    </div></div>`;
  }
  return out;
}

// A chat with no messages invites the first one; the examples fill the message field.
const EXAMPLES = ["Tell me what you can do", "Your job: ", "Set up a routine to "];
const empty = (b) => `<div class="empty-chat">${face(b, 104)}<h2>What should ${esc(b.name)} do?</h2>
  <div class="examples">${EXAMPLES.map((t) => `<button type="button" data-prefill="${esc(t)}">${esc(t.trim().replace(/:$/, "…"))}</button>`).join("")}</div></div>`;

function renderChat(keepScroll) {
  const b = bot(activeId);
  if (!b) return write($("history"), "");
  const el = $("messages");
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  write($("bot-pill"), `${face(b, 40)}<span class="name">${esc(b.name)}</span><span class="harness">${esc(b.harness)}</span>${b.active ? `<span class="active-runs">${b.active} active</span>` : ""}`);
  $("input").placeholder = `Message ${b.name}`;
  const list = messages[b.id];
  write($("history"), list?.length ? list.map((m, i) => renderMessage(m, list[i - 1])).join("") : list ? empty(b) : '<div class="timestamp">Loading…</div>');
  const draft = b.working && drafts[b.id];
  $("draft").hidden = !draft;
  write($("draft-text"), draft ? md(draft) : "");
  $("typing").hidden = !b.working;
  $("typing-status").textContent = b.status || "Working";
  if (!keepScroll || atBottom) scrollToBottom(); else updateScrollBtn();
}

function scrollToBottom() {
  const el = $("messages");
  el.scrollTop = el.scrollHeight;
  updateScrollBtn();
}

function updateScrollBtn() {
  const el = $("messages");
  $("scroll-down").classList.toggle("show", el.scrollHeight - el.scrollTop - el.clientHeight > 80);
}

async function open(id) {
  if (!bot(id)) id = primary()?.id;
  if (!id) return;
  activeId = id;
  localStorage.setItem("activeBot", id);
  const loaded = messages[id] || read(async () => { messages[id] ??= await get(`/api/bots/${id}/messages`); }).catch(loadLater);
  if (details.open && details.bot !== id) showDetails(); // the new Bot's
  render();
  await loaded;
  markRead();
  render();
  if (!$("screen").hidden) loadScreen();
}

function markRead() {
  const b = bot(activeId);
  if (b?.unread && document.hasFocus() && chatVisible()) {
    b.unread = false;
    api("POST", `/api/bots/${b.id}/read`).catch(() => {});
  }
}

// True when the server took it. A failure is shown and nothing is lost: the caller keeps the text.
async function sendText(text, answer) {
  const b = bot(activeId);
  if (!b || !text) return false;
  try {
    await api("POST", `/api/bots/${b.id}/messages`, { text, answer });
    return true;
  } catch (err) {
    if (answer) toast(`Couldn't send: ${err.message}`);
    else { $("send-error").textContent = `Couldn't send: ${err.message}. Your message is still here.`; $("send-error").hidden = false; }
    return false;
  }
}

function render(keepScroll) {
  renderSidebar();
  renderChat(keepScroll);
  renderModelBar();
  renderDetails();
}

// Model and effort picker above the input. Saved on the Bot, so each Bot keeps its own.
const modelLists = {}; // harness -> Promise<[{id, label, efforts}]>
let modelBarKey = "";
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

async function renderModelBar() {
  const first = bot(activeId);
  if (!first) return;
  modelLists[first.harness] ??= api("GET", `/api/harnesses/${first.harness}/models`).catch(() => []);
  const list = await modelLists[first.harness];
  const b = bot(activeId); // re-read: the Bot may have changed while loading
  if (!b || b.id !== first.id || b.harness !== first.harness) return;
  const key = [b.id, b.harness, b.model, b.effort, list.length].join("|");
  if (key === modelBarKey) return;
  modelBarKey = key;

  const all = [...new Set(list.flatMap((m) => m.efforts))];
  const models = [{ id: "", label: "Default model", efforts: all }, ...list];
  // A Bot saved with an alias (e.g. "opus") shows as its exact model.
  const isCurrent = (m) => m.id === (b.model || "") || (b.model && m.aliases?.includes(b.model));
  if (b.model && !list.some(isCurrent)) models.push({ id: b.model, label: b.model, efforts: all });
  const current = models.find(isCurrent);
  $("model-select").innerHTML = models.map((m) =>
    `<option value="${esc(m.id)}" ${m === current ? "selected" : ""}>${esc(m.label)}</option>`).join("");
  $("effort-select").innerHTML = ["", ...current.efforts].map((e) =>
    `<option value="${esc(e)}" ${e === (b.effort || "") ? "selected" : ""}>${e ? cap(e) : "Default effort"}</option>`).join("");
  $("effort-select").hidden = !current.efforts.length;
  $("model-bar").hidden = false;
}

$("model-select").addEventListener("change", async (e) => {
  const b = bot(activeId);
  const list = await modelLists[b.harness];
  const m = list.find((x) => x.id === e.target.value);
  // Keep the effort only if the new model supports it.
  const effort = m && b.effort && !m.efforts.includes(b.effort) ? null : b.effort;
  patchBot({ model: e.target.value || null, effort });
});
$("effort-select").addEventListener("change", (e) => patchBot({ effort: e.target.value || null }));

// Live screen: the Bot's own desktop, streamed by voxl. View only until you take over.
let screenTimer = null;
function setTakeover(on) {
  $("screen-shield").hidden = on;
  $("screen-take").classList.toggle("on", on);
  $("screen-take").textContent = on ? "Give back" : "Take over";
}
async function loadScreen() {
  const id = activeId;
  $("screen-title").textContent = `${bot(id)?.name || "Bot"}'s screen`;
  const frame = $("screen-frame");
  try {
    const { url } = await api("GET", `/api/bots/${id}/screen`); // also keeps it running while you watch
    if (id !== activeId || $("screen").hidden) return;
    if (frame.dataset.url !== url) { frame.dataset.url = url; frame.src = url; setTakeover(false); }
    $("screen-msg").hidden = true;
  } catch (err) {
    frame.removeAttribute("src"); delete frame.dataset.url;
    $("screen-msg").textContent = err.message;
    $("screen-msg").hidden = false;
  }
}
function showScreen() {
  if (details.open) hideDetails(); // one right-hand panel at a time
  $("screen").hidden = false;
  loadScreen();
  clearInterval(screenTimer);
  screenTimer = setInterval(loadScreen, 60000);
}
function hideScreen() {
  const inside = $("screen").contains(document.activeElement);
  $("screen").hidden = true;
  clearInterval(screenTimer);
  $("screen-frame").removeAttribute("src");
  delete $("screen-frame").dataset.url;
  if (inside) $("screen-btn").focus();
}
function openScreen() { showScreen(); goTo(2, "screen"); if (phone.matches) $("screen-close").focus(); }
// On a phone, Back closes what covers the chat.
const closeOr = (hide) => (phone.matches && depth() === 2 ? history.back() : hide());
const closeScreen = () => closeOr(hideScreen);
$("screen-btn").addEventListener("click", () => ($("screen").hidden ? openScreen() : closeScreen()));
$("screen-close").addEventListener("click", closeScreen);
$("screen-take").addEventListener("click", () => {
  const on = !$("screen-shield").hidden;
  setTakeover(on);
  if (on) $("screen-frame").focus();
});

// Live updates. A read and the updates that cross it can arrive in any order, so reads go one at a time, and
// the updates that come meanwhile wait and go on top. Every change sends an update: what was read ends up current.
// The answer to a write is never stored: it can come after newer updates. Only updates and `read` change the state.
let reads = Promise.resolve();
let reading = 0;
const waiting = [];

function read(fetchAndStore) {
  reading++;
  const done = reads.then(fetchAndStore).finally(() => {
    if (--reading) return;
    waiting.splice(0).forEach(apply);
    render(true);
  });
  reads = done.catch(() => {});
  return done;
}

function apply(e) {
  if (e.type === "message") {
    const list = messages[e.message.botId];
    const i = list ? list.findIndex((m) => m.id === e.message.id) : -1;
    if (i >= 0) list[i] = e.message; // an answered or expired card
    else if (list) list.push(e.message), list.sort((a, b) => a.id - b.id);
    if (e.message.role === "bot") delete drafts[e.message.botId];
    if (!(last[e.message.botId]?.id > e.message.id)) last[e.message.botId] = e.message;
    if (e.bot) upsertBot(e.bot);
    if (e.message.botId === activeId) markRead();
  } else if (e.type === "bot") {
    upsertBot(e.bot);
  } else if (e.type === "botDeleted") {
    bots = bots.filter((b) => b.id !== e.botId);
    delete messages[e.botId];
    if (activeId === e.botId) open(primary()?.id);
  } else if (e.type === "draft") {
    drafts[e.botId] = e.text;
  } else if (e.type === "status") {
    const b = bot(e.botId);
    if (b) Object.assign(b, { working: e.working, status: e.status, active: e.active ?? b.active });
    if (!e.working) delete drafts[e.botId];
    if ("active" in e) delete stops[`chat-${e.botId}`]; // that run is over: this is the next one, or none
  } else if (e.type === "harness_paused") {
    if (e.until) paused[e.harness] = e.until;
    else delete paused[e.harness];
  } else if (e.type === "task") {
    if (e.bot === details.bot || allTasks()) refresh(fetchTasks);
  } else if (e.type === "routine") {
    if (e.botId !== details.bot) return;
    const known = details.routines?.find((r) => r.id === e.id);
    if (known) {
      known.enabled = e.enabled;
      setRoutines(details.routines.filter((r) => r.enabled !== null)); // null: deleted
    }
    refresh(fetchRoutines);
  }
}

// Updates about tasks and routines don't carry the details: one new read gets them for all that came together.
const refreshes = new Set(); // not started yet
function refresh(fetchAndStore) {
  if (refreshes.has(fetchAndStore)) return;
  refreshes.add(fetchAndStore);
  read(() => { refreshes.delete(fetchAndStore); return fetchAndStore(); }).catch(loadLater);
}

function connect() {
  const es = new EventSource("/api/events");
  es.onopen = () => { $("conn").hidden = true; load(); }; // also after a reconnect, in case updates were missed
  es.onmessage = (ev) => {
    const e = JSON.parse(ev.data);
    if (e.type === "resync") return void load();
    if (reading) return void waiting.push(e);
    apply(e);
    render(true);
  };
  // The browser reconnects on its own, but not after an error page, e.g. from a proxy while the server restarts.
  es.onerror = () => {
    $("conn").hidden = false;
    if (!bots.length) unreachable();
    if (es.readyState === EventSource.CLOSED) setTimeout(connect, 2000);
  };
}

const unreachable = (why = "trying again…") => write($("history"), `<div class="timestamp">Can't reach the server: ${esc(why)}</div>`);

let loading = null; // the load that hasn't started yet: one is enough
let loadRetry;
let stale = false; // a read failed: what shows may be old until the next load
const loadLater = () => { stale = true; renderDetails(); clearTimeout(loadRetry); loadRetry = setTimeout(load, 2000); };
let toOpen = null; // a new Bot, opened as soon as it's known
async function load() {
  clearTimeout(loadRetry);
  waiting.length = 0; // older than what comes now
  const first = !bots.length;
  try {
    await (loading ??= read(async () => {
      loading = null;
      const state = await get("/api/state");
      const ids = state.bots.map((b) => b.id).filter((id) => messages[id] || id === activeId);
      if (details.open && state.bots.some((b) => b.id === details.bot)) { await fetchTasks(); await fetchRoutines(); }
      const lists = await Promise.all(ids.map((id) => get(`/api/bots/${id}/messages`)));
      ({ me, harnesses, defaultHarness, bots, paused } = state);
      ids.forEach((id, i) => { messages[id] = lists[i]; delete stops[`chat-${id}`]; });
      for (const b of bots) drafts[b.id] = b.draft;
      stale = false;
    }));
  } catch (err) {
    if (first) unreachable(err.message);
    return loadLater();
  }
  if (first) {
    activeId = bot(activeId)?.id ?? primary()?.id;
    if (phone.matches) followHistory(); // a reload keeps its entry
    else if (depth()) history.go(-depth());
  }
  if (toOpen) openChat(toOpen);
  else if (first || !bot(activeId)) await open(activeId);
  else markRead();
}

// Events
$("bot-list").addEventListener("click", (e) => {
  const row = e.target.closest(".bot-row");
  if (row) openChat(row.dataset.id);
});
$("primary-bot").addEventListener("click", () => openChat(primary()?.id));
$("back-btn").addEventListener("click", () => history.back());

function openChat(id) {
  toOpen = null;
  goTo(1);
  open(id);
  if (phone.matches) $("back-btn").focus();
}

$("messages").addEventListener("click", (e) => {
  if (e.target.closest("#stop")) return void api("POST", `/api/bots/${activeId}/stop`).catch(() => {});
  const copy = e.target.closest('[data-act="copy"]');
  if (copy) {
    const m = messages[activeId]?.find((x) => x.id === +copy.closest(".msg-row").dataset.id);
    if (m) navigator.clipboard.writeText(m.text);
    return;
  }
  if (e.target.closest(".open-screen")) return void openScreen();
  const ask = e.target.closest("[data-prefill]");
  if (ask) return prefill(ask.dataset.prefill);
  const opt = e.target.closest(".option");
  if (!opt) return;
  const card = opt.closest(".question");
  const m = messages[activeId]?.find((x) => x.id === +card.dataset.id);
  if (!m || m.question.picked != null) return;
  m.question.picked = +opt.dataset.k;
  render(true);
  sendText(m.question.options[m.question.picked], { messageId: m.id, option: m.question.picked }).then((sent) => {
    if (!sent && m.question.picked === +opt.dataset.k) { m.question.picked = null; render(true); } // not sent: the card stays open
  });
});

// The text goes only after the server took it; meanwhile the field is read-only, so a second Enter can't send it twice.
$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("input"), text = input.value.trim();
  if (!text || input.readOnly) return;
  input.readOnly = true;
  $("send-error").hidden = true;
  const sent = await sendText(text);
  input.readOnly = false;
  if (sent) { input.value = ""; fit(); }
  input.focus();
});
function prefill(text) {
  $("input").value = text;
  fit();
  $("input").focus();
}
// Enter sends, Shift+Enter adds a line. Not while an IME is composing (keyCode 229 covers Safari). MWG ime-safe-enter-submit.
$("input").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault();
  if (!e.isComposing && e.keyCode !== 229) $("composer").requestSubmit();
});
// Without field-sizing the height follows the text by hand (up to the CSS maximum).
function fit() {
  if (CSS.supports("field-sizing", "content")) return;
  const i = $("input");
  i.style.height = "auto";
  i.style.height = `${i.scrollHeight}px`;
}
$("input").addEventListener("input", () => { $("send-error").hidden = true; fit(); });
// The Dock's height moves what sits above it.
new ResizeObserver(() => document.documentElement.style.setProperty("--dock-h", `${$("dock").offsetHeight}px`)).observe($("dock"));

// New Bot window
const COLORS = ["#f5f5f5", "#9a6b3f", "#e5484d", "#e8702e", "#e9a23b", "#4cc06a", "#4fb5a5", "#3b82f6", "#8b5cf6", "#e64a9c", "#7a7a7a"];
const COLOR_NAMES = ["White", "Brown", "Red", "Orange", "Amber", "Green", "Teal", "Blue", "Violet", "Pink", "Gray"];
const HARNESS_NAMES = { claude: "Claude Code", codex: "Codex", pi: "Pi" };
const nb = { color: COLORS[0], shape: "waddle", harness: "claude" };
const pickOne = (a) => a[Math.floor(Math.random() * a.length)];

function renderNewBot() {
  $("nb-preview").innerHTML = avatar(nb.color, nb.shape, 150);
  write($("nb-shapes"), Object.keys(SHAPES).map((s) =>
    `<button type="button" class="nb-shape" data-shape="${s}" title="${s}" aria-label="${cap(s)}" aria-pressed="${s === nb.shape}">${avatar(nb.color, s, 60, s === nb.shape)}</button>`).join("")); // write keeps the focus on the picked one
  write($("nb-colors"), COLORS.map((c, i) =>
    `<button type="button" class="nb-color ${c === nb.color ? "on" : ""}" data-color="${c}" style="background:${c}" title="${COLOR_NAMES[i]}" aria-label="${COLOR_NAMES[i]}" aria-pressed="${c === nb.color}"></button>`).join(""));
  const list = harnesses.length ? harnesses : Object.keys(HARNESS_NAMES);
  $("nb-harness").innerHTML = list.map((h) =>
    `<option value="${h}" ${h === nb.harness ? "selected" : ""}>${HARNESS_NAMES[h] || h}</option>`).join("");
  $("nb-create").disabled = !$("nb-name").value.trim();
}

function openNewBot() {
  Object.assign(nb, { color: pickOne(COLORS), shape: pickOne(Object.keys(SHAPES)), harness: defaultHarness });
  $("nb-name").value = "";
  $("nb-error").hidden = true;
  renderNewBot();
  $("nb").showModal(); // focus goes to the name (autofocus), Esc closes, and the focus returns to "+"
}
const closeNewBot = () => $("nb").close();

$("new-btn").addEventListener("click", openNewBot);
$("nb-close").addEventListener("click", closeNewBot);
$("nb-cancel").addEventListener("click", closeNewBot);
// A click outside closes it: closedby="any", and by hand where that isn't supported (Safari). The form fills the dialog.
if (!("closedBy" in HTMLDialogElement.prototype)) $("nb").addEventListener("click", (e) => { if (e.target === $("nb")) closeNewBot(); });
$("nb-name").addEventListener("input", () => { $("nb-create").disabled = !$("nb-name").value.trim(); });
$("nb-form").addEventListener("click", (e) => {
  const t = e.target.closest("[data-shape], [data-color]");
  if (!t) return;
  if (t.dataset.shape) nb.shape = t.dataset.shape;
  if (t.dataset.color) nb.color = t.dataset.color;
  renderNewBot();
});
$("nb-harness").addEventListener("change", (e) => { nb.harness = e.target.value; });
$("nb-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("nb-name").value.trim();
  if (!name) return;
  $("nb-create").disabled = true;
  try {
    const { id } = await api("POST", "/api/bots", { name, color: nb.color, shape: nb.shape, harness: nb.harness });
    closeNewBot();
    if (bot(id)) return openChat(id);
    toOpen = id; // its update isn't here yet
    load();
  } catch (err) {
    $("nb-error").textContent = err.message;
    $("nb-error").hidden = false;
    $("nb-create").disabled = false;
  }
});

// Bot details: a right-hand panel, opened by clicking the name at the top of the chat.
const TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>';
const details = { open: false, tab: "activity", bot: null, routines: null, all: false }; // routines: null = not loaded. all: every Bot's tasks
// Only the primary Bot's panel can show every Bot's tasks.
const allTasks = () => details.all && !!bot(details.bot)?.primary;
let tasks = null; // id -> task, of the Bot in the panel. null = not loaded
let tasksFailed = false;
let routinesFailed = false;
// Routines being switched: id -> { to, answered }. Until an update or a new read confirms it, nobody knows if one is on.
const switching = {};

function showDetails() {
  const id = activeId;
  Object.assign(details, { open: true, bot: id, routines: null, usage: null });
  if (!$("screen").hidden) hideScreen(); // one right-hand panel at a time
  tasks = null;
  loadTasks();
  loadRoutines();
  loadUsage();
}
// Today's tokens, read when the panel opens. Nothing on a failed read: it is only a hint.
async function loadUsage() {
  const id = details.bot;
  const rows = await get(`/api/usage?since=${new Date().setHours(0, 0, 0, 0)}&bot=${encodeURIComponent(id)}`).catch(() => null);
  if (!rows || details.bot !== id) return;
  details.usage = rows.reduce((s, u) => ({ tokens: s.tokens + u.input + u.output, runs: s.runs + u.runs }), { tokens: 0, runs: 0 });
  renderDetails();
}
function hideDetails() {
  const inside = $("details").contains(document.activeElement);
  Object.assign(details, { open: false, bot: null });
  renderDetails();
  if (inside) $("bot-pill").focus();
}
const closeDetails = () => closeOr(hideDetails);

function setRoutines(list, confirmed = []) {
  details.routines = list;
  for (const r of list) if (switching[r.id]?.to === r.enabled) delete switching[r.id];
  for (const id of confirmed) delete switching[id];
  if (!Object.values(switching).some((s) => s.answered)) routinesFailed = false;
}
async function fetchRoutines() {
  const id = details.bot;
  if (!id) return; // closed while this waited its turn
  const answered = Object.keys(switching).filter((r) => switching[r].answered); // this read comes after them
  const list = await get(`/api/bots/${id}/routines`);
  if (details.bot === id) setRoutines(list, answered);
}
async function loadRoutines() {
  routinesFailed = false;
  renderDetails();
  try { await read(fetchRoutines); }
  catch { routinesFailed = !details.routines || Object.values(switching).some((s) => s.answered); }
  renderDetails();
}
async function switchRoutine(id) {
  if (switching[id]) return;
  const to = !details.routines.find((r) => r.id === id).enabled;
  switching[id] = { to };
  renderDetails();
  try { await api("PATCH", `/api/routines/${id}`, { enabled: to }); } catch (err) { toast(err.message); }
  if (!switching[id]) return; // an update confirmed it
  switching[id].answered = true;
  if (details.open) loadRoutines(); // never repeats the write
}
async function fetchTasks() {
  const id = details.bot;
  if (!id) return; // closed while this waited its turn
  const all = allTasks();
  const list = await get(all ? "/api/tasks?all=1" : `/api/tasks?bot=${id}`);
  if (details.bot !== id || allTasks() !== all) return; // another read follows
  tasks = Object.fromEntries(list.map((t) => [t.id, t]));
  tasksFailed = false;
}
async function loadTasks() {
  tasksFailed = false;
  renderDetails();
  try { await read(fetchTasks); } catch { tasksFailed = !tasks; }
  renderDetails();
}

// The panel stays in place: updates only change the parts that differ.
let ticking = null;
function renderDetails() {
  const b = bot(details.bot);
  const open = details.open && !!b;
  $("details").hidden = !open;
  $("bot-pill").setAttribute("aria-expanded", open);
  const live = open && details.tab === "activity" && (b.active > 0 || Object.values(tasks ?? {}).some((t) => !t.finishedAt));
  if (!live) ticking = clearInterval(ticking);
  else ticking ??= setInterval(renderDetails, 1000); // durations
  if (!open) return;

  if (document.activeElement?.id !== "d-name") write($("d-hero"), `${face(b, 120)}
      <input class="d-name" id="d-name" value="${esc(b.name)}" maxlength="60" title="Rename" aria-label="Bot name" spellcheck="false" />`);
  for (const t of $("d-tabs").children) t.classList.toggle("on", t.dataset.tab === details.tab);
  write($("d-stale"), stale ? "Couldn't refresh. Trying again…" : "");
  const u = details.usage;
  write($("d-usage"), u ? `Today: ${tokens(u.tokens)} tokens, ${u.runs} ${u.runs === 1 ? "run" : "runs"}` : "");
  $("d-activity").hidden = details.tab !== "activity";
  $("d-settings").hidden = details.tab !== "settings";
  $("d-scope").hidden = !b.primary;
  for (const s of $("d-scope").children) s.setAttribute("aria-pressed", (s.dataset.scope === "all") === allTasks());
  if (details.tab === "activity") renderTasks(b);

  const toggle = (on, attrs) => `<button type="button" class="switch ${on ? "on" : ""}" role="switch" aria-checked="${!!on}" ${attrs}><span></span></button>`;
  const routine = (r) => switching[r.id]
    ? `<button type="button" class="switch unknown" data-routine="${r.id}" title="Checking…" aria-label="${esc(r.name)}: checking…" aria-disabled="true"><span></span></button>`
    : toggle(r.enabled, `data-routine="${r.id}" title="${r.enabled ? "Pause" : "Resume"}" aria-label="${esc(r.name)}"`);
  write($("d-routines"), routinesFailed ? `<div class="d-item"><span class="d-text">Couldn't load routines.</span><button type="button" class="t-retry" data-load="routines">Try again</button></div>`
    : !details.routines ? '<div class="d-item d-sub">Loading…</div>'
    : details.routines.map((r) => `<div class="d-item"><div class="d-text"><div>${esc(r.name)}</div><div class="d-sub">${esc(r.cron)}</div></div>${routine(r)}</div>`).join("")
      || '<div class="d-item d-empty">No routines yet.</div>');
  const awake = b.active > 0;
  write($("d-computer"), `<div class="d-item d-computer">
      <div class="d-text"><div>Bot's computer</div><div class="d-sub">${!awake ? "Asleep" : esc(b.working ? b.status || "Working" : activity(b))}</div></div>
      <div class="d-screen ${awake ? "awake" : ""}">${avatar(b.color, b.shape, 40)}${awake ? "" : "<i>z</i>"}</div>
    </div>`);
  const list = harnesses.length ? harnesses : Object.keys(HARNESS_NAMES);
  write($("d-settings"), `
    <h3 class="d-section">Bot</h3>
    <div class="d-card">
      <label class="d-item"><span class="d-text">Runs on</span>
        <select id="d-harness">${list.map((h) => `<option value="${h}" ${h === b.harness ? "selected" : ""}>${HARNESS_NAMES[h] || h}</option>`).join("")}</select></label>
      <div class="d-item"><span class="d-text" id="d-hide-label">Hide from sidebar</span>${toggle(b.hidden, 'id="d-hide" aria-labelledby="d-hide-label"')}</div>
    </div>
    ${b.primary ? "" : `<div class="d-card"><button class="d-item d-link d-danger" id="d-delete">${TRASH}<span>Delete Bot</span></button></div>`}`);
}

// What the Bot is doing, what waits, and what it did last. Each row is one element for as long as the page is open:
// it moves from list to list, and stays open and focused.
const STATES = { queued: "Queued", running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled", interrupted: "Interrupted" };
const STOP = '<button type="button" class="t-stop"></button><p class="t-error" role="status"></p>';
const runRows = {}; // task id, or "chat-" and the Bot's id -> li
const stops = {}; // the same -> true while stopping, or why it couldn't
const results = {}; // task id -> the full task, "loading", or "failed"

const durations = Intl.DurationFormat && new Intl.DurationFormat("en", { style: "narrow", secondsDisplay: "always" });
const tokens = (n) => new Intl.NumberFormat("en", { notation: "compact" }).format(n);
function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const parts = { hours: Math.floor(s / 3600), minutes: Math.floor(s / 60) % 60, seconds: s % 60 };
  return durations ? durations.format(parts) : `${Math.floor(s / 60)}m`;
}

function runRow(key, html) {
  return runRows[key] ??= Object.assign(document.createElement("li"), { className: "task", innerHTML: html + STOP });
}

function renderStop(li, key, title, running) {
  const button = li.querySelector(".t-stop");
  const stopping = stops[key] === true;
  if (!running && button === document.activeElement) li.querySelector("summary")?.focus();
  button.hidden = !running;
  button.dataset.run = key;
  button.setAttribute("aria-disabled", stopping); // not `disabled`, which would drop the focus
  write(button, `${stopping ? "Stopping…" : "Stop"}<span class="sr-only"> ${esc(title)}</span>`);
  write(li.querySelector(".t-error"), running && stops[key] && !stopping ? `Couldn't stop it: ${esc(stops[key])}` : "");
}

function chatRow(b) {
  const key = `chat-${b.id}`;
  const li = runRow(key, '<div class="t-main"><span class="t-title">Conversation</span><span class="t-meta"></span></div>');
  write(li.querySelector(".t-meta"), esc(b.status || "Working"));
  renderStop(li, key, "Conversation", true);
  return li;
}

function taskRow(t, b, all) {
  const li = runRow(t.id, '<details><summary class="t-main"><span class="t-title"></span><span class="t-meta"></span></summary><dl class="t-facts"></dl><div class="t-result"></div></details>');
  const part = (name) => li.querySelector(`.${name}`);
  const title = t.title || t.text || `Task #${t.id}`;
  const state = t.status !== "queued" ? STATES[t.status] ?? t.status
    : t.waitsFor ? `Waiting for task #${t.waitsFor}` : "Waiting for a free slot or folder";
  const since = t.finishedAt && !t.startedAt ? "" : duration((t.finishedAt ?? Date.now()) - (t.startedAt ?? t.createdAt));
  write(part("t-title"), esc(title));
  write(part("t-meta"), [all && esc(t.botName || "Deleted Bot"), t.project && `<span class="t-project">${esc(t.project)}</span>`, `<span class="t-state ${t.status}">${esc(state)}</span>`, since].filter(Boolean).join(" · "));
  renderStop(li, t.id, title, !t.finishedAt);

  if (!li.firstChild.open) return li;
  if (t.finishedAt && !results[t.id]) loadResult(t.id);
  const full = results[t.id];
  const facts = {
    Task: `#${t.id}`,
    From: bot(t.asker)?.name || "a deleted Bot",
    Model: t.model || b.model || "Default model",
    Phase: t.phase,
    Updated: t.finishedAt ? when(t.updatedAt) : `${duration(Date.now() - t.updatedAt)} ago`,
    Tokens: full?.usage && `${tokens(full.usage.input)} in · ${tokens(full.usage.output)} out · ${duration(full.usage.ms)}`,
    Error: full?.error || t.error,
  };
  write(part("t-facts"), Object.entries(facts).filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join(""));
  write(part("t-result"), !t.finishedAt ? ""
    : full === "loading" ? '<p class="t-meta">Loading…</p>'
    : full === "failed" ? `<p class="t-meta">Couldn't load the result.</p><button type="button" class="t-retry" data-result="${t.id}">Try again</button>`
    : full?.result ? `<div class="t-meta">Result</div><div class="bubble">${md(full.result)}</div>` : t.status === "done" ? '<p class="t-meta">No result.</p>' : "");
  return li;
}

async function loadResult(id) {
  results[id] = "loading";
  try { results[id] = await api("GET", `/api/tasks/${id}`); } catch { results[id] = "failed"; }
  renderDetails();
}

function renderTasks(b) {
  const everyone = allTasks();
  const all = Object.values(tasks ?? {});
  const row = (t) => taskRow(t, bot(t.bot) ?? {}, everyone);
  const active = all.filter((t) => t.status === "running").map(row);
  if (b.working) active.unshift(chatRow(b));
  const queued = all.filter((t) => t.status === "queued").sort((x, y) => y.priority - x.priority || x.id - y.id).map(row);
  const recent = all.filter((t) => t.finishedAt).sort((x, y) => y.finishedAt - x.finishedAt || y.id - x.id).slice(0, everyone ? 50 : 5).map(row);

  const focused = document.activeElement;
  $("d-active-title").textContent = `Active (${everyone ? active.length : b.active})`;
  $("d-queued-title").textContent = `Queued (${queued.length})`;
  const pause = ([h, until]) => `${esc(HARNESS_NAMES[h] || h)} is paused until ${when(until).replace(/^Today /, "")} (limit reached). Its tasks wait.`;
  write($("d-paused"), Object.entries(paused).filter(([h]) => everyone || h === b.harness).map(pause).join("<br>"));
  for (const [id, rows] of Object.entries({ "d-active": active, "d-queued": queued, "d-recent": recent })) {
    $(id).hidden = !rows.length;
    place($(id).querySelector("ul"), rows);
  }
  if (focused !== document.activeElement) (focused.isConnected ? focused : $("d-close")).focus({ preventScroll: true });
  write($("d-no-tasks"), tasksFailed ? `<h3 class="d-section">Tasks</h3><div class="d-card"><div class="d-item"><span class="d-text">Couldn't load tasks.</span><button type="button" class="t-retry">Try again</button></div></div>`
    : tasks && (active.length || queued.length || recent.length) ? ""
    : `<h3 class="d-section">Tasks</h3><div class="d-card"><div class="d-item d-sub">${tasks ? "No tasks yet." : "Loading…"}</div></div>`);
}

async function stopRun(key) {
  if (stops[key] === true) return;
  stops[key] = true;
  renderDetails();
  try { await api("POST", key.startsWith("chat-") ? `/api/bots/${key.slice(5)}/stop` : `/api/tasks/${key}/cancel`); }
  catch (err) { if (stops[key]) stops[key] = err.message; renderDetails(); } // unless that run is already over
}

async function patchBot(body) {
  try { await api("PATCH", `/api/bots/${activeId}`, body); } // what changed comes as an update
  catch (err) {
    toast(err.message);
    modelBarKey = ""; // the controls show what was chosen: back to what is true
    written.delete($("d-hero"));
    written.delete($("d-settings"));
    render(true);
  }
}

$("bot-pill").addEventListener("click", () => {
  if (details.open) return closeDetails();
  showDetails();
  goTo(2, "details");
  $("d-close").focus();
});
$("details").addEventListener("toggle", renderDetails, true); // fills the row that opened; `toggle` doesn't bubble
$("details").addEventListener("click", async (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.id === "d-close") return closeDetails();
  if (t.dataset.run) return stopRun(t.dataset.run);
  if (t.dataset.result) return loadResult(t.dataset.result);
  if (t.dataset.load) return loadRoutines();
  if (t.classList.contains("t-retry")) return loadTasks();
  if (t.dataset.tab) { details.tab = t.dataset.tab; return renderDetails(); }
  if (t.dataset.scope) {
    if ((t.dataset.scope === "all") === details.all) return;
    details.all = t.dataset.scope === "all";
    tasks = null; // the two lists never mix
    return loadTasks();
  }
  if (t.dataset.prefill) {
    prefill(t.dataset.prefill);
    if (phone.matches) return closeDetails(); // the input is behind the panel
    return $("input").focus();
  }
  if (t.id === "d-hide") return patchBot({ hidden: !bot(activeId).hidden });
  if (t.dataset.routine) return switchRoutine(t.dataset.routine);
  if (t.id === "d-delete") {
    const b = bot(activeId);
    if (confirm(`Delete ${b.name}? This erases its chat, memory, and routines. Files on the computer stay.`)) {
      try { await api("DELETE", `/api/bots/${b.id}`); closeDetails(); } catch (err) { toast(err.message); }
    }
  }
});
$("details").addEventListener("change", (e) => { if (e.target.id === "d-harness") patchBot({ harness: e.target.value }); });
$("details").addEventListener("keydown", (e) => { if (e.target.id === "d-name" && e.key === "Enter") e.target.blur(); });
$("details").addEventListener("focusout", (e) => {
  if (e.target.id !== "d-name") return;
  const name = e.target.value.trim();
  if (name && name !== bot(activeId)?.name) patchBot({ name });
  else e.target.value = bot(activeId)?.name ?? "";
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && details.open && !$("nb").open) closeDetails(); });

// Shortcuts: never a bare key outside a field (an answer to an approval is always a click). Ctrl/Cmd+K searches, Alt+Up/Down changes Bot.
document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.defaultPrevented || $("nb").open) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (phone.matches && depth()) return;
    $("search").hidden = false;
    $("search").focus();
  } else if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    e.preventDefault();
    const ids = [primary()?.id, ...[...$("bot-list").children].map((r) => r.dataset.id)].filter(Boolean);
    const next = ids[ids.indexOf(activeId) + (e.key === "ArrowDown" ? 1 : -1)];
    if (next) openChat(next);
  }
});
$("search").addEventListener("keydown", (e) => { if (e.key === "Escape") { $("search-btn").click(); $("search-btn").focus(); } });
$("hidden-btn").addEventListener("click", () => { showHidden = !showHidden; renderSidebar(); });
$("search-btn").addEventListener("click", () => {
  const s = $("search");
  s.hidden = !s.hidden;
  if (!s.hidden) s.focus(); else { filter = ""; s.value = ""; renderSidebar(); }
});
$("search").addEventListener("input", (e) => { filter = e.target.value; renderSidebar(); });
$("messages").addEventListener("scroll", updateScrollBtn);
const motionOff = () => document.documentElement.hasAttribute("data-motion-off") || matchMedia("(prefers-reduced-motion: reduce)").matches;
$("scroll-down").addEventListener("click", () => $("messages").scrollTo({ top: $("messages").scrollHeight, behavior: motionOff() ? "instant" : "smooth" }));
window.addEventListener("focus", () => { markRead(); renderSidebar(); });

if (phone.matches && depth()) $("app").dataset.view = "chat"; // a reload starts where it was
connect();

// Test hook: prova-ondata1 calls md() from the page. Bundled as a module, app.js no longer has globals; keep this line until md.ts replaces it.
window.md = md;
