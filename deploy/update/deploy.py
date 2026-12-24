#!/usr/bin/python3 -I
"""Deploy di SuperBot P0 senza root. Si lancia con deploy.sh / rollback.sh (vedi deploy/update/README.md).

  deploy.sh --dry-run     controlli e piano, nessuna scrittura
  deploy.sh               arma il lavoro: una riga di crontab lo esegue ogni minuto FUORI dal servizio
  deploy.sh --cron        un passo (lo lancia cron)
  rollback.sh [--dry-run] arma il ritorno alla versione precedente

La configurazione è solo $HOME/.config/superbot/update.conf (esempio: update.conf.example), letta come KEY=VALUE (niente source né eval).
Ogni passo riparte dai fatti (hash su disco, processo in esecuzione) e da uno stato salvato in modo atomico.
"""
import base64, fcntl, hashlib, json, os, re, shutil, signal, sqlite3, subprocess, sys, time, urllib.error, urllib.request

HERE = os.path.dirname(os.path.realpath(__file__))
SAFE = re.compile(r"^/[A-Za-z0-9/._+-]*$")
BINS = ("botd", "botctl")


def die(msg, code=1):
    log(msg)
    sys.exit(code)


def log(msg):
    print(time.strftime("%F %T"), msg, flush=True)


class Stop(Exception):
    """Situazione non prevista: nessun segnale, nessun file toccato, si notifica e ci si ferma."""


# ——— Configurazione ———

def load_conf():
    c, home = {}, os.environ.get("HOME", "")
    if not SAFE.match(home):
        die("HOME is not valid")
    for line in open(os.path.join(home, ".config/superbot/update.conf")):
        line = line.split("#", 1)[0].strip()
        if line:
            k, v = line.split("=", 1)
            c[k.strip()] = v.strip().replace("$HOME", home).replace("$HERE", HERE)
    need = "SERVICE SYSTEMCTL CRONTAB BIN_DIR ENV_FILE DB URL NEW_DIR BRIDGE BRIDGE_LOCK BRIDGE_STATE STATE NOTIFY WAIT_MAX_MIN VERIFY_SEC TAG".split()
    missing = [k for k in need if k not in c]
    if missing:
        die(f"update.conf: missing {missing}")
    for k in "SYSTEMCTL CRONTAB BIN_DIR ENV_FILE DB NEW_DIR BRIDGE BRIDGE_LOCK BRIDGE_STATE STATE NOTIFY".split():
        if not SAFE.match(c[k]):
            die(f"update.conf: {k} must be a simple absolute path")
    if not re.match(r"^[a-z0-9@._-]+\.service$", c["SERVICE"]) or not re.match(r"^http://127\.0\.0\.1:\d+$", c["URL"]) or not re.match(r"^[a-z0-9-]+$", c["TAG"]):
        die("update.conf: SERVICE, URL or TAG is not valid")
    c["WAIT_MAX_MIN"], c["VERIFY_SEC"] = int(c["WAIT_MAX_MIN"]), int(c["VERIFY_SEC"])
    c["HOME"] = home
    c.setdefault("BRIDGE_SKIP", "1")  # il bridge Telegram non esiste più: botd è nativo
    if c.get("BRIDGE_SKIP", "0") not in ("0", "1"):
        die("update.conf: BRIDGE_SKIP must be 0 or 1")
    if c.get("BRIDGE_REPLACE", "0") not in ("0", "1") or c.get("BRIDGE_SKIP") == c.get("BRIDGE_REPLACE") == "1":
        die("update.conf: BRIDGE_REPLACE must be 0 or 1, and not together with BRIDGE_SKIP=1")
    return c


C = load_conf()
SKIP_BRIDGE = C.get("BRIDGE_SKIP") == "1"  # il bridge non cambia: non si installa, non si ferma, non entra nell'inventario
REPLACE = C.get("BRIDGE_REPLACE") == "1"  # botd prende il posto del bridge: si ferma, non si installa, la sua riga di cron si toglie a deploy verificato
PARTS = BINS if SKIP_BRIDGE or REPLACE else (*BINS, "bridge")
BL = -1  # fd di BRIDGE_LOCK tenuto in questo passo
RUN, LOG = os.path.join(C["STATE"], "run.json"), os.path.join(C["STATE"], "deploy.log")
INST = os.path.join(C["STATE"], "installed.json")  # ultimo deploy concluso: separato dal lavoro in corso
LINE = f"* * * * * cd / && HOME={C['HOME']} {HERE}/deploy.sh --cron >> {LOG} 2>&1 # {C['TAG']}"


# ——— Fatti ———

def sha(path):
    try:
        with open(path, "rb") as f:
            return hashlib.file_digest(f, "sha256").hexdigest()
    except OSError:
        return None


def manifest():
    """Hash attesi degli artefatti nuovi: validi, presenti, eseguibili."""
    m = {}
    for line in open(os.path.join(C["NEW_DIR"], "SHA256SUMS")):
        h, name = line.split()
        m[name] = h
    new = {k: m.get("superbot-telegram" if k == "bridge" else k) for k in PARTS}
    for k, h in new.items():
        f = os.path.join(C["NEW_DIR"], "superbot-telegram" if k == "bridge" else k)
        if not h or not re.fullmatch(r"[0-9a-f]{64}", h) or sha(f) != h or not os.access(f, os.X_OK):
            die(f"artifact {k} is not valid or differs from SHA256SUMS")
    commit = open(os.path.join(C["NEW_DIR"], "COMMIT")).read().strip()
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        die("COMMIT is not valid")
    return new, commit[:7]


def path(k):
    return C["BRIDGE"] if k == "bridge" else os.path.join(C["BIN_DIR"], k)


def disk():
    return {k: sha(path(k)) for k in PARTS}


def systemctl(prop):
    r = subprocess.run([C["SYSTEMCTL"], "show", "-p", prop, "--value", C["SERVICE"]], capture_output=True, text=True, timeout=10)
    return r.stdout.strip() if r.returncode == 0 else ""


def main_pid():
    p = systemctl("MainPID")
    return int(p) if p.isdigit() else 0


def proc(pid):
    """Identità di un processo: hash dell'eseguibile, istante di avvio, cgroup. None se non leggibile."""
    try:
        start = open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()[19]
        cg = open(f"/proc/{pid}/cgroup").read().strip().split("::")[-1]
        return {"exe": sha(f"/proc/{pid}/exe") or exe_said(pid), "start": start, "cgroup": cg}
    except (OSError, IndexError):
        return None


