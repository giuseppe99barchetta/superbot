# Backend

One Rust binary, `botd`. It serves the web app, stores everything in SQLite, and runs each Bot on a coding-agent CLI.

## How it works

- **Bots** live in SQLite. Each Bot has a harness (`claude`, `codex`, or `pi`), an optional model, and a harness session id.
- **A message** is queued in the Bot's conversation, which handles one at a time; different Bots run in parallel. Your messages go first, then results from other Bots, then routines. Nothing interrupts the running one.
- **A worker** does one task from another Bot, next to the conversation: same identity, model, and memory, but a session of its own. So a Bot can work on several tasks and still answer you. Its messages don't show in the chat.
- **A run** spawns the harness CLI in the shared workspace, streams its JSON events, and saves each text block as a chat bubble.
- **Live updates** go to the browser over one Server-Sent Events stream: new messages, streaming text, tasks, and what the Bot is doing ("Running: ls"). Every change sends an update, and what the updates say about a Bot or a task is read and sent under one lock, so the last one is always right. After a reconnect the browser reads everything again, and updates that come meanwhile go on top.
- **What you see of the workers**: a Bot's icon shows how many things it is doing, from two up. Its conversation counts, queued tasks don't. Click its name at the top for the list: active, queued, and the last five that ended, each with its own Stop.
- **Memory** is plain files, re-sent in the system prompt every run. The Bot edits them itself:
  - `DATA_DIR/bots/<id>/MEMORY.md`: one Bot's job, rules, and work log.
  - `DATA_DIR/USER.md`: facts about the user, shared by all Bots.
- **The computer** is `WORKSPACE_DIR`, shared by all Bots, like Grok Bot's shared VM.
- **Routines** are cron schedules. Bots create them with the `botctl` CLI, which works from any harness's shell.
- **Bot to Bot**: a Bot runs `botctl delegate "<Bot>" "<task>"` and gets a task number at once, so it can finish its turn and stay free. The other Bot starts a worker, and the result comes back as a new message that starts the asker's next turn.
  - Every task ends once, as `done`, `failed`, `cancelled`, or `interrupted`, and the asker always gets the outcome. Nothing is retried on its own, except a task that met its harness's limit before doing anything (see Subscription limits).
  - The same task asked again while it's open, for the same project and folder, doesn't run twice, and its result still goes where the first command sent it. The second command says where. From another request it's refused, because the result would only go to the first one.
  - A **request** is the message that started it all, also through any number of results. Results passed on by `--after`, sessions, and repeated commands never cross from one request to another, because requests can come from different places. `--dir` can: it names the files to share.
  - `botctl tasks` lists a Bot's tasks, `botctl task <id>` shows one in full, and `botctl cancel <id>` stops one. `botctl tasks --all` lists every Bot's open tasks and the last 50 finished, one line each; so does `GET /api/tasks?all=1`, and the main Bot's Activity panel with "All Bots". `GET /api/tasks?all=1&since=<ms>` gives the open ones and those finished since then, at most 1000.
  - `botctl ask --wait` waits and prints the reply. After 9 minutes the reply arrives as a new message instead. Plain `botctl ask` waits too, except for the main Bot, which stays free for the user.
  - A worker sees its Bot's memory and the task's text, not the chat. Put the context in the text, or use `--continue`.
  - A worker can't delegate, only `ask --wait`, and whoever answers it can't ask further. If 9 minutes aren't enough, the same command keeps waiting. It has one open question at a time. What it asked ends with it.
