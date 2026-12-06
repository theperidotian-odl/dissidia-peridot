// The world sim: one whole cycle (4 sessions of 8 hours) on a 1-minute clock, from the cycle seed. Parties form, pick
// goals by personality, walk the hex map, clear dungeons, fight monsters, grunt squads and each other, take territory,
// crystals and castles, rest at inns and camps, level up, find relics, lose lives and respawn, and sit on thrones.
// Every change is written to the event timeline; the timeline is all the site ever sees.

import { BALANCE, BATTLE, CYCLE, EXP, HERO, JUDGMENT, PACE } from "../config.js";
import { int, pick, shuffle, stream, weighted, type Rng } from "../rng.js";
import type { Enemy, GameData, Side, Stats } from "../data/types.js";
import { GOAL_WEIGHT_KEYS, SIDES, STAT_KEYS, other } from "../data/types.js";
import { Battle, type BattleResult, type Relation, type TeamSpec } from "../battle/engine.js";
import type { FighterSpec } from "../battle/fighter.js";
import { gruntSpec, heroSpec, heroStats, monsterSpec } from "../battle/build.js";
import { Timeline, type GameEvent } from "../events/types.js";
import { distance, findPath, neighbours } from "../world/hex.js";
import { TERRAIN_COST, type Feature, type World } from "../world/mapgen.js";
import type { Goal, GoalKind, HeroState, Holdable, Party, Squad, ThroneSit } from "./state.js";

