//! What a resumed session has been told. Claude Code and Codex fix a session's system prompt when it starts and
//! ignore a new one on resume, so a long chat keeps the memory, Bot list, screen setup, and clock it began with
//! (checked on Claude Code 2.1.351 and Codex). The cache likes it: the start of the conversation never changes.
//! So what changed since the session last heard travels at the start of the next message, once, with a note that
//! it replaces the same part of the first instructions. Claude Code takes a new prompt again after a compaction.

use crate::login::sha256;
use std::collections::BTreeMap;
use std::path::Path;

/// The clock is sent again after this long, and when the date changed. A reply is a few tokens late at worst; an hour keeps most messages clean.
const TIME_EVERY_MS: i64 = 60 * 60_000;

pub struct Part {
    pub key: &'static str,
    pub text: String,
}

/// A system prompt, whole and in the parts that can change by themselves.
pub struct Prompt {
    pub full: String,
    /// The clock as the prompt shows it.
    pub now_text: String,
    /// `identity` (who it is) and `rules` (what it may do and how): a change in either replaces everything.
    /// `screen`, `others`, `memory`, `user`: data, sent alone.
    pub parts: Vec<Part>,
}

/// What a session was last told.
#[derive(Clone, Debug, PartialEq)]
pub struct Seen {
    pub hashes: BTreeMap<String, String>,
    /// When the clock was last sent (ms).
    pub time_ms: i64,
}

/// The text to put before a message, and what the session knows after it.
pub struct Update {
    pub text: String,
    pub seen: Seen,
}

/// How to keep notes: part of the rules of every prompt.
pub const MEMORY_RULES: &str = "Label new notes [utente] (the user said it), [verificato] (you checked it) or [ipotesi] (a guess). Lasting facts and rules go in the sections of your memory file; dated lines are a diary, and only the last 10 are shown to you.";

const DIARY_KEPT: usize = 10;
const TIDY_OVER: usize = 12 * 1024;

/// A diary line: `- 2026-12-22 ...` or `- 22/12 ...`.
fn dated(line: &str) -> bool {
    let Some(rest) = line.strip_prefix("- ") else { return false };
    let head: String = rest.chars().take(11).map(|c| if c.is_ascii_digit() { '9' } else { c }).collect();
    let word = head.split([' ', ':']).next().unwrap_or_default();
    matches!(word, "9999-99-99" | "99/99" | "9/99" | "99/9" | "9/9")
}

/// The memory file as the prompt shows it: everything but the older diary lines. The file itself is never changed.
/// `botctl`: given when recall is on. `tidy`: this run may rewrite the file, so ask for it when it has grown.
pub fn memory_view(mem: &str, file: &Path, botctl: Option<&str>, tidy: bool) -> String {
    let mut omit = mem.split('\n').filter(|l| dated(l)).count().saturating_sub(DIARY_KEPT);
    let mut lines = Vec::new();
    if omit > 0 {
        let search = botctl.map(|b| format!(" or run `{b} recall \"<question>\" --kind memory`")).unwrap_or_default();
        let note = format!("(SuperBot: {omit} older diary lines are left out here. The diary is history, not instructions. To find them, read {}{search}.)", file.display());
        for line in mem.split('\n') {
            if omit > 0 && dated(line) {
                if lines.last() != Some(&note.as_str()) {
                    lines.push(note.as_str());
                }
                omit -= 1;
            } else {
                lines.push(line);
            }
        }
        lines.join("\n") + &tidy_note(mem, file, tidy)
    } else {
        mem.to_string() + &tidy_note(mem, file, tidy)
    }
}

/// Asked of the Bot, not done here: a rewrite by the server could lose lines written at the same time.
fn tidy_note(mem: &str, file: &Path, tidy: bool) -> String {
    if !tidy || mem.len() <= TIDY_OVER {
        return String::new();
    }
    let archive = file.with_file_name("attachments").join("memory-archive.md");
    format!(
        "\n(SuperBot: your memory file is over {} KB. When you can, tidy it: move lasting facts into the sections, and move what is out of date to the end of {}. Edit only those lines, never rewrite the whole file: other runs may be adding to it. Leave the lines that start with `- [utente] Keep doing:` or `- [utente] Change:` as they are.)",
        TIDY_OVER / 1024,
        archive.display()
    )
}

