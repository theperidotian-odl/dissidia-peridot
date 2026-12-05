// npm run cycle -- battle: a quick look at one seeded battle with its log, for tuning.
// Usage: tsx src/battle/trial.ts [seed] [level] [enemy name] [hero ids comma-separated]
import { loadGame } from "../data/load.js";
import { Battle } from "./engine.js";
import { heroSpec, monsterSpec } from "./build.js";

export function trial(seed: string, level: number, enemyName: string, heroes: string[], enemyLevel?: number) {
  const data = loadGame();
  const enemy = data.enemies.find((e) => e.name === enemyName && (enemyLevel === undefined || e.level === enemyLevel)) ?? data.enemies.find((e) => e.name === enemyName);
  if (!enemy) throw new Error(`No enemy ${enemyName}`);
  const b = new Battle({
    id: "trial", seed, stakes: 1,
    teams: [
      { label: "Heroes", fighters: heroes.map((id) => heroSpec(data, { id, level })), canFlee: false, fleeRatio: 1.5 },
      { label: enemy.name, fighters: [monsterSpec(enemy, "m:0")], canFlee: false, fleeRatio: 99 },
    ],
  });
  return { result: b.run(), enemy };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [seed = "trial", level = "21", enemy = "Garland", ids = "warrior-of-light,firion,onion-knight,cecil-dark-knight,rosa"] = process.argv.slice(2);
  const { result, enemy: e } = trial(seed, Number(level), enemy, ids.split(","), Number(level));
  console.log(`${e.name} Lv${e.level} HP ${e.stats.hp}: winner ${result.winner === 0 ? "heroes" : result.winner === 1 ? e.name : "none"} in ${result.seconds}s, ${result.log.length} actions`);
  for (const [t, a, name, ts, amts, flag] of result.log.slice(0, 40)) {
    const f = result.fighters[a]!;
    console.log(`${(t / 1000).toFixed(1).padStart(6)} ${f.name} -> ${ts.map((i) => result.fighters[i]!.name).join(", ")}: ${name} ${amts.join("/")} ${flag}`);
  }
  for (const f of result.fighters) console.log(`${f.name}: HP ${f.hp}/${f.maxHp}, dealt ${f.damageDealt}, gauge ${Math.round(f.gauge)}`);
}
