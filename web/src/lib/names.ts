// Names for the people of the Office (ADR 0030). Common first names, and a few old jokes of the trade; nobody in particular.
const PEOPLE = ("Ada Agnes Aldo Alma Amir Anouk Bea Bianca Bruno Carla Cleo Dalia Dario Diego Edith Elsa Emil Enzo Fatima Fiona Flora Gaia Gil Greta Hana Hugo Ines Iris Ivo Jonas Kai Karim "
  + "Lars Lena Livia Lotte Mei Milo Mira Nadia Noor Olga Omar Oskar Petra Priya Quinn Rafa Remo Rosa Sami Selma Silas Tara Teo Tilda Uma Viola Wanda Yara Yuki Zeno Zoe").split(" ");
const JOKES = ["Bobby Tables", "Nina NullPointer", "Gino Segfault", "Pina Prompt", "Otto Overflow", "Cora Dump", "Tina Token", "Max Context", "Sandy Sudo", "Rita Regex", "Greta Commit", "Paolo Payload", "Ludo Localhost", "Ella Emme", "Ugo Undefined", "Cass Cache"];

/** A name nobody has yet, one in four a joke. `rnd` is there for the tests. */
export function newName(taken: string[], rnd: () => number = Math.random): string {
  const used = new Set(taken.map((n) => n.toLowerCase())), free = (l: string[]) => l.filter((n) => !used.has(n.toLowerCase()));
  const joke = rnd() < 0.25, a = free(joke ? JOKES : PEOPLE), l = a.length ? a : free(joke ? PEOPLE : JOKES);
  if (l.length) return l[Math.floor(rnd() * l.length)];
  for (let n = 2; ; n++) { const again = free(PEOPLE.map((p) => `${p} ${n}`)); if (again.length) return again[0]; }
}
