//! Web Push: VAPID key on disk, ES256 JWT (RFC 8292), aes128gcm payload encryption (RFC 8291),
//! and a sender that turns live events into pushes through curl.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes128Gcm, Nonce};
use base64ct::{Base64UrlUnpadded as B64, Encoding};
use hkdf::Hkdf;
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::{PublicKey, SecretKey};
use sha2::Sha256;
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::Path;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicI64, Ordering};
use crate::db::{Delivery, PushSub};
use crate::runner::App;
use crate::{ApiError, AppState, NoSecrets, Res, Session, User, bad};
use axum::{Extension, Json, body::Bytes, extract::State, http::{HeaderMap, Method, StatusCode, header}};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use tokio::io::AsyncWriteExt;
use tokio::sync::broadcast::error::RecvError;

static KEY: OnceLock<SecretKey> = OnceLock::new();

pub fn b64(b: &[u8]) -> String {
    B64::encode_string(b)
}

pub fn unb64(s: &str) -> Option<Vec<u8>> {
    B64::decode_vec(s).ok()
}

/// Loads `DATA_DIR/vapid.key`, creating it on first start. Never logs the key.
pub fn init(data_dir: &Path) -> std::io::Result<()> {
    let key = load_or_create(&data_dir.join("vapid.key"))?;
    let _ = KEY.set(key);
    Ok(())
}

/// The VAPID public key (uncompressed P-256 point, base64url): the only part that leaves the process.
pub fn public_key() -> Option<String> {
    KEY.get().map(public_b64)
}

fn public_b64(k: &SecretKey) -> String {
    b64(k.public_key().to_encoded_point(false).as_bytes())
}

fn new_secret() -> SecretKey {
    // A random 32-byte string is not a valid scalar with probability ~2^-32.
    loop {
        if let Ok(k) = SecretKey::from_slice(&crate::random_bytes(32)) {
            return k;
        }
    }
}

fn load_or_create(path: &Path) -> std::io::Result<SecretKey> {
    let bad = |m: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, format!("{}: {m}", path.display()));
    match std::fs::read_to_string(path) {
        Ok(s) => {
            let mode = std::fs::metadata(path)?.permissions().mode();
            if mode & 0o077 != 0 {
                std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
                eprintln!("vapid.key permissions fixed");
            }
            let raw = unb64(s.trim()).ok_or_else(|| bad("not base64url"))?;
            SecretKey::from_slice(&raw).map_err(|_| bad("not a P-256 private key"))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let key = new_secret();
            // Write a 0600 temp file, then link it in: the key is never readable by others
            // and a crash never leaves a half-written vapid.key.
            let tmp = path.with_extension(format!("tmp-{}", crate::short_id()));
            let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
            let r = f.write_all(b64(&key.to_bytes()).as_bytes()).and_then(|_| f.sync_all())
                .and_then(|_| std::fs::hard_link(&tmp, path));
            let _ = std::fs::remove_file(&tmp);
            match r {
                Ok(()) => Ok(key),
                // Another process won the race: use its key.
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => load_or_create(path),
                Err(e) => Err(e),
            }
        }
        Err(e) => Err(e),
    }
}

/// `Authorization` header value for a push to `aud` (the push service origin).
pub fn vapid_header(aud: &str, sub: &str, now: i64) -> Option<String> {
    let k = KEY.get()?;
    Some(format!("vapid t={}, k={}", jwt(k, aud, sub, now), public_b64(k)))
}

