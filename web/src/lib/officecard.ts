// Today's postcard (ADR 0030): the office as it is, in the evening light, the date and three numbers. Drawn here and never sent anywhere.
import { canvas } from "./officeart.ts";
import { needs, type View } from "./office.ts";
import type { Look } from "./officeseason.ts";
import { Stage } from "./officestage.ts";
import type { Tally } from "./today.ts";

/** As on the picture, and in its text for who can't see it. */
export const lines = (n: Tally): [number, string][] => [[n.done, n.done === 1 ? "job finished" : "jobs finished"], [n.failed, "failed"], [n.answers, n.answers === 1 ? "answer from you" : "answers from you"]];
export const dated = (t: number) => new Date(t).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }).replace(",", "");

/** No names, titles, projects, costs or tokens: the drawing has none, and what could tell more stays out of the scene (the board, the battery, the letters, the lines). */
export async function postcard(v: View, staff: number, season: Look | null, n: Tally, t: number, cast: Stage["cast"]): Promise<File> {
  // A stage of its own: always the wide building, also on a phone, and without who you picked or follow.
  const el = canvas(1, 1), stage = new Stage(el, () => {});
  stage.calm = true; // one frame, and no loop
  stage.cast = cast;
  stage.layout("wide", needs(v.people.filter((x) => (x.place ?? 1) <= staff)));
  stage.set({ people: v.people, st: v.st, wires: [], night: null, light: "dusk", t, quota: null, queue: [], mail: [], season }, false);
  stage.destroy();
  const big = canvas(el.width * 2, el.height * 2), b = big.getContext("2d")!, c = canvas(1080, 1080), g = c.getContext("2d")!;
  b.imageSmoothingEnabled = false; b.drawImage(el, 0, 0, big.width, big.height);
  g.fillStyle = "#262330"; g.fillRect(0, 0, 1080, 1080);
  const k = Math.min(1, 1032 / big.width, 768 / big.height), w = Math.round(big.width * k), h = Math.round(big.height * k); // the usual building at twice its size, sharp; one that grew is made smaller, smoothly
  g.imageSmoothingQuality = "high"; g.drawImage(big, Math.round((1080 - w) / 2), 20 + Math.round((768 - h) / 2), w, h);
  const font = getComputedStyle(document.body).fontFamily, say = (text: string, x: number, y: number, f: string, color = "#fffdf8") => { g.font = `${f} ${font}`; g.fillStyle = color; g.fillText(text, x, y); };
  await document.fonts.load(`700 92px ${font}`).catch(() => {}); // then with the system's
  say(dated(t), 48, 828, "600 34px");
  lines(n).forEach(([num, text], i) => { const x = [48, 448, 748][i]; say(String(num), x, 930, "700 92px"); say(text, x, 972, "500 30px", "#d9d5df"); });
  const blob = await new Promise<Blob | null>((done) => c.toBlob(done, "image/png")), d = new Date(t), two = (x: number) => String(x).padStart(2, "0");
  if (!blob) throw new Error("No picture");
  return new File([blob], `office-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.png`, { type: "image/png" });
}
