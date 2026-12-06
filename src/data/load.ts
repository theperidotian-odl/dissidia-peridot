// Loads data/game/*.json, the imported game data.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { GameData } from "./types.js";

const KEYS: (keyof GameData)[] = ["characters", "variants", "ai", "kits", "soulBreaks", "abilities", "relics", "enemies", "grunts", "dungeons", "regions", "settlements", "pairings", "rivalries", "loot", "dialogue", "rules"];

let cache: GameData | undefined;
export function loadGame(dir = "data/game"): GameData {
  if (cache) return cache;
  const d = {} as Record<string, unknown>;
  for (const k of KEYS) d[k] = JSON.parse(readFileSync(join(dir, `${k}.json`), "utf8"));
  cache = d as unknown as GameData;
  return cache;
}
