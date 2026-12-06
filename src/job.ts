// npm run job: one scheduled run (hourly, from GitHub Actions). Works out where the cycle clock is, re-simulates the
// current cycle in memory from the secret seed (about 3 seconds, so nothing unrevealed is ever stored), and writes the
// events whose hour has passed to the site's data folder. Blaseball stored the unrevealed timeline in a hidden sheet tab;
// re-simulating from a secret seed gives the same guarantee with nothing to store.
//
// Finished cycles are frozen: the previous cycle and the career records are copied from the live site (LIVE_URL, or
// https://<owner>.github.io/<repo>/ from GITHUB_REPOSITORY) when they are there, and only re-simulated when they are
// not. So a sheet refresh during the lull changes the next cycle, never a finished one.
//
// Usage: tsx src/job.ts [outDir=_site/data] [--now=ISO time]

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CYCLE } from "./config.js";
import { clockAt, CYCLE_MS, draftRevealAt, sessionStarts, simAt } from "./clock.js";
import { loadGame } from "./data/load.js";
import type { GameData } from "./data/types.js";
import { publishCycle } from "./publish.js";
import { addCycle, emptyRecords, type EventRow, type Records } from "./records.js";
import { lockedDraft, runCycle, secretFromEnv, seedFor } from "./run.js";
import { draftHeroes } from "./world/mapgen.js";

async function fetchText(url: string): Promise<string | undefined> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20_000), cache: "no-store" });
    return r.ok ? await r.text() : undefined;
  } catch {
    return undefined;
  }
}

/** Copies a finished cycle's files from the live site. False if the site doesn't have them all. */
export async function carryForward(liveUrl: string, cycle: number, outDir: string): Promise<boolean> {
  const base = `${liveUrl}data/cycle-${cycle}/`;
  const manifest = await fetchText(`${base}files.json`);
  if (!manifest) return false;
  let files: string[];
  try { files = JSON.parse(manifest) as string[]; } catch { return false; }
  if (!Array.isArray(files) || !files.includes("result.json")) return false;
  const got: [string, string][] = [];
  for (const f of files) {
    if (!/^[\w.-]+\.json$/.test(f)) return false;
    const text = await fetchText(base + f);
    if (text === undefined) return false;
    got.push([f, text]);
  }
  const dir = join(outDir, `cycle-${cycle}`);
  mkdirSync(dir, { recursive: true });
  for (const [f, text] of got) writeFileSync(join(dir, f), text);
  writeFileSync(join(dir, "files.json"), manifest);
  return true;
}

/** Adds a finished cycle to the records from its published files. */
function recordFrom(rec: Records, cycleDir: string, cycle: number): void {
  const result = JSON.parse(readFileSync(join(cycleDir, "result.json"), "utf8"));
  const world = JSON.parse(readFileSync(join(cycleDir, "world.json"), "utf8")) as { heroes: { id: string; name: string; side: "cosmos" | "chaos" }[] };
  const events: EventRow[] = [];
  for (let s = 1; s <= CYCLE.sessions; s++) {
    const f = join(cycleDir, `events-s${s}.json`);
    if (existsSync(f)) events.push(...(JSON.parse(readFileSync(f, "utf8")) as EventRow[]));
  }
  addCycle(rec, cycle, result, events, Object.fromEntries(world.heroes.map((h) => [h.id, h.name])), Object.fromEntries(world.heroes.map((h) => [h.id, h.side])));
}

/** Simulates a whole finished cycle into a scratch folder and records it (used only when the live records are missing). */
function rebuildCycle(data: GameData, rec: Records, cycle: number, secret: string): void {
  const tmp = mkdtempSync(join(tmpdir(), "peridot-"));
  try {
    publishCycle(data, runCycle(data, cycle, seedFor(cycle, secret)), { outDir: tmp, revealUntil: Infinity, final: true });
    recordFrom(rec, join(tmp, `cycle-${cycle}`), cycle);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function liveUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.LIVE_URL) return env.LIVE_URL.endsWith("/") ? env.LIVE_URL : `${env.LIVE_URL}/`;
  const repo = env.GITHUB_REPOSITORY;
  if (!repo || !repo.includes("/")) return undefined;
  const [owner, name] = repo.split("/") as [string, string];
  return `https://${owner.toLowerCase()}.github.io/${name}/`;
}

