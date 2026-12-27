//! The user's projects (ADR 0023). A thread is in one project or in none, and `thread_project` is the only place that
//! says so: tasks, runs, cards and costs follow their thread. No row: never decided. A NULL project: the user chose none.

use crate::db::{now, token_hash, Db};
use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior::Immediate};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

const NAME: usize = 60;
pub const NOTES: usize = 8000;
const BOTS: usize = 100;
const FILES: usize = 65536; // bytes, as JSON
const STEPS: usize = 16;
const STEP: usize = 8000;

/// New tables only: a version before them ignores them. No foreign keys: a deleted Bot takes no project with it.
pub const TABLES: &str = "
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL, folder TEXT, notes TEXT NOT NULL DEFAULT '',
      bots TEXT NOT NULL DEFAULT '[]', files TEXT NOT NULL DEFAULT '[]', plan TEXT,
      archived_at INTEGER, revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS projects_name ON projects(name_key) WHERE archived_at IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS projects_folder ON projects(folder) WHERE archived_at IS NULL AND folder IS NOT NULL;
    CREATE TABLE IF NOT EXISTS thread_project (thread_id INTEGER PRIMARY KEY, project_id TEXT, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS thread_project_project ON thread_project(project_id);
    CREATE TABLE IF NOT EXISTS project_imports (hash TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL);";

/// Row `u` of `usage` is a run of message `m`, as SQL. The oldest rows have only the task's id. Same rule as `OF_USAGE`, from the other side.
pub const USAGE_OF_M: &str = "(u.msg_id = m.id OR (u.msg_id IS NULL AND u.task_id = m.id))";

/// The project of the run in row `u` of `usage`, as SQL: that of its message's thread.
pub const OF_USAGE: &str = "(SELECT tp.project_id FROM messages pm JOIN thread_project tp ON tp.thread_id = pm.thread_id WHERE pm.id = coalesce(u.msg_id, u.task_id))";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FileLink {
    bot: String,
    area: String,
    path: String,
}

/// A step of the workflow, as the page draws it: `bot` "" is any, `after` -1 none.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Step {
    instruction: String,
    bot: String,
    after: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub folder: Option<String>,
    pub notes: String,
    pub bots: Vec<String>,
    files: Vec<FileLink>,
    plan: Option<Vec<Step>>,
    pub archived_at: Option<i64>,
    revision: i64,
    created_at: i64,
    updated_at: i64,
}

/// Changes to a project, over the `revision` the page has. What isn't there stays; a null folder or plan is removed.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    revision: i64,
    name: Option<String>,
    #[serde(default, deserialize_with = "given")]
    pub folder: Option<Option<String>>,
    notes: Option<String>,
    bots: Option<Vec<String>>,
    files: Option<Vec<FileLink>>,
    #[serde(default, deserialize_with = "given")]
    plan: Option<Option<Vec<Step>>>,
    archived: Option<bool>,
}

/// Tells a null from a missing field.
fn given<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Debug)]
pub enum Fail {
    Bad(&'static str),
    /// Its name or folder is another active project's, or a thread has an approval of its own.
    Taken(String),
    /// Someone changed it first: the project as it is now.
    Stale(Value),
    Missing,
    Db(rusqlite::Error),
}

impl From<rusqlite::Error> for Fail {
    fn from(e: rusqlite::Error) -> Fail {
        Fail::Db(e)
    }
}

fn project_row(r: &Row) -> rusqlite::Result<Project> {
    let list = |k: &str| r.get::<_, String>(k);
    Ok(Project {
        id: r.get("id")?,
        name: r.get("name")?,
        folder: r.get("folder")?,
        notes: r.get("notes")?,
        bots: serde_json::from_str(&list("bots")?).unwrap_or_default(),
        files: serde_json::from_str(&list("files")?).unwrap_or_default(),
        plan: r.get::<_, Option<String>>("plan")?.and_then(|p| serde_json::from_str(&p).ok()),
        archived_at: r.get("archived_at")?,
        revision: r.get("revision")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
    })
}

pub fn get(c: &Connection, id: &str) -> rusqlite::Result<Option<Project>> {
    c.query_row("SELECT * FROM projects WHERE id = ?", [id], project_row).optional()
}

/// Is it there and not archived? Then a new request can go in it.
pub fn active(c: &Connection, id: &str) -> rusqlite::Result<bool> {
    c.query_row("SELECT EXISTS (SELECT 1 FROM projects WHERE id = ? AND archived_at IS NULL)", [id], |r| r.get(0))
}

/// Projects as the page reads them, all or the one with this id. `requests`: the threads whose first message is still
/// there, what `Db::threads` lists.
fn views(c: &Connection, id: Option<&str>) -> rusqlite::Result<Vec<Value>> {
    let sql = format!("SELECT p.*,
        (SELECT count(*) FROM thread_project tp JOIN messages o ON o.id = tp.thread_id AND o.thread_id = o.id WHERE tp.project_id = p.id) AS requests,
        (SELECT max(m.created_at) FROM thread_project tp JOIN messages m ON m.thread_id = tp.thread_id WHERE tp.project_id = p.id) AS last_at,
        (SELECT sum(u.cost_run) FROM thread_project tp JOIN messages m ON m.thread_id = tp.thread_id JOIN usage u ON {USAGE_OF_M} WHERE tp.project_id = p.id) AS cost
        FROM projects p WHERE ?1 IS NULL OR p.id = ?1 ORDER BY coalesce(last_at, p.updated_at) DESC, p.id");
    let mut s = c.prepare(&sql)?;
    s.query_map([id], |r| {
        let mut v = json!(project_row(r)?);
        v["requests"] = json!(r.get::<_, i64>("requests")?);
        v["pushFree"] = json!(r.get::<_, bool>("push_free")?);
        v["lastAt"] = json!(r.get::<_, Option<i64>>("last_at")?);
        v["costUsd"] = json!(r.get::<_, Option<f64>>("cost")?);
        Ok(v)
    })?
    .collect()
}

fn view(c: &Connection, id: &str) -> Result<Value, Fail> {
    views(c, Some(id))?.pop().ok_or(Fail::Missing)
}

fn name_key(name: &str) -> String {
    name.trim().to_lowercase()
}

/// The active project, other than `me`, with this name (as `name_key`) or folder.
fn taken(c: &Connection, column: &str, value: &str, me: &str) -> rusqlite::Result<Option<Project>> {
    c.query_row(&format!("SELECT * FROM projects WHERE {column} = ? AND archived_at IS NULL AND id != ?"), [value, me], project_row).optional()
}

/// Adds or updates it. Only among the active ones a name or a folder is unique, so this also decides whether it can be restored.
fn save(c: &Connection, p: &Project) -> Result<(), Fail> {
    if p.archived_at.is_none() {
        if let Some(o) = taken(c, "name_key", &name_key(&p.name), &p.id)? {
            return Err(Fail::Taken(format!("There is already a project named \"{}\"", o.name)));
        }
        if let Some(folder) = &p.folder
            && let Some(o) = taken(c, "folder", folder, &p.id)?
        {
            return Err(Fail::Taken(format!("That folder is already of the project \"{}\"", o.name)));
        }
    }
    c.execute(
        "INSERT INTO projects (id, name, name_key, folder, notes, bots, files, plan, archived_at, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET name = excluded.name, name_key = excluded.name_key, folder = excluded.folder, notes = excluded.notes, bots = excluded.bots,
            files = excluded.files, plan = excluded.plan, archived_at = excluded.archived_at, revision = excluded.revision, updated_at = excluded.updated_at",
        params![p.id, p.name, name_key(&p.name), p.folder, p.notes, json!(p.bots).to_string(), json!(p.files).to_string(), p.plan.as_ref().map(|s| json!(s).to_string()),
            p.archived_at, p.revision, p.created_at, p.updated_at],
    )?;
    Ok(())
}

fn new(name: String) -> Project {
    let at = now();
    Project { id: crate::random_hex(16), name, folder: None, notes: String::new(), bots: vec![], files: vec![], plan: None, archived_at: None, revision: 1, created_at: at, updated_at: at }
}

fn valid_name(name: &str) -> Result<String, Fail> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > NAME || name.chars().any(char::is_control) {
        return Err(Fail::Bad("A project needs a name of 1 to 60 characters"));
    }
    Ok(name.into())
}

fn valid_bot(id: &str) -> bool {
    (1..=80).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn valid_file(f: &FileLink) -> bool {
    let part = |s: &str| !s.is_empty() && !s.starts_with('.') && !s.contains('\\') && !s.chars().any(char::is_control);
    valid_bot(&f.bot) && matches!(f.area.as_str(), "workspace" | "attachments") && f.path.split('/').all(part)
}

fn valid_plan(plan: &[Step]) -> bool {
    plan.len() <= STEPS
        && plan.iter().enumerate().all(|(i, s)| s.instruction.chars().count() <= STEP && (s.bot.is_empty() || valid_bot(&s.bot)) && (-1..i as i64).contains(&s.after))
}

/// Adds what isn't there yet, while `fits`. How many were left out.
fn unite<T: PartialEq>(into: &mut Vec<T>, from: Vec<T>, fits: impl Fn(&[T]) -> bool) -> usize {
    let mut out = 0;
    for x in from {
        if into.contains(&x) {
            continue;
        }
        into.push(x);
        if !fits(into) {
            into.pop();
            out += 1;
        }
    }
    out
}

fn bots_fit(b: &[String]) -> bool {
    b.len() <= BOTS
}

fn files_fit(f: &[FileLink]) -> bool {
    json!(f).to_string().len() <= FILES
}

/// Where the tasks get their own folders, and the workspace around it: a project's folder takes only work of its own area,
/// so one that holds the workspace doesn't take everything done in there.
struct Areas {
    /// As given, and without links.
    tasks: [PathBuf; 2],
    workspace: PathBuf,
}

impl Areas {
    fn new(dirs: &Path) -> Areas {
        let real = |p: &Path| p.canonicalize().unwrap_or(p.into());
        let workspace = real(dirs.parent().unwrap_or(dirs));
        let tasks = dirs.canonicalize().unwrap_or(workspace.join(dirs.file_name().unwrap_or_default()));
        Areas { tasks: [dirs.into(), tasks], workspace }
    }

    /// Inside the tasks' folders: the rest of the path.
    fn in_tasks<'a>(&self, p: &'a Path) -> Option<&'a Path> {
        self.tasks.iter().find_map(|t| p.strip_prefix(t).ok())
    }

