// CSV in and out (RFC 4180: quotes, doubled quotes, newlines inside quotes), plus the cell helpers every tab parser uses.
// Each helper throws with the tab, row and column, so a bad cell in the sheet is easy to find.

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map((c) => (/[",\n\r]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n") + "\n";
}

export function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** One row of a tab, with typed getters that name the cell on error. Row numbers are the sheet's (header = 1). */
export class Row {
  constructor(readonly tab: string, readonly n: number, readonly cells: readonly string[]) {}
  where(col: number): string { return `${this.tab}!${colName(col)}${this.n}`; }
  str(col: number): string { return (this.cells[col] ?? "").trim(); }
  req(col: number): string {
    const v = this.str(col);
    if (!v) throw new Error(`${this.where(col)} is empty`);
    return v;
  }
  /** A number; "98%" becomes 0.98. Blank gives the fallback, or throws when there is none. */
  num(col: number, fallback?: number): number {
    const raw = this.str(col).replace(/,/g, "");
    if (!raw || raw === "-" || raw === "?") {
      if (fallback === undefined) throw new Error(`${this.where(col)} is empty, expected a number`);
      return fallback;
    }
    const pct = raw.endsWith("%");
    const v = Number(pct ? raw.slice(0, -1) : raw);
    if (!Number.isFinite(v)) {
      if (fallback !== undefined) return fallback;
      throw new Error(`${this.where(col)} is "${raw}", expected a number`);
    }
    return pct ? v / 100 : v;
  }
  /** A probability that may be written 0.98, 98% or 98. */
  prob(col: number, fallback?: number): number {
    const v = this.num(col, fallback);
    return v > 1 ? v / 100 : v;
  }
  yes(col: number): boolean { return /^(y|yes|true)\b/i.test(this.str(col)); }
  list(col: number, sep: RegExp = /[;,]/): string[] {
    return this.str(col).split(sep).map((s) => s.trim()).filter(Boolean);
  }
  get blank(): boolean { return this.cells.every((c) => !c.trim()); }
}

export function rowsOf(tab: string, grid: string[][], headerRows = 1): Row[] {
  const out: Row[] = [];
  grid.forEach((cells, i) => {
    if (i < headerRows) return;
    const r = new Row(tab, i + 1, cells);
    if (!r.blank) out.push(r);
  });
  return out;
}
