// npm test: self-tests for each milestone (Blaseball style: plain asserts, no framework).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { makeRng, stream } from "./rng.js";
import { parseCsv, toCsv } from "./data/csv.js";
import { realmOf } from "./data/realms.js";
import { parseAll, ImportReport } from "./data/tabs.js";
import { readSnapshots } from "./data/import.js";
import { loadGame } from "./data/load.js";
import { enemyAction, heroAction } from "./data/actions.js";
import { Battle } from "./battle/engine.js";
import { heroSpec, monsterSpec } from "./battle/build.js";
import { buildIndex, characterLog, partyLog, worldFeed, type GameEvent } from "./events/types.js";
import { generateWorld } from "./world/mapgen.js";
import { lockedDraft, runCycle } from "./run.js";
import { addBanter } from "./dialog/banter.js";
import { publishCycle, scramble, unscramble } from "./publish.js";
import { clockAt, draftRevealAt, sessionStarts, simAt } from "./clock.js";
import { BATTLE, CYCLE } from "./config.js";
import { addCycle, emptyRecords, type EventRow } from "./records.js";
import { TemplateWriter } from "./dialog/banter.js";

let passed = 0;
function test(name: string, fn: () => void): void {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`ok - ${name} (${Date.now() - t0} ms)`);
}

test("rng streams are deterministic and independent", () => {
  const a = makeRng("x"), b = makeRng("x");
  for (let i = 0; i < 100; i++) assert.equal(a(), b());
  assert.notEqual(stream("s", "draft")(), stream("s", "map")());
});

test("csv round trip with quotes and newlines", () => {
  const rows = [["a", 'b "quoted"', "c,d"], ["line\nbreak", "", "x"]];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
});

test("realm keys fold spinoffs into their parent game", () => {
  assert.equal(realmOf("Final Fantasy"), "I");
  assert.equal(realmOf("FF VII"), "VII");
  assert.equal(realmOf("Final Fantasy VII: Advent Children"), "VII");
  assert.equal(realmOf("Crisis Core and Advent Children"), "VII");
  assert.equal(realmOf("Final Fantasy XIII-2"), "XIII");
  assert.equal(realmOf("Final Fantasy Tactics Advance"), "FFT");
  assert.equal(realmOf("Final Fantasy XII: Revenant Wings"), "XII");
});

test("action parsing: soul breaks, heals and enemy moves", () => {
  const sb = heroAction({ name: "Radiant Sword", kind: "sb", type: "PHY", target: "All enemies", formula: "Physical", multiplier: 6, element: "-", cast: 2.5, effects: "Eight group attacks (0.75 each), grants [Physical Blink 1] to all allies" });
  assert.equal(sb.target, "enemies");
  assert.equal(sb.hits, 8);
  assert.ok(sb.effects.some((e) => e.kind === "status" && e.status === "Blink"));
  const heal = heroAction({ name: "Curaja", kind: "ability", type: "WHT", target: "All allies", formula: "", multiplier: 0, element: "", cast: 1.5, effects: "Restores HP (85)" });
  assert.equal(heal.formula, "heal");
  assert.equal(heal.power, 85);
  const m = enemyAction("Fira", "200% Fire Magic Dmg - Cast Time 2.1s");
  assert.deepEqual([m.formula, m.power, m.element[0], m.cast], ["mag", 2, "Fire", 2.1]);
  const aoe = enemyAction("Slowga", "AoE - 216% chance of Slow - Cast Time 2.2s");
  assert.equal(aoe.target, "enemies");
  assert.equal(aoe.formula, "none");
});

test("import: snapshots parse, IDs join, no unmatched names", () => {
  const report = new ImportReport();
  const d = parseAll(readSnapshots(), report);
  assert.equal(d.characters.length, 260);
  assert.equal(d.characters.filter((c) => c.draftable).length, 239);
  assert.equal(d.grunts.length, 20);
  assert.equal(report.unmatched.size, 0, [...report.unmatched.entries()].map(([k, v]) => `${k}: ${[...v].join(", ")}`).join("; "));
  assert.ok(d.characters.every((c) => !c.draftable || d.kits[c.id]), "every draftable hero has a kit");
  assert.ok(!d.characters.some((c) => c.id === "chelinka" && c.draftable), "Chelinka is kit-only");
});

