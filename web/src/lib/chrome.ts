// Colour of what is under the status bar (iOS standalone: apple-mobile-web-app-status-bar-style black-translucent, bar transparent): follows the background of the view on screen (list, chat, panel, Settings),
// in the page itself (--chrome, used by body) and in <meta name=theme-color>. Light/dark/auto come out of the computed colour.
const cx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });

/** Any CSS colour (oklch included) as #rrggbb, through a canvas pixel; null if the browser can't parse it. */
function hex(css: string) {
  if (!cx) return null;
  cx.clearRect(0, 0, 1, 1); cx.fillStyle = "#000"; cx.fillStyle = css; cx.fillRect(0, 0, 1, 1);
  const [r, g, b] = cx.getImageData(0, 0, 1, 1).data;
  return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
}

export function syncChrome() {
  const phone = matchMedia("(max-width: 720px)").matches, app = document.querySelector<HTMLElement>(".app");
  const pane = app && (phone ? ({ list: ".side", main: ".main", panel: ".panel" } as Record<string, string>)[app.dataset.view ?? "main"] : ".main");
  const el = (phone && document.querySelector<HTMLElement>("dialog.dialog[open]")) || (pane && app?.querySelector<HTMLElement>(`:scope > ${pane}`));
  const c = el && hex(getComputedStyle(el).backgroundColor);
  if (!c) return;
  document.documentElement.style.setProperty("--chrome", c);
  // iOS black-translucent: the status-bar text is always white, so a light view gets a dark band in the safe area (ui-b.css)
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  document.documentElement.toggleAttribute("data-light-chrome", 0.2126 * r + 0.7152 * g + 0.0722 * b > 128);
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => { if (m.content !== c) m.content = c; });
}

export function followChrome() {
  let q = 0;
  const later = () => { cancelAnimationFrame(q); q = requestAnimationFrame(syncChrome); };
  const mo = new MutationObserver(later); // "content" of color-scheme: Settings changed the theme (our own theme-color writes only when the colour changed)
  mo.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["data-view", "open", "content"] });
  mo.observe(document.getElementById("app")!, { childList: true }); // the app mounts after login
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", later);
  matchMedia("(max-width: 720px)").addEventListener("change", later);
  later();
}
