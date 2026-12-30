//! Local voices of a program of the user's own, TTS_CMD: listed, heard and chosen in Settings. botd speaks nothing
//! by itself: whoever does (a script that calls on the phone, say) reads the choice from DATA_DIR/tts-voice.
//! `<program> voices` prints one `id<TAB>name` per line; `<program> say <id> <file> [text]` writes a WAV into
//! the file, saying a trial phrase of its own without a text.

use crate::stt::{self, Audio, Fail};
use crate::{ApiError, AppState, Res, User, user_only};
use axum::{Extension, Json, extract::{Path, State}, http::{StatusCode, header}, response::{IntoResponse, Response}};
use serde_json::{Value, json};
use std::io::Read;
use std::path::PathBuf;
use std::time::Duration;

const LIMIT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 90 });
/// A trial phrase is well under this.
const MAX_WAV: u64 = 8 << 20;
/// The chosen voice's id, one line, in DATA_DIR.
const CHOICE: &str = "tts-voice";
/// One synthesis at a time: they take all the cores.
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub fn command() -> Option<PathBuf> {
    std::env::var_os("TTS_CMD").filter(|c| !c.is_empty()).map(PathBuf::from)
}

fn no(code: StatusCode, why: &str) -> ApiError {
    ApiError(code, why.into())
}

fn failed(f: Fail) -> ApiError {
    match f {
        Fail::Slow => no(StatusCode::GATEWAY_TIMEOUT, "The voice program took too long"),
        Fail::Failed => no(StatusCode::BAD_GATEWAY, "The voice program failed"),
    }
}

