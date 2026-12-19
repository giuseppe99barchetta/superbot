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

/// Runtime capability: the notification plugin for the main window, on the configured origin only.
pub fn remote_capability(url: &Url) -> String {
    serde_json::json!({
        "identifier": "remote",
        "windows": ["main"],
        "remote": { "urls": [format!("{}/*", url.origin().ascii_serialization())] },
        "permissions": ["notification:allow-notify", "notification:allow-is-permission-granted", "notification:allow-request-permission"],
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
    fn capability_is_one_origin_and_notifications_only() {
        let v: serde_json::Value = serde_json::from_str(&remote_capability(&validate_url("https://a.example.com:8443/p").unwrap())).unwrap();
        assert_eq!(v["remote"]["urls"], serde_json::json!(["https://a.example.com:8443/*"]));
        assert!(v["permissions"].as_array().unwrap().iter().all(|p| p.as_str().unwrap().starts_with("notification:")));
    }
}
