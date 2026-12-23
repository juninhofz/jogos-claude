'use strict';
/**
 * STRIKE ZONE — servidor do jogo de tiro em primeira pessoa (estilo CS).
 * O servidor decide tudo: movimento (com o mesmo código do navegador), tiros,
 * dano, dinheiro, rodadas, bomba e os robôs.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const SZ = require('./shared');
const { DT, BOXES, SITES, SPAWNS, WEAPONS, WEAPON_IDS, ARMOR_PRICE, NADES, SMOKE_R, SMOKE_T } = SZ;

const PORT = process.env.PORT || 3002;
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/manifest+json' };
const EXTRA = {
  '/shared.js': path.join(__dirname, 'shared.js'),
  '/three.min.js': path.join(__dirname, 'node_modules', 'three', 'build', 'three.min.js')
};

const server = http.createServer((req, res) => {
  let u;
  try { u = decodeURIComponent(req.url.split('?')[0]); } catch { res.writeHead(400); return res.end(); }
  if (u === '/health') { res.writeHead(200); return res.end('ok'); }
  if (u === '/' || u.startsWith('/sala')) u = '/index.html';
  const f = EXTRA[u] || path.normalize(path.join(PUB, u));
  if (!EXTRA[u] && !f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': u === '/three.min.js' ? 'max-age=86400' : 'no-cache' });
    res.end(d);
  });
});
const wss = new WebSocketServer({ server, maxPayload: 32 * 1024 });

// ---------- utilidades ----------
const rooms = new Map();
const MAX_PLAYERS = 12;
const TEAM_NAMES = ['Laranja', 'Azul'];
const MODES = { bomb: 'Bomba', elim: 'Eliminação', tdm: 'Mata-mata em equipe' };
const DIFFS = {
  facil: { turn: 3.2, react: 0.8, err: 0.3, head: 0.1, strafe: 0, label: 'Fácil' },
  normal: { turn: 6.5, react: 0.45, err: 0.16, head: 0.3, strafe: 1, label: 'Normal' },
  dificil: { turn: 11, react: 0.26, err: 0.07, head: 0.55, strafe: 1, label: 'Difícil' }
};
const FREEZE = 6, POST = 5, BUY_WINDOW = 20, PLANT_T = 3, DEFUSE_T = 6, BOMB_T = 40, TDM_RESPAWN = 3;
const rid = (n) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
const rcode = () => { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ'; for (;;) { const c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''); if (!rooms.has(c)) return c; } };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const plist = (room) => [...room.players.values()];
const BOT_NAMES = ['Robô Beep', 'Robô Bolt', 'Robô Pixel', 'Robô Zap', 'Robô Nino', 'Robô Tico', 'Robô Lua', 'Robô Fofo', 'Robô Rex', 'Robô Kiwi', 'Robô Toddy', 'Robô Bala'];
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };
const yawTo = (dx, dz) => Math.atan2(-dx, -dz);
const isRounds = (room) => room.settings.mode !== 'tdm';

// ---------- navegação dos robôs (grade de 1 m + A*) ----------
const NX = 64, NZ = 44, OX = -32, OZ = -22;
const blocked = new Uint8Array(NX * NZ);
for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
  const cx = OX + i + 0.5, cz = OZ + j + 0.5, m = 0.43;
  for (const b of BOXES) if (b[1] < 0.6 && b[4] > 0.3 && cx + m > b[0] && cx - m < b[3] && cz + m > b[2] && cz - m < b[5]) { blocked[j * NX + i] = 1; break; }
}
const cellOf = (x, z) => [clamp(Math.floor(x - OX), 0, NX - 1), clamp(Math.floor(z - OZ), 0, NZ - 1)];
function freeCell(i, j) {
  if (!blocked[j * NX + i]) return [i, j];
  for (let r = 1; r < 6; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
    const a = i + di, b = j + dj;
    if (a >= 0 && b >= 0 && a < NX && b < NZ && !blocked[b * NX + a]) return [a, b];
  }
  return [i, j];
}
function clearLine(x0, z0, x1, z1) {
  const d = Math.hypot(x1 - x0, z1 - z0), n = Math.ceil(d / 0.3);
  for (let k = 1; k <= n; k++) {
    const t = k / n, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
    for (const [ox, oz] of [[0.3, 0.3], [-0.3, 0.3], [0.3, -0.3], [-0.3, -0.3]]) {
      const [i, j] = cellOf(x + ox, z + oz);
      if (blocked[j * NX + i]) return false;
    }
  }
  return true;
}
function findPath(x0, z0, x1, z1) {
  const [si, sj] = freeCell(...cellOf(x0, z0)), [gi, gj] = freeCell(...cellOf(x1, z1));
  const S = sj * NX + si, Gl = gj * NX + gi, N = NX * NZ;
  const g = new Float32Array(N).fill(1e9), from = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
  const heap = [], fs = [];
  const push = (n, f) => { heap.push(n); fs.push(f); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (fs[p] <= fs[c]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; [fs[p], fs[c]] = [fs[c], fs[p]]; c = p; } };
  const pop = () => { const top = heap[0]; const ln = heap.pop(), lf = fs.pop(); if (heap.length) { heap[0] = ln; fs[0] = lf; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && fs[l] < fs[m]) m = l; if (r < heap.length && fs[r] < fs[m]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; [fs[m], fs[c]] = [fs[c], fs[m]]; c = m; } } return top; };
  const hh = (i, j) => Math.hypot(i - gi, j - gj);
  g[S] = 0; push(S, hh(si, sj));
  let found = false, guard = 0;
  while (heap.length && guard++ < 6000) {
    const n = pop();
    if (closed[n]) continue;
    closed[n] = 1;
    if (n === Gl) { found = true; break; }
    const i = n % NX, j = (n / NX) | 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue;
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= NX || b >= NZ) continue;
      const m = b * NX + a;
      if (blocked[m] || closed[m]) continue;
      if (di && dj && (blocked[j * NX + a] || blocked[b * NX + i])) continue;
      const ng = g[n] + (di && dj ? 1.4142 : 1);
      if (ng < g[m]) { g[m] = ng; from[m] = n; push(m, ng + hh(a, b)); }
    }
  }
  const gb = blocked[cellOf(x1, z1)[1] * NX + cellOf(x1, z1)[0]];
  if (gb) { x1 = OX + gi + 0.5; z1 = OZ + gj + 0.5; }
  if (!found) return [[x1, z1]];
  const pts = [];
  for (let n = Gl; n !== -1 && n !== S; n = from[n]) pts.push([OX + (n % NX) + 0.5, OZ + ((n / NX) | 0) + 0.5]);
  pts.reverse();
  pts.push([x1, z1]);
  // suaviza o caminho: pula pontos quando dá para ir reto
  const out = [];
  let cx = x0, cz = z0, k = 0;
  while (k < pts.length) {
    let far = k;
    for (let t = pts.length - 1; t > k; t--) if (clearLine(cx, cz, pts[t][0], pts[t][1])) { far = t; break; }
    out.push(pts[far]); cx = pts[far][0]; cz = pts[far][1]; k = far + 1;
  }
  return out;
}

// ---------- jogadores ----------
function newState(x, z) { return { x, y: 0, z, vx: 0, vy: 0, vz: 0, g: 1, c: 0 }; }
function addPlayer(room, ws, name, bot, team) {
  const base = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 14) || 'Jogador';
  let nm = base, k = 2;
  while (plist(room).some((q) => q.name.toLowerCase() === nm.toLowerCase())) nm = `${base} ${k++}`;
  const p = {
    id: rid(6), token: rid(16), name: nm, ws, connected: true, bot: !!bot, team: 0,
    st: newState(0, 0), yaw: 0, pitch: 0, hp: 0, armor: 0, money: 800, alive: false,
    slots: { 1: null, 2: 'pistol', 3: 'knife', 4: null }, nades: { he: 0, flash: 0, smoke: 0 }, cur: 2, ammo: {}, reloadEnd: 0, nextFire: 0, heat: 0, prevFire: false,
    q: [], lastSeq: 0, ack: 0, fl: 0, rt: 0, kills: 0, deaths: 0, respawnAt: 0, spawnAt: 0, tdmGun: null, botSeq: 0, ai: {}, rm: null, plantT: 0
  };
  if (team === 0 || team === 1) p.team = team;
  else { const c = [0, 0]; for (const q of room.players.values()) c[q.team]++; p.team = c[0] <= c[1] ? 0 : 1; }
  room.players.set(p.id, p);
  if (room.phase !== 'lobby' && room.settings.mode === 'tdm') p.respawnAt = room.time + 1;
  return p;
}
function ensureHost(room) {
  const h = room.players.get(room.hostId);
  if (h && h.connected && !h.bot) return;
  const n = plist(room).find((q) => q.connected && !q.bot);
  if (n) room.hostId = n.id;
}
function removePlayer(room, p) {
  if (room.bomb && room.bomb.carrier === p.id) dropBomb(room, p);
  room.players.delete(p.id);
  if (!plist(room).some((q) => !q.bot)) { rooms.delete(room.code); return; }
  ensureHost(room);
  pushState(room);
}
const curW = (p) => p.slots[p.cur] || 'pistol';
function fillAmmo(p, wid) { const w = WEAPONS[wid]; p.ammo[wid] = [w.mag, w.res]; }
function resetLoadout(p) { p.nades = { he: 0, flash: 0, smoke: 0 }; p.slots = { 1: null, 2: 'pistol', 3: 'knife', 4: null }; p.cur = 2; p.armor = 0; p.ammo = {}; fillAmmo(p, 'pistol'); }
function sideOf(room, p) { return room.settings.mode === 'tdm' ? p.team : (p.team === room.atk ? 0 : 1); }
function spawnPlayer(room, p, idx) {
  const side = sideOf(room, p), list = SPAWNS[side];
  let sp;
  if (idx === undefined) {
    // escolhe o ponto livre mais longe de inimigos
    let best = -1;
    for (const s of [...list].sort(() => Math.random() - 0.5)) {
      let d = 1e9;
      for (const q of room.players.values()) if (q !== p && q.alive) d = Math.min(d, Math.hypot(q.st.x - s[0], q.st.z - s[1]) * (q.team === p.team ? 3 : 1));
      if (d > best) { best = d; sp = s; }
    }
  } else sp = list[idx % list.length];
  p.st = newState(sp[0] + (Math.random() - 0.5) * 0.4, sp[1] + (Math.random() - 0.5) * 0.4);
  p.yaw = side === 0 ? Math.PI / 2 : -Math.PI / 2; p.pitch = 0;
  p.hp = 100; p.alive = true; p.reloadEnd = 0; p.heat = 0; p.prevFire = false; p.plantT = 0;
  p.spawnAt = room.time; p.nextFire = room.time + 0.3;
  p.ai = {};
  for (const s of [1, 2]) { const w = p.slots[s]; if (w) fillAmmo(p, w); }
  send(p.ws, { t: 'spawn', yaw: p.yaw });
}

// ---------- estado (lista de jogadores, placar) ----------
function stateMsg(room, p) {
  return {
    t: 'state', code: room.code, hostId: room.hostId, phase: room.phase, me: p.id, settings: room.settings, modes: MODES,
    diffs: Object.fromEntries(Object.entries(DIFFS).map(([k, v]) => [k, v.label])),
    teamNames: TEAM_NAMES, atk: room.atk, scores: room.scores, round: room.round, result: room.result,
    players: plist(room).map((q) => ({ id: q.id, name: q.name, team: q.team, bot: !!q.bot, on: q.connected, k: q.kills, d: q.deaths, $: q.team === p.team ? q.money : null, alive: q.alive }))
  };
}
function pushState(room) { for (const p of room.players.values()) if (p.connected && !p.bot) send(p.ws, stateMsg(room, p)); }
const ev = (room, e) => room.events.push(e);
const msg = (room, text, kind) => ev(room, ['msg', text, kind || '']);

// ---------- partida ----------
function startMatch(room) {
  room.scores = [0, 0]; room.round = 0; room.result = null; room.lossStreak = [0, 0];
  room.atk = Math.random() < 0.5 ? 0 : 1;
  room.hist = [];
  for (const p of room.players.values()) { p.kills = 0; p.deaths = 0; p.money = 800; resetLoadout(p); p.alive = false; p.q = []; }
  if (room.settings.mode === 'tdm') {
    room.phase = 'live'; room.phaseEnd = room.time + room.settings.minutes * 60; room.bomb = null; room.nades = []; room.smokes = [];
    const idx = [0, 0];
    for (const p of room.players.values()) if (p.connected) { p.money = 0; spawnPlayer(room, p, idx[p.team]++); p.armor = 100; }
    msg(room, 'Mata-mata em equipe! Compre armas de graça na base (B).', 'big');
    pushState(room);
    return;
  }
  startRound(room, true);
}
function startRound(room, reset) {
  room.round++;
  const idx = [0, 0];
  const ps = plist(room).sort(() => Math.random() - 0.5);
  for (const p of ps) {
    if (reset || !p.alive) resetLoadout(p);
    if (p.connected) spawnPlayer(room, p, idx[sideOf(room, p)]++);
    else p.alive = false;
  }
  room.phase = 'freeze'; room.phaseEnd = room.time + FREEZE; room.liveStart = room.time + FREEZE;
  room.bomb = null; room.nades = []; room.smokes = [];
  if (room.settings.mode === 'bomb') {
    const atk = ps.filter((p) => p.alive && p.team === room.atk);
    const carrier = atk[Math.floor(Math.random() * atk.length)];
    room.bomb = carrier ? { s: 1, carrier: carrier.id, x: 0, y: 0, z: 0, timer: 0, defuser: null, defT: 0 } : null;
  }
  room.botSite = Math.random() < 0.5 ? 0 : 1;
  const half = room.settings.rounds / 2;
  msg(room, `Rodada ${room.round}${room.round === half + 1 ? ' — times trocaram de lado' : ''}`, 'big');
  pushState(room);
}
function endRound(room, win, reason) {
  if (room.phase !== 'live') return;
  room.scores[win]++;
  const lose = 1 - win;
  room.lossStreak[win] = 0; room.lossStreak[lose] = Math.min(4, room.lossStreak[lose] + 1);
  const planted = room.bomb && room.bomb.s >= 3;
  for (const p of room.players.values()) {
    if (p.team === win) p.money += 3250;
    else p.money += 1400 + 500 * (room.lossStreak[lose] - 1) + (planted && p.team === room.atk ? 800 : 0);
    p.money = Math.min(16000, p.money);
  }
  room.phase = 'post'; room.phaseEnd = room.time + POST;
  ev(room, ['round', win, reason]);
  pushState(room);
}
function afterPost(room) {
  const n = room.settings.rounds, need = n / 2 + 1;
  if (room.scores[0] >= need || room.scores[1] >= need || room.round >= n) return endMatch(room);
  if (room.round === n / 2) {
    room.atk = 1 - room.atk; room.lossStreak = [0, 0];
    for (const p of room.players.values()) { p.money = 800; resetLoadout(p); p.alive = false; }
    return startRound(room, true);
  }
  startRound(room, false);
}
function endMatch(room) {
  room.phase = 'over';
  const s = room.scores;
  room.result = { win: s[0] === s[1] ? -1 : (s[0] > s[1] ? 0 : 1), scores: [...s] };
  for (const p of room.players.values()) p.alive = false;
  pushState(room);
}

// ---------- bomba ----------
function dropBomb(room, p) {
  const b = room.bomb;
  if (!b || b.s !== 1 || b.carrier !== p.id) return;
  b.s = 2; b.carrier = null; b.x = p.st.x; b.y = p.st.y; b.z = p.st.z;
  ev(room, ['snd', 'drop', r2(b.x), r2(b.z)]);
}
function siteAt(x, z) { return SITES.find((s) => Math.hypot(x - s.x, z - s.z) < s.r); }
function bombLogic(room) {
  const b = room.bomb;
  if (!b || room.phase !== 'live' && room.phase !== 'post') return;
  if (b.s === 1) {
    const c = room.players.get(b.carrier);
    if (!c || !c.alive) { if (c) dropBomb(room, c); else b.s = 2; return; }
    const site = siteAt(c.st.x, c.st.z);
    if (room.phase === 'live' && (c.fl & 16) && site && c.st.g && Math.hypot(c.st.vx, c.st.vz) < 1.2) {
      if (!c.plantT) ev(room, ['snd', 'planting', r2(c.st.x), r2(c.st.z)]);
      c.plantT += DT;
      if (c.plantT >= PLANT_T) {
        b.s = 3; b.carrier = null; b.x = c.st.x; b.y = c.st.y; b.z = c.st.z; b.timer = BOMB_T; b.site = site.n; c.plantT = 0;
        c.money = Math.min(16000, c.money + 300);
        ev(room, ['snd', 'plant', r2(b.x), r2(b.z)]);
        msg(room, `Bomba plantada no local ${site.n}!`, 'big');
      }
    } else c.plantT = 0;
  } else if (b.s === 2) {
    for (const p of room.players.values()) if (p.alive && p.team === room.atk && Math.hypot(p.st.x - b.x, p.st.z - b.z) < 1.3 && Math.abs(p.st.y - b.y) < 1.5) {
      b.s = 1; b.carrier = p.id; ev(room, ['snd', 'pickup', r2(b.x), r2(b.z)]); break;
    }
  } else if (b.s === 3) {
    b.timer -= DT;
    // desarmar
    let def = b.defuser ? room.players.get(b.defuser) : null;
    const ok = (p) => p && p.alive && p.team !== room.atk && (p.fl & 16) && Math.hypot(p.st.x - b.x, p.st.z - b.z) < 1.8 && Math.abs(p.st.y - b.y) < 1.6;
    if (!ok(def)) { def = null; b.defuser = null; b.defT = 0; for (const p of room.players.values()) if (ok(p)) { def = p; b.defuser = p.id; ev(room, ['snd', 'defusing', r2(b.x), r2(b.z)]); break; } }
    if (def && room.phase === 'live') {
      b.defT += DT;
      if (b.defT >= DEFUSE_T) { b.s = 4; def.money = Math.min(16000, def.money + 300); ev(room, ['snd', 'defuse', r2(b.x), r2(b.z)]); endRound(room, 1 - room.atk, 'Bomba desarmada'); return; }
    }
    if (b.timer <= 0) {
      b.s = 5;
      ev(room, ['snd', 'boom', r2(b.x), r2(b.z)]);
      for (const p of room.players.values()) {
        if (!p.alive) continue;
        const d = Math.hypot(p.st.x - b.x, p.st.y - b.y, p.st.z - b.z);
        if (d < 14) damage(room, p, null, Math.round(230 * (1 - d / 14)), 0, 'bomb', true);
      }
      if (room.phase === 'live') endRound(room, room.atk, 'A bomba explodiu');
    }
  }
}

// ---------- tiros ----------
function histPos(room, q, rt) {
  const k = Math.round(rt);
  for (let i = room.hist.length - 1; i >= 0; i--) {
    const h = room.hist[i];
    if (h.k === k) { const v = h.m.get(q.id); if (v) return v; break; }
    if (h.k < k) break;
  }
  return [q.st.x, q.st.y, q.st.z, q.st.c];
}
function spreadDir(d, sp) {
  if (sp <= 0) return d;
  // vetor perpendicular
  let ux = -d[2], uy = 0, uz = d[0];
  let ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
  const vx = d[1] * uz - d[2] * uy, vy = d[2] * ux - d[0] * uz, vz = d[0] * uy - d[1] * ux;
  const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * sp;
  const ca = Math.cos(a) * r, sa = Math.sin(a) * r;
  const x = d[0] + ux * ca + vx * sa, y = d[1] + uy * ca + vy * sa, z = d[2] + uz * ca + vz * sa;
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}
function shoot(room, p, wid, scoped) {
  const w = WEAPONS[wid];
  const s = p.st, eye = s.y + (s.c ? SZ.EYEC : SZ.EYE);
  const base = SZ.dirFrom(p.yaw, p.pitch);
  const mv = Math.hypot(s.vx, s.vz) / SZ.SPEED;
  let sp = w.spread;
  if (w.scope) sp = scoped && mv < 0.2 ? 0.0012 : (scoped ? 0.03 : w.spread);
  sp += mv * w.move + (s.g ? 0 : 0.1) + p.heat;
  if (s.c) sp *= 0.7;
  if (w.melee) sp = 0;
  const rt = clamp(p.bot ? room.tick : p.rt, room.tick - 10, room.tick);
  const dmgAcc = new Map();
  const nP = w.pellets;
  for (let k = 0; k < nP; k++) {
    const d = spreadDir(base, sp);
    const maxT = w.melee ? w.range : 200;
    let best = SZ.rayWorld(s.x, eye, s.z, d[0], d[1], d[2], maxT), hitQ = null, part = 0;
    for (const q of room.players.values()) {
      if (q === p || !q.alive) continue;
      if (q.team === p.team) continue;
      const [qx, qy, qz, qc] = histPos(room, q, rt);
      const hh = qc ? SZ.HC : SZ.H, ey = qy + (qc ? SZ.EYEC : SZ.EYE);
      const head = [qx - 0.2, ey - 0.2, qz - 0.2, qx + 0.2, ey + 0.22, qz + 0.2];
      const th = SZ.rayBox(s.x, eye, s.z, d[0], d[1], d[2], head, best);
      if (th >= 0 && th < best) { best = th; hitQ = q; part = 2; }
      const body = [qx - 0.34, qy, qz - 0.34, qx + 0.34, ey - 0.2, qz + 0.34];
      const tb = SZ.rayBox(s.x, eye, s.z, d[0], d[1], d[2], body, best);
      if (tb >= 0 && tb < best) {
        best = tb; hitQ = q;
        const hy = eye + d[1] * tb;
        part = hy < qy + (qc ? 0.45 : 0.75) ? 0 : 1; // 0 perna, 1 corpo
      }
    }
    const ex = s.x + d[0] * best, ey2 = eye + d[1] * best, ez = s.z + d[2] * best;
    if (k < 3) ev(room, ['sh', p.id, r2(ex), r2(ey2), r2(ez), WEAPON_IDS.indexOf(wid), hitQ ? 1 : 0]);
    if (hitQ) {
      const fall = w.melee ? 1 : Math.max(0.45, 1 - (best / w.range) * 0.5);
      let dmg = w.dmg * fall * (part === 2 ? w.head : part === 0 ? 0.75 : 1);
      const a = dmgAcc.get(hitQ) || [0, 0];
      a[0] += dmg; a[1] = Math.max(a[1], part === 2 ? 1 : 0);
      dmgAcc.set(hitQ, a);
    }
  }
  for (const [q, [dmg, head]] of dmgAcc) damage(room, q, p, Math.round(dmg), head, wid, false);
}
function damage(room, v, a, dmg, head, wid, ignoreArmor) {
  if (!v.alive || dmg <= 0) return;
  if (room.settings.mode === 'tdm' && room.time - v.spawnAt < 1.5) return; // proteção ao nascer
  let hpd = dmg;
  if (v.armor > 0 && !ignoreArmor) {
    const absorb = Math.min(v.armor, Math.round(dmg * 0.5));
    v.armor -= absorb; hpd = dmg - absorb;
  }
  v.hp -= hpd;
  ev(room, ['hit', v.id, a ? a.id : '', hpd, head ? 1 : 0]);
  if (v.bot && a) { v.ai.alertId = a.id; v.ai.alertAt = room.time; }
  if (v.hp <= 0) kill(room, v, a, wid, head);
}
function kill(room, v, a, wid, head) {
  v.alive = false; v.hp = 0; v.deaths++; v.reloadEnd = 0; v.plantT = 0;
  if (room.bomb && room.bomb.carrier === v.id) dropBomb(room, v);
  if (a && a !== v) {
    a.kills++;
    if (isRounds(room)) a.money = Math.min(16000, a.money + (WEAPONS[wid] ? WEAPONS[wid].reward : 300));
  }
  if (room.settings.mode === 'tdm') {
    v.respawnAt = room.time + TDM_RESPAWN;
    if (a && a !== v) { room.scores[a.team]++; if (room.scores[a.team] >= room.settings.kills) endMatch(room); }
  }
  ev(room, ['kill', a ? a.id : '', v.id, wid, head ? 1 : 0]);
  pushState(room);
}

// ---------- granadas ----------
function throwNade(room, p, wid, short) {
  const s = p.st, d = SZ.dirFrom(p.yaw, p.pitch), sp = short ? 9 : 17;
  const eye = s.y + (s.c ? SZ.EYEC : SZ.EYE);
  room.nades.push({ id: ++room.nadeSeq, t: wid, owner: p.id, team: p.team, x: s.x + d[0] * 0.3, y: eye - 0.1, z: s.z + d[2] * 0.3,
    vx: d[0] * sp + s.vx * 0.6, vy: d[1] * sp + 2.2 + s.vy * 0.5, vz: d[2] * sp + s.vz * 0.6, fuse: room.time + WEAPONS[wid].fuse });
  ev(room, ['snd', 'throw', r2(s.x), r2(s.z), p.id]);
}
const NR = 0.08;
function nadeIn(x, y, z) { for (const b of BOXES) if (x + NR > b[0] && x - NR < b[3] && y + NR > b[1] && y - NR < b[4] && z + NR > b[2] && z - NR < b[5]) return b; return null; }
function nadeLogic(room) {
  for (let i = room.nades.length - 1; i >= 0; i--) {
    const n = room.nades[i];
    for (let k = 0; k < 2; k++) {
      const dt = DT / 2;
      n.vy -= SZ.G * dt;
      let nx = n.x + n.vx * dt;
      if (nadeIn(nx, n.y, n.z) || nx < -32 || nx > 32) { n.vx = -n.vx * 0.45; n.vz *= 0.8; } else n.x = nx;
      let nz = n.z + n.vz * dt;
      if (nadeIn(n.x, n.y, nz) || nz < -22 || nz > 22) { n.vz = -n.vz * 0.45; n.vx *= 0.8; } else n.z = nz;
      let ny = n.y + n.vy * dt;
      const b = nadeIn(n.x, ny, n.z);
      if (ny < NR || (b && n.vy < 0)) { n.y = b ? b[4] + NR : NR; if (Math.abs(n.vy) > 1.5) ev(room, ['snd', 'bounce', r2(n.x), r2(n.z)]); n.vy = -n.vy * 0.35; n.vx *= 0.7; n.vz *= 0.7; if (Math.abs(n.vy) < 0.6) n.vy = 0; }
      else if (b) { n.y = b[1] - NR; n.vy = -n.vy * 0.3; }
      else n.y = ny;
    }
    if (room.time >= n.fuse) { room.nades.splice(i, 1); explodeNade(room, n); }
  }
  for (let i = room.smokes.length - 1; i >= 0; i--) if (room.time >= room.smokes[i].until) room.smokes.splice(i, 1);
}
function explodeNade(room, n) {
  ev(room, ['nx', n.t, r2(n.x), r2(n.y), r2(n.z)]);
  if (n.t === 'he') {
    const owner = room.players.get(n.owner), R = WEAPONS.he.radius;
    for (const q of room.players.values()) {
      if (!q.alive || (q.team === n.team && q.id !== n.owner)) continue;
      const cy = q.st.y + 1.0, dx = q.st.x - n.x, dy = cy - n.y, dz = q.st.z - n.z, d = Math.hypot(dx, dy, dz);
      if (d > R) continue;
      if (d > 0.3 && SZ.rayWorld(n.x, n.y, n.z, dx / d, dy / d, dz / d, d) < d - 0.15) continue;
      let dmg = Math.round(WEAPONS.he.dmg * Math.pow(1 - d / R, 1.3));
      if (q.id === n.owner) dmg = Math.round(dmg * 0.5);
      damage(room, q, owner && owner !== q ? owner : null, dmg, 0, 'he', false);
    }
  } else if (n.t === 'flash') {
    for (const q of room.players.values()) {
      if (!q.bot || !q.alive) continue;
      const ey = q.st.y + SZ.EYE, dx = n.x - q.st.x, dy = n.y - ey, dz = n.z - q.st.z, d = Math.hypot(dx, dy, dz);
      if (d > 28 || SZ.rayWorld(q.st.x, ey, q.st.z, dx / d, dy / d, dz / d, d) < d - 0.15) continue;
      const facing = Math.abs(angDiff(yawTo(dx, dz), q.yaw)) < 1.1;
      q.ai.blindUntil = room.time + (facing ? 3.2 : 0.8) * (1 - d / 32);
      q.ai.tid = null;
    }
  } else if (n.t === 'smoke') {
    room.smokes.push({ x: n.x, y: Math.max(n.y, 0.2), z: n.z, born: room.time, until: room.time + SMOKE_T });
  }
}

// ---------- entrada do jogador ----------
function canBuy(room, p) {
  if (!p.alive) return false;
  const side = sideOf(room, p), sx = side === 0 ? 28 : -28;
  const near = Math.hypot(p.st.x - sx, p.st.z) < 9;
  if (room.settings.mode === 'tdm') return near;
  return near && (room.phase === 'freeze' || (room.phase === 'live' && room.time - room.liveStart < BUY_WINDOW));
}
function processInput(room, p, inp) {
  p.ack = inp.seq;
  if (Number.isFinite(inp.yaw)) p.yaw = inp.yaw;
  if (Number.isFinite(inp.pitch)) p.pitch = clamp(inp.pitch, -1.5, 1.5);
  p.fl = inp.fl | 0;
  if (!p.alive) return;
  const frozen = room.phase === 'freeze' || room.phase === 'over' || room.phase === 'lobby';
  const fl = p.fl;
  const i = { f: frozen ? 0 : clamp(+inp.f || 0, -1, 1), s: frozen ? 0 : clamp(+inp.s || 0, -1, 1), j: frozen ? 0 : fl & 1, c: fl & 2, w: fl & 4, yaw: p.yaw };
  if (p.plantT > 0) { i.f = 0; i.s = 0; i.j = 0; }
  if (room.bomb && room.bomb.defuser === p.id) { i.f = 0; i.s = 0; i.j = 0; }
  SZ.step(p.st, i, WEAPONS[curW(p)].speed);
  if (p.st.y < -5) { p.st = newState(p.st.x, p.st.z); }
  handleFire(room, p, !!(fl & 8), !!(fl & 32));
}
function finishReload(p) {
  const wid = curW(p), w = WEAPONS[wid], a = p.ammo[wid];
  if (a) { const need = w.mag - a[0], take = Math.min(need, a[1]); a[0] += take; a[1] -= take; }
  p.reloadEnd = 0;
}
function startReload(room, p) {
  const wid = curW(p), w = WEAPONS[wid], a = p.ammo[wid];
  if (!a || w.melee || p.reloadEnd || a[0] >= w.mag || a[1] <= 0) return;
  p.reloadEnd = room.time + w.reload;
  ev(room, ['snd', 'reload', r2(p.st.x), r2(p.st.z), p.id]);
}
function handleFire(room, p, fire, scoped) {
  const wid = curW(p), w = WEAPONS[wid];
  if (!fire) { p.prevFire = false; return; }
  if (!w.auto && p.prevFire) return;
  if (room.phase === 'freeze' || room.phase === 'over' || room.phase === 'lobby') return;
  if (room.time < p.nextFire || p.reloadEnd || p.plantT > 0) return;
  if (room.bomb && room.bomb.defuser === p.id) return;
  if (w.nade) {
    if (p.prevFire || !p.nades[wid]) return;
    p.prevFire = true; p.nades[wid]--; p.nextFire = room.time + w.rate;
    throwNade(room, p, wid, scoped);
    p.slots[4] = nextNade(p, wid);
    if (!p.slots[4]) p.cur = p.slots[1] ? 1 : 2;
    return;
  }
  const a = p.ammo[wid] || (p.ammo[wid] = [w.mag, w.res]);
  if (!w.melee && a[0] <= 0) { p.prevFire = true; startReload(room, p); return; }
  if (!w.melee) a[0]--;
  p.nextFire = Math.max(p.nextFire, room.time - DT) + w.rate;
  p.prevFire = true;
  shoot(room, p, wid, scoped);
  if (!w.melee) p.heat = Math.min(w.auto ? 0.07 : 0.03, p.heat + w.spread * (w.auto ? 0.9 : 1.5) + 0.004);
  if (!w.melee && a[0] <= 0) startReload(room, p);
}
function nextNade(p, after) {
  const i = NADES.indexOf(after);
  for (let k = 1; k <= 3; k++) { const n = NADES[(i + k) % 3]; if (p.nades[n] > 0) return n; }
  return p.nades[after] > 0 ? after : null;
}
function switchSlot(room, p, s) {
  if (s === 4 && p.alive && p.cur === 4 && p.slots[4]) { const n = nextNade(p, p.slots[4]); if (n && n !== p.slots[4]) { p.slots[4] = n; p.nextFire = Math.max(p.nextFire, room.time + 0.3); } return; }
  if (!p.alive || !p.slots[s] || p.cur === s) return;
  p.cur = s; p.reloadEnd = 0; p.nextFire = Math.max(p.nextFire, room.time + 0.45); p.heat = 0;
}
function buy(room, p, it) {
  if (!canBuy(room, p)) return send(p.ws, { t: 'err', msg: 'Só dá para comprar na sua base, no começo da rodada.' });
  const free = room.settings.mode === 'tdm';
  if (it === 'armor') {
    if (p.armor >= 100) return;
    if (!free && p.money < ARMOR_PRICE) return send(p.ws, { t: 'err', msg: 'Dinheiro insuficiente.' });
    if (!free) p.money -= ARMOR_PRICE;
    p.armor = 100;
  } else {
    const w = WEAPONS[it];
    if (w && w.nade) {
      if (p.nades[it] >= 1) return send(p.ws, { t: 'err', msg: 'Você já tem essa granada.' });
      if (!free && p.money < w.price) return send(p.ws, { t: 'err', msg: 'Dinheiro insuficiente.' });
      if (!free) p.money -= w.price;
      p.nades[it] = 1; if (!p.slots[4]) p.slots[4] = it;
      ev(room, ['snd', 'buy', r2(p.st.x), r2(p.st.z), p.id]);
      return pushState(room);
    }
    if (!w || w.slot !== 1) return;
    if (p.slots[1] === it) { const a = p.ammo[it]; if (a) { a[1] = w.res; } return pushState(room); }
    if (!free && p.money < w.price) return send(p.ws, { t: 'err', msg: 'Dinheiro insuficiente.' });
    if (!free) p.money -= w.price;
    p.slots[1] = it; fillAmmo(p, it); p.cur = 1; p.reloadEnd = 0; p.nextFire = room.time + 0.4;
    if (free) p.tdmGun = it;
  }
  ev(room, ['snd', 'buy', r2(p.st.x), r2(p.st.z), p.id]);
  pushState(room);
}

// ---------- robôs ----------
function botBuy(room, b) {
  const free = room.settings.mode === 'tdm';
  const m = b.money;
  if (free) { const opts = ['rifle', 'rifle', 'smg', 'shotgun', 'sniper']; buy(room, b, b.tdmGun || opts[Math.floor(Math.random() * opts.length)]); buy(room, b, 'armor'); buy(room, b, 'he'); return; }
  if (b.slots[1]) { if (m >= ARMOR_PRICE && b.armor < 50) buy(room, b, 'armor'); }
  else if (m >= 4750 + 650 && Math.random() < 0.2) buy(room, b, 'sniper');
  else if (m >= 2700 + 650) buy(room, b, 'rifle');
  else if (m >= 2700) buy(room, b, 'rifle');
  else if (m >= 1800 + 650 && Math.random() < 0.3) buy(room, b, 'shotgun');
  else if (m >= 1200 + 650) buy(room, b, 'smg');
  if (b.money >= ARMOR_PRICE && b.armor < 50) buy(room, b, 'armor');
  if (b.money >= 300 && !b.nades.he && Math.random() < 0.65) buy(room, b, 'he');
  if (b.money >= 1500 && !b.nades.smoke && Math.random() < 0.3) buy(room, b, 'smoke');
}
function segHitsSmoke(room, ax, ay, az, bx, by, bz) {
  for (const s of room.smokes) {
    if (room.time - s.born < 1) continue;
    const dx = bx - ax, dy = by - ay, dz = bz - az, L = dx * dx + dy * dy + dz * dz || 1;
    let t = ((s.x - ax) * dx + (s.y - ay) * dy + (s.z - az) * dz) / L; t = clamp(t, 0, 1);
    const cx = ax + dx * t - s.x, cy = ay + dy * t - s.y, cz = az + dz * t - s.z;
    if (cx * cx + cy * cy + cz * cz < SMOKE_R * SMOKE_R * 0.8) return true;
  }
  return false;
}
function visible(room, b, q) {
  const ex = b.st.x, ey = b.st.y + (b.st.c ? SZ.EYEC : SZ.EYE), ez = b.st.z;
  for (const hy of [q.st.y + 1.2, q.st.y + (q.st.c ? SZ.EYEC : SZ.EYE)]) {
    const dx = q.st.x - ex, dy = hy - ey, dz = q.st.z - ez, d = Math.hypot(dx, dy, dz);
    if (d < 0.01) return true;
    if (segHitsSmoke(room, ex, ey, ez, q.st.x, hy, q.st.z)) continue;
    const t = SZ.rayWorld(ex, ey, ez, dx / d, dy / d, dz / d, d);
    if (t >= d - 0.05) return true;
  }
  return false;
}
function botGoal(room, b) {
  const ai = b.ai, mode = room.settings.mode, bomb = room.bomb;
  const enemies = plist(room).filter((q) => q.alive && q.team !== b.team);
  const nearestEnemy = () => { let best = null, bd = 1e9; for (const q of enemies) { const d = Math.hypot(q.st.x - b.st.x, q.st.z - b.st.z); if (d < bd) { bd = d; best = q; } } return best; };
  const sinceLive = room.time - room.liveStart;
  if (ai.lastSeen && room.time - ai.lastSeen.t < 4 && !(bomb && bomb.s === 3 && b.team !== room.atk)) return { x: ai.lastSeen.x, z: ai.lastSeen.z, chase: 1 };
  if (mode === 'tdm') { const e = nearestEnemy(); return e ? { x: e.st.x, z: e.st.z } : { x: 0, z: 0 }; }
  const atk = b.team === room.atk;
  if (atk) {
    if (bomb && bomb.s === 2) {
      // o robô atacante mais perto vai pegar a bomba
      let best = null, bd = 1e9;
      for (const q of room.players.values()) if (q.bot && q.alive && q.team === room.atk) { const d = Math.hypot(q.st.x - bomb.x, q.st.z - bomb.z); if (d < bd) { bd = d; best = q; } }
      if (best === b) return { x: bomb.x, z: bomb.z };
    }
    if (bomb && bomb.s === 3) {
      if (!ai.guard) ai.guard = { x: bomb.x + (Math.random() - 0.5) * 8, z: bomb.z + (Math.random() - 0.5) * 8 };
      return { x: ai.guard.x, z: ai.guard.z, hold: 1 };
    }
    const site = SITES[room.botSite];
    if (bomb && bomb.carrier === b.id) return { x: site.x + 1, z: site.z, plant: 1 };
    if (mode === 'elim' && sinceLive > 25) { const e = nearestEnemy(); if (e) return { x: e.st.x, z: e.st.z }; }
    if (!ai.sitePt) ai.sitePt = { x: site.x + (Math.random() - 0.5) * 7, z: site.z + (Math.random() - 0.5) * 7 };
    return { x: ai.sitePt.x, z: ai.sitePt.z, hold: 1 };
  }
  // defensores
  if (bomb && bomb.s === 3) return { x: bomb.x, z: bomb.z, defuse: 1 };
  if (mode === 'elim' && sinceLive > 40) { const e = nearestEnemy(); if (e) return { x: e.st.x, z: e.st.z }; }
  if (!ai.sitePt) {
    const mates = plist(room).filter((q) => q.team === b.team).map((q) => q.id);
    const site = SITES[mates.indexOf(b.id) % 2];
    ai.sitePt = { x: site.x + 2 + Math.random() * 4, z: site.z + (Math.random() - 0.5) * 6 };
    ai.holdYaw = -Math.PI / 2 + (Math.random() - 0.5) * 0.8;
  }
  return { x: ai.sitePt.x, z: ai.sitePt.z, hold: 1 };
}
function botThink(room, b) {
  const ai = b.ai, D = DIFFS[room.settings.diff] || DIFFS.normal;
  const inp = { seq: ++b.botSeq, f: 0, s: 0, fl: 0, yaw: b.yaw, pitch: b.pitch };
  if (!b.alive || room.phase === 'lobby' || room.phase === 'over') { b.q.push(inp); return; }
  if (room.phase === 'freeze' && !ai.bought) { ai.bought = 1; botBuy(room, b); }
  if (room.settings.mode === 'tdm' && !ai.bought) { ai.bought = 1; botBuy(room, b); }
  const s = b.st;
  // visão
  if (room.tick % 3 === 0 || !ai.tid) {
    let best = null, bd = 1e9;
    for (const q of room.players.values()) {
      if (!q.alive || q.team === b.team) continue;
      const dx = q.st.x - s.x, dz = q.st.z - s.z, d = Math.hypot(dx, dz);
      if (d > 75) continue;
      const fov = Math.abs(angDiff(yawTo(dx, dz), b.yaw)) < 1.25 || d < 5 || (ai.alertId === q.id && room.time - ai.alertAt < 2) || ai.tid === q.id;
      if (!fov) continue;
      if (d < bd && visible(room, b, q)) { bd = d; best = q; }
    }
    if (ai.blindUntil > room.time) best = null;
    if (best && best.id !== ai.tid) {
      ai.tid = best.id; ai.reactUntil = room.time + D.react * (0.7 + Math.random() * 0.6);
      ai.ey = (Math.random() - 0.5) * D.err * 2; ai.ep = (Math.random() - 0.5) * D.err;
      ai.aimHead = Math.random() < D.head;
    }
    if (!best && ai.tid) {
      const q = room.players.get(ai.tid);
      if (q && q.alive) ai.lastSeen = { x: q.st.x, z: q.st.z, t: room.time };
      ai.tid = null;
    }
  }
  const tgt = ai.tid ? room.players.get(ai.tid) : null;
  let moveX = 0, moveZ = 0, wantYaw = null, wantPitch = 0, fire = false, use = false, crouch = false;
  const curWid = curW(b), w = WEAPONS[curWid], a = b.ammo[curWid];
  if (b.slots[1] && b.cur !== 1 && b.cur !== 4) switchSlot(room, b, 1);
  if (tgt && tgt.alive) {
    const ty = tgt.st.y + (ai.aimHead ? (tgt.st.c ? SZ.EYEC : SZ.EYE) : (tgt.st.c ? 0.8 : 1.2));
    const ey = s.y + (s.c ? SZ.EYEC : SZ.EYE);
    const dx = tgt.st.x - s.x, dz = tgt.st.z - s.z, dh = Math.hypot(dx, dz);
    wantYaw = yawTo(dx, dz) + ai.ey; wantPitch = Math.atan2(ty - ey, dh) + ai.ep;
    if (b.cur === 4) wantPitch += 0.1 + dh * 0.014;
    else if (b.nades.he && dh > 8 && dh < 22 && room.phase === 'live' && Math.random() < 0.01) { b.slots[4] = 'he'; switchSlot(room, b, 4); }
    ai.ey *= 0.93; ai.ep *= 0.93;
    const err = Math.abs(angDiff(wantYaw - ai.ey, b.yaw)) + Math.abs(wantPitch - ai.ep - b.pitch);
    const tol = Math.max(0.025, 0.32 / Math.max(1, dh));
    if (room.time > ai.reactUntil && err < tol * 2.2 && room.phase === 'live') {
      if (ai.pauseUntil && room.time < ai.pauseUntil) fire = false;
      else {
        fire = true;
        if (w.auto && !w.melee) {
          ai.burst = (ai.burst || 0) + 1;
          if (ai.burst > 4 + Math.random() * 6) { ai.burst = 0; ai.pauseUntil = room.time + 0.2 + Math.random() * 0.35; }
        }
      }
      if (!w.auto) fire = (room.tick % 2 === 0);
    }
    // movimento em combate
    if (w.melee || dh > 30) { moveX = dx / dh; moveZ = dz / dh; }
    if (D.strafe && !fire) {
      if (!ai.strafeAt || room.time > ai.strafeAt) { ai.strafeDir = Math.random() < 0.5 ? -1 : 1; ai.strafeAt = room.time + 0.4 + Math.random() * 0.6; }
      moveX += (-dz / dh) * ai.strafeDir; moveZ += (dx / dh) * ai.strafeDir;
    }
    ai.path = null;
  } else {
    if (a && !w.melee && a[0] < w.mag * 0.4 && a[1] > 0) startReload(room, b);
    const g = botGoal(room, b);
    const dG = Math.hypot(g.x - s.x, g.z - s.z);
    if (!ai.path || !ai.goal || Math.hypot(ai.goal.x - g.x, ai.goal.z - g.z) > 2 || room.time > (ai.repathAt || 0)) {
      ai.path = findPath(s.x, s.z, g.x, g.z); ai.goal = g; ai.repathAt = room.time + (room.settings.mode === 'tdm' || g.chase ? 1.5 : 4);
    }
    const atGoal = dG < (g.plant || g.defuse ? 1.0 : 1.4);
    if (atGoal) {
      if (g.plant || g.defuse) use = true;
      if (g.hold) wantYaw = ai.holdYaw !== undefined ? ai.holdYaw : (b.team === room.atk ? Math.PI / 2 : -Math.PI / 2);
      if (ai.lastSeen && room.time - ai.lastSeen.t > 1) ai.lastSeen = null;
    } else if (ai.path && ai.path.length) {
      let wp = ai.path[0];
      while (ai.path.length > 1 && Math.hypot(wp[0] - s.x, wp[1] - s.z) < 0.6) { ai.path.shift(); wp = ai.path[0]; }
      const dx = wp[0] - s.x, dz = wp[1] - s.z, d = Math.hypot(dx, dz) || 1;
      moveX = dx / d; moveZ = dz / d;
      wantYaw = yawTo(dx, dz);
    }
    // saiu do lugar? pula e recalcula
    if (!ai.chkAt || room.time > ai.chkAt) {
      if (ai.chkPos && (moveX || moveZ) && Math.hypot(s.x - ai.chkPos[0], s.z - ai.chkPos[1]) < 0.35) { ai.jump = 1; ai.path = null; }
      ai.chkPos = [s.x, s.z]; ai.chkAt = room.time + 1;
    }
  }
  if (b.slots[1] === 'sniper' && tgt) crouch = false;
  // girar a mira suavemente
  if (wantYaw !== null) {
    const dy = angDiff(wantYaw, b.yaw), mx = D.turn * DT * (tgt ? 1 : 0.8);
    b.yaw += clamp(dy, -mx, mx);
  }
  const dp = wantPitch - b.pitch, mp = D.turn * DT * 0.7;
  b.pitch += clamp(dp, -mp, mp);
  // converte direção do mundo para frente/lado
  const ml = Math.hypot(moveX, moveZ);
  if (ml > 0.01) {
    moveX /= ml; moveZ /= ml;
    const sy = Math.sin(b.yaw), cy = Math.cos(b.yaw);
    inp.f = moveX * -sy + moveZ * -cy;
    inp.s = moveX * cy + moveZ * -sy;
  }
  inp.yaw = b.yaw; inp.pitch = b.pitch;
  inp.fl = (ai.jump ? 1 : 0) | (crouch ? 2 : 0) | (fire ? 8 : 0) | (use ? 16 : 0) | (b.slots[1] === 'sniper' && tgt ? 32 : 0);
  ai.jump = 0;
  b.q.push(inp);
}

// ---------- laço principal ----------
function tick(room) {
  room.tick++; room.time += DT;
  if (room.phase === 'lobby') return;
  for (const p of room.players.values()) if (p.bot) botThink(room, p);
  for (const p of room.players.values()) {
    if (p.q.length > 45) p.q.splice(0, p.q.length - 45);
    const n = Math.min(p.q.length, p.bot ? 1 : (p.q.length > 6 ? 6 : 2));
    for (let k = 0; k < n; k++) processInput(room, p, p.q.shift());
    if (p.reloadEnd && room.time >= p.reloadEnd) finishReload(p);
    if (p.heat > 0) p.heat = Math.max(0, p.heat - DT * 0.12);
    if (room.settings.mode === 'tdm' && room.phase === 'live' && !p.alive && p.connected && p.respawnAt && room.time >= p.respawnAt) {
      p.respawnAt = 0; resetLoadout(p);
      if (p.tdmGun) { p.slots[1] = p.tdmGun; p.cur = 1; }
      spawnPlayer(room, p); p.armor = 100; pushState(room);
    }
  }
  // fases
  if (room.phase === 'freeze' && room.time >= room.phaseEnd) {
    room.phase = 'live'; room.phaseEnd = room.time + (room.settings.mode === 'bomb' ? 115 : 100); room.liveStart = room.time;
    msg(room, 'Valendo!', 'go'); pushState(room);
  } else if (room.phase === 'live') {
    if (room.settings.mode === 'tdm') {
      if (room.time >= room.phaseEnd) endMatch(room);
    } else {
      bombLogic(room);
      if (room.phase === 'live') {
        const alive = [0, 0], total = [0, 0];
        for (const p of room.players.values()) if (p.connected) { total[p.team]++; if (p.alive) alive[p.team]++; }
        const atk = room.atk, def = 1 - atk, planted = room.bomb && room.bomb.s === 3;
        if (total[def] && !alive[def]) endRound(room, atk, 'Defensores eliminados');
        else if (total[atk] && !alive[atk] && !planted) endRound(room, def, 'Atacantes eliminados');
        else if (!planted && room.time >= room.phaseEnd) endRound(room, def, room.settings.mode === 'bomb' ? 'O tempo acabou sem bomba' : 'O tempo acabou');
      }
    }
  } else if (room.phase === 'post') {
    bombLogic(room);
    if (room.time >= room.phaseEnd) afterPost(room);
  }
  nadeLogic(room);
  // histórico para compensar o atraso da internet
  const m = new Map();
  for (const p of room.players.values()) if (p.alive) m.set(p.id, [p.st.x, p.st.y, p.st.z, p.st.c]);
  room.hist.push({ k: room.tick, m });
  if (room.hist.length > 20) room.hist.shift();
  snapshot(room);
}
function snapshot(room) {
  if (room.tick % 3 === 0) return; // 20 atualizações por segundo (os eventos esperam a próxima)
  const ps = [];
  for (const p of room.players.values()) {
    if (!p.connected && !p.alive) continue;
    const s = p.st;
    const fl = (p.alive ? 1 : 0) | (s.c ? 2 : 0) | (room.bomb && room.bomb.carrier === p.id ? 4 : 0) | ((p.fl & 32) && curW(p) === 'sniper' ? 8 : 0) | (p.reloadEnd ? 16 : 0) | (p.plantT > 0 || (room.bomb && room.bomb.defuser === p.id) ? 32 : 0);
    ps.push([p.id, r2(s.x), r2(s.y), r2(s.z), r2(p.yaw), r2(p.pitch), fl, WEAPON_IDS.indexOf(curW(p)), p.team]);
  }
  const b = room.bomb;
  const bomb = b ? [b.s, r2(b.x), r2(b.y), r2(b.z), r2(b.timer), b.carrier || ''] : null;
  const tl = room.phase === 'live' && b && b.s === 3 ? b.timer : Math.max(0, room.phaseEnd - room.time);
  const common = { t: 's', k: room.tick, ph: room.phase, tl: r2(tl), sc: room.scores, p: ps, b: bomb, e: room.events,
    n: room.nades.map((n) => [n.id, WEAPON_IDS.indexOf(n.t), r2(n.x), r2(n.y), r2(n.z)]),
    sm: room.smokes.map((s) => [r2(s.x), r2(s.y), r2(s.z), r2(s.until - room.time)]) };
  for (const p of room.players.values()) {
    if (p.bot || !p.connected) continue;
    const s = p.st, wid = curW(p), a = p.ammo[wid] || [0, 0];
    common.me = {
      ack: p.ack, st: [r3(s.x), r3(s.y), r3(s.z), r3(s.vx), r3(s.vy), r3(s.vz), s.g, s.c], hp: Math.max(0, p.hp), ar: p.armor, $: p.money, al: p.alive ? 1 : 0,
      sl: [p.slots[1] || '', p.slots[2] || '', p.slots[3] || '', p.slots[4] || ''], nd: [p.nades.he, p.nades.flash, p.nades.smoke], cu: p.cur, mg: WEAPONS[wid].nade ? p.nades[wid] : a[0], rs: a[1],
      rl: p.reloadEnd ? r2(p.reloadEnd - room.time) : 0, pp: r2(p.plantT / PLANT_T), dp: b && b.defuser === p.id ? r2(b.defT / DEFUSE_T) : 0,
      cb: canBuy(room, p) ? 1 : 0, ra: !p.alive && p.respawnAt ? r2(Math.max(0, p.respawnAt - room.time)) : 0, nf: r2(Math.max(0, p.nextFire - room.time))
    };
    send(p.ws, common);
  }
  room.events = [];
}
// laço com relógio preciso (o setInterval do Windows atrasa)
let lastT = performance.now(), acc = 0;
setInterval(() => {
  const now = performance.now();
  acc += (now - lastT) / 1000; lastT = now;
  if (acc > 0.25) acc = 0.25;
  while (acc >= DT) {
    acc -= DT;
    for (const room of rooms.values()) { try { tick(room); } catch (e) { console.error('erro no tick:', e); } }
  }
}, 4);

// ---------- mensagens ----------
function handle(ws, m) {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'ping') return send(ws, { t: 'pong', c: m.c });
  if (m.t === 'create' || m.t === 'join') {
    if (ws.p) return;
    let room, p;
    if (m.t === 'create') {
      room = { code: rcode(), hostId: null, players: new Map(), phase: 'lobby', settings: { mode: 'bomb', rounds: 12, diff: 'normal', kills: 40, minutes: 8 }, tick: 0, time: 0, phaseEnd: 0, liveStart: 0, round: 0, scores: [0, 0], atk: 0, lossStreak: [0, 0], bomb: null, hist: [], events: [], result: null, botSite: 0, nades: [], smokes: [], nadeSeq: 0 };
      rooms.set(room.code, room);
      p = addPlayer(room, ws, m.name); room.hostId = p.id;
    } else {
      room = rooms.get(String(m.room || '').toUpperCase().trim());
      if (!room) return send(ws, { t: 'err', msg: 'Sala não encontrada. Confira o código.', gone: true });
      const old = m.token ? plist(room).find((q) => q.token === m.token && !q.bot) : null;
      if (old) { p = old; clearTimeout(p.rm); p.ws = ws; p.connected = true; p.q = []; if (room.settings.mode === 'tdm' && room.phase === 'live' && !p.alive) p.respawnAt = room.time + 1; }
      else {
        if (room.players.size >= MAX_PLAYERS) return send(ws, { t: 'err', msg: 'Sala cheia (máximo 12).' });
        p = addPlayer(room, ws, m.name);
      }
      ensureHost(room);
    }
    ws.p = p; ws.room = room;
    send(ws, { t: 'joined', id: p.id, token: p.token, code: room.code });
    pushState(room);
    return;
  }
  const p = ws.p, room = ws.room;
  if (!p || !room || !rooms.has(room.code)) return;
  const host = room.hostId === p.id;
  switch (m.t) {
    case 'i': {
      if (!Array.isArray(m.a)) return;
      if (Number.isFinite(+m.rt)) p.rt = +m.rt;
      for (const x of m.a.slice(-10)) {
        if (!Array.isArray(x)) continue;
        const seq = x[0] | 0;
        if (seq <= p.lastSeq) continue;
        p.lastSeq = seq;
        p.q.push({ seq, f: +x[1] || 0, s: +x[2] || 0, fl: x[3] | 0, yaw: +x[4], pitch: +x[5] });
      }
      break;
    }
    case 'sw': switchSlot(room, p, clamp(m.s | 0, 1, 4)); break;
    case 'rl': if (p.alive) startReload(room, p); break;
    case 'buy': if (room.phase !== 'lobby' && room.phase !== 'over') buy(room, p, String(m.it || '')); break;
    case 'settings':
      if (!host || room.phase !== 'lobby') return;
      if (MODES[m.mode]) room.settings.mode = m.mode;
      if ([6, 8, 12, 16, 24].includes(+m.rounds)) room.settings.rounds = +m.rounds;
      if (DIFFS[m.diff]) room.settings.diff = m.diff;
      if (m.kills !== undefined) room.settings.kills = clamp(parseInt(m.kills, 10) || 40, 5, 200);
      if (m.minutes !== undefined) room.settings.minutes = clamp(parseInt(m.minutes, 10) || 8, 1, 30);
      pushState(room); break;
    case 'team': {
      if (room.phase !== 'lobby') return;
      const who = host && m.id ? room.players.get(String(m.id)) : p;
      if (!who) return;
      who.team = m.team === 0 || m.team === 1 ? m.team : 1 - who.team;
      pushState(room); break;
    }
    case 'addbot': {
      if (!host || room.phase !== 'lobby' || room.players.size >= MAX_PLAYERS) return;
      const used = new Set(plist(room).map((q) => q.name));
      const b = addPlayer(room, null, BOT_NAMES.find((n) => !used.has(n)) || 'Robô ' + rid(2), true, m.team === 1 ? 1 : m.team === 0 ? 0 : undefined);
      b.connected = true;
      pushState(room); break;
    }
    case 'rmbot':
      if (!host || room.phase !== 'lobby') return;
      for (const b of plist(room)) if (b.bot && (!m.id || b.id === m.id)) room.players.delete(b.id);
      pushState(room); break;
    case 'start': {
      if (!host || !['lobby', 'over'].includes(room.phase)) return;
      const ps = plist(room).filter((q) => q.connected);
      const cnt = [0, 0]; for (const q of ps) cnt[q.team]++;
      if (!cnt[0] || !cnt[1]) return send(ws, { t: 'err', msg: 'Os dois times precisam de pelo menos 1 jogador (use + Robô para testar).' });
      startMatch(room); break;
    }
    case 'tolobby':
      if (host && room.phase !== 'lobby') { room.phase = 'lobby'; room.result = null; room.bomb = null; for (const q of room.players.values()) q.alive = false; pushState(room); }
      break;
    case 'leave':
      ws.p = null; ws.room = null; removePlayer(room, p); break;
  }
}

wss.on('connection', (ws) => {
  ws.alive = true; ws.bucket = 0;
  ws.on('pong', () => { ws.alive = true; });
  const refill = setInterval(() => { ws.bucket = 0; }, 1000);
  ws.on('message', (data) => {
    if (++ws.bucket > 200) return;
    let m; try { m = JSON.parse(data); } catch { return; }
    try { handle(ws, m); } catch (e) { console.error('erro:', e); }
  });
  ws.on('close', () => {
    clearInterval(refill);
    const p = ws.p, room = ws.room;
    if (!p || !room || p.ws !== ws) return;
    p.connected = false;
    if (p.alive) { if (room.bomb && room.bomb.carrier === p.id) dropBomb(room, p); p.alive = false; }
    ensureHost(room); pushState(room);
    clearTimeout(p.rm);
    p.rm = setTimeout(() => { if (!p.connected && rooms.has(room.code)) removePlayer(room, p); }, room.phase === 'lobby' ? 15000 : 120000);
  });
});
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch {} } }, 25000);

server.listen(PORT, () => console.log(`STRIKE ZONE rodando em http://localhost:${PORT}`));
module.exports = { findPath, blocked };
