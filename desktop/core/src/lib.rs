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
    if u.host_str().is_some_and(|h| h.contains('*')) { return Err("Not a valid URL".into()); } // would be a wildcard in the capability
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

/// Log form of a URL: scheme+host(+port) for http(s), the bare scheme for anything else. Never the path
/// (it may carry a token, e.g. /reset/<token>), the query or the fragment.
pub fn log_url(u: &Url) -> String {
    if matches!(u.scheme(), "http" | "https") { u.origin().ascii_serialization() } else { format!("{}:", u.scheme()) }
}

/// One line per event, appended; past 256 KB the old log is replaced by `.old`. Errors are ignored: logging never breaks the app.
pub fn log_line(path: &Path, msg: &str) {
    use io::Write;
    if let Some(d) = path.parent() { let _ = fs::create_dir_all(d); }
    if fs::metadata(path).map(|m| m.len() > 256 * 1024).unwrap_or(false) { let _ = fs::rename(path, path.with_extension("old")); }
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let mut o = fs::OpenOptions::new();
    o.create(true).append(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600); // owner only; on Windows the file lives in the user's own app folder
    if let Ok(mut f) = o.open(path) {
        #[cfg(unix)]
        let _ = fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o600)); // a log from an older version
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

/// Every server address gets a window with a label never used before, and its own capability for that label only:
/// Tauri keeps the permissions of a label for the life of the process, so an old origin must not find them on a new window.
pub fn main_label(n: u64) -> String { if n == 0 { "main".into() } else { format!("main-{n}") } }

pub fn is_main(label: &str) -> bool { label == "main" || label.strip_prefix("main-").is_some_and(|n| n.parse::<u64>().is_ok()) }

/// The page script that opens a Bot's chat after a click on a system notification. The id comes from the
/// notification's own payload, so only a plain id is accepted; the page does the rest (event "superbot:open-chat").
pub fn open_chat_script(bot_id: &str) -> Option<String> {
    let ok = !bot_id.is_empty() && bot_id.len() <= 64 && bot_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    ok.then(|| format!("window.dispatchEvent(new CustomEvent('superbot:open-chat',{{detail:'{bot_id}'}}))"))
}

pub fn remote_capability(url: &Url, label: &str) -> String {
    serde_json::json!({
        "identifier": format!("remote-{label}"),
        "windows": [label],
        "local": false,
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
    fn open_chat_script_takes_plain_ids_only() {
        assert!(open_chat_script("a1b2-c_3").unwrap().contains("detail:'a1b2-c_3'"));
        for bad in ["", "a'b", "a\\b", "a b", "</script>", &"x".repeat(65)] { assert!(open_chat_script(bad).is_none(), "{bad}"); }
    }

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
        assert_eq!(log_url(&Url::parse("https://a.example.com:8443/p?token=s#f").unwrap()), "https://a.example.com:8443");
        assert_eq!(log_url(&Url::parse("mailto:SECRET@x.com").unwrap()), "mailto:");
        let p = std::env::temp_dir().join(format!("sbl-{}/x.log", std::process::id()));
        log_line(&p, "a\nb");
        log_line(&p, "c");
        assert_eq!(fs::read_to_string(&p).unwrap().lines().count(), 2);
        for s in ["https://a.example.com/reset/SECRET?t=SECRET#SECRET", "ftp://a.example.com/reset/SECRET", "file:///reset/SECRET"] {
            log_line(&p, &format!("navigate deny {}", log_url(&Url::parse(s).unwrap())));
        }
        assert!(!fs::read_to_string(&p).unwrap().contains("SECRET"));
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&fs::metadata(&p).unwrap().permissions()) & 0o777, 0o600);
        let _ = fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn windows_never_share_a_label() {
        assert_eq!((main_label(0), main_label(2)), ("main".into(), "main-2".into()));
        assert!(is_main("main") && is_main("main-7"));
        for l in ["setup", "error", "main-", "main-x", "mainx", "xmain-1", "main-1-2"] { assert!(!is_main(l), "{l}"); }
        let u = validate_url("https://a.example.com").unwrap();
        let (a, b): (serde_json::Value, serde_json::Value) = (serde_json::from_str(&remote_capability(&u, &main_label(0))).unwrap(), serde_json::from_str(&remote_capability(&u, &main_label(1))).unwrap());
        assert_ne!(a["identifier"], b["identifier"]);
        assert_eq!((&a["windows"], &b["windows"]), (&serde_json::json!(["main"]), &serde_json::json!(["main-1"])));
        bad("https://*.example.com");
        bad("https://a*.example.com");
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
        let v: serde_json::Value = serde_json::from_str(&remote_capability(&validate_url("https://a.example.com:8443/p").unwrap(), "main")).unwrap();
        assert_eq!(v["remote"]["urls"], serde_json::json!(["https://a.example.com:8443/*"]));
        let p: Vec<&str> = v["permissions"].as_array().unwrap().iter().map(|p| p.as_str().unwrap()).collect();
        assert_eq!(v["local"], false);
        assert_eq!(p.len(), 10);
        // Never fs, shell, http, or any window call beyond minimize/maximize/close/drag/read-maximized.
        assert!(p.iter().all(|p| p.starts_with("notification:") || p.starts_with("core:window:allow-") || *p == "allow-titlebar-ready"));
        assert!(!p.iter().any(|p| p.contains("destroy") || p.contains("decorations") || p.contains("set-")));
    }
}