/// ES256 JWT valid for 12 hours.
fn jwt(key: &SecretKey, aud: &str, sub: &str, now: i64) -> String {
    let head = b64(br#"{"typ":"JWT","alg":"ES256"}"#);
    let claims = b64(serde_json::json!({"aud": aud, "exp": now + 12 * 3600, "sub": sub}).to_string().as_bytes());
    let input = format!("{head}.{claims}");
    let sig: Signature = SigningKey::from(key).sign(input.as_bytes());
    format!("{input}.{}", b64(&sig.to_bytes()))
}

/// RFC 8291 aes128gcm body: one record, `rs` 4096, padding delimiter 0x02.
/// `eph` and `salt` are passed in so the RFC test vector can check it byte for byte.
fn encrypt(ua_pub: &PublicKey, auth: &[u8], plaintext: &[u8], eph: &SecretKey, salt: &[u8; 16]) -> Option<Vec<u8>> {
    // 4096 minus the 16-byte tag and the delimiter.
    if plaintext.len() > 4096 - 17 {
        return None;
    }
    let ua = ua_pub.to_encoded_point(false);
    let eph_pub = eph.public_key().to_encoded_point(false);
    let shared = p256::ecdh::diffie_hellman(eph.to_nonzero_scalar(), ua_pub.as_affine());

    let mut info = b"WebPush: info\0".to_vec();
    info.extend_from_slice(ua.as_bytes());
    info.extend_from_slice(eph_pub.as_bytes());
    let mut ikm = [0u8; 32];
    Hkdf::<Sha256>::new(Some(auth), shared.raw_secret_bytes()).expand(&info, &mut ikm).ok()?;

    let prk = Hkdf::<Sha256>::new(Some(salt), &ikm);
    let (mut cek, mut nonce) = ([0u8; 16], [0u8; 12]);
    prk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).ok()?;
    prk.expand(b"Content-Encoding: nonce\0", &mut nonce).ok()?;

    let mut padded = plaintext.to_vec();
    padded.push(2);
    let ct = Aes128Gcm::new_from_slice(&cek).ok()?.encrypt(Nonce::from_slice(&nonce), padded.as_slice()).ok()?;

    let mut out = salt.to_vec();
    out.extend_from_slice(&4096u32.to_be_bytes());
    out.push(eph_pub.as_bytes().len() as u8);
    out.extend_from_slice(eph_pub.as_bytes());
    out.extend_from_slice(&ct);
    Some(out)
}

// Sending

/// A subscription that keeps failing (5xx, no network) is dropped after this many failures in a row.
const MAX_FAILS: i64 = 20;

fn log(what: &str) {
    eprintln!("push: {what}");
}

/// What one event sends. The payload names only the chat or the task: no text, no Bot name.
#[derive(Debug, PartialEq)]
struct Note {
    k: &'static str,
    chat: Option<String>,
    task: Option<i64>,
    /// The approval card's message id: each card passes the rate limit on its own.
    card: Option<i64>,
    ttl: i64,
    high: bool,
}

impl Note {
    fn payload(&self) -> String {
        match (&self.chat, self.task) {
            (Some(c), _) => json!({ "k": self.k, "chat": c }),
            (_, Some(t)) => json!({ "k": self.k, "task": t }),
            _ => json!({ "k": self.k }),
        }
        .to_string()
    }

    /// The push service replaces an undelivered push with the same topic (at most 32 base64url characters).
    fn topic(&self) -> String {
        let id = self.chat.clone().or(self.task.map(|t| t.to_string()));
        let t = id.map_or(self.k.to_string(), |id| format!("{}-{id}", self.k));
        t.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(32).collect()
    }

    fn rate_key(&self) -> String {
        self.card.map_or_else(|| self.topic(), |id| format!("card-{id}"))
    }
}

/// The push a live event asks for, if any. Pure: `now` in ms.
fn note(ev: &Value, now: i64) -> Option<Note> {
    match ev["type"].as_str()? {
        "message" => {
            let m = &ev["message"];
            if m["role"] != "bot" || m["progress"] == true {
                return None;
            }
            let chat = Some(m["botId"].as_str()?.to_string());
            let q = &m["question"];
            let (k, card, ttl, high) = if q.is_object() {
                // An answered or expired card is shown again with `picked` set: nothing to ask.
                if !q["picked"].is_null() {
                    return None;
                }
                let ttl = if q["approval"] == true { ((q["expiresAt"].as_i64()? - now) / 1000).max(30) } else { 3600 };
                ("approval", m["id"].as_i64(), ttl, true)
            } else if m["error"] == true {
                ("failed", None, 3600, false)
            } else {
                ("reply", None, 3600, false)
            };
            Some(Note { k, chat, task: None, card, ttl, high })
        }
        "task" if ev["night"] == true => None, // its report tells, in the morning
        "task" => {
            let k = match ev["status"].as_str()? {
                "failed" | "interrupted" => "failed",
                "done" => "done",
                _ => return None,
            };
            Some(Note { k, chat: None, task: Some(ev["id"].as_i64()?), card: None, ttl: 3600, high: false })
        }
        _ => None,
    }
}

