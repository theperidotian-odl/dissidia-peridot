// Battle engine v1: FFRK real-time ATB on 100 ms ticks, one resolved action per tick, seeded tie-breaks, so a battle
// replays exactly from its seed. Built from the Battle System & AI doc. v1 covers: ATB wait and cast bars, Haste/Slow/
// Stop, damage on both FFRK curves, elements, crits, rows, Protect/Shell, Blink, Last Stand, buffs and debuffs with
// same-stat overwrite, common bad statuses, the soul gauge, ability uses, monster phase scripts with weighted moves,
// the hero AI ladder, the flee check and limit breaks on a shared team limit gauge. Counters, multi-part bosses and
// soul break modes are engine v2.

import { BATTLE } from "../config.js";
import { stream, type Rng } from "../rng.js";
import type { Action, Effect, StatKey } from "../data/types.js";
import { Fighter, type FighterSpec } from "./fighter.js";
import { healAmount, hitChance, magBase, physBase, variance } from "./formulas.js";
import { chooseAction, type Choice } from "./ai.js";

export interface TeamSpec {
  label: string;
  fighters: FighterSpec[];
  canFlee: boolean;
  fleeRatio: number;
}

export interface Relation { weight: number; holdBack: number; note: string }

export interface BattleSetup {
  id: string;
  seed: string;
  teams: [TeamSpec, TeamSpec];
  /** Spend-factor stakes (BATTLE.stakes). */
  stakes: number;
  /** hunter uid -> target uid -> how the hunter treats the target (rivalries and friendships). */
  relation?: (hunter: string, target: string) => Relation | undefined;
  maxSeconds?: number;
}

/** [t ms, actor index, action name, target indexes, amounts (negative = heal), flags] */
export type ActionRecord = [number, number, string, number[], number[], string];

export interface BattleResult {
  id: string;
  winner: 0 | 1 | null;
  fled: 0 | 1 | null;
  seconds: number;
  fighters: Fighter[];
  log: ActionRecord[];
  highlights: { t: number; kind: string; actor: string; target?: string; text: string }[];
}

export class Battle {
  readonly fighters: Fighter[] = [];
  readonly rng: Rng;
  now = 0;
  log: ActionRecord[] = [];
  highlights: BattleResult["highlights"] = [];
  dmgByTeam = [0, 0];
  /** Each team's shared limit gauge (FFRK's LB gauge), 0 to BATTLE.limitBars x 100. */
  limit = [0, 0];

  constructor(readonly setup: BattleSetup) {
    this.rng = stream(setup.seed, `battle:${setup.id}`);
    setup.teams.forEach((t, i) => t.fighters.forEach((s) => this.fighters.push(new Fighter(s, i as 0 | 1))));
    // Stagger the first turn a little, as FFRK does (random start on the wait bar).
    for (const f of this.fighters) f.atb = this.rng() * waitMs(f, 0) * 0.5;
  }

  index(f: Fighter): number { return this.fighters.indexOf(f); }
  foes(f: Fighter): Fighter[] { return this.fighters.filter((x) => x.team !== f.team && x.alive); }
  allies(f: Fighter): Fighter[] { return this.fighters.filter((x) => x.team === f.team && x.alive); }
  downAllies(f: Fighter): Fighter[] { return this.fighters.filter((x) => x.team === f.team && x.hp <= 0 && !x.fled); }
  teamAlive(t: 0 | 1): boolean { return this.fighters.some((x) => x.team === t && x.alive); }

  run(): BattleResult {
    const maxMs = (this.setup.maxSeconds ?? BATTLE.maxSeconds) * 1000;
    let winner: 0 | 1 | null = null;
    let fled: 0 | 1 | null = null;
    let nextFleeCheck = BATTLE.fleeCheckSeconds * 1000;
    while (this.now < maxMs) {
      this.now += BATTLE.tickMs;
      this.tickStatuses();
      for (const f of this.fighters) {
        if (!f.alive || f.casting) continue;
        if (f.has("Stop", this.now) || f.has("Sleep", this.now) || f.has("Paralyze", this.now)) continue;
        const rate = f.has("Haste", this.now) ? 2 : f.has("Slow", this.now) ? 0.5 : 1;
        f.atb += BATTLE.tickMs * rate;
        if (f.atb >= waitMs(f, this.now)) {
          const c = chooseAction(this, f);
          f.atb = 0;
          if (c) f.casting = { action: c.action, targets: c.targets, readyAt: this.now + c.action.cast * 1000, ...(c.abilityIdx !== undefined ? { abilityIdx: c.abilityIdx } : {}) };
        }
      }
      // At most one ready action resolves per tick; ties go to a seeded roll.
      const ready = this.fighters.filter((f) => f.alive && f.casting && f.casting.readyAt <= this.now);
      if (ready.length) {
        ready.sort((a, b) => a.casting!.readyAt - b.casting!.readyAt);
        const first = ready.filter((f) => f.casting!.readyAt === ready[0]!.casting!.readyAt);
        const actor = first.length > 1 ? first[Math.floor(this.rng() * first.length)]! : ready[0]!;
        const c = actor.casting!;
        actor.casting = undefined;
        this.resolve(actor, { action: c.action, targets: c.targets, ...(c.abilityIdx !== undefined ? { abilityIdx: c.abilityIdx } : {}) });
      }
      const a0 = this.teamAlive(0), a1 = this.teamAlive(1);
      if (!a0 || !a1) { winner = a0 ? 0 : a1 ? 1 : null; break; }
      if (this.now >= nextFleeCheck) {
        nextFleeCheck += BATTLE.fleeCheckSeconds * 1000;
        const f = this.fleeCheck();
        if (f !== null) { fled = f; winner = f === 0 ? 1 : 0; break; }
      }
    }
    return { id: this.setup.id, winner, fled, seconds: Math.round(this.now / 100) / 10, fighters: this.fighters, log: this.log, highlights: this.highlights };
  }

