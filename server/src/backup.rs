//! Backups: one SQLite file (`.sbk`) made with VACUUM INTO from the live database, with the memories
//! and, if asked, the attachments inside it (`sbk_files`), and never a secret: no login sessions, no
//! push subscriptions, no vapid.key, no browser profiles, no .env. A download is always encrypted
//! (`.sbk.enc`, AES-256-GCM in 1 MiB blocks, key from PBKDF2). Files are 0600 in a 0700 folder.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use crate::telegram::at;

/// One backup, upload or restore at a time: the scheduler and the routes share it.
pub static BUSY: AtomicBool = AtomicBool::new(false);
pub const KINDS: [&str; 4] = ["auto", "manual", "pre-restore", "uploaded"];
const GIB: u64 = 1 << 30;

/// Table name -> its column names, sorted.
pub type Schema = BTreeMap<String, Vec<String>>;
/// The tables of this binary, and its triggers and views as `type:name`.
pub type Known = (Schema, BTreeSet<String>);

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

/// A regular file with a single link: a hard link could bring in a file from elsewhere.
fn single(st: &libc::stat) -> bool {
    st.st_mode & libc::S_IFMT == libc::S_IFREG && st.st_nlink == 1
}

/// The folders of `rel` (a backup path) under `data`, opened one at a time without following a link.
fn open_parent<'a>(data: &Path, rel: &'a str) -> std::io::Result<(std::os::fd::OwnedFd, &'a str)> {
    let (dirs, name) = rel.rsplit_once('/').map_or(("", rel), |(d, n)| (d, n));
    let dirs: Vec<&str> = dirs.split('/').filter(|d| !d.is_empty()).collect();
    Ok((at::walk(data, &dirs, false)?, name))
}

/// The files a backup takes, with their sizes: regular, single-link files reached without
/// following a link at any level (a Bot could put one in place of `attachments`).
fn files(data: &Path, bots: &[String], attachments: bool) -> Vec<(String, u64)> {
    let mut rels = vec!["USER.md".to_string()];
    for id in bots.iter().filter(|id| valid_id(id)) {
        rels.push(format!("bots/{id}/MEMORY.md"));
        if !attachments {
            continue;
        }
        let Ok(att) = at::walk(data, &["bots", id, "attachments"], false) else { continue };
        for a in at::names(&att) {
            match at::stat(&att, &a) {
                Ok(st) if at::is_dir(&st) => {
                    let Ok(sub) = at::dir(&att, &a, false) else { continue };
                    rels.extend(at::names(&sub).into_iter().map(|b| format!("bots/{id}/attachments/{a}/{b}")));
                }
                _ => rels.push(format!("bots/{id}/attachments/{a}")),
            }
        }
    }
    rels.into_iter()
        .filter(|rel| valid_path(rel))
        .filter_map(|rel| {
            let (d, n) = open_parent(data, &rel).ok()?;
            let st = at::stat(&d, n).ok().filter(single)?;
            Some((rel, st.st_size as u64))
        })
        .collect()
}

/// A file of `files`, checked again on the open file. `InvalidData`: no longer a single regular file.
fn read_file(data: &Path, rel: &str) -> std::io::Result<Vec<u8>> {
    let (d, n) = open_parent(data, rel)?;
    let mut f = at::file(&d, n, libc::O_RDONLY)?;
    let m = f.metadata()?;
    if !m.is_file() || std::os::unix::fs::MetadataExt::nlink(&m) != 1 {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "not a single regular file"));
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
    let need = db_size.max(0) as u64 + files.iter().map(|f| f.1).sum::<u64>();
    if !room(disk(dir), need, 2) {
        return Err("disk_low");
    }
    let tmp = dir.join(format!(".tmp-{}", crate::random_hex(8)));
    let r = (|| {
        new_file(&tmp).map_err(io)?;
        live.execute("VACUUM INTO ?1", [tmp.to_str().ok_or("io")?]).map_err(io)?;
        drop(live);
        let mut c = Connection::open(&tmp).map_err(io)?;
        // secure_delete: the sessions, subscriptions and signed webhooks (their HMAC secret is in clear) are overwritten,
        // not left in free pages. An unsigned webhook keeps only its token's hash: it stays.
        c.execute_batch(
            "PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON;
             DELETE FROM push_subs; DELETE FROM sessions; DELETE FROM webhooks WHERE secret IS NOT NULL;
             CREATE TABLE sbk_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE sbk_files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, sha256 TEXT NOT NULL, data BLOB NOT NULL);",
        )
        .map_err(io)?;
        let schema = serde_json::to_string(&schema_of(&c).map_err(io)?).map_err(io)?;
        let t = c.transaction().map_err(io)?;
        for (rel, _) in &files {
            let bytes = match read_file(data, rel) {
                Ok(d) => d,
                // Removed or swapped for a link or another file meanwhile: left out.
                Err(e) if e.kind() == std::io::ErrorKind::NotFound || e.kind() == std::io::ErrorKind::InvalidData || e.raw_os_error() == Some(libc::ELOOP) || e.raw_os_error() == Some(libc::ENOTDIR) => {
                    eprintln!("backup: {rel} left out ({e})");
                    continue;
                }
                Err(e) => return Err(io(e)),
            };
            t.execute("INSERT INTO sbk_files (path, size, sha256, data) VALUES (?, ?, ?, ?)", params![rel, bytes.len() as i64, hex_sha256(&bytes), bytes]).map_err(io)?;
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

/// Interrupts the queries of `c` after `secs`, unless dropped first: a hostile file can't hold a thread.
pub struct Deadline(#[allow(dead_code)] std::sync::mpsc::Sender<()>);

pub fn deadline(c: &Connection, secs: u64) -> Deadline {
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let h = c.get_interrupt_handle();
    std::thread::spawn(move || {
        if rx.recv_timeout(std::time::Duration::from_secs(secs)) == Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
            h.interrupt();
        }
    });
    Deadline(tx)
}

/// A backup file, maybe not ours, opened read only with SQLite's defenses: no schema function with
/// side effects, defensive mode, no view at all (one could run forever where a table is read), and
/// `sbk_meta` and `sbk_files` plain tables. Triggers never run on reads.
fn open_backup(p: &Path) -> rusqlite::Result<Connection> {
    let c = Connection::open_with_flags(p, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    c.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    c.execute_batch("PRAGMA trusted_schema = OFF")?;
    let sql = "SELECT (SELECT count(*) FROM sqlite_master WHERE type = 'view'),
                      (SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name IN ('sbk_meta', 'sbk_files') AND sql LIKE 'CREATE TABLE %')";
    match c.query_row(sql, [], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
        (0, 2) => Ok(c),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

/// One backup file of `dir`, if `name` is one and is a regular file there.
pub fn item(dir: &Path, name: &str) -> Option<Item> {
    let (created_at, kind, encrypted) = parse_name(name)?;
    let path = dir.join(name);
    let m = fs::symlink_metadata(&path).ok().filter(|m| m.is_file())?;
    let attachments = !encrypted
        && open_backup(&path)
            .and_then(|c| {
                let _d = deadline(&c, 2);
                c.query_row("SELECT value FROM sbk_meta WHERE key = 'attachments'", [], |r| r.get::<_, String>(0))
            })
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

// Restore. `check` is the dry run; `prepare` stages the files in DATA_DIR/restore/new and writes the
// journal restore/plan.json; `apply_pending` swaps them in at the next start, before the database opens,
// and rolls back if the new database doesn't open.

/// A private copy of a backup in `dir/.staging`, decrypted; removed when dropped.
pub struct Staged(pub PathBuf);

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Copies backup `name` of `dir` to `dir/.staging`, decrypting a `.enc` one: what is checked and
/// restored is this copy, which nobody else changes. Errors: `not_found`, `wrong_passphrase_or_damaged`, `io`.
pub fn stage_copy(dir: &Path, name: &str, pass: Option<&str>) -> Result<Staged, &'static str> {
    let it = item(dir, name).ok_or("not_found")?;
    let staging = dir.join(".staging");
    ensure_dir(&staging).map_err(io)?;
    let s = Staged(staging.join(format!("{}.sbk", crate::random_hex(8))));
    let mut out = new_file(&s.0).map_err(io)?;
    let src = fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW).open(dir.join(name)).map_err(io)?;
    let r = if it.encrypted { decrypt(std::io::BufReader::new(src), &mut out, pass.unwrap_or_default()) } else { std::io::copy(&mut &src, &mut out).map(|_| ()) };
    match r.and_then(|_| out.sync_all()) {
        Ok(()) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => Err("wrong_passphrase_or_damaged"),
        Err(e) => Err(io(e)),
    }
}

/// Triggers and views by name.
fn objects_of(c: &Connection) -> rusqlite::Result<BTreeSet<String>> {
    c.prepare("SELECT type || ':' || name FROM sqlite_master WHERE type IN ('trigger', 'view')")?.query_map([], |r| r.get(0))?.collect()
}

/// What this binary's database holds: tables with their columns, triggers and views. From a new
/// empty database in `tmp_dir`, once.
pub fn known(tmp_dir: &Path) -> Result<&'static Known, &'static str> {
    static KNOWN: std::sync::OnceLock<Known> = std::sync::OnceLock::new();
    if let Some(k) = KNOWN.get() {
        return Ok(k);
    }
    ensure_dir(tmp_dir).map_err(io)?;
    let p = tmp_dir.join(format!("known-{}.sqlite", crate::random_hex(8)));
    let r = crate::db::Db::open(&p).map_err(io).and_then(|db| {
        drop(db);
        let c = Connection::open(&p).map_err(io)?;
        Ok((schema_of(&c).map_err(io)?, objects_of(&c).map_err(io)?))
    });
    for ext in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(format!("{}{ext}", p.display()));
    }
    let k = r?;
    Ok(KNOWN.get_or_init(|| k))
}

/// Why a staged backup can't be restored, whatever the server is doing: `damaged` or `newer_schema`.
fn verify(c: &Connection, known: &Known) -> Result<(), &'static str> {
    integrity(c).map_err(|_| "damaged")?;
    let format: String = c.query_row("SELECT value FROM sbk_meta WHERE key = 'format'", [], |r| r.get(0)).map_err(|_| "damaged")?;
    if format != "1" {
        return Err("damaged");
    }
    let schema = schema_of(c).map_err(|_| "damaged")?;
    let newer = schema.iter().any(|(t, cols)| known.0.get(t).is_none_or(|k| cols.iter().any(|col| !k.contains(col))));
    if newer || !objects_of(c).map_err(|_| "damaged")?.is_subset(&known.1) {
        return Err("newer_schema");
    }
    let bots: BTreeSet<String> = c.prepare("SELECT id FROM bots").and_then(|mut s| s.query_map([], |r| r.get(0))?.collect()).map_err(|_| "damaged")?;
    // A Bot's id becomes a folder name under DATA_DIR/bots.
    if !bots.iter().all(|id| valid_id(id)) {
        return Err("damaged");
    }
    let mut s = c.prepare("SELECT path, size, sha256, data FROM sbk_files").map_err(|_| "damaged")?;
    let mut rows = s.query([]).map_err(|_| "damaged")?;
    while let Some(r) = rows.next().map_err(|_| "damaged")? {
        let row = || -> rusqlite::Result<(String, i64, String, Vec<u8>)> { Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)) };
        let (path, size, sha, data) = row().map_err(|_| "damaged")?;
        let bot_ok = path.split('/').nth(1).is_none_or(|id| path == "USER.md" || bots.contains(id));
        if !valid_path(&path) || !bot_ok || size != data.len() as i64 || sha != hex_sha256(&data) {
            return Err("damaged");
        }
    }
    Ok(())
}

