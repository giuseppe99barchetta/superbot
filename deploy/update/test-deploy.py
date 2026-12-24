#!/usr/bin/python3 -I
"""Tests of the wait in deploy.py on a throwaway install: fake service (real processes, killed for real), stub systemctl,
crontab and notify. Steps are run by hand instead of by cron. Never touches the real crontab or a real install.
Run: deploy/update/test-deploy.py"""
import hashlib, http.server, json, os, shutil, signal, socket, sqlite3, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.realpath(__file__))
PY = os.path.realpath("/usr/bin/python3")
failed = 0


def serve(port, d):
    """What botd answers. The Bots are in DIR/bots.json."""
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            bots = json.load(open(f"{d}/bots.json"))
            body = json.dumps({"/api/bots": bots, "/api/state": {"bots": bots}}.get(self.path, {})).encode()
            self.send_response(200); self.end_headers(); self.wfile.write(body)

        def log_message(self, *a):
            pass
    http.server.HTTPServer(("127.0.0.1", port), H).serve_forever()


def sha(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest()


def write(p, text, mode=0o644):
    open(p, "w").write(text)
    os.chmod(p, mode)


class I:
    def __init__(self):
        self.T = T = tempfile.mkdtemp(prefix="test-deploy-")
        for d in ("tool", "bin", "data", "state/new", ".config/superbot"):
            os.makedirs(f"{T}/{d}")
        for f in ("deploy.py", "deploy.sh", "rollback.sh"):
            shutil.copy(f"{HERE}/{f}", f"{T}/tool/{f}")
        # botd: the Python binary plus some bytes, so old and new are real executables with different hashes.
        for p, v in ((f"{T}/bin", b"old"), (f"{T}/state/new", b"new")):
            for b in ("botd", "botctl"):
                open(f"{p}/{b}", "wb").write(open(PY, "rb").read() + v + b.encode())
                os.chmod(f"{p}/{b}", 0o755)
        self.old, self.new = sha(f"{T}/bin/botd"), sha(f"{T}/state/new/botd")
        write(f"{T}/state/new/SHA256SUMS", "".join(f"{sha(f'{T}/state/new/{b}')}  {b}\n" for b in ("botd", "botctl")))
        write(f"{T}/state/new/COMMIT", "a" * 40 + "\n")
        self.bots(False)
        c = sqlite3.connect(f"{T}/data/app.sqlite")
        c.executescript("CREATE TABLE messages (role, status); CREATE TABLE tasks (id, status)"); c.close()
        write(f"{T}/env", "")
        write(f"{T}/cron", "0 4 * * * other\n")
        write(f"{T}/crontab", f'#!/bin/sh\n[ "$1" = -l ] && exec cat {T}/cron; date +%s%3N >> {T}/writes; exec cp "$1" {T}/cron\n', 0o755)
        write(f"{T}/notify", f'#!/bin/sh\n[ ! -e {T}/offline ] || exit 1\necho "$1" >> {T}/notes\n', 0o755)
        write(f"{T}/systemctl", f'#!/bin/sh\npid=$(cat {T}/pid)\ncase "$3" in MainPID) echo $pid;; ControlGroup) sed -n "s/^0:://p" /proc/$pid/cgroup;; esac\n', 0o755)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0)); self.port = s.getsockname()[1]
        write(f"{T}/.config/superbot/update.conf", f"""SERVICE=test.service
SYSTEMCTL={T}/systemctl
CRONTAB={T}/crontab
BIN_DIR={T}/bin
ENV_FILE={T}/env
DB={T}/data/app.sqlite
URL=http://127.0.0.1:{self.port}
STATE={T}/state
NEW_DIR={T}/state/new
NOTIFY={T}/notify
BRIDGE={T}/b
BRIDGE_LOCK={T}/b.lock
BRIDGE_STATE={T}/b.json
WAIT_MAX_MIN=120
VERIFY_SEC=20
TAG=superbot-update-test
""")
        # The service manager: starts botd again when it dies.
        self.sup = subprocess.Popen(["/bin/sh", "-c", f'while :; do {T}/bin/botd {HERE}/test-deploy.py --serve {self.port} {T} & echo $! > {T}/pid; wait $!; sleep 0.3; done'],
                                    env={"PYTHONHOME": "/usr", "PATH": "/usr/bin:/bin"}, start_new_session=True, stderr=subprocess.DEVNULL)
        self.up()

    def up(self, other=None):
        for _ in range(100):
            try:
                if self.pid() != other:
                    return socket.create_connection(("127.0.0.1", self.port), 1).close()
            except (OSError, ValueError):
                pass
            time.sleep(0.1)
        raise SystemExit("fake service not up")

    def pid(self):
        return int(open(f"{self.T}/pid").read())

    def running(self):
        return sha(f"/proc/{self.pid()}/exe")

    def bots(self, busy, n=2):
        write(f"{self.T}/bots.json", json.dumps([{"id": f"b{i}", "primary": i == 0, "working": busy and i == 0, "active": False} for i in range(n)]))

    def run(self, script, *a, patch=None):
        cmd = [f"{self.T}/tool/{script}", *a]
        if patch:  # deploy.py with one function replaced
            cmd = ["/usr/bin/python3", "-I", "-c", f"import sys; sys.path.insert(0, '{self.T}/tool'); import deploy, shutil; {patch}; deploy.step()"]
        r = subprocess.run(cmd, env={"HOME": self.T, "PATH": "/usr/bin:/bin"}, capture_output=True, text=True, timeout=120)
        self.out = r.stdout + r.stderr
        return r.returncode

    def step(self, n=1):
        for _ in range(n):
            self.run("deploy.sh", "--cron")

    def state(self, **kw):
        s = json.load(open(f"{self.T}/state/run.json"))
        if kw:
            s.update(kw); write(f"{self.T}/state/run.json", json.dumps(s))
        return s

    def notes(self):
        return open(f"{self.T}/notes").read().splitlines() if os.path.exists(f"{self.T}/notes") else []

    def armed(self):
        return "superbot-update-test" in open(f"{self.T}/cron").read()

    def backups(self):
        return sorted(f for f in os.listdir(f"{self.T}/state") if f.endswith(".sqlite"))

    def arm_late(self):
        """Armed three hours ago, with a Bot at work ever since."""
        self.bots(True)
        assert self.run("deploy.sh") == 0 and self.armed(), self.out
        self.state(started=time.time() - 3 * 3600)