def exe_said(pid):
    """botd non dumpable: /proc/<pid>/exe non è leggibile, l'hash lo dice /healthz?exe, solo se viene da quel pid."""
    code, body = http("/healthz?exe", auth=False)
    try:
        h = json.loads(body) if code == 200 else {}
    except ValueError:
        return None
    return h["exe"] if isinstance(h, dict) and h.get("pid") == pid and h.get("exe") else None


def password(key="AUTH_PASSWORD", file=None):
    for line in open(file or C["ENV_FILE"]):
        if line.startswith(key + "="):
            return line.split("=", 1)[1].strip().strip("\"'")
    return ""


def telegram_on(pid):
    """Il lettore Telegram di botd è attivo: botd (solo lui) tiene BRIDGE_LOCK e ha importato lo stato del bridge."""
    if not os.path.exists(C["BRIDGE_LOCK"]) or holders(C["BRIDGE_LOCK"]) != [pid]:
        return False
    fd = lock(C["BRIDGE_LOCK"], 0)
    if fd is not None:  # aperto ma non bloccato: botd sta ancora aspettando
        os.close(fd)
        return False
    return bool(q("SELECT 1 FROM sqlite_master WHERE name = 'kv'")) and bool(q("SELECT 1 FROM kv WHERE key = 'tg_import_mid'"))


def http(p, auth=True, method="GET"):
    h = {"Authorization": "Basic " + base64.b64encode(b"x:" + password().encode()).decode()} if auth else {}
    r = urllib.request.Request(C["URL"] + p, headers=h, method=method, data=b"{}" if method == "POST" else None)
    if method == "POST":
        r.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(r, timeout=10) as f:
            return f.status, f.read()
    except urllib.error.HTTPError as e:
        return e.code, b""
    except OSError:
        return 0, b""


def q(sql):
    c = sqlite3.connect(f"file:{C['DB']}?mode=ro", uri=True, timeout=5)
    try:
        return c.execute(sql).fetchall()
    finally:
        c.close()


def has_tasks():
    return bool(q("SELECT 1 FROM sqlite_master WHERE name = 'tasks'"))


def state():
    """Bot e lavoro aperto, solo conteggi. idle=None se il servizio non risponde: l'inattività non è dimostrabile.
    Vale per entrambi gli schemi: messages.status copre anche i task (messaggi "peer"), working è nell'API vecchia
    e nuova, active solo nella nuova. La tabella tasks no: dopo un rollback il binario vecchio non la aggiorna."""
    code, body = http("/api/bots")
    if code != 200:
        return {"bots": None, "primary": None, "idle": None, "why": f"API {code}"}
    bots = json.loads(body)
    busy = sum(1 for b in bots if b.get("working") or b.get("active"))
    open_msgs = q("SELECT count(*) FROM messages WHERE status IN ('queued', 'running')")[0][0]
    primary = [b["id"] for b in bots if b.get("primary")]
    return {"bots": len(bots), "primary": primary[0] if len(primary) == 1 else None, "idle": not busy and not open_msgs,
            "why": f"{busy} Bots at work, {open_msgs} open messages"}


def queued():
    """Lavoro in coda che il binario vecchio eseguirebbe nella conversazione principale."""
    n = q("SELECT count(*) FROM messages WHERE role = 'peer' AND status = 'queued'")[0][0]
    return n + (q("SELECT count(*) FROM tasks WHERE status = 'queued'")[0][0] if has_tasks() else 0)


def check(pid, exe, s, new):
    """Il servizio risponde come deve: None se sì, altrimenti il motivo."""
    if http("/healthz", auth=False)[0] != 200:
        return "healthz does not answer"
    p = proc(pid)
    if not p or p["exe"] != exe:
        return "the running version is not the expected one"
    if password() and http("/api/bots", auth=False)[0] != 401:
        return "without a login the API does not answer 401"
    now = state()
    if (now["bots"], now["primary"]) != (s["bots"], s["primary"]):
        return f"{now['bots']} Bots (expected {s['bots']}) or another primary"
    if new:
        code, body = http("/api/state")
        if code != 200 or not all("active" in b for b in json.loads(body)["bots"]) or http(f"/api/tasks?bot={s['primary']}")[0] != 200:
            return "the new APIs are missing"
        if REPLACE and not telegram_on(pid):
            return "botd's Telegram reader is not active (it does not hold the bridge's lock or has not imported its state)"
    if main_pid() != pid:
        return "MainPID changed during the checks"
    return None


def ident(pid, s):
    """Il processo è il MainPID del servizio, nel suo cgroup, con un eseguibile leggibile della transizione:
    (identità, "new"|"prev"). None se non è verificabile; RuntimeError se l'eseguibile è estraneo all'inventario."""
    p = proc(pid) if pid else None
    cg = systemctl("ControlGroup")
    if not p or not p["exe"] or not p["cgroup"] or not cg or p["cgroup"] != cg or main_pid() != pid:
        return None
    for k in ("new", "prev"):
        if p["exe"] == s["inv"]["botd"][k]:
            return p, k
    raise Stop("the running botd is not one of this deploy's")


def ready(pid, p):
    """Ultimo controllo a ridosso del segnale: stesso processo, nessuno al lavoro, niente in coda."""
    return main_pid() == pid and proc(pid) == p and state()["idle"] is True and not queued()


# ——— Stato salvato, lock, crontab, notifica ———

def save(s):
    tmp = RUN + ".tmp"
    with open(tmp, "w") as f:
        json.dump(s, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, RUN)


def load():
    try:
        return json.load(open(RUN))
    except FileNotFoundError:
        return None


def lock(p, wait):
    fd = os.open(p, os.O_WRONLY | os.O_CREAT, 0o600)
    end = time.time() + wait
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except BlockingIOError:
            if time.time() > end:
                os.close(fd)
                return None
            time.sleep(0.5)


def cron_read():
    r = subprocess.run([C["CRONTAB"], "-l"], capture_output=True, text=True, timeout=10)
    if r.returncode == 0:
        return r.stdout
    if "no crontab" in r.stderr.lower():
        return ""
    raise RuntimeError("crontab not readable")  # mai scrivere partendo da una lettura fallita