/// Memory only: how often each subscription got what, and the push services that asked us to wait.
#[derive(Default)]
struct Gate {
    /// (subscription, rate key) -> last push (ms).
    last: HashMap<(i64, String), i64>,
    /// subscription -> (start of its hour, pushes in it).
    hour: HashMap<i64, (i64, u32)>,
    /// host -> no push before (ms), after a 429.
    wait: HashMap<String, i64>,
    dropped: u32,
    told: i64,
}

impl Gate {
    /// The same topic at most once a minute, at most 60 pushes an hour per subscription. Counts what it lets through.
    fn allow(&mut self, sub: i64, key: &str, now: i64) -> bool {
        self.last.retain(|_, t| now - *t < 60_000);
        let hour = self.hour.entry(sub).or_insert((now, 0));
        if now - hour.0 >= 3_600_000 {
            *hour = (now, 0);
        }
        if hour.1 >= 60 || self.last.contains_key(&(sub, key.to_string())) {
            self.dropped += 1;
            if now - self.told >= 60_000 {
                log(&format!("{} pushes dropped by the rate limit", self.dropped));
                (self.dropped, self.told) = (0, now);
            }
            return false;
        }
        hour.1 += 1;
        self.last.insert((sub, key.to_string()), now);
        true
    }

    fn waiting(&self, host: &str, now: i64) -> bool {
        self.wait.get(host).is_some_and(|until| now < *until)
    }
}

static GATE: LazyLock<Mutex<Gate>> = LazyLock::new(Mutex::default);

fn gate() -> MutexGuard<'static, Gate> {
    GATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Sends pushes for the live events, one at a time. Best effort: events missed while busy are skipped
/// (Telegram is the reliable channel).
pub fn start(app: Arc<App>) {
    if KEY.get().is_none() {
        return;
    }
    tokio::spawn(async move {
        let mut events = app.tx.subscribe();
        loop {
            let ev = match events.recv().await {
                Ok(ev) => ev,
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return,
            };
            let now = crate::db::now();
            let Some(n) = serde_json::from_str(&ev).ok().and_then(|v| note(&v, now)) else { continue };
            // The open app already shows replies and finished tasks; approvals and failures may be needed on another device.
            if crate::settings::get(&app.db, &format!("push_{}", n.k)) != 1 || (matches!(n.k, "reply" | "done") && page_visible(now)) {
                continue;
            }
            for sub in app.db.push_subs(None) {
                if gate().allow(sub.id, &n.rate_key(), now) {
                    let d = deliver(&app, &sub, &n).await;
                    app.db.push_outcome(sub.id, d, MAX_FAILS);
                }
            }
        }
    });
}