def scenario(f):
    global failed
    print(f.__doc__)
    i = I()

    def ok(cond, what):
        global failed
        failed += not cond
        print(f"  {'ok  ' if cond else 'FAIL'} {what}" + ("" if cond else f"\n{i.out}\n{i.notes()}"))
    try:
        f(i, ok)
    finally:
        if i.sup.poll() is None:
            os.killpg(i.sup.pid, signal.SIGKILL)
        shutil.rmtree(i.T)


def waits(i, ok):
    """Past WAIT_MAX_MIN: one notice, still armed, installs at the first free window"""
    i.bots(True); i.run("deploy.sh"); i.step()
    ok(i.notes() == [] and i.armed(), "within the limit: waits, no notice")
    i.state(started=time.time() - 3 * 3600)
    write(f"{i.T}/offline", ""); i.step()
    ok(i.notes() == [] and i.armed() and i.state()["phase"] == "wait", "notice not delivered: still armed")
    os.remove(f"{i.T}/offline"); pid = i.pid(); i.step(3)
    ok(len(i.notes()) == 1 and "It stays armed" in i.notes()[0], "one notice in three steps")
    ok(i.armed() and i.state()["phase"] == "wait" and i.pid() == pid and sha(f"{i.T}/bin/botd") == i.old and not i.backups(), "Bot at work: no signal, no file changed")
    write(f"{i.T}/cron", "0 4 * * * other\n"); i.run("deploy.sh")
    ok(i.armed() and i.state()["started"] < time.time() - 3600, "cron line lost: deploy.sh puts it back on the same deploy")
    os.kill(pid, signal.SIGKILL); i.up(pid); i.step()  # a reboot: new process, state from disk
    ok(i.armed() and len(i.notes()) == 1, "service restarted: still waiting, no second notice")
    i.bots(False, 3); i.step()  # free, and a Bot was created meanwhile
    ok(i.running() == i.new and "updated to aaaaaaa" in i.notes()[-1] and len(i.notes()) == 2, "free: installed and verified, also with one more Bot")
    ok(i.state()["failed"] is False, "and noted as a success")
    ok(open(f"{i.T}/cron").read() == "0 4 * * * other\n" and len(i.backups()) == 1, "only its cron line removed, one backup")
    i.bots(True, 3); i.run("rollback.sh"); i.state(rb_since=time.time() - 3 * 3600); i.step()
    ok(not i.armed() and "Rollback not done" in i.notes()[-1] and i.running() == i.new, "a rollback still gives up at the limit")
    ok(i.state()["failed"] is True and "rolled_back" not in i.state(), "and is not noted as rolled back")