def cron_write(before, after):
    time.sleep(1.1)  # cron rilegge il crontab solo se cambia il secondo della modifica: due scritture nello stesso ne perdono una
    if cron_read() != before:
        raise RuntimeError("crontab changed meanwhile")
    tmp = os.path.join(C["STATE"], "crontab.new")
    with open(tmp, "w") as f:
        f.write(after)
    subprocess.run([C["CRONTAB"], tmp], check=True, capture_output=True, timeout=10)
    os.remove(tmp)
    if cron_read() != after:
        raise RuntimeError("crontab differs from what was written")


def cron_has(text=None):
    return LINE in (cron_read() if text is None else text).splitlines()


def cron_add():
    before = cron_read()
    if not cron_has(before):
        cron_write(before, before + ("\n" if before and not before.endswith("\n") else "") + LINE + "\n")


def cron_del():
    before = cron_read()
    if cron_has(before):
        cron_write(before, "".join(l + "\n" for l in before.splitlines() if l != LINE))  # solo la riga esatta


def bridge_runs(text):
    """Righe di cron attive che lanciano il bridge, come sono scritte."""
    return [l for l in text.splitlines() if C["BRIDGE"] in l.replace("$HOME", C["HOME"]) and not l.lstrip().startswith("#")]


def bridge_lock_matches(text):
    """Ogni riga di cron attiva che lancia il bridge deve usare flock sullo stesso lock: altrimenti tenerlo non lo ferma."""
    if SKIP_BRIDGE:
        return True
    runs = bridge_runs(text)
    if not runs and REPLACE and os.path.exists(INST):  # tolte a deploy concluso: il rollback le rimette
        runs = json.load(open(INST)).get("bridge_cron", [])
    return bool(runs) and all("flock" in l and C["BRIDGE_LOCK"] in l.replace("$HOME", C["HOME"]).split() for l in runs)


def drop_bridge_cron():
    """Toglie solo le righe del bridge, con copia del crontab in superbot-migrations. "" se fatto, altrimenti il motivo."""
    try:
        before = cron_read()
        if not bridge_runs(before):
            return ""
        d = os.path.join(C["HOME"], ".local/state/superbot-migrations")
        os.makedirs(d, mode=0o700, exist_ok=True)
        out = os.path.join(d, f"crontab-{time.strftime('%Y%m%d-%H%M%S')}-{C['TAG']}.txt")
        with open(out + ".tmp", "w") as f:
            f.write(before)
            f.flush()
            os.fsync(f.fileno())
        os.replace(out + ".tmp", out)
        runs = set(bridge_runs(before))
        cron_write(before, "".join(l + "\n" for l in before.splitlines() if l not in runs))
        log(f"bridge cron line removed; copy of the crontab in {out}")
        return ""
    except (OSError, RuntimeError, subprocess.SubprocessError) as e:
        log(f"bridge cron line NOT removed: {type(e).__name__}: {e}")
        return f"{type(e).__name__}: {e}"


def restore_bridge_cron(s):
    """Rimette le righe del bridge tolte dal deploy (rollback dopo un deploy concluso)."""
    before = cron_read()
    missing = [l for l in s.get("bridge_cron", []) if l not in before.splitlines()]
    if missing:
        cron_write(before, before + ("\n" if before and not before.endswith("\n") else "") + "".join(l + "\n" for l in missing))
        log("bridge cron lines put back")


def finish(s, msg, ok=False):
    """Notifica, poi "done", poi toglie la riga di cron: un arresto in qualunque punto lascia uno stato che il giro dopo
    o un nuovo lancio completano. superbot-notify non ha deduplica: un arresto tra invio e salvataggio la ripete."""
    s.update(phase="finishing", message=msg)
    s.setdefault("failed", not ok)  # for the app: closed without installing; a repeat keeps the first answer
    save(s)
    if not s.get("notified"):
        r = subprocess.run([C["NOTIFY"], msg], capture_output=True, timeout=30)
        log(f"notice: {msg} ({'sent' if r.returncode == 0 else 'NOT sent, trying again'})")
        if r.returncode:
            return
    s.update(notified=True, phase="done")
    save(s)
    cron_del()


def on_disk(s):
    d = disk()
    for k in ("prev", "new"):
        if d == {x: s["inv"][x][k] for x in s["inv"]}:
            return "previous version" if k == "prev" else "new version"
    return "mixed"


# ——— Passi ———

def put(src, dst, want):
    """Copia src su dst passando da .new e mv (atomico), poi controlla l'hash."""
    tmp = dst + ".new"
    shutil.copyfile(src, tmp)
    os.chmod(tmp, 0o755)
    if sha(tmp) != want:
        raise RuntimeError(f"the copy of {os.path.basename(dst)} is not as expected")
    os.replace(tmp, dst)


def prepare(s):
    """Tutto ciò che è lento, prima del momento critico: backup, .prev, .new."""
    log("preparing: database backup, .prev and .new copies")
    size = lambda f: os.path.getsize(f) if os.path.exists(f) else 0
    need = size(C["DB"]) + size(C["DB"] + "-wal") + 3 * sum(size(os.path.join(C["NEW_DIR"], k)) for k in BINS) + (200 << 20)
    for d in (C["STATE"], C["BIN_DIR"]):  # dopo un'attesa lunga il disco può essersi riempito: mai finirlo sotto a botd
        if shutil.disk_usage(d).free < need:
            raise RuntimeError(f"not enough disk space in {d}: {need >> 20} MB needed")
    out = os.path.join(C["STATE"], f"app-{time.strftime('%Y%m%d-%H%M%S')}-pre-deploy.sqlite")
    src = sqlite3.connect(f"file:{C['DB']}?mode=ro", uri=True, timeout=5)
    old = os.umask(0o077)
    dst = sqlite3.connect(out)
    try:
        src.backup(dst)
        if dst.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise RuntimeError("the database backup is damaged")
    except BaseException:
        os.remove(out)  # niente copie a metà: a ogni ritentativo ne resterebbe una
        raise
    finally:
        dst.close(); src.close(); os.umask(old)
    for k in PARTS:  # .prev si cambia solo nello scambio: fino ad allora serve al rollback del deploy già installato
        shutil.copy2(path(k), path(k) + ".prev.staged")
        if sha(path(k) + ".prev.staged") != s["inv"][k]["prev"]:
            raise RuntimeError(f"the copy of {k} differs from the inventory")
    for k in BINS:
        shutil.copyfile(os.path.join(C["NEW_DIR"], k), path(k) + ".staged")
        os.chmod(path(k) + ".staged", 0o755)
        if sha(path(k) + ".staged") != s["inv"][k]["new"]:
            raise RuntimeError(f"the prepared {k} is not as expected")
    stale = s.get("backup")
    s.update(phase="prepared", backup=os.path.basename(out), prepared_at=time.time())
    save(s)
    if stale and stale != s["backup"]:
        drop(os.path.join(C["STATE"], stale))  # copia più vecchia di questo stesso deploy, mai installato


