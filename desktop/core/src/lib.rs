//! Pure logic of the desktop shell (no GUI libraries): URL rules, config file, remote capability.
use std::{fs, io, path::Path, time::Duration};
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
/// On macOS and Linux the frames of the page are asked for too: about:srcdoc is the text the page itself put in one (the preview
/// of an HTML file, web/src/components/HtmlFrame.svelte). Where that text then tries to go is asked for again.
pub fn nav_allowed(allowed: &Url, target: &Url) -> bool {
    target.as_str() == "about:blank" || (target.scheme() == "about" && target.path() == "srcdoc") || same_origin(allowed, target)
}

/// A page that finished loading somewhere other than the configured origin is an error page (or a stray redirect).
/// about:blank is not a failure: it is the start.
pub fn load_failed(allowed: &Url, finished: &Url) -> bool {
    !nav_allowed(allowed, finished)
}

#[derive(Debug, PartialEq, Eq)]
pub enum Download { Save, Refuse, Saved, Failed, Quiet }

/// What to do with a download of the page: `done` is None when it starts, then whether it worked.
/// Only files of the configured origin are saved; the end of a refused one is quiet.
pub fn download_step(allowed: &Url, target: &Url, done: Option<bool>) -> Download {
    match (same_origin(allowed, target), done) {
        (true, None) => Download::Save,
        (false, None) => Download::Refuse,
        (true, Some(true)) => Download::Saved,
        (true, Some(false)) => Download::Failed,
        (false, Some(_)) => Download::Quiet,
    }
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
/// controls (and the drag region's double-click), the window theme (light/dark/system, for the native bar on macOS),
/// and the app commands below.
pub const REMOTE_PERMISSIONS: [&str; 10] = [
    "notification:allow-notify", "notification:allow-is-permission-granted", "notification:allow-request-permission",
    "core:window:allow-minimize", "core:window:allow-toggle-maximize", "core:window:allow-close", "core:window:allow-start-dragging",
    "core:window:allow-internal-toggle-maximize", "core:window:allow-is-maximized", "core:window:allow-set-theme",
];
pub const REMOTE_APP_PERMISSIONS: [&str; 2] = ["allow-titlebar-ready", "allow-set-status"];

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
        "permissions": REMOTE_PERMISSIONS.iter().chain(REMOTE_APP_PERMISSIONS.iter()).collect::<Vec<_>>(),
    }).to_string()
}

/// What the page tells the shell about the Bots: unread chats and what the team is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Work { Idle, Working, Waiting }

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Status { pub unread: u32, pub work: Work }

const MAX_UNREAD: i64 = 999;

/// The page is not trusted with more than a small number and a fixed word.
pub fn parse_status(unread: i64, state: &str) -> Result<Status, String> {
    let work = match state { "idle" => Work::Idle, "work" => Work::Working, "wait" => Work::Waiting, _ => return Err("Unknown state".into()) };
    if unread < 0 { return Err("Bad count".into()); }
    Ok(Status { unread: unread.min(MAX_UNREAD) as u32, work })
}

pub fn status_tooltip(s: &Status) -> String {
    let what = match s.work { Work::Idle => "All quiet", Work::Working => "Bots at work", Work::Waiting => "Waiting for you" };
    match s.unread { 0 => format!("SuperBot: {what}"), n => format!("SuperBot: {what}, {n} unread") }
}

pub fn status_rgb(w: Work) -> [u8; 3] {
    match w { Work::Idle => [0x8a, 0x93, 0xa0], Work::Working => [0x3b, 0x82, 0xf6], Work::Waiting => [0xf5, 0x9e, 0x0b] }
}

/// RGBA of the icon with a coloured dot in the bottom-right corner (the tray icon that shows the state).
pub fn dot_on(rgba: &[u8], w: u32, h: u32, rgb: [u8; 3]) -> Option<Vec<u8>> {
    if w == 0 || h == 0 || rgba.len() != (w as usize) * (h as usize) * 4 { return None; }
    let mut out = rgba.to_vec();
    let (r, cx, cy) = (w.min(h) as f32 * 0.22, w as f32 * 0.74, h as f32 * 0.74);
    for y in 0..h { for x in 0..w {
        let d = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
        if d <= r {
            let i = ((y * w + x) * 4) as usize;
            out[i..i + 4].copy_from_slice(&[rgb[0], rgb[1], rgb[2], 255]);
        } else if d <= r * 1.35 { // thin light ring so the dot reads on any background
            let i = ((y * w + x) * 4) as usize;
            out[i..i + 4].copy_from_slice(&[255, 255, 255, 255]);
        }
    } }
    Some(out)
}

