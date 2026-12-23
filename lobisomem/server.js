'use strict';
/**
 * LUA CHEIA — servidor do jogo "quem é o lobisomem?" na ilha.
 * Salas com código, papéis secretos, tarefas, dia/noite, ataques, reuniões, votação e robôs.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const LC = require('./shared');
const { TASKS, TASK_R, FIRE, HUTS, W, H, PR } = LC;

const PORT = process.env.PORT || 3003;
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/manifest+json' };
const EXTRA = { '/shared.js': path.join(__dirname, 'shared.js'), '/three.min.js': path.join(__dirname, 'node_modules', 'three', 'build', 'three.min.js') };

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
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });

// ---------- utilidades ----------
const DT = 1 / 15;
const rooms = new Map();
const MAX_PLAYERS = 12;
const DAY_LEN = 55, NIGHT_LEN = 35;
const KILL_R = 95, REPORT_R = 160, BELL_R = 175;
const VIS = { day: 520, night: 250, wolfNight: 420 };
const rid = (n) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
const rcode = () => { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ'; for (;;) { const c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''); if (!rooms.has(c)) return c; } };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const plist = (room) => [...room.players.values()];
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const BOT_NAMES = ['Biscoito', 'Pipoca', 'Tico', 'Nina', 'Bolota', 'Juca', 'Mel', 'Pingo', 'Fumaça', 'Kiwi', 'Lili', 'Tatu'];
const isWolf = (p) => p.role === 'lobo';
const MON = { lobo: { one: 'lobisomem', many: 'lobisomens' }, vampiro: { one: 'vampiro', many: 'vampiros' } };

function placeName(x, y) {
  const h = LC.hutAt(x, y); if (h) return (h.art ? h.art + ' ' : h.id === 'armazem' ? 'no ' : 'na ') + h.name;
  if (Math.hypot(x - FIRE[0], y - FIRE[1]) < 300) return 'na fogueira';
  let best = null, bd = 1e9;
  for (const t of TASKS) { const d = Math.hypot(x - t.x, y - t.y); if (d < bd) { bd = d; best = t.place; } }
  return bd < 450 ? best : 'no mato';
}

function sanitizeLook(l, room, self) {
  l = l && typeof l === 'object' ? l : {};
  const look = {
    color: clamp(l.color | 0, 0, LC.COLORS.length - 1),
    skin: clamp(l.skin | 0, 0, LC.SKINS.length - 1),
    hair: clamp(l.hair | 0, 0, LC.HAIRS.length - 1),
    hs: clamp(l.hs | 0, 0, LC.HAIR_STYLES.length - 1),
    hat: clamp(l.hat | 0, 0, LC.HATS.length - 1)
  };
  if (room) { // cor única na sala
    const used = new Set(plist(room).filter((q) => q !== self && q.look).map((q) => q.look.color));
    if (used.has(look.color)) { for (let i = 0; i < LC.COLORS.length; i++) if (!used.has(i)) { look.color = i; break; } }
  }
  return look;
}
function randomLook() {
  return { color: 0, skin: Math.floor(Math.random() * LC.SKINS.length), hair: Math.floor(Math.random() * LC.HAIRS.length), hs: Math.floor(Math.random() * LC.HAIR_STYLES.length), hat: Math.floor(Math.random() * LC.HATS.length) };
}

// ---------- navegação dos robôs (grade de 25 px + A*) ----------
const CS = 25, GX = Math.ceil(W / CS), GY = Math.ceil(H / CS);
const blocked = new Uint8Array(GX * GY);
for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {
  const x = i * CS + CS / 2, y = j * CS + CS / 2;
  if (!LC.walkable(x, y)) { blocked[j * GX + i] = 1; continue; }
  const p = LC.pushOut(x, y, PR + 3);
  if (Math.abs(p[0] - x) > 0.5 || Math.abs(p[1] - y) > 0.5) blocked[j * GX + i] = 1;
}
const cellOf = (x, y) => [clamp(Math.floor(x / CS), 0, GX - 1), clamp(Math.floor(y / CS), 0, GY - 1)];
function freeCell(i, j) {
  if (!blocked[j * GX + i]) return [i, j];
  for (let r = 1; r < 10; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
    const a = i + di, b = j + dj;
    if (a >= 0 && b >= 0 && a < GX && b < GY && !blocked[b * GX + a]) return [a, b];
  }
  return [i, j];
}
function lineFree(x0, y0, x1, y1) {
  const d = Math.hypot(x1 - x0, y1 - y0), n = Math.ceil(d / 10);
  for (let k = 1; k <= n; k++) {
    const t = k / n, [i, j] = cellOf(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
    if (blocked[j * GX + i]) return false;
  }
  return true;
}
function findPath(sx, sy, tx, ty) {
  const [si, sj] = freeCell(...cellOf(sx, sy)), [ti, tj] = freeCell(...cellOf(tx, ty));
  const N = GX * GY, start = sj * GX + si, goal = tj * GX + ti;
  const g = new Float32Array(N).fill(1e9), from = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
  const heap = []; // [f, idx]
  const push = (f, i) => { heap.push([f, i]); let c = heap.length - 1; while (c > 0) { const pp = (c - 1) >> 1; if (heap[pp][0] <= heap[c][0]) break; [heap[pp], heap[c]] = [heap[c], heap[pp]]; c = pp; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
  const hh = (i) => { const dx = Math.abs(i % GX - ti), dy = Math.abs(((i / GX) | 0) - tj); return Math.max(dx, dy) + 0.414 * Math.min(dx, dy); };
  g[start] = 0; push(hh(start), start);
  let found = false, iter = 0;
  while (heap.length && iter++ < 150000) {
    const [, cur] = pop();
    if (cur === goal) { found = true; break; }
    if (closed[cur]) continue; closed[cur] = 1;
    const ci = cur % GX, cj = (cur / GX) | 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue;
      const ni = ci + di, nj = cj + dj;
      if (ni < 0 || nj < 0 || ni >= GX || nj >= GY) continue;
      const n = nj * GX + ni;
      if (blocked[n] || closed[n]) continue;
      if (di && dj && (blocked[cj * GX + ni] || blocked[nj * GX + ci])) continue;
      const ng = g[cur] + (di && dj ? 1.414 : 1);
      if (ng < g[n]) { g[n] = ng; from[n] = cur; push(ng + hh(n), n); }
    }
  }
  if (!found) return null;
  const pts = [];
  for (let c = goal; c !== -1 && c !== start; c = from[c]) pts.push([(c % GX) * CS + CS / 2, ((c / GX) | 0) * CS + CS / 2]);
  pts.reverse();
  pts.push([tx, ty]);
  // suaviza: pula pontos com linha livre
  const out = []; let cx = sx, cy = sy, k = 0;
  while (k < pts.length) {
    let far = k;
    for (let m = pts.length - 1; m > k; m--) if (lineFree(cx, cy, pts[m][0], pts[m][1])) { far = m; break; }
    out.push(pts[far]); cx = pts[far][0]; cy = pts[far][1]; k = far + 1;
  }
  return out;
}

// ---------- jogadores e salas ----------
function addPlayer(room, ws, name, bot) {
  const nm = String(name || 'Jogador').replace(/[<>]/g, '').trim().slice(0, 14) || 'Jogador';
  const p = {
    id: rid(6), token: rid(16), name: nm, ws, connected: true, bot: !!bot,
    look: null, x: FIRE[0], y: FIRE[1] + 170, d: 1, a: 0, m: 0, alive: true, role: 'vila', tasks: [],
    killReadyAt: 0, bellUsed: false, taskStart: null, ep: 0, lastPosT: 0, revealed: false, ai: null, votedFor: null
  };
  room.players.set(p.id, p);
  return p;
}
function ensureHost(room) {
  const h = room.players.get(room.hostId);
  if (h && h.connected && !h.bot) return;
  const n = plist(room).find((q) => q.connected && !q.bot);
  room.hostId = n ? n.id : null;
}
function removePlayer(room, p) {
  room.players.delete(p.id);
  if (!plist(room).some((q) => !q.bot)) { rooms.delete(room.code); return; }
  ensureHost(room);
  if (inGame(room)) checkWin(room);
  pushState(room);
}
const inGame = (room) => ['roles', 'play', 'meeting', 'eject'].includes(room.phase);

function visRange(room, p) {
  if (!p.alive) return 99999;
  if (!room.night) return VIS.day;
  return isWolf(p) ? VIS.wolfNight : VIS.night;
}
function canSee(room, a, b) {
  if (!a.alive) return true;
  return dist(a, b) <= visRange(room, a) && LC.sameSpace(a.x, a.y, b.x, b.y);
}

function spawnRing(room) {
  const ps = plist(room).filter((q) => q.alive);
  ps.forEach((q, i) => {
    const a = (i / Math.max(1, ps.length)) * Math.PI * 2 + 0.3;
    q.x = FIRE[0] + Math.cos(a) * 165; q.y = FIRE[1] + Math.sin(a) * 120;
    q.d = Math.cos(a) > 0 ? -1 : 1; q.a = Math.atan2(-Math.cos(a), -Math.sin(a)); q.m = 0; q.ep++;
    if (q.ai) { q.ai.path = null; q.ai.waitUntil = room.time + 1 + Math.random() * 2; q.ai.mode = 'idle'; q.ai.report = null; }
    send(q.ws, { t: 'tp', x: q.x, y: q.y, ep: q.ep });
  });
}

function startMatch(room) {
  const ps = plist(room).filter((q) => q.connected);
  room.small = room.settings.small === 'on' || (room.settings.small === 'auto' && ps.length <= 4);
  const nW = room.small ? 1 : clamp(room.settings.wolves, 1, Math.max(1, Math.floor((ps.length - 1) / 2.5)));
  room.killCd = Math.round(room.settings.killCd * (room.small ? 1.4 : 1));
  shuffle(ps);
  ps.forEach((q, i) => {
    q.role = i < nW ? 'lobo' : 'vila';
    q.alive = true; q.revealed = false; q.bellUsed = false; q.taskStart = null; q.votedFor = null;
    q.tasks = shuffle(TASKS.map((t) => t.id)).slice(0, room.settings.tasks).map((id) => ({ id, done: false }));
    q.killReadyAt = 12; q.power = null; q.powerUsed = false; q.powerReadyAt = 20; q.shield = false; q.visions = [];
    if (q.bot) q.ai = { path: null, goal: null, mode: 'idle', waitUntil: 2 + Math.random() * 2, seen: {}, witness: null, sus: {}, lastMove: 0, lx: 0, ly: 0, chatPlan: [], report: null };
  });
  for (const q of plist(room)) if (!q.connected) { q.alive = false; q.role = 'vila'; q.tasks = []; q.revealed = true; q.power = null; }
  room.specialOn = !!room.settings.special && ps.length >= 5;
  if (room.specialOn) { const vil = shuffle(ps.filter((q) => q.role === 'vila')); const pw = ['cura', 'vidente', 'guarda']; for (let i = 0; i < Math.min(pw.length, vil.length - 1); i++) vil[i].power = pw[i]; }
  room.time = 0; room.phase = 'roles'; room.phaseEnd = 4.5;
  room.bodies = []; room.night = false; room.cycleEnd = 4.5 + DAY_LEN; room.nightCalled = false; room.dayStart = 4.5;
  room.meeting = null; room.eject = null; room.result = null; room.playStart = 4.5;
  room.chat = [];
  spawnRing(room);
  pushState(room);
}

function taskProgress(room) {
  let tot = 0, done = 0;
  for (const q of room.players.values()) if (q.role === 'vila') for (const t of q.tasks) { tot++; if (t.done) done++; }
  return tot ? done / tot : 0;
}

function checkWin(room) {
  if (!['play', 'meeting', 'eject', 'roles'].includes(room.phase)) return false;
  const alive = plist(room).filter((q) => q.alive);
  const wolves = alive.filter(isWolf).length, vila = alive.length - wolves;
  let winner = null, why = '';
  const mon = MON[room.settings.monster];
  if (plist(room).filter(isWolf).length && wolves === 0) { winner = 'vila'; why = 'Todos os ' + mon.many + ' foram descobertos!'; }
  else if (wolves > 0 && (room.small ? vila === 0 : wolves >= vila)) { winner = 'lobo'; why = 'Os ' + mon.many + ' dominaram a ilha!'; }
  else if (taskProgress(room) >= 1) { winner = 'vila'; why = 'A vila terminou todas as tarefas!'; }
  if (!winner) return false;
  room.phase = 'end'; room.phaseEnd = room.time + 12; room.meeting = null;
  room.result = { winner, why, wolves: plist(room).filter(isWolf).map((q) => q.id) };
  pushState(room);
  return true;
}

// ---------- ações ----------
function doKill(room, k, v) {
  if (room.phase !== 'play' || !k.alive || !isWolf(k) || !v.alive || isWolf(v)) return false;
  if (room.time < k.killReadyAt) return false;
  if (room.settings.nightOnly && !room.night) return false;
  if (dist(k, v) > KILL_R + 15 || !LC.sameSpace(k.x, k.y, v.x, v.y)) return false;
  if (v.shield) { // o guarda protegeu
    v.shield = false; k.killReadyAt = room.time + Math.round(room.killCd * 0.5);
    send(k.ws, { t: 'blocked' }); send(v.ws, { t: 'saved' });
    for (const q of room.players.values()) if (q.power === 'guarda' && q.guarded === v.id) { send(q.ws, { t: 'guardok', id: v.id }); q.guarded = null; }
    pushState(room); return false;
  }
  v.alive = false; v.taskStart = null; v.shield = false;
  if (v.ai) { v.ai.killedBy = k.id; v.ai.path = null; v.ai.mode = 'idle'; v.ai.report = null; v.ai.waitUntil = room.time + 2; v.m = 0; }
  room.bodies.push({ id: v.id, x: Math.round(v.x), y: Math.round(v.y), at: room.time });
  k.killReadyAt = room.time + room.killCd;
  send(v.ws, { t: 'killed', by: k.id });
  send(k.ws, { t: 'kok', v: v.id });
  for (const q of room.players.values()) {
    if (!q.alive || q === k) continue;
    if (q.bot && canSee(room, q, k)) q.ai.witness = { id: k.id, v: v.id };
    if (!q.bot && dist(q, v) < visRange(room, q)) send(q.ws, { t: 'sfx', s: 'scream' });
  }
  if (!checkWin(room)) pushState(room);
  return true;
}

const POWER_R = 160;
const POWER_CD = { vidente: 45, guarda: 40 };
function usePower(room, p, targetId) {
  if (room.phase !== 'play' || !p.alive || !p.power || !room.specialOn) return false;
  if (p.power === 'cura') {
    if (p.powerUsed) return false;
    const body = room.bodies.find((b) => (!targetId || b.id === targetId) && Math.hypot(b.x - p.x, b.y - p.y) < POWER_R && LC.sameSpace(p.x, p.y, b.x, b.y));
    if (!body) return false;
    const v = room.players.get(body.id); if (!v) return false;
    room.bodies = room.bodies.filter((b) => b !== body);
    v.alive = true; v.revealed = false; v.x = body.x; v.y = body.y; v.ep++; v.shield = false;
    if (v.ai) { v.ai.path = null; v.ai.mode = 'idle'; v.ai.waitUntil = room.time + 1.5; v.ai.report = null; }
    send(v.ws, { t: 'tp', x: v.x, y: v.y, ep: v.ep }); send(v.ws, { t: 'revived', by: p.id });
    send(p.ws, { t: 'powok', what: 'cura', id: v.id });
    p.powerUsed = true; pushState(room); return true;
  }
  if (room.time < p.powerReadyAt) return false;
  const t = room.players.get(String(targetId || ''));
  if (!t || t === p || !t.alive || dist(p, t) > POWER_R + 20 || !LC.sameSpace(p.x, p.y, t.x, t.y)) return false;
  if (p.power === 'vidente') {
    p.visions = p.visions.filter((x) => x.id !== t.id); p.visions.push({ id: t.id, wolf: isWolf(t) });
    if (p.ai) { if (isWolf(t)) p.ai.knownWolf = t.id; else p.ai.cleared = Object.assign(p.ai.cleared || {}, { [t.id]: 1 }); }
    send(p.ws, { t: 'powok', what: 'vidente', id: t.id, wolf: isWolf(t) });
  } else if (p.power === 'guarda') {
    for (const q of room.players.values()) if (q.id === p.guarded) q.shield = false;
    t.shield = true; p.guarded = t.id;
    send(p.ws, { t: 'powok', what: 'guarda', id: t.id });
  }
  p.powerReadyAt = room.time + POWER_CD[p.power];
  pushState(room); return true;
}
function startMeeting(room, by, body) {
  if (room.phase !== 'play') return;
  for (const q of room.players.values()) { q.taskStart = null; q.votedFor = null; if (!q.alive) q.revealed = true; }
  const bodyP = body ? room.players.get(body.id) : null;
  room.meeting = {
    by: by.id, body: bodyP ? bodyP.id : null, where: body ? placeName(body.x, body.y) : 'fogueira', bodyPos: body ? [body.x, body.y, body.at] : null,
    stage: 'talk', votes: {}
  };
  room.chat = [];
  room.phase = 'meeting'; room.phaseEnd = room.time + room.settings.talk; room.botGate = room.time + 2;
  room.bodies = [];
  // robôs planejam o que vão dizer e em quem votar (antes de irem para a fogueira)
  for (const q of room.players.values()) if (q.bot && q.ai) { q.ai.chatPlan = []; q.ai.said = 0; q.ai.told = []; }
  for (const q of room.players.values()) if (q.bot && q.alive) planBotMeeting(room, q);
  // fantasmas dos robôs param de andar (antes ficavam andando no lugar a reunião toda)
  for (const q of room.players.values()) if (q.bot && !q.alive) { q.m = 0; if (q.ai) { q.ai.path = null; q.ai.mode = 'idle'; q.ai.report = null; } }
  spawnRing(room);
  pushState(room);
  bcast(room, { t: 'sfx', s: body ? 'report' : 'bell' });
}

function endVote(room) {
  const m = room.meeting; if (!m) return;
  const count = {};
  for (const q of room.players.values()) if (q.alive && q.connected) { const v = m.votes[q.id] || 'skip'; count[v] = (count[v] || 0) + 1; }
  let best = null, bc = 0, tie = false;
  for (const [k, c] of Object.entries(count)) { if (c > bc) { best = k; bc = c; tie = false; } else if (c === bc) tie = true; }
  m.stage = 'result'; m.count = count;
  room.phaseEnd = room.time + 4;
  m.out = (!tie && best && best !== 'skip') ? best : null;
  m.tie = tie;
  pushState(room);
}
function doEject(room) {
  const m = room.meeting;
  const out = m && m.out ? room.players.get(m.out) : null;
  room.eject = { id: out ? out.id : null, name: out ? out.name : '', look: out ? out.look : null, wolf: out ? isWolf(out) : false, tie: m ? m.tie : false, reveal: room.settings.reveal, left: 0 };
  if (out) { out.alive = false; out.revealed = true; }
  const wl = plist(room).filter((q) => q.alive && isWolf(q)).length;
  room.eject.left = wl;
  room.phase = 'eject'; room.phaseEnd = room.time + 6;
  room.meeting = null;
  pushState(room);
}
function backToPlay(room) {
  if (checkWin(room)) return;
  for (const q of room.players.values()) if (q.bot && q.ai && !q.alive) { q.m = 0; q.ai.path = null; q.ai.mode = 'idle'; q.ai.waitUntil = room.time + 1 + Math.random() * 3; }
  room.phase = 'play'; room.eject = null;
  room.night = false; room.cycleEnd = room.time + DAY_LEN; room.nightCalled = false; room.dayStart = room.time;
  for (const q of room.players.values()) if (isWolf(q)) q.killReadyAt = room.time + Math.min(room.killCd, 15);
  spawnRing(room);
  pushState(room);
}

// ---------- robôs ----------
function botGo(room, b, x, y) {
  const ai = b.ai;
  if (!b.alive) { ai.path = [[x, y]]; ai.goal = [x, y]; return; }
  const p = findPath(b.x, b.y, x, y);
  ai.path = p; ai.goal = [x, y]; ai.lastMove = room.time; ai.lx = b.x; ai.ly = b.y;
}
function botMove(room, b) {
  const ai = b.ai;
  if (!ai.path || !ai.path.length) { b.m = 0; return true; }
  const [tx, ty] = ai.path[0];
  const dx = tx - b.x, dy = ty - b.y, d = Math.hypot(dx, dy);
  const sp = (b.alive ? LC.SPEED : LC.GHOST_SPEED) * 0.92;
  if (d < 8) { ai.path.shift(); if (!ai.path.length) { b.m = 0; return true; } return false; }
  const vx = dx / d * sp, vy = dy / d * sp;
  [b.x, b.y] = LC.step(b.x, b.y, vx, vy, DT, !b.alive);
  b.d = vx < -5 ? -1 : vx > 5 ? 1 : b.d; b.a = Math.atan2(vx, vy); b.m = 1;
  if (room.time - ai.lastMove > 1.2) { // travou? recalcula
    if (Math.hypot(b.x - ai.lx, b.y - ai.ly) < 20 && ai.goal) botGo(room, b, ai.goal[0], ai.goal[1]);
    ai.lastMove = room.time; ai.lx = b.x; ai.ly = b.y;
  }
  return false;
}
function botTaskTarget(b) {
  const t = b.tasks.find((x) => !x.done);
  return t ? TASKS.find((s) => s.id === t.id) : null;
}
function botThink(room, b) {
  const ai = b.ai;
  // memória de quem viu e onde
  if (b.alive && room.tick % 8 === 0) for (const q of room.players.values()) if (q !== b && q.alive && canSee(room, b, q)) ai.seen[q.id] = { x: q.x, y: q.y, t: room.time };
  if (room.time < ai.waitUntil) { b.m = 0; return; }

  // corpo à vista: vai e avisa
  if (b.alive && (!isWolf(b) || ai.report || Math.random() < 0.003)) {
    if (ai.report) {
      const body = room.bodies.find((x) => x.id === ai.report);
      if (!body) ai.report = null;
      else if (Math.hypot(b.x - body.x, b.y - body.y) < REPORT_R - 30) { startMeeting(room, b, body); return; }
      else { if (!ai.path || !ai.path.length) botGo(room, b, body.x, body.y); botMove(room, b); return; }
    } else {
      for (const body of room.bodies) if (Math.hypot(b.x - body.x, b.y - body.y) < visRange(room, b) * 0.8 && LC.sameSpace(b.x, b.y, body.x, body.y)) {
        ai.report = body.id; ai.mode = 'report'; ai.waitUntil = room.time + 0.4 + Math.random() * 1.2; botGo(room, b, body.x, body.y); return;
      }
    }
  }
  // habilidades dos robôs
  if (b.alive && b.power && room.specialOn) {
    if (b.power === 'cura' && !b.powerUsed && ai.report) {
      const body = room.bodies.find((x) => x.id === ai.report);
      if (body && Math.hypot(b.x - body.x, b.y - body.y) < POWER_R - 30 && Math.random() < 0.7) { usePower(room, b, body.id); ai.report = null; ai.mode = 'idle'; return; }
    }
    if ((b.power === 'vidente' || b.power === 'guarda') && room.time >= b.powerReadyAt && room.tick % 10 === 0) {
      const near = plist(room).filter((q) => q !== b && q.alive && dist(b, q) < POWER_R && LC.sameSpace(b.x, b.y, q.x, q.y) && (b.power !== 'vidente' || !b.visions.some((v) => v.id === q.id)));
      if (near.length) usePower(room, b, pick(near).id);
    }
  }
  // lobisomem caçando
  if (b.alive && isWolf(b)) {
    if (!room.night && room.settings.nightOnly && !room.nightCalled && room.time - room.dayStart > 18 && Math.random() < 0.004) {
      callNight(room, b);
    }
    const canKill = room.time >= b.killReadyAt && (room.night || !room.settings.nightOnly);
    if (canKill) {
      const others = plist(room).filter((q) => q.alive && q !== b);
      let target = null, bd = 1e9;
      for (const v of others) {
        if (isWolf(v)) continue;
        const d = dist(b, v);
        if (d > visRange(room, b) || !LC.sameSpace(b.x, b.y, v.x, v.y)) continue;
        const wit = others.some((w) => w !== v && !isWolf(w) && (dist(w, v) < 330 || dist(w, b) < 330));
        if (wit) continue;
        if (d < bd) { bd = d; target = v; }
      }
      if (target) {
        if (bd < KILL_R - 5) { doKill(room, b, target); ai.mode = 'flee'; ai.path = null; ai.waitUntil = room.time + 0.3; const s = pick(TASKS); botGo(room, b, s.x, s.y); return; }
        if (ai.mode !== 'hunt' || ai.huntId !== target.id || room.tick % 8 === 0) { ai.mode = 'hunt'; ai.huntId = target.id; botGo(room, b, target.x, target.y); }
        botMove(room, b); return;
      } else if (ai.mode === 'hunt') { ai.mode = 'idle'; ai.path = null; }
    }
  }
  // tarefas (os lobos fingem)
  if (ai.mode === 'task') {
    const done = botMove(room, b);
    if (done) {
      const t = TASKS.find((s) => s.id === ai.taskId);
      if (t && Math.hypot(b.x - t.x, b.y - t.y) < TASK_R) {
        ai.mode = 'doing'; ai.waitUntil = room.time + 2.5 + Math.random() * 3;
      } else ai.mode = 'idle';
    }
    return;
  }
  if (ai.mode === 'doing') {
    const tk = b.tasks.find((x) => x.id === ai.taskId);
    if (tk) tk.done = true;
    ai.mode = 'idle'; ai.waitUntil = room.time + 0.3 + Math.random() * 1.5;
    if (b.role === 'vila') { if (!checkWin(room)) pushState(room); }
    return;
  }
  if (ai.mode === 'wander' || ai.mode === 'flee') { if (botMove(room, b)) { ai.mode = 'idle'; ai.waitUntil = room.time + 1 + Math.random() * 4; } return; }
  // escolhe o que fazer
  let t = botTaskTarget(b);
  if (t && isWolf(b) && Math.random() < 0.35) t = pick(TASKS);
  if (t && Math.random() < 0.85) { ai.mode = 'task'; ai.taskId = t.id; botGo(room, b, t.x + (Math.random() - 0.5) * 30, t.y + (Math.random() - 0.5) * 30); }
  else {
    const spots = [...TASKS.map((s) => [s.x, s.y]), ...HUTS.map((h) => h.mid), [FIRE[0] + 120, FIRE[1] + 80]];
    const s = pick(spots); ai.mode = 'wander'; botGo(room, b, s[0] + (Math.random() - 0.5) * 60, s[1] + (Math.random() - 0.5) * 60);
  }
}
function callNight(room, p) {
  if (room.phase !== 'play' || room.night || room.nightCalled || room.time - room.dayStart < 12) return false;
  room.night = true; room.nightCalled = true; room.cycleEnd = room.time + NIGHT_LEN;
  bcast(room, { t: 'sfx', s: 'howl' });
  pushState(room);
  return true;
}
const BOT_LINES = {
  none: ['Eu tava {local}, não vi nada.', 'Não vi ninguém...', 'Quem achou?', 'Se ninguém viu, melhor pular.', 'Tava fazendo tarefa {local}.', 'Hmm, difícil...'],
  sus: ['Vi o {X} andando perto de lá...', 'Achei o {X} meio estranho.', 'O {X} tava andando sozinho por lá.', '{X}, onde você tava?'],
  wit: ['EU VI! Foi o {X}!!', 'O {X} pegou o {V}, eu vi!', 'Foi o {X}, certeza!'],
  wolf: ['Eu tava {local}, sou inocente!', 'Não fui eu, juro!', 'Vamos pular, não temos prova.', 'O {X} tava sumido...'],
  bell: ['Por que tocou o sino?', 'Quem tocou o sino?', 'Fala aí, o que aconteceu?']
};
function planBotMeeting(room, b) {
  const ai = b.ai, m = room.meeting;
  const others = plist(room).filter((q) => q.alive && q !== b);
  let target = 'skip', line;
  const fill = (s, X, V) => s.replace('{X}', X ? X.name : '').replace('{V}', V ? V.name : '').replace('{local}', placeName(b.x, b.y));
  if (isWolf(b)) {
    const inn = others.filter((q) => !isWolf(q));
    const x = Math.random() < 0.55 ? pick(inn) : null;
    target = x ? x.id : 'skip';
    line = fill(pick(BOT_LINES.wolf), x || pick(inn));
  } else if (ai.knownWolf && room.players.get(ai.knownWolf) && room.players.get(ai.knownWolf).alive) {
    const x = room.players.get(ai.knownWolf); target = x.id;
    line = 'Sou o vidente! Eu vi: o ' + x.name + ' é o ' + MON[room.settings.monster].one + '!';
  } else if (ai.witness && room.players.get(ai.witness.id) && room.players.get(ai.witness.id).alive) {
    const x = room.players.get(ai.witness.id); target = x.id;
    line = fill(pick(BOT_LINES.wit), x, room.players.get(ai.witness.v));
  } else {
    let sus = null;
    if (m.bodyPos) {
      const near = others.filter((q) => { const s = ai.seen[q.id]; return s && Math.hypot(s.x - m.bodyPos[0], s.y - m.bodyPos[1]) < 380 && m.bodyPos[2] - s.t < 25; });
      if (near.length && Math.random() < 0.7) sus = pick(near);
    }
    if (sus) { target = Math.random() < 0.7 ? sus.id : 'skip'; ai.sus[sus.id] = (ai.sus[sus.id] || 0) + 1; line = fill(pick(BOT_LINES.sus), sus); }
    else line = fill(pick(m.body ? BOT_LINES.none : BOT_LINES.bell));
  }
  ai.voteFor = target;
  // o que o robô sabe para responder às perguntas
  ai.where = placeName(b.x, b.y);
  ai.mWit = ai.witness ? ai.witness.id : null;
  ai.mSaw = [];
  ai.mAway = {};
  for (const q of others) {
    const sn = ai.seen[q.id]; if (!sn || room.time - sn.t > 30) continue;
    if (m.bodyPos && Math.hypot(sn.x - m.bodyPos[0], sn.y - m.bodyPos[1]) < 380 && Math.abs(m.bodyPos[2] - sn.t) < 25) ai.mSaw.push(q.id);
    else if (m.bodyPos && Math.abs(m.bodyPos[2] - sn.t) < 12 && Math.hypot(sn.x - m.bodyPos[0], sn.y - m.bodyPos[1]) > 700) ai.mAway[q.id] = placeName(sn.x, sn.y);
  }
  ai.fakeWhere = ai.where; // o lobo mantém a mesma história da primeira fala
  { const tk = ai.taskId ? TASKS.find((s) => s.id === ai.taskId) : null; ai.doing = tk ? gerund(tk.name) : null; }
  const talk = Math.max(6, room.settings.talk);
  ai.chatPlan = [{ at: room.time + 2 + Math.random() * Math.max(2, talk - 8), txt: line, depth: 0 }];
  // às vezes o robô também faz uma pergunta para alguém
  if (Math.random() < 0.22) {
    const sus = target !== 'skip' ? room.players.get(target) : null;
    const q = sus && Math.random() < 0.7 ? sus : pick(others);
    let ask;
    if (q && Math.random() < 0.6) ask = pick(['{X}, onde você tava?', 'E você, {X}? Tava onde?', '{X}, você viu alguma coisa?', 'Fala aí, {X}, onde você tava?']).replace('{X}', q.name);
    else ask = m.body ? pick(['Quem achou o corpo? Onde foi?', 'Alguém viu alguma coisa?', 'Quem tava perto de lá?']) : pick(['Quem tocou o sino? Por quê?', 'Alguém viu alguma coisa?']);
    ai.chatPlan.push({ at: ai.chatPlan[0].at + 3 + Math.random() * 4, txt: ask, depth: 0 });
  }
  ai.voteAt = null;
  ai.witness = null;
}
function botMeeting(room, b) {
  const ai = b.ai, m = room.meeting;
  if (!b.alive || !m) return;

  if (m.stage === 'vote' && !m.votes[b.id]) {
    if (ai.voteAt == null) ai.voteAt = room.time + 1.5 + Math.random() * Math.min(10, room.settings.vote - 3);
    if (room.time >= ai.voteAt) {
      // segue acusações dos humanos no chat
      let v = ai.voteFor;
      if (!isWolf(b)) {
        let best = null, bs = 0;
        for (const [id, s] of Object.entries(ai.sus)) { const q = room.players.get(id); if (q && q.alive && q !== b && s > bs) { bs = s; best = id; } }
        if (best && bs >= 2) v = best;
      }
      const tq = room.players.get(v);
      if (v !== 'skip' && (!tq || !tq.alive)) v = 'skip';
      castVote(room, b, v);
    }
  }
}
// fila de vez: só um robô fala por vez, com tempo para as pessoas lerem
function botChatRoom(room) {
  const m = room.meeting, now = room.time, live = [], ghost = [];
  for (const b of room.players.values()) {
    const ai = b.ai; if (!b.bot || !ai || !ai.chatPlan || !ai.chatPlan.length) continue;
    for (const c of ai.chatPlan) {
      if (c.sent) continue;
      const ok = b.alive ? room.phase === 'meeting' && m && m.stage !== 'result' : ['play', 'meeting'].includes(room.phase);
      if (!ok || now - c.at > (c.force ? 14 : c.reply ? 8 : 12)) { c.sent = true; continue; } // ficou velha: descarta
      if (now >= c.at) (b.alive ? live : ghost).push([b, c]);
    }
    ai.chatPlan = ai.chatPlan.filter((c) => !c.sent);
  }
  const rank = (c) => (c.force ? 0 : c.reply ? 1 : 2);
  const send = (list, gateKey) => {
    if (!list.length || now < (room[gateKey] || 0)) return;
    list.sort((x, y) => rank(x[1]) - rank(y[1]) || x[1].at - y[1].at);
    const [b, c] = list[0];
    c.sent = true; b.ai.chatPlan = b.ai.chatPlan.filter((x) => !x.sent);
    const ft = fixArt(room, c.txt), base = norm(ft).replace(/[^a-z ]/g, '').trim();
    if (room.chat.slice(-25).some((x) => norm(x.txt).replace(/[^a-z ]/g, '').trim() === base)) return; // alguém acabou de dizer isso
    b.ai.said = (b.ai.said || 0) + 1;
    room[gateKey] = now + 3.2 + Math.min(2.5, c.txt.length * 0.035) + Math.random() * 1.5;
    addChat(room, b, c.txt, c.depth || 0);
  };
  send(live, 'botGate');
  send(ghost, 'ghostGate');
}
// ---------- robôs conversando ----------
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function namesIn(room, txt) {
  const t = ' ' + norm(txt) + ' ';
  return plist(room).filter((q) => q.name && norm(q.name).length >= 3 && new RegExp('[^a-z0-9]' + escRe(norm(q.name)) + '[^a-z0-9]').test(t));
}
function sayLater(room, b, txt, depth, quick, force) {
  const ai = b.ai; if (!ai) return;
  if (force) ai.chatPlan = ai.chatPlan.filter((c) => c.sent || !c.reply); // uma pessoa citou o robô: responde isso primeiro
  else if (ai.chatPlan.some((c) => !c.sent && c.reply)) return; // já vai responder alguém
  ai.told = ai.told || [];
  if (ai.told.includes(txt)) return; // não repete a mesma frase
  const ft = fixArt(room, txt);
  if (room.chat.slice(-25).some((c) => c.txt === ft) || plist(room).some((q) => q.bot && q.ai && q.ai.chatPlan && q.ai.chatPlan.some((c) => !c.sent && fixArt(room, c.txt) === ft))) return; // outro já disse isso
  ai.told.push(txt);
  const at = room.time + (quick ? 1.2 : 2) + Math.min(3, txt.length * 0.03) + Math.random() * 2;
  ai.chatPlan.push({ at, txt: txt.slice(0, 120), depth, reply: 1, force: !!force });
}
// artigo certo para cada nome (o Tico / a Ana). Aprende pelo que as pessoas escrevem no chat.
const FEM = new Set(['mel', 'lili', 'isabel', 'raquel', 'ester', 'beatriz', 'ines', 'ruth', 'rute', 'liz', 'lis', 'carmen', 'iris', 'alice', 'sueli', 'sol', 'luz', 'thais', 'tais', 'gabi', 'dani', 'kelly', 'miriam', 'lilian', 'vivian', 'raissa', 'ingrid', 'nicole', 'rachel', 'evelyn', 'jennifer', 'yasmin', 'jasmin', 'karen', 'nathaly', 'sabrina']);
function artOf(room, q) {
  if (room.art && room.art[q.id]) return room.art[q.id];
  const n = norm(q.name).split(' ')[0];
  return FEM.has(n) || /a$/.test(n) ? 'a' : 'o';
}
function learnArt(room, txt) {
  const t = ' ' + norm(txt) + ' ';
  for (const q of plist(room)) {
    const mm = new RegExp('[^a-z0-9](o|a|do|da|no|na|pelo|pela)\\s+' + escRe(norm(q.name)) + '[^a-z0-9]').exec(t);
    if (mm) { room.art = room.art || {}; room.art[q.id] = /a$/.test(mm[1]) ? 'a' : 'o'; }
  }
}
// arruma "o Ana" -> "a Ana", "no Ana" -> "na Ana" nas falas dos robôs
function fixArt(room, txt) {
  for (const q of plist(room)) {
    if (artOf(room, q) !== 'a') continue;
    const re = new RegExp('(^|[^A-Za-zÀ-ú])(o|O|do|Do|no|No|pelo|Pelo)(\\s+' + escRe(q.name) + ')(?![A-Za-zÀ-ú])', 'g');
    txt = txt.replace(re, (all, pre, w, rest) => pre + ({ o: 'a', O: 'A', do: 'da', Do: 'Da', no: 'na', No: 'Na', pelo: 'pela', Pelo: 'Pela' })[w] + rest);
  }
  return txt;
}
// "Tirar água do poço" -> "tirando água do poço"
function gerund(name) {
  const w = name.split(' '), v = w[0].toLowerCase();
  w[0] = v.replace(/ar$/, 'ando').replace(/er$/, 'endo').replace(/ir$/, 'indo');
  return w.join(' ');
}
function botHear(room, from, txt, depth) {
  if (room.phase !== 'meeting' || !room.meeting || room.meeting.stage === 'result') return;
  const m = room.meeting, t = norm(txt), mon = MON[room.settings.monster];
  const isQ = /\?|onde|quem|cade|por que|porque|\bo que\b|tava aonde|viu algo|viu alguma|explica|fala ai|se defende/.test(t);
  const acc = /\bfoi\b|lobo|vampir|monstr|culpad|suspeit|estranh|mentir|mentiu|matou|pegou|eu vi|vi (o|a)\b|\bsus\b|\be (o|a|ele|ela)\b|acuso|acho que|\bvot(a|o|ar|em|e|ei|amos)\b|assassin/.test(t);
  const skip = /\bpul(a|ar|o|em|amos)\b|\bskip\b|sem prova/.test(t);
  const defend = /nao fui|inocente|nao sou|juro|nao era eu/.test(t);
  const askBody = /quem (achou|encontrou|reportou|avisou)|onde (foi|tava o corpo|achou)|quem tocou/.test(t);
  const namedAll = namesIn(room, txt).filter((q) => q !== from);
  const named = namedAll.filter((q) => q.alive);
  const deadNamed = namedAll.filter((q) => !q.alive && acc);
  const human = !from.bot;
  const bots = shuffle(plist(room).filter((b) => b.bot && b.alive && b.ai && b !== from && (b.ai.said || 0) < (human ? 4 : 2)));
  let extra = 0, opined = 0;
  const maxExtra = human ? 2 : (depth >= 1 ? 0 : 1);
  const X = named[0];
  for (const b of bots) {
    const ai = b.ai, wolf = isWolf(b);
    const addressed = named.includes(b);
    const where = wolf ? ai.fakeWhere || ai.where : ai.where;
    const doing = ai.doing ? ai.doing : where;
    const sawTxt = () => {
      const ids = (ai.mSaw || []).filter((id) => { const q = room.players.get(id); return q && q.alive && q !== b; });
      if (wolf) { const inn = plist(room).filter((q) => q.alive && q !== b && !isWolf(q)); return Math.random() < 0.4 && inn.length ? ' Vi o ' + pick(inn).name + ' indo pra lá...' : ' Não vi ninguém.'; }
      return ids.length ? ' Vi o ' + room.players.get(pick(ids)).name + ' perto de lá.' : ' Não vi ninguém por lá.';
    };
    let reply = null, quick = false, force = false;
    if (addressed) {
      // citaram este robô: ele sempre responde
      quick = true; force = human;
      if (!wolf && ai.knownWolf && room.players.get(ai.knownWolf) && room.players.get(ai.knownWolf).alive) reply = 'Não sou eu! Eu sou o vidente e vi que o ' + room.players.get(ai.knownWolf).name + ' é o ' + mon.one + '!';
      else if (acc && !isQ) {
        if (wolf && Math.random() < 0.4) reply = pick(['Eu?? Eu tava {D}! Estranho você me acusar, {A}... onde VOCÊ tava?', 'Para, {A}! Eu tava {D}. Você que tá suspeito!', 'Não fui eu! Tava {D}. E você, {A}, tava onde?']);
        else {
          const ids = !wolf ? (ai.mSaw || []).filter((id) => { const q = room.players.get(id); return q && q.alive && q !== b && q !== from; }) : [];
          reply = pick(['Não fui eu! Eu tava {D}.', 'Eu?? Não fui eu, eu tava {D}!', 'Calma, {A}! Eu tava {D}, juro!', 'Não fui eu, {A}! Tava {D}.']);
          if (ids.length && Math.random() < 0.7) reply += ' Mas eu vi o ' + room.players.get(pick(ids)).name + ' perto de lá!';
        }
      } else if (isQ) reply = pick(['Eu tava {D}.', 'Tava {D}.', 'Eu? Tava {D}.']) + sawTxt();
      else reply = pick(['Oi, {A}! Eu tava {D}.', 'Que foi, {A}? Eu tava {D}.', 'Tô aqui! Tava {D}.']);
      reply = reply.replace(/\{A\}/g, from.name).replace(/\{D\}/g, doing);
    } else if (askBody && m.by === b.id) {
      quick = true; force = true; // quem achou o corpo sempre responde
      const v = m.body ? room.players.get(m.body) : null;
      reply = v ? 'Fui eu! Achei o ' + v.name + ' ' + m.where + '.' + (wolf ? '' : sawTxt()) : 'Fui eu que toquei! Queria conversar.' + (ai.voteFor && ai.voteFor !== 'skip' && room.players.get(ai.voteFor) ? ' Acho o ' + room.players.get(ai.voteFor).name + ' estranho.' : '');
    } else if (deadNamed.length && !named.length && opined === 0) {
      reply = 'Mas o ' + deadNamed[0].name + ' já morreu!';
    } else if (X && (acc || isQ) && extra < maxExtra && (opined === 0 && human ? true : Math.random() < (human ? 0.35 : 0.2))) {
      // alguém citou outra pessoa (robô ou gente): o robô comenta
      const sn = ai.seen[X.id], recent = sn && room.time - sn.t < 45;
      if (!acc) { // só perguntaram por alguém: comenta se viu essa pessoa
        if (recent) reply = 'Eu vi o ' + X.name + ' ' + placeName(sn.x, sn.y) + ' agora há pouco.';
        else if (!X.bot) reply = pick(['É, ' + X.name + ', fala aí!', X.name + ', onde você tava?']);
        if (reply) { sayLater(room, b, fixArt(room, reply), depth + 1, false); extra++; opined++; }
        continue;
      }
      const agree = () => { ai.voteFor = X.id; ai.sus[X.id] = (ai.sus[X.id] || 0) + 2; };
      if (wolf) {
        if (isWolf(X)) reply = pick(['Não foi o {X}, ele tava comigo {W}.', 'Hmm, acho que não foi o {X}.', 'Cadê a prova, {A}?']);
        else { reply = pick(['Isso! Eu também acho que foi o {X}!', 'Verdade, o {X} tava estranho mesmo. Vamos votar nele!', 'Eu vi o {X} andando sozinho por lá...', 'Pode ser, vamos votar no {X}!']); agree(); }
      } else if (ai.knownWolf === X.id) { reply = 'É ele sim! Eu sou o vidente, vi que o {X} é o ' + mon.one + '! Vota nele!'; agree(); }
      else if (ai.cleared && ai.cleared[X.id]) reply = 'Não é o {X}! Eu sou o vidente e sei que ele é inocente.';
      else if (ai.mWit === X.id) { reply = pick(['Concordo! Eu VI o {X}! Vamos votar nele!', 'É o {X} sim, eu vi!']); agree(); }
      else if ((ai.mSaw || []).includes(X.id)) { reply = pick(['Verdade, eu vi o {X} por lá também.', 'Faz sentido, o {X} tava perto de lá. Vamos votar nele?', 'Eu vi o {X} perto de lá sim!']); agree(); }
      else if (ai.mAway && ai.mAway[X.id]) reply = 'Acho que não foi o {X}, ele tava ' + ai.mAway[X.id] + ' quando eu vi.';
      else if (recent && Math.random() < 0.6) reply = 'Eu vi o {X} ' + placeName(sn.x, sn.y) + ' agora há pouco.' + (Math.random() < 0.5 ? ' Pode ser...' : '');
      else if (acc && Math.random() < 0.4) { reply = pick(['Pode ser, vamos votar no {X}.', 'Hmm, eu voto no {X} então.', 'Faz sentido, o {X} tava sumido.']); ai.sus[X.id] = (ai.sus[X.id] || 0) + 1; }
      else reply = X.bot ? pick(['{X}, explica aí então.', 'E aí, {X}? Onde você tava?', 'Tem prova, {A}?', 'Hmm, não sei não...']) : pick(['{X}, se defende aí! Onde você tava?', 'E aí, {X}? Fala alguma coisa!', 'Tem prova, {A}?', '{X}, tava fazendo o quê?']);
      reply = reply.replace(/\{X\}/g, X.name).replace(/\{A\}/g, from.name).replace(/\{W\}/g, where);
      if (artOf(room, X) === 'a') reply = reply.replace(/\bnele\b/g, 'nela').replace(/\bdele\b/g, 'dela').replace(/\bele\b/g, 'ela').replace(/\bsozinho\b/g, 'sozinha');
      opined++;
    } else if (extra < maxExtra && isQ && !named.length && !askBody && Math.random() < (human ? 0.4 : 0.12)) {
      reply = pick(['Eu tava {D}.', 'Tava {D}.', 'Eu fiquei {W}.']).replace('{D}', doing).replace('{W}', where) + sawTxt();
    } else if (extra < maxExtra && skip && Math.random() < 0.3) {
      const T = ai.voteFor && ai.voteFor !== 'skip' ? room.players.get(ai.voteFor) : null;
      reply = wolf ? pick(['Isso, vamos pular.', 'Concordo, sem prova não dá.']) : T && T.alive ? 'Eu não vou pular, acho que foi o ' + T.name + '.' : pick(['Sem prova é melhor pular mesmo.', 'Concordo, vamos pular.']);
    } else if (extra < maxExtra && defend && ai.voteFor === from.id && Math.random() < 0.5) {
      reply = pick(['Hmm, não sei não, {A}...', 'Prova então, {A}.', 'Todo mundo fala isso, {A}.']).replace(/\{A\}/g, from.name);
    }
    if (!reply) continue;
    if (!addressed && !(askBody && m.by === b.id)) extra++;
    sayLater(room, b, reply, depth + 1, quick, force);
  }
}
const GHOST_LINES = {
  killer: ['Foi o {K} que me pegou!', 'O {K} me pegou... e ninguém me escuta!', 'Cuidado com o {K}! Ah, ninguém me ouve mesmo.'],
  any: ['Agora é torcer pra vila.', 'Vamos fazer as tarefas pra ajudar!', 'Que pena, eu tava indo tão bem...', 'Ser fantasma é chato, hein.']
};
function ghostHear(room, from) {
  if (from.bot) return;
  const gs = shuffle(plist(room).filter((b) => b.bot && !b.alive && b.ai && (b.ai.said || 0) < 6));
  if (!gs.length || Math.random() > 0.7) return;
  const b = gs[0], k = b.ai.killedBy ? room.players.get(b.ai.killedBy) : null;
  const line = k && Math.random() < 0.7 ? pick(GHOST_LINES.killer).replace('{K}', k.name) : pick(GHOST_LINES.any);
  b.ai.chatPlan = b.ai.chatPlan || [];
  b.ai.chatPlan.push({ at: room.time + 2 + Math.random() * 2, txt: line, depth: 1 });
}
function addChat(room, p, txt, depth = 0) {
  txt = String(txt || '').replace(/[<>]/g, '').trim().slice(0, 120);
  if (!txt) return;
  if (p.bot) txt = fixArt(room, txt); else learnArt(room, txt);
  const msg = { id: p.id, name: p.name, txt, g: !p.alive && inGame(room) };
  room.chat.push(msg); if (room.chat.length > 80) room.chat.shift();
  for (const q of room.players.values()) {
    if (msg.g && q.alive) continue; // fantasmas falam só entre fantasmas
    send(q.ws, { t: 'chat', m: msg });
  }
  // robôs prestam atenção em nomes citados com acusação
  if (!msg.g && /lobo|vampir|vi |foi |sus|culpad|mentir|matou|pegou|ele|ela|vot|acho que|estranh|suspeit/i.test(txt)) {
    for (const q of room.players.values()) if (q.bot && q.alive && !isWolf(q)) {
      for (const o of room.players.values()) if (o !== p && o.alive && o.name.length > 2 && txt.toLowerCase().includes(o.name.toLowerCase())) q.ai.sus[o.id] = (q.ai.sus[o.id] || 0) + 1.2;
    }
  }
  if (!inGame(room)) return;
  if (msg.g) ghostHear(room, p);
  else if (room.phase === 'meeting') botHear(room, p, txt, depth);
}
function castVote(room, p, v) {
  const m = room.meeting;
  if (!m || m.stage !== 'vote' || !p.alive || m.votes[p.id]) return;
  if (v !== 'skip') { const t = room.players.get(v); if (!t || !t.alive) return; }
  m.votes[p.id] = v;
  bcast(room, { t: 'sfx', s: 'vote' });
  const voters = plist(room).filter((q) => q.alive && q.connected);
  if (voters.every((q) => m.votes[q.id])) endVote(room);
  else pushState(room);
}

// ---------- estado para cada jogador ----------
function bcast(room, o) { const s = JSON.stringify(o); for (const q of room.players.values()) if (q.ws && q.ws.readyState === 1) q.ws.send(s); }
function stateFor(room, me) {
  const ended = room.phase === 'end';
  const players = plist(room).map((q) => {
    const knowsRole = ended || q === me || (isWolf(me) && isWolf(q) && inGame(room)) || (!me.alive && inGame(room)) ;
    const dead = !q.alive && (q.revealed || q === me || !me.alive || ended || isWolf(me));
    return { id: q.id, name: q.name, look: q.look, bot: q.bot, on: q.connected, voice: q.voice ? 1 : 0, dead: dead ? 1 : 0, power: ended ? q.power || null : null, role: knowsRole && room.phase !== 'lobby' ? q.role : null };
  });
  const m = room.meeting;
  let meeting = null;
  if (m) {
    meeting = { by: m.by, body: m.body, where: m.where, stage: m.stage, voted: Object.keys(m.votes), myVote: m.votes[me.id] || null };
    if (m.stage === 'result') { meeting.votes = m.votes; meeting.out = m.out; meeting.tie = m.tie; }
  }
  return {
    t: 'st', code: room.code, phase: room.phase, host: room.hostId, settings: room.settings, players,
    left: Math.max(0, room.phaseEnd - room.time),
    me: { id: me.id, role: inGame(room) || ended ? me.role : null, alive: me.alive, tasks: me.tasks, bell: me.bellUsed, power: inGame(room) || ended ? me.power || null : null, powerUsed: !!me.powerUsed, visions: me.visions || [], guarded: me.guarded || null, shield: !!me.shield },
    small: !!room.small, specialOn: !!room.specialOn, killCd: room.killCd || room.settings.killCd,
    night: room.night ? 1 : 0, meeting, eject: room.eject, result: room.result,
    chat: m ? room.chat.filter((c) => !c.g || !me.alive) : []
  };
}
function pushState(room) { for (const q of room.players.values()) if (!q.bot && q.ws) send(q.ws, stateFor(room, q)); }

function snapshot(room) {
  const prog = Math.round(taskProgress(room) * 1000) / 1000;
  const bodies = room.bodies.map((b) => [b.id, b.x, b.y]);
  const all = plist(room).filter((q) => q.connected || q.bot);
  for (const me of room.players.values()) {
    if (me.bot || !me.ws || me.ws.readyState !== 1) continue;
    const ps = [];
    for (const q of all) {
      if (!q.alive && me.alive && q !== me) continue;
      ps.push([q.id, Math.round(q.x), Math.round(q.y), q.d, q.m, q.alive ? 1 : 0, Math.round((q.a || 0) * 100) / 100]);
    }
    const o = { t: 's', ps, b: bodies, n: room.night ? 1 : 0, cy: Math.max(0, Math.round(room.cycleEnd - room.time)), tp: prog, l: Math.round(Math.max(0, room.phaseEnd - room.time) * 10) / 10 };
    if (me.power) o.pc = me.power === 'cura' ? (me.powerUsed ? -1 : 0) : Math.max(0, Math.round((me.powerReadyAt - room.time) * 10) / 10);
    if (isWolf(me)) { o.kc = Math.max(0, Math.round((me.killReadyAt - room.time) * 10) / 10); o.nc = room.nightCalled || room.night ? 1 : (room.time - room.dayStart < 12 ? 2 : 0); }
    me.ws.send(JSON.stringify(o));
  }
}

// ---------- laço ----------
function tick(room) {
  room.tick = (room.tick || 0) + 1;
  room.time += DT;
  const ph = room.phase;
  if (ph === 'lobby') { if (room.tick % 15 === 0) snapshot(room); return; }
  if (ph === 'roles' && room.time >= room.phaseEnd) { room.phase = 'play'; pushState(room); }
  if (ph === 'play') {
    if (room.time >= room.cycleEnd) {
      room.night = !room.night;
      room.cycleEnd = room.time + (room.night ? NIGHT_LEN : DAY_LEN);
      if (!room.night) { room.nightCalled = false; room.dayStart = room.time; }
      bcast(room, { t: 'sfx', s: room.night ? 'night' : 'day' });
      pushState(room);
    }
    for (const b of room.players.values()) if (b.bot && b.ai && room.phase === 'play') botThink(room, b);
    botChatRoom(room);
  }
  if (ph === 'meeting') {
    const m = room.meeting;
    botChatRoom(room);
    for (const b of room.players.values()) if (b.bot && b.ai) botMeeting(room, b);
    if (room.phase === 'meeting' && room.time >= room.phaseEnd) {
      if (m.stage === 'talk') { m.stage = 'vote'; room.phaseEnd = room.time + room.settings.vote; pushState(room); }
      else if (m.stage === 'vote') endVote(room);
      else if (m.stage === 'result') doEject(room);
    }
  }
  if (ph === 'eject' && room.time >= room.phaseEnd) backToPlay(room);
  if (ph === 'end' && room.time >= room.phaseEnd) {
    room.phase = 'lobby'; room.result = null;
    for (const q of room.players.values()) { q.alive = true; q.role = 'vila'; q.tasks = []; }
    pushState(room);
  }
  // quem caiu da conexão no meio do jogo por muito tempo sai do jogo
  if (room.tick % 15 === 0 && inGame(room)) {
    for (const q of room.players.values()) if (!q.connected && !q.bot && q.alive && room.time - (q.discAt || 0) > 40) { q.alive = false; q.revealed = true; if (!checkWin(room)) pushState(room); }
  }
  if (room.phase !== 'lobby') snapshot(room);
}
let lastT = performance.now(), acc = 0;
setInterval(() => {
  const now = performance.now();
  acc += (now - lastT) / 1000; lastT = now;
  if (acc > 0.5) acc = 0.5;
  while (acc >= DT) {
    acc -= DT;
    for (const room of rooms.values()) { try { tick(room); } catch (e) { console.error('erro no tick:', e); } }
  }
}, 8);

// ---------- mensagens ----------
function handle(ws, m) {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'ping') return send(ws, { t: 'pong', c: m.c });
  if (m.t === 'create' || m.t === 'join') {
    if (ws.p) return;
    let room, p;
    if (m.t === 'create') {
      room = { code: rcode(), hostId: null, players: new Map(), phase: 'lobby', settings: { wolves: 1, talk: 40, vote: 30, killCd: 25, tasks: 7, nightOnly: true, reveal: true, monster: 'lobo', special: false, small: 'auto', voiceMode: 'todos' }, tick: 0, time: 0, phaseEnd: 0, bodies: [], chat: [], night: false, cycleEnd: 0 };
      rooms.set(room.code, room);
      p = addPlayer(room, ws, m.name); room.hostId = p.id;
      p.look = sanitizeLook(m.look, room, p);
    } else {
      room = rooms.get(String(m.room || '').toUpperCase().trim());
      if (!room) return send(ws, { t: 'err', msg: 'Sala não encontrada. Confira o código.', gone: true });
      const old = m.token ? plist(room).find((q) => q.token === m.token && !q.bot) : null;
      if (old) { p = old; clearTimeout(p.rm); p.ws = ws; p.connected = true; }
      else {
        if (room.players.size >= MAX_PLAYERS) return send(ws, { t: 'err', msg: 'Sala cheia (máximo 12).' });
        p = addPlayer(room, ws, m.name);
        p.look = sanitizeLook(m.look, room, p);
        if (inGame(room) || room.phase === 'end') { p.alive = false; p.revealed = true; p.role = 'vila'; p.tasks = []; }
      }
      ensureHost(room);
    }
    ws.p = p; ws.room = room;
    send(ws, { t: 'joined', id: p.id, token: p.token, code: room.code });
    send(ws, { t: 'tp', x: p.x, y: p.y, ep: p.ep });
    pushState(room);
    return;
  }
  const p = ws.p, room = ws.room;
  if (!p || !room || !rooms.has(room.code)) return;
  const host = room.hostId === p.id;
  switch (m.t) {
    case 'p': { // posição enviada pelo jogador
      if ((m.ep | 0) !== p.ep) return;
      if (!['play', 'lobby', 'roles'].includes(room.phase) && p.alive) return;
      if (room.phase === 'roles') return;
      const x = +m.x, y = +m.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const now = room.time, dt = Math.max(0.05, Math.min(1, now - p.lastPosT));
      const maxD = (p.alive ? LC.SPEED : LC.GHOST_SPEED) * dt * 1.6 + 40;
      if (Math.hypot(x - p.x, y - p.y) > maxD || (p.alive && !LC.walkable(x, y))) { p.ep++; send(ws, { t: 'tp', x: p.x, y: p.y, ep: p.ep }); return; }
      p.x = clamp(x, 0, W); p.y = clamp(y, 0, H); p.d = m.d < 0 ? -1 : 1; if (Number.isFinite(+m.a)) p.a = +m.a; p.m = m.m ? 1 : 0; p.lastPosT = now;
      break;
    }
    case 'look':
      if (room.phase !== 'lobby') return;
      p.look = sanitizeLook(m.look, room, p);
      pushState(room); break;
    case 'ts': { // começou tarefa
      const t = TASKS.find((s) => s.id === m.id);
      if (!t || room.phase !== 'play' || Math.hypot(p.x - t.x, p.y - t.y) > TASK_R + 40) return;
      p.taskStart = { id: t.id, at: room.time };
      break;
    }
    case 'td': { // terminou tarefa
      const t = TASKS.find((s) => s.id === m.id), mine = p.tasks.find((x) => x.id === m.id);
      if (!t || !mine || mine.done || room.phase !== 'play') return;
      if (!p.taskStart || p.taskStart.id !== t.id || room.time - p.taskStart.at < 1.2) return;
      if (Math.hypot(p.x - t.x, p.y - t.y) > TASK_R + 60) return;
      mine.done = true; p.taskStart = null;
      if (p.role === 'vila') { if (!checkWin(room)) pushState(room); } else pushState(room);
      break;
    }
    case 'kill': { const v = room.players.get(String(m.id)); if (v) doKill(room, p, v); break; }
    case 'report': {
      if (room.phase !== 'play' || !p.alive) return;
      const body = room.bodies.find((b) => Math.hypot(b.x - p.x, b.y - p.y) < REPORT_R + 30 && LC.sameSpace(p.x, p.y, b.x, b.y));
      if (body) startMeeting(room, p, body);
      break;
    }
    case 'bell':
      if (room.phase !== 'play' || !p.alive || p.bellUsed || room.time - room.playStart < 10) return;
      if (Math.hypot(p.x - FIRE[0], p.y - FIRE[1]) > BELL_R + 40) return;
      p.bellUsed = true; startMeeting(room, p, null); break;
    case 'night':
      if (isWolf(p) && p.alive) callNight(room, p);
      break;
    case 'chat':
      if (room.phase === 'meeting' || room.phase === 'lobby' || room.phase === 'end' || !p.alive) addChat(room, p, m.txt);
      break;
    case 'vote': castVote(room, p, m.id === 'skip' ? 'skip' : String(m.id)); break;
    case 'settings': {
      if (!host || room.phase !== 'lobby') return;
      const s = room.settings;
      if (m.wolves !== undefined) s.wolves = clamp(m.wolves | 0, 1, 3);
      if (m.talk !== undefined) s.talk = clamp(m.talk | 0, 10, 180);
      if (m.vote !== undefined) s.vote = clamp(m.vote | 0, 10, 120);
      if (m.killCd !== undefined) s.killCd = clamp(m.killCd | 0, 10, 60);
      if (m.tasks !== undefined) s.tasks = clamp(m.tasks | 0, 2, 12);
      if (m.nightOnly !== undefined) s.nightOnly = !!m.nightOnly;
      if (m.reveal !== undefined) s.reveal = !!m.reveal;
      if (MON[m.monster]) s.monster = m.monster;
      if (m.special !== undefined) s.special = !!m.special;
      if (['auto', 'on', 'off'].includes(m.small)) s.small = m.small;
      if (['todos', 'perto', 'reuniao'].includes(m.voiceMode)) s.voiceMode = m.voiceMode;
      pushState(room); break;
    }
    case 'addbot': {
      if (!host || room.phase !== 'lobby' || room.players.size >= MAX_PLAYERS) return;
      const used = new Set(plist(room).map((q) => q.name));
      const b = addPlayer(room, null, BOT_NAMES.find((n) => !used.has(n)) || 'Robô ' + rid(2), true);
      b.look = sanitizeLook(randomLook(), room, b);
      const a = Math.random() * Math.PI * 2; b.x = FIRE[0] + Math.cos(a) * 190; b.y = FIRE[1] + Math.sin(a) * 140;
      pushState(room); break;
    }
    case 'rmbot':
      if (!host || room.phase !== 'lobby') return;
      for (const b of plist(room)) if (b.bot && (!m.id || b.id === m.id)) { room.players.delete(b.id); if (m.id) break; }
      pushState(room); break;
    case 'start': {
      if (!host || room.phase !== 'lobby') return;
      const n = plist(room).filter((q) => q.connected).length;
      if (n < 3) return send(ws, { t: 'err', msg: 'Precisa de pelo menos 3 jogadores (use + Robô para completar).' });
      startMatch(room); break;
    }
    case 'tolobby':
      if (host && room.phase !== 'lobby') {
        room.phase = 'lobby'; room.result = null; room.meeting = null; room.eject = null; room.bodies = []; room.night = false;
        for (const q of room.players.values()) { q.alive = true; q.role = 'vila'; q.tasks = []; }
        spawnRing(room); pushState(room);
      }
      break;
    case 'power': usePower(room, p, m.id ? String(m.id) : null); break;
    case 'voice': p.voice = !!m.on; pushState(room); break;
    case 'rtc': {
      const t = room.players.get(String(m.to || ''));
      if (t && t.ws && t !== p && m.d && typeof m.d === 'object') send(t.ws, { t: 'rtc', from: p.id, d: m.d });
      break;
    }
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
    p.connected = false; p.discAt = room.time; p.voice = false;
    ensureHost(room); pushState(room);
    clearTimeout(p.rm);
    p.rm = setTimeout(() => { if (!p.connected && rooms.has(room.code)) removePlayer(room, p); }, room.phase === 'lobby' ? 15000 : 150000);
  });
});
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch {} } }, 25000);

server.listen(PORT, () => console.log('LUA CHEIA rodando em http://localhost:' + PORT));
