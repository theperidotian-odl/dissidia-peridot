// Battle AI (Battle System & AI doc). Heroes walk a fixed ladder: can't act freely, emergency, setup, payoff, fallback.
// Only payoff scores actions: value x role and personality multipliers x relationship x seeded noise. Grunts run rungs
// 1, payoff (last-hit targeting) and fallback only. Monsters roll their weighted move table for the current phase.

import { BATTLE } from "../config.js";
import { ATTACK } from "../data/actions.js";
import type { Action } from "../data/types.js";
import type { Battle } from "./engine.js";
import { expectedHit, elementMult, sbCost } from "./engine.js";
import type { Fighter } from "./fighter.js";
import { hitChance } from "./formulas.js";

export interface Choice {
  action: Action;
  targets: Fighter[];
  abilityIdx?: number;
}

export function chooseAction(b: Battle, f: Fighter): Choice | undefined {
  const foes = b.foes(f);
  if (!foes.length) return undefined;
  if (f.spec.kind === "monster") return monsterChoice(b, f, foes);
  // Rung 1: can't act freely
  if (f.has("Berserk", b.now) || f.has("Confuse", b.now)) return { action: ATTACK, targets: [foes[Math.floor(b.rng() * foes.length)]!] };
  if (f.spec.kind === "hero") {
    const e = emergency(b, f);
    if (e) return e;
    const s = setup(b, f);
    if (s) return s;
  }
  return payoff(b, f, foes) ?? { action: ATTACK, targets: [lowestHp(foes)] };
}

// ---------- monsters ----------

function monsterChoice(b: Battle, f: Fighter, foes: Fighter[]): Choice {
  const moves = f.spec.moves ?? [];
  const hpPct = f.hp / f.maxHp;
  if (f.spec.boss) {
    const phase = hpPct < BATTLE.bossPhaseHp[1]! ? 2 : hpPct < BATTLE.bossPhaseHp[0]! ? 1 : 0;
    if (phase > f.phase) {
      f.phase = phase;
      b.highlights.push({ t: b.now, kind: "phase", actor: f.spec.uid, text: `${f.name} entered phase ${phase + 1}` });
    }
  }
  const form = Math.min(f.phase, Math.max(0, (f.spec.forms ?? 1) - 1));
  const weightOf = (w: number[]) => w[Math.min(form, w.length - 1)] ?? 0;
  const usable = moves.filter((m) => weightOf(m.weights) > 0 && !(f.has("Silence", b.now) && m.action.formula === "mag"));
  let action: Action = ATTACK;
  if (usable.length) {
    const total = usable.reduce((s, m) => s + weightOf(m.weights), 0);
    let r = b.rng() * total;
    for (const m of usable) { r -= weightOf(m.weights); if (r < 0) { action = m.action; break; } }
  }
  if (action.formula === "heal") return { action, targets: [f] };
  // Single-target moves pick a random living hero (FFRK); area moves hit the whole party.
  const targets = action.target === "enemies" || action.target === "random" ? foes : [foes[Math.floor(b.rng() * foes.length)]!];
  return { action, targets };
}

// ---------- heroes ----------

interface Option { action: Action; abilityIdx?: number }

function options(b: Battle, f: Fighter): Option[] {
  const out: Option[] = [{ action: ATTACK }];
  const silenced = f.has("Silence", b.now);
  f.spec.abilities.forEach((a, i) => {
    if ((f.uses[i] ?? 0) <= 0 && f.spec.kind === "hero") return;
    if (silenced && a.action.formula !== "phys") return;
    out.push({ action: a.action, abilityIdx: i });
  });
  if (f.spec.kind === "hero") for (const sb of f.spec.soulBreaks) if (f.gauge >= sbCost(sb)) out.push({ action: sb });
  if (f.spec.kind === "hero" && (b.limit[f.team] ?? 0) >= BATTLE.limitPerBar) for (const lb of f.spec.limitBreaks ?? []) if (!f.lbUsed.has(lb.name)) out.push({ action: lb });
  return out;
}

function stakes(b: Battle): number {
  return b.setup.stakes;
}

/** Whether a limited resource may be spent: spend factor = stakes / scarcity, pushed by the hero's spend x. */
function maySpend(b: Battle, f: Fighter, o: Option): boolean {
  const spendX = f.spec.ai?.spendX ?? 1;
  if (o.abilityIdx !== undefined && f.spec.kind === "hero") {
    const max = Math.max(1, f.spec.abilities[o.abilityIdx]!.action.usesMax ?? 10);
    const left = (f.uses[o.abilityIdx] ?? 0) / max;
    const factor = Math.min(1, Math.max(0.2, (stakes(b) * spendX) / Math.max(0.25, 1 - left + 0.25)));
    return b.rng() < factor;
  }
  if (o.action.kind === "lb") {
    // A full limit gauge is spent freely; otherwise only when it matters (hero fights, bosses, crystals). GUESS
    return (b.limit[f.team] ?? 0) >= BATTLE.limitBars * BATTLE.limitPerBar || stakes(b) >= 0.9;
  }
  if (o.action.kind === "sb") {
    const policy = (f.spec.ai?.sbPolicy ?? "").toLowerCase();
    const full = f.gauge >= BATTLE.gaugePerBar * 3;
    if (policy.startsWith("bank")) return full || stakes(b) >= 1;
    if (policy.startsWith("early")) return true;
    return stakes(b) >= 0.9 || full;
  }
  return true;
}

