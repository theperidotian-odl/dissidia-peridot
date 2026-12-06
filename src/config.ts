// Every tunable number in one place. GUESS = an assumption from the handoff guide or the design docs, kept here so
// it is cheap to change. DECIDED = confirmed by Peridot. FFRK = taken from how Final Fantasy Record Keeper works.

export const SHEETS = {
  roster: "1x228da-YvzoqPxTlRxhNlyhFhN8VelWXM950RS2QU1A",
  relationships: "1U7krTncM7HvXpOjufrKRJVr4RzvPLnkTltgVFvI4JcI",
  enemies: "1KRiaKpJ9WCMrWUzJ8wxtMouv_w4QL-fdlBPeWpCpz0I",
  herokits: "1LeazCYLZmiGjq9iS_8k1btDtuj0poElYa5wAwKhDDFg",
} as const;

/** Tabs the importer reads, by sheet. The file name in data/sheets/<sheet>/ is the slug of the tab title. */
export const TABS: Record<keyof typeof SHEETS, string[]> = {
  roster: ["Pool", "Names & IDs", "Variants", "Rules & Settings", "Dungeons", "Regions I-VII", "Regions VIII+", "Settlements", "Grunts", "Archetypes", "AI Assignments", "Loot I-VII", "Loot VIII+"],
  enemies: ["Enemies", "Moves", "Move archetypes"],
  relationships: ["Pairings", "Rivalries", "Key", "Dialogue"],
  herokits: ["Kits", "Soul Breaks", "Abilities", "Relic Drops", "Legend Materia"],
};

export const CYCLE = {
  // DECIDED: about 32 hours in 4 sessions of 8 hours, then a lull. GUESS: lull 8 hours.
  sessions: 4,
  sessionHours: 8,
  // DECIDED (Peridot 2026-12-05): a session runs 6 AM to 2 PM Eastern on Monday, Tuesday, Wednesday and Thursday; the war
  // is paused between sessions and Friday to Sunday is the lull. Cycle 1 is the week of Monday 2026-12-07.
  timeZone: "America/New_York",
  sessionStartHour: 6,
  sessionDays: [1, 2, 3, 4], // Monday..Thursday (0 = Sunday)
  /** The Monday of cycle 1's week (a local date in timeZone). */
  firstMonday: "2026-12-07",
  /**
   * Near-live reveal (Peridot 2026-12-06: the map should update much more often than hourly). Each run also publishes
   * the events of the next lookaheadHours of wall-clock time in a lightly scrambled file; the site reveals them minute by
   * minute as the clock reaches them. GitHub's cron runs every 30 minutes and can be late, so this covers the gaps.
   */
  lookaheadHours: 2,
  draftSize: 20, // DECIDED (Peridot 2026-12-06): 10 Cosmos and 10 Chaos. Overrides Rules & Settings' 40.
  perSide: 10,
  /** DECIDED (Peridot 2026-12-06): the draft for the coming week is picked and announced on Sunday. Local hour. */
  draftRevealDay: 0, // Sunday
  draftRevealHour: 0,
  variantChance: 0.05, // DECIDED
  minVariantsPerSide: 1, // DECIDED
};

export const MAP = {
  width: 48, // GUESS: 48 x 32 hexes
  height: 32,
  regions: 16, // GUESS
  maxRegionsPerGame: 3, // GUESS
  crystals: 4, // contested crystals; plus one per base. GUESS
  baseHexes: 7, // hexes in each home base region
};

export const HERO = {
  startLevel: 50, // GUESS
  maxLevel: 99,
  lives: 3, // GUESS (design doc)
  respawnMinutes: 20, // GUESS (design doc overrides the battle doc's 30)
  /** Fraction of the Lv99 stat a hero has at level L: floor + (1 - floor) * (L/99)^curve. GUESS */
  statFloor: 0.2,
  statCurve: 1.2,
  /** EXP to the next level: expBase * level^expPow. GUESS, tuned so an active hero gains about 10 levels a session. */
  expBase: 1.2,
  expPow: 1.6,
  maxPartySize: 5,
};

export const PACE = {
  minutesPerHexRoad: 3, // GUESS
  minutesPerHexOffRoad: 5, // GUESS
  encounterChance: 0.15, // per wild hex entered. GUESS
  dungeonRestMinutes: 2, // between rooms. GUESS
  goalRepickMinutes: 15, // GUESS
  gruntSpawnMinutes: 10, // GUESS
  gruntSquadCap: 12, // per side. GUESS
  gruntSquadSize: [3, 5] as const,
  castleHoldMinutes: 20, // GUESS
  castleSpawnMinutes: 30, // each held castle musters a small squad this often. GUESS
  castleSquadSize: [2, 3] as const,
  crystalHoldMinutes: 30, // GUESS
  throneSitMinutes: 10, // GUESS
  noThroneSession: 1, // no sitting in session 1. GUESS
  innMinutes: 10,
  campMinutes: 20,
  restBelowHp: 0.4, // "Rest and resupply" below 40% HP. GUESS
};

