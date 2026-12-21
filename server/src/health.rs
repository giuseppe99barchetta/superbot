//! How the machine is: disk, memory, last backup before a deploy, Telegram. For the dot in the
//! app's sidebar and Telegram's /status. Sizes and times only: never paths or names.

use crate::db::now;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Mutex;

/// When botd started (ms): Telegram that never answered counts as down only 5 minutes after it.
pub static STARTED: AtomicI64 = AtomicI64::new(0);
const MIN: i64 = 60_000;
const GB: u64 = 1_000_000_000;

/// The report, at most 10 seconds old. Reads files: call it off the async threads.
pub fn check(data_dir: &Path) -> Value {
    static CACHE: Mutex<Option<(i64, Value)>> = Mutex::new(None);
    let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, v)) = c.as_ref().filter(|(at, _)| now() - at < 10_000) {
        return v.clone();
    }
    let v = report(data_dir, now());
    *c = Some((now(), v.clone()));
    v
}

fn report(data_dir: &Path, at: i64) -> Value {
    let disk = disk(data_dir);
    let mem = std::fs::read_to_string("/proc/meminfo").ok().and_then(|t| meminfo(&t));
    // The newest of deploy.py's copies and the scheduled or manual backups.
    let ours = crate::backup::DIR.get().and_then(|d| newest_backup(d));
    let backup = crate::update::get().and_then(|u| last_backup(u.state_dir())).max(ours);
    let backup_failed = crate::backup::FAILED.load(Ordering::Relaxed);
    let tg_on = crate::telegram::ON.load(Ordering::Relaxed);
    let tg_ok = Some(crate::telegram::LAST_OK.load(Ordering::Relaxed)).filter(|t| *t > 0);
    let (mut level, mut warnings) = verdict(disk, mem, backup, backup_failed, tg_on, tg_ok, STARTED.load(Ordering::Relaxed), at);
    if crate::load::SHARE_DOWN.load(Ordering::Relaxed) {
        warnings.push("share_down");
        level = if level == "ok" { "warn" } else { level };
    }
    json!({
        "checkedAt": at,
        "level": level,
        "disk": disk.map(|(free, total)| json!({ "free": free, "total": total })),
        "mem": mem.map(|(available, total)| json!({ "available": available, "total": total })),
        "backup": { "lastAt": backup },
        "telegram": { "on": tg_on, "lastOkAt": tg_ok },
        "warnings": warnings,
    })
}

/// (free, total) bytes of the file system holding `dir`.
pub(crate) fn disk(dir: &Path) -> Option<(u64, u64)> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: a valid C string and a zeroed struct statvfs fills.
    if unsafe { libc::statvfs(path.as_ptr(), &mut s) } != 0 {
        return None;
    }
    let block = s.f_frsize as u64;
    Some((s.f_bavail as u64 * block, s.f_blocks as u64 * block))
}

/// (available, total) bytes from /proc/meminfo.
pub(crate) fn meminfo(text: &str) -> Option<(u64, u64)> {
    let kb = |key: &str| text.lines().find_map(|l| l.strip_prefix(key)?.trim().strip_suffix("kB")?.trim().parse::<u64>().ok());
    Some((kb("MemAvailable:")? * 1024, kb("MemTotal:")? * 1024))
}

/// When the newest `app-*-pre-deploy.sqlite` (deploy.py) was written, in ms; None without any.
fn last_backup(state: &Path) -> Option<i64> {
    std::fs::read_dir(state)
        .ok()?
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_str().is_some_and(|n| n.starts_with("app-") && n.ends_with("-pre-deploy.sqlite")))
        .filter_map(|e| e.metadata().ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .max()
}

/// When the newest `superbot-*-auto|manual.sbk` of BACKUP_DIR was made, from its name.
fn newest_backup(dir: &Path) -> Option<i64> {
    std::fs::read_dir(dir).ok()?.filter_map(Result::ok).filter_map(|e| crate::backup::parse_name(e.file_name().to_str()?)).filter(|p| matches!(p.1, "auto" | "manual")).map(|p| p.0).max()
}

