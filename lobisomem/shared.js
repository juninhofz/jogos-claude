/**
 * LUA CHEIA — mapa da ilha e movimento (usado igual no servidor e no navegador).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LC = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // ilha ampliada (23/12/2026): a ilha cresceu 50% (KI); a vila antiga se espalhou 15% (K)
  // e sobrou uma faixa nova em volta para as cabanas e lugares novos
  const K = 1.5, KI = 2.0, OCX = 1600, OCY = 1150;
  const W = 6400, H = 4800;
  const CX = 3200, CY = 2300, RX = 2800, RY = 1860;
  const MV = (x, y, k) => [Math.round(CX + (x - OCX) * (k || K)), Math.round(CY + (y - OCY) * (k || K))];
  const DL = (x, y, k) => { const p = MV(x, y, k); return [p[0] - x, p[1] - y]; };
  const PR = 17;            // raio do "pé" do personagem
  const SPEED = 265;        // px por segundo
  const GHOST_SPEED = 345;

  // gerador pseudo-aleatório com semente (mapa igual em todo lugar)
  function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

  const shapeF = (a) => 1 + 0.05 * Math.sin(3 * a + 0.5) + 0.035 * Math.sin(5 * a + 2) + 0.02 * Math.sin(9 * a + 1);
  function ring(scale, n) {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, f = shapeF(a) * scale;
      pts.push([CX + Math.cos(a) * RX * f, CY + Math.sin(a) * RY * f]);
    }
    return pts;
  }
  const ISLAND = ring(1, 140);       // linha da areia com a água
  const WALK = ring(0.955, 140);     // até onde dá para andar
  const GRASS = ring(0.86, 140);     // começo da grama
  const SHALLOW = ring(1.07, 140);   // água rasa
  // "quanto para dentro" um ponto está (1 = borda da ilha)
  function islandK(x, y) {
    const dx = (x - CX) / RX, dy = (y - CY) / RY, a = Math.atan2(dy, dx);
    return Math.hypot(dx, dy) / shapeF(a);
  }
  // ponto na faixa nova: ângulo em graus (0 = leste, 90 = sul) e "quanto para fora" (k)
  const RING = (deg, k) => { const a = deg * Math.PI / 180, f = shapeF(a) * k; return [Math.round(CX + Math.cos(a) * RX * f), Math.round(CY + Math.sin(a) * RY * f)]; };
  const DOCK_D = DL(1605, 1930, KI);
  const DOCK = [1562 + DOCK_D[0], 1930 + DOCK_D[1], 1648 + DOCK_D[0], 2290 + DOCK_D[1]];
  const inDock = (x, y) => x > DOCK[0] + 6 && x < DOCK[2] - 6 && y > DOCK[1] && y < DOCK[3] - 8;
  function walkable(x, y) { return islandK(x, y) < 0.955 || inDock(x, y); }

  // ---------- cabanas ----------
  const T = 14, DOOR = 78;
  const HUTS = [
    { id: 'pescador', name: 'Cabana do Pescador', x: 1010, y: 1600, w: 280, h: 210, door: 'e', roof: '#C8553D', wall: '#B98B5E' },
    { id: 'vovo', name: 'Casa da Vovó', x: 600, y: 860, w: 270, h: 220, door: 'e', roof: '#7B5EA7', wall: '#E2C290' },
    { id: 'armazem', name: 'Armazém', x: 1230, y: 470, w: 360, h: 240, door: 's', roof: '#3F7CAC', wall: '#A0764E' },
    { id: 'ferreiro', name: 'Ferraria', x: 2060, y: 600, w: 280, h: 220, door: 's', roof: '#5B5B66', wall: '#9C7A5B' },
    { id: 'curandeira', name: 'Cabana da Curandeira', x: 2240, y: 1330, w: 270, h: 220, door: 'w', roof: '#2E9E6E', wall: '#C9A877' }
  ];
  const OLD_HUTS = HUTS.map((h) => ({ id: h.id, x: h.x, y: h.y, w: h.w, h: h.h }));
  const HUT_D = {};
  for (const h of HUTS) { const d = DL(h.x + h.w / 2, h.y + h.h / 2); HUT_D[h.id] = d; h.x += d[0]; h.y += d[1]; }
  // cabanas novas (já nas coordenadas novas)
  const NEW_HUTS = [
    { id: 'padaria', name: 'Padaria', at: RING(180, 0.78), w: 290, h: 220, door: 'e', roof: '#D9822B', wall: '#E8C9A0', art: 'na' },
    { id: 'celeiro', name: 'Celeiro', at: RING(140, 0.75), w: 330, h: 240, door: 'n', roof: '#B03A2E', wall: '#C0392B', art: 'no' },
    { id: 'biblioteca', name: 'Biblioteca', at: RING(42, 0.78), w: 300, h: 230, door: 'w', roof: '#2C5F8A', wall: '#D8C3A5', art: 'na' },
    { id: 'escola', name: 'Escola', at: RING(-62, 0.74), w: 320, h: 220, door: 's', roof: '#E0B02B', wall: '#F2E6CF', art: 'na' }
  ];
  for (const h of NEW_HUTS) { h.x = h.at[0] - h.w / 2; h.y = h.at[1] - h.h / 2; delete h.at; HUT_D[h.id] = [0, 0]; HUTS.push(h); }
  const HB = (id) => HUTS.find((h) => h.id === id);
  const RECTS = [];
  for (const h of HUTS) {
    const x0 = h.x, y0 = h.y, x1 = h.x + h.w, y1 = h.y + h.h;
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, g = DOOR / 2;
    const side = (s, a, b) => {
      if (h.door !== s) return [a];
      return b;
    };
    side('n', [x0, y0, x1, y0 + T], [[x0, y0, mx - g, y0 + T], [mx + g, y0, x1, y0 + T]]).forEach((r) => RECTS.push(r));
    side('s', [x0, y1 - T, x1, y1], [[x0, y1 - T, mx - g, y1], [mx + g, y1 - T, x1, y1]]).forEach((r) => RECTS.push(r));
    side('w', [x0, y0, x0 + T, y1], [[x0, y0, x0 + T, my - g], [x0, my + g, x0 + T, y1]]).forEach((r) => RECTS.push(r));
    side('e', [x1 - T, y0, x1, y1], [[x1 - T, y0, x1, my - g], [x1 - T, my + g, x1, y1]]).forEach((r) => RECTS.push(r));
    const o = 46;
    h.doorPt = h.door === 'n' ? [mx, y0 - o] : h.door === 's' ? [mx, y1 + o] : h.door === 'w' ? [x0 - o, my] : [x1 + o, my];
    h.mid = [mx, my];
  }
  // móveis com colisão (mesas, camas, prateleiras) — retângulos dentro das cabanas
  const FURN = [
    // [x0,y0,x1,y1, tipo, cabana]
    [1030, 1620, 1110, 1680, 'bed', 'pescador'], [1180, 1740, 1270, 1790, 'shelf', 'pescador'],
    [620, 880, 700, 940, 'bed', 'vovo'], [770, 1000, 850, 1060, 'table', 'vovo'],
    [1250, 490, 1340, 540, 'crates', 'armazem'], [1480, 490, 1570, 540, 'crates', 'armazem'], [1250, 620, 1310, 690, 'crates', 'armazem'],
    [2080, 620, 2160, 680, 'anvil', 'ferreiro'], [2250, 620, 2320, 700, 'forge', 'ferreiro'],
    [2420, 1350, 2490, 1420, 'shelf', 'curandeira'], [2400, 1470, 2490, 1530, 'bed', 'curandeira']
  ];
  { // móveis das cabanas novas, relativos ao canto da cabana
    const add = (id, x0, y0, x1, y1, k) => { const h = HB(id); FURN.push([h.x + x0, h.y + y0, h.x + x1, h.y + y1, k, id]); };
    add('padaria', 20, 20, 110, 80, 'oven'); add('padaria', 170, 130, 260, 190, 'table'); add('padaria', 190, 20, 270, 60, 'shelf');
    add('celeiro', 20, 20, 120, 90, 'hay'); add('celeiro', 210, 20, 310, 90, 'hay'); add('celeiro', 20, 160, 100, 220, 'crates');
    add('biblioteca', 20, 20, 280, 55, 'books'); add('biblioteca', 20, 170, 110, 210, 'books'); add('biblioteca', 170, 110, 250, 160, 'table');
    add('escola', 20, 20, 300, 40, 'board'); add('escola', 35, 100, 105, 140, 'desk'); add('escola', 215, 100, 285, 140, 'desk'); add('escola', 35, 160, 105, 195, 'desk'); add('escola', 215, 160, 285, 195, 'desk');
  }
  for (const f of FURN) { const d = HUT_D[f[5]]; f[0] += d[0]; f[2] += d[0]; f[1] += d[1]; f[3] += d[1]; RECTS.push([f[0], f[1], f[2], f[3]]); }
  RECTS.push([DOCK[0] - 8, DOCK[1] + 60, DOCK[0] + 2, DOCK[3]]); // corrimão do cais (esq)
  RECTS.push([DOCK[2] - 2, DOCK[1] + 60, DOCK[2] + 8, DOCK[3]]); // corrimão do cais (dir)

  // ---------- pontos especiais ----------
  const box = (r) => { const d = DL((r[0] + r[2]) / 2, (r[1] + r[3]) / 2); return { r: [r[0] + d[0], r[1] + d[1], r[2] + d[0], r[3] + d[1]], d, old: r }; };
  const FIRE = MV(1600, 1130);
  const LIGHTHOUSE = MV(2560, 650, KI * 0.97);
  const LH_D = [LIGHTHOUSE[0] - 2560, LIGHTHOUSE[1] - 650];
  const WELL = MV(1900, 980);
  const POND = { x: MV(1250, 1240)[0], y: MV(1250, 1240)[1], rx: 165, ry: 105 };
  const G_ = box([380, 1230, 640, 1450]), C_ = box([1960, 1700, 2110, 1800]), O_ = box([2620, 1020, 2860, 1300]);
  const GARDEN = G_.r, COOP = C_.r, ORCHARD = O_.r;
  const CIRCLES = [
    [FIRE[0], FIRE[1], 34], [WELL[0], WELL[1], 30], [LIGHTHOUSE[0], LIGHTHOUSE[1], 74]
  ];
  for (let i = -2; i <= 2; i++) CIRCLES.push([POND.x + i * POND.rx * 0.36, POND.y, POND.ry * Math.sqrt(1 - Math.pow(i * 0.36, 2)) * 0.95]);
  RECTS.push([COOP[0], COOP[1], COOP[2], COOP[3] - 40]); // galinheiro (casinha)
  // ---------- lugares novos ao ar livre ----------
  const MILL = RING(-100, 0.82);                                   // moinho
  const FIELD = [MILL[0] - 470, MILL[1] - 120, MILL[0] - 150, MILL[1] + 150]; // campo de trigo (dá para andar no meio)
  const MINE = RING(-140, 0.82);                                    // mina nas pedras
  const HIVES = RING(8, 0.82);                                     // colmeias
  const PEN = (() => { const c = RING(116, 0.82); return [c[0] - 170, c[1] - 110, c[0] + 170, c[1] + 110]; })(); // curral
  const CLOTHES = (() => { const h = HB('padaria'); return [h.x + h.w / 2, h.y - 170]; })(); // varal
  CIRCLES.push([MILL[0], MILL[1], 78]);
  CIRCLES.push([MINE[0], MINE[1], 120], [MINE[0] - 130, MINE[1] - 40, 70], [MINE[0] + 125, MINE[1] - 50, 65]);
  for (let i = 0; i < 5; i++) CIRCLES.push([HIVES[0] - 40 + (i % 2) * 80, HIVES[1] - 160 + i * 80, 24]);
  { const g = 90, mx = (PEN[0] + PEN[2]) / 2, T2 = 10; // cerca com porteira no norte
    RECTS.push([PEN[0], PEN[1], mx - g / 2, PEN[1] + T2], [mx + g / 2, PEN[1], PEN[2], PEN[1] + T2], [PEN[0], PEN[3] - T2, PEN[2], PEN[3]], [PEN[0], PEN[1], PEN[0] + T2, PEN[3]], [PEN[2] - T2, PEN[1], PEN[2], PEN[3]]); }
  CIRCLES.push([CLOTHES[0] - 130, CLOTHES[1], 10], [CLOTHES[0] + 130, CLOTHES[1], 10]);

  // ---------- tarefas ----------
  // tipo: hold (segurar), tap (tocar várias vezes), timing (parar na faixa), pick (tocar nos itens)
  const TASKS = [
    { id: 'poco', name: 'Tirar água do poço', x: 1900, y: 1050, kind: 'hold', icon: 'bucket', place: 'no poço' },
    { id: 'horta', name: 'Regar a horta', x: 510, y: 1340, kind: 'hold', icon: 'drop', place: 'na horta' },
    { id: 'lenha', name: 'Cortar lenha', x: 880, y: 540, kind: 'tap', icon: 'axe', place: 'na serraria' },
    { id: 'farol', name: 'Acender o farol', x: 2560, y: 760, kind: 'timing', icon: 'flame', place: 'no farol' },
    { id: 'pescar', name: 'Pescar no cais', x: 1605, y: 2080, kind: 'timing', icon: 'fish', place: 'no cais' },
    { id: 'barco', name: 'Consertar o barco', x: 1605, y: 2245, kind: 'tap', icon: 'hammer', place: 'no barco' },
    { id: 'patos', name: 'Dar comida aos patos', x: 1250, y: 1370, kind: 'pick', icon: 'duck', place: 'na lagoa' },
    { id: 'ovos', name: 'Pegar os ovos', x: 2035, y: 1830, kind: 'pick', icon: 'egg', place: 'no galinheiro' },
    { id: 'frutas', name: 'Colher frutas', x: 2740, y: 1160, kind: 'pick', icon: 'apple', place: 'no pomar' },
    { id: 'rede', name: 'Remendar a rede', x: 1150, y: 1700, kind: 'tap', icon: 'net', place: 'na Cabana do Pescador' },
    { id: 'sopa', name: 'Mexer a sopa da vovó', x: 730, y: 970, kind: 'hold', icon: 'pot', place: 'na Casa da Vovó' },
    { id: 'caixas', name: 'Arrumar as caixas', x: 1410, y: 600, kind: 'pick', icon: 'box', place: 'no Armazém' },
    { id: 'ferradura', name: 'Martelar a ferradura', x: 2200, y: 730, kind: 'timing', icon: 'anvil', place: 'na Ferraria' },
    { id: 'ervas', name: 'Misturar as ervas', x: 2350, y: 1440, kind: 'hold', icon: 'leaf', place: 'na Cabana da Curandeira' }
  ];
  { // tarefas novas (coordenadas novas)
    const hp = (id, fx, fy) => { const h = HB(id); return [Math.round(h.x + h.w * fx), Math.round(h.y + h.h * fy)]; };
    const N = (id, name, p, kind, icon, place) => TASKS.push({ id, name, x: 0, y: 0, nx: p[0], ny: p[1], kind, icon, place });
    N('pao', 'Amassar o pão', hp('padaria', 0.62, 0.45), 'hold', 'bread', 'na Padaria');
    N('forno', 'Assar o pão no forno', hp('padaria', 0.25, 0.6), 'timing', 'oven', 'na Padaria');
    N('feno', 'Empilhar o feno', hp('celeiro', 0.5, 0.45), 'tap', 'hay', 'no Celeiro');
    N('ovelhas', 'Juntar as ovelhas', [(PEN[0] + PEN[2]) / 2, (PEN[1] + PEN[3]) / 2 + 20], 'pick', 'sheep', 'no curral');
    N('trigo', 'Moer o trigo', [MILL[0] + 10, MILL[1] + 120], 'hold', 'wheat', 'no moinho');
    N('sacos', 'Contar os sacos de farinha', [MILL[0] + 150, MILL[1] + 40], 'order', 'sack', 'no moinho');
    N('pedras', 'Quebrar pedras na mina', [MINE[0] + 40, MINE[1] + 175], 'tap', 'pick', 'na mina');
    N('cristais', 'Achar os cristais', [MINE[0] - 150, MINE[1] + 110], 'pick', 'gem', 'na mina');
    N('mel', 'Tirar o mel das colmeias', [HIVES[0] - 120, HIVES[1]], 'simon', 'bee', 'nas colmeias');
    N('livros', 'Arrumar os livros', hp('biblioteca', 0.4, 0.5), 'order', 'book', 'na Biblioteca');
    N('mural', 'Pintar o mural da escola', hp('escola', 0.5, 0.32), 'simon', 'brush', 'na Escola');
    N('roupa', 'Estender a roupa', [CLOTHES[0], CLOTHES[1] + 60], 'pick', 'shirt', 'no varal');
    N('trigal', 'Colher o trigo', [(FIELD[0] + FIELD[2]) / 2, (FIELD[1] + FIELD[3]) / 2], 'pick', 'wheat', 'no trigal');
  }
  { // cada tarefa antiga anda junto com o lugar onde fica
    const inR = (x, y, r, m) => x > r[0] - m && x < r[2] + m && y > r[1] - m && y < r[3] + m;
    for (const t of TASKS) {
      if (t.nx) { t.x = t.nx; t.y = t.ny; continue; } // tarefa nova: já está nas coordenadas novas
      let d = null;
      for (const h of OLD_HUTS) if (inR(t.x, t.y, [h.x, h.y, h.x + h.w, h.y + h.h], 0)) d = HUT_D[h.id];
      if (!d && t.x > 1540 && t.x < 1670 && t.y > 1900) d = DOCK_D;
      if (!d && t.id === 'farol') d = LH_D;
      for (const b of [G_, C_, O_]) if (!d && inR(t.x, t.y, b.old, 80)) d = b.d;
      if (!d) d = DL(t.x, t.y);
      t.x += d[0]; t.y += d[1];
    }
  }
  const TASK_R = 95; // distância para usar

  // ---------- caminhos (só visual, e árvores evitam) ----------
  const PATHS = [];
  for (const h of HUTS) PATHS.push([FIRE[0], FIRE[1], h.doorPt[0], h.doorPt[1]]);
  const DCX = (DOCK[0] + DOCK[2]) / 2;
  PATHS.push([FIRE[0], FIRE[1], DCX, DOCK[1] + 30]);
  PATHS.push([FIRE[0], FIRE[1], WELL[0], WELL[1] + 60]);
  PATHS.push([HUTS[3].doorPt[0], HUTS[3].doorPt[1], LIGHTHOUSE[0], LIGHTHOUSE[1] + 110]);
  const TK = (id) => TASKS.find((t) => t.id === id);
  PATHS.push([HUTS[1].doorPt[0], HUTS[1].doorPt[1], (GARDEN[0] + GARDEN[2]) / 2, GARDEN[1]]);
  PATHS.push([HUTS[4].doorPt[0], HUTS[4].doorPt[1], ORCHARD[0] + 30, (ORCHARD[1] + ORCHARD[3]) / 2]);
  PATHS.push([FIRE[0], FIRE[1], TK('ovos').x, TK('ovos').y]);
  PATHS.push([HUTS[2].doorPt[0], HUTS[2].doorPt[1], TK('lenha').x + 20, TK('lenha').y + 60]);

  for (const id of ['padaria', 'celeiro', 'biblioteca', 'escola']) { const h = HB(id); PATHS.push([FIRE[0], FIRE[1], h.doorPt[0], h.doorPt[1]]); }
  PATHS.push([HUTS[2].doorPt[0], HUTS[2].doorPt[1], MILL[0], MILL[1] + 90]);
  PATHS.push([HUTS[1].doorPt[0], HUTS[1].doorPt[1], MINE[0] + 40, MINE[1] + 150]);
  PATHS.push([HUTS[4].doorPt[0], HUTS[4].doorPt[1], HIVES[0] - 90, HIVES[1]]);
  PATHS.push([HB('celeiro').doorPt[0], HB('celeiro').doorPt[1], (PEN[0] + PEN[2]) / 2, PEN[1] - 30]);
  const segDist = (px, py, s) => {
    const [ax, ay, bx, by] = s, dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0; t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - ax - dx * t, py - ay - dy * t);
  };
  const inRect = (x, y, r, m) => x > r[0] - m && x < r[2] + m && y > r[1] - m && y < r[3] + m;
  function nearFeature(x, y, m) {
    for (const h of HUTS) if (inRect(x, y, [h.x, h.y, h.x + h.w, h.y + h.h], m)) return true;
    for (const t of TASKS) if (Math.hypot(x - t.x, y - t.y) < 70 + m * 0.4) return true;
    for (const c of CIRCLES) if (Math.hypot(x - c[0], y - c[1]) < c[2] + m) return true;
    if (Math.hypot(x - FIRE[0], y - FIRE[1]) < 250) return true;
    for (const s of PATHS) if (segDist(x, y, s) < 46) return true;
    if (inRect(x, y, GARDEN, 30) || inRect(x, y, COOP, 40)) return true;
    if (inRect(x, y, FIELD, 30) || inRect(x, y, PEN, 50)) return true;
    if (Math.hypot(x - MILL[0], y - MILL[1]) < 170 || Math.hypot(x - MINE[0], y - MINE[1]) < 260 || Math.hypot(x - HIVES[0], y - HIVES[1]) < 230) return true;
    if (Math.abs(x - CLOTHES[0]) < 170 && Math.abs(y - CLOTHES[1]) < 60) return true;
    if (Math.abs(x - DCX) < 120 && y > DOCK[1] - 80) return true;
    return false;
  }
  // árvores: [x, y, tamanho, tipo]  tipo 0 = árvore redonda, 1 = pinheiro, 2 = coqueiro, 3 = árvore de fruta
  const TREES = [];
  const ROCKS = [];
  const BUSHES = [];
  const FLOWERS = [];
  (function placeNature() {
    const R = rng(7);
    const ok = (x, y, d) => { for (const t of TREES) if (Math.hypot(x - t[0], y - t[1]) < d) return false; return true; };
    let tries = 0;
    while (TREES.length < 260 && tries++ < 12000) {
      const x = 150 + R() * (W - 300), y = 150 + R() * (H - 300), k = islandK(x, y);
      if (k > 0.84 || nearFeature(x, y, 50)) continue;
      if (x > ORCHARD[0] - 40 && x < ORCHARD[2] + 40 && y > ORCHARD[1] - 40 && y < ORCHARD[3] + 40) continue;
      if (!ok(x, y, 95)) continue;
      TREES.push([Math.round(x), Math.round(y), 0.85 + R() * 0.4, (x < 2400 && y < 1500) || R() < 0.25 ? 1 : 0]);
    }
    tries = 0; let palms = 0;
    while (palms < 56 && tries++ < 4000) {
      const x = 100 + R() * (W - 200), y = 100 + R() * (H - 200), k = islandK(x, y);
      if (k < 0.87 || k > 0.93 || nearFeature(x, y, 30) || !ok(x, y, 140)) continue;
      TREES.push([Math.round(x), Math.round(y), 0.9 + R() * 0.3, 2]); palms++;
    }
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      if (i === 1 && j === 1) continue;
      TREES.push([ORCHARD[0] + 30 + i * 90, ORCHARD[1] + 30 + j * 110, 0.8, 3]);
    }
    tries = 0;
    while (ROCKS.length < 44 && tries++ < 3000) {
      const x = 100 + R() * (W - 200), y = 100 + R() * (H - 200), k = islandK(x, y);
      if (k > 0.92 || nearFeature(x, y, 30) || !ok(x, y, 70)) continue;
      let bad = false; for (const r of ROCKS) if (Math.hypot(x - r[0], y - r[1]) < 120) bad = true;
      if (bad) continue;
      ROCKS.push([Math.round(x), Math.round(y), 16 + R() * 16]);
    }
    tries = 0;
    while (BUSHES.length < 150 && tries++ < 4000) {
      const x = 100 + R() * (W - 200), y = 100 + R() * (H - 200), k = islandK(x, y);
      if (k > 0.86 || nearFeature(x, y, 10)) continue;
      BUSHES.push([Math.round(x), Math.round(y), 14 + R() * 10, R() < 0.3 ? 1 : 0]);
    }
    tries = 0;
    while (FLOWERS.length < 600 && tries++ < 5000) {
      const x = 100 + R() * (W - 200), y = 100 + R() * (H - 200);
      if (islandK(x, y) > 0.85) continue;
      FLOWERS.push([Math.round(x), Math.round(y), Math.floor(R() * 4)]);
    }
  })();
  for (const t of TREES) CIRCLES.push([t[0], t[1] + 4, t[3] === 2 ? 12 : t[3] === 3 ? 13 : 17 * t[2]]);
  for (const r of ROCKS) CIRCLES.push([r[0], r[1], r[2] * 0.9]);

  // ---------- movimento com colisão ----------
  function pushOut(x, y, r) {
    for (let it = 0; it < 2; it++) {
      for (const b of RECTS) {
        if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) continue;
        const cx = Math.max(b[0], Math.min(b[2], x)), cy = Math.max(b[1], Math.min(b[3], y));
        let dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
        if (d >= r) continue;
        if (d < 0.001) { // centro dentro do retângulo: sai pelo lado mais perto
          const l = x - b[0], rr = b[2] - x, t = y - b[1], bb = b[3] - y, m = Math.min(l, rr, t, bb);
          if (m === l) x = b[0] - r; else if (m === rr) x = b[2] + r; else if (m === t) y = b[1] - r; else y = b[3] + r;
          continue;
        }
        x = cx + dx / d * r; y = cy + dy / d * r;
      }
      for (const c of CIRCLES) {
        const dx = x - c[0], dy = y - c[1], rr = c[2] + r;
        if (dx > rr || dx < -rr || dy > rr || dy < -rr) continue;
        const d = Math.hypot(dx, dy);
        if (d >= rr) continue;
        if (d < 0.001) { x += rr; continue; }
        x = c[0] + dx / d * rr; y = c[1] + dy / d * rr;
      }
    }
    return [x, y];
  }
  function step(x, y, vx, vy, dt, ghost) {
    let nx = x + vx * dt, ny = y + vy * dt;
    if (ghost) return [Math.max(40, Math.min(W - 40, nx)), Math.max(40, Math.min(H - 40, ny))];
    [nx, ny] = pushOut(nx, ny, PR);
    if (walkable(nx, ny)) return [nx, ny];
    let [ax, ay] = pushOut(x + vx * dt, y, PR);
    if (walkable(ax, ay)) return [ax, ay];
    [ax, ay] = pushOut(x, y + vy * dt, PR);
    if (walkable(ax, ay)) return [ax, ay];
    return [x, y];
  }
  function hutAt(x, y) {
    for (const h of HUTS) if (x > h.x + 4 && x < h.x + h.w - 4 && y > h.y + 4 && y < h.y + h.h - 4) return h;
    return null;
  }
  // a parede bloqueia a visão? (para não ver dentro/fora de cabanas pela parede)
  function sameSpace(ax, ay, bx, by) { return hutAt(ax, ay) === hutAt(bx, by); }

  // ---------- aparência ----------
  const COLORS = ['#FF5A36', '#3AA0FF', '#2BD9A0', '#FFC62E', '#A66CFF', '#FF7BC0', '#1FB5C9', '#8BD346', '#F28C28', '#5A6BFF', '#E84A5F', '#7A5230'];
  const COLOR_NAMES = ['Vermelho', 'Azul', 'Verde', 'Amarelo', 'Roxo', 'Rosa', 'Ciano', 'Limão', 'Laranja', 'Anil', 'Cereja', 'Marrom'];
  const SKINS = ['#FBD7B9', '#F1BF98', '#D9A07A', '#C98B62', '#9C6644', '#6F4530'];
  const HAIRS = ['#2B1D16', '#5A3825', '#A0522D', '#E8B04B', '#D9D9D9', '#1B1B1F', '#C0392B'];
  const HAIR_STYLES = ['curto', 'coque', 'longo', 'espetado', 'careca', 'franja'];
  const HATS = ['nenhum', 'bone', 'palha', 'gorro', 'flor', 'laco', 'pirata', 'coroa'];
  const HAT_NAMES = ['Nenhum', 'Boné', 'Chapéu de palha', 'Gorro', 'Flor', 'Laço', 'Pirata', 'Coroa'];

  return {
    W, H, CX, CY, RX, RY, PR, SPEED, GHOST_SPEED, ISLAND, WALK, GRASS, SHALLOW, DOCK, HUTS, RECTS, FURN, CIRCLES,
    FIRE, LIGHTHOUSE, WELL, POND, GARDEN, COOP, ORCHARD, MILL, FIELD, MINE, HIVES, PEN, CLOTHES, TASKS, TASK_R, PATHS, TREES, ROCKS, BUSHES, FLOWERS,
    islandK, walkable, inDock, pushOut, step, hutAt, sameSpace, rng,
    COLORS, COLOR_NAMES, SKINS, HAIRS, HAIR_STYLES, HATS, HAT_NAMES
  };
});
