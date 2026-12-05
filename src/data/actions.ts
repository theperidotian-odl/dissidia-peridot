// Turns the sheets' text into Actions the battle engine can run: soul breaks and abilities from the Hero Kits sheet
// (Type, Target, Formula, Multiplier, Element, Cast time, Effects), and enemy moves from the Moves tab's
// "200% Fire Magic Dmg - Cast Time 2.1s" strings. Engine v1 reads damage, hits, heals, stat buffs and debuffs, Haste,
// Protect, Shell, Regen, Last Stand, Blink, Raise and the common bad statuses; everything else in the text is flavour
// for now (Burst, Sync, Awakening modes, attaches, quick cast wait for engine v2).

import type { Action, Effect, StatKey } from "./types.js";

const WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
};

const STAT_WORDS: Record<string, StatKey> = { ATK: "atk", DEF: "def", MAG: "mag", RES: "res", MND: "mnd", SPD: "spd", ACC: "acc", EVA: "eva" };

export const ELEMENTS = ["Fire", "Ice", "Lightning", "Earth", "Wind", "Water", "Holy", "Dark", "Poison", "Bio"];

export const GOOD_STATUSES = ["Haste", "Protect", "Shell", "Regen", "Last Stand", "Blink"];
export const BAD_STATUSES = ["Slow", "Stop", "Sleep", "Paralyze", "Confuse", "Blind", "Silence", "Poison", "Berserk", "Petrify", "Doom", "Stun"];

export function elementsOf(text: string): string[] {
  return ELEMENTS.filter((e) => new RegExp(`\\b${e}\\b`, "i").test(text)).map((e) => (e === "Bio" ? "Poison" : e));
}

function targetOf(text: string): Action["target"] {
  const t = text.trim().toLowerCase();
  if (t.startsWith("all enemies")) return "enemies";
  if (t.startsWith("random")) return "random";
  if (t.startsWith("all allies")) return "allies";
  if (t.startsWith("self")) return "self";
  if (t.includes("ally")) return "ally";
  return "enemy";
}

function statsOf(list: string): StatKey[] {
  return list.split(/,|\band\b/).map((s) => STAT_WORDS[s.trim()]).filter((s): s is StatKey => !!s);
}

/** Effects from hero-kit effect text such as "[ATK, DEF, MAG and RES +30%] for 25 seconds". */
export function parseEffects(text: string, target: Action["target"]): { effects: Effect[]; hits: number; aoe: boolean; random: boolean; heal: number } {
  const effects: Effect[] = [];
  const allyTo = target === "allies" ? "allies" : "self";
  const hitsM = /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty) (single|group|random)/i.exec(text);
  const hits = hitsM ? WORDS[hitsM[1]!.toLowerCase()] ?? 1 : 1;
  const aoe = hitsM?.[2]?.toLowerCase() === "group";
  const random = hitsM?.[2]?.toLowerCase() === "random";
  const healM = /Restores HP \((\d+)\)/i.exec(text);
  const heal = healM ? Number(healM[1]) : 0;

  // Split into clauses so "to the user" binds to the bracket it follows.
  for (const clause of text.split(/,\s*(?=(?:grants|causes|removes|restores|\[))/i)) {
    const toUser = /to the user/i.test(clause);
    const causes = /causes/i.test(clause);
    const seconds = Number(/for (\d+) seconds/i.exec(clause)?.[1] ?? /\((\d+)s\)/.exec(clause)?.[1] ?? 25);
    for (const m of clause.matchAll(/\[([^\]]+)\]/g)) {
      const inner = m[1]!;
      const buff = /^([A-Z, and]+?)\s*([+-]\d+)%/.exec(inner);
      if (buff) {
        const stats = statsOf(buff[1]!);
        if (!stats.length) continue;
        const v = Number(buff[2]) / 100;
        const neg = v < 0;
        const to: "self" | "allies" | "enemy" | "enemies" = neg || causes ? (target === "enemies" || aoe ? "enemies" : "enemy") : toUser ? "self" : allyTo;
        effects.push({ kind: "buff", to, stats: Object.fromEntries(stats.map((s) => [s, v])), seconds });
        continue;
      }
      if (/^Raise/i.test(inner)) { effects.push({ kind: "raise", to: "allies", pct: 0.5 }); continue; }
      if (/^Soul Break Gauge \+(\d+)/i.test(inner)) { effects.push({ kind: "gauge", to: toUser ? "self" : allyTo, points: Number(/\+(\d+)/.exec(inner)![1]) }); continue; }
      const regen = /^(High )?Regen(ga)?/i.test(inner);
      const good = regen ? "Regen" : GOOD_STATUSES.find((s) => inner.toLowerCase().startsWith(s.toLowerCase()) || inner.toLowerCase().startsWith(`physical ${s.toLowerCase()}`) || inner.toLowerCase().startsWith(`magical ${s.toLowerCase()}`));
      if (good) { effects.push({ kind: "status", to: toUser ? "self" : allyTo, status: good, chance: 1, seconds: good === "Haste" || good === "Protect" || good === "Shell" ? 999 : seconds }); continue; }
      const bad = BAD_STATUSES.find((s) => inner.toLowerCase().startsWith(s.toLowerCase()));
      if (bad && causes) effects.push({ kind: "status", to: target === "enemies" || aoe ? "enemies" : "enemy", status: bad, chance: 0.5, seconds: 8 });
      if (/^Imperil/i.test(inner)) continue; // engine v2
    }
  }
  return { effects, hits, aoe, random, heal };
}

