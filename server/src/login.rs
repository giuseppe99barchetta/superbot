//! Native login: `POST /api/login` with AUTH_PASSWORD gives the browser an HttpOnly cookie for a
//! session kept in the database. The browser never gets a Basic challenge; Basic and the Bots'
//! Bearer token still work for `botctl` and other clients that send them up front.

use crate::{db, settings, ApiError, AppState, PASSWORD};
use axum::extract::{ConnectInfo, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::net::{IpAddr, SocketAddr};
use std::sync::{LazyLock, Mutex};

const DAY: i64 = 86_400_000;
/// Failures from one address before it has to wait; the wait then doubles up to the cap.
const FREE: u32 = 3;
const MAX_WAIT: i64 = 15 * 60_000;
/// Failures from all addresses together, per window, before every login waits.
const GLOBAL_MAX: usize = 100;
/// Addresses that logged in since the start skip the overall limit, so an attack spread over many addresses
/// can't lock the user out of their usual one. At most this many are kept.
const KNOWN_MAX: usize = 64;
const WINDOW: i64 = 15 * 60_000;
/// An address with no failure for this long starts over.
const FORGET: i64 = DAY;
/// The custom header our script sends on writes. A form or another site can't send it: that needs CORS, which botd never allows.
pub const CSRF_HEADER: &str = "x-requested-with";
const CSRF_VALUE: &str = "SuperBot";
/// Seconds since the user's last input on our page, sent by the app with every request.
const IDLE_HEADER: &str = "x-superbot-idle";

pub fn sha256(b: &[u8]) -> [u8; 32] {
    Sha256::digest(b).into()
}

pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// The password check for the login and for Basic: hashes first, so the time doesn't depend on where or whether the lengths differ.
pub fn password_ok(given: &[u8]) -> bool {
    let pw = PASSWORD.get().unwrap();
    !pw.is_empty() && crate::same(&sha256(given), &sha256(pw.as_bytes()))
}

/// The session's key in the database: SHA-256 of the cookie's 256 random bits and the password.
/// The database alone gives neither a usable cookie nor the password, and a new AUTH_PASSWORD ends every session.
pub fn key(token: &[u8], password: &str) -> String {
    let mut h = Sha256::new();
    h.update(token);
    h.update([0]);
    h.update(password.as_bytes());
    hex(&h.finalize())
}

// Failed logins, per address and overall. In memory: a restart starts over.

#[derive(Default)]
pub struct Limiter {
    /// address -> (failures in a row, no attempt before, last failure), in ms.
    ips: HashMap<IpAddr, (u32, i64, i64)>,
    global: VecDeque<i64>,
    known: HashSet<IpAddr>,
    /// Per address only, no overall cap: for secrets nobody can guess (webhook tokens), where the cap would only
    /// let anyone lock out every new address.
    no_global: bool,
}

/// The wait after `fails` failures in a row.
fn wait(fails: u32) -> i64 {
    if fails < FREE { 0 } else { (1000i64 << (fails - FREE).min(20)).min(MAX_WAIT) }
}

impl Limiter {
    pub fn per_address() -> Limiter {
        Limiter { no_global: true, ..Default::default() }
    }

    /// Runs `check` unless the address or everyone must wait: then Err(seconds to wait). Check and count
    /// happen under one lock, so parallel attempts can't get past the count.
    pub fn attempt(&mut self, ip: IpAddr, now: i64, check: impl FnOnce() -> bool) -> Result<bool, i64> {
        self.prune(now);
        let secs = |ms: i64| (ms + 999) / 1000;
        if let Some(&(_, until, _)) = self.ips.get(&ip).filter(|e| e.1 > now) {
            return Err(secs(until - now));
        }
        if !self.no_global && self.global.len() >= GLOBAL_MAX && !self.known.contains(&ip) {
            return Err(secs(self.global[0] + WINDOW - now).max(1));
        }
        let ok = check();
        if ok {
            self.ips.remove(&ip);
            if self.known.len() < KNOWN_MAX {
                self.known.insert(ip);
            }
        } else {
            let e = self.ips.entry(ip).or_default();
            e.0 += 1;
            *e = (e.0, now + wait(e.0), now);
            if !self.no_global {
                self.global.push_back(now);
            }
        }
        Ok(ok)
    }

    pub fn prune(&mut self, now: i64) {
        while self.global.front().is_some_and(|t| *t <= now - WINDOW) {
            self.global.pop_front();
        }
        self.ips.retain(|_, e| e.1 > now || e.2 > now - FORGET);
    }
}

pub static LIMITER: LazyLock<Mutex<Limiter>> = LazyLock::new(Default::default);

/// Who's asking, for the limits. The peer, or, only when the peer is this machine (the proxy in
/// front), the last address of X-Forwarded-For: the one the proxy saw. IPv6 by /64, what one client gets.
pub fn client_ip(peer: IpAddr, headers: &HeaderMap) -> IpAddr {
    let mut ip = peer.to_canonical();
    if ip.is_loopback() {
        let last = headers.get_all("x-forwarded-for").iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(',')).last();
        if let Some(fwd) = last.and_then(|v| v.trim().parse::<IpAddr>().ok()) {
            ip = fwd.to_canonical();
        }
    }
    match ip {
        IpAddr::V6(v6) => IpAddr::V6((u128::from(v6) & !((1u128 << 64) - 1)).into()),
        v4 => v4,
    }
}

