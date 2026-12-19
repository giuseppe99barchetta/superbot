// iOS: the keyboard shrinks the visual viewport, not the layout one, and Safari scrolls the page up to the field.
// So the app takes the visual viewport's size and position (--vvh, --vvt); the composer stays at the bottom.
export type VV = { height: number; offsetTop: number };

export function vvState(vv: VV, innerHeight: number) {
  const h = Math.round(vv.height), top = Math.max(0, Math.round(vv.offsetTop));
  return { h, top, kb: innerHeight - h > 120 }; // pinch-zoom and the URL bar move less than 120px
}

export function followViewport(win: Window = window, root: HTMLElement = document.documentElement) {
  const vv = win.visualViewport;
  if (!vv) return () => {};
  const apply = () => {
    const s = vvState(vv, win.innerHeight);
    root.style.setProperty("--vvh", s.h + "px");
    root.style.setProperty("--vvt", s.top + "px");
    root.toggleAttribute("data-kb", s.kb);
  };
  apply();
  vv.addEventListener("resize", apply);
  vv.addEventListener("scroll", apply);
  return () => { vv.removeEventListener("resize", apply); vv.removeEventListener("scroll", apply); };
}
