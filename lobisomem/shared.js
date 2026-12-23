/**
 * LUA CHEIA — mapa da ilha e movimento (usado igual no servidor e no navegador).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LC = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const W = 3200, H = 2400;
  const CX = 1600, CY = 1150, RX = 1400, RY = 930;
  const PR = 17;            // raio do "pé" do personagem
  const SPEED = 230;        // px por segundo
  const GHOST_SPEED = 300;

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
  const DOCK = [1562, 1930, 1648, 2290];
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
  for (const f of FURN) RECTS.push([f[0], f[1], f[2], f[3]]);
  RECTS.push([DOCK[0] - 8, DOCK[1] + 60, DOCK[0] + 2, DOCK[3]]); // corrimão do cais (esq)
  RECTS.push([DOCK[2] - 2, DOCK[1] + 60, DOCK[2] + 8, DOCK[3]]); // corrimão do cais (dir)

  // ---------- pontos especiais ----------
  const FIRE = [1600, 1130];
  const LIGHTHOUSE = [2560, 650];
  const WELL = [1900, 980];
  const POND = { x: 1250, y: 1240, rx: 150, ry: 95 };
  const GARDEN = [380, 1230, 640, 1450];
  const COOP = [1960, 1700, 2110, 1800];
  const ORCHARD = [2620, 1020, 2860, 1300];
  const CIRCLES = [
    [FIRE[0], FIRE[1], 34], [WELL[0], WELL[1], 30], [LIGHTHOUSE[0], LIGHTHOUSE[1], 74]
  ];
  for (let i = -2; i <= 2; i++) CIRCLES.push([POND.x + i * POND.rx * 0.36, POND.y, POND.ry * Math.sqrt(1 - Math.pow(i * 0.36, 2)) * 0.95]);
  RECTS.push([COOP[0], COOP[1], COOP[2], COOP[3] - 40]); // galinheiro (casinha)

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
  const TASK_R = 95; // distância para usar

  // ---------- caminhos (só visual, e árvores evitam) ----------
  const PATHS = [];
  for (const h of HUTS) PATHS.push([FIRE[0], FIRE[1], h.doorPt[0], h.doorPt[1]]);
  PATHS.push([FIRE[0], FIRE[1], 1605, 1960]);
  PATHS.push([FIRE[0], FIRE[1], WELL[0], WELL[1] + 60]);
  PATHS.push([HUTS[3].doorPt[0], HUTS[3].doorPt[1], LIGHTHOUSE[0], LIGHTHOUSE[1] + 110]);
  PATHS.push([HUTS[1].doorPt[0], HUTS[1].doorPt[1], 520, 1230]);
  PATHS.push([HUTS[4].doorPt[0], HUTS[4].doorPt[1], 2650, 1160]);
  PATHS.push([FIRE[0], FIRE[1], 2030, 1830]);
  PATHS.push([HUTS[2].doorPt[0], HUTS[2].doorPt[1], 900, 600]);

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
    if (Math.abs(x - 1605) < 120 && y > 1850) return true;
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
    while (TREES.length < 95 && tries++ < 6000) {
      const x = 150 + R() * (W - 300), y = 150 + R() * (H - 300), k = islandK(x, y);
      if (k > 0.84 || nearFeature(x, y, 50)) continue;
      if (x > ORCHARD[0] - 40 && x < ORCHARD[2] + 40 && y > ORCHARD[1] - 40 && y < ORCHARD[3] + 40) continue;
      if (!ok(x, y, 95)) continue;
      TREES.push([Math.round(x), Math.round(y), 0.85 + R() * 0.4, (x < 1300 && y < 800) || R() < 0.25 ? 1 : 0]);
    }
    tries = 0; let palms = 0;
    while (palms < 26 && tries++ < 4000) {
      const x = 100 + R() * (W - 200), y = 100 + R() * (H - 200), k = islandK(x, y);
      if (k < 0.87 || k > 0.93 || nearFeature(x, y, 30) || !ok(x, y, 140)) continue;
      TREES.push([Math.round(x), Math.round(y), 0.9 + R() * 0.3, 2]); palms++;
    }
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      if (i === 1 && j === 1) continue;
      TREES.push([ORCHARD[0] + 30 + i * 90, ORCHARD[1] + 30 + j * 110, 0.8, 3]);
    }
    tries = 0;
    while (ROCKS.length < 18 && tries++ < 3000) {
      const x = 100 + R() * (W - 200), y = 100 + R() * (H - 200), k = islandK(x, y);
      if (k > 0.92 || nearFeature(x, y, 30) || !ok(x, y, 70)) continue;
      let bad = false; for (const r of ROCKS) if (Math.hypot(x - r[0], y - r[1]) < 120) bad = true;
      if (bad) continue;
      ROCKS.push([Math.round(x), Math.round(y), 16 + R() * 16]);
    }
    tries = 0;
    while (BUSHES.length < 60 && tries++ < 4000) {
      const x = 100 + R() * (W - 200), y = 100 + R() * (H - 200), k = islandK(x, y);
      if (k > 0.86 || nearFeature(x, y, 10)) continue;
      BUSHES.push([Math.round(x), Math.round(y), 14 + R() * 10, R() < 0.3 ? 1 : 0]);
    }
    tries = 0;
    while (FLOWERS.length < 220 && tries++ < 5000) {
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
    FIRE, LIGHTHOUSE, WELL, POND, GARDEN, COOP, ORCHARD, TASKS, TASK_R, PATHS, TREES, ROCKS, BUSHES, FLOWERS,
    islandK, walkable, inDock, pushOut, step, hutAt, sameSpace, rng,
    COLORS, COLOR_NAMES, SKINS, HAIRS, HAIR_STYLES, HATS, HAT_NAMES
  };
});
