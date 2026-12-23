// Small, safe Markdown, from the old app.js: escape first, then add formatting. The result goes in {@html}.
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const LI = /^\s*(?:([-*])|(\d+)[.)]) /;
const HEAD = /^\s*(#{1,6}) +(\S.*)$/;
const HR = /^\s*([-*_])(?: *\1){2,} *$/;
const QUOTE = /^\s*&gt; ?/; // the text is escaped already
const CODE = /^\s*\u0000\d+\u0000\s*$/; // stands for a fenced block
const DEPTH = 8; // lists and quotes inside each other: deeper ones stay text, so no text can exhaust the stack
const indent = (l: string) => /^\s*/.exec(l)![0].replace(/\t/g, "    ").length;

function inline(t: string): string {
  return t
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    // One pass for both link forms: a second pass would rescan the first one's href and break out of it.
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, text, url, pre, bare) =>
      text === undefined ? `${pre}<a href="${bare}" target="_blank" rel="noopener">${bare}</a>` : `<a href="${url}" target="_blank" rel="noopener">${text}</a>`);
}

// GFM table: a header row, a |---| row, then rows.
const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
const isRow = (l: string) => /\|/.test(l), isSep = (l: string) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l) && /\|/.test(l);
const tableAt = (ls: string[], i: number) => isRow(ls[i]) && ls[i + 1] !== undefined && isSep(ls[i + 1]) && cells(ls[i]).length === cells(ls[i + 1]).length;
function table(lines: string[]): string {
  const al = cells(lines[1]).map((c: string) => (c.startsWith(":") ? (c.endsWith(":") ? "center" : "left") : c.endsWith(":") ? "right" : ""));
  const cell = (tag: string) => (c: string, i: number) => `<${tag}${al[i] ? ` style="text-align:${al[i]}"` : ""}>${inline(c)}</${tag}>`;
  const row = (l: string, tag: string) => `<tr>${cells(l).slice(0, al.length).map(cell(tag)).join("")}</tr>`;
  return `<div class="table-wrap"><table><thead>${row(lines[0], "th")}</thead><tbody>${lines.slice(2).map((l: string) => row(l, "td")).join("")}</tbody></table></div>`;
}

/** Lines of escaped text as blocks. `li`: inside a list item, whose first text is a span, not a paragraph. */
function render(ls: string[], depth = 0, li = false): string {
  let out = "", para: string[] = [];
  const flush = () => {
    if (!para.length) return;
    const tag = li && !out.endsWith("</span>") ? "span" : "p"; // two spans would run into one line
    out += `<${tag}>${para.map((l) => inline(li ? l.trim() : l)).join("<br>")}</${tag}>`; // text keeps its line breaks (chat style)
    para = [];
  };
  const put = (html: string) => { flush(); out += html; };
  for (let i = 0; i < ls.length; ) {
    const l = ls[i], h = HEAD.exec(l);
    if (!l.trim()) { flush(); i++; }
    else if (CODE.test(l)) { put(l.trim()); i++; }
    else if (tableAt(ls, i)) {
      let end = i + 2;
      while (end < ls.length && isRow(ls[end])) end++;
      put(table(ls.slice(i, end)));
      i = end;
    } else if (h) { const n = Math.min(h[1].length + 2, 6); put(`<h${n}>${inline(h[2].trimEnd().replace(/ #+$/, "").trimEnd())}</h${n}>`); i++; } // the page has its own h1 and h2
    else if (HR.test(l)) { put("<hr>"); i++; }
    else if (depth < DEPTH && QUOTE.test(l)) {
      const from = i;
      while (i < ls.length && QUOTE.test(ls[i])) i++;
      put(`<blockquote>${render(ls.slice(from, i).map((q) => q.replace(QUOTE, "")), depth + 1)}</blockquote>`);
    } else if (depth < DEPTH && LI.test(l)) {
      const [html, end] = list(ls, i, depth);
      put(html);
      i = end;
    } else { para.push(l); i++; }
  }
  flush();
  return out;
}

/** The list that starts at `i`, with what is inside its items, and the line after it. Two spaces more than its first item is inside. */
function list(ls: string[], i: number, depth: number): [string, number] {
  const inner = indent(ls[i]) + 2;
  const items: { ol: boolean; n: string; ls: string[] }[] = [];
  for (; i < ls.length; i++) {
    const l = ls[i], inside = indent(l) >= inner, m = LI.exec(l);
    if (!l.trim()) { // it goes on after an empty line only with something inside the item
      while (i < ls.length && !ls[i].trim()) i++;
      if (i === ls.length || indent(ls[i]) < inner) break;
      items.at(-1)!.ls.push("");
      i--;
      continue;
    }
    if (items.length && !inside && (HR.test(l) || HEAD.test(l) || QUOTE.test(l) || tableAt(ls, i))) break;
    else if (m && !inside || !items.length) { items.push({ ol: !!m![2], n: m![2], ls: [l.slice(m![0].length)] }); continue; }
    items.at(-1)!.ls.push(l);
  }
  let html = "", open = "";
  for (const it of items) {
    const tag = it.ol ? "ol" : "ul";
    if (tag !== open) html += `${open && `</${open}>`}<${tag}${it.ol ? ` start="${+it.n}"` : ""}>`;
    open = tag;
    html += `<li>${render(it.ls, depth + 1, true)}</li>`;
  }
  return [`${html}</${open}>`, i];
}

export function md(src: string): string {
  const blocks: string[] = [];
  // A fenced block in a quote: without the > of its lines.
  const s = esc(src).replace(/(^(?:[ \t]*&gt;)+[ \t]*)?```[^\n]*\n([\s\S]*?)```/gm, (_, q: string | undefined, code: string) => {
    const deep = q?.match(/&gt;/g)!.length;
    return `${q ?? ""}\u0000${blocks.push(deep ? code.replace(new RegExp(`^(?:[ \\t]*&gt;){1,${deep}} ?`, "gm"), "") : code) - 1}\u0000`;
  });
  return render(s.split("\n")).replace(/\u0000(\d+)\u0000/g, (_, i: string) => `<pre><code>${blocks[+i]}</code></pre>`);
}
