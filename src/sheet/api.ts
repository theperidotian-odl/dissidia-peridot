// Talking to a Google Sheet. The job only needs a handful of operations, so they sit behind a small interface (SheetsApi):
// GoogleSheetsApi is the real thing (a service account and the Sheets REST API); MemorySheets (memory.ts) stands in for
// it in tests. The service account signs its own token with Node's crypto, so there is nothing to install.

import { createSign } from "node:crypto";

export interface SheetsApi {
  /** The values of a range as shown in the sheet (text). Rows may be shorter than the range; empty rows at the end are left out. */
  getValues(range: string): Promise<string[][]>;
  /** Writes values starting at the top left of the range, exactly as given (no formulas, no date guessing). */
  setValues(range: string, values: (string | number)[][]): Promise<void>;
  clearValues(range: string): Promise<void>;
  /** Titles of the tabs. */
  tabs(): Promise<string[]>;
  /** Adds an empty tab (hidden or not). */
  addTab(title: string, hidden: boolean): Promise<void>;
}

export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const b64url = (x: Buffer | string) => Buffer.from(x).toString("base64url");

/** The service account's JSON key, from the text of the GOOGLE_SERVICE_ACCOUNT_JSON secret. */
export function parseServiceAccountKey(text: string): ServiceAccountKey {
  let key: Partial<ServiceAccountKey>;
  try { key = JSON.parse(text) as Partial<ServiceAccountKey>; } catch { throw new Error("The Google service account key is not valid JSON"); }
  if (!key.client_email || !key.private_key) throw new Error("The Google service account key has no client_email or private_key");
  return key as ServiceAccountKey;
}

/** The sheet ID from what was pasted: the ID itself, or the sheet's whole address. Throws a plain message if it is neither. */
export function sheetIdFrom(raw: string): string {
  const text = raw.trim();
  const id = /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? text;
  if (!/^[A-Za-z0-9_-]{20,}$/.test(id)) {
    throw new Error("COMMAND_CENTER_SHEET_ID does not look like a sheet ID. It is the long part of the sheet's address between /d/ and /edit (letters, digits, - and _ only, no spaces or quotes).");
  }
  return id;
}

export class GoogleSheetsApi implements SheetsApi {
  private token: { value: string; expires: number } | undefined;

  constructor(
    private readonly spreadsheetId: string,
    private readonly key: ServiceAccountKey,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async accessToken(): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    if (this.token && this.token.expires > nowSec + 60) return this.token.value;
    const uri = this.key.token_uri ?? "https://oauth2.googleapis.com/token";
    const claims = b64url(JSON.stringify({ iss: this.key.client_email, scope: SCOPE, aud: uri, iat: nowSec, exp: nowSec + 3600 }));
    const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${claims}`;
    const signature = createSign("RSA-SHA256").update(unsigned).sign(this.key.private_key);
    const res = await this.fetchFn(uri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${b64url(signature)}` }),
    });
    const body = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!res.ok || !body.access_token) throw new Error(`Google refused the service account (${res.status}): ${body.error_description ?? "no reason given"}`);
    this.token = { value: body.access_token, expires: nowSec + (body.expires_in ?? 3600) };
    return this.token.value;
  }

  private async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${this.spreadsheetId}${path}`;
    for (let attempt = 1; ; attempt++) {
      const res = await this.fetchFn(url, {
        method: init.method ?? "GET",
        headers: { authorization: `Bearer ${await this.accessToken()}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      if (res.ok) return (await res.json()) as T;
      if ((res.status === 429 || res.status >= 500) && attempt < 4) { await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt)); continue; }
      const text = await res.text();
      const hint = res.status === 403 || res.status === 404 ? " Check that the sheet is shared with the service account's email address as Editor, and that the sheet ID is right." : "";
      throw new Error(`Google Sheets answered ${res.status} for ${init.method ?? "GET"} ${path.split("?")[0]}: ${/^\s*<(!doctype|html)/i.test(text) ? "(a web page, not data)" : text.slice(0, 300)}${hint || (res.status === 400 ? " The sheet ID is probably wrong, or the file is not a Google Sheet (an uploaded Excel file does not work: use File, Save as Google Sheets)." : "")}`);
    }
  }

  async getValues(range: string): Promise<string[][]> {
    const r = await this.call<{ values?: unknown[][] }>(`/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE&majorDimension=ROWS`);
    return (r.values ?? []).map((row) => row.map((c) => String(c ?? "")));
  }

  async setValues(range: string, values: (string | number)[][]): Promise<void> {
    await this.call(`/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { method: "PUT", body: { range, majorDimension: "ROWS", values } });
  }

  async clearValues(range: string): Promise<void> {
    await this.call(`/values/${encodeURIComponent(range)}:clear`, { method: "POST", body: {} });
  }

  async tabs(): Promise<string[]> {
    const r = await this.call<{ sheets?: { properties: { title: string } }[] }>("?fields=sheets.properties.title");
    return (r.sheets ?? []).map((s) => s.properties.title);
  }

  async addTab(title: string, hidden: boolean): Promise<void> {
    await this.call(":batchUpdate", { method: "POST", body: { requests: [{ addSheet: { properties: { title, hidden, gridProperties: { rowCount: 400, columnCount: 6 } } } }] } });
  }
}
