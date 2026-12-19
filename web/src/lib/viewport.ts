// iOS: the keyboard shrinks the visual viewport, not the layout one, and Safari scrolls the page up to the field.
// So the app takes the visual viewport's size and position (--vvh, --vvt); the composer stays at the bottom.
export type VV = { height: number; offsetTop: number };

export function vvState(vv: VV, innerHeight: number, base = innerHeight, editing = false) {
  const h = Math.round(vv.height), top = Math.max(0, Math.round(vv.offsetTop));
  // pinch-zoom and the URL bar move less than 120px. Some iPhones resize the layout viewport too (innerHeight drops with
  // vv.height): then only a focused field plus a drop from the tallest window seen says "keyboard".
  return { h, top, kb: innerHeight - h > 120 || (editing && base - Math.min(innerHeight, h) > 120) };
}

/** Last numbers followViewport computed, for the diagnostics panel. */
export const lastVV = { base: 0, kb: false };

const isEditable = (e: Element | null | undefined) => !!e && (/^(TEXTAREA|INPUT)$/.test(e.tagName) || (e as HTMLElement).isContentEditable === true);

export function followViewport(win: Window = window, root: HTMLElement = document.documentElement) {
  const vv = win.visualViewport;
  if (!vv) return () => {};
  let base = 0, width = 0; // tallest window seen at this width; a rotation or resize of the width starts over
  const apply = () => {
    if (win.innerWidth !== width) { width = win.innerWidth; base = 0; }
    base = Math.max(base, win.innerHeight, Math.round(vv.height));
    const s = vvState(vv, win.innerHeight, base, isEditable(win.document?.activeElement));
    lastVV.base = base; lastVV.kb = s.kb;
    // Only while the keyboard is up. Otherwise the CSS falls back to 100dvh: iOS standalone can report a stale or short
    // visualViewport.height at launch, which left a strip under the composer (the box "too high").
    if (s.kb) { root.style.setProperty("--vvh", s.h + "px"); root.style.setProperty("--vvt", s.top + "px"); }
    else { root.style.removeProperty("--vvh"); root.style.removeProperty("--vvt"); }
    root.toggleAttribute("data-kb", s.kb);
  };
  apply();
  vv.addEventListener("resize", apply);
  vv.addEventListener("scroll", apply);
  const later = () => setTimeout(apply); // focusout fires before activeElement changes
  const ev: [string, () => void][] = [["resize", apply], ["orientationchange", later], ["focusin", later], ["focusout", later]];
  for (const [n, f] of ev) win.addEventListener?.(n, f);
  return () => { vv.removeEventListener("resize", apply); vv.removeEventListener("scroll", apply); for (const [n, f] of ev) win.removeEventListener?.(n, f); };
}
