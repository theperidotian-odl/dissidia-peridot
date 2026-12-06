// Dissidia Peridot spectator. Reads only the published files in data/: status.json, cycle-N/world.json,
// cycle-N/events-sK.json, cycle-N/battles-sK.json and records.json (career records from finished cycles). Nothing here can see an event before the hourly job publishes it.
"use strict";

const $ = (s) => document.querySelector(s);
const HOUR = 3600000, MIN = 60000;
const COL = { cosmos: "#5aa9ff", chaos: "#e0556b" };
const TERRAIN_COLOR = {
  plains: "#3d5a36", forest: "#2c4a2e", mountain: "#5b5548", desert: "#8a7448", snow: "#9aa6b2", swamp: "#3d4a3a",
  water: "#2b4c6b", urban: "#5a5866", cave: "#4a4248", volcanic: "#6b3a2e", void: "#3a2f52", base: "#4a4a5c",
};

const S = {
  status: null, world: null, events: [], battles: {}, loadedBattles: new Set(), cycle: 0,
  T: 0, tMax: 0, follow: null, followParty: null, tab: "tracker",
  cam: { x: 0, y: 0, z: 1 }, size: 14, playing: false, heroIndex: {}, trk: { kind: "all", who: "" }, records: null, draftNext: null, recSort: "wins",
};

