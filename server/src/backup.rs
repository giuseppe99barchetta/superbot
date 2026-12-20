//! Backups: one SQLite file (`.sbk`) made with VACUUM INTO from the live database, with the memories
//! and, if asked, the attachments inside it (`sbk_files`), and never a secret: no login sessions, no
//! push subscriptions, no vapid.key, no browser profiles, no .env. A download is always encrypted
//! (`.sbk.enc`, AES-256-GCM in 1 MiB blocks, key from PBKDF2). Files are 0600 in a 0700 folder.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

/// One backup, upload or restore at a time: the scheduler and the routes share it.
pub static BUSY: AtomicBool = AtomicBool::new(false);
pub const KINDS: [&str; 4] = ["auto", "manual", "pre-restore", "uploaded"];
const GIB: u64 = 1 << 30;

/// Table name -> its column names, sorted.
pub type Schema = BTreeMap<String, Vec<String>>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub name: String,
    pub kind: &'static str,
    pub size: u64,
    pub created_at: i64,
    pub attachments: bool,
    pub encrypted: bool,
}

/// (created at in ms, kind, encrypted) of a backup's file name:
/// `superbot-YYYYMMDD-HHMMSS-<kind>.sbk[.enc]`, UTC. None for any other name.
pub fn parse_name(n: &str) -> Option<(i64, &'static str, bool)> {
    let rest = n.strip_prefix("superbot-")?;
    let (stamp, rest) = (rest.get(..15)?, rest.get(15..)?.strip_prefix('-')?);
    if !stamp.bytes().enumerate().all(|(i, b)| if i == 8 { b == b'-' } else { b.is_ascii_digit() }) {
        return None;
    }
    let (kind, enc) = KINDS.iter().find_map(|k| match rest.strip_prefix(k)? {
        ".sbk" => Some((*k, false)),
        ".sbk.enc" => Some((*k, true)),
        _ => None,
    })?;
    let at = chrono::NaiveDateTime::parse_from_str(stamp, "%Y%m%d-%H%M%S").ok()?.and_utc().timestamp_millis();
    Some((at, kind, enc))
}

/// A Bot id as a folder name: lowercase letters and digits only.
pub fn valid_id(id: &str) -> bool {
    (1..=32).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
}

/// The only paths a backup may hold, relative to DATA_DIR: `USER.md`, `bots/<id>/MEMORY.md` and
/// `bots/<id>/attachments/<a>[/<b>]`. Never absolute, `..`, `\` or NUL.
pub fn valid_path(p: &str) -> bool {
    if p.contains(['\0', '\\']) {
        return false;
    }
    let part = |s: &&str| !s.is_empty() && *s != "." && *s != ".." && s.len() <= 255;
    match p.split('/').collect::<Vec<_>>().as_slice() {
        ["USER.md"] => true,
        ["bots", id, "MEMORY.md"] => valid_id(id),
        ["bots", id, "attachments", rest @ ..] => valid_id(id) && (1..=2).contains(&rest.len()) && rest.iter().all(part),
        _ => false,
    }
}

/// Room to write `need` bytes `times` over: that plus 1 GiB free, and 5% of the disk left. Unknown = no.
pub fn room(disk: Option<(u64, u64)>, need: u64, times: u64) -> bool {
    disk.is_some_and(|(free, total)| free >= need.saturating_mul(times).saturating_add(GIB) && free.saturating_mul(20) >= total)
}

/// Creates `dir` 0700, or narrows it to 0700 if it is wider.
pub fn ensure_dir(dir: &Path) -> std::io::Result<()> {
    fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    if fs::metadata(dir)?.permissions().mode() & 0o077 != 0 {
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        eprintln!("backup: folder permissions narrowed to 0700");
    }
    Ok(())
}

/// At start, when nothing runs: the folder exists, and what a crash left half done is gone.
pub fn init(dir: &Path) -> std::io::Result<()> {
    ensure_dir(dir)?;
    for e in fs::read_dir(dir)?.flatten() {
        let n = e.file_name();
        let n = n.to_string_lossy();
        if n.starts_with(".tmp-") || n.starts_with(".upload-") {
            let _ = fs::remove_file(e.path());
        } else if n == ".staging" {
            let _ = fs::remove_dir_all(e.path());
        }
    }
    Ok(())
}

