// Hex grid helpers (Red Blob Games): the map is a W x H rectangle of pointy-top hexes in "odd-r" offset layout, stored
// as one index per hex (i = row * W + col). Distances and neighbours go through cube coordinates.

export interface Grid { w: number; h: number }

export const idx = (g: Grid, col: number, row: number) => row * g.w + col;
export const colOf = (g: Grid, i: number) => i % g.w;
export const rowOf = (g: Grid, i: number) => Math.floor(i / g.w);

const ODD = [[1, 0], [1, -1], [0, -1], [-1, 0], [0, 1], [1, 1]] as const;
const EVEN = [[1, 0], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1]] as const;

export function neighbours(g: Grid, i: number): number[] {
  const c = colOf(g, i), r = rowOf(g, i);
  const dirs = r & 1 ? ODD : EVEN;
  const out: number[] = [];
  for (const [dc, dr] of dirs) {
    const nc = c + dc, nr = r + dr;
    if (nc >= 0 && nc < g.w && nr >= 0 && nr < g.h) out.push(idx(g, nc, nr));
  }
  return out;
}

export function toCube(g: Grid, i: number): [number, number, number] {
  const col = colOf(g, i), row = rowOf(g, i);
  const q = col - (row - (row & 1)) / 2;
  return [q, row, -q - row];
}

export function distance(g: Grid, a: number, b: number): number {
  const [aq, ar, as] = toCube(g, a);
  const [bq, br, bs] = toCube(g, b);
  return Math.max(Math.abs(aq - bq), Math.abs(ar - br), Math.abs(as - bs));
}

/** A* over hexes; cost(i) is the price of entering hex i (Infinity = blocked). Returns the path excluding the start. */
export function findPath(g: Grid, from: number, to: number, cost: (i: number) => number): number[] {
  if (from === to) return [];
  const open: [number, number][] = [[0, from]];
  const came = new Map<number, number>();
  const gScore = new Map<number, number>([[from, 0]]);
  while (open.length) {
    // Small maps: a sorted array is fast enough.
    let bi = 0;
    for (let k = 1; k < open.length; k++) if (open[k]![0] < open[bi]![0]) bi = k;
    const [, cur] = open.splice(bi, 1)[0]!;
    if (cur === to) break;
    for (const n of neighbours(g, cur)) {
      const c = cost(n);
      if (!Number.isFinite(c)) continue;
      const ng = gScore.get(cur)! + c;
      if (ng < (gScore.get(n) ?? Infinity)) {
        gScore.set(n, ng);
        came.set(n, cur);
        open.push([ng + distance(g, n, to), n]);
      }
    }
  }
  if (!came.has(to)) return [];
  const path: number[] = [];
  for (let c = to; c !== from; c = came.get(c)!) path.push(c);
  return path.reverse();
}
