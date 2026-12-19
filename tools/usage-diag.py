#!/usr/bin/env python3
"""Read-only usage diagnostics. Prints aggregate numbers as JSON: no message text, prompts, titles, file paths, names, or tokens.

  python3 tools/usage-diag.py --db DATA_DIR/app.sqlite --transcripts ~/.claude/projects [--days 14]

Either option alone works. Bot ids become b1, b2, ...; session ids never leave the script. The database is opened read-only
(run it on a `sqlite3 DB ".backup copy.sqlite"` copy if the live one can't be opened); transcripts are only read.
  --data-dir DATA_DIR   sizes of MEMORY.md and USER.md per Bot (no text)
  --workspace DIR       sizes of CLAUDE.md / AGENTS.md found under DIR (two levels), and skill folders in ~/.claude/skills

Cost "units" are list-price ratios (input 1, cache write 2, cache read 0.1, output 5), not dollars: use them to compare, not to bill.
Everything under "compaction_simulation" is a model, not a measurement. Costs: Claude's total_cost_usd is cumulative per session, so `usd_summed_rows` over-counts and `usd_delta_estimate` is only
an estimate (rows have no session id, so chains are guessed per Bot and task).
"""
import argparse, collections, glob, json, os, sqlite3, statistics, sys, time
from datetime import datetime

def pct(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(len(xs) * p))] if xs else None

def db_part(path, since_ms, data_dir=None):
    c = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    alias = {}
    a = lambda bot: alias.setdefault(bot, f"b{len(alias) + 1}")
    q = lambda sql, *p: c.execute(sql, p).fetchall()
    cols = {r[1] for r in q("PRAGMA table_info(tasks)")}
    out, sessions = {}, {}
    for sid, primary, model, effort in q("SELECT session_id, primary_bot, model, effort FROM bots WHERE session_id IS NOT NULL"):
        sessions[sid] = {"role": "primary-chat" if primary else "bot-chat", "model": model or "default", "effort": effort or "default"}
    if "session_id" in cols:
        for sid, model, repo, d, cont, bot in q("SELECT session_id, model, repo, dir, continues, bot_id FROM tasks WHERE session_id IS NOT NULL"):
            kind = "repo" if repo else "continue" if cont else "dir" if d else "plain"
            sessions[sid] = {"role": "task", "model": model or "default", "effort": "default", "kind": kind}
    # Runs, per Bot, kind, harness, model.
    rows = q("""SELECT u.bot_id, u.task_id, u.harness, coalesce(u.model,'default'), coalesce(b.effort,'default'), coalesce(b.primary_bot,0), u.input, u.cached, u.output,
                       u.cost_usd, u.ms FROM usage u LEFT JOIN bots b ON b.id = u.bot_id WHERE u.created_at >= ? ORDER BY u.id""", since_ms)
    g, prev, shares, summed, delta = collections.defaultdict(collections.Counter), {}, [], 0.0, 0.0
    for bot, task, h, model, effort, primary, i, ca, o, cost, ms in rows:
        s = g[(a(bot), "primary" if primary else "bot", "task" if task else "chat", h, model, effort)]
        s["runs"] += 1; s["zero_rows"] += i == 0; s["input"] += i; s["cache_read"] += ca; s["not_read"] += i - ca; s["output"] += o; s["ms"] += ms
        if i: shares.append((i - ca) / i)
        if cost is not None:
            p = prev.get((bot, task), 0.0)
            d = cost - p if cost >= p else cost
            s["usd_summed_rows"] += cost; s["usd_delta_estimate"] += d; summed += cost; delta += d
            prev[(bot, task)] = cost
    out["usage"] = [dict(zip(("bot", "role", "kind", "harness", "model", "effort"), k), **{x: round(v, 4) for x, v in s.items()}) for k, s in sorted(g.items())]
    out["cost_summed_vs_delta_estimate"] = [round(summed, 2), round(delta, 2)]
    out["not_read_share_per_run"] = {"p50": pct(shares, .5), "p90": pct(shares, .9), "over_half": sum(x > .5 for x in shares), "runs": len(shares)}
    out["task_status"] = dict(q("SELECT status, COUNT(*) FROM tasks WHERE created_at >= ? GROUP BY 1", since_ms))
    out["tasks_timed_out"] = q("SELECT COUNT(*) FROM tasks WHERE created_at >= ? AND error LIKE 'I hit the % minute limit%'", since_ms)[0][0]
    day = "date(created_at/1000,'unixepoch','localtime')"
    out["wakeups_per_day"] = [{"bot": a(b), "day": d, "role": r, "n": n} for b, d, r, n in
                              q(f"SELECT bot_id, {day}, role, COUNT(*) FROM messages WHERE created_at >= ? AND role IN ('user','reply','routine','peer') GROUP BY 1,2,3 ORDER BY 2", since_ms)]
    out["routines"] = [{"bot": a(b), "cron": cr, "enabled": e} for b, cr, e in q("SELECT bot_id, cron, enabled FROM routines")]
    gaps = [r[0] for r in q("SELECT created_at - LAG(created_at) OVER (PARTITION BY bot_id ORDER BY id) FROM messages WHERE role='reply' AND created_at >= ?", since_ms) if r[0] is not None]
    out["reply_gaps"] = {"n": len(gaps), "under_60s": sum(x < 60_000 for x in gaps), "under_300s": sum(x < 300_000 for x in gaps)}
    ucols = {r[1] for r in q("PRAGMA table_info(usage)")}
    if "system_chars" in ucols:  # what SuperBot wrote into the prompt: the system prompt of a run that ignores it counts 0
        r = q("SELECT COUNT(system_chars), AVG(system_chars), MAX(system_chars), COUNT(NULLIF(update_chars,0)), AVG(NULLIF(update_chars,0)), SUM(update_chars) FROM usage WHERE created_at >= ?", since_ms)[0]
        out["superbot_prompt_chars"] = dict(zip(("runs_measured", "system_avg", "system_max", "runs_with_update", "update_avg", "update_total"), [round(x) if x is not None else None for x in r]))
    if data_dir:
        sizes = {}
        for bid, in q("SELECT id FROM bots"):
            f = os.path.join(data_dir, "bots", bid, "MEMORY.md")
            sizes[a(bid)] = {"memory_chars": os.path.getsize(f) if os.path.exists(f) else None}
        u = os.path.join(data_dir, "USER.md")
        out["memory_sizes"] = {"user_md_chars": os.path.getsize(u) if os.path.exists(u) else None, "bots": sizes}
    return out, sessions

