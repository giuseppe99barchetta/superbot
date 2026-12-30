# Install SuperBot

From an empty Linux server to a running SuperBot. Every `<...>` is yours to fill in.

**Read this first.** Bots run with permission prompts off: whoever can log in to SuperBot, or trick a Bot, can run any command as the Linux user that runs it. Use a machine (or VM) of its own, with nothing on it you can't afford to lose or leak. See [Security](#security).

## 1. What you need

- A Linux server with systemd, x86_64. Bot screens (optional) need Ubuntu 24.04 or later.
- 4 GB of RAM, 8 GB if Bots use browsers. About 3 GB of disk for the build, more for the Bots' files.
- Node 22.12 or later, only to build the web app.
- Rust 1.89 or later, from [rustup](https://rustup.rs).
- `git`, `curl` and a C compiler. The in-app updater also needs `python3` (3.11+) and `cron`.
- An account or API key for at least one agent: Claude Code, Codex, or Pi.

As root, make a normal user for SuperBot (Claude Code refuses to skip permissions as root) and install the packages:

```sh
apt-get update && apt-get install -y git curl build-essential python3 cron
adduser --disabled-password --gecos "" superbot
```

Install Node from [nodejs.org](https://nodejs.org/en/download) or your distribution, and check `node -v`: many distributions ship an older one.

The next steps, up to the service, are for that user: `su - superbot`.

```sh
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
. "$HOME/.cargo/env"
```

## 2. Install and log in to an agent

One is enough. Log in as the `superbot` user: Bots use that user's login.

| Agent | Install | Log in |
|---|---|---|
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude auth login`, or `ANTHROPIC_API_KEY` in `.env` |
| Codex | `npm install -g --prefix ~/.local @openai/codex` | `codex login --device-auth`, or `codex login --with-api-key` |
| Pi | `npm install -g --prefix ~/.local @earendil-works/pi-coding-agent` | the provider's key in `.env`, e.g. `OPENROUTER_API_KEY` |

All three end up in `~/.local/bin`. Check that the agent answers before you go on, e.g. `~/.local/bin/claude -p "say hi"`.

## 3. Build

```sh
git clone https://github.com/giuseppe99barchetta/superbot.git ~/superbot
cd ~/superbot
npm --prefix web ci --ignore-scripts
npm --prefix web run build                                      # first: the web app goes inside botd
SUPERBOT_COMMIT=$(git rev-parse HEAD) cargo build --release     # several minutes
```

This makes `target/release/botd` (the server) and `target/release/botctl` (the Bots' command). Keep them in the same folder.

### Or download the programs

Only if the [Releases page](https://github.com/giuseppe99barchetta/superbot/releases) has a `v...` release with a `superbot-<tag>-x86_64-linux.tar.gz` file (`desktop-v...` releases are the desktop app). It replaces the build above, so you need neither Node nor Rust. It needs glibc 2.36 or later (Debian 12, Ubuntu 24.04).

```sh
git clone --branch <tag> https://github.com/giuseppe99barchetta/superbot.git ~/superbot   # the settings example and scripts
cd "$(mktemp -d)"
url=https://github.com/giuseppe99barchetta/superbot/releases/download/<tag>
curl --proto '=https' -fLO "$url/superbot-<tag>-x86_64-linux.tar.gz" -fLO "$url/superbot-<tag>-x86_64-linux.tar.gz.sha256"
sha256sum -c superbot-<tag>-x86_64-linux.tar.gz.sha256      # must say OK
mkdir -p ~/superbot/target/release
tar -xzf superbot-<tag>-x86_64-linux.tar.gz --strip-components=1 -C ~/superbot/target/release
cd ~/superbot
```

The checksum catches a broken download; it comes from the same place as the file, so it is no signature.

## 4. Configure

```sh
cp .env.example .env && chmod 600 .env
openssl rand -base64 24     # a password
```

Set these in `.env`; the rest can stay as it is.

- `AUTH_PASSWORD`: the password. Set it even on `127.0.0.1`: without it the API is open to every local process, and you can't create Bots, change settings or make backups in the app.
- `USER_NAME`: what the Bots call you. Quote a value with spaces: `USER_NAME="Ann Lee"`.
- `TZ`: your time zone, e.g. `Europe/Rome`. Routines use it.
- `DEFAULT_HARNESS`: `claude`, `codex` or `pi`, the one you logged in to.
- `ALLOWED_HOSTS`: the name you will open it with, if it isn't `localhost` (step 6).

Leave `HOST=127.0.0.1`. Relative paths (`DATA_DIR`, `WORKSPACE_DIR`) start from the folder `botd` runs in.

Try it:

```sh
set -a; . ./.env; set +a
PATH="$HOME/.local/bin:$PATH" ./target/release/botd
```

It should print `Listening on http://127.0.0.1:3000` and your agent under `Harnesses on PATH`. Stop it with Ctrl+C.

## 5. Run it as a service

As root, save this as `/etc/systemd/system/superbot.service`:

```ini
[Unit]
Description=SuperBot
After=network-online.target
Wants=network-online.target

[Service]
User=superbot
WorkingDirectory=/home/superbot/superbot
EnvironmentFile=/home/superbot/superbot/.env
Environment=PATH=/home/superbot/.local/bin:/home/superbot/.cargo/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/home/superbot/superbot/target/release/botd
Restart=always
RestartSec=5
UMask=0077

[Install]
WantedBy=multi-user.target
```

```sh
systemctl daemon-reload && systemctl enable --now superbot
systemctl status superbot
curl http://127.0.0.1:3000/healthz     # {"ok":true}
```

`UMask=0077` keeps the database and the Bots' files from other users of the machine. Keep `Restart=always`: a restore from the app ends `botd` normally and counts on systemd to start it again. Logs: `journalctl -u superbot`.

## 6. Open it

**Just you, from a computer.** An SSH tunnel, then <http://localhost:3000>. Keep the same port on both sides.

```sh
ssh -L 3000:127.0.0.1:3000 <user>@<server>
```

**From your phone too.** Use a private network such as Tailscale or WireGuard, with HTTPS: outside `localhost` the login works only over HTTPS. With Tailscale, `tailscale serve --bg 3000` gives the server an HTTPS name inside your network. Put that name in `ALLOWED_HOSTS` and restart. On a phone, add the page to the home screen for the app and push notifications.

**With a reverse proxy.** Needed for the Bots' live screens, which are on their own local ports. With Caddy:

```
bots.example.com {
	@screen path_regexp screen ^/screen/(69[0-9][0-9])/
	handle @screen {
		uri strip_prefix /screen/{re.screen.1}
		reverse_proxy 127.0.0.1:{re.screen.1}
	}
	handle {
		reverse_proxy 127.0.0.1:3000
	}
}
```

Set `ALLOWED_HOSTS=bots.example.com` and restart. Don't open the proxy to the whole internet: allow only your VPN or your addresses in the firewall. Don't buffer or compress `/api/events`, and don't add the proxy's own Basic auth.

The [desktop app](desktop.md) opens the same address in its own window.

## 7. First steps

1. Log in with `AUTH_PASSWORD`. The main Bot is already there; say hi.
2. Tell it what you do and what it should remember.
3. Make a Bot for a job with **+** (New Bot), or ask the main Bot to: you approve each one.
4. Ask for something on a schedule: "every weekday at 8, send me ...". That's a routine.

## Optional: Telegram

1. Talk to [@BotFather](https://t.me/BotFather), `/newbot`, and copy the token.
2. Send your new bot any message. Then get your chat id, the `id` inside `chat`. This keeps the token off the screen and out of the shell history:
   ```sh
   read -rs T; curl -s "https://api.telegram.org/bot$T/getUpdates"; unset T
   ```
3. Put both in a file outside the repo, `chmod 600`:
   ```
   TELEGRAM_BOT_TOKEN=<token>
   TELEGRAM_CHAT_ID=<your chat id>
   ```
4. Set `TELEGRAM_ENV_FILE=<absolute path of that file>` in `.env` and restart.

Only that private chat is heard. Use one token for one server: two that read the same token block each other. Some of Telegram's command names and replies are in Italian (`/oggi`, `/stato`); `/help` lists them. Voice transcripts need a program of your own, `TELEGRAM_STT_CMD`. With it you can also speak instead of typing in the web app, over HTTPS: browsers give no microphone to a plain `http://` address. Details: [Backend, Telegram](backend.md#telegram).

Local voices to hear and choose in Settings need a program of your own too, `TTS_CMD`: [Backend, Local voices](backend.md#local-voices).

## Optional: Bot screens

Gives each Bot a real browser you can watch and take over. As root, on Ubuntu 24.04+ x86_64, from the repo folder:

```sh
deploy/install-computer.sh superbot
```

It installs system packages and Chrome, builds a streaming server, and adds 4 GB of swap and earlyoom. Then restart SuperBot: the log says `Screens: on.` Details: [Computer](computer.md).

## Update

Make a backup first (Settings > Backup), and read what changed: `git fetch && git log --oneline HEAD..origin/main`. A restart stops the tasks that are running, so wait until the Bots are idle.

```sh
cd ~/superbot
cp target/release/botd ~/botd.prev && cp target/release/botctl ~/botctl.prev
git pull --ff-only
npm --prefix web ci --ignore-scripts && npm --prefix web run build
SUPERBOT_COMMIT=$(git rev-parse HEAD) cargo build --release
```

With downloaded programs, replace the `git pull`, `npm` and `cargo` lines with `git fetch --tags && git checkout <new-tag>` and the download commands of step 3, without the `git clone`.

Then, as root, `systemctl restart superbot`. To go back, put the two `.prev` files in place and restart.

Settings > Updates can do this from the app, wait for idle Bots, and roll back by itself. It takes some setup: [deploy/update](../deploy/update/README.md).

## Backups

SuperBot backs up its database and the Bots' memories every 24 hours to `DATA_DIR/backups`, on the same disk. That doesn't survive a dead disk, so also:

- Download one now and then from Settings > Backup (encrypted; a lost passphrase can't be recovered), or copy the folder off the machine.
- Back up `.env`, `WORKSPACE_DIR` (the Bots' files) and `DATA_DIR/bots/*/browser` (sign-ins) with your own tool: they aren't in it.

Restore from the same page. Only restore backups you made: one holds instructions the Bots will follow. More: [Backend, Backups](backend.md#backups).

## Security

- **Don't put it on the open internet.** Use a VPN or an SSH tunnel. Behind the password is a shell on your server.
- Use a long random `AUTH_PASSWORD`. Wrong ones slow down more and more, but there is no second factor.
- All Bots run as one Linux user: they can read each other's files, `.env`, and everything else that user can. No `sudo` for it, and no keys the Bots don't need.
- Approvals are a habit of the Bots, not a lock: a Bot asks with `botctl approve`, but nothing stops one that doesn't.
- Web pages, emails and webhook bodies can carry instructions for a Bot. Give Bots accounts with few rights.
- Never commit `.env`, `data/` or `workspace/` (they are in `.gitignore`).

## Common problems

| You see | Why, and what to do |
|---|---|
| `couldn't read .../web/dist/index.html` in the Rust build | The web app isn't built: run the two `npm` commands first. |
| The build is killed | Out of memory: add swap, or `cargo build --release -j1`. |
| `Harnesses on PATH: .` with no name | The service can't find the agent: fix `PATH` in the unit (`command -v claude` as `superbot` shows where it is). |
| A Bot answers with a login or API key error | Log in to the agent as the user that runs `botd`, not as root. |
| `Refusing to listen on a public address without AUTH_PASSWORD.` | Set `AUTH_PASSWORD`, or go back to `HOST=127.0.0.1`. |
| 403 in the browser | The name isn't in `ALLOWED_HOSTS` (with the port, if it isn't 80 or 443), or the tunnel uses another local port. |
| The login doesn't stick | Plain `http://` on a name other than `localhost`: use HTTPS or a tunnel. |
| "New Bot" is refused, no Backup in Settings | `AUTH_PASSWORD` is empty. |
| `bind: ... Address already in use` | Another program has the port: change `PORT`. |
| Bots work, the live screen stays blank | `/screen/<port>/` isn't routed: see the proxy above. |
| `Screens: off` | Run `deploy/install-computer.sh`; Xvfb and openbox are missing. |
| Telegram is silent | `journalctl -u superbot \| grep telegram` says why: a wrong token, a chat id that isn't a private chat, or another program using the token. |
| Settings changed in `.env` do nothing | Restart. A value saved in Settings wins over `.env`. |
| Tasks stay queued | Low memory or a subscription at its limit: Settings > System and the Bridge say which. |
