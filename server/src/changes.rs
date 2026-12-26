//! What a task with a repository changed, as git tells it, for the user to read and comment on (ADR 0031). Only the user,
//! logged in: never a Bot's token. Nothing is written in the repository, and nothing here is stored.

use crate::{ApiError, AppState, NoSecrets, Res, User, adapters, bad, not_found, recall, runner, update, user_only};
use axum::extract::{Path, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path as FsPath, PathBuf};
use std::process::Command;
use std::time::Duration;

/// Files in the list, lines of one file, characters of one line.
const MAX_FILES: usize = 500;
const MAX_LINES: usize = 2000;
const MAX_CHARS: usize = 1000;

/// The folder of a task whose changes can be shown: the worktree made for it, or for the task it goes on with. Not one it
/// was only told to work in (`--dir`), like a review: those changes are of another task.
pub fn folder(app: &AppState, id: i64) -> Option<PathBuf> {
    let t = app.db.task(id)?;
    let first = app.db.task(app.db.chain_root(id))?;
    (first.repo.is_some() && first.dir == t.dir).then_some(t.dir?).map(PathBuf::from)
}

/// A git command in `dir`, at most 10 s and 1 MB, with `index` in place of the repository's. No hook or monitor of the
/// repository runs, and a path is only ever a path.
fn git(dir: &FsPath, index: &FsPath, args: &[&str]) -> Option<String> {
    let mut c = Command::new("git");
    c.arg("-C").arg(dir).args(["--no-optional-locks", "--literal-pathspecs", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "diff.suppressBlankEmpty=false"]);
    c.args(args).env("GIT_INDEX_FILE", index).no_secrets();
    adapters::run_limited(c, Duration::from_secs(10)).map(|o| String::from_utf8_lossy(&o).into_owned())
}

/// A copy of the folder's index that also knows its new files, so `git diff` shows them. Gone when dropped.
struct Index(PathBuf);

impl Index {
    fn new(tmp: &FsPath, dir: &FsPath) -> Option<Index> {
        let own = runner::git(dir, &["rev-parse", "--path-format=absolute", "--git-path", "index"])?;
        let at = tmp.join(format!("changes-{}", crate::random_hex(8)));
        std::fs::create_dir_all(&at).ok()?;
        let me = Index(at);
        std::fs::copy(String::from_utf8_lossy(&own).trim_end(), me.path()).ok()?;
        let new = git(dir, &me.path(), &["ls-files", "--others", "--exclude-standard", "-z"])?;
        git(dir, &me.path(), &["add", "--intent-to-add", "--ignore-errors", "--", "."])?;
        // Not a repository inside this one: with no commit in it, git 2.56 takes it all the same, then can't tell any change.
        let inner: Vec<&str> = new.split('\0').filter_map(|p| p.strip_suffix('/')).collect();
        if !inner.is_empty() {
            git(dir, &me.path(), &[&["update-index", "--force-remove", "--"][..], &inner].concat())?;
        }
        Some(me)
    }

    fn path(&self) -> PathBuf {
        self.0.join("index")
    }
}