/// A new 0600 file; fails if the name is taken (also by a symlink).
pub fn new_file(path: &Path) -> std::io::Result<fs::File> {
    fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)
}

/// Links a finished `tmp` in `dir` as `superbot-<now>-<kind><ext>`, never over another file, then removes `tmp`.
pub fn publish(tmp: &Path, dir: &Path, kind: &'static str, ext: &str) -> std::io::Result<String> {
    for _ in 0..3 {
        let name = format!("superbot-{}-{kind}{ext}", chrono::Utc::now().format("%Y%m%d-%H%M%S"));
        match fs::hard_link(tmp, dir.join(&name)) {
            Ok(()) => {
                fs::remove_file(tmp)?;
                fs::File::open(dir)?.sync_all()?;
                return Ok(name);
            }
            // Two in the same second: the next name.
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => std::thread::sleep(std::time::Duration::from_millis(1100)),
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::other("no free backup name"))
}

/// The tables (not SQLite's, not `sbk_*`, not FTS shadow tables) with their columns.
pub fn schema_of(c: &Connection) -> rusqlite::Result<Schema> {
    let sql = r"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\_%' ESCAPE '\'
                AND name NOT LIKE 'sbk\_%' ESCAPE '\' AND name NOT LIKE '%\_fts\_%' ESCAPE '\'";
    let tables: Vec<String> = c.prepare(sql)?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
    tables
        .into_iter()
        .map(|t| {
            let cols = c.prepare("SELECT name FROM pragma_table_info(?1) ORDER BY name")?.query_map([&t], |r| r.get(0))?.collect::<Result<_, _>>()?;
            Ok((t, cols))
        })
        .collect()
}

/// The files a backup takes, as (path in the backup, path on disk): regular files only, never a symlink.
fn files(data: &Path, bots: &[String], attachments: bool) -> Vec<(String, PathBuf)> {
    let regular = |p: &Path| fs::symlink_metadata(p).is_ok_and(|m| m.is_file());
    let mut out = vec![("USER.md".to_string(), data.join("USER.md"))];
    for id in bots.iter().filter(|id| valid_id(id)) {
        let bot = data.join("bots").join(id);
        out.push((format!("bots/{id}/MEMORY.md"), bot.join("MEMORY.md")));
        if !attachments {
            continue;
        }
        let entries = |d: &Path| fs::read_dir(d).into_iter().flatten().flatten().filter_map(|e| Some((e.file_name().into_string().ok()?, e.path())));
        for (a, pa) in entries(&bot.join("attachments")) {
            let is_dir = fs::symlink_metadata(&pa).is_ok_and(|m| m.is_dir());
            if is_dir {
                out.extend(entries(&pa).map(|(b, pb)| (format!("bots/{id}/attachments/{a}/{b}"), pb)));
            } else {
                out.push((format!("bots/{id}/attachments/{a}"), pa));
            }
        }
    }
    out.retain(|(rel, p)| valid_path(rel) && regular(p));
    out
}

/// A file's bytes, without following a symlink in its last part.
fn read_file(p: &Path) -> std::io::Result<Vec<u8>> {
    let mut f = fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW).open(p)?;
    if !f.metadata()?.is_file() {
        return Err(std::io::Error::other("not a regular file"));
    }
    let mut v = vec![];
    f.read_to_end(&mut v)?;
    Ok(v)
}

pub fn hex_sha256(b: &[u8]) -> String {
    crate::login::hex(&Sha256::digest(b))
}

fn integrity(c: &Connection) -> Result<(), &'static str> {
    match c.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)) {
        Ok(s) if s == "ok" => Ok(()),
        _ => Err("integrity"),
    }
}

fn io<E: std::fmt::Display>(e: E) -> &'static str {
    eprintln!("backup: {e}");
    "io"
}

