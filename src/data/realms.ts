// One realm key per source game, so the Pool's "Final Fantasy VII: Advent Children", the Enemy sheet's "FF VII" and the
// Regions tab's "Crisis Core and Advent Children" all land on "VII". Spinoffs fold into their parent game the way FFRK's
// realms do (XIII-2 into XIII, X-2 into X, Crisis Core and Advent Children into VII).

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI"];

const SPECIAL: [RegExp, string][] = [
  [/crisis core|advent children|dirge of cerberus/i, "VII"],
  [/after years/i, "IV"],
  [/revenant wings/i, "XII"],
  [/tactics/i, "FFT"],
  [/type-?0/i, "Type-0"],
  [/crystal chronicles/i, "CC"],
  [/kingdom hearts/i, "KH"],
  [/brave exvius/i, "FFBE"],
  [/dimensions/i, "FFD2"],
  [/stranger of paradise/i, "SoP"],
  [/world of (ff|final fantasy)/i, "WoFF"],
  [/record keeper/i, "Core"],
  [/dissidia/i, "Dissidia"],
  [/^mixed|^realm$/i, "Mixed"],
];

export function realmOf(game: string): string {
  const g = game.trim();
  for (const [re, key] of SPECIAL) if (re.test(g)) return key;
  if (/^final fantasy$/i.test(g)) return "I";
  const m = /^(?:final fantasy|ff)?\s*([IVX]+)(?:-\d)?\b/i.exec(g);
  if (m && ROMAN.includes(m[1]!.toUpperCase())) return m[1]!.toUpperCase();
  return g;
}

export const REALM_LABEL: Record<string, string> = {
  FFT: "Tactics", "Type-0": "Type-0", CC: "Crystal Chronicles", KH: "Kingdom Hearts", FFBE: "Brave Exvius",
  FFD2: "Dimensions II", SoP: "Stranger of Paradise", WoFF: "World of FF", Core: "Record Keeper", Mixed: "Mixed",
};

export function realmLabel(key: string): string {
  return REALM_LABEL[key] ?? `FF ${key}`;
}