/// One push through curl: the config, with the VAPID header, on stdin; the encrypted body in a 0600 file.
/// Logs only the host and the status: the endpoint is a capability URL.
async fn deliver(app: &App, sub: &PushSub, n: &Note) -> Delivery {
    let now = crate::db::now();
    let authority = sub.endpoint.strip_prefix("https://").and_then(|r| r.split(['/', '?', '#']).next()).unwrap_or("");
    let host = authority.split(':').next().unwrap_or("").to_ascii_lowercase();
    if gate().waiting(&host, now) {
        return Delivery::Skipped;
    }
    let ua = unb64(&sub.p256dh).and_then(|p| PublicKey::from_sec1_bytes(&p).ok());
    let (Some(ua), Some(auth)) = (ua, unb64(&sub.auth)) else { return Delivery::Gone };
    let salt: [u8; 16] = crate::random_bytes(16).try_into().unwrap();
    let Some(body) = encrypt(&ua, &auth, n.payload().as_bytes(), &new_secret(), &salt) else { return Delivery::Skipped };
    let Some(vapid) = vapid_header(&format!("https://{authority}"), &sub.origin, now / 1000) else { return Delivery::Skipped };

    let dir = app.cfg.data_dir.join("tmp");
    let file = dir.join(format!("push-{}", crate::short_id()));
    let written = std::fs::create_dir_all(&dir).and_then(|_| {
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&file)?;
        f.write_all(&body)
    });
    if let Err(e) = written {
        log(&format!("can't write the body: {}", e.kind()));
        return Delivery::Skipped;
    }
    let q = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
    let config = format!(
        "url = \"{}\"\nheader = \"Authorization: {vapid}\"\nheader = \"Content-Encoding: aes128gcm\"\nheader = \"Content-Type: application/octet-stream\"\n\
         header = \"TTL: {}\"\nheader = \"Urgency: {}\"\nheader = \"Topic: {}\"\ndata-binary = \"@{}\"\nproto = \"=https\"\nmax-time = 15\n\
         silent\noutput = \"/dev/null\"\nwrite-out = \"%{{http_code}} %header{{retry-after}}\"\n",
        q(&sub.endpoint), n.ttl, if n.high { "high" } else { "normal" }, n.topic(), q(&file.to_string_lossy())
    );
    let out = curl(&config).await;
    let _ = std::fs::remove_file(&file);
    let (code, retry) = match out {
        Ok(o) => o,
        Err(e) => {
            log(&format!("{host}: can't run curl ({e})"));
            return Delivery::Skipped;
        }
    };
    match code {
        200..=299 => Delivery::Ok,
        // Gone, or our VAPID key changed: the device subscribes again on its next start.
        401 | 403 | 404 | 410 => {
            log(&format!("{host}: HTTP {code}, subscription removed"));
            Delivery::Gone
        }
        429 => {
            let secs = retry.unwrap_or(60).min(3600);
            gate().wait.insert(host.clone(), now + secs as i64 * 1000);
            log(&format!("{host}: HTTP 429, waiting {secs} s"));
            Delivery::Skipped
        }
        413 => {
            log(&format!("{host}: HTTP 413, the payload is too big"));
            Delivery::Skipped
        }
        _ => {
            log(&format!("{host}: HTTP {code}"));
            Delivery::Failed
        }
    }
}

/// Runs curl with `config` on stdin: (status, Retry-After in seconds). Status 0: no answer.
async fn curl(config: &str) -> Result<(u16, Option<u64>), std::io::ErrorKind> {
    let mut child = tokio::process::Command::new("curl")
        .no_secrets()
        .args(["-q", "-K", "-"]) // -q first: no ~/.curlrc
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| e.kind())?;
    let mut stdin = child.stdin.take().unwrap();
    let _ = stdin.write_all(config.as_bytes()).await;
    drop(stdin);
    let out = child.wait_with_output().await.map_err(|e| e.kind())?;
    let out = String::from_utf8_lossy(&out.stdout);
    let mut parts = out.split_whitespace();
    let code = parts.next().and_then(|c| c.parse().ok()).unwrap_or(0);
    Ok((code, parts.next().and_then(|r| r.parse().ok())))
}

static LAST_TEST: AtomicI64 = AtomicI64::new(0);

/// "Send test notification": to this session's devices only, past preferences and the rate limit; once every 10 s.
pub async fn test(State(app): State<AppState>, Extension(user): Extension<User>, session: Option<Extension<Session>>, headers: HeaderMap) -> Res {
    from_page(user, &headers, Method::POST)?;
    let now = crate::db::now();
    if LAST_TEST.try_update(Ordering::Relaxed, Ordering::Relaxed, |t| (now - t >= 10_000).then_some(now)).is_err() {
        return Err(ApiError(StatusCode::TOO_MANY_REQUESTS, "Wait 10 seconds between tests".into()));
    }
    let session = session.map(|Extension(Session(k))| k);
    let n = Note { k: "test", chat: None, task: None, card: None, ttl: 600, high: false };
    let (mut sent, mut removed, mut failed) = (0, 0, 0);
    for sub in app.db.push_subs(Some(session.as_deref())) {
        let d = deliver(&app, &sub, &n).await;
        app.db.push_outcome(sub.id, d, MAX_FAILS);
        match d {
            Delivery::Ok => sent += 1,
            Delivery::Gone => removed += 1,
            _ => failed += 1,
        }
    }
    Ok(Json(json!({ "sent": sent, "removed": removed, "failed": failed })))
}