/// An id goes to the program as an argument and into a URL: nothing that could read as an option or a path.
fn plain(id: &str) -> bool {
    (1..=64).contains(&id.len()) && !id.starts_with(['-', '.']) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

async fn voices(cmd: Option<PathBuf>) -> Res<Vec<(String, String)>> {
    let cmd = cmd.ok_or_else(|| no(StatusCode::NOT_FOUND, "No voices on this server"))?;
    let mut command = tokio::process::Command::new(cmd);
    command.arg("voices");
    let out = stt::output(command, LIMIT).await.map_err(failed)?;
    Ok(String::from_utf8_lossy(&out)
        .lines()
        .filter_map(|l| {
            let (id, name) = l.split_once('\t').unwrap_or((l, l));
            let name: String = name.trim().chars().take(80).collect();
            plain(id.trim()).then(|| (id.trim().to_string(), name))
        })
        .collect())
}

fn view(app: &AppState, voices: &[(String, String)]) -> Json<Value> {
    let chosen = std::fs::read_to_string(app.cfg.data_dir.join(CHOICE)).unwrap_or_default();
    let selected = voices.iter().map(|v| v.0.as_str()).find(|id| *id == chosen.trim());
    Json(json!({ "voices": voices.iter().map(|(id, name)| json!({ "id": id, "name": name })).collect::<Vec<_>>(), "selected": selected }))
}

async fn known(cmd: Option<PathBuf>, id: &str) -> Res<Vec<(String, String)>> {
    let all = voices(cmd).await?;
    if !all.iter().any(|v| v.0 == id) {
        return Err(no(StatusCode::NOT_FOUND, "No such voice"));
    }
    Ok(all)
}

pub async fn list(State(app): State<AppState>, Extension(user): Extension<User>) -> Res {
    user_only(user)?;
    Ok(view(&app, &voices(command()).await?))
}

/// `{id}`: saved for whoever speaks. The file is replaced whole, never half written.
pub async fn choose(State(app): State<AppState>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res {
    user_only(user)?;
    save(&app, command(), v["id"].as_str().unwrap_or_default()).await
}

async fn save(app: &AppState, cmd: Option<PathBuf>, id: &str) -> Res {
    let all = known(cmd, id).await?;
    keep(&app.cfg.data_dir, id).map_err(|_| no(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't save the voice"))?;
    app.send(json!({ "type": "settings" }));
    Ok(view(app, &all))
}

fn keep(dir: &std::path::Path, id: &str) -> std::io::Result<()> {
    // One writer at a time: they share the temporary file.
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let new = dir.join(format!("{CHOICE}.new"));
    std::fs::write(&new, format!("{id}\n")).and_then(|_| std::fs::rename(&new, dir.join(CHOICE)))
}

pub async fn sample(State(app): State<AppState>, Extension(user): Extension<User>, Path(id): Path<String>) -> Res<Response> {
    user_only(user)?;
    wav(&app, command(), &id).await
}

async fn wav(app: &AppState, cmd: Option<PathBuf>, id: &str) -> Res<Response> {
    known(cmd.clone(), id).await?;
    let _one = BUSY.try_lock().map_err(|_| no(StatusCode::TOO_MANY_REQUESTS, "The server is preparing another voice"))?;
    let lost = |_| no(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't keep the audio");
    let file = Audio::save(&app.cfg.data_dir.join("tmp"), b"").map_err(lost)?;
    let mut command = tokio::process::Command::new(cmd.unwrap_or_default());
    command.arg("say").arg(id).arg(&file.0);
    stt::output(command, LIMIT).await.map_err(failed)?;
    let mut data = vec![];
    std::fs::File::open(&file.0).and_then(|f| f.take(MAX_WAV + 1).read_to_end(&mut data)).map_err(lost)?;
    if !data.starts_with(b"RIFF") || data.len() as u64 > MAX_WAV {
        return Err(failed(Fail::Failed));
    }
    Ok(([(header::CONTENT_TYPE, "audio/wav"), (header::CACHE_CONTROL, "no-store")], data).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telegram::tests::{app, script};

    /// Two pages choosing at once: every save works and the file is always one whole id.
    #[test]
    fn choices_at_once_never_mix() {
        let app = app("tts-race");
        let dir = &app.cfg.data_dir;
        std::thread::scope(|s| {
            for id in ["supertonic-f1", "piper-paola", "kokoro-nicola", "a"] {
                s.spawn(move || {
                    for _ in 0..500 {
                        keep(dir, id).unwrap();
                        let now = std::fs::read_to_string(dir.join(CHOICE)).unwrap();
                        assert!(["supertonic-f1\n", "piper-paola\n", "kokoro-nicola\n", "a\n"].contains(&now.as_str()), "{now:?}");
                    }
                });
            }
        });
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn voices_are_listed_heard_and_chosen() {
        let app = app("tts");
        let cmd = Some(script(
            &app,
            "tts.sh",
            "case \"$1\" in voices) printf 'paola\\tPaola\\n-x\\tbad\\n../y\\tbad\\nmute\\tMute\\nbare\\n';; say) [ \"$2\" = mute ] || printf 'RIFFsound %s' \"$2\" > \"$3\";; esac",
        ));
        let code = |e: ApiError| e.0.as_u16();
        let ids = |v: &[(String, String)]| v.iter().map(|v| v.0.clone()).collect::<Vec<_>>();
        let all = voices(cmd.clone()).await.ok().unwrap();
        assert_eq!(ids(&all), ["paola", "mute", "bare"], "no options, no paths");
        assert_eq!(view(&app, &all).0["selected"], Value::Null);

        assert_eq!(save(&app, cmd.clone(), "nobody").await.err().map(code), Some(404));
        assert_eq!(save(&app, cmd.clone(), "paola").await.ok().unwrap().0["selected"], "paola");
        assert_eq!(std::fs::read_to_string(app.cfg.data_dir.join(CHOICE)).unwrap(), "paola\n");

        let heard = wav(&app, cmd.clone(), "paola").await.ok().unwrap();
        assert_eq!(heard.headers()[header::CONTENT_TYPE], "audio/wav");
        assert_eq!(&axum::body::to_bytes(heard.into_body(), 100).await.unwrap()[..], b"RIFFsound paola");
        assert_eq!(wav(&app, cmd.clone(), "mute").await.err().map(code), Some(502), "no WAV written");
        assert_eq!(wav(&app, cmd.clone(), "nobody").await.err().map(code), Some(404));
        let one = BUSY.lock().await;
        assert_eq!(wav(&app, cmd.clone(), "paola").await.err().map(code), Some(429));
        drop(one);
        assert_eq!(std::fs::read_dir(app.cfg.data_dir.join("tmp")).unwrap().count(), 0);
        assert_eq!(voices(None).await.err().map(code), Some(404));
        assert_eq!(list(State(app.clone()), Extension(User(false))).await.err().map(code), Some(403), "not for a Bot");
    }
}