    fn of(&self, p: &Path) -> u8 {
        if self.in_tasks(p).is_some() { 2 } else { u8::from(p.starts_with(&self.workspace)) }
    }

    fn task(&self, p: &Path) -> Option<i64> {
        self.in_tasks(p)?.components().next()?.as_os_str().to_str()?.parse().ok()
    }

    /// The folder task `id` works for: its repository, or the folder it was given; a folder of another task stands for that
    /// one's repository. None for a folder made for the task itself, which says nothing.
    fn work(&self, c: &Connection, id: i64, repo: Option<&str>, dir: Option<&str>) -> rusqlite::Result<Option<PathBuf>> {
        let Some(mut path) = repo.or(dir).map(PathBuf::from) else { return Ok(None) };
        let mut below = i64::MAX; // only to an older task, so this ends whatever the data says
        while let Some(n) = self.task(&path).filter(|n| *n < below) {
            match c.query_row("SELECT repo FROM tasks WHERE id = ?", [n], |r| r.get::<_, Option<String>>(0)).optional()?.flatten() {
                Some(repo) => (path, below) = (repo.into(), n),
                None if n == id => return Ok(None),
                None => break,
            }
        }
        Ok(Some(path))
    }

    /// The project whose folder holds this one, the deepest.
    fn project<'a>(&self, folders: &'a [(String, PathBuf)], path: &Path) -> Option<&'a str> {
        let mine = folders.iter().filter(|(_, f)| path.starts_with(f) && self.of(f) == self.of(path));
        mine.max_by_key(|(_, f)| f.components().count()).map(|(id, _)| id.as_str())
    }

    /// The folder every task worked for with its thread, the oldest first.
    fn history(&self, c: &Connection) -> rusqlite::Result<Vec<(i64, PathBuf)>> {
        let sql = "SELECT t.id, t.repo, t.dir, coalesce(m.thread_id, (SELECT o.thread_id FROM messages o WHERE o.id = t.origin_id))
            FROM tasks t LEFT JOIN messages m ON m.id = t.id WHERE coalesce(t.repo, t.dir) IS NOT NULL ORDER BY t.id";
        type Work = (i64, Option<String>, Option<String>, Option<i64>);
        let rows: Vec<Work> = c.prepare(sql)?.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<rusqlite::Result<_>>()?;
        let mut out = Vec::new();
        for (id, repo, dir, thread) in rows {
            if let (Some(thread), Some(path)) = (thread, self.work(c, id, repo.as_deref(), dir.as_deref())?) {
                out.push((thread, path));
            }
        }
        Ok(out)
    }

    /// The past threads that project `id`'s folder would have taken: undecided ones whose first work in any project's folder was in its.
    fn earlier(&self, c: &Connection, id: &str) -> rusqlite::Result<Vec<i64>> {
        let folders = folders(c)?;
        let mut seen: HashSet<i64> = c.prepare("SELECT thread_id FROM thread_project")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        let mut out = Vec::new();
        for (thread, path) in self.history(c)? {
            if seen.contains(&thread) {
                continue;
            }
            if let Some(p) = self.project(&folders, &path) {
                seen.insert(thread);
                if p == id {
                    out.push(thread);
                }
            }
        }
        Ok(out)
    }
}

/// The active projects' folders.
fn folders(c: &Connection) -> rusqlite::Result<Vec<(String, PathBuf)>> {
    c.prepare_cached("SELECT id, folder FROM projects WHERE archived_at IS NULL AND folder IS NOT NULL")?
        .query_map([], |r| Ok((r.get(0)?, r.get::<_, String>(1)?.into())))?
        .collect()
}

/// Puts a thread in a project unless something was already decided about it. Did it?
pub fn join(c: &Connection, thread: i64, project: &str, at: i64) -> rusqlite::Result<bool> {
    Ok(c.execute("INSERT OR IGNORE INTO thread_project (thread_id, project_id, created_at) VALUES (?, ?, ?)", params![thread, project, at])? > 0)
}

/// A new task takes its thread into the project of the folder it works in, in the transaction that adds it.
pub fn join_by_folder(c: &Connection, thread: i64, task: i64, repo: Option<&str>, dir: Option<&str>, dirs: &Path, at: i64) -> rusqlite::Result<()> {
    if repo.or(dir).is_none() {
        return Ok(());
    }
    let (folders, areas) = (folders(c)?, Areas::new(dirs));
    if !folders.is_empty()
        && let Some(path) = areas.work(c, task, repo, dir)?
        && let Some(id) = areas.project(&folders, &path)
    {
        join(c, thread, id, at)?;
    }
    Ok(())
}

