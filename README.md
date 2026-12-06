# Dissidia Peridot

A browser idle war game: Cosmos and Chaos fight a weekly cycle of 4 eight-hour sessions (6 AM to 2 PM Eastern, Monday to Thursday) on a patchwork hex map rebuilt
every cycle, with FFRK-style battles. Nobody plays a side. The sim runs everything ahead of time and the site reveals it
hour by hour, the way the Blaseball project does. You watch, follow heroes and parties, and read their logs.

## How it fits together

```
design sheets ──npm run snapshot──> data/sheets/*.csv ──npm run import──> data/game/*.json
                                                                              │
         hourly GitHub Action: npm run job ── re-simulates the current cycle from the secret seed
                                              and writes only the events whose hour has passed
                                                                              │
                                                       _site/data/ ──> GitHub Pages (site/)
```

- `src/data/`: tab parsers and importer. Joins on character IDs, fails on any `UNMAPPED`, lists unmatched names.
- `src/battle/`: battle engine v1 (FFRK ATB on 100 ms ticks, both damage curves, hero AI ladder, monster scripts,
  limit breaks on a shared team limit gauge, unlocked by relics).
- `src/world/`: hex grid, A*, draft and sides, variants, map generation (16 regions + 2 bases).
- `src/sim/`: the world sim on a 1-minute clock: parties, goals, movement, dungeons, grunts, territory, crystals,
  castles (which muster grunt squads that march on and garrison enemy castles), inns and camps, lives, thrones,
  crystal judgment, big clashes split into fronts, and side balance for an outnumbered side (`BALANCE`).
- `src/dialog/`: template banter (free, seeded) keyed by trigger and archetype, with relationship-specific lines;
  hand-written pair dialogue from the Dialogue tab wins where it exists. `BanterWriter` is the plug-in point for an LLM.
- `src/records.ts`: career records across finished cycles (heroes, pairs, sides), shown in the site's Records tab.
- `src/events/`: the event shape, logs and indexes. `src/publish.ts`, `src/job.ts`, `src/clock.ts`: the reveal.
- `src/config.ts`: every tunable number, each guess marked `GUESS`.
- `site/`: the spectator page (plain HTML, CSS and JS, canvas map).
- `site/sprites/`: FFRK battle sprite sheets. `index.json` maps a character id to its sheet and frame layout
  (`layouts/`). Add one with `python3 tools/sprites.py add <id> <sheet.png>`; a sheet in Refia's layout is used as is,
  any other gets an automatic layout to hand-check. Characters without a sheet show a coloured token.

## Commands

```
npm ci
npm test                 # self-tests (import, battle replay, 50 maps, a full cycle, no reveal leaks)
npm run typecheck
npm run import           # data/sheets/*.csv -> data/game/*.json
npm run snapshot         # live sheets -> data/sheets/*.csv (needs GOOGLE_SERVICE_ACCOUNT_JSON)
npm run balance -- 100   # run 100 cycles and report win rates, endings, levels
npx tsx src/battle/trial.ts seed 34 Garland   # one battle with its log

# Watch a whole cycle locally:
cp -r site/. out/ && npm run cycle -- my-seed out/data && (cd out && python3 -m http.server 8000)
```

## Hosting (free)

- Repository secret `GOOGLE_SERVICE_ACCOUNT_JSON`: the service account key. It reads the sheets (Refresh sheet data
  workflow) and is also hashed into the cycle seed, so nobody can replay future hours from the public code.
  Optional `SIM_SECRET` overrides the seed secret. Without either, the job uses a public development seed.
- Settings → Pages → Source: GitHub Actions. The Hourly reveal workflow deploys the site.
- Calendar (`CYCLE` in `src/config.ts`): one cycle a week; sessions run 6 AM to 2 PM Eastern, Monday to Thursday;
  the war is paused between sessions; Friday to Sunday is the lull. Cycle 1 is the week of Monday 2026-12-07.
- After editing the sheets, run the Refresh sheet data workflow (ideally during a lull).
- Finished cycles are frozen: each run copies the previous cycle and `records.json` from the live site
  (`https://<owner>.github.io/<repo>/`, or `LIVE_URL`) and only re-simulates them if the site doesn't have them, so a
  data refresh never rewrites a finished cycle.
