// Career records across cycles: per hero (cycles, wins, sides, battles, hero KOs, full defeats dealt and taken,
// dungeons, relics, damage, healing, best level), per pair (cycles spent in the same party, clashes on opposite sides)
// and per side. Built only from a finished cycle's published files (result.json and events-sK.json), so the same
// cycle always adds the same numbers, wherever those files came from.

export interface HeroCareer {
  name: string;
  cycles: number;
  wins: number;
  sides: { cosmos: number; chaos: number };
  battles: number;
  battleWins: number;
  heroKos: number;
  fullDefeatsDealt: number;
  timesFullyDefeated: number;
  timesKnockedOut: number;
  dungeons: number;
  relics: number;
  damage: number;
  healing: number;
  bestLevel: number;
}

export interface PairCareer {
  /** Cycles in which the two shared a party at some point. */
  together: number;
  /** Battles fought on opposite sides. */
  clashes: number;
}

export interface Records {
  version: 1;
  cycles: { cycle: number; winner: string | null; ending: string; endedAt: number; scores: Record<string, number> | null }[];
  sides: { cosmos: { wins: number }; chaos: { wins: number }; draws: number };
  heroes: Record<string, HeroCareer>;
  /** Keyed "a+b" with the two ids sorted. */
  pairs: Record<string, PairCareer>;
}

export function emptyRecords(): Records {
  return { version: 1, cycles: [], sides: { cosmos: { wins: 0 }, chaos: { wins: 0 }, draws: 0 }, heroes: {}, pairs: {} };
}

interface ResultFile {
  winner: "cosmos" | "chaos" | null;
  ending: string;
  endedAt: number;
  scores: Record<string, number> | null;
  heroes: { id: string; side: "cosmos" | "chaos"; level: number; fullyDefeated: boolean; battles: number; wins: number; heroKos: number; fullDefeats: number; defeats: number; dungeons: number; relics: number; damage: number; healing: number }[];
}

/** Published event rows: [t, type, units, party, spot, text, weight, data]. */
export type EventRow = [number, string, string[], string, string, string, number, Record<string, unknown> | null];

const pairKey = (a: string, b: string) => (a < b ? `${a}+${b}` : `${b}+${a}`);

/** Adds one finished cycle to the records. A cycle already in the records is left alone. */
export function addCycle(rec: Records, cycle: number, result: ResultFile, events: EventRow[], names: Record<string, string>, sides: Record<string, "cosmos" | "chaos">): boolean {
  if (rec.cycles.some((c) => c.cycle === cycle)) return false;
  rec.cycles.push({ cycle, winner: result.winner, ending: result.ending, endedAt: result.endedAt, scores: result.scores });
  rec.cycles.sort((a, b) => a.cycle - b.cycle);
  if (result.winner) rec.sides[result.winner].wins++;
  else rec.sides.draws++;
  for (const h of result.heroes) {
    const c = (rec.heroes[h.id] ??= {
      name: names[h.id] ?? h.id, cycles: 0, wins: 0, sides: { cosmos: 0, chaos: 0 }, battles: 0, battleWins: 0, heroKos: 0,
      fullDefeatsDealt: 0, timesFullyDefeated: 0, timesKnockedOut: 0, dungeons: 0, relics: 0, damage: 0, healing: 0, bestLevel: 0,
    });
    c.cycles++;
    if (result.winner === h.side) c.wins++;
    c.sides[h.side]++;
    c.battles += h.battles;
    c.battleWins += h.wins;
    c.heroKos += h.heroKos;
    c.fullDefeatsDealt += h.fullDefeats;
    c.timesFullyDefeated += h.fullyDefeated ? 1 : 0;
    c.timesKnockedOut += h.defeats;
    c.dungeons += h.dungeons;
    c.relics += h.relics;
    c.damage += h.damage;
    c.healing += h.healing;
    c.bestLevel = Math.max(c.bestLevel, h.level);
  }
  // Pairs: party mates (once per cycle) and battles across the line.
  const members = new Map<string, Set<string>>();
  const together = new Set<string>();
  for (const [, type, units, party, , , , data] of events) {
    if (type === "party.form" && party) {
      const m = members.get(party) ?? new Set<string>();
      for (const u of (data?.members as string[] | undefined) ?? units) m.add(u);
      members.set(party, m);
      for (const a of m) for (const b of m) if (a < b) together.add(pairKey(a, b));
    } else if (type === "party.split" && party) {
      for (const u of units) members.get(party)?.delete(u);
    } else if (type === "battle.end" && (data?.kind === "skirmish" || data?.kind === "crystal")) {
      for (const a of units) for (const b of units) if (a < b && sides[a] && sides[b] && sides[a] !== sides[b]) {
        const p = (rec.pairs[pairKey(a, b)] ??= { together: 0, clashes: 0 });
        p.clashes++;
      }
    }
  }
  for (const k of together) (rec.pairs[k] ??= { together: 0, clashes: 0 }).together++;
  return true;
}