def prune():
    """Tiene le ultime 5 copie del DB: ognuna contiene tutte le chat. Un errore qui non ferma un deploy riuscito."""
    try:
        for f in sorted(f for f in os.listdir(C["STATE"]) if re.fullmatch(r"app-\d{8}-\d{6}-pre-deploy\.sqlite", f))[:-5]:
            drop(os.path.join(C["STATE"], f))
    except OSError as e:
        log(f"old database copies not removed: {type(e).__name__}")


def drop(p):
    if os.path.lexists(p):
        os.remove(p)


def set_bins(s, which):
    """botd e botctl della versione which ("prev" dai .prev, "new" dagli artefatti), con hash controllato."""
    for k in BINS:
        if sha(path(k)) != s["inv"][k][which]:
            put(path(k) + ".prev" if which == "prev" else os.path.join(C["NEW_DIR"], k), path(k), s["inv"][k][which])


def revert(s):
    set_bins(s, "prev")
    for k in PARTS:  # tornano i .prev del deploy già installato
        if os.path.exists(path(k) + ".prev.old"):
            os.replace(path(k) + ".prev.old", path(k) + ".prev")
    s["phase"] = "wait"
    save(s)
    log("old files put back, starting again from the preparation")


def swap_and_kill(s):
    """Il momento critico. Il segnale parte solo verso il processo controllato (pidfd), solo se è il MainPID del servizio,
    nel suo cgroup, con l'eseguibile vecchio, e solo se nessuno lavora: controllato prima e subito prima del segnale.
    False se non è il momento (si riprova al giro dopo); allora i binari restano o tornano quelli vecchi."""
    pid = main_pid()
    if not pid:
        return False
    fd = os.pidfd_open(pid)
    try:
        r = ident(pid, s)
        if not r or r[1] != "prev":
            return False
        p = r[0]
        if not ready(pid, p):
            return False
        for k in PARTS:  # resto di un vecchio deploy fallito: un'interruzione non deve ripescarlo
            drop(path(k) + ".prev.old")
        s["phase"] = "swapping"
        save(s)
        for k in PARTS:  # tutti i .prev prima di ogni binario: se un binario è nuovo, il suo .prev c'è
            if os.path.exists(path(k) + ".prev"):
                os.replace(path(k) + ".prev", path(k) + ".prev.old")
            os.replace(path(k) + ".prev.staged", path(k) + ".prev")
        for k in BINS:
            os.replace(path(k) + ".staged", path(k))  # atomico; .staged è già verificato
        # HOOK:after-swap
        s.update(phase="signaled", old_pid=pid, old_start=p["start"], killed_at=time.time())
        save(s)
        if not ready(pid, p):  # qualcuno è partito proprio ora: si torna indietro
            revert(s)
            return False
        signal.pidfd_send_signal(fd, signal.SIGKILL)
        log(f"SIGKILL to MainPID {pid} (through pidfd)")
        return True
    finally:
        os.close(fd)


def wait_new(s, exe, new):
    """Verifica, sempre almeno una volta anche se il tempo è già passato. True, False (scaduto) o None (riprova)."""
    while True:
        pid = main_pid()
        p = proc(pid) if pid else None
        if p and (pid != s.get("old_pid") or p["start"] != s.get("old_start")):
            err = check(pid, exe, s, new)
            if not err:
                log(f"checks passed (PID {pid})")
                return True
            s["last_error"] = err
        else:
            s["last_error"] = "waiting for the restart"
        if time.time() - s["killed_at"] > C["VERIFY_SEC"]:
            log(f"checks timed out: {s['last_error']}")
            return False
        time.sleep(2)


def to_rollback(s, why):
    s.update(phase="rb", why=why, rb_since=time.time())
    save(s)
    return rollback_step(s)


def rb_swap(s):
    """Torna a botd/botctl precedenti solo se il server nuovo è fermo, o inattivo dimostrato (poi SIGKILL via pidfd).
    Finché non si può, i file restano quelli nuovi: file e processo coerenti. True se la fase è passata a rb-signaled."""
    for k in BINS:  # copie pronte prima del momento critico
        put(path(k) + ".prev", path(k) + ".rbstaged", s["inv"][k]["prev"])
    deadline = time.time() + 30
    while True:
        pid = main_pid()
        if not pid:  # nessun processo (il nuovo va in crash, o l'unità è ferma): non c'è lavoro che possa partire ora
            if queued():
                finish(s, f"SuperBot: {s['why']}. ROLLBACK BLOCKED: {queued()} queued tasks that the previous version "
                          "would run in the conversation, and the new server does not answer to cancel them. Needs you (deploy/update/README.md, 'Queue').")
                return False
            s["phase"] = "rb-swapping"
            save(s)
            for k in BINS:
                os.replace(path(k) + ".rbstaged", path(k))
            s.update(phase="rb-signaled", old_pid=0, old_start=None, killed_at=time.time())
            save(s)
            log("no process: previous files put back, systemd will start the previous version")
            return True
        r = ident(pid, s)  # Stop se l'eseguibile è estraneo
        if r and r[1] == "prev":  # systemd ha già rialzato la versione precedente
            set_bins(s, "prev")
            s.update(phase="rb-signaled", old_pid=0, old_start=None, killed_at=time.time())
            save(s)
            return True
        st = state() if r else {"idle": None, "why": "MainPID cannot be verified"}
        if st["idle"] is None:
            if time.time() > deadline:
                finish(s, f"SuperBot: {s['why']}. ROLLBACK BLOCKED: the new version does not answer ({st['why']}). It is not stopped and no file "
                          "changes without proof that it is idle. Needs you (deploy/update/README.md, 'Service stuck').")
                return False
            time.sleep(2)
            continue
        if has_tasks():  # il server nuovo risponde: annulla la coda via API, poi si ricontrolla nel DB
            for (i,) in q("SELECT id FROM tasks WHERE status = 'queued'"):
                http(f"/api/tasks/{i}/cancel", method="POST")
        p = r[0]
        if st["idle"] is False or queued():
            s["last_error"] = st["why"]
            save(s)
            log(f"rollback: waiting, {st['why']}, {queued()} queued")
            return False
        fd = os.pidfd_open(pid)
        try:
            if ident(pid, s) != (p, "new") or not ready(pid, p):
                return False
            s["phase"] = "rb-swapping"
            save(s)
            for k in BINS:
                os.replace(path(k) + ".rbstaged", path(k))
            # HOOK:rb-after-swap
            s.update(phase="rb-signaled", old_pid=pid, old_start=p["start"], killed_at=time.time())
            save(s)
            if not ready(pid, p):
                set_bins(s, "new")
                s["phase"] = "rb"
                save(s)
                log("work started during the swap: new files put back, trying again")
                return False
            signal.pidfd_send_signal(fd, signal.SIGKILL)
            log(f"SIGKILL to MainPID {pid} (through pidfd)")
            return True
        finally:
            os.close(fd)


