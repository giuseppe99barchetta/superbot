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

fn read_memory(dir: &fs::File) -> Res<String> {
    String::from_utf8(read_file(open(child(dir, "MEMORY.md"))?, 256 * 1024)?)
        .map_err(|_| bad("Memory must be UTF-8"))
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
    if edit.text.len() > 256 * 1024 {
        return Err(bad("Memory exceeds 256 KB"));
    }
    let _guard = crate::runner::MEMORY_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = open(app.bot_dir(&id))?;
    // A browser textarea turns CRLF into LF, so compare without line-ending differences.
    if read_memory(&dir)?.replace("\r\n", "\n") != edit.before.replace("\r\n", "\n") {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Memory changed since you opened it. Copy your edits, reload, and save again.".into(),
        ));
    }
    let temp = child(&dir, &format!(".memory-{}", crate::short_id()));
    let mut out = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&temp)
        .map_err(|_| bad("Cannot write memory"))?;
    if out
        .write_all(edit.text.as_bytes())
        .and_then(|_| out.sync_all())
        .and_then(|_| fs::rename(&temp, child(&dir, "MEMORY.md")))
        .is_err()
    {
        let _ = fs::remove_file(temp);
        return Err(bad("Cannot save memory"));
    }
    crate::recall::kick();
    Ok(Json(json!({"ok":true})))
}
