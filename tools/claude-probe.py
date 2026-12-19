#!/usr/bin/env python3
"""Probes the installed Claude Code and prints numbers and yes/no only: no replies, paths, or config contents.

  python3 tools/claude-probe.py [--memory MEMORY.md] [--user USER.md] [--model haiku] [--skip-sessions]

Run it as the user that runs botd (same HOME), so it sees the same MCP servers, skills and CLAUDE.md.
It reads nothing of production and writes nothing there: every call runs in a fresh scratch folder, and the only
sessions it creates (under that folder's name in ~/.claude/projects) are deleted at the end.
No permission bypass: the one tool call it makes (echo hi) is allowed by name. Cost: about 15 small calls on --model (default haiku).
"""
import argparse, json, os, re, shutil, subprocess, sys, tempfile

BASE = ["claude", "-p", "--output-format", "stream-json", "--verbose"]

def call(args, prompt, cwd, env=None, kill_after_deltas=None):
    """Runs one call and returns its JSON events. With kill_after_deltas, kills it after that many text deltas (a run cut short)."""
    p = subprocess.Popen(BASE + args + ["--", prompt], cwd=cwd, env={**os.environ, **(env or {})}, stdin=subprocess.DEVNULL,
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf8", errors="replace")
    ev, deltas = [], 0
    for l in p.stdout:
        try:
            e = json.loads(l)
        except ValueError:
            continue
        ev.append(e)
        if kill_after_deltas and e.get("type") == "stream_event" and e["event"].get("type") == "content_block_delta" and e["event"]["delta"].get("type") == "text_delta":
            deltas += 1
            if deltas >= kill_after_deltas:
                p.kill()
                break
    p.wait()
    return ev

def total(u):
    return sum((u or {}).get(k, 0) or 0 for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))

def result(ev):
    return next((e for e in ev if e.get("type") == "result"), None)

def first_ctx(ev):
    """Context of the first API call: the whole prefix a new session pays."""
    m = next((e["message"] for e in ev if e.get("type") == "assistant"), None)
    return total(m["usage"]) or None if m else None