def put_bridge(s, which):
    if REPLACE and which == "prev":
        restore_bridge_cron(s)
    if SKIP_BRIDGE or REPLACE:
        return
    src = C["BRIDGE"] + ".prev" if which == "prev" else os.path.join(C["NEW_DIR"], "superbot-telegram")
    if sha(C["BRIDGE"]) != s["inv"]["bridge"][which]:
        put(src, C["BRIDGE"], s["inv"]["bridge"][which])


def rollback_step(s):
    """Ritorno alla versione precedente. Il bridge torna indietro solo a server precedente verificato."""
    why = s["why"]
    if s["phase"] == "rb-swapping":  # interrotto nel passaggio, prima del segnale: si riconcilia col processo
        pid = main_pid()
        r = ident(pid, s) if pid else None
        if r and r[1] == "prev":
            s.update(phase="rb-signaled", old_pid=0, old_start=None, killed_at=time.time())
        else:
            set_bins(s, "new")
            s["phase"] = "rb"
        save(s)
    if s["phase"] == "rb":
        if time.time() - s["rb_since"] > 60 * C["WAIT_MAX_MIN"]:
            return finish(s, f"SuperBot: {why}. Rollback not done in {C['WAIT_MAX_MIN']} minutes ({s.get('last_error', '')}): "
                             f"the new version stays, files on disk: {on_disk(s)}.")
        for k in PARTS:
            if sha(path(k) + ".prev") != s["inv"][k]["prev"]:
                return finish(s, f"SuperBot: {why}. ROLLBACK BLOCKED: the safety copy of {k} is missing or does not match.")
        if not bridge_lock_matches(cron_read()):
            return finish(s, f"SuperBot: {why}. ROLLBACK BLOCKED: the bridge cron line no longer uses its lock.")
        if not rb_swap(s):
            return
    if s["phase"] == "rb-signaled":
        pid = main_pid()
        p = proc(pid) if pid else None
        if s["old_pid"] and p and pid == s["old_pid"] and p["start"] == s["old_start"] and time.time() - s["killed_at"] > 15:
            set_bins(s, "new")  # interrotto tra il salvataggio e il segnale: il processo nuovo non è mai stato fermato
            s["phase"] = "rb"
            save(s)
            return log("signal never sent: new files put back, trying again")
        if not wait_new(s, s["inv"]["botd"]["prev"], False):
            put_bridge(s, "prev")  # su disco tutta la versione precedente: quella che un riavvio a mano avvierà
            return finish(s, f"SuperBot: {why}. ROLLBACK FAILED ({s.get('last_error', '')}). The previous version is on disk. "
                             "Run: sudo systemctl restart superbot.service" + DUP)
        s["phase"] = "rb-bridge"
        save(s)
    if s["phase"] == "rb-bridge":
        put_bridge(s, "prev")
        pid = main_pid()
        r = ident(pid, s) if pid else None
        err = "MainPID cannot be verified" if not r or r[1] != "prev" else check(pid, s["inv"]["botd"]["prev"], s, False)
        if err or disk() != {k: s["inv"][k]["prev"] for k in s["inv"]} or queued():
            return finish(s, f"SuperBot: {why}. ROLLBACK FAILED at the final check ({err or 'files or queue'}). Please check.")
        if os.path.exists(INST):
            os.remove(INST)
        s["rolled_back"] = True  # for the app: only here is the previous version known to run
        return finish(s, f"SuperBot: {why}. Rolled back: the previous version is running, files and queue checked." + DUP)


DUP = (" The Telegram bridge starts again from its cron line within a minute: the last batch of Telegram messages may arrive twice; "
       "the answers botd had not sent yet stay in the database (deploy/update/README.md, 'Back to the bridge')."
       if REPLACE else "")


def release_bridge():
    """Lascia BRIDGE_LOCK a botd nuovo, che lo prende appena parte (il bridge da cron solo al minuto dopo)."""
    global BL
    if BL is not None and BL >= 0:
        os.close(BL)
        BL = -1


PREPARED_MAX = 600  # secondi: oltre, backup e copie si rifanno prima di installare


def attend(s, why):
    """Ancora in attesa. Un deploy non scade: superato WAIT_MAX_MIN si avvisa una volta sola e si continua ad aspettare."""
    log(f"waiting: {why}")
    if s["phase"] not in ("wait", "prepared") or s.get("late_told") or time.time() - s["started"] <= 60 * C["WAIT_MAX_MIN"]:
        return
    s["late_told"] = True
    save(s)  # prima dell'invio: un arresto a metà perde l'avviso, non lo ripete
    try:
        sent = notify(f"SuperBot: the deploy of {s['commit']} has waited more than {C['WAIT_MAX_MIN']} minutes ({why}). It stays armed and installs "
                      "as soon as it can. This notice comes only once.")
    except (OSError, subprocess.SubprocessError) as e:  # esito incerto: l'avviso non deve fermare il deploy
        return log(f"waiting notice: {type(e).__name__}")
    if not sent:  # di sicuro non inviato: si riprova al giro dopo
        s["late_told"] = False
        save(s)