/// Basic credentials (what follows "Basic "): any username, the password checked and counted like the login's.
pub fn basic(peer: IpAddr, headers: &HeaderMap, creds: &str) -> Result<bool, i64> {
    use base64ct::Encoding;
    let creds = base64ct::Base64::decode_vec(creds.trim()).unwrap_or_default();
    let pass = creds.splitn(2, |b| *b == b':').nth(1).unwrap_or_default();
    LIMITER.lock().unwrap().attempt(client_ip(peer, headers), db::now(), || password_ok(pass))
}

// The cookie

/// The host name of a Host header, without the port.
fn host_name(host: &str) -> &str {
    match host.strip_prefix('[') {
        Some(rest) => &host[..rest.find(']').map_or(host.len(), |i| i + 2)],
        None => host.split(':').next().unwrap_or(""),
    }
}

/// Secure, unless the page is on a loopback name over plain HTTP: then the browser wouldn't keep
/// it. Any other name gets it, so a login never travels unencrypted; plain HTTP is for this
/// machine only. A proxy on this machine says HTTPS with X-Forwarded-Proto.
pub fn secure(headers: &HeaderMap, peer: IpAddr) -> bool {
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    let loopback = matches!(host_name(&host), "localhost" | "127.0.0.1" | "[::1]");
    let https = peer.to_canonical().is_loopback() && headers.get("x-forwarded-proto").is_some_and(|p| p.as_bytes().eq_ignore_ascii_case(b"https"));
    !loopback || https
}

/// With Secure, the `__Host-` prefix: no other site or subdomain, and no page over HTTP, can set it.
fn cookie_name(secure: bool) -> &'static str {
    if secure { "__Host-superbot" } else { "superbot" }
}

fn set_cookie(secure: bool, value: &str, max_age: Option<i64>) -> String {
    let age = max_age.map(|s| format!("; Max-Age={s}")).unwrap_or_default();
    format!("{}={value}; Path=/; HttpOnly; SameSite=Strict{}{age}", cookie_name(secure), if secure { "; Secure" } else { "" })
}

/// Our cookie's tokens in the request: 64 hex characters each, anything else is skipped.
fn tokens(headers: &HeaderMap, secure: bool) -> Vec<Vec<u8>> {
    let name = cookie_name(secure);
    let pairs = headers.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(';'));
    pairs
        .filter_map(|p| p.trim().split_once('=').filter(|(k, _)| *k == name).map(|(_, v)| v))
        .filter(|v| v.len() == 64)
        .filter_map(|v| (0..32).map(|i| u8::from_str_radix(&v[2 * i..2 * i + 2], 16).ok()).collect())
        .collect()
}

