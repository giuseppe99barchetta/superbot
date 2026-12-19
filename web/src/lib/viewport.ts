// Keyboard detection only: sets data-kb on <html>, which trims the dock's bottom padding (the keyboard covers the home bar).
// It never writes sizes: the layout is plain CSS (ui.css, html/body 100%), and the iOS keyboard resizes the layout viewport.
// Writing heights from resize listeners caused the iPhone cut and bounce loop (#2881, #2904).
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
    const { kb } = vvState(vv, win.innerHeight, base, isEditable(win.document?.activeElement));
    lastVV.base = base; lastVV.kb = kb;
    if (root.hasAttribute("data-kb") !== kb) root.toggleAttribute("data-kb", kb);
  };
  apply();
  vv.addEventListener("resize", apply);
  // focusout fires before activeElement changes; after the keyboard closes iOS can keep stale sizes for a few frames
  const later = () => { setTimeout(apply); setTimeout(apply, 300); };
  const ev: [string, () => void][] = [["resize", apply], ["orientationchange", later], ["focusin", later], ["focusout", later], ["pageshow", later]];
  for (const [n, f] of ev) win.addEventListener?.(n, f);
  return () => { vv.removeEventListener("resize", apply); for (const [n, f] of ev) win.removeEventListener?.(n, f); };
}