def uncertain(i, ok):
    """A notice with unknown outcome is not repeated and does not stop the deploy"""
    i.arm_late(); n = f"{i.T}/calls"
    write(f"{i.T}/notify", f"#!/bin/sh\necho x >> {n}\nexec sleep 5\n", 0o755)
    i.run("", patch="r = deploy.subprocess.run; deploy.subprocess.run = lambda c, **k: r(c, **{**k, 'timeout': 1})"); i.step(2)
    ok(open(n).read() == "x\n" and i.armed() and not i.state().get("errors"), "sent once, still armed, no error counted")


def stale(i, ok):
    """Prepared long ago: backup and copies are redone before the swap"""
    i.arm_late(); old = "app-20200101-000000-pre-deploy.sqlite"
    write(f"{i.T}/state/{old}", "old"); write(f"{i.T}/bin/botd.staged", "junk")
    i.state(phase="prepared", backup=old, prepared_at=time.time() - 3600); i.bots(False); i.step()
    ok(i.running() == i.new and i.backups() == [i.state()["backup"]] != [old], "installed with a fresh backup, the stale one removed")


def changed(i, ok):
    """Installed files changed during the wait"""
    i.arm_late(); pid = i.pid(); write(f"{i.T}/bin/botctl", "mine"); i.bots(False); i.step()
    ok(not i.armed() and i.pid() == pid and open(f"{i.T}/bin/botctl").read() == "mine" and "cancelled" in i.notes()[-1], "cancelled with a notice: no signal, files untouched")
    ok(i.state()["failed"] is True, "and noted as failed, for the app")


def full(i, ok):
    """Disk filled up during the wait"""
    i.arm_late(); i.bots(False); pid = i.pid()
    rc = i.run("", patch="deploy.shutil.disk_usage = lambda d: shutil._ntuple_diskusage(1, 1, 0)")
    ok(rc != 0 and "disk space" in i.out and not i.backups() and i.pid() == pid and i.armed(), "no backup started, no signal, still armed")
    i.step()
    ok(i.running() == i.new, "space back: installed")


def prev(i):
    return [open(f"{i.T}/bin/{b}.prev", "rb").read()[-20:] for b in ("botd", "botctl")]


def leftovers(i):
    return [f for f in os.listdir(f"{i.T}/bin") if f.endswith((".staged", ".prev.old"))]


def interrupted(i, ok):
    """Stopped in the middle of the swap (D1)"""
    i.arm_late(); i.bots(False); pid = i.pid()
    die = "import os; o = deploy.save; deploy.save = lambda s: os._exit(9) if s['phase'] == 'signaled' else o(s)"
    ok(i.run("", patch=die) == 9 and i.state()["phase"] == "swapping" and sha(f"{i.T}/bin/botd") == i.new and i.running() == i.old, "premise: new files, old process, phase swapping")
    os.kill(pid, signal.SIGKILL); i.up(pid); n = len(i.notes())
    for _ in range(6):
        i.run("", patch="deploy.ident = lambda *a: None")
    ok(i.state()["phase"] == "swapping" and sha(f"{i.T}/bin/botd") == i.new, "live process not identifiable: files not put back")
    ok(len(i.notes()) == n + 1 and "halfway" in i.notes()[-1], "one notice in six steps")
    i.step()
    ok(i.running() == i.new and "updated" in i.notes()[-1] and not i.armed(), "identifiable again: installed and verified")