pub fn has_cookie(headers: &HeaderMap, secure: bool) -> bool {
    !tokens(headers, secure).is_empty()
}

/// A cookie counts only on our own pages' requests: never cross-site (also where SameSite isn't
/// enforced), and a write must carry our header and our Origin.
pub fn same_origin(method: &Method, headers: &HeaderMap) -> bool {
    let site = headers.get("sec-fetch-site").map(|v| v.as_bytes());
    if site.is_some_and(|s| s != b"same-origin" && s != b"none") {
        return false;
    }
    if matches!(*method, Method::GET | Method::HEAD) {
        return true;
    }
    let ours = headers.get(CSRF_HEADER).is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(CSRF_VALUE.as_bytes()));
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()).unwrap_or("");
    let origin = origin.strip_prefix("https://").or_else(|| origin.strip_prefix("http://"));
    ours && !host.is_empty() && origin.is_some_and(|o| o.eq_ignore_ascii_case(host))
}

/// Without a password no cookie protects anything: a browser says when another site's page sends a request, and
/// that one may change nothing, nor open a socket. botctl and scripts send neither header and pass.
pub fn foreign(method: &Method, headers: &HeaderMap) -> bool {
    if matches!(*method, Method::GET | Method::HEAD) && !headers.contains_key(header::UPGRADE) {
        return false;
    }
    let text = |k: header::HeaderName| headers.get(k).map(|v| v.to_str().unwrap_or("?"));
    match headers.get("sec-fetch-site") {
        Some(site) => site != "same-origin" && site != "none",
        None => text(header::ORIGIN).is_some_and(|o| o.split_once("://").map(|(_, o)| o) != text(header::HOST)),
    }
}

/// Days from the settings, in ms: (most a session lasts, most it stays unused).
pub fn limits(db: &db::Db) -> (i64, i64) {
    (settings::get(db, "session_days") * DAY, settings::get(db, "session_idle_days") * DAY)
}

/// Is the session of this key still on? One that is over is removed. `input`: when the user last
/// did something on the page, if the request says; it marks the session used then (at most once a minute).
pub fn alive(db: &db::Db, key: &str, now: i64, input: Option<i64>) -> bool {
    let Some((created, used, expires)) = db.session(key) else { return false };
    let (age, idle) = limits(db);
    if now >= expires || now >= created + age || now >= used + idle {
        db.delete_session(key);
        return false;
    }
    if let Some(at) = input.filter(|at| at - used >= 60_000) {
        db.touch_session(key, at);
    }
    true
}

/// When the user last pressed a key, clicked or scrolled on our page: `X-SuperBot-Idle` is the seconds since.
/// Polls carry the same old input; the live stream, the session check and other clients carry none.
pub fn input_at(headers: &HeaderMap, now: i64) -> Option<i64> {
    let secs: i64 = headers.get(IDLE_HEADER)?.to_str().ok()?.parse().ok().filter(|s| *s >= 0)?;
    Some(now - secs.min(now / 1000) * 1000)
}

/// The key of the request's live session, if any. Only call it once `same_origin` passed. `touch`: the
/// user's input the request reports renews it (the API's requests, not the session check).
pub fn session(db: &db::Db, headers: &HeaderMap, secure: bool, touch: bool) -> Option<String> {
    let pw = PASSWORD.get().unwrap();
    let now = db::now();
    let input = if touch { input_at(headers, now) } else { None };
    tokens(headers, secure).iter().map(|t| key(t, pw)).find(|k| alive(db, k, now, input))
}