async function getJson(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

// ---------- sprites (site/sprites/index.json: character id -> sheet + frame layout) ----------

const SPR = { index: {}, layouts: {}, sheets: {} };
async function loadSprites() {
  try { SPR.index = await getJson("sprites/index.json"); } catch { return; }
  for (const [id, e] of Object.entries(SPR.index)) {
    if (id === "about" || !e.sheet) continue;
    try {
      SPR.layouts[e.layout] ??= await getJson(`sprites/layouts/${e.layout}.json`);
      const img = new Image();
      img.src = `sprites/${e.sheet}`;
      await img.decode();
      SPR.sheets[id] = { img, layout: SPR.layouts[e.layout] };
    } catch {}
  }
}
const hasSprite = (id) => !!SPR.sheets[id];
/** Draws frame of an animation for a character, bottom-centre at (x, y), scale k. False if no sprite. */
function drawSprite(c, id, anim, x, y, k, ms = performance.now(), flip = false) {
  const sh = SPR.sheets[id];
  if (!sh) return false;
  const frames = sh.layout.frames[anim] ?? sh.layout.frames.stand;
  const fps = sh.layout.fps?.[anim] ?? 4;
  const [fx, fy, fw, fh] = frames[Math.floor((ms / 1000) * fps) % frames.length];
  c.save();
  c.imageSmoothingEnabled = false;
  c.translate(Math.round(x), Math.round(y));
  if (flip) c.scale(-1, 1);
  c.drawImage(sh.img, fx, fy, fw, fh, Math.round(-fw * k / 2), Math.round(-fh * k), Math.round(fw * k), Math.round(fh * k));
  c.restore();
  return true;
}

async function boot() {
  await loadSprites();
  try { S.status = await getJson("data/status.json"); }
  catch { $("#status").textContent = "No published data yet."; return; }
  const st = S.status;
  try { S.records = await getJson("data/records.json"); } catch { S.records = null; }
  const shown = st.cycles.length ? st.cycles[st.cycles.length - 1].cycle : 0;
  if (st.draftNext) { try { S.draftNext = await getJson("data/draft-next.json"); } catch { S.draftNext = null; } }
  if (!shown) {
    $("#status").innerHTML = `Cycle 1 begins in <b id="countdown"></b> (${fmtWhen(st.nextSessionAt)}). Sessions run 6 AM to 2 PM Eastern, Monday to Thursday.`;
    countdown(st.nextSessionAt);
    if (S.draftNext) { $("#panel").innerHTML = renderDraft(); }
    return;
  }
  await loadCycle(shown);
}

function fmtWhen(ms) {
  return new Date(ms).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
function countdown(at) {
  const el = $("#countdown");
  if (!el) return;
  const left = Math.max(0, at - Date.now());
  const d = Math.floor(left / 86400000), h = Math.floor((left % 86400000) / HOUR), m = Math.floor((left % HOUR) / MIN);
  el.textContent = `${d ? d + "d " : ""}${h}h ${m}m`;
  if (left > 0) setTimeout(() => countdown(at), 30000);
}

/** Undoes the job's scramble of ahead.json (see scramble in src/publish.ts). */
function unscramble(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) ^ ((i * 31 + 7) & 0xff);
  return new TextDecoder().decode(bytes);
}

/** Sim time of the shown cycle right now: it runs during sessions (by the Eastern clock) and stands still between. */
function liveSimTime() {
  const st = S.status, info = st.cycles.find((c) => c.cycle === S.cycle);
  if (info?.final || S.cycle !== st.cycle) return Infinity;
  let t = 0;
  st.sessionStarts.forEach((s, k) => {
    const now = Date.now();
    if (now >= s + 8 * HOUR) t = (k + 1) * 8 * HOUR;
    else if (now >= s) t = Math.max(t, k * 8 * HOUR + (now - s));
  });
  return t;
}

async function loadCycle(n, keepView = false) {
  S.cycle = n;
  S.world = await getJson(`data/cycle-${n}/world.json`);
  const events = [];
  S.battles = {};
  S.loadedBattles = new Set();
  for (let s = 1; s <= 4; s++) {
    try {
      const evs = await getJson(`data/cycle-${n}/events-s${s}.json`);
      for (const e of evs) events.push(e);
    } catch { break; }
  }
  // The next hour or two, published ahead and shown only as the clock reaches each event.
  S.edge = -1;
  S.panelCount = -1;
  try {
    const ahead = await getJson(`data/cycle-${n}/ahead.json`);
    S.edge = ahead.until;
    if (ahead.data) { const x = JSON.parse(unscramble(ahead.data)); events.push(...x.events); Object.assign(S.battles, x.battles); }
  } catch {}
  events.sort((a, b) => a[0] - b[0]);
  S.events = events.map((e) => ({ t: e[0], type: e[1], units: e[2], party: e[3], spot: e[4], text: e[5], weight: e[6], data: e[7] }));
  S.heroIndex = Object.fromEntries(S.world.heroes.map((h) => [h.id, h]));
  const wasLive = !keepView || S.T >= S.tMax;
  updateLiveEdge();
  if (wasLive) S.T = S.tMax;
  const slider = $("#time");
  slider.max = String(S.tMax);
  slider.value = String(S.T);
  const info = S.status.cycles.find((c) => c.cycle === n);
  const st = S.status;
  const phase = st.phase === "lull" || info?.final ? "Cycle over" : st.phase === "session" ? `Session ${st.session} of ${st.sessions} live` : `Paused after session ${st.session} of ${st.sessions}`;
  const result = info?.final && info.winner ? ` · ${info.winner === "cosmos" ? "Cosmos" : "Chaos"} won by ${info.ending}` : "";
  const next = st.phase === "session" ? " · updating live" : ` · ${st.phase === "lull" || info?.final ? "next cycle" : "next session"} ${fmtWhen(st.nextSessionAt)}`;
  $("#status").innerHTML = `Cycle ${n} · ${phase}${result}${next}${S.status.devSeed ? " · <span title='No secret seed configured'>dev seed</span>" : ""}`;
  if (!keepView) fitMap();
  render();
}

/** The newest moment that may be shown: the clock's sim time, but never past the events we have. */
function updateLiveEdge() {
  const last = S.events.length ? S.events[S.events.length - 1].t : 0;
  S.tMax = Math.max(0, Math.min(Math.max(last, S.edge ?? -1), liveSimTime()));
}

// Near-live: four times a second the view follows the clock (if the viewer is at the latest moment), so parties
// glide; every 5 minutes the published files are fetched again (the job runs every 30 minutes, two hours ahead).
setInterval(() => {
  if (!S.world || S.playing || document.hidden) return;
  const was = S.tMax, live = S.T >= was;
  updateLiveEdge();
  if (S.tMax === was) return;
  $("#time").max = String(S.tMax);
  if (live) { S.T = S.tMax; $("#time").value = String(S.T); followCamera(); render(); }
}, 250);
setInterval(async () => {
  try {
    S.status = await getJson("data/status.json");
    const shown = S.status.cycles.length ? S.status.cycles[S.status.cycles.length - 1].cycle : 0;
    if (shown && shown === S.cycle) await loadCycle(shown, true);
    else if (shown) await loadCycle(shown);
  } catch {}
}, 5 * 60_000);

// ---------- world state at time T ----------

function stateAt(T) {
  const w = S.world;
  const n = w.grid.w * w.grid.h;
  const owner = new Array(n).fill("");
  for (let i = 0; i < n; i++) { const r = w.regions[w.region[i]]; if (r.base) owner[i] = r.base; }
  const holders = {};
  for (const f of w.features) if (f.kind === "castle" && f.side) { holders[f.id] = f.side; owner[f.hex] = f.side; }
  let snap = null, prevSnap = null;
  const moves = [];
  for (const e of S.events) {
    if (e.t > T) break;
    if (e.type === "territory.flip") owner[+e.spot] = e.data.side;
    else if (e.type === "crystal.taken" || e.type === "castle.taken") { owner[+e.spot] = e.data.side; const f = w.features.find((x) => x.hex === +e.spot); if (f) holders[f.id] = e.data.side; }
    else if (e.type === "world.snapshot") { prevSnap = snap; snap = e; moves.length = 0; }
    else if (e.type === "party.move") moves.push(e);
  }
  const parties = new Map();
  const heroes = new Map();
  const squads = [];
  if (snap) {
    for (const [id, side, hex, members, goal, dungeon] of snap.data.parties) parties.set(id, { id, side, hex, members, goal, dungeon });
    for (const [id, side, hex, size] of snap.data.squads) squads.push({ id, side, hex, size });
    for (const [id, level, lives, hp, party, hex, out, down] of snap.data.heroes) heroes.set(id, { id, level, lives, hp, party, hex, out: !!out, down: !!down });
  }
  const lastMove = new Map();
  for (const m of moves) { const p = parties.get(m.party); if (p) p.hex = m.data.to; lastMove.set(m.party, m); for (const u of m.units) { const h = heroes.get(u); if (h) h.hex = m.data.to; } }
  // Flight-tracker gliding: a party slides from its last hex to its new one over the step's travel time, and a squad
  // from where the previous snapshot saw it to where the latest one does, over the 10 minutes between snapshots.
  for (const p of parties.values()) {
    const m = lastMove.get(p.id);
    const f = m ? Math.min(1, Math.max(0, (T - m.t) / ((m.data.mins || 3) * MIN))) : 1;
    p.xy = m ? lerpXY(hexCenter(m.data.from), hexCenter(m.data.to), f) : hexCenter(p.hex);
  }
  const before = new Map((prevSnap?.data.squads ?? []).map((q) => [q[0], q[2]]));
  for (const q of squads) {
    const from = before.get(q.id);
    const f = snap ? Math.min(1, Math.max(0, (T - snap.t) / (10 * MIN))) : 1;
    q.xy = from !== undefined && from !== q.hex ? lerpXY(hexCenter(from), hexCenter(q.hex), f) : hexCenter(q.hex);
  }
  return { owner, holders, parties, heroes, squads };
}

// ---------- map ----------

const canvas = $("#map");
const ctx = canvas.getContext("2d");

function lerpXY(a, b, f) {
  const e = f * f * (3 - 2 * f); // ease in and out
  return [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e];
}

function hexCenter(i) {
  const w = S.world.grid.w;
  const col = i % w, row = Math.floor(i / w);
  const s = S.size;
  return [s * Math.sqrt(3) * (col + 0.5 * (row & 1)), s * 1.5 * row];
}

function fitMap() {
  const r = canvas.getBoundingClientRect();
  canvas.width = r.width * devicePixelRatio;
  canvas.height = r.height * devicePixelRatio;
  const w = S.world.grid.w, h = S.world.grid.h;
  const mw = S.size * Math.sqrt(3) * (w + 0.5), mh = S.size * 1.5 * (h + 0.5);
  S.cam.z = Math.min(r.width / mw, (r.height - 70) / mh) * 0.98;
  S.cam.x = mw / 2; S.cam.y = mh / 2;
}

function toScreen(x, y) {
  const r = canvas.getBoundingClientRect();
  return [(x - S.cam.x) * S.cam.z + r.width / 2, (y - S.cam.y) * S.cam.z + (r.height - 50) / 2];
}

function hexPath(cx, cy, s) {
  ctx.beginPath();
  for (let k = 0; k < 6; k++) {
    const a = (Math.PI / 180) * (60 * k - 30);
    const x = cx + s * Math.cos(a), y = cy + s * Math.sin(a);
    k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.closePath();
}

function render() {
  if (!S.world) return;
  const w = S.world;
  const st = stateAt(S.T);
  S.lastState = st;
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const z = S.cam.z, s = S.size * z;
  const n = w.grid.w * w.grid.h;
  const terr = w.terrainKeys;
  for (let i = 0; i < n; i++) {
    const [x, y] = toScreen(...hexCenter(i));
    hexPath(x, y, s * 1.01);
    ctx.fillStyle = TERRAIN_COLOR[terr[parseInt(w.terrain[i], 36)]] || "#333";
    ctx.fill();
    if (st.owner[i]) { ctx.fillStyle = st.owner[i] === "cosmos" ? "rgba(90,169,255,.30)" : "rgba(224,85,107,.30)"; ctx.fill(); }
    if (w.road[i] === "1") { ctx.fillStyle = "rgba(230,210,160,.35)"; ctx.beginPath(); ctx.arc(x, y, s * 0.22, 0, 7); ctx.fill(); }
  }
  // Region borders
  ctx.strokeStyle = "rgba(10,10,14,.75)";
  ctx.lineWidth = Math.max(1, z * 1.6);
  for (let i = 0; i < n; i++) {
    const [x, y] = toScreen(...hexCenter(i));
    const col = i % w.grid.w, row = Math.floor(i / w.grid.w);
    const nb = row & 1 ? [[1, 0], [1, -1], [0, -1], [-1, 0], [0, 1], [1, 1]] : [[1, 0], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1]];
    const edgeIdx = [0, 5, 4, 3, 2, 1]; // neighbour direction -> hex edge (pointy-top)
    nb.forEach(([dc, dr], k) => {
      const c2 = col + dc, r2 = row + dr;
      if (c2 < 0 || r2 < 0 || c2 >= w.grid.w || r2 >= w.grid.h) return;
      const j = r2 * w.grid.w + c2;
      if (w.region[j] === w.region[i]) return;
      const e = edgeIdx[k];
      const a1 = (Math.PI / 180) * (60 * e - 30 + 60), a0 = (Math.PI / 180) * (60 * e - 30);
      ctx.beginPath(); ctx.moveTo(x + s * Math.cos(a0), y + s * Math.sin(a0)); ctx.lineTo(x + s * Math.cos(a1), y + s * Math.sin(a1)); ctx.stroke();
    });
  }
  // Region names
  if (z > 0.55) {
    ctx.font = `600 ${Math.max(10, 11 * z)}px system-ui`; ctx.textAlign = "center"; ctx.fillStyle = "rgba(255,255,255,.55)";
    w.regions.forEach((r) => { const [x, y] = toScreen(...hexCenter(r.center)); ctx.fillText(r.name, x, y - s * 1.2); });
  }
  // Features
  for (const f of w.features) {
    const [x, y] = toScreen(...hexCenter(f.hex));
    const holder = st.holders[f.id];
    ctx.fillStyle = holder ? COL[holder] : "#f2f2f2";
    ctx.strokeStyle = "#111"; ctx.lineWidth = 1;
    const r = s * 0.5;
    ctx.beginPath();
    if (f.kind === "crystal") { ctx.fillStyle = holder ? COL[holder] : "#9ccf3c"; ctx.moveTo(x, y - r * 1.3); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r * 1.3); ctx.lineTo(x - r, y); }
    else if (f.kind === "castle") ctx.rect(x - r * 0.8, y - r * 0.8, r * 1.6, r * 1.6);
    else if (f.kind === "town") { ctx.fillStyle = "#e8e2cf"; ctx.arc(x, y, r * 0.7, 0, 7); }
    else if (f.kind === "dungeon") { ctx.fillStyle = "#c9a66b"; ctx.moveTo(x, y - r); ctx.lineTo(x + r, y + r * 0.8); ctx.lineTo(x - r, y + r * 0.8); }
    else if (f.kind === "throne") { ctx.fillStyle = COL[f.side]; star(x, y, r * 1.2); }
    else if (f.kind === "gate") { ctx.fillStyle = COL[f.side]; ctx.rect(x - r * 0.5, y - r, r, r * 2); }
    else { ctx.fillStyle = "#777"; ctx.arc(x, y, r * 0.35, 0, 7); }
    ctx.fill(); ctx.stroke();
  }
  // Squads
  for (const q of st.squads) {
    const [x, y] = toScreen(...q.xy);
    ctx.fillStyle = COL[q.side]; ctx.globalAlpha = 0.8;
    ctx.beginPath(); ctx.moveTo(x - s * 0.3, y + s * 0.35); ctx.lineTo(x + s * 0.3, y + s * 0.35); ctx.lineTo(x, y - s * 0.15); ctx.fill();
    ctx.globalAlpha = 1;
  }
  // Parties (in dungeons they sit on the dungeon hex)
  const followParty = S.follow ? st.heroes.get(S.follow)?.party : S.followParty;
  for (const p of st.parties.values()) {
    const [x, y] = toScreen(...p.xy);
    const r = s * 0.62;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7);
    ctx.fillStyle = COL[p.side]; ctx.fill();
    ctx.lineWidth = p.id === followParty ? 3 : 1.5; ctx.strokeStyle = p.id === followParty ? "#ffe27a" : "#0b0d10"; ctx.stroke();
    ctx.fillStyle = "#0b0d10"; ctx.font = `700 ${Math.max(9, s * 0.62)}px system-ui`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(String(p.members.length), x, y + 1);
    // A member with a sprite stands on the party marker: walking while the party glides, idle otherwise.
    const spr = p.members.find(hasSprite);
    if (spr) {
      const moving = p.xy[0] !== hexCenter(p.hex)[0] || p.xy[1] !== hexCenter(p.hex)[1];
      drawSprite(ctx, spr, moving ? "walk" : "idle", x, y - r * 0.2, Math.max(1, z * 1.2), performance.now(), p.side === "chaos");
    }
    if (z > 0.9) { ctx.fillStyle = "#fff"; ctx.font = `600 ${Math.max(9, 10 * z)}px system-ui`; ctx.fillText(name(p.members[0]), x, y + r + 8 * z); }
    ctx.textBaseline = "alphabetic";
  }
  $("#clock").textContent = fmtT(S.T, true);
  scoreBar(st);
  // The side panel only changes when another event comes into view.
  const shown = countUpTo(S.T);
  if (shown !== S.panelCount && !(S.replaying > 0)) { S.panelCount = shown; renderPanel(); }
}

