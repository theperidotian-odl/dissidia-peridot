// npm run cycle -- [seed] [outDir]: simulate one whole cycle with a seed and publish all of it (for local viewing).
// Then serve the folder: cp -r site/. out/ && npm run cycle -- my-seed out/data && npx http-server out
import { loadGame } from "./data/load.js";
import { publishCycle } from "./publish.js";
import { runCycle } from "./run.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CYCLE } from "./config.js";

const [seed = "local", outDir = "out/data"] = process.argv.slice(2);
const data = loadGame();
const t0 = Date.now();
const r = runCycle(data, 1, seed);
const { events } = publishCycle(data, r, { outDir, revealUntil: Infinity, final: true });
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "status.json"), JSON.stringify({ now: Date.now(), cycle: 1, phase: "lull", session: 0, startedAt: Date.now(), revealUntil: Infinity, nextCycleAt: Date.now(), sessionHours: CYCLE.sessionHours, sessions: CYCLE.sessions, lullHours: CYCLE.lullHours, cycles: [{ cycle: 1, winner: r.winner, ending: r.ending, final: true }], devSeed: true }));
console.log(`Seed ${seed}: ${r.winner ?? "draw"} by ${r.ending} at ${(r.endedAt / 3_600_000).toFixed(1)}h, ${events} events, ${r.battles.length} battles, ${Date.now() - t0} ms. Written to ${outDir}.`);
