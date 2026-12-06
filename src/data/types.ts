// The game data the sim reads: data/game/*.json, written by the importer from the design sheets.

export type Side = "cosmos" | "chaos";
export const SIDES: readonly Side[] = ["cosmos", "chaos"];
export const other = (s: Side): Side => (s === "cosmos" ? "chaos" : "cosmos");

export const STAT_KEYS = ["hp", "atk", "def", "mag", "res", "mnd", "acc", "eva", "spd"] as const;
export type StatKey = (typeof STAT_KEYS)[number];
export type Stats = Record<StatKey, number>;

export interface Character {
  id: string;
  name: string;
  poolRow: number;
  kind: "hero" | "grunt" | "kit";
  draftable: boolean;
  origin: string;
  realm: string;
  cosmos: number; // probability of joining Cosmos
  chaosTier: string;
  role: string;
  element: string;
  weapon: string;
  sprite: string;
  stats: Stats; // FFRK Lv99 base stats (Pool M-U)
  converted: boolean; // Opera Omnia-only, stats converted by the sheet
}

export interface Variant {
  id: string; // character id
  name: string;
  base: boolean;
  emphasis: string;
  role: string;
  element: string;
  weapon: string;
  pct: Stats; // 1.0 = 100%
}

export interface AiConfig {
  id: string;
  primary: string;
  secondary: string;
  tags: string[];
  targetRule: string;
  sbPolicy: string;
  partyRole: string;
  banterTone: string;
  damageX: number;
  healX: number;
  setupX: number;
  rivalX: number;
  holdBackX: number;
  spendX: number;
  fleeRatio: number;
  fightsOnHp: number; // 0..1
  coverPct: number; // 0..1
  noisePct: number; // 0..1
  partySize: number;
  goals: Record<GoalWeightKey, number>;
  restHp: number; // 0..1
  sideSwitchX: number;
}
export const GOAL_WEIGHT_KEYS = ["crystalGuard", "huntHeroes", "dungeonDive", "takeTerritory", "escortAllies", "thronePush"] as const;
export type GoalWeightKey = (typeof GOAL_WEIGHT_KEYS)[number];

/** An action a fighter can take: a school ability, hero ability, soul break, limit break or enemy move. */
export interface Action {
  name: string;
  kind: "attack" | "ability" | "hero-ability" | "sb" | "lb" | "move";
  tier?: string; // soul break tier (Default, SSB, BSB, USB...)
  type: string; // PHY, BLK, WHT, NAT, SUM, NIN
  target: "enemy" | "enemies" | "random" | "self" | "ally" | "allies";
  formula: "phys" | "mag" | "hybrid" | "heal" | "none";
  power: number; // total multiplier
  hits: number;
  element: string[];
  cast: number; // seconds
  effects: Effect[];
  usesR1?: number;
  usesMax?: number;
  gauge?: number; // soul gauge points it gives
  ranged?: boolean;
  overstrike?: boolean;
}

export type Effect =
  | { kind: "buff"; to: "self" | "allies" | "enemy" | "enemies"; stats: Partial<Record<StatKey, number>>; seconds: number }
  | { kind: "status"; to: "self" | "allies" | "enemy" | "enemies"; status: string; chance: number; seconds: number }
  | { kind: "heal"; to: "self" | "allies" | "ally"; power: number }
  | { kind: "gauge"; to: "self" | "allies"; points: number }
  | { kind: "raise"; to: "allies"; pct: number };

export interface Kit {
  id: string;
  schools: string;
  abilities: string[]; // the two equipped abilities (names in abilities.json)
  bench: string[];
  defaultSb: string;
  superSb: string;
  limitBreaks: string[];
  legendMateria: string[];
}

export interface SoulBreak extends Action {
  id: string; // character id
  unlockRank: number;
  startOfCycle: boolean;
  relic: string;
}

export interface Relic {
  name: string;
  heroes: string[]; // character ids
  unlocks: string; // soul break name
  rank: number;
  earliestSession: number;
  weight: number;
  realm: string;
}

export interface EnemyMove {
  name: string;
  action: Action;
  weights: number[]; // per form
}

export interface Enemy {
  key: string;
  realm: string;
  tier: number; // 1 early, 2 mid, 3 late, 4 ultimate
  name: string;
  boss: boolean;
  level: number;
  stats: Stats;
  forms: number;
  weak: string[];
  resist: string[];
  nullify: string[];
  absorb: string[];
  immune: string[];
  exp: number;
  where: string;
  provenance: string;
  moves: EnemyMove[];
}

export interface Grunt {
  id: string; // job-warrior
  job: string;
  role: string;
  element: string;
  weapon: string;
  spawn: Record<Side, number>;
  pct: Omit<Stats, "acc" | "eva">;
  habit: string;
}

export interface Dungeon {
  id: string;
  realm: string;
  game: string;
  name: string;
  biome: string;
  tier: number;
  difficulty: number;
  rooms: number;
  enemies: string;
  boss: string;
  weakness: string;
  links: string[];
}

export interface RegionChunk {
  key: string; // stable slug
  realm: string;
  game: string;
  name: string;
  type: string;
  terrain: string;
  theme: string;
  dungeons: string[];
  places: string[];
  notes: string;
}

export interface Settlement {
  realm: string;
  region: string;
  place: string;
  type: "town" | "castle" | "landmark";
  services: string;
}

export interface Pairing {
  from: string;
  to: string;
  bond: string;
  why: string;
  confidence: string;
  scope: string;
}

export interface Rivalry {
  hunter: string;
  target: string;
  type: string;
  intensity: number;
  mutual: boolean;
  weight: number;
  holdBack: number;
  frontPull: number;
  sameSide: string;
}

export interface LootItem {
  realm: string;
  item: string;
  slot: string;
  ffrk: string;
  stats: string;
}

/** Hand-written pair banter from the Relationships sheet's Dialogue tab. */
export type DialogueEvent = "meet" | "clash" | "down_a" | "down_b" | "dungeon" | "crystal" | "throne";
export interface DialogueLine { speaker: string; text: string }
/** Key "a+b|event" (IDs sorted, a < b) -> the exchanges on file, one per variant. */
export type Dialogue = Record<string, DialogueLine[][]>;

export interface Rules {
  draftSize: number;
  variantChance: number;
  minVariantsPerSide: number;
  effectiveness: { win: number; fullDefeat: number; dungeon: number; defeated: number };
}

export interface GameData {
  characters: Character[];
  variants: Variant[];
  ai: Record<string, AiConfig>;
  kits: Record<string, Kit>;
  soulBreaks: SoulBreak[];
  abilities: Record<string, Action>;
  relics: Relic[];
  enemies: Enemy[];
  grunts: Grunt[];
  dungeons: Dungeon[];
  regions: RegionChunk[];
  settlements: Settlement[];
  pairings: Pairing[];
  rivalries: Rivalry[];
  loot: LootItem[];
  dialogue: Dialogue;
  rules: Rules;
}
