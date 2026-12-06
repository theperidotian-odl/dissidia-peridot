// World state while a cycle is simulated. Only the sim writes it; everything it does is also written as events.
import type { Side, Variant } from "../data/types.js";

export interface HeroState {
  id: string;
  name: string;
  side: Side;
  variant?: Variant;
  level: number;
  exp: number;
  hp: number; // current HP; max HP comes from level
  gauge: number;
  uses: number[]; // remaining uses per equipped ability
  hone: number; // 1-5
  unlocked: Set<string>; // soul breaks unlocked by relics this cycle
  relics: string[];
  lives: number;
  downUntil: number | undefined; // knocked out, respawns at base at this time
  fullyDefeated: boolean;
  party: string | undefined;
  hex: number;
  record: HeroRecord;
}

export interface HeroRecord {
  battles: number;
  wins: number;
  kos: number;
  heroKos: number;
  fullDefeats: number;
  defeats: number;
  dungeons: number;
  damage: number;
  healing: number;
  relics: number;
}

export type GoalKind = "dungeon" | "crystal" | "territory" | "hunt" | "throne" | "castle" | "rest" | "escort" | "guard";

export interface Goal {
  kind: GoalKind;
  hex: number;
  label: string;
  dungeonId?: string;
  targetParty?: string;
}

export interface Party {
  id: string;
  side: Side;
  members: string[];
  hex: number;
  goal: Goal | undefined;
  goalSince: number;
  path: number[];
  busyUntil: number;
  dungeon?: { id: string; hex: number; room: number; rooms: number; name: string };
  gil: number;
  cleared: Set<string>;
  truceUntil?: number;
}

export interface GruntUnit {
  job: string; // grunt id (job-warrior)
  hp: number;
  maxHp: number;
}

export interface Squad {
  id: string;
  side: Side;
  units: GruntUnit[];
  hex: number;
  path: number[];
  nextMoveAt: number;
  level: number;
  /** Mustered at a castle: on arrival the squad garrisons its target instead of storming a gate. */
  garrison?: boolean;
  /** Stat multiplier from the side's odds (BALANCE). */
  boost?: number;
}

export interface Holdable {
  featureId: string;
  hex: number;
  name: string;
  holder: Side | undefined;
  /** Side currently holding the hex uncontested, and since when. */
  pressure: { side: Side; since: number } | undefined;
}

export interface ThroneSit {
  hero: string;
  side: Side; // the side doing the sitting
  since: number;
}