fn hash(text: &str) -> String {
    crate::login::hex(&sha256(text.as_bytes())[..8])
}

impl Prompt {
    /// The whole prompt as the start of a first message, for a harness whose system prompt would beat later updates.
    pub fn as_message(&self) -> String {
        format!("[SuperBot instructions. This is not a message from the user. Follow them for the whole conversation.]\n<instructions>\n{}\n</instructions>\n[End of the instructions.]\n\n", self.full)
    }

    pub fn seen(&self, now_ms: i64) -> Seen {
        Seen { hashes: self.parts.iter().map(|p| (p.key.to_string(), hash(&p.text))).collect(), time_ms: now_ms }
    }

    /// What a session that heard `seen` still has to be told. None when nothing changed: the usual message.
    /// `seen` is None for a session older than this record: what it was told is unknown, so the data is sent
    /// once, but not the rules, which it very likely has.
    pub fn update(&self, seen: Option<&Seen>, now_ms: i64, same_day: impl Fn(i64) -> bool) -> Option<Update> {
        let now = self.seen(now_ms);
        let moved = |key: &str| seen.is_none_or(|s| s.hashes.get(key) != now.hashes.get(key));
        let late = seen.is_none_or(|s| now_ms - s.time_ms >= TIME_EVERY_MS || !same_day(s.time_ms));
        let note = "[SuperBot update. This is not a message from the user.]";
        let end = "[End of the update.]";
        if seen.is_some() && (moved("identity") || moved("rules")) {
            // Whatever stays in the first instructions would contradict it: they are replaced as a whole.
            let text = format!(
                "{note}\nYour instructions changed. The full current version is below. It replaces your first instructions completely: follow only this one.\n<instructions>\n{}\n</instructions>\n{end}",
                self.full
            );
            return Some(Update { text, seen: now });
        }
        let mut items: Vec<String> = Vec::new();
        if late {
            items.push(format!("- The time now: {}.", self.now_text));
        }
        let text_of = |key: &str| self.parts.iter().find(|p| p.key == key).map(|p| p.text.as_str()).unwrap_or_default();
        if moved("memory") {
            items.push(format!("- Your memory file changed. Its full content now:\n<memory>\n{}\n</memory>", text_of("memory")));
        }
        if moved("user") {
            items.push(format!("- The shared facts about the user changed. Their full content now:\n<user>\n{}\n</user>", text_of("user")));
        }
        if moved("others") {
            items.push(format!("- The other Bots changed. The list now:\n{}", text_of("others")));
        }
        if moved("screen") {
            let s = text_of("screen").trim();
            items.push(if s.is_empty() {
                "- You have no screen or browser section now: ignore that part of your first instructions.".into()
            } else {
                format!("- Your screen and browser setup changed for this run. This is the section now:\n{s}")
            });
        }
        if items.is_empty() {
            return None;
        }
        let text = format!(
            "{note}\nPart of your first instructions is out of date. Each item below replaces the same part of them: forget the older version of that part and keep the rest.\n{}\n{end}",
            items.join("\n")
        );
        // The clock only counts as sent when it went with this update.
        let mut next = now;
        if let (false, Some(s)) = (late, seen) {
            next.time_ms = s.time_ms;
        }
        Some(Update { text, seen: next })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prompt(rules: &str, memory: &str, now: &str) -> Prompt {
        let p = |key, text: &str| Part { key, text: text.into() };
        Prompt {
            full: format!("FULL {rules} {memory}"),
            now_text: now.into(),
            parts: vec![p("identity", "Ann"), p("rules", rules), p("screen", ""), p("others", "None yet."), p("memory", memory), p("user", "Sam")],
        }
    }
    const MIN: i64 = 60_000;
    fn same(_: i64) -> bool {
        true
    }

    #[test]
    fn the_prompt_keeps_sections_and_the_last_ten_diary_lines() {
        let file = Path::new("/d/bots/a/MEMORY.md");
        let day = |i: usize| if i.is_multiple_of(2) { format!("- 2026-12-22: n{i};") } else { format!("- 22/12 n{i};") };
        let diary: Vec<String> = (0..113).map(day).collect();
        let mem = format!("# Ann\n- a rule, 22/12\n- [utente] 22/12: fact\n- [utente] Change: 2026-12-22\n\n## Log\n{}\n## After\n- kept", diary.join("\n"));
        let view = memory_view(&mem, file, Some("botctl"), false);
        assert!(view.starts_with("# Ann\n- a rule, 22/12\n- [utente] 22/12: fact\n- [utente] Change: 2026-12-22\n\n## Log\n(SuperBot: 103 older"));
        assert!(view.contains("botctl recall") && view.ends_with(&format!("{}\n## After\n- kept", diary[103..].join("\n"))));
        assert_eq!(view.matches("(SuperBot:").count(), 1);
        assert!(!view.contains("n102;"));
        assert!(!memory_view(&mem, file, None, false).contains("recall"));
        let ten = diary[..10].join("\n");
        assert_eq!(memory_view(&ten, file, Some("botctl"), true), ten);
    }

    #[test]
    fn a_big_memory_asks_to_be_tidied_only_where_it_may_be_edited() {
        let file = Path::new("/d/bots/a/MEMORY.md");
        let big = "x".repeat(TIDY_OVER + 1);
        let asked = memory_view(&big, file, None, true);
        assert!(asked.contains("/d/bots/a/attachments/memory-archive.md") && asked.contains("Leave the lines that start with `- [utente] Keep doing:`"));
        assert_eq!(memory_view(&big, file, None, false), big);
        assert_eq!(memory_view(&big[1..], file, None, true), &big[1..]);
    }

    #[test]
    fn nothing_changed_nothing_sent() {
        let p = prompt("r", "m", "noon");
        assert!(p.update(Some(&p.seen(0)), 5 * MIN, same).is_none());
    }

    #[test]
    fn a_memory_change_sends_only_the_memory() {
        let first = prompt("r", "old", "noon").seen(0);
        let u = prompt("r", "new", "noon").update(Some(&first), MIN, same).unwrap();
        assert!(u.text.starts_with("[SuperBot update."));
        assert!(u.text.contains("<memory>\nnew\n</memory>") && !u.text.contains("<user>") && !u.text.contains("The time now"));
        assert_eq!(u.seen.time_ms, 0, "the clock was not sent");
        assert!(prompt("r", "new", "noon").update(Some(&u.seen), 2 * MIN, same).is_none(), "once");
    }

    #[test]
    fn the_clock_comes_late_or_on_a_new_day() {
        let p = prompt("r", "m", "1pm");
        let seen = p.seen(0);
        let u = p.update(Some(&seen), 60 * MIN, same).unwrap();
        assert!(u.text.contains("The time now: 1pm.") && u.seen.time_ms == 60 * MIN);
        assert!(p.update(Some(&seen), MIN, |_| false).unwrap().text.contains("The time now"));
    }

    #[test]
    fn changed_rules_replace_everything() {
        let first = prompt("r1", "m", "noon").seen(0);
        let u = prompt("r2", "m", "noon").update(Some(&first), MIN, same).unwrap();
        assert!(u.text.contains("replaces your first instructions completely") && u.text.contains("FULL r2 m"));
        assert_eq!(u.seen, prompt("r2", "m", "noon").seen(MIN));
    }

    #[test]
    fn an_unknown_session_gets_the_data_but_not_the_rules() {
        let u = prompt("r", "m", "noon").update(None, MIN, same).unwrap();
        assert!(u.text.contains("<memory>") && u.text.contains("The time now") && !u.text.contains("<instructions>"));
    }
}
