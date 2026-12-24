# Desktop updates

The desktop app updates itself from the GitHub releases of the repository it was built from, with `tauri-plugin-updater`.

## How it behaves
- At start the app checks in the background (the window never waits). If there is nothing new, or the check fails, it says nothing (the log has the reason).
- Tray > **Check for updates** checks on demand and always answers: up to date, update available, off, or error.
- Nothing is installed without the user: a dialog shows the new and the current version, with **Install** and **Later**. After the install the app restarts.

## Security
- Each update file is signed with a private key that lives only with the maintainer and in a repository secret. The app holds the public key (`plugins.updater.pubkey` in `desktop/app/tauri.conf.json`) and installs nothing whose signature does not match.
- `requireSignedVersion`: the signature also covers the version number, so a tampered `latest.json` cannot pass off an old, validly signed release as new.
- Only a strictly newer version is offered (`core::is_newer`): never the same one, never a downgrade; the plugin's "allow downgrades" stays off.
- https only: the endpoint is fixed at `https://github.com/<owner>/<repo>/releases/latest/download/latest.json` (`<owner>/<repo>` set by CI from the repository that builds), and a download that is not https is refused (`core::https_only`). Nothing about it can be changed by the user or by the server.
- The updater is driven only by the app's own Rust code (tray and start). No window, and above all no page of the remote server, gets any updater or dialog permission.
- Without the public key, or in a build made outside CI, the updater is not loaded at all and the tray item explains why.

## Turning it on (once, on your own computer)
1. Make the key pair. It asks for a password: use a strong one.
   ```sh
   npx @tauri-apps/cli signer generate -w ~/.tauri/superbot-desktop.key
   ```
   This writes `~/.tauri/superbot-desktop.key` (private) and `~/.tauri/superbot-desktop.key.pub` (public). Keep the private key and its password in your password manager. Never commit them, never paste them in a chat or an issue. If they are lost, installed apps can no longer be updated: users must reinstall by hand.
2. Add two repository secrets (GitHub > Settings > Secrets and variables > Actions, or with `gh`):
   ```sh
   gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/superbot-desktop.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD   # type the password at the prompt
   ```
3. Put the public key in the app: paste the whole content of `~/.tauri/superbot-desktop.key.pub` as the value of `plugins.updater.pubkey` in `desktop/app/tauri.conf.json` and commit it. It is public by design.
4. Release as usual (add the version's section to `desktop/CHANGELOG.md`, bump the version, tag `desktop-vX.Y.Z`; CI fails without the section). The release now also has `.sig` files and `latest.json`.

The first release with the key must be installed by hand; from then on the app updates itself.

Until both the secret and the public key are there, the workflow still builds the installers (with a warning, no update files) and the app runs normally with updates off.

## Good to know
- Updates come from the release GitHub marks as **Latest**. Do not mark a release without `latest.json` (for example a server release) as Latest, or update checks fail (they fail closed: nothing is installed).
- Changing the key: publish one more release signed with the old key that carries the new public key; only after that, switch the secrets to the new key.
- If the private key leaks: remove the secrets, make a new key pair, and tell users to reinstall by hand.