W = {"input": 1.0, "create": 2.0, "read": 0.1, "output": 5.0}  # list-price ratios
TEST = ("pytest", "cargo test", "npm test", "npm run test", "go test", "vitest", "jest", "make test", "dotnet test")

def units(c):
    return W["input"] * c["input"] + W["create"] * c["create"] + W["read"] * c["read"] + W["output"] * c["output"]

def simulate(series, limit, post, summary_out=4000):
    """What a compaction at `limit` tokens would have cost and saved on one session. A model: the context drops to `post`,
    then grows as before; the compaction reads the full context once and writes a summary; the new prefix is written to cache once."""
    base = sum(units(c) for c in series)
    cut, total, drop = 0, 0.0, 0
    for c in series:
        ctx = c["ctx"] - drop
        if ctx > limit:
            total += 0.1 * ctx + W["output"] * summary_out + W["create"] * post  # the compaction call, then the new prefix
            drop += ctx - post
            cut += 1
            ctx = post
        read = max(0, ctx - c["create"] - c["input"])  # what is re-read now; new content stays as it was
        total += W["input"] * c["input"] + W["create"] * c["create"] + W["read"] * read + W["output"] * c["output"]
    return {"compactions": cut, "units_before": round(base), "units_after": round(total), "saved_share": round(1 - total / base, 3) if base else 0}

def ts(e):
    try:
        return datetime.fromisoformat(e["timestamp"].replace("Z", "+00:00")).timestamp()
    except Exception:
        return None

