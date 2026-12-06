// npm run draft-ids: prints the drafted heroes of the running cycle and, once announced (Sunday), the next one, as
// JSON [{id, name}]. Used by the Fetch sprites workflow. Never prints a draft before its announcement time.
import { clockAt, draftRevealAt } from "./clock.js";
import { loadGame } from "./data/load.js";
import { lockedDraft, secretFromEnv, seedFor } from "./run.js";
import { draftHeroes } from "./world/mapgen.js";

const data = loadGame();
const now = Date.now();
const c = clockAt(now);
const secret = secretFromEnv();
const cycles = [c.cycle, c.cycle + 1].filter((n) => n >= 1 && now >= draftRevealAt(n));
const ids = new Set<string>();
for (const n of cycles) for (const e of lockedDraft(n) ?? draftHeroes(data, seedFor(n, secret))) ids.add(e.id);
console.log(JSON.stringify([...ids].map((id) => ({ id, name: data.characters.find((x) => x.id === id)?.name ?? id }))));
