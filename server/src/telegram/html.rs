//! Bots write Markdown; Telegram shows a small HTML subset (parse_mode HTML): b, i, s, code, pre,
//! a, blockquote. Everything else becomes text, escaped: no HTML from a Bot gets through as HTML.

use pulldown_cmark::{CodeBlockKind, Event, Options, Parser, Tag, TagEnd};

/// Telegram's limit, in UTF-16 units. It counts the text after parsing; counting tags too is safer.
const MAX_LEN: usize = 4096;
/// Longer links are shown as text: a tag must always fit in a part with room to spare.
const MAX_URL: usize = 1000;

pub fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// What the user sees of our HTML: the text without tags, unescaped.
pub fn plain(html: &str) -> String {
    let text: String = tokens(html).into_iter().filter(|t| !t.starts_with('<')).collect();
    text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&amp;", "&")
}

/// Ends a block: a blank line, or one line break inside a list.
fn end_block(out: &mut String, in_list: bool) {
    out.truncate(out.trim_end_matches('\n').len());
    out.push_str(if in_list { "\n" } else { "\n\n" });
}

fn new_line(out: &mut String) {
    if !out.is_empty() && !out.ends_with('\n') && !out.ends_with("<blockquote>") {
        out.push('\n');
    }
}

/// A table as aligned text, in a <pre> block: Telegram has no tables.
fn grid(rows: &[Vec<String>]) -> String {
    let cols = rows.iter().map(Vec::len).max().unwrap_or(0);
    let width = |c: usize| rows.iter().filter_map(|r| r.get(c)).map(|s| s.chars().count()).max().unwrap_or(0);
    let widths: Vec<usize> = (0..cols).map(width).collect();
    let line = |r: &Vec<String>| {
        let cells = widths.iter().enumerate().map(|(c, w)| format!("{:w$}", r.get(c).map_or("", |s| s.as_str())));
        cells.collect::<Vec<_>>().join(" | ").trim_end().to_string()
    };
    let mut lines: Vec<String> = rows.iter().map(line).collect();
    if lines.len() > 1 {
        lines.insert(1, widths.iter().map(|w| "-".repeat(*w)).collect::<Vec<_>>().join("-+-"));
    }
    format!("<pre>{}</pre>", escape(&lines.join("\n")))
}