// API: only the user, from our own page (cookie + same_origin). Bots with their Bearer get 403.

/// Most subscriptions kept: one per device or browser.
const MAX_SUBS: i64 = 20;

/// When a page last said it is visible and focused (ms), 0 when it went away. Memory only: one user.
static VISIBLE_AT: AtomicI64 = AtomicI64::new(0);

/// Did a page say it is visible within the last 90 s? Then the app already shows replies.
pub fn page_visible(now: i64) -> bool {
    now - VISIBLE_AT.load(Ordering::Relaxed) < 90_000
}

/// A write from our page: the user, same origin (also without AUTH_PASSWORD, where the middleware checks nothing).
fn from_page(user: User, headers: &HeaderMap, method: Method) -> Result<(), ApiError> {
    crate::frontend::browser(user, headers)?;
    if crate::login::same_origin(&method, headers) { Ok(()) } else { Err(crate::forbidden()) }
}

fn body(b: &Bytes) -> Result<Value, ApiError> {
    serde_json::from_slice(b).map_err(|_| bad("Body must be JSON"))
}

pub async fn key(Extension(user): Extension<User>, headers: HeaderMap) -> Res {
    crate::frontend::browser(user, &headers)?;
    Ok(Json(json!({ "key": public_key() })))
}

/// `PushSubscription.toJSON()`: saved for this login session; logging out removes it.
pub async fn subscribe(State(app): State<AppState>, Extension(user): Extension<User>, session: Option<Extension<Session>>, headers: HeaderMap, b: Bytes) -> Res<StatusCode> {
    from_page(user, &headers, Method::PUT)?;
    let session = session.map(|Extension(Session(k))| k);
    // With a password only a cookie session may subscribe: the row must end with it.
    if session.is_none() && !crate::PASSWORD.get().unwrap().is_empty() {
        return Err(crate::forbidden());
    }
    let v = body(&b)?;
    let endpoint = v["endpoint"].as_str().filter(|e| endpoint_ok(e, &std::env::var("PUSH_HOSTS").unwrap_or_default()));
    let endpoint = endpoint.ok_or_else(|| bad("Not a push service address"))?;
    let (p256dh, auth) = keys_ok(&v["keys"]).ok_or_else(|| bad("Not valid subscription keys"))?;
    // same_origin passed, so Origin is our own page: the VAPID `sub`.
    let origin = headers.get(header::ORIGIN).and_then(|o| o.to_str().ok()).unwrap_or("");
    match app.db.put_push_sub(endpoint, &p256dh, &auth, session.as_deref(), origin, MAX_SUBS) {
        Ok(()) => Ok(StatusCode::NO_CONTENT),
        Err(true) => Err(ApiError(StatusCode::CONFLICT, "Too many devices".into())),
        Err(false) => Err(ApiError(StatusCode::UNAUTHORIZED, "Login required".into())),
    }
}

pub async fn unsubscribe(State(app): State<AppState>, Extension(user): Extension<User>, headers: HeaderMap, b: Bytes) -> Res<StatusCode> {
    from_page(user, &headers, Method::DELETE)?;
    let v = body(&b)?;
    let endpoint = v["endpoint"].as_str().filter(|e| e.len() <= 1024).ok_or_else(|| bad("Send the endpoint"))?;
    app.db.delete_push_sub(endpoint);
    Ok(StatusCode::NO_CONTENT)
}