def withdraw():
    """Ritira un deploy armato che non ha ancora cambiato la versione installata (lo usa prepare.sh, che tiene già deploy.lock).
    Prima la riga di cron: se il crontab non si scrive, il deploy resta armato com'era."""
    s = load()
    if not s or s["phase"] not in ("wait", "prepared"):
        die("no waiting deploy to withdraw")
    if any(l.endswith(f"# {C['TAG']}") and l != LINE for l in cron_read().splitlines()):
        die(f"the crontab has a # {C['TAG']} line of another folder: deploy not withdrawn, check it by hand")
    cron_del()
    os.remove(RUN)
    for k in PARTS:
        drop(path(k) + ".staged")
        drop(path(k) + ".prev.staged")
    if s.get("backup"):
        drop(os.path.join(C["STATE"], s["backup"]))
    log(f"waiting deploy of {s['commit']} withdrawn: installed version and .prev copies unchanged, its prepared files and backup removed")


def deploy_step(s):
    ph = s["phase"]
    if ph == "swapping":  # interrotto nel passaggio, prima del segnale: si riconcilia col processo
        pid = main_pid()
        r = ident(pid, s) if pid else None
        if r and r[1] == "new":  # systemd è già ripartito sui file nuovi: si va alla verifica
            s.update(phase="signaled", old_pid=0, old_start=None, killed_at=time.time())
            save(s)
        elif not r and pid and os.path.exists(f"/proc/{pid}"):  # vivo ma non ancora identificabile: potrebbe essere già il nuovo
            s["swap_tries"] = s.get("swap_tries", 0) + 1
            save(s)
            log(f"deploy interrupted during the swap: MainPID {pid} cannot be verified, trying again next time ({s['swap_tries']})")
            if s["swap_tries"] >= BRIDGE_TRIES and not s.get("swap_told") and notify(
                    f"SuperBot: deploy paused halfway: the service's process cannot be verified. Files on disk: {on_disk(s)}. Trying again every minute; please check."):
                s["swap_told"] = True
                save(s)
            return
        else:
            revert(s)
    if s["phase"] in ("wait", "prepared"):
        st = state()
        if st["idle"] is not True:
            return attend(s, st["why"])
        if not st["primary"]:
            return attend(s, "there is not exactly one primary Bot")
        if not bridge_lock_matches(cron_read()):
            return finish(s, "SuperBot: deploy cancelled: the bridge cron line no longer uses its lock. Nothing changed.")
        if disk() != {k: s["inv"][k]["prev"] for k in s["inv"]}:
            return finish(s, "SuperBot: deploy cancelled: the installed files changed during the wait. No signal sent, files untouched. Please check.")
        s.update(bots=st["bots"], primary=st["primary"])  # Bot creati o tolti durante l'attesa: la verifica confronta con adesso
        if s["phase"] == "wait" or time.time() - s.get("prepared_at", 0) > PREPARED_MAX:
            prepare(s)
        # HOOK:before-swap
        if not swap_and_kill(s):
            return attend(s, "not the right moment, trying again next time")
        # HOOK:after-kill
    if s["phase"] == "signaled":
        if REPLACE:
            release_bridge()
        pid = main_pid()
        p = proc(pid) if pid else None
        if s["old_pid"] and p and pid == s["old_pid"] and p["start"] == s["old_start"] and time.time() - s["killed_at"] > 15:
            revert(s)  # interrotto tra il salvataggio e il segnale: il vecchio processo non è mai stato fermato
            return log("signal never sent: trying again next time")
        if not wait_new(s, s["inv"]["botd"]["new"], True):
            return to_rollback(s, f"the new version did not pass the checks ({s['last_error']})")
        s["phase"] = "bridge"
        save(s)
    if s["phase"] == "bridge":
        try:
            put_bridge(s, "new")
        except (OSError, RuntimeError) as e:
            log(f"bridge: {type(e).__name__}: {e}")
            return to_rollback(s, "the new bridge cannot be installed")
        # HOOK:after-bridge
        pid = main_pid()  # controllo finale, anche quando il passo riprende da qui
        r = ident(pid, s) if pid else None
        err = "MainPID cannot be verified" if not r or r[1] != "new" else check(pid, s["inv"]["botd"]["new"], s, True)
        if err or disk() != {k: s["inv"][k]["new"] for k in s["inv"]}:
            return to_rollback(s, f"final check failed ({err or 'installed files differ'})")
        tmp = INST + ".tmp"
        with open(tmp, "w") as f:
            json.dump({"inv": s["inv"], "commit": s["commit"], "bridge_cron": s.get("bridge_cron", [])}, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, INST)
        for k in PARTS:
            drop(path(k) + ".prev.old")
        prune()
        if REPLACE:  # solo a verifica riuscita; se fallisce il deploy resta valido: botd tiene il lock, il bridge non parte
            err = drop_bridge_cron()
            return finish(s, f"SuperBot updated to {s['commit']}: service up, {s['bots']} Bots, login ok, Telegram now in botd. Database backed up." +
                          (f" WARNING: bridge cron line not removed ({err}): remove it by hand (deploy/update/README.md)." if err else " Bridge cron line removed."), ok=True)
        return finish(s, f"SuperBot updated to {s['commit']}: service up, {s['bots']} Bots, login ok, " + ("Telegram bridge unchanged" if SKIP_BRIDGE else "new Telegram bridge") + ". Database backed up.", ok=True)
    if s["phase"].startswith("rb"):
        return rollback_step(s)


BRIDGE_TRIES = 5  # passi di fila senza il lock del bridge prima di avvisare


def holders(path):
    """PID che hanno aperto path (scansione di /proc/*/fd)."""
    st, out = os.stat(path), []
    for p in os.listdir("/proc"):
        if p.isdigit():
            try:
                for fd in os.listdir(f"/proc/{p}/fd"):
                    f = os.stat(f"/proc/{p}/fd/{fd}")
                    if (f.st_dev, f.st_ino) == (st.st_dev, st.st_ino):
                        out.append(int(p))
                        break
            except OSError:
                pass
    return out


def pinfo(pid):
    try:
        uid = int(next(l for l in open(f"/proc/{pid}/status") if l.startswith("Uid:")).split()[1])
        return {"exe": os.path.basename(os.readlink(f"/proc/{pid}/exe")), "argv": open(f"/proc/{pid}/cmdline", "rb").read().decode().split("\0")[:-1],
                "ppid": int(open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()[1]), "uid": uid}
    except (OSError, StopIteration, ValueError, IndexError):
        return None


