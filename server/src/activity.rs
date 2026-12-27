//! What a run is doing, as one of a few fixed words, from the tool it uses and the whole command. It is the only thing about a
//! command that every open page gets (ADR 0030), so no part of the command ever leaves this file.

/// `input`: the whole command, for a tool that runs one, or the files of one that writes, a line each. A command that can't be told is "terminal", another tool "tool".
pub fn of(tool: &str, input: &str) -> &'static str {
    match tool.rsplit("__").next().unwrap_or("").to_lowercase().as_str() {
        _ if tool.starts_with("mcp__") => "tool",
        "bash" | "shell" | "command_execution" => command(input),
        "read" | "notebookread" | "view" | "grep" | "glob" | "find" | "ls" | "toolsearch" => "reading",
        "write" | "edit" | "multiedit" | "notebookedit" | "patch" | "apply_patch" | "file_change" => written(&input.lines().collect::<Vec<_>>()),
        "webfetch" | "websearch" | "web_search" => "browsing",
        "todowrite" | "todo_list" | "taskcreate" | "taskupdate" | "enterplanmode" | "exitplanmode" => "planning",
        _ => "tool",
    }
}

const READ: [&str; 26] = [
    "cat", "head", "tail", "less", "grep", "rg", "egrep", "fgrep", "ls", "find", "tree", "wc", "stat", "file", "jq", "diff", "awk", "nl", "du", "df", "sort", "uniq", "cut", "which", "strings", "zcat",
];
const GIT_READ: [&str; 12] = ["log", "show", "diff", "status", "blame", "grep", "ls-files", "rev-parse", "branch", "cat-file", "rev-list", "merge-base"];
/// They say nothing about what the command is for.
const NEUTRAL: [&str; 18] = ["cd", "export", "set", "source", ".", "mkdir", "echo", "printf", "true", "sleep", "pwd", "date", "for", "case", "fi", "done", "esac", "wait"];

/// Notes, not code: only the ending is looked at.
const DOCS: [&str; 7] = ["md", "markdown", "txt", "rst", "adoc", "csv", "log"];

/// All documents: writing. One that isn't, or can't be told: coding.
fn written(files: &[&str]) -> &'static str {
    let doc = |f: &&str| base(f.trim_matches(['"', '\''])).rsplit_once('.').is_some_and(|(_, e)| DOCS.contains(&e.to_lowercase().as_str()));
    if !files.is_empty() && files.iter().all(doc) { "writing" } else { "coding" }
}

fn command(text: &str) -> &'static str {
    let (parts, writes) = split(text);
    let parts: Vec<Vec<&str>> = parts.iter().map(|p| bare(p)).filter(|w| !w.is_empty()).collect();
    for w in parts.iter().filter(|w| base(w[0]) == "botctl" || w[0].trim_start_matches('"').starts_with('$')) { // or it is in a variable
        match w[1..] {
            ["delegate", ..] => return "delegating",
            ["ask", ..] => return "waiting_agent",
            ["approve" | "handoff", ..] | ["secret", "ask", ..] => return "waiting_user",
            _ => {}
        }
    }
    if parts.iter().any(|w| tests(w)) {
        return "testing";
    }
    let files: Vec<&str> = writes.iter().map(String::as_str).chain(parts.iter().flat_map(|w| edits(w))).collect();
    if !files.is_empty() {
        return written(&files);
    }
    let real: Vec<_> = parts.iter().filter(|w| !NEUTRAL.contains(&w[0])).collect();
    if !real.is_empty() && real.iter().all(|w| reads(w)) {
        return "reading";
    }
    if real.iter().any(|w| ["curl", "wget", "webread", "agent-browser"].contains(&base(w[0]))) {
        return "browsing";
    }
    "terminal"
}

pub fn base(w: &str) -> &str {
    w.rsplit('/').next().unwrap_or(w)
}

fn tests(w: &[&str]) -> bool {
    let args: Vec<&str> = w[1..].iter().filter(|a| !a.starts_with(['-', '+'])).copied().collect();
    let first = args.first().copied().unwrap_or("");
    let suite = |a: &str| matches!(a.split(':').next(), Some("test" | "check" | "e2e"));
    match base(w[0]) {
        "cargo" => matches!(first, "test" | "nextest" | "clippy"),
        "npm" | "pnpm" | "yarn" => args.iter().any(|a| suite(a)),
        "npx" => matches!(first, "vitest" | "jest" | "svelte-check") || args.starts_with(&["playwright", "test"]),
        "pytest" | "vitest" | "jest" => true,
        "python" | "python3" => w[1..].windows(2).any(|p| p[0] == "-m" && matches!(p[1], "pytest" | "unittest")),
        "go" | "make" => first == "test",
        "node" => w.contains(&"--test") || first.contains("e2e") || first.contains("test"),
        "bash" | "sh" => first.ends_with(".sh") && (first.contains("e2e") || first.contains("test")),
        s => s.ends_with(".sh") && (s.contains("e2e") || s.contains("test")),
    }
}

