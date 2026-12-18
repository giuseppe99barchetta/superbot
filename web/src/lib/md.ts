// Small, safe Markdown, from the old app.js: escape first, then add formatting. The result goes in {@html}.
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function md(src: string): string {
  const blocks: string[] = [];
  const s = esc(src).replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code: string) => `\u0000${blocks.push(code) - 1}\u0000`);
  const inline = (t: string) => t
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  // GFM table: a header row, a |---| row, then rows. Text before and after goes to the normal rules.
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  const isRow = (l: string) => /\|/.test(l), isSep = (l: string) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l) && /\|/.test(l);
  const table = (lines: string[]): string => {
    const al = cells(lines[1]).map((c: string) => (c.startsWith(":") ? (c.endsWith(":") ? "center" : "left") : c.endsWith(":") ? "right" : ""));
    const cell = (tag: string) => (c: string, i: number) => `<${tag}${al[i] ? ` style="text-align:${al[i]}"` : ""}>${inline(c)}</${tag}>`;
    const row = (l: string, tag: string) => `<tr>${cells(l).slice(0, al.length).map(cell(tag)).join("")}</tr>`;
    return `<div class="table-wrap"><table><thead>${row(lines[0], "th")}</thead><tbody>${lines.slice(2).map((l: string) => row(l, "td")).join("")}</tbody></table></div>`;
  };
  const block = (para: string): string => {
    const lines = para.split("\n");
    const at = lines.findIndex((l: string, i: number) => isRow(l) && lines[i + 1] !== undefined && isSep(lines[i + 1]) && cells(l).length === cells(lines[i + 1]).length);
    if (at >= 0) {
      let end = at + 2;
      while (end < lines.length && isRow(lines[end])) end++;
      return [lines.slice(0, at), null, lines.slice(end)].map((p, i) => i === 1 ? table(lines.slice(at, end)) : p?.length ? block(p.join("\n")) : "").join("");
    }
    if (/^\u0000\d+\u0000$/.test(para.trim())) return para.trim();
    if (lines.every((l) => /^\s*[-*] /.test(l))) return `<ul>${lines.map((l: string) => `<li>${inline(l.replace(/^\s*[-*] /, ""))}</li>`).join("")}</ul>`;
    if (lines.every((l) => /^\s*\d+[.)] /.test(l))) return `<ol>${lines.map((l: string) => `<li>${inline(l.replace(/^\s*\d+[.)] /, ""))}</li>`).join("")}</ol>`;
    const h = para.match(/^#{1,4} (.*)$/);
    if (h && lines.length === 1) return `<p><strong>${inline(h[1])}</strong></p>`;
    return `<p>${lines.map(inline).join("<br>")}</p>`;
  };
  return s.split(/\n{2,}/).map(block).join("").replace(/\u0000(\d+)\u0000/g, (_, i: string) => `<pre><code>${blocks[+i]}</code></pre>`);
}
