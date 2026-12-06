// A fighter inside one battle. Heroes and grunts are built from the world sim's unit state; monsters from enemy rows.
import type { Action, AiConfig, EnemyMove, StatKey, Stats } from "../data/types.js";

export type FighterKind = "hero" | "grunt" | "monster";

export interface FighterSpec {
  uid: string; // character id for heroes; "g:<n>" for grunts; "m:<n>" for monsters
  charId?: string;
  name: string;
  kind: FighterKind;
  level: number;
  stats: Stats; // already scaled to level, variant and buffs from outside the battle
  hp: number; // current HP coming in
  row: "front" | "back";
  /** Equipped abilities with their remaining uses (heroes; grunts have unlimited uses). */
  abilities: { action: Action; uses: number }[];
  soulBreaks: Action[]; // available this battle
  /** Limit breaks unlocked this cycle; they spend the team's shared limit gauge, once each per battle. */
  limitBreaks?: Action[];
  gauge: number;
  ai?: AiConfig;
  boss?: boolean;
  moves?: EnemyMove[];
  forms?: number;
  weak?: string[];
  resist?: string[];
  nullify?: string[];
  absorb?: string[];
  immune?: string[];
  exp?: number;
}

export interface Buff {
  key: string; // which stats, so same-stat packages overwrite
  stats: Partial<Record<StatKey, number>>;
  until: number;
}

export class Fighter {
  readonly spec: FighterSpec;
  team: 0 | 1;
  hp: number;
  maxHp: number;
  gauge: number;
  atb = 0;
  casting: { action: Action; targets: Fighter[]; readyAt: number; abilityIdx?: number } | undefined;
  buffs: Buff[] = [];
  statuses = new Map<string, number>(); // status -> until (ms)
  blink = 0;
  lastStand = false;
  turns = 0;
  phase = 0;
  damageDealt = 0;
  damageTaken = 0;
  healingDone = 0;
  kos: string[] = [];
  koBy: string | undefined;
  fled = false;
  uses: number[];
  lbUsed = new Set<string>();

  constructor(spec: FighterSpec, team: 0 | 1) {
    this.spec = spec;
    this.team = team;
    this.maxHp = Math.max(1, Math.round(spec.stats.hp));
    this.hp = Math.max(0, Math.min(this.maxHp, Math.round(spec.hp)));
    this.gauge = spec.gauge;
    this.uses = spec.abilities.map((a) => a.uses);
  }

  get alive(): boolean { return this.hp > 0 && !this.fled && !this.statuses.has("Petrify"); }
  get name(): string { return this.spec.name; }
  get isHeroSide(): boolean { return this.spec.kind !== "monster"; }

  has(status: string, now: number): boolean {
    const u = this.statuses.get(status);
    if (u === undefined) return false;
    if (u < now) { this.statuses.delete(status); return false; }
    return true;
  }

  stat(k: StatKey, now: number): number {
    let mult = 1;
    for (const b of this.buffs) if (b.until >= now) mult += b.stats[k] ?? 0;
    mult = Math.min(2.5, Math.max(0.2, mult));
    if (k === "def" && this.has("Protect", now)) mult *= 2;
    if (k === "res" && this.has("Shell", now)) mult *= 2;
    if (k === "atk" && this.has("Berserk", now)) mult *= 1.5;
    return this.spec.stats[k] * mult;
  }
}