impl Drop for Index {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Did this line of HEAD's log only move it to a commit that was there already?
fn moved(why: &str) -> bool {
    let w = why.to_ascii_lowercase();
    let (what, how) = w.split_once(": ").unwrap_or((&w, "")); // after a commit: its title, which may say anything
    ["", "checkout", "reset", "branch"].contains(&what) || ["(start)", "(finish)", "(abort)"].iter().any(|p| what.ends_with(p)) || how == "fast-forward"
}

/// The commit the work in the folder starts from: back from HEAD, over the commits made there, to the first that wasn't.
/// Read from the folder's own log, so a pull, a rebase or a push to main (which would hide them) changes nothing.
// shortcut: git forgets that log after 90 days; keep the base with the task if folders ever live that long.
fn base(dir: &FsPath, index: &FsPath) -> Option<String> {
    let log = git(dir, index, &["log", "-g", "--format=%H %P%x00%gs", "HEAD"])?;
    let mut made: HashMap<&str, Vec<&str>> = HashMap::new();
    for (commits, why) in log.lines().filter_map(|l| l.split_once('\0')) {
        let mut ids = commits.split_whitespace();
        if let Some(id) = ids.next().filter(|_| !moved(why)) {
            made.insert(id, ids.collect());
        }
    }
    let head = log.split_whitespace().next()?;
    let (mut todo, mut seen, mut from) = (vec![head], HashSet::new(), BTreeSet::new());
    while let Some(c) = todo.pop() {
        match made.get(c) {
            _ if !seen.insert(c) => {}
            Some(parents) => todo.extend(parents),
            None => {
                from.insert(c);
            }
        }
    }
    // More than one after a merge: the one closest to HEAD has the most of what others did.
    let far = |c: &str| git(dir, index, &["rev-list", "--count", &format!("{c}..HEAD")]).and_then(|n| n.trim().parse::<u64>().ok()).unwrap_or(u64::MAX);
    let first = *from.first()?;
    Some(if from.len() == 1 { first } else { from.into_iter().min_by_key(|c| far(c))? }.into())
}

const DIFF: [&str; 7] = ["diff", "-U3", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--ignore-submodules=dirty"];

/// Files made to hold secrets: their lines are never shown.
pub(crate) fn secret_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    let (stem, ext) = name.split_once('.').unwrap_or((&name, ""));
    let sample = ["example", "sample", "template", "dist"].iter().any(|e| name.ends_with(e));
    (name.starts_with(".env") || name.ends_with(".env")) && !sample
        || [".pem", ".key", ".p12", ".pfx", ".kdbx", ".jks", ".keystore"].iter().any(|e| name.ends_with(e))
        || ["id_rsa", "id_ed25519", "id_ecdsa"].contains(&stem) && ext != "pub"
        || [".netrc", ".pgpass", ".npmrc", ".pypirc", ".git-credentials", ".htpasswd"].contains(&name.as_str())
        || ["credentials", "secrets"].contains(&stem) && ["", "json", "yml", "yaml", "toml", "ini", "txt"].contains(&ext)
}

/// `git diff --raw --numstat -z`: `{path, status, add, del}`, the counts null when git calls it binary. None: it gave up
/// before the counts, which is no "nothing changed".
fn files(out: &str) -> Option<Vec<Value>> {
    let (mut status, mut list) = (HashMap::new(), Vec::new());
    let mut parts = out.split('\0').filter(|p| !p.is_empty());
    while let Some(p) = parts.next() {
        if p.starts_with(':') {
            let Some(path) = parts.next() else { break };
            status.insert(path, p.rsplit(' ').next().unwrap_or("M"));
        } else if let [add, del, path] = p.splitn(3, '\t').collect::<Vec<_>>()[..] {
            let n = |s: &str| s.parse::<u64>().ok();
            list.push(json!({ "path": path, "status": status.get(path).unwrap_or(&"M"), "add": n(add), "del": n(del) }));
        }
    }
    (status.is_empty() || !list.is_empty()).then_some(list)
}

fn list(dir: &FsPath, index: &FsPath) -> Option<Value> {
    let base = base(dir, index)?;
    let out = git(dir, index, &[&DIFF[..], &["--raw", "--numstat", "-z", &base, "--"]].concat())?;
    let mut all = files(&out)?;
    // What isn't in the index, like a repository inside this one: named, so nothing new goes unsaid.
    let left = git(dir, index, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    all.extend(left.split('\0').filter(|p| !p.is_empty()).map(|p| json!({ "path": p, "status": "A", "add": null, "del": null })));
    let sum = |k: &str| all.iter().filter_map(|f| f[k].as_u64()).sum::<u64>();
    let (add, del, count) = (sum("add"), sum("del"), all.len());
    all.truncate(MAX_FILES);
    let commits = git(dir, index, &["rev-list", "--count", "--no-merges", &format!("{base}..HEAD")])?.trim().parse::<u64>().ok()?;
    let open = !git(dir, index, &["diff", "--name-only", "--no-ext-diff", "--ignore-submodules=dirty", "HEAD", "--"])?.is_empty() || !left.is_empty();
    let branch = git(dir, index, &["rev-parse", "--abbrev-ref", "HEAD"])?.trim().to_string();
    Some(json!({ "branch": branch, "commits": commits, "uncommitted": open, "files": all, "count": count, "add": add, "del": del }))
}

/// The lines of one file's patch: `{k: " " | "+" | "-" | "@", old?, new?, text}`, or `hidden` in place of the text of one that
/// may hold a secret. `cut`: there are more.
fn lines(patch: &str, secrets: &[String]) -> Value {
    let (mut all, mut old, mut new, mut cut) = (Vec::new(), 0u64, 0u64, false);
    for l in patch.lines().skip_while(|l| !l.starts_with("@@ ")) {
        if all.len() == MAX_LINES {
            cut = true;
            break;
        }
        let Some(k) = l.chars().next() else { continue };
        match k {
            '@' => {
                let at = |sign: char| l.split(' ').find_map(|w| w.strip_prefix(sign)).and_then(|w| w.split(',').next()?.parse().ok()).unwrap_or(0);
                (old, new) = (at('-'), at('+'));
                all.push(('@', None, None, ""));
            }
            ' ' | '+' | '-' => {
                all.push((k, (k != '+').then_some(old), (k != '-').then_some(new), &l[1..]));
                old += u64::from(k != '+');
                new += u64::from(k != '-');
            }
            _ => {} // "\ No newline at end of file"
        }
    }
    // The file before and the file after, each on its own: a value may be on the line after its name.
    let mut hide = HashSet::new();
    for other in ['+', '-'] {
        let side: Vec<usize> = (0..all.len()).filter(|i| all[*i].0 != other).collect();
        let text: String = side.iter().map(|i| format!("{}\n", all[*i].3)).collect();
        hide.extend(side.into_iter().zip(update::secret_lines(&text, secrets)).filter(|(_, h)| *h).map(|(i, _)| i));
    }
    // A line of a key whose first line isn't in the patch.
    let of_a_key = |t: &str| {
        let has = |f: fn(&u8) -> bool| t.bytes().any(|b| f(&b));
        t.len() >= 40 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b)) && has(u8::is_ascii_digit) && has(u8::is_ascii_uppercase) && has(u8::is_ascii_lowercase)
    };
    let list: Vec<Value> = all
        .iter()
        .enumerate()
        .map(|(i, (k, old, new, text))| {
            let mut v = json!({ "k": k, "old": old, "new": new });
            if *k != '@' && (hide.contains(&i) || of_a_key(text.trim())) {
                v["hidden"] = json!(true);
            } else {
                cut |= text.chars().nth(MAX_CHARS).is_some();
                v["text"] = json!(text.chars().take(MAX_CHARS).collect::<String>());
            }
            v
        })
        .collect();
    json!({ "lines": list, "cut": cut })
}