def dead(i, ok):
    """Stopped in the middle of the swap and the process is gone (D1)"""
    i.arm_late(); i.bots(False)
    i.run("", patch="import os; o = deploy.save; deploy.save = lambda s: os._exit(9) if s['phase'] == 'signaled' else o(s)")
    os.killpg(i.sup.pid, signal.SIGKILL); i.sup.wait()
    while os.path.exists(f"/proc/{i.pid()}"):
        time.sleep(0.05)
    i.step()
    ok(i.state()["phase"] == "wait" and sha(f"{i.T}/bin/botd") == i.old, "dead pid: old files put back, not stuck")


def other_line(i, ok):
    """A cron line with the same TAG from another folder (D2)"""
    i.arm_late(); open(f"{i.T}/cron", "a").write("* * * * * /elsewhere/deploy.sh --cron # superbot-update-test\n")
    cron, run = open(f"{i.T}/cron").read(), i.state()
    ok(i.run("", patch="deploy.withdraw()") != 0 and open(f"{i.T}/cron").read() == cron and i.state() == run, "not withdrawn: crontab and run.json as before")


def rearmed(i, ok):
    """Crontab writes are more than a second apart: cron misses the second of two in the same one"""
    i.arm_late(); i.run("", patch="deploy.withdraw()"); i.run("deploy.sh")
    ok(i.armed(), "withdrawn and armed again")
    i.run("", patch="deploy.cron_del(); deploy.cron_add()")
    w = [int(x) for x in open(f"{i.T}/writes")]
    gaps = [b - a for a, b in zip(w, w[1:])]
    ok(len(w) == 5 and min(gaps) > 1000, f"ms between the writes: {gaps}")


def prepared(i, ok):
    """Withdrawn when already prepared, or after a swap put back: the older rollback is not lost (D3)"""
    for b in ("botd", "botctl"):
        write(f"{i.T}/bin/{b}.prev", "v0" + b)
    v0 = prev(i)
    for what, patch in (("prepared", "deploy.swap_and_kill = lambda s: False"),
                        ("put back", "n = iter([True, False]); deploy.ready = lambda *a: next(n)")):
        i.arm_late(); i.bots(False); pid = i.pid(); i.run("", patch=patch)
        ok(len(i.backups()) == 1 and i.pid() == pid and i.running() == i.old == sha(f"{i.T}/bin/botd") and prev(i) == v0, f"{what}: .prev still those of the installed deploy")
        i.run("", patch="deploy.withdraw()")
        ok(not os.path.exists(f"{i.T}/state/run.json") and not i.armed() and not i.backups() and not leftovers(i) and prev(i) == v0, f"{what}, withdrawn: no backup or staged file left, .prev kept")
    i.run("deploy.sh"); i.step()
    ok(i.running() == i.new and sha(f"{i.T}/bin/botd.prev") == i.old and not leftovers(i), "then installed: .prev is the version before")
    i.run("rollback.sh"); i.step()
    ok(i.running() == i.old and "Rolled back" in i.notes()[-1], "and the rollback works")
    ok(i.state()["rolled_back"] is True, "and is noted as such")


def copies(i, ok):
    """A finished deploy keeps the last 5 copies of the DB, its own included, and touches no other file"""
    old = [f"app-2020010{n}-000000-pre-deploy.sqlite" for n in range(1, 8)]
    for f in (*old, "app-mine.sqlite", "notes.txt"):
        write(f"{i.T}/state/{f}", "x")
    i.run("deploy.sh"); i.step()
    left = sorted(f for f in os.listdir(f"{i.T}/state") if f.endswith("-pre-deploy.sqlite"))
    ok(i.running() == i.new and len(left) == 5 and left[:4] == old[-4:] and left[4] > "app-2026", f"the last 5 stay: {left}")
    ok(all(os.path.exists(f"{i.T}/state/{f}") for f in ("app-mine.sqlite", "notes.txt")), "other files stay")

if __name__ == "__main__":
    if sys.argv[1:2] == ["--serve"]:
        serve(int(sys.argv[2]), sys.argv[3])
    for f in (waits, uncertain, stale, changed, full, interrupted, dead, other_line, rearmed, prepared, copies):
        scenario(f)
    print("FAILED" if failed else "ALL OK")
    sys.exit(bool(failed))
