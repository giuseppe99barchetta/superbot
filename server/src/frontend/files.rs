use super::*;
use std::io::Read;
use std::os::fd::AsRawFd;
use std::os::unix::fs::MetadataExt;

#[derive(Deserialize)]
pub struct Browse {
    path: String,
    area: String,
}

/// The largest file the browser gets.
pub(super) const MAX_FILE: u64 = 10 * 1024 * 1024;

// Keep each directory open while resolving the next component. Never follow a
// link supplied by the workspace, including a swapped parent directory.
fn child(dir: &fs::File, name: &str) -> PathBuf {
    PathBuf::from(format!("/dev/fd/{}", dir.as_raw_fd())).join(name)
}

fn open(path: PathBuf) -> Res<fs::File> {
    fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| not_found("File"))
}

pub(super) fn visible(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_control)
}

fn read_file(file: fs::File, max: u64) -> Res<Vec<u8>> {
    let meta = file.metadata().map_err(|_| not_found("File"))?;
    if !meta.is_file() || meta.nlink() != 1 {
        return Err(crate::forbidden());
    }
    let mut bytes = vec![];
    file.take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| bad("Cannot read file"))?;
    if bytes.len() as u64 > max {
        return Err(bad("File exceeds the size limit"));
    }
    Ok(bytes)
}

fn browse(root: PathBuf, q: Browse) -> Res<Response> {
    let mut file = open(root)?;
    if q.area == "attachments" {
        file = match open(child(&file, "attachments")) {
            Ok(f) => f,
            Err(_) if q.path.is_empty() => return Ok(Json(json!({"entries": []})).into_response()),
            Err(e) => return Err(e),
        };
    }
    if !q.path.is_empty() {
        for name in q.path.split('/') {
            if !visible(name) {
                return Err(crate::forbidden());
            }
            file = open(child(&file, name))?;
        }
    }
    if file.metadata().is_ok_and(|m| m.is_dir()) {
        let dir = fs::read_dir(child(&file, "")).map_err(|_| not_found("Folder"))?;
        let mut entries = vec![];
        for item in dir.flatten() {
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            if !visible(&name) {
                continue;
            }
            let Ok(m) = item.metadata() else { continue };
            if !m.is_dir() && !(m.is_file() && m.nlink() == 1) {
                continue;
            }
            entries.push(
                json!({"name":name, "folder":m.is_dir(), "size":m.len(), "modified":m.mtime()}),
            );
            if entries.len() == 1000 {
                break;
            }
        }
        return Ok(Json(json!({"entries":entries})).into_response());
    }
    let data = read_file(file, MAX_FILE)?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CONTENT_DISPOSITION, "attachment"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        data,
    )
        .into_response())
}