const data = loadGame();

test("battle: a seeded fight replays identically", () => {
  const mk = (seed: string) => new Battle({
    id: "t", seed, stakes: 1,
    teams: [
      { label: "A", fighters: ["cloud", "tifa", "aerith"].map((id) => heroSpec(data, { id, level: 60 })), canFlee: true, fleeRatio: 1.5 },
      { label: "B", fighters: ["sephiroth", "kefka", "kuja"].map((id) => heroSpec(data, { id, level: 60 })), canFlee: true, fleeRatio: 1.5 },
    ],
  }).run();
  assert.equal(JSON.stringify(mk("s1").log), JSON.stringify(mk("s1").log));
  assert.notEqual(JSON.stringify(mk("s1").log), JSON.stringify(mk("s2").log));
});

test("battle: a 5-vs-boss Garland fight lasts a sane number of turns", () => {
  const garland = data.enemies.find((e) => e.name === "Garland" && e.level === 34)!;
  const r = new Battle({
    id: "g", seed: "garland", stakes: 1,
    teams: [
      { label: "Heroes", fighters: ["warrior-of-light", "firion", "onion-knight", "cecil-dark-knight", "rosa"].map((id) => heroSpec(data, { id, level: 34 })), canFlee: false, fleeRatio: 1.5 },
      { label: "Garland", fighters: [monsterSpec(garland, "m:0")], canFlee: false, fleeRatio: 99 },
    ],
  }).run();
  assert.equal(r.winner, 0, "heroes beat Garland");
  assert.ok(r.log.length >= 10 && r.log.length <= 200, `actions ${r.log.length}`);
});

test("logs: character, party and world feed from a hand-written session", () => {
  const ev: GameEvent[] = [
    { t: 0, type: "party.form", units: ["cloud", "tifa"], party: "p1", text: "form", weight: 2, data: { members: ["cloud", "tifa"] } },
    { t: 1, type: "party.move", units: ["cloud", "tifa"], party: "p1", text: "move", weight: 1 },
    { t: 2, type: "unit.levelup", units: ["tifa"], text: "Tifa levels", weight: 1 },
    { t: 3, type: "party.split", units: ["tifa"], party: "p1", text: "split", weight: 1, data: { left: ["tifa"] } },
    { t: 4, type: "unit.levelup", units: ["tifa"], text: "Tifa levels again", weight: 1 },
    { t: 5, type: "crystal.taken", units: ["cloud"], text: "crystal", weight: 5 },
  ];
  assert.deepEqual(characterLog(ev, "tifa").map((e) => e.t), [4, 3, 2, 1, 0]);
  assert.deepEqual(partyLog(ev, "p1").map((e) => e.t), [5, 3, 2, 1, 0]);
  assert.deepEqual(worldFeed(ev).map((e) => e.t), [5]);
  assert.deepEqual(buildIndex(ev).units.tifa, [0, 1, 2, 3, 4]);
});

test("cycle generator: 50 seeds give valid maps and drafts", () => {
  for (let k = 0; k < 50; k++) {
    const w = generateWorld(data, 1, `map-${k}`);
    assert.equal(w.draft.length, 20);
    for (const s of ["cosmos", "chaos"] as const) {
      assert.equal(w.draft.filter((d) => d.side === s).length, CYCLE.perSide, `side ${s} is not ${CYCLE.perSide}`);
      assert.ok(w.draft.some((d) => d.side === s && d.variant), `no variant on ${s}`);
    }
    assert.equal(w.regions.length, 18);
    assert.ok(w.region.every((r) => r >= 0 && r < w.regions.length));
    const hexes = w.features.map((f) => f.hex);
    assert.equal(new Set(hexes).size, hexes.length, "features share a hex");
    assert.equal(w.features.filter((f) => f.kind === "crystal").length, 4);
    assert.ok(w.road[w.bases.cosmos.gate] && w.road[w.bases.chaos.gate]);
    const perGame = new Map<string, number>();
    for (const r of w.regions.filter((r) => !r.base)) perGame.set(r.realm, (perGame.get(r.realm) ?? 0) + 1);
    assert.ok([...perGame.values()].every((v) => v <= 3), "no game gets more than 3 regions");
  }
});