/// A request from a browser, which resends a Basic it once had on its own even after a logout, so from it
/// only the cookie counts. Chromium sends no Fetch Metadata over plain HTTP outside loopback, so also an
/// `Origin` or a `Mozilla/` User-Agent says browser. `curl`, `botctl` (Bearer), `deploy.py` (urllib) and
/// Node's fetch (`node`, only `Sec-Fetch-Mode`) send none of these.
pub fn browser(headers: &HeaderMap) -> bool {
    let ua = headers.get(header::USER_AGENT).map_or(&b""[..], |v| v.as_bytes());
    ["sec-fetch-site", "sec-fetch-dest", "sec-fetch-user"].iter().any(|h| headers.contains_key(*h))
        || headers.contains_key(header::ORIGIN)
        || ua.starts_with(b"Mozilla/")
}

fn no_store(status: StatusCode, cookie: Option<String>, body: Value) -> Response {
    let mut res = (status, [(header::CACHE_CONTROL, "no-store")], Json(body)).into_response();
    if let Some(c) = cookie {
        res.headers_mut().insert(header::SET_COOKIE, c.parse().unwrap());
    }
    res
}

fn cross_site() -> ApiError {
    ApiError(StatusCode::FORBIDDEN, "Cross-site request refused.".into())
}

/// 429 with how long to wait, for the login and for Basic.
pub fn too_many(secs: i64) -> Response {
    let body = Json(json!({ "error": format!("Too many attempts. Try again in {secs} s."), "retryAfter": secs }));
    (StatusCode::TOO_MANY_REQUESTS, [(header::RETRY_AFTER, secs.to_string()), (header::CACHE_CONTROL, "no-store".into())], body).into_response()
}

/// `{password, remember}`. Remember: the cookie outlives the browser, up to `session_days`; else it ends with it.
pub async fn login(State(app): State<AppState>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, body: axum::body::Bytes) -> Response {
    if PASSWORD.get().unwrap().is_empty() {
        return ApiError(StatusCode::BAD_REQUEST, "This server has no password: no login needed.".into()).into_response();
    }
    if !same_origin(&Method::POST, &headers) {
        return cross_site().into_response();
    }
    let v: Value = serde_json::from_slice(&body).unwrap_or_default();
    let given = v["password"].as_str().unwrap_or("");
    let now = db::now();
    let ip = client_ip(peer.ip(), &headers);
    match LIMITER.lock().unwrap().attempt(ip, now, || password_ok(given.as_bytes())) {
        Err(secs) => return too_many(secs),
        Ok(false) => return no_store(StatusCode::UNAUTHORIZED, None, json!({ "error": "Wrong password." })),
        Ok(true) => {}
    }
    let secure = secure(&headers, peer.ip());
    // A new token on every login; the one the browser had ends.
    for t in tokens(&headers, secure) {
        app.db.delete_session(&key(&t, PASSWORD.get().unwrap()));
    }
    let token = crate::random_bytes(32);
    let (age, _) = limits(&app.db);
    app.db.add_session(&key(&token, PASSWORD.get().unwrap()), now, now + age);
    let remember = v["remember"].as_bool().unwrap_or(false);
    no_store(StatusCode::OK, Some(set_cookie(secure, &hex(&token), remember.then_some(age / 1000))), json!({ "ok": true }))
}

/// Ends this browser's session, and tells the live streams to check theirs.
pub async fn logout(State(app): State<AppState>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap) -> Response {
    if !same_origin(&Method::POST, &headers) {
        return cross_site().into_response();
    }
    let secure = secure(&headers, peer.ip());
    for t in tokens(&headers, secure) {
        app.db.delete_session(&key(&t, PASSWORD.get().unwrap()));
    }
    app.send(json!({ "type": "session" }));
    no_store(StatusCode::OK, Some(set_cookie(secure, "", Some(0))), json!({ "ok": true }))
}

