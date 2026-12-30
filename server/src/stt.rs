//! Speech to text with a program of the user's own, TELEGRAM_STT_CMD: for Telegram's voice messages and for the
//! microphone of the web app. It runs on this server, one at a time. Neither the audio nor the text is ever logged.

use crate::{ApiError, AppState, NoSecrets, Res, User, bad, user_only};
use axum::{Extension, Json, body::Bytes, extract::State, http::StatusCode};
use serde_json::{Value, json};
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// How long the program may take, and how much it may print.
pub const LIMIT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 60 });
const MAX_TEXT: u64 = 8 << 10;
/// The most audio the page may send: 90 s are under 1 MB.
pub const MAX_AUDIO: usize = 4 << 20;
/// Names of the page's audio in DATA_DIR/tmp: what a killed server left is deleted at the start (`App::recover`).
pub const PREFIX: &str = "voice-";

#[derive(Debug, PartialEq)]
pub enum Fail {
    /// Over the time it may take.
    Slow,
    /// It couldn't run, said no, or found no words: it doesn't tell which.
    Failed,
}

/// The program. None: no transcripts.
pub fn command() -> Option<PathBuf> {
    std::env::var_os("TELEGRAM_STT_CMD").filter(|c| !c.is_empty()).map(PathBuf::from)
}

/// The program's whole process group, killed also when nobody waits for the text any more.
struct Group(i32);

impl Drop for Group {
    fn drop(&mut self) {
        // SAFETY: a plain signal to the group the program leads; it may be gone already.
        unsafe { libc::kill(-self.0, libc::SIGKILL) };
    }
}

/// The text of a voice file from `cmd <file>`: exit 0 within `limit`, at most MAX_TEXT bytes, on one line.
/// Run in a group of its own, killed whole at the end; no shell, no secrets in its environment.
pub async fn transcribe(cmd: &Path, file: &Path, limit: Duration) -> Result<String, Fail> {
    let mut command = tokio::process::Command::new(cmd);
    command.arg(file);
    let buf = output(command, limit).await?;
    let text = String::from_utf8_lossy(&buf).split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() { Err(Fail::Failed) } else { Ok(text) }
}

/// What a program of the user's prints: exit 0 within `limit`, at most MAX_TEXT bytes. Also for TTS_CMD (tts.rs).
pub(crate) async fn output(mut command: tokio::process::Command, limit: Duration) -> Result<Vec<u8>, Fail> {
    use tokio::io::AsyncReadExt;
    let mut child = command
        .no_secrets()
        .process_group(0)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| Fail::Failed)?;
    let group = Group(child.id().ok_or(Fail::Failed)? as i32);
    let mut out = child.stdout.take().ok_or(Fail::Failed)?;
    let run = async {
        let mut buf = vec![];
        (&mut out).take(MAX_TEXT + 1).read_to_end(&mut buf).await.ok()?;
        if buf.len() as u64 > MAX_TEXT {
            return None;
        }
        child.wait().await.ok().filter(|s| s.success()).map(|_| buf)
    };
    let got = tokio::time::timeout(limit, run).await;
    drop(group);
    let _ = child.wait().await;
    got.map_err(|_| Fail::Slow)?.ok_or(Fail::Failed)
}

/// The page's audio on disk, only for the program: gone with this value, however the request ends.
pub(crate) struct Audio(pub(crate) PathBuf);

impl Audio {
    pub(crate) fn save(tmp: &Path, data: &[u8]) -> std::io::Result<Audio> {
        std::fs::create_dir_all(tmp)?;
        let path = tmp.join(format!("{PREFIX}{}", crate::random_hex(16)));
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path)?;
        let audio = Audio(path); // from here on it is deleted, also when the disk is full
        f.write_all(data)?;
        Ok(audio)
    }
}

