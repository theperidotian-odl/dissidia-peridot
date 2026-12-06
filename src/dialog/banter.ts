// Banter: reads the finished timeline, finds dialog triggers, and adds banter.line events next to them.
// The writer is an interface so an LLM writer could plug in later (Peridot chose free template banter on 2026-12-05).
// Template lines are seeded from the cycle seed, so a replay gives the same words.

import { stream, pick, type Rng } from "../rng.js";
import type { DialogueEvent, GameData } from "../data/types.js";
import type { GameEvent } from "../events/types.js";
import { BOND_LINES, LINES, type Trigger } from "./library.js";

export interface BanterContext {
  trigger: Trigger;
  speaker: string; // character id
  other?: string; // character id
  place?: string;
  side: "cosmos" | "chaos";
  /** The relationship between speaker and other, if any (Pairings bond or Rivalries type). */
  bond?: string;
  /** Extra slots: {level}, {item}. */
  level?: number;
  item?: string;
  event: GameEvent;
}

export interface BanterWriter {
  line(ctx: BanterContext, rng: Rng): string | undefined;
}

export class TemplateWriter implements BanterWriter {
  constructor(private readonly data: GameData) {}
  private name(id: string | undefined): string {
    if (!id) return "";
    return this.data.characters.find((c) => c.id === id)?.name ?? id;
  }
  line(ctx: BanterContext, rng: Rng): string | undefined {
    const arch = this.data.ai[ctx.speaker]?.primary ?? "any";
    let pool = [...(LINES[ctx.trigger][arch] ?? []), ...(LINES[ctx.trigger].any ?? [])];
    const bonded = ctx.bond ? BOND_LINES[ctx.trigger]?.find(([re]) => re.test(ctx.bond!))?.[1] : undefined;
    if (bonded?.length && rng() < 0.6) pool = bonded;
    if (!pool.length) return undefined;
    const foe = ctx.side === "cosmos" ? "Chaos" : "Cosmos";
    return pick(rng, pool)
      .replaceAll("{me}", this.name(ctx.speaker))
      .replaceAll("{them}", this.name(ctx.other))
      .replaceAll("{place}", (ctx.place ?? "here").replace(/^near /, ""))
      .replaceAll("{side}", ctx.side === "cosmos" ? "Cosmos" : "Chaos")
      .replaceAll("{foe}", foe)
      .replaceAll("{level}", String(ctx.level ?? ""))
      .replaceAll("{item}", ctx.item ?? "this");
  }
}