def bridge_holder():
    """La coppia che tiene BRIDGE_LOCK, solo se è esattamente quella della riga di cron: un flock -n LOCK BRIDGE (padre)
    e un python3 BRIDGE suo figlio (PPID da /proc/<pid>/stat), stesso utente, nessun altro titolare.
    Restituisce ((pid, info) del bridge, (pid, info) del flock) o None: senza il flock padre nessun segnale."""
    hs = holders(C["BRIDGE_LOCK"])
    info = {h: pinfo(h) for h in hs}
    if len(hs) != 2 or None in info.values() or any(i["uid"] != os.getuid() for i in info.values()):
        return None
    py = [h for h, i in info.items() if i["exe"].startswith("python3") and i["argv"][1:] == [C["BRIDGE"]]]
    fl = [h for h, i in info.items() if i["exe"] == "flock" and i["argv"][1:] == ["-n", C["BRIDGE_LOCK"], C["BRIDGE"]]]
    if len(py) != 1 or len(fl) != 1 or info[py[0]]["ppid"] != fl[0]:
        return None
    return (py[0], info[py[0]]), (fl[0], info[fl[0]])


def bridge_busy():
    """Il bridge ha qualcosa in corso (in entrata verso botd o in uscita verso Telegram): lo dice il suo stato su disco.
    Ogni invio è preceduto da due salvataggi (prima l'elemento, poi sending/posting): con code vuote su disco, per
    perdere un messaggio il bridge dovrebbe completarli entrambi tra l'ultima lettura e il segnale."""
    try:
        st = json.load(open(C["BRIDGE_STATE"]))
    except FileNotFoundError:
        return False
    except (OSError, ValueError):
        return True
    if REPLACE and (st.get("ready") is not True or any(c.get("mine") for c in st.get("chats", {}).values())):
        return True  # botd prende il posto del bridge solo da uno stato pronto e senza risposte da seguire
    return bool(st.get("inbox") or st.get("outbox"))


def stop_bridge():
    """Prende BRIDGE_LOCK. Se lo tiene la coppia attesa e il bridge è inattivo, SIGTERM via pidfd e fino a 30 s di
    attesa. Mai segnali a titolari estranei, mai SIGKILL. Il lock poi resta preso per tutto il passo.
    Restituisce (fd, None), (None, motivo) se non si può, (None, None) se il bridge è al lavoro (si aspetta)."""
    if SKIP_BRIDGE:
        return -1, None  # bridge escluso: nessun lock, nessun segnale
    fd = lock(C["BRIDGE_LOCK"], 2)
    if fd is not None:
        return fd, None
    if REPLACE and holders(C["BRIDGE_LOCK"]) == [main_pid()]:
        return -1, None  # lo tiene botd nuovo: il bridge non può partire
    h = bridge_holder()
    if not h:
        return None, "the bridge's lock is held by another process (or without the flock of its cron line)"
    if bridge_busy():
        return None, None
    pid = h[0][0]
    try:
        pfd = os.pidfd_open(pid)
    except OSError:
        return lock(C["BRIDGE_LOCK"], 5), None  # già uscito
    try:
        if bridge_holder() != h:  # la coppia è cambiata dopo pidfd_open
            return None, "the holders of the bridge's lock changed"
        t0 = time.perf_counter()
        if bridge_busy():  # rilettura subito prima del segnale
            return None, None
        signal.pidfd_send_signal(pfd, signal.SIGTERM)
        log(f"Telegram bridge: SIGTERM to PID {pid} (through pidfd), {1000 * (time.perf_counter() - t0):.2f} ms after reading its state again")
    finally:
        os.close(pfd)
    fd = lock(C["BRIDGE_LOCK"], 30)
    return (fd, None) if fd is not None else (None, "the bridge did not stop within 30 s")


def notify(msg):
    r = subprocess.run([C["NOTIFY"], msg], capture_output=True, timeout=30)
    log(f"notice: {msg} ({'sent' if r.returncode == 0 else 'NOT sent'})")
    return r.returncode == 0


def step():
    s = load()
    if not s or s["phase"] == "done":
        return cron_del()
    if s["phase"] == "finishing":
        return finish(s, s["message"])
    if s["phase"] in ("wait", "prepared", "rb"):
        if s["phase"] == "rb" and time.time() - s["rb_since"] > 60 * C["WAIT_MAX_MIN"]:
            return deploy_step(s)  # scadenza del rollback prima di tutto: in questa fase chiude senza toccare nulla
        st = state()
        if st["idle"] is False:  # finché si aspetta, il bridge non si ferma
            if s["phase"] == "rb" and has_tasks():  # la coda si annulla anche mentre si aspetta
                for (i,) in q("SELECT id FROM tasks WHERE status = 'queued'"):
                    http(f"/api/tasks/{i}/cancel", method="POST")
            return attend(s, st["why"])
    global BL
    bl, err = stop_bridge()  # un solo fd per tutto il passo: il bridge resta fermo
    BL = bl
    if bl is None and err is None:
        return attend(s, "the Telegram bridge has messages in progress")
    if bl is None:
        s["bridge_tries"] = s.get("bridge_tries", 0) + 1
        save(s)
        log(f"{err}, trying again next time ({s['bridge_tries']})")
        if s["bridge_tries"] >= BRIDGE_TRIES:
            if s["phase"] in ("wait", "prepared", "rb") and on_disk(s) == ("previous version" if s["phase"] != "rb" else "new version"):
                what = "rollback" if s["phase"] == "rb" else "deploy"
                return finish(s, f"SuperBot: {what} cancelled: {err} ({BRIDGE_TRIES} tries). No other signal sent; nothing changed. Please check.")
            if not s.get("bridge_told") and notify(f"SuperBot: deploy paused halfway (phase {s['phase']}): {err}. Trying again every minute; please check."):
                s["bridge_told"] = True
                save(s)
        return
    if s.get("bridge_tries"):
        s["bridge_tries"] = 0
        save(s)
    try:
        return deploy_step(s)
    except Stop as e:
        what = "rollback" if s["phase"].startswith("rb") else "deploy"
        return finish(s, f"SuperBot: {what} stopped: {e}. No signal sent; files on disk: {on_disk(s)}. Please check (deploy/update/README.md).")


