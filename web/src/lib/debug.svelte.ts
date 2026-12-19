import { lastVV } from "./viewport.ts";
// Hidden layout diagnostics (Settings → Diagnostics, or ?debug=1). Off by default, never saved, nothing leaves the page.
export const debug = $state({ on: typeof location !== "undefined" && new URLSearchParams(location.search).get("debug") === "1" });

const px = (n: number | undefined) => (n === undefined ? "n/a" : String(Math.round(n * 10) / 10));
const box = (e: Element | null | undefined) => {
  if (!e) return "none";
  const r = e.getBoundingClientRect();
  return `top ${px(r.top)}  bottom ${px(r.bottom)}  h ${px(r.height)}`;
};

/** The numbers behind "the box sits too high": viewports, safe areas (measured through env()), CSS vars and the key boxes. */
export function snapshot(win: Window = window, doc: Document = document): string {
  const vv = win.visualViewport, root = doc.documentElement;
  const probe = doc.createElement("div"); // env() only resolves inside CSS: measure it as padding
  probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)";
  doc.body.append(probe);
  const cs = win.getComputedStyle(probe), safeT = parseFloat(cs.paddingTop) || 0, safeB = parseFloat(cs.paddingBottom) || 0;
  probe.remove();
  const msgs = doc.querySelectorAll(".messages .msg"), composer = doc.querySelector(".composer");
  const bottom = composer?.getBoundingClientRect().bottom;
  const standalone = win.matchMedia("(display-mode: standalone)").matches || (win.navigator as { standalone?: boolean }).standalone === true;
  return [
    `innerHeight ${win.innerHeight}  innerWidth ${win.innerWidth}`,
    `vv.height ${px(vv?.height)}  offsetTop ${px(vv?.offsetTop)}  scale ${px(vv?.scale)}`,
    `screen.height ${win.screen.height}  standalone ${standalone}`,
    `safe-area top ${safeT}  bottom ${safeB}`,
    `--vvh ${root.style.getPropertyValue("--vvh") || "(unset)"}  --vvt ${root.style.getPropertyValue("--vvt") || "(unset)"}  data-kb ${root.hasAttribute("data-kb")}`,
    `baseline ${lastVV.base}  kb computed ${lastVV.kb}  fullh ${lastVV.fullh || "(unset)"}`,
    `body    ${box(doc.body)}`,
    `dock    ${box(doc.querySelector(".dock"))}`,
    `composer ${box(composer)}`,
    `last msg ${box(msgs[msgs.length - 1])}`,
    `gap composer→bottom: layout ${px(bottom === undefined ? undefined : win.innerHeight - bottom)}  visual ${px(bottom === undefined || !vv ? undefined : vv.offsetTop + vv.height - bottom)}  screen ${px(bottom === undefined ? undefined : win.screen.height - bottom)}`,
  ].join("\n");
}
