//! Pure logic of the desktop shell (no GUI libraries): URL rules, config file, remote capability.
use std::{fs, io, path::Path};
use url::{Host, Url};

/// The one thing the app stores: the origin of the SuperBot server. No secrets.
#[derive(serde::Serialize, serde::Deserialize, Debug, PartialEq)]
pub struct Config {
    pub url: String,
}

/// https only; plain http only for the machine itself. Returns the origin (no path, query or login).
pub fn validate_url(input: &str) -> Result<Url, String> {
    let u = Url::parse(input.trim()).map_err(|_| "Not a valid URL")?;
    if !u.username().is_empty() || u.password().is_some() {
        return Err("No login in the URL".into());
    }
    let local = match u.host() {
        Some(Host::Domain(d)) => d == "localhost",
        Some(Host::Ipv4(a)) => a.is_loopback(),
        Some(Host::Ipv6(a)) => a.is_loopback(),
        None => false,
    };
    match u.scheme() {
        "https" if u.host().is_some() => {}
        "http" if local => {}
        "http" => return Err("Use https (http only for localhost)".into()),
        _ => return Err("Use an https:// address".into()),
    }
    Url::parse(&u.origin().ascii_serialization()).map_err(|_| "Not a valid URL".into())
}

/// A navigation stays inside the app only on the configured origin.
pub fn same_origin(allowed: &Url, target: &Url) -> bool {
    allowed.origin() == target.origin()
}

/// The webview may stay on the configured origin; about:blank is the empty page every webview starts from.
pub fn nav_allowed(allowed: &Url, target: &Url) -> bool {
    target.as_str() == "about:blank" || same_origin(allowed, target)
}

/// A page that finished loading somewhere other than the configured origin is an error page (or a stray redirect).
/// about:blank is not a failure: it is the start.
pub fn load_failed(allowed: &Url, finished: &Url) -> bool {
    !nav_allowed(allowed, finished)
}

/// Log form of a URL: origin and path only, never query or fragment (they may carry tokens).
pub fn log_url(u: &Url) -> String {
    format!("{}{}", u.origin().ascii_serialization(), u.path())
}

/// One line per event, appended; past 256 KB the old log is replaced by `.old`. Errors are ignored: logging never breaks the app.
pub fn log_line(path: &Path, msg: &str) {
    use io::Write;
    if let Some(d) = path.parent() { let _ = fs::create_dir_all(d); }
    if fs::metadata(path).map(|m| m.len() > 256 * 1024).unwrap_or(false) { let _ = fs::rename(path, path.with_extension("old")); }
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{t} {}", msg.replace(['\n', '\r'], " "));
    }
}

pub fn load(path: &Path) -> Option<Url> {
    let c: Config = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    validate_url(&c.url).ok() // a hand-edited file gets the same rules
}

pub fn save(path: &Path, url: &Url) -> io::Result<()> {
    if let Some(d) = path.parent() { fs::create_dir_all(d)?; }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, serde_json::to_vec(&Config { url: url.origin().ascii_serialization() })?)?;
    fs::rename(tmp, path)
}

/// Runtime capability for the main window, on the configured origin only: notifications, the title bar's window
/// controls (and the drag region's double-click), and one app command that removes the native bar.
pub const REMOTE_PERMISSIONS: [&str; 9] = [
    "notification:allow-notify", "notification:allow-is-permission-granted", "notification:allow-request-permission",
    "core:window:allow-minimize", "core:window:allow-toggle-maximize", "core:window:allow-close", "core:window:allow-start-dragging",
    "core:window:allow-internal-toggle-maximize", "core:window:allow-is-maximized",
];
pub const REMOTE_APP_PERMISSION: &str = "allow-titlebar-ready";