def unique_calls(ev):
    seen = {}
    for e in ev:
        if e.get("type") == "assistant":
            seen[e["message"]["id"]] = e["message"]["usage"]
    return seen

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--memory"); ap.add_argument("--user"); ap.add_argument("--model", default="haiku"); ap.add_argument("--skip-sessions", action="store_true")
    a = ap.parse_args()
    out = {}
    out["version"] = subprocess.run(["claude", "--version"], capture_output=True, text=True).stdout.strip()
    help_ = subprocess.run(["claude", "--help"], capture_output=True, text=True).stdout
    flags = ["--max-budget-usd", "--max-turns", "--exclude-dynamic-system-prompt-sections", "--fork-session", "--no-session-persistence", "--strict-mcp-config",
             "--disable-slash-commands", "--tools", "--setting-sources", "--bare", "--system-prompt", "--include-partial-messages", "--settings", "--effort"]
    out["flags"] = {f: f in help_ for f in flags}
    scratch = tempfile.mkdtemp(prefix="sbprobe-")
    slug = re.sub(r"[^A-Za-z0-9]", "-", os.path.realpath(scratch))
    M = ["--model", a.model]
    try:
        # 1. Prefix of a new session, and what each part adds. Each variant removes one thing from the one before.
        ctx = {}
        def c(name, args, env=None):
            ctx[name] = first_ctx(call(M + ["--no-session-persistence"] + args, "Reply with the word ok.", scratch, env))
        c("default", [])
        c("default_repeat", [])
        ctx["noise"] = abs(ctx["default"] - ctx["default_repeat"]) if ctx["default"] and ctx["default_repeat"] else None
        if out["flags"]["--strict-mcp-config"]:
            c("no_mcp", ["--strict-mcp-config"])
        if out["flags"]["--strict-mcp-config"] and out["flags"]["--disable-slash-commands"]:
            c("no_mcp_no_skills", ["--strict-mcp-config", "--disable-slash-commands"])
            c("no_mcp_no_skills_no_claude_md", ["--strict-mcp-config", "--disable-slash-commands"], {"CLAUDE_CODE_DISABLE_CLAUDE_MDS": "1"})
            if out["flags"]["--tools"]:
                ctx["no_mcp_no_skills_no_claude_md_no_tools"] = first_ctx(call(M + ["--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands", "--tools", ""],
                                                                              "Reply with the word ok.", scratch, {"CLAUDE_CODE_DISABLE_CLAUDE_MDS": "1"}))
        if out["flags"]["--bare"]:
            c("bare", ["--bare"])
        sub = lambda x, y: x - y if x and y else None
        ctx["parts"] = {"mcp": sub(ctx.get("default"), ctx.get("no_mcp")), "skills": sub(ctx.get("no_mcp"), ctx.get("no_mcp_no_skills")),
                        "claude_md": sub(ctx.get("no_mcp_no_skills"), ctx.get("no_mcp_no_skills_no_claude_md")),
                        "builtin_tools": sub(ctx.get("no_mcp_no_skills_no_claude_md"), ctx.get("no_mcp_no_skills_no_claude_md_no_tools"))}
        # What SuperBot adds on top: the memory and user files, as part of the appended system prompt.
        for name, path in (("memory_md", a.memory), ("user_md", a.user)):
            if path:
                text = open(path, encoding="utf8", errors="replace").read()
                d = sub(first_ctx(call(M + ["--no-session-persistence", "--append-system-prompt", text], "Reply with the word ok.", scratch)), ctx["default"])
                # A difference smaller than twice the run-to-run noise says nothing: use the estimate.
                ctx[name] = {"chars": len(text), "tokens_estimate_chars_div_4": len(text) // 4, "tokens_measured": d if d is not None and ctx["noise"] is not None and abs(d) > 2 * ctx["noise"] else None}
        out["first_context_tokens"] = ctx

        if not a.skip_sessions:
            # 2. Resume: is an appended system prompt applied again? (a rule + a new time in run 2; asked back in run 3)
            sid = subprocess.run([sys.executable, "-c", "import uuid;print(uuid.uuid4())"], capture_output=True, text=True).stdout.strip()
            r1 = call(M + ["--session-id", sid, "--allowedTools", "Bash(echo hi)", "--append-system-prompt", "Probe. Current time: 10:00."], "Run the shell command echo hi, then reply with the word done.", scratch)
            r2 = call(M + ["--resume", sid, "--append-system-prompt", "Probe. Current time: 11:45. Secret word: PINEAPPLE."], "Reply with the word ok.", scratch)
            r3 = call(M + ["--resume", sid, "--append-system-prompt", "Probe. Current time: 11:45. Secret word: PINEAPPLE."], "Say the secret word from your system prompt, or NONE.", scratch)
            ans = (result(r3) or {}).get("result", "")
            out["appended_prompt_applied_on_resume"] = "PINEAPPLE" in ans.upper()
            # 3. Counters. Cost and modelUsage are per session (cumulative); usage is per process.
            R = [result(x) for x in (r1, r2, r3)]
            out["cumulative_cost"] = {"total_cost_usd": [r and r.get("total_cost_usd") for r in R],
                                      "increasing": all(R) and R[0]["total_cost_usd"] < R[1]["total_cost_usd"] < R[2]["total_cost_usd"]}
            mu = lambda r: sum(m.get("cacheReadInputTokens", 0) + m.get("cacheCreationInputTokens", 0) for m in (r or {}).get("modelUsage", {}).values())
            out["modelUsage_is_cumulative"] = {"model_usage_cache_tokens": [mu(r) for r in R], "usage_cache_tokens": [r and total(r["usage"]) for r in R]}
            out["models_in_modelUsage_run1"] = len((R[0] or {}).get("modelUsage", {}))
            # 4. Events: one assistant event per content block, same message id and usage.
            ass = [e for e in r1 if e.get("type") == "assistant"]
            calls = unique_calls(r1)
            out["assistant_events"] = {"events": len(ass), "unique_message_ids": len(calls),
                                       "sum_unique_equals_result": R[0] is not None and sum(total(u) for u in calls.values()) == total(R[0]["usage"])}
            # 5. Killed run: no result event; what is left in the stream (with partial messages, as botd runs it).
            sid2 = subprocess.run([sys.executable, "-c", "import uuid;print(uuid.uuid4())"], capture_output=True, text=True).stdout.strip()
            k = call(M + ["--session-id", sid2, "--include-partial-messages"], "Write a 1500 word essay about cheese, then say done.", scratch, kill_after_deltas=40)
            starts = [e["event"]["message"]["usage"] for e in k if e.get("type") == "stream_event" and e["event"].get("type") == "message_start"]
            deltas = [e["event"]["usage"] for e in k if e.get("type") == "stream_event" and e["event"].get("type") == "message_delta" and "usage" in e["event"]]
            out["killed_run"] = {"has_result": result(k) is not None, "assistant_events": len(unique_calls(k)),
                                 "message_start_context_tokens": [total(u) for u in starts], "message_delta_with_usage": len(deltas)}
            r4 = result(call(M + ["--resume", sid2], "Reply with the word ok.", scratch))
            out["after_kill_resume"] = r4 and {"total_cost_usd": r4.get("total_cost_usd"), "usage_cache_tokens": total(r4["usage"]), "modelUsage_cache_tokens": mu(r4)}
            # 6. Auto-compaction: needs the env var; reports the event and whether the session id changed.
            k2 = call(M + ["--resume", sid], "Reply with the word ok.", scratch, {"CLAUDE_AUTOCOMPACT_PCT_OVERRIDE": "1"})
            cb = [e for e in k2 if e.get("subtype") == "compact_boundary"]
            out["compaction"] = {"event": bool(cb), "metadata_keys": sorted((cb[0].get("compact_metadata") or {}).keys()) if cb else [],
                                 "same_session_id": all(e.get("session_id") in (None, sid) for e in k2)}
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
        proj = os.path.join(os.path.expanduser("~"), ".claude", "projects", slug)
        if "sbprobe-" in proj:  # only the scratch folder's own sessions
            shutil.rmtree(proj, ignore_errors=True)
    print(json.dumps(out, indent=1))

if __name__ == "__main__":
    main()