/// For the app at start: does this server want a login (`password`), and is this browser logged in (`ok`): with the
/// cookie, or with Basic as the API takes it (never from a browser). Asking doesn't renew the session.
pub async fn state(State(app): State<AppState>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap) -> Response {
    let password = !PASSWORD.get().unwrap().is_empty();
    let auth = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
    let ok = !password
        || crate::credentials(auth, "Basic").is_some_and(|c| !browser(&headers) && basic(peer.ip(), &headers, c) == Ok(true))
        || (same_origin(&Method::GET, &headers) && session(&app.db, &headers, secure(&headers, peer.ip()), false).is_some());
    no_store(StatusCode::OK, None, json!({ "password": password, "ok": ok }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn headers(list: &[(&'static str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in list {
            h.append(*k, HeaderValue::from_str(v).unwrap());
        }
        h
    }

    #[test]
    fn without_a_password_another_site_changes_nothing() {
        let h = |pairs: &[(&'static str, &str)]| pairs.iter().map(|&(k, v)| (header::HeaderName::from_static(k), v.parse().unwrap())).collect::<HeaderMap>();
        for no in [&[("sec-fetch-site", "cross-site")][..], &[("sec-fetch-site", "same-site")], &[("origin", "http://evil.test"), ("host", "localhost:3000")], &[("origin", "null"), ("host", "localhost:3000")]] {
            assert!(foreign(&Method::POST, &h(no)), "{no:?}");
            assert!(!foreign(&Method::GET, &h(no)), "reading is kept apart by the browser: {no:?}");
        }
        assert!(foreign(&Method::GET, &h(&[("upgrade", "websocket"), ("sec-fetch-site", "cross-site")])));
        for ok in [&[][..], &[("sec-fetch-site", "same-origin")], &[("sec-fetch-site", "none")], &[("origin", "http://localhost:3000"), ("host", "localhost:3000")]] {
            assert!(!foreign(&Method::POST, &h(ok)), "{ok:?}");
        }
    }

    #[test]
    fn hashes() {
        assert_eq!(hex(&sha256(b"abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let t = [7u8; 32];
        assert_eq!(key(&t, "pw"), key(&t, "pw"));
        assert_ne!(key(&t, "pw"), key(&t, "pw2"), "a new password ends every session");
        assert_ne!(key(&t, "pw"), key(&[8u8; 32], "pw"));
        assert_eq!(key(&t, "pw").len(), 64);
        assert!(!key(&t, "pw").contains(&hex(&t)), "the key doesn't hold the token");
    }

    #[test]
    fn waits_grow_per_address_and_a_success_starts_over() {
        let mut l = Limiter::default();
        let (a, b): (IpAddr, IpAddr) = ("203.0.113.1".parse().unwrap(), "203.0.113.2".parse().unwrap());
        for _ in 0..FREE - 1 {
            assert_eq!(l.attempt(a, 0, || false), Ok(false));
        }
        assert_eq!(l.attempt(a, 0, || false), Ok(false));
        // Now a waits 1 s, then 2, 4, ... and isn't even checked meanwhile.
        let mut checked = false;
        assert_eq!(l.attempt(a, 0, || { checked = true; true }), Err(1));
        assert!(!checked, "a wrong or right password during the wait isn't tried");
        assert_eq!(l.attempt(b, 0, || true), Ok(true), "another address doesn't wait");
        assert_eq!(l.attempt(a, 1000, || false), Ok(false));
        assert_eq!(l.attempt(a, 1000, || true), Err(2));
        assert_eq!(l.attempt(a, 3000, || false), Ok(false));
        assert_eq!(l.attempt(a, 3000, || true), Err(4));
        assert_eq!(wait(FREE + 30), MAX_WAIT, "capped");
        assert_eq!(l.attempt(a, 7000, || true), Ok(true));
        assert_eq!(l.attempt(a, 7000, || false), Ok(false), "a success starts over");
        // Forgotten a day after the last failure.
        l.prune(7000 + FORGET);
        assert!(l.ips.is_empty());
    }

    #[test]
    fn too_many_failures_overall_stop_every_login() {
        let mut l = Limiter::default();
        for i in 0..GLOBAL_MAX as u32 {
            let ip = IpAddr::from([10, 0, (i / 256) as u8, (i % 256) as u8]);
            assert_eq!(l.attempt(ip, 1000, || false), Ok(false));
        }
        assert_eq!(l.attempt("192.0.2.9".parse().unwrap(), 1000 + 60_000, || true), Err(14 * 60));
        assert_eq!(l.attempt("192.0.2.9".parse().unwrap(), 1000 + WINDOW, || true), Ok(true), "the window moved on");
        // An address that logged in before still gets in during an attack from others.
        for i in 0..GLOBAL_MAX as u32 {
            assert_eq!(l.attempt(IpAddr::from([10, 1, (i / 256) as u8, (i % 256) as u8]), 2 * WINDOW, || false), Ok(false));
        }
        assert_eq!(l.attempt("192.0.2.9".parse().unwrap(), 2 * WINDOW, || true), Ok(true), "known");
        assert!(l.attempt("192.0.2.10".parse().unwrap(), 2 * WINDOW, || true).is_err(), "unknown");
    }

    #[test]
    fn the_address_is_the_peer_or_what_the_local_proxy_saw() {
        let fwd = headers(&[("x-forwarded-for", "198.51.100.7, 203.0.113.5"), ("x-forwarded-for", "192.0.2.1")]);
        let local: IpAddr = "127.0.0.1".parse().unwrap();
        assert_eq!(client_ip(local, &fwd), "192.0.2.1".parse::<IpAddr>().unwrap(), "the last one, added by the proxy");
        assert_eq!(client_ip("::ffff:127.0.0.1".parse().unwrap(), &fwd), "192.0.2.1".parse::<IpAddr>().unwrap());
        assert_eq!(client_ip("203.0.113.9".parse().unwrap(), &fwd), "203.0.113.9".parse::<IpAddr>().unwrap(), "only a local peer is trusted");
        assert_eq!(client_ip(local, &headers(&[("x-forwarded-for", "junk")])), local);
        assert_eq!(client_ip(local, &HeaderMap::new()), local);
        assert_eq!(client_ip("2001:db8:1:2:3:4:5:6".parse().unwrap(), &HeaderMap::new()), "2001:db8:1:2::".parse::<IpAddr>().unwrap(), "IPv6 by /64");
    }

    #[test]
    fn secure_unless_loopback_over_http() {
        let local: IpAddr = "127.0.0.1".parse().unwrap();
        for (host, proto, peer, want) in [
            ("127.0.0.1:3000", "", local, false),
            ("localhost:3000", "", local, false),
            ("[::1]:3000", "", local, false),
            ("LOCALHOST", "", local, false),
            ("127.0.0.1:3000", "https", local, true),
            ("127.0.0.1:3000", "https", "203.0.113.1".parse().unwrap(), false), // only the local proxy says so
            ("bots.example.test", "", local, true),
            ("bots.example.test", "http", local, true),
            ("192.168.1.5:3000", "", "192.168.1.9".parse().unwrap(), true),
            ("localhost.example.test", "", local, true),
        ] {
            let h = headers(&[("host", host), ("x-forwarded-proto", proto)]);
            assert_eq!(secure(&h, peer), want, "{host} {proto}");
        }
        assert!(set_cookie(true, "ab", Some(60)).starts_with("__Host-superbot=ab; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=60"));
        assert_eq!(set_cookie(false, "ab", None), "superbot=ab; Path=/; HttpOnly; SameSite=Strict");
    }

    #[test]
    fn cookie_tokens() {
        let t = "ab".repeat(32);
        let h = headers(&[("cookie", &format!("x=1; superbot={t}; __Host-superbot=zz")), ("cookie", "superbot=short")]);
        assert_eq!(tokens(&h, false), vec![vec![0xab; 32]]);
        assert!(tokens(&h, true).is_empty(), "the Secure name only counts where it's set");
        assert!(tokens(&headers(&[("cookie", &format!("superbot={}", "g".repeat(64)))]), false).is_empty());
    }

    #[test]
    fn cookies_count_only_from_our_pages() {
        let ok = [("host", "bots.example.test"), ("origin", "https://bots.example.test"), ("x-requested-with", "SuperBot"), ("sec-fetch-site", "same-origin")];
        assert!(same_origin(&Method::POST, &headers(&ok)));
        assert!(same_origin(&Method::DELETE, &headers(&ok[..3])), "browsers without Sec-Fetch-Site");
        assert!(same_origin(&Method::POST, &headers(&[("host", "127.0.0.1:3000"), ("origin", "http://127.0.0.1:3000"), ("x-requested-with", "superbot")])));
        for (what, h) in [
            ("no custom header", headers(&[ok[0], ok[1], ok[3]])),
            ("no Origin", headers(&[ok[0], ok[2], ok[3]])),
            ("another Origin", headers(&[ok[0], ("origin", "https://evil.example"), ok[2]])),
            ("a sibling's Origin", headers(&[ok[0], ("origin", "https://x.bots.example.test"), ok[2]])),
            ("another port", headers(&[ok[0], ("origin", "https://bots.example.test:8443"), ok[2]])),
            ("Origin null", headers(&[ok[0], ("origin", "null"), ok[2]])),
            ("cross-site", headers(&[ok[0], ok[1], ok[2], ("sec-fetch-site", "cross-site")])),
            ("same-site", headers(&[ok[0], ok[1], ok[2], ("sec-fetch-site", "same-site")])),
            ("other value", headers(&[ok[0], ok[1], ("x-requested-with", "XMLHttpRequest")])),
        ] {
            assert!(!same_origin(&Method::POST, &h), "{what}");
        }
        // Reads: never cross-site; typed in the address bar is fine.
        assert!(same_origin(&Method::GET, &headers(&[("sec-fetch-site", "none")])));
        assert!(same_origin(&Method::GET, &HeaderMap::new()));
        assert!(!same_origin(&Method::GET, &headers(&[("sec-fetch-site", "cross-site")])));
    }

    #[test]
    fn sessions_end_on_age_idleness_and_their_end() {
        let dir = std::env::temp_dir().join(format!("login-sessions-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = db::Db::open(&dir.join("app.sqlite")).unwrap();
        let (age, idle) = limits(&db);
        assert_eq!((age, idle), (30 * DAY, 7 * DAY), "defaults");
        db.add_session("a", 0, age);
        assert!(alive(&db, "a", 6 * DAY, None));
        assert!(alive(&db, "a", 6 * DAY, Some(30_000)), "an input less than a minute after the last use writes nothing");
        assert_eq!(db.session("a").unwrap().1, 0);
        assert!(alive(&db, "a", 6 * DAY, Some(6 * DAY)), "used on day 6");
        assert!(alive(&db, "a", 12 * DAY, Some(12 * DAY)), "idle for 6 days");
        assert!(!alive(&db, "a", 19 * DAY + 1, Some(19 * DAY + 1)), "idle for 7 days: over, and removed");
        assert_eq!(db.session("a"), None);
        // The absolute end, also when it's used every day.
        db.add_session("b", 0, age);
        for d in 1..30 {
            assert!(alive(&db, "b", d * DAY, Some(d * DAY)), "day {d}");
        }
        assert!(!alive(&db, "b", 30 * DAY, Some(30 * DAY)));
        // Lower limits count for sessions already open; the end saved at the start still counts when they go up.
        db.add_session("c", 0, age);
        db.set_kv("set:session_idle_days", 1);
        assert!(!alive(&db, "c", DAY, None));
        db.set_kv("set:session_days", 365);
        db.set_kv("set:session_idle_days", 365);
        db.add_session("d", 0, age);
        assert!(!alive(&db, "d", age, None), "the end saved at login");
        // Pruning in the periodic task.
        db.del_kv("set:session_days");
        db.del_kv("set:session_idle_days");
        for (k, at) in [("e", 0), ("f", 10 * DAY), ("g", 20 * DAY)] {
            db.add_session(k, at, at + age);
        }
        let (age, idle) = limits(&db);
        assert_eq!(db.prune_sessions(20 * DAY, age, idle), 2, "e and f were idle for 7 days or more");
        assert!(db.session("g").is_some());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