def arm(kind, dry):
    if not SAFE.match(HERE):  # HERE va nella riga di cron senza virgolette
        die(f"the folder of deploy.sh must be a simple absolute path: {HERE}")
    if not dry:
        os.makedirs(C["STATE"], mode=0o700, exist_ok=True)
        if lock(os.path.join(C["STATE"], "deploy.lock"), 30) is None:
            die("another deploy step is running")
    old = load()
    if old and old["phase"] != "done":  # prima il lavoro pendente, poi un lavoro nuovo
        if dry:
            return log(f"a job is pending (phase {old['phase']}): this would resume it, not arm another one")
        if not cron_has():
            cron_add()
            return log(f"interrupted job found (phase {old['phase']}): armed again, it goes on from where it was. Run this again when it is done.")
        return log(f"a job is already armed (phase {old['phase']})")
    if old and not dry and cron_has():
        cron_del()  # "done" con la riga rimasta (arresto dopo il salvataggio)
    new, commit = manifest()
    d = disk()
    if None in d.values():
        die("one of the installed files is missing")
    pid = main_pid()
    p = proc(pid) if pid else None
    if not p or not p["exe"]:
        die("the service has no readable MainPID")
    if p["cgroup"] != systemctl("ControlGroup"):
        die("MainPID is not in the service's cgroup")
    if not bridge_lock_matches(cron_read()):
        die("a bridge cron line does not use BRIDGE_LOCK: holding it would not stop the bridge")
    if REPLACE:  # solo presenza, mai i valori
        tg = password("TELEGRAM_ENV_FILE")
        if not password() or not tg or not SAFE.match(tg) or not os.path.isfile(tg) or not all(password(k, tg) for k in ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID")):
            die("Telegram in botd needs AUTH_PASSWORD and TELEGRAM_ENV_FILE in .env, and a token file with TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID")
        log(f"Telegram: .env has AUTH_PASSWORD and TELEGRAM_ENV_FILE, the token file exists with both keys; bridge {'at work, the deploy will wait' if bridge_busy() else 'with empty queues'}")
    st = state()
    if st["bots"] is None or not st["primary"]:
        die(f"the service cannot be verified ({st['why']}) or there is not exactly one primary Bot")
    log(f"service: MainPID {pid}, running {p['exe'][:12]}, {st['bots']} Bots, {st['why']}")
    if kind == "deploy":
        inv = {k: {"prev": d[k], "new": new[k]} for k in d}
        if d == new and p["exe"] == new["botd"]:
            return log("already installed and running: nothing to do")
        # un file uguale al nuovo conta come "non cambia" (es. botctl identico tra le versioni); botd cambia sempre
        # e si scambia per primo, quindi botd già nuovo con altri file vecchi è stato misto.
        # shortcut: altro file già nuovo con botd vecchio non si distingue da "identico" senza gli hash della versione precedente
        if d["botd"] != p["exe"] or d["botd"] == new["botd"]:
            die("mixed state (new and old files, or the binary on disk is not the one running): please check, not armed")
        extra = {"phase": "wait", "bridge_cron": bridge_runs(cron_read()) if REPLACE else []}
    else:
        try:
            inst = json.load(open(INST))
        except FileNotFoundError:
            die("no finished deploy to go back from")
        inv, commit = inst["inv"], inst["commit"]
        if d != {k: inv[k]["new"] for k in inv} or p["exe"] != inv["botd"]["new"]:
            die("files or process are not those of the finished deploy: please check, not armed")
        for k in inv:
            if sha(path(k) + ".prev") != inv[k]["prev"]:
                die(f"{k}.prev is missing or does not match the inventory: cannot roll back from here")
        extra = {"phase": "rb", "why": "rollback asked by hand", "rb_since": time.time(), "bridge_cron": inst.get("bridge_cron", [])}
    if dry:
        log("DRY-RUN, nothing was changed. It would:")
        log(f"  crontab: + {LINE}")
        log(f"  every minute, until no Bot works ({'no deadline, a notice after' if kind == 'deploy' else 'at most'} {C['WAIT_MAX_MIN']} min): " +
            ("database backup, .prev, .staged; then check MainPID/executable/cgroup/idleness, mv and SIGKILL through pidfd"
             if kind == "deploy" else "cancel the queue; once the new server is idle put back the previous botd/botctl and SIGKILL through pidfd; the bridge after the checks"))
        log(f"  check within {C['VERIFY_SEC']} s; result through {os.path.basename(C['NOTIFY'])}")
        if REPLACE and kind == "deploy":
            log(f"  bridge: SIGTERM only with empty queues; also check that botd holds its lock; then remove {len(bridge_runs(cron_read()))} bridge line(s) from the crontab (not printed)")
        return
    s = {"kind": kind, "started": time.time(), "bots": st["bots"], "primary": st["primary"], "inv": inv, "commit": commit, **extra}
    save(s)
    cron_add()
    log(f"armed ({kind}): cron runs it within a minute, outside the service. Log: {LOG}")


if __name__ == "__main__":
    a = sys.argv[1:]
    if set(a) - {"--dry-run", "--cron", "--rollback"} or ("--cron" in a and len(a) > 1):
        die("usage: deploy.sh [--dry-run] | --cron ; rollback.sh [--dry-run]", 2)
    if "--cron" in a:
        os.makedirs(C["STATE"], mode=0o700, exist_ok=True)
        if lock(os.path.join(C["STATE"], "deploy.lock"), 0) is not None:
            try:
                step()
                s = load()
                if s and s.get("errors"):
                    s["errors"] = 0
                    save(s)
            except Exception as e:  # mai un ritentativo infinito e muto: dopo 5 errori di fila si notifica e ci si ferma
                log(f"error: {type(e).__name__}: {e}")
                s = load()
                if s and s["phase"] not in ("done", "finishing"):
                    s["errors"] = s.get("errors", 0) + 1
                    save(s)
                    if s["errors"] >= 5:
                        finish(s, f"SuperBot: deploy stopped by a repeated error ({type(e).__name__}: {e}); files on disk: {on_disk(s)}. Please check.")
                sys.exit(1)
    else:
        arm("rollback" if "--rollback" in a else "deploy", "--dry-run" in a)