/// `{visible}`: the page is in front (sent on focus changes and every 60 s), or not.
pub async fn presence(Extension(user): Extension<User>, headers: HeaderMap, b: Bytes) -> Res<StatusCode> {
    from_page(user, &headers, Method::POST)?;
    let visible = body(&b)?["visible"].as_bool().ok_or_else(|| bad("Send visible: true or false"))?;
    VISIBLE_AT.store(if visible { crate::db::now() } else { 0 }, Ordering::Relaxed);
    Ok(StatusCode::NO_CONTENT)
}

/// Only https to a known push service (or PUSH_HOSTS, comma separated): no requests into the home network.
/// Also nothing that could break out of curl's config file later (quotes, spaces, controls).
fn endpoint_ok(e: &str, extra: &str) -> bool {
    let Some(rest) = e.strip_prefix("https://") else { return false };
    if e.len() > 1024 || !e.bytes().all(|b| b.is_ascii_graphic() && b != b'"' && b != b'\\') {
        return false;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = match authority.split_once(':') {
        Some((h, port)) if (1..=5).contains(&port.len()) && port.bytes().all(|b| b.is_ascii_digit()) => h,
        Some(_) => return false,
        None => authority,
    };
    // Letters, digits, dots and dashes only: no user@, no [IPv6].
    if host.is_empty() || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') {
        return false;
    }
    let host = host.to_ascii_lowercase();
    let sub = |d: &str| host.strip_suffix(d).is_some_and(|p| p.len() > 1 && p.ends_with('.'));
    matches!(host.as_str(), "fcm.googleapis.com" | "updates.push.services.mozilla.com")
        || sub("push.apple.com")
        || sub("notify.windows.com")
        || extra.split(',').map(str::trim).any(|h| !h.is_empty() && h.eq_ignore_ascii_case(&host))
}