pub fn remote_capability(url: &Url) -> String {
    serde_json::json!({
        "identifier": "remote",
        "windows": ["main"],
        "remote": { "urls": [format!("{}/*", url.origin().ascii_serialization())] },
        "permissions": REMOTE_PERMISSIONS.iter().chain([&REMOTE_APP_PERMISSION]).collect::<Vec<_>>(),
    }).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn ok(s: &str) -> String { validate_url(s).unwrap().to_string() }
    fn bad(s: &str) { assert!(validate_url(s).is_err(), "{s}"); }

    #[test]
    fn urls() {
        assert_eq!(ok(" https://bots.example.com/some/path?x=1#f "), "https://bots.example.com/");
        assert_eq!(ok("https://bots.example.com:8443"), "https://bots.example.com:8443/");
        assert_eq!(ok("http://localhost:3000"), "http://localhost:3000/");
        assert_eq!(ok("http://127.0.0.1:3000/"), "http://127.0.0.1:3000/");
        assert_eq!(ok("http://[::1]:3000/"), "http://[::1]:3000/");
        for s in ["http://bots.example.com", "http://192.168.1.5", "http://localhost.evil.com", "ftp://x.com", "file:///etc/passwd",
                  "javascript:alert(1)", "https://u:p@x.com", "https://", "bots.example.com", "", "tauri://localhost", "http://0.0.0.0"] { bad(s); }
    }

    #[test]
    fn origins() {
        let a = validate_url("https://a.example.com").unwrap();
        assert!(same_origin(&a, &Url::parse("https://a.example.com/x?y").unwrap()));
        for s in ["https://a.example.com.evil.com/", "https://b.example.com/", "http://a.example.com/", "https://a.example.com:444/"] {
            assert!(!same_origin(&a, &Url::parse(s).unwrap()), "{s}");
        }
    }

    #[test]
    fn navigation_filter() {
        let a = validate_url("https://a.example.com:8443").unwrap();
        let u = |s: &str| Url::parse(s).unwrap();
        for s in ["about:blank", "https://a.example.com:8443", "https://a.example.com:8443/", "https://A.Example.com:8443/x?y=1#z"] {
            assert!(nav_allowed(&a, &u(s)), "{s}");
        }
        for s in ["https://a.example.com/", "https://a.example.com:8444/", "http://a.example.com:8443/", "https://b.example.com:8443/",
                  "file:///etc/passwd", "javascript:alert(1)", "about:srcdoc", "data:text/html,x", "tauri://localhost/index.html"] {
            assert!(!nav_allowed(&a, &u(s)), "{s}");
        }
        // default port and explicit port are the same origin
        let b = validate_url("https://b.example.com").unwrap();
        assert!(nav_allowed(&b, &u("https://b.example.com:443/x")));
    }

    #[test]
    fn failure_and_log() {
        let a = validate_url("https://a.example.com").unwrap();
        assert!(!load_failed(&a, &Url::parse("https://a.example.com/x").unwrap()));
        assert!(!load_failed(&a, &Url::parse("about:blank").unwrap()));
        assert!(load_failed(&a, &Url::parse("chrome-error://chromewebdata/").unwrap()));
        assert_eq!(log_url(&Url::parse("https://a.example.com/p?token=s#f").unwrap()), "https://a.example.com/p");
        let p = std::env::temp_dir().join(format!("sbl-{}/x.log", std::process::id()));
        log_line(&p, "a\nb");
        log_line(&p, "c");
        assert_eq!(fs::read_to_string(&p).unwrap().lines().count(), 2);
        let _ = fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn config_roundtrip_and_tampering() {
        let d = std::env::temp_dir().join(format!("sbd-{}", std::process::id()));
        let p = d.join("sub/config.json");
        assert!(load(&p).is_none());
        let u = validate_url("https://a.example.com/x").unwrap();
        save(&p, &u).unwrap();
        assert_eq!(load(&p).unwrap(), u);
        fs::write(&p, r#"{"url":"http://evil.example.com"}"#).unwrap();
        assert!(load(&p).is_none());
        fs::write(&p, "not json").unwrap();
        assert!(load(&p).is_none());
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn capability_is_one_origin_and_a_short_list() {
        let v: serde_json::Value = serde_json::from_str(&remote_capability(&validate_url("https://a.example.com:8443/p").unwrap())).unwrap();
        assert_eq!(v["remote"]["urls"], serde_json::json!(["https://a.example.com:8443/*"]));
        let p: Vec<&str> = v["permissions"].as_array().unwrap().iter().map(|p| p.as_str().unwrap()).collect();
        assert_eq!(p.len(), 10);
        // Never fs, shell, http, or any window call beyond minimize/maximize/close/drag/read-maximized.
        assert!(p.iter().all(|p| p.starts_with("notification:") || p.starts_with("core:window:allow-") || *p == "allow-titlebar-ready"));
        assert!(!p.iter().any(|p| p.contains("destroy") || p.contains("decorations") || p.contains("set-")));
    }
}
