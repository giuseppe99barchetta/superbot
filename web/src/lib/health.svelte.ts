// The system dot in the bar: /api/health read once a minute while this tab is visible, at once when it becomes visible.
import { getHealth } from "./api.ts";
import type { Health } from "./types.ts";

export const health = $state<{ data: Health | null }>({ data: null }); // null: not known (not read yet, or the read failed)

export async function refreshHealth() {
  try { health.data = await getHealth(); } catch { health.data = null; }
}
/** Starts the polling; returns what stops it. */
export function startHealth() {
  const go = () => { if (document.visibilityState === "visible") refreshHealth(); };
  go();
  const t = setInterval(go, 60_000);
  document.addEventListener("visibilitychange", go);
  return () => { clearInterval(t); document.removeEventListener("visibilitychange", go); };
}

export const WARNING_TEXT: Record<Health["warnings"][number], string> = {
  disk_low: "Disk space is low.",
  mem_low: "Memory is low.",
  backup_old: "The last backup is older than 7 days.",
  backup_failed: "The last backup failed.",
  telegram_down: "Telegram isn't answering.",
  share_down: "SHARE_DIR doesn't work: places aren't shared with the other SuperBot instances here.",
};
/** What a screen reader hears on the dot. */
export const healthLabel = (h: Health | null) => (!h ? "System: unknown" : h.warnings.length ? `System: ${h.warnings.length} ${h.warnings.length === 1 ? "warning" : "warnings"}` : "System: ok");