/** Sprite sheet id for a fighter (site/sprites/index.json): heroes by id, grunts by job id, monsters by name. */
function spriteId(f: { kind: string; uid: string; charId?: string; name: string }): string {
  if (f.kind === "grunt") return f.charId ?? f.uid;
  if (f.kind === "monster") return "enemy-" + f.name.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return f.uid;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

export interface BattleRecord {
  id: string;
  t: number;
  spot: string;
  kind: string;
  /** Fighter names and teams: [name, team, uid] */
  /** [name, team, uid, sprite id]: the sprite id is the hero id, the grunt's job id, or "enemy-<name slug>" for monsters. */
  fighters: [string, number, string, string][];
  log: BattleResult["log"];
  winner: number | null;
  seconds: number;
}

export interface CycleResult {
  world: World;
  events: GameEvent[];
  battles: BattleRecord[];
  heroes: HeroState[];
  winner: Side | null;
  ending: "throne" | "wipe" | "judgment";
  endedAt: number;
  scores?: Record<Side, number>;
}

export class CycleSim {
  readonly tl = new Timeline();
  readonly battles: BattleRecord[] = [];
  readonly heroes = new Map<string, HeroState>();
  readonly parties = new Map<string, Party>();
  readonly squads: Squad[] = [];
  readonly owner: (Side | undefined)[];
  readonly holdables: Holdable[] = [];
  readonly sits = new Map<Side, ThroneSit>(); // keyed by the side whose throne is being sat on
  readonly rng: Rng;
  private partySeq = 0;
  private squadSeq = 0;
  private battleSeq = 0;
  private fallen: { side: Side; how: "throne" | "wipe" } | undefined;
  private enemyCache = new Map<string, Enemy[]>();
  private featureAt = new Map<number, Feature>();
  t = 0;

  constructor(readonly data: GameData, readonly world: World) {
    this.rng = stream(world.seed, "sim");
    const n = world.grid.w * world.grid.h;
    this.owner = new Array<Side | undefined>(n).fill(undefined);
    for (let i = 0; i < n; i++) {
      const r = world.regions[world.region[i]!]!;
      if (r.base) this.owner[i] = r.base;
    }
    for (const f of world.features) {
      this.featureAt.set(f.hex, f);
      if (f.kind === "crystal" || f.kind === "castle") this.holdables.push({ featureId: f.id, hex: f.hex, name: f.name, holder: f.side, pressure: undefined });
      if (f.kind === "castle" && f.side) this.owner[f.hex] = f.side;
    }
    const drafted = (s: Side) => world.draft.filter((d) => d.side === s).length;
    for (const d of world.draft) {
      const c = data.characters.find((x) => x.id === d.id)!;
      const variant = d.variant ? data.variants.find((v) => v.id === d.id && v.name === d.variant) : undefined;
      const kitAbilities = data.kits[d.id]?.abilities.map((a) => data.abilities[a]?.usesR1 ?? 2) ?? [];
      const h: HeroState = {
        id: d.id, name: variant ? variant.name : c.name, side: d.side, level: HERO.startLevel, exp: 0, hp: 0, gauge: 0,
        uses: kitAbilities, hone: 1, unlocked: new Set(), relics: [], lives: HERO.lives + (drafted(other(d.side)) / Math.max(1, drafted(d.side)) >= BALANCE.extraLivesAtOdds ? 1 : 0), downUntil: undefined, fullyDefeated: false,
        party: undefined, hex: world.bases[d.side].throne,
        record: { battles: 0, wins: 0, kos: 0, heroKos: 0, fullDefeats: 0, defeats: 0, dungeons: 0, damage: 0, healing: 0, relics: 0 },
        ...(variant ? { variant } : {}),
      };
      h.hp = this.maxHp(h);
      this.heroes.set(d.id, h);
    }
  }

  // ---------- helpers ----------

  emit(e: Omit<GameEvent, "t"> & { t?: number }): void {
    this.tl.push({ ...e, t: e.t ?? this.t });
  }
  place(hex: number): string { return this.world.placeName[hex] ?? "somewhere"; }
  /** "at Cornelia" or "near Cornelia", for log lines. */
  at(hex: number): string { const p = this.place(hex); return p.startsWith("near ") ? p : `at ${p}`; }
  session(t = this.t): number { return Math.min(CYCLE.sessions, Math.floor(t / (CYCLE.sessionHours * HOUR)) + 1); }
  maxHp(h: HeroState): number { return heroStats(this.data.characters.find((c) => c.id === h.id)!, h.level, h.variant).hp; }
  label(p: Party): string { return `${this.heroes.get(p.members[0]!)?.name ?? "A"}'s party`; }
  sideName(s: Side): string { return s === "cosmos" ? "Cosmos" : "Chaos"; }
  alive(h: HeroState): boolean { return !h.fullyDefeated && h.downUntil === undefined; }
  avgLevel(side: Side): number {
    const hs = [...this.heroes.values()].filter((h) => h.side === side && !h.fullyDefeated);
    return hs.length ? hs.reduce((s, h) => s + h.level, 0) / hs.length : HERO.startLevel;
  }
  inBase(hex: number, side: Side): boolean { return this.world.region[hex] === this.world.bases[side].region; }
  hexCost(i: number): number {
    const base = TERRAIN_COST[this.world.terrain[i]!];
    return this.world.road[i] ? PACE.minutesPerHexRoad : PACE.minutesPerHexOffRoad * (base > 1.5 ? 1.4 : 1);
  }
  path(from: number, to: number): number[] {
    return findPath(this.world.grid, from, to, (i) => (this.world.road[i] ? 0.6 : TERRAIN_COST[this.world.terrain[i]!]));
  }
  /** How outnumbered a side is: enemy heroes still in the war over its own, clamped to [1, BALANCE.maxOdds]. */
  odds(side: Side): number {
    let mine = 0, theirs = 0;
    for (const h of this.heroes.values()) if (!h.fullyDefeated) { if (h.side === side) mine++; else theirs++; }
    return Math.min(BALANCE.maxOdds, Math.max(1, theirs / Math.max(1, mine)));
  }
  standingShare(side: Side): number {
    const hs = [...this.heroes.values()].filter((h) => h.side === side);
    return hs.length ? hs.filter((h) => !h.fullyDefeated).length / hs.length : 0;
  }
  crystalsHeld(side: Side): number { return this.holdables.filter((h) => h.holder === side && h.featureId.startsWith("crystal")).length; }

  // ---------- main loop ----------

  run(endAt = CYCLE.sessions * CYCLE.sessionHours * HOUR): CycleResult {
    this.emit({ type: "cycle.start", units: this.world.draft.map((d) => d.id), text: `Cycle ${this.world.cycle} begins: ${this.world.draft.filter((d) => d.side === "cosmos").length} heroes answer Cosmos, ${this.world.draft.filter((d) => d.side === "chaos").length} answer Chaos.`, weight: 5, data: { regions: this.world.regions.map((r) => r.name) } });
    for (const d of this.world.draft) {
      const h = this.heroes.get(d.id)!;
      this.emit({ type: "unit.drafted", units: [d.id], text: `${h.name} joins ${this.sideName(d.side)}.`, weight: 1, data: { side: d.side } });
      if (d.variant) this.emit({ type: "variant.rolled", units: [d.id], text: `${h.name} arrives as a variant this cycle.`, weight: 3, data: { variant: d.variant } });
    }
    for (this.t = 0; this.t < endAt && !this.fallen; this.t += MIN) this.step();
    let winner: Side | null = null;
    let ending: CycleResult["ending"] = "judgment";
    let scores: Record<Side, number> | undefined;
    if (this.fallen) {
      winner = other(this.fallen.side);
      ending = this.fallen.how;
    } else {
      scores = { cosmos: 0, chaos: 0 };
      for (const s of SIDES) {
        scores[s] = this.owner.filter((o) => o === s).length * JUDGMENT.perHex + this.crystalsHeld(s) * JUDGMENT.perCrystal + Math.round(JUDGMENT.heroesStanding * this.standingShare(s));
      }
      winner = scores.cosmos === scores.chaos ? null : scores.cosmos > scores.chaos ? "cosmos" : "chaos";
      this.emit({ type: "crystal.judgment", units: [], text: `The crystals judge the war: Cosmos ${scores.cosmos}, Chaos ${scores.chaos}. ${winner ? `${this.sideName(winner)} prevails.` : "Neither side prevails."}`, weight: 5, data: { scores } });
    }
    this.emit({ type: "cycle.end", units: [], text: `Cycle ${this.world.cycle} ends. ${winner ? `${this.sideName(winner)} wins` : "A draw"} (${ending}).`, weight: 5, data: { winner, ending } });
    return { world: this.world, events: this.tl.sorted(), battles: this.battles, heroes: [...this.heroes.values()], winner, ending, endedAt: this.t, ...(scores ? { scores } : {}) };
  }

  step(): void {
    const t = this.t;
    if (t % (CYCLE.sessionHours * HOUR) === 0) this.emit({ type: "session.start", units: [], text: `Session ${this.session()} begins.`, weight: 4, data: { session: this.session() } });
    this.respawns();
    for (const s of SIDES) this.formParties(s);
    if (t % (PACE.gruntSpawnMinutes * MIN) === 0) for (const s of SIDES) this.spawnSquad(s);
    if (t > 0 && t % (PACE.castleSpawnMinutes * MIN) === 0) this.castleMusters();
    for (const p of [...this.parties.values()]) this.actParty(p);
    for (const q of [...this.squads]) this.actSquad(q);
    this.contacts();
    this.holds();
    this.thrones();
    if (t % (10 * MIN) === 0) this.snapshot();
    // Out of battle, heroes recover 1% HP a minute (GUESS).
    if (t % MIN === 0) for (const h of this.heroes.values()) if (this.alive(h)) h.hp = Math.min(this.maxHp(h), h.hp + Math.ceil(this.maxHp(h) * 0.01));
  }

  /** Positions and state every 10 minutes, so the map can be drawn at any time without replaying every move. */
  private snapshot(): void {
    this.emit({
      type: "world.snapshot", units: [], text: "", weight: 0,
      data: {
        squads: this.squads.map((q) => [q.id, q.side, q.hex, q.units.length, q.units[0]?.job ?? ""]),
        parties: [...this.parties.values()].map((p) => [p.id, p.side, p.hex, p.members, p.goal?.label ?? "", p.dungeon ? p.dungeon.name : ""]),
        heroes: [...this.heroes.values()].map((h) => [h.id, h.level, h.lives, Math.round((100 * h.hp) / Math.max(1, this.maxHp(h))), h.party ?? "", h.hex, h.fullyDefeated ? 1 : 0, h.downUntil !== undefined ? 1 : 0]),
        holders: this.holdables.map((h) => [h.featureId, h.holder ?? ""]),
      },
    });
  }

  // ---------- heroes: lives and parties ----------

  private respawns(): void {
    for (const h of this.heroes.values()) {
      if (h.downUntil !== undefined && h.downUntil <= this.t) {
        h.downUntil = undefined;
        h.hp = this.maxHp(h);
        h.hex = this.world.bases[h.side].throne;
        this.emit({ type: "unit.respawn", units: [h.id], spot: String(h.hex), text: `${h.name} returns to ${this.place(h.hex)} (${h.lives} ${h.lives === 1 ? "life" : "lives"} left).`, weight: 2 });
      }
    }
  }

  private bond(a: string, b: string): number {
    let s = 0;
    for (const p of this.data.pairings) if (p.from === a && p.to === b) s += /antagonist|betrayal/i.test(p.bond) ? -1 : 2;
    for (const r of this.data.rivalries) if ((r.hunter === a && r.target === b) || (r.hunter === b && r.target === a)) {
      if (/never share/i.test(r.sameSide)) return -99;
      s += 1;
    }
    const ca = this.data.characters.find((c) => c.id === a)!, cb = this.data.characters.find((c) => c.id === b)!;
    if (ca.realm === cb.realm) s += 1;
    return s;
  }

  private formParties(side: Side): void {
    const free = [...this.heroes.values()].filter((h) => h.side === side && this.alive(h) && !h.party);
    if (!free.length) return;
    // Join a party of their side waiting at the same base, if it has room.
    const rng = stream(this.world.seed, `form:${side}:${this.t}`);
    const roleRank = (h: HeroState) => ({ Leader: 0, Solo: 1, Pair: 2, Joiner: 3 } as Record<string, number>)[this.data.ai[h.id]?.partyRole ?? "Joiner"] ?? 3;
    const pool = shuffle(rng, free).sort((a, b) => roleRank(a) - roleRank(b));
    while (pool.length) {
      const lead = pool.shift()!;
      const ai = this.data.ai[lead.id];
      const size = Math.max(1, Math.min(HERO.maxPartySize, Math.round(ai?.partySize ?? 4)));
      // A lone respawned hero rejoins a party still in the base before founding a new one.
      const waiting = [...this.parties.values()].find((p) => p.side === side && p.hex === lead.hex && p.members.length < HERO.maxPartySize && !p.dungeon && p.members.every((m) => this.bond(m, lead.id) > -99));
      if (waiting && this.t > 0) {
        waiting.members.push(lead.id);
        lead.party = waiting.id;
        this.emit({ type: "party.form", units: [lead.id], party: waiting.id, spot: String(waiting.hex), text: `${lead.name} joins ${this.label(waiting)} ${this.at(waiting.hex)}.`, weight: 2, data: { members: [lead.id] } });
        continue;
      }
      const members = [lead];
      while (members.length < size && pool.length) {
        const scored = pool.map((h) => ({ h, s: members.reduce((s, m) => s + this.bond(m.id, h.id), 0) + rng() }));
        scored.sort((a, b) => b.s - a.s);
        if (scored[0]!.s < -50) break;
        const pickH = scored[0]!.h;
        pool.splice(pool.indexOf(pickH), 1);
        members.push(pickH);
      }
      const id = `p-${side}-${++this.partySeq}`;
      const p: Party = { id, side, members: members.map((m) => m.id), hex: lead.hex, goal: undefined, goalSince: this.t, path: [], busyUntil: this.t, gil: 0, cleared: new Set() };
      for (const m of members) m.party = id;
      this.parties.set(id, p);
      this.emit({ type: "party.form", units: p.members, party: id, spot: String(p.hex), text: `${members.map((m) => m.name).join(", ")} band together as ${this.label(p)}.`, weight: 2, data: { members: p.members } });
    }
  }

  private removeFromParty(h: HeroState, reason: string): void {
    const p = h.party ? this.parties.get(h.party) : undefined;
    h.party = undefined;
    if (!p) return;
    p.members = p.members.filter((m) => m !== h.id);
    this.emit({ type: "party.split", units: [h.id], party: p.id, text: `${h.name} leaves ${p.members.length ? this.label(p) : "the party"} (${reason}).`, weight: 1, data: { left: [h.id] } });
    if (!p.members.length) {
      this.parties.delete(p.id);
      this.emit({ type: "party.disband", units: [], party: p.id, text: `The party disbands.`, weight: 1 });
    }
  }

  // ---------- goals ----------

  private pickGoal(p: Party): void {
    const members = p.members.map((m) => this.heroes.get(m)!);
    const lead = members[0]!;
    const ai = this.data.ai[lead.id];
    const rng = stream(this.world.seed, `goal:${p.id}:${this.t}`);
    const hpFrac = members.reduce((s, h) => s + h.hp / this.maxHp(h), 0) / members.length;
    const usesLeft = members.reduce((s, h) => s + h.uses.reduce((a, b) => a + b, 0), 0);
    let goal: Goal | undefined;
    if (hpFrac < (ai?.restHp ?? PACE.restBelowHp) || usesLeft === 0) goal = this.restGoal(p);
    if (!goal) {
      const weights = ai?.goals ?? { crystalGuard: 20, huntHeroes: 15, dungeonDive: 25, takeTerritory: 20, escortAllies: 10, thronePush: 10 };
      // Outnumbered sides go for the crystals harder: they can't hold the map, but crystals can turn the war (BALANCE).
      const crystalX = 1 + BALANCE.crystalGoalPerOdds * (this.odds(p.side) - 1);
      const order = GOAL_WEIGHT_KEYS.map((k) => ({ k, w: weights[k] * (k === "crystalGuard" ? crystalX : 1) }));
      for (let tries = 0; tries < 4 && !goal; tries++) {
        const k = weighted(rng, order, (x) => x.w).k;
        goal = this.goalFor(p, k, rng);
      }
    }
    goal ??= this.territoryGoal(p, rng);
    if (!goal) return;
    const changed = p.goal?.kind !== goal.kind || p.goal?.hex !== goal.hex;
    p.goal = goal;
    p.goalSince = this.t;
    p.path = this.path(p.hex, goal.hex);
    if (changed) this.emit({ type: "party.goal", units: p.members, party: p.id, spot: String(p.hex), text: `${this.label(p)} sets out to ${goal.label}.`, weight: 1, data: { goal: goal.kind, hex: goal.hex } });
  }

  private nearest<T extends { hex: number }>(from: number, xs: T[]): T | undefined {
    let best: T | undefined, bd = Infinity;
    for (const x of xs) { const d = distance(this.world.grid, from, x.hex); if (d < bd) { bd = d; best = x; } }
    return best;
  }

  private restGoal(p: Party): Goal | undefined {
    const inns = this.world.features.filter((f) => f.kind === "town" || (f.kind === "castle" && this.holder(f.id) !== other(p.side)) || (f.kind === "throne" && f.side === p.side));
    const f = this.nearest(p.hex, inns);
    if (f && distance(this.world.grid, p.hex, f.hex) <= 8) return { kind: "rest", hex: f.hex, label: `rest at ${f.name}` };
    return { kind: "rest", hex: p.hex, label: `make camp ${this.place(p.hex).startsWith("near") ? this.place(p.hex) : `in ${this.place(p.hex)}`}` };
  }

  private holder(featureId: string): Side | undefined { return this.holdables.find((h) => h.featureId === featureId)?.holder; }

  private goalFor(p: Party, k: (typeof GOAL_WEIGHT_KEYS)[number], rng: Rng): Goal | undefined {
    const f = this.world.features;
    switch (k) {
      case "crystalGuard": {
        const crystals = f.filter((x) => x.kind === "crystal");
        const take = crystals.filter((c) => this.holder(c.id) !== p.side);
        const c = take.length ? this.nearest(p.hex, take) : pick(rng, crystals);
        if (!c) return undefined;
        return { kind: "crystal", hex: c.hex, label: take.includes(c) ? `take the ${c.name}` : `guard the ${c.name}` };
      }
      case "huntHeroes": {
        const foes = [...this.parties.values()].filter((q) => q.side !== p.side && !q.dungeon && !this.inBase(q.hex, q.side));
        const q = this.nearest(p.hex, foes);
        if (!q) return undefined;
        return { kind: "hunt", hex: q.hex, label: `hunt ${this.label(q)}`, targetParty: q.id };
      }
      case "dungeonDive": {
        const avg = p.members.reduce((s, m) => s + this.heroes.get(m)!.level, 0) / p.members.length;
        const ds = f.filter((x) => x.kind === "dungeon" && !p.cleared.has(x.id));
        // Prefer dungeons near the party's strength: tier 1-5 against level 50-99.
        const d = this.nearest(p.hex, ds.filter((x) => (this.data.dungeons.find((y) => y.id === x.dungeonId)?.tier ?? 1) <= Math.max(2, Math.ceil((avg - 30) / 14)))) ?? this.nearest(p.hex, ds);
        if (!d) return undefined;
        return { kind: "dungeon", hex: d.hex, label: `clear ${d.name}`, dungeonId: d.dungeonId! };
      }
      case "takeTerritory": {
        const castles = f.filter((x) => x.kind === "castle" && this.holder(x.id) !== p.side);
        if (castles.length && rng() < 0.5) { const c = this.nearest(p.hex, castles)!; return { kind: "castle", hex: c.hex, label: `take ${c.name}` }; }
        return this.territoryGoal(p, rng);
      }
      case "escortAllies": {
        const allies = [...this.parties.values()].filter((q) => q.side === p.side && q.id !== p.id && !q.dungeon && q.goal && q.goal.kind !== "rest");
        const q = this.nearest(p.hex, allies);
        if (!q) return undefined;
        return { kind: "escort", hex: q.goal!.hex, label: `back up ${this.label(q)}`, targetParty: q.id };
      }
      case "thronePush": {
        if (this.session() <= PACE.noThroneSession) return undefined;
        const throne = this.world.bases[other(p.side)].throne;
        return { kind: "throne", hex: throne, label: `march on the ${other(p.side) === "cosmos" ? "Throne of Harmony" : "Throne of Discord"}` };
      }
    }
  }

  private territoryGoal(p: Party, rng: Rng): Goal | undefined {
    // A region where this side holds the least, nearest first among a few candidates.
    const counts = this.world.regions.map((r, i) => ({ i, r, hex: r.center, mine: 0, total: 0 }));
    this.world.region.forEach((r, i) => { const c = counts[r]!; c.total++; if (this.owner[i] === p.side) c.mine++; });
    const cands = counts.filter((c) => !c.r.base && c.mine / c.total < 0.6).sort((a, b) => distance(this.world.grid, p.hex, a.hex) - distance(this.world.grid, p.hex, b.hex)).slice(0, 3);
    if (!cands.length) return undefined;
    const c = pick(rng, cands);
    return { kind: "territory", hex: c.hex, label: `claim ${c.r.name}` };
  }

  // ---------- party actions ----------

  private actParty(p: Party): void {
    if (!this.parties.has(p.id) || this.t < p.busyUntil) return;
    if (p.dungeon) { this.dungeonRoom(p); return; }
    if (!p.goal || this.t - p.goalSince >= PACE.goalRepickMinutes * MIN) this.pickGoal(p);
    const g = p.goal;
    if (!g) return;
    if (g.kind === "hunt" && g.targetParty) {
      const q = this.parties.get(g.targetParty);
      if (!q || q.dungeon) { p.goal = undefined; return; }
      if (q.hex !== g.hex) { g.hex = q.hex; p.path = this.path(p.hex, q.hex); }
    }
    if (p.hex === g.hex || !p.path.length) { this.arrive(p, g); return; }
    const next = p.path.shift()!;
    this.moveParty(p, next);
  }

  private moveParty(p: Party, next: number): void {
    const from = p.hex;
    p.hex = next;
    for (const m of p.members) this.heroes.get(m)!.hex = next;
    const mins = this.hexCost(next);
    p.busyUntil = this.t + mins * MIN;
    // mins: how long the step takes, so the map can glide the party across it.
    this.emit({ type: "party.move", units: p.members, party: p.id, spot: String(next), text: `${this.label(p)} moves from ${this.place(from)} to ${this.place(next)}.`, weight: 1, data: { from, to: next, mins } });
    this.claim(next, p.side, p.members);
    // Wild hexes (not held by this side, not a town) can hold monsters.
    const f = this.featureAt.get(next);
    if (this.owner[next] !== p.side && f?.kind !== "town" && !this.world.regions[this.world.region[next]!]!.base) {
      const rng = stream(this.world.seed, `enc:${p.id}:${this.t}`);
      if (rng() < PACE.encounterChance) this.encounter(p, rng);
    }
  }

  private claim(hex: number, side: Side, units: string[]): void {
    const f = this.featureAt.get(hex);
    if (f && (f.kind === "town" || f.kind === "castle" || f.kind === "crystal" || f.kind === "throne" || f.kind === "gate")) return;
    if (this.world.regions[this.world.region[hex]!]!.base) return;
    if (this.owner[hex] === side) return;
    const prev = this.owner[hex];
    this.owner[hex] = side;
    this.emit({ type: "territory.flip", units, spot: String(hex), text: `${this.sideName(side)} takes ${this.place(hex)}${prev ? ` from ${this.sideName(prev)}` : ""}.`, weight: 1, data: { side, prev: prev ?? null } });
  }

  private arrive(p: Party, g: Goal): void {
    switch (g.kind) {
      case "dungeon": {
        const d = this.data.dungeons.find((x) => x.id === g.dungeonId);
        if (!d || p.cleared.has(d.id)) { p.goal = undefined; return; }
        const rooms = Math.max(3, Math.min(6, d.rooms));
        p.dungeon = { id: d.id, hex: p.hex, room: 0, rooms, name: d.name };
        this.emit({ type: "dungeon.enter", units: p.members, party: p.id, spot: String(p.hex), text: `${this.label(p)} enters ${d.name} (${rooms} rooms).`, weight: 2, data: { dungeon: d.id, rooms } });
        return;
      }
      case "rest": {
        const f = this.featureAt.get(p.hex);
        const inn = f && (f.kind === "town" || f.kind === "castle" || f.kind === "throne");
        for (const m of p.members) {
          const h = this.heroes.get(m)!;
          h.hp = inn ? this.maxHp(h) : Math.min(this.maxHp(h), h.hp + Math.round(this.maxHp(h) / 2));
          h.uses = this.fullUses(h, inn ? 1 : 0.5);
        }
        p.busyUntil = this.t + (inn ? PACE.innMinutes : PACE.campMinutes) * MIN;
        this.emit({ type: inn ? "inn.rest" : "camp.rest", units: p.members, party: p.id, spot: String(p.hex), text: inn ? `${this.label(p)} rests at the inn in ${f!.name}.` : `${this.label(p)} makes camp ${this.place(p.hex).startsWith("near") ? this.place(p.hex) : `in ${this.place(p.hex)}`}.`, weight: 1 });
        p.goal = undefined;
        return;
      }
      case "crystal": case "castle": case "throne": case "guard":
        // Stay: holding the hex is the point. Re-pick after the usual interval.
        p.busyUntil = this.t + MIN;
        return;
      default:
        p.goal = undefined;
    }
  }

  private fullUses(h: HeroState, frac: number): number[] {
    const kit = this.data.kits[h.id];
    return (kit?.abilities ?? []).map((a, i) => {
      const ab = this.data.abilities[a];
      const r1 = ab?.usesR1 ?? 2, max = ab?.usesMax ?? 10;
      const cap = Math.round(r1 + ((max - r1) * (h.hone - 1)) / 4);
      return Math.max(h.uses[i] ?? 0, Math.round(cap * frac));
    });
  }

  // ---------- monsters and dungeons ----------

  private enemiesFor(realm: string, tier: number, boss: boolean): Enemy[] {
    const key = `${realm}|${tier}|${boss}`;
    let list = this.enemyCache.get(key);
    if (!list) {
      list = this.data.enemies.filter((e) => e.realm === realm && e.tier === tier && e.boss === boss);
      if (!list.length) list = this.data.enemies.filter((e) => e.realm === realm && e.boss === boss);
      if (!list.length) list = this.data.enemies.filter((e) => e.tier === tier && e.boss === boss && !/^Mixed$/.test(e.realm));
      this.enemyCache.set(key, list);
    }
    return list;
  }

  private tierFor(p: Party, bonus = 0): number {
    const avg = p.members.reduce((s, m) => s + this.heroes.get(m)!.level, 0) / p.members.length;
    // GUESS: heroes at level L meet the enemy tier whose levels sit a little below L (tier 2 = Lv31-60).
    return Math.min(4, Math.max(1, (avg <= 40 ? 1 : avg <= 75 ? 2 : 3) + bonus));
  }

  private encounter(p: Party, rng: Rng): void {
    const realm = this.world.regions[this.world.region[p.hex]!]!.realm;
    const list = this.enemiesFor(realm, this.tierFor(p), false);
    if (!list.length) return;
    const count = int(rng, 1, p.members.length >= 4 ? 4 : 3);
    const foes = Array.from({ length: count }, (_, i) => monsterSpec(pick(rng, list), `m:${i}`));
    this.monsterBattle(p, foes, BATTLE.stakes.common, "encounter", String(p.hex));
  }

  private dungeonRoom(p: Party): void {
    const d = p.dungeon!;
    const dun = this.data.dungeons.find((x) => x.id === d.id)!;
    const rng = stream(this.world.seed, `room:${p.id}:${d.id}:${d.room}:${this.t}`);
    d.room++;
    const last = d.room >= d.rooms;
    const realm = dun.realm;
    const spot = `${d.id}#${d.room}`;
    let foes: FighterSpec[];
    if (last) {
      const word = dun.boss.split(/[\s(,]/)[0] ?? "";
      const bosses = this.enemiesFor(realm, this.tierFor(p), true);
      const named = this.data.enemies.filter((e) => e.boss && e.realm === realm && word.length > 2 && e.name.toLowerCase().includes(word.toLowerCase()));
      const tier = this.tierFor(p);
      const boss = named.sort((a, b) => Math.abs(a.tier - tier) - Math.abs(b.tier - tier))[0] ?? (bosses.length ? pick(rng, bosses) : undefined);
      foes = boss ? [monsterSpec(boss, "m:boss")] : [monsterSpec(pick(rng, this.enemiesFor(realm, tier, false)), "m:boss", 5)];
      if (foes[0]) foes[0].boss = true;
    } else {
      const list = this.enemiesFor(realm, this.tierFor(p), false);
      foes = Array.from({ length: int(rng, 2, 4) }, (_, i) => monsterSpec(pick(rng, list), `m:${i}`));
    }
    this.emit({ type: "dungeon.room", units: p.members, party: p.id, spot, text: `${this.label(p)} reaches room ${d.room} of ${d.name}${last ? ", the boss room" : ""}.`, weight: 1, data: { dungeon: d.id, room: d.room } });
    const won = this.monsterBattle(p, foes, last ? BATTLE.stakes.boss : BATTLE.stakes.common, last ? "boss" : "dungeon", spot);
    if (!this.parties.has(p.id)) return; // wiped
    if (!won) {
      p.dungeon = undefined;
      p.goal = undefined;
      this.emit({ type: "party.goal", units: p.members, party: p.id, spot: String(d.hex), text: `${this.label(p)} retreats from ${d.name}.`, weight: 2 });
      return;
    }
    p.busyUntil += PACE.dungeonRestMinutes * MIN;
    if (last) this.clearDungeon(p, dun.id, d.name, dun.tier, rng);
  }

  private clearDungeon(p: Party, id: string, name: string, tier: number, rng: Rng): void {
    p.cleared.add(id);
    p.dungeon = undefined;
    p.goal = undefined;
    const members = p.members.map((m) => this.heroes.get(m)!);
    for (const h of members) { h.record.dungeons++; h.hone = Math.min(5, h.hone + 1); this.gainExp(h, EXP.dungeonClearPerTier * tier); }
    p.gil += 100 * tier;
    this.emit({ type: "dungeon.clear", units: p.members, party: p.id, spot: String(this.world.features.find((f) => f.id === id)?.hex ?? p.hex), text: `${this.label(p)} clears ${name}.`, weight: 3, data: { dungeon: id } });
    // Relic drop: rolled from the party's heroes' relic pools (Relic Drops tab), boss only.
    const realm = this.data.dungeons.find((d) => d.id === id)?.realm;
    const pool = this.data.relics.filter((r) => r.earliestSession <= this.session() && r.heroes.some((hid) => p.members.includes(hid)) && !members.some((h) => h.relics.includes(r.name)));
    if (pool.length && rng() < 0.6) {
      const relic = weighted(rng, pool, (r) => r.weight * (r.realm === realm ? 3 : 1));
      const owner = members.find((h) => relic.heroes.includes(h.id))!;
      owner.relics.push(relic.name);
      owner.record.relics++;
      this.emit({ type: "loot.drop", units: [owner.id], party: p.id, text: `${owner.name} finds ${relic.name} in ${name}.`, weight: 3, data: { relic: relic.name } });
      const sb = this.data.soulBreaks.find((s) => s.id === owner.id && s.name === relic.unlocks);
      if (sb && !owner.unlocked.has(sb.name)) {
        owner.unlocked.add(sb.name);
        this.emit({ type: "sb.unlock", units: [owner.id], party: p.id, text: `${owner.name} can now use the ${sb.kind === "lb" ? "limit break" : "soul break"} ${sb.name}.`, weight: 3, data: { sb: sb.name, tier: sb.tier, lb: sb.kind === "lb" } });
      }
    } else {
      const items = this.data.loot.filter((l) => l.realm === realm);
      if (items.length) {
        const it = pick(rng, items);
        const h = pick(rng, members);
        this.emit({ type: "loot.drop", units: [h.id], party: p.id, text: `${h.name} finds ${it.item} in ${name}.`, weight: 2, data: { item: it.item } });
      }
    }
  }

  // ---------- grunts ----------

  private squadCap(side: Side): number {
    return Math.round(PACE.gruntSquadCap * (1 + BALANCE.gruntCapPerOdds * (this.odds(side) - 1)));
  }

  /** A grunt's battle spec, with its squad's odds boost applied. */
  private gruntFighter(q: Squad, job: string, uid: string): FighterSpec {
    const g = this.data.grunts.find((x) => x.id === job)!;
    const spec = gruntSpec(this.data, g, q.level, uid, this.sideName(q.side));
    const m = q.boost ?? 1;
    if (m !== 1) {
      const st = { ...spec.stats } as Stats;
      for (const k of STAT_KEYS) if (k !== "acc" && k !== "eva") st[k] = Math.round(st[k] * m);
      spec.stats = st;
      spec.hp = st.hp;
    }
    return spec;
  }

  /**
   * Musters a squad. From the gate (default) it marches on the enemy gate and breaks against its walls; from a castle
   * it marches on the nearest castle its side does not hold (else a contested crystal, else the enemy gate) and
   * garrisons it on arrival. Outnumbered sides field more, larger and tougher squads (BALANCE).
   */
  private spawnSquad(side: Side, from?: { hex: number; name: string }): void {
    if (this.squads.filter((q) => q.side === side).length >= this.squadCap(side)) return;
    const rng = stream(this.world.seed, `squad:${side}:${from?.hex ?? "gate"}:${this.t}`);
    const odds = this.odds(side);
    const level = Math.max(1, Math.round(this.avgLevel(side) - 5));
    const [lo, hi] = from ? PACE.castleSquadSize : PACE.gruntSquadSize;
    const size = int(rng, lo, hi) + Math.floor(BALANCE.gruntSizePerOdds * (odds - 1) + rng());
    const id = `g-${side}-${++this.squadSeq}`;
    const q: Squad = { id, side, units: [], hex: 0, path: [], nextMoveAt: this.t, level, boost: 1 + BALANCE.gruntStatPerOdds * (odds - 1) };
    for (let i = 0; i < size; i++) {
      const g = weighted(rng, this.data.grunts, (x) => x.spawn[side]);
      const hp = this.gruntFighter(q, g.id, "x").stats.hp;
      q.units.push({ job: g.id, hp, maxHp: hp });
    }
    const start = from?.hex ?? this.world.bases[side].gate;
    let target = this.world.bases[other(side)].gate;
    let targetName = this.place(target);
    if (from) {
      const castles = this.world.features.filter((f) => f.kind === "castle" && this.holder(f.id) !== side);
      const crystals = this.world.features.filter((f) => f.kind === "crystal" && this.holder(f.id) !== side && !f.side);
      const f = this.nearest(start, castles) ?? this.nearest(start, crystals);
      if (f) { target = f.hex; targetName = f.name; q.garrison = true; }
    }
    q.hex = start;
    q.path = this.path(start, target);
    this.squads.push(q);
    const where = from ? `musters at ${from.name} and marches on ${targetName}` : `marches out of ${this.place(start)}`;
    this.emit({ type: "grunt.spawn", units: [], party: q.id, spot: String(start), text: `A ${this.sideName(side)} squad of ${size} ${where}.`, weight: 1, data: { side, size, jobs: q.units.map((u) => u.job), ...(from ? { castle: from.name, target: targetName } : {}) } });
  }

  private castleMusters(): void {
    for (const h of this.holdables) {
      if (!h.holder || h.featureId.startsWith("crystal")) continue;
      // A castle under pressure, or with enemies at its gates, keeps its soldiers home.
      if (h.pressure) continue;
      this.spawnSquad(h.holder, { hex: h.hex, name: h.name });
    }
  }

  private actSquad(q: Squad): void {
    if (this.t < q.nextMoveAt) return;
    if (!q.path.length && q.garrison) { q.nextMoveAt = this.t + 5 * MIN; return; } // holding its post
    if (!q.path.length) {
      // Reached the enemy gate: the squad throws itself at the walls and is gone.
      this.emit({ type: "grunt.spawn", units: [], party: q.id, spot: String(q.hex), text: `A ${this.sideName(q.side)} squad storms ${this.place(q.hex)} and breaks against its walls.`, weight: 2, data: { side: q.side, size: 0 } });
      this.squads.splice(this.squads.indexOf(q), 1);
      return;
    }
    const next = q.path.shift()!;
    q.hex = next;
    q.nextMoveAt = this.t + this.hexCost(next) * MIN;
    this.claim(next, q.side, []);
  }

  // ---------- contacts: battles between sides ----------

  private contacts(): void {
    const byHex = new Map<number, { parties: Party[]; squads: Squad[] }>();
    const at = (h: number) => { let v = byHex.get(h); if (!v) { v = { parties: [], squads: [] }; byHex.set(h, v); } return v; };
    for (const p of this.parties.values()) if (!p.dungeon && (p.truceUntil ?? 0) <= this.t) at(p.hex).parties.push(p);
    for (const q of this.squads) at(q.hex).squads.push(q);
    for (const [hex, here] of byHex) {
      const f = this.featureAt.get(hex);
      if (f?.kind === "town") continue; // towns are neutral sanctuaries
      const sides = new Set([...here.parties.map((p) => p.side), ...here.squads.map((q) => q.side)]);
      if (sides.size < 2) continue;
      if (!here.parties.length) this.squadClash(here.squads);
      else this.clash(hex, here.parties, here.squads);
    }
  }

  private squadClash(squads: Squad[]): void {
    // Lanchester's square law on total HP for grunt-only fronts nobody is watching.
    const power = (s: Side) => squads.filter((q) => q.side === s).reduce((a, q) => a + q.units.reduce((b, u) => b + u.hp, 0), 0);
    const pc = power("cosmos"), px = power("chaos");
    const win: Side = pc >= px ? "cosmos" : "chaos";
    const keep = Math.sqrt(Math.max(0, 1 - Math.pow(Math.min(pc, px) / Math.max(pc, px, 1), 2)));
    for (const q of squads) {
      if (q.side === win) for (const u of q.units) u.hp = Math.max(1, Math.round(u.hp * keep));
      else this.squads.splice(this.squads.indexOf(q), 1);
    }
    const hex = squads[0]!.hex;
    this.emit({ type: "battle.end", units: [], spot: String(hex), text: `${this.sideName(win)} grunts rout their foes ${this.at(hex)}.`, weight: 1, data: { kind: "grunts", winner: win } });
  }

  private relation = (hunter: string, target: string): Relation | undefined => {
    const r = this.data.rivalries.find((x) => x.hunter === hunter && x.target === target);
    if (r) return { weight: r.weight * (this.data.ai[hunter]?.rivalX ?? 1), holdBack: r.holdBack, note: r.type };
    if (this.data.pairings.some((x) => x.from === hunter && x.to === target && !/antagonist|betrayal/i.test(x.bond))) return { weight: 0.7, holdBack: 0.1, note: "friend" };
    return undefined;
  };

  private heroFighter(h: HeroState): FighterSpec {
    const spec = heroSpec(this.data, { id: h.id, level: h.level, ...(h.variant ? { variant: h.variant } : {}), hp: h.hp, gauge: h.gauge, uses: h.uses, unlocked: h.unlocked });
    // Crystal favour: +5% all stats per contested crystal held; +20% at home in the base (GUESS / design doc).
    // Outnumbered sides also get the favour of their god (BALANCE).
    const favour = Math.min(BALANCE.heroStatMax, BALANCE.heroStatPerOdds * (this.odds(h.side) - 1));
    const mult = 1 + 0.05 * this.crystalsHeld(h.side) + (this.inBase(h.hex, h.side) ? 0.2 : 0) + favour;
    if (mult !== 1) {
      const s = { ...spec.stats } as Stats;
      for (const k of STAT_KEYS) if (k !== "hp") s[k] = Math.round(s[k] * mult);
      spec.stats = s;
    }
    return spec;
  }

  /**
   * Everyone on one hex fights. A big clash splits into fronts, each its
   * own battle: every party or squad goes to the front where its side is thinnest, biggest units first, so the fronts
   * stay even. Up to BATTLE.frontSize fighters a side make one battle (still capped at 10 a side). GUESS
   */
  private clash(hex: number, parties: Party[], squads: Squad[]): void {
    const size = (u: Party | Squad) => ("members" in u ? u.members.filter((m) => this.alive(this.heroes.get(m)!)).length : u.units.length);
    const unitsOf = (s: Side) => [...parties.filter((p) => p.side === s), ...squads.filter((q) => q.side === s)].sort((a, b) => size(b) - size(a));
    const uc = unitsOf("cosmos"), ux = unitsOf("chaos");
    const count = (us: (Party | Squad)[]) => us.reduce((n, u) => n + size(u), 0);
    const k = Math.max(1, Math.min(Math.ceil(Math.max(count(uc), count(ux)) / BATTLE.frontSize), uc.length, ux.length));
    if (k === 1) { this.frontBattle(hex, parties, squads); return; }
    const fronts = Array.from({ length: k }, () => ({ parties: [] as Party[], squads: [] as Squad[], n: { cosmos: 0, chaos: 0 } as Record<Side, number> }));
    for (const [s, us] of [["cosmos", uc], ["chaos", ux]] as const) {
      // Seed each front with one unit of each side, then fill the thinnest.
      us.forEach((u, i) => {
        const f = i < k ? fronts[i]! : fronts.reduce((a, b) => (b.n[s] < a.n[s] ? b : a));
        if ("members" in u) f.parties.push(u); else f.squads.push(u);
        f.n[s] += size(u);
      });
    }
    const sideUnits = (f: (typeof fronts)[number], sd: Side) => {
      const ps = f.parties.filter((p) => p.side === sd).map((p) => this.label(p));
      const qs = f.squads.filter((q) => q.side === sd).length;
      return [...ps, ...(qs ? [`${qs} ${this.sideName(sd)} squad${qs > 1 ? "s" : ""}`] : [])].join(" and ");
    };
    const names = fronts.map((f) => `${sideUnits(f, "cosmos")} against ${sideUnits(f, "chaos")}`);
    this.emit({ type: "battle.fronts", units: parties.flatMap((p) => p.members), spot: String(hex), text: `The clash ${this.at(hex)} is too big for one field and breaks into ${k} fronts: ${names.join("; ")}.`, weight: 3, data: { fronts: k } });
    for (const f of fronts) {
      const liveP = f.parties.filter((p) => this.parties.has(p.id));
      const liveQ = f.squads.filter((q) => this.squads.includes(q));
      this.frontBattle(hex, liveP, liveQ);
    }
  }

  private frontBattle(hex: number, parties: Party[], squads: Squad[]): void {
    const teams: [FighterSpec[], FighterSpec[]] = [[], []];
    const sideOf: [Side, Side] = ["cosmos", "chaos"];
    const squadUnits = new Map<string, { q: Squad; i: number }>();
    for (const [ti, s] of sideOf.entries()) {
      for (const p of parties.filter((x) => x.side === s)) for (const m of p.members) {
        const h = this.heroes.get(m)!;
        if (teams[ti]!.length < 10 && this.alive(h)) teams[ti]!.push(this.heroFighter(h));
      }
      for (const q of squads.filter((x) => x.side === s)) q.units.forEach((u, i) => {
        if (teams[ti]!.length >= 10) return;
        const uid = `g:${q.id}:${i}`;
        const spec = this.gruntFighter(q, u.job, uid);
        spec.hp = u.hp;
        teams[ti]!.push(spec);
        squadUnits.set(uid, { q, i });
      });
    }
    if (!teams[0].length || !teams[1].length) return;
    const heroFight = teams[0].some((f) => f.kind === "hero") && teams[1].some((f) => f.kind === "hero");
    const crystal = this.featureAt.get(hex)?.kind === "crystal";
    const stakes = crystal ? BATTLE.stakes.crystal : heroFight ? BATTLE.stakes.hero : BATTLE.stakes.grunt;
    const lead = (ti: number) => parties.find((p) => p.side === sideOf[ti]);
    const fleeRatio = (ti: number) => this.data.ai[lead(ti)?.members[0] ?? ""]?.fleeRatio ?? BATTLE.fleeRatio;
    const name = (ti: number) => (lead(ti) ? this.label(lead(ti)!) : `${this.sideName(sideOf[ti]!)} grunts`);
    const team = (ti: number): TeamSpec => ({ label: name(ti), fighters: teams[ti]!, canFlee: !!lead(ti), fleeRatio: fleeRatio(ti) });
    const result = this.fight([team(0), team(1)], stakes, heroFight ? (crystal ? "crystal" : "skirmish") : "grunts", String(hex));
    // Grunt casualties
    const deadGrunts = new Set<string>();
    for (const f of result.fighters) if (f.spec.kind === "grunt") {
      const su = squadUnits.get(f.spec.uid);
      if (!su) continue;
      if (f.hp <= 0) deadGrunts.add(f.spec.uid);
      else su.q.units[su.i]!.hp = f.hp;
    }
    for (const q of squads) {
      q.units = q.units.filter((_, i) => !deadGrunts.has(`g:${q.id}:${i}`));
      if (!q.units.length) this.squads.splice(this.squads.indexOf(q), 1);
      else if (result.winner !== null && sideOf[result.winner] !== q.side) { this.squads.splice(this.squads.indexOf(q), 1); } // routed survivors scatter
    }
    for (const [ti, s] of sideOf.entries()) {
      for (const p of parties.filter((x) => x.side === s)) this.afterBattle(p, result, ti as 0 | 1, deadGrunts.size, hex);
    }
  }

  private monsterBattle(p: Party, foes: FighterSpec[], stakes: number, kind: string, spot: string): boolean {
    const heroes = p.members.map((m) => this.heroes.get(m)!).filter((h) => this.alive(h)).map((h) => this.heroFighter(h));
    const result = this.fight([
      { label: this.label(p), fighters: heroes, canFlee: true, fleeRatio: this.data.ai[p.members[0]!]?.fleeRatio ?? BATTLE.fleeRatio },
      { label: foes.map((f) => f.name).join(", "), fighters: foes, canFlee: false, fleeRatio: 99 },
    ], stakes, kind, spot);
    const exp = result.winner === 0 ? foes.reduce((s, f) => s + (f.exp ?? 0), 0) * EXP.perMonsterExpScale : 0;
    this.afterBattle(p, result, 0, 0, p.hex, exp);
    return result.winner === 0;
  }

  private fight(teams: [TeamSpec, TeamSpec], stakes: number, kind: string, spot: string): BattleResult {
    const id = `b${++this.battleSeq}`;
    const b = new Battle({ id, seed: this.world.seed, teams, stakes, relation: this.relation });
    const result = b.run();
    this.battles.push({ id, t: this.t, spot, kind, fighters: result.fighters.map((f) => [f.name, f.team, f.spec.uid, spriteId(f.spec)]), log: result.log, winner: result.winner, seconds: result.seconds });
    const heroIds = result.fighters.filter((f) => f.spec.kind === "hero").map((f) => f.spec.uid);
    const won = result.winner === null ? "Neither side wins" : `${teams[result.winner].label} wins`;
    const heroVsHero = teams[0].fighters.some((f) => f.kind === "hero") && teams[1].fighters.some((f) => f.kind === "hero");
    const verb = kind === "boss" ? `faces ${teams[1].label}` : heroVsHero ? `clashes with ${teams[1].label}` : `fights ${teams[1].label}`;
    const fledText = result.fled !== null ? ` ${teams[result.fled].label} flees.` : "";
    this.emit({
      type: "battle.end", units: heroIds, spot, text: `${teams[0].label} ${verb} ${spot.includes("#") ? `in room ${spot.split("#")[1]} of ${this.world.features.find((f) => f.id === spot.split("#")[0])?.name ?? "a dungeon"}` : this.at(Number(spot))}. ${won} after ${Math.round(result.seconds)}s.${fledText}`,
      weight: heroVsHero ? 4 : kind === "boss" ? 3 : 1, data: { battle: id, kind, winner: result.winner, fled: result.fled, seconds: result.seconds, teams: teams.map((t) => t.label) },
    });
    const seen = new Set<string>();
    for (const hl of result.highlights) {
      const k = `${hl.kind}|${hl.actor}|${hl.target ?? ""}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (hl.kind === "holdback") this.emit({ type: "battle.highlight", units: [hl.actor, hl.target ?? ""].filter(Boolean), spot, text: `${hl.text}.`, weight: 4, data: { battle: id, kind: hl.kind } });
      if (hl.kind === "lb" && (heroVsHero || kind === "boss" || kind === "crystal")) this.emit({ type: "battle.highlight", units: [hl.actor], spot, text: `${hl.text}!`, weight: 3, data: { battle: id, kind: hl.kind } });
      if (hl.kind === "sb" && heroVsHero) this.emit({ type: "battle.highlight", units: [hl.actor], spot, text: `${hl.text}.`, weight: 2, data: { battle: id, kind: hl.kind } });
    }
    return result;
  }

  private afterBattle(p: Party, result: BattleResult, team: 0 | 1, gruntsKilled: number, hex: number, monsterExp = 0): void {
    if (!this.parties.has(p.id)) return;
    const won = result.winner === team;
    const fled = result.fled === team;
    const members = p.members.map((m) => this.heroes.get(m)!);
    p.busyUntil = Math.max(p.busyUntil, this.t + Math.ceil(result.seconds / 60) * MIN);
    p.goal = won ? p.goal : undefined;
    const heroKos = result.fighters.filter((f) => f.team !== team && f.spec.kind === "hero" && f.hp <= 0).length;
    for (const h of members) {
      const f = result.fighters.find((x) => x.spec.uid === h.id && x.team === team);
      if (!f) continue;
      h.hp = f.hp;
      h.gauge = f.gauge;
      h.uses = f.uses.slice();
      h.record.battles++;
      h.record.damage += f.damageDealt;
      h.record.healing += f.healingDone;
      h.record.kos += f.kos.length;
      const hk = f.kos.filter((k) => this.heroes.has(k)).length;
      h.record.heroKos += hk;
      if (won) h.record.wins++;
    }
    if (won || result.winner === null || fled) {
      // Winners (and fleers, who carry their fallen) bring KO'd allies back at 1 HP.
      for (const h of members) if (h.hp <= 0) h.hp = 1;
      if (won) {
        const share = (monsterExp + gruntsKilled * EXP.grunt + heroKos * EXP.heroKo) / Math.max(1, members.length);
        for (const h of members) this.gainExp(h, share);
      }
      if (fled) {
        p.truceUntil = this.t + 10 * MIN;
        p.busyUntil = Math.max(p.busyUntil, this.t + 5 * MIN);
        const back = neighbours(this.world.grid, hex).sort((a, b) => distance(this.world.grid, a, this.world.bases[p.side].throne) - distance(this.world.grid, b, this.world.bases[p.side].throne))[0];
        if (back !== undefined && !p.dungeon) { p.hex = back; for (const h of members) h.hex = back; }
      }
      return;
    }
    // Wiped: every member is knocked out, loses a life and goes home.
    for (const h of members) {
      const f = result.fighters.find((x) => x.spec.uid === h.id && x.team === team);
      h.lives--;
      h.record.defeats++;
      h.hp = 0;
      const by = f?.koBy && this.heroes.get(f.koBy);
      const byName = by ? by.name : f?.koBy ? result.fighters.find((x) => x.spec.uid === f.koBy)?.name : undefined;
      this.removeFromParty(h, "knocked out");
      if (h.lives <= 0) {
        h.fullyDefeated = true;
        if (by) by.record.fullDefeats++;
        this.emit({ type: "unit.fully_defeated", units: [h.id, ...(by ? [by.id] : [])], spot: String(hex), text: `${h.name} is fully defeated${byName ? ` by ${byName}` : ""} and is out of the war.`, weight: 5, data: { by: f?.koBy ?? null } });
        this.checkWipe(h.side);
      } else {
        h.downUntil = this.t + HERO.respawnMinutes * MIN;
        this.emit({ type: "unit.ko", units: [h.id, ...(by ? [by.id] : [])], spot: String(hex), text: `${h.name} is knocked out${byName ? ` by ${byName}` : ""} and falls back to base (${h.lives} ${h.lives === 1 ? "life" : "lives"} left).`, weight: by ? 4 : 3, data: { by: f?.koBy ?? null, lives: h.lives } });
      }
    }
  }

  private gainExp(h: HeroState, exp: number): void {
    if (h.level >= HERO.maxLevel || exp <= 0) return;
    h.exp += exp;
    const before = h.level;
    while (h.level < HERO.maxLevel && h.exp >= HERO.expBase * Math.pow(h.level, HERO.expPow)) {
      h.exp -= HERO.expBase * Math.pow(h.level, HERO.expPow);
      const old = this.maxHp(h);
      h.level++;
      h.hp = Math.round((h.hp * this.maxHp(h)) / old);
    }
    if (h.level > before) this.emit({ type: "unit.levelup", units: [h.id], text: `${h.name} reaches level ${h.level}.`, weight: h.level % 10 === 0 ? 2 : 1, data: { level: h.level } });
  }

  private checkWipe(side: Side): void {
    const left = [...this.heroes.values()].filter((h) => h.side === side && !h.fullyDefeated);
    if (!left.length && !this.fallen) {
      this.fallen = { side, how: "wipe" };
      this.emit({ type: "side.fallen", units: [], text: `Every hero of ${this.sideName(side)} has been fully defeated. ${this.sideName(side)} falls.`, weight: 5, data: { side, how: "wipe" } });
    }
  }

  // ---------- crystals, castles, thrones ----------

  /** Sides present at a hex. Grunts count at castles (they can storm and hold walls) but not at crystals, which only answer heroes. */
  private present(hex: number, withSquads = false): Set<Side> {
    const s = new Set<Side>();
    for (const p of this.parties.values()) if (p.hex === hex && !p.dungeon) s.add(p.side);
    if (withSquads) for (const q of this.squads) if (q.hex === hex) s.add(q.side);
    return s;
  }

  private holds(): void {
    for (const h of this.holdables) {
      const here = this.present(h.hex, !h.featureId.startsWith("crystal"));
      if (here.size !== 1) { h.pressure = undefined; continue; }
      const side = [...here][0]!;
      if (h.holder === side) { h.pressure = undefined; continue; }
      if (!h.pressure || h.pressure.side !== side) { h.pressure = { side, since: this.t }; continue; }
      const need = (h.featureId.startsWith("crystal") ? PACE.crystalHoldMinutes : PACE.castleHoldMinutes) * MIN;
      if (this.t - h.pressure.since >= need) {
        const prev = h.holder;
        h.holder = side;
        h.pressure = undefined;
        this.owner[h.hex] = side;
        const units = [...this.parties.values()].filter((p) => p.hex === h.hex).flatMap((p) => p.members);
        const crystal = h.featureId.startsWith("crystal");
        this.emit({ type: crystal ? "crystal.taken" : "castle.taken", units, spot: String(h.hex), text: `${this.sideName(side)} takes the ${h.name}${prev ? ` from ${this.sideName(prev)}` : ""}.`, weight: crystal ? 5 : 4, data: { side, prev: prev ?? null } });
      }
    }
  }

  private thrones(): void {
    for (const side of SIDES) {
      const throne = this.world.bases[side].throne;
      const enemy = other(side);
      const sitters = [...this.parties.values()].filter((p) => p.side === enemy && p.hex === throne && !p.dungeon);
      const defenders = [...this.heroes.values()].filter((h) => h.side === side && this.alive(h) && this.inBase(h.hex, side));
      const sit = this.sits.get(side);
      if (!sitters.length || defenders.length || this.session() <= PACE.noThroneSession) {
        if (sit) {
          this.sits.delete(side);
          this.emit({ type: "throne.sit_broken", units: [sit.hero, ...defenders.map((d) => d.id)], spot: String(throne), text: `${this.heroes.get(sit.hero)!.name} is driven from the ${side === "cosmos" ? "Throne of Harmony" : "Throne of Discord"}.`, weight: 4 });
        }
        continue;
      }
      if (!sit) {
        const hero = sitters[0]!.members[0]!;
        this.sits.set(side, { hero, side: enemy, since: this.t });
        this.emit({ type: "throne.sit_start", units: [hero], spot: String(throne), text: `${this.heroes.get(hero)!.name} sits on the ${side === "cosmos" ? "Throne of Harmony" : "Throne of Discord"}! ${this.sideName(side)} has ${PACE.throneSitMinutes} minutes to answer.`, weight: 5 });
      } else if (this.t - sit.since >= PACE.throneSitMinutes * MIN && !this.fallen) {
        this.fallen = { side, how: "throne" };
        this.emit({ type: "side.fallen", units: [sit.hero], spot: String(throne), text: `${this.heroes.get(sit.hero)!.name} holds the throne. ${this.sideName(side)} falls.`, weight: 5, data: { side, how: "throne" } });
      }
    }
  }
}

export function simulateCycle(data: GameData, world: World, endAt?: number): CycleResult {
  return new CycleSim(data, world).run(endAt);
}
export { HOUR, MIN };
export type { GoalKind };
