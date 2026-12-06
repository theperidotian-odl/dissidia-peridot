// npm run snapshot: reads every tab in config TABS from the live sheets with the Google service account and writes
// data/sheets/<sheet>/<tab>.csv. Needs GOOGLE_SERVICE_ACCOUNT_JSON (the whole key file's text); each sheet must be
// shared with the service account's email. Then npm run import turns the snapshots into data/game/.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GoogleSheetsApi, parseServiceAccountKey } from "../sheet/api.js";
import { SHEETS, TABS } from "../config.js";
import { toCsv } from "./csv.js";
import { slug } from "./tabs.js";
import { SHEETS_DIR } from "./import.js";

/** Tabs that may not exist yet; the importer treats a missing one as empty. */
const OPTIONAL_TABS = new Set(["Dialogue"]);

export async function snapshot(keyJson: string): Promise<void> {
  const key = parseServiceAccountKey(keyJson);
  for (const [sheet, id] of Object.entries(SHEETS) as [keyof typeof SHEETS, string][]) {
    const api = new GoogleSheetsApi(id, key);
    mkdirSync(join(SHEETS_DIR, sheet), { recursive: true });
    for (const tab of TABS[sheet]) {
      let rows: string[][];
      try { rows = await api.getValues(`'${tab.replace(/'/g, "''")}'`); }
      catch (e) {
        if (!OPTIONAL_TABS.has(tab)) throw e;
        console.log(`${sheet} / ${tab}: not readable, skipped (optional tab)`);
        continue;
      }
      writeFileSync(join(SHEETS_DIR, sheet, `${slug(tab)}.csv`), toCsv(rows));
      console.log(`${sheet} / ${tab}: ${rows.length} rows`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const keyJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!keyJson) { console.error("Set GOOGLE_SERVICE_ACCOUNT_JSON to the service account key's JSON text."); process.exit(1); }
  await snapshot(keyJson);
}