/// A project as browsers kept it before: never validated, so everything here is what could be read of it.
struct Old {
    name: String,
    /// As it was in the chat messages of the old project chat.
    raw_name: String,
    notes: String,
    bots: Vec<String>,
    files: Vec<FileLink>,
    tasks: Vec<i64>,
    plan: Option<Vec<Step>>,
    skipped: Skipped,
    hash: String,
}

#[derive(Default, Serialize)]
struct Skipped {
    files: usize,
    tasks: usize,
    steps: usize,
}

/// No plan, or the one empty step the page starts from. Bots and an order without words yet are a plan.
fn blank(plan: &Option<Vec<Step>>) -> bool {
    match plan.as_deref() {
        None | Some([]) => true,
        Some([s]) => s.instruction.trim().is_empty() && s.bot.is_empty(),
        _ => false,
    }
}

fn read_old(v: &Value) -> Old {
    let list = |k: &str| v[k].as_array().cloned().unwrap_or_default();
    let text = |k: &str| v[k].as_str().unwrap_or_default().to_string();
    let raw_name = text("name");
    let clean: String = raw_name.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let name: String = clean.trim().chars().take(NAME).collect();
    let name = if name.is_empty() { "Untitled".into() } else { name.trim_end().to_string() };
    let notes = Some(text("memory")).filter(|n| !n.trim().is_empty()).unwrap_or_default();

    let mut skipped = Skipped::default();
    let mut bots = Vec::new();
    unite(&mut bots, list("bots").iter().filter_map(Value::as_str).filter(|b| valid_bot(b)).map(String::from).collect(), bots_fit);
    let (all, mut files) = (list("files"), Vec::new());
    let good: Vec<FileLink> = all.iter().filter_map(|f| serde_json::from_value(f.clone()).ok()).filter(valid_file).collect();
    skipped.files = all.len() - good.len() + unite(&mut files, good, files_fit);
    let (all, mut tasks) = (list("tasks"), Vec::new());
    let good: Vec<i64> = all.iter().filter_map(Value::as_i64).filter(|t| *t > 0).collect();
    skipped.tasks = all.len() - good.len();
    unite(&mut tasks, good, |_| true);

    // A step without usable instructions goes, and what followed it starts by itself, as when the page removes one.
    let (mut plan, mut at) = (Vec::<Step>::new(), HashMap::new());
    for (i, s) in list("plan").iter().enumerate() {
        let Some(instruction) = s["instruction"].as_str().filter(|t| t.chars().count() <= STEP && plan.len() < STEPS) else {
            skipped.steps += 1;
            continue;
        };
        let after = s["after"].as_i64().and_then(|a| at.get(&a).copied()).unwrap_or(-1);
        at.insert(i as i64, plan.len() as i64);
        plan.push(Step { instruction: instruction.into(), bot: s["bot"].as_str().filter(|b| valid_bot(b)).unwrap_or_default().into(), after });
    }
    let plan = Some(plan).filter(|p| !blank(&Some(p.clone())));

    // Of what was received, not of what could be read. The order says something only in the plan.
    let set = |k: &str| {
        let mut l: Vec<String> = list(k).iter().map(Value::to_string).collect();
        l.sort();
        l.dedup();
        l
    };
    let raw_plan = if plan.is_none() && skipped.steps == 0 { &Value::Null } else { &v["plan"] };
    let hash = token_hash(&json!([raw_name.trim(), notes, set("bots"), set("files"), set("tasks"), raw_plan]).to_string());
    Old { name, raw_name, notes, bots, files, tasks, plan, skipped, hash }
}

/// Takes in a project a browser kept, once per content: `data` is its JSON as it came, kept whole. In one transaction.
fn import(c: &Connection, data: &str) -> Result<Value, Fail> {
    let v: Value = serde_json::from_str(data).ok().filter(Value::is_object).ok_or(Fail::Bad("Not a project"))?;
    let mut old = read_old(&v);
    let tx = Transaction::new_unchecked(c, Immediate)?;
    if let Some(id) = tx.query_row("SELECT project_id FROM project_imports WHERE hash = ?", [&old.hash], |r| r.get::<_, String>(0)).optional()? {
        return Ok(json!({ "outcome": "already", "project": view(&tx, &id)?, "skipped": Skipped::default() }));
    }
    let (outcome, project) = match taken(&tx, "name_key", &name_key(&old.name), "")? {
        None => ("created", Project { notes: old.notes, bots: old.bots, files: old.files, plan: old.plan, ..new(old.name) }),
        Some(was) => {
            let mut p = was.clone();
            // What came in before may have been changed here since: the same text again brings nothing new, and is no conflict.
            let before: Vec<Old> = tx
                .prepare("SELECT data FROM project_imports WHERE project_id = ?")?
                .query_map([&p.id], |r| r.get::<_, String>(0))?
                .map(|d| Ok(read_old(&serde_json::from_str(&d?).unwrap_or_default())))
                .collect::<rusqlite::Result<_>>()?;
            let known_notes = old.notes.is_empty() || before.iter().any(|b| b.notes == old.notes);
            let known_plan = old.plan.is_none() || before.iter().any(|b| b.plan == old.plan);
            let (no_notes, no_plan) = (p.notes.trim().is_empty(), blank(&p.plan));
            if (known_notes || no_notes || p.notes == old.notes) && (known_plan || no_plan || p.plan == old.plan) {
                if no_notes && !known_notes {
                    p.notes = old.notes;
                }
                if no_plan && !known_plan {
                    p.plan = old.plan;
                }
                unite(&mut p.bots, old.bots, bots_fit);
                old.skipped.files += unite(&mut p.files, old.files, files_fit);
                if p != was {
                    (p.revision, p.updated_at) = (p.revision + 1, now());
                }
                ("merged", p)
            } else {
                let mut n = 2;
                let name = loop {
                    let end = format!(" ({n})");
                    let head: String = old.name.chars().take(NAME - end.chars().count()).collect();
                    let name = format!("{}{end}", head.trim_end());
                    if taken(&tx, "name_key", &name_key(&name), "")?.is_none() {
                        break name;
                    }
                    n += 1;
                };
                ("separate", Project { notes: old.notes, bots: old.bots, files: old.files, plan: old.plan, ..new(name) })
            }
        }
    };
    save(&tx, &project)?;
    for id in old.tasks {
        let thread = "SELECT coalesce(m.thread_id, (SELECT o.thread_id FROM messages o WHERE o.id = t.origin_id)) FROM tasks t LEFT JOIN messages m ON m.id = t.id WHERE t.id = ?";
        match tx.query_row(thread, [id], |r| r.get::<_, Option<i64>>(0)).optional()?.flatten() {
            Some(thread) => _ = join(&tx, thread, &project.id, now())?,
            None => old.skipped.tasks += 1,
        }
    }
    // The old project chat was messages that began with the project's name.
    tx.execute(
        "INSERT OR IGNORE INTO thread_project (thread_id, project_id, created_at)
          SELECT id, ?1, ?2 FROM messages WHERE role = 'user' AND thread_id = id AND substr(text, 1, length(?3)) = ?3",
        params![project.id, now(), format!("[Project · {}]", old.raw_name)],
    )?;
    tx.execute("INSERT INTO project_imports (hash, project_id, data, created_at) VALUES (?, ?, ?, ?)", params![old.hash, project.id, data, now()])?;
    let out = json!({ "outcome": outcome, "project": view(&tx, &project.id)?, "skipped": old.skipped });
    tx.commit()?;
    Ok(out)
}