pub fn to_html(md: &str) -> String {
    let mut out = String::new();
    let mut lists: Vec<Option<u64>> = Vec::new();
    let mut links: Vec<bool> = Vec::new();
    let mut table: Option<Vec<Vec<String>>> = None;
    let mut quotes = 0; // Telegram can't nest quotes: only the outer one is a tag
    let mut fenced = false; // the open code block has a language, so a <code> inside
    let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    for event in Parser::new_ext(md, options) {
        if let Some(rows) = table.as_mut() {
            match event {
                Event::End(TagEnd::Table) => {
                    out.push_str(&grid(rows));
                    end_block(&mut out, !lists.is_empty());
                    table = None;
                }
                Event::Start(Tag::TableHead | Tag::TableRow) => rows.push(Vec::new()),
                Event::Start(Tag::TableCell) => rows.last_mut().into_iter().for_each(|r| r.push(String::new())),
                Event::Text(t) | Event::Code(t) | Event::Html(t) | Event::InlineHtml(t) => {
                    if let Some(cell) = rows.last_mut().and_then(|r| r.last_mut()) {
                        cell.push_str(&t.replace('\n', " "));
                    }
                }
                _ => {}
            }
            continue;
        }
        match event {
            Event::Start(Tag::Table(_)) => table = Some(Vec::new()),
            Event::Start(Tag::Heading { .. } | Tag::Strong) => out.push_str("<b>"),
            Event::End(TagEnd::Heading(_)) => {
                out.push_str("</b>");
                end_block(&mut out, !lists.is_empty());
            }
            Event::End(TagEnd::Strong) => out.push_str("</b>"),
            Event::Start(Tag::Emphasis) => out.push_str("<i>"),
            Event::End(TagEnd::Emphasis) => out.push_str("</i>"),
            Event::Start(Tag::Strikethrough) => out.push_str("<s>"),
            Event::End(TagEnd::Strikethrough) => out.push_str("</s>"),
            Event::End(TagEnd::Paragraph | TagEnd::HtmlBlock) => end_block(&mut out, !lists.is_empty()),
            Event::Start(Tag::BlockQuote(_)) => {
                new_line(&mut out);
                quotes += 1;
                if quotes == 1 {
                    out.push_str("<blockquote>");
                }
            }
            Event::End(TagEnd::BlockQuote(_)) => {
                out.truncate(out.trim_end_matches('\n').len());
                quotes -= 1;
                if quotes == 0 {
                    out.push_str("</blockquote>");
                }
                end_block(&mut out, !lists.is_empty());
            }
            Event::Start(Tag::CodeBlock(kind)) => {
                new_line(&mut out);
                let lang = match kind {
                    CodeBlockKind::Fenced(info) => info.split_whitespace().next().unwrap_or("").to_string(),
                    CodeBlockKind::Indented => String::new(),
                };
                fenced = !lang.is_empty() && lang.chars().all(|c| c.is_ascii_alphanumeric() || "+-_#.".contains(c));
                if fenced {
                    out.push_str(&format!("<pre><code class=\"language-{lang}\">"));
                } else {
                    out.push_str("<pre>");
                }
            }
            Event::End(TagEnd::CodeBlock) => {
                out.truncate(out.trim_end_matches('\n').len());
                out.push_str(if fenced { "</code></pre>" } else { "</pre>" });
                end_block(&mut out, !lists.is_empty());
            }
            Event::Start(Tag::List(start)) => {
                new_line(&mut out);
                lists.push(start);
            }
            Event::End(TagEnd::List(_)) => {
                lists.pop();
                end_block(&mut out, !lists.is_empty());
            }
            Event::Start(Tag::Item) => {
                new_line(&mut out);
                out.push_str(&"  ".repeat(lists.len().saturating_sub(1)));
                match lists.last_mut() {
                    Some(Some(n)) => {
                        out.push_str(&format!("{n}. "));
                        *n += 1;
                    }
                    _ => out.push_str("- "),
                }
            }
            Event::End(TagEnd::Item) => {
                out.truncate(out.trim_end_matches('\n').len());
                out.push('\n');
            }
            Event::Start(Tag::Link { dest_url, .. } | Tag::Image { dest_url, .. }) => {
                let url = dest_url.to_ascii_lowercase();
                let ok = (url.starts_with("http://") || url.starts_with("https://")) && dest_url.len() <= MAX_URL;
                if ok {
                    out.push_str(&format!("<a href=\"{}\">", escape(&dest_url).replace('"', "&quot;")));
                }
                links.push(ok);
            }
            Event::End(TagEnd::Link | TagEnd::Image) => {
                if links.pop() == Some(true) {
                    out.push_str("</a>");
                }
            }
            Event::Code(t) => out.push_str(&format!("<code>{}</code>", escape(&t))),
            Event::Text(t) | Event::Html(t) | Event::InlineHtml(t) | Event::FootnoteReference(t) | Event::InlineMath(t) | Event::DisplayMath(t) => {
                out.push_str(&escape(&t))
            }
            Event::SoftBreak | Event::HardBreak => out.push('\n'),
            Event::Rule => {
                new_line(&mut out);
                out.push_str("――――――――");
                end_block(&mut out, !lists.is_empty());
            }
            Event::TaskListMarker(done) => out.push_str(if done { "[x] " } else { "[ ] " }),
            _ => {}
        }
    }
    // An image without alt text, a lone link definition, a comment: the rendering shows nothing,
    // so the Markdown goes as written rather than not at all.
    if plain(&out).trim().is_empty() {
        return escape(md.trim());
    }
    out.trim_end().to_string()
}