/** How many events are at or before T (events are sorted by time). */
function countUpTo(T) {
  let lo = 0, hi = S.events.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (S.events[mid].t <= T) lo = mid + 1; else hi = mid; }
  return lo;
}

function star(x, y, r) {
  for (let k = 0; k < 10; k++) {
    const a = (Math.PI / 5) * k - Math.PI / 2, rr = k % 2 ? r * 0.45 : r;
    k ? ctx.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a)) : ctx.moveTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
  }
  ctx.closePath();
}

function scoreBar(st) {
  let c = 0, x = 0;
  for (const o of st.owner) { if (o === "cosmos") c++; else if (o === "chaos") x++; }
  const cr = Object.values(st.holders).length;
  const crystals = S.world.features.filter((f) => f.kind === "crystal");
  const cc = crystals.filter((f) => st.holders[f.id] === "cosmos").length, xc = crystals.filter((f) => st.holders[f.id] === "chaos").length;
  void cr;
  $("#score").innerHTML = `<span class="c">Cosmos ${c} hexes · ${cc}◆</span><span class="x">Chaos ${x} hexes · ${xc}◆</span>`;
}

// ---------- side panel ----------

function name(id) { return S.heroIndex[id]?.name ?? id; }
function fmtT(t, long) {
  const sess = Math.min(4, Math.floor(t / (8 * HOUR)) + 1);
  const into = t - (sess - 1) * 8 * HOUR;
  const h = Math.floor(into / HOUR), m = Math.floor((into % HOUR) / MIN);
  return long ? `Session ${sess}, ${h}:${String(m).padStart(2, "0")}` : `S${sess} ${h}:${String(m).padStart(2, "0")}`;
}
/** Wall-clock time of a sim time in the shown cycle (session k starts at its Eastern 6 AM), in the viewer's time zone. */
function wallTime(t) {
  const st = S.status;
  if (!st?.sessionStarts) return "";
  const starts = S.cycle === st.cycle ? st.sessionStarts : st.sessionStarts.map((x) => x - (st.cycle - S.cycle) * 7 * 24 * HOUR);
  const sess = Math.min(4, Math.floor(t / (8 * HOUR)) + 1);
  const at = starts[sess - 1] + (t - (sess - 1) * 8 * HOUR);
  return new Date(at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]); }
