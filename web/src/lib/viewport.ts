// iOS: the keyboard shrinks the visual viewport, not the layout one, and Safari scrolls the page up to the field.
// So the app takes the visual viewport's size and position (--vvh, --vvt); the composer stays at the bottom.
export type VV = { height: number; offsetTop: number };

export function vvState(vv: VV, innerHeight: number, base = innerHeight, editing = false) {
  const h = Math.round(vv.height), top = Math.max(0, Math.round(vv.offsetTop));
  // pinch-zoom and the URL bar move less than 120px. Some iPhones resize the layout viewport too (innerHeight drops with
  // vv.height): then only a focused field plus a drop from the tallest window seen says "keyboard".
  return { h, top, kb: innerHeight - h > 120 || (editing && base - Math.min(innerHeight, h) > 120) };
}

export type Screen = { innerHeight: number; innerWidth: number; vvHeight: number; screenWidth: number; screenHeight: number };

// iOS standalone black-translucent: innerHeight, 100dvh and visualViewport.height are short by the status bar (WebKit 313800),
// so fixed inset:0 stops ~59px above the screen edge. Portrait, keyboard closed: the full height is screen.height.
// Returns 0 (leave the CSS alone) elsewhere; the 40..80px window keeps Android, desktop and Safari tabs out (difference 0 or bigger).
export function fullH(s: Screen, iosStandalone: boolean, kb: boolean) {
  if (!iosStandalone || kb || s.innerWidth !== s.screenWidth) return 0; // landscape: iOS keeps screen.width = portrait width
  const d = s.screenHeight - Math.max(s.innerHeight, Math.round(s.vvHeight));
  return d >= 40 && d <= 80 ? s.screenHeight : 0;
}

const iosStandalone = (win: Window) => (win.navigator as { standalone?: boolean } | undefined)?.standalone === true ||
  (!!win.matchMedia?.("(display-mode: standalone)").matches && /iP(hone|ad|od)/.test(win.navigator?.userAgent ?? ""));

/** Last numbers followViewport computed, for the diagnostics panel. */
export const lastVV = { base: 0, kb: false, fullh: 0 };

const isEditable = (e: Element | null | undefined) => !!e && (/^(TEXTAREA|INPUT)$/.test(e.tagName) || (e as HTMLElement).isContentEditable === true);

export function followViewport(win: Window = window, root: HTMLElement = document.documentElement) {
  const vv = win.visualViewport;
  if (!vv) return () => {};
  let base = 0, width = 0; // tallest window seen at this width; a rotation or resize of the width starts over
  const apply = () => {
    if (win.innerWidth !== width) { width = win.innerWidth; base = 0; }
    base = Math.max(base, win.innerHeight, Math.round(vv.height));
    const s = vvState(vv, win.innerHeight, base, isEditable(win.document?.activeElement));
    const fh = win.screen ? fullH({ innerHeight: win.innerHeight, innerWidth: win.innerWidth, vvHeight: vv.height, screenWidth: win.screen.width, screenHeight: win.screen.height }, iosStandalone(win), s.kb) : 0;
    lastVV.base = base; lastVV.kb = s.kb; lastVV.fullh = fh;
    // --vvh only while the keyboard is up: iOS standalone with black-translucent reports visualViewport.height (and 100dvh)
    // short by the status bar, so without a keyboard the CSS fills the layout viewport instead (the box "too high").
    // --vvt always: that short visual viewport can still pan, and fixed views would slide under the status bar.
    if (s.kb) root.style.setProperty("--vvh", s.h + "px"); else root.style.removeProperty("--vvh");
    if (fh) root.style.setProperty("--fullh", fh + "px"); else root.style.removeProperty("--fullh");
    root.style.setProperty("--vvt", s.top + "px");
    root.toggleAttribute("data-kb", s.kb);
  };
  apply();
  vv.addEventListener("resize", apply);
  vv.addEventListener("scroll", apply);
  // focusout fires before activeElement changes; after the keyboard closes iOS can keep stale sizes for a few frames
  const later = () => { setTimeout(apply); setTimeout(apply, 300); };
  const ev: [string, () => void][] = [["resize", apply], ["orientationchange", later], ["focusin", later], ["focusout", later], ["pageshow", later]];
  for (const [n, f] of ev) win.addEventListener?.(n, f);
  return () => { vv.removeEventListener("resize", apply); vv.removeEventListener("scroll", apply); for (const [n, f] of ev) win.removeEventListener?.(n, f); };
}
