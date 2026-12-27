<p align="center">
  <img src="docs/images/superbot-hero.png" alt="SuperBot: open-source AI teammates with their own computer" width="100%">
</p>

<p align="center">
  <b>A team of AI Bots that work for you. Each one has a name, a job, memory, and a real computer.</b><br>
  Open source. Self-hosted on your own Linux server. Runs on the coding agent you already use.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-111?style=flat-square" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/built%20in-Rust-e8702e?style=flat-square" alt="Built in Rust">
  <img src="https://img.shields.io/badge/runs%20on-Claude%20Code%20%7C%20Codex%20%7C%20Pi-3b82f6?style=flat-square" alt="Runs on Claude Code, Codex, Pi">
  <img src="https://img.shields.io/badge/status-early-4cc06a?style=flat-square" alt="Status: early">
</p>

> This is a fork of [davidondrej/superbot](https://github.com/davidondrej/superbot) by David Ondrej, who started the project, with more features and its own guides.
>
> An open-source alternative to Grok Bot. Not affiliated with xAI or X. "Grok" is a trademark of xAI.

---

<p align="center">
  <img src="docs/images/superbot-app.png" alt="The SuperBot web app: Bridge, Search and Workspace, the list of Bots, and a chat with the main Bot" width="100%">
</p>

You message Bots like teammates. They finish work end to end and only ask you when they need approval.

## What you get

- **A team of Bots**: named teammates, each with one job, its own chat, and its own memory. They hand work to each other and run several tasks at once.
- **Any agent**: Claude Code, Codex, or Pi, through one small adapter each. Pick agent, model and effort per Bot.
- **The Bridge**: one page for what is running, what waits for you, what came back, and what it cost.
- **Projects**: a folder, notes and Bots that go with every request of the project. Lay out a workflow of steps and run it.
- **Threads**: each request keeps its answers, tasks and questions together. The Bot puts a new message where it belongs; you can move or merge.
- **Notes while it works**: correct a Bot without stopping it (Claude Code), or have it take the note when it ends or restarts (Codex, Pi).
- **Memory and search**: Bots save your rules as plain files, and search chats, tasks and folders you choose, with sources.
- **Routines**: run a Bot on a schedule, once, from a webhook, or when the output of a command you approved changes. It can stay silent when there is nothing to say. Bots can set up their own.
- **Computer use** *(optional)*: each Bot has its own screen and browser. Watch it live, take over for a login or CAPTCHA, hand it back.
- **Approvals**: a Bot asks before a risky action, and you answer in the app or on Telegram. They are voluntary: nothing forces a Bot to ask.
- **Telegram** *(optional)*: write to your Bots, send files, approve from your phone.
- **On your phone and desktop**: installable web app with push notifications, and a [desktop app](docs/desktop.md).
- **Costs under control**: use per Bot and model, daily budgets, pauses at subscription limits, and an optional [model router](docs/adr/0017-model-router-v2.md).
- **Backups and updates**: daily backups with restore, and updates from the app with automatic rollback.

## How it works

<p align="center">
  <img src="docs/images/superbot-how-it-works.png" alt="You message SuperBot, it hands work to the team of Bots, and they all share one Linux computer" width="100%">
</p>

1. You talk to **SuperBot**, your main Bot.
2. It hands work to focused Bots, like Developer, Researcher, or Inbox.
3. Each Bot runs on the agent you picked for it.
4. They all share **one Linux computer**, your server. Files and sign-ins stick around between tasks.

## Quick start

You need Linux, Rust 1.89+, Node 22.12+, a C compiler, and an agent CLI (`claude`, `codex` or `pi`) installed and logged in as the user that will run SuperBot.

```sh
git clone https://github.com/giuseppe99barchetta/superbot.git && cd superbot
npm --prefix web ci --ignore-scripts && npm --prefix web run build   # first: it goes inside botd
cargo build --release
cp .env.example .env && chmod 600 .env                               # set AUTH_PASSWORD and USER_NAME
set -a; . ./.env; set +a
./target/release/botd
```

Open <http://localhost:3000> and say hi.

**To keep it running on a server, follow the [install guide](docs/install.md)**: service, access from your phone, Telegram, updates, backups, and common problems.

> **Security.** Bots run commands without asking, as the user that runs `botd`. Use a machine of its own, set a long password, and never expose it directly to the internet: use a VPN or an SSH tunnel. See [Security](docs/install.md#security).

To work on the web app: `npm --prefix web run dev` (proxies `/api` to `botd` on `PORT`), or `npm --prefix web run build -- --watch` with `WEB_DIR=web/dist`.

## Harness agnostic

Bots run on the coding agent you choose:

- Claude Code CLI (first)
- Codex CLI
- Pi Agent
- Grok Build *(planned)*
- Hermes Agent *(planned)*

Each harness plugs in through one small adapter. Everything else stays the same.

## Built in Rust

As much as possible is Rust: the server, adapters, and CLI. That means speed, low memory use, and one small binary to self-host. Web code is used only where the browser needs it.

## The architecture we're replicating

Our rough guess at how Grok Bot works under the hood: one shared Linux VM per account, and every Bot gets its own little world on it. Based on what a Grok Bot told us about its own VM. Not official.

![How Grok Bot probably works under the hood](docs/images/grok-bot-architecture.png)

Details: [VM specs](docs/background/grok-bot-computer-specs.md) and [running many Bots on one VM](docs/background/shared-vm-architecture.md).

## Docs

- [Install](docs/install.md): from an empty server to a running SuperBot.
- [Backend](docs/backend.md): how the server works, and its API.
- [Computer](docs/computer.md): the Bots' screens and browser.
- [Desktop app](docs/desktop.md) and [its updates](docs/desktop-updates.md).
- [Updates from the app](deploy/update/README.md).
- [Architecture](docs/architecture.md) and the [decisions](docs/adr/).
- [Grok Bot reference](docs/grok-bot-reference.md): what we are rebuilding.

## Status

Early: it works, but expect rough edges. Not built yet: approvals enforced by the agent, a vault for secrets, limits per Bot on memory and CPU, and Slack. All Bots run as one Linux user.

## Credits and license

[MIT](LICENSE), Copyright (c) 2026 David Ondrej. Original project: [davidondrej/superbot](https://github.com/davidondrej/superbot).