- **Limits**: at most `MAX_WORKERS` tasks run at once, with lower caps per Bot and per harness. The user can change the three in the app (Settings): a saved value wins over the env and applies at once; raising one starts queued tasks, lowering one stops nothing. The rest wait, `--urgent` ones first and those from routines last. Conversations never wait for room, but they take a place, except the main Bot's.
- **Subscription limits**: when a harness says its limit is reached, its tasks wait until the time the error names (else `QUOTA_PAUSE_MINUTES`, at most a week), then start on their own. A task that met the limit before doing anything goes back to the queue, at most 3 times; one that already used a tool fails, as it may have done something. A Pi task is never run again: it fails. Conversations still run and show the error. The web app's Activity panel and `botctl tasks` say until when. The pause lives in memory: after a restart the first task finds the limit again. The texts it looks for are in `LIMIT_WORDS` in `runner.rs`: update them when a harness changes its own.
- **Usage**: every harness run leaves one row in the `usage` table, chats and routines included: input, cached, and output tokens, the API-equivalent cost when the harness tells it (a subscription pays a fixed price), and how long it ran. `botctl usage [--since 24h]`, `GET /api/usage`, a task's `usage`, and "Today: N tokens" in the Bot's panel show it. Tokens alone are not activity: a run at the limit that only wrote text still goes back to the queue. Claude counts cache writes and reads apart, so its input here is the sum of the three. Codex reports the thread's running total, also across `exec resume`: the adapter takes the last total from the thread's session file (`$CODEX_HOME/sessions/`) and counts only what is new. Pi: not counted yet.
- **Folders**: a task runs in `WORKSPACE_DIR/tasks/<id>`, removed at the end if it's empty. Two tasks in the same folder, or in one inside the other, never run together. If a task's folder is moved or replaced by a link while it waits, the task fails without running.
  - `--repo PATH`: that folder is a git worktree of the repository, on the new branch `task/<id>`. It's never removed for you, since it may hold work: `git worktree remove <folder>`.
  - `--dir PATH`: an existing folder, e.g. the one of a task to review.
  - `--lock NAME`: never together with another task that names the same lock.