test("world sim: a full cycle runs headless, ends with a result, and replays exactly", () => {
  const t0 = Date.now();
  const a = runCycle(data, 1, "selftest-seed");
  assert.ok(Date.now() - t0 < 60_000, "under a minute");
  assert.equal(a.events.filter((e) => e.type !== "banter.line").at(-1)!.type, "cycle.end"); // a winner's line may follow
  assert.ok(["throne", "wipe", "judgment"].includes(a.ending));
  assert.ok(a.events.some((e) => e.type === "battle.end"));
  assert.ok(a.events.some((e) => e.type === "banter.line"));
  const b = runCycle(data, 1, "selftest-seed");
  const h = (r: typeof a) => createHash("sha1").update(JSON.stringify(r.events)).digest("hex");
  assert.equal(h(a), h(b));
});

test("publish: nothing past the reveal time is written", () => {
  const r = runCycle(data, 1, "publish-seed");
  const dir = mkdtempSync(join(tmpdir(), "dp-"));
  const revealUntil = 5 * 3_600_000 - 1;
  publishCycle(data, r, { outDir: dir, revealUntil, final: false });
  const files = readdirSync(join(dir, "cycle-1"));
  assert.ok(!files.includes("result.json"));
  for (const f of files.filter((x) => x.startsWith("events-"))) {
    const evs = JSON.parse(readFileSync(join(dir, "cycle-1", f), "utf8")) as [number][];
    assert.ok(evs.every((e) => e[0] <= revealUntil), `${f} leaks future events`);
  }
  for (const f of files.filter((x) => x.startsWith("battles-"))) {
    const bs = Object.values(JSON.parse(readFileSync(join(dir, "cycle-1", f), "utf8"))) as { t: number }[];
    assert.ok(bs.every((b) => b.t <= revealUntil), `${f} leaks future battles`);
  }
});

test("dialogue tab: pair rows load (last row wins, bad speakers skipped) and banter uses them", () => {
  const grids = readSnapshots();
  grids["relationships/dialogue"] = [
    ["Pair", "Event", "Variant", "Speaker 1", "Line 1", "Speaker 2", "Line 2", "Speaker 3", "Line 3", "Speaker 4", "Line 4"],
    ["cloud+tifa", "meet", "1", "tifa", "old", "cloud", "old"],
    ["cloud+tifa", "meet", "1", "tifa", "Cloud! You made it.", "cloud", "...Yeah. Let's go."],
    ["cloud+tifa", "down_a", "1", "tifa", "Cloud, hang on!", "cloud", "Go... I'll catch up."],
    ["cloud+tifa", "clash", "1", "barret", "wrong speaker", "cloud", "x"],
  ];
  const report = new ImportReport();
  const d = parseAll(grids, report);
  assert.deepEqual(d.dialogue["cloud+tifa|meet"]?.[0]?.map((l) => l.text), ["Cloud! You made it.", "...Yeah. Let's go."]);
  assert.equal(d.dialogue["cloud+tifa|clash"], undefined);
  assert.ok(report.warnings.some((w) => /not cloud or tifa/.test(w)));
  const sides = { cloud: "cosmos", tifa: "cosmos" } as const;
  const evs: GameEvent[] = [
    { t: 10, type: "party.form", units: ["cloud", "tifa"], party: "p1", text: "form", weight: 2, data: { members: ["cloud", "tifa"] } },
    { t: 20, type: "unit.ko", units: ["cloud"], text: "Cloud is knocked out", weight: 3 },
  ];
  const out = addBanter(d, "s", evs, sides);
  const lines = out.filter((e) => e.type === "banter.line").map((e) => e.text);
  assert.deepEqual(lines, ['Tifa: "Cloud! You made it."', 'Cloud: "...Yeah. Let\'s go."', 'Tifa: "Cloud, hang on!"', 'Cloud: "Go... I\'ll catch up."']);
});