function linkify(text, units) {
  let out = esc(text);
  const names = [...new Set(units)].map((u) => [u, S.heroIndex[u]?.name]).filter(([, n]) => n).sort((a, b) => b[1].length - a[1].length);
  for (const [id, n] of names) out = out.split(esc(n)).join(`<a data-hero="${id}">${esc(n)}</a>`);
  return out;
}
function evRow(e) {
  const battle = e.type === "battle.end" && e.data?.battle ? ` <span class="more" data-battle="${e.data.battle}" data-t="${e.t}">details</span>` : "";
  return `<div class="ev w${e.weight} ${e.type === "banter.line" ? "banter" : ""}"><span class="t">${fmtT(e.t)}</span><span class="x">${linkify(e.text, e.units)}${battle}</span></div>`;
}

// ---------- event tracker: every line of dialogue and every action a character takes, newest first ----------

const TRACK_KINDS = {
  all: (e) => true,
  dialogue: (e) => e.type === "banter.line",
  battles: (e) => e.type === "battle.end" || e.type === "battle.highlight" || e.type === "battle.fronts" || e.type === "unit.ko" || e.type === "unit.fully_defeated",
  actions: (e) => e.type !== "banter.line" && !e.type.startsWith("battle."),
};
const TRACK_SKIP = new Set(["party.move", "territory.flip", "world.snapshot", "grunt.spawn"]);