  private tickStatuses(): void {
    if (this.now % 3000 !== 0) return;
    for (const f of this.fighters) {
      if (!f.alive) continue;
      if (f.has("Poison", this.now)) this.damage(undefined, f, Math.max(1, Math.round(f.maxHp / 16)), "");
      if (f.has("Regen", this.now)) f.hp = Math.min(f.maxHp, f.hp + Math.round(f.maxHp * 0.03));
    }
  }

  private fleeCheck(): 0 | 1 | null {
    const secs = this.now / 1000;
    for (const t of [0, 1] as const) {
      const team = this.setup.teams[t];
      if (!team.canFlee) continue;
      const ours = this.fighters.filter((f) => f.team === t);
      const theirs = this.fighters.filter((f) => f.team !== t);
      const ourHp = ours.reduce((s, f) => s + (f.alive ? f.hp : 0), 0);
      const theirHp = theirs.reduce((s, f) => s + (f.alive ? f.hp : 0), 0);
      const ourDps = this.dmgByTeam[t]! / secs + 1;
      const theirDps = this.dmgByTeam[1 - t]! / secs + 1;
      const ourTtk = ourHp / theirDps; // how long until we fall
      const theirTtk = theirHp / ourDps;
      const down = ours.filter((f) => f.hp <= 0).length;
      const losing = ourTtk * team.fleeRatio < theirTtk;
      if (losing && (down >= 2 || down >= ours.length / 2)) {
        for (const f of ours) f.fled = true;
        this.highlights.push({ t: this.now, kind: "flee", actor: ours[0]!.spec.uid, text: `${team.label} fled the battle` });
        return t;
      }
    }
    return null;
  }

  // ---------- resolving an action ----------

  resolve(actor: Fighter, c: Choice): void {
    const a = c.action;
    const idx = this.index(actor);
    actor.turns++;
    // Pay for it
    if (c.abilityIdx !== undefined) actor.uses[c.abilityIdx] = Math.max(0, (actor.uses[c.abilityIdx] ?? 0) - 1);
    if (a.kind === "lb") {
      this.limit[actor.team] = Math.max(0, this.limit[actor.team]! - BATTLE.limitPerBar);
      actor.lbUsed.add(a.name);
      this.highlights.push({ t: this.now, kind: "lb", actor: actor.spec.uid, text: `${actor.name} unleashed the limit break ${a.name}` });
    } else if (a.kind === "sb") {
      actor.gauge -= sbCost(a);
      this.addLimit(actor.team, BATTLE.limitPerSb);
      this.highlights.push({ t: this.now, kind: "sb", actor: actor.spec.uid, text: `${actor.name} used the soul break ${a.name}` });
    } else if (actor.spec.kind !== "monster") {
      actor.gauge = Math.min(BATTLE.gaugePerBar * BATTLE.gaugeBars, actor.gauge + (a.kind === "attack" ? BATTLE.gaugeAttack : a.kind === "hero-ability" ? BATTLE.gaugeHeroAbility : BATTLE.gaugeAbility));
    }
    const confused = actor.has("Confuse", this.now);
    let targets = c.targets.filter((t) => t.alive || (a.effects.some((e) => e.kind === "raise") && t.hp <= 0 && !t.fled));
    const foes = this.foes(actor);
    if (!targets.length) {
      if (a.target === "enemy" || a.target === "random") targets = foes.length ? [foes[Math.floor(this.rng() * foes.length)]!] : [];
      else if (a.target === "enemies") targets = foes;
      else targets = [actor];
    }
    if (confused) {
      const all = this.fighters.filter((f) => f.alive);
      targets = [all[Math.floor(this.rng() * all.length)]!];
    }
    const amounts: number[] = [];
    const flagSet = new Set<string>();
    if (a.formula === "heal") {
      for (const t of targets) {
        const amt = actor.spec.kind === "monster" ? Math.round(t.maxHp * Math.min(1, a.power)) : Math.round(healAmount(a.power, actor.stat("mnd", this.now)));
        const before = t.hp;
        t.hp = Math.min(t.maxHp, t.hp + amt);
        actor.healingDone += t.hp - before;
        amounts.push(-(t.hp - before));
      }
    } else if (a.formula !== "none") {
      const hitsTargets = a.target === "random" ? Array.from({ length: a.hits }, () => foes[Math.floor(this.rng() * foes.length)]).filter((x): x is Fighter => !!x) : targets;
      const perHit = a.target === "random" ? 1 : a.hits;
      for (const t of hitsTargets) {
        let total = 0;
        for (let h = 0; h < perHit; h++) {
          if (!t.alive) break;
          const r = this.hit(actor, t, a);
          if (r.flag) flagSet.add(r.flag);
          total += r.dmg;
        }
        amounts.push(total);
      }
      targets = hitsTargets;
    }
    for (const e of a.effects) this.applyEffect(actor, targets, e);
    this.log.push([this.now, idx, a.name, targets.map((t) => this.index(t)), amounts, [...flagSet].join(" ")]);
  }