fn count(c: &Connection, sql: &str) -> i64 {
    c.query_row(sql, [], |r| r.get(0)).unwrap_or(0)
}

/// The dry run of restoring the staged copy `p` over the live database `live`. Changes nothing.
/// `{ok, createdAt, commit, attachments, counts, diff, neutralize, disk, blockers}`; the caller adds
/// the blockers of the running server (`busy`, `update`).
pub fn check(p: &Path, live: &Path, known: &Known, disk: Option<(u64, u64)>) -> serde_json::Value {
    let mut blockers = vec![];
    let size = fs::metadata(p).map_or(0, |m| m.len());
    if !room(disk, size, 3) {
        blockers.push("disk_low");
    }
    let disk = serde_json::json!({ "need": size.saturating_mul(3).saturating_add(GIB), "free": disk.map_or(0, |d| d.0) });
    let c = open_backup(p).map_err(|_| "damaged").and_then(|c| {
        // Checking a 2 GiB file takes well under this.
        let d = deadline(&c, 600);
        verify(&c, known).map(|_| (c, d))
    });
    let (c, _d) = match c {
        Ok(c) => c,
        Err(b) => {
            blockers.push(b);
            return serde_json::json!({ "ok": false, "createdAt": 0, "commit": "", "attachments": false, "counts": {}, "diff": {}, "neutralize": {}, "disk": disk, "blockers": blockers });
        }
    };
    let meta = |k: &str| c.query_row("SELECT value FROM sbk_meta WHERE key = ?", [k], |r| r.get::<_, String>(0)).unwrap_or_default();
    let bots = |c: &Connection| -> BTreeMap<String, String> { c.prepare("SELECT id, name FROM bots").and_then(|mut s| s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()).unwrap_or_default() };
    let (mine, theirs) = (bots(&c), Connection::open_with_flags(live, OpenFlags::SQLITE_OPEN_READ_ONLY).map(|l| (bots(&l), count(&l, "SELECT count(*) FROM messages"))).unwrap_or_default());
    let names = |a: &BTreeMap<String, String>, b: &BTreeMap<String, String>| a.iter().filter(|(id, _)| !b.contains_key(*id)).map(|(_, n)| n.clone()).collect::<Vec<_>>();
    let messages = count(&c, "SELECT count(*) FROM messages");
    serde_json::json!({
        "ok": blockers.is_empty(),
        "createdAt": meta("created_at").parse::<i64>().unwrap_or(0),
        "commit": meta("commit"),
        "attachments": meta("attachments") == "1",
        "counts": {
            "bots": mine.len(), "messages": messages, "tasks": count(&c, "SELECT count(*) FROM tasks"),
            "routines": count(&c, "SELECT count(*) FROM routines"),
            "memories": count(&c, "SELECT count(*) FROM sbk_files WHERE path LIKE '%MEMORY.md' OR path = 'USER.md'"),
            "files": count(&c, "SELECT count(*) FROM sbk_files WHERE path LIKE 'bots/%/attachments/%'"),
            "bytes": count(&c, "SELECT coalesce(sum(size), 0) FROM sbk_files"),
        },
        "diff": { "botsAdded": names(&mine, &theirs.0), "botsRemoved": names(&theirs.0, &mine), "messages": messages - theirs.1 },
        "neutralize": {
            "queuedTasks": count(&c, "SELECT count(*) FROM tasks WHERE status IN ('queued', 'running')"),
            "queuedMessages": count(&c, "SELECT count(*) FROM messages WHERE status IN ('queued', 'running')"),
            "telegramPending": count(&c, "SELECT count(*) FROM telegram_out WHERE state IN ('pending', 'sending')"),
            "telegramIn": count(&c, "SELECT count(*) FROM telegram_in WHERE done = 0"),
        },
        "disk": disk,
        "blockers": blockers,
    })
}

#[derive(Serialize, serde::Deserialize, Default)]
pub struct Plan {
    /// staged, swapping, swapped, then done, rolled_back or rollback_failed.
    pub phase: String,
    pub source: String,
    pub at: i64,
    /// (target, new or none, previous), relative to DATA_DIR, in order.
    pub moves: Vec<(String, Option<String>, String)>,
    /// How many moves are complete.
    pub done: usize,
    /// Starts that tried to open the swapped-in database.
    pub tries: u32,
    pub error: Option<String>,
    pub finished_at: Option<i64>,
}

pub fn plan_path(data: &Path) -> PathBuf {
    data.join("restore/plan.json")
}

pub fn read_plan(data: &Path) -> Option<Plan> {
    serde_json::from_str(&fs::read_to_string(plan_path(data)).ok()?).ok()
}

/// tmp + fsync + rename: a crash leaves the old journal or the new one, never half of one.
fn save_plan(data: &Path, plan: &Plan) -> std::io::Result<()> {
    let p = plan_path(data);
    let tmp = p.with_extension("tmp");
    let _ = fs::remove_file(&tmp);
    let mut f = new_file(&tmp)?;
    f.write_all(&serde_json::to_vec(plan)?)?;
    f.sync_all()?;
    fs::rename(&tmp, &p)?;
    fs::File::open(p.parent().unwrap())?.sync_all()
}

/// A restore waits for the next start.
pub fn pending(data: &Path) -> bool {
    // rollback_failed too: restore/prev may hold the only copy of some files, a new restore would clear it.
    read_plan(data).is_some_and(|p| ["staged", "swapping", "swapped", "rollback_failed"].contains(&p.phase.as_str()))
}