/// A plain disc for the taskbar overlay (Windows), `size` pixels square.
pub fn disc(size: u32, rgb: [u8; 3]) -> Vec<u8> {
    let c = size as f32 / 2.0;
    (0..size * size).flat_map(|i| {
        let (x, y) = ((i % size) as f32 + 0.5, (i / size) as f32 + 0.5);
        if ((x - c).powi(2) + (y - c).powi(2)).sqrt() <= c { [rgb[0], rgb[1], rgb[2], 255] } else { [0; 4] }
    }).collect()
}

/// Seconds to wait before reconnect attempt `n` (0 is the first): 2, 4, 8, 16, then 30 for good.
pub fn backoff(n: u32) -> Duration { Duration::from_secs((2u64 << n.min(4)).min(30)) }


/// Where updates come from: the `latest.json` of the latest GitHub release of the repository the app was built from
/// (`owner/name`, set by CI at build time). Fixed in the binary: the user cannot point the app elsewhere.
pub fn update_endpoint(repo: &str) -> Option<Url> {
    let part = |p: &str| !p.is_empty() && p != "." && p != ".." && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    let (owner, name) = repo.split_once('/')?;
    if !part(owner) || !part(name) { return None; }
    Url::parse(&format!("https://github.com/{owner}/{name}/releases/latest/download/latest.json")).ok()
}

/// The updater is on only with a signing public key and a known repository; otherwise the reason, for the user.
pub fn update_source(pubkey: &str, repo: Option<&str>) -> Result<Url, &'static str> {
    if pubkey.trim().is_empty() { return Err("Automatic updates are off in this build: it has no update signing key."); }
    repo.and_then(update_endpoint).ok_or("Automatic updates are off in this build: it does not know where its releases are.")
}

/// Updates and their downloads travel only over https (the signature is checked anyway).
pub fn https_only(u: &Url) -> bool { u.scheme() == "https" && u.host().is_some() }