function emergency(b: Battle, f: Fighter): Choice | undefined {
  const allies = b.allies(f);
  const healX = f.spec.ai?.healX ?? 1;
  const low = allies.filter((a) => a.hp / a.maxHp < 0.3 + 0.1 * (healX - 1));
  const down = b.downAllies(f);
  const opts = options(b, f);
  if (down.length) {
    const raise = opts.find((o) => o.action.effects.some((e) => e.kind === "raise") && maySpend(b, f, o));
    if (raise) return { action: raise.action, targets: down.slice(0, 1), ...(raise.abilityIdx !== undefined ? { abilityIdx: raise.abilityIdx } : {}) };
  }
  if (!low.length) return undefined;
  const heals = opts.filter((o) => o.action.formula === "heal" || o.action.effects.some((e) => e.kind === "heal"));
  if (!heals.length) return undefined;
  // Heals already being cast by allies count as done, so two healers don't overlap.
  const covered = new Set(allies.flatMap((a) => (a.casting?.action.formula === "heal" ? a.casting.targets : [])));
  const need = low.filter((a) => !covered.has(a));
  if (!need.length) return undefined;
  const party = heals.find((o) => o.action.target === "allies");
  const pick = need.length >= 2 && party ? party : heals.find((o) => o.action.target !== "allies") ?? heals[0]!;
  const targets = pick.action.target === "allies" ? allies : pick.action.target === "self" ? [f] : [need.sort((x, y) => x.hp / x.maxHp - y.hp / y.maxHp)[0]!];
  return { action: pick.action, targets, ...(pick.abilityIdx !== undefined ? { abilityIdx: pick.abilityIdx } : {}) };
}

function setup(b: Battle, f: Fighter): Choice | undefined {
  if (stakes(b) < 0.9 || f.turns > 2) return undefined;
  const setupX = f.spec.ai?.setupX ?? 1;
  if (b.rng() > 0.5 * setupX) return undefined;
  for (const o of options(b, f)) {
    const a = o.action;
    if (a.formula !== "none" || !a.effects.length || a.kind === "attack") continue;
    const helpsUs = a.effects.some((e) => (e.kind === "buff" || e.kind === "status") && (e.to === "self" || e.to === "allies"));
    const already = a.effects.some((e) => e.kind === "status" && f.has(e.status, b.now));
    if (!helpsUs || already || !maySpend(b, f, o)) continue;
    return { action: a, targets: a.target === "allies" ? b.allies(f) : [f], ...(o.abilityIdx !== undefined ? { abilityIdx: o.abilityIdx } : {}) };
  }
  return undefined;
}

function payoff(b: Battle, f: Fighter, foes: Fighter[]): Choice | undefined {
  const ai = f.spec.ai;
  const tags = ai?.tags ?? [];
  const cruel = tags.includes("Cruel") || /weakest|lowest/i.test(ai?.targetRule ?? "") || f.spec.kind === "grunt";
  const honorable = tags.includes("Honorable");
  const noise = ai?.noisePct ?? 0.1;
  let best: { score: number; choice: Choice } | undefined;
  for (const o of options(b, f)) {
    const a = o.action;
    if (a.formula === "none" || a.formula === "heal") continue;
    if (o.abilityIdx !== undefined || a.kind === "sb" || a.kind === "lb") if (!maySpend(b, f, o)) continue;
    const valueOn = (t: Fighter) => {
      const hit = a.formula === "phys" ? hitChance(f.stat("acc", b.now), t.stat("eva", b.now), f.has("Blind", b.now)) : 1;
      const elem = Math.max(0, elementMult(t, a.element));
      const dmg = Math.min(t.hp, expectedHit(b, f, t, a) * hit * elem);
      let v = dmg + (dmg >= t.hp ? 0.5 * t.maxHp * 0.2 : 0);
      const rel = b.setup.relation?.(f.spec.uid, t.spec.uid);
      if (rel) v *= rel.weight;
      if (cruel) v *= 1 + (1 - t.hp / t.maxHp);
      if (honorable && (t.has("Sleep", b.now) || t.has("Stop", b.now))) v *= 0.2;
      return v;
    };
    let choice: Choice;
    let score: number;
    if (a.target === "enemies" || a.target === "random") {
      score = foes.reduce((s, t) => s + valueOn(t), 0);
      choice = { action: a, targets: foes };
    } else {
      let bt = foes[0]!, bv = -1;
      for (const t of foes) { const v = valueOn(t); if (v > bv) { bv = v; bt = t; } }
      // Finish hold-back: a friend or soft-spot rival may switch target rather than land the KO.
      const rel = b.setup.relation?.(f.spec.uid, bt.spec.uid);
      if (rel && rel.holdBack > 0 && bv >= bt.hp && foes.length > 1 && b.rng() < rel.holdBack * (ai?.holdBackX ?? 1)) {
        if (rel.note !== "friend" || b.rng() < 0.2) b.highlights.push({ t: b.now, kind: "holdback", actor: f.spec.uid, target: bt.spec.uid, text: `${f.name} held back from finishing ${bt.name}` });
        const others = foes.filter((x) => x !== bt);
        bt = others[Math.floor(b.rng() * others.length)]!;
        bv = valueOn(bt);
      }
      score = bv;
      choice = { action: a, targets: [bt] };
    }
    // Prefer faster actions a little: value per second of cast.
    score = (score / (a.cast + 1)) * (ai?.damageX ?? 1) * (1 + (b.rng() * 2 - 1) * noise);
    if (o.abilityIdx !== undefined) choice.abilityIdx = o.abilityIdx;
    if (!best || score > best.score) best = { score, choice };
  }
  return best?.choice;
}

function lowestHp(xs: Fighter[]): Fighter {
  return xs.reduce((a, b) => (b.hp < a.hp ? b : a));
}