test("clock: Monday-Thursday 6 AM Eastern sessions, paused between, weekly cycles", () => {
  const H = 3_600_000;
  const s1 = Date.parse("2026-12-07T11:00:00Z"); // Monday 6 AM EST
  assert.equal(sessionStarts(1)[0], s1);
  assert.equal(sessionStarts(1)[3], Date.parse("2026-12-10T11:00:00Z")); // Thursday
  assert.equal(clockAt(s1 - 1).phase, "before");
  const c = clockAt(s1 + 2.5 * H);
  assert.deepEqual([c.cycle, c.phase, c.session, c.revealUntil], [1, "session", 1, 2 * H]);
  const p = clockAt(Date.parse("2026-12-08T03:00:00Z")); // Monday night
  assert.deepEqual([p.phase, p.session, p.revealUntil, p.nextSessionAt], ["paused", 1, 8 * H, Date.parse("2026-12-08T11:00:00Z")]);
  const t = clockAt(Date.parse("2026-12-08T14:30:00Z")); // Tuesday 9:30 AM
  assert.deepEqual([t.session, t.revealUntil], [2, 11 * H]);
  assert.equal(clockAt(Date.parse("2026-12-12T12:00:00Z")).phase, "lull"); // Saturday
  assert.equal(clockAt(Date.parse("2026-12-14T11:00:00Z")).cycle, 2);
  // Daylight saving: in July, 6 AM Eastern is 10:00 UTC.
  const july = clockAt(Date.parse("2027-07-05T10:30:00Z"));
  assert.deepEqual([july.phase, july.session], ["session", 1]);
});

test("limit breaks: unlocked by a relic, paid from the team limit gauge, once each per battle", () => {
  const lb = data.soulBreaks.find((x) => x.id === "warrior-of-light" && x.kind === "lb" && x.tier === "LBO")!;
  assert.ok(lb, "Warrior of Light has an LBO");
  assert.equal(heroSpec(data, { id: "warrior-of-light", level: 80 }).limitBreaks?.length, 0, "locked without its relic");
  const spec = heroSpec(data, { id: "warrior-of-light", level: 80, unlocked: new Set([lb.name]) });
  assert.equal(spec.limitBreaks?.length, 1);
  const garland = data.enemies.find((e) => e.name === "Garland" && e.level === 34)!;
  const b = new Battle({
    id: "lb", seed: "lb", stakes: 1,
    teams: [
      { label: "Heroes", fighters: [spec], canFlee: false, fleeRatio: 1.5 },
      { label: "Garland", fighters: [monsterSpec(garland, "m:0", 20)], canFlee: false, fleeRatio: 99 },
    ],
  });
  b.limit[0] = BATTLE.limitBars * BATTLE.limitPerBar;
  const r = b.run();
  const uses = r.log.filter((l) => l[2] === lb.name).length;
  assert.equal(uses, 1, `LB used ${uses} times`);
  assert.ok(r.highlights.some((h) => h.kind === "lb"));
  // A guardian summon with no numbers in the sheet becomes a generic strike plus party buff.
  const lbg = data.soulBreaks.find((x) => x.kind === "lb" && x.tier === "LBG" && x.formula === "none" && !x.effects.length)!;
  const g = heroSpec(data, { id: lbg.id, level: 80, unlocked: new Set([lbg.name]) }).limitBreaks!.find((x) => x.name === lbg.name)!;
  assert.equal(g.formula, "hybrid");
  assert.ok(g.effects.some((e) => e.kind === "buff"));
});