/// Stages the checked copy `p` of backup `source` for the next start: the database without the
/// backup's own tables, and its files written only under a new `DATA_DIR/restore/new`. The caller
/// made the pre-restore backup and holds BUSY.
pub fn prepare(p: &Path, data: &Path, source: &str) -> Result<(), &'static str> {
    if pending(data) {
        return Err("pending");
    }
    let root = data.join("restore");
    ensure_dir(&root).map_err(io)?;
    for d in ["new", "prev"] {
        let _ = fs::remove_dir_all(root.join(d));
    }
    let _ = fs::remove_file(plan_path(data));
    fs::DirBuilder::new().mode(0o700).create(root.join("new")).map_err(io)?;
    let new = root.join("new").canonicalize().map_err(io)?;
    let db = new.join("app.sqlite");
    std::io::copy(&mut fs::File::open(p).map_err(io)?, &mut new_file(&db).map_err(io)?).map_err(io)?;
    let c = Connection::open(&db).map_err(io)?;
    c.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true).map_err(io)?;
    c.execute_batch("PRAGMA trusted_schema = OFF; PRAGMA journal_mode = DELETE;").map_err(io)?;
    // Triggers and views are code: never the backup's. Db::open makes this version's at the next start.
    let code: Vec<(String, String)> = c.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'view')").and_then(|mut s| s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()).map_err(io)?;
    for (kind, name) in code {
        c.execute(&format!("DROP {kind} \"{}\"", name.replace('"', "\"\"")), []).map_err(io)?;
    }
    let attachments = c.query_row("SELECT value FROM sbk_meta WHERE key = 'attachments'", [], |r| r.get::<_, String>(0)).map_err(io)? == "1";
    let bots: Vec<String> = c.prepare("SELECT id FROM bots").and_then(|mut s| s.query_map([], |r| r.get(0))?.collect()).map_err(io)?;
    let mut paths = vec![];
    {
        let mut s = c.prepare("SELECT path, data FROM sbk_files").map_err(io)?;
        let mut rows = s.query([]).map_err(io)?;
        while let Some(r) = rows.next().map_err(io)? {
            let (path, bytes): (String, Vec<u8>) = (r.get(0).map_err(io)?, r.get(1).map_err(io)?);
            if !valid_path(&path) {
                return Err("damaged");
            }
            // Only the validated parts, made by us under a folder we just made empty.
            let target = new.join(&path);
            fs::DirBuilder::new().recursive(true).mode(0o700).create(target.parent().unwrap()).map_err(io)?;
            let mut f = new_file(&target).map_err(io)?;
            f.write_all(&bytes).and_then(|_| f.sync_all()).map_err(io)?;
            paths.push(path);
        }
    }
    c.execute_batch("DROP TABLE sbk_meta; DROP TABLE sbk_files; VACUUM;").map_err(io)?;
    integrity(&c)?;
    drop(c);
    fs::File::open(&db).and_then(|f| f.sync_all()).map_err(io)?;
    let mv = |t: &str, n: bool| (t.to_string(), n.then(|| format!("restore/new/{t}")), format!("restore/prev/{t}"));
    let mut moves = vec![mv("app.sqlite", true), mv("app.sqlite-wal", false), mv("app.sqlite-shm", false)];
    moves.extend(paths.iter().filter(|p| !p.contains("/attachments/")).map(|p| mv(p, true)));
    if attachments {
        for id in bots.iter().filter(|id| valid_id(id)) {
            fs::DirBuilder::new().recursive(true).mode(0o700).create(new.join(format!("bots/{id}/attachments"))).map_err(io)?;
            moves.push(mv(&format!("bots/{id}/attachments"), true));
        }
    }
    let plan = Plan { phase: "staged".into(), source: source.into(), at: crate::db::now(), moves, ..Default::default() };
    save_plan(data, &plan).map_err(io)?;
    eprintln!("backup: restore of {source} staged for the next start");
    Ok(())
}

/// The jobs and messages of the backup's past never run again (they may have run since), and its
/// Telegram messages are never sent again nor its updates handled again; old pauses are gone. An approval for a whole
/// request ends: the user may have withdrawn it since. The routines since then may have run: none counts as missed.
fn neutralize(c: &Connection) -> rusqlite::Result<()> {
    let t = c.unchecked_transaction()?;
    t.execute("UPDATE tasks SET status = 'cancelled', error = 'Cancelled by a restore.', finished_at = ? WHERE status IN ('queued', 'running')", [crate::db::now()])?;
    t.execute(&format!("UPDATE messages SET question = json_set(question, '$.revokedAt', ?1) WHERE {}", crate::db::GRANT), [crate::db::now()])?;
    t.execute("UPDATE routines SET enabled = 0 WHERE once_at <= ?", [crate::db::now()])?;
    t.execute_batch(
        "UPDATE routines SET check_error = 'Restored from a backup, approve it again: ' || check_cmd, check_cmd = NULL, check_hash = NULL WHERE check_cmd IS NOT NULL;
         UPDATE messages SET status = 'done' WHERE status IN ('queued', 'running');
         UPDATE meetings SET state = 'interrupted', reason = 'Ended by a restore', ended_at = created_at WHERE state = 'running';
         UPDATE telegram_out SET state = 'uncertain' WHERE state IN ('pending', 'sending');
         UPDATE telegram_in SET done = 1 WHERE done = 0;
         UPDATE notes SET state = 'missed' WHERE state = 'sent' AND next_id IS NULL;
         DELETE FROM kv WHERE key LIKE 'pause:%' OR key IN ('cron_minute', 'set:night_mode', 'set:meeting_auto', 'set:guard_mode');",
    )?;
    t.commit()
}

/// The logins and push subscriptions of this machine, from the database the restore replaced: the
/// user stays logged in. Best effort: without them the user logs in again.
fn keep_logins(c: &Connection, prev: &Path) {
    if !prev.exists() {
        return;
    }
    let r = (|| -> rusqlite::Result<()> {
        c.execute("ATTACH DATABASE ?1 AS prev", [prev.to_string_lossy()])?;
        let t = c.unchecked_transaction()?;
        for table in ["sessions", "push_subs"] {
            let cols: Vec<String> = t
                .prepare("SELECT name FROM pragma_table_info(?1, 'main') WHERE name IN (SELECT name FROM pragma_table_info(?1, 'prev'))")?
                .query_map([table], |r| r.get(0))?
                .collect::<Result<_, _>>()?;
            if !cols.is_empty() {
                let cols = cols.iter().map(|c| format!("\"{c}\"")).collect::<Vec<_>>().join(", ");
                t.execute(&format!("INSERT OR IGNORE INTO main.{table} ({cols}) SELECT {cols} FROM prev.{table}"), [])?;
            }
        }
        t.commit()?;
        c.execute("DETACH DATABASE prev", []).map(|_| ())
    })();
    if let Err(e) = r {
        eprintln!("backup: logins not kept after the restore: {e}");
    }
}

/// Opens the swapped-in database like a start does, then neutralizes it and keeps the logins.
fn open_new(data: &Path) -> Result<(), &'static str> {
    let db = data.join("app.sqlite");
    drop(crate::db::Db::open(&db).map_err(|_| "open")?);
    let c = Connection::open(&db).map_err(|_| "open")?;
    integrity(&c)?;
    neutralize(&c).map_err(|_| "neutralize")?;
    keep_logins(&c, &data.join("restore/prev/app.sqlite"));
    Ok(())
}

fn exists(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok()
}

fn remove(p: &Path) -> std::io::Result<()> {
    if fs::symlink_metadata(p)?.is_dir() { fs::remove_dir_all(p) } else { fs::remove_file(p) }
}

/// Moves `target -> prev` and `new -> target`, one move at a time, the journal saved after each.
fn swap(data: &Path, plan: &mut Plan) -> std::io::Result<()> {
    plan.phase = "swapping".into();
    save_plan(data, plan)?;
    for i in plan.done..plan.moves.len() {
        step(data, &plan.moves[i])?;
        plan.done = i + 1;
        save_plan(data, plan)?;
    }
    plan.phase = "swapped".into();
    save_plan(data, plan)
}

fn step(data: &Path, (t, n, p): &(String, Option<String>, String)) -> std::io::Result<()> {
    let (t, p) = (data.join(t), data.join(p));
    if exists(&t) {
        fs::create_dir_all(p.parent().unwrap())?;
        fs::rename(&t, &p)?;
    }
    if let Some(n) = n {
        fs::create_dir_all(t.parent().unwrap())?;
        fs::rename(data.join(n), &t)?;
    }
    Ok(())
}

