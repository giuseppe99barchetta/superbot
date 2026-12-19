fn main() {
    // App commands need a permission: only the local setup window gets `allow-save-url`, never a remote page; only `allow-titlebar-ready` goes to the remote origin.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["save_url", "change_address", "titlebar_ready"]))).unwrap();
}