/// The files a command changes in place; "?" when it doesn't say which.
fn edits<'a>(w: &[&'a str]) -> Vec<&'a str> {
    match base(w[0]) {
        // -i, -i.bak, -Ei; not a script such as 's/-i/x/'
        "sed" if w[1..].iter().any(|a| *a == "--in-place" || a.starts_with('-') && !a.starts_with("--") && a.contains('i')) => w[w.len() - 1..].to_vec(),
        "tee" => w[1..].iter().filter(|a| !a.starts_with('-')).copied().collect(),
        "patch" | "apply_patch" => vec!["?"],
        "git" if git(w) == "apply" => vec!["?"],
        _ => vec![],
    }
}

fn reads(w: &[&str]) -> bool {
    match base(w[0]) {
        "sed" => true, // one that edits was found before
        "git" => GIT_READ.contains(&git(w)),
        b => READ.contains(&b),
    }
}

/// git's own command, past `-C <folder>` and its flags.
fn git<'a>(w: &[&'a str]) -> &'a str {
    let mut rest = w[1..].iter();
    while let Some(a) = rest.next() {
        match *a {
            "-C" | "-c" => drop(rest.next()),
            a if a.starts_with('-') => {}
            a => return a,
        }
    }
    ""
}

/// The words of a simple command, without what only wraps it: `FOO=1 timeout 60 cargo test` is `cargo test`.
fn bare(part: &str) -> Vec<&str> {
    let mut w: Vec<&str> = part.split_whitespace().map(|x| x.trim_start_matches(['(', '{'])).filter(|x| !x.is_empty()).collect();
    if w.first().is_some_and(|x| x.starts_with('#')) {
        return vec![];
    }
    w.drain(..wraps(&w, true));
    w
}

/// How many words in front of a command only wrap it: 3 in `FOO=1 timeout 60 cargo test`. `sudo`: it counts as one of them.
pub fn wraps(w: &[&str], sudo: bool) -> usize {
    let mut i = 0;
    while let Some(&first) = w.get(i) {
        let b = base(first);
        if first.split_once('=').is_some_and(|(k, _)| !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')) || matches!(b, "do" | "then" | "else" | "if" | "elif" | "while" | "until" | "!") {
            i += 1;
        } else if sudo && b == "sudo" || matches!(b, "time" | "nice" | "nohup" | "env" | "exec" | "command" | "xargs" | "timeout" | "flock" | "uv") {
            i += 1;
            while let Some(x) = w.get(i).filter(|x| x.starts_with('-')) {
                let takes = match b {
                    "env" => matches!(*x, "-u" | "-C" | "--chdir"),
                    "timeout" => matches!(*x, "-k" | "-s"),
                    "nice" => *x == "-n",
                    "flock" => matches!(*x, "-w" | "-E"),
                    "xargs" => matches!(*x, "-n" | "-I" | "-P" | "-L" | "-d"),
                    _ => false,
                };
                i += if takes { 2 } else { 1 };
            }
            if matches!(b, "timeout" | "flock") || b == "uv" && w.get(i) == Some(&"run") {
                i += 1; // how long, which lock
            }
        } else {
            break;
        }
    }
    i.min(w.len())
}

/// The simple commands of a script, without the bodies of its heredocs, and the files they write to with `>`. What is in quotes stays whole.
fn split(text: &str) -> (Vec<String>, Vec<String>) {
    let (mut parts, mut part, mut writes) = (vec![], String::new(), vec![]);
    let mut ends: Vec<String> = vec![]; // heredocs begun on this line
    let c: Vec<char> = text.chars().collect();
    let word = |mut i: usize| {
        while c.get(i).is_some_and(|x| matches!(x, ' ' | '\t')) {
            i += 1;
        }
        let from = i;
        while c.get(i).is_some_and(|x| !x.is_whitespace() && !matches!(x, ';' | '|' | '&' | '<' | '>' | ')') || i == from && *x == '&') {
            i += 1;
        }
        (c[from..i].iter().collect::<String>(), i)
    };
    let (mut i, mut quote) = (0, None);
    while i < c.len() {
        let x = c[i];
        if let Some(q) = quote {
            if x == '\\' && q == '"' {
                i += 1;
            } else if x == q {
                quote = None;
            }
            part.push(if x.is_whitespace() { '_' } else { x }); // one word
            i += 1;
            continue;
        }
        match x {
            '\'' | '"' => {
                quote = Some(x);
                part.push(x);
            }
            '\\' => {
                i += 1; // a line that goes on, or a plain character
                part.push(' ');
            }
            '<' if c[i..].starts_with(&['<', '<', '<']) => i += 2,
            '<' if c.get(i + 1) == Some(&'<') => {
                let (end, next) = word(i + 2 + usize::from(c.get(i + 2) == Some(&'-')));
                ends.push(end.replace(['\'', '"', '\\'], ""));
                i = next;
                continue;
            }
            '>' => {
                let from = i + 1 + usize::from(matches!(c.get(i + 1), Some('>' | '|')));
                let (to, next) = word(from);
                let errors = part.ends_with(|d: char| d.is_ascii_digit()) && !part.ends_with('1');
                if !errors && !to.is_empty() && !to.starts_with('&') && !["/dev/", "/tmp"].iter().any(|p| to.trim_start_matches(['"', '\'']).starts_with(p)) {
                    writes.push(to);
                }
                i = next;
                continue;
            }
            '\n' => {
                parts.push(std::mem::take(&mut part));
                i += 1;
                for end in ends.drain(..) {
                    while i < c.len() {
                        let to = c[i..].iter().position(|x| *x == '\n').map_or(c.len(), |n| i + n);
                        let line: String = c[i..to].iter().collect();
                        i = to + 1;
                        if line.trim() == end {
                            break;
                        }
                    }
                }
                continue;
            }
            ';' | '|' | '&' => parts.push(std::mem::take(&mut part)),
            _ => part.push(x),
        }
        i += 1;
    }
    parts.push(part);
    (parts, writes)
}