/// Puts back what the moves took, last first. A move is complete if counted as done, or if its
/// new file is gone; then what is at its target is new and goes. True if all went back.
fn roll_back(data: &Path, plan: &Plan) -> bool {
    // The database is put back last: none in prev means nothing is left to put back, and what is in place is all we have.
    if plan.moves.first().is_some_and(|(_, _, p)| !exists(&data.join(p))) {
        return true;
    }
    let mut ok = true;
    for (i, (t, n, p)) in plan.moves.iter().enumerate().take(plan.done + 1).rev() {
        let (t, p) = (data.join(t), data.join(p));
        // shortcut: a WAL already put back is removed by a rollback killed before the database's turn, two renames later.
        let complete = n.as_ref().map_or(i < plan.done, |n| !exists(&data.join(n)));
        let r = (|| {
            if complete && exists(&t) {
                // Back where it came from, not deleted: a rollback that is done again then leaves the old one alone.
                match n {
                    Some(n) => fs::rename(&t, data.join(n))?,
                    None => remove(&t)?,
                }
            }
            if exists(&p) {
                fs::rename(&p, &t)?;
            }
            Ok::<_, std::io::Error>(())
        })();
        if let Err(e) = r {
            eprintln!("backup: can't put back {}: {e}", t.display());
            ok = false;
        }
    }
    ok
}

/// At start, before anything opens the database: applies a staged restore, or finishes or rolls
/// back one a crash or kill interrupted. True when a restore was applied now. Without a journal it
/// does nothing.
pub fn apply_pending(data: &Path) -> bool {
    let Some(mut plan) = read_plan(data) else { return false };
    let safe = |s: &str| !s.is_empty() && Path::new(s).components().all(|c| matches!(c, std::path::Component::Normal(_)));
    if !plan.moves.iter().all(|(t, n, p)| safe(t) && safe(p) && n.as_deref().is_none_or(safe)) {
        eprintln!("backup: restore journal not valid, ignored");
        return false;
    }
    let error = match plan.phase.as_str() {
        "staged" => match swap(data, &mut plan) {
            Ok(()) => None,
            Err(e) => Some(io(e)),
        },
        // Killed while moving files: back to how it was.
        "swapping" => Some("interrupted"),
        "swapped" => None,
        _ => return false,
    };
    let error = error.or_else(|| {
        // A start that dies opening it (a panic, an abort) doesn't loop: the third try rolls back.
        plan.tries += 1;
        if plan.tries > 2 {
            return Some("open");
        }
        if let Err(e) = save_plan(data, &plan) {
            return Some(io(e));
        }
        std::panic::catch_unwind(|| open_new(data)).unwrap_or(Err("open")).err()
    });
    plan.finished_at = Some(crate::db::now());
    match error {
        None => {
            plan.phase = "done".into();
            eprintln!("backup: restored {}", plan.source);
        }
        Some(e) => {
            let ok = roll_back(data, &plan);
            plan.phase = if ok { "rolled_back" } else { "rollback_failed" }.into();
            plan.error = Some(e.into());
            eprintln!("backup: restore of {} failed ({e}), {}", plan.source, if ok { "previous data back" } else { "ROLLBACK INCOMPLETE: see DATA_DIR/restore/prev" });
        }
    }
    // The journal first: cleared under one that still says "swapped", a failed next start would roll back onto nothing.
    match save_plan(data, &plan) {
        Ok(()) if plan.phase != "rollback_failed" => {
            for d in ["new", "prev"] {
                let _ = fs::remove_dir_all(data.join("restore").join(d));
            }
        }
        Ok(()) => {}
        Err(e) => eprintln!("backup: can't save the restore journal: {e}"),
    }
    plan.phase == "done"
}

// The routes, all for the logged-in user only (the middleware already refused other sites and
// unknown Hosts), and the scheduler. Errors: `{error, code}`; logs name files and sizes, never a
// passphrase.

use crate::{user_only, AppState, User};
use axum::body::{Body, Bytes};
use axum::extract::{Path as UrlPath, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde_json::json;
use std::sync::atomic::Ordering;

/// BACKUP_DIR, set at start.
pub static DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
/// The last backup failed: a warning in /api/health.
pub static FAILED: AtomicBool = AtomicBool::new(false);
/// `backup:last_error` in `kv` holds the position here, plus 1.
const ERRORS: [&str; 3] = ["disk_low", "io", "integrity"];
const MAX_UPLOAD: u64 = 2 * GIB;

fn dir() -> &'static Path {
    DIR.get().expect("BACKUP_DIR set at start")
}

/// An error answer: status, stable code, short text.
struct Fail(StatusCode, &'static str, &'static str);

impl IntoResponse for Fail {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.2, "code": self.1 }))).into_response()
    }
}

fn fail(status: StatusCode, code: &'static str, text: &'static str) -> Fail {
    Fail(status, code, text)
}

fn failed(code: &'static str) -> Fail {
    match code {
        "disk_low" => fail(StatusCode::INSUFFICIENT_STORAGE, code, "Not enough free disk space."),
        "not_found" => fail(StatusCode::NOT_FOUND, code, "Backup not found."),
        "wrong_passphrase_or_damaged" => fail(StatusCode::BAD_REQUEST, code, "Wrong passphrase, or the file is damaged."),
        "busy" => fail(StatusCode::CONFLICT, code, "Another backup or restore is running. Try again in a moment."),
        "update" => fail(StatusCode::CONFLICT, code, "An update is being prepared or installed."),
        "pending" => fail(StatusCode::CONFLICT, code, "A restore is already waiting for the restart."),
        _ => fail(StatusCode::INTERNAL_SERVER_ERROR, code, "The backup failed. See the server log."),
    }
}

/// Holds BUSY until dropped.
struct Busy;

