// Names for the people of the Office (ADR 0030). Common first names, and a few old jokes of the trade; nobody in particular.
import type { RoomId } from "./officemap.ts";

const PEOPLE = ("Ada Agnes Aldo Alma Amir Anouk Bea Bianca Bruno Carla Cleo Dalia Dario Diego Edith Elsa Emil Enzo Fatima Fiona Flora Gaia Gil Greta Hana Hugo Ines Iris Ivo Jonas Kai Karim "
  + "Lars Lena Livia Lotte Mei Milo Mira Nadia Noor Olga Omar Oskar Petra Priya Quinn Rafa Remo Rosa Sami Selma Silas Tara Teo Tilda Uma Viola Wanda Yara Yuki Zeno Zoe").split(" ");
/** The jokes, by the room they fit. */
const TRADE: Partial<Record<RoomId, string[]>> = {
  development: ["Bobby Tables", "Nina NullPointer", "Gino Segfault", "Rita Regex", "Greta Commit", "Cora Dump", "Ugo Undefined"], server: ["Sandy Sudo", "Otto Overflow", "Ludo Localhost", "Paolo Payload", "Cass Cache"],
  homelab: ["Zelda Zigbee", "Lucio Lumen", "Thea Thermostat"], creative: ["Pippa Pixel", "Vera Vector", "Lorena Ipsum"], business: ["Kim KPI", "Marge Margin", "Rob Roi"], direction: ["Pina Prompt", "Max Context", "Tina Token"], open: ["Ella Emme"],
};
const JOKES = Object.values(TRADE).flat();

/** A name nobody has yet, one in four a joke. `rnd` is there for the tests. */
export function newName(taken: string[], rnd: () => number = Math.random): string {
  const used = new Set(taken.map((n) => n.toLowerCase())), free = (l: string[]) => l.filter((n) => !used.has(n.toLowerCase()));
  const joke = rnd() < 0.25, a = free(joke ? JOKES : PEOPLE), l = a.length ? a : free(joke ? PEOPLE : JOKES);
  if (l.length) return l[Math.floor(rnd() * l.length)];
  for (let n = 1; ; n++) { const again = free(PEOPLE.map((p, i) => `${p} ${PEOPLE[(i + n) % PEOPLE.length]}`)); if (again.length) return again[0]; } // two names, never a number
}
const first = (n: string) => n.toLowerCase().split(" ")[0];
/** The name of who has none from the user: always the same for the same `key`, one in four a joke of its room. Not even the first name is taken: from afar it is all that shows. */
export function nameFor(key: string, room: RoomId, taken: string[]): string {
  const used = new Set(taken.map(first)), h = [...key].reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261), from = (l: string[]) => l.map((_, i) => l[((h >>> 4) + i) % l.length]);
  return [...((h >>> 2) % 4 ? [] : from(TRADE[room] ?? [])), ...from(PEOPLE)].find((n) => !used.has(first(n))) ?? newName(taken, () => 0.5);
}