export async function job(outDir: string, now: number, secret: string, liveUrl?: string): Promise<void> {
  const data = loadGame();
  mkdirSync(outDir, { recursive: true });
  const c = clockAt(now);
  const cycles: { cycle: number; winner: string | null; ending: string | null; final: boolean }[] = [];
  const readResult = (n: number) => JSON.parse(readFileSync(join(outDir, `cycle-${n}`, "result.json"), "utf8")) as { winner: string | null; ending: string };
  // The previous cycle, in full, so its story stays readable through the next one.
  if (c.cycle >= 2) {
    const n = c.cycle - 1;
    const carried = liveUrl ? await carryForward(liveUrl, n, outDir) : false;
    if (!carried) publishCycle(data, runCycle(data, n, seedFor(n, secret)), { outDir, revealUntil: Infinity, final: true });
    const res = readResult(n);
    cycles.push({ cycle: n, winner: res.winner, ending: res.ending, final: true });
    console.log(`Cycle ${n}: ${carried ? "copied from the live site" : "re-simulated"}`);
  }
  if (c.cycle >= 1) {
    const r = runCycle(data, c.cycle, seedFor(c.cycle, secret));
    // A cycle that ends early (a throne taken, a side wiped out) is over once its last event is revealed.
    const final = c.phase === "lull" || r.endedAt < c.revealUntil;
    const aheadUntil = simAt(c.cycle, now + CYCLE.lookaheadHours * 3_600_000);
    const { events } = publishCycle(data, r, { outDir, revealUntil: final ? Infinity : c.revealUntil, final, aheadUntil });
    cycles.push({ cycle: c.cycle, winner: final ? r.winner : null, ending: final ? r.ending : null, final });
    console.log(`Cycle ${c.cycle}, ${c.phase}${c.session ? ` ${c.session}` : ""}: published ${events} events up to ${(Math.min(c.revealUntil, CYCLE_MS) / 3_600_000).toFixed(0)}h`);
  } else console.log(`Before cycle 1 (starts ${new Date(c.nextSessionAt).toISOString()})`);

  // The coming cycle's draft, announced from Sunday (DECIDED, Peridot 2026-12-06). Same pick the cycle will use.
  const next = c.phase === "before" ? 1 : c.cycle + 1;
  let draftNext: { cycle: number; revealedAt: number; startsAt: number } | null = null;
  const revealAt = draftRevealAt(next);
  if (now >= revealAt && (c.phase === "before" || c.phase === "lull")) {
    const d = lockedDraft(next) ?? draftHeroes(data, seedFor(next, secret));
    const heroes = d.map((e) => { const ch = data.characters.find((x) => x.id === e.id)!; return { id: e.id, name: e.variant ?? ch.name, base: ch.name, side: e.side, variant: e.variant ?? null, game: ch.origin }; });
    draftNext = { cycle: next, revealedAt: revealAt, startsAt: sessionStarts(next)[0]! };
    writeFileSync(join(outDir, "draft-next.json"), JSON.stringify({ ...draftNext, heroes }));
    console.log(`Cycle ${next} draft announced: ${heroes.length} heroes`);
  }

  // Career records: last hour's copy from the live site, plus any newly finished cycle.
  let rec: Records | undefined;
  const live = liveUrl ? await fetchText(`${liveUrl}data/records.json`) : undefined;
  if (live) { try { rec = JSON.parse(live) as Records; } catch { rec = undefined; } }
  if (!rec || rec.version !== 1) {
    rec = emptyRecords();
    // No live copy: rebuild the older finished cycles by simulation (best effort; the first deploy, or a lost site).
    for (let n = 1; n <= c.cycle - 2; n++) rebuildCycle(data, rec, n, secret);
  }
  for (const x of cycles) if (x.final) recordFrom(rec, join(outDir, `cycle-${x.cycle}`), x.cycle);
  writeFileSync(join(outDir, "records.json"), JSON.stringify(rec));

  writeFileSync(join(outDir, "status.json"), JSON.stringify({
    now, cycle: c.cycle, phase: c.phase, session: c.session, revealUntil: c.revealUntil, sessionStarts: c.sessionStarts,
    nextSessionAt: c.nextSessionAt, sessionHours: CYCLE.sessionHours, sessions: CYCLE.sessions, timeZone: CYCLE.timeZone,
    cycles, devSeed: secret === "public-dev", recordedCycles: rec.cycles.length, draftNext, nextDraftAt: draftNext ? null : revealAt,
  }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const outDir = args.find((a) => !a.startsWith("--")) ?? "_site/data";
  const nowArg = args.find((a) => a.startsWith("--now="))?.slice(6);
  await job(outDir, nowArg ? Date.parse(nowArg) : Date.now(), secretFromEnv(), liveUrlFromEnv());
}
