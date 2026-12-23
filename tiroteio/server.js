'use strict';
/**
 * TIROTEIO - servidor de jogo de tiro em vista de cima.
 * O servidor decide tudo (posição, tiros, dano, pontos). Os celulares só enviam
 * "para onde andar, para onde mirar e se está atirando" e desenham o que recebem.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3001;
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };

const server = http.createServer((req, res) => {
  let u;
  try { u = decodeURIComponent(req.url.split('?')[0]); } catch { res.writeHead(400); return res.end(); }
  if (u === '/health') { res.writeHead(200); return res.end('ok'); }
  if (u === '/' || u.startsWith('/sala')) u = '/index.html';
  const f = path.normalize(path.join(PUB, u));
  if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(d);
  });
});
const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });

// ---------- mapa ----------
const W = 2000, H = 1200, R = 18, DT = 1 / 30;
const WALLS = [
  [900, 500, 200, 200],
  [300, 200, 220, 60], [300, 940, 220, 60], [1480, 200, 220, 60], [1480, 940, 220, 60],
  [200, 500, 60, 200], [1740, 500, 60, 200],
  [650, 300, 60, 200], [1290, 300, 60, 200], [650, 700, 60, 200], [1290, 700, 60, 200],
  [480, 560, 150, 80], [1370, 560, 150, 80],
  [900, 140, 200, 50], [900, 1010, 200, 50],
  [1000 - 25, 330, 50, 100], [1000 - 25, 770, 50, 100]
];
const SPAWNS = [[110, 110], [1890, 110], [110, 1090], [1890, 1090], [1000, 70], [1000, 1130], [70, 600], [1930, 600], [420, 120], [1580, 1080], [420, 1080], [1580, 120]];
const PICKS = [
  { x: 1000, y: 250, kind: 'hp' }, { x: 1000, y: 950, kind: 'hp' },
  { x: 380, y: 600, kind: 'w' }, { x: 1620, y: 600, kind: 'w' }, { x: 1000, y: 600, kind: 'w' },
  { x: 560, y: 150, kind: 'w' }, { x: 1440, y: 1050, kind: 'w' }, { x: 560, y: 1050, kind: 'w' }, { x: 1440, y: 150, kind: 'w' }
];
// 0 pistola, 1 metralhadora, 2 escopeta, 3 sniper
const WEAPONS = [
  { name: 'Pistola', dmg: 18, rate: 0.30, speed: 720, life: 0.9, spread: 0.02, pellets: 1, ammo: Infinity },
  { name: 'Metralhadora', dmg: 9, rate: 0.09, speed: 780, life: 0.8, spread: 0.07, pellets: 1, ammo: 70 },
  { name: 'Escopeta', dmg: 10, rate: 0.75, speed: 680, life: 0.42, spread: 0.30, pellets: 6, ammo: 14 },
  { name: 'Sniper', dmg: 72, rate: 1.05, speed: 1500, life: 1.1, spread: 0, pellets: 1, ammo: 6 }
];
const SPEED = 235, MAXHP = 100, RESPAWN = 3, INVULN = 2;

const inWall = (x, y, pad = 0) => WALLS.some(([wx, wy, ww, wh]) => x > wx - pad && x < wx + ww + pad && y > wy - pad && y < wy + wh + pad);
function pushOut(p) {
  p.x = Math.max(R, Math.min(W - R, p.x)); p.y = Math.max(R, Math.min(H - R, p.y));
  for (const [wx, wy, ww, wh] of WALLS) {
    const cx = Math.max(wx, Math.min(p.x, wx + ww)), cy = Math.max(wy, Math.min(p.y, wy + wh));
    const dx = p.x - cx, dy = p.y - cy, d2 = dx * dx + dy * dy;
    if (d2 < R * R) {
      if (d2 > 0.0001) { const d = Math.sqrt(d2); p.x = cx + (dx / d) * R; p.y = cy + (dy / d) * R; }
      else { // centro dentro da parede: empurra para a borda mais próxima
        const l = p.x - wx, r = wx + ww - p.x, t = p.y - wy, b = wy + wh - p.y, m = Math.min(l, r, t, b);
        if (m === l) p.x = wx - R; else if (m === r) p.x = wx + ww + R; else if (m === t) p.y = wy - R; else p.y = wy + wh + R;
      }
    }
  }
}
function los(x1, y1, x2, y2) {
  const d = Math.hypot(x2 - x1, y2 - y1), n = Math.ceil(d / 18);
  for (let i = 1; i < n; i++) { const t = i / n; if (inWall(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)) return false; }
  return true;
}

// ---------- utilidades ----------
const rooms = new Map();
const COLORS = ['#FF5A36', '#3AA0FF', '#2BD9A0', '#FFC62E', '#B36BFF', '#FF7AB6', '#7BD13B', '#FF9A3C', '#18B8C9', '#E04B4B', '#8D6E63', '#5C6BC0'];
const TEAM_COLORS = ['#FF5A36', '#3AA0FF', '#2BD9A0', '#FFC62E', '#B36BFF', '#FF7AB6'];
const MAX_PLAYERS = 12;
const rid = (n) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
const rcode = () => { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ'; for (;;) { const c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''); if (!rooms.has(c)) return c; } };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const plist = (room) => [...room.players.values()];
const bcast = (room, o) => { const s = JSON.stringify(o); for (const p of room.players.values()) if (p.connected && p.ws && p.ws.readyState === 1) p.ws.send(s); };
const BOT_NAMES = ['Robô Beep', 'Robô Bolt', 'Robô Pixel', 'Robô Zap', 'Robô Nino', 'Robô Tico', 'Robô Lua', 'Robô Fofo'];
const MODES = { ffa: 'Todos contra todos', teams: 'Duas equipes', duos: 'Duplas' };

// ---------- times ----------
function teamCount(room) { return room.settings.mode === 'teams' ? 2 : room.settings.mode === 'duos' ? 6 : 0; }
function assignTeams(room) {
  const mode = room.settings.mode, ps = plist(room);
  if (mode === 'ffa') { ps.forEach((p, i) => { p.team = i; }); return; }
  const n = teamCount(room), size = Array(n).fill(0);
  for (const p of ps) {
    let best;
    if (mode === 'duos') { best = size.findIndex((c) => c < 2); if (best < 0) best = size.indexOf(Math.min(...size)); }
    else best = size.indexOf(Math.min(...size));
    p.team = best; size[best]++;
  }
}
function validTeams(room) {
  const ps = plist(room).filter((p) => p.connected), mode = room.settings.mode;
  if (ps.length < 2) return 'Precisa de pelo menos 2 jogadores (use + Robô para testar).';
  if (mode === 'ffa') return '';
  const cnt = {};
  for (const p of ps) cnt[p.team] = (cnt[p.team] || 0) + 1;
  if (Object.keys(cnt).length < 2) return 'Precisa de pelo menos 2 times com gente.';
  if (mode === 'duos' && Object.values(cnt).some((c) => c > 2)) return 'Cada dupla tem no máximo 2 jogadores.';
  return '';
}

// ---------- estado enviado ----------
function stateMsg(room, p) {
  return {
    t: 'state', code: room.code, hostId: room.hostId, phase: room.phase, me: p.id, settings: room.settings, modes: MODES,
    order: room.order || [],
    players: plist(room).map((q) => ({ id: q.id, name: q.name, color: q.color, team: q.team, bot: !!q.bot, on: q.connected })),
    teamColors: TEAM_COLORS, result: room.result || null
  };
}
function pushState(room) { for (const p of room.players.values()) if (p.connected) send(p.ws, stateMsg(room, p)); }

// ---------- partida ----------
function spawnPoint(room, p) {
  const mode = room.settings.mode;
  let pool = SPAWNS;
  if (mode === 'teams') pool = SPAWNS.filter((s) => (p.team === 0 ? s[0] < 1000 : s[0] > 1000));
  // escolhe o ponto mais longe dos inimigos vivos
  let best = pool[0], bd = -1;
  for (const s of pool.sort(() => Math.random() - 0.5)) {
    let d = 1e9;
    for (const q of room.players.values()) if (q !== p && q.alive && (mode === 'ffa' || q.team !== p.team)) d = Math.min(d, Math.hypot(q.x - s[0], q.y - s[1]));
    if (d > bd) { bd = d; best = s; }
  }
  return best;
}
function respawn(room, p) {
  const s = spawnPoint(room, p);
  p.x = s[0]; p.y = s[1]; p.hp = MAXHP; p.alive = true; p.weapon = 0; p.ammo = Infinity; p.invUntil = room.time + INVULN; p.a = 0;
}
function startMatch(room) {
  assignTeams2(room);
  room.order = plist(room).map((p) => p.id);
  room.time = 0; room.bullets = []; room.events = []; room.result = null; room.nextBullet = 1;
  room.pickups = PICKS.map((k) => ({ ...k, type: k.kind === 'hp' ? 0 : 1 + Math.floor(Math.random() * 3), on: true, at: 0 }));
  for (const p of room.players.values()) { p.kills = 0; p.deaths = 0; p.lastShot = -9; p.alive = false; p.in = { mx: 0, my: 0, a: 0, f: false }; if (p.connected) respawn(room, p); }
  room.phase = 'play';
  room.endsAt = room.settings.minutes * 60;
  pushState(room);
}
// mantém as equipes que os jogadores escolheram no lobby (só corrige o modo "todos contra todos")
function assignTeams2(room) { if (room.settings.mode === 'ffa') assignTeams(room); }

function damage(room, victim, dmg, killer, weapon) {
  if (!victim.alive || room.time < victim.invUntil) return;
  victim.hp -= dmg;
  room.events.push([0, Math.round(victim.x), Math.round(victim.y)]);
  if (victim.hp <= 0) {
    victim.alive = false; victim.hp = 0; victim.deaths++; victim.respawnAt = room.time + RESPAWN;
    if (killer && killer !== victim) killer.kills++;
    room.events.push([1, room.order.indexOf(killer ? killer.id : victim.id), room.order.indexOf(victim.id), weapon, Math.round(victim.x), Math.round(victim.y)]);
  }
}
const sameSide = (room, a, b) => a === b || (room.settings.mode !== 'ffa' && a.team === b.team);

function teamKills(room) {
  const t = {};
  for (const p of room.players.values()) t[p.team] = (t[p.team] || 0) + (p.kills || 0);
  return t;
}
function checkEnd(room) {
  const s = room.settings;
  let done = room.time >= room.endsAt;
  if (s.mode === 'ffa') { if (plist(room).some((p) => p.kills >= s.target)) done = true; }
  else { if (Object.values(teamKills(room)).some((k) => k >= s.target)) done = true; }
  if (!done) return;
  room.phase = 'end';
  if (s.mode === 'ffa') {
    const rank = plist(room).sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    room.result = { mode: s.mode, winner: rank[0].id, rows: rank.map((p) => ({ id: p.id, kills: p.kills, deaths: p.deaths })) };
  } else {
    const tk = teamKills(room), best = Math.max(...Object.values(tk));
    const winners = Object.keys(tk).filter((k) => tk[k] === best).map(Number);
    room.result = { mode: s.mode, winTeams: winners, teamKills: tk, rows: plist(room).sort((a, b) => b.kills - a.kills).map((p) => ({ id: p.id, kills: p.kills, deaths: p.deaths, team: p.team })) };
  }
  pushState(room);
}

// ---------- robôs ----------
function botThink(room, b) {
  const ai = b.ai || (b.ai = { next: 0, tx: b.x, ty: b.y, stuck: 0, lx: b.x, ly: b.y, strafe: 1, wx: b.x, wy: b.y });
  if (room.time < ai.next) return;
  ai.next = room.time + 0.25 + Math.random() * 0.15;
  let tgt = null, bd = 1e9;
  for (const q of room.players.values()) {
    if (!q.alive || sameSide(room, b, q) || room.time < q.invUntil) continue;
    const d = Math.hypot(q.x - b.x, q.y - b.y);
    if (d < 950 && d < bd && los(b.x, b.y, q.x, q.y)) { bd = d; tgt = q; }
  }
  ai.target = tgt ? tgt.id : null;
  if (Math.random() < 0.3) ai.strafe *= -1;
  // anda até um item útil ou ponto aleatório
  if (!tgt) {
    if (Math.hypot(ai.wx - b.x, ai.wy - b.y) < 40 || ai.stuck > 3) {
      let pick = null, pd = 1e9;
      for (const k of room.pickups) if (k.on && (k.kind === 'w' || b.hp < 70)) { const d = Math.hypot(k.x - b.x, k.y - b.y); if (d < pd && Math.random() < 0.6) { pd = d; pick = k; } }
      let foe = null, fd = 1e9;
      for (const q of room.players.values()) if (q.alive && !sameSide(room, b, q)) { const d = Math.hypot(q.x - b.x, q.y - b.y); if (d < fd) { fd = d; foe = q; } }
      if (foe && Math.random() < 0.6) { ai.wx = foe.x; ai.wy = foe.y; }
      else if (pick) { ai.wx = pick.x; ai.wy = pick.y; } else { const s = SPAWNS[Math.floor(Math.random() * SPAWNS.length)]; ai.wx = s[0]; ai.wy = s[1]; }
      ai.stuck = 0;
    }
  }
  if (Math.hypot(b.x - ai.lx, b.y - ai.ly) < 6) ai.stuck++; else ai.stuck = 0;
  ai.lx = b.x; ai.ly = b.y;
}
function botControl(room, b) {
  botThink(room, b);
  const ai = b.ai, t = ai.target && room.players.get(ai.target);
  let mx = 0, my = 0, a = b.in.a, f = false;
  if (t && t.alive) {
    const dx = t.x - b.x, dy = t.y - b.y, d = Math.hypot(dx, dy) || 1;
    const lead = d / WEAPONS[b.weapon].speed;
    const ang = Math.atan2(dy + (t.in ? t.in.my * SPEED * lead : 0), dx + (t.in ? t.in.mx * SPEED * lead : 0));
    a = ang + (Math.random() - 0.5) * 0.16;
    const want = b.weapon === 2 ? 160 : b.weapon === 3 ? 520 : 300;
    const dir = d > want + 60 ? 1 : d < want - 60 ? -1 : 0;
    mx = (dx / d) * dir + (-dy / d) * ai.strafe * 0.8; my = (dy / d) * dir + (dx / d) * ai.strafe * 0.8;
    f = d < (b.weapon === 3 ? 900 : b.weapon === 2 ? 320 : 650);
  } else {
    const dx = ai.wx - b.x, dy = ai.wy - b.y, d = Math.hypot(dx, dy) || 1;
    mx = dx / d; my = dy / d; a = Math.atan2(my, mx);
    if (ai.stuck > 1) { mx += (Math.random() - 0.5) * 2; my += (Math.random() - 0.5) * 2; }
  }
  const m = Math.hypot(mx, my) || 1;
  b.in = { mx: mx / Math.max(1, m), my: my / Math.max(1, m), a, f };
}

// ---------- laço do jogo ----------
function fire(room, p) {
  const w = WEAPONS[p.weapon];
  if (room.time - p.lastShot < w.rate) return;
  p.lastShot = room.time;
  for (let i = 0; i < w.pellets; i++) {
    const ang = p.a + (Math.random() - 0.5) * 2 * w.spread;
    room.bullets.push({ id: room.nextBullet++, x: p.x + Math.cos(p.a) * (R + 6), y: p.y + Math.sin(p.a) * (R + 6), vx: Math.cos(ang) * w.speed, vy: Math.sin(ang) * w.speed, life: w.life, o: p.id, w: p.weapon, dmg: w.dmg });
  }
  room.events.push([3, Math.round(p.x + Math.cos(p.a) * (R + 8)), Math.round(p.y + Math.sin(p.a) * (R + 8)), p.weapon, room.order.indexOf(p.id)]);
  if (p.weapon !== 0 && --p.ammo <= 0) { p.weapon = 0; p.ammo = Infinity; }
}

function step(room) {
  room.time += DT;
  for (const p of room.players.values()) {
    if (p.bot && p.alive) botControl(room, p);
    if (!p.connected && !p.bot) { p.alive = false; continue; }
    if (!p.alive) { if (room.time >= p.respawnAt && p.connected) respawn(room, p); continue; }
    const i = p.in;
    const m = Math.hypot(i.mx, i.my);
    const k = m > 1 ? 1 / m : 1;
    p.x += i.mx * k * SPEED * DT; p.y += i.my * k * SPEED * DT;
    pushOut(p);
    p.a = i.a;
    if (i.f) fire(room, p);
    for (const pk of room.pickups) {
      if (!pk.on || Math.hypot(pk.x - p.x, pk.y - p.y) > R + 14) continue;
      if (pk.kind === 'hp') { if (p.hp >= MAXHP) continue; p.hp = Math.min(MAXHP, p.hp + 45); }
      else { p.weapon = pk.type; p.ammo = WEAPONS[pk.type].ammo; }
      pk.on = false; pk.at = room.time + (pk.kind === 'hp' ? 18 : 14);
      room.events.push([2, room.pickups.indexOf(pk), room.order.indexOf(p.id)]);
    }
  }
  for (const pk of room.pickups) if (!pk.on && room.time >= pk.at) { pk.on = true; if (pk.kind === 'w') pk.type = 1 + Math.floor(Math.random() * 3); }
  // balas (em passos curtos para não atravessar paredes)
  const keep = [];
  for (const b of room.bullets) {
    const steps = Math.ceil((Math.hypot(b.vx, b.vy) * DT) / 14);
    let dead = false;
    for (let s = 0; s < steps && !dead; s++) {
      b.x += (b.vx * DT) / steps; b.y += (b.vy * DT) / steps;
      if (b.x < 0 || b.y < 0 || b.x > W || b.y > H || inWall(b.x, b.y)) { dead = true; room.events.push([4, Math.round(b.x), Math.round(b.y)]); break; }
      const owner = room.players.get(b.o);
      for (const q of room.players.values()) {
        if (!q.alive || q.id === b.o || (owner && sameSide(room, owner, q))) continue;
        if (Math.hypot(q.x - b.x, q.y - b.y) < R + 3) { damage(room, q, b.dmg, owner, b.w); dead = true; break; }
      }
    }
    b.life -= DT;
    if (!dead && b.life > 0) keep.push(b);
  }
  room.bullets = keep;
  checkEnd(room);
}

function snapshot(room) {
  const msg = {
    t: 's', left: Math.max(0, Math.round((room.endsAt - room.time) * 10) / 10),
    p: room.order.map((id) => { const p = room.players.get(id); return p ? [Math.round(p.x), Math.round(p.y), Math.round(p.a * 100) / 100, Math.round(p.hp), p.weapon, p.alive ? 1 : 0, p.kills, p.deaths, room.time < p.invUntil ? 1 : 0, p.ammo === Infinity ? -1 : p.ammo, p.connected ? 1 : 0, Math.max(0, Math.ceil(p.respawnAt - room.time))] : [0, 0, 0, 0, 0, 0, 0, 0, 0, -1, 0, 0]; }),
    b: room.bullets.map((b) => [Math.round(b.x), Math.round(b.y), Math.round(b.vx), Math.round(b.vy), room.order.indexOf(b.o), b.w]),
    k: room.pickups.map((k) => (k.on ? (k.kind === 'hp' ? 9 : k.type) : -1)),
    e: room.events
  };
  room.events = [];
  return msg;
}

setInterval(() => {
  for (const room of rooms.values()) {
    if (room.phase !== 'play') continue;
    try { step(room); } catch (e) { console.error('erro no laço:', e); }
    if (room.phase === 'play') bcast(room, snapshot(room));
  }
}, 1000 / 30);

// ---------- mensagens ----------
function addPlayer(room, ws, name, bot) {
  const base = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 14) || 'Jogador';
  let nm = base, k = 2;
  while (plist(room).some((q) => q.name.toLowerCase() === nm.toLowerCase())) nm = `${base} ${k++}`;
  const used = new Set(plist(room).map((q) => q.color));
  const color = COLORS.find((c) => !used.has(c)) || COLORS[Math.floor(Math.random() * COLORS.length)];
  const p = { id: rid(6), token: rid(16), name: nm, color, ws, connected: true, bot: !!bot, team: 0, x: 0, y: 0, a: 0, hp: 0, alive: false, kills: 0, deaths: 0, weapon: 0, ammo: Infinity, invUntil: 0, respawnAt: 0, lastShot: -9, in: { mx: 0, my: 0, a: 0, f: false }, rm: null };
  room.players.set(p.id, p);
  if (room.phase === 'play') { room.order.push(p.id); p.invUntil = 0; respawn(room, p); }
  placeNewcomer(room, p);
  return p;
}
function placeNewcomer(room, p) {
  const mode = room.settings.mode, n = teamCount(room);
  if (mode === 'ffa') { p.team = plist(room).length; return; }
  const size = Array(n).fill(0);
  for (const q of room.players.values()) if (q !== p) size[q.team]++;
  if (mode === 'duos') { const i = size.findIndex((s) => s < 2); p.team = i < 0 ? size.indexOf(Math.min(...size)) : i; }
  else p.team = size.indexOf(Math.min(...size));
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

function handle(ws, m) {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'ping') return send(ws, { t: 'pong' });
  if (m.t === 'create' || m.t === 'join') {
    if (ws.p) return;
    let room, p, isNew = true;
    if (m.t === 'create') {
      room = { code: rcode(), hostId: null, players: new Map(), phase: 'lobby', settings: { mode: 'ffa', target: 15, minutes: 5 }, order: [], bullets: [], pickups: [], events: [], time: 0, endsAt: 0, nextBullet: 1, result: null };
      rooms.set(room.code, room);
      p = addPlayer(room, ws, m.name); room.hostId = p.id;
    } else {
      room = rooms.get(String(m.room || '').toUpperCase().trim());
      if (!room) return send(ws, { t: 'err', msg: 'Sala não encontrada. Confira o código.', gone: true });
      const old = m.token ? plist(room).find((q) => q.token === m.token && !q.bot) : null;
      if (old) { isNew = false; p = old; clearTimeout(p.rm); p.ws = ws; p.connected = true; if (room.phase === 'play' && !p.alive) { p.respawnAt = room.time; } }
      else {
        if (room.players.size >= MAX_PLAYERS) return send(ws, { t: 'err', msg: 'Sala cheia (máximo 12).' });
        p = addPlayer(room, ws, m.name);
      }
      ensureHost(room);
    }
    ws.p = p; ws.room = room;
    send(ws, { t: 'joined', id: p.id, token: p.token, code: room.code });
    send(ws, { t: 'map', w: W, h: H, walls: WALLS, picks: PICKS.map((k) => [k.x, k.y, k.kind === 'hp' ? 0 : 1]), weapons: WEAPONS.map((x) => ({ name: x.name })), r: R });
    pushState(room);
    return;
  }
  const p = ws.p, room = ws.room;
  if (!p || !room || !rooms.has(room.code)) return;
  const host = room.hostId === p.id;
  switch (m.t) {
    case 'in': {
      if (room.phase !== 'play') return;
      const i = p.in;
      i.mx = clamp(+m.mx || 0, -1, 1); i.my = clamp(+m.my || 0, -1, 1);
      if (Number.isFinite(+m.a)) i.a = +m.a;
      i.f = !!m.f;
      break;
    }
    case 'settings':
      if (!host || room.phase !== 'lobby') return;
      if (MODES[m.mode] && m.mode !== room.settings.mode) { room.settings.mode = m.mode; assignTeams(room); }
      if (m.target !== undefined) room.settings.target = clamp(parseInt(m.target, 10) || 15, 3, 100);
      if (m.minutes !== undefined) room.settings.minutes = clamp(parseInt(m.minutes, 10) || 5, 1, 30);
      pushState(room); break;
    case 'team': {
      if (room.phase !== 'lobby') return;
      const mode = room.settings.mode; if (mode === 'ffa') return;
      const n = teamCount(room), who = host && m.id ? room.players.get(String(m.id)) : p;
      if (!who) return;
      let t = m.team !== undefined ? clamp(m.team | 0, 0, n - 1) : (who.team + 1) % n;
      if (mode === 'duos') { const cnt = plist(room).filter((q) => q !== who && q.team === t).length; if (cnt >= 2) return send(ws, { t: 'err', msg: 'Essa dupla já está cheia.' }); }
      who.team = t; pushState(room); break;
    }
    case 'addbot':
      if (!host || room.phase !== 'lobby' || room.players.size >= MAX_PLAYERS) return;
      { const used = new Set(plist(room).map((q) => q.name)); const b = addPlayer(room, null, BOT_NAMES.find((n) => !used.has(n)) || 'Robô ' + rid(2), true); b.connected = true; }
      pushState(room); break;
    case 'rmbot':
      if (!host || room.phase !== 'lobby') return;
      for (const b of plist(room)) if (b.bot && (!m.id || b.id === m.id)) room.players.delete(b.id);
      pushState(room); break;
    case 'start': {
      if (!host || !['lobby', 'end'].includes(room.phase)) return;
      const err = validTeams(room);
      if (err) return send(ws, { t: 'err', msg: err });
      startMatch(room); break;
    }
    case 'tolobby':
      if (host && ['play', 'end'].includes(room.phase)) { room.phase = 'lobby'; room.result = null; room.bullets = []; pushState(room); }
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
    if (++ws.bucket > 120) return;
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

server.listen(PORT, () => console.log(`TIROTEIO rodando em http://localhost:${PORT}`));