function trackerRow(e) {
  const battle = e.type === "battle.end" && e.data?.battle ? ` <span class="more" data-battle="${e.data.battle}" data-t="${e.t}">details</span>` : "";
  const kind = e.type === "banter.line" ? "banter" : e.type.split(".")[0];
  return `<div class="ev trk w${e.weight} ${e.type === "banter.line" ? "banter" : ""}"><span class="t" title="${esc(fmtT(e.t, true))}">${esc(wallTime(e.t))}<br><small>${fmtT(e.t)}</small></span><span class="x"><i class="k k-${kind}"></i>${linkify(e.text, e.units)}${battle}</span></div>`;
}

function renderTracker(evs) {
  const f = S.trk;
  const heroes = [...S.world.heroes].sort((a, b) => a.name.localeCompare(b.name));
  const rows = evs.filter((e) => !TRACK_SKIP.has(e.type) && e.units.length && TRACK_KINDS[f.kind](e) && (!f.who || e.units.includes(f.who))).slice(-400).reverse();
  const chip = (k, l) => `<button class="chip${f.kind === k ? " on" : ""}" data-trk-kind="${k}">${l}</button>`;
  return `<div class="trk-bar">${chip("all", "All")}${chip("dialogue", "Dialogue")}${chip("battles", "Battles")}${chip("actions", "Actions")}
      <select id="trkWho"><option value="">Everyone</option>${heroes.map((h) => `<option value="${h.id}"${f.who === h.id ? " selected" : ""}>${esc(h.name)} (${h.side === "cosmos" ? "Cosmos" : "Chaos"})</option>`).join("")}</select></div>` +
    (rows.length ? rows.map(trackerRow).join("") : `<div class="empty">Nothing yet. Events appear here as each hour is revealed.</div>`);
}

function renderPanel() {
  const p = $("#panel");
  const evs = S.events.filter((e) => e.t <= S.T && e.weight > 0);
  if (S.tab === "tracker") {
    p.innerHTML = renderTracker(evs);
  } else if (S.tab === "feed") {
    const feed = evs.filter((e) => e.weight >= 4 || (e.type === "banter.line" && e.data?.trigger === "rival")).slice(-250).reverse();
    p.innerHTML = feed.length ? feed.map(evRow).join("") : `<div class="empty">Nothing has happened yet.</div>`;
  } else if (S.tab === "heroes") {
    const st = S.lastState;
    const block = (side) => {
      const hs = S.world.heroes.filter((h) => h.side === side).map((h) => ({ h, s: st.heroes.get(h.id) })).sort((a, b) => (b.s?.level ?? 0) - (a.s?.level ?? 0));
      return `<div class="side-h">${side === "cosmos" ? "Cosmos" : "Chaos"} (${hs.length})</div>` + hs.map(({ h, s }) => `
        <div class="hero ${side} ${s?.out ? "out" : ""}" data-hero="${h.id}">
          <div><div class="n">${esc(h.name)}</div><div class="s">${esc(h.realm)} · ${esc(h.role)}${h.variant ? " · variant" : ""}${s?.out ? " · fully defeated" : s?.down ? " · knocked out" : ""}</div></div>
          <div class="lv">Lv ${s?.level ?? 50}<div class="s">${"♥".repeat(Math.max(0, s?.lives ?? 3))} ${s ? s.hp + "%" : ""}</div></div>
        </div>`).join("");
    };
    p.innerHTML = block("cosmos") + block("chaos");
  } else if (S.tab === "records") {
    p.innerHTML = renderRecords();
  } else {
    if (S.follow) {
      const h = S.heroIndex[S.follow];
      const s = S.lastState.heroes.get(S.follow);
      const log = evs.filter((e) => e.units.includes(S.follow) && e.type !== "party.move" && e.type !== "territory.flip").reverse().slice(0, 300);
      const stat = (k, v) => `<div><b>${v}</b><span>${k}</span></div>`;
      const count = (type) => evs.filter((e) => e.type === type && e.units.includes(S.follow)).length;
      const party = s?.party ? S.lastState.parties.get(s.party) : null;
      p.innerHTML = `<div class="card"><h2 style="color:${COL[h.side]}">${esc(h.name)}</h2>
        <div class="meta">${esc(h.game)} · ${esc(h.role)} · ${esc(h.element)} · ${esc(h.archetype)}${h.variant ? ` · variant of ${esc(h.base)}` : ""}</div>
        <div class="meta">${party ? `In ${esc(name(party.members[0]))}'s party: ${party.members.map((m) => `<a class="link" data-hero="${m}">${esc(name(m))}</a>`).join(", ")}${party.goal ? ` · ${esc(party.goal)}` : ""}${party.dungeon ? ` · inside ${esc(party.dungeon)}` : ""}` : s?.out ? "Fully defeated" : s?.down ? "Knocked out, returning to base" : "No party"}</div>
        <div class="stats">${stat("Level", s?.level ?? 50)}${stat("Lives", s?.lives ?? 3)}${stat("HP", (s?.hp ?? 100) + "%")}${stat("Battles", count("battle.end"))}</div>
        <div class="meta" style="margin-top:6px">${esc(S.world.placeName[s?.hex] ?? "")}</div></div>` +
        (log.length ? log.map(evRow).join("") : `<div class="empty">No events yet.</div>`);
    } else if (S.followParty) {
      const log = evs.filter((e) => e.party === S.followParty && e.type !== "party.move").reverse().slice(0, 300);
      p.innerHTML = `<div class="card"><h2>${esc(name(S.lastState.parties.get(S.followParty)?.members[0]))}'s party</h2></div>` + log.map(evRow).join("");
    } else p.innerHTML = `<div class="empty">Click a hero in the Heroes tab or a party on the map to follow them.</div>`;
  }
}