/** Adds banter.line events after their trigger events (same t + 1 ms). Returns a new, sorted list. */
export function addBanter(data: GameData, seed: string, events: readonly GameEvent[], sides: Record<string, "cosmos" | "chaos">, writer: BanterWriter = new TemplateWriter(data)): GameEvent[] {
  const rng = stream(seed, "banter");
  const out: GameEvent[] = [];
  const bond = (a: string, b: string) => data.rivalries.find((r) => r.hunter === a && r.target === b)?.type ?? data.pairings.find((p) => p.from === a && p.to === b)?.bond;
  const party = new Map<string, string[]>(); // party id -> members
  const lastMates = new Map<string, string[]>(); // hero -> party-mates when they last left a party
  const say = (e: GameEvent, ctx: Omit<BanterContext, "event" | "side">, chance = 1) => {
    if (rng() > chance) return;
    const side = sides[ctx.speaker];
    if (!side) return;
    const b = ctx.other ? bond(ctx.speaker, ctx.other) : undefined;
    const text = writer.line({ ...ctx, side, event: e, ...(b ? { bond: b } : {}) }, rng);
    if (!text) return;
    out.push({ t: e.t + 1, type: "banter.line", units: [ctx.speaker, ...(ctx.other ? [ctx.other] : [])], ...(e.party ? { party: e.party } : {}), ...(e.spot ? { spot: e.spot } : {}), text: `${data.characters.find((c) => c.id === ctx.speaker)?.name}: "${text}"`, weight: 2, data: { trigger: ctx.trigger, ...(b ? { bond: b } : {}) } });
  };
  const nameOf = (id: string) => data.characters.find((c) => c.id === id)?.name ?? id;
  /** Hand-written pair dialogue (Relationships sheet, Dialogue tab), if any exists for this pair and event. */
  const has = (a: string, b: string, event: DialogueEvent | "down") => {
    const [x, y] = [a, b].sort() as [string, string];
    const ev = event === "down" ? (a === x ? "down_b" : "down_a") : event; // a is the one still standing
    return data.dialogue[`${x}+${y}|${ev}`];
  };
  const exchange = (e: GameEvent, a: string, b: string, event: DialogueEvent | "down", trigger: string, place?: string): boolean => {
    const vs = has(a, b, event);
    if (!vs?.length) return false;
    const lines = pick(rng, vs);
    lines.forEach((l, i) => {
      const side = sides[l.speaker] ?? "cosmos";
      const text = l.text.replaceAll("{place}", (place ?? "here").replace(/^near /, "")).replaceAll("{side}", side === "cosmos" ? "Cosmos" : "Chaos").replaceAll("{foe}", side === "cosmos" ? "Chaos" : "Cosmos");
      out.push({ t: e.t + 1 + i, type: "banter.line", units: [l.speaker, l.speaker === a ? b : a], ...(e.party ? { party: e.party } : {}), ...(e.spot ? { spot: e.spot } : {}), text: `${nameOf(l.speaker)}: "${text}"`, weight: 2, data: { trigger, pair: true } });
    });
    return true;
  };
  /** A pair among these units (same side unless cross) that has dialogue for the event. */
  const pairWith = (units: string[], event: DialogueEvent, cross: boolean): [string, string] | undefined => {
    const pairs = units.flatMap((a, i) => units.slice(i + 1).filter((b) => (sides[a] !== sides[b]) === cross && has(a, b, event)).map((b) => [a, b] as [string, string]));
    return pairs.length ? pick(rng, pairs) : undefined;
  };
  for (const e of events) {
    out.push(e);
    const place = typeof e.text === "string" ? /at ([^.]+)\./.exec(e.text)?.[1] : undefined;
    switch (e.type) {
      case "party.form": {
        const members = (e.data?.members as string[] | undefined) ?? e.units;
        const all = [...(party.get(e.party ?? "") ?? []), ...members.filter((m) => !(party.get(e.party ?? "") ?? []).includes(m))];
        if (e.party) party.set(e.party, all);
        // The pair with the strongest bond greets each other.
        const pairs = all.flatMap((a) => all.filter((b) => b !== a && bond(a, b)).map((b) => [a, b] as const));
        const pr = pairs.length ? pick(rng, pairs) : all.length > 1 ? [all[0]!, all[1]!] as const : undefined;
        const written = pairWith(all, "meet", false);
        if (written) exchange(e, written[0], written[1], "meet", "form");
        else if (pr) say(e, { trigger: "form", speaker: pr[0], other: pr[1] });
        break;
      }
      case "party.split":
        // A knocked-out hero leaves the party just before the KO event, so remember who they were with.
        if (e.party) for (const u of e.units) lastMates.set(u, (party.get(e.party) ?? []).filter((m) => m !== u));
        if (e.party) party.set(e.party, (party.get(e.party) ?? []).filter((m) => !e.units.includes(m)));
        break;
      case "battle.end": {
        if (e.data?.kind !== "skirmish" && e.data?.kind !== "crystal") break;
        const written = pairWith(e.units, "clash", true);
        if (written) { exchange(e, written[0], written[1], "clash", "rival", place); break; }
        const rivals = e.units.flatMap((a) => e.units.filter((b) => sides[a] !== sides[b] && data.rivalries.some((r) => r.hunter === a && r.target === b)).map((b) => [a, b] as const));
        if (rivals.length) { const [a, b] = pick(rng, rivals); say(e, { trigger: "rival", speaker: a, other: b, ...(place ? { place } : {}) }); }
        else if (e.units.length) { const a = pick(rng, e.units); const foes = e.units.filter((b) => sides[b] !== sides[a]); if (foes.length) say(e, { trigger: "rival", speaker: a, other: pick(rng, foes) }, 0.5); }
        break;
      }
      case "unit.ko": case "unit.fully_defeated": {
        const down = e.units[0]!;
        const victor = e.units[1];
        if (e.type === "unit.fully_defeated" && victor && sides[victor] !== sides[down]) say(e, { trigger: "foeFallen", speaker: victor, other: down }, 0.8);
        const mates = [...party.entries()].find(([, ms]) => ms.includes(down))?.[1]?.filter((m) => m !== down) ?? lastMates.get(down) ?? [];
        const writtenMate = mates.find((m) => has(m, down, "down"));
        if (writtenMate) { exchange(e, writtenMate, down, "down", "allyDown"); break; }
        const friend = mates.find((m) => bond(m, down)) ?? mates[0];
        if (friend) say(e, { trigger: "allyDown", speaker: friend, other: down });
        break;
      }
      case "dungeon.clear": {
        const dplace = /clears ([^.]+)\./.exec(e.text)?.[1] ?? "";
        const w = pairWith(e.units, "dungeon", false);
        if (w) exchange(e, w[0], w[1], "dungeon", "dungeon", dplace);
        else if (e.units.length) say(e, { trigger: "dungeon", speaker: pick(rng, e.units), place: dplace });
        break;
      }
      case "crystal.taken": {
        const w = pairWith(e.units, "crystal", false);
        if (w) exchange(e, w[0], w[1], "crystal", "crystal");
        else if (e.units.length) say(e, { trigger: "crystal", speaker: pick(rng, e.units) });
        break;
      }
      case "throne.sit_start": {
        // The sitter and a party-mate beside them.
        const sitter = e.units[0];
        if (!sitter) break;
        const mates = [...party.values()].find((ms) => ms.includes(sitter)) ?? [];
        const w = mates.filter((m) => m !== sitter).find((m) => has(sitter, m, "throne"));
        if (w) exchange(e, sitter, w, "throne", "throne");
        else say(e, { trigger: "throne", speaker: sitter });
        break;
      }
      case "unit.levelup": {
        const level = Number(e.data?.level ?? 0);
        if (level % 10 === 0 && e.units[0]) say(e, { trigger: "levelup", speaker: e.units[0], level }, 0.6);
        break;
      }
      case "loot.drop":
        if (e.data?.relic && e.units[0]) say(e, { trigger: "relic", speaker: e.units[0], item: String(e.data.relic) }, 0.7);
        break;
      case "battle.highlight":
        if (e.data?.kind === "lb" && e.units[0]) say(e, { trigger: "limit", speaker: e.units[0] }, 0.7);
        break;
      case "castle.taken": {
        const cplace = /takes the (.+?)(?: from |\.$)/.exec(e.text)?.[1];
        if (e.units.length) say(e, { trigger: "castle", speaker: pick(rng, e.units), ...(cplace ? { place: cplace } : {}) }, 0.8);
        break;
      }
      case "unit.respawn": if (e.units[0]) say(e, { trigger: "respawn", speaker: e.units[0] }, 0.35); break;
      case "party.goal": if (/retreats from/.test(e.text) && e.units.length) say(e, { trigger: "retreat", speaker: pick(rng, e.units) }, 0.7); break;
      case "side.fallen": case "crystal.judgment": {
        const loser = e.type === "side.fallen" ? (e.data?.side as string | undefined) : undefined;
        const scores = e.data?.scores as Record<string, number> | undefined;
        const winner = loser ? (loser === "cosmos" ? "chaos" : "cosmos") : scores ? (scores.cosmos! > scores.chaos! ? "cosmos" : scores.chaos! > scores.cosmos! ? "chaos" : undefined) : undefined;
        const speaker = e.type === "side.fallen" && e.units[0] ? e.units[0] : winner ? pick(rng, Object.keys(sides).filter((id) => sides[id] === winner).sort()) : undefined;
        if (speaker) say(e, { trigger: "win", speaker });
        break;
      }
      case "inn.rest": case "camp.rest": if (e.units.length) say(e, { trigger: "rest", speaker: pick(rng, e.units) }, 0.3); break;
    }
  }
  return out.sort((a, b) => a.t - b.t);
}