/// The copies saved by hand (ADR 0010) become projects, at every start: an older version may have written one since.
/// One that can't be read is told in the log and stays where it is; the start never fails for it.
pub fn import_copies(c: &Connection) -> rusqlite::Result<()> {
    let rows: Vec<(i64, rusqlite::Result<String>)> =
        c.prepare("SELECT rowid, project FROM shared_projects ORDER BY rowid")?.query_map([], |r| Ok((r.get(0)?, r.get(1))))?.collect::<rusqlite::Result<_>>()?;
    for (row, data) in rows {
        if let Err(e) = data.map_err(Fail::Db).and_then(|d| import(c, &d)) {
            eprintln!("projects: the saved copy in row {row} of shared_projects can't be read, left there: {e:?}");
        }
    }
    Ok(())
}

impl Db {
    /// Every project, archived ones too, and the project of each thread that is in one.
    // shortcut: about 15 bytes per thread at every read; when they are too many, only those since a time.
    pub fn projects(&self) -> rusqlite::Result<Value> {
        let c = self.c();
        let threads: HashMap<String, String> = c
            .prepare("SELECT thread_id, project_id FROM thread_project WHERE project_id IS NOT NULL")?
            .query_map([], |r| Ok((r.get::<_, i64>(0)?.to_string(), r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(json!({ "projects": views(&c, None)?, "threads": threads }))
    }

    pub fn project(&self, id: &str) -> rusqlite::Result<Option<Project>> {
        get(&self.c(), id)
    }

    pub fn create_project(&self, name: &str) -> Result<Value, Fail> {
        let p = new(valid_name(name)?);
        let c = self.c();
        save(&c, &p)?;
        view(&c, &p.id)
    }

    /// With a new folder, the answer has `earlier`: how many past threads `adopt` would add.
    pub fn edit_project(&self, id: &str, e: Edit, dirs: &Path) -> Result<Value, Fail> {
        let c = self.c();
        let tx = Transaction::new_unchecked(&c, Immediate)?;
        let mut p = get(&tx, id)?.ok_or(Fail::Missing)?;
        if p.revision != e.revision {
            return Err(Fail::Stale(view(&tx, id)?));
        }
        if let Some(name) = e.name {
            p.name = valid_name(&name)?;
        }
        if let Some(notes) = e.notes {
            if notes.chars().count() > NOTES {
                return Err(Fail::Bad("Notes can have 8000 characters at most"));
            }
            p.notes = notes;
        }
        if let Some(bots) = e.bots {
            p.bots.clear();
            if !bots.iter().all(|b| valid_bot(b)) || unite(&mut p.bots, bots, bots_fit) > 0 {
                return Err(Fail::Bad("Invalid Bots"));
            }
        }
        if let Some(files) = e.files {
            p.files.clear();
            if !files.iter().all(valid_file) || unite(&mut p.files, files, files_fit) > 0 {
                return Err(Fail::Bad("Invalid files, or more than 64 KB of them"));
            }
        }
        if let Some(plan) = e.plan {
            if !valid_plan(plan.as_deref().unwrap_or_default()) {
                return Err(Fail::Bad("A workflow has 16 steps at most, of 8000 characters, and each can only follow an earlier one"));
            }
            p.plan = plan.filter(|p| !p.is_empty());
        }
        if let Some(archived) = e.archived {
            p.archived_at = archived.then(|| p.archived_at.unwrap_or(now()));
        }
        let areas = Areas::new(dirs);
        let mut moved = false;
        if let Some(folder) = e.folder {
            let folder = folder.filter(|f| !f.trim().is_empty());
            // One that is gone may stay, not be chosen.
            let folder = if folder == p.folder { folder } else { folder.map(|f| valid_folder(&f, &areas)).transpose()? };
            moved = folder != p.folder;
            p.folder = folder;
        }
        (p.revision, p.updated_at) = (p.revision + 1, now());
        save(&tx, &p)?;
        if moved {
            tx.execute("UPDATE projects SET push_free = 0 WHERE id = ?", [id])?; // it was said of the other repository
        }
        let mut v = view(&tx, id)?;
        if moved {
            v["earlier"] = json!(areas.earlier(&tx, id)?.len());
        }
        tx.commit()?;
        Ok(v)
    }

    /// Adds the past threads of its folder to a project; the ids of those added. `revision`: the one the user confirmed,
    /// whose folder they saw.
    pub fn adopt(&self, id: &str, revision: i64, dirs: &Path) -> Result<Vec<i64>, Fail> {
        let c = self.c();
        let tx = Transaction::new_unchecked(&c, Immediate)?;
        let p = get(&tx, id)?.ok_or(Fail::Missing)?;
        if p.revision != revision {
            return Err(Fail::Stale(view(&tx, id)?));
        }
        if p.archived_at.is_some() || p.folder.is_none() {
            return Err(Fail::Bad("Only an active project with a folder can take past requests"));
        }
        let threads = Areas::new(dirs).earlier(&tx, id)?;
        for t in &threads {
            join(&tx, *t, id, now())?;
        }
        tx.commit()?;
        Ok(threads)
    }

    pub fn import_project(&self, data: &str) -> Result<Value, Fail> {
        import(&self.c(), data)
    }

    /// Decides a thread's project: `Some(None)` is no project, `None` forgets what was decided. Returns what it was, which
    /// undoes this; so an archived project is fine too.
    pub fn set_thread_project(&self, thread: i64, to: Option<Option<&str>>) -> Result<Option<Option<String>>, Fail> {
        let c = self.c();
        let tx = Transaction::new_unchecked(&c, Immediate)?;
        if !tx.query_row("SELECT EXISTS (SELECT 1 FROM messages WHERE thread_id = ?)", [thread], |r| r.get::<_, bool>(0))? {
            return Err(Fail::Missing);
        }
        if let Some(Some(id)) = to
            && get(&tx, id)?.is_none()
        {
            return Err(Fail::Bad("No such project"));
        }
        let was = tx.query_row("SELECT project_id FROM thread_project WHERE thread_id = ?", [thread], |r| r.get(0)).optional()?;
        match to {
            None => tx.execute("DELETE FROM thread_project WHERE thread_id = ?", [thread])?,
            Some(id) => tx.execute(
                "INSERT INTO thread_project (thread_id, project_id, created_at) VALUES (?, ?, ?) ON CONFLICT (thread_id) DO UPDATE SET project_id = excluded.project_id",
                params![thread, id, now()],
            )?,
        };
        tx.commit()?;
        Ok(was)
    }

    /// The project of a thread, archived or not.
    pub fn thread_project(&self, thread: i64) -> rusqlite::Result<Option<Project>> {
        self.c().query_row("SELECT p.* FROM thread_project tp JOIN projects p ON p.id = tp.project_id WHERE tp.thread_id = ?", [thread], project_row).optional()
    }

    /// Did this thread enter its project at `at` or later? Then the pages must hear.
    pub fn joined_since(&self, thread: i64, at: i64) -> bool {
        self.c().query_row("SELECT 1 FROM thread_project WHERE thread_id = ? AND created_at >= ? AND project_id IS NOT NULL", [thread, at], |_| Ok(())).is_ok()
    }

    /// The folders tasks worked in that still exist, with their number of threads, the most used first. Not the tasks' own.
    pub fn work_folders(&self, dirs: &Path) -> rusqlite::Result<Vec<Value>> {
        let areas = Areas::new(dirs);
        let mut threads: HashMap<PathBuf, HashSet<i64>> = HashMap::new();
        for (thread, path) in areas.history(&self.c())? {
            if areas.in_tasks(&path).is_none() {
                threads.entry(path).or_default().insert(thread);
            }
        }
        let mut list: Vec<_> = threads.into_iter().filter(|(p, _)| p.is_dir()).map(|(p, t)| (t.len(), p)).collect();
        list.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        Ok(list.into_iter().map(|(n, p)| json!({ "path": p, "threads": n })).collect())
    }
}

fn valid_folder(folder: &str, areas: &Areas) -> Result<String, Fail> {
    let path = Path::new(folder.trim());
    let real = path.canonicalize().ok().filter(|p| path.is_absolute() && p.is_dir()).ok_or(Fail::Bad("That folder doesn't exist on the server. Give its full path."))?;
    if real.parent().is_none() || areas.tasks.contains(&real) {
        return Err(Fail::Bad("That folder is too wide for a project"));
    }
    real.to_str().map(String::from).ok_or(Fail::Bad("That folder's name can't be used"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Options;
    use std::sync::Arc;

    /// A folder of its own with a database and a workspace.
    struct Lab {
        dir: PathBuf,
        db: Arc<Db>,
    }

    impl Lab {
        fn new(name: &str) -> Lab {
            let dir = std::env::temp_dir().join(format!("botd-projects-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(dir.join("ws/tasks")).unwrap();
            let dir = dir.canonicalize().unwrap();
            let db = Arc::new(Db::open(&dir.join("db")).unwrap());
            db.c().execute_batch("INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES ('a', 'Ann', '', '', 'claude', 1), ('b', 'Ben', '', '', 'claude', 1)").unwrap();
            Lab { dir, db }
        }

        fn folder(&self, path: &str) -> String {
            std::fs::create_dir_all(self.dir.join(path)).unwrap();
            self.dir.join(path).to_str().unwrap().into()
        }

        fn dirs(&self) -> PathBuf {
            self.dir.join("ws/tasks")
        }

        fn say(&self, text: &str) -> i64 {
            self.db.add_user_message("a", text, None, None, None).unwrap().0.id
        }

        /// A task of request `of` that works in this repository or folder.
        fn task(&self, of: i64, repo: Option<&str>, dir: Option<&str>) -> i64 {
            static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            let text = format!("work {}", N.fetch_add(1, std::sync::atomic::Ordering::SeqCst));
            let o = Options { repo: repo.map(Into::into), dir: dir.map(Into::into), ..Default::default() };
            self.db.add_task("b", "a", &text, Some(of), &self.dirs(), &o).unwrap().0.id
        }

        fn project(&self, name: &str, folder: Option<&str>) -> String {
            let p = self.db.create_project(name).unwrap();
            if let Some(f) = folder {
                self.edit(&p, json!({ "folder": f })).unwrap();
            }
            id(&p)
        }

        fn edit(&self, p: &Value, mut change: Value) -> Result<Value, Fail> {
            change["revision"] = p["revision"].clone();
            self.db.edit_project(&id(p), serde_json::from_value(change).unwrap(), &self.dirs())
        }

        /// The row of a thread: None is never decided.
        fn row(&self, thread: i64) -> Option<Option<String>> {
            self.db.c().query_row("SELECT project_id FROM thread_project WHERE thread_id = ?", [thread], |r| r.get(0)).optional().unwrap()
        }

        fn get(&self, id: &str) -> Value {
            view(&self.db.c(), id).unwrap()
        }

        fn import(&self, v: Value) -> (String, Value) {
            let r = self.db.import_project(&v.to_string()).unwrap();
            (r["outcome"].as_str().unwrap().into(), r["project"].clone())
        }

        fn count(&self) -> i64 {
            self.db.c().query_row("SELECT count(*) FROM projects", [], |r| r.get(0)).unwrap()
        }
    }

    impl Drop for Lab {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn id(p: &Value) -> String {
        p["id"].as_str().unwrap().into()
    }

    fn old(name: &str, notes: &str) -> Value {
        json!({ "name": name, "bots": ["a"], "files": [], "tasks": [], "memory": notes })
    }

    #[test]
    fn the_folder_of_the_first_work_decides_and_the_user_wins() {
        let l = Lab::new("folder");
        let (ab, abc, deep, other) = (l.folder("a/b"), l.folder("a/bc"), l.folder("a/b/deep/x"), l.folder("other"));
        let p = l.project("ab", Some(&ab));
        let d = l.project("deep", Some(&l.folder("a/b/deep")));

        let t = l.say("one");
        l.task(t, Some(&abc), None);
        assert_eq!(l.row(t), None, "/a/b doesn't take /a/bc");
        l.task(t, Some(&deep), None);
        assert_eq!(l.row(t), Some(Some(d.clone())), "the deepest");
        l.task(t, Some(&ab), None);
        assert_eq!(l.row(t), Some(Some(d.clone())), "the first one stays");

        let t = l.say("two");
        l.task(t, None, None);
        assert_eq!(l.row(t), None, "a folder made for the task says nothing");
        let first = l.task(t, Some(&other), None);
        assert_eq!(l.row(t), None);
        // tasks/<N> stands for the repository of task N, also through another task's.
        let t = l.say("three");
        l.db.c().execute("UPDATE tasks SET repo = ? WHERE id = ?", params![ab, first]).unwrap();
        let second = l.task(l.say("between"), Some(l.dirs().join(first.to_string()).to_str().unwrap()), None);
        l.db.c().execute("DELETE FROM thread_project WHERE project_id = ?", [&p]).unwrap();
        l.task(t, None, Some(l.dirs().join(second.to_string()).join("src").to_str().unwrap()));
        assert_eq!(l.row(t), Some(Some(p.clone())));

        // What the user chose stays, "No project" too.
        let t = l.say("four");
        assert_eq!(l.db.set_thread_project(t, Some(None)).unwrap(), None);
        l.task(t, Some(&ab), None);
        assert_eq!(l.row(t), Some(None));
        // Undo goes back to every state it was in.
        assert_eq!(l.db.set_thread_project(t, Some(Some(&d))).unwrap(), Some(None));
        assert_eq!(l.db.set_thread_project(t, None).unwrap(), Some(Some(d.clone())));
        assert_eq!((l.row(t), l.db.set_thread_project(t, None).unwrap()), (None, None));
        assert!(matches!(l.db.set_thread_project(999, None), Err(Fail::Missing)));
        assert!(matches!(l.db.set_thread_project(t, Some(Some("nope"))), Err(Fail::Bad(_))));

        // Archived: no new work from its folder, what it has stays.
        l.edit(&l.get(&d), json!({ "archived": true })).unwrap();
        let t = l.say("five");
        l.task(t, Some(&l.folder("a/b/deep")), None);
        assert_eq!(l.row(t), Some(Some(p)), "the next project up takes it");
        assert_eq!(l.get(&d)["requests"], 1);
    }

    #[test]
    fn a_folder_around_the_workspace_takes_only_its_own_work() {
        let l = Lab::new("areas");
        let all = l.project("all", Some(l.dir.to_str().unwrap()));
        let (ws, src) = (l.folder("ws/app"), l.folder("src"));
        let made = l.say("made");
        let n = l.task(made, None, None);
        let inside = l.folder(&format!("ws/tasks/{n}"));
        for (folder, takes) in [(&ws, false), (&inside, false), (&src, true)] {
            let t = l.say("x");
            l.task(t, None, Some(folder));
            assert_eq!(l.row(t).is_some(), takes, "{folder}");
        }
        let wide = l.project("workspace", Some(&l.folder("ws")));
        let t = l.say("x");
        l.task(t, None, Some(&ws));
        assert_eq!(l.row(t), Some(Some(wide)));

        // What can be chosen, as it really is.
        std::os::unix::fs::symlink(&src, l.dir.join("link")).unwrap();
        let p = l.db.create_project("links").unwrap();
        for bad in ["/", "src", "/nope/nope", l.dirs().to_str().unwrap(), l.dir.join("db").to_str().unwrap()] {
            assert!(matches!(l.edit(&p, json!({ "folder": bad })), Err(Fail::Bad(_))), "{bad}");
        }
        assert_eq!(l.edit(&p, json!({ "folder": l.dir.join("link") })).unwrap()["folder"], json!(src));
        let q = l.db.create_project("again").unwrap();
        assert!(matches!(l.edit(&q, json!({ "folder": src })), Err(Fail::Taken(e)) if e.contains("links")));
        assert_eq!(l.get(&all)["requests"], 1);
    }

    #[test]
    fn past_work_is_counted_then_added_by_the_same_rules() {
        let l = Lab::new("adopt");
        let (one, two) = (l.folder("one"), l.folder("two"));
        let threads: Vec<i64> = (0..5).map(|i| l.say(&format!("t{i}"))).collect();
        l.task(threads[0], Some(&one), None);
        l.task(threads[1], Some(&two), None);
        l.task(threads[1], Some(&one), None);
        l.task(threads[2], None, Some(&one));
        l.task(threads[2], None, Some(&one));
        l.task(threads[3], Some(&one), None);
        l.db.set_thread_project(threads[3], Some(None)).unwrap();
        l.project("two", Some(&two));
        let p = l.db.create_project("one").unwrap();
        let e = l.edit(&p, json!({ "folder": one })).unwrap();
        assert_eq!((&e["earlier"], &e["requests"]), (&json!(2), &json!(0)), "counted, not added");
        assert_eq!(l.edit(&e, json!({ "notes": "n" })).unwrap().get("earlier"), None);
        assert_eq!(l.db.adopt(&id(&p), 3, &l.dirs()).unwrap(), [threads[0], threads[2]]);
        assert_eq!(l.db.adopt(&id(&p), 3, &l.dirs()).unwrap(), [0i64; 0]);
        assert_eq!((l.row(threads[1]), l.row(threads[3]), l.row(threads[4])), (None, Some(None), None));
        // Another folder moves nothing that was assigned.
        l.edit(&l.get(&id(&p)), json!({ "folder": l.folder("three") })).unwrap();
        assert_eq!(l.get(&id(&p))["requests"], 2);
        assert_eq!(l.db.work_folders(&l.dirs()).unwrap(), [json!({ "path": one, "threads": 4 }), json!({ "path": two, "threads": 1 })]);
        std::fs::remove_dir_all(&two).unwrap();
        assert_eq!(l.db.work_folders(&l.dirs()).unwrap().len(), 1);
    }

    #[test]
    fn a_stale_edit_changes_nothing_and_names_are_unique_among_the_active() {
        let l = Lab::new("edit");
        let p = l.db.create_project("  Città ").unwrap();
        assert_eq!(p["name"], "Città");
        assert!(matches!(l.db.create_project("CITTÀ"), Err(Fail::Taken(_))));
        for bad in ["", "  ", "a\nb", &"x".repeat(61)] {
            assert!(matches!(l.db.create_project(bad), Err(Fail::Bad(_))), "{bad}");
        }
        let now = l.edit(&p, json!({ "notes": "mine" })).unwrap();
        match l.edit(&p, json!({ "notes": "theirs" })) {
            Err(Fail::Stale(v)) => assert_eq!(v, now),
            r => panic!("{r:?}"),
        }
        for bad in [json!({ "notes": "x".repeat(8001) }), json!({ "bots": ["../x"] }), json!({ "files": [{ "bot": "a", "area": "workspace", "path": "../x" }] }),
            json!({ "plan": [{ "instruction": "x", "bot": "", "after": 0 }] }), json!({ "plan": vec![json!({ "instruction": "x", "bot": "", "after": -1 }); 17] })] {
            assert!(matches!(l.edit(&now, bad.clone()), Err(Fail::Bad(_))), "{bad}");
        }
        assert_eq!(l.get(&id(&p)), now, "a refused edit changes nothing");
        assert!(serde_json::from_value::<Edit>(json!({ "revision": 1, "note": "typo" })).is_err());
        let plan = json!([{ "instruction": "x", "bot": "", "after": -1 }, { "instruction": "", "bot": "b", "after": 0 }]);
        let v = l.edit(&now, json!({ "plan": plan, "bots": ["a", "a", "b"] })).unwrap();
        assert_eq!((&v["plan"], &v["bots"], &v["notes"]), (&plan, &json!(["a", "b"]), &json!("mine")));
        assert_eq!(l.edit(&v, json!({ "plan": null })).unwrap()["plan"], Value::Null);

        // Archived, its name is free; then it can't come back until that one is renamed.
        l.edit(&l.get(&id(&p)), json!({ "archived": true })).unwrap();
        let q = l.db.create_project("città").unwrap();
        assert!(matches!(l.edit(&l.get(&id(&p)), json!({ "archived": false })), Err(Fail::Taken(_))));
        l.edit(&q, json!({ "name": "Other" })).unwrap();
        assert_eq!(l.edit(&l.get(&id(&p)), json!({ "archived": false })).unwrap()["archivedAt"], Value::Null);
    }

    #[test]
    fn a_message_sent_twice_makes_one_row_and_a_refused_one_none() {
        let l = Lab::new("send");
        let p = l.project("p", None);
        let send = |project: &str| l.db.add_user_message("a", "hi", Some("k"), None, Some(project));
        let (m, new) = send(&p).unwrap();
        assert!(new && l.row(m.id) == Some(Some(p.clone())));
        // Moved meanwhile: the repeat is still the same message, and moves nothing back.
        l.db.set_thread_project(m.id, Some(None)).unwrap();
        l.edit(&l.get(&p), json!({ "archived": true })).unwrap();
        assert_eq!((send(&p).unwrap().1, l.row(m.id)), (false, Some(None)));
        for bad in [p.as_str(), "nope"] {
            assert!(l.db.add_user_message("a", "other", Some("k2"), None, Some(bad)).is_err());
        }
        let left: (i64, i64) = l.db.c().query_row("SELECT (SELECT count(*) FROM messages), (SELECT count(*) FROM thread_project)", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(left, (1, 1));
        l.edit(&l.get(&p), json!({ "archived": false })).unwrap();
        assert!(l.db.add_user_message("a", "other", Some("k2"), None, Some(&p)).unwrap().1, "the id was not used up");
    }

    #[test]
    fn the_same_content_comes_in_once_whatever_happened_to_it_here() {
        let l = Lab::new("import");
        let thread = l.say("[Project · Shop]\nhello");
        let other = l.say("[Project · Shopping]\nhello");
        let work = l.task(l.say("linked"), None, None);
        let linked = l.db.task(work).unwrap().thread.unwrap();
        let mut v = old("Shop", "the notes");
        (v["tasks"], v["plan"]) = (json!([work, 999]), json!([{ "instruction": "go", "bot": "", "after": -1 }]));
        let raw = format!(" {v} ");
        let r = l.db.import_project(&raw).unwrap();
        let p = id(&r["project"]);
        assert_eq!((&r["outcome"], &r["skipped"]), (&json!("created"), &json!({ "files": 0, "tasks": 1, "steps": 0 })));
        assert_eq!((&r["project"]["notes"], &r["project"]["plan"], &r["project"]["requests"]), (&json!("the notes"), &v["plan"], &json!(2)));
        assert_eq!((l.row(thread), l.row(linked), l.row(other)), (Some(Some(p.clone())), Some(Some(p.clone())), None));
        assert_eq!(l.db.c().query_row("SELECT data FROM project_imports", [], |r| r.get::<_, String>(0)).unwrap(), raw, "kept as it came");

        // Renamed, edited, archived here: the browser sends it again at every start.
        let e = l.edit(&r["project"], json!({ "name": "Store", "notes": "better", "plan": null })).unwrap();
        assert_eq!(l.import(v.clone()), ("already".into(), e.clone()));
        let e = l.edit(&e, json!({ "archived": true })).unwrap();
        // The order of the lists is not content.
        v["tasks"] = json!([999, work]);
        assert_eq!(l.import(v), ("already".into(), e));
        assert_eq!(l.count(), 1);
    }

    #[test]
    fn two_devices_never_lose_a_text_nor_double_a_project() {
        let l = Lab::new("devices");
        let step = |t: &str| json!([{ "instruction": t, "bot": "", "after": -1 }]);
        let p = l.import(old("Shop", "same")).1;
        // The same notes, another Bot and a plan: one project.
        let mut v = old("SHOP ", "same");
        (v["bots"], v["plan"]) = (json!(["b"]), step("go"));
        let (outcome, q) = l.import(v.clone());
        assert_eq!((outcome.as_str(), &q["id"], &q["bots"], &q["plan"], &q["name"]), ("merged", &p["id"], &json!(["a", "b"]), &step("go"), &json!("Shop")));
        // Edited here, then a third device with the notes that came in before: no conflict, and the edit stays. Emptied too.
        for notes in ["edited", ""] {
            let e = l.edit(&l.get(&id(&p)), json!({ "notes": notes })).unwrap();
            let mut v = old("Shop", "same");
            v["tasks"] = json!([if notes.is_empty() { 1 } else { 2 }]);
            assert_eq!(l.import(v), ("merged".into(), e));
        }
        // Nothing written on that device.
        assert_eq!(l.import(json!({ "name": "Shop", "bots": [], "files": [], "tasks": [] })).0, "merged");
        // Emptied here, but these notes are new: they come in.
        assert_eq!(l.import(old("Shop", "new ones")).1["notes"], "new ones");
        // Other notes, or another plan: apart, and nothing here changes.
        let before = l.get(&id(&p));
        let (outcome, two) = l.import(old("Shop", "different"));
        assert_eq!((outcome.as_str(), &two["name"], &two["notes"]), ("separate", &json!("Shop (2)"), &json!("different")));
        v["plan"] = step("another");
        assert_eq!(l.import(v).1["name"], "SHOP (3)");
        assert_eq!((l.get(&id(&p)), l.count()), (before, 3));
        // A long name keeps its number within 60 characters.
        let long = "è".repeat(60);
        l.import(old(&long, "1"));
        let name = l.import(old(&long, "2")).1["name"].as_str().unwrap().to_string();
        assert!(name.chars().count() == 60 && name.ends_with("è (2)"), "{name}");
    }

    #[test]
    fn a_plan_without_words_yet_is_never_overwritten_nor_mistaken_for_another() {
        let l = Lab::new("draft");
        let step = |t: &str, bot: &str, after: i64| json!({ "instruction": t, "bot": bot, "after": after });
        let with = |name: &str, plan: Value| {
            let mut v = old(name, "");
            v["plan"] = plan;
            v
        };
        // Saved here: two steps, their Bots and their order, no instructions.
        let draft = json!([step("", "a", -1), step("", "b", 0)]);
        let p = l.edit(&l.db.create_project("Shop").unwrap(), json!({ "plan": draft })).unwrap();
        let (outcome, two) = l.import(with("Shop", json!([step("NEW", "", -1)])));
        assert_eq!((outcome.as_str(), &two["name"], &two["plan"][0]["instruction"]), ("separate", &json!("Shop (2)"), &json!("NEW")));
        assert_eq!(l.get(&id(&p)), p);

        // From two browsers: the Bots differ, or one step has one.
        let one = with("Blog", draft.clone());
        let (outcome, p) = l.import(one.clone());
        assert_eq!((outcome.as_str(), &p["plan"]), ("created", &draft));
        let (outcome, q) = l.import(with("Blog", json!([step("", "b", -1), step("", "a", 0)])));
        assert_eq!((outcome.as_str(), &q["plan"][0]["bot"]), ("separate", &json!("b")));
        assert_eq!(l.import(with("Blog", json!([step("", "b", -1)]))).0, "separate");
        assert_eq!(l.import(one), ("already".into(), p));

        // What the page shows before anything is written is no plan, there and here.
        let none = json!([step(" ", "", -1)]);
        assert_eq!(l.import(with("Empty", none.clone())).1["plan"], Value::Null);
        assert_eq!(l.import(old("Empty", "")).0, "already");
        l.edit(&l.db.create_project("Drawn").unwrap(), json!({ "plan": none })).unwrap();
        let (outcome, p) = l.import(with("Drawn", draft.clone()));
        assert_eq!((outcome.as_str(), &p["plan"]), ("merged", &draft));
    }

    #[test]
    fn a_cost_is_the_same_wherever_it_is_read() {
        let l = Lab::new("costs");
        let thread = l.say("work");
        let task = l.task(thread, None, None);
        let (p, q) = (l.project("p", None), l.project("q", None));
        // A row from before `msg_id`, one with both ids, one of the chat, one of nothing.
        l.db.c().execute_batch(&format!(
            "INSERT INTO usage (bot_id, task_id, msg_id, harness, input, output, cached, cost_run, ms, created_at) VALUES
              ('b', {task}, NULL, 'claude', 1, 1, 0, 1.5, 1, 1), ('b', {task}, {task}, 'claude', 1, 1, 0, 2.0, 1, 1), ('a', NULL, {thread}, 'claude', 1, 1, 0, 4.0, 1, 1), ('a', NULL, NULL, 'claude', 1, 1, 0, 8.0, 1, 1);"
        )).unwrap();
        for (to, other) in [(&p, &q), (&q, &p)] {
            l.db.set_thread_project(thread, Some(Some(to))).unwrap();
            for (id, cost) in [(to, Some(7.5)), (other, None)] {
                let usage: f64 = l.db.usage(0, None, Some(id)).iter().filter_map(|u| u["costUsd"].as_f64()).sum();
                let threads = l.db.threads(None, Some(id), 0, 0).unwrap();
                assert_eq!((l.get(id)["costUsd"].as_f64(), threads.first().and_then(|t| t["costUsd"].as_f64()), usage), (cost, cost, cost.unwrap_or(0.0)));
            }
        }
    }

    #[test]
    fn imports_at_the_same_time_make_one_project() {
        let l = Lab::new("race");
        // Other connections, as another process would: the database decides, not a lock in memory.
        let go = |notes: &'static str| {
            let path = l.dir.join("db");
            std::thread::spawn(move || {
                let c = Connection::open(path).unwrap();
                c.busy_timeout(std::time::Duration::from_secs(20)).unwrap();
                import(&c, &old("Shop", notes).to_string()).unwrap()["outcome"].as_str().unwrap().to_string()
            })
        };
        let all: Vec<_> = (0..8).map(|i| go(if i % 2 == 0 { "one" } else { "two" })).collect();
        let mut all: Vec<String> = all.into_iter().map(|t| t.join().unwrap()).collect();
        all.sort();
        assert_eq!(all, ["already", "already", "already", "already", "already", "already", "created", "separate"]);
        assert_eq!(l.count(), 2);
    }

    #[test]
    fn a_failed_import_leaves_nothing_and_can_be_sent_again() {
        let l = Lab::new("half");
        l.say("[Project · Shop]\nhello");
        l.db.c().execute_batch("CREATE TEMP TRIGGER stop BEFORE INSERT ON project_imports BEGIN SELECT raise(ABORT, 'stop'); END").unwrap();
        assert!(matches!(l.db.import_project(&old("Shop", "x").to_string()), Err(Fail::Db(_))));
        let rows: i64 = l.db.c().query_row("SELECT (SELECT count(*) FROM projects) + (SELECT count(*) FROM thread_project)", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 0);
        l.db.c().execute_batch("DROP TRIGGER stop").unwrap();
        assert_eq!(l.import(old("Shop", "x")).0, "created");
    }

    #[test]
    fn whatever_an_old_browser_kept_comes_in() {
        let l = Lab::new("garbage");
        for bad in ["", "[]", "null", "{", "\"x\""] {
            assert!(matches!(l.db.import_project(bad), Err(Fail::Bad(_))), "{bad}");
        }
        assert_eq!(l.import(json!({})).1["name"], "Untitled");
        let notes = "n".repeat(9000);
        let v = json!({
            "name": format!(" a\n{}", "x".repeat(100)), "memory": notes, "bots": ["a", "gone", "../etc", 5, "a"], "tasks": [-1, "7", 1.5, null, 12],
            "files": [{ "bot": "a", "area": "workspace", "path": "ok.md" }, { "bot": "a", "area": "etc", "path": "x" }, { "bot": "a", "area": "workspace", "path": "a//b" }, 3, null],
            "plan": [{ "instruction": "one", "bot": "a", "after": -1 }, { "instruction": "y".repeat(8001) }, { "instruction": "three", "bot": 4, "after": 0 }, { "instruction": "four", "after": 1 }, { "instruction": "five", "after": 9 }],
        });
        let r = l.db.import_project(&v.to_string()).unwrap();
        let p = &r["project"];
        assert_eq!((p["name"].as_str().unwrap().chars().count(), p["notes"].as_str().unwrap().len()), (60, 9000), "no text is cut");
        assert_eq!((&p["bots"], &p["files"]), (&json!(["a", "gone"]), &json!([v["files"][0]])));
        let steps: Vec<_> = p["plan"].as_array().unwrap().iter().map(|s| (s["instruction"].as_str().unwrap(), s["bot"].as_str().unwrap(), s["after"].as_i64().unwrap())).collect();
        assert_eq!(steps, [("one", "a", -1), ("three", "", 0), ("four", "", -1), ("five", "", -1)]);
        assert_eq!(r["skipped"], json!({ "files": 4, "tasks": 5, "steps": 1 }));
        assert!(l.edit(p, json!({ "bots": [] })).is_ok(), "the long notes don't stop another change");
    }

    fn dump(c: &Connection, sql: &str) -> Vec<String> {
        let mut s = c.prepare(sql).unwrap();
        let n = s.column_count();
        s.query_map([], |r| (0..n).map(|i| r.get::<_, rusqlite::types::Value>(i).map(|v| format!("{v:?}"))).collect::<rusqlite::Result<Vec<_>>>().map(|v| v.join("|"))).unwrap().map(Result::unwrap).collect()
    }

    /// Everything the version before had.
    fn before(c: &Connection) -> Vec<Vec<String>> {
        ["SELECT id, bot_id, role, text, status, thread_id FROM messages ORDER BY id", "SELECT id, bot_id, asker_id, origin_id, status, project, dir, repo FROM tasks ORDER BY id",
            "SELECT * FROM usage ORDER BY id", "SELECT rowid, * FROM shared_projects ORDER BY rowid"].map(|q| dump(c, q)).to_vec()
    }

    #[test]
    fn the_last_release_opens_twice_with_nothing_lost_whatever_is_in_it() {
        let l = Lab::new("release");
        let path = l.dir.join("release");
        let c = Connection::open(&path).unwrap();
        c.execute_batch(include_str!("../tests/release_schema.sql")).unwrap();
        c.execute_batch(
            r#"INSERT INTO bots (id, name, color, shape, harness, created_at) VALUES ('a', 'Ann', '', '', 'claude', 1);
            INSERT INTO messages (id, bot_id, role, text, status, created_at, thread_id) VALUES
              (1, 'a', 'user', '[Project · Shop]' || char(10) || 'hi', 'done', 1, 1), (2, 'a', 'user', 'hi', 'done', 1, 2), (3, 'a', 'peer', 'work', 'done', 1, 2),
              (4, 'a', 'bot', 'a thread that is gone', 'done', 1, 77);
            INSERT INTO tasks (id, bot_id, asker_id, origin_id, status, project, dir, repo, created_at) VALUES (3, 'a', 'a', 2, 'done', 'x', '/nope/3', '/nope', 1),
              (6, 'gone', 'a', 999, 'done', NULL, NULL, NULL, 1), (7, 'gone', 'a', NULL, 'odd', '', '', '', 1);
            INSERT INTO usage (bot_id, task_id, harness, input, output, cached, cost_usd, ms, created_at) VALUES ('a', 3, 'claude', 1, 1, 0, 1.5, 1, 1), ('gone', 999, 'claude', 1, 1, 0, NULL, 1, 1);
            INSERT INTO shared_projects (name, revision, updated, project) VALUES
              ('Shop', 'r', 1, '{"name":"Shop","bots":["a"],"files":[],"tasks":[3,999],"memory":"one"}'), ('shop', 'r', 1, '{"name":"shop","bots":[],"files":[],"tasks":[],"memory":"two"}'),
              ('bad', 'r', 1, '{not json'), (NULL, 'r', 1, '[]'), ('blob', 'r', 1, x'ff00'), ('last', 'r', 1, '{"name":"last"}');"#,
        )
        .unwrap();
        let was = before(&c);
        drop(c);
        let mut then = Vec::new();
        for i in 0..2 {
            let db = Db::open(&path).unwrap();
            let c = db.c();
            assert_eq!(before(&c), was, "open {i}");
            assert_eq!(dump(&c, "PRAGMA integrity_check"), [r#"Text("ok")"#]);
            let names: Vec<_> = views(&c, None).unwrap().iter().map(|p| (p["name"].as_str().unwrap().to_string(), p["requests"].as_i64().unwrap())).collect::<HashSet<_>>().into_iter().collect();
            assert_eq!(names.len(), 3, "{names:?}");
            assert!(names.contains(&("Shop".into(), 2)) && names.contains(&("shop (2)".into(), 0)) && names.contains(&("last".into(), 0)), "{names:?}");
            let now = [dump(&c, "SELECT * FROM projects ORDER BY id"), dump(&c, "SELECT * FROM thread_project ORDER BY thread_id"), dump(&c, "SELECT * FROM project_imports ORDER BY hash")];
            assert!(i == 0 || then == now, "the second start changes nothing");
            then = now.to_vec();
        }
    }
}
