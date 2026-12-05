// npm run import: reads the tab snapshots in data/sheets/ (written by npm run snapshot, or exported by hand), checks
// them and writes data/game/*.json. The sim only ever reads data/game/. Fails on any UNMAPPED ID or bad cell, and lists
// every name it could not match instead of failing silently.

import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseCsv } from "./csv.js";
import { parseAll, ImportReport, type Grids } from "./tabs.js";
import type { GameData } from "./types.js";

export const SHEETS_DIR = "data/sheets";
export const GAME_DIR = "data/game";

export function readSnapshots(dir = SHEETS_DIR): Grids {
  const g: Grids = {};
  for (const sheet of readdirSync(dir)) {
    const sub = join(dir, sheet);
    if (!existsSync(sub) || sheet.startsWith(".")) continue;
    for (const f of readdirSync(sub)) if (f.endsWith(".csv")) g[`${sheet}/${f.slice(0, -4)}`] = parseCsv(readFileSync(join(sub, f), "utf8"));
  }
  return g;
}

export function writeGame(data: GameData, dir = GAME_DIR): void {
  mkdirSync(dir, { recursive: true });
  for (const [k, v] of Object.entries(data)) writeFileSync(join(dir, `${k}.json`), JSON.stringify(v) + "\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const report = new ImportReport();
  const data = parseAll(readSnapshots(), report);
  writeGame(data);
  const counts = Object.entries(data).map(([k, v]) => `${k} ${Array.isArray(v) ? v.length : typeof v === "object" ? Object.keys(v).length : ""}`);
  console.log(`Imported: ${counts.join(", ")}`);
  for (const [where, names] of report.unmatched) console.log(`Unmatched in ${where} (${names.size}): ${[...names].slice(0, 30).join(", ")}${names.size > 30 ? " ..." : ""}`);
  if (report.warnings.length) console.log(`${report.warnings.length} warnings, first 15:\n  ${report.warnings.slice(0, 15).join("\n  ")}`);
}