/**
 * Side balance. Canon side odds draft about 30 heroes for Cosmos and 10 for Chaos, so the outnumbered side is made
 * stronger in the ways Dissidia's Chaos is: more and tougher grunts (its manikins) and the favour of its god. Asymmetry
 * is fine (Peridot); these aim for roughly even odds. GUESS, tuned with npm run balance.
 */
export const BALANCE = {
  minHeroesPerSide: 12, // the draft flips the least-committed heroes until each side has this many
  /** odds = enemy heroes / own heroes, clamped to [1, maxOdds]; the boons below scale with (odds - 1). */
  maxOdds: 3,
  gruntCapPerOdds: 0.75, // extra squad cap fraction per point of odds
  gruntSizePerOdds: 1, // extra grunts per squad per point of odds
  gruntStatPerOdds: 0.15, // grunt stat bonus per point of odds
  heroStatPerOdds: 0.25, // "favour of the gods": hero stat bonus per point of odds, up to heroStatMax
  heroStatMax: 0.4,
  crystalGoalPerOdds: 1, // outnumbered sides weight the crystal goal up by this per point of odds
  extraLivesAtOdds: 2, // one more life for every hero of a side outnumbered at least this much
};

// GUESS (design doc). Heroes count as the share of a side's drafted heroes still in the war (not a flat amount per
// hero), so the side the draft favoured does not win the judgment on head count alone.
export const JUDGMENT = { perHex: 1, perCrystal: 50, heroesStanding: 300 };

export const BATTLE = {
  tickMs: 100, // ours: FFRK battle speed 3
  frontSize: 8, // a clash with more fighters than this on a side splits into fronts. GUESS
  maxSeconds: 240, // a battle that runs longer ends in a draw and both sides fall back. GUESS
  // FFRK damage curves. Damage landing on a monster uses the monster side; damage landing on a hero the gentler hero side.
  monster: { phyExp: 1.8, phyDefExp: 0.5, phyCap: 806, phyCapK: 5000, phyCapExp: 0.5, magExp: 1.65, magResExp: 0.5, magCap: 1056, magCapK: 3000, magCapExp: 0.5 },
  hero: { phyExp: 2.0, phyDefExp: 0.84, phyCap: 346, phyCapK: 2000, phyCapExp: 0.7, magExp: 1.85, magResExp: 0.84, magCap: 742, magCapK: 2000, magCapExp: 0.7 },
  pvpScale: 0.15, // GUESS: hero-on-hero damage scale (see expectedHit)
  damageCap: 9999,
  overstrikeCap: 99999,
  healPowerScale: 1, // Cure Power 30 lives in the data; GUESS scale on top
  critMonster: 0.03,
  backRowPhys: 0.5,
  // Soul gauge (FFRK, GUESS values from the battle doc)
  gaugePerBar: 250,
  gaugeBars: 6,
  gaugeAttack: 25,
  gaugeAbility: 50,
  gaugeHeroAbility: 65,
  gaugeHitMax: 100,
  // Limit gauge (FFRK's party LB gauge): shared by a team, refilled each battle. Fills as heroes lose HP (a whole HP bar
  // lost = limitPerHpLost points) and as soul breaks are cast; a limit break costs one bar and each LB once a battle. GUESS
  limitBars: 3,
  limitPerBar: 100,
  limitPerHpLost: 60,
  limitPerSb: 20,
  // Spend factor stakes (battle doc)
  stakes: { common: 0.3, grunt: 0.4, boss: 1.0, hero: 1.0, crystal: 1.2 },
  fleeRatio: 1.5,
  fleeCheckSeconds: 5,
  buffCap: 2.5,
  defaultBuffSeconds: 25,
  statusSeconds: 8,
  abilityUsesR1: 2, // uses per venture at hone R1 when the sheet has none
  bossPhaseHp: [0.7, 0.4], // gap-monster template
};

export const GRUNT = {
  hpOfHero: 0.4, // Grunts tab baseline: 40% of a same-level hero's HP
  statOfHero: 0.6, // and 60% of the other stats
  levelOffset: -5, // GUESS: grunts trail the average hero level
};

export const EXP = {
  perMonsterExpScale: 1, // monsters pay their sheet EXP
  grunt: 60, // GUESS
  heroKo: 400, // GUESS
  dungeonClearPerTier: 300, // GUESS
};