impl Busy {
    fn take() -> Result<Busy, Fail> {
        if BUSY.swap(true, Ordering::SeqCst) { Err(failed("busy")) } else { Ok(Busy) }
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, Fail> {
    tokio::task::spawn_blocking(f).await.map_err(|_| failed("io"))
}

fn deploying() -> bool {
    crate::update::get().is_some_and(|u| u.deploying())
}

fn record(db: &crate::db::Db, r: &Result<Item, &'static str>) {
    db.set_kv("backup:last_at", crate::db::now());
    db.set_kv("backup:last_ok", r.is_ok() as i64);
    match r {
        Ok(_) => db.del_kv("backup:last_error"),
        Err(e) => db.set_kv("backup:last_error", ERRORS.iter().position(|x| x == e).map_or(0, |i| i as i64 + 1)),
    }
    FAILED.store(r.is_err(), Ordering::Relaxed);
}

/// A backup now, recorded for the app and /api/health; retention after a scheduled one. The caller holds BUSY.
fn run(app: &crate::runner::App, kind: &'static str) -> Result<Item, &'static str> {
    let data = &app.cfg.data_dir;
    let r = create(&data.join("app.sqlite"), data, dir(), kind, crate::settings::get(&app.db, "backup_attachments") == 1, crate::health::disk);
    if kind != "pre-restore" {
        record(&app.db, &r);
    }
    if r.is_ok() && kind == "auto" {
        retention(dir(), crate::settings::get(&app.db, "backup_keep") as usize);
    }
    r
}

/// A scheduled backup is due: `hours` (0 = off) since the last one, or there never was one.
fn due(last: Option<i64>, hours: i64, now: i64) -> bool {
    hours > 0 && last.is_none_or(|l| now - l >= hours * 3_600_000)
}

/// At start and then every 10 minutes: a scheduled backup if one is due. The time of the last one
/// is in the database, so a restart doesn't make another.
pub fn start(app: AppState) {
    FAILED.store(app.db.kv("backup:last_ok") == Some(0), Ordering::Relaxed);
    tokio::spawn(async move {
        loop {
            if due(app.db.kv("backup:last_at"), crate::settings::get(&app.db, "backup_hours"), crate::db::now())
                && let Ok(b) = Busy::take()
            {
                let app = app.clone();
                let _ = blocking(move || {
                    let _b = b;
                    run(&app, "auto")
                })
                .await;
            }
            tokio::time::sleep(std::time::Duration::from_secs(600)).await;
        }
    });
}

pub async fn list_backups(State(app): State<AppState>, Extension(user): Extension<User>) -> Response {
    if let Err(e) = user_only(user) {
        return e.into_response();
    }
    let v = blocking(move || {
        let db = &app.db;
        let (at, hours) = (db.kv("backup:last_at"), crate::settings::get(db, "backup_hours"));
        let restore = read_plan(&app.cfg.data_dir).filter(|p| p.finished_at.is_some());
        let disk = crate::health::disk(dir()).unwrap_or_default();
        json!({
            "dir": dir().file_name().map(|n| n.to_string_lossy()),
            "items": list(dir()),
            "last": { "at": at, "ok": db.kv("backup:last_ok").map(|v| v == 1), "error": db.kv("backup:last_error").and_then(|i| ERRORS.get((i - 1) as usize)) },
            "next": (hours > 0).then(|| at.map_or(crate::db::now(), |l| l + hours * 3_600_000)),
            "lastRestore": restore.map(|p| json!({ "at": p.finished_at, "ok": p.phase == "done", "error": p.error, "source": p.source })),
            "disk": { "free": disk.0, "total": disk.1 },
        })
    })
    .await;
    v.map(|v| Json(v).into_response()).unwrap_or_else(|e| e.into_response())
}

pub async fn create_backup(State(app): State<AppState>, Extension(user): Extension<User>) -> Response {
    if let Err(e) = user_only(user) {
        return e.into_response();
    }
    let b = match Busy::take() {
        Ok(b) => b,
        Err(e) => return e.into_response(),
    };
    match blocking(move || {
        let _b = b;
        run(&app, "manual")
    })
    .await
    {
        Ok(Ok(it)) => (StatusCode::CREATED, Json(json!({ "item": it }))).into_response(),
        Ok(Err(code)) => failed(code).into_response(),
        Err(e) => e.into_response(),
    }
}

/// The raw file as the body, streamed to disk: `.sbk` or `.sbk.enc`, told apart by its first bytes.
pub async fn upload(Extension(user): Extension<User>, headers: HeaderMap, body: Body) -> Response {
    if let Err(e) = user_only(user) {
        return e.into_response();
    }
    if deploying() {
        return failed("update").into_response();
    }
    let _b = match Busy::take() {
        Ok(b) => b,
        Err(e) => return e.into_response(),
    };
    let len = headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()?.parse::<u64>().ok());
    if len.is_some_and(|l| l > MAX_UPLOAD) {
        return fail(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "Backups up to 2 GiB.").into_response();
    }
    if !room(crate::health::disk(dir()), len.unwrap_or(MAX_UPLOAD), 3) {
        return failed("disk_low").into_response();
    }
    let tmp = dir().join(format!(".upload-{}", crate::random_hex(8)));
    let r = save_upload(&tmp, body).await;
    if r.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    match r {
        Ok(name) => {
            eprintln!("backup: {name} uploaded");
            (StatusCode::CREATED, Json(json!({ "item": item(dir(), &name) }))).into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn save_upload(tmp: &Path, body: Body) -> Result<String, Fail> {
    use tokio_stream::StreamExt;
    let mut f = new_file(tmp).map_err(|e| failed(io(e)))?;
    let (mut n, mut head) = (0u64, Vec::with_capacity(16));
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| fail(StatusCode::BAD_REQUEST, "upload", "The upload was cut."))?;
        n += chunk.len() as u64;
        if n > MAX_UPLOAD {
            return Err(fail(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "Backups up to 2 GiB."));
        }
        let missing = 16usize.saturating_sub(head.len()).min(chunk.len());
        head.extend_from_slice(&chunk[..missing]);
        tokio::task::block_in_place(|| f.write_all(&chunk)).map_err(|e| failed(io(e)))?;
    }
    tokio::task::block_in_place(|| f.sync_all()).map_err(|e| failed(io(e)))?;
    let ext = if head.starts_with(b"SQLite format 3\0") {
        ".sbk"
    } else if head.starts_with(MAGIC) {
        ".sbk.enc"
    } else {
        return Err(fail(StatusCode::BAD_REQUEST, "not_a_backup", "This is not a SuperBot backup."));
    };
    let tmp = tmp.to_path_buf();
    blocking(move || publish(&tmp, dir(), "uploaded", ext)).await?.map_err(|e| failed(io(e)))
}

#[derive(serde::Deserialize)]
pub struct Req {
    passphrase: Option<String>,
    confirm: Option<String>,
}

/// The backup encrypted with `{passphrase}` (at least 12 characters), streamed; one uploaded
/// encrypted goes as it is.
pub async fn download(Extension(user): Extension<User>, UrlPath(name): UrlPath<String>, Json(b): Json<Req>) -> Response {
    if let Err(e) = user_only(user) {
        return e.into_response();
    }
    let Some(it) = item(dir(), &name) else { return failed("not_found").into_response() };
    let pass = b.passphrase.unwrap_or_default();
    if !it.encrypted && pass.chars().count() < MIN_PASSPHRASE {
        return fail(StatusCode::BAD_REQUEST, "weak_passphrase", "The passphrase needs at least 12 characters.").into_response();
    }
    let Ok(file) = fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW).open(dir().join(&name)) else { return failed("not_found").into_response() };
    let (tx, rx) = tokio::sync::mpsc::channel::<std::io::Result<Bytes>>(4);
    let filename = if it.encrypted { name.clone() } else { format!("{name}.enc") };
    tokio::task::spawn_blocking(move || {
        struct Out(tokio::sync::mpsc::Sender<std::io::Result<Bytes>>);
        impl Write for Out {
            fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
                self.0.blocking_send(Ok(Bytes::copy_from_slice(b))).map_err(|_| std::io::Error::other("download closed"))?;
                Ok(b.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let mut w = std::io::BufWriter::with_capacity(256 * 1024, Out(tx.clone()));
        let r = if it.encrypted { std::io::copy(&mut &file, &mut w).map(|_| ()) } else { encrypt(std::io::BufReader::new(&file), &mut w, &pass) };
        match r.and_then(|_| w.flush()) {
            Ok(()) => eprintln!("backup: {name} downloaded"),
            Err(e) => {
                eprintln!("backup: download of {name} stopped: {e}");
                let _ = tx.blocking_send(Err(e));
            }
        }
    });
    let headers = [
        (header::CONTENT_TYPE, "application/octet-stream".to_string()),
        (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{filename}\"")),
        (header::CACHE_CONTROL, "no-store".to_string()),
    ];
    (headers, Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx))).into_response()
}

/// The staged copy and its dry-run report, with the server's own blockers.
fn dry_run(app: &crate::runner::App, name: &str, pass: Option<&str>) -> Result<(Staged, serde_json::Value), &'static str> {
    let known = known(&dir().join(".staging"))?;
    let s = stage_copy(dir(), name, pass)?;
    let data = &app.cfg.data_dir;
    let mut r = check(&s.0, &data.join("app.sqlite"), known, crate::health::disk(data));
    let b = r["blockers"].as_array_mut().unwrap();
    for (on, code) in [(!app.is_idle(), "busy"), (deploying(), "update")] {
        if on {
            b.push(json!(code));
        }
    }
    r["ok"] = json!(b.is_empty());
    Ok((s, r))
}

pub async fn check_backup(State(app): State<AppState>, Extension(user): Extension<User>, UrlPath(name): UrlPath<String>, Json(b): Json<Req>) -> Response {
    if let Err(e) = user_only(user) {
        return e.into_response();
    }
    match blocking(move || dry_run(&app, &name, b.passphrase.as_deref()).map(|(_, r)| r)).await {
        Ok(Ok(r)) => Json(r).into_response(),
        Ok(Err(code)) => failed(code).into_response(),
        Err(e) => e.into_response(),
    }
}

/// `{passphrase?, confirm: <name>}`: checks again, makes a pre-restore backup, stages the restore,
/// then stops botd so the service manager starts it again and the restore is applied.
pub async fn restore(State(app): State<AppState>, Extension(user): Extension<User>, UrlPath(name): UrlPath<String>, Json(b): Json<Req>) -> Response {
    if let Err(e) = user_only(user) {
        return e.into_response();
    }
    if b.confirm.as_deref() != Some(name.as_str()) {
        return fail(StatusCode::BAD_REQUEST, "confirm", "Type the backup's name to confirm.").into_response();
    }
    let busy = match Busy::take() {
        Ok(b) => b,
        Err(e) => return e.into_response(),
    };
    let a = app.clone();
    let r = blocking(move || -> Result<Result<(), serde_json::Value>, &'static str> {
        let (s, report) = dry_run(&a, &name, b.passphrase.as_deref())?;
        if report["ok"] != json!(true) {
            return Ok(Err(report["blockers"].clone()));
        }
        let pre = run(&a, "pre-restore")?;
        eprintln!("backup: {} kept before the restore", pre.name);
        prepare(&s.0, &a.cfg.data_dir, &name)?;
        Ok(Ok(()))
    })
    .await;
    match r {
        Ok(Ok(Ok(()))) => {
            // BUSY stays taken until the exit: nothing else starts meanwhile.
            std::mem::forget(busy);
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                crate::stop_and_exit(&app).await;
            });
            (StatusCode::ACCEPTED, Json(json!({ "restarting": true }))).into_response()
        }
        Ok(Ok(Err(blockers))) => (StatusCode::CONFLICT, Json(json!({ "error": "The backup can't be restored now.", "code": "blocked", "blockers": blockers }))).into_response(),
        Ok(Err(code)) => failed(code).into_response(),
        Err(e) => e.into_response(),
    }
}