/// Backs up the live database `db` and the files of DATA_DIR `data` into `dir`, as `kind`.
/// Errors are codes: `disk_low` (nothing written), `io`, `integrity`. The caller holds BUSY.
pub fn create(db: &Path, data: &Path, dir: &Path, kind: &'static str, attachments: bool, disk: impl Fn(&Path) -> Option<(u64, u64)>) -> Result<Item, &'static str> {
    ensure_dir(dir).map_err(io)?;
    let live = Connection::open(db).map_err(io)?;
    live.busy_timeout(std::time::Duration::from_secs(10)).map_err(io)?;
    let bots: Vec<String> = live.prepare("SELECT id FROM bots").and_then(|mut s| s.query_map([], |r| r.get(0))?.collect()).map_err(io)?;
    let files = files(data, &bots, attachments);
    let db_size: i64 = live.query_row("SELECT page_count * page_size FROM pragma_page_count, pragma_page_size", [], |r| r.get(0)).map_err(io)?;
    let need = db_size.max(0) as u64 + files.iter().filter_map(|(_, p)| fs::metadata(p).ok()).map(|m| m.len()).sum::<u64>();
    if !room(disk(dir), need, 2) {
        return Err("disk_low");
    }
    let tmp = dir.join(format!(".tmp-{}", crate::random_hex(8)));
    let r = (|| {
        new_file(&tmp).map_err(io)?;
        live.execute("VACUUM INTO ?1", [tmp.to_str().ok_or("io")?]).map_err(io)?;
        drop(live);
        let mut c = Connection::open(&tmp).map_err(io)?;
        // secure_delete: the sessions and subscriptions are overwritten, not left in free pages.
        c.execute_batch(
            "PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON;
             DELETE FROM push_subs; DELETE FROM sessions;
             CREATE TABLE sbk_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE sbk_files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, sha256 TEXT NOT NULL, data BLOB NOT NULL);",
        )
        .map_err(io)?;
        let schema = serde_json::to_string(&schema_of(&c).map_err(io)?).map_err(io)?;
        let t = c.transaction().map_err(io)?;
        for (rel, p) in &files {
            let data = match read_file(p) {
                Ok(d) => d,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue, // removed meanwhile
                Err(e) => return Err(io(e)),
            };
            t.execute("INSERT INTO sbk_files (path, size, sha256, data) VALUES (?, ?, ?, ?)", params![rel, data.len() as i64, hex_sha256(&data), data]).map_err(io)?;
        }
        let at = crate::db::now().to_string();
        let a = (attachments as u8).to_string();
        for (k, v) in [("format", "1"), ("created_at", &at), ("kind", kind), ("commit", crate::update::commit()), ("attachments", &a), ("schema", &schema)] {
            t.execute("INSERT INTO sbk_meta (key, value) VALUES (?, ?)", [k, v]).map_err(io)?;
        }
        t.commit().map_err(io)?;
        integrity(&c)?;
        drop(c);
        fs::File::open(&tmp).and_then(|f| f.sync_all()).map_err(io)?;
        publish(&tmp, dir, kind, ".sbk").map_err(io)
    })();
    if r.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    let name = r?;
    let size = fs::metadata(dir.join(&name)).map_err(io)?.len();
    eprintln!("backup: {name} written, {size} bytes");
    Ok(Item { created_at: parse_name(&name).map_or(0, |p| p.0), name, kind, size, attachments, encrypted: false })
}

/// One backup file of `dir`, if `name` is one and is a regular file there.
pub fn item(dir: &Path, name: &str) -> Option<Item> {
    let (created_at, kind, encrypted) = parse_name(name)?;
    let path = dir.join(name);
    let m = fs::symlink_metadata(&path).ok().filter(|m| m.is_file())?;
    let attachments = !encrypted
        && Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .and_then(|c| c.query_row("SELECT value FROM sbk_meta WHERE key = 'attachments'", [], |r| r.get::<_, String>(0)))
            .is_ok_and(|v| v == "1");
    Some(Item { name: name.into(), kind, size: m.len(), created_at, attachments, encrypted })
}