/** A soul break, limit break or ability row from the Hero Kits sheet. */
export function heroAction(p: {
  name: string; kind: Action["kind"]; tier?: string; type: string; target: string; formula: string; multiplier: number;
  element: string; cast: number; effects: string; gauge?: number; usesR1?: number; usesMax?: number;
}): Action {
  let target = targetOf(p.target || "Single enemy");
  const parsed = parseEffects(p.effects, target);
  if (parsed.aoe && target === "enemy") target = "enemies";
  if (parsed.random) target = "random";
  const f = p.formula.toLowerCase();
  let formula: Action["formula"] = f.startsWith("phys") ? "phys" : f.startsWith("mag") ? "mag" : f.startsWith("hyb") ? "hybrid" : "none";
  let power = p.multiplier || 0;
  if (parsed.heal > 0 && (formula === "none" || p.type === "WHT")) {
    formula = "heal";
    power = parsed.heal;
    if (target === "enemies") target = "allies";
    if (target === "enemy") target = "ally";
  } else if (formula !== "none" && parsed.heal > 0) {
    parsed.effects.push({ kind: "heal", to: target === "allies" ? "allies" : "self", power: parsed.heal });
  }
  return {
    name: p.name,
    kind: p.kind,
    ...(p.tier ? { tier: p.tier } : {}),
    type: p.type,
    target,
    formula,
    power,
    hits: Math.max(1, parsed.hits),
    element: elementsOf(p.element),
    cast: p.cast > 0 ? p.cast : p.kind === "sb" ? 2.5 : 1.65,
    effects: parsed.effects,
    ...(p.usesR1 !== undefined ? { usesR1: p.usesR1 } : {}),
    ...(p.usesMax !== undefined ? { usesMax: p.usesMax } : {}),
    ...(p.gauge !== undefined ? { gauge: p.gauge } : {}),
    ranged: /ranged/i.test(p.effects),
    overstrike: /99999|overstrike/i.test(p.effects) || /LBO|OSB|AOSB/.test(p.tier ?? ""),
  };
}

/** An enemy move from the Moves tab's details text. */
export function enemyAction(name: string, details: string): Action {
  const cast = Number(/Cast Time ([\d.]+)s/i.exec(details)?.[1] ?? 1.76);
  const body = details.split(/ - Cast Time/i)[0] ?? "";
  const aoe = /^\s*(PHY:\s*)?AoE/i.test(body) || /\bAoE\b/.test(body);
  const hits = Number(/(\d+) hits/i.exec(body)?.[1] ?? 1);
  const effects: Effect[] = [];
  const to = aoe ? "enemies" : "enemy";
  for (const m of body.matchAll(/(\d+)% chance of ([A-Za-z ]+?)(?=$|,| or | -)/g)) {
    const status = BAD_STATUSES.find((s) => m[2]!.toLowerCase().includes(s.toLowerCase()));
    if (status) effects.push({ kind: "status", to, status, chance: Math.min(1, Number(m[1]) / 100), seconds: 8 });
  }
  const heal = /Heal (\d+)% HP/i.exec(body);
  if (heal) {
    return { name, kind: "move", type: "WHT", target: "self", formula: "heal", power: Number(heal[1]) / 100, hits: 1, element: [], cast, effects: [] };
  }
  const dmg = /(\d+)% (?:(\w+) )?(Phys|Magic|magic)/.exec(body);
  const actionArg = /action \d+: arg1 (\d+)/.exec(body);
  let formula: Action["formula"] = "none";
  let power = 0;
  let element: string[] = [];
  if (dmg) {
    power = Number(dmg[1]) / 100;
    formula = /phys/i.test(dmg[3]!) ? "phys" : "mag";
    element = dmg[2] && dmg[2] !== "NonElem" ? elementsOf(dmg[2]) : elementsOf(body.replace(/chance of.*/i, ""));
  } else if (actionArg && /^PHY/i.test(body.trim())) {
    power = Math.min(5, Number(actionArg[1]) / 100) || 1;
    formula = "phys";
  } else if (!effects.length && !actionArg) {
    power = 1;
    formula = "phys"; // unknown script action: a plain attack (GUESS)
  }
  return { name: name && name !== "?" ? name : "Attack", kind: "move", type: formula === "mag" ? "BLK" : "PHY", target: aoe ? "enemies" : "enemy", formula, power: power * hits, hits, element, cast, effects };
}

export const ATTACK: Action = { name: "Attack", kind: "attack", type: "PHY", target: "enemy", formula: "phys", power: 1, hits: 1, element: [], cast: 1.5, effects: [], gauge: 25 };
export const DEFEND: Action = { name: "Defend", kind: "attack", type: "NAT", target: "self", formula: "none", power: 0, hits: 0, element: [], cast: 0.5, effects: [] };
