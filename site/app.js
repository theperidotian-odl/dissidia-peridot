// Dissidia Peridot spectator. Reads only the published files in data/: status.json, cycle-N/world.json,
// cycle-N/events-sK.json, cycle-N/battles-sK.json and records.json (career records from finished cycles). Nothing here can see an event before the hourly job publishes it.
"use strict";

const $ = (s) => document.querySelector(s);
const HOUR = 3600000, MIN = 60000;
// Colour-blind-safe side colours (blue vs vermilion, after Okabe-Ito); Chaos territory is also hatched on the map.
const COL = { cosmos: "#8fd6ff", chaos: "#ffa66b" }; // text colours on the blue FF1-style windows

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
  k *= sh.layout.scale ?? 1; // big boss figures are scaled down to roughly hero size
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
  // Memoised: the map redraws many times a second (animation loop), and the state only depends on T and the events.
  if (S._st && S._stT === T && S._stEv === S.events) return S._st;
  const w = S.world;
  const n = w.grid.w * w.grid.h;
  const owner = new Array(n).fill("");
  for (let i = 0; i < n; i++) { const r = w.regions[w.region[i]]; if (r.base) owner[i] = r.base; }
  const holders = {};
  for (const f of w.features) if (f.kind === "castle" && f.side) { holders[f.id] = f.side; owner[f.hex] = f.side; }
  let snap = null, prevSnap = null;
  const moves = [];
  const goals = new Map(); // party -> hex it is heading for (party.goal)
  const sits = new Map(); // throne hex -> { hero, t } while someone sits on an enemy throne
  let fallen = null;
  for (const e of S.events) {
    if (e.t > T) break;
    if (e.type === "territory.flip") owner[+e.spot] = e.data.side;
    else if (e.type === "crystal.taken" || e.type === "castle.taken") { owner[+e.spot] = e.data.side; const f = w.features.find((x) => x.hex === +e.spot); if (f) holders[f.id] = e.data.side; }
    else if (e.type === "world.snapshot") { prevSnap = snap; snap = e; moves.length = 0; }
    else if (e.type === "party.move") moves.push(e);
    else if (e.type === "party.goal" && e.data?.hex !== undefined) goals.set(e.party, e.data.hex);
    else if (e.type === "party.disband") goals.delete(e.party);
    else if (e.type === "throne.sit_start") sits.set(+e.spot, { hero: e.units[0], t: e.t });
    else if (e.type === "throne.sit_broken") sits.delete(+e.spot);
    else if (e.type === "side.fallen") { fallen = e.data?.side ?? null; if (e.data?.how === "throne") sits.get(+e.spot) && (sits.get(+e.spot).done = true); }
  }
  const parties = new Map();
  const heroes = new Map();
  const squads = [];
  if (snap) {
    for (const [id, side, hex, members, goal, dungeon] of snap.data.parties) parties.set(id, { id, side, hex, members, goal, dungeon });
    for (const [id, side, hex, size, lead] of snap.data.squads) squads.push({ id, side, hex, size, lead });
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
    p.moving = !!m && f < 1;
    p.dir = m ? Math.sign(hexCenter(m.data.to)[0] - hexCenter(m.data.from)[0]) : 0;
  }
  const before = new Map((prevSnap?.data.squads ?? []).map((q) => [q[0], q[2]]));
  for (const q of squads) {
    const from = before.get(q.id);
    const f = snap ? Math.min(1, Math.max(0, (T - snap.t) / (10 * MIN))) : 1;
    q.xy = from !== undefined && from !== q.hex ? lerpXY(hexCenter(from), hexCenter(q.hex), f) : hexCenter(q.hex);
  }
  S._st = { owner, holders, parties, heroes, squads, goals, sits, fallen };
  S._stT = T; S._stEv = S.events;
  return S._st;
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

// render() and the map drawing live in map.js.

/** How many events are at or before T (events are sorted by time). */
function countUpTo(T) {
  let lo = 0, hi = S.events.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (S.events[mid].t <= T) lo = mid + 1; else hi = mid; }
  return lo;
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
  if (!st?.sessionStarts?.length) return "";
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