/// Runs `f` on the task's folder with an index of its own, away from the async threads.
async fn read(app: AppState, id: i64, f: impl FnOnce(&FsPath, &FsPath) -> Res<Value> + Send + 'static) -> Res<Response> {
    app.db.task(id).ok_or_else(|| not_found("Task"))?;
    let dir = folder(&app, id).ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "This task has no repository of its own".into()))?;
    let work = move || {
        if !runner::own_repo(&dir) {
            return Err(ApiError(StatusCode::NOT_FOUND, "Its folder is gone".into()));
        }
        let index = Index::new(&app.cfg.data_dir.join("tmp"), &dir).ok_or_else(slow)?;
        f(&dir, &index.path())
    };
    let v = tokio::task::spawn_blocking(work).await.map_err(|_| slow())??;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(v)).into_response())
}

fn slow() -> ApiError {
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, "git couldn't tell what changed: too much, or it took too long".into())
}

pub async fn show(State(app): State<AppState>, Path(id): Path<i64>, Extension(user): Extension<User>) -> Res<Response> {
    user_only(user)?;
    read(app, id, |dir, index| list(dir, index).ok_or_else(slow)).await
}

/// One file of the list, `?path=`. `why` in place of its lines: secret, binary or big.
pub async fn file(State(app): State<AppState>, Path(id): Path<i64>, Extension(user): Extension<User>, Query(q): Query<HashMap<String, String>>) -> Res<Response> {
    user_only(user)?;
    let path = q.get("path").filter(|p| !p.is_empty()).cloned().ok_or_else(|| bad("path is required"))?;
    let secrets = recall::secret_values(&app);
    read(app, id, move |dir, index| {
        let base = base(dir, index).ok_or_else(slow)?;
        if secret_file(&path) {
            return Ok(json!({ "why": "secret" }));
        }
        // This file and no other: a folder would bring all of its own, secret ones too.
        let found = git(dir, index, &[&DIFF[..], &["--raw", "--numstat", "-z", &base, "--", &path]].concat()).and_then(|o| files(&o)).ok_or_else(slow)?;
        let [f] = &found[..] else { return Err(not_found("Change")) };
        if f["path"] != path {
            return Err(not_found("Change"));
        }
        if f["add"].is_null() {
            return Ok(json!({ "why": "binary" }));
        }
        let Some(patch) = git(dir, index, &[&DIFF[..], &[&base, "--", &path]].concat()) else { return Ok(json!({ "why": "big" })) };
        Ok(lines(&patch, &secrets))
    })
    .await
}

