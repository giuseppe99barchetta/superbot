//! Explicit, versioned project copies for the signed-in user's devices.
use super::*;
use axum::http::Method;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct FileLink {
    area: String,
    bot: String,
    path: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Project {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    memory: String,
    name: String,
    bots: Vec<String>,
    files: Vec<FileLink>,
    tasks: Vec<i64>,
}

#[derive(Deserialize)]
pub struct Save {
    project: Project,
    revision: Option<String>,
}

#[derive(Deserialize)]
pub struct Remove {
    name: String,
    revision: String,
}

fn allowed(user: User, headers: &HeaderMap, method: Method) -> Res<()> {
    if !user.0 || !crate::login::same_origin(&method, headers) {
        return Err(crate::forbidden());
    }
    Ok(())
}

fn conflict() -> ApiError {
    ApiError(
        StatusCode::CONFLICT,
        "The server copy changed. Refresh and review it first.".into(),
    )
}

fn storage_error(_: rusqlite::Error) -> ApiError {
    ApiError(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Project storage is unavailable".into(),
    )
}

pub async fn list(
    State(app): State<AppState>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
) -> Res<Response> {
    allowed(user, &headers, Method::GET)?;
    let c = app.db.c();
    let mut stmt = c
        .prepare("SELECT project, revision, updated FROM shared_projects ORDER BY updated DESC")
        .map_err(storage_error)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })
        .map_err(storage_error)?;
    let mut projects = vec![];
    for row in rows {
        let (data, revision, updated) = row.map_err(storage_error)?;
        let project: Value =
            serde_json::from_str(&data).map_err(|_| bad("Invalid stored project"))?;
        projects.push(json!({ "project":project,"revision":revision,"updated":updated }));
    }
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(projects)).into_response())
}

pub async fn save(
    State(app): State<AppState>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
    Json(edit): Json<Save>,
) -> Res {
    allowed(user, &headers, Method::PUT)?;
    let p = edit.project;
    let valid_id = |id: &str| {
        !id.is_empty()
            && id.len() <= 80
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    };
    if p.memory.chars().count() > 8000
        || p.name.trim().is_empty()
        || p.name.trim() != p.name
        || p.name.chars().count() > 60
        || p.name.chars().any(char::is_control)
        || p.bots.iter().any(|id| !valid_id(id))
        || p.tasks.iter().any(|id| *id <= 0)
        || p.files.iter().any(|f| {
            !valid_id(&f.bot)
                || !matches!(f.area.as_str(), "workspace" | "attachments")
                || f.path.split('/').any(|s| {
                    s.is_empty()
                        || s.starts_with('.')
                        || s.contains('\\')
                        || s.chars().any(char::is_control)
                })
        })
    {
        return Err(bad("Invalid project metadata"));
    }
    let body = json!(p).to_string();
    if body.len() > 65536 {
        return Err(bad("Project metadata exceeds 64 KB"));
    }
    let updated = crate::db::now();
    let revision: String = crate::random_bytes(16)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let c = app.db.c();
    let changed = match edit.revision {
        Some(previous) => c.execute("UPDATE shared_projects SET revision=?1,updated=?2,project=?3 WHERE name=?4 AND revision=?5",
            rusqlite::params![revision,updated,body,p.name,previous]),
        None => c.execute("INSERT INTO shared_projects (revision,updated,project,name) VALUES (?1,?2,?3,?4) ON CONFLICT(name) DO NOTHING",
            rusqlite::params![revision,updated,body,p.name]),
    }.map_err(storage_error)?;
    if changed == 0 {
        return Err(conflict());
    }
    Ok(Json(
        json!({"project":p,"revision":revision,"updated":updated}),
    ))
}

pub async fn remove(
    State(app): State<AppState>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
    Json(edit): Json<Remove>,
) -> Res {
    allowed(user, &headers, Method::DELETE)?;
    let changed = app
        .db
        .c()
        .execute(
            "DELETE FROM shared_projects WHERE name=?1 AND revision=?2",
            rusqlite::params![edit.name, edit.revision],
        )
        .map_err(storage_error)?;
    if changed == 0 {
        return Err(conflict());
    }
    Ok(Json(json!({"ok":true})))
}
