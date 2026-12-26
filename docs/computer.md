# Computer: each Bot's screen

Each Bot gets its own screen on the server, with a real browser. You can watch it live in the web app and take over.

## How it works

- **Screen:** a virtual display (Xvfb) with a window manager (Openbox) and its own D-Bus session. `botd` starts it the first time a command of the Bot needs it (`agent-browser`, `agent-desktop`, or `botctl screen <command>`), or when you open the live view, and stops it after `SCREEN_IDLE_MINUTES` without use. Its programs also end with `botd`, even if that crashes. A run outside a screen gets `DBUS_SESSION_BUS_ADDRESS=disabled:` when the machine has no session bus: otherwise `gh` starts a `dbus-daemon` at each call, and nobody ends it. Code: `server/src/screen.rs`.
- **Browser:** [agent-browser](https://github.com/vercel-labs/agent-browser). Each Bot has its own session and Chrome profile in `DATA_DIR/bots/<id>/browser`, so sign-ins persist. Chrome runs headed on the Bot's screen.
- **Desktop apps:** [agent-desktop](https://github.com/vercel-labs/agent-desktop) reads apps through the screen's accessibility bus.
- **Live view:** [voxl](https://github.com/tembo/voxl) streams each screen. `GET /api/bots/<id>/screen` returns `/screen/<port>/?token=...`. The page is view-only until you click **Take over**.
- **Previews:** the Bridge (its list and a Bot's panel) shows a small JPEG of each existing display, captured with ImageMagick's `import`. Previews never start a computer or reset its idle timer. Run the computer installer again on existing servers to add ImageMagick if needed.
- **Handoff:** for logins, 2FA, or CAPTCHAs, a Bot runs `botctl handoff "<what it needs>"`. You get a card with **Open screen** and **Done**. The Bot's command waits for your answer.

All tools are plain CLIs, so this works the same on every harness. The Bot's system prompt explains them.

One run of a Bot uses its screen at a time. If the Bot is doing several things, or every screen is taken, the others get an invisible browser of their own (session `run-<id>`), without sign-ins and deleted at the end. They can't use `botctl handoff`.

At most `MAX_SCREENS` run at once (0, the default: 9, one per address). When all are in use, the least recently used screen of a Bot that isn't working is stopped. If every one belongs to a working Bot, the command fails with "No screen is free" and the Bot tries again later. A task that never uses a browser or desktop never starts a screen.

How: `agent-browser` and `agent-desktop` in a Bot's PATH are links to `botctl` (in `DATA_DIR/shims`). They call `POST /api/screen` with the run's own key (`BOT_SCREEN_KEY`), get `DISPLAY` and the D-Bus address back, and run the real tool. Only the run that holds its Bot's screen can ask, and only for that Bot's.

Screens are work surfaces, not security boundaries. All Bots run as one Linux user.

## Install

On Ubuntu 24.04 or later, x86_64, as root, from the repository:

```sh
deploy/install-computer.sh <user that runs botd>
```

`.env.example` already has `AGENT_BROWSER_SKILLS_DIR`: keep it in your `.env`, with `SCREENS=on`, and restart botd. It prints `Screens: on.`

The script also adds 4 GB of swap and earlyoom, which kills the biggest Chrome before the server runs out of memory.

## Proxy

The live view needs `/screen/<port>/` routed to that local voxl port. With Caddy:

```
@screen path_regexp screen ^/screen/(69[0-9][0-9])/
handle @screen {
	uri strip_prefix /screen/{re.screen.1}
	reverse_proxy 127.0.0.1:{re.screen.1}
}
```

Ports are `6800 + SCREEN_BASE + slot`: 6901, 6902, ... by default. voxl checks its own token, so the route needs no extra login.

## Sizing

One Bot with Chrome open uses about 0.5 to 1 GB of RAM. Streaming a busy screen uses about one CPU core. A 2 CPU, 8 GB server handles about 3 screens at once.