  private hit(actor: Fighter, t: Fighter, a: Action): { dmg: number; flag: string } {
    let flag = "";
    if (a.formula === "phys" || a.formula === "hybrid") {
      if (!a.ranged && t.blink > 0) { t.blink--; return { dmg: 0, flag: "blink" }; }
      const chance = hitChance(actor.stat("acc", this.now), t.stat("eva", this.now), actor.has("Blind", this.now));
      if (this.rng() > chance) return { dmg: 0, flag: "miss" };
    }
    let dmg = expectedHit(this, actor, t, a) / Math.max(1, a.hits);
    dmg *= variance(this.rng());
    if (actor.spec.kind === "monster" && (a.formula === "phys") && this.rng() < BATTLE.critMonster) { dmg *= 1.5; flag = "crit"; }
    const elem = elementMult(t, a.element);
    if (elem < 0) {
      const heal = Math.round(-elem * dmg);
      t.hp = Math.min(t.maxHp, t.hp + heal);
      return { dmg: 0, flag: "absorb" };
    }
    if (elem >= 2) flag = flag || "weak";
    if (elem === 0) flag = "null";
    const cap = a.overstrike ? BATTLE.overstrikeCap : BATTLE.damageCap;
    const final = Math.min(cap, Math.max(elem === 0 ? 0 : 1, Math.round(dmg)));
    this.damage(actor, t, final, flag);
    return { dmg: final, flag };
  }

  damage(actor: Fighter | undefined, t: Fighter, amount: number, _flag: string): void {
    if (!t.alive) return;
    t.hp -= amount;
    t.damageTaken += amount;
    if (actor) { actor.damageDealt += amount; this.dmgByTeam[actor.team] = (this.dmgByTeam[actor.team] ?? 0) + amount; }
    if (t.spec.kind !== "monster") t.gauge = Math.min(BATTLE.gaugePerBar * BATTLE.gaugeBars, t.gauge + Math.min(BATTLE.gaugeHitMax, (100 * amount) / t.maxHp));
    if (t.spec.kind === "hero") this.addLimit(t.team, (BATTLE.limitPerHpLost * Math.min(amount, t.maxHp)) / t.maxHp);
    if (t.statuses.has("Sleep") || t.statuses.has("Confuse")) { t.statuses.delete("Sleep"); t.statuses.delete("Confuse"); }
    if (t.hp <= 0) {
      if (t.lastStand) { t.lastStand = false; t.hp = 1; return; }
      t.hp = 0;
      t.casting = undefined;
      t.buffs = [];
      if (actor) { actor.kos.push(t.spec.uid); t.koBy = actor.spec.uid; }
      if (t.spec.kind === "hero" || (actor?.spec.kind === "hero" && t.spec.boss)) {
        this.highlights.push({ t: this.now, kind: "ko", actor: actor?.spec.uid ?? "", target: t.spec.uid, text: `${actor?.name ?? "Poison"} knocked out ${t.name}` });
      }
    }
  }

  addLimit(team: 0 | 1, points: number): void {
    this.limit[team] = Math.min(BATTLE.limitBars * BATTLE.limitPerBar, this.limit[team]! + points);
  }

