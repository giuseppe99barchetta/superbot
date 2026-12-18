// The server's HTTP API, typed. Errors throw with the server's message and `status`; none when no answer came.
import type { Bot, Limits, Message, Model, Routine, SettingsView, StateResponse, Task, TaskDetail, Tools, UpdateState, UsageRow, VersionView } from "./types.ts";

// The login cookie counts on writes only with this header (botd's CSRF check): another site can't send it.
const OURS = { "x-requested-with": "SuperBot" };
// Only the user's own input keeps the login alive: every request says how long ago it was, so polls renew nothing new.
let lastInput = Date.now(); // loading the page is the user's doing
for (const e of ["pointerdown", "keydown", "wheel"]) globalThis.addEventListener?.(e, () => { lastInput = Date.now(); }, { capture: true, passive: true });
const ours = () => ({ ...OURS, "x-superbot-idle": String(Math.floor((Date.now() - lastInput) / 1000)) });
let loggedOut = () => {};
/** Called on every 401: the session is over, the app shows the login. */
export const onLoggedOut = (f: () => void) => { loggedOut = f; };

export async function api<T = unknown>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method,
    signal,
    headers: body ? { ...ours(), "content-type": "application/json" } : ours(),
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) loggedOut();
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, retryAfter: data.retryAfter });
  return data as T;
}
/** For `read`: updates wait for it, so it can't take forever. */
export const get = <T>(path: string) => api<T>("GET", path, undefined, AbortSignal.timeout(15000));

const q = encodeURIComponent;
export type BotPatch = Partial<Pick<Bot, "name" | "color" | "shape" | "harness" | "model" | "effort" | "hidden">>;

export const getState = () => get<StateResponse>("/api/state");
export const getMessages = (bot: string) => get<Message[]>(`/api/bots/${q(bot)}/messages`);
/** `answer` picks an option of a card. `clientId` names the message: posted again, it makes no second one. */
export const sendMessage = (bot: string, text: string, answer?: { messageId: number; option: number }, clientId?: string) =>
  api<unknown>("POST", `/api/bots/${q(bot)}/messages`, { text, answer, clientId });
export const markRead = (bot: string) => api("POST", `/api/bots/${q(bot)}/read`);
export const stopBot = (bot: string) => api("POST", `/api/bots/${q(bot)}/stop`);
export const createBot = (b: { name: string; color: string; shape: string; harness: string }) => api<{ id: string }>("POST", "/api/bots", b);
export const patchBot = (bot: string, body: BotPatch) => api("PATCH", `/api/bots/${q(bot)}`, body);
export const deleteBot = (bot: string) => api("DELETE", `/api/bots/${q(bot)}`);
export const getModels = (harness: string) => api<Model[]>("GET", `/api/harnesses/${q(harness)}/models`);
export const getRoutines = (bot: string) => get<Routine[]>(`/api/bots/${q(bot)}/routines`);
export const patchRoutine = (id: string, body: { enabled: boolean }) => api("PATCH", `/api/routines/${q(id)}`, body);
/** One Bot's tasks, or everyone's (`since` in ms, for the dashboard). */
export const getTasks = (bot: string | null, since?: number) =>
  get<Task[]>(bot ? `/api/tasks?bot=${q(bot)}` : `/api/tasks?all=1${since != null ? `&since=${since}` : ""}`);
export const getTask = (id: number) => api<TaskDetail>("GET", `/api/tasks/${id}`);
export const cancelTask = (id: number) => api("POST", `/api/tasks/${id}/cancel`);
export const getUsage = (since: number, bot?: string) => get<UsageRow[]>(`/api/usage?since=${since}${bot ? `&bot=${q(bot)}` : ""}`);
export const getLimits = () => get<Limits>("/api/limits");
export const getTools = (harness: string) => get<Tools>(`/api/tools?harness=${q(harness)}`);
export const getSettings = () => get<SettingsView>("/api/settings");
/** `{key: value}`, null removes the saved value. */
export const putSettings = (body: Record<string, number | boolean | null>) => api<SettingsView>("PUT", "/api/settings", body);
export const getScreen = (bot: string) => api<{ url: string }>("GET", `/api/bots/${q(bot)}/screen`);
/** The server may fetch origin/main first (at most once an hour): no short timeout. */
export const getVersion = () => api<VersionView>("GET", "/api/version");
export const getUpdate = () => get<UpdateState>("/api/update");
/** `expect`: the full sha of origin/main the user saw. Only the user, logged in. */
export const startUpdate = (expect: string) => api<UpdateState>("POST", "/api/update", { expect });

// Login: the password goes in the body, never in the URL. A wrong one is a 401 that doesn't mean "logged out".
export const getSession = () => get<{ password: boolean; ok: boolean }>("/api/session");
export async function login(password: string, remember: boolean) {
  const res = await fetch("/api/login", { method: "POST", headers: { ...ours(), "content-type": "application/json" }, body: JSON.stringify({ password, remember }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, retryAfter: data.retryAfter as number | undefined });
}
export const logout = () => api("POST", "/api/logout");
