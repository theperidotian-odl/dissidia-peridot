// npm run balance -- [cycles=100]: runs many cycles fast and reports how they go, for tuning config.ts.
import { loadGame } from "./data/load.js";
import { runCycle } from "./run.js";

const n = Number(process.argv[2] ?? 100);
const data = loadGame();
const wins = { cosmos: 0, chaos: 0, draw: 0 };
const endings: Record<string, number> = {};
let lbs = 0, cosmosDrafted = 0, hours = 0, battles = 0, heroFights = 0, levels = 0, kos = 0, fullDefeats = 0;
const heroScore = new Map<string, { name: string; cycles: number; wins: number; kos: number; fd: number }>();
const t0 = Date.now();
for (let k = 0; k < n; k++) {
  const r = runCycle(data, 1000 + k, `balance-${k}`); // cycle numbers with no locked draft
  wins[r.winner ?? "draw"]++;
  endings[r.ending] = (endings[r.ending] ?? 0) + 1;
  hours += r.endedAt / 3_600_000;
  battles += r.battles.length;
  heroFights += r.events.filter((e) => e.type === "battle.end" && (e.data?.kind === "skirmish" || e.data?.kind === "crystal")).length;
  lbs += r.events.filter((e) => e.type === "battle.highlight" && e.data?.kind === "lb").length;
  cosmosDrafted += r.world.draft.filter((d) => d.side === "cosmos").length;
  kos += r.events.filter((e) => e.type === "unit.ko").length;
  fullDefeats += r.events.filter((e) => e.type === "unit.fully_defeated").length;
  levels += r.heroes.reduce((s, h) => s + h.level, 0) / r.heroes.length;
  for (const h of r.heroes) {
    const s = heroScore.get(h.id) ?? { name: h.name, cycles: 0, wins: 0, kos: 0, fd: 0 };
    s.cycles++; if (r.winner === h.side) s.wins++; s.kos += h.record.heroKos; s.fd += h.record.fullDefeats;
    heroScore.set(h.id, s);
  }
}
const pct = (x: number) => `${Math.round((100 * x) / n)}%`;
console.log(`${n} cycles in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(`Wins: Cosmos ${pct(wins.cosmos)}, Chaos ${pct(wins.chaos)}, draw ${pct(wins.draw)}`);
console.log(`Endings: ${Object.entries(endings).map(([k, v]) => `${k} ${pct(v)}`).join(", ")}`);
console.log(`Average cycle length ${(hours / n).toFixed(1)}h; battles ${(battles / n).toFixed(0)}, hero fights ${(heroFights / n).toFixed(0)}, KOs ${(kos / n).toFixed(1)}, full defeats ${(fullDefeats / n).toFixed(1)} per cycle; final average level ${(levels / n).toFixed(1)}; limit break highlights ${(lbs / n).toFixed(1)}; Cosmos drafts ${(cosmosDrafted / n).toFixed(1)}`);
const top = [...heroScore.values()].filter((s) => s.cycles >= 3).sort((a, b) => (b.kos * 3 + b.fd * 3 + b.wins * 10) / b.cycles - (a.kos * 3 + a.fd * 3 + a.wins * 10) / a.cycles).slice(0, 10);
console.log("Top heroes:", top.map((s) => `${s.name} (${s.cycles} cycles, ${s.wins} wins, ${s.kos} hero KOs)`).join("; "));