/** The coming cycle's draft, announced on Sunday. */
function renderDraft() {
  const D = S.draftNext;
  if (!D) return "";
  const side = (sd) => `<div class="side-h">${sd === "cosmos" ? "Cosmos" : "Chaos"} (${D.heroes.filter((h) => h.side === sd).length})</div>` +
    D.heroes.filter((h) => h.side === sd).map((h) => `<div class="hero ${sd}"><div><div class="n">${esc(h.name)}</div><div class="s">${esc(h.game)}${h.variant ? ` · variant of ${esc(h.base)}` : ""}</div></div></div>`).join("");
  return `<div class="card"><h2>Cycle ${D.cycle} draft</h2><div class="meta">Announced ${fmtWhen(D.revealedAt)} · the war starts ${fmtWhen(D.startsAt)}</div></div>` + side("cosmos") + side("chaos");
}

function renderRecords() {
  const R = S.records;
  if (!R || !R.cycles.length) return renderDraft() + `<div class="empty">Records start once the first cycle is over.</div>`;
  const pct = (a, b) => (b ? Math.round((100 * a) / b) + "%" : "-");
  const sorts = { wins: "Cycle wins", heroKos: "Hero KOs", fullDefeatsDealt: "Full defeats dealt", dungeons: "Dungeons", relics: "Relics", bestLevel: "Best level", timesFullyDefeated: "Times fully defeated" };
  const key = S.recSort in sorts ? S.recSort : "wins";
  const heroes = Object.entries(R.heroes).sort((a, b) => b[1][key] - a[1][key] || b[1].cycles - a[1].cycles).slice(0, 40);
  const nm = (id) => R.heroes[id]?.name ?? S.heroIndex[id]?.name ?? id;
  const pairs = Object.entries(R.pairs);
  const top = (k) => pairs.filter(([, p]) => p[k] > 0).sort((a, b) => b[1][k] - a[1][k]).slice(0, 10)
    .map(([ids, p]) => { const [a, b] = ids.split("+"); return `<div class="rec-row"><span>${esc(nm(a))} &amp; ${esc(nm(b))}</span><b>${p[k]}</b></div>`; }).join("");
  const last = R.cycles.slice(-8).reverse().map((c) => `<div class="rec-row"><span>Cycle ${c.cycle}</span><b style="color:${COL[c.winner] ?? "inherit"}">${c.winner ? (c.winner === "cosmos" ? "Cosmos" : "Chaos") : "Draw"} · ${esc(c.ending)}</b></div>`).join("");
  return renderDraft() + `<div class="card"><h2>The war so far</h2>
      <div class="stats"><div><b style="color:${COL.cosmos}">${R.sides.cosmos.wins}</b><span>Cosmos wins</span></div><div><b style="color:${COL.chaos}">${R.sides.chaos.wins}</b><span>Chaos wins</span></div><div><b>${R.sides.draws}</b><span>Draws</span></div><div><b>${R.cycles.length}</b><span>Cycles</span></div></div>
      ${last}</div>
    <div class="card"><h2>Heroes</h2>
      <div class="meta">Sort by: ${Object.entries(sorts).map(([k, l]) => `<a class="link rec-sort${k === key ? " on" : ""}" data-sort="${k}">${l}</a>`).join(" · ")}</div>
      ${heroes.map(([id, h]) => `<div class="rec-row" data-hero="${id}"><span>${esc(h.name)} <small>${h.cycles} cycle${h.cycles === 1 ? "" : "s"}, ${h.sides.cosmos} Cosmos / ${h.sides.chaos} Chaos, wins ${pct(h.wins, h.cycles)}</small></span><b>${h[key].toLocaleString()}</b></div>`).join("")}</div>
    <div class="card"><h2>Inseparable</h2><div class="meta">Cycles spent in the same party</div>${top("together") || `<div class="empty">None yet.</div>`}</div>
    <div class="card"><h2>Rivalries</h2><div class="meta">Battles fought on opposite sides</div>${top("clashes") || `<div class="empty">None yet.</div>`}</div>`;
}

async function showBattle(el) {
  const id = el.dataset.battle, t = +el.dataset.t;
  const sess = Math.min(4, Math.floor(t / (8 * HOUR)) + 1);
  if (!S.loadedBattles.has(sess)) {
    try { Object.assign(S.battles, await getJson(`data/cycle-${S.cycle}/battles-s${sess}.json`)); } catch {}
    S.loadedBattles.add(sess);
  }
  const b = S.battles[id];
  const row = el.closest(".ev");
  const old = row.querySelector(".blog");
  if (old) { old.remove(); return; }
  if (!b) return;
  const f = b.fighters;
  const cls = (i) => (f[i][2].startsWith("m:") ? "cm" : (S.heroIndex[f[i][2]]?.side ?? (f[i][0].startsWith("Cosmos") ? "cosmos" : "chaos")) === "cosmos" ? "cs" : "cx");
  const lines = b.log.map(([tt, a, act, ts, amts, flag]) => {
    const amt = amts.map((x) => (x < 0 ? `+${-x} HP` : x.toLocaleString())).join(", ");
    return `<div>${(tt / 1000).toFixed(1)}s <span class="${cls(a)}">${esc(f[a][0])}</span> → ${ts.map((i) => `<span class="${cls(i)}">${esc(f[i][0])}</span>`).join(", ")}: ${esc(act)}${amt ? ` ${amt}` : ""}${flag ? ` (${esc(flag)})` : ""}</div>`;
  });
  const div = document.createElement("div");
  div.className = "blog";
  div.innerHTML = `<canvas class="arena" width="420" height="250"></canvas><div class="arena-bar"><button class="chip" data-replay="1">Replay</button> <small>Sprites where we have them; tokens for everyone else.</small></div>` + (lines.join("") || "<div>No actions.</div>");
  row.appendChild(div);
  playBattle(div.querySelector(".arena"), b);
}

