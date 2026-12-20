//! Browser features backed by the server's existing chat, computer and routine data.
use crate::{ApiError, AppState, Res, User, bad, need_bot, not_found, user_view};
use axum::{
    Extension, Json,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::json;
mod files;
pub mod projects;
pub mod workflow;
pub use files::{edit_memory, files, memory};
use std::{
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::PathBuf,
};

pub(crate) fn browser(user: User, headers: &HeaderMap) -> Result<(), ApiError> {
    if user_view(user.0, headers) && crate::login::same_origin(&axum::http::Method::GET, headers) {
        Ok(())
    } else {
        Err(crate::forbidden())
    }
}

#[derive(Deserialize)]
pub struct Search {
    q: String,
    bot: Option<String>,
    before: Option<i64>,
}

pub async fn search(
    State(app): State<AppState>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
    Query(q): Query<Search>,
) -> Res {
    browser(user, &headers)?;
    let query = q.q.trim();
    if query.is_empty() || query.chars().count() > 200 {
        return Err(bad("Search needs 1–200 characters"));
    }
    let results = app
        .db
        .search_messages(query, q.bot.as_deref(), q.before.unwrap_or(i64::MAX));
    Ok(Json(json!(results)))
}

/// The palette's search: chat messages, tasks and the Bots' MEMORY.md. Same rules as /api/messages/search; the query is never logged.
pub async fn search_all(
    State(app): State<AppState>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
    Query(q): Query<Search>,
) -> Res {
    browser(user, &headers)?;
    let query = q.q.trim().to_string();
    if query.is_empty() || query.chars().count() > 200 {
        return Err(bad("Search needs 1–200 characters"));
    }
    let failed = |_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Search failed".into());
    tokio::task::spawn_blocking(move || {
        let (messages, tasks) = app.db.search_all(&query).map_err(failed)?;
        Ok(Json(json!({ "messages": messages, "tasks": tasks, "memories": memories(&app, &query) })))
    })
    .await
    .map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Search failed".into()))?
}

/// Lines of the Bots' MEMORY.md (first 64 KB) holding every word: 2 per Bot, 6 in all.
fn memories(app: &AppState, query: &str) -> Vec<serde_json::Value> {
    let words: Vec<String> = query.split_whitespace().take(8).map(fold).collect();
    let mut found = Vec::new();
    for bot in app.db.bots() {
        let Some(text) = files::memory_head(app.bot_dir(&bot.id)) else { continue };
        let lines = text.lines().enumerate().filter(|(_, l)| { let l = fold(l); words.iter().all(|w| l.contains(w.as_str())) });
        for (i, line) in lines.take(2) {
            found.push(json!({ "botId": bot.id, "line": i + 1, "snippet": crate::db::snip(line, &words[0]) }));
        }
        if found.len() >= 6 {
            break;
        }
    }
    found.truncate(6);
    found
}

/// Lower case without accents, so "perche" finds "perché".
/// shortcut: Latin-1 accents only; use Unicode normalization if memories in other scripts need it.
fn fold(s: &str) -> String {
    s.to_lowercase().chars().map(|c| match c {
        'à'..='å' => 'a', 'ç' => 'c', 'è'..='ë' => 'e', 'ì'..='ï' => 'i', 'ñ' => 'n', 'ò'..='ö' => 'o', 'ù'..='ü' => 'u', 'ý' | 'ÿ' => 'y',
        _ => c,
    }).collect()
}

#[derive(Deserialize)]
pub struct Upload {
    name: String,
}

/// A name to save a file under: the part after the last `/` or `\\`, only `[A-Za-z0-9._-]` (the rest
/// becomes `_`), at most 120 characters. None for "", "." and "..".
pub(crate) fn safe_name(name: &str) -> Option<String> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let s: String = base.chars().take(120).map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' }).collect();
    (!s.is_empty() && s != "." && s != "..").then_some(s)
}

fn save_upload(bot_dir: PathBuf, name: String, data: Bytes) -> std::io::Result<PathBuf> {
    fs::create_dir_all(&bot_dir)?;
    let expected = bot_dir.canonicalize()?.join("attachments");
    fs::create_dir_all(&expected)?;
    let root = expected.canonicalize()?;
    if root != expected {
        return Err(std::io::Error::other("Attachment directory changed"));
    }
    let id = crate::random_hex(16);
    let dir = root.join(id);
    fs::DirBuilder::new().mode(0o700).create(&dir)?;
    let path = dir.join(name);
    let mut file = match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)
    {
        Ok(file) => file,
        Err(e) => {
            let _ = fs::remove_dir(&dir);
            return Err(e);
        }
    };
    if let Err(e) = file.write_all(&data) {
        drop(file);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_dir(&dir);
        return Err(e);
    }
    Ok(path)
}

pub async fn upload(
    State(app): State<AppState>,
    Path(id): Path<String>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
    Query(q): Query<Upload>,
    data: Bytes,
) -> Res {
    browser(user, &headers)?;
    if !crate::login::same_origin(&axum::http::Method::POST, &headers) {
        return Err(crate::forbidden());
    }
    need_bot(&app, &id)?;
    let name = safe_name(&q.name).ok_or_else(|| bad("Invalid filename"))?;
    let bot_dir = app.bot_dir(&id);
    let path = tokio::task::spawn_blocking(move || save_upload(bot_dir, name, data))
        .await
        .map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Upload failed".into()))?
        .map_err(|_| {
            ApiError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Couldn't save the file".into(),
            )
        })?;
    Ok(Json(json!({ "path": path, "name": q.name })))
}

pub async fn preview(
    State(app): State<AppState>,
    Path(id): Path<String>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    browser(user, &headers)?;
    need_bot(&app, &id)?;
    let screen = app
        .screens
        .as_ref()
        .ok_or_else(|| not_found("Screen preview"))?;
    let image = screen
        .preview(&id)
        .await
        .ok_or_else(|| not_found("Screen preview"))?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        image,
    )
        .into_response())
}

#[derive(Deserialize)]
pub struct Schedule {
    cron: String,
}

pub async fn routine_preview(
    Extension(user): Extension<User>,
    headers: HeaderMap,
    Query(q): Query<Schedule>,
) -> Res {
    browser(user, &headers)?;
    if q.cron.len() > 200 {
        return Err(bad("Schedule is too long"));
    }
    let runs = tokio::task::spawn_blocking(move || crate::cron::next_runs(&q.cron))
        .await
        .map_err(|_| {
            ApiError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Couldn't preview the schedule".into(),
            )
        })?
        .map_err(bad)?;
    Ok(Json(json!({ "runs": runs })))
}