pub async fn delete_backup(Extension(user): Extension<User>, UrlPath(name): UrlPath<String>) -> Response {
    if let Err(e) = user_only(user) {
        return e.into_response();
    }
    // Never opens the file: a hostile one could stall that, and must still be deletable.
    if parse_name(&name).is_none() || !fs::symlink_metadata(dir().join(&name)).is_ok_and(|m| m.is_file()) {
        return failed("not_found").into_response();
    }
    match fs::remove_file(dir().join(&name)) {
        Ok(()) => {
            eprintln!("backup: {name} deleted");
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => failed(io(e)).into_response(),
    }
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
             INSERT INTO messages (bot_id, role, text, created_at) SELECT id, 'user', 'hello searchable', 1 FROM bots;
             INSERT INTO routines (id, bot_id, name, cron, instruction, created_at) SELECT 'r1', id, 'Daily', '* * * * *', 'check', 1 FROM bots;
             INSERT INTO webhooks (id, routine_id, token_hash, hint, secret, created_at) VALUES ('w1', 'r1', 'h1', 'abcd', 'MARKER-SECRET-hmac', 1), ('w2', 'r1', 'h2', 'ef01', NULL, 1);",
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
        // The recall index (spec 24) is derived: never in a backup.
        for f in ["recall.sqlite", "recall.sqlite-wal"] {
            fs::write(d.join(f), "MARKER-SECRET-recall").unwrap();
        }
        fs::write(d.join(".env"), "AUTH_PASSWORD=MARKER-SECRET-env").unwrap();
        std::os::unix::fs::symlink(d.join(".env"), b.join("attachments/link.txt")).unwrap();
        (d, bot)
    }

    fn mode(p: &Path) -> u32 {
        fs::metadata(p).unwrap().permissions().mode() & 0o777
    }

    /// ADR 0039: a backup, maybe someone else's, runs no command by itself, nor what had its only time in the past.
    #[test]
    fn a_restored_command_has_to_be_approved_again() {
        let (d, _) = data_dir("check-restored");
        let c = Connection::open(d.join("app.sqlite")).unwrap();
        c.execute_batch(
            "UPDATE routines SET run_condition = 'check', check_cmd = 'date', check_hash = 'h';
             INSERT INTO routines (id, bot_id, name, cron, instruction, created_at, once, once_at) SELECT 'past', id, 'P', '0 0 1 1 *', 'i', 1, 1, 5 FROM bots;
             INSERT INTO routines (id, bot_id, name, cron, instruction, created_at, once, once_at) SELECT 'next', id, 'N', '0 0 1 1 *', 'i', 1, 1, 9999999999999 FROM bots;",
        )
        .unwrap();
        drop(c);
        open_new(&d).unwrap();
        let db = crate::db::Db::open(&d.join("app.sqlite")).unwrap();
        let r = db.routine("r1").unwrap();
        assert_eq!((r.condition.as_str(), r.check_cmd, r.check_hash, r.enabled), ("check", None, None, true));
        assert_eq!(r.check_error.as_deref(), Some("Restored from a backup, approve it again: date"));
        assert_eq!((db.routine("past").unwrap().enabled, db.routine("next").unwrap().enabled), (false, true));
        let _ = fs::remove_dir_all(&d);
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
        assert_eq!((n("sessions"), n("push_subs"), n("messages"), n("bots"), n("webhooks")), (0, 0, 1, 1, 1));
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

    /// Every file under `d` but `skip` folders and SQLite's shared memory, with its sha256.
    fn hashes(d: &Path, skip: &[&str]) -> BTreeMap<String, String> {
        let mut out = BTreeMap::new();
        let mut todo = vec![d.to_path_buf()];
        while let Some(x) = todo.pop() {
            for e in fs::read_dir(&x).unwrap().flatten() {
                let rel = e.path().strip_prefix(d).unwrap().to_string_lossy().into_owned();
                if skip.contains(&rel.as_str()) || rel.ends_with("-shm") {
                    continue;
                }
                let m = fs::symlink_metadata(e.path()).unwrap();
                if m.is_dir() {
                    todo.push(e.path());
                } else {
                    out.insert(rel, if m.is_file() { hex_sha256(&fs::read(e.path()).unwrap()) } else { "link".into() });
                }
            }
        }
        out
    }

    fn n(p: &Path, sql: &str) -> i64 {
        Connection::open(p).unwrap().query_row(sql, [], |r| r.get(0)).unwrap()
    }

    /// A data dir with work in flight, and a backup of it taken then.
    fn with_backup(tag: &str) -> (PathBuf, String, PathBuf) {
        let (d, bot) = data_dir(tag);
        let c = Connection::open(d.join("app.sqlite")).unwrap();
        c.execute_batch(&format!(
            "INSERT INTO messages (id, bot_id, role, text, status, created_at) VALUES (100, '{bot}', 'user', 'do it', 'queued', 1), (101, '{bot}', 'peer', 'run', 'running', 1);
             INSERT INTO tasks (id, bot_id, asker_id, status, created_at) VALUES (100, '{bot}', 'user', 'queued', 1), (101, '{bot}', '{bot}', 'running', 1);
             INSERT INTO telegram_out (source, part, text, state) VALUES (100, 0, 'a', 'pending'), (100, 1, 'b', 'sending'), (100, 2, 'c', 'sent');
             INSERT INTO telegram_in (update_id, body, done) VALUES (7, '{{}}', 0), (8, '{{}}', 1);
             INSERT INTO kv (key, value) VALUES ('pause:claude', 99999999999999), ('tg_cursor', 9), ('cron_minute', 5);"
        ))
        .unwrap();
        drop(c);
        let out = d.join("backups");
        let it = create(&d.join("app.sqlite"), &d, &out, "manual", true, ROOMY).unwrap();
        (d, bot, out.join(it.name))
    }

    /// AC7, AC8.
    #[test]
    fn check_reports_and_refuses() {
        let (d, bot, sbk) = with_backup("check");
        let known = known(&d.join("tmp")).unwrap();
        let live = crate::db::Db::open(&d.join("app.sqlite")).unwrap();
        live.create_bot("Zed", "#fff", "bean", "claude", None, false);
        let before = hashes(&d, &[]);
        let r = check(&sbk, &d.join("app.sqlite"), known, ROOMY(&d));
        assert_eq!(hashes(&d, &[]), before, "the dry run changed nothing");
        assert_eq!(r["blockers"], serde_json::json!([]), "{r}");
        assert_eq!((r["ok"].as_bool(), r["attachments"].as_bool(), r["commit"].as_str()), (Some(true), Some(true), Some(crate::update::commit())));
        assert_eq!(r["counts"], serde_json::json!({ "bots": 1, "messages": 3, "tasks": 2, "routines": 1, "memories": 2, "files": 1, "bytes": 22 }));
        assert_eq!(r["diff"], serde_json::json!({ "botsAdded": [], "botsRemoved": ["Zed"], "messages": 0 }));
        assert_eq!(r["neutralize"], serde_json::json!({ "queuedTasks": 2, "queuedMessages": 2, "telegramPending": 2, "telegramIn": 1 }));
        assert_eq!(check(&sbk, &d.join("app.sqlite"), known, Some((GIB, 100 * GIB)))["blockers"], serde_json::json!(["disk_low"]));
        drop(live);

        // Each change on a copy: what `check` says.
        let bad = |why: &str, sql: &str, want: &str| {
            let p = d.join("bad.sbk");
            fs::copy(&sbk, &p).unwrap();
            Connection::open(&p).unwrap().execute_batch(sql).unwrap();
            assert_eq!(check(&p, &d.join("app.sqlite"), known, ROOMY(&d))["blockers"], serde_json::json!([want]), "{why}");
        };
        bad("sha of a file", "UPDATE sbk_files SET data = X'00' || data WHERE path = 'USER.md'", "damaged");
        bad("size of a file", "UPDATE sbk_files SET size = size + 1 WHERE path = 'USER.md'", "damaged");
        bad("format", "UPDATE sbk_meta SET value = '2' WHERE key = 'format'", "damaged");
        bad("bot not in the backup", &format!("UPDATE sbk_files SET path = 'bots/zz/MEMORY.md' WHERE path = 'bots/{bot}/MEMORY.md'"), "damaged");
        for path in ["../x", "/etc/passwd", "bots/../../x", "bots/ABC/MEMORY.md", &format!("bots/{bot}/browser/Cookies"), "USER.md\\x", &format!("bots/{bot}/attachments/a/b/c")] {
            bad(path, &format!("UPDATE sbk_files SET path = '{path}' WHERE path = 'USER.md'"), "damaged");
        }
        bad("NUL in a path", "UPDATE sbk_files SET path = 'USER.md' || char(0) WHERE path = 'USER.md'", "damaged");
        bad("a new column", "ALTER TABLE bots ADD COLUMN x TEXT", "newer_schema");
        bad("a new table", "CREATE TABLE future (a)", "newer_schema");
        bad("a new trigger", "CREATE TRIGGER evil AFTER INSERT ON bots BEGIN DELETE FROM messages; END", "newer_schema");
        // R1: a Bot id is a folder name.
        for id in ["/tmp/x", "../x", "a/b", "ABC"] {
            bad(id, &format!("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES ('{id}', 'Evil', '#fff', 'bean', 'claude', 1)"), "damaged");
        }
        let p = d.join("bad.sbk");
        fs::write(&p, "not a database at all").unwrap();
        assert_eq!(check(&p, &d.join("app.sqlite"), known, ROOMY(&d))["blockers"], serde_json::json!(["damaged"]), "not SQLite");
        let mut raw = fs::read(&sbk).unwrap();
        let len = raw.len();
        raw[4096..len / 2].fill(0x55);
        fs::write(&p, raw).unwrap();
        assert_eq!(check(&p, &d.join("app.sqlite"), known, ROOMY(&d))["blockers"], serde_json::json!(["damaged"]), "pages overwritten");
        fs::remove_dir_all(&d).unwrap();
    }

    /// AC6 on files: a wrong passphrase leaves nothing in .staging; the right one gives the same bytes.
    #[test]
    fn staging_decrypts_or_leaves_nothing() {
        let (d, _, sbk) = with_backup("stage");
        let dir = sbk.parent().unwrap();
        let name = "superbot-20261220-120000-uploaded.sbk.enc";
        encrypt(fs::File::open(&sbk).unwrap(), fs::File::create(dir.join(name)).unwrap(), "a long passphrase").unwrap();
        assert_eq!(stage_copy(dir, name, Some("not the passphrase")).err(), Some("wrong_passphrase_or_damaged"));
        assert_eq!(stage_copy(dir, name, None).err(), Some("wrong_passphrase_or_damaged"));
        assert_eq!(fs::read_dir(dir.join(".staging")).unwrap().count(), 0);
        let s = stage_copy(dir, name, Some("a long passphrase")).unwrap();
        assert_eq!(fs::read(&s.0).unwrap(), fs::read(&sbk).unwrap());
        drop(s);
        assert_eq!(fs::read_dir(dir.join(".staging")).unwrap().count(), 0);
        assert_eq!(stage_copy(dir, "superbot-20261220-120000-manual.sbk", None).err(), Some("not_found"));
        fs::remove_dir_all(&d).unwrap();
    }

    /// AC10, AC11, AC13, AC15: applied at the next start; nothing of the past runs again.
    #[test]
    fn a_restore_applies_at_the_next_start() {
        let (d, bot, sbk) = with_backup("apply");
        // An approval for a whole request, given before the backup: the user may have withdrawn it since.
        drop(fs::remove_file(&sbk));
        let c = Connection::open(d.join("app.sqlite")).unwrap();
        let q = r#"{"title":"Push","options":["Approve","Deny"],"approval":true,"work":true,"picked":0,"until":99999999999999}"#;
        c.execute("INSERT INTO messages (id, bot_id, role, text, question, thread_id, created_at) VALUES (99, ?1, 'bot', '', ?2, 99, 1), (98, ?1, 'bot', '', 'not json', 98, 1)", [&bot, q]).unwrap();
        c.execute_batch("INSERT INTO pages (id, bot_id, name, at) SELECT 4, id, 'Prices', 9 FROM bots; INSERT INTO page_versions VALUES (4, 3, x'0102', 1, 5, NULL), (4, 2, x'03', 1, 4, NULL);").unwrap();
        drop(c);
        let sbk = d.join("backups").join(create(&d.join("app.sqlite"), &d, &d.join("backups"), "manual", true, ROOMY).unwrap().name);
        assert_eq!(crate::db::Db::open(&d.join("app.sqlite")).unwrap().grants(99, 1).len(), 1);
        assert!(!apply_pending(&d), "no journal: nothing to do");
        assert!(!d.join("restore").exists());
        let want = hashes(&d, &["backups", "app.sqlite", format!("bots/{bot}/attachments/link.txt").as_str()]);
        // After the backup: a new Bot, a changed memory, a new login.
        let live = crate::db::Db::open(&d.join("app.sqlite")).unwrap();
        let zed = live.create_bot("Zed", "#fff", "bean", "claude", None, false).id;
        drop(live);
        Connection::open(d.join("app.sqlite")).unwrap().execute_batch("DELETE FROM page_versions; DELETE FROM pages;").unwrap();
        fs::write(d.join(format!("bots/{bot}/MEMORY.md")), "changed").unwrap();
        fs::write(d.join(format!("bots/{bot}/attachments/new.txt")), "new").unwrap();
        Connection::open(d.join("app.sqlite")).unwrap().execute("INSERT INTO sessions VALUES ('keep-me', 1, 1, 9999999999999)", []).unwrap();
        prepare(&staged(&sbk), &d, "x.sbk").unwrap();
        assert_eq!(prepare(&staged(&sbk), &d, "x.sbk").err(), Some("pending"), "one at a time");
        assert!(apply_pending(&d));
        let db = d.join("app.sqlite");
        let mut got = hashes(&d, &["backups", "app.sqlite", "restore", format!("bots/{zed}").as_str()]);
        got.retain(|k, _| !k.starts_with("app.sqlite"));
        assert_eq!(got, want, "memories and attachments are the backup's");
        assert_eq!(n(&db, "SELECT count(*) FROM bots"), 1);
        assert_eq!(n(&db, "SELECT count(*) FROM sessions WHERE key IN ('keep-me', 'MARKER-SECRET-session')"), 2, "the user stays logged in");
        assert_eq!(n(&db, "SELECT count(*) FROM push_subs"), 1);
        assert_eq!(n(&db, "SELECT count(*) FROM pages p JOIN page_versions v ON v.page_id = p.id WHERE p.id = 4 AND p.at = 9 AND ((v.n = 3 AND v.html = x'0102') OR (v.n = 2 AND v.html = x'03'))"), 2, "pages come back with their versions");
        assert_eq!(n(&db, "SELECT count(*) FROM tasks WHERE status = 'cancelled' AND error = 'Cancelled by a restore.' AND finished_at > 0"), 2);
        assert_eq!(n(&db, "SELECT count(*) FROM messages WHERE status IN ('queued', 'running')"), 0);
        assert!(crate::db::Db::open(&db).unwrap().grants(99, 1).is_empty(), "the approval didn't come back");
        assert_eq!(n(&db, "SELECT count(*) FROM telegram_out WHERE state = 'uncertain'"), 2);
        assert_eq!(n(&db, "SELECT count(*) FROM telegram_in WHERE done = 0"), 0);
        assert_eq!(n(&db, "SELECT count(*) FROM kv WHERE key LIKE 'pause:%' OR key = 'cron_minute'"), 0);
        assert_eq!(n(&db, "SELECT value FROM kv WHERE key = 'tg_cursor'"), 9);
        assert_eq!(n(&db, "SELECT count(*) FROM messages_fts WHERE messages_fts MATCH 'searchable'"), 1, "search works");
        assert_eq!(n(&db, "SELECT count(*) FROM sqlite_master WHERE name LIKE 'sbk%'"), 0);
        let plan = read_plan(&d).unwrap();
        assert_eq!((plan.phase.as_str(), plan.error, plan.source.as_str()), ("done", None, "x.sbk"));
        assert!(!d.join("restore/new").exists() && !d.join("restore/prev").exists());
        let after = hashes(&d, &[]);
        assert!(!apply_pending(&d), "a second start does nothing");
        assert_eq!(hashes(&d, &[]), after);
        fs::remove_dir_all(&d).unwrap();
    }

    fn staged(sbk: &Path) -> PathBuf {
        let p = sbk.with_extension("copy");
        fs::copy(sbk, &p).unwrap();
        p
    }

    /// AC12: killed in the middle of the moves, or a new database that doesn't open: all goes back.
    #[test]
    fn a_failed_restore_rolls_back() {
        for case in ["0", "1", "3+half", "half", "all", "bad db", "panic"] {
            let (d, bot, sbk) = with_backup(&format!("rb-{}", case.replace([' ', '+'], "")));
            Connection::open(d.join("app.sqlite")).unwrap().execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS t (a); INSERT INTO t VALUES (1);").unwrap();
            fs::write(d.join(format!("bots/{bot}/MEMORY.md")), "after the backup").unwrap();
            prepare(&staged(&sbk), &d, "x.sbk").unwrap();
            let before = hashes(&d, &["restore", "backups"]);
            let mut plan = read_plan(&d).unwrap();
            let k = match case {
                "0" => 0,
                "1" => 1,
                "3+half" => 3,
                "half" => plan.moves.len() / 2,
                _ => plan.moves.len(),
            };
            match case {
                "bad db" => fs::write(d.join("restore/new/app.sqlite"), "garbage").unwrap(),
                "panic" => plan.tries = 2,
                _ => {
                    for m in &plan.moves[..k] {
                        step(&d, m).unwrap();
                    }
                    if case == "3+half" {
                        // Killed between the two renames of a move: the old file is in prev, the new one not yet in place.
                        fs::create_dir_all(d.join("restore/prev")).unwrap();
                        fs::rename(d.join(&plan.moves[3].0), d.join(&plan.moves[3].2)).unwrap();
                    }
                    (plan.phase, plan.done) = ("swapping".into(), k);
                }
            }
            save_plan(&d, &plan).unwrap();
            assert!(!apply_pending(&d), "{case}");
            assert_eq!(hashes(&d, &["restore", "backups"]), before, "{case}");
            let plan = read_plan(&d).unwrap();
            assert_eq!(plan.phase, "rolled_back", "{case}");
            assert_eq!(plan.error.as_deref(), Some(if matches!(case, "bad db" | "panic") { "open" } else { "interrupted" }), "{case}");
            assert_eq!(n(&d.join("app.sqlite"), "SELECT count(*) FROM t"), 1, "{case}: the old database");
            assert!(!apply_pending(&d));
            fs::remove_dir_all(&d).unwrap();
        }
    }

    /// Killed around the end of a restore: a start that finds the journal not yet closed deletes nothing.
    #[test]
    fn an_unclosed_journal_loses_no_data() {
        // What was put back by a rollback stays when the rollback runs again.
        let (d, bot, sbk) = with_backup("again");
        fs::write(d.join(format!("bots/{bot}/MEMORY.md")), "after the backup").unwrap();
        prepare(&staged(&sbk), &d, "x.sbk").unwrap();
        let before = hashes(&d, &["restore", "backups"]);
        let mut plan = read_plan(&d).unwrap();
        for m in &plan.moves {
            step(&d, m).unwrap();
        }
        (plan.phase, plan.done, plan.tries) = ("swapped".into(), plan.moves.len(), 2);
        assert!(roll_back(&d, &plan));
        save_plan(&d, &plan).unwrap();
        assert!(!apply_pending(&d));
        assert_eq!(hashes(&d, &["restore", "backups"]), before);
        // Nothing left in prev: what is in place stays.
        save_plan(&d, &plan).unwrap();
        let _ = fs::remove_dir_all(d.join("restore/prev"));
        assert!(!apply_pending(&d));
        assert_eq!(hashes(&d, &["restore", "backups"]), before);
        fs::remove_dir_all(&d).unwrap();
    }

    /// AC1 (when), AC4 (a failure is kept for the app and /api/health).
    #[test]
    fn schedule_and_outcome() {
        let (h, t) = (3_600_000, 1000 * 3_600_000);
        assert!(due(None, 24, t) && due(Some(t - 24 * h), 24, t) && !due(Some(t - 23 * h), 24, t) && !due(None, 0, t));
        let d = tmp("record");
        let db = crate::db::Db::open(&d.join("app.sqlite")).unwrap();
        record(&db, &Err("disk_low"));
        assert_eq!((db.kv("backup:last_ok"), db.kv("backup:last_error"), FAILED.load(Ordering::Relaxed)), (Some(0), Some(1), true));
        assert_eq!(ERRORS[0], "disk_low");
        let it = Item { name: "x".into(), kind: "auto", size: 1, created_at: 1, attachments: false, encrypted: false };
        record(&db, &Ok(it));
        assert_eq!((db.kv("backup:last_ok"), db.kv("backup:last_error"), FAILED.load(Ordering::Relaxed)), (Some(1), None, false));
        fs::remove_dir_all(&d).unwrap();
    }

    /// R2: a hostile file (`sbk_meta` an endless view) never holds a thread, and can be deleted.
    #[test]
    fn a_hostile_file_cant_stall() {
        let (d, _, sbk) = with_backup("hostile");
        let dir = sbk.parent().unwrap().to_path_buf();
        let name = "superbot-20261220-120000-uploaded.sbk";
        fs::copy(&sbk, dir.join(name)).unwrap();
        Connection::open(dir.join(name))
            .unwrap()
            .execute_batch("DROP TABLE sbk_meta; CREATE VIEW sbk_meta AS WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r) SELECT 'attachments' AS key, x AS value FROM r ORDER BY x DESC;")
            .unwrap();
        let known = known(&d.join("tmp")).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let (dir2, live) = (dir.clone(), d.join("app.sqlite"));
        std::thread::spawn(move || {
            let it = item(&dir2, name).unwrap();
            let r = check(&dir2.join(name), &live, known, ROOMY(&dir2));
            tx.send((it.attachments, r["blockers"].clone())).unwrap();
        });
        assert_eq!(rx.recv_timeout(std::time::Duration::from_secs(10)).expect("stalled"), (false, serde_json::json!(["damaged"])));
        // An endless query on a table is cut by the deadline.
        let c = open_backup(&sbk).unwrap();
        let _d = deadline(&c, 1);
        let t = std::time::Instant::now();
        assert!(c.query_row("WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r) SELECT max(x) FROM r", [], |r| r.get::<_, i64>(0)).is_err());
        assert!(t.elapsed().as_secs() < 5);
        fs::remove_dir_all(&d).unwrap();
    }

    /// R3: the backup's triggers never come back: this version's do.
    #[test]
    fn restored_triggers_are_this_versions() {
        let (d, _, sbk) = with_backup("trigger");
        let sql = |p: &Path| n(p, "SELECT length(sql) FROM sqlite_master WHERE name = 'messages_fts_ai'");
        let want = sql(&d.join("app.sqlite"));
        let copy = staged(&sbk);
        Connection::open(&copy).unwrap().execute_batch("DROP TRIGGER messages_fts_ai; CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN DELETE FROM bots; END;").unwrap();
        let known = known(&d.join("tmp")).unwrap();
        assert_eq!(check(&copy, &d.join("app.sqlite"), known, ROOMY(&d))["blockers"], serde_json::json!([]), "same name: check can't tell");
        prepare(&copy, &d, "x.sbk").unwrap();
        assert!(apply_pending(&d));
        let db = d.join("app.sqlite");
        assert_eq!(sql(&db), want);
        Connection::open(&db).unwrap().execute("INSERT INTO messages (bot_id, role, text, created_at) SELECT id, 'user', 'after', 1 FROM bots", []).unwrap();
        assert_eq!(n(&db, "SELECT count(*) FROM bots"), 1);
        assert_eq!(n(&db, "SELECT count(*) FROM messages_fts WHERE messages_fts MATCH 'after'"), 1, "search still indexes");
        fs::remove_dir_all(&d).unwrap();
    }

    /// R4: a link in place of a folder, or a hard link, never brings a file from elsewhere.
    #[test]
    fn links_bring_nothing_in() {
        let (d, bot) = data_dir("links");
        let outside = tmp("links-outside");
        fs::write(outside.join("id_rsa"), "MARKER-SECRET-ssh").unwrap();
        fs::hard_link(outside.join("id_rsa"), d.join(format!("bots/{bot}/attachments/a1/hard.txt"))).unwrap();
        let db = crate::db::Db::open(&d.join("app.sqlite")).unwrap();
        let other = db.create_bot("Bo", "#fff", "bean", "claude", None, false).id;
        drop(db);
        fs::create_dir_all(d.join(format!("bots/{other}"))).unwrap();
        std::os::unix::fs::symlink(&outside, d.join(format!("bots/{other}/attachments"))).unwrap();
        let it = create(&d.join("app.sqlite"), &d, &d.join("backups"), "manual", true, ROOMY).unwrap();
        let raw = fs::read(d.join("backups").join(&it.name)).unwrap();
        assert!(!raw.windows(13).any(|w| w == b"MARKER-SECRET"), "a file from elsewhere is in the backup");
        let c = Connection::open(d.join("backups").join(&it.name)).unwrap();
        assert_eq!(n(&d.join("backups").join(&it.name), "SELECT count(*) FROM sbk_files WHERE path LIKE '%attachments%'"), 1, "only photo.png");
        drop(c);
        fs::remove_dir_all(&d).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }
}
