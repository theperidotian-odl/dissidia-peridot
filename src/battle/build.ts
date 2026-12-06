// Builds battle fighters from game data: heroes (level-scaled Lv99 stats x variant), grunts and monsters.
import { GRUNT, HERO } from "../config.js";
import { ATTACK } from "../data/actions.js";
import type { Action, Character, Enemy, GameData, Grunt, Stats, Variant } from "../data/types.js";
import { STAT_KEYS } from "../data/types.js";
import type { FighterSpec } from "./fighter.js";
import { levelFactor } from "./formulas.js";

const BACK_ROLES = new Set(["Mage", "Healer"]);

export function heroStats(c: Character, level: number, variant?: Variant): Stats {
  const f = levelFactor(level, HERO.statFloor, HERO.statCurve);
  const s = {} as Stats;
  for (const k of STAT_KEYS) {
    const base = c.stats[k] || (k === "acc" || k === "eva" ? 25 : 100);
    // ACC and EVA barely grow with level in FFRK.
    s[k] = Math.round(base * (k === "acc" || k === "eva" ? 1 : f) * (variant && !variant.base ? variant.pct[k] : 1));
  }
  return s;
}

/** The soul breaks a hero can use: start-of-cycle ones plus any unlocked by relics this cycle. */
export function heroSoulBreaks(data: GameData, id: string, unlocked: ReadonlySet<string>): Action[] {
  return data.soulBreaks.filter((s) => s.id === id && s.kind === "sb" && (s.startOfCycle || unlocked.has(s.name)));
}

/**
 * Limit breaks a hero can use: only those unlocked by a relic this cycle (FFRK: LBs come with relics). A guardian
 * summon (LBG) the sheet gives no numbers for becomes a generic guardian: a 3-hit strike on all foes plus an
 * ATK/MAG/DEF +30% party buff for 25 s. GUESS
 */
export function heroLimitBreaks(data: GameData, id: string, unlocked: ReadonlySet<string>): Action[] {
  return data.soulBreaks.filter((s) => s.id === id && s.kind === "lb" && unlocked.has(s.name)).map((s) => {
    if (s.formula !== "none" || s.effects.length || !/^LBG/.test(s.tier ?? "")) return s;
    return { ...s, target: "enemies", formula: "hybrid", power: 4, hits: 3, cast: 1.5, effects: [{ kind: "buff", to: "allies", stats: { atk: 0.3, mag: 0.3, def: 0.3 }, seconds: 25 }] } as Action;
  });
}

export function heroAbilities(data: GameData, id: string): Action[] {
  const kit = data.kits[id];
  if (!kit) return [];
  return kit.abilities.map((n) => data.abilities[n]).filter((a): a is Action => !!a);
}

export function heroSpec(data: GameData, p: {
  id: string; level: number; variant?: Variant; hp?: number; gauge?: number; uses?: number[]; unlocked?: ReadonlySet<string>;
}): FighterSpec {
  const c = data.characters.find((x) => x.id === p.id);
  if (!c) throw new Error(`Unknown hero ${p.id}`);
  const stats = heroStats(c, p.level, p.variant);
  const abilities = heroAbilities(data, p.id).map((action, i) => ({ action, uses: p.uses?.[i] ?? action.usesR1 ?? 2 }));
  const role = p.variant?.role || c.role;
  const ai = data.ai[p.id];
  return {
    uid: p.id, charId: p.id, name: p.variant && !p.variant.base ? p.variant.name : c.name, kind: "hero", level: p.level, stats,
    hp: p.hp ?? stats.hp, row: BACK_ROLES.has(role) ? "back" : "front", abilities,
    soulBreaks: heroSoulBreaks(data, p.id, p.unlocked ?? new Set()),
    limitBreaks: heroLimitBreaks(data, p.id, p.unlocked ?? new Set()), gauge: p.gauge ?? 0, ...(ai ? { ai } : {}),
  };
}

export function gruntSpec(data: GameData, g: Grunt, level: number, uid: string, sideLabel: string): FighterSpec {
  const c = data.characters.find((x) => x.id === g.id)!;
  const f = levelFactor(level, HERO.statFloor, HERO.statCurve);
  const stats = {} as Stats;
  for (const k of STAT_KEYS) {
    const base = c?.stats[k] || 100;
    const pct = k === "acc" || k === "eva" ? 1 : g.pct[k];
    const of = k === "hp" ? GRUNT.hpOfHero : k === "acc" || k === "eva" ? 1 : GRUNT.statOfHero;
    stats[k] = Math.max(1, Math.round(base * (k === "acc" || k === "eva" ? 1 : f) * of * pct));
  }
  const ai = data.ai[g.id];
  return {
    uid, charId: g.id, name: `${sideLabel} ${g.job}`, kind: "grunt", level, stats, hp: stats.hp,
    row: BACK_ROLES.has(g.role) ? "back" : "front", abilities: heroAbilities(data, g.id).map((action) => ({ action, uses: 99 })),
    soulBreaks: [], gauge: 0, ...(ai ? { ai } : {}),
  };
}

export function monsterSpec(e: Enemy, uid: string, hpScale = 1): FighterSpec {
  const stats = { ...e.stats, hp: Math.round(e.stats.hp * hpScale) };
  return {
    uid, name: e.name, kind: "monster", level: e.level, stats, hp: stats.hp, row: "front", abilities: [], soulBreaks: [], gauge: 0,
    boss: e.boss, moves: e.moves.length ? e.moves : [{ name: "Attack", action: { ...ATTACK, kind: "move" }, weights: [100] }],
    forms: e.forms, weak: e.weak, resist: e.resist, nullify: e.nullify, absorb: e.absorb, immune: e.immune, exp: e.exp,
  };
}