/// Only a strictly newer version is offered: never the same one, never a downgrade. Unparsable versions are refused.
pub fn is_newer(current: &str, offered: &str) -> bool {
    match (semver::Version::parse(current), semver::Version::parse(offered)) {
        (Ok(c), Ok(o)) => o > c,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn ok(s: &str) -> String { validate_url(s).unwrap().to_string() }
    fn bad(s: &str) { assert!(validate_url(s).is_err(), "{s}"); }

    #[test]
    fn status_is_validated() {
        assert_eq!(parse_status(3, "wait").unwrap(), Status { unread: 3, work: Work::Waiting });
        assert_eq!(parse_status(1_000_000, "idle").unwrap().unread, 999);
        assert!(parse_status(-1, "idle").is_err());
        for bad in ["", "WORK", "work ", "<b>"] { assert!(parse_status(0, bad).is_err(), "{bad}"); }
        assert_eq!(status_tooltip(&parse_status(0, "idle").unwrap()), "SuperBot: All quiet");
        assert_eq!(status_tooltip(&parse_status(2, "work").unwrap()), "SuperBot: Bots at work, 2 unread");
        assert_ne!(status_rgb(Work::Idle), status_rgb(Work::Waiting));
    }

    #[test]
    fn dot_and_disc_draw_inside_the_image() {
        let base = vec![10u8; 32 * 32 * 4];
        let d = dot_on(&base, 32, 32, [1, 2, 3]).unwrap();
        assert_eq!(d.len(), base.len());
        assert_eq!(&d[(24 * 32 + 24) * 4..][..4], &[1, 2, 3, 255]); // inside the dot
        assert_eq!(&d[..4], &base[..4]); // the corner is untouched
        assert!(dot_on(&base, 31, 32, [0; 3]).is_none() && dot_on(&[], 0, 0, [0; 3]).is_none());
        let o = disc(16, [9, 9, 9]);
        assert_eq!((o.len(), &o[(8 * 16 + 8) * 4..][..4], &o[..4]), (16 * 16 * 4, &[9, 9, 9, 255][..], &[0, 0, 0, 0][..]));
    }

    #[test]
    fn backoff_grows_then_stops_at_30s() {
        let s: Vec<u64> = (0..8).map(|n| backoff(n).as_secs()).collect();
        assert_eq!(s, [2, 4, 8, 16, 30, 30, 30, 30]);
        assert_eq!(backoff(u32::MAX).as_secs(), 30);
    }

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
    fn downloads_of_the_origin_are_saved_and_their_end_is_told() {
        let a = validate_url("https://a.example.com").unwrap();
        let steps = |s: &str| [None, Some(true), Some(false)].map(|done| download_step(&a, &Url::parse(s).unwrap(), done));
        // What the page saves is a blob: URL of its own origin.
        for s in ["blob:https://a.example.com/0b7c-1", "https://a.example.com/api/bots/x/files?path=y"] {
            assert_eq!(steps(s), [Download::Save, Download::Saved, Download::Failed], "{s}");
        }
        for s in ["https://b.example.com/x", "blob:https://b.example.com/0b7c-1", "blob:null/0b7c-1", "data:text/plain,x", "file:///etc/passwd"] {
            assert_eq!(steps(s), [Download::Refuse, Download::Quiet, Download::Quiet], "{s}");
        }
    }

    /// The wiring only, not the behaviour: a Mac alone can run these two, so this checks that the shell still has them: without the first WebKit cancels every
    /// download, without the second a click on the Dock leaves the window hidden.
    #[test]
    fn macos_downloads_and_dock_are_handled() {
        let shell: String = include_str!("../../app/src/main.rs").split_whitespace().collect();
        for s in ["#[cfg(target_os=\"macos\")]letwin={letown=url.clone();win.on_download(move|w,ev|download(w.app_handle(),&own,ev))};win.build()?;",
                  "#[cfg(target_os=\"macos\")]ifletRunEvent::Reopen{..}=ev{show(app);}"] {
            assert!(shell.contains(s), "{s}");
        }
    }

    #[test]
    fn navigation_filter() {
        let a = validate_url("https://a.example.com:8443").unwrap();
        let u = |s: &str| Url::parse(s).unwrap();
        for s in ["about:blank", "about:srcdoc", "about:srcdoc#part", "https://a.example.com:8443", "https://a.example.com:8443/", "https://A.Example.com:8443/x?y=1#z"] {
            assert!(nav_allowed(&a, &u(s)), "{s}");
        }
        for s in ["https://a.example.com/", "https://a.example.com:8444/", "http://a.example.com:8443/", "https://b.example.com:8443/",
                  "file:///etc/passwd", "javascript:alert(1)", "about:config", "about:srcdoc2", "data:text/html,x", "tauri://localhost/index.html"] {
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
        assert_eq!(p.len(), 12);
        assert!(p.contains(&"core:window:allow-set-theme"));
        // Never fs, shell, http, or any window call beyond minimize/maximize/close/drag/read-maximized/theme.
        assert!(p.iter().all(|p| p.starts_with("notification:") || p.starts_with("core:window:allow-") || *p == "allow-titlebar-ready" || *p == "allow-set-status"));
        assert!(!p.iter().any(|p| p.contains("destroy") || p.contains("decorations") || (p.starts_with("core:window:allow-set-") && *p != "core:window:allow-set-theme")));
    }

    #[test]
    fn updates_only_newer_and_only_https() {
        assert!(is_newer("0.1.3", "0.1.4"));
        assert!(is_newer("0.1.3", "0.2.0"));
        assert!(is_newer("0.1.3-beta.1", "0.1.3"));
        assert!(!is_newer("0.1.3", "0.1.3"));
        assert!(!is_newer("0.1.3", "0.1.2"));
        assert!(!is_newer("0.1.3", "0.1.3-rc.1"));
        assert!(!is_newer("0.1.3", "v0.1.4"));
        assert!(!is_newer("0.1.3", "999"));
        assert!(!is_newer("x", "0.1.4"));
        assert!(https_only(&Url::parse("https://github.com/a/b/releases/download/x/app.exe").unwrap()));
        for u in ["http://github.com/a", "file:///tmp/a", "ftp://x/a", "data:text/plain,a"] { assert!(!https_only(&Url::parse(u).unwrap()), "{u}"); }
    }

    #[test]
    fn update_source_is_fixed_and_off_without_key() {
        let u = update_endpoint("owner/repo").unwrap();
        assert_eq!(u.as_str(), "https://github.com/owner/repo/releases/latest/download/latest.json");
        assert!(https_only(&u));
        for r in ["", "owner", "/repo", "owner/", "a/b/c", "../x", "a/..", "a b/c", "a/b?x", "a/b#x", "a@evil.com/b", "a:1/b"] {
            assert!(update_endpoint(r).is_none(), "{r}");
        }
        assert!(update_source("", Some("owner/repo")).is_err());
        assert!(update_source("  ", Some("owner/repo")).is_err());
        assert!(update_source("KEY", None).is_err());
        assert!(update_source("KEY", Some("bad")).is_err());
        assert_eq!(update_source("KEY", Some("owner/repo")).unwrap(), u);
        // The server's pages never get the updater or dialogs: they are driven by the shell only.
        let cap = remote_capability(&Url::parse("https://example.com").unwrap(), "main");
        assert!(!cap.contains("updater") && !cap.contains("dialog"));
    }
}