impl Drop for Audio {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// `POST /api/transcribe`: raw audio in, `{text}` out. Only the user; nothing is sent to anyone.
pub async fn hear(State(app): State<AppState>, Extension(user): Extension<User>, data: Bytes) -> Res {
    user_only(user)?;
    text_of(&app, command(), &data).await
}

async fn text_of(app: &AppState, cmd: Option<PathBuf>, data: &[u8]) -> Res<Json<Value>> {
    let no = |code, why: &str| ApiError(code, why.into());
    let cmd = cmd.ok_or_else(|| no(StatusCode::NOT_FOUND, "No transcription on this server"))?;
    if data.is_empty() {
        return Err(bad("No audio"));
    }
    let _one = app.stt.try_lock().map_err(|_| no(StatusCode::TOO_MANY_REQUESTS, "The server is writing down something else"))?;
    let audio = Audio::save(&app.cfg.data_dir.join("tmp"), data).map_err(|_| no(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't save the audio"))?;
    match transcribe(&cmd, &audio.0, LIMIT).await {
        Ok(text) => Ok(Json(json!({ "text": text }))),
        Err(Fail::Slow) => Err(no(StatusCode::GATEWAY_TIMEOUT, "It took too long")),
        Err(Fail::Failed) => Err(no(StatusCode::UNPROCESSABLE_ENTITY, "No words were heard")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telegram::tests::{app, script};
    use std::time::Instant;

    fn left(app: &AppState) -> usize {
        std::fs::read_dir(app.cfg.data_dir.join("tmp")).map_or(0, |d| d.count())
    }

    fn code(r: Res<Json<Value>>) -> u16 {
        r.err().map_or(200, |e| e.0.as_u16())
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_slow_transcription_is_cut_off_with_its_children() {
        let app = app("stt-slow");
        let pid = app.cfg.data_dir.join("pid");
        let cmd = script(&app, "slow.sh", &format!("sleep 100 & echo $! > {}\nwait", pid.display()));
        let gone = async || {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let pid: i32 = std::fs::read_to_string(&pid).unwrap().trim().parse().unwrap();
            // SAFETY: signal 0 only checks the process exists.
            unsafe { libc::kill(pid, 0) != 0 }
        };
        let started = Instant::now();
        assert_eq!(transcribe(&cmd, &app.cfg.data_dir, Duration::from_millis(500)).await, Err(Fail::Slow));
        assert!(started.elapsed() < Duration::from_secs(3));
        assert!(gone().await, "the sleep is gone too");
        // The page went away: its request is dropped half way.
        let half = tokio::time::timeout(Duration::from_millis(500), text_of(&app, Some(cmd), b"x")).await;
        assert!(half.is_err() && gone().await, "and so it is when nobody waits any more");
        assert_eq!(left(&app), 0);
        assert!(app.stt.try_lock().is_ok(), "the next one can go");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_audio_is_private_and_never_stays() {
        let app = app("stt-audio");
        let say = |name: &str, body: &str| Some(script(&app, name, body));
        let ok = text_of(&app, say("ok.sh", "printf 'ciao\\n %s %s' \"$(stat -c %a \"$1\")\" \"$(cat \"$1\")\""), b"suono").await;
        assert_eq!(ok.ok().unwrap().0, json!({ "text": "ciao 600 suono" }));
        assert_eq!(left(&app), 0);
        for (name, body, want) in [("no.sh", "exit 1", 422), ("mute.sh", "exit 0", 422), ("slow.sh", "sleep 100", 504)] {
            assert_eq!(code(text_of(&app, say(name, body), b"x").await), want, "{name}");
            assert_eq!(left(&app), 0, "{name}");
        }
        assert_eq!(code(text_of(&app, None, b"x").await), 404);
        assert_eq!(code(text_of(&app, say("any.sh", "echo a"), b"").await), 400);
        // One at a time, Telegram's too.
        let one = app.stt.lock().await;
        assert_eq!(code(text_of(&app, say("busy.sh", "echo a"), b"x").await), 429);
        drop(one);
        assert_eq!(code(hear(State(app.clone()), Extension(User(false)), Bytes::from_static(b"x")).await), 403, "not for a Bot");
        // What a killed server left goes at the next start.
        let tmp = app.cfg.data_dir.join("tmp");
        std::fs::write(tmp.join("voice-left"), "x").unwrap();
        app.recover();
        assert!(!tmp.join("voice-left").exists());
    }
}