/// The level and the warnings.
#[allow(clippy::too_many_arguments)]
fn verdict(disk: Option<(u64, u64)>, mem: Option<(u64, u64)>, backup: Option<i64>, backup_failed: bool, tg_on: bool, tg_ok: Option<i64>, started: i64, at: i64) -> (&'static str, Vec<&'static str>) {
    let mut w = vec![];
    if disk.is_some_and(|(free, total)| free * 10 < total || free < 2 * GB) {
        w.push("disk_low");
    }
    if mem.is_some_and(|(avail, total)| avail * 10 < total) {
        w.push("mem_low");
    }
    if backup.is_some_and(|b| at - b > 7 * 24 * 60 * MIN) {
        w.push("backup_old");
    }
    if backup_failed {
        w.push("backup_failed");
    }
    if tg_on && at - tg_ok.unwrap_or(started) > 5 * MIN {
        w.push("telegram_down");
    }
    let level = match () {
        _ if w.contains(&"disk_low") || w.contains(&"telegram_down") => "bad",
        _ if !w.is_empty() => "warn",
        _ => "ok",
    };
    (level, w)
}

/// A warning in words, for Telegram.
pub fn words(code: &str) -> &'static str {
    match code {
        "disk_low" => "disk low",
        "mem_low" => "memory low",
        "backup_old" => "last backup over a week old",
        "backup_failed" => "last backup failed",
        "share_down" => "SHARE_DIR doesn't work: places aren't shared with the other instances",
        "telegram_down" => "Telegram not answering",
        _ => "unknown",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meminfo_is_read_in_bytes() {
        let t = "MemTotal:        4000000 kB\nMemFree:          100000 kB\nMemAvailable:    2000000 kB\n";
        assert_eq!(meminfo(t), Some((2_048_000_000, 4_096_000_000)));
        assert_eq!(meminfo("MemTotal: 1 kB\n"), None);
    }

    #[test]
    fn levels_follow_the_warnings() {
        let (t, day) = (100 * 24 * 60 * MIN, 24 * 60 * MIN);
        let fine = (Some((50 * GB, 100 * GB)), Some((5 * GB, 10 * GB)));
        assert_eq!(verdict(fine.0, fine.1, Some(t - day), false, true, Some(t - MIN), 0, t), ("ok", vec![]));
        assert_eq!(verdict(None, None, None, false, false, None, 0, t), ("ok", vec![]), "nothing known: nothing to say");
        assert_eq!(verdict(Some((9 * GB, 100 * GB)), fine.1, None, false, false, None, 0, t), ("bad", vec!["disk_low"]), "under 10%");
        assert_eq!(verdict(Some((GB, 5 * GB)), fine.1, None, false, false, None, 0, t), ("bad", vec!["disk_low"]), "under 2 GB");
        assert_eq!(verdict(fine.0, Some((GB, 11 * GB)), Some(t - 8 * day), false, false, None, 0, t), ("warn", vec!["mem_low", "backup_old"]));
        // Telegram: down after 5 minutes without an answer, counted from the start if it never answered.
        assert_eq!(verdict(fine.0, fine.1, None, false, true, Some(t - 6 * MIN), 0, t).1, vec!["telegram_down"]);
        assert_eq!(verdict(fine.0, fine.1, None, false, true, None, t - 4 * MIN, t).1, Vec::<&str>::new());
        assert_eq!(verdict(fine.0, fine.1, None, false, true, None, t - 6 * MIN, t), ("bad", vec!["telegram_down"]));
        assert_eq!(verdict(fine.0, fine.1, Some(t - day), true, false, None, 0, t), ("warn", vec!["backup_failed"]));
    }

    #[test]
    fn the_last_backup_is_the_newest_pre_deploy_copy() {
        let dir = std::env::temp_dir().join(format!("botd-health-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(last_backup(&dir), None);
        std::fs::write(dir.join("other.sqlite"), "").unwrap();
        assert_eq!(last_backup(&dir), None);
        std::fs::write(dir.join("app-20261218-120000-pre-deploy.sqlite"), "").unwrap();
        // BACKUP_DIR: from the names, scheduled and manual ones only.
        for n in ["superbot-20261201-000000-auto.sbk", "superbot-20261202-000000-manual.sbk", "superbot-20261203-000000-uploaded.sbk", "superbot-20261204-000000-pre-restore.sbk"] {
            std::fs::write(dir.join(n), "").unwrap();
        }
        assert_eq!(newest_backup(&dir), crate::backup::parse_name("superbot-20261202-000000-manual.sbk").map(|p| p.0));
        assert!((now() - last_backup(&dir).unwrap()).abs() < 60_000);
        assert!(disk(&dir).is_some_and(|(free, total)| free <= total && total > 0));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