/// `{text}`: the user's comments. The same Bot goes on with the work, in the same session and folder. 409: it still works on it.
pub async fn fix(State(app): State<AppState>, Path(id): Path<i64>, Extension(user): Extension<User>, Json(v): Json<Value>) -> Res<(StatusCode, Json<Value>)> {
    user_only(user)?;
    let text = v["text"].as_str().map(str::trim).filter(|t| (1..=20_000).contains(&t.chars().count())).ok_or_else(|| bad("text must be 1 to 20000 characters"))?;
    app.db.task(id).ok_or_else(|| not_found("Task"))?;
    let dir = folder(&app, id).ok_or_else(|| bad("This task has no repository of its own"))?;
    if !dir.join(".git").exists() {
        return Err(ApiError(StatusCode::NOT_FOUND, "Its folder is gone".into())); // the Bot would start in an empty one
    }
    let last = app.db.task(app.db.chain_last(id)).ok_or_else(|| not_found("Task"))?;
    if last.finished_at.is_none() {
        return Err(ApiError(StatusCode::CONFLICT, format!("Task #{} is still working on this", last.id)));
    }
    if let Some(open) = app.db.open_continue(last.id) {
        return Err(ApiError(StatusCode::CONFLICT, format!("Task #{open} is still working on this"))); // its review
    }
    let new = app.fix_task(&last, text).map_err(bad)?;
    Ok((StatusCode::CREATED, Json(json!({ "id": new }))))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(dir: &FsPath, script: &str) {
        let env = "export HOME=/nonexistent GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t; set -e\n";
        let o = Command::new("bash").args(["-c", &format!("{env}{script}")]).current_dir(dir).output().unwrap();
        assert!(o.status.success(), "{script}: {}", String::from_utf8_lossy(&o.stderr));
    }

    /// A main checkout `repo` with an origin, and the worktree `wt` of a task.
    fn world(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("superbot-changes-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        sh(&root, "git init -q --bare -b main origin; git init -q -b main repo; cd repo; git remote add origin ../origin
            printf 'one\\ntwo\\nthree\\n' > a.txt; echo x > gone.txt; echo '*.log' > .gitignore; git add -A; git commit -qm start; git push -q origin main; git worktree add -q -b task/1 ../wt");
        root
    }

    fn seen(root: &FsPath) -> (Value, Vec<String>) {
        let i = Index::new(root, &root.join("wt")).unwrap();
        let v = list(&root.join("wt"), &i.path()).unwrap();
        let names = v["files"].as_array().unwrap().iter().map(|f| format!("{}{}", f["status"].as_str().unwrap(), f["path"].as_str().unwrap())).collect();
        (v, names)
    }

    #[test]
    fn shows_what_was_done_in_the_folder_committed_or_not() {
        let root = world("all");
        assert_eq!(seen(&root).0["count"], 0);
        sh(&root, "cd wt; echo four >> a.txt; git commit -qam 'Merge only a fast-forward (start)'; git rm -q gone.txt; echo n > 'new file.txt'; echo l > x.log; git init -q in; git init -q own; cd own; echo f > f; git add f; git commit -qm f");
        let (v, names) = seen(&root);
        assert_eq!(names, ["Ma.txt", "Dgone.txt", "Anew file.txt", "Ain/", "Aown/"]);
        assert!(files(":100644 100644 d00491f 1191247 M\0a.txt\0").is_none());
        assert_eq!((&v["commits"], &v["uncommitted"], &v["add"], &v["del"], &v["branch"]), (&json!(1), &json!(true), &json!(2), &json!(1), &json!("task/1")));
        // Looking leaves no trace.
        sh(&root, "cd wt; [ \"$(git status --porcelain -- 'new file.txt')\" = '?? \"new file.txt\"' ]");
        assert!(!std::fs::read_dir(&root).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("changes-")));
        std::fs::remove_dir_all(root).unwrap();
    }

    /// What others did, come in by a pull, a merge or a rebase, isn't shown; what was made here still is once it's on main.
    #[test]
    fn others_work_is_left_out_and_published_work_stays() {
        let other = "(cd ../repo; echo o >> other.txt; git add -A; git commit -qm other; git push -q origin main); git fetch -q origin";
        for (name, take) in [("ff", "git merge -q --ff-only origin/main; echo m > mine; git add -A; git commit -qm mine"),
            ("merge", "echo m > mine; git add -A; git commit -qm mine; git merge -q --no-edit origin/main"),
            ("rebase", "echo m > mine; git add -A; git commit -qm mine; git rebase -q origin/main"),
            ("squash", "git merge -q --ff-only origin/main; echo 1 > mine; git add -A; git commit -qm 1; echo m > mine; git commit -qam 2; git reset -q --soft HEAD~2; git commit -qm both")] {
            let root = world(name);
            sh(&root, &format!("cd wt; {other}; {take}"));
            assert_eq!(seen(&root).1, ["Amine"], "{name}");
            sh(&root, "cd wt; git push -q origin HEAD:main; echo 2 > second; git add -A; git commit -qm fix; git push -q origin HEAD:main");
            assert_eq!(seen(&root).1, ["Amine", "Asecond"], "{name}, published");
            std::fs::remove_dir_all(root).unwrap();
        }
        let root = world("only-pulled");
        sh(&root, &format!("cd wt; {other}; git merge -q --ff-only origin/main"));
        assert_eq!(seen(&root).0["count"], 0);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn lines_have_their_numbers_and_no_secrets() {
        let patch = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3,4 +3,4 @@ fn token = \"abcdefgh1234\"\n same\n password:\n-  oldvalue-1\n+  newvalue-1\n+--- not a header\n\\ No newline at end of file\n@@ -20 +21,3 @@\n+saved value-of-the-user here\n+MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ\n plain\n";
        let v = lines(patch, &["value-of-the-user".into()]);
        let l: Vec<String> = v["lines"].as_array().unwrap().iter().map(|l| format!("{}{}/{} {}", l["k"].as_str().unwrap(), l["old"], l["new"], l["text"].as_str().unwrap_or("HIDDEN"))).collect();
        assert_eq!(l, ["@null/null ", " 3/3 same", " 4/4 HIDDEN", "-5/null HIDDEN", "+null/5 HIDDEN", "+null/6 --- not a header", "@null/null ", "+null/21 HIDDEN", "+null/22 HIDDEN", " 20/23 plain"]);
        assert!(!v.to_string().contains("value"));
        let long = format!("@@ -0,0 +1,3000 @@\n{}", "+x\n".repeat(3000));
        let v = lines(&long, &[]);
        assert_eq!((v["lines"].as_array().unwrap().len(), &v["cut"]), (MAX_LINES, &json!(true)));
        assert_eq!(lines(&format!("@@ -0,0 +1 @@\n+{}\n", "é".repeat(1001)), &[])["cut"], true);
    }

    #[test]
    fn files_made_for_secrets() {
        for p in [".env", "a/.env.local", "prod.env", "k/server.pem", "id_ed25519", "x/credentials.json", "secrets.yml", ".npmrc"] {
            assert!(secret_file(p), "{p}");
        }
        for p in [".env.example", "id_rsa.pub", "src/secrets.rs", "docs/adr/0027-secrets.md", "environment.ts", "keyboard.mjs"] {
            assert!(!secret_file(p), "{p}");
        }
    }
}