/**
 * A small FFRK-style replay of a battle from its action log: team 0 on the left facing right, team 1 on the right.
 * The actor steps forward and plays attack or cast frames, its targets flinch, damage numbers float, and the losing
 * side ends knocked out. Characters without a sprite sheet are drawn as coloured tokens.
 */
function playBattle(cv, b) {
  const c = cv.getContext("2d");
  const W = cv.width, H = cv.height;
  const f = b.fighters;
  const pos = f.map(([, team], i) => {
    const same = f.filter((x) => x[1] === team), k = same.indexOf(f[i]), n = same.length;
    // FFRK-style diagonal ranks, up to 5 deep; a sixth or later fighter starts a second rank further back.
    const col = Math.floor(k / 5), rowN = Math.min(5, n - col * 5);
    const y = 50 + (k % 5) * ((H - 70) / Math.max(rowN - 1, 1)) * (rowN > 1 ? 1 : 0) + (rowN === 1 ? (H - 70) / 2 : 0);
    const x = team === 0 ? 120 + (k % 5) * 10 - col * 50 : W - 120 - (k % 5) * 10 + col * 50;
    return [x, y];
  });
  const sideOf = (i) => (f[i][2].startsWith("m:") ? "monster" : S.heroIndex[f[i][2]]?.side ?? (f[i][0].startsWith("Cosmos") ? "cosmos" : "chaos"));
  const color = (i) => (sideOf(i) === "monster" ? "#d9b44a" : COL[sideOf(i)]);
  const speed = 4; // replay at 4x battle time
  const end = (b.log.at(-1)?.[0] ?? 0) + 1500;
  const t0 = performance.now();
  S.replaying = (S.replaying ?? 0) + 1;
  cv.closest(".blog").querySelector("[data-replay]").onclick = () => { S.replaying--; playBattle(cv, b); };
  const isCast = (name, amts) => amts.some((x) => x < 0) || /(ra|ga|ja|aga|Cure|Fire|Blizz|Thund|Holy|Flare|Bio|Drain|Osmose|Meteor|Ultima|Summon|Prayer|Esuna|Protect|Shell|Haste|Raise)/i.test(name);
  function frame(now) {
    if (!cv.isConnected) { S.replaying--; return; }
    const tt = (now - t0) * speed;
    c.clearRect(0, 0, W, H);
    c.fillStyle = "#1b2030"; c.fillRect(0, 0, W, H);
    c.fillStyle = "#232a3d"; c.fillRect(0, H * 0.55, W, H * 0.45);
    // Current action: the latest log entry at or before tt, for 700 ms of battle time.
    let cur = null;
    for (const e of b.log) { if (e[0] <= tt) cur = e; else break; }
    const active = cur && tt - cur[0] < 700 * speed / 2 ? cur : null;
    const over = tt >= end - 1200;
    f.forEach((fi, i) => {
      let [x, y] = pos[i];
      const acting = active && active[1] === i, hit = active && active[3].includes(i) && active[4][active[3].indexOf(i)] > 0;
      const lost = over && b.winner !== null && fi[1] !== b.winner;
      const won = over && b.winner !== null && fi[1] === b.winner;
      if (acting) x += fi[1] === 0 ? 18 : -18;
      if (hit) x += (fi[1] === 0 ? -1 : 1) * 3 * Math.sin(now / 30);
      const anim = lost ? "ko" : acting ? (isCast(active[2], active[4]) ? "cast" : "attack") : hit ? "hurt" : won ? "victory" : "idle";
      if (!drawSprite(c, fi[2], anim, x, y + 8, 2, now, fi[1] === 1)) {
        c.globalAlpha = lost ? 0.35 : 1;
        c.fillStyle = color(i);
        c.beginPath(); c.arc(x, y - 6, 10, 0, 7); c.fill();
        c.fillStyle = "#0b0d10"; c.font = "700 11px system-ui"; c.textAlign = "center"; c.textBaseline = "middle";
        c.fillText(fi[0].replace(/^(Cosmos|Chaos) /, "").slice(0, 2), x, y - 5);
        c.globalAlpha = 1;
      }
      c.fillStyle = "#cfd6e6"; c.font = "9px system-ui"; c.textAlign = fi[1] === 0 ? "right" : "left"; c.textBaseline = "alphabetic";
      c.fillText(fi[0].replace(/^(Cosmos|Chaos) /, "").slice(0, 14), pos[i][0] + (fi[1] === 0 ? -16 : 16), pos[i][1] + 4);
      c.textAlign = "center";
      if (active && active[3].includes(i)) {
        const amt = active[4][active[3].indexOf(i)];
        if (amt) {
          const rise = (tt - active[0]) / 40;
          c.fillStyle = amt < 0 ? "#7be07b" : "#fff"; c.font = "700 13px system-ui";
          c.fillText(amt < 0 ? `+${-amt}` : String(amt), pos[i][0], pos[i][1] - 34 - rise);
        }
      }
    });
    if (active) { c.fillStyle = "rgba(0,0,0,.55)"; c.fillRect(W / 2 - 110, 6, 220, 20); c.fillStyle = "#fff"; c.font = "600 12px system-ui"; c.textAlign = "center"; c.fillText(active[2], W / 2, 20); }
    if (tt < end) requestAnimationFrame(frame);
    else S.replaying--;
  }
  requestAnimationFrame(frame);
}

// ---------- interaction ----------

