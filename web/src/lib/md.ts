// Small, safe Markdown, from the old app.js: escape first, then add formatting. The result goes in {@html}.
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function md(src: string): string {
  const blocks: string[] = [];
  const s = esc(src).replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code: string) => `\u0000${blocks.push(code) - 1}\u0000`);
  const inline = (t: string) => t
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    // One pass for both link forms: a second pass would rescan the first one's href and break out of it.
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, text, url, pre, bare) =>
      text === undefined ? `${pre}<a href="${bare}" target="_blank" rel="noopener">${bare}</a>` : `<a href="${url}" target="_blank" rel="noopener">${text}</a>`);
  // GFM table: a header row, a |---| row, then rows. Text before and after goes to the normal rules.
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  const isRow = (l: string) => /\|/.test(l), isSep = (l: string) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l) && /\|/.test(l);
  const table = (lines: string[]): string => {
    const al = cells(lines[1]).map((c: string) => (c.startsWith(":") ? (c.endsWith(":") ? "center" : "left") : c.endsWith(":") ? "right" : ""));
    const cell = (tag: string) => (c: string, i: number) => `<${tag}${al[i] ? ` style="text-align:${al[i]}"` : ""}>${inline(c)}</${tag}>`;
    const row = (l: string, tag: string) => `<tr>${cells(l).slice(0, al.length).map(cell(tag)).join("")}</tr>`;
    return `<div class="table-wrap"><table><thead>${row(lines[0], "th")}</thead><tbody>${lines.slice(2).map((l: string) => row(l, "td")).join("")}</tbody></table></div>`;
  };
  const LI = /^\s*(?:([-*])|(\d+)[.)]) /;
  const block = (para: string): string => {
    const lines = para.split("\n");
    const at = lines.findIndex((l: string, i: number) => isRow(l) && lines[i + 1] !== undefined && isSep(lines[i + 1]) && cells(l).length === cells(lines[i + 1]).length);
    if (at >= 0) {
      let end = at + 2;
      while (end < lines.length && isRow(lines[end])) end++;
      return [lines.slice(0, at), null, lines.slice(end)].map((p, i) => i === 1 ? table(lines.slice(at, end)) : p?.length ? block(p.join("\n")) : "").join("");
    }
    if (/^\u0000\d+\u0000$/.test(para.trim())) return para.trim();
    const isCode = (l: string) => /^\u0000\d+\u0000$/.test(l.trim());
    // Lines of one block: text keeps its line breaks (chat style), a fenced-code placeholder stands alone.
    const body = (ls: string[]) => ls.reduce<string[][]>((o, l) => (isCode(l) ? o.push([l.trim()], []) : o.at(-1)!.push(l.trim()), o), [[]])
      .map((g, i) => (i % 2 ? g[0] : g.length ? `<span>${g.map(inline).join("<br>")}</span>` : "")).join("");
    if (lines.some((l) => LI.test(l))) {
      const first = lines.findIndex((l) => LI.test(l));
      const items: { ol: boolean; n: number; ls: string[] }[] = [];
      for (const l of lines.slice(first)) {
        const m = l.match(LI);
        if (m) items.push({ ol: !!m[2], n: +(m[2] ?? 0), ls: [l.slice(m[0].length)] });
        else items.at(-1)!.ls.push(l);
      }
      const lists: { ol: boolean; html: string; start: number }[] = [];
      for (const it of items) {
        const li = `<li>${body(it.ls)}</li>`;
        if (lists.at(-1)?.ol === it.ol) lists.at(-1)!.html += li;
        else lists.push({ ol: it.ol, html: li, start: it.n });
      }
      return (first ? `<p>${lines.slice(0, first).map(inline).join("<br>")}</p>` : "") + lists.map((x) => (x.ol ? `<ol start="${x.start}">${x.html}</ol>` : `<ul>${x.html}</ul>`)).join("");
    }
    const h = para.match(/^#{1,4} (.*)$/);
    if (h && lines.length === 1) return `<p><strong>${inline(h[1])}</strong></p>`;
    return lines.some(isCode) ? body(lines) : `<p>${lines.map(inline).join("<br>")}</p>`;
  };
  return s.split(/\n{2,}/).map(block).join("").replace(/\u0000(\d+)\u0000/g, (_, i: string) => `<pre><code>${blocks[+i]}</code></pre>`);
}
