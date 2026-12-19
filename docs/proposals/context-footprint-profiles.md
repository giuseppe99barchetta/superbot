# Proposal: context footprint profiles (PR3, not built)

Status: built (Settings > Bots, `profile.rs`). Measured on a development machine with many MCP servers, first context of a new session (haiku, one run each): default 59.1k, chat 12.7k, developer 14.8k, coordinator 13.2k. Not measured on the production server, and not measured in use: whether Bots miss a tool they need. Numbers come from `tools/claude-probe.py` and `tools/usage-diag.py`. Nothing here changes a model or an effort.

## Why
Each API call re-reads the whole prefix. On the measured server the fixed prefix of a new Claude Code session is 35-47k tokens, of which built-in tools 18.9k, MCP 5.2k, skills 4.5k, instructions files 0.2k, system prompt about 6k. A Bot that never browses or never uses a given MCP server pays for them on every call.

## What a profile is
A named set stored per Bot: which built-in tools, which MCP servers, whether skills and slash commands load, and an extra-instructions text. Role presets fill it in, and the user can edit it:
- **Full**: today's behaviour, byte for byte. The default for every existing Bot, so nothing changes until someone chooses.
- **Developer**: core tools (Bash, Read, Edit, Write, Glob, Grep), MCP and skills as configured.
- **Coordinator**: no file-editing tools, Bash for `botctl`, no MCP, no skills.
- **Chat**: Read, Bash, WebFetch/WebSearch; no MCP.
Mechanisms are the harness's own switches, set in the adapter only: `--tools`, `--strict-mcp-config` with the Bot's MCP list, `--disable-slash-commands`, `--exclude-dynamic-system-prompt-sections`. A harness without such a switch ignores the profile and says so in the Bot's settings. The profile is part of the session's identity: changing it takes effect on a new session, since changing tools mid-session would rewrite the cached prefix.

## On-demand loading
Claude Code may defer tool schemas natively (the model sees names and loads a schema when needed, with no extra model call by SuperBot); this is not yet verified here. `claude-probe.py --extra` measures the first-context size of each variant so the saving per profile is a measured number, not a guess. Adopt only variants whose median saving is above the measured noise (about 3k).

First measurement, on a development machine with many MCP servers (median of 3, first-context tokens, default 59k): `--tools Bash,Read,Edit,Write,Glob,Grep` alone gave **234k**, because limiting built-in tools appears to load every MCP schema in full; with `--strict-mcp-config` as well it gave **13.8k**. `--disable-slash-commands` saved about 1.4k and `--exclude-dynamic-system-prompt-sections` about 0.2k (inside the noise). So tools and MCP must be set together, and each profile has to be measured on the target server before use. The server's own numbers (MCP 5.2k, tools 18.9k) will differ from this machine.

## When a Bot needs a tool its profile left out
Measured with `--tools Read` and a request that needs Bash (`claude-probe.py --extra`, `missing_tool`): the number of API calls, the tools attempted, and whether it gave up or found another way. Rules:
- No automatic fallback: SuperBot never widens the profile, retries with another one, or runs the tool itself. That would hide the cost and bypass the restriction.
- The Bot is told, in its instructions, which tools it has and that anything else is not available; it says so in its reply, and the user can change the profile.
- The Statistics tab counts runs that ended with "tool not available" so a too-narrow profile is visible.

## Safety and rollout
- Configurable per Bot, reversible by choosing Full; a global setting turns profiles off.
- Preset effect shown before saving: "first context about X k tokens smaller (measured)".
- Rolled out to one Bot first, compared with the usage columns already stored (`ctx_first`, `turns`, cost), one change at a time.
- Skills and MCP removal is the risky part (a Bot may silently lose a capability); that is why Developer keeps them and only Coordinator and Chat drop them.
