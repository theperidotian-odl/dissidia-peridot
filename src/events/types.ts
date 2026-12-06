// The event timeline is the single record of what happened. Logs, the map view, records and banter triggers are all
// read from it. Every event has the same shape (handoff guide, "Event log and following characters").

export interface GameEvent {
  /** Milliseconds from the start of the cycle (session k starts at (k-1) * 8h). */
  t: number;
  type: string;
  /** Every character involved (ids). */
  units: string[];
  party?: string;
  /** Hex key "q,r" or a dungeon room "D001#3". */
  spot?: string;
  data?: Record<string, unknown>;
  /** Plain-fact line written by the sim. */
  text: string;
  /** 1 = routine, 5 = headline. */
  weight: number;
}

export type EventType =
  | "cycle.start" | "unit.drafted" | "variant.rolled"
  | "party.form" | "party.goal" | "party.move" | "party.split" | "party.disband"
  | "battle.start" | "battle.end" | "unit.ko" | "unit.respawn" | "unit.fully_defeated" | "unit.levelup"
  | "dungeon.enter" | "dungeon.room" | "dungeon.clear"
  | "loot.drop" | "sb.unlock"
  | "territory.flip" | "crystal.taken" | "castle.taken"
  | "grunt.spawn" | "inn.rest" | "camp.rest"
  | "battle.highlight" | "battle.fronts" | "banter.line" | "world.snapshot"
  | "throne.sit_start" | "throne.sit_broken" | "side.fallen" | "crystal.judgment" | "cycle.end" | "session.start" | "session.end";

export class Timeline {
  readonly events: GameEvent[] = [];
  push(e: GameEvent): GameEvent {
    this.events.push(e);
    return e;
  }
  sorted(): GameEvent[] {
    // Stable sort by time: events written at the same t keep their order.
    return this.events.map((e, i) => [e, i] as const).sort((a, b) => a[0].t - b[0].t || a[1] - b[1]).map(([e]) => e);
  }
}

/** Unit and party indexes over a list of events, so a log opens without scanning the whole session. */
export interface LogIndex {
  units: Record<string, number[]>;
  parties: Record<string, number[]>;
}

export function buildIndex(events: readonly GameEvent[]): LogIndex {
  const units: Record<string, number[]> = {};
  const parties: Record<string, number[]> = {};
  events.forEach((e, i) => {
    for (const u of e.units) (units[u] ??= []).push(i);
    if (e.party) (parties[e.party] ??= []).push(i);
  });
  return { units, parties };
}

/** Character log: every event whose units hold the character, newest first. */
export function characterLog(events: readonly GameEvent[], id: string): GameEvent[] {
  return events.filter((e) => e.units.includes(id)).reverse();
}

/**
 * Party log: every event with that party, plus the members' own events while they belong to it.
 * Membership comes from party.form / party.split / party.disband events (data.members, data.left).
 */
export function partyLog(events: readonly GameEvent[], party: string): GameEvent[] {
  const members = new Set<string>();
  const out: GameEvent[] = [];
  for (const e of events) {
    if (e.party === party) {
      if (e.type === "party.form") for (const m of (e.data?.members as string[] | undefined) ?? e.units) members.add(m);
      if (e.type === "party.split") for (const m of (e.data?.left as string[] | undefined) ?? []) members.delete(m);
      out.push(e);
      if (e.type === "party.disband") members.clear();
    } else if (e.units.some((u) => members.has(u))) out.push(e);
  }
  return out.reverse();
}

/** World feed: headline events (weight 4 or more). */
export function worldFeed(events: readonly GameEvent[]): GameEvent[] {
  return events.filter((e) => e.weight >= 4).reverse();
}