/// `{p256dh, auth}`: an uncompressed P-256 point and 16 bytes, base64url. Returned unpadded.
fn keys_ok(keys: &Value) -> Option<(String, String)> {
    let get = |k: &str| keys[k].as_str().filter(|s| s.len() <= 100).map(|s| s.trim_end_matches('='));
    let (p, a) = (get("p256dh")?, get("auth")?);
    let point = unb64(p)?;
    (point.len() == 65 && PublicKey::from_sec1_bytes(&point).is_ok() && unb64(a)?.len() == 16).then(|| (p.into(), a.into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::{VerifyingKey, signature::Verifier};

    fn secret(s: &str) -> SecretKey {
        SecretKey::from_slice(&unb64(s).unwrap()).unwrap()
    }

    #[test]
    fn rfc8291_appendix_a() {
        let as_priv = secret("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw");
        assert_eq!(public_b64(&as_priv), "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
        let ua = PublicKey::from_sec1_bytes(&unb64("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4").unwrap()).unwrap();
        let auth = unb64("BTBZMqHH6r4Tts7J_aSIgg").unwrap();
        let salt: [u8; 16] = unb64("DGv6ra1nlYgDCS1FRnbzlw").unwrap().try_into().unwrap();
        let body = encrypt(&ua, &auth, b"When I grow up, I want to be a watermelon", &as_priv, &salt).unwrap();
        assert_eq!(b64(&body), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
        // Too big for one record.
        assert!(encrypt(&ua, &auth, &[0; 4080], &as_priv, &salt).is_none());
        assert!(encrypt(&ua, &auth, &[0; 4079], &as_priv, &salt).is_some());
    }

    #[test]
    fn jwt_verifies_with_public_key() {
        let k = new_secret();
        let t = jwt(&k, "https://fcm.googleapis.com", "https://bots.example", 1_000);
        let parts: Vec<&str> = t.split('.').collect();
        assert_eq!(parts.len(), 3);
        let head: serde_json::Value = serde_json::from_slice(&unb64(parts[0]).unwrap()).unwrap();
        assert_eq!(head, serde_json::json!({"typ": "JWT", "alg": "ES256"}));
        let claims: serde_json::Value = serde_json::from_slice(&unb64(parts[1]).unwrap()).unwrap();
        assert_eq!(claims, serde_json::json!({"aud": "https://fcm.googleapis.com", "exp": 1_000 + 43_200, "sub": "https://bots.example"}));
        let pubk = VerifyingKey::from_sec1_bytes(&unb64(&public_b64(&k)).unwrap()).unwrap();
        let sig = Signature::from_slice(&unb64(parts[2]).unwrap()).unwrap();
        assert!(pubk.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &sig).is_ok());
        // A different key must not verify it.
        let other = VerifyingKey::from(SigningKey::from(&new_secret()));
        assert!(other.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &sig).is_err());
    }

    #[test]
    fn only_push_services_over_https() {
        for ok in ["https://fcm.googleapis.com/fcm/send/abc", "https://web.push.apple.com/QG", "https://updates.push.services.mozilla.com/wpush/v2/x",
            "https://wns2-db5p.notify.windows.com/w/?token=x", "https://FCM.googleapis.com:443/x", "https://localhost:8443/x"] {
            assert!(endpoint_ok(ok, " localhost ,"), "{ok}");
        }
        for no in ["https://192.168.1.10/x", "http://fcm.googleapis.com/x", "https://localhost/x", "https://push.apple.com/x", "https://evilpush.apple.com/x",
            "https://fcm.googleapis.com.evil.example/x", "https://user@fcm.googleapis.com/x", "https://fcm.googleapis.com:x/", "https://[::1]/x",
            "https://fcm.googleapis.com/a b", "https://fcm.googleapis.com/\"x", "ftp://fcm.googleapis.com/x", "https:///x"] {
            assert!(!endpoint_ok(no, ""), "{no}");
        }
        assert!(!endpoint_ok(&format!("https://fcm.googleapis.com/{}", "a".repeat(1024)), ""));
    }

    #[test]
    fn keys_must_be_a_point_and_16_bytes() {
        let p = public_b64(&new_secret());
        let a = b64(&[7; 16]);
        assert_eq!(keys_ok(&serde_json::json!({"p256dh": p, "auth": format!("{a}==")})), Some((p.clone(), a.clone())));
        let mut bad_point = unb64(&p).unwrap();
        bad_point[64] ^= 1;
        for k in [serde_json::json!({"p256dh": b64(&bad_point), "auth": a}), serde_json::json!({"p256dh": p, "auth": b64(&[7; 15])}),
            serde_json::json!({"p256dh": "!!", "auth": a}), serde_json::json!({"p256dh": p}), serde_json::json!(null)] {
            assert!(keys_ok(&k).is_none(), "{k}");
        }
    }

    #[test]
    fn events_map_to_minimal_pushes() {
        let now = 1_000_000;
        let msg = |m: Value| json!({ "type": "message", "message": m, "bot": { "name": "Secret name" } });
        let card = json!({ "title": "Delete backups", "options": ["Approve", "Deny"], "approval": true, "expiresAt": now + 300_000 });
        let n = note(&msg(json!({ "id": 7, "botId": "b1", "role": "bot", "text": "", "question": card, "error": false, "progress": false })), now).unwrap();
        assert_eq!(n, Note { k: "approval", chat: Some("b1".into()), task: None, card: Some(7), ttl: 300, high: true });
        // Nothing of the card or the Bot in the payload.
        assert_eq!(n.payload(), r#"{"chat":"b1","k":"approval"}"#);
        assert_eq!((n.topic(), n.rate_key()), ("approval-b1".into(), "card-7".into()));
        // A card about to expire still gets 30 s; a question or handoff an hour.
        let soon = json!({ "approval": true, "expiresAt": now + 2_000 });
        assert_eq!(note(&msg(json!({ "id": 8, "botId": "b1", "role": "bot", "question": soon })), now).unwrap().ttl, 30);
        let ask = note(&msg(json!({ "id": 9, "botId": "b1", "role": "bot", "question": { "title": "Which?", "options": ["a"], "handoff": true } })), now).unwrap();
        assert_eq!((ask.k, ask.ttl, ask.high), ("approval", 3600, true));
        // Answered or expired cards, progress, the user's own messages: nothing.
        for m in [json!({ "id": 7, "botId": "b1", "role": "bot", "question": { "approval": true, "expiresAt": now, "picked": 0 } }),
            json!({ "id": 10, "botId": "b1", "role": "bot", "text": "working", "progress": true }),
            json!({ "id": 11, "botId": "b1", "role": "user", "text": "hi" })] {
            assert_eq!(note(&msg(m.clone()), now), None, "{m}");
        }
        let reply = note(&msg(json!({ "id": 12, "botId": "b1", "role": "bot", "text": "done!", "error": false, "progress": false })), now).unwrap();
        assert_eq!((reply.k, reply.payload(), reply.high, reply.ttl), ("reply", r#"{"chat":"b1","k":"reply"}"#.into(), false, 3600));
        assert_eq!(note(&msg(json!({ "id": 13, "botId": "b1", "role": "bot", "text": "x", "error": true })), now).unwrap().k, "failed");
        let task = |status: &str| note(&json!({ "type": "task", "id": 42, "bot": "b1", "status": status }), now);
        assert_eq!(note(&json!({ "type": "task", "id": 42, "bot": "b1", "status": "failed", "night": true }), now), None, "nobody is woken up at night");
        assert_eq!(task("failed").unwrap().payload(), r#"{"k":"failed","task":42}"#);
        assert_eq!(task("interrupted").unwrap().topic(), "failed-42");
        assert_eq!(task("done").unwrap().k, "done");
        for s in ["queued", "running", "cancelled"] {
            assert_eq!(task(s), None);
        }
        assert_eq!(note(&json!({ "type": "bot", "bot": {} }), now), None);
        // The topic stays within 32 safe characters, whatever the id.
        let odd = Note { k: "approval", chat: Some("a/b+c".repeat(10)), task: None, card: None, ttl: 1, high: false };
        assert!(odd.topic().len() <= 32 && odd.topic().bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'));
    }

    #[test]
    fn the_gate_limits_topics_and_the_hour() {
        let mut g = Gate::default();
        assert!(g.allow(1, "reply-b1", 0));
        // Same topic within a minute: dropped; another subscription or topic: passes.
        assert!(!g.allow(1, "reply-b1", 59_999));
        assert!(g.allow(2, "reply-b1", 59_999));
        assert!(g.allow(1, "card-7", 1));
        assert!(g.allow(1, "card-8", 2));
        assert!(g.allow(1, "reply-b1", 60_000));
        // 60 an hour per subscription, then a new hour starts.
        let mut g = Gate::default();
        for i in 0..60 {
            assert!(g.allow(1, &format!("t{i}"), i));
        }
        assert!(!g.allow(1, "t-more", 100));
        assert!(g.allow(2, "t-more", 100));
        assert!(g.allow(1, "t-more", 3_600_000));
        // A 429 holds its host only until the time it gave.
        g.wait.insert("fcm.googleapis.com".into(), 5_000);
        assert!(g.waiting("fcm.googleapis.com", 4_999) && !g.waiting("fcm.googleapis.com", 5_000) && !g.waiting("other", 0));
    }

    fn tmp_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("push-test-{tag}-{}", crate::short_id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn key_file_is_private_and_reused() {
        let d = tmp_dir("key");
        let p = d.join("vapid.key");
        let a = load_or_create(&p).unwrap();
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        let b = load_or_create(&p).unwrap();
        assert_eq!(a.to_bytes(), b.to_bytes());
        // Only vapid.key is left: no temp files.
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
        // The public key never carries the private scalar.
        let private = std::fs::read_to_string(&p).unwrap();
        assert!(!public_b64(&a).contains(private.trim()));
        // Loose permissions are fixed, the key stays the same.
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).unwrap();
        let c = load_or_create(&p).unwrap();
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(a.to_bytes(), c.to_bytes());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn bad_key_file_is_an_error_not_replaced() {
        let d = tmp_dir("bad");
        let p = d.join("vapid.key");
        std::fs::write(&p, "not a key!").unwrap();
        let e = load_or_create(&p).unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::InvalidData);
        assert!(!e.to_string().contains("not a key"));
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "not a key!");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
