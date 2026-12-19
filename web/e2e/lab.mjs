// /lab (web/public/lab.html) on a phone (390x844, touch): each variant ?v=A..D fills its numbers panel, the resize counters
// stay still (no layout loop) and the row ends at the bottom of the window. Needs `npm run build`; DIST/PW/SHOTS via env.
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const pw = await import(process.env.PW ?? "playwright"); const { chromium } = pw.default ?? pw;
const dist = process.env.DIST ?? new URL("../dist/", import.meta.url).pathname;
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0], f = path.join(dist, u === "/lab" ? "lab.html" : u);
  fs.readFile(f, (e, d) => e ? r.writeHead(404).end() : r.writeHead(200, { "content-type": f.endsWith(".html") ? "text/html" : "text/javascript" }).end(d));
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/lab`;
let fails = 0; const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) fails++; };
const br = await chromium.launch();
for (const v of ["A", "B", "C", "D"]) {
  const p = await (await br.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
  await p.goto(`${url}?v=${v}`); await p.waitForTimeout(1000);
  const s = await p.evaluate(() => ({ out: document.getElementById("out").textContent, v: document.documentElement.dataset.v,
    row: document.getElementById("row").getBoundingClientRect().bottom, h: innerHeight, scroll: document.documentElement.scrollHeight - innerHeight }));
  ok(s.v === v && s.out.includes(`variante ${v}`) && s.out.includes("[avvio]") && s.out.includes("[+500ms]") && /dvh \d/.test(s.out), `${v}: panel filled`);
  ok(v !== "B" || /B base \d+/.test(s.out), `${v}: B numbers when B`);
  const [, rz, vrz] = s.out.match(/\[ora\][\s\S]*?resize (\d+)\s+vv resize (\d+)/).map(Number);
  ok(rz < 3 && vrz < 3, `${v}: resize ${rz}, vv resize ${vrz} after 1s`);
  ok(Math.abs(s.row - s.h) < 1, `${v}: row bottom ${s.row} = innerHeight ${s.h}`);
  ok(v === "D" || s.scroll <= 0, `${v}: no page scroll (${s.scroll})`);
  await p.locator("#field").focus(); await p.waitForTimeout(700); await p.locator("#field").blur(); await p.waitForTimeout(700);
  const out = await p.locator("#out").textContent();
  ok(out.includes("[focus +600ms]") && out.includes("[blur +600ms]") && out.includes("focus input#field"), `${v}: focus/blur samples`);
  const pick = (await p.locator("#copy").count()) === 1; ok(pick, `${v}: Copia numeri button`);
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/lab-${v}.png` });
}
await br.close(); srv.close();
console.log(fails ? `${fails} FAIL` : "all ok"); process.exit(fails ? 1 : 0);
