// Seeded RNG so any battle, session or cycle replays exactly from its seed (copied from the Blaseball repo).
// Every random call takes a stream derived from the cycle seed plus a purpose string, so adding a roll in one system
// never shifts the rolls of another.

export type Rng = () => number;

export function hashString(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32: fast, good enough for a game sim. */
export function makeRng(seed: string | number): Rng {
  let a = typeof seed === "number" ? seed >>> 0 : hashString(seed);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A stream for one purpose, e.g. stream(seed, "draft") or stream(seed, `battle:${id}`). */
export function stream(seed: string, purpose: string): Rng {
  return makeRng(`${seed}|${purpose}`);
}

export function int(rng: Rng, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

export function pick<T>(rng: Rng, xs: readonly T[]): T {
  if (xs.length === 0) throw new Error("pick from an empty list");
  return xs[Math.floor(rng() * xs.length)] as T;
}

export function weighted<T>(rng: Rng, xs: readonly T[], weight: (x: T) => number): T {
  let total = 0;
  for (const x of xs) total += Math.max(0, weight(x));
  if (total <= 0) return pick(rng, xs);
  let r = rng() * total;
  for (const x of xs) {
    r -= Math.max(0, weight(x));
    if (r < 0) return x;
  }
  return xs[xs.length - 1] as T;
}

export function shuffle<T>(rng: Rng, xs: readonly T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}