- **Time limit**: a task stops after `RUN_TIMEOUT_MINUTES`, or the minutes `--timeout` gives it, from 1 to `MAX_TASK_TIMEOUT_MINUTES`. `--continue` doesn't keep it.
- **Chains**: `--after <id>` starts a task once another is done, with its result. If that one doesn't end well, everything waiting for it is cancelled, and one message tells about all of them. If the two serve different requests from the user, the later one doesn't get the result, and each request only hears about its own tasks. `--continue <id>` gives a finished task more work in the same session and folder, within the same request and project. For example: a plan, then the code `--after` it, then a review `--after` that, then `--continue` on the code with the corrections.
- **Memory from workers**: they add lines with `botctl remember "<line>"` and don't edit the file. If the conversation rewrites the file at that very moment, a line can get lost.
- **Stop** in the chat ends the conversation's running message and drops its queue, except for results from other Bots. Tasks go on: the Stop next to each one, or `botctl cancel`, ends those.
- **Main Bot**: there is one. If an older database has more, the oldest stays.
- **Hidden Bots** don't show up in the other Bots' prompts.
- **Model and effort** are saved per Bot. The web app shows a faint picker above the input. Unset means the harness default.
- **Choice cards**: a reply ending in a ` ```question ` JSON block becomes a multiple-choice card.
- **Restarts**: queued messages run after a restart. A task that was running is reported as interrupted, in the chat and to the Bot that asked for it. It is not re-run, so it can't repeat an action like sending an email.

## Harness adapters

Each adapter is one file in `server/src/adapters/`. It builds the command line and maps the CLI's JSON lines to events: session, text delta, text, tool, error, and usage.

- **Claude Code**: `claude -p --output-format stream-json --resume <id>`. System prompt via `--append-system-prompt`, fresh every run.
- **Codex**: `codex exec --json`, then `codex exec resume <id>`. Instructions via `-c developer_instructions=...`. Codex only reads them when a session starts, so later memory edits reach it through the memory file.
- **Pi**: `pi --mode json --session-dir <bot dir> --session-id <id>`. System prompt via `--append-system-prompt`.

All three run with permission prompts off (`--dangerously-skip-permissions` and equivalents). The server is the computer, so treat it that way. Approvals are not built yet.

Add a harness: write one adapter file and add it to `get()` and `NAMES` in `adapters/mod.rs`.

## Run it

```sh
npm --prefix web ci --ignore-scripts && npm --prefix web run build   # web app into web/dist (Node 22.12+)
cargo build --release          # makes target/release/botd and target/release/botctl
cp .env.example .env           # fill it in
set -a; . ./.env; set +a
./target/release/botd
```

Settings are in [.env.example](../.env.example). Keep `botctl` next to `botd`: the server puts that folder on the Bots' PATH.

## Deploying on a Linux VPS

- Keep your server IP, domain, and secrets out of this repo. They go in `.env` on the server.

- Install the harness CLIs you want and log them in **as the user that runs `botd`**: `claude` (then `claude login` or `ANTHROPIC_API_KEY`), `codex` (`codex login` or `OPENAI_API_KEY`), `pi` (provider API key, e.g. `OPENROUTER_API_KEY`). Their env vars pass through to the Bots.
- Run `botd` as a normal user, not root. Claude Code refuses to skip permissions as root.
- Run it under systemd with `Restart=always`. It shuts down cleanly on SIGTERM.
- Put HTTPS in front (e.g. Caddy) and set `AUTH_PASSWORD` and `HOST=0.0.0.0`, or keep `HOST=127.0.0.1` behind the proxy. The app shows its own login page for that password (see Login below); the proxy must not add its own Basic auth, or the browser's popup comes back.
- Set `ALLOWED_HOSTS` to the Host the proxy forwards (Caddy forwards the public name): botd answers 403 to other Host headers, so a web page can't reach it through DNS rebinding. `botctl` calls `127.0.0.1:PORT`, always allowed.
- Proxies must not buffer `/api/events` (it's an SSE stream).
- Set `TZ` to the user's time zone. Routines use it.
- Back up `DATA_DIR`. `WORKSPACE_DIR` is the Bots' scratch and files.
- `GET /healthz` returns `{"ok":true}` without auth.
- `/manifest.webmanifest`, `/icon-192.png`, `/icon-512.png`, `/icon-maskable-512.png`, and `/apple-touch-icon.png` are served without auth too, so the app can be installed: they hold nothing private. The page, its scripts, styles, and font are public too, so the login page loads: they are the open-source app, no data. `/api` stays behind the login. The icons are drawn from the favicon once (`web/`), not at build time.

## API

All JSON. Auth: the app's login cookie, HTTP Basic with `AUTH_PASSWORD` (any username), or the Bots' Bearer token (`botctl`). Basic counts only from clients that aren't a browser: a request with `Sec-Fetch-Site`, `Sec-Fetch-Dest` or `Sec-Fetch-User`, an `Origin`, or a User-Agent starting with `Mozilla/` (Chromium sends no Fetch Metadata over plain HTTP outside loopback) needs the cookie, so a Basic the browser kept from before ends with the logout. `curl`, `deploy.py` and Node's fetch send none of these. Limit: a browser that hides its User-Agent and sends no Fetch Metadata still gets in with a kept Basic. A request without them gets 401 with `{error}` and no `WWW-Authenticate`, so the browser never shows its popup: clients send Basic or Bearer up front (`curl -u`, `botctl`).

### Login

- `POST /api/login` `{password, remember?}`: 200 and an `HttpOnly; SameSite=Strict; Path=/` cookie; wrong password 401 `{error}`; too many failures 429 `{error, retryAfter}` with `Retry-After`; no `AUTH_PASSWORD` on the server 400. The password is only read from the body, never logged or put in a URL. `remember`: the cookie lasts `session_days` (`Max-Age`); without it, it ends when the browser closes. Every login makes a new token and ends the one the browser had.
- `POST /api/logout`: ends this browser's session, clears the cookie, sends the event `session` (every page checks its own). `GET /api/session`: `{password, ok}`, whether the server wants a login and this browser has one; nothing else.
- The cookie is `Secure` (and named `__Host-superbot`) unless the Host is a loopback name (`localhost`, `127.0.0.1`, `[::1]`) over plain HTTP; a proxy on this machine says HTTPS with `X-Forwarded-Proto: https`. So a login never travels unencrypted: plain HTTP works only on the server itself; any other name needs HTTPS.
- Sessions are rows in `sessions`: the key is SHA-256 of the cookie's 256 random bits and the password, never the token. A new `AUTH_PASSWORD` ends every session. A session ends `session_days` (default 30) after the login and after `session_idle_days` (default 7) without the user's input: the page sends `X-SuperBot-Idle` (seconds since its last key, click or wheel) with every request and botd marks the session used at that time, at most once a minute; requests without it (the live stream, `GET /api/session`, other clients) renew nothing. The header is the page's word, not a security check: it keeps an unattended tab from staying logged in; both are settings (`PUT /api/settings`, or `SESSION_DAYS`, `SESSION_IDLE_DAYS`), and lower values end open sessions too. The scheduler's loop removes ended sessions hourly.
- With the cookie: writes (anything but GET and HEAD) need `X-Requested-With: SuperBot` and an `Origin` equal to the Host, else 403; any request with `Sec-Fetch-Site` other than `same-origin` or `none` is refused. Another site can't send that header without CORS, which botd never allows. The live stream with the cookie ends with the session (checked every 30 s and on `session`); the 30 s checks don't count as use.
- Failed passwords, at `/api/login` and over Basic, are counted per address: from the 3rd failure in a row the next try waits 1 s, then 2, 4, … up to 15 minutes; meanwhile no password is even checked, the right one neither. Over 100 failures in 15 minutes from all addresses together, every login waits. A success clears its address; an address is forgotten a day after its last failure. The address is the peer, or, when the peer is this machine (the proxy), the last `X-Forwarded-For` entry; IPv6 counts by /64. Limits: kept in memory (a restart clears them), and a local process can spoof `X-Forwarded-For`: it still hits the overall cap.
- Without `AUTH_PASSWORD` nothing changes: the API is open, as before, `GET /api/session` says `{password: false, ok: true}`.

- `GET /api/state`: user name, installed harnesses, all Bots. A Bot's `active` counts everything it is doing; `working`, `status`, and `draft` are about its conversation. `pending` lists the cards in its chat still waiting for the user, the oldest first, at most 20 (`{id, title, options, approval?, handoff?, expiresAt?}`: an approval before its deadline, or a question or handoff the user hasn't answered or written after); `attention` is `wait` if there is one, else `err` if its last answer was an error, else absent. Both come with every `bot` and `message` update
- `GET /api/events`: SSE stream (`message`, `draft`, `taskDraft`, `status`, `bot`, `botDeleted`, `task`, `routine`, `settings`, `session`, `resync`). `taskDraft` (`id`, `bot`, `text`) is the end (at most 8000 characters, after `…` when cut) of what a running task is writing, at most every 300 ms per task; `text: ""` when it became a bubble or the run ended. `task` (`id`, `bot`, `status`) comes when a task is created, starts, does something new, or ends. `routine` (`id`, `botId`, `enabled`, null once deleted) comes when a routine changes. Every open page gets every event, so these two leave out names, prompts, and errors: read them from the API. `message`, `draft`, and `bot` do carry text (whole messages, the reply being written, the last message preview, the tool status line): the stream needs the login, or the Bots' token, so every Bot can read every chat live, like through the API
- `POST /api/bots` `{name, harness?, model?, color?, shape?}`. `POST` and `DELETE` only for the user logged in with `AUTH_PASSWORD`: with the Bots' token 403, without a login 401 (with the app's login or Basic: allowed), and without a password nobody can (403), so the app can't create or delete Bots there. The `Authorization` scheme (`Basic`, `Bearer`) is read in any case
- `PATCH /api/bots/:id` `{name?, hidden?, harness?, model?, effort?}`, `DELETE /api/bots/:id`. `PATCH` only for the user logged in with `AUTH_PASSWORD`: a Bot can't change itself or another Bot with its token (403), and without a password nobody can
- `GET /api/settings`: `{settings: [{key, value, source: db|env|default, default, min, max, type: int|bool}], telegram: {on}}`. `PUT /api/settings` `{max_workers?, max_workers_per_bot?, max_workers_per_harness?, telegram_approvals?, session_days?, session_idle_days?}`: checks everything before saving anything (400 names the key), `null` removes the saved value; answers like GET and sends the event `settings`. Both only for the user logged in with `AUTH_PASSWORD`, else 403. Caps: 6 runs, 4 per Bot, 6 per harness. `telegram_approvals` off: an approval card goes to Telegram only if its request came from there
- `GET /api/harnesses/:name/models`: models and reasoning efforts the harness offers (Claude Code: aliases; Codex: `codex debug models`; Pi: `pi --list-models`)
- `GET|POST /api/bots/:id/messages` `{text, answer?: {messageId, option}, clientId?}`. `clientId` (1-64 letters, digits, `-`, `_`) is the browser's id for the message: the same one again for that Bot, also after a restart (kept 7 days), makes no new message and answers 202 with the first; with another text 409
- `POST /api/bots/:id/read`, `POST /api/bots/:id/stop`. `read` by the user (HTTP Basic) also saves the visit (`kv` `seen:<id>`); by a Bot it doesn't
- `GET /api/bots/:id/away`: what happened in that Bot since the user's last visit, if it was 30 minutes ago or more: `{since, tasks: {done, failed (with interrupted), cancelled, items: [{id, title, status}] (5, newest first)}, approvalsExpired, errors, newMessages, costUsd}`; null on the first visit, under 30 minutes, or with nothing to tell. Call it before `read`. Only the user, else 403
- `GET|POST /api/bots/:id/routines` `{name, cron, instruction}`
- `PATCH|DELETE /api/routines/:id` `{enabled?, name?, cron?, instruction?}`
- `GET /api/bots/:id/screen`: starts the Bot's screen and returns its live view URL
- `POST /api/bots/:id/memory` `{text}`: `botctl remember`
- `POST /api/ask` `{from, to, text, wait?, run?}`: `botctl delegate` (`wait: false`) and `botctl ask`. Without `wait`, only the main Bot's conversation doesn't wait. `run` is the message the command belongs to (`BOT_RUN`); without it, the conversation's. With `wait: false` also `title`, `project`, `dir`, `repo`, `lock`, `model`, `after`, `continue`, `urgent`
- `GET /api/tasks?from=<bot>` or `?bot=<bot>`: the tasks a Bot asked for, or was given: open ones plus the last 20 finished. Without the result, and with `text` and `error` cut. `phase` is what it's doing now, `updatedAt` when it last did something, `waitsFor` the open task it waits for, `draft` the end of what it is writing (running only, else null), `costUsd` the API-equivalent cost of all its runs (null without runs or a harness that tells)
- `GET /api/tasks/:id`: one task with its full text, result, and error, `draft`, `costUsd`, and `usage` (`{runs, input, output, cached, costUsd, ms}` over all its runs, or null)
- `GET /api/usage?since=<ms>&bot=<id>`: tokens per Bot and harness since then (default: the last 24 hours), the biggest first: `botctl usage`
- `GET /api/limits`: how much of each subscription's usage windows is used, per installed harness: `{claude: {five_hour?, week?, seen_at}, codex: {...}}`, each window `{used_percent, resets}` (Claude Code: its own text, from `claude -p /usage`, which uses no tokens; stopped after 40 s) or `{used_percent, resets_at}` (Codex: the newest `rate_limits` in its session files, in ms; a window already reset is left out). `seen_at` is when it was read (Codex: when it wrote it). A harness that can't tell is left out. Read only when asked, at most every 5 minutes; not a run: nothing in `tasks` or `usage`
- `GET /api/tools?harness=<name>`: the skills and MCP servers set up for that harness on this server, shared by its Bots: `{skills: [{name, description}], mcp: [{name, kind: url|command}]}`, by name. Claude Code: `~/.claude/skills/*/SKILL.md` and `mcpServers` in `~/.claude.json`; Codex: `$CODEX_HOME/skills` and `[mcp_servers.<name>]` in `config.toml`. Never commands, arguments, URLs, headers, or env. Missing files: empty lists; unknown harness: 404
- `POST /api/tasks/:id/cancel` `{from?}`: with `from`, only the asker can cancel
- `POST /api/tasks/:id/retry` `{text?}`: a finished task again, as a new task: same Bot, asker, title, project, folder (a task's own folder: a new one) or repository, model, and time limit; `text` (1-100000 characters) replaces its text. No `after`, `continue`, `lock`, `urgent`. The result reaches the asker as a new message. 201 `{id}`; an identical task still open is joined (its id). 409 if the task is still open, 400 if a Bot was deleted or the folder is gone. Only the user (HTTP Basic), else 403
- `POST /api/handoff` `{from, text, run?}`: `botctl handoff`; waits for the user's answer
- `POST /api/approve` `{from, text, run?}`: `botctl approve`; posts a card with Approve and Deny and answers `Approved`, `Denied`, or `No answer: do not proceed` after `ASK_TIMEOUT_SECONDS` (the card then shows "Expired, not approved"). Only the user answers it: an answer with the Bots' token gets 403, a late one 409
- Who answers an approval: only the user logged in with `AUTH_PASSWORD` (the app's login, or HTTP Basic) in the app, or the user's own presses in Telegram. Without `AUTH_PASSWORD` the app can't answer approvals (403): any local process could post. botd keeps `AUTH_PASSWORD`, and the names in `CHILD_ENV_DENY`, out of every process it starts (harnesses, screens, git, curl, agent-browser), so Bots don't inherit them. Limit: Bots run as the same system user and can still read the file the password came from (`.env`, systemd unit) and the user's other files; real isolation needs a separate system user for the Bots.
- The card keeps its deadline (`expiresAt`) and the decision; the database decides once, so the Bot gets what the card shows. At start, cards left open by a restart close as expired: nothing the Bot asked for runs again.
- `GET /api/version`: `{commit, update, state}`. `commit` is the sha the running binary was built from (`SUPERBOT_COMMIT` at build time, set by `deploy/update/prepare.sh`; `dev` for a build by hand). With updates on (`UPDATE_DIR` and `update.conf`, see `deploy/update/README.md`), `update` is `{available, installed, tip, count, commits: [{sha, subject}] (the newest 50), checked_at}` or `{available: false, error, checked_at}`, from `git fetch` of `origin/main` in `SRC` against `STATE/installed.json`, at most once an hour; `state` is as below. Off: both null. Any caller (`botctl update --check`)
- `GET /api/update`: `{phase, commit, error?}`. botd's own phases: `preparing` (prepare.sh runs), `failed` (prepare.sh or deploy.sh failed; the output is in `STATE/update.log`, 0600, never in the API), `up_to_date`; then deploy.py's `run.json`: `armed` (waits for no Bot working), `installing`, `done`, `rolling_back`, `rolled_back`, or `idle`. botd's phases live in memory: after a restart only `run.json` counts (a restart kills a running prepare.sh: nothing is armed)
- `POST /api/update` `{expect}`: only the user (the app's login or HTTP Basic); the Bots' token and no password get 403. `expect` is the full sha of `origin/main` the user saw; botd runs `prepare.sh --expect <sha>` (argv, no shell), which refuses any other commit, then `deploy.sh` to arm. 202 with the phase; 409 if one is being prepared; 503 when updates are off
- `POST /api/update/ask` `{from, run?}`: `botctl update`. botd writes the approval card itself ("Update SuperBot to <sha7> (N new commits)") and starts the update only on Approve; Deny or no answer arm nothing (409)

## Telegram

Optional. Set `TELEGRAM_ENV_FILE` to a file with `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` (the user's private chat). The token stays in botd: it never goes in the environment that harnesses inherit, nor in process arguments (`curl -K -` reads it from stdin). botd long-polls `getUpdates` through the system `curl`: no open port, no webhook.

- In: only text from that private chat. Plain text goes to the main Bot, `/name text` to another Bot, `/bots` lists them. Messages get the `[da Telegram] ` prefix. Each update is recorded by id in the database, with the next offset, before it is handled; handling marks it done in the same transaction that delivers it. After a crash nothing is lost and nothing arrives twice.
- Out: for 24 hours, the Bots' answers to a message from Telegram, including answers to the results of tasks it led to; cut at 4096 UTF-16 units. Every open approval card goes there too, with Approve and Deny buttons.
- Format: the Bots' Markdown is sent as Telegram HTML (`parse_mode` HTML, `server/src/telegram/html.rs`): bold, italic, strikethrough, inline code, code blocks with their language, `http(s)` links, quotes; headings become bold, lists text with `-` or numbers, tables aligned text in a code block. Any other HTML, and botd's own texts, are escaped. A cut inside a tag closes it and opens it again in the next part. If Telegram can't parse a part (400 "can't parse entities"), it goes once more, at once, as plain text, and stays plain (`telegram_out.html = 0`); rows queued before this change go as plain text too.
- Out goes through a queue in the database (`telegram_out`), one row per message part, with a cursor: a restart skips nothing. A part is sent again only when it surely didn't arrive (429 after `retry_after`, curl couldn't connect). With no clear answer it's marked `uncertain`, logged, and never sent again: check it by hand. Refused parts (4xx) are `failed`.
- Every cursor lives in the `kv` table: the offset (dropped once a poll comes back empty, since after a week of silence update ids restart at random), the out cursor (set at start, before any update is taken), and the end of a 429 wait (kept across restarts).
- One reader at a time, shared with the external bridge (`superbot-telegram`): botd takes `~/.local/state/superbot-telegram.lock`, the lock of the bridge's cron line, and holds it while it runs. The first time only, it reads the bridge's `~/.local/state/superbot-telegram/state.json`, waiting while the bridge has work left (inbox, outbox, followed chats), and keeps its offset and `last_mid` (the last message the bridge delivered, never moved again; older messages are skipped). If the file is unreadable or not the bridge's, Telegram stays off with a log line; with no file, botd starts without it. botd never writes that file.
- Going back to the bridge is an emergency step: stop botd first. The bridge starts again from its own old offset. Telegram has already dropped the updates botd confirmed, so only the last batch botd read but hadn't confirmed yet can be delivered twice. Parts still in `telegram_out` as `pending` or `uncertain`, and answers to conversations botd was following, are not sent by the bridge: list them with `sqlite3 app.sqlite "SELECT id, state, substr(text, 1, 60) FROM telegram_out WHERE state IN ('pending', 'sending', 'uncertain')"` and send them by hand.

## Not built yet

Approvals enforced by the harness, Vault for secrets, per-Bot resource limits, Slack.

Computer use (each Bot's screen, browser, and live view) is in [computer.md](computer.md).