/** Sky tint per terrain for battle backdrops. */
const SKY = { plains: ["#6f9ad0", "#b9d3e8"], forest: ["#3f6a52", "#8fb59a"], mountain: ["#7d8fa8", "#c9cfd6"], snow: ["#9fb3c9", "#e8eef3"],
  water: ["#4f86b8", "#a9cce0"], desert: ["#d49a5a", "#f1d49a"], swamp: ["#4a5a46", "#8c9a7a"], urban: ["#6f7f9a", "#c4c9d2"],
  cave: ["#120e0c", "#2c221c"], volcanic: ["#3a120a", "#a5401e"], void: ["#05040c", "#1d1430"], base: ["#3a3050", "#7c6f8f"] };
/** Which backdrop a battle uses: its kind first (dungeon, boss, crystal), then a castle, throne or town on its hex, then the hex's terrain. */
function backdropKey(b) {
  if (b.kind === "dungeon") return "dungeon";
  if (b.kind === "boss" || b.kind === "crystal") return b.kind;
  const hex = +b.spot, feat = S.world?.features?.find((f) => f.hex === hex);
  if (feat?.kind === "castle") return "castle";
  if (feat?.kind === "throne") return "base";
  if (feat?.kind === "town") return "urban";
  return S.world?.terrainKeys?.[parseInt(S.world.terrain?.[hex] ?? "", 36)] ?? "plains";
}
// Battle backgrounds from FF4, FF5 and FF6 (site/backdrops/, credits.html). Each key has a pool; a battle picks one by its id,
// so a replay always shows the same picture.
const BACKDROP_POOL = {
  plains: ["ff6-plains", "ff4-grass", "ff5-grass-lake", "ff5-grass-hills", "ff5-grass-night"],
  forest: ["ff6-forest", "ff4-forest", "ff5-forest-clearing", "ff5-forest-glade", "ff5-forest-dark"],
  swamp: ["ff6-swamp", "ff4-flesh-green", "ff5-roots", "ff5-forest-dead"],
  desert: ["ff6-desert", "ff4-desert", "ff5-desert", "ff5-desert-pits"], mountain: ["ff6-mountain", "ff4-mountain"],
  snow: ["ff6-snow", "ff4-ice-cave"], water: ["ff6-water", "ff4-beach", "ff4-night-sea", "ff4-underground-lake", "ff5-lake", "ff5-ship-deck"],
  urban: ["ff6-urban", "ff5-library", "ff5-castle-terrace"],
  cave: ["ff6-cave", "ff4-cave-brown", "ff4-cave-rose", "ff4-cave-teal", "ff5-cave-blue"],
  volcanic: ["ff6-volcanic", "ff4-lava", "ff4-red-sky"], void: ["ff6-void", "ff4-moon", "ff4-flesh-red", "ff5-rift"],
  base: ["ff6-base", "ff4-tech-blue", "ff4-airship", "ff5-temple-gold"],
  castle: ["ff6-castle", "ff4-tower", "ff5-castle-hall", "ff5-castle-hall-dim", "ff5-castle-rampart", "ff5-castle-wall"],
  crystal: ["ff6-crystal", "ff4-crystal-floor", "ff5-shrine-blue"],
  dungeon: ["ff6-dungeon", "ff4-cave-moonlit", "ff4-cave-teal", "ff4-tech-pink", "ff4-tower", "ff5-temple", "ff5-ruins",
    "ff5-ship-hold", "ff5-ghost-ship", "ff5-library-dim", "ff5-cave-blue"],
  boss: ["ff6-boss", "ff4-flesh-red", "ff4-cave-rose", "ff4-tech-pink", "ff5-temple-torch", "ff5-rift"],
};
function backdropFile(key, b) {
  const pool = BACKDROP_POOL[key] ?? BACKDROP_POOL.plains;
  let h = 0;
  for (const ch of String(b.id ?? b.spot ?? "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return pool[h % pool.length];
}
const BACKDROPS = {};
function backdropImage(file) {
  if (!(file in BACKDROPS)) { const im = new Image(); im.src = `backdrops/${file}.jpg`; BACKDROPS[file] = im; }
  const im = BACKDROPS[file];
  return im.complete && im.naturalWidth ? im : null;
}
/** Paints the backdrop: an FF4, FF5 or FF6 background when it has loaded, else a sky gradient over a tiled floor (tools/tiles.py). */
function drawBackdrop(c, b, W, H, cache) {
  const key = cache.key ??= backdropKey(b);
  const im = backdropImage(cache.file ??= backdropFile(key, b));
  if (im) {
    const k = Math.max(W / im.naturalWidth, H / im.naturalHeight), w = im.naturalWidth * k, h = im.naturalHeight * k;
    c.drawImage(im, (W - w) / 2, H - h, w, h); // anchored to the bottom so the floor stays in view
    c.fillStyle = "rgba(0,0,0,.12)"; c.fillRect(0, 0, W, H);
    return;
  }
  cache.tiles ??= tileBackdrop(key === "dungeon" || key === "boss" || key === "crystal" ? "cave" : key === "castle" ? "base" : key, W, H);
  if (cache.tiles) c.drawImage(cache.tiles, 0, 0);
  else { c.fillStyle = "#1b2030"; c.fillRect(0, 0, W, H); c.fillStyle = "#232a3d"; c.fillRect(0, H * 0.55, W, H * 0.45); }
}
function tileBackdrop(kind, W, H) {
  if (typeof tilePattern !== "function" || !TILES.raw) return null;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const c = cv.getContext("2d"), hz = Math.round(H * 0.42);
  const [top, low] = SKY[kind] ?? SKY.plains;
  const g = c.createLinearGradient(0, 0, 0, hz); g.addColorStop(0, top); g.addColorStop(1, low);
  c.fillStyle = g; c.fillRect(0, 0, W, hz);
  const p = tilePattern(c, kind, true);
  if (p) { p.setTransform(new DOMMatrix([2, 0, 0, 2, 0, hz])); c.fillStyle = p; c.fillRect(0, hz, W, H - hz); }
  const d = c.createLinearGradient(0, hz, 0, H); d.addColorStop(0, "rgba(0,0,0,.05)"); d.addColorStop(1, "rgba(0,0,0,.45)");
  c.fillStyle = d; c.fillRect(0, hz, W, H - hz);
  c.fillStyle = "rgba(0,0,0,.25)"; c.fillRect(0, hz, W, 2);
  return cv;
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
  const bgCache = {};
  function frame(now) {
    if (!cv.isConnected) { S.replaying--; return; }
    const tt = (now - t0) * speed;
    c.clearRect(0, 0, W, H);
    drawBackdrop(c, b, W, H, bgCache);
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
      // Bosses have one frame for every pose, so a defeated one fades out instead of falling over.
      if (lost && fi[3]?.startsWith("enemy-")) c.globalAlpha = 0.3;
      // FFRK heroes and grunts face left and monsters face right, so each is flipped to face the other team.
      const flip = fi[3]?.startsWith("enemy-") ? fi[1] === 1 : fi[1] === 0;
      const drawn = drawSprite(c, fi[3] ?? fi[2], anim, x, y + 8, 2, now, flip);
      c.globalAlpha = 1;
      if (!drawn) {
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
  openCard(id);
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
  // Party markers first (hit-tested on screen, so stacked parties can each be picked), then the hex under the cursor.
  const r = canvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
  const hit = (S.markers ?? []).filter((m) => (m.x - mx) ** 2 + (m.y - my) ** 2 <= (m.r + 4) ** 2).sort((a, b) => b.order - a.order)[0];
  let p = hit ? S.lastState.parties.get(hit.id) : null;
  if (!p) { const i = hexAt(e); if (i >= 0) p = [...S.lastState.parties.values()].find((x) => x.hex === i); }
  if (p) { S.follow = null; S.followParty = p.id; setTab("follow"); openCard(p.members[0]); render(); }
  else closeCard();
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