test("records: a finished cycle adds once, with pairs from parties and clashes", () => {
  const rec = emptyRecords();
  const hero = (id: string, side: "cosmos" | "chaos") => ({ id, side, level: 70, fullyDefeated: false, battles: 3, wins: 2, heroKos: 1, fullDefeats: 0, defeats: 1, dungeons: 1, relics: 0, damage: 100, healing: 0 });
  const result = { winner: "cosmos" as const, ending: "judgment", endedAt: 1, scores: null, heroes: [hero("cloud", "cosmos"), hero("tifa", "cosmos"), hero("sephiroth", "chaos")] };
  const events: EventRow[] = [
    [0, "party.form", ["cloud", "tifa"], "p1", "", "", 2, { members: ["cloud", "tifa"] }],
    [5, "battle.end", ["cloud", "tifa", "sephiroth"], "", "", "", 4, { kind: "skirmish" }],
  ];
  const names = { cloud: "Cloud", tifa: "Tifa", sephiroth: "Sephiroth" };
  const sides = { cloud: "cosmos", tifa: "cosmos", sephiroth: "chaos" } as const;
  assert.ok(addCycle(rec, 1, result, events, names, sides));
  assert.ok(!addCycle(rec, 1, result, events, names, sides), "a cycle is only added once");
  assert.equal(rec.sides.cosmos.wins, 1);
  assert.equal(rec.heroes.cloud!.wins, 1);
  assert.equal(rec.heroes.sephiroth!.wins, 0);
  assert.equal(rec.pairs["cloud+tifa"]!.together, 1);
  assert.equal(rec.pairs["cloud+sephiroth"]!.clashes, 1);
  assert.equal(rec.pairs["cloud+tifa"]!.clashes, 0);
});

test("banter: every trigger has lines, slots fill, and bonds pick their own lines", () => {
  const w = new TemplateWriter(data);
  const ev: GameEvent = { t: 0, type: "unit.levelup", units: ["cloud"], text: "", weight: 1 };
  for (const trigger of ["form", "rival", "allyDown", "dungeon", "crystal", "throne", "rest", "win", "levelup", "relic", "limit", "castle", "respawn", "retreat", "foeFallen"] as const) {
    const line = w.line({ trigger, speaker: "cloud", other: "tifa", side: "cosmos", level: 60, item: "Buster Sword", place: "Midgar", event: ev }, makeRng(trigger));
    assert.ok(line && !/\{\w+\}/.test(line), `${trigger}: ${line}`);
  }
  const lovers = new Set<string>();
  for (let i = 0; i < 40; i++) lovers.add(w.line({ trigger: "allyDown", speaker: "cloud", other: "tifa", side: "cosmos", bond: "Lovers", event: ev }, makeRng(`b${i}`))!);
  assert.ok([...lovers].some((l) => l.includes("Don't you dare leave me") || l.includes("No... please")), "bond lines are used");
});

test("draft: cycle 1 is locked at 10 v 10 and announced the Sunday before", () => {
  const w = generateWorld(data, 1, "any-seed", lockedDraft(1));
  assert.equal(w.draft.length, 20);
  assert.equal(w.draft.filter((d) => d.side === "cosmos").length, 10);
  assert.ok(w.draft.some((d) => d.id === "kefka" && d.side === "chaos"));
  assert.equal(new Date(draftRevealAt(1)).toISOString(), "2026-12-06T05:00:00.000Z"); // Sunday midnight Eastern
  assert.equal(new Date(draftRevealAt(2)).toISOString(), "2026-12-13T05:00:00.000Z");
});

test("near-live: sim time follows the Eastern clock, and the lookahead file round-trips", () => {
  const [s1] = sessionStarts(1);
  assert.equal(simAt(1, s1! - 1), 0);
  assert.equal(simAt(1, s1! + 90 * 60_000), 90 * 60_000);
  assert.equal(simAt(1, s1! + 10 * 3_600_000), 8 * 3_600_000); // paused after session 1
  const text = JSON.stringify({ a: "Kefka: \"Ha ha!\" ✦", n: [1, 2] });
  assert.notEqual(scramble(text), Buffer.from(text).toString("base64"));
  assert.equal(unscramble(scramble(text)), text);
});

console.log(`\n${passed} tests passed`);