/// The backups in `dir`, newest first.
pub fn list(dir: &Path) -> Vec<Item> {
    let mut v: Vec<Item> = fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| item(dir, e.file_name().to_str()?)).collect();
    v.sort_by(|a, b| (b.created_at, &b.name).cmp(&(a.created_at, &a.name)));
    v
}

/// What retention removes: `auto` past the `keep` newest, `pre-restore` past the 3 newest. Never the others.
fn expired(names: &[String], keep: usize) -> Vec<String> {
    let mut out = vec![];
    for (kind, n) in [("auto", keep), ("pre-restore", 3)] {
        let mut v: Vec<(i64, &String)> = names.iter().filter_map(|x| parse_name(x).filter(|p| p.1 == kind).map(|p| (p.0, x))).collect();
        v.sort_by(|a, b| b.cmp(a));
        out.extend(v.into_iter().skip(n).map(|x| x.1.clone()));
    }
    out
}

pub fn retention(dir: &Path, keep: usize) {
    let names: Vec<String> = list(dir).into_iter().map(|i| i.name).collect();
    for n in expired(&names, keep) {
        match fs::remove_file(dir.join(&n)) {
            Ok(()) => eprintln!("backup: {n} removed by retention"),
            Err(e) => eprintln!("backup: can't remove {n}: {e}"),
        }
    }
}

// Encryption: "SBKENC1\0" | salt (16) | iterations u32 BE | nonce prefix (7), then blocks of
// AES-256-GCM(1 MiB) with nonce = prefix | block number u32 BE | 1 on the last block, else 0, and
// the header as associated data. A missing, moved or cut block fails like a wrong passphrase.

pub const MAGIC: &[u8; 8] = b"SBKENC1\0";
// Unit tests only: 600k unoptimized rounds take seconds each.
const ITER: u32 = if cfg!(test) { 1_000 } else { 600_000 };
const CHUNK: usize = 1 << 20;
const HEAD: usize = 35;
pub const MIN_PASSPHRASE: usize = 12;

fn cipher(pass: &str, head: &[u8]) -> Aes256Gcm {
    let mut k = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(pass.as_bytes(), &head[8..24], ITER, &mut k);
    Aes256Gcm::new(&k.into())
}

fn nonce(head: &[u8], n: u32, last: bool) -> [u8; 12] {
    let mut v = [0u8; 12];
    v[..7].copy_from_slice(&head[28..35]);
    v[7..11].copy_from_slice(&n.to_be_bytes());
    v[11] = last as u8;
    v
}

/// Up to `n` bytes, fewer only at the end of `r`.
fn fill(r: &mut impl Read, n: usize) -> std::io::Result<Vec<u8>> {
    let mut v = Vec::with_capacity(n);
    r.take(n as u64).read_to_end(&mut v)?;
    Ok(v)
}

/// Encrypts `r` into `w` with a key from `pass`, at most 1 MiB in memory at a time.
pub fn encrypt(mut r: impl Read, mut w: impl Write, pass: &str) -> std::io::Result<()> {
    let mut head = MAGIC.to_vec();
    head.extend(crate::random_bytes(16));
    head.extend(ITER.to_be_bytes());
    head.extend(crate::random_bytes(7));
    let c = cipher(pass, &head);
    w.write_all(&head)?;
    let mut cur = fill(&mut r, CHUNK)?;
    for n in 0..=u32::MAX {
        let next = if cur.len() == CHUNK { fill(&mut r, CHUNK)? } else { vec![] };
        let last = next.is_empty();
        let block = c.encrypt(Nonce::from_slice(&nonce(&head, n, last)), Payload { msg: &cur, aad: &head }).map_err(|_| std::io::Error::other("encrypt"))?;
        w.write_all(&block)?;
        if last {
            return w.flush();
        }
        cur = next;
    }
    Err(std::io::Error::other("file too big"))
}

