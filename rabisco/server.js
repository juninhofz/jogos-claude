'use strict';
/**
 * RABISCO - servidor de salas em tempo real.
 * O servidor é a "autoridade": ele sorteia palavras, confere palpites,
 * conta pontos e cuida dos turnos. Os celulares só mostram e enviam traços.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { WebSocketServer } = require('ws');

// outros jogos da pasta "Jogos Claude" que aparecem neste mesmo endereço (ex.: /lobo)
const GAMES = { '/strike': 3002, '/lobo': 3003, '/monges': 3004, '/corrida': 3005 };
function gameFor(url) {
  for (const [prefix, port] of Object.entries(GAMES)) if (url === prefix || url.startsWith(prefix + '/') || url.startsWith(prefix + '?')) return { prefix, port };
  return null;
}
const subPath = (url, prefix) => { const p = url.slice(prefix.length); return p.startsWith('/') ? p : '/' + p; };
const WORDS = require('./words');

const PORT = process.env.PORT || 3000;
const FAST = !!process.env.RABISCO_FAST; // só para testes automáticos
const PUB = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json'
};

const server = http.createServer((req, res) => {
  const g = gameFor(req.url);
  if (g) {
    const up = http.request({ host: '127.0.0.1', port: g.port, path: subPath(req.url, g.prefix), method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Esse jogo está desligado. Abra o servidor dele (iniciar.bat).'); });
    return req.pipe(up);
  }
  let u;
  try { u = decodeURIComponent(req.url.split('?')[0]); } catch { res.writeHead(400); return res.end(); }
  if (u === '/' || u.startsWith('/sala')) u = '/index.html';
  if (u === '/health') { res.writeHead(200); return res.end('ok'); }
  const f = path.normalize(path.join(PUB, u));
  if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(d);
  });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 1536 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const g = gameFor(req.url);
  if (g) {
    const up = net.connect(g.port, '127.0.0.1', () => {
      up.write(`${req.method} ${subPath(req.url, g.prefix)} HTTP/1.1\r\n` + Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
      if (head && head.length) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy());
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

// ---------- utilidades ----------
const rooms = new Map();
const COLORS = ['#FF5A36', '#FFC62E', '#2BD9A0', '#3AA0FF', '#B36BFF', '#FF7AB6', '#7BD13B', '#FF9A3C', '#18B8C9', '#E04B4B', '#8D6E63', '#5C6BC0'];
const MAX_PLAYERS = 12;
const rid = (n) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
const rcode = () => {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  for (;;) {
    const c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
    if (!rooms.has(c)) return c;
  }
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const norm = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#000000');
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const players = (room) => [...room.players.values()];
const connected = (room) => players(room).filter((p) => p.connected);
const bcast = (room, o, exceptId) => { const s = JSON.stringify(o); for (const p of room.players.values()) if (p.connected && p.id !== exceptId && p.ws && p.ws.readyState === 1) p.ws.send(s); };
const sysMsg = (room, text, kind = 'sys') => bcast(room, { t: 'chat', kind, text });

const MODES = {
  classic: { min: 2, label: 'Clássico' },
  free: { min: 1, label: 'Desenho livre' },
  complete: { min: 2, label: 'Complete o desenho' },
  copy: { min: 2, label: 'Copie a imagem' },
  duel: { min: 2, label: 'Duelo' },
  all: { min: 2, label: 'Todos desenham' }
};

// ---------- estado enviado a cada jogador ----------
function snapshot(room, p) {
  const t = room.turn;
  const st = {
    t: 'state', code: room.code, hostId: room.hostId, settings: room.settings, phase: room.phase, me: p.id,
    players: players(room).map((q) => ({ id: q.id, name: q.name, color: q.color, score: q.score, on: q.connected, voice: !!q.voice, kid: !!q.kid, bot: !!q.bot })),
    min: MODES[room.settings.mode].min, images: room.images.length
  };
  if (t) {
    const isDrawer = t.drawers.includes(p.id);
    const showWord = isDrawer || ['vote', 'reveal'].includes(room.phase) || ['all', 'complete'].includes(room.settings.mode);
    st.turn = {
      no: t.no, total: room.queue.length, drawers: t.drawers, left: Math.max(0, t.endsAt - Date.now()), dur: t.dur,
      hint: t.hint, sub: t.sub || 0, subTotal: t.seq ? t.seq.length : 0, word: showWord ? t.word : null,
      options: ['choosing', 'theme'].includes(room.phase) && t.drawers[0] === p.id ? t.options : null,
      guessed: [...t.guessed], done: t.done ? [...t.done] : [], voted: t.votes.size, voters: t.voters.length,
      myVote: t.votes.has(p.id) ? t.votes.get(p.id) : null,
      canVote: t.voters.includes(p.id), markable: markable(room, p)
    };
    if (room.phase === 'reveal') st.turn.result = t.result;
  }
  return st;
}
// quem pode confirmar o acerto de quem: quem desenha confirma os palpiteiros;
// o anfitrião confirma as crianças (que ainda não sabem escrever)
function markable(room, p) {
  const t = room.turn;
  if (!t || room.phase !== 'drawing' || ['all', 'free', 'complete', 'copy'].includes(room.settings.mode)) return [];
  const isD = t.drawers.includes(p.id), host = room.hostId === p.id;
  return connected(room).filter((q) => !t.drawers.includes(q.id) && !t.guessed.has(q.id) && q.id !== p.id && (isD || (host && q.kid))).map((q) => q.id);
}
function pushState(room) { for (const p of room.players.values()) if (p.connected) send(p.ws, snapshot(room, p)); }

// ---------- palavras ----------
function pickWord(room) {
  const s = room.settings;
  const custom = s.custom.filter((w) => !room.used.has(w));
  const base = WORDS.filter((w) => !room.used.has(w));
  let pool;
  if (custom.length && (s.onlyCustom || Math.random() < 0.4)) pool = custom;
  else if (base.length) pool = base;
  else if (s.custom.length) pool = s.custom;
  else { room.used.clear(); pool = WORDS; }
  if (!pool.length) { room.used.clear(); pool = WORDS; }
  const w = pool[Math.floor(Math.random() * pool.length)];
  room.used.add(w);
  return w;
}
const mask = (word, shown) => [...word].map((ch, i) => (/[\p{L}\p{N}]/u.test(ch) ? (shown.has(i) ? ch : '_') : ch)).join('');

// ---------- fluxo do jogo ----------
function clearTimers(room) {
  clearTimeout(room.timer); room.timer = null;
  for (const h of room.hintTimers) clearTimeout(h);
  room.hintTimers = [];
}
const D = (ms) => (FAST ? Math.min(ms, 400) : ms);

function startGame(room) {
  if (room.settings.mode === 'free') return startFree(room);
  if (room.settings.mode === 'complete') return startComplete(room);
  const ids = shuffle(connected(room).map((p) => p.id));
  const n = ids.length, s = room.settings;
  const q = [];
  if (s.mode === 'classic') {
    for (let r = 0; r < s.rounds; r++) for (const id of ids) q.push([id]);
  } else if (s.mode === 'duel') {
    const total = Math.ceil((n * s.rounds) / 2);
    for (let k = 0; k < total; k++) {
      const ai = (2 * k) % n;
      let bi = (2 * k + 1 + Math.floor((2 * k) / n)) % n;
      if (bi === ai) bi = (bi + 1) % n;
      q.push([ids[ai], ids[bi]]);
    }
  } else if (s.mode === 'copy') {
    room.images.forEach(() => q.push(ids.slice()));
  } else {
    for (let r = 0; r < s.rounds; r++) q.push(ids.slice());
  }
  room.queue = q; room.idx = -1; room.used = new Set(); room.turn = null;
  for (const p of room.players.values()) p.score = 0;
  nextTurn(room);
}

// ---------- desenho livre (tela dividida, sem palavra nem tempo) ----------
function startFree(room) {
  clearTimers(room);
  const ids = connected(room).map((p) => p.id);
  room.queue = [ids]; room.idx = 0; room.used = new Set();
  for (const p of room.players.values()) p.score = 0;
  room.turn = { no: 1, drawers: ids, word: '', options: null, strokes: ids.map(() => []), guides: ids.map(() => []), guessed: new Set(), votes: new Map(), voters: [], hint: '', result: null, deltas: {}, endsAt: Date.now() + 1e9, dur: 1e9, startedAt: Date.now() };
  room.phase = 'drawing';
  pushState(room); sendSync(room);
}

// ---------- complete o desenho (quadro único, cada um na sua vez) ----------
function startComplete(room) {
  clearTimers(room);
  room.cOrder = shuffle(connected(room).map((p) => p.id));
  room.idx = -1; room.used = new Set(); room.turn = null;
  room.queue = Array.from({ length: room.settings.rounds }, () => 0);
  for (const p of room.players.values()) p.score = 0;
  nextComplete(room);
}
function nextComplete(room) {
  clearTimers(room);
  room.idx++;
  const ids = room.cOrder.filter((id) => room.players.get(id)?.connected);
  if (room.idx >= room.settings.rounds || ids.length < 2) { sysMsg(room, 'Fim dos desenhos! Foi muito divertido.'); return backToLobby(room); }
  const k = room.idx % ids.length;
  const seq = ids.slice(k).concat(ids.slice(0, k));
  const t = room.turn = { no: room.idx + 1, drawers: [seq[0]], seq, sub: 0, subStart: 0, word: '', options: [pickWord(room), pickWord(room), pickWord(room), pickWord(room)],
    strokes: [[]], guides: [[]], guessed: new Set(), votes: new Map(), voters: [], hint: '', result: null, deltas: {}, endsAt: 0, dur: 0, done: new Set() };
  room.phase = 'theme'; t.dur = D(40000); t.endsAt = Date.now() + t.dur;
  room.timer = setTimeout(() => setTheme(room, ''), t.dur);
  const st = room.players.get(seq[0]);
  if (st.bot || st.kid) room.hintTimers.push(setTimeout(() => setTheme(room, ''), D(1500)));
  sysMsg(room, `${st.name} escolhe o tema…`);
  pushState(room); sendSync(room);
}
function setTheme(room, text) {
  const t = room.turn;
  if (!t || room.phase !== 'theme') return;
  clearTimers(room);
  t.word = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 40) || t.options[0];
  t.options = null;
  startSub(room);
}
function startSub(room) {
  clearTimers(room);
  const t = room.turn;
  while (t.sub < t.seq.length && !room.players.get(t.seq[t.sub])?.connected) t.sub++;
  if (t.sub >= t.seq.length) return completeReveal(room);
  const id = t.seq[t.sub];
  t.drawers = [id]; t.subStart = t.strokes[0].length; t.done = new Set();
  room.phase = 'drawing'; t.dur = FAST ? 8000 : room.settings.time * 1000; t.endsAt = Date.now() + t.dur;
  room.timer = setTimeout(() => endSub(room), t.dur);
  if (room.players.get(id).bot) {
    for (let i = 0; i < 3; i++) botLater(room, t, t.dur * rnd(0.1, 0.6), () => botScribble(room, t, 0));
    botLater(room, t, t.dur * 0.7, () => endSub(room));
  }
  pushState(room);
}
function endSub(room) {
  const t = room.turn;
  if (!t || room.phase !== 'drawing') return;
  clearTimers(room);
  t.sub++;
  startSub(room);
}
function completeReveal(room) {
  const t = room.turn;
  clearTimers(room);
  t.drawers = [t.seq[t.seq.length - 1]];
  t.result = { word: t.word, complete: true, deltas: {} };
  room.phase = 'reveal'; t.dur = D(45000); t.endsAt = Date.now() + t.dur;
  room.timer = setTimeout(() => nextComplete(room), t.dur);
  pushState(room);
}

function nextTurn(room) {
  clearTimers(room);
  const mode = room.settings.mode;
  if (connected(room).length < MODES[mode].min) return endGame(room);
  for (;;) {
    room.idx++;
    if (room.idx >= room.queue.length) return endGame(room);
    const drawers = room.queue[room.idx].filter((id) => room.players.get(id)?.connected);
    const need = mode === 'duel' || mode === 'all' || mode === 'copy' ? 2 : 1;
    if (drawers.length < need) continue;
    room.turn = {
      no: room.idx + 1, drawers, word: null, options: null, strokes: drawers.map(() => []), guides: drawers.map(() => []),
      guessed: new Set(), votes: new Map(), voters: [], hint: '', result: null, deltas: {},
      endsAt: 0, dur: 0, startedAt: 0, image: mode === 'copy' ? room.images[room.idx] || null : null
    };
    break;
  }
  const t = room.turn;
  if (mode === 'classic' && !room.players.get(t.drawers[0]).kid) {
    t.options = [pickWord(room), pickWord(room), pickWord(room)];
    room.phase = 'choosing'; t.dur = D(15000); t.endsAt = Date.now() + t.dur;
    room.timer = setTimeout(() => chooseWord(room, Math.floor(Math.random() * 3)), t.dur);
    sysMsg(room, `${room.players.get(t.drawers[0]).name} está escolhendo a palavra…`);
    if (room.players.get(t.drawers[0]).bot) botLater(room, t, 1500, () => chooseWord(room, Math.floor(Math.random() * 3)));
  } else {
    t.word = mode === 'copy' ? '' : pickWord(room);
    startDrawing(room);
  }
  pushState(room);
  sendSync(room);
}

function chooseWord(room, i) {
  const t = room.turn;
  if (!t || room.phase !== 'choosing') return;
  clearTimers(room);
  t.word = t.options[clamp(i | 0, 0, 2)];
  t.options = null;
  startDrawing(room);
  pushState(room);
}

function startDrawing(room) {
  const t = room.turn, s = room.settings;
  room.phase = 'drawing';
  t.dur = FAST ? 15000 : s.time * 1000; t.startedAt = Date.now(); t.endsAt = t.startedAt + t.dur;
  const letters = [...t.word].map((ch, i) => (/[\p{L}\p{N}]/u.test(ch) ? i : -1)).filter((i) => i >= 0);
  t.shown = new Set();
  t.hint = mask(t.word, t.shown);
  if (s.mode !== 'all' && s.mode !== 'copy') {
    const order = shuffle(letters);
    const steps = letters.length >= 6 ? [0.45, 0.7] : letters.length >= 3 ? [0.6] : [];
    steps.forEach((f, k) => {
      room.hintTimers.push(setTimeout(() => {
        if (room.phase !== 'drawing' || room.turn !== t) return;
        t.shown.add(order[k]); t.hint = mask(t.word, t.shown); pushState(room);
      }, t.dur * f));
    });
  }
  room.timer = setTimeout(() => endDrawing(room), t.dur);
  if (t.image) bcast(room, { t: 'image', data: t.image });
  botsStartDrawing(room);
}

function endDrawing(room) {
  const t = room.turn;
  if (!t || room.phase !== 'drawing') return;
  clearTimers(room);
  if (room.settings.mode === 'classic') return reveal(room);
  startVote(room);
}

function startVote(room) {
  const t = room.turn, mode = room.settings.mode;
  t.voters = connected(room).filter((p) => (mode === 'duel' ? !t.drawers.includes(p.id) : true)).map((p) => p.id);
  if (!t.voters.length) return reveal(room);
  room.phase = 'vote'; t.dur = D(mode === 'all' || mode === 'copy' ? 25000 : 18000); t.endsAt = Date.now() + t.dur;
  room.timer = setTimeout(() => reveal(room), t.dur);
  botsVote(room);
  if (mode === 'copy') sendSync(room);
  pushState(room);
}

function addScore(room, id, pts) {
  const p = room.players.get(id), t = room.turn;
  if (!p || !pts) return;
  p.score += pts;
  t.deltas[id] = (t.deltas[id] || 0) + pts;
}

function reveal(room) {
  const t = room.turn;
  if (!t || room.phase === 'reveal') return;
  clearTimers(room);
  const mode = room.settings.mode;
  let tally = null, winners = [];
  if (mode !== 'classic') {
    tally = t.drawers.map(() => 0);
    for (const slot of t.votes.values()) if (tally[slot] !== undefined) tally[slot]++;
    const max = Math.max(0, ...tally);
    tally.forEach((c, i) => { addScore(room, t.drawers[i], c * 100); if (max > 0 && c === max) winners.push(i); });
    winners.forEach((i) => addScore(room, t.drawers[i], 200));
  }
  t.result = { word: t.word, tally, winners, deltas: t.deltas, nobody: mode !== 'all' && mode !== 'copy' && t.guessed.size === 0 };
  room.phase = 'reveal'; t.dur = D(mode === 'classic' ? 6000 : 8000); t.endsAt = Date.now() + t.dur;
  room.timer = setTimeout(() => nextTurn(room), t.dur);
  pushState(room);
}

function endGame(room) {
  clearTimers(room);
  room.phase = 'end'; room.turn = null;
  pushState(room);
}

function backToLobby(room) {
  clearTimers(room);
  room.phase = 'lobby'; room.turn = null; room.queue = [];
  for (const p of room.players.values()) p.score = 0;
  pushState(room);
}

// jogador saiu / desconectou no meio do turno: confere se o turno ainda faz sentido
function checkProgress(room) {
  const t = room.turn;
  if (!t) return;
  if (room.phase === 'drawing') {
    const alive = t.drawers.filter((id) => room.players.get(id)?.connected);
    const mode = room.settings.mode;
    if (mode === 'free') return;
    if (mode === 'complete') { if (!alive.length) return endSub(room); return; }
    if (alive.length < (mode === 'classic' ? 1 : 1)) return reveal(room);
    if (mode !== 'all' && mode !== 'copy') {
      const guessers = connected(room).filter((p) => !t.drawers.includes(p.id));
      if (guessers.length && guessers.every((p) => t.guessed.has(p.id))) return endDrawing(room);
      if (!guessers.length && mode === 'classic') return endDrawing(room);
    }
  } else if (room.phase === 'theme') {
    if (!room.players.get(t.drawers[0])?.connected) return setTheme(room, '');
  } else if (room.phase === 'choosing') {
    if (!room.players.get(t.drawers[0])?.connected) return nextTurn(room);
  } else if (room.phase === 'vote') {
    t.voters = t.voters.filter((id) => room.players.get(id)?.connected);
    if (!t.voters.length || [...t.votes.keys()].filter((id) => t.voters.includes(id)).length >= t.voters.length) return reveal(room);
  }
  if (connected(room).length < MODES[room.settings.mode].min && room.phase !== 'lobby' && room.phase !== 'end') {
    if (['free', 'complete'].includes(room.settings.mode)) backToLobby(room); else endGame(room);
  }
}

function sendSync(room, onlyPlayer) {
  const t = room.turn;
  if (!t) return;
  const hidden = room.settings.mode === 'copy' && !room.settings.live && room.phase === 'drawing';
  const msg = { t: 'sync', strokes: t.strokes, guides: t.guides };
  if (onlyPlayer) {
    if (hidden) msg.strokes = t.strokes.map((arr, i) => (t.drawers[i] === onlyPlayer.id ? arr : []));
    send(onlyPlayer.ws, msg);
    if (t.image) send(onlyPlayer.ws, { t: 'image', data: t.image });
  } else if (hidden) {
    for (const q of room.players.values()) if (q.connected && q.ws) send(q.ws, { ...msg, strokes: t.strokes.map((arr, i) => (t.drawers[i] === q.id ? arr : [])) });
  } else bcast(room, msg);
}

// ---------- robôs (para testar sozinho) ----------
const BOT_NAMES = ['Robô Beep', 'Robô Bolt', 'Robô Pixel', 'Robô Fofo', 'Robô Zap', 'Robô Nino', 'Robô Tico', 'Robô Lua'];
function addBot(room) {
  if (room.players.size >= MAX_PLAYERS) return;
  const used = new Set(players(room).map((q) => q.name));
  const name = BOT_NAMES.find((n) => !used.has(n)) || 'Robô ' + rid(2);
  const usedC = new Set(players(room).map((q) => q.color));
  const color = COLORS.find((c) => !usedC.has(c)) || COLORS[0];
  const b = { id: rid(6), token: rid(16), name, color, score: 0, ws: null, connected: true, bot: true, rm: null };
  room.players.set(b.id, b);
  sysMsg(room, `${name} entrou na sala.`);
}
const rnd = (a, b) => a + Math.random() * (b - a);
function botLater(room, t, ms, fn) {
  room.hintTimers.push(setTimeout(() => { if (room.turn === t) fn(); }, ms));
}
function botScribble(room, t, slot) {
  const arr = t.strokes[slot];
  let x = rnd(0.15, 0.85), y = rnd(0.15, 0.85);
  const p = [[x, y]];
  const n = 12 + Math.floor(Math.random() * 18);
  for (let i = 0; i < n; i++) { x = clamp(x + rnd(-0.12, 0.12), 0.05, 0.95); y = clamp(y + rnd(-0.12, 0.12), 0.05, 0.95); p.push([+x.toFixed(3), +y.toFixed(3)]); }
  const st = { id: (Math.random() * 1e9) | 0, c: ['#E53935', '#3AA0FF', '#7CB342', '#FF7043', '#8E44AD', '#1B1B1F'][Math.floor(Math.random() * 6)], w: [6, 10, 14][Math.floor(Math.random() * 3)], p };
  arr.push(st);
  bcast(room, { t: 'stroke', slot, guide: false, id: st.id, c: st.c, w: st.w, first: true, p });
}
function botsStartDrawing(room) {
  const t = room.turn, mode = room.settings.mode;
  for (const b of players(room).filter((q) => q.bot && q.connected)) {
    const slot = t.drawers.indexOf(b.id);
    if (slot >= 0) {
      const k = 3 + Math.floor(Math.random() * 4);
      for (let i = 0; i < k; i++) botLater(room, t, t.dur * rnd(0.08, 0.65), () => { if (room.phase === 'drawing') botScribble(room, t, slot); });
      if (mode !== 'classic') botLater(room, t, t.dur * 0.72, () => botDone(room, t, b));
    } else if (mode !== 'all' && mode !== 'copy' && Math.random() < 0.8) {
      botLater(room, t, t.dur * rnd(0.15, 0.8), () => { if (room.phase === 'drawing' && !t.guessed.has(b.id)) grantCorrect(room, b); });
    }
  }
}
function botDone(room, t, b) {
  if (room.phase !== 'drawing') return;
  t.done = t.done || new Set(); t.done.add(b.id);
  pushState(room);
  const alive = t.drawers.filter((id) => room.players.get(id)?.connected);
  if (alive.every((id) => t.done.has(id))) endDrawing(room);
}
function botsVote(room) {
  const t = room.turn;
  for (const b of players(room).filter((q) => q.bot && t.voters.includes(q.id))) {
    botLater(room, t, rnd(1500, 5000), () => {
      if (room.phase !== 'vote' || t.votes.has(b.id)) return;
      const opts = t.drawers.map((id, i) => i).filter((i) => t.drawers[i] !== b.id);
      if (!opts.length) return;
      t.votes.set(b.id, opts[Math.floor(Math.random() * opts.length)]);
      pushState(room); checkProgress(room);
    });
  }
}

// ---------- palpites ----------
function grantCorrect(room, p, by) {
  const t = room.turn, mode = room.settings.mode;
  if (!t || t.guessed.has(p.id)) return;
  const left = Math.max(0, t.endsAt - Date.now()) / t.dur;
  const pts = 100 + Math.round(400 * left);
  t.guessed.add(p.id);
  addScore(room, p.id, pts);
  if (mode === 'classic') addScore(room, t.drawers[0], 60);
  bcast(room, { t: 'chat', kind: 'ok', text: `${p.name} acertou! +${pts}${by ? ' (confirmado por ' + by.name + ')' : ''}`, who: p.id });
  pushState(room);
  checkProgress(room);
}
function onGuess(room, p, raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!text) return;
  const t = room.turn, mode = room.settings.mode;
  const playing = room.phase === 'drawing' && t && !['all', 'free', 'complete', 'copy'].includes(mode);
  if (playing) {
    const isDrawer = t.drawers.includes(p.id);
    if (isDrawer || t.guessed.has(p.id)) {
      // quem já sabe a resposta só conversa com quem também sabe
      const msg = JSON.stringify({ t: 'chat', kind: 'team', from: p.id, name: p.name, color: p.color, text });
      for (const q of room.players.values()) if (q.connected && q.ws && (t.drawers.includes(q.id) || t.guessed.has(q.id))) q.ws.send(msg);
      return;
    }
    const g = norm(text), w = norm(t.word);
    if (g && g === w) {
      grantCorrect(room, p);
      return;
    }
    if (w.length > 3 && lev(g, w) <= 1) send(p.ws, { t: 'chat', kind: 'close', text: `"${text}" está quase lá!` });
  }
  bcast(room, { t: 'chat', kind: 'msg', from: p.id, name: p.name, color: p.color, text });
}

// ---------- mensagens dos clientes ----------
function cleanSettings(room, m) {
  const s = room.settings;
  if (['classic', 'duel', 'all', 'free', 'complete', 'copy'].includes(m.mode)) s.mode = m.mode;
  if (m.live !== undefined) s.live = !!m.live;
  if (m.rounds !== undefined) s.rounds = clamp(parseInt(m.rounds, 10) || 2, 1, 5);
  if (m.time !== undefined) s.time = clamp(parseInt(m.time, 10) || 80, 15, 600);
  if (m.onlyCustom !== undefined) s.onlyCustom = !!m.onlyCustom;
  if (m.custom !== undefined) {
    s.custom = String(m.custom).split(/[\n,;]+/).map((w) => w.trim().slice(0, 30)).filter(Boolean).slice(0, 80);
  }
}

function addPlayer(room, ws, name) {
  let base = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 14) || 'Jogador';
  let nm = base, k = 2;
  while (players(room).some((q) => q.name.toLowerCase() === nm.toLowerCase())) nm = `${base} ${k++}`;
  const used = new Set(players(room).map((q) => q.color));
  const color = COLORS.find((c) => !used.has(c)) || COLORS[Math.floor(Math.random() * COLORS.length)];
  const p = { id: rid(6), token: rid(16), name: nm, color, score: 0, ws, connected: true, rm: null };
  room.players.set(p.id, p);
  return p;
}

function ensureHost(room) {
  const h = room.players.get(room.hostId);
  if (h && h.connected) return;
  const n = connected(room).find((q) => !q.bot);
  if (n) room.hostId = n.id;
}

function removePlayer(room, p) {
  room.players.delete(p.id);
  ensureHost(room);
  if (!players(room).some((q) => !q.bot)) { clearTimers(room); rooms.delete(room.code); return; }
  pushState(room);
  checkProgress(room);
}

function handle(ws, m) {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'ping') return send(ws, { t: 'pong' });

  if (m.t === 'create' || m.t === 'join') {
    if (ws.p) return;
    let room, p, isNew = true;
    if (m.t === 'create') {
      room = { code: rcode(), hostId: null, players: new Map(), phase: 'lobby', queue: [], idx: -1, turn: null, timer: null, hintTimers: [], used: new Set(),
        settings: { mode: 'classic', rounds: 2, time: 80, custom: [], onlyCustom: false, live: false }, images: [], born: Date.now() };
      rooms.set(room.code, room);
      p = addPlayer(room, ws, m.name);
      room.hostId = p.id;
    } else {
      room = rooms.get(String(m.room || '').toUpperCase().trim());
      if (!room) return send(ws, { t: 'err', msg: 'Sala não encontrada. Confira o código.', gone: true });
      const old = m.token ? players(room).find((q) => q.token === m.token) : null;
      if (old) {
        isNew = false;
        p = old; clearTimeout(p.rm); p.ws = ws; p.connected = true;
      } else {
        if (room.players.size >= MAX_PLAYERS) return send(ws, { t: 'err', msg: 'Sala cheia (máximo 12 jogadores).' });
        p = addPlayer(room, ws, m.name);
      }
      ensureHost(room);
    }
    ws.p = p; ws.room = room;
    send(ws, { t: 'joined', id: p.id, token: p.token, code: room.code });
    send(ws, snapshot(room, p));
    if (room.hostId === p.id && room.images.length) send(ws, { t: 'imgs', list: room.images });
    sendSync(room, p);
    if (isNew) sysMsg(room, `${p.name} entrou na sala.`);
    pushState(room);
    return;
  }

  const p = ws.p, room = ws.room;
  if (!p || !room || !rooms.has(room.code)) return;
  const t = room.turn;
  const isHost = room.hostId === p.id;

  switch (m.t) {
    case 'settings':
      if (!isHost || room.phase !== 'lobby') return;
      cleanSettings(room, m); pushState(room); break;
    case 'start':
      if (!isHost || !['lobby', 'end'].includes(room.phase)) return;
      if (connected(room).length < MODES[room.settings.mode].min) return send(ws, { t: 'err', msg: `Este modo precisa de pelo menos ${MODES[room.settings.mode].min} jogadores.` });
      if (room.settings.mode === 'copy' && !room.images.length) return send(ws, { t: 'err', msg: 'Adicione pelo menos uma imagem para copiar.' });
      startGame(room); break;
    case 'addimage': {
      if (!isHost || room.phase !== 'lobby') return;
      const d = String(m.data || '');
      if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(d) || d.length > 900000 || room.images.length >= 5) return send(ws, { t: 'err', msg: 'Imagem inválida ou limite de 5 imagens.' });
      room.images.push(d); send(ws, { t: 'imgs', list: room.images }); pushState(room); break;
    }
    case 'rmimage':
      if (!isHost || room.phase !== 'lobby') return;
      room.images.splice(m.i | 0, 1); send(ws, { t: 'imgs', list: room.images }); pushState(room); break;
    case 'addbot':
      if (isHost && room.phase === 'lobby') { addBot(room); pushState(room); } break;
    case 'rmbot': {
      if (!isHost || room.phase !== 'lobby') return;
      for (const b of players(room)) if (b.bot && (!m.id || b.id === m.id)) room.players.delete(b.id);
      pushState(room); break;
    }
    case 'again':
      if (isHost && room.phase === 'end') backToLobby(room); break;
    case 'skip':
      if (isHost && room.phase === 'reveal') { if (room.settings.mode === 'complete') nextComplete(room); else nextTurn(room); } break;
    case 'pick':
      if (room.phase === 'choosing' && t && t.drawers[0] === p.id) chooseWord(room, m.i); break;
    case 'guess': case 'chat':
      onGuess(room, p, m.text); break;
    case 'stroke': {
      if (room.phase !== 'drawing' || !t) return;
      const slot = t.drawers.indexOf(p.id);
      if (slot < 0 || !Array.isArray(m.p)) return;
      const isG = !!m.g;
      let target = slot;
      if (isG) {
        if (!['duel', 'free'].includes(room.settings.mode)) return;
        target = m.slot | 0;
        if (target === slot || target < 0 || target >= t.drawers.length) return;
      }
      const pts = m.p.slice(0, 200).map((q) => [clamp(+q[0] || 0, 0, 1), clamp(+q[1] || 0, 0, 1)]);
      const arr = isG ? t.guides[target] : t.strokes[slot];
      const first = !!m.first;
      const total = arr.reduce((a, s) => a + s.p.length, 0);
      if (total > 40000 || arr.length > 6000) return;
      if (first) arr.push({ id: m.id | 0, c: safeColor(m.c), w: clamp(+m.w || 6, 1, 60), p: [] });
      const s = arr[arr.length - 1];
      if (!s) return;
      s.p.push(...pts);
      if (!(room.settings.mode === 'copy' && !room.settings.live)) bcast(room, { t: 'stroke', slot: target, guide: isG, id: s.id, c: s.c, w: s.w, first, p: pts }, p.id);
      break;
    }
    case 'undo': case 'clear': {
      if (room.phase !== 'drawing' || !t) return;
      const slot = t.drawers.indexOf(p.id);
      if (slot < 0) return;
      if (room.settings.mode === 'complete') {
        // no quadro compartilhado, cada um só apaga o que fez na própria vez
        if (m.t === 'undo') { if (t.strokes[slot].length <= t.subStart) return; t.strokes[slot].pop(); bcast(room, { t: 'undo', slot }); }
        else { t.strokes[slot].length = t.subStart; bcast(room, { t: 'trunc', slot, n: t.subStart }); }
        break;
      }
      if (m.t === 'undo') t.strokes[slot].pop(); else t.strokes[slot] = [];
      bcast(room, { t: m.t, slot });
      break;
    }
    case 'gundo': case 'gclear': {
      if (room.phase !== 'drawing' || !t || !['duel', 'free'].includes(room.settings.mode) || !t.drawers.includes(p.id)) return;
      const sl = m.slot | 0;
      if (sl < 0 || sl >= t.drawers.length) return;
      if (m.t === 'gundo') t.guides[sl].pop(); else t.guides[sl] = [];
      bcast(room, { t: m.t, slot: sl });
      break;
    }
    case 'kid':
      p.kid = !!m.on; pushState(room); break;
    case 'voice':
      p.voice = !!m.on; pushState(room); break;
    case 'rtc': {
      const to = room.players.get(String(m.to));
      if (to && to.connected && to.id !== p.id) send(to.ws, { t: 'rtc', from: p.id, d: m.d });
      break;
    }
    case 'mark': {
      if (room.phase !== 'drawing' || !t) return;
      const q = room.players.get(String(m.id));
      if (!q || !markable(room, p).includes(q.id)) return;
      grantCorrect(room, q, p);
      break;
    }
    case 'theme':
      if (room.phase === 'theme' && t && t.drawers[0] === p.id) setTheme(room, m.text);
      break;
    case 'tolobby':
      if (isHost && ['free', 'complete'].includes(room.settings.mode) && !['lobby', 'end'].includes(room.phase)) backToLobby(room);
      break;
    case 'done': {
      if (room.settings.mode === 'complete') {
        if (room.phase === 'drawing' && t && t.drawers[0] === p.id) endSub(room);
        return;
      }
      if (room.phase !== 'drawing' || !t || ['classic', 'free'].includes(room.settings.mode) || !t.drawers.includes(p.id)) return;
      t.done = t.done || new Set(); t.done.add(p.id);
      pushState(room);
      const alive = t.drawers.filter((id) => room.players.get(id)?.connected);
      if (alive.every((id) => t.done.has(id))) endDrawing(room);
      break;
    }
    case 'vote': {
      if (room.phase !== 'vote' || !t || !t.voters.includes(p.id)) return;
      const slot = m.slot | 0;
      if (slot < 0 || slot >= t.drawers.length || t.drawers[slot] === p.id) return;
      t.votes.set(p.id, slot);
      pushState(room);
      checkProgress(room);
      break;
    }
    case 'leave':
      ws.p = null; ws.room = null;
      removePlayer(room, p);
      break;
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
    ensureHost(room);
    pushState(room);
    checkProgress(room);
    clearTimeout(p.rm);
    p.rm = setTimeout(() => { if (!p.connected && rooms.has(room.code)) removePlayer(room, p); }, room.phase === 'lobby' ? 15000 : 120000);
  });
});

// mantém a conexão viva e derruba quem sumiu
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false; try { ws.ping(); } catch {}
  }
  for (const [code, room] of rooms) if (!connected(room).length && Date.now() - room.born > 600000 && !room.players.size) rooms.delete(code);
}, 25000);

server.listen(PORT, () => console.log(`RABISCO rodando em http://localhost:${PORT}`));
