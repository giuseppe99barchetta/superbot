//! Frees the disk after finished work: what a build or an install makes again, in the folders of tasks that ended days ago.
//! Never a source file, a worktree or a branch: only folders with a known name that git ignores and has no file in.
//! In doubt, a folder stays.

use crate::db::{now, Db};
use crate::runner::{git, own_repo};
use crate::telegram::at;
use std::collections::HashSet;
use std::fs;
use std::os::fd::{AsRawFd, OwnedFd};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Duration;

const NAMES: [&str; 5] = ["target", "node_modules", ".venv", ".cache", ".pytest_cache"];
const AFTER: i64 = 3 * 24 * 60 * 60_000;
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// Where a folder goes before it's deleted, plus a random end: in one step, so work that starts again never finds half of it.
const TRASH: &str = ".trash-";

static SIZE: AtomicI64 = AtomicI64::new(-1);

/// Bytes on disk of all task folders at the last round; None before the first.
pub fn size() -> Option<i64> {
    Some(SIZE.load(Ordering::Relaxed)).filter(|s| *s >= 0)
}

pub fn start(app: crate::AppState) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(60)).await; // the start has other work to do
        loop {
            let app = app.clone();
            // An error in one round must not end the next ones.
            let _ = tokio::task::spawn_blocking(move || round(&app.db, &app.task_dirs(), now())).await;
            tokio::time::sleep(EVERY).await;
        }
    });
}

fn round(db: &Db, dirs: &Path, at: i64) {
    // Behind a link, tasks and processes there are known under another path: then nothing says who works in a folder.
    let parts = dirs.parent().zip(dirs.file_name().and_then(|n| n.to_str())).filter(|_| dirs.canonicalize().is_ok_and(|p| p == dirs));
    let root = parts.and_then(|(ws, n)| at::walk(ws, &[n], false).ok());
    // A new one each round: only what this round moved is ever deleted.
    let trash = format!("{TRASH}{}", crate::random_hex(8));
    let (mut size, mut freed) = (0, 0);
    for e in fs::read_dir(dirs).into_iter().flatten().flatten().collect::<Vec<_>>() {
        let (dir, name) = (e.path(), e.file_name());
        let name = name.to_str().unwrap_or_default();
        let mut seen = Walk::default();
        size += seen.add(&dir);
        if name.starts_with(TRASH) {
            eprintln!("cleanup: {name}, in the tasks' folder, was left by a round cut short: it can be deleted by hand");
        }
        let Some(root) = &root else { continue };
        // Only a task's own folder, and a real one.
        if name.parse::<i64>().is_err() || !e.file_type().is_ok_and(|t| t.is_dir()) || db.if_over(dirs, name, at - AFTER, || ()).is_none() {
            continue;
        }
        for old in seen.repos.iter().flat_map(|r| ignored(r)) {
            let Some((parent, n)) = old.strip_prefix(dirs).ok().and_then(|p| open(root, p).ok()) else { continue };
            let Ok(was) = at::stat(&parent, &n) else { continue };
            let mut inside = Walk::default();
            let bytes = inside.add(&Path::new("/proc/self/fd").join(parent.as_raw_fd().to_string()).join(&n));
            if inside.keep || in_use(&dir) {
                continue;
            }
            // Asked again, and moved before any task can start here.
            let id = crate::random_hex(8);
            let moved = db.if_over(dirs, name, at - AFTER, || {
                let is = at::stat(&parent, &n)?;
                if (is.st_dev, is.st_ino) != (was.st_dev, was.st_ino) {
                    return Err(std::io::Error::other("changed meanwhile"));
                }
                let bin = at::dir(root, &trash, true)?;
                at::rename(&parent, &n, &bin, &id).map(|_| bin)
            });
            match moved.map(|m| m.and_then(|bin| at::remove_tree(&bin, &id))) {
                Some(Ok(())) => (size, freed) = (size - bytes, freed + bytes),
                Some(Err(e)) => eprintln!("cleanup: task #{name}: {e}"),
                None => {}
            }
        }
    }
    if let Some(root) = &root {
        let _ = at::unlink(root, &trash, true); // only if empty
    }
    SIZE.store(size, Ordering::Relaxed);
    if freed > 0 {
        eprintln!("cleanup: freed {} MB of finished tasks", freed / 1_000_000);
    }
}