pub async fn files(
    State(app): State<AppState>,
    Path(id): Path<String>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
    Query(q): Query<Browse>,
) -> Res<Response> {
    browser(user, &headers)?;
    need_bot(&app, &id)?;
    let root = match q.area.as_str() {
        "workspace" => app.cfg.workspace.clone(),
        "attachments" => app.bot_dir(&id),
        _ => return Err(bad("Unknown file area")),
    };
    let mut response = tokio::task::spawn_blocking(move || browse(root, q))
        .await
        .map_err(|_| bad("Cannot read files"))??;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

/// A Bot's MEMORY.md for the search, cut at 64 KB; None if missing or not a plain file.
pub(crate) fn memory_head(bot_dir: PathBuf) -> Option<String> {
    let file = open(child(&open(bot_dir).ok()?, "MEMORY.md")).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.nlink() != 1 {
        return None;
    }
    let mut bytes = vec![];
    file.take(64 * 1024).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

const MAX_MEMORY: usize = 256 * 1024;

pub(super) fn memory_folder(app: &AppState, id: &str) -> Res<fs::File> {
    open(app.bot_dir(id))
}

pub(super) fn read_memory(dir: &fs::File) -> Res<String> {
    String::from_utf8(read_file(open(child(dir, "MEMORY.md"))?, MAX_MEMORY as u64)?)
        .map_err(|_| bad("Memory must be UTF-8"))
}

/// Puts what `make` gives for the text in MEMORY.md in its place. The caller holds MEMORY_LOCK; a Bot's own tools
/// don't, so the file is read again right before: changed meanwhile, `make` starts from the new text.
/// False: it changed at each of the `tries`, and stays as it is.
pub(super) fn change_memory(
    dir: &fs::File,
    tries: u32,
    mut make: impl FnMut(&str) -> Res<String>,
) -> Res<bool> {
    let mut old = read_memory(dir)?;
    for _ in 0..tries {
        let new = make(&old)?;
        if new == old {
            return Ok(true);
        }
        if new.len() > MAX_MEMORY {
            return Err(bad("Memory exceeds 256 KB"));
        }
        let temp = child(dir, &format!(".memory-{}", crate::short_id()));
        let mut out = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&temp)
            .map_err(|_| bad("Cannot write memory"))?;
        let done = out
            .write_all(new.as_bytes())
            .and_then(|_| out.sync_all())
            .map_err(|_| bad("Cannot save memory"))
            .and_then(|_| read_memory(dir))
            .and_then(|now| {
                if now != old {
                    old = now;
                    return Ok(false);
                }
                fs::rename(&temp, child(dir, "MEMORY.md"))
                    .map(|_| true)
                    .map_err(|_| bad("Cannot save memory"))
            });
        if let Ok(true) = done {
            crate::recall::kick();
            return Ok(true);
        }
        let _ = fs::remove_file(temp);
        done?;
    }
    Ok(false)
}

pub async fn memory(
    State(app): State<AppState>,
    Path(id): Path<String>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
) -> Res {
    browser(user, &headers)?;
    need_bot(&app, &id)?;
    let text = read_memory(&open(app.bot_dir(&id))?)?;
    Ok(Json(json!({"text": text})))
}

#[derive(Deserialize)]
pub struct Edit {
    before: String,
    text: String,
}

pub async fn edit_memory(
    State(app): State<AppState>,
    Path(id): Path<String>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
    Json(edit): Json<Edit>,
) -> Res {
    browser(user, &headers)?;
    if !crate::login::same_origin(&axum::http::Method::PUT, &headers) {
        return Err(crate::forbidden());
    }
    need_bot(&app, &id)?;
    let _guard = crate::runner::MEMORY_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let changed = || {
        ApiError(
            StatusCode::CONFLICT,
            "Memory changed since you opened it. Copy your edits, reload, and save again.".into(),
        )
    };
    // A browser textarea turns CRLF into LF, so compare without line-ending differences.
    let same = |mem: &str| mem.replace("\r\n", "\n") == edit.before.replace("\r\n", "\n");
    let saved = change_memory(&memory_folder(&app, &id)?, 1, |mem| {
        if same(mem) { Ok(edit.text.clone()) } else { Err(changed()) }
    })?;
    if !saved {
        return Err(changed());
    }
    Ok(Json(json!({"ok":true})))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// AC9: the Bot writes with its own tools between our reading and our rename, each time for sure.
    #[test]
    fn a_bot_that_writes_meanwhile_loses_nothing() {
        let folder = crate::backup::tests::tmp("memory-race");
        let file = folder.join("MEMORY.md");
        let write = |text: &str| fs::write(&file, text).unwrap();
        let dir = || open(folder.clone()).ok().unwrap();
        let text = || fs::read_to_string(&file).unwrap();
        for (busy, tries, saved, want) in [
            (0, 1, true, "a\nrule\n"),
            (1, 3, true, "a\nbot 1\nrule\n"),
            (2, 3, true, "a\nbot 1\nbot 2\nrule\n"),
            (9, 3, false, "a\nbot 1\nbot 2\nbot 3\n"),
            (1, 1, false, "a\nbot 1\n"),
        ] {
            write("a\n");
            let mut n = 0;
            let done = change_memory(&dir(), tries, |mem| {
                n += 1;
                if n <= busy {
                    write(&format!("{mem}bot {n}\n"));
                }
                Ok(format!("{mem}rule\n"))
            });
            assert_eq!((done.ok(), text().as_str()), (Some(saved), want), "{busy} {tries}");
        }
        // It took the file away: an error, and it doesn't come back.
        write("a\n");
        let gone = change_memory(&dir(), 3, |mem| {
            fs::remove_file(&file).unwrap();
            Ok(format!("{mem}rule\n"))
        });
        assert!(gone.is_err() && !file.exists());
        write("a\n");
        assert!(change_memory(&dir(), 3, |_| Ok("x".repeat(MAX_MEMORY + 1))).is_err());
        assert_eq!(text(), "a\n");
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1, "no temporary file is left");
        let _ = fs::remove_dir_all(folder);
    }
}