/// Tags, entities and single characters: what a cut must not break.
fn tokens(html: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < html.len() {
        let c = html[i..].chars().next().unwrap();
        let end = match c {
            '<' => html[i..].find('>').map_or(i + 1, |e| i + e + 1),
            '&' => html[i..].find(';').filter(|e| *e <= 6).map_or(i + 1, |e| i + e + 1),
            _ => i + c.len_utf8(),
        };
        out.push(&html[i..end]);
        i = end;
    }
    out
}

/// Open tags after this token.
fn apply<'a>(open: &mut Vec<&'a str>, token: &'a str) {
    if token.starts_with("</") {
        open.pop();
    } else if token.starts_with('<') {
        open.push(token);
    }
}

fn closing(open: &[&str]) -> String {
    open.iter().rev().map(|t| format!("</{}>", t[1..].split([' ', '>']).next().unwrap_or(""))).collect()
}

/// Cuts HTML into parts of at most MAX_LEN UTF-16 units, at the end of a line, else of a word,
/// in the second half when there is one. Tags open at a cut are closed there and opened again in
/// the next part, so each part is valid on its own.
pub fn split(html: &str) -> Vec<String> {
    let units = |s: &str| s.encode_utf16().count();
    let tokens = tokens(html);
    let (mut out, mut open, mut i): (Vec<String>, Vec<&str>, usize) = (Vec::new(), Vec::new(), 0);
    while i < tokens.len() {
        // How far it fits, and the best cut on the way.
        let (mut stack, mut size, mut j) = (open.clone(), units(&open.concat()), i);
        let (mut line, mut word) = (None, None);
        while j < tokens.len() {
            let mut next = stack.clone();
            apply(&mut next, tokens[j]);
            if size + units(tokens[j]) + units(&closing(&next)) > MAX_LEN {
                break;
            }
            (stack, size, j) = (next, size + units(tokens[j]), j + 1);
            if size * 2 >= MAX_LEN {
                match tokens[j - 1] {
                    "\n" => line = Some(j),
                    " " => word = Some(j),
                    _ => {}
                }
            }
        }
        let end = if j == tokens.len() { j } else { line.or(word).unwrap_or(j).max(i + 1) };
        let mut part = open.concat();
        for t in &tokens[i..end] {
            apply(&mut open, t);
            part.push_str(t);
        }
        part.push_str(&closing(&open));
        out.push(part);
        i = end;
    }
    out.into_iter().filter(|p| !plain(p).trim().is_empty()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_becomes_telegram_html() {
        let cases = [
            ("**bold** and __bold__", "<b>bold</b> and <b>bold</b>"),
            ("*it* and _it_", "<i>it</i> and <i>it</i>"),
            ("~~gone~~", "<s>gone</s>"),
            ("use `a<b>` now", "use <code>a&lt;b&gt;</code> now"),
            ("```rust\nfn main() {}\n```", "<pre><code class=\"language-rust\">fn main() {}</code></pre>"),
            ("```\nx < 1\n```", "<pre>x &lt; 1</pre>"),
            ("```bad\"lang\nx\n```", "<pre>x</pre>"),
            ("# Title\n\ntext", "<b>Title</b>\n\ntext"),
            ("### Small", "<b>Small</b>"),
            ("- one\n- two\n  - deep", "- one\n- two\n  - deep"),
            ("3. three\n4. four", "3. three\n4. four"),
            ("- [x] done", "- [x] done"),
            ("[site](https://e.com/?a=1&b=\"2\")", "<a href=\"https://e.com/?a=1&amp;b=&quot;2&quot;\">site</a>"),
            ("[bad](javascript:alert(1))", "bad"),
            ("[file](file:///etc/passwd)", "file"),
            ("<b>hi</b> & <script>x</script>", "&lt;b&gt;hi&lt;/b&gt; &amp; &lt;script&gt;x&lt;/script&gt;"),
            ("a < b > c & d", "a &lt; b &gt; c &amp; d"),
            ("**not closed and *nor this", "**not closed and *nor this"),
            ("snake_case_name", "snake_case_name"),
            ("> quoted\n> more", "<blockquote>quoted\nmore</blockquote>"),
            ("a\n\n---\n\nb", "a\n\n――――――――\n\nb"),
        ];
        for (md, html) in cases {
            assert_eq!(to_html(md), html, "{md}");
        }
    }

    #[test]
    fn tables_are_aligned_text() {
        let md = "| Name | N |\n|---|---|\n| a<b | **10** |\n| long name | 2 |";
        assert_eq!(to_html(md), "<pre>Name      | N\n----------+---\na&lt;b       | 10\nlong name | 2</pre>");
        assert_eq!(to_html(&format!("before\n\n{md}\n\nafter")).matches("\n\n").count(), 2);
    }

    #[test]
    fn plain_is_what_the_user_sees() {
        assert_eq!(plain(&to_html("**a** <b> & `c`\n[l](https://x.y/?q=\"1\")")), "a <b> & c\nl");
    }

    #[test]
    fn parts_fit_and_keep_everything() {
        let units = |s: &str| s.encode_utf16().count();
        assert_eq!(split("hello"), ["hello"]);
        assert!(split("  ").is_empty());
        let text: String = "x".repeat(10_000);
        let parts = split(&text);
        assert_eq!(parts.iter().map(|p| units(p)).collect::<Vec<_>>(), [4096, 4096, 1808]);
        // Emoji take two units: never cut in half, never over the limit.
        let text = "😀".repeat(3000);
        let parts = split(&text);
        assert!(parts.iter().all(|p| units(p) <= MAX_LEN));
        assert_eq!(parts.concat(), text);
        // At a word end when there is one, at a line end before that.
        let text = format!("{} {}", "a".repeat(3000), "b".repeat(3000));
        assert_eq!(split(&text), [format!("{} ", "a".repeat(3000)), "b".repeat(3000)]);
        let text = format!("{}\n{} {}", "a".repeat(2500), "b".repeat(1000), "c".repeat(1000));
        assert_eq!(split(&text)[0], format!("{}\n", "a".repeat(2500)));
        // Entities stay whole.
        let parts = split(&"&amp;".repeat(1000));
        assert!(parts.iter().all(|p| units(p) <= MAX_LEN && p.matches("&amp;").count() * 5 == p.len()), "{:?}", parts.iter().map(|p| p.len()).collect::<Vec<_>>());
    }

    /// The review's case: an image with no alt text rendered to nothing and the answer was lost.
    #[test]
    fn markdown_with_nothing_visible_is_sent_as_written() {
        assert_eq!(split(&to_html("![](https://example.org/a.png)")), ["![](https://example.org/a.png)"]);
        assert_eq!(split(&to_html("[doc]: https://example.org")), ["[doc]: https://example.org"]);
        assert_eq!(split(&to_html("<!-- a < b -->")), ["&lt;!-- a &lt; b --&gt;"]);
    }

    fn balanced(p: &str) -> bool {
        let mut open: Vec<&str> = Vec::new();
        for t in tokens(p) {
            if let Some(name) = t.strip_prefix("</") {
                match open.pop() {
                    Some(top) if top.starts_with(&format!("<{}", name.trim_end_matches('>'))) => {}
                    _ => return false,
                }
            } else if t.starts_with('<') {
                open.push(t);
            }
        }
        open.is_empty()
    }

    #[test]
    fn pathological_markdown_always_gives_valid_parts() {
        let squash = |s: &str| s.split_whitespace().collect::<String>();
        let deep_quote = format!("{} deep", "> ".repeat(300));
        let deep_list: String = (0..100).map(|i| format!("{}- level {i}\n", "  ".repeat(i))).collect();
        let deep_emph = format!("{}x{}", "*_".repeat(200), "_*".repeat(200));
        let deep_link = format!("{}x{}", "[".repeat(200), "](https://e.com)".repeat(200));
        let inputs = [
            "![](https://example.org/a.png)".to_string(),
            "![](https://example.org/a.png)\n![]()".into(),
            "text ![](https://example.org/a.png)".into(),
            "[doc]: https://example.org".into(),
            "[](https://example.org)".into(),
            "[]()".into(),
            "<span>a</span> <b></b>".into(),
            "<b>   </b>".into(),
            "<div>\n\n</div>".into(),
            "<!-- comment -->".into(),
            "<!---->".into(),
            "---".into(),
            "***\n\n___\n\n- - -".into(),
            "```\n```".into(),
            "> ".into(),
            "-".into(),
            "1.".into(),
            "#".into(),
            "**".into(),
            "``".into(),
            "&amp; &lt; &#65; &#x1F600; &nbsp; &bogus;".into(),
            "| |\n|-|\n| |".into(),
            "| a |\n|---|".into(),
            "\u{0}\u{1}\u{7}\u{8}\u{1b}[31m\u{7f}".into(),
            "😀🎉👍🏽👨‍👩‍👧".into(),
            "😀".repeat(3000),
            "x".repeat(10_000),
            "&".repeat(10_000),
            "<".repeat(10_000),
            format!("`{}`", "y".repeat(10_000)),
            format!("**{}**", "z".repeat(10_000)),
            format!("[{}](https://e.com)", "w".repeat(10_000)),
            format!("```rust\n{}\n```", "v".repeat(10_000)),
            format!("| {} |\n|---|\n| a |", "c".repeat(5000)),
            deep_quote,
            deep_list,
            deep_emph,
            deep_link,
        ];
        for md in &inputs {
            let html = to_html(md);
            let parts = split(&html);
            let name = md.chars().take(40).collect::<String>();
            assert!(!parts.is_empty(), "no parts for {name:?}");
            for p in &parts {
                assert!(!plain(p).trim().is_empty(), "empty part for {name:?}");
                assert!(p.encode_utf16().count() <= MAX_LEN, "too long for {name:?}");
                assert!(balanced(p), "unbalanced for {name:?}: {p:.200}");
            }
            let seen: String = parts.iter().map(|p| plain(p)).collect();
            assert_eq!(squash(&seen), squash(&plain(&html)), "text lost for {name:?}");
            // The input's text survives the rendering: every letter and digit, in order, link targets aside.
            let letters = |s: &str| s.chars().filter(|c| c.is_alphanumeric()).collect::<String>();
            let without_urls = md.split("https://e.com").collect::<String>();
            if !md.contains("example.org") && !md.contains("&") && !md.contains("```rust") {
                let shown = letters(&seen);
                let mut shown = shown.chars();
                assert!(letters(&without_urls).chars().all(|c| shown.any(|s| s == c)), "letters lost for {name:?}");
            }
        }
    }

    #[test]
    fn a_cut_inside_a_code_block_closes_and_reopens_it() {
        let code: String = (0..400).map(|i| format!("let line_{i} = {i}; // < & >\n")).collect();
        let html = to_html(&format!("**Intro**\n\n```python\n{code}```\n\nafter"));
        let parts = split(&html);
        assert!(parts.len() > 1);
        for p in &parts {
            assert!(p.encode_utf16().count() <= MAX_LEN);
            // Each part is balanced on its own.
            let mut open = Vec::new();
            for t in tokens(p) {
                if let Some(name) = t.strip_prefix("</") {
                    let top: &str = open.pop().expect("closing without opening");
                    assert!(top.starts_with(&format!("<{}", name.trim_end_matches('>'))), "{top} vs {t}");
                } else if t.starts_with('<') {
                    open.push(t);
                }
            }
            assert!(open.is_empty(), "left open: {open:?}");
        }
        assert!(parts[1].starts_with("<pre><code class=\"language-python\">"));
        assert!(parts[0].ends_with("</code></pre>"));
        // Nothing lost: the text is the same once tags are gone.
        assert_eq!(parts.iter().map(|p| plain(p)).collect::<String>(), plain(&html));
    }
}