  private applyEffect(actor: Fighter, targets: Fighter[], e: Effect): void {
    const now = this.now;
    const pickTo = (to: string): Fighter[] =>
      to === "self" ? [actor] : to === "allies" ? this.allies(actor) : to === "ally" ? targets.filter((t) => t.team === actor.team) : to === "enemies" ? this.foes(actor) : targets.filter((t) => t.team !== actor.team);
    switch (e.kind) {
      case "buff": {
        const key = Object.keys(e.stats).sort().join(",") + (Object.values(e.stats)[0]! < 0 ? "-" : "+");
        const dur = e.seconds * 1000;
        for (const t of pickTo(e.to)) {
          if (Object.values(e.stats)[0]! < 0 && t.spec.boss && this.rng() < 0.3) continue; // break resistance Lv5 (GUESS)
          t.buffs = t.buffs.filter((b) => b.key !== key && b.until >= now);
          t.buffs.push({ key, stats: e.stats as Partial<Record<StatKey, number>>, until: now + dur });
        }
        break;
      }
      case "status":
        for (const t of pickTo(e.to)) {
          const bad = t.team !== actor.team;
          if (bad) {
            if (t.spec.immune?.some((s) => s.toLowerCase().startsWith(e.status.toLowerCase()))) continue;
            let chance = e.chance;
            if (t.spec.kind !== "monster") chance *= 0.4; // heroes resist (FFRK 3 + 3 x HitRate / ResistClass, simplified, GUESS)
            if (t.spec.boss) chance *= 0.3;
            if (this.rng() > chance) continue;
          }
          if (e.status === "Blink") { t.blink = Math.max(t.blink, 1); continue; }
          if (e.status === "Last Stand") { t.lastStand = true; continue; }
          if (e.status === "Haste") t.statuses.delete("Slow");
          if (e.status === "Slow") t.statuses.delete("Haste");
          if (e.status === "Stun") { t.casting = undefined; continue; }
          t.statuses.set(e.status, now + e.seconds * 1000);
        }
        break;
      case "heal":
        for (const t of pickTo(e.to)) t.hp = Math.min(t.maxHp, t.hp + Math.round(healAmount(e.power, actor.stat("mnd", now))));
        break;
      case "gauge":
        for (const t of pickTo(e.to)) if (t.spec.kind !== "monster") t.gauge = Math.min(BATTLE.gaugePerBar * BATTLE.gaugeBars, t.gauge + e.points);
        break;
      case "raise":
        for (const t of this.downAllies(actor).slice(0, 1)) { t.hp = Math.max(1, Math.round(t.maxHp * e.pct)); t.atb = 0; }
        break;
    }
  }
}

export function waitMs(f: Fighter, now: number): number {
  return Math.max(1000, (4.5 - f.stat("spd", now) / 150) * 1000);
}

export function sbCost(a: Action): number {
  if (a.gauge && a.gauge > 0) return a.gauge;
  return BATTLE.gaugePerBar;
}

export function elementMult(t: Fighter, elements: string[]): number {
  if (!elements.length) return 1;
  const has = (list: string[] | undefined) => elements.some((e) => list?.some((x) => x.toLowerCase().includes(e.toLowerCase())));
  if (has(t.spec.absorb)) return -1;
  if (has(t.spec.nullify)) return 0;
  if (has(t.spec.weak)) return 2;
  if (has(t.spec.resist)) return 0.5;
  return 1;
}

/** Expected damage of one use of an action on one target (no variance, hit chance or crit), used by the AI and by hits. */
export function expectedHit(b: Battle, actor: Fighter, t: Fighter, a: Action): number {
  const onHero = t.spec.kind !== "monster";
  const now = b.now;
  let base = 0;
  if (a.formula === "phys") base = physBase(actor.stat("atk", now), t.stat("def", now), onHero);
  else if (a.formula === "mag") base = magBase(a.type === "WHT" ? actor.stat("mnd", now) : actor.stat("mag", now), t.stat("res", now), onHero);
  else if (a.formula === "hybrid") base = Math.max(physBase(actor.stat("atk", now), t.stat("def", now), onHero), magBase(actor.stat("mag", now), t.stat("res", now), onHero));
  else return 0;
  let dmg = 5 + base * a.power;
  // Hero vs hero (grunts included): FFRK has no PvP, so scale it to keep duels at 15 to 25 hits. GUESS
  if (actor.spec.kind !== "monster" && onHero) dmg *= BATTLE.pvpScale;
  if (a.formula === "phys" && !a.ranged) {
    const back = (actor.spec.row === "back" ? 1 : 0) + (t.spec.row === "back" ? 1 : 0);
    if (back === 1) dmg *= BATTLE.backRowPhys;
    if (back === 2) dmg *= 0.3;
  }
  return dmg;
}
