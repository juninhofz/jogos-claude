'use strict';
/**
 * DUELO DOS MONGES — servidor da arena de magia em terceira pessoa.
 * O servidor decide tudo: movimento (com o mesmo código do navegador), magias,
 * combos entre elementos, quedas para fora do templo, runas e os robôs.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const DM = require('./shared');
const { DT, BOXES, SPAWNS, RUNES, ELEMENTS, EL_IDS, PROJ_IDS, MANA_MAX, MANA_REGEN } = DM;

const PORT = process.env.PORT || 3004;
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
const MODES = { ffa: 'Todos contra todos', tdm: 'Sol contra Lua' };
const DIFFS = {
  facil: { turn: 3, react: 0.95, err: 2.4, lead: 0.2, spec: 0.008, dodge: 0.05, dmg: 0.5, spd: 0.8, label: 'Fácil' },
  normal: { turn: 5.5, react: 0.6, err: 1.4, lead: 0.5, spec: 0.018, dodge: 0.2, dmg: 0.72, spd: 0.9, label: 'Normal' },
  dificil: { turn: 12, react: 0.22, err: 0.35, lead: 1, spec: 0.06, dodge: 0.6, dmg: 1, spd: 1, label: 'Difícil' }
};
const RESPAWN = 3, PROTECT = 1.5, RUNE_RESPAWN = 18;
const rid = (n) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
const rcode = () => { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ'; for (;;) { const c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''); if (!rooms.has(c)) return c; } };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const plist = (room) => [...room.players.values()];
const BOT_NAMES = ['Mestre Bambu', 'Irmão Pedra', 'Monge Faísca', 'Mestra Brisa', 'Monge Caqui', 'Mestre Chá', 'Irmã Névoa', 'Monge Tofu', 'Mestre Grilo', 'Irmão Lótus', 'Monja Ameixa', 'Mestre Gongo'];
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };
const yawTo = (dx, dz) => Math.atan2(-dx, -dz);
const sameTeam = (room, a, b) => a === b || (room.settings.mode === 'tdm' && a.team === b.team);
const randEl = () => EL_IDS[Math.floor(Math.random() * EL_IDS.length)];

// ---------- navegação dos robôs (grade de 1 m + A*) ----------
const NX = 84, NZ = 84, OX = -42, OZ = -42;
const blocked = new Uint8Array(NX * NZ);
for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
  const cx = OX + i + 0.5, cz = OZ + j + 0.5, m = 0.5;
  if (cx * cx + cz * cz > 39.3 * 39.3) { blocked[j * NX + i] = 1; continue; }
  for (const b of BOXES) if ((b[6] === 'c' || b[6] === 'm') && cx + m > b[0] && cx - m < b[3] && cz + m > b[2] && cz - m < b[5]) { blocked[j * NX + i] = 1; break; }
}
const cellOf = (x, z) => [clamp(Math.floor(x - OX), 0, NX - 1), clamp(Math.floor(z - OZ), 0, NZ - 1)];
function freeCell(i, j) {
  if (!blocked[j * NX + i]) return [i, j];
  for (let r = 1; r < 8; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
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
  while (heap.length && guard++ < 12000) {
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
  if (blocked[cellOf(x1, z1)[1] * NX + cellOf(x1, z1)[0]]) { x1 = OX + gi + 0.5; z1 = OZ + gj + 0.5; }
  if (!found) return [[x1, z1]];
  const pts = [];
  for (let n = Gl; n !== -1 && n !== S; n = from[n]) pts.push([OX + (n % NX) + 0.5, OZ + ((n / NX) | 0) + 0.5]);
  pts.reverse();
  pts.push([x1, z1]);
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
function newState(x, z) { return { x, y: 2.5 + Math.random() * 2, z, vx: 0, vy: 0, vz: 0, g: 0, dc: 0, dt: 0, kt: 0, fl: 1, fc: 0, lp: 0, bt: 0, rc: 0, rg: 0 }; }
function addPlayer(room, ws, name, bot, team, el) {
  const base = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 14) || 'Monge';
  let nm = base, k = 2;
  while (plist(room).some((q) => q.name.toLowerCase() === nm.toLowerCase())) nm = `${base} ${k++}`;
  const p = {
    id: rid(6), token: rid(16), name: nm, ws, connected: true, bot: !!bot, team: 0, el: ELEMENTS[el] ? el : 'fogo', nextEl: null,
    st: newState(0, 0), yaw: 0, pitch: 0, hp: 0, maxhp: 100, mana: MANA_MAX, alive: false, nextBasic: 0, specAt: 0, prevSpec: false,
    q: [], lastSeq: 0, ack: 0, fl: 0, kills: 0, deaths: 0, respawnAt: 0, spawnAt: 0,
    burnUntil: 0, burnNext: 0, burnBy: null, slowUntil: 0, slowStacks: 0, slowLast: 0, frozenUntil: 0, stunUntil: 0,
    lastHitBy: null, lastHitAt: -99, powerUntil: 0, botSeq: 0, ai: {}, rm: null,
    chg: 0, fireQ: -1, defAt: 0, prevDef: false, shield: 0, shieldUntil: 0, fastUntil: 0
  };
  if (team === 0 || team === 1) p.team = team;
  else { const c = [0, 0]; for (const q of room.players.values()) c[q.team]++; p.team = c[0] <= c[1] ? 0 : 1; }
  room.players.set(p.id, p);
  if (room.phase === 'live') p.respawnAt = room.time + 1;
  return p;
}
function ensureHost(room) {
  const h = room.players.get(room.hostId);
  if (h && h.connected && !h.bot) return;
  const n = plist(room).find((q) => q.connected && !q.bot);
  if (n) room.hostId = n.id;
}
function removePlayer(room, p) {
  room.players.delete(p.id);
  if (!plist(room).some((q) => !q.bot)) { rooms.delete(room.code); return; }
  ensureHost(room);
  pushState(room);
}
function spawnPlayer(room, p) {
  if (p.nextEl && ELEMENTS[p.nextEl]) { p.el = p.nextEl; p.nextEl = null; }
  if (p.bot && room.settings.botEl === 'mix' && Math.random() < 0.35) p.el = randEl();
  let sp = SPAWNS[0], best = -1;
  for (const s of [...SPAWNS].sort(() => Math.random() - 0.5)) {
    let d = 1e9;
    for (const q of room.players.values()) if (q !== p && q.alive) d = Math.min(d, Math.hypot(q.st.x - s[0], q.st.z - s[1]) * (sameTeam(room, p, q) ? 2.5 : 1));
    if (room.settings.mode === 'tdm') d += (p.team === 0 ? s[0] : -s[0]) * 0.6;
    if (d > best) { best = d; sp = s; }
  }
  const E = ELEMENTS[p.el];
  p.st = newState(sp[0] + (Math.random() - 0.5) * 0.6, sp[1] + (Math.random() - 0.5) * 0.6);
  p.yaw = yawTo(-sp[0], -sp[1]); p.pitch = -0.08;
  p.maxhp = E.hp; p.hp = E.hp; p.mana = MANA_MAX; p.alive = true;
  p.nextBasic = room.time + 0.3; p.specAt = room.time + 1; p.prevSpec = false;
  p.empower = 0; p.dodgeUntil = 0; p.chg = 0; p.fireQ = -1; p.defAt = room.time + 1; p.prevDef = false; p.shield = 0; p.shieldUntil = 0; p.fastUntil = 0;
  p.burnUntil = 0; p.slowUntil = 0; p.slowStacks = 0; p.frozenUntil = 0; p.stunUntil = 0; p.powerUntil = 0;
  p.lastHitBy = null; p.lastHitAt = -99;
  p.spawnAt = room.time; p.ai = {};
  send(p.ws, { t: 'spawn', yaw: p.yaw });
}

// ---------- estado (lista de jogadores, placar) ----------
function stateMsg(room, p) {
  return {
    t: 'state', code: room.code, hostId: room.hostId, phase: room.phase, me: p.id, settings: room.settings, modes: MODES,
    diffs: Object.fromEntries(Object.entries(DIFFS).map(([k, v]) => [k, v.label])), scores: room.scores, result: room.result,
    players: plist(room).map((q) => ({ id: q.id, name: q.name, team: q.team, el: q.el, nextEl: q.id === p.id ? q.nextEl : null, bot: !!q.bot, on: q.connected, k: q.kills, d: q.deaths, alive: q.alive }))
  };
}
function pushState(room) { for (const p of room.players.values()) if (p.connected && !p.bot) send(p.ws, stateMsg(room, p)); }
const ev = (room, e) => room.events.push(e);
const msg = (room, text, kind) => ev(room, ['msg', text, kind || '']);

// ---------- partida ----------
function startMatch(room) {
  room.scores = [0, 0]; room.result = null;
  room.phase = 'live'; room.phaseEnd = room.time + room.settings.minutes * 60;
  room.projs = []; room.pend = []; room.walls = [];
  room.runes = RUNES.map(() => ({ at: 0 }));
  for (const p of room.players.values()) { p.kills = 0; p.deaths = 0; p.alive = false; p.q = []; p.respawnAt = 0; if (p.connected) spawnPlayer(room, p); }
  msg(room, room.settings.mode === 'tdm' ? 'Sol contra Lua: que vença o melhor templo!' : 'Todos contra todos: que comece o duelo!', 'big');
  pushState(room);
}
function endMatch(room) {
  if (room.phase !== 'live') return;
  room.phase = 'over';
  if (room.settings.mode === 'tdm') {
    const s = room.scores;
    room.result = { mode: 'tdm', win: s[0] === s[1] ? -1 : (s[0] > s[1] ? 0 : 1), scores: [...s] };
  } else {
    const ps = plist(room).sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    const top = ps[0];
    room.result = { mode: 'ffa', win: top && (!ps[1] || ps[1].kills < top.kills) ? top.id : '', kills: top ? top.kills : 0 };
  }
  for (const p of room.players.values()) p.alive = false;
  room.projs = []; room.pend = []; room.walls = [];
  pushState(room);
}

// ---------- mira ----------
function aimFor(p) {
  if (p.bot && p.ai.aimT) {
    const o = DM.tipOf(p.st, p.yaw), T = p.ai.aimT;
    let dx = T[0] - o[0], dy = T[1] - o[1], dz = T[2] - o[2]; const l = Math.hypot(dx, dy, dz) || 1;
    return { o, d: [dx / l, dy / l, dz / l], t: T };
  }
  return DM.aim(p.st, p.yaw, p.pitch);
}
// ajuda de mira das magias: o inimigo visível mais perto da linha da mira (dentro de um cone)
function assistTarget(room, p, a, cone, maxD) {
  let best = null, bc = cone;
  for (const q of room.players.values()) {
    if (!q.alive || sameTeam(room, p, q)) continue;
    const c = chest(q), dx = c[0] - a.o[0], dy = c[1] - a.o[1], dz = c[2] - a.o[2], L = Math.hypot(dx, dy, dz);
    if (L > maxD || L < 0.5) continue;
    const ang = Math.acos(clamp((dx * a.d[0] + dy * a.d[1] + dz * a.d[2]) / L, -1, 1));
    if (ang >= bc) continue;
    if (DM.rayWorld(a.o[0], a.o[1], a.o[2], dx / L, dy / L, dz / L, L) < L - 0.4) continue;
    bc = ang; best = q;
  }
  return best;
}
function rayPlayers(room, p, o, d, maxT, fat) {
  let best = maxT, hit = null;
  for (const q of room.players.values()) {
    if (!q.alive || sameTeam(room, p, q)) continue;
    const s = q.st, f = 0.45 + (fat || 0);
    const t = DM.rayBox(o[0], o[1], o[2], d[0], d[1], d[2], [s.x - f, s.y - (fat || 0) * 0.5, s.z - f, s.x + f, s.y + 1.8 + (fat || 0) * 0.5, s.z + f], best);
    if (t >= 0 && t < best) { best = t; hit = q; }
  }
  return { q: hit, t: best };
}
const chest = (q) => [q.st.x, q.st.y + 1.0, q.st.z];

// ---------- dano, efeitos e combos ----------
function applyKnock(v, dx, dz, h, up) {
  const l = Math.hypot(dx, dz) || 1;
  v.st.vx = dx / l * h; v.st.vz = dz / l * h; v.st.vy = up; v.st.g = 0; v.st.kt = 0.42; v.st.dt = 0;
}
function hitPlayer(room, v, a, dmg, el, o) {
  o = o || {};
  if (!v.alive || room.phase !== 'live') return;
  // desvio perfeito: impulso na hora certa e o golpe passa direto
  if (!o.dot && !o.slam && room.time < (v.dodgeUntil || 0) && a && a !== v) {
    v.dodgeUntil = 0; v.empower = room.time + 4; v.st.dc *= 0.4;
    ev(room, ['dodge', v.id, a.id]);
    return;
  }
  if (room.time - v.spawnAt < PROTECT) { ev(room, ['hit', v.id, a ? a.id : '', 0, 'Protegido', EL_IDS.indexOf(el)]); return; }
  const t = room.time;
  const frozen = t < v.frozenUntil, stunned = t < v.stunUntil, burning = t < v.burnUntil;
  let combo = o.slam ? 'Esborrachou!' : '';
  if (!o.dot && !o.slam) {
    if (el === 'fogo' && frozen) { dmg += 16; v.frozenUntil = 0; combo = 'Derreteu!'; }
    else if (el === 'raio' && frozen) { dmg *= 2; v.frozenUntil = 0; combo = 'Estilhaçou!'; }
    else if (el === 'terra' && stunned) { dmg += 15; combo = 'Esmagou!'; }
    else if (el === 'vento' && burning) { dmg += 8; v.burnUntil = t + 3; combo = 'Labareda!'; }
    else if (el === 'gelo' && burning && !o.freeze) { dmg += 6; v.burnUntil = 0; combo = 'Vapor!'; }
    if (a && a.powerUntil > t) dmg *= 1.35;
  }
  if (a && a.bot && !v.bot) dmg *= (DIFFS[room.settings.diff] || DIFFS.normal).dmg;
  dmg = Math.max(1, Math.round(dmg));
  // escudo de gelo: segura o dano e ninguém empurra
  if (v.shield > 0 && t < v.shieldUntil) {
    const ab = Math.min(v.shield, dmg);
    v.shield -= ab; dmg -= ab;
    o = Object.assign({}, o, { knock: null, lift: null });
    if (v.shield <= 0) { v.shieldUntil = 0; ev(room, ['boom', 'shieldbreak', r2(v.st.x), r2(v.st.y), r2(v.st.z)]); }
    if (dmg <= 0) { ev(room, ['hit', v.id, a ? a.id : '', 0, 'Escudo', EL_IDS.indexOf(el)]); if (a && a !== v) { v.lastHitBy = a.id; v.lastHitAt = t; } return; }
  }
  // efeitos de cada elemento
  if (el === 'fogo' && !o.dot) { v.burnUntil = Math.max(v.burnUntil, t + (o.burn || 2.5)); v.burnBy = a ? a.id : null; if (v.burnNext < t) v.burnNext = t + 0.5; }
  if (el === 'gelo') {
    if (o.freeze) { v.frozenUntil = t + o.freeze; v.slowStacks = 0; if (!combo && !o.nova) combo = 'Congelou!'; }
    else {
      if (t - v.slowLast > 2.2) v.slowStacks = 0;
      v.slowStacks++; v.slowLast = t; v.slowUntil = t + 1.8;
      if (v.slowStacks >= 3) { v.frozenUntil = t + 1.3; v.slowStacks = 0; combo = combo || 'Congelou!'; }
    }
  }
  if (o.stun) v.stunUntil = Math.max(v.stunUntil, t + o.stun);
  if (o.knock) applyKnock(v, o.knock[0], o.knock[1], o.knock[2], o.knock[3]);
  if (o.lift) {
    const pr = o.lift;
    v.st.vx = (pr.x - v.st.x) * 2.2 + pr.vx; v.st.vz = (pr.z - v.st.z) * 2.2 + pr.vz; v.st.vy = 7.5; v.st.g = 0; v.st.kt = 0.5; v.st.dt = 0;
  }
  v.hp -= dmg; v.hurtT = t;
  if (a && a !== v) { v.lastHitBy = a.id; v.lastHitAt = t; }
  ev(room, ['hit', v.id, a ? a.id : '', dmg, combo, EL_IDS.indexOf(el)]);
  if (v.bot) { v.ai.hurtAt = t; if (a && a !== v) { v.ai.alertId = a.id; v.ai.alertAt = t; } }
  if (v.hp <= 0) kill(room, v, a, EL_IDS.indexOf(el));
}
function kill(room, v, a, how) {
  if (!v.alive) return;
  v.alive = false; v.hp = 0; v.deaths++;
  v.respawnAt = room.time + RESPAWN;
  if (a && a !== v) {
    a.kills++;
    if (room.settings.mode === 'tdm') room.scores[a.team]++;
  }
  ev(room, ['kill', a ? a.id : '', v.id, how]);
  pushState(room);
  if (a && a !== v) {
    if (room.settings.mode === 'tdm' ? room.scores[a.team] >= room.settings.kills : a.kills >= room.settings.kills) endMatch(room);
  }
}

// ---------- magias ----------
function projHitOpts(pr) {
  const o = {};
  if (pr.knock) o.knock = [pr.vx, pr.vz, pr.knock, pr.pierce ? 2.2 : 3];
  if (pr.full) {
    if (pr.el === 'fogo') o.burn = 4.5;
    else if (pr.el === 'gelo') o.freeze = 1.1;
    else if (pr.el === 'terra') o.stun = 0.7;
  }
  return o;
}
const s0x = (p) => p.st.x, s0z = (p) => p.st.z;
function castBasic(room, p, k) {
  if (room.time < p.nextBasic) return false;
  k = clamp(+k || 0, 0, 1);
  if (p.empower > room.time) { k = 1; p.empower = 0; } // depois do desvio perfeito: tiro carregado de graça
  const E = ELEMENTS[p.el], B = E.basic, full = k >= 1;
  p.nextBasic = Math.max(p.nextBasic, room.time - DT) + B.rate * (1 + k * 0.4);
  const a = aimFor(p);
  ev(room, ['cast', p.id, 0, r2(k)]);
  if (B.kind === 'zap') {
    const range = B.range * (1 + k * 0.3);
    const wt = DM.rayWorld(a.o[0], a.o[1], a.o[2], a.d[0], a.d[1], a.d[2], range);
    let hp = rayPlayers(room, p, a.o, a.d, wt, (p.bot ? 0.1 : 0.4) + k * 0.35);
    if (!hp.q) { const q = assistTarget(room, p, a, (p.bot ? 0.07 : 0.13) + k * 0.04, range); if (q) { const c = chest(q), L = Math.hypot(c[0] - a.o[0], c[1] - a.o[1], c[2] - a.o[2]); a.d = [(c[0] - a.o[0]) / L, (c[1] - a.o[1]) / L, (c[2] - a.o[2]) / L]; hp = { q, t: L }; } }
    const t = hp.q ? hp.t : wt;
    ev(room, ['zap', p.id, r2(a.o[0]), r2(a.o[1]), r2(a.o[2]), r2(a.o[0] + a.d[0] * t), r2(a.o[1] + a.d[1] * t), r2(a.o[2] + a.d[2] * t), hp.q ? 1 : 0, r2(k)]);
    if (hp.q) hitPlayer(room, hp.q, p, B.dmg * (1 + k * 1.8), 'raio', full ? { stun: 0.6 } : null);
    return true;
  }
  const spd = B.spd * (1 + k * 0.15);
  const ht = assistTarget(room, p, a, (p.bot ? 0.2 : 0.38) + (p.el === 'terra' ? 0.15 : 0), spd * B.life * 1.3);
  const hb = p.bot ? 0 : 0.45;
  if (p.el === 'terra') {
    // a pedra é arrancada do chão perto do alvo e sobe com tudo nele
    let tx, ty, tz;
    if (ht) { tx = ht.st.x + ht.st.vx * 0.3; ty = ht.st.y + 1; tz = ht.st.z + ht.st.vz * 0.3; }
    else { const L = Math.min(28, Math.hypot(a.t[0] - a.o[0], a.t[1] - a.o[1], a.t[2] - a.o[2])); tx = a.o[0] + a.d[0] * L; ty = a.o[1] + a.d[1] * L; tz = a.o[2] + a.d[2] * L; }
    // sai do chão um pouco antes do alvo, do lado de quem lançou
    let hx = s0x(p) - tx, hz = s0z(p) - tz; const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
    const ox = tx + hx * Math.min(3, hl * 0.3), oz = tz + hz * Math.min(3, hl * 0.3), oy = groundY(ox, oz) + 0.3;
    if (ty - oy < 30) {
      let dx = tx - ox, dy = ty - oy, dz = tz - oz; const L = Math.hypot(dx, dy, dz) || 1; dx /= L; dy /= L; dz /= L;
      const v = 30 * (1 + k * 0.2);
      ev(room, ['rock', r2(ox), r2(oy), r2(oz), r2(k)]);
      room.projs.push({ hb, home: ht ? ht.id : null, homeK: (p.bot ? 4 : 7) + k * 3, id: ++room.projSeq, t: 'terra', el: 'terra', owner: p.id, x: ox, y: oy, z: oz, vx: dx * v, vy: dy * v, vz: dz * v,
        r: B.r * (1 + k * 0.9), dmg: B.dmg * (1 + k * 1.3), die: room.time + 1.6, grav: 0, pierce: false, knock: (B.knock || 0) * (1 + k * 0.8) + (full ? 4 : 0), splash: 1.2 + k, k, full, hit: new Set() });
      return true;
    }
  }
  room.projs.push({ hb, homeK: (p.bot ? 3.2 : 6) + k * 3, home: ht ? ht.id : null,
    id: ++room.projSeq, t: p.el, el: p.el, owner: p.id, x: a.o[0], y: a.o[1], z: a.o[2],
    vx: a.d[0] * spd, vy: a.d[1] * spd + (B.grav ? 1.5 : 0), vz: a.d[2] * spd,
    r: B.r * (1 + k * 0.9), dmg: B.dmg * (1 + k * 1.3), die: room.time + B.life * (1 + k * 0.2), grav: (B.grav || 0) * (1 - k * 0.4), pierce: !!B.pierce,
    knock: (B.knock || 0) * (1 + k * 0.8) + (full && p.el === 'terra' ? 4 : 0), splash: (B.splash || 0) * (1 + k * 0.7), k, full, hit: new Set()
  });
  return true;
}
function groundY(x, z) {
  const t = DM.rayWorld(x, 30, z, 0, -1, 0, 60);
  return t < 60 ? 30 - t : 0;
}
function castSpecial(room, p) {
  const E = ELEMENTS[p.el], SP = E.spec;
  if (room.time < p.specAt || p.mana < SP.mana) return;
  p.mana -= SP.mana; p.specAt = room.time + SP.cd;
  ev(room, ['cast', p.id, 1]);
  const s = p.st;
  if (p.el === 'fogo') {
    const a = aimFor(p);
    const mt = assistTarget(room, p, a, 0.4, 42);
    if (mt) a.t = [mt.st.x + mt.st.vx * 0.5, mt.st.y + 1 + mt.st.vy * 0.3, mt.st.z + mt.st.vz * 0.5];
    let tx = a.t[0], tz = a.t[2];
    const dx = tx - s.x, dz = tz - s.z, d = Math.hypot(dx, dz);
    if (d > 36) { tx = s.x + dx / d * 36; tz = s.z + dz / d * 36; }
    let ty = a.t[1];
    if (d > 36) ty = s.y + (a.t[1] - s.y) * 36 / d;
    const gy = groundY(tx, tz);
    if (ty - gy < 3) ty = gy;
    room.pend.push({ k: 'meteor', x: tx, y: ty, z: tz, at: room.time + 0.7, owner: p.id });
    ev(room, ['warn', r2(tx), r2(ty), r2(tz), 0.7]);
  } else if (p.el === 'gelo') {
    for (const q of room.players.values()) {
      if (!q.alive || sameTeam(room, p, q)) continue;
      const d = Math.hypot(q.st.x - s.x, q.st.y - s.y, q.st.z - s.z);
      if (d < 5.5) hitPlayer(room, q, p, 16, 'gelo', { freeze: 1.5, nova: 1 });
    }
    ev(room, ['boom', 'nova', r2(s.x), r2(s.y), r2(s.z)]);
  } else if (p.el === 'raio') {
    const a = aimFor(p);
    const wt = DM.rayWorld(a.o[0], a.o[1], a.o[2], a.d[0], a.d[1], a.d[2], 40);
    let first = rayPlayers(room, p, a.o, a.d, wt, 0.55);
    if (!first.q) { const q = assistTarget(room, p, a, 0.14, 40); if (q) first = { q, t: 0 }; }
    const pts = [...a.o];
    if (first.q) {
      const hits = [first.q], dmgs = [26, 20, 15];
      while (hits.length < 3) {
        const last = hits[hits.length - 1]; let nb = null, nd = 8;
        for (const q of room.players.values()) {
          if (!q.alive || sameTeam(room, p, q) || hits.includes(q)) continue;
          const c0 = chest(last), c1 = chest(q), d = Math.hypot(c1[0] - c0[0], c1[1] - c0[1], c1[2] - c0[2]);
          if (d < nd && DM.rayWorld(c0[0], c0[1], c0[2], (c1[0] - c0[0]) / d, (c1[1] - c0[1]) / d, (c1[2] - c0[2]) / d, d) >= d - 0.1) { nd = d; nb = q; }
        }
        if (!nb) break;
        hits.push(nb);
      }
      for (const q of hits) pts.push(...chest(q).map(r2));
      ev(room, ['chain', p.id, pts.map(r2)]);
      hits.forEach((q, i) => hitPlayer(room, q, p, dmgs[i], 'raio', { stun: 0.8 }));
    } else {
      pts.push(a.o[0] + a.d[0] * wt, a.o[1] + a.d[1] * wt, a.o[2] + a.d[2] * wt);
      ev(room, ['chain', p.id, pts.map(r2)]);
    }
  } else if (p.el === 'terra') {
    const a = aimFor(p);
    const et = assistTarget(room, p, a, 0.4, 38);
    if (et) a.t = [et.st.x + et.st.vx * 0.3, et.st.y, et.st.z + et.st.vz * 0.3];
    let tx = a.t[0], tz = a.t[2];
    const dx = tx - s.x, dz = tz - s.z, d = Math.hypot(dx, dz);
    if (d > 32) { tx = s.x + dx / d * 32; tz = s.z + dz / d * 32; }
    const ty = groundY(tx, tz);
    room.pend.push({ k: 'erupt', x: tx, y: ty, z: tz, at: room.time + 0.35, owner: p.id });
    ev(room, ['warn', r2(tx), r2(ty), r2(tz), 0.35, 1]);
  } else if (p.el === 'vento') {
    const a = aimFor(p);
    let dx = a.d[0], dz = a.d[2];
    const tt = assistTarget(room, p, a, 0.3, 26);
    if (tt) { dx = tt.st.x - s.x; dz = tt.st.z - s.z; }
    const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    room.projs.push({ id: ++room.projSeq, t: 'tornado', owner: p.id, x: s.x + dx * 1.3, y: s.y - 0.6, z: s.z + dz * 1.3, vx: dx * 9, vy: 0, vz: dz * 9, r: 1.3, dmg: 7, die: room.time + 2.8, grav: 0, pierce: true, tornado: true, hitAt: new Map(), hit: new Set() });
  }
}
function castDef(room, p) {
  const E = ELEMENTS[p.el], D = E.def, t = room.time;
  if (t < p.defAt || p.mana < D.mana) return;
  const s = p.st;
  if (p.el === 'raio') {
    // teleporte: para onde está indo (ou para a frente)
    let dx, dy, dz; const sp = Math.hypot(s.vx, s.vy, s.vz);
    if (sp > 3) { dx = s.vx / sp; dy = s.vy / sp; dz = s.vz / sp; } else { const d = DM.dirFrom(p.yaw, p.pitch); dx = d[0]; dy = d[1]; dz = d[2]; }
    const oy = s.y + 0.9;
    let L = Math.min(10, DM.rayWorld(s.x, oy, s.z, dx, dy, dz, 10) - 0.9);
    let nx = s.x, ny = s.y, nz = s.z, ok = false;
    for (; L > 1.5; L -= 0.5) {
      nx = s.x + dx * L; ny = Math.max(DM.MIN_Y, s.y + dy * L); nz = s.z + dz * L;
      if (!DM.anyOverlap(nx, ny - 0.45, nz, DM.H + 0.45)) { ok = true; break; }
    }
    if (!ok) return;
    p.mana -= D.mana; p.defAt = t + D.cd;
    ev(room, ['cast', p.id, 2]);
    ev(room, ['blink', p.id, r2(s.x), r2(s.y), r2(s.z), r2(nx), r2(ny), r2(nz)]);
    s.x = nx; s.y = ny; s.z = nz;
    return;
  }
  p.mana -= D.mana; p.defAt = t + D.cd;
  ev(room, ['cast', p.id, 2]);
  if (p.el === 'fogo') {
    const a = aimFor(p);
    const bt = assistTarget(room, p, a, 0.25, 30);
    if (bt) { const c = chest(bt), L = Math.hypot(c[0] - a.o[0], c[1] - a.o[1], c[2] - a.o[2]) || 1; a.d = [(c[0] - a.o[0]) / L, (c[1] - a.o[1]) / L, (c[2] - a.o[2]) / L]; }
    for (let k = -3; k <= 3; k++) {
      const ang = k * 0.12, c = Math.cos(ang), sn = Math.sin(ang);
      const dx = a.d[0] * c + a.d[2] * sn, dz = -a.d[0] * sn + a.d[2] * c, dy = a.d[1] + (Math.abs(k) % 2 ? 0.04 : -0.02);
      room.projs.push({ home: bt && Math.abs(k) <= 1 ? bt.id : null, id: ++room.projSeq, t: 'brasa', el: 'fogo', owner: p.id, x: a.o[0], y: a.o[1], z: a.o[2], vx: dx * 30, vy: dy * 30, vz: dz * 30, r: 0.3, dmg: 8, die: t + 1.0, grav: 0, pierce: false, knock: 0, splash: 1.2, k: 0, hit: new Set() });
    }
  } else if (p.el === 'gelo') {
    p.shield = 45; p.shieldUntil = t + 3.5;
    p.burnUntil = 0;
    ev(room, ['boom', 'shield', r2(s.x), r2(s.y), r2(s.z)]);
  } else if (p.el === 'terra') {
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    const cx = s.x + fx * 3.4, cz = s.z + fz * 3.4, y0 = groundY(cx, cz);
    const h = clamp(s.y + 3.4 - y0, DM.WALL_H, 32);
    let mask = 0;
    const all = DM.wallBoxes(cx, y0, cz, p.yaw, undefined, h);
    all.forEach((b, k) => {
      for (const q of room.players.values()) if (q.alive && q.st.x + 0.5 > b[0] && q.st.x - 0.5 < b[3] && q.st.z + 0.5 > b[2] && q.st.z - 0.5 < b[5] && q.st.y + 1.9 > b[1] && q.st.y - 0.5 < b[4]) return;
      mask |= 1 << k;
    });
    const mine = room.walls.filter((w) => w.owner === p.id);
    if (mine.length >= 2) room.walls.splice(room.walls.indexOf(mine[0]), 1);
    room.walls.push({ id: ++room.projSeq, owner: p.id, x: cx, y: y0, z: cz, yaw: p.yaw, mask, h, until: t + 6, boxes: DM.wallBoxes(cx, y0, cz, p.yaw, mask, h) });
    ev(room, ['boom', 'wall', r2(cx), r2(y0), r2(cz)]);
  } else if (p.el === 'vento') {
    const a = aimFor(p), o = [s.x, s.y + 1, s.z], d = DM.dirFrom(p.yaw, p.pitch);
    for (const q of room.players.values()) {
      if (!q.alive || sameTeam(room, p, q)) continue;
      const c = chest(q), dx = c[0] - o[0], dy = c[1] - o[1], dz = c[2] - o[2], L = Math.hypot(dx, dy, dz);
      if (L > 12 || L < 0.01 || (dx * d[0] + dy * d[1] + dz * d[2]) / L < 0.8) continue;
      if (DM.rayWorld(o[0], o[1], o[2], dx / L, dy / L, dz / L, L) < L - 0.3) continue;
      hitPlayer(room, q, p, 8, 'vento', { knock: [dx, dz, 17, clamp(dy / L, -1, 1) * 8 + 3] });
    }
    // desfaz as magias inimigas na frente
    for (let i = room.projs.length - 1; i >= 0; i--) {
      const pr = room.projs[i], ow = room.players.get(pr.owner);
      if (pr.owner === p.id || (ow && sameTeam(room, p, ow))) continue;
      const dx = pr.x - o[0], dy = pr.y - o[1], dz = pr.z - o[2], L = Math.hypot(dx, dy, dz);
      if (L < 13 && L > 0.01 && (dx * d[0] + dy * d[1] + dz * d[2]) / L > 0.7) { ev(room, ['px', PROJ_IDS.indexOf(pr.t), r2(pr.x), r2(pr.y), r2(pr.z), pr.owner]); room.projs.splice(i, 1); }
    }
    ev(room, ['boom', 'gust', r2(o[0]), r2(o[1]), r2(o[2]), r2(d[0]), r2(d[1]), r2(d[2])]);
  }
}
const PR = 0.12;
function boxAt(x, y, z, r) {
  for (const b of BOXES) if (x + r > b[0] && x - r < b[3] && y + r > b[1] && y - r < b[4] && z + r > b[2] && z - r < b[5]) return b;
  for (const b of DM.DYN) if (x + r > b[0] && x - r < b[3] && y + r > b[1] && y - r < b[4] && z + r > b[2] && z - r < b[5]) return b;
  return null;
}
function segDist(px, py, pz, q) {
  const y = clamp(py, q.st.y + 0.35, q.st.y + 1.45);
  return Math.hypot(px - q.st.x, py - y, pz - q.st.z);
}
function explode(room, pr, owner, direct) {
  ev(room, ['px', PROJ_IDS.indexOf(pr.t), r2(pr.x), r2(pr.y), r2(pr.z), pr.owner]);
  if (pr.splash) {
    for (const q of room.players.values()) {
      if (!q.alive || q === direct || (owner && sameTeam(room, owner, q)) || q.id === pr.owner) continue;
      if (segDist(pr.x, pr.y, pr.z, q) < pr.splash) hitPlayer(room, q, owner, Math.round(pr.dmg * 0.5), pr.el || pr.t);
    }
  }
}
function projLogic(room) {
  for (let i = room.projs.length - 1; i >= 0; i--) {
    const pr = room.projs[i];
    const owner = room.players.get(pr.owner) || null;
    let dead = room.time >= pr.die;
    for (let k = 0; k < 2 && !dead; k++) {
      const dt = DT / 2;
      if (pr.tornado) {
        const nx = pr.x + pr.vx * dt, nz = pr.z + pr.vz * dt;
        if (boxAt(nx, pr.y + 0.8, nz, 0.5)) { pr.vx *= 0.2; pr.vz *= 0.2; } else { pr.x = nx; pr.z = nz; }
      } else {
        // curva de leve em direção ao alvo (ajuda de mira, não vira míssil teleguiado)
        if (pr.home) {
          const q = room.players.get(pr.home);
          if (q && q.alive) {
            const c = chest(q), dx = c[0] - pr.x, dy = c[1] - pr.y, dz = c[2] - pr.z, L = Math.hypot(dx, dy, dz) || 1;
            const sp = Math.hypot(pr.vx, pr.vy, pr.vz) || 1;
            if ((dx * pr.vx + dy * pr.vy + dz * pr.vz) / (L * sp) > 0.55) {
              const kk = Math.min(1, (pr.homeK || 3.2) * dt);
              pr.vx += (dx / L * sp - pr.vx) * kk; pr.vy += (dy / L * sp - pr.vy) * kk; pr.vz += (dz / L * sp - pr.vz) * kk;
              const n = Math.hypot(pr.vx, pr.vy, pr.vz) || 1; pr.vx *= sp / n; pr.vy *= sp / n; pr.vz *= sp / n;
            } else pr.home = null;
          }
        }
        pr.vy -= pr.grav * dt;
        pr.x += pr.vx * dt; pr.y += pr.vy * dt; pr.z += pr.vz * dt;
        if (boxAt(pr.x, pr.y, pr.z, PR) || (pr.y <= 0 && pr.y > -1 && DM.inArena(pr.x, pr.z))) { explode(room, pr, owner, null); dead = true; break; }
        if (pr.y < -20) { dead = true; break; }
      }
      for (const q of room.players.values()) {
        if (!q.alive || q.id === pr.owner || (owner && sameTeam(room, owner, q))) continue;
        if (pr.tornado) {
          if (Math.hypot(q.st.x - pr.x, q.st.z - pr.z) < pr.r + 0.4 && q.st.y - pr.y < 3 && q.st.y - pr.y > -1) {
            if ((pr.hitAt.get(q.id) || 0) <= room.time) { pr.hitAt.set(q.id, room.time + 0.45); hitPlayer(room, q, owner, pr.dmg, 'vento', { lift: pr }); }
          }
          continue;
        }
        if (segDist(pr.x, pr.y, pr.z, q) >= pr.r + 0.45 + (pr.hb || 0)) continue;
        if (pr.pierce) {
          if (pr.hit.has(q.id)) continue;
          pr.hit.add(q.id);
          hitPlayer(room, q, owner, pr.dmg, pr.el || pr.t, projHitOpts(pr));
          ev(room, ['px', PROJ_IDS.indexOf(pr.t), r2(pr.x), r2(pr.y), r2(pr.z), pr.owner]);
          continue;
        }
        hitPlayer(room, q, owner, pr.dmg, pr.el || pr.t, projHitOpts(pr));
        explode(room, pr, owner, q); dead = true; break;
      }
    }
    if (dead) room.projs.splice(i, 1);
  }
  // meteoros esperando para cair
  for (let i = room.pend.length - 1; i >= 0; i--) {
    const m = room.pend[i];
    if (room.time < m.at) continue;
    room.pend.splice(i, 1);
    const owner = room.players.get(m.owner) || null;
    if (m.k === 'erupt') {
      // espinhos de 14 m: pega quem estiver em cima da área, até bem alto
      for (const q of room.players.values()) {
        if (!q.alive || q.id === m.owner || (owner && sameTeam(room, owner, q))) continue;
        const dx = q.st.x - m.x, dz = q.st.z - m.z, d = Math.hypot(dx, dz);
        if (d < 5.8 && q.st.y - m.y < 15 && q.st.y - m.y > -1.5) hitPlayer(room, q, owner, 28, 'terra', { knock: [d > 0.1 ? dx : 1, d > 0.1 ? dz : 0, 6, 13], stun: 0.5 });
      }
      ev(room, ['boom', 'erupt', r2(m.x), r2(m.y), r2(m.z)]);
      continue;
    }
    for (const q of room.players.values()) {
      if (!q.alive || q.id === m.owner || (owner && sameTeam(room, owner, q))) continue;
      const dx = q.st.x - m.x, dz = q.st.z - m.z, d = Math.hypot(dx, q.st.y + 0.9 - m.y, dz);
      if (d < 5.6) hitPlayer(room, q, owner, Math.round(44 * (1 - d / 4.2 * 0.5)), 'fogo', { knock: [Math.hypot(dx, dz) > 0.1 ? dx : 1, dz, 6, 7.5] });
    }
    ev(room, ['boom', 'meteor', r2(m.x), r2(m.y), r2(m.z)]);
  }
}
function runeLogic(room) {
  room.runes.forEach((r, i) => {
    const R = RUNES[i];
    if (r.at > room.time) return;
    for (const p of room.players.values()) {
      if (!p.alive || Math.hypot(p.st.x - R.x, p.st.z - R.z) > 2.3 || Math.abs(p.st.y - 0.4 - R.y) > 2.3) continue;
      if (R.t === 'vida') { if (p.hp >= p.maxhp) continue; p.hp = Math.min(p.maxhp, p.hp + (R.torre ? 50 : 80)); p.burnUntil = 0; }
      else if (R.t === 'mana') { if (p.mana >= MANA_MAX && room.time >= p.specAt) continue; p.mana = MANA_MAX; p.specAt = Math.min(p.specAt, room.time); }
      else if (R.t === 'voo') { if (p.fastUntil > room.time + 6) continue; p.fastUntil = room.time + 8; }
      else p.powerUntil = room.time + 10;
      r.at = room.time + (R.t === 'vida' ? (R.torre ? 10 : 14) : RUNE_RESPAWN);
      ev(room, ['rune', i, p.id]);
      break;
    }
  });
}

// ---------- entrada do jogador ----------
function moveMul(room, p) {
  const t = room.time;
  if (room.phase !== 'live' || t < p.frozenUntil || t < p.stunUntil) return 0;
  return (t < p.slowUntil ? 0.6 : 1) * (t < p.fastUntil ? 1.35 : 1) * (p.bot ? (DIFFS[room.settings.diff] || DIFFS.normal).spd : 1);
}
function processInput(room, p, inp) {
  p.ack = inp.seq;
  if (Number.isFinite(inp.yaw)) p.yaw = inp.yaw;
  if (Number.isFinite(inp.pitch)) p.pitch = clamp(inp.pitch, -1.25, 1.1);
  p.fl = inp.fl | 0;
  if (!p.alive) return;
  const live = room.phase === 'live';
  const t = room.time, ctl = live && t >= p.frozenUntil && t >= p.stunUntil;
  const mul = moveMul(room, p) * (p.chg > DM.CH_MIN ? 0.8 : 1); // carregando: voa um pouco mais devagar
  const fl = p.fl;
  const i = { f: clamp(+inp.f || 0, -1, 1), s: clamp(+inp.s || 0, -1, 1), j: fl & 1, c: fl & 2, d: fl & 64, yaw: p.yaw, pitch: p.pitch };
  const before = p.st.dc, lp0 = p.st.lp, sp0 = Math.hypot(p.st.vx, p.st.vy, p.st.vz), kt0 = p.st.kt;
  DM.step(p.st, i, { mul, dcd: ELEMENTS[p.el].dash });
  if (before <= 0 && p.st.dc > 0) { ev(room, ['dash', p.id]); p.dodgeUntil = t + 0.32; }
  if (p.st.rg) ev(room, ['ring', p.id, p.st.rg - 1]);
  // empurrado com força contra parede ou chão: esborracha
  if (kt0 > 0 && sp0 > 8 && sp0 - Math.hypot(p.st.vx, p.st.vy, p.st.vz) > 6 && t > (p.slamAt || 0) && live) {
    p.slamAt = t + 0.8; p.st.kt = 0;
    const by = p.lastHitBy && t - p.lastHitAt < 2 ? room.players.get(p.lastHitBy) : null;
    hitPlayer(room, p, by, Math.round(8 + sp0 * 0.8), by ? by.el : 'terra', { slam: 1, stun: 0.5 });
  }
  if (!lp0 && p.st.lp) ev(room, ['pad', p.id]);
  if (!ctl) { p.prevSpec = !!(fl & 16); p.prevDef = !!(fl & 4); if (!(fl & 8)) p.chg = 0; return; }
  // ataque: toque = tiro normal; segurar e soltar = tiro carregado
  if (fl & 8) p.chg += DT;
  else if (p.chg > 0) {
    const k = DM.chargeK(p.chg); p.chg = 0;
    if (!castBasic(room, p, k) && p.nextBasic - t < 0.3) p.fireQ = k;
  }
  if (p.fireQ >= 0 && t >= p.nextBasic) { castBasic(room, p, p.fireQ); p.fireQ = -1; }
  if ((fl & 16) && !p.prevSpec) castSpecial(room, p);
  p.prevSpec = !!(fl & 16);
  if ((fl & 4) && !p.prevDef) castDef(room, p);
  p.prevDef = !!(fl & 4);
}

// ---------- robôs ----------
function visible(room, b, q) {
  const ex = b.st.x, ey = b.st.y + 1.6, ez = b.st.z;
  const dx = q.st.x - ex, dy = q.st.y + 1.1 - ey, dz = q.st.z - ez, d = Math.hypot(dx, dy, dz);
  if (d < 0.01) return true;
  return DM.rayWorld(ex, ey, ez, dx / d, dy / d, dz / d, d) >= d - 0.1;
}
function botThink(room, b) {
  const ai = b.ai, D = DIFFS[room.settings.diff] || DIFFS.normal;
  const inp = { seq: ++b.botSeq, f: 0, s: 0, fl: 0, yaw: b.yaw, pitch: b.pitch };
  if (!b.alive || room.phase !== 'live') { b.q.push(inp); return; }
  const s = b.st, E = ELEMENTS[b.el], t = room.time;
  if (room.tick % 3 === 0 || !ai.tid) {
    let best = null, bs = 1e9;
    for (const q of room.players.values()) {
      if (!q.alive || sameTeam(room, b, q)) continue;
      const d = Math.hypot(q.st.x - s.x, q.st.y - s.y, q.st.z - s.z);
      if (d > 60) continue;
      const fov = Math.abs(angDiff(yawTo(q.st.x - s.x, q.st.z - s.z), b.yaw)) < 1.5 || d < 8 || (ai.alertId === q.id && t - ai.alertAt < 2.5) || ai.tid === q.id;
      if (!fov || !visible(room, b, q)) continue;
      let sc = d + q.hp * 0.05 - (ai.alertId === q.id ? 6 : 0);
      if (!q.bot && room.settings.diff !== 'dificil') { let n = 0; for (const o of room.players.values()) if (o.bot && o !== b && o.ai.tid === q.id) n++; sc += 6 + n * 12; }
      if (sc < bs) { bs = sc; best = q; }
    }
    if (best && best.id !== ai.tid) { ai.tid = best.id; ai.reactUntil = t + D.react * (0.7 + Math.random() * 0.6); ai.err = [(Math.random() - 0.5) * 2, (Math.random() - 0.5), (Math.random() - 0.5) * 2]; }
    if (!best && ai.tid) { const q = room.players.get(ai.tid); if (q && q.alive) ai.lastSeen = { x: q.st.x, y: q.st.y, z: q.st.z, t }; ai.tid = null; ai.aimT = null; }
  }
  const tgt = ai.tid ? room.players.get(ai.tid) : null;
  let mx = 0, my = 0, mz = 0, wantYaw = null, wantPitch = -0.05, wantFire = false, spec = false, def = false, dash = false;
  if (!ai.altAt || t > ai.altAt) { ai.alt = -2 + Math.random() * 4; ai.altAt = t + 2 + Math.random() * 3; }
  const hurt = ai.hurtAt && t - ai.hurtAt < 0.4;
  if (tgt && tgt.alive) {
    const dx = tgt.st.x - s.x, dz = tgt.st.z - s.z, dh = Math.hypot(dx, dz) || 0.01, dy = tgt.st.y - s.y, d3 = Math.hypot(dh, dy);
    const spd = E.basic.kind === 'zap' ? 1e9 : E.basic.spd, tt = d3 / spd;
    const k = D.lead;
    let px = tgt.st.x + tgt.st.vx * tt * k, pz = tgt.st.z + tgt.st.vz * tt * k, py = tgt.st.y + 1.0 + tgt.st.vy * tt * k;
    if (E.basic.grav) py += 0.5 * E.basic.grav * tt * tt;
    const e = ai.err || [0, 0, 0], es = D.err * (0.4 + d3 * 0.04);
    ai.aimT = [px + e[0] * es, py + e[1] * es, pz + e[2] * es];
    if (ai.err) for (let j = 0; j < 3; j++) ai.err[j] *= 0.985;
    const hx = px - s.x, hz = pz - s.z;
    wantYaw = yawTo(hx, hz); wantPitch = Math.atan2(py - (s.y + 1.6), Math.hypot(hx, hz));
    const facing = Math.abs(angDiff(wantYaw, b.yaw)) < 0.3;
    if (t > ai.reactUntil && facing) wantFire = d3 < (E.basic.kind === 'zap' ? E.basic.range : E.basic.spd * E.basic.life * 0.95);
    if (b.mana >= E.spec.mana && t >= b.specAt && t > ai.reactUntil && Math.random() < D.spec * 3) {
      if (b.el === 'fogo' && d3 < 34) spec = true;
      else if (b.el === 'gelo' && d3 < 4.8) spec = true;
      else if (b.el === 'raio' && d3 < 30 && Math.abs(angDiff(wantYaw, b.yaw)) < 0.12) spec = true;
      else if (b.el === 'terra' && d3 < 30 && tgt.st.y - groundY(tgt.st.x, tgt.st.z) < 12 && facing) spec = true;
      else if (b.el === 'vento' && dh < 16 && Math.abs(dy) < 3) spec = true;
    }
    if (b.mana >= E.def.mana && t >= b.defAt && t > ai.reactUntil && !spec && Math.random() < D.spec * 4) {
      if (b.el === 'fogo' && d3 < 15 && facing) def = true;
      else if (b.el === 'gelo' && hurt && b.hp < b.maxhp * 0.75) def = true;
      else if (b.el === 'raio' && hurt && Math.random() < 0.5) def = true;
      else if (b.el === 'terra' && hurt && d3 > 8 && facing) def = true;
      else if (b.el === 'vento' && d3 < 9 && facing) def = true;
    }
    const pref = b.el === 'gelo' || b.el === 'terra' ? 6 : 14;
    if (d3 > pref + 4) { mx = dx / dh; mz = dz / dh; }
    else if (d3 < pref - 4) { mx = -dx / dh * 0.8; mz = -dz / dh * 0.8; }
    if (!ai.strafeAt || t > ai.strafeAt) { ai.strafeDir = Math.random() < 0.5 ? -1 : 1; ai.strafeV = (Math.random() - 0.5) * 1.2; ai.strafeAt = t + 0.5 + Math.random() * 0.9; }
    mx += (-dz / dh) * ai.strafeDir * 0.85; mz += (dx / dh) * ai.strafeDir * 0.85;
    my = clamp((clamp(tgt.st.y + ai.alt, 1.5, 13) - s.y) / 3, -1, 1) + ai.strafeV;
    if (hurt && !ai.dashTried) { ai.dashTried = 1; dash = Math.random() < D.dodge; }
    // magia vindo na direção dele: tenta o desvio perfeito
    if (!dash && s.dc <= 0 && room.tick % 2 === 0) for (const pr of room.projs) {
      if (pr.owner === b.id || pr.tornado) continue;
      const rx = s.x - pr.x, ry = s.y + 1 - pr.y, rz = s.z - pr.z, L = Math.hypot(rx, ry, rz), sp = Math.hypot(pr.vx, pr.vy, pr.vz) || 1;
      if (L < 7 && (rx * pr.vx + ry * pr.vy + rz * pr.vz) / (L * sp) > 0.9 && Math.random() < D.dodge * 0.5) { dash = true; break; }
    }
    if (ai.hurtAt && t - ai.hurtAt > 0.4) ai.dashTried = 0;
  } else {
    let g = null;
    const life = RUNES.findIndex((r, i) => r.t === 'vida' && room.runes[i].at <= t);
    if (b.hp < b.maxhp * 0.5 && life >= 0) g = { x: RUNES[life].x, y: RUNES[life].y + 0.6, z: RUNES[life].z };
    else if (ai.lastSeen && t - ai.lastSeen.t < 5) g = ai.lastSeen;
    else {
      let best = null, bd = 1e9;
      for (const q of room.players.values()) if (q.alive && !sameTeam(room, b, q)) { const d = Math.hypot(q.st.x - s.x, q.st.z - s.z); if (d < bd) { bd = d; best = q; } }
      if (best) g = { x: best.st.x, y: clamp(best.st.y + ai.alt, 1.5, 13), z: best.st.z };
      else { if (!ai.roam || t > ai.roamAt) { const a = Math.random() * 6.28, r = Math.random() * 34; ai.roam = { x: Math.cos(a) * r, y: 2 + Math.random() * 9, z: Math.sin(a) * r }; ai.roamAt = t + 6; } g = ai.roam; }
    }
    const dx = g.x - s.x, dz = g.z - s.z, d = Math.hypot(dx, dz) || 1;
    if (d > 0.6) { mx = dx / d; mz = dz / d; wantYaw = yawTo(dx, dz); }
    my = clamp((g.y - s.y) / 2.5, -1, 1);
  }
  // preso numa coluna ou parede: sobe por cima
  if (!ai.chkAt || t > ai.chkAt) {
    if (ai.chkPos && (mx || mz) && Math.hypot(s.x - ai.chkPos[0], s.z - ai.chkPos[1]) < 0.5) ai.upUntil = t + 0.8;
    ai.chkPos = [s.x, s.z]; ai.chkAt = t + 0.6;
  }
  if (ai.upUntil && t < ai.upUntil) my = 1;
  // longe demais do templo: volta
  const cd = Math.hypot(s.x, s.z);
  if (cd > 48) { const w = clamp((cd - 48) / 6, 0, 1); mx = mx * (1 - w) - s.x / cd * w * 1.5; mz = mz * (1 - w) - s.z / cd * w * 1.5; }
  if (wantYaw !== null) { const dyw = angDiff(wantYaw, b.yaw), m = D.turn * DT; b.yaw += clamp(dyw, -m, m); }
  const dp = wantPitch - b.pitch, mp = D.turn * DT * 0.7;
  b.pitch += clamp(dp, -mp, mp);
  const ml = Math.hypot(mx, mz);
  if (ml > 0.01) {
    mx /= Math.max(1, ml); mz /= Math.max(1, ml);
    const sy = Math.sin(b.yaw), cy = Math.cos(b.yaw);
    inp.f = mx * -sy + mz * -cy;
    inp.s = mx * cy + mz * -sy;
  }
  // a frente já sobe/desce com a mira: o resto vai nos botões de subir e descer
  const need = my - Math.sin(b.pitch) * inp.f * 0.9;
  const up = need > 0.3, down = need < -0.3;
  // atirar: toque rápido ou segurar para carregar
  let fire = false;
  if (ai.chg) {
    if (t >= ai.chgUntil || !tgt) ai.chg = 0; else fire = true;
  } else if (wantFire && t >= b.nextBasic - 0.05) {
    const dist = tgt ? Math.hypot(tgt.st.x - s.x, tgt.st.y - s.y, tgt.st.z - s.z) : 0;
    if (!ai.tapPrev && dist > 11 && Math.random() < 0.3) { ai.chg = 1; ai.chgUntil = t + 0.7 + Math.random() * 0.6; fire = true; }
    else fire = !ai.tapPrev;
  }
  ai.tapPrev = fire;
  inp.yaw = b.yaw; inp.pitch = b.pitch;
  inp.fl = (up ? 1 : 0) | (down ? 2 : 0) | (def ? 4 : 0) | (fire ? 8 : 0) | (spec ? 16 : 0) | (dash ? 64 : 0);
  b.q.push(inp);
}

// ---------- laço principal ----------
function tick(room) {
  room.tick++; room.time += DT;
  if (room.phase === 'lobby') return;
  const t = room.time;
  // paredes de pedra desta sala (o código de movimento é o mesmo para todas as salas)
  if (!room.walls) room.walls = [];
  for (let i = room.walls.length - 1; i >= 0; i--) if (t >= room.walls[i].until) { ev(room, ['boom', 'wallgone', r2(room.walls[i].x), r2(room.walls[i].y), r2(room.walls[i].z)]); room.walls.splice(i, 1); }
  DM.DYN.length = 0;
  for (const w of room.walls) for (const bx of w.boxes) DM.DYN.push(bx);
  for (const p of room.players.values()) if (p.bot) botThink(room, p);
  for (const p of room.players.values()) {
    if (p.q.length > 45) p.q.splice(0, p.q.length - 45);
    const n = Math.min(p.q.length, p.bot ? 1 : (p.q.length > 6 ? 6 : 2));
    for (let k = 0; k < n; k++) processInput(room, p, p.q.shift());
    if (room.phase !== 'live') continue;
    if (p.alive) {
      p.mana = Math.min(MANA_MAX, p.mana + MANA_REGEN * DT);
      if (t < p.burnUntil && t >= p.burnNext) { p.burnNext = t + 0.5; hitPlayer(room, p, room.players.get(p.burnBy) || null, 4, 'fogo', { dot: true }); }
    } else if (p.connected && p.respawnAt && t >= p.respawnAt) { p.respawnAt = 0; spawnPlayer(room, p); pushState(room); }
  }
  if (room.phase === 'live') {
    projLogic(room);
    runeLogic(room);
    if (t >= room.phaseEnd) endMatch(room);
  }
  snapshot(room);
}
function snapshot(room) {
  if (room.tick % 3 === 0) return; // 20 atualizações por segundo
  const t = room.time, ps = [];
  for (const p of room.players.values()) {
    if (!p.connected && !p.alive) continue;
    const s = p.st;
    const fl = (p.alive ? 1 : 0) | (t < p.burnUntil ? 2 : 0) | (t < p.frozenUntil ? 4 : 0) | (t < p.slowUntil ? 8 : 0) | (t < p.stunUntil ? 16 : 0) | (t - p.spawnAt < PROTECT ? 32 : 0) | (t < p.powerUntil ? 64 : 0) | (s.dt > 0 ? 128 : 0) | 256 | (p.shield > 0 && t < p.shieldUntil ? 512 : 0) | (t < p.fastUntil ? 1024 : 0) | (p.chg > DM.CH_MIN ? 2048 : 0);
    ps.push([p.id, r2(s.x), r2(s.y), r2(s.z), r2(p.yaw), r2(p.pitch), fl, EL_IDS.indexOf(p.el), p.team, Math.max(0, Math.round(p.hp)), p.maxhp]);
  }
  const common = {
    t: 's', k: room.tick, ph: room.phase, tl: r2(Math.max(0, room.phaseEnd - t)), sc: room.scores, p: ps, e: room.events,
    pr: (room.projs || []).map((q) => [q.id, PROJ_IDS.indexOf(q.t), r2(q.x), r2(q.y), r2(q.z), q.owner, r2(q.k || 0)]),
    wl: (room.walls || []).map((w) => [w.id, r2(w.x), r2(w.y), r2(w.z), r2(w.yaw), w.mask, r2(Math.max(0, w.until - t)), w.owner, r2(w.h)]),
    ru: (room.runes || []).map((r) => (r.at <= t ? 1 : 0))
  };
  for (const p of room.players.values()) {
    if (p.bot || !p.connected) continue;
    const s = p.st;
    const ctl = t >= p.frozenUntil && t >= p.stunUntil;
    common.me = {
      ack: p.ack, st: [r3(s.x), r3(s.y), r3(s.z), r3(s.vx), r3(s.vy), r3(s.vz), s.g, r3(s.dc), r3(s.dt), r3(s.kt), r3(s.fl), r3(s.fc), s.lp, r3(s.bt || 0), r3(s.rc || 0)],
      hp: Math.max(0, Math.round(p.hp)), mx: p.maxhp, mn: Math.round(p.mana), al: p.alive ? 1 : 0, el: EL_IDS.indexOf(p.el),
      nb: r2(Math.max(0, p.nextBasic - t)), sp: r2(Math.max(0, p.specAt - t)), df: r2(Math.max(0, p.defAt - t)), em: p.empower > t ? 1 : 0, sh: p.shield > 0 && t < p.shieldUntil ? Math.round(p.shield) : 0, fs: r2(Math.max(0, p.fastUntil - t)), ra: !p.alive && p.respawnAt ? r2(Math.max(0, p.respawnAt - t)) : 0,
      mu: moveMul(room, p), pw: r2(Math.max(0, p.powerUntil - t))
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
      room = { code: rcode(), hostId: null, players: new Map(), phase: 'lobby', settings: { mode: 'ffa', diff: 'normal', kills: 15, minutes: 8, botEl: 'mix' }, tick: 0, time: 0, phaseEnd: 0, scores: [0, 0], events: [], result: null, projs: [], pend: [], projSeq: 0, runes: RUNES.map(() => ({ at: 0 })) };
      rooms.set(room.code, room);
      p = addPlayer(room, ws, m.name, false, undefined, m.el); room.hostId = p.id;
    } else {
      room = rooms.get(String(m.room || '').toUpperCase().trim());
      if (!room) return send(ws, { t: 'err', msg: 'Sala não encontrada. Confira o código.', gone: true });
      const old = m.token ? plist(room).find((q) => q.token === m.token && !q.bot) : null;
      if (old) { p = old; clearTimeout(p.rm); p.ws = ws; p.connected = true; p.q = []; if (room.phase === 'live' && !p.alive) p.respawnAt = room.time + 1; }
      else {
        if (room.players.size >= MAX_PLAYERS) return send(ws, { t: 'err', msg: 'Sala cheia (máximo 12).' });
        p = addPlayer(room, ws, m.name, false, undefined, m.el);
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
      for (const x of m.a.slice(-10)) {
        if (!Array.isArray(x)) continue;
        const seq = x[0] | 0;
        if (seq <= p.lastSeq) continue;
        p.lastSeq = seq;
        p.q.push({ seq, f: +x[1] || 0, s: +x[2] || 0, fl: x[3] | 0, yaw: +x[4], pitch: +x[5] });
      }
      break;
    }
    case 'elem': {
      const el = String(m.el || '');
      if (!ELEMENTS[el]) return;
      if (room.phase === 'lobby' || !p.alive) { p.el = el; p.nextEl = null; } else p.nextEl = el === p.el ? null : el;
      pushState(room); break;
    }
    case 'settings':
      if (!host || room.phase !== 'lobby') return;
      if (MODES[m.mode]) { room.settings.mode = m.mode; room.settings.kills = m.mode === 'tdm' ? 30 : 15; }
      if (DIFFS[m.diff]) room.settings.diff = m.diff;
      if (m.botEl === 'mix' || m.botEl === 'fixo') room.settings.botEl = m.botEl;
      if (m.kills !== undefined) room.settings.kills = clamp(parseInt(m.kills, 10) || 15, 3, 200);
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
      const b = addPlayer(room, null, BOT_NAMES.find((n) => !used.has(n)) || 'Monge ' + rid(2), true, m.team === 1 ? 1 : m.team === 0 ? 0 : undefined, randEl());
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
      if (ps.length < 2) return send(ws, { t: 'err', msg: 'Precisa de pelo menos 2 monges (use + Robô para testar).' });
      if (room.settings.mode === 'tdm') { const c = [0, 0]; for (const q of ps) c[q.team]++; if (!c[0] || !c[1]) return send(ws, { t: 'err', msg: 'Sol e Lua precisam de pelo menos 1 monge cada (use + Robô).' }); }
      startMatch(room); break;
    }
    case 'tolobby':
      if (host && room.phase !== 'lobby') { room.phase = 'lobby'; room.result = null; room.projs = []; room.pend = []; for (const q of room.players.values()) q.alive = false; pushState(room); }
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
    p.connected = false; p.alive = false;
    ensureHost(room); pushState(room);
    clearTimeout(p.rm);
    p.rm = setTimeout(() => { if (!p.connected && rooms.has(room.code)) removePlayer(room, p); }, room.phase === 'lobby' ? 15000 : 120000);
  });
});
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch {} } }, 25000);

server.listen(PORT, () => console.log(`DUELO DOS MONGES rodando em http://localhost:${PORT}`));
module.exports = { findPath, blocked };
