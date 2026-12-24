'use strict';
/**
 * TOMBO TURBO — servidor da corrida maluca.
 * Cada navegador cuida do próprio boneco (fica liso no celular) e manda a posição.
 * O servidor cuida das salas, do campeonato (3 sorteados ou os 6 estágios), robôs, caixas de poder,
 * cascas, bombas, choque e da chegada.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const TT = require('./shared');

const PORT = process.env.PORT || 3005;
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/manifest+json' };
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
const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });

const rooms = new Map();
const MAX = 12;
const COUNTDOWN = 3.5, END_WAIT = 30, MAX_RACE = 300, BOX_RESPAWN = 2.5, NEXT_WAIT = 12;
const POINTS = [10, 8, 6, 5, 4, 3, 2, 2, 1, 1, 1, 1];
const DIFFS = { facil: { spd: 0.8, err: 0.35, item: 0.4 }, normal: { spd: 0.9, err: 0.18, item: 0.7 }, dificil: { spd: 0.98, err: 0.06, item: 1 } };
const BOT_NAMES = ['Pipoca', 'Trovão', 'Bolinha', 'Faísca', 'Biscoito', 'Foguete', 'Jujuba', 'Turbina', 'Paçoca', 'Cometa', 'Pudim', 'Ventania'];
const COLORS = ['#FF5A4E', '#3AA0FF', '#FFC62E', '#2BD98A', '#B36BFF', '#FF8A1F', '#FF6FB5', '#22D3EE', '#9BE15D', '#F5F5F5', '#6B7BFF', '#C9864A'];
const HATS = 6;
const now = () => Date.now() / 1000;
const rid = (n) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
const rcode = () => { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ'; for (;;) { const c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''); if (!rooms.has(c)) return c; } };
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const bcast = (room, o) => { const s = JSON.stringify(o); for (const p of room.players.values()) if (p.ws && p.ws.readyState === 1) p.ws.send(s); };
const plist = (room) => [...room.players.values()];
const r2 = (v) => Math.round(v * 100) / 100;
const clean = (s, n) => String(s || '').replace(/[<>]/g, '').trim().slice(0, n);

function roomInfo(room) {
  return {
    t: 'room', code: room.code, host: room.host, phase: room.phase, settings: room.settings,
    stages: TT.STAGES.map((s) => s.name),
    players: plist(room).map((p) => ({ id: p.id, name: p.name, color: p.color, hat: p.hat, bot: !!p.bot, voice: p.voice ? 1 : 0 }))
  };
}
function pushRoom(room) { const info = roomInfo(room); for (const p of room.players.values()) send(p.ws, { ...info, you: p.id }); }

function makeRoom() {
  const room = {
    code: rcode(), players: new Map(), host: null, phase: 'lobby',
    settings: { bots: 5, diff: 'normal', mode: 'copa', cupN: 3 }, // mode: 'copa' (cupN estágios sorteados) ou o número do estágio
    stage: 0, cup: null, nextAt: 0,
    t0: 0, boxes: [], traps: [], bombs: [], finished: [], firstFin: 0, tid: 1, lastSnap: 0
  };
  rooms.set(room.code, room);
  return room;
}

function addBot(room) {
  const used = new Set(plist(room).map((p) => p.name));
  const name = BOT_NAMES.find((n) => !used.has(n)) || 'Robô ' + rid(2);
  const usedC = new Set(plist(room).map((p) => p.color));
  const color = COLORS.find((c) => !usedC.has(c)) || COLORS[Math.floor(Math.random() * COLORS.length)];
  const id = 'b' + rid(5);
  room.players.set(id, { id, name, color, hat: Math.floor(Math.random() * HATS), bot: true, ws: null });
}
function syncBots(room) {
  const humans = plist(room).filter((p) => !p.bot).length;
  const want = Math.max(0, Math.min(MAX - humans, room.settings.bots));
  let bots = plist(room).filter((p) => p.bot);
  while (bots.length > want) { room.players.delete(bots.pop().id); }
  while (bots.length < want) { addBot(room); bots = plist(room).filter((p) => p.bot); }
}

// ---------- corrida ----------
function beginCup(room) {
  syncBots(room);
  const N = TT.STAGES.length;
  if (room.settings.mode === 'copa') {
    // quantos estágios o dono escolheu, sorteados; sempre pelo menos um dos novos (com curvas)
    const n = Math.max(2, Math.min(N, room.settings.cupN | 0 || 3));
    const all = [...Array(N).keys()].sort(() => Math.random() - 0.5);
    const order = all.slice(0, n);
    if (!order.some((k) => k >= 3)) order[n - 1] = 3 + Math.floor(Math.random() * (N - 3));
    room.cup = { idx: 0, order, pts: {} }; // ordem sempre aleatória
  } else room.cup = null;
  startRace(room);
}
function startRace(room) {
  room.stage = room.cup ? room.cup.order[room.cup.idx] : Math.max(0, Math.min(TT.STAGES.length - 1, +room.settings.mode || 0));
  TT.useStage(room.stage);
  room.phase = 'race';
  room.nextAt = 0;
  room.t0 = now() + COUNTDOWN;
  room.boxes = TT.ITEM_BOXES.map(() => 0);
  room.traps = []; room.bombs = []; room.finished = []; room.firstFin = 0; room.humansDoneAt = 0;
  const order = plist(room).sort(() => Math.random() - 0.5);
  order.forEach((p, k) => {
    const sp = TT.SPAWNS[k % TT.SPAWNS.length];
    p.spawn = k;
    p.s = TT.newState(sp.x, sp.z);
    p.item = null; p.fin = 0; p.ftime = 0; p.last = now(); p.flags = 0;
    if (p.bot) {
      p.ai = { lane: (Math.random() - 0.5) * 4, it: 1 + Math.random() * 3, stuck: 0, bz: p.s.z, bx: p.s.x, by: p.s.y, wait: 0, react: Math.random() };
      p.inp = { mx: 0, mz: 1, j: 0, d: 0, spd: 1 };
    }
  });
  pushRoom(room);
  bcast(room, { t: 'go', t0: room.t0, now: now(), stage: room.stage, cup: room.cup ? { n: room.cup.idx + 1, of: room.cup.order.length } : null, spawns: order.map((p) => [p.id, p.spawn]) });
}

const raceT = (room) => now() - room.t0;

function rankList(room) {
  return plist(room).filter((p) => p.s).sort((a, b) => {
    if (a.fin && b.fin) return a.ftime - b.ftime;
    if (a.fin) return -1; if (b.fin) return 1;
    return (b.s.ps || 0) - (a.s.ps || 0);
  });
}

function giveItem(room, p) {
  const rk = rankList(room), pos = rk.indexOf(p), frac = rk.length > 1 ? pos / (rk.length - 1) : 0.5;
  const table = frac < 0.34 ? ['casca', 'casca', 'escudo', 'bomba', 'mola', 'turbo']
    : frac < 0.67 ? ['turbo', 'bomba', 'casca', 'escudo', 'mola', 'raio']
      : ['turbo', 'turbo', 'raio', 'bomba', 'mola', 'raio', 'escudo'];
  p.item = table[Math.floor(Math.random() * table.length)];
  send(p.ws, { t: 'item', it: p.item });
}

function useItem(room, p, aim) {
  const it = p.item; if (!it || !p.s || p.fin) return;
  p.item = null;
  const s = p.s;
  if (it === 'turbo' || it === 'mola' || it === 'escudo') {
    if (p.bot) {
      if (it === 'turbo') s.bo = 2.6;
      if (it === 'mola') { s.vy = TT.MOLA_V; s.g = 0; }
      if (it === 'escudo') s.sh = 6;
    }
    bcast(room, { t: 'fx', k: it, id: p.id });
  } else if (it === 'casca') {
    const bx = s.x - Math.sin(s.yaw) * 1.4, bz = s.z - Math.cos(s.yaw) * 1.4;
    const gy = TT.groundAt(bx, bz, s.y + 0.6, raceT(room));
    if (gy < -1e8) return bcast(room, { t: 'fx', k: 'casca', id: p.id });
    const tr = { id: room.tid++, x: r2(bx), y: r2(gy), z: r2(bz), owner: p.id, t: now() };
    room.traps.push(tr);
    if (room.traps.length > 30) { const o = room.traps.shift(); bcast(room, { t: 'trapgone', id: o.id }); }
    bcast(room, { t: 'trap', id: tr.id, x: tr.x, y: tr.y, z: tr.z, by: p.id });
  } else if (it === 'bomba') {
    let yaw = s.yaw;
    if (aim !== undefined && isFinite(aim)) yaw = aim;
    const b = { id: room.tid++, x: s.x + Math.sin(yaw) * 0.8, y: s.y + 1.4, z: s.z + Math.cos(yaw) * 0.8, vx: Math.sin(yaw) * 17 + s.vx * 0.5, vy: 8, vz: Math.cos(yaw) * 17 + Math.max(0, s.vz) * 0.5, age: 0, owner: p.id };
    room.bombs.push(b);
    bcast(room, { t: 'bomb', id: b.id, x: r2(b.x), y: r2(b.y), z: r2(b.z), vx: r2(b.vx), vy: r2(b.vy), vz: r2(b.vz), by: p.id });
  } else if (it === 'raio') {
    const ids = [];
    for (const o of plist(room)) {
      if (o === p || !o.s || o.fin || (o.s.ps || 0) <= (s.ps || 0) + 0.5) continue;
      ids.push(o.id);
      if (o.bot && o.s.sh <= 0) { o.s.st = 1.6; o.s.vx *= 0.2; o.s.vz *= 0.2; }
    }
    bcast(room, { t: 'zap', by: p.id, ids });
  }
}

function finish(room, p, time) {
  if (p.fin) return;
  p.fin = 1; p.ftime = time;
  room.finished.push(p.id);
  if (!room.firstFin) room.firstFin = now();
  bcast(room, { t: 'fin', id: p.id, place: room.finished.length, time: r2(time), wait: END_WAIT });
}

function endRace(room) {
  if (room.phase !== 'race') return;
  room.phase = 'results';
  const rk = rankList(room);
  const res = rk.map((p, k) => ({ id: p.id, name: p.name, color: p.color, hat: p.hat, bot: !!p.bot, place: k + 1, fin: p.fin, time: p.fin ? r2(p.ftime) : null, prog: r2(TT.progress(p.s)), gain: 0 }));
  let cup = null;
  if (room.cup) {
    for (const r of res) { r.gain = r.fin ? (POINTS[r.place - 1] || 1) : (r.prog > 0.5 ? 1 : 0); room.cup.pts[r.id] = (room.cup.pts[r.id] || 0) + r.gain; }
    const last = room.cup.idx >= room.cup.order.length - 1;
    const table = plist(room).map((p) => ({ id: p.id, name: p.name, color: p.color, bot: !!p.bot, pts: room.cup.pts[p.id] || 0 })).sort((a, b) => b.pts - a.pts);
    cup = { n: room.cup.idx + 1, of: room.cup.order.length, last, table, next: last ? null : TT.STAGES[room.cup.order[room.cup.idx + 1]].name, wait: NEXT_WAIT };
    if (!last) room.nextAt = now() + NEXT_WAIT;
  }
  bcast(room, { t: 'end', stage: room.stage, res, cup });
  pushRoom(room);
}
function nextStage(room) {
  if (!room.cup || room.phase !== 'results' || room.cup.idx >= room.cup.order.length - 1) return;
  room.cup.idx++;
  syncBots(room);
  startRace(room);
}

// ---------- robôs (funcionam em qualquer pista, com curvas, água e paredes) ----------
// O robô pensa "de frente para a pista": f = direção do caminho um pouco à frente, l = lado.
const laneX = (s) => { for (const l of TT.LANES) if (s.z > l.z0 && s.z < l.z1 && Math.abs(s.x - l.x) < 8) return l.x; return null; };
function solidAhead(x, z, y) {
  for (const b of TT.BOXES) if (x > b.x0 - 0.3 && x < b.x1 + 0.3 && z > b.z0 - 0.3 && z < b.z1 + 0.3 && b.y0 < y + 1 && b.y1 > y + 0.6) return b;
  return null;
}
function botThink(room, p, t, dt) {
  const s = p.s, ai = p.ai, inp = p.inp, D = DIFFS[room.settings.diff] || DIFFS.normal;
  inp.j = 0; inp.d = 0; inp.spd = D.spd * (0.96 + ai.react * 0.06);
  if (s.rs > 0) return;
  const pa = TT.pathAt(s.x, s.z, {});
  const dir = TT.pathDir(pa.s, 3.5);
  const fx = dir.fx, fz = dir.fz, lx = fz, lz = -fx;
  const along = (x, z) => (x - s.x) * fx + (z - s.z) * fz;
  const lat = (x, z) => (x - s.x) * lx + (z - s.z) * lz;
  const P = (d, l) => [s.x + fx * d + lx * l, s.z + fz * d + lz * l];
  const plusZ = fz > 0.95;
  let tX = pa.cx + lx * ai.lane, tZ = pa.cz + lz * ai.lane, stop = false, slow = 1;
  const aim = (x, z) => { tX = x; tZ = z; };
  const aimLat = (l) => { const q = P(0, l); tX = q[0]; tZ = q[1]; };
  const ln = laneX(s); if (ln !== null && plusZ) aim(ln, s.z);
  // molas à frente: mira numa mola
  let padNear = false;
  { let bpd = 1e9, best = null;
    for (const pd of TT.PADS) if (pd.k === 'bounce' && Math.abs(pd.y - s.y) < 1) {
      const cx = (pd.x0 + pd.x1) / 2, cz = (pd.z0 + pd.z1) / 2, a = along(cx, cz);
      if (a > -3 && a < 12) { const d = Math.abs(lat(cx, cz)); if (d < bpd) { bpd = d; best = [cx, cz]; } }
    }
    if (best) { aim(best[0], best[1]); padNear = true; } }
  // piso que pisca: escolhe o mais seguro à frente
  { const ahead = TT.TILES.filter((tl) => {
      const cx = (tl.x0 + tl.x1) / 2, cz = (tl.z0 + tl.z1) / 2, half = (Math.abs(fx) > 0.5 ? tl.x1 - tl.x0 : tl.z1 - tl.z0) / 2;
      return Math.abs(along(cx, cz) - 1.5) < half && Math.abs(tl.y1 - s.y) < 1 && Math.abs(lat(cx, cz)) < 12;
    });
    if (ahead.length > 1) {
      let best = null, bs = -1e9;
      for (const tl of ahead) {
        const cx = (tl.x0 + tl.x1) / 2, cz = (tl.z0 + tl.z1) / 2, ph = TT.tilePhase(tl, t + 0.3);
        const sc = (ph < TT.TILE_WARN ? 3 : ph < TT.TILE_ON ? 0 : -6) - Math.abs(lat(cx, cz)) * 0.35;
        if (sc > bs) { bs = sc; best = [cx, cz]; }
      }
      aim(best[0], best[1]);
    } }
  // bolas: foge da faixa da bola que vem
  const BR = TT.BALL_RAMP;
  if (TT.BALLS && plusZ && s.z > BR.z0 - 4 && s.z < BR.z1 + 2 && s.x > BR.x0 - 3 && s.x < BR.x1 + 3) {
    const bx = (BR.x0 + BR.x1) / 2;
    let danger = null;
    for (const b of TT.ballsAt(t)) if (b.z > s.z && b.z - s.z < 12 && Math.abs(b.x - s.x) < 2.6) danger = b;
    if (danger) aim(danger.x - bx <= -2 ? bx + 2.2 : danger.x - bx >= 2 ? bx - 2.2 : bx + (ai.lane >= 0 ? 2.6 : -2.6), s.z);
    else aim(bx + (ai.lane > 0 ? 2.2 : -2.2), s.z);
  }
  // meteoros: desvia das marcas vermelhas
  if (TT.METEORS.length) {
    for (const m of TT.meteorsAt(t)) {
      if (m.p < m.P - 1.3 || Math.abs(m.y - s.y) > 2) continue;
      const a = along(m.x, m.z), l = lat(m.x, m.z);
      if (a > -2 && a < 5 && Math.abs(l) < TT.MET_R + 1) { aimLat(l > 0 ? -4 : 4); if (a > 0 && a < 3.2 && m.p > m.P - 0.6) slow = 0.2; }
    }
  }
  // pedras caindo na parede de escalar: fica na coluna livre
  if (TT.FALLS.length) {
    for (const f of TT.FALLS) {
      const a = along(f.x, f.z), l = lat(f.x, f.z);
      if (a > -1 && a < 4 && Math.abs(l) < 1.7) { const q = TT.fallAt(f, t + 0.25); if (q.on && q.y > s.y - 1) aimLat(l > 0 ? l - 2.05 : l + 2.05); }
    }
  }
  // pilar do meio das barras
  for (const sw of TT.SWEEPERS) {
    const a = along(sw.cx, sw.cz);
    if (a > -1.5 && a < 4 && Math.abs(s.y - sw.top) < 1.5) {
      const lp = lat(sw.cx, sw.cz), lt = lat(tX, tZ);
      if (Math.abs(lt - lp) < 2) aimLat(lp + (lp <= 0 ? 2.6 : -2.6));
    }
  }
  // barras: pula (ou mergulha) na hora que o braço chega (nadando também dá para pular)
  for (const sw of TT.SWEEPERS) {
    const dxc = s.x - sw.cx, dzc = s.z - sw.cz, rr = Math.hypot(dxc, dzc);
    const okY = s.sw ? Math.abs(s.y - sw.top) < 1.3 : (s.g && Math.abs(s.y - sw.top) <= 1);
    if (rr > sw.L + 1 || !okY) continue;
    const ang = Math.atan2(dzc, dxc);
    for (const [a0, hi] of sw.arms) {
      const a = a0 + sw.w * t;
      let da = (ang - a) * Math.sign(sw.w); da = ((da % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      const tt = (da - (0.5 / Math.max(rr, 1))) / Math.abs(sw.w);
      if (ai.react * 0.4 < 1 - D.err && tt > 0.04 && tt < (hi ? 0.3 : 0.22)) { if (hi && !s.sw) inp.d = 1; else inp.j = 1; }
    }
  }
  // martelos: espera o martelo passar
  if (plusZ) for (const hm of TT.HAMMERS) {
    const dz = hm.pz - s.z;
    if (dz > 2.3 && dz < (s.bo > 0 ? 7 : 4.8) && Math.abs(s.y - hm.fy) < 0.5 && Math.abs(s.x - hm.px) < 6) {
      let busy = false;
      for (let k = 0; k <= 7; k++) { const hd = TT.hammerHead(hm, t + k * 0.1); if (Math.abs(hd.x - s.x) < 3.0) busy = true; }
      if (busy && ai.react > D.err * 0.5) stop = true;
    }
  }
  ai.wait = Math.max(0, ai.wait - dt);
  // em cima de plataforma que anda: fica no meio dela
  const gi = {};
  if (s.g) { TT.groundAt(s.x, s.z, s.y + 0.1, t, gi); if (gi.k === 2) { const o = TT.moverPos(gi.m, t); aim((gi.m.x0 + gi.m.x1) / 2 + o.dx, (gi.m.z0 + gi.m.z1) / 2 + o.dz); } }
  // no ar depois de um pulo planejado: mira onde vai pousar
  if (!s.g && !s.sw && ai.lt && t < ai.lt.until) aim(ai.lt.x, ai.lt.z);
  // nadando: pula para a margem ou para cima de um tronco
  if (s.sw) {
    const w = TT.waterAt(s.x, s.z);
    const [bx, bz] = P(1.3, 0);
    const gb = TT.groundAt(bx, bz, s.y + 3, t + 0.15);
    if (w && gb > s.y + 0.6 && gb < w.y + 1.4 && s.y > w.y - TT.SWIM_DEPTH - 0.4) inp.j = 1;
  }
  // beirada: pula para o próximo pedaço de chão (pedras, plataformas que andam, elevador)
  if (s.g && !s.sw) {
    const sp = Math.hypot(s.vx, s.vz);
    const [ax, az] = P(0.8 + sp * 0.14, 0);
    const far = TT.groundAt(ax, az, s.y + 0.5, t);
    if (far < s.y - 1 && !TT.waterAt(ax, az) && !solidAhead(ax, az, s.y)) {
      let best = null, bs = 1e9;
      for (let dz = 2; dz <= 5.5; dz += 0.5) for (let dx = -3.5; dx <= 3.5; dx += 0.5) {
        const [qx, qz] = P(dz, dx), [rx, rz] = P(dz + 0.8, dx);
        const gy = TT.groundAt(qx, qz, s.y + 1.6, t + 0.5);
        const gy2 = TT.groundAt(rx, rz, s.y + 1.6, t + 0.6);
        if (gy > s.y - 0.8 && gy < s.y + 1.6 && gy2 > s.y - 0.8) { const sc = Math.abs(dx) * 1.3 + dz * 0.25; if (sc < bs) { bs = sc; best = { dx, dz }; } }
      }
      const [nx, nz] = P(0.7, 0);
      const near = TT.groundAt(nx, nz, s.y + 0.5, t) < s.y - 1;
      if (best && Math.abs(best.dx) < 1.3 + D.err) {
        aimLat(best.dx);
        if (near) { inp.j = 1; const q = P(best.dz, best.dx); ai.lt = { x: q[0], z: q[1], until: t + 0.9 }; }
      } else if (!padNear) { stop = true; if (best) aimLat(best.dx); else aimLat(0); ai.wait = 1; }
    }
  }
  const le = lat(tX, tZ);
  let latc = Math.max(-1, Math.min(1, le * 0.6)), fwd = stop ? 0 : slow;
  if (stop) latc *= 0.4;
  inp.mx = fx * fwd + lx * latc; inp.mz = fz * fwd + lz * latc;
  if (Math.random() < 0.004) ai.lane = (Math.random() - 0.5) * 6;
  // preso no mesmo lugar por muito tempo: volta ao checkpoint
  ai.stuck += dt;
  if (ai.stuck > 6) {
    if (Math.hypot(s.z - ai.bz, s.x - ai.bx, s.y - ai.by) < 1.2 && ai.wait <= 0) s.rs = 0.6;
    ai.stuck = 0; ai.bz = s.z; ai.bx = s.x; ai.by = s.y;
  }
  // poder
  if (p.item) {
    ai.it -= dt;
    if (ai.it <= 0) {
      ai.it = 1 + Math.random() * 3;
      if (Math.random() < D.item) {
        if (p.item === 'bomba') {
          const tgt = plist(room).find((o) => o !== p && o.s && !o.fin && (o.s.ps || 0) > (s.ps || 0) && (o.s.ps || 0) - (s.ps || 0) < 16);
          if (tgt || Math.random() < 0.2) useItem(room, p, tgt ? Math.atan2(tgt.s.x - s.x, tgt.s.z - s.z) : undefined);
        } else if (p.item === 'mola') { if (Math.random() < 0.3 && !s.sw) useItem(room, p); }
        else useItem(room, p);
      }
    }
  }
}

// ---------- laço principal ----------
const TICK = 1 / 30;
setInterval(() => {
  for (const room of rooms.values()) {
    if (room.phase === 'results' && room.nextAt && now() > room.nextAt) nextStage(room);
    if (room.phase !== 'race') continue;
    TT.useStage(room.stage);
    const t = raceT(room), tn = now();
    const list = plist(room);
    for (const p of list) {
      if (!p.bot || !p.s) continue;
      if (p.fin) { p.inp.mx = 0; p.inp.mz = 0.15; }
      else if (t >= 0) botThink(room, p, t, TICK);
      if (t < 0) continue;
      for (let k = 0; k < 2; k++) {
        TT.step(p.s, p.inp, t - TICK + k * TICK / 2, TICK / 2);
        for (const o of list) if (o !== p && o.s) TT.pushPeer(p.s, o.s);
      }
      if (!p.fin && TT.finished(p.s)) finish(room, p, t);
    }
    for (let k = 0; k < room.boxes.length; k++) if (room.boxes[k] && tn > room.boxes[k]) { room.boxes[k] = 0; bcast(room, { t: 'box', i: k, on: 1 }); }
    for (const p of list) {
      if (!p.bot || !p.s || p.s.rs > 0 || p.fin) continue;
      if (!p.item) TT.ITEM_BOXES.forEach((b, k) => {
        if (room.boxes[k]) return;
        const dx = p.s.x - b.x, dy = (p.s.y + 0.8) - b.y, dz = p.s.z - b.z;
        if (dx * dx + dz * dz < 3.6 && Math.abs(dy) < 1.8) { room.boxes[k] = tn + BOX_RESPAWN; bcast(room, { t: 'box', i: k, on: 0, by: p.id }); giveItem(room, p); }
      });
      for (let k = room.traps.length - 1; k >= 0; k--) {
        const tr = room.traps[k];
        if (tr.owner === p.id && tn - tr.t < 1.2) continue;
        if (Math.abs(p.s.x - tr.x) < 0.9 && Math.abs(p.s.z - tr.z) < 0.9 && Math.abs(p.s.y - tr.y) < 0.8) {
          room.traps.splice(k, 1);
          bcast(room, { t: 'trapgone', id: tr.id, hit: p.id });
          if (p.s.sh <= 0) { p.s.sl = 1.4; p.s.vx *= 0.3; p.s.vz *= 0.3; }
        }
      }
    }
    for (let k = room.bombs.length - 1; k >= 0; k--) {
      const b = room.bombs[k];
      b.age += TICK; b.vy -= TT.GRAV * TICK;
      b.x += b.vx * TICK; b.y += b.vy * TICK; b.z += b.vz * TICK;
      const gy = TT.groundAt(b.x, b.z, b.y + 0.5, t);
      if (b.y <= gy + 0.3 || b.age > 1.8 || b.y < -15) {
        room.bombs.splice(k, 1);
        bcast(room, { t: 'boom', id: b.id, x: r2(b.x), y: r2(Math.max(b.y, gy)), z: r2(b.z), by: b.owner });
        for (const o of list) {
          if (!o.bot || !o.s) continue;
          const dx = o.s.x - b.x, dz = o.s.z - b.z, dy = o.s.y - b.y, d = Math.hypot(dx, dy, dz);
          if (d < 4.8) { const f = 1 - d / 5.5, l = Math.hypot(dx, dz) || 1; TT.knock(o.s, dx / l * 16 * f + 1, 9 + 4 * f, dz / l * 16 * f); }
        }
      }
    }
    const humans = list.filter((p) => !p.bot);
    const allHumansDone = humans.length > 0 && humans.every((p) => p.fin);
    const allDone = list.every((p) => p.fin);
    if (allHumansDone && !room.humansDoneAt) { room.humansDoneAt = tn; bcast(room, { t: 'endsoon', s: 8 }); }
    if (allDone || (room.humansDoneAt && tn - room.humansDoneAt > 8) || (room.firstFin && tn - room.firstFin > END_WAIT) || t > MAX_RACE) endRace(room);
    if (tn - room.lastSnap >= 1 / 15) {
      room.lastSnap = tn;
      const rk = rankList(room);
      const snap = list.filter((p) => p.s).map((p) => {
        const s = p.s;
        const fl = p.bot ? TT.flagsOf(s) : p.flags;
        return [p.id, r2(s.x), r2(s.y), r2(s.z), r2(s.yaw), fl, rk.indexOf(p) + 1];
      });
      bcast(room, { t: 'snap', p: snap, T: r2(t) });
    }
  }
}, TICK * 1000);

// ---------- conexões ----------
wss.on('connection', (ws) => {
  let me = null, room = null;
  const leave = () => {
    if (!room || !me) return;
    room.players.delete(me.id);
    const humans = plist(room).filter((p) => !p.bot);
    if (!humans.length) { rooms.delete(room.code); room = null; return; }
    if (room.host === me.id) room.host = humans[0].id;
    bcast(room, { t: 'left', id: me.id });
    pushRoom(room);
    room = null;
  };
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'ping') return send(ws, { t: 'pong', c: m.c, s: now() });
    if (m.t === 'hello') {
      if (room) leave();
      const code = clean(m.code, 4).toUpperCase();
      if (code) {
        room = rooms.get(code);
        if (!room) return send(ws, { t: 'err', msg: 'Essa sala não existe mais. Confira o código.' });
        if (plist(room).filter((p) => !p.bot).length >= MAX) return send(ws, { t: 'err', msg: 'A sala está cheia.' });
      } else room = makeRoom();
      me = { id: 'p' + rid(6), name: clean(m.name, 14) || 'Corredor', color: /^#[0-9A-Fa-f]{6}$/.test(m.color) ? m.color : COLORS[0], hat: Math.max(0, Math.min(HATS - 1, m.hat | 0)), bot: false, ws };
      if (plist(room).length >= MAX) { const b = plist(room).find((p) => p.bot); if (b) room.players.delete(b.id); }
      room.players.set(me.id, me);
      if (!room.host || !room.players.has(room.host)) room.host = me.id;
      if (room.phase === 'lobby') syncBots(room);
      pushRoom(room);
      if (room.phase === 'race') send(ws, { t: 'go', t0: room.t0, now: now(), stage: room.stage, spawns: [], spectate: 1 });
      if (m.quick && room.host === me.id && room.phase === 'lobby') { room.settings.bots = Math.max(5, room.settings.bots); room.settings.mode = 'copa'; beginCup(room); }
      return;
    }
    if (!room || !me) return;
    TT.useStage(room.stage);
    const isHost = room.host === me.id;
    switch (m.t) {
      case 'set':
        if (!isHost || room.phase !== 'lobby') return;
        if (m.bots !== undefined) room.settings.bots = Math.max(0, Math.min(MAX - 1, m.bots | 0));
        if (DIFFS[m.diff]) room.settings.diff = m.diff;
        if (String(m.mode) === 'copa' || (/^[0-9]$/.test(String(m.mode)) && +m.mode < TT.STAGES.length)) room.settings.mode = String(m.mode);
        if (m.cupN !== undefined) { room.settings.cupN = Math.max(2, Math.min(TT.STAGES.length, m.cupN | 0)); room.settings.mode = 'copa'; }
        syncBots(room); pushRoom(room);
        return;
      case 'look':
        me.color = /^#[0-9A-Fa-f]{6}$/.test(m.color) ? m.color : me.color;
        me.hat = Math.max(0, Math.min(HATS - 1, m.hat | 0));
        pushRoom(room);
        return;
      case 'start':
        if (isHost && room.phase !== 'race') beginCup(room);
        return;
      case 'next':
        if (isHost) nextStage(room);
        return;
      case 'lobby':
        if (isHost && room.phase === 'results') { room.phase = 'lobby'; room.cup = null; room.nextAt = 0; syncBots(room); pushRoom(room); }
        return;
      case 's': {
        if (room.phase !== 'race' || !me.s || !Array.isArray(m.p)) return;
        const [x, y, z, yaw, fl] = m.p.map(Number);
        if (![x, y, z, yaw].every(isFinite)) return;
        const s = me.s;
        s.x = x; s.y = y; s.z = z; s.yaw = yaw; me.flags = fl | 0; s.ps = TT.pathS(x, z);
        s.sh = (fl & 32) ? 1 : 0; s.rs = (fl & 64) ? 1 : 0;
        me.last = now();
        return;
      }
      case 'pick': {
        if (room.phase !== 'race' || !me.s || me.item || me.fin) return;
        const k = m.i | 0, b = TT.ITEM_BOXES[k];
        if (!b || room.boxes[k]) return;
        const dx = me.s.x - b.x, dz = me.s.z - b.z;
        if (dx * dx + dz * dz > 36) return;
        room.boxes[k] = now() + BOX_RESPAWN;
        bcast(room, { t: 'box', i: k, on: 0, by: me.id });
        giveItem(room, me);
        return;
      }
      case 'use':
        if (room.phase === 'race' && raceT(room) > 0) useItem(room, me, m.aim);
        return;
      case 'trap': {
        const k = room.traps.findIndex((tr) => tr.id === m.id);
        if (k < 0) return;
        const tr = room.traps[k];
        room.traps.splice(k, 1);
        bcast(room, { t: 'trapgone', id: tr.id, hit: me.id });
        return;
      }
      case 'fin':
        if (room.phase === 'race' && me.s && TT.pathS(me.s.x, me.s.z) > TT.FINISH_Z - 3) finish(room, me, Math.max(1, raceT(room)));
        return;
      case 'leave':
        leave(); send(ws, { t: 'bye' });
        return;
      // conversa por voz: o servidor só repassa os recados de conexão entre os aparelhos
      case 'voice':
        me.voice = !!m.on; pushRoom(room);
        return;
      case 'rtc': {
        const to = room.players.get(m.to);
        if (to && to.ws && to !== me && m.d && typeof m.d === 'object') send(to.ws, { t: 'rtc', from: me.id, d: m.d });
        return;
      }
    }
  });
  ws.on('close', leave);
  ws.on('error', () => {});
});

server.listen(PORT, () => console.log('TOMBO TURBO em http://localhost:' + PORT));
