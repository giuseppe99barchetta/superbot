// Files on the clipboard (a screenshot, a copied file) become attachments; text always stays text.
const pad = (n: number) => String(n).padStart(2, "0");

/** The files a paste carries, or [] to let the browser paste as usual. A clipboard image has no real name ("image.png"): it gets the time. */
export function pastedFiles(dt: { types: readonly string[]; files: ArrayLike<File> } | null, now = new Date()): File[] {
  if (!dt || dt.types.includes("text/plain")) return []; // e.g. a spreadsheet cell comes as text plus a picture of it
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return Array.from(dt.files).map((f, i) =>
    f.type.startsWith("image/") && /^image\.\w+$/i.test(f.name) ? new File([f], `screenshot-${stamp}${i ? `-${i + 1}` : ""}.${f.type.slice(6).replace("jpeg", "jpg").replace(/\W.*/, "") || "png"}`, { type: f.type }) : f);
}