#[cfg(test)]
mod tests {
    use super::of;

    #[test]
    fn a_command_is_one_of_a_few_words() {
        let long = format!("cd /srv/{} && FOO=1 timeout 600 cargo test --locked", "a-long-folder/".repeat(20));
        for (cmd, want) in [
            (long.as_str(), "testing"), // past the 120 characters a page used to get
            ("cat > notes.md <<'EOF'\ncargo test\nEOF", "writing"),
            ("cat > \"$D/Notes.MD\"; date >> $D/run.log", "writing"), ("cat > notes.md; cat > main.rs", "coding"), ("cat > package.json", "coding"), ("cat > notes", "coding"),
            ("sed -i 's/a/b/' README.md", "writing"), ("date | tee -a a.txt b.rs", "coding"), ("git apply notes.md", "coding"),
            ("\"$B\" delegate Ann 'Read it'", "delegating"), ("B=/opt/botctl; $B ask Ben hi", "waiting_agent"), ("$EDITOR notes.md", "terminal"),
            ("cat <<EOF | head -3\ncargo test\nbotctl ask x y\nEOF\ngit status", "reading"),
            ("grep -rn foo src | head -20; wc -l src/*.rs", "reading"),
            ("cd web && sed -n 1,40p src/main.ts 2>/dev/null", "reading"),
            ("git -C /srv/app log --oneline | head", "reading"),
            ("sed -i 's/a/b/' src/main.rs", "coding"),
            ("sed -n 's/-i/x/p' f", "reading"),
            ("git commit -m 'fix; cargo test'", "terminal"),
            ("git commit -m \"it's done && npm test\"", "terminal"),
            ("/opt/bot/botctl ask --wait \"Ben\" \"Which one?\"", "waiting_agent"),
            ("botctl delegate --kind review \"Ann\" \"Read it\"", "delegating"),
            ("botctl approve 'Send it'", "waiting_user"),
            ("botctl secret ask KEY 'for x'", "waiting_user"),
            ("botctl secret run KEY -- sh -c 'curl x'", "terminal"),
            ("echo 'botctl ask Ben hi'", "terminal"),
            ("flock -o /tmp/x.lock cargo clippy", "testing"),
            ("env -u FOO .venv/bin/pytest -q", "testing"),
            ("for i in 1 2; do node e2e/office.mjs; done", "testing"),
            ("npm --prefix web run test", "testing"),
            ("npm --prefix web run build", "terminal"),
            ("curl -s https://example.com", "browsing"),
            ("make", "terminal"), ("./deploy", "terminal"), ("cd /srv", "terminal"), ("", "terminal"), ("cat <<EOF", "reading"), ("echo hi >", "terminal"), ("'", "terminal"),
            ("ls 2>errors.txt", "reading"), ("ls &> all.txt", "writing"), ("echo x > /dev/null", "terminal"),
        ] {
            assert_eq!(of("Bash", cmd), want, "{cmd}");
        }
    }

    #[test]
    fn other_tools_by_name() {
        for (files, want) in [("/x/notes.md", "writing"), ("/x/a.md\n/x/b.txt", "writing"), ("/x/a.md\n/x/b.rs", "coding"), ("/x.md/Makefile", "coding"), ("", "coding")] {
            assert_eq!(of("Write", files), want, "{files}");
        }
        for (tool, want) in [("Read", "reading"), ("Edit", "coding"), ("file_change", "coding"), ("WebSearch", "browsing"), ("TodoWrite", "planning"), ("mcp__files__read", "tool"), ("Agent", "tool"), ("", "tool")] {
            assert_eq!(of(tool, "cargo test"), want, "{tool}");
        }
    }
}