def transcripts_part(root, since_s, sessions, workspace=None):
    tools = collections.defaultdict(lambda: {"calls": 0, "result_chars": 0, "max": 0, "sizes": []})
    sess, gap = [], collections.defaultdict(collections.Counter)
    role_tools, skills, repeats = collections.defaultdict(collections.Counter), collections.Counter(), collections.Counter()
    posts = []
    for f in glob.glob(os.path.join(root, "**", "*.jsonl"), recursive=True):
        if "subagents" in f or os.path.getmtime(f) < since_s:
            continue
        who = sessions.get(os.path.basename(f)[:-6], {"role": "unknown", "model": "?", "effort": "?"})
        seen, names, first, last, comp, reads, calls, prev_a = set(), {}, None, 0, 0, collections.Counter(), 0, None
        series, bashes, tests, errors_in_row, retries, last_err = [], collections.Counter(), 0, 0, 0, None
        for line in open(f, encoding="utf8", errors="replace"):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            m, t = e.get("message") or {}, ts(e)
            if e.get("type") == "assistant" and isinstance(m.get("content"), list):
                if m.get("id") not in seen:  # one event per content block repeats the same usage
                    seen.add(m.get("id"))
                    u = m.get("usage") or {}
                    cr, cc = u.get("cache_read_input_tokens", 0) or 0, u.get("cache_creation_input_tokens", 0) or 0
                    last = cr + cc + (u.get("input_tokens", 0) or 0)
                    series.append({"ctx": last, "input": u.get("input_tokens", 0) or 0, "create": cc, "read": cr, "output": u.get("output_tokens", 0) or 0})
                    first = first or last
                    if prev_a is not None and t is not None:  # time since the last call: a resume after idle shows here
                        d = t - prev_a
                        b = gap["<5m" if d < 300 else "5-60m" if d < 3600 else ">60m"]
                        b["calls"] += 1; b["cache_creation"] += cc; b["cache_read"] += cr
                    prev_a = t or prev_a
                for c in m["content"]:
                    if c.get("type") == "tool_use":
                        names[c["id"]] = c["name"]; calls += 1
                        nm = c["name"]
                        role_tools[who["role"]]["mcp:" + nm.split("__")[1] if nm.startswith("mcp__") else nm] += 1
                        inp = c.get("input") or {}
                        if nm == "Read":
                            reads[inp.get("file_path")] += 1
                        elif nm == "Skill":
                            skills[str(inp.get("skill"))] += 1
                        elif nm == "Bash":
                            cmd = str(inp.get("command", "")).strip()
                            bashes[cmd] += 1
                            tests += any(t in cmd for t in TEST)
                        if last_err == nm:  # the same tool right after it failed: a retry
                            retries += 1
                        last_err = None
            elif e.get("type") == "user" and isinstance(m.get("content"), list):
                for c in m["content"]:
                    if c.get("type") == "tool_result":
                        last_err = names.get(c.get("tool_use_id")) if c.get("is_error") else None
                        body = c.get("content")
                        n = sum(len(x.get("text", "")) for x in body if isinstance(x, dict)) if isinstance(body, list) else len(body or "")
                        r = tools[names.get(c.get("tool_use_id"), "?")]
                        r["calls"] += 1; r["result_chars"] += n; r["max"] = max(r["max"], n); r["sizes"].append(n)
            elif e.get("subtype") == "compact_boundary":
                comp += 1
                post = (e.get("compactMetadata") or e.get("compact_metadata") or {}).get("postTokens") or (e.get("compactMetadata") or e.get("compact_metadata") or {}).get("post_tokens")
                if post:
                    posts.append(post)
        if seen:
            rb = sum(v - 1 for v in bashes.values() if v > 1)
            repeats["bash_repeated"] += rb; repeats["test_runs"] += tests
            sess.append({**who, "turns": len(seen), "first_ctx": first, "last_ctx": last, "growth": last - first, "compactions": comp,
                         "tool_calls": calls, "repeat_reads": sum(v - 1 for v in reads.values() if v > 1), "repeat_bash": rb, "test_runs": tests, "retries": retries,
                         "units": sum(units(c) for c in series), "series": series})
    top = {}
    for n, t in tools.items():
        s = sorted(t.pop("sizes"))
        top[n] = {**t, "p50": s[len(s) // 2], "p95": s[int(len(s) * .95)], "tokens_est": t["result_chars"] // 4}  # chars/4: an estimate
    by_role = collections.defaultdict(list)
    for s in sess:
        by_role[(s["role"], s["model"], s["effort"])].append(s)
    return {**heavy(sess, posts), **efficiency(sess, role_tools, skills, repeats, workspace), "sessions": len(sess), "tools_by_result_size": dict(sorted(top.items(), key=lambda kv: -kv[1]["result_chars"])[:15]),
            "initial_ctx_by_role": [{"role": r, "model": m, "effort": e, "n": len(v), "first_ctx_p50": pct([x["first_ctx"] for x in v], .5), "first_ctx_p90": pct([x["first_ctx"] for x in v], .9),
                                     "last_ctx_p50": pct([x["last_ctx"] for x in v], .5), "last_ctx_max": max(x["last_ctx"] for x in v)} for (r, m, e), v in sorted(by_role.items())],
            "cache_by_idle_gap": {k: dict(v) for k, v in sorted(gap.items())},
            "biggest_growth": [{k: v for k, v in s.items() if k != "series"} for s in sorted(sess, key=lambda s: -s["growth"])[:15]],
            "compactions": sum(s["compactions"] for s in sess), "repeat_reads": sum(s["repeat_reads"] for s in sess)}

def heavy(sess, posts):
    """Where the cost sits: the biggest sessions, cost by context size, calls late in a session, and a compaction model."""
    tot = sum(s["units"] for s in sess) or 1
    ranked = sorted(sess, key=lambda s: -s["units"])
    top = {f"top_{n}_share": round(sum(s["units"] for s in ranked[:n]) / tot, 3) for n in (5, 10, 20)}
    buckets = collections.Counter()
    late = {f">{k}k": 0 for k in (100, 150, 200, 250)}
    calls = 0
    for s in sess:
        for c in s["series"]:
            calls += 1
            b = next((f"<{k}k" for k in (50, 100, 150, 200, 250) if c["ctx"] < k * 1000), ">=250k")
            buckets[b] += units(c)
            for k in (100, 150, 200, 250):
                late[f">{k}k"] += c["ctx"] > k * 1000
    post = int(statistics.median(posts)) if posts else 20000
    sim = {f"at_{k}k": {"sessions_hit": sum(simulate(s["series"], k * 1000, post)["compactions"] > 0 for s in sess),
                        **simulate_all(sess, k * 1000, post)} for k in (150, 200, 250)}
    return {"heavy_sessions": {**top, "sessions": len(sess), "units_total": round(tot),
                               "cost_units_by_context_size": {k: round(v / tot, 3) for k, v in sorted(buckets.items(), key=lambda kv: kv[0])},
                               "calls_total": calls, "calls_past": late},
            "compaction_simulation": {"estimate": True, "post_tokens_used": post, "observed_post_tokens": len(posts), "summary_output_tokens": 4000, **sim}}

def simulate_all(sess, limit, post):
    before = after = 0
    for s in sess:
        r = simulate(s["series"], limit, post)
        before += r["units_before"]; after += r["units_after"]
    return {"units_before": before, "units_after": after, "saved_share": round(1 - after / before, 3) if before else 0}

def efficiency(sess, role_tools, skills, repeats, workspace):
    by = collections.defaultdict(list)
    for s in sess:
        by[s["role"]].append(s)
    per_role = {}
    for r, v in by.items():
        calls = [s["turns"] for s in v]
        per_role[r] = {"sessions": len(v), "api_calls_p50": pct(calls, .5), "api_calls_p90": pct(calls, .9), "tool_calls_p50": pct([s["tool_calls"] for s in v], .5),
                       "reread_tokens_per_session_p50": pct([sum(c["read"] for c in s["series"]) for s in v], .5), "retries": sum(s["retries"] for s in v),
                       "repeat_reads": sum(s["repeat_reads"] for s in v), "repeat_bash": sum(s["repeat_bash"] for s in v), "test_runs": sum(s["test_runs"] for s in v)}
    by_model = collections.defaultdict(float)
    for s in sess:
        by_model[(s["model"], s["effort"])] += s["units"]
    out = {"efficiency_by_role": per_role, "tools_used_by_role": {r: dict(c.most_common(25)) for r, c in role_tools.items()}, "skills_used": dict(skills.most_common(20)),
           "units_by_model_effort": [{"model": m, "effort": e, "units": round(u)} for (m, e), u in sorted(by_model.items(), key=lambda kv: -kv[1])]}
    if workspace:
        w = os.path.expanduser(workspace)
        sizes = {}
        for pat in ("CLAUDE.md", "AGENTS.md", "*/CLAUDE.md", "*/AGENTS.md"):
            for f in glob.glob(os.path.join(w, pat)):
                sizes[os.path.relpath(f, w).replace(os.sep, "/")] = os.path.getsize(f)
        out["project_instruction_files_chars"] = sizes
        out["skill_folders"] = len(glob.glob(os.path.expanduser("~/.claude/skills/*")))
    return out

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--db"); p.add_argument("--transcripts"); p.add_argument("--days", type=int, default=14)
    p.add_argument("--data-dir"); p.add_argument("--workspace")
    a = p.parse_args()
    since = time.time() - a.days * 86400
    res, sessions = {"days": a.days}, {}
    if a.db:
        res["db"], sessions = db_part(a.db, int(since * 1000), a.data_dir and os.path.expanduser(a.data_dir))
    if a.transcripts:
        res["transcripts"] = transcripts_part(os.path.expanduser(a.transcripts), since, sessions, a.workspace)
    if len(res) == 1:
        sys.exit("give --db and/or --transcripts")
    print(json.dumps(res, indent=1))