/// Decrypts `r` into `w`. A wrong passphrase or a damaged file is `InvalidData`; `w` may then hold
/// a part of the data, which the caller removes.
pub fn decrypt(mut r: impl Read, mut w: impl Write, pass: &str) -> std::io::Result<()> {
    let bad = || std::io::Error::new(std::io::ErrorKind::InvalidData, "wrong passphrase or damaged file");
    let mut head = [0u8; HEAD];
    r.read_exact(&mut head).map_err(|_| bad())?;
    if &head[..8] != MAGIC || head[24..28] != ITER.to_be_bytes() {
        return Err(bad());
    }
    let c = cipher(pass, &head);
    let mut cur = fill(&mut r, CHUNK + 16)?;
    for n in 0..=u32::MAX {
        let next = if cur.len() == CHUNK + 16 { fill(&mut r, CHUNK + 16)? } else { vec![] };
        let last = next.is_empty();
        let data = c.decrypt(Nonce::from_slice(&nonce(&head, n, last)), Payload { msg: &cur, aad: &head }).map_err(|_| bad())?;
        w.write_all(&data)?;
        if last {
            return w.flush();
        }
        cur = next;
    }
    Err(bad())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("botd-backup-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    pub const ROOMY: fn(&Path) -> Option<(u64, u64)> = |_| Some((100 * GIB, 200 * GIB));

    /// A DATA_DIR with a Bot, a memory, an attachment, a session and a push subscription, and
    /// secrets marked with "MARKER-SECRET" where no backup may look.
    pub fn data_dir(tag: &str) -> (PathBuf, String) {
        let d = tmp(tag);
        let db = crate::db::Db::open(&d.join("app.sqlite")).unwrap();
        let bot = db.create_bot("Ada", "#fff", "bean", "claude", None, true).id;
        drop(db);
        let c = Connection::open(d.join("app.sqlite")).unwrap();
        c.execute_batch(
            "INSERT INTO sessions VALUES ('MARKER-SECRET-session', 1, 1, 9999999999999);
             INSERT INTO messages (bot_id, role, text, created_at) SELECT id, 'user', 'hello searchable', 1 FROM bots;",
        )
        .unwrap();
        let cols: Vec<String> = c.prepare("SELECT name FROM pragma_table_info('push_subs')").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        let vals: Vec<String> = cols.iter().map(|n| if n == "id" { "1".into() } else if n == "session_key" { "'MARKER-SECRET-session'".into() } else { format!("'MARKER-SECRET-{n}'") }).collect();
        c.execute(&format!("INSERT INTO push_subs ({}) VALUES ({})", cols.join(","), vals.join(",")), []).unwrap();
        let b = d.join("bots").join(&bot);
        fs::create_dir_all(b.join("attachments/a1")).unwrap();
        fs::create_dir_all(b.join("browser")).unwrap();
        fs::write(d.join("USER.md"), "# User\n").unwrap();
        fs::write(b.join("MEMORY.md"), "# Ada\n").unwrap();
        fs::write(b.join("attachments/a1/photo.png"), b"png-bytes").unwrap();
        fs::write(b.join("browser/Cookies"), "MARKER-SECRET-cookie").unwrap();
        fs::write(d.join("vapid.key"), "MARKER-SECRET-vapid").unwrap();
        fs::write(d.join(".env"), "AUTH_PASSWORD=MARKER-SECRET-env").unwrap();
        std::os::unix::fs::symlink(d.join(".env"), b.join("attachments/link.txt")).unwrap();
        (d, bot)
    }

    fn mode(p: &Path) -> u32 {
        fs::metadata(p).unwrap().permissions().mode() & 0o777
    }

    /// AC2.
    #[test]
    fn a_backup_holds_the_data_and_no_secret() {
        let (d, bot) = data_dir("create");
        let out = d.join("backups");
        let it = create(&d.join("app.sqlite"), &d, &out, "manual", true, ROOMY).unwrap();
        let p = out.join(&it.name);
        assert_eq!((it.kind, it.attachments, it.encrypted), ("manual", true, false));
        assert!(parse_name(&it.name).is_some(), "{}", it.name);
        assert_eq!((mode(&out), mode(&p)), (0o700, 0o600));
        let raw = fs::read(&p).unwrap();
        assert!(!raw.windows(13).any(|w| w == b"MARKER-SECRET"), "a secret is in the backup");
        let c = Connection::open_with_flags(&p, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        integrity(&c).unwrap();
        let meta = |k: &str| c.query_row("SELECT value FROM sbk_meta WHERE key = ?", [k], |r| r.get::<_, String>(0)).unwrap();
        assert_eq!((meta("format"), meta("kind"), meta("commit"), meta("attachments")), ("1".into(), "manual".into(), crate::update::commit().into(), "1".into()));
        let schema: Schema = serde_json::from_str(&meta("schema")).unwrap();
        assert!(schema["messages"].contains(&"text".to_string()) && schema.contains_key("messages_fts") && !schema.contains_key("sbk_files"));
        assert!(!schema.keys().any(|t| t.starts_with("messages_fts_")), "{schema:?}");
        let n = |t: &str| c.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((n("sessions"), n("push_subs"), n("messages"), n("bots")), (0, 0, 1, 1));
        let mut s = c.prepare("SELECT path, size, sha256, data FROM sbk_files ORDER BY path").unwrap();
        let rows: Vec<(String, i64, String, Vec<u8>)> = s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap().map(Result::unwrap).collect();
        let paths: Vec<String> = rows.iter().map(|r| r.0.clone()).collect();
        let mut want = vec!["USER.md".to_string(), format!("bots/{bot}/MEMORY.md"), format!("bots/{bot}/attachments/a1/photo.png")];
        want.sort();
        assert_eq!(paths, want);
        for (_, size, sha, data) in &rows {
            assert_eq!((*size as usize, sha.as_str()), (data.len(), hex_sha256(data).as_str()));
        }
        // Without attachments: memories only.
        let it = create(&d.join("app.sqlite"), &d, &out, "auto", false, ROOMY).unwrap();
        let c = Connection::open(out.join(&it.name)).unwrap();
        assert_eq!(c.query_row("SELECT count(*) FROM sbk_files", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
        assert_eq!(list(&out).len(), 2);
        fs::remove_dir_all(&d).unwrap();
    }

    /// AC4: under the guard nothing is written.
    #[test]
    fn a_full_disk_writes_nothing() {
        let (d, _) = data_dir("disk");
        let out = d.join("backups");
        let low = |_: &Path| Some((GIB, 100 * GIB));
        assert_eq!(create(&d.join("app.sqlite"), &d, &out, "auto", false, low).unwrap_err(), "disk_low");
        assert_eq!(fs::read_dir(&out).unwrap().count(), 0);
        assert!(room(Some((10 * GIB, 100 * GIB)), GIB, 2) && !room(Some((4 * GIB, 100 * GIB)), GIB, 2), "5% of the disk");
        assert!(!room(Some((2 * GIB, 10 * GIB)), GIB, 2) && room(Some((3 * GIB, 10 * GIB)), GIB, 2), "twice the size and 1 GiB");
        assert!(!room(None, 1, 2));
        fs::remove_dir_all(&d).unwrap();
    }

    /// AC3.
    #[test]
    fn retention_keeps_the_newest_autos() {
        let names: Vec<String> = (1..=5)
            .map(|i| format!("superbot-2026120{i}-120000-auto.sbk"))
            .chain((1..=5).map(|i| format!("superbot-2026110{i}-120000-pre-restore.sbk")))
            .chain(["superbot-20250101-000000-manual.sbk", "superbot-20250101-000000-uploaded.sbk.enc", "notes.txt"].map(String::from))
            .collect();
        let mut gone = expired(&names, 3);
        gone.sort();
        assert_eq!(gone, ["superbot-20261101-120000-pre-restore.sbk", "superbot-20261102-120000-pre-restore.sbk", "superbot-20261201-120000-auto.sbk", "superbot-20261202-120000-auto.sbk"]);
        let dir = tmp("retention");
        for n in &names {
            fs::write(dir.join(n), "").unwrap();
        }
        retention(&dir, 3);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), names.len() - 4);
        assert!(dir.join("superbot-20261205-120000-auto.sbk").exists() && dir.join("superbot-20250101-000000-manual.sbk").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn names() {
        assert_eq!(parse_name("superbot-20261220-153000-pre-restore.sbk.enc").map(|p| (p.1, p.2)), Some(("pre-restore", true)));
        assert_eq!(parse_name("superbot-19700101-000001-auto.sbk").unwrap().0, 1000);
        for bad in ["superbot-20261220-153000-auto.sbk.x", "superbot-2026122-153000-auto.sbk", "superbot-20261220-153000-other.sbk", "../superbot-20261220-153000-auto.sbk", "superbot-20261320-153000-auto.sbk", "superbot-20261220x153000-auto.sbk", "superbot-20261220-153000-auto.sbk/x"] {
            assert!(parse_name(bad).is_none(), "{bad}");
        }
    }

    /// AC8, paths.
    #[test]
    fn only_known_paths() {
        for ok in ["USER.md", "bots/abc123ef/MEMORY.md", "bots/abc123ef/attachments/f.txt", "bots/abc123ef/attachments/1a2b/photo one.png", "bots/abc123ef/attachments/tg-77/v.ogg"] {
            assert!(valid_path(ok), "{ok}");
        }
        let long = format!("bots/a/attachments/{}", "x".repeat(256));
        for bad in [
            "", "../x", "/etc/passwd", "bots/../../x", "bots/ABC/MEMORY.md", "bots/abc/browser/Cookies", "bots/abc/attachments", "bots/abc/attachments/",
            "bots/abc/attachments/a/b/c", "bots/abc/attachments/../x", "bots/abc/attachments/./x", "bots/abc/attachments/a\0b", "bots/abc/attachments/a\\b",
            "bots//MEMORY.md", "USER.md/", "./USER.md", "vapid.key", ".env", "bots/abc/MEMORY.md/x", long.as_str(),
        ] {
            assert!(!valid_path(bad), "{bad:?}");
        }
    }

    fn enc(data: &[u8], pass: &str) -> Vec<u8> {
        let mut out = vec![];
        encrypt(data, &mut out, pass).unwrap();
        out
    }

    fn dec(data: &[u8], pass: &str) -> std::io::Result<Vec<u8>> {
        let mut out = vec![];
        decrypt(data, &mut out, pass).map(|_| out)
    }

    /// AC6.
    #[test]
    fn encryption_round_trips_and_detects_any_change() {
        let pass = "correct horse battery";
        for size in [0, 1, CHUNK, 2 * CHUNK + 5] {
            let data: Vec<u8> = (0..size).map(|i| (i * 7) as u8).collect();
            let e = enc(&data, pass);
            assert_eq!(e.len(), HEAD + size + 16 * (size / CHUNK + usize::from(size % CHUNK != 0 || size == 0)), "{size}");
            assert_eq!(dec(&e, pass).unwrap(), data, "{size}");
        }
        let data: Vec<u8> = (0..2 * CHUNK + 100).map(|i| i as u8).collect();
        let e = enc(&data, pass);
        let block = CHUNK + 16;
        let wrong = |v: &[u8], why: &str| assert_eq!(dec(v, pass).unwrap_err().kind(), std::io::ErrorKind::InvalidData, "{why}");
        assert_eq!(dec(&e, "wrong horse battery").unwrap_err().kind(), std::io::ErrorKind::InvalidData);
        for at in [3, 10, 25, 30, HEAD + 5, HEAD + block - 1, e.len() - 1] {
            let mut v = e.clone();
            v[at] ^= 1;
            wrong(&v, &format!("byte {at} flipped"));
        }
        wrong(&e[..HEAD + block], "cut at a block boundary");
        wrong(&e[..HEAD + 2 * block], "last block missing");
        wrong(&e[..e.len() - 1], "cut");
        wrong(&e[..HEAD], "only the header");
        wrong(&e[..10], "half a header");
        let mut swapped = e[..HEAD].to_vec();
        swapped.extend(&e[HEAD + block..HEAD + 2 * block]);
        swapped.extend(&e[HEAD..HEAD + block]);
        swapped.extend(&e[HEAD + 2 * block..]);
        wrong(&swapped, "two blocks swapped");
        let mut dropped = e[..HEAD].to_vec();
        dropped.extend(&e[HEAD + block..]);
        wrong(&dropped, "first block removed");
    }
}
