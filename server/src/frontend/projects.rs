//! The user's projects over HTTP (ADR 0023). The rules are in `crate::projects`.
use super::*;
use crate::projects::{Edit, Fail};
use axum::http::Method;
use serde_json::Value;

/// The user's pages only, never a Bot's token. Without AUTH_PASSWORD too: projects need no login.
pub(crate) fn allowed(user: User, headers: &HeaderMap, method: Method) -> Res<()> {
    if user_view(user.0, headers) && crate::login::same_origin(&method, headers) { Ok(()) } else { Err(crate::forbidden()) }
}

fn storage(e: rusqlite::Error) -> ApiError {
    eprintln!("projects: {e}");
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Project storage is unavailable".into())
}

/// A stale edit is answered with the project as it is now.
fn answer(done: Result<Value, Fail>) -> Res<Response> {
    match done {
        Ok(v) => Ok(Json(v).into_response()),
        Err(Fail::Stale(p)) => Ok((StatusCode::CONFLICT, Json(json!({ "error": "The project was changed elsewhere", "project": p }))).into_response()),
        Err(Fail::Bad(e)) => Err(bad(e)),
        Err(Fail::Taken(e)) => Err(ApiError(StatusCode::CONFLICT, e)),
        Err(Fail::Missing) => Err(not_found("Project")),
        Err(Fail::Db(e)) => Err(storage(e)),
    }
}

pub async fn list(State(app): State<AppState>, Extension(user): Extension<User>, headers: HeaderMap) -> Res<Response> {
    allowed(user, &headers, Method::GET)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(app.db.projects().map_err(storage)?)).into_response())
}

#[derive(Deserialize)]
pub struct New {
    name: String,
}

pub async fn create(State(app): State<AppState>, Extension(user): Extension<User>, headers: HeaderMap, Json(v): Json<New>) -> Res<Response> {
    allowed(user, &headers, Method::POST)?;
    let p = app.db.create_project(&v.name);
    changed(&app, p.is_ok());
    answer(p)
}

fn changed(app: &AppState, yes: bool) {
    if yes {
        app.push_projects();
    }
}

pub async fn edit(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>, headers: HeaderMap, Json(e): Json<Edit>) -> Res<Response> {
    allowed(user, &headers, Method::PATCH)?;
    let p = app.db.edit_project(&id, e, &app.task_dirs());
    changed(&app, p.is_ok());
    answer(p)
}

/// The body is the project as the browser kept it, with its `plan`: stored as it came.
pub async fn import(State(app): State<AppState>, Extension(user): Extension<User>, headers: HeaderMap, data: String) -> Res<Response> {
    allowed(user, &headers, Method::POST)?;
    let p = app.db.import_project(&data);
    changed(&app, p.as_ref().is_ok_and(|p| p["outcome"] != "already"));
    answer(p)
}

/// The revision of the project the user confirmed for.
#[derive(Deserialize)]
pub struct Seen {
    revision: i64,
}

pub async fn adopt(State(app): State<AppState>, Path(id): Path<String>, Extension(user): Extension<User>, headers: HeaderMap, Json(v): Json<Seen>) -> Res<Response> {
    allowed(user, &headers, Method::POST)?;
    let threads = app.db.adopt(&id, v.revision, &app.task_dirs());
    changed(&app, threads.as_ref().is_ok_and(|t| !t.is_empty()));
    answer(threads.map(|t| json!({ "threads": t })))
}

/// `{project: id | null}` or `{auto: true}`, which forgets the choice. Answers what it was, in the same words: sent back, it undoes this.
pub async fn set_thread(State(app): State<AppState>, Path(id): Path<i64>, Extension(user): Extension<User>, headers: HeaderMap, Json(v): Json<Value>) -> Res<Response> {
    allowed(user, &headers, Method::PUT)?;
    let to = match (&v["auto"], v.get("project")) {
        (Value::Bool(true), None) => None,
        (Value::Null, Some(Value::Null)) => Some(None),
        (Value::Null, Some(Value::String(p))) => Some(Some(p.as_str())),
        _ => return Err(bad("Give project, an id or null, or auto: true")),
    };
    let was = app.db.set_thread_project(id, to);
    changed(&app, was.is_ok());
    if let Err(Fail::Missing) = was {
        return Err(not_found("Thread"));
    }
    answer(was.map(|w| w.map_or(json!({ "auto": true }), |p| json!({ "project": p }))))
}

pub async fn folders(State(app): State<AppState>, Extension(user): Extension<User>, headers: HeaderMap) -> Res<Response> {
    allowed(user, &headers, Method::GET)?;
    let list = app.db.work_folders(&app.task_dirs()).map_err(storage)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(list)).into_response())
}
