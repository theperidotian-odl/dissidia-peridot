// FFRK damage, healing and hit formulas (Battle System & AI doc, "Damage, healing and accuracy").
import { BATTLE } from "../config.js";

type Curve = (typeof BATTLE)["monster"];

/** Base damage before power: hits on monsters use the monster curve, hits on heroes the gentler hero curve. */
export function physBase(atk: number, def: number, onHero: boolean): number {
  const c: Curve = onHero ? BATTLE.hero : BATTLE.monster;
  const d = Math.max(1, def);
  if (atk <= c.phyCap) return Math.pow(atk, c.phyExp) / Math.pow(d, c.phyDefExp);
  // Above the soft cap: continuous with the curve below it.
  const atCap = Math.pow(c.phyCap, c.phyExp) / Math.pow(d, c.phyDefExp);
  return atCap * Math.pow(atk / c.phyCap, c.phyCapExp);
}

export function magBase(mag: number, res: number, onHero: boolean): number {
  const c: Curve = onHero ? BATTLE.hero : BATTLE.monster;
  const r = Math.max(1, res);
  if (mag <= c.magCap) return Math.pow(mag, c.magExp) / Math.pow(r, c.magResExp);
  const atCap = Math.pow(c.magCap, c.magExp) / Math.pow(r, c.magResExp);
  return atCap * Math.pow(mag / c.magCap, c.magCapExp);
}

/** Healing: Cure is Power 30. GUESS: amount = Power x MND^0.7 (Cure at MND 150 heals about 1,000). */
export function healAmount(power: number, mnd: number): number {
  return Math.min(BATTLE.damageCap, power * Math.pow(Math.max(1, mnd), 0.7) * BATTLE.healPowerScale);
}

/** Physical hit chance (FFRK): 90 + ACC x 8/35 - EVA x 6/35, clamped 20 to 100%; Blind divides it by 4. */
export function hitChance(acc: number, eva: number, blind: boolean): number {
  const a = blind ? acc / 2 : acc;
  let h = Math.min(100, Math.max(20, 90 + (a * 8) / 35 - (eva * 6) / 35)) / 100;
  if (blind) h /= 4;
  return h;
}

/** FFRK variance 1.00 to 1.03. */
export function variance(r: number): number {
  return 1 + r * 0.03;
}

/** Fraction of the Lv99 stat a unit has at a level (GUESS curve in config). */
export function levelFactor(level: number, floor: number, curve: number): number {
  return floor + (1 - floor) * Math.pow(Math.min(99, Math.max(1, level)) / 99, curve);
}
