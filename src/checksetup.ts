// npm run check-setup: confirms the GitHub secret and the sheet sharing work. Reads one cell from each design sheet with
// the service account, and asks Drive whether the account can edit each sheet (the records write-back needs Editor).
// Prints GitHub annotations so the result shows on the workflow run. Never prints the key.
import { createSign } from "node:crypto";
import { parseServiceAccountKey } from "./sheet/api.js";
import { SHEETS } from "./config.js";

const note = (level: "notice" | "warning" | "error", title: string, msg: string) => console.log(`::${level} title=${title}::${msg}`);

async function token(key: { client_email: string; private_key: string; token_uri?: string }, scope: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const uri = key.token_uri ?? "https://oauth2.googleapis.com/token";
  const b = (x: string) => Buffer.from(x).toString("base64url");
  const unsigned = `${b(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b(JSON.stringify({ iss: key.client_email, scope, aud: uri, iat: now, exp: now + 600 }))}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(key.private_key).toString("base64url");
  const res = await fetch(uri, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }) });
  const body = (await res.json()) as { access_token?: string; error_description?: string; error?: string };
  if (!body.access_token) throw new Error(`Google refused the key: ${body.error_description ?? body.error ?? res.status}`);
  return body.access_token;
}

const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
if (!raw) { note("error", "Secret missing", "GOOGLE_SERVICE_ACCOUNT_JSON is not set for this run"); process.exit(1); }
let failed = false;
try {
  const key = parseServiceAccountKey(raw);
  note("notice", "Secret", `Key parses; service account ${key.client_email}`);
  const sheetsTok = await token(key, "https://www.googleapis.com/auth/spreadsheets");
  note("notice", "Token", "Google accepted the key (Sheets scope)");
  let driveTok: string | undefined;
  try { driveTok = await token(key, "https://www.googleapis.com/auth/drive.metadata.readonly"); } catch { /* reported per sheet */ }
  for (const [name, id] of Object.entries(SHEETS)) {
    const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${id}?fields=properties.title,sheets.properties.title`, { headers: { authorization: `Bearer ${sheetsTok}` } });
    if (!r.ok) {
      failed = true;
      const t = await r.text();
      note("error", `Sheet ${name}`, `read FAILED (${r.status}). ${r.status === 403 ? (/has not been used|disabled/i.test(t) ? "Google Sheets API is not enabled for the service account's project." : "Share this sheet with the service account email.") : r.status === 404 ? "Sheet not found or not shared." : t.slice(0, 120)}`);
      continue;
    }
    const meta = (await r.json()) as { properties: { title: string }; sheets: { properties: { title: string } }[] };
    const first = meta.sheets[0]!.properties.title;
    const v = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${encodeURIComponent(`'${first}'!A1`)}`, { headers: { authorization: `Bearer ${sheetsTok}` } });
    const cell = v.ok ? (((await v.json()) as { values?: string[][] }).values?.[0]?.[0] ?? "(blank)") : `error ${v.status}`;
    let edit = "edit access unknown (Drive API not enabled)";
    if (driveTok) {
      const d = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?fields=capabilities/canEdit&supportsAllDrives=true`, { headers: { authorization: `Bearer ${driveTok}` } });
      if (d.ok) edit = ((await d.json()) as { capabilities?: { canEdit?: boolean } }).capabilities?.canEdit ? "can edit" : "READ ONLY (share as Editor for records write-back)";
    }
    note(v.ok ? "notice" : "error", `Sheet ${name}`, `read OK: "${meta.properties.title}", ${meta.sheets.length} tabs, ${first}!A1 = "${String(cell).slice(0, 40)}"; ${edit}`);
    if (!v.ok) failed = true;
  }
} catch (e) {
  failed = true;
  note("error", "Setup check", (e as Error).message);
}
if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) note("notice", "Seed", "Cycle seed is secret (derived from the key)");
process.exit(failed ? 1 : 0);