$("#panel").addEventListener("click", (ev) => {
  const t = ev.target;
  if (t.dataset.battle) { showBattle(t); return; }
  if (t.dataset.sort) { S.recSort = t.dataset.sort; renderPanel(); return; }
  if (t.dataset.trkKind) { S.trk.kind = t.dataset.trkKind; renderPanel(); return; }
  const hero = t.closest("[data-hero]");
  // Records list heroes from past cycles too; only this cycle's heroes can be followed on the map.
  if (hero && S.heroIndex[hero.dataset.hero]) followHero(hero.dataset.hero);
});

$("#panel").addEventListener("change", (ev) => {
  if (ev.target.id === "trkWho") { S.trk.who = ev.target.value; renderPanel(); }
});

function followHero(id) {
  S.follow = id; S.followParty = null;
  setTab("follow");
  const s = S.lastState?.heroes.get(id);
  if (s) { const [x, y] = hexCenter(s.hex); S.cam.x = x; S.cam.y = y; S.cam.z = Math.max(S.cam.z, 1.6); }
  render();
}

function setTab(tab) {
  S.tab = tab;
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  renderPanel();
}
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));

$("#time").addEventListener("input", (e) => { S.T = +e.target.value; followCamera(); render(); });
$("#live").addEventListener("click", () => { S.T = S.tMax; $("#time").value = String(S.T); render(); });
$("#play").addEventListener("click", () => {
  S.playing = !S.playing;
  $("#play").textContent = S.playing ? "❚❚" : "▶";
  if (S.playing && S.T >= S.tMax) S.T = 0;
  const tick = () => {
    if (!S.playing) return;
    S.T = Math.min(S.tMax, S.T + 2 * MIN);
    $("#time").value = String(S.T);
    followCamera();
    render();
    if (S.T >= S.tMax) { S.playing = false; $("#play").textContent = "▶"; return; }
    setTimeout(tick, 60);
  };
  tick();
});
function followCamera() {
  if (!S.follow || !S.world) return;
  const st = stateAt(S.T), s = st.heroes.get(S.follow);
  if (s) { const [x, y] = st.parties.get(s.party)?.xy ?? hexCenter(s.hex); S.cam.x = x; S.cam.y = y; }
}

let drag = null;
canvas.addEventListener("mousedown", (e) => { drag = { x: e.clientX, y: e.clientY, cx: S.cam.x, cy: S.cam.y, moved: false }; });
window.addEventListener("mouseup", (e) => {
  if (drag && !drag.moved) clickMap(e);
  drag = null;
});
window.addEventListener("mousemove", (e) => {
  if (drag) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    S.cam.x = drag.cx - dx / S.cam.z; S.cam.y = drag.cy - dy / S.cam.z;
    render();
  } else hover(e);
});
canvas.addEventListener("wheel", (e) => { e.preventDefault(); S.cam.z = Math.min(5, Math.max(0.3, S.cam.z * (e.deltaY < 0 ? 1.15 : 0.87))); render(); }, { passive: false });
$("#zoomIn").addEventListener("click", () => { S.cam.z = Math.min(5, S.cam.z * 1.3); render(); });
$("#zoomOut").addEventListener("click", () => { S.cam.z = Math.max(0.3, S.cam.z / 1.3); render(); });
$("#recenter").addEventListener("click", () => { fitMap(); render(); });
window.addEventListener("resize", () => { if (S.world) { const z = S.cam.z, x = S.cam.x, y = S.cam.y; fitMap(); S.cam.z = z; S.cam.x = x; S.cam.y = y; render(); } });

function hexAt(e) {
  const r = canvas.getBoundingClientRect();
  const x = (e.clientX - r.left - r.width / 2) / S.cam.z + S.cam.x;
  const y = (e.clientY - r.top - (r.height - 50) / 2) / S.cam.z + S.cam.y;
  let best = -1, bd = Infinity;
  const n = S.world.grid.w * S.world.grid.h;
  for (let i = 0; i < n; i++) { const [hx, hy] = hexCenter(i); const d = (hx - x) ** 2 + (hy - y) ** 2; if (d < bd) { bd = d; best = i; } }
  return bd < (S.size * 1.1) ** 2 ? best : -1;
}
function clickMap(e) {
  if (!S.world || e.target !== canvas) return;
  const i = hexAt(e);
  if (i < 0) return;
  const p = [...S.lastState.parties.values()].find((x) => x.hex === i);
  if (p) { S.follow = null; S.followParty = p.id; setTab("follow"); render(); }
}
function hover(e) {
  const box = $("#hover");
  if (!S.world || e.target !== canvas) { box.style.display = "none"; return; }
  const i = hexAt(e);
  if (i < 0) { box.style.display = "none"; return; }
  const st = S.lastState;
  const reg = S.world.regions[S.world.region[i]];
  const f = S.world.features.find((x) => x.hex === i);
  const ps = [...st.parties.values()].filter((p) => p.hex === i);
  const sq = st.squads.filter((q) => q.hex === i);
  box.innerHTML = `<b>${esc(S.world.placeName[i])}</b><br>${esc(reg.name)} (${esc(reg.label)})${f ? `<br>${esc(f.kind)}` : ""}${st.owner[i] ? `<br>Held by ${st.owner[i] === "cosmos" ? "Cosmos" : "Chaos"}` : ""}` +
    ps.map((p) => `<br><span style="color:${COL[p.side]}">${p.members.map(name).map(esc).join(", ")}</span>${p.goal ? ` · ${esc(p.goal)}` : ""}`).join("") +
    sq.map((q) => `<br><span style="color:${COL[q.side]}">${q.side === "cosmos" ? "Cosmos" : "Chaos"} grunts (${q.size})</span>`).join("");
  const r = canvas.getBoundingClientRect();
  box.style.left = `${e.clientX - r.left + 14}px`; box.style.top = `${e.clientY - r.top + 14}px`; box.style.display = "block";
}

boot();
