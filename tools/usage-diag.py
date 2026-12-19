#!/usr/bin/env python3
"""Read-only usage diagnostics. Prints aggregate numbers as JSON: no message text, prompts, titles, file paths, names, or tokens.

  python3 tools/usage-diag.py --db DATA_DIR/app.sqlite --transcripts ~/.claude/projects [--days 14]

Either option alone works. Bot ids become b1, b2, ...; session ids never leave the script. The database is opened read-only
(run it on a `sqlite3 DB ".backup copy.sqlite"` copy if the live one can't be opened); transcripts are only read.
Costs: Claude's total_cost_usd is cumulative per session, so `usd_summed_rows` over-counts and `usd_delta_estimate` is only
an estimate (rows have no session id, so chains are guessed per Bot and task).
"""
import argparse, collections, glob, json, os, sqlite3, statistics, sys, time
from datetime import datetime

def pct(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(len(xs) * p))] if xs else None

def db_part(path, since_ms):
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
    return out, sessions

def ts(e):
    try:
        return datetime.fromisoformat(e["timestamp"].replace("Z", "+00:00")).timestamp()
    except Exception:
        return None

def transcripts_part(root, since_s, sessions):
    tools = collections.defaultdict(lambda: {"calls": 0, "result_chars": 0, "max": 0, "sizes": []})
    sess, gap = [], collections.defaultdict(collections.Counter)
    for f in glob.glob(os.path.join(root, "**", "*.jsonl"), recursive=True):
        if "subagents" in f or os.path.getmtime(f) < since_s:
            continue
        who = sessions.get(os.path.basename(f)[:-6], {"role": "unknown", "model": "?", "effort": "?"})
        seen, names, first, last, comp, reads, calls, prev_a = set(), {}, None, 0, 0, collections.Counter(), 0, None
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
                    first = first or last
                    if prev_a is not None and t is not None:  # time since the last call: a resume after idle shows here
                        d = t - prev_a
                        b = gap["<5m" if d < 300 else "5-60m" if d < 3600 else ">60m"]
                        b["calls"] += 1; b["cache_creation"] += cc; b["cache_read"] += cr
                    prev_a = t or prev_a
                for c in m["content"]:
                    if c.get("type") == "tool_use":
                        names[c["id"]] = c["name"]; calls += 1
                        if c["name"] == "Read":
                            reads[(c.get("input") or {}).get("file_path")] += 1
            elif e.get("type") == "user" and isinstance(m.get("content"), list):
                for c in m["content"]:
                    if c.get("type") == "tool_result":
                        body = c.get("content")
                        n = sum(len(x.get("text", "")) for x in body if isinstance(x, dict)) if isinstance(body, list) else len(body or "")
                        r = tools[names.get(c.get("tool_use_id"), "?")]
                        r["calls"] += 1; r["result_chars"] += n; r["max"] = max(r["max"], n); r["sizes"].append(n)
            elif e.get("subtype") == "compact_boundary":
                comp += 1
        if seen:
            sess.append({**who, "turns": len(seen), "first_ctx": first, "last_ctx": last, "growth": last - first, "compactions": comp,
                         "tool_calls": calls, "repeat_reads": sum(v - 1 for v in reads.values() if v > 1)})
    top = {}
    for n, t in tools.items():
        s = sorted(t.pop("sizes"))
        top[n] = {**t, "p50": s[len(s) // 2], "p95": s[int(len(s) * .95)], "tokens_est": t["result_chars"] // 4}  # chars/4: an estimate
    by_role = collections.defaultdict(list)
    for s in sess:
        by_role[(s["role"], s["model"], s["effort"])].append(s)
    return {"sessions": len(sess), "tools_by_result_size": dict(sorted(top.items(), key=lambda kv: -kv[1]["result_chars"])[:15]),
            "initial_ctx_by_role": [{"role": r, "model": m, "effort": e, "n": len(v), "first_ctx_p50": pct([x["first_ctx"] for x in v], .5), "first_ctx_p90": pct([x["first_ctx"] for x in v], .9),
                                     "last_ctx_p50": pct([x["last_ctx"] for x in v], .5), "last_ctx_max": max(x["last_ctx"] for x in v)} for (r, m, e), v in sorted(by_role.items())],
            "cache_by_idle_gap": {k: dict(v) for k, v in sorted(gap.items())},
            "biggest_growth": [{k: v for k, v in s.items()} for s in sorted(sess, key=lambda s: -s["growth"])[:15]],
            "compactions": sum(s["compactions"] for s in sess), "repeat_reads": sum(s["repeat_reads"] for s in sess)}

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--db"); p.add_argument("--transcripts"); p.add_argument("--days", type=int, default=14)
    a = p.parse_args()
    since = time.time() - a.days * 86400
    res, sessions = {"days": a.days}, {}
    if a.db:
        res["db"], sessions = db_part(a.db, int(since * 1000))
    if a.transcripts:
        res["transcripts"] = transcripts_part(os.path.expanduser(a.transcripts), since, sessions)
    if len(res) == 1:
        sys.exit("give --db and/or --transcripts")
    print(json.dumps(res, indent=1))