/// The folder that holds `path`, reached from `root` with no link on the way, and the last name.
fn open(root: &OwnedFd, path: &Path) -> std::io::Result<(OwnedFd, String)> {
    let mut names: Vec<&str> = path.iter().filter_map(|n| n.to_str()).collect();
    let last = names.pop().unwrap_or_default().to_string();
    Ok((names.iter().try_fold(root.try_clone()?, |d, n| at::dir(&d, n, false))?, last))
}

/// The folders to remove in this repository: known name, not a link, wholly ignored by git. One inside an ignored folder
/// isn't listed: that folder may hold anything.
fn ignored(repo: &Path) -> Vec<PathBuf> {
    if !own_repo(repo) {
        return vec![];
    }
    let out = git(repo, &["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]).unwrap_or_default();
    let list = out.split(|b| *b == 0).filter_map(|p| std::str::from_utf8(p).ok()?.strip_suffix('/')).filter(|p| NAMES.contains(&p.rsplit('/').next().unwrap_or(p)));
    list.map(|p| repo.join(p)).filter(|p| p.symlink_metadata().is_ok_and(|m| m.is_dir())).collect()
}

/// Is a process working in this folder, or running a program from it? A server left on, or a chat that went on there.
fn in_use(dir: &Path) -> bool {
    let procs = fs::read_dir("/proc").into_iter().flatten().flatten();
    procs.flat_map(|p| ["cwd", "exe"].map(|l| p.path().join(l))).any(|l| fs::read_link(l).is_ok_and(|p| p.starts_with(dir)))
}

#[derive(Default)]
struct Walk {
    /// Files with more names count once.
    links: HashSet<(u64, u64)>,
    /// Folders with a `.git`, but none inside what may be removed.
    repos: Vec<PathBuf>,
    /// Not to be deleted: a git repository is in here, which may hold work, or a part couldn't be read.
    keep: bool,
}

impl Walk {
    /// Bytes on disk of `top`. Never follows a link.
    fn add(&mut self, top: &Path) -> i64 {
        let (mut sum, mut todo) = (0, vec![(top.to_path_buf(), false)]);
        while let Some((p, made)) = todo.pop() {
            let Ok(m) = p.symlink_metadata() else {
                self.keep = true;
                continue;
            };
            if m.is_dir() || m.nlink() < 2 || self.links.insert((m.dev(), m.ino())) {
                sum += m.blocks() as i64 * 512;
            }
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or_default();
            // The second is a repository without a work tree. A name that isn't UTF-8 can't be deleted by `at`.
            self.keep |= name == ".git" || (name == "objects" && p.with_file_name("HEAD").symlink_metadata().is_ok()) || name.is_empty();
            if name == ".git" && !made {
                self.repos.extend(p.parent().map(Path::to_path_buf));
            }
            if m.is_dir() {
                let made = made || (p != top && NAMES.contains(&name));
                match fs::read_dir(&p).and_then(|l| l.collect::<Result<Vec<_>, _>>()) {
                    Ok(l) => todo.extend(l.iter().map(|e| (e.path(), made))),
                    Err(_) => self.keep = true,
                }
            }
        }
        sum
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Options;

    const DAY: i64 = 24 * 60 * 60_000;

    const REPO: &str = "git init -q . && printf 'target/\\nnode_modules/\\n.cache\\ndata/\\n' > .gitignore && mkdir -p target web/node_modules/x && echo 1 > target/f && echo 1 > web/node_modules/x/f";

    fn sh(dir: &Path, cmd: &str) {
        let ok = std::process::Command::new("sh").args(["-ec", cmd]).current_dir(dir).env("GIT_CONFIG_GLOBAL", "/dev/null").status().unwrap().success();
        assert!(ok, "{cmd}");
    }

    #[test]
    fn only_what_git_ignores_goes_and_only_after_the_last_task_there() {
        let top = std::env::temp_dir().join(format!("botd-cleanup-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        let dirs = top.join("ws/tasks");
        fs::create_dir_all(&dirs).unwrap();
        // Like an install in a checkout that ignores its workspace: git answers for folders that aren't repositories.
        sh(&top, "git init -q . && echo ws/ > .gitignore");
        let db = Db::open(&top.join("db")).unwrap();
        let bot = db.create_bot("Ann", "c", "s", "claude", None, true).id;
        let t = now();
        let task = |text: &str, dir: Option<&Path>, status: &str, days: i64| {
            let o = Options { dir: dir.map(|d| d.display().to_string()), ..Default::default() };
            let id = db.add_task(&bot, &bot, text, None, &dirs, &o).unwrap().0.id;
            db.c().execute("UPDATE tasks SET status = ?, finished_at = ? WHERE id = ?", rusqlite::params![status, (days >= 0).then_some(t - days * DAY), id]).unwrap();
            dirs.join(id.to_string())
        };
        let made = |dir: &Path, cmd: &str| {
            fs::create_dir_all(dir).unwrap();
            sh(dir, cmd);
        };

        let old = task("old", None, "done", 4);
        made(&old, REPO);
        made(&old, "mkdir -p src/target data/target .venv/lib .pytest_cache build .cache/wt && echo 1 > src/target/kept && git add -f src/target/kept
            echo 1 > src/target/not-kept; echo 1 > data/target/f; echo '*' > .venv/.gitignore; echo 1 > .pytest_cache/f; echo 1 > build/f
            echo 'gitdir: /r/.git/worktrees/wt' > .cache/wt/.git");
        made(&top.join("away"), "echo 1 > f");
        std::os::unix::fs::symlink(top.join("away"), old.join("web/target")).unwrap();
        let recent = task("recent", None, "failed", 2);
        let running = task("running", None, "running", -1);
        let again = task("again", None, "done", 9);
        task("goes on", Some(&again), "queued", -1);
        let inside = task("inside", None, "done", 9);
        task("in a part of it", Some(&inside.join("web")), "done", 1);
        let used = task("used", None, "cancelled", 9);
        let unknown = dirs.join("999999");
        let named = dirs.join("mine");
        for d in [&recent, &running, &again, &inside, &used, &unknown, &named] {
            made(d, REPO);
        }
        let plain = task("no repository", None, "done", 9);
        made(&plain, "mkdir target && echo 1 > target/f");
        let clone = task("a clone inside", None, "interrupted", 9);
        made(&clone.join("repo"), REPO);
        std::os::unix::fs::symlink(&old, dirs.join("5000000")).unwrap();

        let mut server = std::process::Command::new("sleep").arg("60").current_dir(used.join("web")).spawn().unwrap();
        round(&db, &dirs, t);
        let _ = (server.kill(), server.wait());

        let there = |d: &Path, p: &str| d.join(p).symlink_metadata().is_ok();
        for p in ["target", "web/node_modules", ".venv"] {
            assert!(!there(&old, p), "{p} goes");
        }
        for p in ["src/target/kept", "src/target/not-kept", "data/target/f", ".pytest_cache/f", "build/f", "web/target", ".cache/wt/.git", ".git", ".gitignore"] {
            assert!(there(&old, p), "{p} stays");
        }
        assert!(there(&top, "away/f"));
        for d in [&recent, &running, &again, &inside, &used, &unknown, &named] {
            assert!(there(d, "target/f") && there(d, "web/node_modules/x/f"), "{}", d.display());
        }
        assert!(there(&plain, "target/f"), "ignored only by the repository around it");
        assert!(!there(&clone, "repo/target") && there(&clone, "repo/.git"));
        assert!(!fs::read_dir(&dirs).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with('.')), "no trash left");
        assert!(size().is_some_and(|s| s > 0));

        round(&db, &dirs, t);
        assert!(!there(&used, "target"), "nobody works there any more");
        fs::remove_dir_all(&top).unwrap();
    }

    /// A workspace with one task that ended 9 days ago, with this in its folder. `real`: where `ws/tasks` really is.
    fn ended(name: &str, real: Option<&str>, cmd: &str) -> (Db, PathBuf, PathBuf) {
        let top = std::env::temp_dir().join(format!("botd-cleanup-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        fs::create_dir_all(top.join("ws")).unwrap();
        let dirs = top.join("ws/tasks");
        match real {
            Some(r) => {
                fs::create_dir(top.join(r)).unwrap();
                std::os::unix::fs::symlink(top.join(r), &dirs).unwrap();
            }
            None => fs::create_dir(&dirs).unwrap(),
        }
        let db = Db::open(&top.join("db")).unwrap();
        let bot = db.create_bot("Ann", "c", "s", "claude", None, true).id;
        let id = db.add_task(&bot, &bot, "old", None, &dirs, &Options::default()).unwrap().0.id;
        db.c().execute("UPDATE tasks SET status = 'done', finished_at = ?", [now() - 9 * DAY]).unwrap();
        let dir = dirs.join(id.to_string());
        fs::create_dir(&dir).unwrap();
        sh(&dir, REPO);
        sh(&dir, cmd);
        (db, dirs, dir)
    }

    /// Then a task told `--dir` runs under another path than the folder's own: nothing says who works there.
    #[test]
    fn nothing_goes_when_the_task_folders_are_behind_a_link() {
        let (db, dirs, dir) = ended("link", Some("real"), "true");
        let bot = db.bots()[0].id.clone();
        let o = Options { dir: Some(dir.canonicalize().unwrap().display().to_string()), ..Default::default() };
        db.add_task(&bot, &bot, "at work", None, &dirs, &o).unwrap();
        round(&db, &dirs, now());
        assert!(dir.join("target/f").exists() && dir.join("web/node_modules/x/f").exists());
        fs::remove_dir_all(dirs.ancestors().nth(2).unwrap()).unwrap();
    }

    #[test]
    fn what_others_put_in_a_trash_stays() {
        let (db, dirs, dir) = ended("trash", None, "mkdir -p ../.trash/other ../.trash-0/x && echo 1 > ../.trash/other/f && echo 1 > ../.trash-0/x/f");
        round(&db, &dirs, now());
        assert!(!dir.join("target").exists());
        assert_eq!(fs::read_dir(&dirs).unwrap().count(), 3, "and none of its own is left");
        assert!(dirs.join(".trash/other/f").exists() && dirs.join(".trash-0/x/f").exists());
        fs::remove_dir_all(dirs.ancestors().nth(2).unwrap()).unwrap();
    }

    #[test]
    fn a_folder_behind_a_link_is_not_reached() {
        let (_, dirs, dir) = ended("inner", None, "mv web real && ln -s real web");
        let root = at::root(&dirs).unwrap();
        let id = Path::new(dir.file_name().unwrap());
        assert!(open(&root, &id.join("real/node_modules")).is_ok() && open(&root, &id.join("web/node_modules")).is_err());
        fs::remove_dir_all(dirs.ancestors().nth(2).unwrap()).unwrap();
    }

    #[test]
    fn a_repository_inside_or_a_part_that_cannot_be_read_keeps_the_folder() {
        for (name, cmd) in [
            ("repo", "git init -q target/sub && echo 1 > target/sub/work"),
            ("deep", "mkdir -p target/x/node_modules/y && git init -q target/x/node_modules/y"),
            ("bare", "git init -q --bare target/sub.git"),
            ("gitfile", "mkdir target/sub && echo 'gitdir: ../elsewhere' > target/sub/.git"),
            ("unread", "mkdir target/sub && echo 1 > target/sub/work && chmod 0 target/sub"),
            ("name", "touch \"target/$(printf '\\377')\""),
        ] {
            let (db, dirs, dir) = ended(name, None, cmd);
            round(&db, &dirs, now());
            assert!(dir.join("target/f").exists(), "{name}");
            assert!(!dir.join("web/node_modules").exists(), "{name}: the others go");
            sh(&dir, "chmod -R u+rwx target");
            fs::remove_dir_all(dirs.ancestors().nth(2).unwrap()).unwrap();
        }
    }
}
